package com.duocall.app;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioManager;
import android.media.AudioFocusRequest;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import org.json.JSONObject;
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
import androidx.media3.datasource.HttpDataSource;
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
    private volatile YouTubeResolver.Streams streams = null;
    /** 0 = merged adaptive video+audio, 1 = muxed video, 2 = audio-only. */
    private volatile int sourceKind = 0;
    private volatile int resolveAttempt = 0;
    private volatile int retryCount = 0;
    private volatile boolean retrying = false;
    /** True when every native stream (all clients + variants) failed; the UI
     *  then switches to the real YouTube web player (PoToken/BotGuard solved
     *  by the browser engine) instead of a dead "Stream blocked" screen. */
    private volatile boolean exhausted = false;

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

    /**
     * True when the native resolver + all ExoPlayer retries are used up, so the
     * player UI should fall back to the in-app YouTube web player (hybrid mode:
     * the browser engine solves BotGuard/PoToken that native InnerTube cannot).
     */
    public static boolean hasExhausted() {
        MusicService s = sInstance;
        return s != null && s.exhausted;
    }

    /** Video id currently loaded by the service (empty when idle). */
    public static String getVideoId() {
        MusicService s = sInstance;
        return s != null ? s.videoId : "";
    }

    /**
     * Stop the foreground service without leaving a stale "Stopped"
     * notification behind. Called right before the web-player fallback starts
     * so two players never run at once.
     */
    public static void stopForFallback() {
        final MusicService s = sInstance;
        if (s == null) return;
        s.main.post(new Runnable() {
            @Override public void run() {
                try {
                    s.stop();
                    s.stopForeground(true);
                    s.stopSelf();
                } catch (Throwable ignored) {}
            }
        });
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
        try {
            JSONObject o = new JSONObject();
            o.put("playing", s != null && s.playingFlag);
            o.put("time", s != null ? (s.positionMs / 1000.0) : 0);
            o.put("duration", s != null ? (s.durationMs / 1000.0) : 0);
            o.put("status", s == null ? "Idle" : s.status);
            if (s != null && s.lastError != null) o.put("error", s.lastError);
            return o.toString();
        } catch (Throwable ignored) {
            return "{\"playing\":false,\"time\":0,\"duration\":0,\"status\":\"Idle\"}";
        }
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
                // Only clear the player's video surface if this is the surface
                // currently attached — otherwise a different surface (e.g. after
                // Activity recreate / PiP / rotation) would be wrongly detached.
                if (s.attachedSurface == surface) {
                    s.attachedSurface = null;
                    if (s.player != null) {
                        try { s.player.setVideoSurface(null); } catch (Throwable ignored) {}
                    }
                }
            }
        });
    }

    @Override
    public void onCreate() {
        super.onCreate();
        sInstance = this;
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        // googlevideo URLs are HMAC-signed and mostly UA-independent, but the
        // YouTube/Origin headers keep CDN edge nodes happy and make redirects
        // behave the same as the official clients.
        java.util.Map<String, String> headers = new java.util.HashMap<>();
        headers.put("Origin", "https://www.youtube.com");
        headers.put("Referer", "https://www.youtube.com/");
        headers.put("Accept-Language", "en-US,en;q=0.9");
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory()
                .setUserAgent(YouTubeResolver.UA_ANDROID)
                .setDefaultRequestProperties(headers)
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
                if (player == null && videoId != null && !videoId.isEmpty()) {
                    // Service kill hone par resume se playback dobara start karo
                    resolveAndPlay(0);
                } else {
                    resume();
                }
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
        if (directUrl != null && !directUrl.isEmpty()) {
            streams = null;
            sourceKind = 1;
            videoId = id != null ? id : "";
            retryCount = 0;
            resolveAttempt = 0;
            retrying = false;
            exhausted = false;
            playSource(singleSource(directUrl));
            return;
        }

        if (id == null || id.isEmpty()) return;

        // Ignore a duplicate ACTION_PLAY for the same video that is already
        // resolving or playing (web sync + activity both used to start it).
        boolean same = id.equals(videoId);
        boolean inFlight = player != null || id.equals(resolvingId);
        if (same && inFlight && lastError == null
                && !"Stopped".equals(status) && !"Finished".equals(status)) {
            if (player != null && !player.isPlaying()) resume();
            return;
        }
        // Different video (or no player): release the current player first so
        // two streams never play at the same time.
        releasePlayer();
        videoId = id;

        retryCount = 0;
        resolveAttempt = 0;
        retrying = false;
        exhausted = false;

        resolveAndPlay(0);
    }

    private void resolveAndPlay(final int attempt) {
        final String id = videoId;
        if (id == null || id.isEmpty()) return;

        lastError = null;
        resolvingId = id;
        status = attempt == 0 ? "Resolving stream..." : "Retrying stream...";
        refreshNotification();
        // Guard: if the resolver executor was terminated (e.g. during onDestroy),
        // don't crash — just report the error instead of RejectedExecutionException.
        if (resolver.isShutdown()) {
            lastError = "Service shutting down";
            status = "Service shutting down";
            updatePlaybackState(PlaybackState.STATE_ERROR);
            refreshNotification();
            return;
        }
        resolver.execute(new Runnable() {
            @Override
            public void run() {
                final YouTubeResolver.Streams resolved =
                        YouTubeResolver.resolveStreams(id, attempt);
                main.post(new Runnable() {
                    @Override
                    public void run() {
                        resolvingId = null;
                        // A newer play() call may have replaced this request.
                        if (!id.equals(videoId)) return;
                        if (resolved == null || !resolved.playable()) {
                            lastError = resolved != null && resolved.error != null
                                    ? resolved.error : "No playable stream";
                            status = "Stream blocked — retry";
                            // resolveStreams() already tried every InnerTube
                            // client (IOS_PRODUCER, ANDROID, IOS, TVHTML5,
                            // ANDROID_VR). If none was playable, this is the
                            // BotGuard/PO-token wall — hand over to the web
                            // player, which solves it in a real browser engine.
                            exhausted = true;
                            updatePlaybackState(PlaybackState.STATE_ERROR);
                            refreshNotification();
                            return;
                        }
                        streams = resolved;
                        resolveAttempt = attempt;
                        if (resolved.title != null && !resolved.title.isEmpty()) title = resolved.title;
                        if (resolved.author != null && !resolved.author.isEmpty()) artist = resolved.author;
                        playSource(sourceFor(resolved));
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
        // IOS_PRODUCER gives reliable adaptive H.264 + AAC URLs, so use its
        // merged pair for the best quality. Fallback clients often return
        // adaptive URLs that are already 403, so prefer their muxed file and
        // avoid a guaranteed failed attempt.
        if ("IOS_PRODUCER".equals(s.source) && s.hasAdaptivePair()) {
            sourceKind = 0;
            MediaSource video = singleSource(s.videoUrl);
            MediaSource audio = singleSource(s.audioUrl);
            return new MergingMediaSource(video, audio);
        }
        if (s.muxedUrl != null && !s.muxedUrl.isEmpty()) {
            sourceKind = 1;
            return singleSource(s.muxedUrl);
        }
        if (s.hasAdaptivePair()) {
            sourceKind = 0;
            MediaSource video = singleSource(s.videoUrl);
            MediaSource audio = singleSource(s.audioUrl);
            return new MergingMediaSource(video, audio);
        }
        if (s.videoUrl != null && !s.videoUrl.isEmpty()) {
            sourceKind = 0;
            return singleSource(s.videoUrl);
        }
        sourceKind = 2;
        return singleSource(s.audioUrl);
    }

    private void playSource(MediaSource source) {
        try {
            lastError = null;
            retrying = false;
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
            exhausted = true;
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
                    releaseWakeLockIfIdle();
                    break;
                case Player.STATE_IDLE:
                    if (lastError == null) status = "Idle";
                    releaseWakeLockIfIdle();
                    break;
            }
            refreshNotification();
        }

        @Override
        public void onIsPlayingChanged(boolean isPlaying) {
            playingFlag = isPlaying;
            if (isPlaying) {
                // A stream that actually starts playing is healthy again.
                retryCount = 0;
                retrying = false;
                exhausted = false;
                lastError = null;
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
            status = "Playback error — retry";
            playingFlag = false;
            updatePlaybackState(PlaybackState.STATE_ERROR);
            refreshNotification();
            retryPlayback();
        }
    };

    /**
     * Called after any ExoPlayer error. First tries a different stream from the
     * same resolver response (merged → muxed → audio), then resolves the next
     * client. This is what turns a cached 403 URL into a working playback
     * instead of a dead "Source error" toast.
     */
    private void retryPlayback() {
        if (retrying) return;
        retrying = true;

        try {
            if (player != null) {
                long pos = player.getCurrentPosition();
                if (pos > 0) startMs = (int) Math.min(Integer.MAX_VALUE, pos);
            }
        } catch (Throwable ignored) {}

        // After several full failures (all clients + adaptive/muxed/audio
        // variants), flag the native path as exhausted. MusicPlayerActivity
        // watches this and switches to the real YouTube web player, which
        // solves BotGuard/PoToken that native InnerTube cannot. Playback keeps
        // retrying to 8 in the background in case the UI is not open.
        if (retryCount >= 6) exhausted = true;

        if (retryCount >= 8) {
            retrying = false;
            status = "Stream blocked — retry";
            updatePlaybackState(PlaybackState.STATE_ERROR);
            refreshNotification();
            return;
        }
        retryCount++;

        YouTubeResolver.Streams s = streams;
        if (s != null) {
            // Adaptive pair failed but this client also gave a muxed file.
            if (sourceKind == 0 && s.muxedUrl != null && !s.muxedUrl.isEmpty()) {
                sourceKind = 1;
                status = "Trying backup video...";
                playSource(singleSource(s.muxedUrl));
                return;
            }
            // Muxed file failed: keep at least the audio running.
            if (sourceKind == 1 && s.audioUrl != null && !s.audioUrl.isEmpty()) {
                sourceKind = 2;
                status = "Trying audio...";
                playSource(singleSource(s.audioUrl));
                return;
            }
            // Merged adaptive failed and no muxed file: try audio-only from the
            // same client before spending a retry on the next client.
            if (sourceKind == 0 && s.audioUrl != null && !s.audioUrl.isEmpty()) {
                sourceKind = 2;
                status = "Trying audio...";
                playSource(singleSource(s.audioUrl));
                return;
            }
        }

        // All variants from this client failed. Refresh URLs from the next
        // client (new signature/expiry/IP binding).
        resolveAttempt++;
        retrying = false;
        releasePlayer();
        resolveAndPlay(resolveAttempt);
    }

    private static String describeError(PlaybackException e) {
        if (e == null) return "Unknown playback error";
        String name = e.getErrorCodeName();
        // Walk the cause chain: the useful HTTP status lives in
        // HttpDataSource.InvalidResponseCodeException, not in the outer
        // PlaybackException ("Source error").
        Throwable cause = e.getCause();
        while (cause != null) {
            if (cause instanceof HttpDataSource.InvalidResponseCodeException) {
                HttpDataSource.InvalidResponseCodeException http =
                        (HttpDataSource.InvalidResponseCodeException) cause;
                String host = "";
                try {
                    if (http.dataSpec != null && http.dataSpec.uri != null) {
                        host = http.dataSpec.uri.getHost();
                    }
                } catch (Throwable ignored) {}
                return name + ": HTTP " + http.responseCode
                        + (http.responseMessage == null ? "" : " " + http.responseMessage)
                        + (host == null || host.isEmpty() ? "" : " (" + host + ")");
            }
            cause = cause.getCause();
        }
        String msg = e.getMessage();
        if (msg == null || msg.isEmpty() || "Source error".equals(msg)) {
            Throwable c = e.getCause();
            if (c != null && c.getMessage() != null && !c.getMessage().isEmpty()) {
                msg = c.getMessage();
            }
        }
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
                    // Notification progress bar update ke liye state refresh karo.
                    int st = p.getPlaybackState();
                    updatePlaybackState(st == Player.STATE_READY && playingFlag
                            ? PlaybackState.STATE_PLAYING : st);
                    refreshNotification();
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
            if (Build.VERSION.SDK_INT >= 26) {
                android.media.AudioAttributes frameworkAttrs =
                        new android.media.AudioAttributes.Builder()
                                .setUsage(android.media.AudioAttributes.USAGE_MEDIA)
                                .setContentType(android.media.AudioAttributes.CONTENT_TYPE_MOVIE)
                                .build();
                AudioFocusRequest afr = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                        .setAudioAttributes(frameworkAttrs)
                        .setWillPauseWhenDucked(true)
                        .build();
                int r = audioManager.requestAudioFocus(afr);
                if (r == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) focusGranted.set(true);
            } else {
                int r = audioManager.requestAudioFocus(null, AudioManager.STREAM_MUSIC,
                        AudioManager.AUDIOFOCUS_GAIN);
                if (r == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) focusGranted.set(true);
            }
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

    private void releaseWakeLockIfIdle() {
        try {
            boolean playing = player != null && player.isPlaying();
            if (!playing && wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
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
            updateMetadata();
            mediaSession.setActive(true);
        } catch (Throwable ignored) {}
    }

    private void updateMetadata() {
        try {
            if (mediaSession == null) return;
            MediaMetadata.Builder b = new MediaMetadata.Builder()
                    .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                    .putString(MediaMetadata.METADATA_KEY_ARTIST, artist);
            long dur = durationMs > 0 ? durationMs : C.TIME_UNSET;
            b.putLong(MediaMetadata.METADATA_KEY_DURATION, dur);
            mediaSession.setMetadata(b.build());
        } catch (Throwable ignored) {}
    }

    private void updatePlaybackState(int state) {
        try {
            if (mediaSession == null) return;
            PlaybackState.Builder b = new PlaybackState.Builder()
                    .setState(state, positionMs, 1.0f, durationMs > 0 ? durationMs : C.TIME_UNSET)
                    .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE
                            | PlaybackState.ACTION_STOP | PlaybackState.ACTION_SEEK_TO);
            mediaSession.setPlaybackState(b.build());
            updateMetadata();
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
                // Notification tap se app khule:
                .setContentIntent(contentIntent())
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

    private PendingIntent contentIntent() {
        int nFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) nFlags |= PendingIntent.FLAG_IMMUTABLE;
        Intent i = new Intent(this, MusicPlayerActivity.class);
        i.putExtra("video_id", videoId);
        i.putExtra("title", title);
        i.putExtra("start_ms", (int) positionMs);
        i.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(this, 100, i, nFlags);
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
