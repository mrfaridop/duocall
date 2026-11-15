package com.duocall.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.Set;

/**
 * Native background listener for DuoCall web calls.
 *
 * The web app publishes an ntfy message to the callee's topic whenever a web
 * call starts. A WebView's service worker cannot be relied on after Android
 * destroys the WebView, so this listener keeps an SSE connection to the same
 * topics inside the always-on foreground service.
 *
 * The listener subscribes to BOTH role topics (user1 + user2) for the room, so
 * a call still arrives even when both phones accidentally selected the same
 * role. The caller includes the target role + device id in the payload; the
 * listener ignores its own messages and only rings when the web app cannot
 * handle it (WebView gone, or the call targets the other role).
 */
final class NtfyCallListener {

    private static final String TAG = "DuoCallNtfy";
    private static final String PREFS = "duocall_native_push";
    private static final String KEY_ROOM = "room";
    private static final String KEY_ROLE = "role";
    private static final String KEY_DEVICE_ID = "device_id";
    private static final String KEY_LAST_PREFIX = "last_time_";
    private static final long STALE_MS = 90000L;
    private static final int READ_TIMEOUT_MS = 60000;
    private static final int MAX_SEEN = 40;

    private static final Object LOCK = new Object();
    private static final Set<String> seen = new LinkedHashSet<String>();

    private static Thread worker;
    private static volatile boolean running;
    private static volatile long generation;

    private static volatile String activeRoomKey = "";
    private static volatile String activeRole = "";
    private static volatile String activeDeviceId = "";
    private static volatile String[] activeTopics = new String[0];

    private NtfyCallListener() {
    }

    static void start(Context ctx) {
        final Context app = ctx.getApplicationContext();
        SharedPreferences p = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        start(app, p.getString(KEY_ROOM, ""), p.getString(KEY_ROLE, ""), p.getString(KEY_DEVICE_ID, ""));
    }

    /**
     * (Re)start listening to both role topics for the given room.
     *
     * @param roomKey current room key
     * @param role    this device's own role ("user1" or "user2")
     * @param deviceId persistent device id used to ignore self-sent pushes
     */
    static void start(Context ctx, String roomKey, String role, String deviceId) {
        final Context app = ctx.getApplicationContext();
        final String[] topics = new String[] {
                topicFor(roomKey, "user1"),
                topicFor(roomKey, "user2")
        };
        synchronized (LOCK) {
            if (topics[0].isEmpty() || topics[1].isEmpty()) {
                stopLocked();
                return;
            }
            if (worker != null && worker.isAlive()
                    && activeRoomKey.equals(roomKey)
                    && Arrays.equals(activeTopics, topics)) {
                activeRole = role != null ? role : "";
                activeDeviceId = deviceId != null ? deviceId : "";
                return;
            }
            stopLocked();
            activeRoomKey = roomKey;
            activeRole = role != null ? role : "";
            activeDeviceId = deviceId != null ? deviceId : "";
            activeTopics = topics;
            running = true;
            final long gen = ++generation;
            worker = new Thread(() -> listen(app, topics, gen), "duocall-ntfy");
            worker.setDaemon(true);
            worker.start();
        }
    }

    static void stop() {
        synchronized (LOCK) {
            stopLocked();
        }
    }

    /**
     * Compute the ntfy topic for a room + role, matching the web app's
     * getPushTopic() (SHA-256 of "duocall-push-v1:<room>:<role>", first 16
     * bytes hex, prefixed with "duocall2-").
     */
    static String topicFor(String roomKey, String role) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] hash = md.digest(
                    ("duocall-push-v1:" + roomKey + ":" + role).getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder("duocall2-");
            for (int i = 0; i < 16; i++) {
                sb.append(String.format("%02x", hash[i] & 0xff));
            }
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    static String room(Context c) {
        SharedPreferences p = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        return p.getString(KEY_ROOM, "");
    }

    static String role(Context c) {
        SharedPreferences p = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        return p.getString(KEY_ROLE, "");
    }

    static String deviceId(Context c) {
        SharedPreferences p = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        return p.getString(KEY_DEVICE_ID, "");
    }

    static void setContext(Context c, String roomKey, String role, String deviceId) {
        SharedPreferences.Editor e = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit();
        e.putString(KEY_ROOM, roomKey == null ? "" : roomKey);
        e.putString(KEY_ROLE, role == null ? "" : role);
        e.putString(KEY_DEVICE_ID, deviceId == null ? "" : deviceId);
        e.apply();
    }

    private static void stopLocked() {
        running = false;
        activeRoomKey = "";
        activeRole = "";
        activeDeviceId = "";
        activeTopics = new String[0];
        generation++;
        Thread t = worker;
        worker = null;
        if (t != null) {
            t.interrupt();
        }
        synchronized (seen) {
            seen.clear();
        }
    }

    private static void listen(Context app, String[] topics, long gen) {
        long backoff = 1000L;
        String topicParam = android.text.TextUtils.join(",", topics);
        while (running && gen == generation) {
            HttpURLConnection c = null;
            try {
                String url = "https://ntfy.sh/"
                        + URLEncoder.encode(topicParam, "UTF-8")
                        + "/sse?since=" + since(app);
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setRequestProperty("Accept", "text/event-stream");
                c.setRequestProperty("Cache-Control", "no-cache");
                c.setConnectTimeout(15000);
                c.setReadTimeout(READ_TIMEOUT_MS);

                int code = c.getResponseCode();
                if (code != 200) {
                    throw new IOException("ntfy HTTP " + code);
                }
                backoff = 1000L;

                BufferedReader reader = new BufferedReader(
                        new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8));
                String line;
                while (running && gen == generation && (line = reader.readLine()) != null) {
                    if (!running || gen != generation) {
                        break;
                    }
                    if (!line.startsWith("data:")) {
                        continue;
                    }
                    String data = line.substring(5).trim();
                    if (data.isEmpty()) {
                        continue;
                    }
                    try {
                        handleMessage(app, data, gen);
                    } catch (Throwable t) {
                        Log.w(TAG, "Bad ntfy message", t);
                    }
                }
            } catch (Throwable t) {
                if (!running || gen != generation) {
                    break;
                }
                Log.w(TAG, "ntfy stream disconnected: " + t.getMessage());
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
            try {
                Thread.sleep(backoff);
            } catch (InterruptedException e) {
                break;
            }
            backoff = Math.min(backoff * 2L, 60000L);
        }
    }

    private static long since(Context c) {
        long last = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getLong(KEY_LAST_PREFIX + activeRoomKey, 0L);
        long now = System.currentTimeMillis() / 1000L;
        long since = now - 120L;
        if (last > 0L) {
            long candidate = last + 1L;
            if (candidate > since) {
                since = candidate;
            }
            if (since > now) {
                since = now;
            }
        }
        return since;
    }

    private static void saveLast(Context c, long time) {
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit()
                .putLong(KEY_LAST_PREFIX + activeRoomKey, time)
                .apply();
    }

    private static void handleMessage(Context app, String data, long gen)
            throws Exception {
        JSONObject o = new JSONObject(data);
        if (!"message".equals(o.optString("event", "message"))) {
            return;
        }

        String id = o.optString("id", "");
        if (id.isEmpty()) {
            id = o.optString("time", "") + "|" + o.optString("message", "");
        }
        synchronized (seen) {
            if (!seen.add(id)) {
                return;
            }
            while (seen.size() > MAX_SEEN) {
                Iterator<String> it = seen.iterator();
                if (it.hasNext()) {
                    it.next();
                    it.remove();
                }
            }
        }

        long time = o.optLong("time", 0L);
        if (time > 0L) {
            saveLast(app, time);
            if (System.currentTimeMillis() / 1000L - time > STALE_MS / 1000L) {
                return;
            }
        }

        if (!running || gen != generation) {
            return;
        }

        // Ignore a notification this device sent itself.
        String msgDeviceId = o.optString("deviceId", "");
        if (!msgDeviceId.isEmpty() && msgDeviceId.equals(activeDeviceId)) {
            return;
        }

        // The role this call is targeting (the callee's expected role).
        String targetRole = o.optString("targetRole", "");

        // If the WebView is alive the web app handles calls targeted at its own
        // role (it is subscribed to that topic via web push). Only ring when
        // the call targets the OTHER role — in that case the web app is not
        // subscribed and would otherwise miss the call entirely.
        if (MainActivity.hasLiveWebView()) {
            if (targetRole.isEmpty() || targetRole.equals(activeRole)) {
                return;
            }
        }

        String title = o.optString("title", "").trim();
        String message = o.optString("message", "").trim();
        String click = o.optString("click", "").trim();
        if (title.isEmpty()) {
            title = "Incoming DuoCall";
        }
        if (message.isEmpty()) {
            message = "You have an incoming call";
        }
        Notifications.showBackgroundIncoming(app, title, message, click);
    }
}
