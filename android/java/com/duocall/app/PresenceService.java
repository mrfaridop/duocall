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
 * The user can intentionally stop it from the ongoing notification's "Stop"
 * action; that sends the Telegram offline message and disables auto-restart
 * until the app is opened again.
 */
public class PresenceService extends Service {

    public static final String CHANNEL_ID = "duocall_presence_v1";
    private static final int NOTIF_ID = 4713;
    private static final String KEEPALIVE_PREFS = "duocall_keepalive";

    static void start(Context ctx) {
        Context app = ctx.getApplicationContext();
        if (isStopped(app)) return;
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

    /** Called when the user opens the app: clears an intentional stop. */
    static void startFromApp(Context ctx) {
        Context app = ctx.getApplicationContext();
        app.getSharedPreferences(KEEPALIVE_PREFS, Context.MODE_PRIVATE)
                .edit().putBoolean("stopped", false).apply();
        KeepAliveJobService.schedule(app);
        start(app);
    }

    static boolean isStopped(Context ctx) {
        try {
            return ctx.getSharedPreferences(KEEPALIVE_PREFS, Context.MODE_PRIVATE)
                    .getBoolean("stopped", false);
        } catch (Throwable t) {
            return false;
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        Notifications.ensureChannels(this);
        if (!isStopped(this)) KeepAliveJobService.schedule(this);
        try {
            TelegramStatus.onStarted(this);
        } catch (Throwable ignored) {
        }
        try {
            SimCallStatus.init(this);
            SimCallStatus.checkRecent(this);
        } catch (Throwable ignored) {
        }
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
        if (!isStopped(this)) KeepAliveJobService.schedule(this);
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
        if (!isStopped(this)) KeepAliveJobService.schedule(this);
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        // No offline message here: the system can restart us (START_STICKY).
        // The explicit notification "Stop" action sends offline.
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

        Intent stop = new Intent(this, PresenceActionReceiver.class);
        stop.setAction(PresenceActionReceiver.ACTION_STOP);
        PendingIntent stopPi = PendingIntent.getBroadcast(this, 41, stop, piFlags);

        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            b = new Notification.Builder(this, CHANNEL_ID);
        } else {
            b = new Notification.Builder(this);
        }
        b.setContentTitle("DuoCall active")
                .setContentText("SIM call alerts + Telegram online")
                .setSmallIcon(android.R.drawable.ic_menu_compass)
                .setOngoing(true)
                .setShowWhen(false)
                .setContentIntent(openPi)
                .addAction(new Notification.Action.Builder(
                        android.R.drawable.ic_menu_close_clear_cancel, "Stop", stopPi).build());
        return b.build();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
