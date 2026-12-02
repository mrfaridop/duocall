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
 * Resolves a YouTube video ID into direct googlevideo stream URLs.
 *
 * Runs on the device (phone IP), not on Vercel: YouTube flags Vercel/datacenter
 * IPs with LOGIN_REQUIRED ("not a bot"), while a mobile IP gets a normal player
 * response. Uses the public youtubei/v1/player endpoint with Android/iOS/TV
 * clients — no API key beyond YouTube's own public web key, no login, no cookies.
 *
 * ExoPlayer (Media3) can merge a separate adaptive video track and audio track,
 * so resolveStreams() returns both when available. That is why DuoCall's own
 * player can now play videos that only expose DASH-style adaptive formats.
 */
public final class YouTubeResolver {

    private static final String API_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
    private static final String PLAYER_URL =
            "https://www.youtube.com/youtubei/v1/player?key=" + API_KEY + "&prettyPrint=false";

    public static final String UA_ANDROID =
            "com.google.android.youtube/20.10.38 (Linux; U; Android 13) gzip";

    private YouTubeResolver() {}

    /** Resolved stream URLs + metadata for one video. */
    public static final class Streams {
        /** Muxed progressive URL (video+audio in one file), if YouTube offered one. */
        public String muxedUrl;
        /** Adaptive video-only URL (H.264 preferred), if available. */
        public String videoUrl;
        /** Adaptive audio-only URL (AAC preferred), if available. */
        public String audioUrl;
        public String title;
        public String author;
        /** Human-readable reason when playback is blocked. */
        public String error;

        public boolean playable() {
            // A video-only stream would play silently, so only count it as
            // playable when there is sound (muxed, merged pair, or audio-only).
            return (muxedUrl != null && !muxedUrl.isEmpty())
                    || (videoUrl != null && !videoUrl.isEmpty()
                        && audioUrl != null && !audioUrl.isEmpty())
                    || (audioUrl != null && !audioUrl.isEmpty());
        }

        public boolean hasAdaptivePair() {
            return videoUrl != null && !videoUrl.isEmpty()
                    && audioUrl != null && !audioUrl.isEmpty();
        }
    }

    /** Audio-only direct URL (itag 140 AAC → 251 Opus → best audio). */
    public static String resolve(String videoId) {
        Streams s = resolveStreams(videoId);
        if (s == null) return null;
        if (s.audioUrl != null && !s.audioUrl.isEmpty()) return s.audioUrl;
        return s.muxedUrl;
    }

    /** Progressive muxed video+audio URL, falling back to audio-only. */
    public static String resolveVideo(String videoId) {
        Streams s = resolveStreams(videoId);
        if (s == null) return null;
        if (s.muxedUrl != null && !s.muxedUrl.isEmpty()) return s.muxedUrl;
        if (s.videoUrl != null && !s.videoUrl.isEmpty()) return s.videoUrl;
        return s.audioUrl;
    }

    /** Full stream description for ExoPlayer. Never returns null. */
    public static Streams resolveStreams(String videoId) {
        Streams none = new Streams();
        if (videoId == null || videoId.length() != 11) {
            none.error = "Invalid video id";
            return none;
        }

        // Try multiple clients — YouTube serves different formats per client.
        Streams s = tryClient(videoId, "ANDROID", "20.10.38", 35, null,
                UA_ANDROID, 3);
        if (s != null && s.playable()) return s;

        JSONObject iosExtra = new JSONObject();
        try {
            iosExtra.put("deviceMake", "Apple");
            iosExtra.put("deviceModel", "iPhone16,2");
            iosExtra.put("osName", "iPhone");
            iosExtra.put("osVersion", "18.3.1.22D72");
        } catch (Throwable ignored) {}
        Streams ios = tryClient(videoId, "IOS", "20.10.4", 0, iosExtra,
                "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_1 like Mac OS X;)", 5);
        if (ios != null && ios.playable()) return ios;

        // TV client sometimes serves progressive formats when mobile doesn't.
        JSONObject tvExtra = new JSONObject();
        try {
            tvExtra.put("clientName", "TVHTML5");
            tvExtra.put("clientVersion", "7.20251113");
        } catch (Throwable ignored) {}
        Streams tv = tryClient(videoId, "TVHTML5", "7.20251113", 0, tvExtra,
                "Mozilla/5.0 (SMART-TV; Linux; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36", 97);
        if (tv != null && tv.playable()) return tv;

        // Prefer a specific client error over a generic one.
        if (tv != null && tv.error != null) return tv;
        if (ios != null && ios.error != null) return ios;
        if (s != null) return s;
        none.error = "No playable stream";
        return none;
    }

    private static Streams tryClient(String videoId, String name, String version,
                                     int sdk, JSONObject extra, String ua, int clientId) {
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

            Streams out = new Streams();

            JSONObject details = root.optJSONObject("videoDetails");
            if (details != null) {
                out.title = details.optString("title", null);
                out.author = details.optString("author", null);
            }

            JSONObject status = root.optJSONObject("playabilityStatus");
            String state = status == null ? "" : status.optString("status");
            if (!"OK".equals(state)) {
                String reason = status == null ? null : status.optString("reason", null);
                out.error = reason == null || reason.isEmpty()
                        ? ("Blocked: " + state) : reason;
                return out;
            }

            JSONObject streaming = root.optJSONObject("streamingData");
            if (streaming == null) {
                out.error = "No streaming data";
                return out;
            }

            JSONArray formats = streaming.optJSONArray("formats");
            JSONArray adaptive = streaming.optJSONArray("adaptiveFormats");

            JSONObject muxed = pickMuxed(formats);
            if (muxed != null) out.muxedUrl = muxed.optString("url", null);

            JSONObject video = pickVideo(adaptive);
            if (video != null) out.videoUrl = video.optString("url", null);

            JSONObject audio = pickAudio(adaptive);
            if (audio == null) audio = pickAudio(formats);
            if (audio != null) out.audioUrl = audio.optString("url", null);

            // Some clients put only muxed formats in "formats", others only in
            // "adaptiveFormats". Fall back to both arrays.
            if (out.muxedUrl == null || out.muxedUrl.isEmpty()) {
                JSONObject m2 = pickMuxed(adaptive);
                if (m2 != null) out.muxedUrl = m2.optString("url", null);
            }
            if (out.videoUrl == null || out.videoUrl.isEmpty()) {
                JSONObject v2 = pickVideo(formats);
                if (v2 != null) out.videoUrl = v2.optString("url", null);
            }

            return out;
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
    private static JSONObject pickMuxed(JSONArray formats) {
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

    /**
     * Best adaptive video-only format for ExoPlayer.
     * Prefers H.264 (avc1) for hardware decoder compatibility, then highest
     * resolution up to 1080p, then bitrate.
     */
    private static JSONObject pickVideo(JSONArray formats) {
        if (formats == null) return null;
        JSONObject best = null;
        int bestScore = -1;
        for (int i = 0; i < formats.length(); i++) {
            try {
                JSONObject f = formats.getJSONObject(i);
                String url = f.optString("url", "");
                String mime = f.optString("mimeType", "");
                if (url.isEmpty() || !mime.startsWith("video/")) continue;
                // Skip muxed formats; those are handled by pickMuxed().
                if (mime.contains("mp4a")) continue;
                int height = f.optInt("height", 0);
                if (height <= 0) {
                    // derive from qualityLabel like "720p"
                    String q = f.optString("qualityLabel", "");
                    height = parseHeight(q);
                }
                if (height <= 0) height = 360;
                if (height > 1080) height = 1080;
                boolean h264 = mime.contains("avc1");
                long bitrate = f.optLong("bitrate", 0);
                // H.264 gets a big bonus; resolution dominates within a codec.
                int score = height * 1000 + (h264 ? 500000 : 0)
                        + (int) Math.min(999, bitrate / 100000);
                if (score > bestScore) {
                    bestScore = score;
                    best = f;
                }
            } catch (Throwable ignored) {}
        }
        return best;
    }

    private static int parseHeight(String label) {
        if (label == null) return 0;
        try {
            java.util.regex.Matcher m =
                    java.util.regex.Pattern.compile("(\\d{3,4})p").matcher(label);
            if (m.find()) return Integer.parseInt(m.group(1));
        } catch (Throwable ignored) {}
        return 0;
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
