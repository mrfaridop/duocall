package com.duocall.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

import org.json.JSONObject;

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
    private static volatile android.content.Context appContext = null;

    private static volatile boolean partnerOnline = false;
    private static volatile boolean pushedOnce = false;
    private static volatile String partnerDeviceKey = "";
    private static volatile long partnerSeenAt = 0L;
    private static volatile long lastSeenMessageAt = 0L;
    private static volatile long subscribeGraceUntil = 0L;
    private static volatile boolean gotPartnerState = false;
    private static volatile long lastOnlinePublishAt = 0L;
    private static volatile String lastError = "";

    /* Per-device details learned from presence payloads, used by /status.
       Keyed by sanitized deviceKey. Guarded by DEVICES_LOCK. */
    private static final Object DEVICES_LOCK = new Object();
    private static final java.util.LinkedHashMap<String, DeviceInfo> DEVICES =
            new java.util.LinkedHashMap<>();

    /** Snapshot of one device as reported over MQTT presence. */
    static final class DeviceInfo {
        final String key;
        String name = "";
        int battery = -1;
        boolean charging = false;
        boolean online = false;
        long seenAt = 0L;
        String role = "";

        DeviceInfo(String key) {
            this.key = key;
        }
    }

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
        appContext = app;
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
            String will = "{\"online\":false,\"deviceId\":\"" + key
                    + "\",\"name\":\"" + DeviceStatus.json(DeviceStatus.name()) + "\"}";

            mqtt = new MqttMini(MQTT_HOSTS, MQTT_PORT, clientId, ownTopic, will,
                    new MqttMini.Listener() {
                        @Override
                        public void onConnected() {
                            if (!running || gen != generation) return;
                            try {
                                mqtt.publish(pfx + deviceKey, onlinePayload(), true);
                                lastOnlinePublishAt = System.currentTimeMillis();
                                recordSelf();
                                // "#" covers both presence (p/) and call push (c/).
                                mqtt.subscribe(pfx + "#");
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
        synchronized (DEVICES_LOCK) {
            DEVICES.clear();
        }
    }

    /** The sanitized key of this install, used to de-duplicate /status replies. */
    static String selfDeviceKey() {
        return deviceKey;
    }

    /**
     * Elect one device to answer /status so both phones don't reply with the
     * same report. The lexicographically smallest ONLINE device key wins; every
     * device in the room sees the same retained state, so all agree on the winner.
     */
    static boolean isStatusResponder() {
        String best = null;
        synchronized (DEVICES_LOCK) {
            for (DeviceInfo d : DEVICES.values()) {
                if (!d.online) continue;
                if (best == null || d.key.compareTo(best) < 0) best = d.key;
            }
        }
        // If nobody is online yet, let this device answer rather than stay silent.
        return best == null || best.equals(deviceKey);
    }

    /**
     * Build a human-readable snapshot of every device seen in this room, sorted
     * by name. Used only by the Telegram /status command.
     */
    static String statusSnapshot(Context ctx) {
        List<DeviceInfo> list = new ArrayList<>();
        synchronized (DEVICES_LOCK) {
            list.addAll(DEVICES.values());
        }
        // Ensure our own live state is included even if MQTT is still connecting.
        if (appContext != null && !deviceKey.isEmpty()) {
            boolean haveSelf = false;
            for (DeviceInfo d : list) if (d.key.equals(deviceKey)) haveSelf = true;
            if (!haveSelf) {
                DeviceInfo self = new DeviceInfo(deviceKey);
                self.name = DeviceStatus.name();
                self.battery = DeviceStatus.batteryPct(appContext);
                self.charging = DeviceStatus.charging(appContext);
                self.role = role;
                self.online = true;
                self.seenAt = System.currentTimeMillis();
                list.add(self);
            }
        }
        java.util.Collections.sort(list, (a, b) -> {
            String an = a.name == null ? "" : a.name;
            String bn = b.name == null ? "" : b.name;
            int c = an.compareToIgnoreCase(bn);
            return c != 0 ? c : a.key.compareTo(b.key);
        });

        long now = System.currentTimeMillis();
        StringBuilder sb = new StringBuilder();
        if (list.isEmpty()) {
            sb.append("\uD83D\uDCF1 DuoCall status\n\nNo devices have connected yet. "
                    + "Open DuoCall on a phone once to register it.");
            return sb.toString();
        }
        String stamp = new java.text.SimpleDateFormat("dd MMM, h:mm a", Locale.US)
                .format(new java.util.Date());
        sb.append("\uD83D\uDCF1 DuoCall devices (").append(list.size()).append(")")
                .append(" \u00B7 ").append(stamp).append("\n");
        for (int i = 0; i < list.size(); i++) {
            DeviceInfo d = list.get(i);
            String name = (d.name == null || d.name.isEmpty())
                    ? ("Device " + d.key) : d.name;
            sb.append("\n").append(i + 1).append(". ")
                    .append(d.online ? "\uD83D\uDFE2" : "\uD83D\uDD34")
                    .append(" ").append(name);
            if (d.battery >= 0) {
                sb.append(" \u00B7 ").append(d.battery).append("%");
                if (d.charging) sb.append(" \u26A1");
            }
            sb.append("\n   ").append(d.online ? "online" : "offline")
                    .append(" \u00B7 seen ").append(ago(now, d.seenAt));
        }
        return sb.toString();
    }

    static boolean isPartnerOnline() {
        return partnerOnline;
    }

    static boolean isRunning() {
        return running;
    }

    /**
     * Publish an incoming-call push to the callee's MQTT topic. Called from the
     * JS bridge (DuoCallNative.publishMqttCall) with the ntfy-style JSON body.
     * Returns true if the message was actually handed to a connected broker.
     */
    static boolean publishCall(String targetRole, String payloadJson) {
        MqttMini m = mqtt;
        if (!running || m == null || !m.isConnected() || prefix.isEmpty()) return false;
        if (targetRole == null || (!"user1".equals(targetRole) && !"user2".equals(targetRole))) {
            return false;
        }
        try {
            return m.publish(prefix + "c/" + targetRole, payloadJson, false);
        } catch (Throwable t) {
            return false;
        }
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
                    recordSelf();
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
        String rest = topic.substring(prefix.length()); // "p/<key>" or "c/<role>"

        // Incoming-call push over MQTT (alternative to ntfy.sh).
        if (rest.startsWith("c/")) {
            try {
                MqttCall.handle(appContext, new org.json.JSONObject(payload));
            } catch (Throwable ignored) {
            }
            return;
        }

        String who = rest;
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
        recordDevice(who, payload, online, lastSeenMessageAt);
        evaluate(generation);
    }

    /** Parse a presence payload into the per-device map used by /status. */
    private static void recordDevice(String key, String payload, boolean online, long seenAt) {
        JSONObject o = null;
        if (payload != null) {
            try {
                o = new JSONObject(payload);
            } catch (Throwable ignored) {
            }
        }
        synchronized (DEVICES_LOCK) {
            DeviceInfo d = DEVICES.get(key);
            if (d == null) {
                d = new DeviceInfo(key);
                DEVICES.put(key, d);
            }
            if (o != null) {
                String name = o.optString("name", "");
                if (!name.isEmpty()) d.name = name;
                if (o.has("bat")) d.battery = o.optInt("bat", -1);
                d.charging = o.optBoolean("chg", false);
                d.role = o.optString("role", d.role);
            }
            d.online = online;
            d.seenAt = seenAt;
        }
    }

    /** Record this device's own live state so /status includes us too. */
    private static void recordSelf() {
        if (appContext == null) return;
        synchronized (DEVICES_LOCK) {
            DeviceInfo d = DEVICES.get(deviceKey);
            if (d == null) {
                d = new DeviceInfo(deviceKey);
                DEVICES.put(deviceKey, d);
            }
            d.name = DeviceStatus.name();
            d.battery = DeviceStatus.batteryPct(appContext);
            d.charging = DeviceStatus.charging(appContext);
            d.role = role;
            d.online = true;
            d.seenAt = System.currentTimeMillis();
        }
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
        // Include identity + battery so any device in the room can build a
        // complete /status report from the retained presence messages alone.
        int bat = appContext == null ? -1 : DeviceStatus.batteryPct(appContext);
        boolean chg = appContext != null && DeviceStatus.charging(appContext);
        String name = DeviceStatus.name();
        return "{\"online\":true,\"deviceId\":\"" + deviceKey
                + "\",\"name\":\"" + DeviceStatus.json(name) + "\""
                + ",\"bat\":" + bat
                + ",\"chg\":" + (chg ? "true" : "false")
                + ",\"role\":\"" + role + "\",\"ts\":" + System.currentTimeMillis() + "}";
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
