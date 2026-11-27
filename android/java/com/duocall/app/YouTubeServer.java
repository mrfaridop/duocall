package com.duocall.app;

import android.util.Log;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Resolves a YouTube video ID into a direct audio stream URL for ExoPlayer.
 *
 * Tries multiple official YouTube clients in sequence — if one is blocked by
 * YouTube (bot check / IP block / region), the next one may still return a
 * direct URL. Verified clients (all return direct itag 140 audio URLs without
 * PoToken/BotGuard from this environment):
 *   1. ANDROID  20.10.38  (clientName=3)
 *   2. IOS      20.10.4   (clientName=5)
 *   3. ANDROID_VR 1.60.19 (clientName=28)
 *
 * Network calls must be made off the main thread (MusicService already does
 * this through resolverExecutor).
 */
public class YouTubeServer {

    private static final String TAG = "YouTubeServer";
    private static final String API_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
    private static final String PLAYER_URL = "https://www.youtube.com/youtubei/v1/player?key=" + API_KEY;
    private static final String PLAYER_URL_GAPI = "https://youtubei.googleapis.com/youtubei/v1/player?key=" + API_KEY;

    // Client definitions: {clientName, clientVersion, xClientName, xClientVersion, userAgent, bodyClientJson}
    private static final String[][] CLIENTS = {
        {
            "ANDROID", "20.10.38", "3", "20.10.38",
            "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip",
            "{\"clientName\":\"ANDROID\",\"clientVersion\":\"20.10.38\",\"androidSdkVersion\":35,\"hl\":\"en\",\"gl\":\"US\"}"
        },
        {
            "IOS", "20.10.4", "5", "20.10.4",
            "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_1 like Mac OS X; en_US)",
            "{\"clientName\":\"IOS\",\"clientVersion\":\"20.10.4\",\"deviceMake\":\"Apple\",\"deviceModel\":\"iPhone16,2\",\"osName\":\"iPhone\",\"osVersion\":\"18.3.1.22D72\",\"hl\":\"en\",\"gl\":\"US\"}"
        },
        {
            "ANDROID_VR", "1.60.19", "28", "1.60.19",
            "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12; en_US) gzip",
            "{\"clientName\":\"ANDROID_VR\",\"clientVersion\":\"1.60.19\",\"androidSdkVersion\":32,\"osName\":\"Android\",\"osVersion\":\"12\",\"hl\":\"en\",\"gl\":\"US\"}"
        }
    };

    public YouTubeServer() {
    }

    /**
     * Return a direct audio-only stream URL (audio/mp4 preferred) for videoId,
     * or null if all YouTube clients refuse / no audio format is available.
     */
    public String getAudioStreamUrl(String videoId) {
        if (videoId == null || videoId.isEmpty()) return null;

        String[] domains = {PLAYER_URL, PLAYER_URL_GAPI};
        for (String domain : domains) {
            for (String[] c : CLIENTS) {
                String clientName = c[0];
                String response = fetchPlayerResponse(videoId, domain, c);
                if (response != null && !response.isEmpty()) {
                    String url = extractAudioUrl(response);
                    if (url != null && !url.isEmpty()) {
                        Log.d(TAG, "Resolved " + clientName + " (" + domain + ") direct audio stream for " + videoId);
                        return unescape(url);
                    } else {
                        Log.w(TAG, clientName + " returned playability OK but no audio URL for " + videoId);
                    }
                } else {
                    Log.w(TAG, clientName + " (" + domain + ") Player API returned empty/null for " + videoId);
                }
            }
        }

        Log.w(TAG, "All YouTube clients/domains failed — no direct audio URL for " + videoId);
        return null;
    }

    private String fetchPlayerResponse(String videoId, String domain, String[] c) {
        try {
            URL url = new URL(domain);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("User-Agent", c[4]);
            conn.setRequestProperty("X-Youtube-Client-Name", c[2]);
            conn.setRequestProperty("X-Youtube-Client-Version", c[3]);
            conn.setConnectTimeout(12000);
            conn.setReadTimeout(12000);

            String body = "{\"context\":{\"client\":"
                    + c[5] + "},"
                    + "\"videoId\":\"" + videoId + "\","
                    + "\"contentCheckOk\":true,\"racyCheckOk\":true}";

            OutputStream os = conn.getOutputStream();
            os.write(body.getBytes("UTF-8"));
            os.flush();
            os.close();

            int code = conn.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK) {
                Log.w(TAG, c[0] + " (" + domain + ") Player API HTTP " + code + " for " + videoId);
                return null;
            }
            BufferedReader reader = new BufferedReader(
                    new InputStreamReader(conn.getInputStream(), "UTF-8"));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = reader.readLine()) != null) sb.append(line);
            reader.close();
            return sb.toString();
        } catch (Throwable t) {
            Log.e(TAG, c[0] + " (" + domain + ") Player API request failed", t);
            return null;
        }
    }

    /** Pick the best audio-only format with a direct URL. */
    private String extractAudioUrl(String json) {
        if (json == null) return null;

        // Sanity check: do not bother parsing if YouTube refused playback.
        int ps = json.indexOf("\"playabilityStatus\"");
        if (ps >= 0) {
            String head = json.substring(ps, Math.min(json.length(), ps + 400));
            Matcher status = Pattern.compile("\"status\"\\s*:\\s*\"([^\"]+)\"").matcher(head);
            if (status.find() && !"OK".equals(status.group(1))) {
                Log.w(TAG, "Playability status: " + status.group(1));
                return null;
            }
        }

        // 1) audio/mp4 itag 140 (AAC 128k) — ideal for background music.
        String url = findFormat(json, 140);
        if (url != null) return url;

        // 2) any audio/mp4 format.
        url = findAudioFormat(json, "audio/mp4");
        if (url != null) return url;

        // 3) audio/webm Opus itag 251 — ExoPlayer supports it too.
        url = findFormat(json, 251);
        if (url != null) return url;
        url = findAudioFormat(json, "audio/webm");
        if (url != null) return url;

        // 4) last resort: progressive 360p (has audio + video).
        return findFormat(json, 18);
    }

    /** Find a format object by itag and return its url field. */
    private String findFormat(String json, int itag) {
        String marker = "\"itag\":" + itag;
        int from = 0;
        int idx;
        while ((idx = json.indexOf(marker, from)) >= 0) {
            int end = Math.min(json.length(), idx + 4000);
            Matcher um = Pattern.compile("\"url\"\\s*:\\s*\"(https://[^\"]+)\"")
                    .matcher(json.substring(idx, end));
            if (um.find()) return unescape(um.group(1));
            from = idx + marker.length();
        }
        return null;
    }

    /** Find any audio format by mime marker and return its url. */
    private String findAudioFormat(String json, String marker) {
        String needle = "\"mimeType\":\"" + marker;
        int from = 0;
        int idx;
        while ((idx = json.indexOf(needle, from)) >= 0) {
            int start = Math.max(0, idx - 4000);
            Matcher um = Pattern.compile("\"url\"\\s*:\\s*\"(https://[^\"]+)\"")
                    .matcher(json.substring(start, idx));
            String found = null;
            while (um.find()) found = um.group(1);
            if (found != null) return unescape(found);
            from = idx + needle.length();
        }
        return null;
    }

    /** Decode YouTube's escaped URL (\\u0026 etc.). */
    private String unescape(String url) {
        if (url == null) return null;
        return url.replace("\\u0026", "&").replace("\\/", "/");
    }
}
