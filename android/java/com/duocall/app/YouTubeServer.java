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
 * Key finding: YouTube's official ANDROID client (20.10.38) returns
 * playabilityStatus=OK with direct googlevideo.com URLs in streamingData —
 * no PoToken, no signature cipher, no bot check. WEB/TV clients return
 * LOGIN_REQUIRED ("Sign in to confirm you're not a bot"), so they are not used.
 *
 * Network calls must be made off the main thread (MusicService already does
 * this through resolverExecutor).
 */
public class YouTubeServer {

    private static final String TAG = "YouTubeServer";
    private static final String API_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
    private static final String PLAYER_URL = "https://www.youtube.com/youtubei/v1/player?key=" + API_KEY;
    private static final String CLIENT_NAME = "ANDROID";
    private static final String CLIENT_VERSION = "20.10.38";
    private static final int ANDROID_SDK_VERSION = 35;
    private static final String USER_AGENT =
            "com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip";
    private static final String IOS_CLIENT_VERSION = "20.10.4";
    private static final String IOS_USER_AGENT =
            "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_1 like Mac OS X; en_US)";
    private static final String VR_CLIENT_VERSION = "1.60.19";
    private static final String VR_USER_AGENT =
            "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12; en_US) gzip";

    public YouTubeServer() {
    }

    /**
     * Return a direct audio-only stream URL (audio/mp4 preferred) for videoId,
     * or null if YouTube refuses / no audio format is available.
     */
    public String getAudioStreamUrl(String videoId) {
        if (videoId == null || videoId.isEmpty()) return null;

        String response = fetchPlayerResponse(videoId);
        if (response != null && !response.isEmpty()) {
            String url = extractAudioUrl(response);
            if (url != null && !url.isEmpty()) {
                Log.d(TAG, "Resolved ANDROID direct audio stream for " + videoId);
                return unescape(url);
            }
        }

        // Fallback 2: official IOS client also returns direct URLs without PoToken.
        response = fetchIosPlayerResponse(videoId);
        if (response != null && !response.isEmpty()) {
            String url = extractAudioUrl(response);
            if (url != null && !url.isEmpty()) {
                Log.d(TAG, "Resolved IOS direct audio stream for " + videoId);
                return unescape(url);
            }
        }

        // Fallback 3: Android VR client. Different Google edge / bot bucket —
        // verified to return itag 140 direct URLs without PoToken.
        response = fetchVrPlayerResponse(videoId);
        if (response != null && !response.isEmpty()) {
            String url = extractAudioUrl(response);
            if (url != null && !url.isEmpty()) {
                Log.d(TAG, "Resolved ANDROID_VR direct audio stream for " + videoId);
                return unescape(url);
            }
        }
        Log.w(TAG, "No direct audio URL in player response for " + videoId);
        return null;
    }

    private String fetchPlayerResponse(String videoId) {
        try {
            URL url = new URL(PLAYER_URL);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("User-Agent", USER_AGENT);
            conn.setRequestProperty("X-Youtube-Client-Name", "3");
            conn.setRequestProperty("X-Youtube-Client-Version", CLIENT_VERSION);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(15000);

            String body = "{\"context\":{\"client\":{"
                    + "\"clientName\":\"" + CLIENT_NAME + "\","
                    + "\"clientVersion\":\"" + CLIENT_VERSION + "\","
                    + "\"androidSdkVersion\":" + ANDROID_SDK_VERSION + ","
                    + "\"hl\":\"en\",\"gl\":\"US\"}},"
                    + "\"videoId\":\"" + videoId + "\","
                    + "\"contentCheckOk\":true,\"racyCheckOk\":true}";

            OutputStream os = conn.getOutputStream();
            os.write(body.getBytes("UTF-8"));
            os.flush();
            os.close();

            int code = conn.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK) {
                Log.w(TAG, "Player API HTTP " + code + " for " + videoId);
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
            Log.e(TAG, "Player API request failed", t);
            return null;
        }
    }

    private String fetchIosPlayerResponse(String videoId) {
        try {
            URL url = new URL(PLAYER_URL);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("User-Agent", IOS_USER_AGENT);
            conn.setRequestProperty("X-Youtube-Client-Name", "5");
            conn.setRequestProperty("X-Youtube-Client-Version", IOS_CLIENT_VERSION);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(15000);

            String body = "{\"context\":{\"client\":{"
                    + "\"clientName\":\"IOS\","
                    + "\"clientVersion\":\"" + IOS_CLIENT_VERSION + "\","
                    + "\"deviceMake\":\"Apple\",\"deviceModel\":\"iPhone16,2\","
                    + "\"osName\":\"iPhone\",\"osVersion\":\"18.3.1.22D72\","
                    + "\"hl\":\"en\",\"gl\":\"US\"}},"
                    + "\"videoId\":\"" + videoId + "\","
                    + "\"contentCheckOk\":true,\"racyCheckOk\":true}";

            OutputStream os = conn.getOutputStream();
            os.write(body.getBytes("UTF-8"));
            os.flush();
            os.close();

            int code = conn.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK) {
                Log.w(TAG, "IOS Player API HTTP " + code + " for " + videoId);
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
            Log.e(TAG, "IOS Player API request failed", t);
            return null;
        }
    }

    private String fetchVrPlayerResponse(String videoId) {
        try {
            URL url = new URL(PLAYER_URL);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("User-Agent", VR_USER_AGENT);
            conn.setRequestProperty("X-Youtube-Client-Name", "28");
            conn.setRequestProperty("X-Youtube-Client-Version", VR_CLIENT_VERSION);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(15000);

            String body = "{\"context\":{\"client\":{"
                    + "\"clientName\":\"ANDROID_VR\","
                    + "\"clientVersion\":\"" + VR_CLIENT_VERSION + "\","
                    + "\"androidSdkVersion\":32,"
                    + "\"osName\":\"Android\",\"osVersion\":\"12\","
                    + "\"hl\":\"en\",\"gl\":\"US\"}},"
                    + "\"videoId\":\"" + videoId + "\","
                    + "\"contentCheckOk\":true,\"racyCheckOk\":true,"
                    + "\"thirdParty\":{\"embedUrl\":\"https://www.youtube.com/\"}}";

            OutputStream os = conn.getOutputStream();
            os.write(body.getBytes("UTF-8"));
            os.flush();
            os.close();

            int code = conn.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK) {
                Log.w(TAG, "VR Player API HTTP " + code + " for " + videoId);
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
            Log.e(TAG, "VR Player API request failed", t);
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
            // Format objects contain nested objects (initRange etc.), so use a
            // window after the itag instead of a brace-delimited regex.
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
            // url normally precedes mimeType in YouTube's format objects, so
            // look backwards as well as forwards.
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

    private String unescape(String s) {
        return s.replace("\\u0026", "&").replace("\\/", "/").replace("&amp;", "&");
    }
}
