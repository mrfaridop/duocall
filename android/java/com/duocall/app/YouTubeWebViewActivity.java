package com.duocall.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.os.Message;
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
            "(?:v=|youtu\\.be/|embed/|v/|shorts/|live/)([A-Za-z0-9_-]{11})");

    private WebView webView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setTitle("YouTube");

        FrameLayout root = new FrameLayout(this);

        webView = new WebView(this);
        android.webkit.WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setLoadWithOverviewMode(true);
        ws.setUseWideViewPort(true);
        ws.setBuiltInZoomControls(true);
        ws.setDisplayZoomControls(false);
        ws.setMediaPlaybackRequiresUserGesture(false);
        try {
            // Keep YouTube sessions/consent between launches.
            android.webkit.CookieManager cm = android.webkit.CookieManager.getInstance();
            cm.setAcceptCookie(true);
            if (android.os.Build.VERSION.SDK_INT >= 21) {
                cm.setAcceptThirdPartyCookies(webView, true);
            }
        } catch (Throwable ignored) {}
        webView.setWebViewClient(new YouTubeWebViewClient());
        webView.addJavascriptInterface(new YouTubeJsInterface(), "DuoCall");
        // YouTube ke pop-up / new-window requests ko block karo taaki YouTube app na khule.
        webView.setWebChromeClient(new android.webkit.WebChromeClient() {
            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                return false;
            }
        });
        webView.loadUrl("https://www.youtube.com/?hl=en&gl=US");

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
    protected void onPause() {
        super.onPause();
        // Stop YouTube previews / inline audio while DuoCall's own player is on
        // top, otherwise two audio sources play at the same time.
        try {
            if (webView != null) webView.onPause();
        } catch (Throwable ignored) {}
    }

    @Override
    protected void onResume() {
        super.onResume();
        try {
            if (webView != null) webView.onResume();
        } catch (Throwable ignored) {}
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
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
            return handleNavigation(url);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, android.webkit.WebResourceRequest request) {
            String url = (request != null && request.getUrl() != null)
                    ? request.getUrl().toString() : null;
            return handleNavigation(url);
        }

        private boolean handleNavigation(String url) {
            if (url == null) return false;
            String videoId = extractVideoId(url);
            if (videoId != null) {
                // Shorts are not supported (user wants normal videos only).
                if (url.contains("/shorts/")) {
                    Toast.makeText(YouTubeWebViewActivity.this,
                            "Shorts support nahi hai — normal video chuno",
                            Toast.LENGTH_SHORT).show();
                    return true;
                }
                openInDuoCallPlayer(videoId, url);
                return true; // WebView mein na khole
            }
            // Block app deep links (youtube://, vnd.youtube:, intent://, market://)
            // so the installed YouTube app never opens. Allow normal web URLs.
            String lower = url.toLowerCase();
            if (lower.startsWith("intent:") || lower.startsWith("youtube:")
                    || lower.startsWith("vnd.youtube:") || lower.startsWith("market:")
                    || lower.startsWith("app:") || lower.startsWith("fb:")
                    || lower.startsWith("whatsapp:")) {
                return true;
            }
            return false;
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            super.onPageFinished(view, url);
            // Dismiss YouTube's cookie/consent dialog so the feed is usable.
            try {
                view.evaluateJavascript(
                        "(function(){try{var bs=document.querySelectorAll('button');" +
                        "for(var i=0;i<bs.length;i++){var t=(bs[i].innerText||'').toLowerCase();" +
                        "if(t.indexOf('accept all')>=0||t.indexOf('reject all')>=0){" +
                        "bs[i].click();break;}}}catch(e){}})();", null);
            } catch (Throwable ignored) {}
            // YouTube video card clicks ko capture karke native player mein bhejo.
            // Event delegation + one-time guard (SPA par onPageFinished baar-baar
            // chalta hai, duplicate listeners se double play ho sakta tha).
            try {
                view.evaluateJavascript(
                        "(function(){try{" +
                        "if(window.__duocallClickHook){return;}" +
                        "window.__duocallClickHook=true;" +
                        "function findLink(el){" +
                        "while(el&&el!==document){" +
                        "if(el.tagName==='A'&&el.href){return el;}" +
                        "el=el.parentNode;}" +
                        "return null;}" +
                        "document.addEventListener('click',function(e){" +
                        "var a=findLink(e.target);" +
                        "if(!a){return;}" +
                        "var m=(a.href||'').match(/(?:v=|\\\\/shorts\\\\/|youtu\\\\.be\\\\/)([A-Za-z0-9_-]{11})/);" +
                        "if(m){e.preventDefault();e.stopPropagation();" +
                        "if(window.DuoCall&&DuoCall.onVideoClick){DuoCall.onVideoClick(m[1]);}" +
                        "}" +
                        "},true);" +
                        "}catch(e){}})();", null);
            } catch (Throwable ignored) {}
        }
    }

    /** YouTube WebView se video ID receive karke native player kholta hai. */
    class YouTubeJsInterface {
        @JavascriptInterface
        public void onVideoClick(final String videoId) {
            new android.os.Handler(android.os.Looper.getMainLooper()).post(new Runnable() {
                @Override public void run() {
                    openInDuoCallPlayer(videoId, null);
                }
            });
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
