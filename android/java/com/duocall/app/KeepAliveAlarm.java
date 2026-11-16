package com.duocall.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

/**
 * Exact alarm watchdog for the always-on service.
 *
 * JobScheduler (KeepAliveJobService) is only a best-effort watchdog: the system
 * may defer it for a long time, and an OEM "Boost"/RAM cleaner makes that
 * worse. An exact alarm lives in the system's alarm queue, survives the app
 * process being killed, and is allowed to start a foreground service, so the
 * presence notification comes back within seconds/minutes without the user
 * opening the app.
 *
 * Every fire re-arms the next one; nothing ever re-schedules from the service
 * itself, so this cannot turn into the restart loop that v1.4.23 fixed.
 */
final class KeepAliveAlarm {

    static final long PERIOD_MS = 15L * 60L * 1000L;
    /** How quickly to come back right after the service was destroyed. */
    static final long QUICK_MS = 3000L;

    private static final int REQ = 4715;

    private KeepAliveAlarm() {
    }

    static void schedule(Context ctx) {
        schedule(ctx, PERIOD_MS);
    }

    static void schedule(Context ctx, long delayMs) {
        try {
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;
            PendingIntent pi = pending(ctx);
            long at = System.currentTimeMillis() + Math.max(1000L, delayMs);
            try {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            } catch (SecurityException se) {
                // Android 12+ without SCHEDULE_EXACT_ALARM: an inexact alarm
                // still brings the service back, just later.
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            }
        } catch (Throwable ignored) {
        }
    }

    static void cancel(Context ctx) {
        try {
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            if (am != null) {
                am.cancel(pending(ctx));
            }
        } catch (Throwable ignored) {
        }
    }

    private static PendingIntent pending(Context ctx) {
        Intent i = new Intent(ctx, KeepAliveAlarmReceiver.class);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getBroadcast(ctx, REQ, i, flags);
    }
}
