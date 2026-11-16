package com.duocall.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/**
 * Native online/offline (presence) tracker.
 *
 * The web app detects presence through a PeerJS data connection. Android
 * suspends/throttles the WebView in the background, so that connection dies and
 * the partner flipped to "offline" within a second or two even though the
 * native service was alive.
 *
 * Presence now runs here, inside the always-on PresenceService, over MQTT:
 *
 *   - connect to a public MQTT broker with a stable client id,
 *   - publish a retained "online" message on our own presence topic,
 *   - register a retained Last-Will "offline" message,
 *   - subscribe to the room's presence prefix and track the partner's state.
 *
 * The broker publishes the Last-Will immediately when the TCP session dies
 * (network loss, process killed, phone rebooted), so offline is real and fast.
 * There are no application-level heartbeats burning a daily message quota; the
 * only periodic message is a 60s "online" refresh that heals the rare case of a
 * late Last-Will after a reconnect.
 */
final class NativePresence {

    private static final String TAG = "DuoCallPresence";
    private static final String PREFS = "duocall_native_push";
    private static final String KEY_ROOM = "room";
    private static final String KEY_ROLE = "role";
    private static final String KEY_DEVICE_ID = "device_id";
    private static final String KEY_PRESENCE_KEY = "presence_device_key";

    private static final String[] MQTT_HOSTS = {
            "broker.emqx.io",
            "broker.hivemq.com",
            "test.mosquitto.org"
    };
    private static final int MQTT_PORT = 1883;

    /** Safety net if a Last-Will is lost by the broker. */
    private static final long STALE_MS = 120000L;
    /** After subscribing, wait this long for the partner's retained state. */
    private static final long SUBSCRIBE_GRACE_MS = 4000L;
    /** Refresh our retained "online" occasionally (also heals late wills). */
    private static final long REFRESH_MS = 60000L;
    private static final long TICK_MS = 1000L;

    private static final Object LOCK = new Object();

    private static MqttMini mqtt;
    private static Thread ticker;
    private static volatile boolean running;
    private static volatile long generation;

    private static volatile String roomKey = "";
    private static volatile String role = "";
    private static volatile String deviceId = "";
    private static volatile String deviceKey = "";
    private static volatile String prefix = "";

    private static volatile boolean partnerOnline = false;
    private static volatile boolean pushedOnce = false;
    private static volatile String partnerDeviceKey = "";
    private static volatile long partnerSeenAt = 0L;
    private static volatile long lastSeenMessageAt = 0L;
    private static volatile long subscribeGraceUntil = 0L;
    private static volatile boolean gotPartnerState = false;
    private static volatile long lastOnlinePublishAt = 0L;
    private static volatile String lastError = "";

    private NativePresence() {
    }

    static void start(Context ctx) {
        Context app = ctx.getApplicationContext();
        SharedPreferences p = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        start(app, p.getString(KEY_ROOM, ""), p.getString(KEY_ROLE, ""),
                p.getString(KEY_DEVICE_ID, ""));
    }

    static void start(Context ctx, String room, String roleValue, String did) {
        final Context app = ctx.getApplicationContext();
        final String rk = room == null ? "" : room.trim();
        final String rl = roleValue == null ? "" : roleValue.trim();
        final String id = did == null ? "" : did.trim();
        if (rk.isEmpty()) {
            synchronized (LOCK) {
                stopLocked();
            }
            return;
        }
        final String hash = roomHash(rk);
        final String key = ensureDeviceKey(app, id);
        if (hash.isEmpty() || key.isEmpty()) {
            synchronized (LOCK) {
                stopLocked();
            }
            return;
        }
        final String pfx = "duocall/" + hash + "/p/";

        synchronized (LOCK) {
            if (running && prefix.equals(pfx) && deviceKey.equals(key)) {
                role = rl;
                deviceId = id;
                return;
            }
            stopLocked();

            roomKey = rk;
            role = rl;
            deviceId = id;
            deviceKey = key;
            prefix = pfx;
            partnerOnline = false;
            pushedOnce = false;
            partnerDeviceKey = "";
            partnerSeenAt = 0L;
            lastSeenMessageAt = 0L;
            subscribeGraceUntil = 0L;
            gotPartnerState = false;
            lastOnlinePublishAt = 0L;
            lastError = "";
            running = true;
            final long gen = ++generation;

            String clientId = "dc" + hash.substring(0, 8) + "-" + key;
            String ownTopic = pfx + key;
            String will = "{\"online\":false,\"deviceId\":\"" + key + "\"}";

            mqtt = new MqttMini(MQTT_HOSTS, MQTT_PORT, clientId, ownTopic, will,
                    new MqttMini.Listener() {
                        @Override
                        public void onConnected() {
                            if (!running || gen != generation) return;
                            try {
                                mqtt.publish(pfx + deviceKey, onlinePayload(), true);
                                lastOnlinePublishAt = System.currentTimeMillis();
                                mqtt.subscribe(pfx + "+");
                                subscribeGraceUntil = System.currentTimeMillis() + SUBSCRIBE_GRACE_MS;
                                gotPartnerState = false;
                                lastError = "";
                            } catch (Throwable t) {
                                lastError = "connect " + t.getMessage();
                            }
                        }

                        @Override
                        public void onMessage(String topic, String payload, boolean retained) {
                            if (!running || gen != generation) return;
                            handleMessage(topic, payload);
                        }

                        @Override
                        public void onDisconnected(String reason) {
                            if (!running || gen != generation) return;
                            lastError = "mqtt " + (reason == null ? "closed" : reason);
                        }
                    });
            mqtt.start();

            ticker = new Thread(() -> tickLoop(gen), "duocall-presence-tick");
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
        MqttMini m = mqtt;
        mqtt = null;
        if (m != null) m.stop();
        Thread t = ticker;
        ticker = null;
        if (t != null) t.interrupt();
        roomKey = "";
        prefix = "";
        deviceKey = "";
        partnerSeenAt = 0L;
        partnerDeviceKey = "";
        partnerOnline = false;
        pushedOnce = false;
        gotPartnerState = false;
    }

    static boolean isPartnerOnline() {
        return partnerOnline;
    }

    static boolean isRunning() {
        return running;
    }

    /** Force an immediate retained "online" refresh (Settings tap retry). */
    static void pingNow() {
        MqttMini m = mqtt;
        if (!running || m == null || !m.isConnected()) return;
        try {
            m.publish(prefix + deviceKey, onlinePayload(), true);
            lastOnlinePublishAt = System.currentTimeMillis();
        } catch (Throwable t) {
            lastError = "ping " + t.getMessage();
        }
    }

    private static void tickLoop(long gen) {
        while (running && gen == generation) {
            try {
                long now = System.currentTimeMillis();
                MqttMini m = mqtt;
                // Refresh our retained "online" so a stale/late Last-Will on the
                // broker cannot leave the partner seeing us offline forever.
                if (m != null && m.isConnected() && now - lastOnlinePublishAt >= REFRESH_MS) {
                    m.publish(prefix + deviceKey, onlinePayload(), true);
                    lastOnlinePublishAt = now;
                }
                // If we subscribed but no retained partner state arrived, the
                // partner has never been online in this room: treat as offline.
                if (!gotPartnerState && subscribeGraceUntil > 0L && now > subscribeGraceUntil) {
                    gotPartnerState = true;
                    partnerSeenAt = 0L;
                }
                // Safety net for a lost Last-Will.
                if (partnerSeenAt > 0L && now - partnerSeenAt > STALE_MS) {
                    partnerSeenAt = 0L;
                }
                evaluate(gen);
            } catch (Throwable t) {
                Log.w(TAG, "presence tick failed", t);
            }
            sleep(TICK_MS);
        }
    }

    private static void handleMessage(String topic, String payload) {
        if (topic == null || !topic.startsWith(prefix)) return;
        String who = topic.substring(prefix.length());
        if (who.isEmpty() || who.indexOf('/') >= 0) return;
        if (who.equals(deviceKey)) return; // our own retained/live message
        lastSeenMessageAt = System.currentTimeMillis();
        boolean online = payload != null && payload.indexOf("\"online\":true") >= 0;
        partnerDeviceKey = who;
        gotPartnerState = true;
        if (online) {
            partnerSeenAt = lastSeenMessageAt;
        } else {
            partnerSeenAt = 0L;
        }
        evaluate(generation);
    }

    private static void evaluate(long gen) {
        if (!running || gen != generation) return;
        boolean online = partnerSeenAt > 0L
                && System.currentTimeMillis() - partnerSeenAt <= STALE_MS;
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

    private static String onlinePayload() {
        return "{\"online\":true,\"deviceId\":\"" + deviceKey
                + "\",\"role\":\"" + role + "\",\"ts\":" + System.currentTimeMillis() + "}";
    }

    /** Stable per-install key, so a restarted app reuses its presence topic. */
    private static String ensureDeviceKey(Context app, String did) {
        String k = sanitize(did);
        if (!k.isEmpty()) return k;
        SharedPreferences p = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String saved = p.getString(KEY_PRESENCE_KEY, "");
        if (saved == null || saved.isEmpty()) {
            saved = MqttMini.randomSuffix();
            p.edit().putString(KEY_PRESENCE_KEY, saved).apply();
        }
        return sanitize(saved);
    }

    private static String sanitize(String s) {
        if (s == null) return "";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < s.length() && sb.length() < 12; i++) {
            char c = s.charAt(i);
            if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')) {
                sb.append(c);
            }
        }
        return sb.toString();
    }

    /** Short, non-reversible room identifier shared by both devices. */
    static String roomHash(String room) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] h = md.digest(("duocall-presence-v2:" + room).getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < 8; i++) {
                sb.append(String.format("%02x", h[i] & 0xff));
            }
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    /** One-line live state for Settings -> push diagnostics. */
    static String debugState() {
        MqttMini m = mqtt;
        long now = System.currentTimeMillis();
        String broker = m == null ? "none" : (m.isConnected() ? m.brokerHost() : "connecting");
        return "presence " + (running ? "ON" : "OFF")
                + " · " + (partnerOnline ? "online" : "offline")
                + " · " + broker
                + " · seen " + ago(now, partnerSeenAt)
                + " · msg " + ago(now, lastSeenMessageAt)
                + (lastError.isEmpty() ? "" : " · err " + lastError);
    }

    private static String ago(long now, long then) {
        if (then <= 0L) return "never";
        long s = Math.max(0L, (now - then) / 1000L);
        return s < 60L ? s + "s ago" : (s / 60L) + "m ago";
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ignored) {
        }
    }
}
