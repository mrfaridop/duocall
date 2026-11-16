package com.duocall.app;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/**
 * Always-on background service.
 *
 * Runs as a low-importance foreground service with START_STICKY, is restarted
 * after a reboot by BootReceiver and is watched by KeepAliveJobService. It is
 * intentionally NOT stopped when the user swipes the app out of Recents, so
 * SIM call broadcasts and Telegram presence keep working.
 *
 * The notification intentionally has no action buttons; stop the app with
 * Android Settings > Force stop or uninstall it.
 *
 * The service also owns the native ntfy call listener. It keeps the web-call
 * push topic open in the background, so an incoming DuoCall still rings after
 * the WebView has been destroyed by a Recents swipe.
 */
public class PresenceService extends Service {

    public static final String CHANNEL_ID = "duocall_presence_v1";
    private static final int NOTIF_ID = 4713;

    /* The service lives in this very process, so a static flag is enough to
       skip redundant startForegroundService() calls (each one is a binder
       round trip to ActivityManager on the main thread). */
    private static volatile boolean sRunning = false;

    static void start(Context ctx) {
        if (sRunning) return;
        Context app = ctx.getApplicationContext();
        Intent i = new Intent(app, PresenceService.class);
        try {
            if (Build.VERSION.SDK_INT >= 26) {
                app.startForegroundService(i);
            } else {
                app.startService(i);
            }
        } catch (Throwable t) {
            try {
                app.startService(i);
            } catch (Throwable ignored) {
            }
        }
    }

    /** Live state for JS diagnostics: is the service still running in this process? */
    static boolean isRunning() {
        return sRunning;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        Notifications.ensureChannels(this);
        KeepAliveJobService.schedule(this);
        KeepAliveAlarm.schedule(this);
        try {
            TelegramStatus.onStarted(this);
        } catch (Throwable ignored) {
        }
        try {
            SimCallStatus.init(this);
            SimCallStatus.checkRecent(this);
        } catch (Throwable ignored) {
        }
        try {
            NtfyCallListener.start(this);
        } catch (Throwable ignored) {
        }
        try {
            NativePresence.start(this);
        } catch (Throwable ignored) {
        }
        sRunning = true;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notification n = buildNotification();
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            } else {
                startForeground(NOTIF_ID, n);
            }
        } catch (Throwable t) {
            try {
                startForeground(NOTIF_ID, n);
            } catch (Throwable ignored) {
            }
        }
        KeepAliveJobService.schedule(this);
        return START_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // Do not stop and do not send offline when the user swipes the task
        // away: the app must stay active. Only a web call that was running in
        // the destroyed WebView is finalised.
        try {
            CallStatus.onCallEnded(this);
        } catch (Throwable ignored) {
        }
        try {
            MainActivity.markTaskRemoved();
        } catch (Throwable ignored) {
        }
        KeepAliveJobService.schedule(this);
        KeepAliveAlarm.schedule(this, KeepAliveAlarm.QUICK_MS);
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        sRunning = false;
        // No offline message here: the system can restart us (START_STICKY).
        try {
            NtfyCallListener.stop();
        } catch (Throwable ignored) {
        }
        try {
            NativePresence.stop();
        } catch (Throwable ignored) {
        }
        try {
            CallRinger.stop();
        } catch (Throwable ignored) {
        }
        // If an OEM cleaner killed us, come back in a few seconds instead of
        // waiting for the 15-minute watchdog.
        try {
            KeepAliveAlarm.schedule(this, KeepAliveAlarm.QUICK_MS);
        } catch (Throwable ignored) {
        }
        super.onDestroy();
    }

    private Notification buildNotification() {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);

        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent openPi = PendingIntent.getActivity(this, 40, open, piFlags);

        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            b = new Notification.Builder(this, CHANNEL_ID);
        } else {
            b = new Notification.Builder(this);
        }
        b.setContentTitle("DuoCall active")
                .setSmallIcon(android.R.drawable.ic_menu_compass)
                .setOngoing(true)
                .setShowWhen(false)
                .setContentIntent(openPi);
        return b.build();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
