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
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

/**
 * DuoCall's OWN video player — Teleparty style.
 *
 * The YouTube website in YouTubeWebViewActivity stays as a browser only.
 * When user clicks a video, it opens HERE — native MediaPlayer + SurfaceView
 * renders the direct stream, so lock screen / background keep working.
 */
public class MusicPlayerActivity extends Activity implements SurfaceHolder.Callback {

    private Button playPause;
    private SurfaceView surfaceView;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private String videoId = "";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setTitle("DuoCall Player");

        videoId = getIntent().getStringExtra("video_id");
        String title = getIntent().getStringExtra("title");
        int startMs = getIntent().getIntExtra("start_ms", 0);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        surfaceView = new SurfaceView(this);
        root.addView(surfaceView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));
        surfaceView.getHolder().addCallback(this);

        TextView label = new TextView(this);
        label.setText(title == null ? "DuoCall music" : title);
        label.setTextColor(Color.WHITE);
        label.setTextSize(15f);
        label.setBackgroundColor(0x99000000);
        label.setPadding(20, 14, 20, 14);
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT);
        lp.gravity = Gravity.TOP;
        root.addView(label, lp);

        LinearLayout controls = new LinearLayout(this);
        controls.setOrientation(LinearLayout.HORIZONTAL);
        controls.setGravity(Gravity.CENTER);
        controls.setBackgroundColor(0xCC000000);
        int pad = 18;
        controls.setPadding(pad, pad, pad, pad);

        Button prev = button("⏮");
        playPause = button("⏸");
        Button next = button("⏭");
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
        pip.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { enterPip(); }
        });
        close.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                finish();
                Toast.makeText(MusicPlayerActivity.this, "Music background me chal raha hai", Toast.LENGTH_SHORT).show();
            }
        });

        controls.addView(prev);
        controls.addView(playPause);
        controls.addView(next);
        controls.addView(pip);
        controls.addView(close);
        FrameLayout.LayoutParams clp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT);
        clp.gravity = Gravity.BOTTOM;
        root.addView(controls, clp);

        setContentView(root);
        updatePlayPauseLabel();

        // Start the native service with this video
        Intent svc = new Intent(this, MusicService.class);
        svc.putExtra("action", MusicService.ACTION_PLAY);
        svc.putExtra("video_id", videoId);
        svc.putExtra("title", title == null ? "YouTube: " + videoId : title);
        svc.putExtra("artist", "YouTube");
        svc.putExtra("start_ms", startMs);
        startService(svc);

        // After 4 seconds, check if native player actually started.
        // If not, show error and return to YouTubeWebViewActivity so user can try another video.
        ui.postDelayed(new Runnable() {
            @Override public void run() {
                try {
                    String err = MusicService.getLastError();
                    boolean playing = MusicService.isPlaying();
                    if (err != null || !playing) {
                        String msg = err != null ? err : "Native player failed to start";
                        Toast.makeText(MusicPlayerActivity.this, msg, Toast.LENGTH_LONG).show();
                        // Go back to YouTube website so user can try another video
                        finish();
                    }
                } catch (Throwable ignored) {}
            }
        }, 4000);
    }

    private Button button(String text) {
        Button b = new Button(this);
        b.setText(text);
        b.setTextColor(Color.WHITE);
        b.setBackgroundColor(0x33000000);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.setMargins(12, 0, 12, 0);
        b.setLayoutParams(lp);
        return b;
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
        try {
            if (surfaceView != null) surfaceView.getHolder().removeCallback(this);
        } catch (Throwable ignored) {}
        super.onDestroy();
    }
}
