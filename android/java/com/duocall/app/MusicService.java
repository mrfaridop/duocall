package com.duocall.app;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;

import java.io.IOException;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Foreground service for YouTube/radio playback. Keeps the WebView process
 * alive and holds a partial wake lock so audio keeps playing with the screen off.
 *
 * Supports two playback modes:
 * 1. Headless WebView (YouTube embed) - controlled via JS bridge
 * 2. Direct audio stream (MP3/HLS) - MediaPlayer based, works on lock screen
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

    // MediaPlayer for direct audio stream playback (Option B)
    private MediaPlayer mediaPlayer;
    private String currentAudioUrl = null;
    private boolean isMediaPlayerPlaying = false;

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
        if (intent != null) {
            String action = intent.getStringExtra("action");
            String url = intent.getStringExtra("audio_url");
            if (action != null) {
                switch (action) {
                    case "play_direct":
                        if (url != null) {
                            startDirectAudio(url);
                        }
                        break;
                    case "pause_direct":
                        pauseDirectAudio();
                        break;
                    case "stop_direct":
                        stopDirectAudio();
                        break;
                }
            }
        }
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

    /**
     * Start direct audio playback using MediaPlayer (Option B).
     * Works on lock screen without WebView.
     */
    private void startDirectAudio(String url) {
        stopDirectAudio();
        try {
            mediaPlayer = new MediaPlayer();
            mediaPlayer.setAudioAttributes(
                    new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                            .build()
            );
            mediaPlayer.setDataSource(this, Uri.parse(url));
            mediaPlayer.setWakeMode(getApplicationContext(), PowerManager.PARTIAL_WAKE_LOCK);
            mediaPlayer.setOnPreparedListener(mp -> {
                mp.start();
                isMediaPlayerPlaying = true;
                Log.d("MusicService", "Direct audio started playing");
            });
            mediaPlayer.setOnCompletionListener(mp -> {
                isMediaPlayerPlaying = false;
            });
            mediaPlayer.setOnErrorListener((mp, what, extra) -> {
                Log.e("MusicService", "Direct audio error: what=" + what + " extra=" + extra);
                isMediaPlayerPlaying = false;
                return false;
            });
            mediaPlayer.prepareAsync();
            currentAudioUrl = url;
        } catch (IOException e) {
            Log.e("MusicService", "Failed to start direct audio", e);
        }
    }

    private void pauseDirectAudio() {
        if (mediaPlayer != null && isMediaPlayerPlaying) {
            mediaPlayer.pause();
            isMediaPlayerPlaying = false;
        }
    }

    private void stopDirectAudio() {
        if (mediaPlayer != null) {
            try {
                mediaPlayer.stop();
            } catch (Exception ignored) {}
            mediaPlayer.release();
            mediaPlayer = null;
        }
        isMediaPlayerPlaying = false;
        currentAudioUrl = null;
    }

    /**
     * Extract YouTube audio stream URL from embed page HTML.
     * Looks for url_encoded_fmt_stream_map in the page.
     */
    public static String extractYouTubeAudioUrl(String html) {
        if (html == null || html.isEmpty()) return null;
        try {
            // Try to find url_encoded_fmt_stream_map
            Pattern pattern = Pattern.compile("url_encoded_fmt_stream_map\"?:\\s*\"([^\"]+)\"");
            Matcher matcher = pattern.matcher(html);
            if (matcher.find()) {
                String streamMap = matcher.group(1);
                // URL decode the stream map
                streamMap = java.net.URLDecoder.decode(streamMap, "UTF-8");
                // Find the first audio-only or combined stream
                String[] streams = streamMap.split(",");
                for (String stream : streams) {
                    String[] params = stream.split("&");
                    String url = null;
                    String type = null;
                    String quality = null;
                    for (String param : params) {
                        String[] kv = param.split("=", 2);
                        if (kv.length == 2) {
                            switch (kv[0]) {
                                case "url":
                                    url = java.net.URLDecoder.decode(kv[1], "UTF-8");
                                    break;
                                case "type":
                                    type = java.net.URLDecoder.decode(kv[1], "UTF-8");
                                    break;
                                case "quality":
                                    quality = java.net.URLDecoder.decode(kv[1], "UTF-8");
                                    break;
                            }
                        }
                    }
                    if (url != null && type != null) {
                        // Prefer audio-only or webm/mp4
                        if (type.contains("audio") || type.contains("webm") || type.contains("mp4")) {
                            return url;
                        }
                    }
                }
                // If no specific audio found, return first URL
                if (streams.length > 0) {
                    String[] params = streams[0].split("&");
                    for (String param : params) {
                        String[] kv = param.split("=", 2);
                        if (kv.length == 2 && kv[0].equals("url")) {
                            return java.net.URLDecoder.decode(kv[1], "UTF-8");
                        }
                    }
                }
            }
        } catch (Exception e) {
            Log.e("MusicService", "Failed to extract YouTube audio URL", e);
        }
        return null;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        try {
            stopDirectAudio();
        } catch (Throwable ignored) {}
        try {
            stopSelf();
        } catch (Throwable ignored) {}
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        sInstance = null;
        stopDirectAudio();
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Exception ignored) {}
        try {
            stopForeground(true);
        } catch (Exception ignored) {}
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
