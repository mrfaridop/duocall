package com.duocall.app;

import android.app.Activity;
import android.app.PictureInPictureParams;
import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Rational;
import android.view.Gravity;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.SeekBar;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

/**
 * DuoCall's OWN video player — ExoPlayer (Media3) + SurfaceView.
 *
 * YouTube website stays in YouTubeWebViewActivity as a browser only. When a
 * video is clicked it opens HERE. ExoPlayer merges adaptive video+audio tracks,
 * so videos that only expose DASH-style formats play too. Lock screen /
 * background playback keeps working through MusicService.
 */
public class MusicPlayerActivity extends Activity implements SurfaceHolder.Callback {

    private Button playPause;
    private SurfaceView surfaceView;
    private TextView titleView;
    private TextView statusView;
    private TextView timeView;
    private SeekBar seekBar;
    private FrameLayout videoBox;
    private LinearLayout bottomPanel;
    private boolean isFullscreen = false;
    private int normalVideoH = 0;

    private final Handler ui = new Handler(Looper.getMainLooper());
    private String videoId = "";
    private String videoTitle = "";
    private int startMs = 0;

    private boolean userSeeking = false;
    private boolean errorReported = false;
    private long openedAt = 0;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setTitle("DuoCall Player");

        videoId = nz(getIntent().getStringExtra("video_id"));
        videoTitle = nz(getIntent().getStringExtra("title"));
        startMs = getIntent().getIntExtra("start_ms", 0);

        buildUi();

        // All launchers start MusicService before opening this activity. Guard
        // for the rare case where the activity is opened directly.
        if (!MusicService.isPlaying() && !"Resolving stream...".equals(MusicService.getStatus())
                && MusicService.getLastError() == null
                && ("Idle".equals(MusicService.getStatus()) || "Stopped".equals(MusicService.getStatus()))) {
            startPlayback();
        }

        openedAt = System.currentTimeMillis();
        ui.post(poll);
    }

    private void buildUi() {
        // YouTube-like layout: video at top (16:9), controls/info below.
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(0xFF0F0F0F);

        // Video container — 16:9 aspect ratio, width fills screen.
        videoBox = new FrameLayout(this);
        videoBox.setBackgroundColor(Color.BLACK);
        int screenW = getResources().getDisplayMetrics().widthPixels;
        normalVideoH = (int) (screenW * 9f / 16f);
        LinearLayout.LayoutParams videoLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, normalVideoH);
        root.addView(videoBox, videoLp);

        surfaceView = new SurfaceView(this);
        FrameLayout.LayoutParams svLp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT);
        svLp.gravity = Gravity.CENTER;
        videoBox.addView(surfaceView, svLp);
        surfaceView.getHolder().addCallback(this);

        // Tap video to toggle play/pause
        View.OnClickListener tap = new View.OnClickListener() {
            @Override public void onClick(View v) {
                send(MusicService.isPlaying() ? MusicService.ACTION_PAUSE : MusicService.ACTION_RESUME);
                ui.postDelayed(new Runnable() {
                    @Override public void run() { updatePlayPauseLabel(); }
                }, 350);
            }
        };
        videoBox.setOnClickListener(tap);
        surfaceView.setOnClickListener(tap);

        // Bottom info + controls section
        bottomPanel = new LinearLayout(this);
        LinearLayout bottom = bottomPanel;
        bottom.setOrientation(LinearLayout.VERTICAL);
        bottom.setBackgroundColor(0xFF0F0F0F);
        bottom.setPadding(16, 12, 16, 16);

        titleView = new TextView(this);
        titleView.setText(videoTitle.isEmpty() ? "DuoCall Player" : videoTitle);
        titleView.setTextColor(Color.WHITE);
        titleView.setTextSize(16f);
        titleView.setMaxLines(2);

        statusView = new TextView(this);
        statusView.setText("Preparing…");
        statusView.setTextColor(0xFFAAAAAA);
        statusView.setTextSize(12f);
        statusView.setPadding(0, 4, 0, 8);

        seekBar = new SeekBar(this);
        seekBar.setMax(1000);
        seekBar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar sb, int progress, boolean fromUser) {}
            @Override public void onStartTrackingTouch(SeekBar sb) { userSeeking = true; }
            @Override public void onStopTrackingTouch(SeekBar sb) {
                userSeeking = false;
                long dur = readDurationMs();
                if (dur > 0) seekTo((int) (dur * sb.getProgress() / 1000.0));
            }
        });

        timeView = new TextView(this);
        timeView.setText("00:00 / 00:00");
        timeView.setTextColor(0xFFCCCCCC);
        timeView.setTextSize(12f);
        timeView.setGravity(Gravity.END);
        timeView.setPadding(0, 0, 0, 10);

        LinearLayout controls = new LinearLayout(this);
        controls.setOrientation(LinearLayout.HORIZONTAL);
        controls.setGravity(Gravity.CENTER);

        Button prev = button("⏮");
        playPause = button("⏸");
        Button next = button("⏭");
        Button fullscreen = button("⛶");
        Button pip = button("PiP");
        Button close = button("✕");

        prev.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { MainActivity.handleMusicActionFromNotification("prev"); }
        });
        playPause.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                send(MusicService.isPlaying() ? MusicService.ACTION_PAUSE : MusicService.ACTION_RESUME);
                ui.postDelayed(new Runnable() {
                    @Override public void run() { updatePlayPauseLabel(); }
                }, 350);
            }
        });
        next.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { MainActivity.handleMusicActionFromNotification("next"); }
        });
        fullscreen.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { toggleFullscreen(); }
        });
        pip.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { enterPip(); }
        });
        close.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                finish();
                Toast.makeText(MusicPlayerActivity.this,
                        "Player band — music background me chal raha hai", Toast.LENGTH_SHORT).show();
            }
        });

        controls.addView(prev);
        controls.addView(playPause);
        controls.addView(next);
        controls.addView(fullscreen);
        controls.addView(pip);
        controls.addView(close);

        bottom.addView(titleView);
        bottom.addView(statusView);
        bottom.addView(seekBar);
        bottom.addView(timeView);
        bottom.addView(controls);

        root.addView(bottom, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT));

        setContentView(root);
        updatePlayPauseLabel();
    }

    private String nz(String s) { return s == null ? "" : s; }

    private Button button(String text) {
        Button b = new Button(this);
        b.setText(text);
        b.setTextColor(Color.WHITE);
        b.setBackgroundColor(0x33000000);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.setMargins(8, 0, 8, 0);
        b.setLayoutParams(lp);
        return b;
    }

    private void startPlayback() {
        errorReported = false;
        openedAt = System.currentTimeMillis();
        if (statusView != null) statusView.setText("Preparing…");
        try {
            Intent svc = new Intent(this, MusicService.class);
            svc.putExtra("action", MusicService.ACTION_PLAY);
            svc.putExtra("video_id", videoId);
            svc.putExtra("title", videoTitle.isEmpty() ? "YouTube: " + videoId : videoTitle);
            svc.putExtra("artist", "YouTube");
            svc.putExtra("start_ms", startMs);
            startService(svc);
            if (surfaceView != null) MusicService.attachSurface(surfaceView.getHolder().getSurface());
        } catch (Throwable ignored) {}
    }

    private final Runnable poll = new Runnable() {
        @Override public void run() {
            try {
                JSONObject st = new JSONObject(MusicService.getStateJson());
                boolean playing = st.optBoolean("playing");
                double time = st.optDouble("time", 0);
                double dur = st.optDouble("duration", 0);
                String status = st.optString("status", "");
                String err = MusicService.getLastError();

                String realTitle = MusicService.getTitle();
                if (titleView != null && realTitle != null && !realTitle.isEmpty()
                        && !"DuoCall music".equals(realTitle)) {
                    titleView.setText(realTitle);
                }
                if (statusView != null) {
                    String artist = MusicService.getArtist();
                    String line = err != null ? ("⚠ " + err) : status;
                    if (err == null && artist != null && !artist.isEmpty()
                            && !"Background playback".equals(artist)) {
                        line = artist + " • " + line;
                    }
                    statusView.setText(line);
                    statusView.setTextColor(err != null ? 0xFFFF8A80 : 0xFFB0BEC5);
                }
                updatePlayPauseLabel();

                if (!userSeeking && seekBar != null) {
                    int progress = dur > 0 ? (int) (time / dur * 1000.0) : 0;
                    seekBar.setProgress(Math.max(0, Math.min(1000, progress)));
                }
                if (timeView != null) {
                    timeView.setText(fmt(time) + " / " + fmt(dur));
                }

                boolean fatal = err != null
                        || "Stream blocked — retry".equals(status)
                        || "Playback error".equals(status)
                        || ("Play failed".equals(status));
                if (fatal && !errorReported) {
                    errorReported = true;
                    String msg = err != null ? err : status;
                    Toast.makeText(MusicPlayerActivity.this,
                            "Video nahi chali: " + msg, Toast.LENGTH_LONG).show();
                }

                // Keep polling while the player is open.
                ui.postDelayed(this, 500);
            } catch (Throwable t) {
                ui.postDelayed(this, 1000);
            }
        }
    };

    private long readDurationMs() {
        try {
            JSONObject st = new JSONObject(MusicService.getStateJson());
            return (long) (st.optDouble("duration", 0) * 1000.0);
        } catch (Throwable t) {
            return 0;
        }
    }

    private static String fmt(double seconds) {
        int total = (int) Math.max(0, seconds);
        int m = total / 60;
        int s = total % 60;
        return (m < 10 ? "0" : "") + m + ":" + (s < 10 ? "0" : "") + s;
    }

    private void updatePlayPauseLabel() {
        if (playPause != null) playPause.setText(MusicService.isPlaying() ? "⏸" : "▶");
    }

    private void send(String action) {
        try {
            Intent i = new Intent(this, MusicService.class);
            i.putExtra("action", action);
            startService(i);
        } catch (Throwable ignored) {}
    }

    private void seekTo(int ms) {
        try {
            Intent i = new Intent(this, MusicService.class);
            i.putExtra("action", MusicService.ACTION_SEEK);
            i.putExtra("position_ms", Math.max(0, ms));
            startService(i);
        } catch (Throwable ignored) {}
    }

    private void enterPip() {
        if (android.os.Build.VERSION.SDK_INT < 26) return;
        try {
            PictureInPictureParams.Builder b = new PictureInPictureParams.Builder()
                    .setAspectRatio(new Rational(16, 9));
            if (android.os.Build.VERSION.SDK_INT >= 31) {
                b.setAutoEnterEnabled(true);
                b.setSeamlessResizeEnabled(true);
            }
            enterPictureInPictureMode(b.build());
        } catch (Throwable ignored) {}
    }

    /** YouTube-style fullscreen: video fills the screen in landscape. */
    private void toggleFullscreen() {
        isFullscreen = !isFullscreen;
        applyFullscreenLayout();
    }

    private void applyFullscreenLayout() {
        if (videoBox == null || bottomPanel == null) return;
        LinearLayout.LayoutParams lp = (LinearLayout.LayoutParams) videoBox.getLayoutParams();
        if (isFullscreen) {
            setRequestedOrientation(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
            bottomPanel.setVisibility(View.GONE);
            lp.height = LinearLayout.LayoutParams.MATCH_PARENT;
            hideSystemUi();
        } else {
            setRequestedOrientation(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
            bottomPanel.setVisibility(View.VISIBLE);
            normalVideoH = (int) (getResources().getDisplayMetrics().widthPixels * 9f / 16f);
            lp.height = normalVideoH;
            showSystemUi();
        }
        videoBox.setLayoutParams(lp);
    }

    private void hideSystemUi() {
        try {
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                android.view.WindowInsetsController c = getWindow().getInsetsController();
                if (c != null) {
                    c.hide(android.view.WindowInsets.Type.statusBars()
                            | android.view.WindowInsets.Type.navigationBars());
                    c.setSystemBarsBehavior(
                            android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                }
            } else {
                getWindow().getDecorView().setSystemUiVisibility(
                        View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
            }
        } catch (Throwable ignored) {}
    }

    private void showSystemUi() {
        try {
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                android.view.WindowInsetsController c = getWindow().getInsetsController();
                if (c != null) {
                    c.show(android.view.WindowInsets.Type.statusBars()
                            | android.view.WindowInsets.Type.navigationBars());
                }
            } else {
                getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
            }
        } catch (Throwable ignored) {}
    }

    @Override
    public void onConfigurationChanged(android.content.res.Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if (videoBox == null) return;
        try {
            LinearLayout.LayoutParams lp = (LinearLayout.LayoutParams) videoBox.getLayoutParams();
            if (isFullscreen) {
                lp.height = LinearLayout.LayoutParams.MATCH_PARENT;
            } else {
                normalVideoH = (int) (getResources().getDisplayMetrics().widthPixels * 9f / 16f);
                lp.height = normalVideoH;
            }
            videoBox.setLayoutParams(lp);
        } catch (Throwable ignored) {}
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        String id = nz(intent.getStringExtra("video_id"));
        String t = nz(intent.getStringExtra("title"));
        int s = intent.getIntExtra("start_ms", 0);
        if (!id.isEmpty()) {
            videoId = id;
            videoTitle = t;
            startMs = s;
            if (titleView != null) titleView.setText(t.isEmpty() ? "DuoCall Player" : t);
            errorReported = false;
            openedAt = System.currentTimeMillis();
        }
    }

    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (MusicService.isPlaying() && android.os.Build.VERSION.SDK_INT >= 26) enterPip();
    }

    @Override
    public void onPictureInPictureModeChanged(boolean inPiP) {
        super.onPictureInPictureModeChanged(inPiP);
        updatePlayPauseLabel();
    }

    @Override
    public void surfaceCreated(SurfaceHolder holder) {
        MusicService.attachSurface(holder.getSurface());
    }

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        MusicService.attachSurface(holder.getSurface());
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        MusicService.detachSurface(holder.getSurface());
    }

    @Override
    protected void onDestroy() {
        try { ui.removeCallbacks(poll); } catch (Throwable ignored) {}
        try {
            if (surfaceView != null) surfaceView.getHolder().removeCallback(this);
        } catch (Throwable ignored) {}
        super.onDestroy();
    }
}
