package com.duocall.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;

/**
 * Native online/offline (presence) tracker.
 *
 * Why this exists: the web app used to detect the partner's presence through a
 * PeerJS data connection. Android throttles/suspends the WebView while the app
 * is in the background, so that connection dies and the partner showed up as
 * "offline" within a second or two even though the native service was alive.
 *
 * This class runs inside the always-on PresenceService and keeps presence on a
 * dedicated ntfy topic that BOTH phones subscribe to:
 *
 *   publish  — every HEARTBEAT_MS this device posts {"kind":"presence",...}
 *   subscribe— SSE on the same topic, tracks the other device's last heartbeat
 *
 * The partner is "online" while a heartbeat was seen within ONLINE_WINDOW_MS.
 * Results are pushed into the WebView through window.DuoCallNativePresence(),
 * and the JS layer treats the native value as authoritative when available.
 */
final class NativePresence {

    private static final String TAG = "DuoCallPresence";
    private static final String NTFY = "https://ntfy.sh/";
    private static final String PREFS = "duocall_native_push";
    private static final String KEY_ROOM = "room";
    private static final String KEY_ROLE = "role";
    private static final String KEY_DEVICE_ID = "device_id";
    private static final String PRESENCE_ROLE = "presence";

    /** How often this device announces itself. */
    private static final long HEARTBEAT_MS = 10000L;
    /** Partner is online if seen within this window (heartbeat * 2 + slack). */
    private static final long ONLINE_WINDOW_MS = 32000L;
    /** How often the tracker re-evaluates the online state. */
    private static final long TICK_MS = 1000L;
    private static final int READ_TIMEOUT_MS = 60000;

    private static final Object LOCK = new Object();

    private static Thread subscriber;
    private static Thread ticker;
    private static volatile boolean running;
    private static volatile long generation;

    private static volatile String roomKey = "";
    private static volatile String role = "";
    private static volatile String deviceId = "";
    private static volatile String topic = "";

    private static volatile long partnerSeenAt = 0L;
    private static volatile String partnerDeviceId = "";
    private static volatile long lastPublishAt = 0L;
    private static volatile long lastPublishOkAt = 0L;
    private static volatile long forcePingAt = 0L;
    private static volatile long lastConnectAt = 0L;
    private static volatile String lastError = "";

    private static volatile boolean partnerOnline = false;
    private static volatile boolean pushedOnce = false;

    private NativePresence() {
    }

    /** Start from the saved room/role/device id (used by PresenceService). */
    static void start(Context ctx) {
        Context app = ctx.getApplicationContext();
        SharedPreferences p = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        start(app, p.getString(KEY_ROOM, ""), p.getString(KEY_ROLE, ""),
                p.getString(KEY_DEVICE_ID, ""));
    }

    /** (Re)start presence tracking for a room. */
    static void start(Context ctx, String room, String roleValue, String did) {
        final Context app = ctx.getApplicationContext();
        final String rk = room == null ? "" : room.trim();
        final String rl = roleValue == null ? "" : roleValue.trim();
        final String id = did == null ? "" : did.trim();
        final String t = rk.isEmpty() ? "" : NtfyCallListener.topicFor(rk, PRESENCE_ROLE);
        synchronized (LOCK) {
            if (rk.isEmpty() || t.isEmpty()) {
                stopLocked();
                return;
            }
            if (subscriber != null && subscriber.isAlive()
                    && roomKey.equals(rk) && topic.equals(t)) {
                role = rl;
                deviceId = id;
                return;
            }
            stopLocked();
            roomKey = rk;
            role = rl;
            deviceId = id;
            topic = t;
            partnerSeenAt = 0L;
            partnerDeviceId = "";
            lastError = "";
            partnerOnline = false;
            pushedOnce = false;
            running = true;
            final long gen = ++generation;

            subscriber = new Thread(() -> listen(app, t, gen), "duocall-presence-sse");
            subscriber.setDaemon(true);
            subscriber.start();

            ticker = new Thread(() -> tickLoop(t, gen), "duocall-presence-tick");
            ticker.setDaemon(true);
            ticker.start();
        }
    }

    static void stop() {
        synchronized (LOCK) {
            stopLocked();
        }
    }

    private static void stopLocked() {
        running = false;
        generation++;
        Thread s = subscriber;
        subscriber = null;
        if (s != null) s.interrupt();
        Thread t = ticker;
        ticker = null;
        if (t != null) t.interrupt();
        roomKey = "";
        topic = "";
        partnerSeenAt = 0L;
        partnerDeviceId = "";
        partnerOnline = false;
        pushedOnce = false;
    }

    /** Current partner state, queried by the WebView on load/resume. */
    static boolean isPartnerOnline() {
        return partnerOnline;
    }

    /** Publish a heartbeat immediately (Settings "tap retry"). */
    static void pingNow() {
        forcePingAt = System.currentTimeMillis();
    }

    static boolean isRunning() {
        return running;
    }

    private static void tickLoop(String topicValue, long gen) {
        long lastPublish = 0L;
        while (running && gen == generation) {
            long now = System.currentTimeMillis();
            if (now - lastPublish >= HEARTBEAT_MS || forcePingAt > lastPublish) {
                lastPublish = now;
                try {
                    publish(topicValue);
                } catch (Throwable t) {
                    lastError = "publish " + t.getMessage();
                    Log.w(TAG, "presence publish failed", t);
                }
            }
            evaluate(gen);
            sleep(TICK_MS);
        }
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ignored) {
        }
    }

    private static void evaluate(long gen) {
        if (!running || gen != generation) {
            return;
        }
        boolean online = partnerSeenAt > 0L
                && System.currentTimeMillis() - partnerSeenAt <= ONLINE_WINDOW_MS;
        if (!pushedOnce || online != partnerOnline) {
            partnerOnline = online;
            pushedOnce = true;
            pushToWeb(online);
        }
    }

    private static void pushToWeb(final boolean online) {
        try {
            MainActivity.evalJs("window.DuoCallNativePresence&&window.DuoCallNativePresence("
                    + (online ? "true" : "false") + ")");
        } catch (Throwable ignored) {
        }
    }

    private static void publish(String topicValue) throws Exception {
        JSONObject o = new JSONObject();
        o.put("kind", "presence");
        o.put("deviceId", deviceId);
        o.put("role", role);
        o.put("ts", System.currentTimeMillis());
        byte[] body = o.toString().getBytes(StandardCharsets.UTF_8);

        HttpURLConnection c = null;
        try {
            String url = NTFY + URLEncoder.encode(topicValue, "UTF-8");
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setConnectTimeout(10000);
            c.setReadTimeout(15000);
            c.setRequestProperty("Content-Type", "text/plain; charset=utf-8");
            // Lowest priority: presence must never ring or buzz the phone.
            c.setRequestProperty("X-Priority", "min");
            c.setRequestProperty("X-Tags", "satellite");
            try (OutputStream os = c.getOutputStream()) {
                os.write(body);
                os.flush();
            }
            int code = c.getResponseCode();
            lastPublishAt = System.currentTimeMillis();
            if (code >= 200 && code < 300) {
                lastPublishOkAt = lastPublishAt;
                lastError = "";
            } else {
                lastError = "publish HTTP " + code;
            }
        } finally {
            if (c != null) {
                try {
                    c.disconnect();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    private static void listen(Context app, String topicValue, long gen) {
        long backoff = 1000L;
        while (running && gen == generation) {
            HttpURLConnection c = null;
            try {
                String url = NTFY + URLEncoder.encode(topicValue, "UTF-8")
                        + "/sse?since=" + (System.currentTimeMillis() / 1000L - 5L);
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setRequestProperty("Accept", "text/event-stream");
                c.setRequestProperty("Cache-Control", "no-cache");
                c.setConnectTimeout(15000);
                c.setReadTimeout(READ_TIMEOUT_MS);

                int code = c.getResponseCode();
                if (code != 200) {
                    throw new java.io.IOException("ntfy HTTP " + code);
                }
                backoff = 1000L;
                lastConnectAt = System.currentTimeMillis();

                BufferedReader reader = new BufferedReader(
                        new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8));
                String line;
                while (running && gen == generation && (line = reader.readLine()) != null) {
                    if (!line.startsWith("data:")) {
                        continue;
                    }
                    String data = line.substring(5).trim();
                    if (data.isEmpty()) {
                        continue;
                    }
                    try {
                        handleMessage(data, gen);
                    } catch (Throwable t) {
                        Log.w(TAG, "Bad presence message", t);
                    }
                }
            } catch (Throwable t) {
                if (!running || gen != generation) {
                    break;
                }
                lastError = "sse " + t.getMessage();
                Log.w(TAG, "presence stream disconnected: " + t.getMessage());
            } finally {
                if (c != null) {
                    try {
                        c.disconnect();
                    } catch (Throwable ignored) {
                    }
                }
            }
            if (!running || gen != generation) {
                break;
            }
            sleep(backoff);
            backoff = Math.min(backoff * 2L, 30000L);
        }
    }

    private static void handleMessage(String data, long gen) throws Exception {
        JSONObject o = new JSONObject(data);
        if (!"message".equals(o.optString("event", "message"))) {
            return;
        }
        if (!"presence".equals(o.optString("kind", ""))) {
            return;
        }
        String did = o.optString("deviceId", "");
        if (did.isEmpty()) {
            return;
        }
        // Ignore our own heartbeat (ntfy echoes it back on the topic).
        if (!deviceId.isEmpty() && did.equals(deviceId)) {
            return;
        }
        long ts = o.optLong("ts", 0L);
        if (ts <= 0L) {
            ts = o.optLong("time", 0L) * 1000L;
        }
        long now = System.currentTimeMillis();
        // ntfy can replay old messages after a reconnect; never let a stale
        // heartbeat flip the partner online.
        if (ts > 0L && now - ts > ONLINE_WINDOW_MS) {
            return;
        }
        partnerDeviceId = did;
        partnerSeenAt = now;
        evaluate(gen);
    }

    /** One-line live state for Settings -> push diagnostics. */
    static String debugState() {
        long now = System.currentTimeMillis();
        return "presence " + (running ? "ON" : "OFF")
                + (partnerOnline ? " online" : " offline")
                + " · seen " + ago(now, partnerSeenAt)
                + " · tx " + ago(now, lastPublishOkAt)
                + " · sse " + ago(now, lastConnectAt)
                + (lastError.isEmpty() ? "" : " · err " + lastError);
    }

    private static String ago(long now, long then) {
        if (then <= 0L) {
            return "never";
        }
        long s = Math.max(0L, (now - then) / 1000L);
        return s < 60L ? s + "s ago" : (s / 60L) + "m ago";
    }
}
