package com.duocall.app;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.MediaPlayer;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;

import androidx.media3.common.MediaItem;
import androidx.media3.common.Player;
import androidx.media3.exoplayer.ExoPlayer;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Foreground service for YouTube/radio playback.
 *
 * Uses AndroidX Media3 ExoPlayer (same engine as Rave) so DASH/HLS/progressive
 * streams play natively with the screen off and appear on the lock screen with
 * full media controls. A partial wake lock keeps the process alive.
 */
public class MusicService extends Service {

    public static final String CHANNEL_ID = "duocall_music";
    private static final int NOTIF_ID = 4713;
    private static final long WAKE_LOCK_TIMEOUT_MS = 12L * 60L * 60L * 1000L; // 12h safety cap

    private static volatile MusicService sInstance;
    private static String sTitle = "DuoCall music";
    private static String sArtist = "Screen off pe music chal raha hai";
    private static volatile String sLastVideoId = null;
    private static volatile Bitmap sArtwork = null;
    private static volatile String sArtworkUrl = null;
    private static volatile String sStatus = "Loading stream...";
    private static volatile int sResolveRetryCount = 0;
    private static volatile int sVolume = 100;
    private static volatile boolean sMuted = false;
    private static final List<QueueItem> sQueue = new ArrayList<>();
    private static volatile int sQueueIndex = 0;
    private static final List<String> sLogs = new ArrayList<>();
    private static volatile String sStreamUrl = null;

    static void log(String msg) {
        try {
            String line = "[" + java.text.SimpleDateFormat.getTimeInstance().format(new java.util.Date()) + "] " + msg;
            synchronized (sLogs) {
                sLogs.add(line);
                if (sLogs.size() > 60) sLogs.remove(0);
            }
        } catch (Throwable ignored) {
        }
    }

    /** Returns JSON: player state, stream URL, last 60 logs. */
    public static String getDebugJson() {
        StringBuilder sb = new StringBuilder();
        sb.append("{");
        sb.append("\"playing\":").append(isNativePlaying());
        sb.append(",\"streamUrl\":\"").append(sStreamUrl == null ? "" : sStreamUrl).append("\"");
        sb.append(",\"status\":\"").append(sStatus).append("\"");
        sb.append(",\"logs\":[");
        synchronized (sLogs) {
            for (int i = 0; i < sLogs.size(); i++) {
                if (i > 0) sb.append(",");
                sb.append("\"").append(sLogs.get(i).replace("\\", "\\\\").replace("\"", "\\\"")).append("\"");
            }
        }
        sb.append("]}");
        return sb.toString();
    }

    static class QueueItem {
        final String videoId;
        final String title;
        final String artist;
        final String thumb;

        QueueItem(String videoId, String title, String artist, String thumb) {
            this.videoId = videoId == null ? "" : videoId;
            this.title = title == null || title.trim().isEmpty() ? "DuoCall music" : title;
            this.artist = artist == null || artist.trim().isEmpty()
                    ? "DuoCall Listen Together" : artist;
            this.thumb = thumb == null ? "" : thumb;
        }
    }

    /** True while either native engine is actually outputting audio. */
    public static boolean isNativePlaying() {
        MusicService svc = sInstance;
        if (svc == null) return false;
        try {
            if (svc.exoPlayer != null && svc.exoPlayer.isPlaying()) return true;
        } catch (Throwable ignored) {
        }
        try {
            return svc.fallbackPlayer != null && svc.fallbackPlayer.isPlaying();
        } catch (Throwable ignored) {
        }
        return false;
    }

    /** Pause native playback when the user explicitly pauses in the UI. */
    public static void pauseNativeAudio() {
        MusicService svc = sInstance;
        if (svc != null) svc.pauseDirectAudio();
    }

    /** Replace the native queue so lock-screen Next/Prev work with the WebView paused. */
    public static void setQueueJson(String json) {
        try {
            JSONObject o = new JSONObject(json == null ? "{}" : json);
            int idx = o.optInt("index", 0);
            JSONArray a = o.optJSONArray("items");
            synchronized (sQueue) {
                sQueue.clear();
                if (a != null) {
                    for (int i = 0; i < a.length(); i++) {
                        JSONObject q = a.getJSONObject(i);
                        sQueue.add(new QueueItem(
                                q.optString("videoId"), q.optString("title"),
                                q.optString("artist"), q.optString("thumb")));
                    }
                }
                sQueueIndex = Math.max(0, Math.min(idx, Math.max(0, sQueue.size() - 1)));
            }
            MusicService svc = sInstance;
            if (svc != null && sQueueIndex < sQueue.size()) {
                QueueItem q = sQueue.get(sQueueIndex);
                updateMeta(svc, q.title, q.artist, q.thumb);
            }
        } catch (Throwable t) {
            Log.w("MusicService", "setQueueJson failed", t);
        }
    }

    /** JSON state queried by JS when the activity becomes visible again. */
    public static String getStateJson() {
        MusicService svc = sInstance;
        boolean playing = isNativePlaying();
        long pos = 0;
        if (svc != null) {
            try {
                if (svc.exoPlayer != null) pos = svc.exoPlayer.getCurrentPosition();
                if (pos <= 0 && svc.fallbackPlayer != null)
                    pos = svc.fallbackPlayer.getCurrentPosition();
            } catch (Throwable ignored) {
            }
        }
        synchronized (sQueue) {
            return "{\"index\":" + sQueueIndex + ",\"playing\":" + playing
                    + ",\"time\":" + (pos / 1000.0) + "}";
        }
    }

    private PowerManager.WakeLock wakeLock;

    // Media3 ExoPlayer — the actual playback engine.
    private ExoPlayer exoPlayer;
    private MediaPlayer fallbackPlayer;
    private Runnable fallbackWatchdog;
    private static volatile boolean sFallbackActive = false;
    private MediaSession mediaSession;
    private String currentStreamUrl = null;

    // Stream resolution and artwork are separate so a slow thumbnail can never
    // block the audio stream from starting.
    private final ExecutorService resolverExecutor = Executors.newSingleThreadExecutor();
    private final ExecutorService artworkExecutor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private YouTubeServer youTubeServer;

    /** Called from the WebView bridge; only refreshes text, never touches playback. */
    public static void updateMeta(android.content.Context context, String title, String artist) {
        updateMeta(context, title, artist, null);
    }

    public static void updateMeta(android.content.Context context, String title,
                                  String artist, String artworkUrl) {
        sTitle = title == null || title.trim().isEmpty() ? "DuoCall music" : title.trim();
        sArtist = artist == null || artist.trim().isEmpty()
                ? "Screen off pe music chal raha hai"
                : artist.trim();
        if (artworkUrl != null && !artworkUrl.trim().isEmpty()) {
            String u = artworkUrl.trim();
            if (!u.equals(sArtworkUrl)) {
                sArtworkUrl = u;
                sArtwork = null;
            }
            MusicService svc = sInstance;
            if (svc != null) svc.loadArtwork(u);
        }
        MusicService svc = sInstance;
        if (svc != null) {
            try {
                svc.updateSessionMetadata();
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
        youTubeServer = new YouTubeServer();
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

        // Audio focus + media button handling through a real MediaSession.
        try {
            mediaSession = new MediaSession(this, "DuoCallMusic");
            mediaSession.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS
                    | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
            mediaSession.setCallback(new MediaSession.Callback() {
                @Override
                public void onPlay() { mainHandler.post(() -> playDirectAudio(null)); }

                @Override
                public void onPause() { mainHandler.post(MusicService.this::pauseDirectAudio); }

                @Override
                public void onStop() { mainHandler.post(MusicService.this::stopDirectAudio); }

                @Override
                public void onSkipToNext() { mainHandler.post(MusicService.this::notifyNext); }

                @Override
                public void onSkipToPrevious() { mainHandler.post(MusicService.this::notifyPrev); }
            });
            mediaSession.setActive(true);
        } catch (Throwable t) {
            Log.e("MusicService", "MediaSession init failed", t);
        }

        try {
            exoPlayer = new ExoPlayer.Builder(this)
                    .setAudioAttributes(
                            new androidx.media3.common.AudioAttributes.Builder()
                                    .setUsage(androidx.media3.common.C.USAGE_MEDIA)
                                    .setContentType(androidx.media3.common.C.AUDIO_CONTENT_TYPE_MUSIC)
                                    .build(),
                            true)
                    .setHandleAudioBecomingNoisy(true)
                    .build();
            exoPlayer.addListener(new Player.Listener() {
                @Override
                public void onPlaybackStateChanged(int state) {
                    if (state == Player.STATE_ENDED) {
                        advanceNativeQueue(1);
                        return;
                    }
                    updatePlaybackState(state == Player.STATE_BUFFERING
                            ? PlaybackState.STATE_BUFFERING
                            : state == Player.STATE_READY
                                ? (exoPlayer.isPlaying() ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED)
                                : PlaybackState.STATE_NONE);
                }

                @Override
                public void onIsPlayingChanged(boolean isPlaying) {
                    updatePlaybackState(isPlaying
                            ? PlaybackState.STATE_PLAYING
                            : PlaybackState.STATE_PAUSED);
                }

                @Override
                public void onPlayerError(androidx.media3.common.PlaybackException error) {
                    Log.e("MusicService", "ExoPlayer error", error);
                    sStatus = "Playback error — retry";
                    updatePlaybackState(PlaybackState.STATE_ERROR);
                    mainHandler.post(() -> {
                        refreshNotification();
                        if (sLastVideoId != null && sResolveRetryCount < 6) {
                            sResolveRetryCount++;
                            mainHandler.postDelayed(
                                    () -> resolveAndPlay(sLastVideoId), 2500);
                        }
                    });
                }
            });
        } catch (Throwable t) {
            Log.e("MusicService", "ExoPlayer init failed", t);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null) {
            String action = intent.getStringExtra("action");
            String url = intent.getStringExtra("audio_url");
            String videoId = intent.getStringExtra("video_id");
            if (action != null) {
                switch (action) {
                    case "play_direct":
                        if (videoId != null) sLastVideoId = videoId;
                        sResolveRetryCount = 0;
                        if (url != null) {
                            playDirectAudio(url);
                        } else if (videoId != null) {
                            resolveAndPlay(videoId);
                        }
                        break;
                    case "resume_direct":
                        if (currentStreamUrl != null || url != null) {
                            playDirectAudio(url);
                        } else if (sLastVideoId != null) {
                            resolveAndPlay(sLastVideoId);
                        } else {
                            playDirectAudio(null);
                        }
                        break;
                    case "pause_direct":
                        pauseDirectAudio();
                        break;
                    case "next_direct":
                        if (!advanceNativeQueue(1)) notifyNext();
                        break;
                    case "prev_direct":
                        if (!advanceNativeQueue(-1)) notifyPrev();
                        break;
                    case "retry_direct":
                        sResolveRetryCount = 0;
                        if (sLastVideoId != null) resolveAndPlay(sLastVideoId);
                        break;
                    case "stop_direct":
                        stopDirectAudio();
                        break;
                    case "seek_direct":
                        seekDirectAudio(intent.getIntExtra("position_ms", 0));
                        break;
                    case "volume_direct":
                        setNativeVolume(intent.getIntExtra("volume", 100),
                                intent.getBooleanExtra("muted", false));
                        break;
                }
            }
        }
        // Refresh the partial wake lock on every command so Doze cannot cut
        // audio during long screen-off sessions.
        if (wakeLock != null) {
            try {
                if (!wakeLock.isHeld()) wakeLock.acquire(WAKE_LOCK_TIMEOUT_MS);
            } catch (Throwable ignored) {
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
        updatePlaybackState(exoPlayer != null && exoPlayer.isPlaying()
                ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED);
        return START_STICKY;
    }

    private Notification buildNotification() {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);

        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent pi = PendingIntent.getActivity(this, 30, open, piFlags);

        // Broadcast actions: notification buttons do NOT open the app.
        PendingIntent prevPi = actionPi("prev", 33, piFlags);
        PendingIntent pausePi = actionPi("pause", 31, piFlags);
        PendingIntent playPi = actionPi("play", 32, piFlags);
        PendingIntent nextPi = actionPi("next", 34, piFlags);
        PendingIntent retryPi = actionPi("retry", 35, piFlags);

        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            b = new Notification.Builder(this, CHANNEL_ID);
        } else {
            b = new Notification.Builder(this);
        }
        Notification.MediaStyle style = new Notification.MediaStyle()
                .setShowActionsInCompactView(0, 1, 2);
        if (mediaSession != null) {
            style.setMediaSession(mediaSession.getSessionToken());
        }
        b.setContentTitle(sTitle)
                .setContentText(sArtist + " • " + sStatus)
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setOngoing(true)
                .setLargeIcon(sArtwork)
                .setShowWhen(false)
                .setCategory(Notification.CATEGORY_TRANSPORT)
                .setContentIntent(pi)
                .setStyle(style)
                .addAction(new Notification.Action.Builder(
                        android.R.drawable.ic_media_previous, "", prevPi).build())
                .addAction(new Notification.Action.Builder(
                        android.R.drawable.ic_media_pause, "", pausePi).build())
                .addAction(new Notification.Action.Builder(
                        android.R.drawable.ic_media_next, "", nextPi).build())
                .addAction(new Notification.Action.Builder(
                        android.R.drawable.ic_popup_sync, "Retry stream", retryPi).build());
        return b.build();
    }

    private PendingIntent actionPi(String action, int requestCode, int flags) {
        Intent i = new Intent(this, MusicActionReceiver.class);
        i.putExtra("action", action);
        return PendingIntent.getBroadcast(this, requestCode, i, flags);
    }

    /** Vercel server-side URL resolver that returns a direct googlevideo.com/Piped
     * stream URL when direct YouTube clients are blocked on the device.
     * The client connects directly to the returned URL (no Vercel byte proxying,
     * so Vercel IP is not rate-limited by Google). */
    private static final String YT_PROXY_URL = "https://private-duocall.vercel.app/api/yt-direct?id=";

    /** Resolve a YouTube video ID to a direct stream on a background thread. */
    private void resolveAndPlay(final String videoId) {
        sStatus = "Loading stream...";
        mainHandler.post(this::refreshNotification);
        resolverExecutor.execute(() -> {
            String streamUrl = null;
            // Try all YouTube clients (ANDROID -> IOS -> VR) twice with short delay.
            for (int attempt = 0; attempt < 3 && streamUrl == null; attempt++) {
                try {
                    streamUrl = youTubeServer.getAudioStreamUrl(videoId);
                } catch (Throwable t) {
                    Log.e("MusicService", "stream resolve failed", t);
                }
                if (streamUrl == null && attempt < 2) {
                    try {
                        Thread.sleep(1500);
                    } catch (InterruptedException ignored) {
                    }
                }
            }
            // Fallback: Vercel server-side proxy (different IP, may not be blocked).
            if (streamUrl == null) {
                streamUrl = YT_PROXY_URL + videoId;
                log("using Vercel proxy fallback for " + videoId);
            }
            final String resolved = streamUrl;
            if (resolved != null && !resolved.isEmpty()) {
                sStreamUrl = resolved;
                log("stream resolved: " + resolved.substring(Math.max(0, resolved.length() - 60)));
                sResolveRetryCount = 0;
                mainHandler.post(() -> playDirectAudio(resolved));
            } else {
                log("stream resolve FAILED (all clients + proxy)");
                sStatus = "Stream blocked — retry";
                Log.w("MusicService", "No direct stream for " + videoId);
                mainHandler.post(() -> {
                    refreshNotification();
                    if (sResolveRetryCount < 6) {
                        sResolveRetryCount++;
                        long backoffMs = 4000 + (sResolveRetryCount * 3000); // 7s, 10s, 13s...
                        mainHandler.postDelayed(() -> resolveAndPlay(videoId), backoffMs);
                    } else {
                        sStatus = "Stream unavailable — Retry stream";
                        refreshNotification();
                    }
                });
            }
        });
    }

    private void refreshNotification() {
        try {
            updateSessionMetadata();
            ((android.app.NotificationManager) getSystemService(NOTIFICATION_SERVICE))
                    .notify(NOTIF_ID, buildNotification());
        } catch (Throwable ignored) {
        }
    }

    /** Fetch notification artwork off the main thread, then refresh UI. */
    private void loadArtwork(final String url) {
        if (url == null || url.trim().isEmpty()) return;
        final String u = url.trim();
        if (u.equals(sArtworkUrl) && sArtwork != null) return;
        artworkExecutor.execute(() -> {
            Bitmap bmp = null;
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(u).openConnection();
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(10000);
                conn.setDoInput(true);
                InputStream in = conn.getInputStream();
                bmp = BitmapFactory.decodeStream(in);
                in.close();
                if (bmp != null && bmp.getWidth() > 512) {
                    float scale = 512f / bmp.getWidth();
                    bmp = Bitmap.createScaledBitmap(bmp, 512,
                            Math.max(1, (int) (bmp.getHeight() * scale)), true);
                }
            } catch (Throwable t) {
                Log.w("MusicService", "artwork load failed", t);
            } finally {
                if (conn != null) conn.disconnect();
            }
            if (bmp != null) {
                sArtwork = bmp;
                mainHandler.post(this::refreshNotification);
            }
        });
    }

    /** Advance the native queue; returns false when no queue is loaded. */
    private boolean advanceNativeQueue(int delta) {
        synchronized (sQueue) {
            if (sQueue.isEmpty()) return false;
            int next = sQueueIndex + delta;
            if (next < 0) next = sQueue.size() - 1;
            if (next >= sQueue.size()) next = 0;
            sQueueIndex = next;
        }
        QueueItem q;
        synchronized (sQueue) {
            if (sQueueIndex >= sQueue.size()) return false;
            q = sQueue.get(sQueueIndex);
        }
        sLastVideoId = q.videoId;
        updateMeta(this, q.title, q.artist, q.thumb);
        if (q.videoId != null && !q.videoId.isEmpty()) resolveAndPlay(q.videoId);
        notifyQueueIndexToJs(sQueueIndex);
        return true;
    }

    private void notifyQueueIndexToJs(int index) {
        try {
            MainActivity.notifyMusicQueueIndex(index);
        } catch (Throwable ignored) {
        }
    }

    private void seekDirectAudio(int positionMs) {
        int ms = Math.max(0, positionMs);
        try {
            if (sFallbackActive && fallbackPlayer != null) {
                fallbackPlayer.seekTo(ms);
                return;
            }
        } catch (Throwable ignored) {
        }
        if (exoPlayer == null) return;
        try {
            exoPlayer.seekTo(ms);
        } catch (Throwable ignored) {
        }
    }

    private void setNativeVolume(int volume, boolean muted) {
        sVolume = Math.max(0, Math.min(100, volume));
        sMuted = muted;
        float v = muted ? 0f : Math.max(0f, Math.min(1f, sVolume / 100f));
        try {
            if (exoPlayer != null) exoPlayer.setVolume(v);
        } catch (Throwable ignored) {
        }
        try {
            if (fallbackPlayer != null) fallbackPlayer.setVolume(v, v);
        } catch (Throwable ignored) {
        }
    }

    /** Start (or resume) native playback on the direct stream URL. */
    private void playDirectAudio(String url) {
        // If the fallback engine is already active, resume it instead of
        // starting a second engine (prevents double audio).
        if (sFallbackActive && fallbackPlayer != null) {
            try {
                setNativeVolume(sVolume, sMuted);
                if (!fallbackPlayer.isPlaying()) fallbackPlayer.start();
                sStatus = "Playing (native fallback)";
                updatePlaybackState(PlaybackState.STATE_PLAYING);
                refreshNotification();
                return;
            } catch (Throwable t) {
                Log.w("MusicService", "fallback resume failed", t);
            }
        }
        if (exoPlayer == null) {
            if (url != null && !url.isEmpty()) startFallback(url);
            return;
        }
        try {
            if (url != null && !url.isEmpty() && !url.equals(currentStreamUrl)) {
                stopFallback();
                currentStreamUrl = url;
                exoPlayer.setMediaItem(MediaItem.fromUri(url));
                exoPlayer.prepare();
                log("exoPlayer setMediaItem+prepare");
            }
            exoPlayer.setVolume(sMuted ? 0f : Math.max(0f, Math.min(1f, sVolume / 100f)));
            exoPlayer.play();
            sStatus = "Playing (native audio)";
            updatePlaybackState(PlaybackState.STATE_PLAYING);
            refreshNotification();
            scheduleFallbackCheck(url);
            log("exoPlayer.play() called");
        } catch (Throwable t) {
            Log.e("MusicService", "ExoPlayer play failed", t);
            log("exoPlayer play FAILED: " + t.getMessage());
            if (url != null && !url.isEmpty()) startFallback(url);
        }
    }

    /**
     * ExoPlayer is primary, but some devices report READY without outputting
     * sound. If it is still not playing after 5s, switch to MediaPlayer —
     * also native, also screen-off safe, and very reliable for AAC/MP4 URLs.
     */
    private void scheduleFallbackCheck(final String url) {
        if (fallbackWatchdog != null) mainHandler.removeCallbacks(fallbackWatchdog);
        if (url == null || url.isEmpty()) return;
        fallbackWatchdog = () -> {
            boolean ok = false;
            try {
                ok = exoPlayer != null && exoPlayer.isPlaying();
            } catch (Throwable ignored) {
            }
            if (!ok) {
                log("ExoPlayer silent after 5s — switching to MediaPlayer fallback");
                Log.w("MusicService", "ExoPlayer silent after 5s — switching to MediaPlayer fallback");
                startFallback(url);
            }
        };
        mainHandler.postDelayed(fallbackWatchdog, 5000);
    }

    private void stopFallback() {
        if (fallbackWatchdog != null) {
            mainHandler.removeCallbacks(fallbackWatchdog);
            fallbackWatchdog = null;
        }
        try {
            if (exoPlayer != null) exoPlayer.pause();
        } catch (Throwable ignored) {
        }
        try {
            if (fallbackPlayer != null) {
                fallbackPlayer.stop();
                fallbackPlayer.release();
            }
        } catch (Throwable ignored) {
        }
        fallbackPlayer = null;
        sFallbackActive = false;
    }

    private void startFallback(final String url) {
        if (url == null || url.isEmpty()) return;
        log("startFallback(MediaPlayer) for: " + url.substring(Math.max(0, url.length() - 60)));
        mainHandler.post(() -> {
            try {
                if (exoPlayer != null) exoPlayer.pause();
            } catch (Throwable ignored) {
            }
            try {
                if (fallbackPlayer != null) {
                    fallbackPlayer.stop();
                    fallbackPlayer.release();
                }
                MediaPlayer mp = new MediaPlayer();
                mp.setAudioStreamType(AudioManager.STREAM_MUSIC);
                mp.setDataSource(url);
                float v = sMuted ? 0f : Math.max(0f, Math.min(1f, sVolume / 100f));
                mp.setVolume(v, v);
                mp.setOnPreparedListener(player -> {
                    try {
                        player.start();
                        sFallbackActive = true;
                        sStatus = "Playing (native fallback)";
                        updatePlaybackState(PlaybackState.STATE_PLAYING);
                        refreshNotification();
                        log("MediaPlayer started playing");
                    } catch (Throwable t) {
                        Log.e("MusicService", "fallback start failed", t);
                        log("fallback start failed: " + t.getMessage());
                    }
                });
                mp.setOnErrorListener((player, what, extra) -> {
                    Log.e("MusicService", "fallback error what=" + what + " extra=" + extra);
                    log("fallback error what=" + what + " extra=" + extra);
                    sFallbackActive = false;
                    sStatus = "Stream error — Retry stream";
                    refreshNotification();
                    return true;
                });
                fallbackPlayer = mp;
                mp.prepareAsync();
                log("MediaPlayer prepareAsync() called");
            } catch (Throwable t) {
                Log.e("MusicService", "fallback init failed", t);
                log("fallback init failed: " + t.getMessage());
                sStatus = "Stream error — Retry stream";
                refreshNotification();
            }
        });
    }

    private void pauseDirectAudio() {
        sStatus = "Paused";
        mainHandler.post(this::refreshNotification);
        try {
            if (sFallbackActive && fallbackPlayer != null) fallbackPlayer.pause();
        } catch (Throwable ignored) {
        }
        if (fallbackWatchdog != null) {
            mainHandler.removeCallbacks(fallbackWatchdog);
            fallbackWatchdog = null;
        }
        try {
            if (exoPlayer != null) exoPlayer.pause();
        } catch (Throwable ignored) {
        }
        updatePlaybackState(PlaybackState.STATE_PAUSED);
    }

    private void stopDirectAudio() {
        sStatus = "Stopped";
        mainHandler.post(this::refreshNotification);
        stopFallback();
        try {
            if (exoPlayer != null) exoPlayer.stop();
        } catch (Throwable ignored) {
        }
        currentStreamUrl = null;
        updatePlaybackState(PlaybackState.STATE_STOPPED);
    }

    // No native queue loaded: ask the JS queue to advance (best effort).
    private void notifyNext() {
        try {
            MainActivity.handleMusicActionFromNotification("next");
        } catch (Throwable ignored) {
        }
    }

    private void notifyPrev() {
        try {
            MainActivity.handleMusicActionFromNotification("prev");
        } catch (Throwable ignored) {
        }
    }

    private void updateSessionMetadata() {
        if (mediaSession == null) return;
        try {
            MediaMetadata.Builder mb = new MediaMetadata.Builder()
                    .putString(MediaMetadata.METADATA_KEY_TITLE, sTitle)
                    .putString(MediaMetadata.METADATA_KEY_ARTIST, sArtist)
                    .putLong(MediaMetadata.METADATA_KEY_DURATION, -1);
            if (sArtwork != null) mb.putBitmap(MediaMetadata.METADATA_KEY_ART, sArtwork);
            mediaSession.setMetadata(mb.build());
        } catch (Throwable ignored) {}
    }

    private void updatePlaybackState(int state) {
        if (mediaSession == null) return;
        try {
            long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE
                    | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                    | PlaybackState.ACTION_STOP;
            float speed = state == PlaybackState.STATE_PLAYING ? 1.0f : 0.0f;
            PlaybackState.Builder b = new PlaybackState.Builder()
                    .setState(state, exoPlayer == null ? 0 : exoPlayer.getCurrentPosition(), speed, 0)
                    .setActions(actions)
                    .setActiveQueueItemId(0);
            if (state == PlaybackState.STATE_ERROR) {
                b.setErrorMessage("Playback unavailable");
            }
            mediaSession.setPlaybackState(b.build());
        } catch (Throwable ignored) {}
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        try { stopDirectAudio(); } catch (Throwable ignored) {}
        try { stopSelf(); } catch (Throwable ignored) {}
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        sInstance = null;
        try { resolverExecutor.shutdownNow(); } catch (Throwable ignored) {}
        try { artworkExecutor.shutdownNow(); } catch (Throwable ignored) {}
        try { stopFallback(); } catch (Throwable ignored) {}
        try {
            if (exoPlayer != null) {
                exoPlayer.release();
                exoPlayer = null;
            }
        } catch (Throwable ignored) {}
        try {
            if (mediaSession != null) {
                mediaSession.setActive(false);
                mediaSession.release();
                mediaSession = null;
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
