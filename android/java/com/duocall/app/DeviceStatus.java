package com.duocall.app;

import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.BatteryManager;
import android.os.Build;

import java.util.Locale;

/**
 * Small helpers shared by MQTT presence and the Telegram /status command.
 *
 * Battery is read from the ACTION_BATTERY_CHANGED sticky broadcast, which needs
 * no permission and works from the always-on service even when the WebView is
 * suspended. The BatteryManager property is a fallback for unusual ROMs.
 */
final class DeviceStatus {
    private DeviceStatus() {}

    /** Human-friendly device name, e.g. "Pixel 7" or "Samsung Galaxy A54". */
    static String name() {
        String maker = Build.MANUFACTURER == null ? "" : Build.MANUFACTURER.trim();
        String model = Build.MODEL == null ? "" : Build.MODEL.trim();
        if (model.isEmpty()) return maker.isEmpty() ? "Android device" : maker;
        if (maker.isEmpty()) return model;
        if (model.toLowerCase(Locale.US).startsWith(maker.toLowerCase(Locale.US))) return model;
        return maker + " " + model;
    }

    /** Battery percentage 0-100, or -1 if the device does not report one. */
    static int batteryPct(Context ctx) {
        try {
            Intent battery = ctx.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (battery != null) {
                int level = battery.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
                int scale = battery.getIntExtra(BatteryManager.EXTRA_SCALE, -1);
                if (level >= 0 && scale > 0) {
                    return Math.max(0, Math.min(100, Math.round(level * 100f / scale)));
                }
            }
        } catch (Throwable ignored) {
        }
        try {
            BatteryManager bm = (BatteryManager) ctx.getSystemService(Context.BATTERY_SERVICE);
            if (bm != null) {
                int pct = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
                if (pct >= 0 && pct <= 100) return pct;
            }
        } catch (Throwable ignored) {
        }
        return -1;
    }

    /** True while the phone is plugged in (AC / USB / wireless). */
    static boolean charging(Context ctx) {
        try {
            Intent battery = ctx.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (battery != null) {
                return battery.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0;
            }
        } catch (Throwable ignored) {
        }
        return false;
    }

    /** Minimal JSON string escaping for device names placed in MQTT payloads. */
    static String json(String s) {
        if (s == null) return "";
        StringBuilder b = new StringBuilder(s.length() + 8);
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '"' || c == '\\') b.append('\\').append(c);
            else if (c < 0x20) b.append(' ');
            else b.append(c);
        }
        return b.toString();
    }
}
