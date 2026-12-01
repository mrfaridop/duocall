package com.duocall.app;

import android.app.Activity;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;

/**
 * Poora YouTube website APK ke andar hi kholta hai (WebView se),
 * YouTube app mein nahi jata.
 */
public class YouTubeWebViewActivity extends Activity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setTitle("YouTube");

        FrameLayout root = new FrameLayout(this);

        WebView webView = new WebView(this);
        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setLoadWithOverviewMode(true);
        ws.setUseWideViewPort(true);
        ws.setBuiltInZoomControls(true);
        ws.setDisplayZoomControls(false);
        webView.setWebViewClient(new WebViewClient());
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
        // WebView ke andar back navigate karein, agar history khali ho to activity band ho
        if (findViewById(android.R.id.content) instanceof View) {
            WebView wv = null;
            try {
                wv = (WebView) ((FrameLayout) findViewById(android.R.id.content)).getChildAt(0);
            } catch (Throwable ignored) {}
            if (wv != null && wv.canGoBack()) {
                wv.goBack();
                return;
            }
        }
        super.onBackPressed();
    }
}
