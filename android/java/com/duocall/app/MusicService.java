package com.duocall.app;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;
import android.widget.RemoteViews;

/**
 * Minimal foreground service for music notifications.
 * Audio playback is handled by the headless WebView (YouTube iframe),
 * not by ExoPlayer. ExoPlayer has been removed.
 */
public class MusicService extends Service {

    public static final String CHANNEL_ID = "duocall_music";
    private static final int NOTIF_ID = 4713;

    @Override
    public void onCreate() {
        super.onCreate();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIF_ID, buildNotification(),
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else {
            startForeground(NOTIF_ID, buildNotification());
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        try {
            stopForeground(true);
        } catch (Throwable ignored) {
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private Notification buildNotification() {
        // NO content intent — tapping the notification does NOT open MainActivity
        // on lock screen. Only media controls (Play/Pause/Next/Prev) appear.
        Intent playIntent = new Intent(this, MainActivity.class);
        playIntent.putExtra("native_action", "music_play");
        PendingIntent playPi = PendingIntent.getBroadcast(this, 10, playIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent pauseIntent = new Intent(this, MainActivity.class);
        pauseIntent.putExtra("native_action", "music_pause");
        PendingIntent pausePi = PendingIntent.getBroadcast(this, 11, pauseIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent nextIntent = new Intent(this, MainActivity.class);
        nextIntent.putExtra("native_action", "music_next");
        PendingIntent nextPi = PendingIntent.getBroadcast(this, 12, nextIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent prevIntent = new Intent(this, MainActivity.class);
        prevIntent.putExtra("native_action", "music_prev");
        PendingIntent prevPi = PendingIntent.getBroadcast(this, 13, prevIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            b = new Notification.Builder(this, CHANNEL_ID);
        } else {
            b = new Notification.Builder(this);
        }
        return b.setContentTitle("DuoCall music")
                .setContentText("Background music active")
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setOngoing(true)
                .setShowWhen(false)
                .addAction(new Notification.Action.Builder(
                        android.R.drawable.ic_media_previous, "Previous", prevPi).build())
                .addAction(new Notification.Action.Builder(
                        android.R.drawable.ic_media_pause, "Pause", pausePi).build())
                .addAction(new Notification.Action.Builder(
                        android.R.drawable.ic_media_next, "Next", nextPi).build())
                .build();
    }
}
