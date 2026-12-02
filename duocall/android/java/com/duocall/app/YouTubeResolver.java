package com.duocall.app;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Resolves a YouTube video ID into a direct googlevideo stream URL.
 *
 * Runs on the device (phone IP), not on Vercel: YouTube flags Vercel/datacenter
 * IPs with LOGIN_REQUIRED ("not a bot"), while a mobile IP gets a normal player
 * response. Uses the public youtubei/v1/player endpoint with Android/iOS/TV
 * clients — no API key beyond YouTube's own public web key, no login, no cookies.
 *
 * resolveVideo() prefers a progressive (muxed audio+video) format so DuoCall's
 * own native player can show the picture. resolve() keeps the audio-only path
 * for compatibility / fallback.
 */
public final class YouTubeResolver {

    private static final String API_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
    private static final String PLAYER_URL =
            "https://www.youtube.com/youtubei/v1/player?key=" + API_KEY + "&prettyPrint=false";

    private YouTubeResolver() {}

    /** Audio-only direct URL (itag 140 AAC → 251 Opus → best audio). */
    public static String resolve(String videoId) {
        return resolve(videoId, false);
    }

    /** Progressive muxed video+audio URL, falling back to audio-only. */
    public static String resolveVideo(String videoId) {
        if (videoId == null || videoId.length() != 11) return null;

        // Try multiple clients — YouTube serves different formats per client.
        String url = tryClient(videoId, "ANDROID", "20.10.38", 35, null,
                "com.google.android.youtube/20.10.38 (Linux; U; Android 13) gzip", 3, true);
        if (url != null) return url;

        JSONObject iosExtra = new JSONObject();
        try {
            iosExtra.put("deviceMake", "Apple");
            iosExtra.put("deviceModel", "iPhone16,2");
            iosExtra.put("osName", "iPhone");
            iosExtra.put("osVersion", "18.3.1.22D72");
        } catch (Throwable ignored) {}
        url = tryClient(videoId, "IOS", "20.10.4", 0, iosExtra,
                "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_1 like Mac OS X;)", 5, true);
        if (url != null) return url;

        // TV client sometimes serves progressive formats when mobile doesn't.
        JSONObject tvExtra = new JSONObject();
        try {
            tvExtra.put("clientName", "TVHTML5");
            tvExtra.put("clientVersion", "7.20251113");
        } catch (Throwable ignored) {}
        url = tryClient(videoId, "TVHTML5", "7.20251113", 0, tvExtra,
                "Mozilla/5.0 (SMART-TV; Linux; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36", 97, true);
        if (url != null) return url;

        // Last resort: audio-only so at least sound works.
        return resolve(videoId, false);
    }

    private static String resolve(String videoId, boolean preferVideo) {
        String url = tryClient(videoId, "ANDROID", "20.10.38", 35, null,
                "com.google.android.youtube/20.10.38 (Linux; U; Android 13) gzip", 3, preferVideo);
        if (url != null) return url;

        JSONObject iosExtra = new JSONObject();
        try {
            iosExtra.put("deviceMake", "Apple");
            iosExtra.put("deviceModel", "iPhone16,2");
            iosExtra.put("osName", "iPhone");
            iosExtra.put("osVersion", "18.3.1.22D72");
        } catch (Throwable ignored) {}
        return tryClient(videoId, "IOS", "20.10.4", 0, iosExtra,
                "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_1 like Mac OS X;)", 5, preferVideo);
    }

    private static String tryClient(String videoId, String name, String version,
                                    int sdk, JSONObject extra, String ua, int clientId,
                                    boolean preferVideo) {
        HttpURLConnection conn = null;
        try {
            JSONObject client = new JSONObject();
            client.put("clientName", name);
            client.put("clientVersion", version);
            client.put("hl", "en");
            client.put("gl", "US");
            if (sdk > 0) client.put("androidSdkVersion", sdk);
            if (extra != null) {
                java.util.Iterator<String> keys = extra.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    client.put(k, extra.get(k));
                }
            }
            JSONObject context = new JSONObject();
            context.put("client", client);
            JSONObject body = new JSONObject();
            body.put("context", context);
            body.put("videoId", videoId);
            body.put("contentCheckOk", true);
            body.put("racyCheckOk", true);

            byte[] payload = body.toString().getBytes(StandardCharsets.UTF_8);
            conn = (HttpURLConnection) new URL(PLAYER_URL).openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(15000);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("User-Agent", ua);
            conn.setRequestProperty("X-Youtube-Client-Name", String.valueOf(clientId));
            conn.setRequestProperty("X-Youtube-Client-Version", version);
            conn.setFixedLengthStreamingMode(payload.length);

            OutputStream os = conn.getOutputStream();
            os.write(payload);
            os.close();

            if (conn.getResponseCode() != 200) return null;
            String response = readAll(conn.getInputStream());
            JSONObject root = new JSONObject(response);

            JSONObject status = root.optJSONObject("playabilityStatus");
            if (status == null || !"OK".equals(status.optString("status"))) return null;

            JSONObject streaming = root.optJSONObject("streamingData");
            if (streaming == null) return null;

            JSONArray formats = streaming.optJSONArray("formats");
            JSONArray adaptive = streaming.optJSONArray("adaptiveFormats");
            JSONObject chosen = preferVideo ? pickProgressive(formats) : pickAudio(formats);
            if (chosen == null) chosen = preferVideo ? pickProgressive(adaptive) : pickAudio(adaptive);
            if (chosen == null) return null;
            String streamUrl = chosen.optString("url", "");
            return streamUrl.isEmpty() ? null : streamUrl;
        } catch (Throwable t) {
            return null;
        } finally {
            if (conn != null) {
                try { conn.disconnect(); } catch (Throwable ignored) {}
            }
        }
    }

    /** Prefer AAC (itag 140) for maximum Android compatibility, then Opus. */
    private static JSONObject pickAudio(JSONArray formats) {
        if (formats == null) return null;
        JSONObject aac = null;
        JSONObject opus = null;
        JSONObject best = null;
        long bestBitrate = -1;
        for (int i = 0; i < formats.length(); i++) {
            try {
                JSONObject f = formats.getJSONObject(i);
                String url = f.optString("url", "");
                String mime = f.optString("mimeType", "");
                if (url.isEmpty() || !mime.startsWith("audio/")) continue;
                int itag = f.optInt("itag", 0);
                long bitrate = f.optLong("bitrate", 0);
                if (itag == 140) aac = f;
                if (itag == 251) opus = f;
                if (bitrate > bestBitrate) {
                    bestBitrate = bitrate;
                    best = f;
                }
            } catch (Throwable ignored) {}
        }
        if (aac != null) return aac;
        if (opus != null) return opus;
        return best != null && bestBitrate > 0 ? best : null;
    }

    /** Prefer itag 22 (720p) → 18 (360p) → 37 (1080p) muxed formats.
     *  Fallback: any video format whose mimeType contains mp4a (has audio codec). */
    private static JSONObject pickProgressive(JSONArray formats) {
        if (formats == null) return null;
        int[] preferredItags = {22, 18, 37};
        for (int itag : preferredItags) {
            for (int i = 0; i < formats.length(); i++) {
                try {
                    JSONObject f = formats.getJSONObject(i);
                    String url = f.optString("url", "");
                    String mime = f.optString("mimeType", "");
                    int fItag = f.optInt("itag", 0);
                    if (!url.isEmpty() && fItag == itag && mime.startsWith("video/")) {
                        return f;
                    }
                } catch (Throwable ignored) {}
            }
        }
        // Fallback: any video muxed with audio codec
        for (int i = 0; i < formats.length(); i++) {
            try {
                JSONObject f = formats.getJSONObject(i);
                String url = f.optString("url", "");
                String mime = f.optString("mimeType", "");
                if (!url.isEmpty() && mime.startsWith("video/") && mime.contains("mp4a")) {
                    return f;
                }
            } catch (Throwable ignored) {}
        }
        return null;
    }

    private static String readAll(InputStream in) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
        in.close();
        return out.toString("UTF-8");
    }
}
