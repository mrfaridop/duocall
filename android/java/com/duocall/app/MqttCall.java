package com.duocall.app;

import android.content.Context;

import org.json.JSONObject;

import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.Set;

/**
 * MQTT-based incoming-call push (alternative to ntfy.sh).
 *
 * The web app used to POST "call" / "cancel" messages to ntfy.sh. When the
 * caller is itself the APK, it can publish the very same event over the
 * already-open MQTT presence connection instead — no rate limit, no extra
 * service. This class applies the same ring / cancel / dedup rules so a call
 * is never rung twice if both ntfy and MQTT happen to deliver it.
 *
 * Payload (JSON) matches the ntfy webhook shape so one code path serves both.
 */
final class MqttCall {
    private static final String TAG = "DuoCallMqttCall";
    private static final int MAX_SEEN = 200;

    private static final Set<String> seen = new LinkedHashSet<>();
    private static volatile String ringingCallId = "";
    private static volatile String lastRungCallId = "";
    private static volatile String lastDecision = "idle";

    private MqttCall() {}

    /** Handle a "call" or "cancel" event delivered over MQTT. */
    static void handle(Context app, JSONObject o) {
        if (o == null) return;
        try {
            String kind = o.optString("kind", "call");
            String callId = o.optString("callId", "");

            // Dedup by callId (a retained MQTT message can replay after reconnect).
            String key = kind + "|" + callId;
            synchronized (seen) {
                if (!seen.add(key)) {
                    lastDecision = "dup " + key;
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

            if ("cancel".equals(kind)) {
                lastDecision = "cancel " + (callId.isEmpty() ? "?" : callId);
                if (callId.isEmpty() || ringingCallId.isEmpty() || callId.equals(ringingCallId)) {
                    ringingCallId = "";
                    lastRungCallId = "";
                    try {
                        Notifications.cancelBackgroundIncoming(app);
                        CallRinger.stop();
                    } catch (Throwable ignored) {
                    }
                }
                return;
            }

            // Ignore a call this device sent itself.
            String msgDeviceId = o.optString("deviceId", "");
            String myDeviceId = NtfyCallListener.deviceId(app);
            if (!msgDeviceId.isEmpty() && !myDeviceId.isEmpty() && msgDeviceId.equals(myDeviceId)) {
                lastDecision = "self";
                return;
            }

            // One ring per call — also shared with ntfy via NtfyCallListener.
            if (!callId.isEmpty() && callId.equals(NtfyCallListener.lastRungCallId())) {
                lastDecision = "dup-ntfy " + callId;
                return;
            }
            if (!callId.isEmpty() && callId.equals(lastRungCallId)) {
                lastDecision = "dup " + callId;
                return;
            }

            // Defer to the web UI when it is in front of the user.
            String targetRole = o.optString("targetRole", "");
            if (MainActivity.isUiVisible()) {
                if (targetRole.isEmpty() || targetRole.equals(NtfyCallListener.role(app))) {
                    lastDecision = "ui visible, page handles it";
                    return;
                }
            }

            String title = o.optString("title", "").trim();
            String message = o.optString("message", "").trim();
            String click = o.optString("click", "").trim();
            if (title.isEmpty()) title = "Incoming DuoCall";
            if (message.isEmpty()) message = "You have an incoming call";

            lastRungCallId = callId;
            ringingCallId = callId;
            NtfyCallListener.noteRung(callId);
            lastDecision = "ring " + callId;
            Notifications.showBackgroundIncoming(app, title, message, click);
        } catch (Throwable t) {
            android.util.Log.w(TAG, "handle failed", t);
            lastDecision = "error";
        }
    }

    static String debugState() {
        return "mqtt-call · " + lastDecision
                + " · ringing " + (ringingCallId.isEmpty() ? "none" : ringingCallId);
    }
}
