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
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.Set;

/**
 * Native background listener for DuoCall web calls.
 *
 * The web app already publishes an ntfy message to the callee's topic whenever
 * a web call starts. The WebView's service worker cannot receive that push
 * reliably after Android destroys the WebView, so this listener keeps an SSE
 * connection to the same topic inside the always-on foreground service.
 *
 * When the WebView is gone (Recents swipe, process restart, reboot) a message
 * shows a native incoming-call notification and starts CallRinger. If the
 * WebView is alive the web app handles the call itself, so the native path
 * stays out of the way.
 */
final class NtfyCallListener {

    private static final String TAG = "DuoCallNtfy";
    private static final String PREFS = "duocall_native_push";
    private static final String KEY_TOPIC = "topic";
    private static final String KEY_LAST_PREFIX = "last_time_";
    private static final long STALE_MS = 90000L;
    private static final int READ_TIMEOUT_MS = 60000;
    private static final int MAX_SEEN = 40;

    private static final Object LOCK = new Object();
    private static final Set<String> seen = new LinkedHashSet<String>();

    private static Thread worker;
    private static volatile boolean running;
    private static volatile String activeTopic = "";
    private static volatile long generation;

    private NtfyCallListener() {
    }

    static void start(Context ctx) {
        final Context app = ctx.getApplicationContext();
        final String topic = topic(app);
        synchronized (LOCK) {
            if (topic.isEmpty()) {
                stopLocked();
                return;
            }
            if (worker != null && worker.isAlive() && topic.equals(activeTopic)) {
                return;
            }
            stopLocked();
            activeTopic = topic;
            running = true;
            final long gen = ++generation;
            worker = new Thread(new Runnable() {
                @Override
                public void run() {
                    listen(app, topic, gen);
                }
            }, "duocall-ntfy");
            worker.setDaemon(true);
            worker.start();
        }
    }

    static void stop() {
        synchronized (LOCK) {
            stopLocked();
        }
    }

    static String topic(Context c) {
        SharedPreferences p = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String value = p.getString(KEY_TOPIC, "");
        return value == null ? "" : value;
    }

    static void setTopic(Context c, String topic) {
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_TOPIC, topic)
                .commit();
    }

    private static void stopLocked() {
        running = false;
        activeTopic = "";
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

    private static void listen(Context app, String topic, long gen) {
        long backoff = 1000L;
        while (running && gen == generation && topic.equals(activeTopic)) {
            HttpURLConnection c = null;
            try {
                String url = "https://ntfy.sh/"
                        + URLEncoder.encode(topic, "UTF-8")
                        + "/sse?since=" + since(app, topic);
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
                        new InputStreamReader(c.getInputStream(), "UTF-8"));
                String line;
                while (running && gen == generation && topic.equals(activeTopic)
                        && (line = reader.readLine()) != null) {
                    if (!running || gen != generation || !topic.equals(activeTopic)) {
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
                        handleMessage(app, data, topic, gen);
                    } catch (Throwable t) {
                        Log.w(TAG, "Bad ntfy message", t);
                    }
                }
            } catch (Throwable t) {
                if (!running || gen != generation || !topic.equals(activeTopic)) {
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

            if (!running || gen != generation || !topic.equals(activeTopic)) {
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

    private static long since(Context c, String topic) {
        long last = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getLong(KEY_LAST_PREFIX + topic, 0L);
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

    private static void saveLast(Context c, String topic, long time) {
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit()
                .putLong(KEY_LAST_PREFIX + topic, time)
                .apply();
    }

    private static void handleMessage(Context app, String data, String topic, long gen)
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
            saveLast(app, topic, time);
        }
        if (time > 0L && System.currentTimeMillis() / 1000L - time > STALE_MS / 1000L) {
            return;
        }

        // A stop/restart or role change may have happened while this message
        // was being parsed. Do not ring for a stale listener generation.
        if (!running || gen != generation || !topic.equals(activeTopic)) {
            return;
        }

        // The WebView is still alive, so the web app is already handling this
        // call (and may be ringing in the background). Do not duplicate it.
        if (MainActivity.hasLiveWebView()) {
            return;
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
