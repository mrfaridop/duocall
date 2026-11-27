package com.duocall.app;

import android.util.Log;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * YouTubeServer equivalent - resolves YouTube video URLs and extracts
 * streaming manifests (dash/hls). Uses YouTube's player response API.
 */
public class YouTubeServer {

    private static final String TAG = "YouTubeServer";
    private static final String YOUTUBE_EMBED_URL = "https://www.youtube.com/embed/";
    private static final String YOUTUBE_WATCH_URL = "https://www.youtube.com/watch?v=";

    private YouTubeCipher cipher;

    public YouTubeServer() {
        this.cipher = new YouTubeCipher();
    }

    public void setCipher(YouTubeCipher cipher) {
        this.cipher = cipher;
    }

    /**
     * Get video metadata and streaming URL from a YouTube video ID.
     * Returns the best available audio stream URL.
     */
    public String getAudioStreamUrl(String videoId) {
        if (videoId == null || videoId.isEmpty()) return null;

        try {
            // Method 1: Try youtubei/v1/player API (newer, may work without PoToken)
            String playerUrl = "https://www.youtube.com/youtubei/v1/player?key=AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
            String playerData = "{\"videoId\":\"" + videoId + "\",\"context\":{\"client\":{\"clientName\":\"WEB\",\"clientVersion\":\"2.20240709.01.00\"}}}";

            String response = postJson(playerUrl, playerData);
            if (response != null && !response.isEmpty()) {
                String streamUrl = extractStreamUrlFromPlayerResponse(response);
                if (streamUrl != null && !streamUrl.isEmpty()) {
                    return streamUrl;
                }
            }

            // Method 2: Fallback to embed page parsing
            String embedUrl = YOUTUBE_EMBED_URL + videoId + "?autoplay=1&mute=1";
            String embedHtml = getHtml(embedUrl);
            if (embedHtml != null) {
                String streamUrl = extractStreamUrlFromEmbed(embedHtml);
                if (streamUrl != null && !streamUrl.isEmpty()) {
                    return streamUrl;
                }
            }

            // Method 3: Try watch page
            String watchUrl = YOUTUBE_WATCH_URL + videoId;
            String watchHtml = getHtml(watchUrl);
            if (watchHtml != null) {
                String streamUrl = extractStreamUrlFromWatch(watchHtml);
                if (streamUrl != null && !streamUrl.isEmpty()) {
                    return streamUrl;
                }
            }

        } catch (Exception e) {
            android.util.Log.e("YouTubeServer", "Error getting audio stream", e);
        }

        return null;
    }

    private String postJson(String urlString, String jsonBody) {
        try {
            URL url = new URL(urlString);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36");
            conn.setRequestProperty("X-Youtube-Client-Name", "1");
            conn.setRequestProperty("X-Youtube-Client-Version", "2.20240709.01.00");
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(15000);

            java.io.OutputStream os = conn.getOutputStream();
            os.write(jsonBody.getBytes("UTF-8"));
            os.flush();
            os.close();

            int responseCode = conn.getResponseCode();
            if (responseCode == HttpURLConnection.HTTP_OK) {
                BufferedReader reader = new BufferedReader(new InputStreamReader(conn.getInputStream(), "UTF-8"));
                StringBuilder sb = new StringBuilder();
                String line;
                while ((line = reader.readLine()) != null) {
                    sb.append(line);
                }
                reader.close();
                return sb.toString();
            }
        } catch (Exception e) {
            android.util.Log.e("YouTubeServer", "POST error", e);
        }
        return null;
    }

    private String getHtml(String urlString) {
        try {
            URL url = new URL(urlString);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36");
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(15000);

            int responseCode = conn.getResponseCode();
            if (responseCode == HttpURLConnection.HTTP_OK) {
                BufferedReader reader = new BufferedReader(new InputStreamReader(conn.getInputStream(), "UTF-8"));
                StringBuilder sb = new StringBuilder();
                String line;
                while ((line = reader.readLine()) != null) {
                    sb.append(line);
                }
                reader.close();
                return sb.toString();
            }
        } catch (Exception e) {
            android.util.Log.e("YouTubeServer", "GET error", e);
        }
        return null;
    }

    /**
     * Extract stream URL from YouTube player response JSON.
     */
    private String extractStreamUrlFromPlayerResponse(String json) {
        try {
            // Modern YouTube responses put streams in streamingData.formats /
            // adaptiveFormats instead of url_encoded_fmt_stream_map. Prefer an
            // audio-only format so the MediaPlayer plays just sound.
            String modern = extractFromStreamingData(json);
            if (modern != null && !modern.isEmpty()) return modern;

            // Look for url_encoded_fmt_stream_map in the JSON
            Pattern pattern = Pattern.compile("\"url_encoded_fmt_stream_map\"\\s*:\\s*\"([^\"]+)\"");
            Matcher matcher = pattern.matcher(json);
            if (matcher.find()) {
                String streamMap = matcher.group(1);
                streamMap = java.net.URLDecoder.decode(streamMap, "UTF-8");
                String[] streams = streamMap.split(",");
                for (String stream : streams) {
                    String[] params = stream.split("&");
                    String url = null;
                    String type = null;
                    for (String param : params) {
                        String[] kv = param.split("=", 2);
                        if (kv.length == 2) {
                            if (kv[0].equals("url")) {
                                url = java.net.URLDecoder.decode(kv[1], "UTF-8");
                            } else if (kv[0].equals("type")) {
                                type = java.net.URLDecoder.decode(kv[1], "UTF-8");
                            }
                        }
                    }
                    if (url != null && type != null) {
                        if (type.contains("audio") || type.contains("webm") || type.contains("mp4")) {
                            return url;
                        }
                    }
                }
                // Fallback: first URL
                if (streams.length > 0) {
                    String[] params = streams[0].split("&");
                    for (String param : params) {
                        String[] kv = param.split("=", 2);
                        if (kv.length == 2 && kv[0].equals("url")) {
                            return java.net.URLDecoder.decode(kv[1], "UTF-8");
                        }
                    }
                }
            }
        } catch (Exception e) {
            android.util.Log.e("YouTubeServer", "Error extracting stream URL", e);
        }
        return null;
    }

    /** Pull an audio-only direct URL out of streamingData in a player response. */
    private String extractFromStreamingData(String json) {
        if (json == null) return null;
        int sd = json.indexOf("\"streamingData\"");
        if (sd < 0) return null;
        String section = json.substring(sd);
        Matcher urls = Pattern.compile("\"url\":\"(https://[^\"]+)\"").matcher(section);
        String firstUrl = null;
        while (urls.find()) {
            String url = urls.group(1).replace("\\u0026", "&").replace("\\/", "/");
            if (firstUrl == null) firstUrl = url;
            int from = Math.max(0, urls.start() - 700);
            int to = Math.min(section.length(), urls.end() + 700);
            String window = section.substring(from, to);
            if (window.contains("\"mimeType\":\"audio/") || window.contains("audio/mp4") || window.contains("audio/webm")) {
                return url;
            }
        }
        return firstUrl;
    }

    /**
     * Extract stream URL from embed page HTML.
     */
    private String extractStreamUrlFromEmbed(String html) {
        if (html == null) return null;
        try {
            Pattern pattern = Pattern.compile("url_encoded_fmt_stream_map\"?:\\s*\"([^\"]+)\"");
            Matcher matcher = pattern.matcher(html);
            if (matcher.find()) {
                String streamMap = matcher.group(1);
                streamMap = java.net.URLDecoder.decode(streamMap, "UTF-8");
                String[] streams = streamMap.split(",");
                if (streams.length > 0) {
                    String[] params = streams[0].split("&");
                    for (String param : params) {
                        String[] kv = param.split("=", 2);
                        if (kv.length == 2 && kv[0].equals("url")) {
                            return java.net.URLDecoder.decode(kv[1], "UTF-8");
                        }
                    }
                }
            }
        } catch (Exception e) {
            android.util.Log.e("YouTubeServer", "Error extracting from embed", e);
        }
        return null;
    }

    /**
     * Extract stream URL from watch page HTML.
     */
    private String extractStreamUrlFromWatch(String html) {
        if (html == null) return null;
        try {
            Pattern pattern = Pattern.compile("url_encoded_fmt_stream_map\"?:\\s*\"([^\"]+)\"");
            Matcher matcher = pattern.matcher(html);
            if (matcher.find()) {
                String streamMap = matcher.group(1);
                streamMap = java.net.URLDecoder.decode(streamMap, "UTF-8");
                String[] streams = streamMap.split(",");
                if (streams.length > 0) {
                    String[] params = streams[0].split("&");
                    for (String param : params) {
                        String[] kv = param.split("=", 2);
                        if (kv.length == 2 && kv[0].equals("url")) {
                            return java.net.URLDecoder.decode(kv[1], "UTF-8");
                        }
                    }
                }
            }
        } catch (Exception e) {
            android.util.Log.e("YouTubeServer", "Error extracting from watch", e);
        }
        return null;
    }
}
