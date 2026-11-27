package com.duocall.app;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * BotguardWebViewManager equivalent - handles YouTube's BotGuard/PoToken challenge.
 * Loads a headless WebView to solve YouTube's BotGuard and obtain PoToken,
 * which is required to access YouTube streaming URLs without restrictions.
 */
public class BotguardWebViewManager {

    private static final String TAG = "BotguardWebViewManager";

    private static volatile BotguardWebViewManager INSTANCE;
    private Context appContext;
    private WebView botguardWebView;
    private String botguardHtml;
    private String poToken;
    private boolean ready = false;

    private BotguardWebViewManager(Context context) {
        this.appContext = context.getApplicationContext();
        this.botguardWebView = new WebView(appContext);
        initWebView();
    }

    public static BotguardWebViewManager getInstance(Context context) {
        if (INSTANCE == null) {
            synchronized (BotguardWebViewManager.class) {
                if (INSTANCE == null) {
                    INSTANCE = new BotguardWebViewManager(context);
                }
            }
        }
        return INSTANCE;
    }

    private void initWebView() {
        botguardWebView.getSettings().setJavaScriptEnabled(true);
        botguardWebView.getSettings().setDomStorageEnabled(true);
        botguardWebView.setFocusable(false);
        botguardWebView.setFocusableInTouchMode(false);
        botguardWebView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                // Extract PoToken from the page
                extractPoToken(view);
            }
        });
    }

    private void extractPoToken(WebView view) {
        view.evaluateJavascript(
                "(function(){try{" +
                "var ytcfg = window.ytcfg || {};" +
                "var poToken = ytcfg.get('PO_TOKEN') || '';" +
                "return poToken || '';" +
                "}catch(e){return '';}})()",
                new android.webkit.ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        if (value != null) {
                            // Remove quotes if present
                            String token = value.replaceAll("^\"|\"$", "");
                            if (!token.isEmpty()) {
                                poToken = token;
                                ready = true;
                            }
                        }
                    }
                });
    }

    /**
     * Get PoToken for YouTube streaming URL.
     * Returns empty string if not available yet.
     */
    public String getPoToken() {
        if (poToken != null && !poToken.isEmpty()) {
            return poToken;
        }
        // Try to load BotGuard page and wait for token
        loadBotguardPage();
        return poToken != null ? poToken : "";
    }

    private void loadBotguardPage() {
        if (botguardWebView == null) return;
        try {
            // Load YouTube's page that triggers BotGuard
            botguardWebView.loadUrl("https://www.youtube.com");
        } catch (Throwable ignored) {}
    }

    /**
     * Add PoToken parameter to a YouTube streaming URL.
     */
    public String addPoToken(String url) {
        String token = getPoToken();
        if (token == null || token.isEmpty()) {
            return url;
        }
        try {
            if (url.contains("?")) {
                return url + "&pot=" + java.net.URLEncoder.encode(token, "UTF-8");
            } else {
                return url + "?pot=" + java.net.URLEncoder.encode(token, "UTF-8");
            }
        } catch (Exception e) {
            return url;
        }
    }

    public boolean isReady() {
        return ready;
    }

    public void destroy() {
        if (botguardWebView != null) {
            botguardWebView.destroy();
            botguardWebView = null;
        }
    }
}
