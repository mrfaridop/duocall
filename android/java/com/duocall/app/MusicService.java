package com.duocall.app;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

/**
 * Foreground service for YouTube/radio playback. Keeps the WebView process
 * alive and holds a partial wake lock so audio keeps playing with the screen off.
 *
 * This is separate from CallService on purpose: CallService is a microphone
 * foreground service, while media playback needs the mediaPlayback type on
 * Android 14+.
 */
public class MusicService extends Service {

    public static final String CHANNEL_ID = "duocall_music";
    private static final int NOTIF_ID = 4713;
    private static final long WAKE_LOCK_TIMEOUT_MS = 12L * 60L * 60L * 1000L; // 12h safety cap

    private static volatile MusicService sInstance;
    private static String sTitle = "DuoCall music";
    private static String sArtist = "Screen off pe music chal raha hai";

    private PowerManager.WakeLock wakeLock;

    /** Called from the WebView bridge; only refreshes text, never touches playback. */
    public static void updateMeta(android.content.Context context, String title, String artist) {
        sTitle = title == null || title.trim().isEmpty() ? "DuoCall music" : title.trim();
        sArtist = artist == null || artist.trim().isEmpty()
                ? "Screen off pe music chal raha hai"
                : artist.trim();
        MusicService svc = sInstance;
        if (svc != null) {
            try {
                ((android.app.NotificationManager) context.getSystemService(NOTIFICATION_SERVICE))
                        .notify(NOTIF_ID, svc.buildNotification());
            } catch (Throwable ignored) {
            }
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        sInstance = this;
        Notifications.ensureChannels(this);
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        if (pm != null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "DuoCall:music");
            wakeLock.setReferenceCounted(false);
            try {
                wakeLock.acquire(WAKE_LOCK_TIMEOUT_MS);
            } catch (Exception ignored) {
            }
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notification n = buildNotification();
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIF_ID, n);
            }
        } catch (Throwable t) {
            try {
                startForeground(NOTIF_ID, n);
            } catch (Throwable ignored) {
            }
        }
        return START_NOT_STICKY;
    }

    private Notification buildNotification() {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);

        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent pi = PendingIntent.getActivity(this, 30, open, piFlags);

        // Notification action buttons use Broadcast (not Activity) so the app
        // does NOT open when play/pause/prev/next is tapped from the
        // notification shade — MusicActionReceiver handles it in background.
        Intent pause = new Intent(this, MusicActionReceiver.class);
        pause.putExtra("action", "pause");
        PendingIntent pausePi = PendingIntent.getBroadcast(this, 31, pause, piFlags);

        Intent play = new Intent(this, MusicActionReceiver.class);
        play.putExtra("action", "play");
        PendingIntent playPi = PendingIntent.getBroadcast(this, 32, play, piFlags);

        Intent prev = new Intent(this, MusicActionReceiver.class);
        prev.putExtra("action", "prev");
        PendingIntent prevPi = PendingIntent.getBroadcast(this, 33, prev, piFlags);

        Intent next = new Intent(this, MusicActionReceiver.class);
        next.putExtra("action", "next");
        PendingIntent nextPi = PendingIntent.getBroadcast(this, 34, next, piFlags);

        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            b = new Notification.Builder(this, CHANNEL_ID);
        } else {
            b = new Notification.Builder(this);
        }
        b.setContentTitle(sTitle)
                .setContentText(sArtist)
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setOngoing(true)
                .setShowWhen(false)
                .setCategory(Notification.CATEGORY_TRANSPORT)
                .setContentIntent(pi)
                .setStyle(new Notification.MediaStyle()
                        .setShowActionsInCompactView(0, 1, 2))
                .addAction(new Notification.Action.Builder(
                        android.R.drawable.ic_media_previous, "", prevPi).build())
                .addAction(new Notification.Action.Builder(
                        android.R.drawable.ic_media_pause, "", pausePi).build())
                .addAction(new Notification.Action.Builder(
                        android.R.drawable.ic_media_next, "", nextPi).build());
        return b.build();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        try {
            stopSelf();
        } catch (Throwable ignored) {
        }
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        sInstance = null;
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Exception ignored) {
        }
        try {
            stopForeground(true);
        } catch (Exception ignored) {
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
