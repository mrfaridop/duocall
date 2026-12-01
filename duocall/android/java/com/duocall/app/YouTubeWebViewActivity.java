package com.duocall.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Poora YouTube website APK ke andar hi kholta hai (WebView se),
 * YouTube app mein nahi.
 *
 * Jab user YouTube website pe kisi video par click karta hai, toh wo
 * video directly DuoCall ke apne native player (MusicPlayerActivity +
 * MusicService + YouTubeResolver) mein khulti hai, na ki WebView mein.
 */
public class YouTubeWebViewActivity extends Activity {

    private static final Pattern VIDEO_ID_PATTERN = Pattern.compile(
            "(?:v=|youtu\\.be/|embed/|v/)([A-Za-z0-9_-]{11})");

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setTitle("YouTube");

        FrameLayout root = new FrameLayout(this);

        WebView webView = new WebView(this);
        android.webkit.WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setLoadWithOverviewMode(true);
        ws.setUseWideViewPort(true);
        ws.setBuiltInZoomControls(true);
        ws.setDisplayZoomControls(false);
        webView.setWebViewClient(new YouTubeWebViewClient());
        webView.loadUrl("https://www.youtube.com");

        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));

        Button close = new Button(this);
        close.setText("✕ Band karein");
        close.setTextColor(0xFFFFFFFF);
        close.setBackgroundColor(0xCC000000);
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT);
        lp.gravity = Gravity.TOP | Gravity.END;
        lp.setMargins(0, 50, 16, 0);
        close.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                finish();
            }
        });
        root.addView(close, lp);

        setContentView(root);
    }

    @Override
    public void onBackPressed() {
        WebView wv = null;
        try {
            wv = (WebView) ((FrameLayout) findViewById(android.R.id.content)).getChildAt(0);
        } catch (Throwable ignored) {}
        if (wv != null && wv.canGoBack()) {
            wv.goBack();
            return;
        }
        super.onBackPressed();
    }

    /**
     * YouTube WebView ke navigation ko intercept karta hai. Jab koi watch URL
     * load hota hai, toh video ID extract karke DuoCall ke native player
     * (MusicPlayerActivity) mein bhej deta hai.
     */
    private class YouTubeWebViewClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, String url) {
            if (url == null) return false;
            String videoId = extractVideoId(url);
            if (videoId != null) {
                openInDuoCallPlayer(videoId, url);
                return true; // WebView mein na khole
            }
            return false;
        }
    }

    private String extractVideoId(String url) {
        Matcher m = VIDEO_ID_PATTERN.matcher(url);
        if (m.find()) {
            return m.group(1);
        }
        return null;
    }

    private void openInDuoCallPlayer(final String videoId, final String url) {
        new android.os.Handler(android.os.Looper.getMainLooper()).post(new Runnable() {
            @Override
            public void run() {
                try {
                    Toast.makeText(YouTubeWebViewActivity.this,
                            "Video DuoCall player mein khulti hai…", Toast.LENGTH_SHORT).show();

                    // Native MusicService se audio+video start karo
                    Intent svc = new Intent(YouTubeWebViewActivity.this, MusicService.class);
                    svc.putExtra("action", MusicService.ACTION_PLAY);
                    svc.putExtra("video_id", videoId);
                    svc.putExtra("title", "YouTube: " + videoId);
                    svc.putExtra("artist", "YouTube");
                    svc.putExtra("start_ms", 0);
                    YouTubeWebViewActivity.this.startService(svc);

                    // Apna player activity kholo
                    Intent p = new Intent(YouTubeWebViewActivity.this, MusicPlayerActivity.class);
                    p.putExtra("video_id", videoId);
                    p.putExtra("title", "YouTube: " + videoId);
                    p.putExtra("start_ms", 0);
                    p.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                    YouTubeWebViewActivity.this.startActivity(p);
                } catch (Throwable ignored) {}
            }
        });
    }
}
