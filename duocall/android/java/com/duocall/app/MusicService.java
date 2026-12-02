package com.duocall.app;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;
import android.view.Surface;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Foreground music service with native MediaPlayer playback.
 *
 * Audio comes from a direct YouTube stream URL resolved on the device by
 * YouTubeResolver, so it keeps playing with the screen off / app in background
 * — the headless WebView iframe is no longer the audio source.
 */
public class MusicService extends Service {

    public static final String CHANNEL_ID = "duocall_music";
    private static final int NOTIF_ID = 4713;
    private static final String TAG = "MusicService";

    public static final String ACTION_PLAY = "dc_play";
    public static final String ACTION_PAUSE = "dc_pause";
    public static final String ACTION_RESUME = "dc_resume";
    public static final String ACTION_STOP = "dc_stop";
    public static final String ACTION_SEEK = "dc_seek";
    public static final String ACTION_VOLUME = "dc_volume";

    private static volatile MusicService sInstance;

    private final ExecutorService resolver = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private MediaPlayer player;
    private volatile Surface attachedSurface;
    private MediaSession mediaSession;
    private PowerManager.WakeLock wakeLock;
    private AudioManager audioManager;

    private volatile String videoId = "";
    private volatile String title = "DuoCall music";
    private volatile String artist = "Background playback";
    private volatile String status = "Idle";
    private volatile int startMs = 0;
    private volatile int volume = 100;
    private volatile boolean muted = false;
    private final AtomicBoolean focusGranted = new AtomicBoolean(false);
    private volatile String lastError = null;

    public static boolean isPlaying() {
        MusicService s = sInstance;
        if (s == null) return false;
        try {
            MediaPlayer p = s.player;
            return p != null && p.isPlaying();
        } catch (Throwable t) {
            return false;
        }
    }

    /** Last MediaPlayer error string, or null if none. Readable from UI activity. */
    public static String getLastError() {
        MusicService s = sInstance;
        return s != null ? s.lastError : null;
    }

    public static String getStateJson() {
        MusicService s = sInstance;
        boolean playing = isPlaying();
        int position = 0;
        int duration = 0;
        if (s != null) {
            try {
                MediaPlayer p = s.player;
                if (p != null) {
                    position = p.getCurrentPosition();
                    duration = p.getDuration();
                }
            } catch (Throwable ignored) {}
        }
        return "{\"playing\":" + playing
                + ",\"time\":" + (position / 1000.0)
                + ",\"duration\":" + (duration / 1000.0)
                + ",\"status\":\"" + safe(s == null ? "Idle" : s.status) + "\""
                + (s != null && s.lastError != null ? ",\"error\":\"" + safe(s.lastError) + "\"" : "")
                + "}";
    }

    private static String safe(String s) {
        if (s == null) return "";
        return s.replace("\\", "\\\\").replace("\"", "\\\"");
    }

    /** DuoCall's own player activity attaches its SurfaceView here. */
    public static void attachSurface(final Surface surface) {
        final MusicService s = sInstance;
        if (s == null || surface == null) return;
        s.main.post(new Runnable() {
            @Override public void run() {
                s.attachedSurface = surface;
                if (s.player != null) {
                    try { s.player.setSurface(surface); } catch (Throwable ignored) {}
                }
            }
        });
    }

    public static void detachSurface(final Surface surface) {
        final MusicService s = sInstance;
        if (s == null) return;
        s.main.post(new Runnable() {
            @Override public void run() {
                if (s.attachedSurface == surface) s.attachedSurface = null;
                if (s.player != null) {
                    try { s.player.setSurface(null); } catch (Throwable ignored) {}
                }
            }
        });
    }

    @Override
    public void onCreate() {
        super.onCreate();
        sInstance = this;
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        acquireWakeLock();
        setupMediaSession();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startForegroundNotification();
        if (intent != null) {
            String action = intent.getStringExtra("action");
            if (ACTION_PLAY.equals(action)) {
                String id = intent.getStringExtra("video_id");
                String url = intent.getStringExtra("stream_url");
                title = intent.getStringExtra("title") == null ? "DuoCall music" : intent.getStringExtra("title");
                artist = intent.getStringExtra("artist") == null ? "Background playback" : intent.getStringExtra("artist");
                startMs = Math.max(0, intent.getIntExtra("start_ms", 0));
                play(id, url);
            } else if (ACTION_PAUSE.equals(action)) {
                pause();
            } else if (ACTION_RESUME.equals(action)) {
                resume();
            } else if (ACTION_STOP.equals(action)) {
                stop();
            } else if (ACTION_SEEK.equals(action)) {
                seek(intent.getIntExtra("position_ms", 0));
            } else if (ACTION_VOLUME.equals(action)) {
                volume = Math.max(0, Math.min(100, intent.getIntExtra("volume", 100)));
                muted = intent.getBooleanExtra("muted", false);
                applyVolume();
            }
        }
        return START_STICKY;
    }

    private void startForegroundNotification() {
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIF_ID, buildNotification(),
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIF_ID, buildNotification());
            }
        } catch (Throwable t) {
            try { startForeground(NOTIF_ID, buildNotification()); } catch (Throwable ignored) {}
        }
    }

    private void play(final String id, final String directUrl) {
        if (id != null && !id.isEmpty()) videoId = id;
        if (directUrl != null && !directUrl.isEmpty()) {
            playUrl(directUrl);
            return;
        }
        if (id == null || id.isEmpty()) return;
        status = "Resolving stream...";
        refreshNotification();
        resolver.execute(new Runnable() {
            @Override
            public void run() {
                // Teleparty-style: resolve a muxed stream first so DuoCall's own
                // SurfaceView player shows the picture, not just audio.
                final String url = YouTubeResolver.resolveVideo(videoId);
                main.post(new Runnable() {
                    @Override
                    public void run() {
                        if (url == null || url.isEmpty()) {
                            status = "Stream blocked — retry";
                            refreshNotification();
                        } else {
                            playUrl(url);
                        }
                    }
                });
            }
        });
    }

    private void playUrl(final String url) {
        try {
            lastError = null;
            releasePlayer();
            requestFocus();
            player = new MediaPlayer();
            if (attachedSurface != null) {
                try { player.setSurface(attachedSurface); } catch (Throwable ignored) {}
            }
            try {
                player.setVideoScalingMode(MediaPlayer.VIDEO_SCALING_MODE_SCALE_TO_FIT_WITH_CROPPING);
            } catch (Throwable ignored) {}
            player.setWakeMode(getApplicationContext(), PowerManager.PARTIAL_WAKE_LOCK);
            try {
                player.setAudioStreamType(AudioManager.STREAM_MUSIC);
            } catch (Throwable ignored) {}
            player.setDataSource(url);
            applyVolume();
            player.setOnPreparedListener(new MediaPlayer.OnPreparedListener() {
                @Override
                public void onPrepared(MediaPlayer mp) {
                    try {
                        if (startMs > 0) mp.seekTo(startMs);
                        mp.start();
                        status = "Playing";
                        updatePlaybackState(PlaybackState.STATE_PLAYING);
                        refreshNotification();
                    } catch (Throwable t) {
                        status = "Play failed";
                        refreshNotification();
                    }
                }
            });
            player.setOnBufferingUpdateListener(new MediaPlayer.OnBufferingUpdateListener() {
                @Override
                public void onBufferingUpdate(MediaPlayer mp, int percent) {}
            });
            player.setOnErrorListener(new MediaPlayer.OnErrorListener() {
                @Override
                public boolean onError(MediaPlayer mp, int what, int extra) {
                    lastError = "MediaPlayer error what=" + what + " extra=" + extra;
                    status = "Stream error — retry";
                    updatePlaybackState(PlaybackState.STATE_ERROR);
                    refreshNotification();
                    return true;
                }
            });
            player.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
                @Override
                public void onCompletion(MediaPlayer mp) {
                    status = "Finished";
                    refreshNotification();
                }
            });
            status = "Loading stream...";
            player.prepareAsync();
            refreshNotification();
        } catch (Throwable t) {
            status = "Play failed";
            refreshNotification();
        }
    }

    private void pause() {
        try {
            if (player != null && player.isPlaying()) player.pause();
            status = "Paused";
            updatePlaybackState(PlaybackState.STATE_PAUSED);
            refreshNotification();
        } catch (Throwable ignored) {}
    }

    private void resume() {
        try {
            if (player != null && !player.isPlaying()) {
                requestFocus();
                player.start();
                status = "Playing";
                updatePlaybackState(PlaybackState.STATE_PLAYING);
                refreshNotification();
            }
        } catch (Throwable ignored) {}
    }

    private void stop() {
        releasePlayer();
        abandonFocus();
        status = "Stopped";
        updatePlaybackState(PlaybackState.STATE_STOPPED);
        refreshNotification();
    }

    private void seek(int ms) {
        startMs = Math.max(0, ms);
        try {
            if (player != null) player.seekTo(startMs);
        } catch (Throwable ignored) {}
    }

    private void applyVolume() {
        try {
            if (player != null) {
                float v = muted ? 0f : Math.max(0f, Math.min(1f, volume / 100f));
                player.setVolume(v, v);
            }
        } catch (Throwable ignored) {}
    }

    private void releasePlayer() {
        try {
            if (player != null) {
                if (player.isPlaying()) player.stop();
                player.reset();
                player.release();
            }
        } catch (Throwable ignored) {}
        player = null;
    }

    private void requestFocus() {
        if (audioManager == null || focusGranted.get()) return;
        try {
            int r = audioManager.requestAudioFocus(null, AudioManager.STREAM_MUSIC,
                    AudioManager.AUDIOFOCUS_GAIN);
            if (r == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) focusGranted.set(true);
        } catch (Throwable ignored) {}
    }

    private void abandonFocus() {
        if (audioManager == null || !focusGranted.get()) return;
        try {
            audioManager.abandonAudioFocus(null);
            focusGranted.set(false);
        } catch (Throwable ignored) {}
    }

    private void acquireWakeLock() {
        try {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            if (pm != null && (wakeLock == null || !wakeLock.isHeld())) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "DuoCallMusicWakeLock");
                wakeLock.acquire();
            }
        } catch (Throwable ignored) {}
    }

    private void setupMediaSession() {
        try {
            mediaSession = new MediaSession(this, "DuoCallMusic");
            mediaSession.setCallback(new MediaSession.Callback() {
                @Override
                public void onPlay() { main.post(new Runnable() { public void run() { resume(); } }); }
                @Override
                public void onPause() { main.post(new Runnable() { public void run() { pause(); } }); }
                @Override
                public void onStop() { main.post(new Runnable() { public void run() { stop(); } }); }
            });
            mediaSession.setActive(true);
        } catch (Throwable ignored) {}
    }

    private void updatePlaybackState(int state) {
        try {
            if (mediaSession == null) return;
            long pos = 0;
            try { if (player != null) pos = player.getCurrentPosition(); } catch (Throwable ignored) {}
            PlaybackState.Builder b = new PlaybackState.Builder()
                    .setState(state, pos, 1.0f)
                    .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE
                            | PlaybackState.ACTION_STOP | PlaybackState.ACTION_SEEK_TO);
            mediaSession.setPlaybackState(b.build());
        } catch (Throwable ignored) {}
    }

    private void refreshNotification() {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(NOTIF_ID, buildNotification());
        } catch (Throwable ignored) {}
    }

    private Notification buildNotification() {
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;

        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        b.setContentTitle(title)
                .setContentText(artist + " — " + status)
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setOngoing(true)
                .setShowWhen(false)
                .setCategory(Notification.CATEGORY_TRANSPORT)
                .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_previous,
                        "Prev", actionPi(ACTION_SEEK, 41, flags, "position_ms", 0)).build())
                .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_pause,
                        "Pause", actionPi(ACTION_PAUSE, 42, flags, null, 0)).build())
                .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_play,
                        "Play", actionPi(ACTION_RESUME, 43, flags, null, 0)).build())
                .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_next,
                        "Stop", actionPi(ACTION_STOP, 44, flags, null, 0)).build());
        if (mediaSession != null) {
            try {
                b.setStyle(new Notification.MediaStyle()
                        .setMediaSession(mediaSession.getSessionToken())
                        .setShowActionsInCompactView(1, 2));
            } catch (Throwable ignored) {}
        }
        return b.build();
    }

    private PendingIntent actionPi(String action, int requestCode, int flags,
                                   String extraKey, int extraValue) {
        Intent i = new Intent(this, MusicService.class);
        i.setAction(action);
        i.putExtra("action", action);
        if (extraKey != null) i.putExtra(extraKey, extraValue);
        return PendingIntent.getService(this, requestCode, i, flags);
    }

    @Override
    public void onDestroy() {
        sInstance = null;
        releasePlayer();
        abandonFocus();
        try { resolver.shutdownNow(); } catch (Throwable ignored) {}
        try {
            if (mediaSession != null) {
                mediaSession.setActive(false);
                mediaSession.release();
            }
        } catch (Throwable ignored) {}
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Throwable ignored) {}
        try { stopForeground(true); } catch (Throwable ignored) {}
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
