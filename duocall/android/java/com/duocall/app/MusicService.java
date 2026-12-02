package com.duocall.app;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioManager;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.view.Surface;

import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.MediaSource;
import androidx.media3.exoplayer.source.MergingMediaSource;
import androidx.media3.exoplayer.source.ProgressiveMediaSource;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Foreground music/video service with ExoPlayer (Media3).
 *
 * Streams are resolved on the device by YouTubeResolver. ExoPlayer can merge a
 * separate adaptive video track and audio track (MergingMediaSource), so videos
 * that only expose DASH-style adaptive formats now play too — not just the rare
 * muxed itag 18. Playback survives screen-off / app-in-background because this
 * is a foreground service with an ExoPlayer wake mode and a partial wake lock.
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
    private ExoPlayer player;
    private DefaultDataSource.Factory dataSourceFactory;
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
    private volatile String resolvingId = null;

    // Values readable from any thread (JS bridge calls these synchronously).
    private volatile boolean playingFlag = false;
    private volatile long positionMs = 0;
    private volatile long durationMs = 0;

    public static boolean isPlaying() {
        MusicService s = sInstance;
        return s != null && s.playingFlag;
    }

    /** Last player error string, or null if none. Readable from UI activity. */
    public static String getLastError() {
        MusicService s = sInstance;
        return s != null ? s.lastError : null;
    }

    /** Current status text ("Buffering…", "Playing", "Stream blocked", …). */
    public static String getStatus() {
        MusicService s = sInstance;
        return s != null ? s.status : "Idle";
    }

    /** Resolved video title, if the service has one. */
    public static String getTitle() {
        MusicService s = sInstance;
        return s != null ? s.title : "";
    }

    /** Resolved channel/author name, if the service has one. */
    public static String getArtist() {
        MusicService s = sInstance;
        return s != null ? s.artist : "";
    }

    public static String getStateJson() {
        MusicService s = sInstance;
        boolean playing = s != null && s.playingFlag;
        long position = s != null ? s.positionMs : 0;
        long duration = s != null ? s.durationMs : 0;
        String status = s == null ? "Idle" : s.status;
        return "{\"playing\":" + playing
                + ",\"time\":" + (position / 1000.0)
                + ",\"duration\":" + (duration / 1000.0)
                + ",\"status\":\"" + safe(status) + "\""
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
                    try { s.player.setVideoSurface(surface); } catch (Throwable ignored) {}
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
                    try { s.player.setVideoSurface(null); } catch (Throwable ignored) {}
                }
            }
        });
    }

    @Override
    public void onCreate() {
        super.onCreate();
        sInstance = this;
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        // YouTube stream URLs are tied to the client that requested them; use
        // the same Android YouTube User-Agent so googlevideo accepts the range
        // requests instead of returning 403.
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory()
                .setUserAgent(YouTubeResolver.UA_ANDROID)
                .setAllowCrossProtocolRedirects(true)
                .setConnectTimeoutMs(15000)
                .setReadTimeoutMs(20000);
        dataSourceFactory = new DefaultDataSource.Factory(getApplicationContext(), http);
        acquireWakeLock();
        setupMediaSession();
        main.postDelayed(ticker, 500);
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
        if (id != null && !id.isEmpty()) {
            // Ignore a duplicate ACTION_PLAY for the same video that is already
            // resolving or playing (web sync + activity both used to start it).
            boolean same = id.equals(videoId);
            boolean inFlight = player != null || id.equals(resolvingId);
            if (directUrl == null && same && inFlight && lastError == null
                    && !"Stopped".equals(status) && !"Finished".equals(status)) {
                if (player != null && !player.isPlaying()) resume();
                return;
            }
            videoId = id;
        }

        if (directUrl != null && !directUrl.isEmpty()) {
            playSource(singleSource(directUrl));
            return;
        }
        if (id == null || id.isEmpty()) return;

        lastError = null;
        resolvingId = videoId;
        status = "Resolving stream...";
        refreshNotification();
        resolver.execute(new Runnable() {
            @Override
            public void run() {
                final YouTubeResolver.Streams streams =
                        YouTubeResolver.resolveStreams(videoId);
                main.post(new Runnable() {
                    @Override
                    public void run() {
                        resolvingId = null;
                        if (streams == null || !streams.playable()) {
                            lastError = streams != null && streams.error != null
                                    ? streams.error : "No playable stream";
                            status = "Stream blocked — retry";
                            updatePlaybackState(PlaybackState.STATE_ERROR);
                            refreshNotification();
                        } else {
                            if (streams.title != null && !streams.title.isEmpty()) title = streams.title;
                            if (streams.author != null && !streams.author.isEmpty()) artist = streams.author;
                            playSource(sourceFor(streams));
                        }
                    }
                });
            }
        });
    }

    private MediaSource singleSource(String url) {
        return new ProgressiveMediaSource.Factory(dataSourceFactory)
                .createMediaSource(MediaItem.fromUri(url));
    }

    private MediaSource sourceFor(YouTubeResolver.Streams s) {
        // Prefer separate adaptive tracks: ExoPlayer merges them and plays
        // higher-quality video that MediaPlayer could never handle.
        if (s.hasAdaptivePair()) {
            MediaSource video = singleSource(s.videoUrl);
            MediaSource audio = singleSource(s.audioUrl);
            return new MergingMediaSource(video, audio);
        }
        if (s.muxedUrl != null && !s.muxedUrl.isEmpty()) {
            return singleSource(s.muxedUrl);
        }
        if (s.videoUrl != null && !s.videoUrl.isEmpty()) {
            return singleSource(s.videoUrl);
        }
        return singleSource(s.audioUrl);
    }

    private void playSource(MediaSource source) {
        try {
            lastError = null;
            releasePlayer();
            requestFocus();
            player = new ExoPlayer.Builder(this).build();
            player.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
                    .build(), false);
            try { player.setHandleAudioBecomingNoisy(true); } catch (Throwable ignored) {}
            try { player.setWakeMode(C.WAKE_MODE_NETWORK); } catch (Throwable ignored) {}
            if (attachedSurface != null) {
                try { player.setVideoSurface(attachedSurface); } catch (Throwable ignored) {}
            }
            player.addListener(playerListener);
            applyVolume();
            status = "Loading stream...";
            if (startMs > 0) {
                player.setMediaSource(source, startMs);
            } else {
                player.setMediaSource(source);
            }
            player.prepare();
            player.setPlayWhenReady(true);
            refreshNotification();
        } catch (Throwable t) {
            lastError = "Player start failed: " + t.getMessage();
            status = "Play failed";
            updatePlaybackState(PlaybackState.STATE_ERROR);
            refreshNotification();
        }
    }

    private final Player.Listener playerListener = new Player.Listener() {
        @Override
        public void onPlaybackStateChanged(int state) {
            switch (state) {
                case Player.STATE_BUFFERING:
                    status = "Buffering…";
                    break;
                case Player.STATE_READY:
                    playingFlag = player != null && player.isPlaying();
                    status = playingFlag ? "Playing" : "Ready";
                    updatePlaybackState(PlaybackState.STATE_PLAYING);
                    break;
                case Player.STATE_ENDED:
                    playingFlag = false;
                    status = "Finished";
                    updatePlaybackState(PlaybackState.STATE_STOPPED);
                    break;
                case Player.STATE_IDLE:
                    if (lastError == null) status = "Idle";
                    break;
            }
            refreshNotification();
        }

        @Override
        public void onIsPlayingChanged(boolean isPlaying) {
            playingFlag = isPlaying;
            if (isPlaying) {
                status = "Playing";
                updatePlaybackState(PlaybackState.STATE_PLAYING);
            } else if (player != null && player.getPlaybackState() == Player.STATE_READY) {
                status = "Paused";
                updatePlaybackState(PlaybackState.STATE_PAUSED);
            }
            refreshNotification();
        }

        @Override
        public void onPlayerError(PlaybackException error) {
            lastError = describeError(error);
            status = "Playback error";
            playingFlag = false;
            updatePlaybackState(PlaybackState.STATE_ERROR);
            refreshNotification();
        }
    };

    private static String describeError(PlaybackException e) {
        if (e == null) return "Unknown playback error";
        String name = e.getErrorCodeName();
        String msg = e.getMessage();
        if (msg == null || msg.isEmpty()) return name;
        // Keep it short for the player toast / notification.
        if (msg.length() > 160) msg = msg.substring(0, 160);
        return name + ": " + msg;
    }

    private final Runnable ticker = new Runnable() {
        @Override
        public void run() {
            ExoPlayer p = player;
            if (p != null) {
                try {
                    long pos = p.getCurrentPosition();
                    long dur = p.getDuration();
                    positionMs = pos < 0 ? 0 : pos;
                    durationMs = (dur == C.TIME_UNSET || dur < 0) ? 0 : dur;
                } catch (Throwable ignored) {}
            }
            main.postDelayed(this, 500);
        }
    };

    private void pause() {
        try {
            if (player != null) player.pause();
            status = "Paused";
            playingFlag = false;
            updatePlaybackState(PlaybackState.STATE_PAUSED);
            refreshNotification();
        } catch (Throwable ignored) {}
    }

    private void resume() {
        try {
            if (player != null && player.getPlaybackState() != Player.STATE_IDLE) {
                requestFocus();
                player.play();
                status = "Playing";
                updatePlaybackState(PlaybackState.STATE_PLAYING);
                refreshNotification();
            }
        } catch (Throwable ignored) {}
    }

    private void stop() {
        releasePlayer();
        abandonFocus();
        playingFlag = false;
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
                player.setVolume(v);
            }
        } catch (Throwable ignored) {}
    }

    private void releasePlayer() {
        try {
            if (player != null) {
                player.removeListener(playerListener);
                player.stop();
                player.release();
            }
        } catch (Throwable ignored) {}
        player = null;
        playingFlag = false;
        positionMs = 0;
        durationMs = 0;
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
            PlaybackState.Builder b = new PlaybackState.Builder()
                    .setState(state, positionMs, 1.0f)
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
        try { main.removeCallbacks(ticker); } catch (Throwable ignored) {}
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
