package com.duocall.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlarmManager;
import android.app.NotificationManager;
import android.app.PictureInPictureParams;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothProfile;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.util.Rational;
import android.view.KeyEvent;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.CookieManager;
import android.widget.Toast;

import java.io.InputStream;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;

public class MainActivity extends Activity {

    private static final String APP_URL = "https://private-duocall.vercel.app";
    private static final int REQ_PERMS = 1001;
    private static final int REQ_FILE_CHOOSER = 2001;

    public static final String EXTRA_NATIVE_ACTION = "native_action";
    public static final String EXTRA_NATIVE_URL = "native_url";
    public static final String ACTION_ACCEPT = "accept";
    public static final String ACTION_MUSIC_PAUSE = "music_pause";
    public static final String ACTION_MUSIC_PLAY = "music_play";
    public static final String ACTION_MUSIC_PREV = "music_prev";
    public static final String ACTION_MUSIC_NEXT = "music_next";

    private WebView webView;
    /* Headless YouTube/WebView player that runs on the application context so
     * audio keeps playing when the activity is paused / screen off / PiP. It is
     * never attached to a window; it only decodes audio. */
    private WebView musicWebView;
    private ValueCallback<Uri[]> filePathCallback;
    private long lastBackPress = 0;
    private static volatile WebView sWebView;
    private static volatile boolean sPageLoaded = false;
    private static volatile boolean sTaskRemoved = false;
    private static volatile boolean sBatteryPromptShown = false;
    /* True only while the activity is actually in front of the user. The
       WebView can stay alive in the background (Home button) while its page
       cannot ring, so the native listener must not treat "alive" as "visible". */
    private static volatile boolean sUiVisible = false;
    private boolean pageLoaded = false;
    private String pendingJs = null;
    private boolean musicActive = false;
    private boolean rendererPriorityWaived = false;

    private AudioManager audioManager;
    private BluetoothAdapter bluetoothAdapter;
    private Handler audioHandler;

    /* Frame probe state (see NativeBridge.startProbe). */
    private volatile String sProbeState = "idle";
    private volatile int sNativeFps = -1;
    private long sProbeStart = 0;
    private int sProbeCount = 0;

    /* Main-thread watchdog state (see startMainWatchdog). */
    private volatile String sMainWatch = "";
    private volatile int sPingWorst = 0;
    private volatile boolean sWatchRunning = false;

    private final android.view.Choreographer.FrameCallback probeCallback =
            new android.view.Choreographer.FrameCallback() {
                @Override
                public void doFrame(long frameTimeNanos) {
                    if (sProbeStart == 0) sProbeStart = frameTimeNanos;
                    sProbeCount++;
                    long elapsed = frameTimeNanos - sProbeStart;
                    if (elapsed < 1500000000L) {
                        android.view.Choreographer.getInstance().postFrameCallback(this);
                    } else {
                        sNativeFps = Math.round(sProbeCount * 1e9f / elapsed);
                        sProbeState = "done";
                    }
                }
            };

    private boolean callAudioActive = false;
    private boolean speakerRequested = false;
    private boolean fallbackSpeaker = false;
    private boolean legacyScoOn = false;
    private boolean scoConnected = false;
    private boolean btFallbackNotified = false;
    private boolean scoReceiverRegistered = false;
    private String preferredRoute = "auto";
    private long callAudioStartedAt = 0;
    private int btRouteAttempts = 0;
    private String lastNotifiedRoute = "";
    private Runnable audioGuard = null;

    private final BroadcastReceiver scoReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            int state = intent.getIntExtra(AudioManager.EXTRA_SCO_AUDIO_STATE, -1);
            if (!callAudioActive) {
                return;
            }
            if (state == AudioManager.SCO_AUDIO_STATE_CONNECTED) {
                legacyScoOn = true;
                scoConnected = true;
                if (wantsBluetooth() && !speakerRequested) {
                    fallbackSpeaker = false;
                    applyAudioRoute();
                    notifyWebAudio("bt-connected");
                }
            } else if (state == AudioManager.SCO_AUDIO_STATE_DISCONNECTED) {
                legacyScoOn = false;
                scoConnected = false;
                if (wantsBluetooth() && !btFallbackNotified
                        && System.currentTimeMillis() - callAudioStartedAt < 15000L) {
                    btRouteAttempts++;
                    audioHandler.postDelayed(new Runnable() {
                        @Override
                        public void run() {
                            if (callAudioActive && wantsBluetooth() && !isBtRouteActive()) {
                                applyAudioRoute();
                            }
                        }
                    }, 800);
                }
            }
        }
    };

    /** PHASE 1: serve a bundled APK asset as a WebResourceResponse, or null if absent. */
    private WebResourceResponse assetResponse(String assetPath, String mime) {
        try {
            InputStream in = getAssets().open(assetPath);
            WebResourceResponse r = new WebResourceResponse(mime, "utf-8", in);
            return r;
        } catch (Exception e) {
            return null; // asset missing -> caller falls back to real network
        }
    }

    /** MIME guess for bundled www/ files (interceptor needs an explicit type). */
    private static String mimeFor(String path) {
        String p = path.toLowerCase();
        if (p.endsWith(".html") || p.equals("/")) return "text/html";
        if (p.endsWith(".js")) return "application/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json") || p.endsWith(".webmanifest")) return "application/json";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".ttf")) return "font/ttf";
        if (p.endsWith(".ico")) return "image/x-icon";
        return "application/octet-stream";
    }

    public static void evalJs(final String js) {
        evalJsResult(js, null);
    }

    /** Run JS and return its result (used by the call-duration tracker). */
    public static void evalJsResult(final String js, final ValueCallback<String> callback) {
        final WebView w = sWebView;
        if (w == null) {
            if (callback != null) callback.onReceiveValue(null);
            return;
        }
        new Handler(Looper.getMainLooper()).post(new Runnable() {
            @Override
            public void run() {
                try {
                    w.evaluateJavascript(js, callback);
                } catch (Throwable ignored) {
                    if (callback != null) callback.onReceiveValue(null);
                }
            }
        });
    }

    /** True while the WebView is alive and has a loaded page. */
    static boolean hasLiveWebView() {
        return sWebView != null && sPageLoaded && !sTaskRemoved;
    }

    /**
     * True only when the app is in front of the user (or in PiP). In the
     * background the WebView cannot show its incoming-call UI and cannot use
     * the Notification API, so the native ntfy listener must ring instead.
     */
    static boolean isUiVisible() {
        return sUiVisible && !sTaskRemoved;
    }

    /** Called from PresenceService when the task is swiped out of Recents. */
    static void markTaskRemoved() {
        sTaskRemoved = true;
    }

    /** Keep the system PiP parameters in sync with the media state. */
    private void updatePipParams() {
        if (Build.VERSION.SDK_INT < 26) {
            return;
        }
        try {
            PictureInPictureParams.Builder b = new PictureInPictureParams.Builder()
                    .setAspectRatio(new Rational(16, 9));
            if (Build.VERSION.SDK_INT >= 31) {
                // Swipe-up / home gesture enters PiP directly, no animation jank.
                b.setAutoEnterEnabled(musicActive && !callAudioActive);
            }
            setPictureInPictureParams(b.build());
        } catch (Throwable ignored) {
        }
    }

    /** Home button / gesture: float the player above the home screen. */
    private void maybeEnterPip() {
        if (Build.VERSION.SDK_INT < 26 || !musicActive || callAudioActive || isFinishing()) {
            return;
        }
        if (isInPictureInPictureMode()) {
            return;
        }
        try {
            enterPictureInPictureMode(new PictureInPictureParams.Builder()
                    .setAspectRatio(new Rational(16, 9))
                    .build());
        } catch (Throwable ignored) {
        }
    }

    @Override
    public void onUserLeaveHint() {
        super.onUserLeaveHint();
        // Screen lock / Home press: keep WebView renderer alive so music doesn't stop.
        try {
            evalJs("window.DuoCallNative && window.DuoCallNative.setRendererPriority && window.DuoCallNative.setRendererPriority(true)");
        } catch (Throwable ignored) {}
        maybeEnterPip();
    }

    @Override
    public void onPictureInPictureModeChanged(boolean isInPictureInPictureMode,
                                              Configuration newConfig) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig);
        // The web layer switches to a clean video-only layout while floating.
        evalJs("window.DuoCallPip && window.DuoCallPip(" + isInPictureInPictureMode + ")");
        if (!isInPictureInPictureMode) {
            // PiP can pause the YouTube iframe; resume it on the way back.
            evalJs("window.DuoCallResumeMusic && window.DuoCallResumeMusic()");
            try {
                doForceMusicResume();
            } catch (Throwable ignored) {}
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        sTaskRemoved = false;

        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        bluetoothAdapter = BluetoothAdapter.getDefaultAdapter();
        audioHandler = new Handler(Looper.getMainLooper());

        webView = new WebView(this);
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        // Honour <meta name="viewport" content="width=device-width"> so the
        // APK gets a real mobile layout viewport (~device width) instead of
        // WebView's default ~980px desktop viewport, which made the page look
        // like a wide/TV layout on phones.
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setUserAgentString(s.getUserAgentString() + " DuoCallAPK/1.0");

        /* ---- Headless music WebView (Rave-style HeadlessYTWebView) ----
         * Runs on the application context so YouTube audio keeps playing when
         * the activity is paused, screen is off, or the app is in PiP. Never
         * attached to a window — audio only. */
        musicWebView = new WebView(getApplicationContext());
        WebSettings ms = musicWebView.getSettings();
        ms.setJavaScriptEnabled(true);
        ms.setDomStorageEnabled(true);
        ms.setDatabaseEnabled(true);
        ms.setMediaPlaybackRequiresUserGesture(false);
        ms.setUseWideViewPort(true);
        ms.setLoadWithOverviewMode(true);
        ms.setAllowFileAccess(false);
        ms.setAllowContentAccess(true);
        ms.setCacheMode(WebSettings.LOAD_DEFAULT);
        // Desktop user agent so YouTube serves the desktop player (better
        // background behaviour than the mobile player).
        ms.setUserAgentString("Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                + "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 "
                + "Safari/537.36 DuoCallAPK/1.0");
        if (android.os.Build.VERSION.SDK_INT >= 26) {
            try {
                musicWebView.setRendererPriorityPolicy(
                        android.webkit.WebView.RENDERER_PRIORITY_WAIVED, true);
            } catch (Throwable ignored) {
            }
        }
        musicWebView.setFocusable(false);
        musicWebView.setFocusableInTouchMode(false);
        // Sync cookies for YouTube domain so embedded player can authenticate
        // and persist session (Rave-style YoutubeCookieUtils equivalent).
        try {
            CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);
            cm.setCookie("https://www.youtube.com", "CONSENT=YES+cb.20210720-07-p0.en+FX+410");
            cm.setCookie("https://www.youtube.com", "VISITOR_INFO1_LIVE=DuoCallAPK");
            cm.setCookie("https://youtube.com", "CONSENT=YES+cb.20210720-07-p0.en+FX+410");
            cm.setCookie("https://youtube.com", "VISITOR_INFO1_LIVE=DuoCallAPK");
            CookieManager.getInstance().flush();
        } catch (Throwable ignored) {}
        musicWebView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                // Inject auto-play script into YouTube embed page so playback
                // starts without requiring a user gesture. Retry multiple times
                // because YouTube may not be ready on first attempt.
                try {
                    view.evaluateJavascript(
                            "(function(){try{" +
                            "var v=document.querySelector('video');" +
                            "if(v){v.muted=true;v.play();}" +
                            "var yt=document.querySelector('iframe');" +
                            "if(yt&&yt.contentWindow){yt.contentWindow.postMessage('*','*');}" +
                            "return 'injected';}catch(e){return e.message;}})()",
                            null);
                    // Retry after 1s, 3s, 5s — YouTube may need time to render
                    final WebView fv = view;
                    new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(new Runnable() {
                        @Override
                        public void run() {
                            try {
                                fv.evaluateJavascript(
                                        "(function(){try{var v=document.querySelector('video');if(v&&v.paused){v.muted=true;v.play();}return '1';}catch(e){return '0';}})()",
                                        null);
                            } catch (Throwable ignored) {}
                        }
                    }, 1000);
                    new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(new Runnable() {
                        @Override
                        public void run() {
                            try {
                                fv.evaluateJavascript(
                                        "(function(){try{var v=document.querySelector('video');if(v&&v.paused){v.muted=true;v.play();}return '1';}catch(e){return '0';}})()",
                                        null);
                            } catch (Throwable ignored) {}
                        }
                    }, 3000);
                    // Extract YouTube audio stream URL from the page for direct
                    // MediaPlayer playback (Option B). This runs in background
                    // WebView thread, so we need to post to main thread.
                    new android.os.Handler(android.os.Looper.getMainLooper()).post(new Runnable() {
                        @Override
                        public void run() {
                            try {
                                view.evaluateJavascript(
                                        "(function(){try{" +
                                        "var html=document.documentElement.outerHTML;" +
                                        "var map=html.match(/url_encoded_fmt_stream_map\\\":\\s*\\\"([^\\\"]+)\\\"/);" +
                                        "if(map){return map[1];}" +
                                        "return '';}catch(e){return '';}})()",
                                        new ValueCallback<String>() {
                                            @Override
                                            public void onReceiveValue(String result) {
                                                try {
                                                    if (result != null && !result.isEmpty()) {
                                                        result = java.net.URLDecoder.decode(result, "UTF-8");
                                                        String[] streams = result.split(",");
                                                        for (String stream : streams) {
                                                            String[] params = stream.split("&");
                                                            String audioUrl = null;
                                                            String type = null;
                                                            for (String param : params) {
                                                                String[] kv = param.split("=", 2);
                                                                if (kv.length == 2) {
                                                                    if (kv[0].equals("url")) {
                                                                        audioUrl = java.net.URLDecoder.decode(kv[1], "UTF-8");
                                                                    } else if (kv[0].equals("type")) {
                                                                        type = java.net.URLDecoder.decode(kv[1], "UTF-8");
                                                                    }
                                                                }
                                                            }
                                                            if (audioUrl != null && type != null) {
                                                                if (type.contains("audio") || type.contains("webm") || type.contains("mp4")) {
                                                                    // Start direct audio playback
                                                                    Intent intent = new Intent(MainActivity.this, MusicService.class);
                                                                    intent.putExtra("action", "play_direct");
                                                                    intent.putExtra("audio_url", audioUrl);
                                                                    startService(intent);
                                                                    return;
                                                                }
                                                            }
                                                        }
                                                        // Fallback: use first URL
                                                        if (streams.length > 0) {
                                                            String[] params = streams[0].split("&");
                                                            for (String param : params) {
                                                                String[] kv = param.split("=", 2);
                                                                if (kv.length == 2 && kv[0].equals("url")) {
                                                                    String audioUrl = java.net.URLDecoder.decode(kv[1], "UTF-8");
                                                                    Intent intent = new Intent(MainActivity.this, MusicService.class);
                                                                    intent.putExtra("action", "play_direct");
                                                                    intent.putExtra("audio_url", audioUrl);
                                                                    startService(intent);
                                                                    return;
                                                                }
                                                            }
                                                        }
                                                    }
                                                } catch (Throwable ignored) {}
                                            }
                                        });
                            } catch (Throwable ignored) {}
                        }
                    });
                } catch (Throwable ignored) {}
            }
        });
        musicWebView.setWebChromeClient(new WebChromeClient());

        webView.setWebViewClient(new WebViewClient() {
            /**
             * PHASE 1 — native-first asset serving.
             * The WebView still browses the real https origin (so service workers,
             * crypto.subtle, localStorage and /api/* all work), but every STATIC
             * file is served from the bundled assets inside the APK. Vercel/CDN
             * are only hit for API calls and truly external URLs. This keeps the
             * web build byte-identical while making the APK self-contained.
             */
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri.getScheme();
                String host = uri.getHost() == null ? "" : uri.getHost();
                String path = uri.getPath() == null ? "" : uri.getPath();

                // Only intercept secure http(s) loads; leave data:, blob:, etc. alone.
                if (scheme == null || !("https".equals(scheme) || "http".equals(scheme))) {
                    return null;
                }

                // CDN libraries -> bundled vendor files.
                if (host.equals("cdn.tailwindcss.com")) {
                    return assetResponse("vendor/tailwind.js", "application/javascript");
                }
                if (host.equals("unpkg.com") && path.contains("peerjs")) {
                    return assetResponse("vendor/peerjs.min.js", "application/javascript");
                }
                if (host.equals("cdnjs.cloudflare.com") && path.contains("font-awesome")) {
                    if (path.endsWith(".css")) {
                        return assetResponse("vendor/fontawesome/all.min.css", "text/css");
                    }
                    // Font files were rewritten to the app host, so not expected here.
                    return null;
                }
                if (host.equals("fonts.googleapis.com")) {
                    return assetResponse("vendor/fonts/jakarta.css", "text/css");
                }
                if (host.equals("fonts.gstatic.com")) {
                    // Legacy direct font URL -> first Jakarta face.
                    return assetResponse("vendor/fonts/jakarta-1.ttf", "font/ttf");
                }
                if (host.equals("images.unsplash.com")) {
                    // Legacy hardcoded avatar URL -> bundled local image.
                    return assetResponse("www/avatar-default.jpg", "image/jpeg");
                }

                // Our own app origin -> bundled www/ files, EXCEPT server APIs.
                if (isAppHost(host)) {
                    if (path.startsWith("/api/")) {
                        return null; // real network: /api/search, /api/skipSegments
                    }
                    String rel = path.equals("/") || path.isEmpty() ? "index.html" : path.substring(1);
                    return assetResponse("www/" + rel, mimeFor(rel));
                }

                // Everything else (PeerJS cloud, ntfy, youtube, etc.) -> real network.
                return null;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String host = uri.getHost() == null ? "" : uri.getHost();
                if (isAppHost(host)) {
                    return false;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) {
                }
                return true;
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                pageLoaded = false;
                sPageLoaded = false;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageLoaded = true;
                sPageLoaded = true;
                if (pendingJs != null) {
                    String js = pendingJs;
                    pendingJs = null;
                    evalJs(js);
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            request.grant(request.getResources());
                            scheduleRouteReapply();
                        } catch (Exception ignored) {
                        }
                    }
                });
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
            }

            @Override
            public boolean onShowFileChooser(WebView view,
                                             ValueCallback<Uri[]> callback,
                                             WebChromeClient.FileChooserParams params) {
                if (filePathCallback != null) {
                    try {
                        filePathCallback.onReceiveValue(null);
                    } catch (Throwable ignored) {
                    }
                }
                filePathCallback = callback;
                try {
                    Intent intent = params.createIntent();
                    startActivityForResult(intent, REQ_FILE_CHOOSER);
                    return true;
                } catch (Exception e) {
                    filePathCallback = null;
                    Toast.makeText(MainActivity.this, "File picker nahi khul paya", Toast.LENGTH_SHORT).show();
                    return false;
                }
            }
        });

        // M14 fix: WebView silently ignores <a download>. Route downloads
        // (e.g. chat snapshots) to the system DownloadManager.
        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            try {
                android.app.DownloadManager dm =
                        (android.app.DownloadManager) getSystemService(DOWNLOAD_SERVICE);
                if (dm == null) return;
                String name = android.webkit.URLUtil.guessFileName(url, contentDisposition, mimeType);
                android.app.DownloadManager.Request req =
                        new android.app.DownloadManager.Request(Uri.parse(url));
                req.setMimeType(mimeType == null ? "application/octet-stream" : mimeType);
                req.setNotificationVisibility(
                        android.app.DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                req.setDestinationInExternalPublicDir(android.os.Environment.DIRECTORY_DOWNLOADS, name);
                dm.enqueue(req);
                Toast.makeText(MainActivity.this, "Download shuru: " + name, Toast.LENGTH_SHORT).show();
            } catch (Throwable t) {
                Toast.makeText(MainActivity.this, "Download fail: " + t.getMessage(), Toast.LENGTH_SHORT).show();
            }
        });

        webView.addJavascriptInterface(new NativeBridge(), "DuoCallNative");
        setContentView(webView);

        sWebView = webView;
        Notifications.ensureChannels(this);
        try {
            TelegramStatus.onStarted(this);
            PresenceService.start(this);
            KeepAliveJobService.schedule(this);
            SimCallStatus.init(this);
            SimCallStatus.checkRecent(this);
        } catch (Throwable ignored) {
        }
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            try {
                getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                        | android.view.WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
            } catch (Throwable ignored) {
            }
        }

        requestRuntimePermissions();
        maybeAskBackgroundPermissions();
        maybeAskFullScreenIntentPermission();

        String loadUrl = APP_URL;
        String nativeUrl = getIntent().getStringExtra(EXTRA_NATIVE_URL);
        if (nativeUrl != null && isAllowedAppUrl(nativeUrl)) {
            loadUrl = nativeUrl;
            // Remove so handleNativeAction does not process it again.
            getIntent().removeExtra(EXTRA_NATIVE_URL);
        } else if (nativeUrl != null) {
            // Disallowed native URL: ignore it entirely.
            getIntent().removeExtra(EXTRA_NATIVE_URL);
        }
        if (savedInstanceState == null) {
            webView.loadUrl(loadUrl);
        } else {
            webView.restoreState(savedInstanceState);
            // पेज पहले से रीस्टोर हो चुका है, तो pageLoaded फ्लैग सेट करें ताकि
            // pending नेटिव एक्शन (जैसे नोटिफिकेशन से कॉल एक्सेप्ट) तुरंत चले।
            pageLoaded = true;
            sPageLoaded = true;
            if (pendingJs != null) {
                String js = pendingJs;
                pendingJs = null;
                evalJs(js);
            }
        }
        handleNativeAction(getIntent());
    }

    @Override
    protected void onResume() {
        super.onResume();
        sTaskRemoved = false;
        sUiVisible = true;
        // Some devices lose the WebView render surface while the task is in
        // the background. Without a forced redraw the app comes back as a
        // solid dark/blank rectangle. Resume WebView processing and recreate
        // its layer so the whole page composites again.
        if (webView != null) {
            try { webView.onResume(); } catch (Throwable ignored) {}
            // Delay 2-3 frames so the WebView has actually resumed drawing
            // before we force a redraw — an immediate invalidate can keep the
            // stale blank frame (white screen) after accepting from background.
            webView.postDelayed(() -> {
                try {
                    webView.setLayerType(View.LAYER_TYPE_SOFTWARE, null);
                    webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);
                } catch (Throwable ignored) {}
                webView.requestLayout();
                webView.invalidate();
                // Force a DOM repaint so a stale pre-resume frame (white
                // screen) is replaced with the current call UI.
                webView.evaluateJavascript(
                        "(function(){try{var b=document.body;if(b){b.style.transform='translateZ(0)';"
                                + "void b.offsetHeight;b.style.transform='';}"
                                + "return '1';}catch(e){return '0';}})()",
                        null);
            }, 50);
            // Let the web app clear any stale call-only state (hidden nav,
            // wa-in-call flag) and re-render the current tab on resume.
            webView.postDelayed(() -> {
                try {
                    webView.evaluateJavascript(
                            "(function(){try{window.DuoCallResume&&window.DuoCallResume();window.DuoCallResumeMusic&&window.DuoCallResumeMusic();return true;}catch(e){return false;}})()",
                            null);
                } catch (Throwable ignored) {}
            }, 80);
            // Force-resume music on headless WebView (screen lock / background recovery).
            try {
                doForceMusicResume();
            } catch (Throwable ignored) {}
        }
    }

    @Override
    protected void onPause() {
        // PiP keeps the page visible and able to ring; every other pause
        // (Home, app switch, screen off) hands ringing over to the native
        // listener.
        boolean pip = false;
        try {
            pip = Build.VERSION.SDK_INT >= 24 && isInPictureInPictureMode();
        } catch (Throwable ignored) {
        }
        sUiVisible = pip;
        super.onPause();
    }

    private void handleNativeAction(Intent intent) {
        if (intent == null) {
            return;
        }
        final String nativeUrl = intent.getStringExtra(EXTRA_NATIVE_URL);
        if (nativeUrl != null) {
            intent.removeExtra(EXTRA_NATIVE_URL);
            handleNativeUrl(nativeUrl);
            return;
        }
        final String action = intent.getStringExtra(EXTRA_NATIVE_ACTION);
        if (action == null) {
            return;
        }
        intent.removeExtra(EXTRA_NATIVE_ACTION);
        if (ACTION_ACCEPT.equals(action)) {
            Notifications.cancelIncoming(this);
            runJsWhenReady("window.DuoCallNativeAccept && window.DuoCallNativeAccept()");
        } else if (ACTION_MUSIC_PAUSE.equals(action)) {
            runJsWhenReady("window.DuoCallMusicAction && window.DuoCallMusicAction('pause')");
        } else if (ACTION_MUSIC_PLAY.equals(action)) {
            runJsWhenReady("window.DuoCallMusicAction && window.DuoCallMusicAction('play')");
        } else if (ACTION_MUSIC_PREV.equals(action)) {
            runJsWhenReady("window.DuoCallMusicAction && window.DuoCallMusicAction('prev')");
        } else if (ACTION_MUSIC_NEXT.equals(action)) {
            runJsWhenReady("window.DuoCallMusicAction && window.DuoCallMusicAction('next')");
        }
    }

    private void handleNativeUrl(final String url) {
        if (url == null || url.trim().isEmpty()) {
            return;
        }
        try {
            Notifications.cancelBackgroundIncoming(this);
        } catch (Throwable ignored) {
        }
        runJsWhenReady("window.DuoCallNativeNotificationClick && window.DuoCallNativeNotificationClick("
                + JSONObject.quote(url) + ")");
    }

    /**
     * Handle music action from notification buttons without opening the app.
     * Sends JS directly to the WebView so play/pause/prev/next work from the
     * notification panel.
     */
    public static void handleMusicActionFromNotification(final String action) {
        if (sWebView == null) return;
        final String js =
                "(function(){try{window.DuoCallMusicAction&&window.DuoCallMusicAction('" +
                        action + "');return '1';}catch(e){return '0';}})()";
        new Handler(Looper.getMainLooper()).post(new Runnable() {
            @Override
            public void run() {
                try {
                    sWebView.evaluateJavascript(js, null);
                } catch (Throwable ignored) {}
            }
        });
    }

    /** Tell JS that native Next/Prev changed the queue index. */
    public static void notifyMusicQueueIndex(final int index) {
        if (sWebView == null) return;
        new Handler(Looper.getMainLooper()).post(new Runnable() {
            @Override
            public void run() {
                try {
                    sWebView.evaluateJavascript(
                            "(function(){try{window.DuoCallNativeMusicIndex&&window.DuoCallNativeMusicIndex("
                                    + index + ");return '1';}catch(e){return '0';}})()", null);
                } catch (Throwable ignored) {
                }
            }
        });
    }

    /* Force-resume music on headless WebView + main WebView. Called from onResume,
     * PiP exit, and the JS bridge. */
    private void doForceMusicResume() {
        new Handler(Looper.getMainLooper()).post(new Runnable() {
            @Override
            public void run() {
                try {
                    if (musicWebView != null) {
                        musicWebView.evaluateJavascript(
                                "(function(){try{var v=document.querySelector('video');if(v){if(v.paused){v.play();}return '1';}return '0';}catch(e){return '0';}})()",
                                null);
                    }
                } catch (Throwable ignored) {
                }
                // Also resume on the main WebView (YouTube iframe).
                try {
                    evalJs("(function(){try{window.DuoCallResumeMusic&&window.DuoCallResumeMusic();return '1';}catch(e){return '0';}})()");
                } catch (Throwable ignored) {
                }
            }
        });
    }

    /** True only for the exact DuoCall host or its real subdomains (not evilprivate-...). */
    private static boolean isAppHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase();
        return h.equals("private-duocall.vercel.app") || h.endsWith(".private-duocall.vercel.app");
    }

    /** Only allow HTTPS URLs on the DuoCall domain for cold-start loading. */
    private boolean isAllowedAppUrl(String url) {
        try {
            Uri uri = Uri.parse(url);
            if (!"https".equals(uri.getScheme())) {
                return false;
            }
            String host = uri.getHost();
            return "private-duocall.vercel.app".equals(host)
                    || (host != null && host.endsWith(".private-duocall.vercel.app"));
        } catch (Exception e) {
            return false;
        }
    }

    private void runJsWhenReady(String js) {
        if (pageLoaded) {
            evalJs(js);
        } else {
            pendingJs = js;
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleNativeAction(intent);
    }

    /**
     * Android 14+ requires the user to grant USE_FULL_SCREEN_INTENT before an
     * incoming call can take over the whole screen from the background.
     * Manifest declaration alone is not enough — ask once and link to Settings.
     */
    private void maybeAskFullScreenIntentPermission() {
        if (Build.VERSION.SDK_INT < 34) return;
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null || nm.canUseFullScreenIntent()) return;
            final android.content.SharedPreferences prefs =
                    getSharedPreferences("duocall_prefs", MODE_PRIVATE);
            final String KEY = "duocall.fsi.prompt.v1";
            if (prefs.getBoolean(KEY, false)) return;
            new android.app.AlertDialog.Builder(this)
                    .setTitle("Full-screen incoming calls")
                    .setMessage("Allow DuoCall to show calls full screen even when the app is in the background or the phone is locked?")
                    .setPositiveButton("Open settings",
                            new android.content.DialogInterface.OnClickListener() {
                                @Override
                                public void onClick(android.content.DialogInterface d, int w) {
                                    prefs.edit().putBoolean(KEY, true).apply();
                                    openFullScreenIntentSettings();
                                }
                            })
                    .setNegativeButton("Later",
                            new android.content.DialogInterface.OnClickListener() {
                                @Override
                                public void onClick(android.content.DialogInterface d, int w) {
                                    prefs.edit().putBoolean(KEY, true).apply();
                                }
                            })
                    .setCancelable(true)
                    .show();
        } catch (Throwable ignored) {
        }
    }

    /** Opens the Android 14+ full-screen-intent permission screen. */
    private void openFullScreenIntentSettings() {
        new Handler(Looper.getMainLooper()).post(new Runnable() {
            @Override
            public void run() {
                try {
                    Intent i = new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT,
                            Uri.parse("package:" + getPackageName()));
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(i);
                } catch (Throwable t) {
                    try {
                        Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                Uri.parse("package:" + getPackageName()));
                        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(i);
                    } catch (Throwable ignored) {
                    }
                }
            }
        });
    }

    private void requestRuntimePermissions() {
        if (Build.VERSION.SDK_INT >= 23) {
            ArrayList<String> need = new ArrayList<String>();
            if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                need.add(Manifest.permission.CAMERA);
            }
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                need.add(Manifest.permission.RECORD_AUDIO);
            }
            if (Build.VERSION.SDK_INT >= 33
                    && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                need.add(Manifest.permission.POST_NOTIFICATIONS);
            }
            if (Build.VERSION.SDK_INT >= 31
                    && checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
                need.add(Manifest.permission.BLUETOOTH_CONNECT);
            }
            if (checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) {
                need.add(Manifest.permission.READ_PHONE_STATE);
            }
            if (checkSelfPermission(Manifest.permission.READ_CALL_LOG) != PackageManager.PERMISSION_GRANTED) {
                need.add(Manifest.permission.READ_CALL_LOG);
            }
            if (!need.isEmpty()) {
                requestPermissions(need.toArray(new String[0]), REQ_PERMS);
            }
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_PERMS) {
            for (int i = 0; i < permissions.length; i++) {
                boolean granted = grantResults[i] == PackageManager.PERMISSION_GRANTED;
                if (!granted
                        && (Manifest.permission.CAMERA.equals(permissions[i])
                        || Manifest.permission.RECORD_AUDIO.equals(permissions[i]))) {
                    Toast.makeText(this, "Camera/Mic permission ke bina call nahi chalegi", Toast.LENGTH_LONG).show();
                }
                if (!granted && Build.VERSION.SDK_INT >= 31
                        && Manifest.permission.BLUETOOTH_CONNECT.equals(permissions[i])) {
                    Toast.makeText(this, "Bluetooth permission ke bina BT mic route nahi hoga", Toast.LENGTH_LONG).show();
                }
                if (!granted && (Manifest.permission.READ_PHONE_STATE.equals(permissions[i])
                        || Manifest.permission.READ_CALL_LOG.equals(permissions[i]))) {
                    Toast.makeText(this, "SIM call Telegram ke liye Phone + Call logs permission allow karo", Toast.LENGTH_LONG).show();
                }
            }
            try {
                SimCallStatus.init(this);
                SimCallStatus.checkRecent(this);
            } catch (Throwable ignored) {
            }
        }
    }

    /**
     * One-time background-permission setup (M5 + M3):
     * - Battery optimisation exemption prompt only ONCE (never nag on every launch).
     * - Exact-alarm permission on Android 12+ (API 31+) so the watchdog stays exact;
     *   KeepAliveAlarm already falls back to an inexact alarm if this is denied.
     * A SharedPreferences flag prevents re-prompting once we've asked.
     */
    private void maybeAskBackgroundPermissions() {
        final String KEY = "duocall.bg.perms.asked.v1";
        android.content.SharedPreferences prefs = getSharedPreferences("duocall_prefs", MODE_PRIVATE);
        if (prefs.getBoolean(KEY, false)) return;

        boolean asked = false;
        // Battery exemption (API 23+)
        if (Build.VERSION.SDK_INT >= 23) {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            if (pm != null && !pm.isIgnoringBatteryOptimizations(getPackageName())) {
                try {
                    Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                            Uri.parse("package:" + getPackageName()));
                    startActivity(i);
                    asked = true;
                } catch (Exception ignored) {
                }
            }
        }
        // Exact alarms (API 31+) — only if not already granted.
        if (!asked && Build.VERSION.SDK_INT >= 31) {
            try {
                AlarmManager am = (AlarmManager) getSystemService(ALARM_SERVICE);
                if (am != null && !am.canScheduleExactAlarms()) {
                    startActivity(new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                            Uri.parse("package:" + getPackageName())));
                    asked = true;
                }
            } catch (Exception ignored) {
            }
        }
        if (asked) {
            prefs.edit().putBoolean(KEY, true).apply();
        }
    }

    private boolean hasBluetoothPermission() {
        if (Build.VERSION.SDK_INT >= 31) {
            try {
                return checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT)
                        == PackageManager.PERMISSION_GRANTED;
            } catch (Throwable t) {
                return false;
            }
        }
        return true;
    }

    private boolean isBluetoothHfpConnected() {
        try {
            if (bluetoothAdapter == null || !bluetoothAdapter.isEnabled() || !hasBluetoothPermission()) {
                return false;
            }
            return bluetoothAdapter.getProfileConnectionState(BluetoothProfile.HEADSET)
                    == BluetoothProfile.STATE_CONNECTED;
        } catch (Throwable t) {
            return false;
        }
    }

    private boolean wantsBluetooth() {
        if (speakerRequested || "speaker".equals(preferredRoute) || "phone".equals(preferredRoute)) {
            return false;
        }
        if (!isBluetoothHfpConnected()) {
            return false;
        }
        return "bt".equals(preferredRoute) || "auto".equals(preferredRoute);
    }

    private boolean isBtRouteActive() {
        try {
            if (Build.VERSION.SDK_INT >= 31) {
                AudioDeviceInfo d = audioManager.getCommunicationDevice();
                if (d == null) {
                    return false;
                }
                int type = d.getType();
                return type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                        || type == AudioDeviceInfo.TYPE_BLE_HEADSET;
            }
            return scoConnected;
        } catch (Throwable t) {
            return false;
        }
    }

    private boolean isSpeakerActive() {
        try {
            if (Build.VERSION.SDK_INT >= 31) {
                AudioDeviceInfo d = audioManager.getCommunicationDevice();
                return d != null && d.getType() == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER;
            }
            return audioManager.isSpeakerphoneOn();
        } catch (Throwable t) {
            return false;
        }
    }

    private boolean useSpeakerNow() {
        return speakerRequested || fallbackSpeaker || "speaker".equals(preferredRoute);
    }

    private String currentRouteName() {
        if (isBtRouteActive()) {
            return "bt";
        }
        if (isSpeakerActive()) {
            return "speaker";
        }
        return "phone";
    }

    private void startCallAudio() {
        if (audioManager == null) {
            return;
        }
        if (callAudioActive) {
            applyAudioRoute();
            return;
        }
        callAudioActive = true;
        callAudioStartedAt = System.currentTimeMillis();
        btRouteAttempts = 0;
        btFallbackNotified = false;
        fallbackSpeaker = false;
        legacyScoOn = false;
        scoConnected = false;
        lastNotifiedRoute = "";
        try {
            audioManager.setMode(AudioManager.MODE_IN_COMMUNICATION);
        } catch (Throwable ignored) {
        }
        registerScoReceiver();
        applyAudioRoute();
        startAudioGuard();
        scheduleBtRetries();
        if ("bt".equals(preferredRoute) && !isBluetoothHfpConnected()) {
            notifyWebAudio("bt-unavailable");
        }
    }

    private void stopCallAudio() {
        callAudioActive = false;
        stopAudioGuard();
        unregisterScoReceiver();
        try {
            if (Build.VERSION.SDK_INT >= 31) {
                audioManager.clearCommunicationDevice();
            } else {
                audioManager.setBluetoothScoOn(false);
                audioManager.stopBluetoothSco();
                audioManager.setSpeakerphoneOn(false);
            }
        } catch (Throwable ignored) {
        }
        try {
            audioManager.setMode(AudioManager.MODE_NORMAL);
        } catch (Throwable ignored) {
        }
        legacyScoOn = false;
        scoConnected = false;
        fallbackSpeaker = false;
        btFallbackNotified = false;
        speakerRequested = false;
        preferredRoute = "auto";
        lastNotifiedRoute = "";
    }

    private void applyAudioRoute() {
        if (!callAudioActive || audioManager == null) {
            return;
        }
        try {
            audioManager.setMode(AudioManager.MODE_IN_COMMUNICATION);
        } catch (Throwable ignored) {
        }
        boolean speaker = useSpeakerNow();
        boolean bt = !speaker && wantsBluetooth();
        if (Build.VERSION.SDK_INT >= 31) {
            applyRouteModern(bt, speaker);
        } else {
            applyRouteLegacy(bt, speaker);
        }
        notifyWebAudio("route");
    }

    private void applyRouteModern(boolean bt, boolean speaker) {
        if (!bt && !speaker && "auto".equals(preferredRoute)) {
            try {
                audioManager.clearCommunicationDevice();
            } catch (Throwable ignored) {
            }
            return;
        }
        try {
            AudioDeviceInfo target = null;
            for (AudioDeviceInfo d : audioManager.getAvailableCommunicationDevices()) {
                int type = d.getType();
                if (bt && (type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                        || type == AudioDeviceInfo.TYPE_BLE_HEADSET)) {
                    target = d;
                    break;
                }
                if (speaker && type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) {
                    target = d;
                    break;
                }
                if (!bt && !speaker && type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) {
                    target = d;
                }
            }
            if (target != null) {
                audioManager.setCommunicationDevice(target);
            } else if (bt) {
                audioManager.clearCommunicationDevice();
            }
        } catch (Throwable ignored) {
        }
    }

    private void applyRouteLegacy(boolean bt, boolean speaker) {
        try {
            if (bt) {
                audioManager.setSpeakerphoneOn(false);
                if (!legacyScoOn) {
                    audioManager.setBluetoothScoOn(true);
                    audioManager.startBluetoothSco();
                    legacyScoOn = true;
                }
            } else {
                if (legacyScoOn) {
                    audioManager.setBluetoothScoOn(false);
                    audioManager.stopBluetoothSco();
                    legacyScoOn = false;
                    scoConnected = false;
                }
                audioManager.setSpeakerphoneOn(speaker);
            }
        } catch (Throwable t) {
            try {
                audioManager.setSpeakerphoneOn(speaker);
            } catch (Throwable ignored) {
            }
        }
    }

    private void scheduleRouteReapply() {
        long[] delays = new long[]{300L, 900L, 1800L};
        for (final long delay : delays) {
            audioHandler.postDelayed(new Runnable() {
                @Override
                public void run() {
                    if (callAudioActive) {
                        applyAudioRoute();
                    }
                }
            }, delay);
        }
    }

    private void scheduleBtRetries() {
        long[] delays = new long[]{300L, 1000L, 2000L, 3000L};
        for (final long delay : delays) {
            audioHandler.postDelayed(new Runnable() {
                @Override
                public void run() {
                    if (!callAudioActive || !wantsBluetooth() || isBtRouteActive()) {
                        return;
                    }
                    btRouteAttempts++;
                    applyAudioRoute();
                }
            }, delay);
        }
        audioHandler.postDelayed(new Runnable() {
            @Override
            public void run() {
                if (!callAudioActive || !wantsBluetooth() || isBtRouteActive()) {
                    return;
                }
                if (!btFallbackNotified) {
                    btFallbackNotified = true;
                    fallbackSpeaker = true;
                    applyAudioRoute();
                    notifyWebAudio("bt-failed");
                }
            }
        }, 3500L);
        audioHandler.postDelayed(new Runnable() {
            @Override
            public void run() {
                if (callAudioActive && wantsBluetooth() && !isBtRouteActive()) {
                    applyAudioRoute();
                }
            }
        }, 7000L);
    }

    /**
     * Samples the main thread: posts a no-op and, when it takes more than
     * 100ms to run, stores the stack of whatever the main thread is stuck in.
     * This is the only way to name the culprit without adb.
     */
    private void startMainWatchdog() {
        if (sWatchRunning) return;
        sWatchRunning = true;
        sMainWatch = "";
        sPingWorst = 0;
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                final Thread ui = Looper.getMainLooper().getThread();
                for (int i = 0; i < 40; i++) {
                    final long t0 = System.nanoTime();
                    final java.util.concurrent.CountDownLatch latch =
                            new java.util.concurrent.CountDownLatch(1);
                    new Handler(Looper.getMainLooper()).post(new Runnable() {
                        @Override
                        public void run() {
                            int delay = (int) ((System.nanoTime() - t0) / 1000000L);
                            if (delay > sPingWorst) sPingWorst = delay;
                            latch.countDown();
                        }
                    });
                    try {
                        latch.await(4, java.util.concurrent.TimeUnit.SECONDS);
                    } catch (Throwable ignored) {
                    }
                    if (sPingWorst > 100) {
                        StringBuilder sb = new StringBuilder();
                        sb.append("main thread blocked ").append(sPingWorst).append("ms\n");
                        try {
                            StackTraceElement[] st = ui.getStackTrace();
                            int n = Math.min(st.length, 18);
                            for (int j = 0; j < n; j++) {
                                sb.append("  ").append(st[j]).append("\n");
                            }
                        } catch (Throwable ignored) {
                        }
                        sMainWatch = sb.toString();
                        break;
                    }
                    try {
                        Thread.sleep(200);
                    } catch (Throwable ignored) {
                    }
                }
                if (sMainWatch.length() == 0) {
                    sMainWatch = "main thread responsive (worst " + sPingWorst + "ms)";
                }
                sWatchRunning = false;
            }
        }, "dc-main-watchdog");
        t.setDaemon(true);
        t.start();
    }

    private void startAudioGuard() {
        stopAudioGuard();
        audioGuard = new Runnable() {
            @Override
            public void run() {
                if (!callAudioActive) {
                    return;
                }
                boolean modeFixed = false;
                try {
                    if (audioManager.getMode() != AudioManager.MODE_IN_COMMUNICATION) {
                        audioManager.setMode(AudioManager.MODE_IN_COMMUNICATION);
                        modeFixed = true;
                    }
                } catch (Throwable ignored) {
                }
                if (modeFixed && wantsBluetooth() && !isBtRouteActive()) {
                    applyAudioRoute();
                }
                long elapsed = System.currentTimeMillis() - callAudioStartedAt;
                if (elapsed < 15000L) {
                    boolean mismatch = false;
                    if (wantsBluetooth() && !isBtRouteActive()) {
                        mismatch = true;
                    }
                    if (useSpeakerNow() && !isSpeakerActive()) {
                        mismatch = true;
                    }
                    if ("phone".equals(preferredRoute) && (isBtRouteActive() || isSpeakerActive())) {
                        mismatch = true;
                    }
                    if (mismatch) {
                        applyAudioRoute();
                    }
                }
                audioHandler.postDelayed(this, 1000L);
            }
        };
        audioHandler.postDelayed(audioGuard, 1000L);
    }

    private void stopAudioGuard() {
        if (audioGuard != null) {
            audioHandler.removeCallbacks(audioGuard);
            audioGuard = null;
        }
    }

    private void registerScoReceiver() {
        if (scoReceiverRegistered) {
            return;
        }
        try {
            registerReceiver(scoReceiver, new IntentFilter(AudioManager.ACTION_SCO_AUDIO_STATE_UPDATED));
            scoReceiverRegistered = true;
        } catch (Throwable ignored) {
        }
    }

    private void unregisterScoReceiver() {
        if (!scoReceiverRegistered) {
            return;
        }
        try {
            unregisterReceiver(scoReceiver);
        } catch (Throwable ignored) {
        }
        scoReceiverRegistered = false;
    }

    private void notifyWebAudio(String event) {
        try {
            String route = currentRouteName();
            if ("route".equals(event) && route.equals(lastNotifiedRoute)) {
                return;
            }
            lastNotifiedRoute = route;
            JSONObject o = new JSONObject();
            o.put("event", event);
            o.put("route", route);
            o.put("preferred", preferredRoute);
            o.put("btHfp", isBluetoothHfpConnected());
            o.put("sco", isBtRouteActive());
            o.put("speaker", isSpeakerActive());
            evalJs("window.DuoCallAudioEvent && window.DuoCallAudioEvent("
                    + JSONObject.quote(o.toString()) + ")");
        } catch (Throwable ignored) {
        }
    }

    private String audioRouteJson() {
        try {
            JSONObject o = new JSONObject();
            o.put("route", currentRouteName());
            o.put("preferred", preferredRoute);
            o.put("speaker", isSpeakerActive());
            o.put("btHfp", isBluetoothHfpConnected());
            o.put("sco", isBtRouteActive());
            o.put("mode", audioManager != null ? audioManager.getMode() : -1);
            o.put("active", callAudioActive);
            return o.toString();
        } catch (Throwable t) {
            return "{}";
        }
    }

    public class NativeBridge {

        /**
         * Counts the app's own vsync callbacks for ~1.5s. Comparing this with
         * the WebView's frame rate separates two very different faults:
         * low native fps  => the window/display is being throttled,
         * low WebView fps with healthy native fps => the renderer is stuck.
         */
        @JavascriptInterface
        public void startProbe() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        sProbeState = "sampling";
                        sNativeFps = -1;
                        sProbeStart = 0;
                        sProbeCount = 0;
                        android.view.Choreographer.getInstance().postFrameCallback(probeCallback);
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        @JavascriptInterface
        public void startWatch() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    startMainWatchdog();
                }
            });
        }

        @JavascriptInterface
        public String watch() {
            return sMainWatch.length() == 0 ? "sampling" : sMainWatch;
        }

        @JavascriptInterface
        public String probe() {
            int hz = 0;
            try {
                android.view.Display d = getWindowManager().getDefaultDisplay();
                if (Build.VERSION.SDK_INT >= 23) {
                    hz = Math.round(d.getMode().getRefreshRate());
                } else {
                    hz = Math.round(d.getRefreshRate());
                }
            } catch (Throwable ignored) {
            }
            boolean powerSave = false;
            try {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                powerSave = pm != null && pm.isPowerSaveMode();
            } catch (Throwable ignored) {
            }
            boolean lowRam = false;
            try {
                android.app.ActivityManager am =
                        (android.app.ActivityManager) getSystemService(Context.ACTIVITY_SERVICE);
                lowRam = am != null && am.isLowRamDevice();
            } catch (Throwable ignored) {
            }
            boolean hw = sWebView != null && sWebView.isHardwareAccelerated();
            return sProbeState + "|" + sNativeFps + "|" + hz + "|" + (hw ? 1 : 0)
                    + "|" + (lowRam ? 1 : 0) + "|" + (powerSave ? 1 : 0)
                    + "|" + Build.MANUFACTURER + " " + Build.MODEL + "|"
                    + Build.VERSION.SDK_INT;
        }

        @JavascriptInterface
        public void setCallActive(final boolean active) {
            Handler h = new Handler(Looper.getMainLooper());
            h.post(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (active) {
                            CallStatus.onCallStarted(MainActivity.this);
                        } else {
                            CallStatus.onCallEnded(MainActivity.this);
                        }
                    } catch (Throwable ignored) {
                    }
                    try {
                        if (active) {
                            startCallAudio();
                            updatePipParams();
                            Notifications.cancelIncoming(MainActivity.this);
                            // A call takes over audio; stop the media foreground service.
                            try {
                                stopService(new Intent(MainActivity.this, MusicService.class));
                            } catch (Throwable ignored) {
                            }
                            Intent svc = new Intent(MainActivity.this, CallService.class);
                            if (Build.VERSION.SDK_INT >= 26) {
                                startForegroundService(svc);
                            } else {
                                startService(svc);
                            }
                            // Screen off when the phone is held to the ear.
                            try {
                                ProximityController.get(MainActivity.this).start(MainActivity.this);
                            } catch (Throwable ignored) {
                            }
                        } else {
                            stopCallAudio();
                            updatePipParams();
                            stopService(new Intent(MainActivity.this, CallService.class));
                            try {
                                ProximityController.get(MainActivity.this).stop();
                            } catch (Throwable ignored) {
                            }
                        }
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        @JavascriptInterface
        public void setMusicActive(final boolean active) {
            Handler h = new Handler(Looper.getMainLooper());
            h.post(new Runnable() {
                @Override
                public void run() {
                    try {
                        musicActive = active;
                        updatePipParams();
                        Intent svc = new Intent(MainActivity.this, MusicService.class);
                        if (active) {
                            if (Build.VERSION.SDK_INT >= 26) {
                                startForegroundService(svc);
                            } else {
                                startService(svc);
                            }
                        } else {
                            MusicService.pauseNativeAudio();
                            stopService(svc);
                        }
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        @JavascriptInterface
        public void setMusicMeta(final String title, final String artist, final String artworkUrl) {
            Handler h = new Handler(Looper.getMainLooper());
            h.post(new Runnable() {
                @Override
                public void run() {
                    try {
                        MusicService.updateMeta(MainActivity.this, title, artist, artworkUrl);
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        /* ---- Renderer priority (Rave: setRendererPriorityPolicy WAIVED) ----
         * Tells Android to keep the WebView renderer alive in the background
         * so YouTube audio does not stop when the screen turns off. */
        @JavascriptInterface
        public void setRendererPriority(final boolean waived) {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (waived && !rendererPriorityWaived) {
                            if (android.os.Build.VERSION.SDK_INT >= 26) {
                                webView.setRendererPriorityPolicy(
                                        android.webkit.WebView.RENDERER_PRIORITY_WAIVED, true);
                            }
                            rendererPriorityWaived = true;
                        } else if (!waived && rendererPriorityWaived) {
                            if (android.os.Build.VERSION.SDK_INT >= 26) {
                                // 0 = RENDERER_PRIORITY_NORMAL (not exposed as a
                                // constant on all API levels), waived=false.
                                webView.setRendererPriorityPolicy(0, false);
                            }
                            rendererPriorityWaived = false;
                        }
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        /* ---- Headless music WebView ----
         * Load a URL (e.g. YouTube watch/embed) in the background WebView so
         * audio keeps playing when the main activity is paused / screen off. */
        @JavascriptInterface
        public void loadMusicUrl(final String url) {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (musicWebView != null && url != null && !url.isEmpty()) {
                            musicWebView.loadUrl(url);
                        }
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        @JavascriptInterface
        public void musicWebViewPlay() {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (musicWebView != null) {
                            musicWebView.evaluateJavascript(
                                    "(function(){try{var v=document.querySelector('video');if(v&&v.paused)v.play();return '1';}catch(e){return '0';}})()",
                                    null);
                        }
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        @JavascriptInterface
        public void musicWebViewPause() {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (musicWebView != null) {
                            musicWebView.evaluateJavascript(
                                    "(function(){try{var v=document.querySelector('video');if(v&&!v.paused)v.pause();return '1';}catch(e){return '0';}})()",
                                    null);
                        }
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        @JavascriptInterface
        public void setMusicUserAgentDesktop(final boolean desktop) {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (musicWebView != null) {
                            WebSettings ms = musicWebView.getSettings();
                            if (desktop) {
                                ms.setUserAgentString("Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                                        + "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 "
                                        + "Safari/537.36 DuoCallAPK/1.0");
                            } else {
                                ms.setUserAgentString(ms.getUserAgentString() + " DuoCallAPK/1.0");
                            }
                        }
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        /* Load a YouTube embed URL in the headless WebView and inject an
         * auto-play script once the page finishes loading, so playback starts
         * without requiring a user gesture. */
        @JavascriptInterface
        public void loadMusicUrlAutoPlay(final String url) {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (musicWebView != null && url != null && !url.isEmpty()) {
                            musicWebView.loadUrl(url);
                        }
                    } catch (Throwable ignored) {}
                }
            });
        }

        /* Force-resume playback in the headless music WebView. Called from JS
         * when music resumes after screen-off / PiP / background. Tries multiple
         * times because YouTube embed may block autoplay on first attempt. */
        @JavascriptInterface
        public void musicWebViewAutoPlay() {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (musicWebView == null) return;
                        final WebView fv = musicWebView;
                        final String js =
                                "(function(){try{" +
                                "var v=document.querySelector('video');" +
                                "if(v&&v.paused){v.muted=true;v.play();return '1';}" +
                                "return '0';}catch(e){return '0';}})()";
                        fv.evaluateJavascript(js, null);
                        new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(new Runnable() {
                            @Override
                            public void run() {
                                try { fv.evaluateJavascript(js, null); } catch (Throwable ignored) {}
                            }
                        }, 800);
                        new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(new Runnable() {
                            @Override
                            public void run() {
                                try { fv.evaluateJavascript(js, null); } catch (Throwable ignored) {}
                            }
                        }, 2000);
                    } catch (Throwable ignored) {}
                }
            });
        }

        /* Execute arbitrary JavaScript in the headless music WebView. Used to
         * interact with the YouTube embed player (play, pause, seek, etc.). */
        @JavascriptInterface
        public void musicWebViewExecuteJS(final String js) {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (musicWebView != null && js != null && !js.isEmpty()) {
                            musicWebView.evaluateJavascript(js, null);
                        }
                    } catch (Throwable ignored) {}
                }
            });
        }

        /* Get the current video state from the headless WebView. Returns a
         * JSON string: {"paused":true,"currentTime":12.5,"duration":240.0} */
        @JavascriptInterface
        public String musicWebViewGetVideoState() {
            try {
                if (musicWebView == null) return "{}";
                final String[] result = {""};
                final java.util.concurrent.CountDownLatch latch =
                        new java.util.concurrent.CountDownLatch(1);
                new Handler(Looper.getMainLooper()).post(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            musicWebView.evaluateJavascript(
                                    "(function(){try{var v=document.querySelector('video');" +
                                    "if(!v)return JSON.stringify({paused:true,currentTime:0,duration:0});" +
                                    "return JSON.stringify({" +
                                    "paused:v.paused," +
                                    "currentTime:v.currentTime," +
                                    "duration:v.duration" +
                                    "});}catch(e){return JSON.stringify({error:e.message});}})()",
                                    new ValueCallback<String>() {
                                        @Override
                                        public void onReceiveValue(String value) {
                                            result[0] = value;
                                            latch.countDown();
                                        }
                                    });
                        } catch (Throwable ignored) {
                            result[0] = "{}";
                            latch.countDown();
                        }
                    }
                });
                try { latch.await(2000, java.util.concurrent.TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) {}
                return result[0];
            } catch (Throwable ignored) {
                return "{}";
            }
        }

        @JavascriptInterface
        public void forceMusicResume() {
            doForceMusicResume();
        }

        /* ---- Direct audio stream playback (Option B) ----
         * Plays YouTube audio directly via MediaPlayer, bypassing the WebView.
         * Works on lock screen without needing the YouTube iframe player. */

        @JavascriptInterface
        public void startDirectAudio(final String value) {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent intent = new Intent(MainActivity.this, MusicService.class);
                        intent.putExtra("action", "play_direct");
                        // app.js passes a YouTube video ID (no scheme). If it is
                        // a full URL, treat it as a resolved audio stream.
                        if (value != null && (value.startsWith("http://") || value.startsWith("https://"))) {
                            intent.putExtra("audio_url", value);
                        } else {
                            intent.putExtra("video_id", value);
                        }
                        startService(intent);
                    } catch (Throwable ignored) {}
                }
            });
        }

        /** True when ExoPlayer is the active audio source; JS keeps the
         * YouTube iframe muted in that case so screen-off never cuts sound. */
        @JavascriptInterface
        public boolean isNativeAudioPlaying() {
            try { return MusicService.isNativePlaying(); } catch (Throwable t) { return false; }
        }

        /** Resume ExoPlayer without re-resolving the stream. */
        @JavascriptInterface
        public void resumeDirectAudio() {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent intent = new Intent(MainActivity.this, MusicService.class);
                        intent.putExtra("action", "resume_direct");
                        startService(intent);
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        /** JS sends its full queue so lock-screen Next/Prev work natively. */
        /** Ask once to exempt DuoCall from Doze so screen-off music is never cut. */
        @JavascriptInterface
        public void requestBatteryOptimizationExempt() {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (Build.VERSION.SDK_INT < 26 || sBatteryPromptShown) return;
                        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
                        if (pm == null || pm.isIgnoringBatteryOptimizations(getPackageName())) return;
                        Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                        i.setData(Uri.parse("package:" + getPackageName()));
                        sBatteryPromptShown = true;
                        startActivity(i);
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        @JavascriptInterface
        public void setNativeQueue(final String json) {
            try {
                MusicService.setQueueJson(json);
            } catch (Throwable ignored) {
            }
        }

        @JavascriptInterface
        public String getNativeMusicState() {
            try {
                return MusicService.getStateJson();
            } catch (Throwable t) {
                return "{}";
            }
        }

        @JavascriptInterface
        public String getNativeMusicDebug() {
            try {
                return MusicService.getDebugJson();
            } catch (Throwable t) {
                return "{}";
            }
        }

        @JavascriptInterface
        public void seekDirectAudio(final double seconds) {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent intent = new Intent(MainActivity.this, MusicService.class);
                        intent.putExtra("action", "seek_direct");
                        intent.putExtra("position_ms", (int) (Math.max(0, seconds) * 1000));
                        startService(intent);
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        @JavascriptInterface
        public void setMusicVolume(final int volume, final boolean muted) {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent intent = new Intent(MainActivity.this, MusicService.class);
                        intent.putExtra("action", "volume_direct");
                        intent.putExtra("volume", volume);
                        intent.putExtra("muted", muted);
                        startService(intent);
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        @JavascriptInterface
        public void pauseDirectAudio() {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent intent = new Intent(MainActivity.this, MusicService.class);
                        intent.putExtra("action", "pause_direct");
                        startService(intent);
                    } catch (Throwable ignored) {}
                }
            });
        }

        @JavascriptInterface
        public void stopDirectAudio() {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent intent = new Intent(MainActivity.this, MusicService.class);
                        intent.putExtra("action", "stop_direct");
                        startService(intent);
                    } catch (Throwable ignored) {}
                }
            });
        }

        /* Load a YouTube embed URL in the headless WebView, extract the direct
         * audio stream URL from the page, and start MediaPlayer playback.
         * This is the Rave-style approach: load YouTube page, extract stream URL,
         * then play audio directly via MediaPlayer. */
        @JavascriptInterface
        public void loadYouTubeAndExtractAudio(final String url) {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (musicWebView != null && url != null && !url.isEmpty()) {
                            musicWebView.loadUrl(url);
                        }
                    } catch (Throwable ignored) {}
                }
            });
        }

        @JavascriptInterface
        public String listAudioDevices() {
            JSONArray arr = new JSONArray();
            if (audioManager == null) {
                return arr.toString();
            }
            try {
                for (AudioDeviceInfo d : audioManager.getDevices(AudioManager.GET_DEVICES_ALL)) {
                    JSONObject o = new JSONObject();
                    o.put("id", d.getId());
                    o.put("type", d.getType());
                    CharSequence name = d.getProductName();
                    o.put("name", name != null ? name.toString() : ("type " + d.getType()));
                    o.put("input", d.isSource());
                    o.put("output", d.isSink());
                    arr.put(o);
                }
            } catch (Throwable ignored) {
            }
            return arr.toString();
        }

        @JavascriptInterface
        public String getAudioRoute() {
            return audioRouteJson();
        }

        @JavascriptInterface
        public boolean isBluetoothConnected() {
            return isBluetoothHfpConnected();
        }

        @JavascriptInterface
        public void setAudioRoute(final String route) {
            audioHandler.post(new Runnable() {
                @Override
                public void run() {
                    String r = route == null ? "auto" : route;
                    if (!"auto".equals(r) && !"bt".equals(r) && !"phone".equals(r) && !"speaker".equals(r)) {
                        r = "auto";
                    }
                    preferredRoute = r;
                    speakerRequested = "speaker".equals(r);
                    fallbackSpeaker = false;
                    if (callAudioActive) {
                        applyAudioRoute();
                    } else {
                        notifyWebAudio("route");
                    }
                    if ("bt".equals(r) && !isBluetoothHfpConnected()) {
                        notifyWebAudio("bt-unavailable");
                    }
                }
            });
        }

        @JavascriptInterface
        public void setSpeaker(final boolean on) {
            audioHandler.post(new Runnable() {
                @Override
                public void run() {
                    speakerRequested = on;
                    fallbackSpeaker = false;
                    preferredRoute = on ? "speaker" : "auto";
                    if (callAudioActive) {
                        applyAudioRoute();
                    } else {
                        notifyWebAudio("route");
                    }
                }
            });
        }

        @JavascriptInterface
        public void retryBluetooth() {
            audioHandler.post(new Runnable() {
                @Override
                public void run() {
                    fallbackSpeaker = false;
                    btFallbackNotified = false;
                    lastNotifiedRoute = "";
                    if (!callAudioActive) {
                        preferredRoute = "bt";
                        notifyWebAudio("bt-retry");
                        return;
                    }
                    if (!isBluetoothHfpConnected()) {
                        notifyWebAudio("bt-unavailable");
                        return;
                    }
                    preferredRoute = "bt";
                    applyAudioRoute();
                    scheduleBtRetries();
                    notifyWebAudio("bt-retry");
                }
            });
        }

        @JavascriptInterface
        public String platform() {
            return "android-apk";
        }

        /**
         * Stable per-install device identity for pairing + number registration.
         * Stored in native SharedPreferences so it survives clearing the app's
         * data and reinstalling the APK (same signing key). On first run it is
         * derived from ANDROID_ID. The web/TV build has no bridge, so app.js
         * falls back to its localStorage id there.
         */
        @JavascriptInterface
        public String getDeviceId() {
            try {
                android.content.SharedPreferences sp =
                        getSharedPreferences("duocall_identity", MODE_PRIVATE);
                String id = sp.getString("device_id", null);
                if (id != null && id.length() > 0) return id;
                String aid = Settings.Secure.getString(
                        getContentResolver(), Settings.Secure.ANDROID_ID);
                id = "dc-" + ((aid != null && aid.length() > 0)
                        ? aid.toLowerCase()
                        : java.util.UUID.randomUUID().toString()
                              .replace("-", "").substring(0, 16));
                sp.edit().putString("device_id", id).apply();
                return id;
            } catch (Throwable t) {
                return "";
            }
        }

        /**
         * One-time migration: adopt an existing localStorage pair code so a
         * current pairing keeps working after this update. app.js calls this
         * only when the stored web code differs from the native id.
         */
        @JavascriptInterface
        public void adoptDeviceId(String id) {
            try {
                if (id == null || id.length() == 0) return;
                getSharedPreferences("duocall_identity", MODE_PRIVATE)
                        .edit().putString("device_id", id).apply();
            } catch (Throwable t) {}
        }

        /**
         * Version string for the settings screen: the installed APK version plus
         * the Android System WebView version. The WebView version matters for
         * rendering performance — an outdated provider is the usual reason the
         * same page scrolls better in Chrome than in the APK.
         */
        @JavascriptInterface
        public String getApkVersion() {
            String apk = "?";
            try {
                apk = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (Throwable ignored) {
            }
            String webview = "?";
            try {
                if (Build.VERSION.SDK_INT >= 26) {
                    android.content.pm.PackageInfo pi = WebView.getCurrentWebViewPackage();
                    if (pi != null) {
                        webview = pi.versionName + " (" + pi.packageName + ")";
                    }
                }
            } catch (Throwable ignored) {
            }
            return "APK " + apk + " · WebView " + webview;
        }

        @JavascriptInterface
        public void setPushTopic(final String topic) {
            // Legacy bridge kept for old web builds. The topic argument is a
            // one-way SHA-256 hash (duocall2-<hash>) and cannot be reversed into
            // roomKey/role, so we intentionally restart from the context stored
            // by setPushContext() — the authoritative path used by the current
            // web app. No behaviour change; documented so it isn't "fixed" wrongly.
            if (topic == null || topic.trim().isEmpty()) {
                return;
            }
            try {
                NtfyCallListener.start(MainActivity.this);
            } catch (Throwable ignored) {
            }
        }

        /**
         * Give the native listener the current room + role + device id. The
         * listener subscribes to BOTH role topics so a call arrives even when
         * both phones selected the same role. Called on load and after
         * role/room changes.
         */
        @JavascriptInterface
        public void setPushContext(final String roomKey, final String role, final String deviceId) {
            if (roomKey == null || role == null) {
                return;
            }
            final String rk = roomKey.trim();
            final String rl = role.trim();
            if (rk.isEmpty()
                    || (!"user1".equals(rl) && !"user2".equals(rl))) {
                return;
            }
            final String did = deviceId == null ? "" : deviceId.trim();
            try {
                NtfyCallListener.setContext(MainActivity.this, rk, rl, did);
                NtfyCallListener.start(MainActivity.this, rk, rl, did);
            } catch (Throwable ignored) {
            }
            try {
                NativePresence.start(MainActivity.this, rk, rl, did);
            } catch (Throwable ignored) {
            }
        }

        /** Native presence is available in the APK (web has no such bridge). */
        @JavascriptInterface
        public boolean hasNativePresence() {
            return true;
        }

        /**
         * Publish an incoming-call push over the existing MQTT connection.
         * JS hands us the ntfy-style JSON body + the target role; native sends
         * it to duocall/<hash>/c/<role>. Returns true when actually sent, so
         * the web layer can decide whether it still needs the ntfy fallback.
         */
        @JavascriptInterface
        public boolean publishMqttCall(final String targetRole, final String payloadJson) {
            if (payloadJson == null || payloadJson.length() > 4096) return false;
            try {
                return NativePresence.publishCall(targetRole, payloadJson);
            } catch (Throwable ignored) {
                return false;
            }
        }

        /** Current partner presence tracked by the native service. */
        @JavascriptInterface
        public boolean isPartnerOnlineNative() {
            try {
                return NativePresence.isPartnerOnline();
            } catch (Throwable t) {
                return false;
            }
        }

        /** One-line native presence state for Settings diagnostics. */
        @JavascriptInterface
        public String presenceDebug() {
            try {
                return NativePresence.debugState();
            } catch (Throwable t) {
                return "presence error";
            }
        }

        @JavascriptInterface
        public void showIncomingCall(final String name, final boolean hasVideo) {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        CallStatus.onIncomingRinging(MainActivity.this, name, hasVideo);
                    } catch (Throwable ignored) {
                    }
                    try {
                        Notifications.showIncoming(MainActivity.this, name, hasVideo);
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        @JavascriptInterface
        public void stopIncomingCall() {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        CallStatus.onIncomingStopped(MainActivity.this);
                    } catch (Throwable ignored) {
                    }
                    try {
                        Notifications.cancelIncoming(MainActivity.this);
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        /** Rings exactly like a real background web call (sound + notification). */
        @JavascriptInterface
        public void testRing() {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        Notifications.showBackgroundIncoming(MainActivity.this,
                                "Test incoming call",
                                "DuoCall test ring — awaz aur notification dono aani chahiye",
                                null);
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        @JavascriptInterface
        public void stopRing() {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        Notifications.cancelBackgroundIncoming(MainActivity.this);
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        /** Live background-push state, so ringing problems are never guessed. */
        @JavascriptInterface
        public String pushDiag() {
            try {
                return NtfyCallListener.debugState(MainActivity.this);
            } catch (Throwable t) {
                return "diag error: " + t;
            }
        }

        /** Native presence state, appended to the Settings Push line. */
        @JavascriptInterface
        public String presenceDiag() {
            try {
                return NativePresence.debugState();
            } catch (Throwable t) {
                return "presence error: " + t;
            }
        }

        /** Force an immediate presence heartbeat (manual retry). */
        @JavascriptInterface
        public void presencePing() {
            try {
                NativePresence.pingNow();
            } catch (Throwable ignored) {
            }
        }

        /** Is PresenceService still alive in this process? */
        @JavascriptInterface
        public String bgState() {
            return Boolean.toString(PresenceService.isRunning());
        }

        /** Proximity sensor state for call screen-off diagnostics. */
        @JavascriptInterface
        public String proximityDiag() {
            try {
                return ProximityController.get(MainActivity.this).diag();
            } catch (Throwable t) {
                return "unavailable";
            }
        }

        /** Android 14+ full-screen incoming-call permission state. */
        @JavascriptInterface
        public boolean fullScreenIntentAllowed() {
            if (Build.VERSION.SDK_INT < 34) return true;
            try {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                return nm != null && nm.canUseFullScreenIntent();
            } catch (Throwable t) {
                return true;
            }
        }

        /** Opens Settings so the user can grant full-screen call permission. */
        @JavascriptInterface
        public void openFullScreenIntentSettings() {
            MainActivity.this.openFullScreenIntentSettings();
        }

        /** Battery / OEM background-restriction diagnostics for call reliability. */
        @JavascriptInterface
        public String batteryDiag() {
            try {
                int pct = DeviceStatus.batteryPct(MainActivity.this);
                boolean charging = DeviceStatus.charging(MainActivity.this);
                return "{\"battery%\": " + pct + ", \"charging\": " + charging
                        + ", \"dozeWhitelist\": " + isIgnoringBatteryOptimizations()
                        + ", \"fgService\": " + PresenceService.isRunning() + "}";
            } catch (Throwable t) {
                return "{\"error\": \"unavailable\"}";
            }
        }

        private boolean isIgnoringBatteryOptimizations() {
            try {
                android.os.PowerManager pm = (android.os.PowerManager) getSystemService(Context.POWER_SERVICE);
                return pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
            } catch (Throwable t) {
                return false;
            }
        }

        /** Last measured ring latency in ms, or -1 if none yet. */
        @JavascriptInterface
        public long getLastRingLatencyMs() {
            return NtfyCallListener.getLastRingLatencyMs();
        }

        /**
         * Opens the OEM screens that decide whether the background service
         * survives a "Boost": MIUI autostart first, app details as fallback.
         */
        @JavascriptInterface
        public void openBackgroundSettings() {
            new Handler(Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    boolean opened = false;
                    try {
                        Intent i = new Intent();
                        i.setComponent(new android.content.ComponentName(
                                "com.miui.securitycenter",
                                "com.miui.permcenter.autostart.AutoStartManagementActivity"));
                        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(i);
                        opened = true;
                    } catch (Throwable ignored) {
                    }
                    if (opened) return;
                    try {
                        Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                Uri.parse("package:" + getPackageName()));
                        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(i);
                        return;
                    } catch (Throwable ignored) {
                    }
                    try {
                        Intent i = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(i);
                    } catch (Throwable ignored) {
                    }
                }
            });
        }
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        // Let onBackPressed handle BACK so the web app can step back one
        // screen instead of the WebView navigating history / exiting the app.
        return super.onKeyDown(keyCode, event);
    }

    @Override
    public void onBackPressed() {
        // Ask the web app first: it knows which screen/modal is open and can
        // go back exactly one step (music -> chats, chat -> list, etc.). This
        // prevents the hardware/swipe back from backing out of the whole app.
        if (webView != null) {
            try {
                webView.evaluateJavascript(
                        "(function(){try{return !!(window.DuoCallBack && window.DuoCallBack());}catch(e){return false;}})()",
                        value -> {
                            if ("true".equals(value)) return; // JS handled one step back
                            runOnUiThread(this::backToBackground);
                        });
                return;
            } catch (Throwable ignored) {
            }
        }
        backToBackground();
    }

    /** Fallback when the web app has no screen left to step back from. */
    private void backToBackground() {
        long now = System.currentTimeMillis();
        if (now - lastBackPress < 2000) {
            // Keep the activity (and WebView) alive in the background so web
            // calls can still ring. Use Settings > Force stop for a real stop.
            moveTaskToBack(true);
        } else {
            lastBackPress = now;
            Toast.makeText(this, "Background me active rakhne ke liye dobara back dabao",
                    Toast.LENGTH_SHORT).show();
        }
    }

    @Override
    protected void onDestroy() {
        try {
            ProximityController.get(this).stop();
        } catch (Throwable ignored) {
        }
        try {
            stopCallAudio();
        } catch (Throwable ignored) {
        }
        try {
            stopService(new Intent(this, MusicService.class));
        } catch (Throwable ignored) {
        }
        try {
            CallStatus.onCallEnded(this);
        } catch (Throwable ignored) {
        }
        if (sWebView == webView) {
            sWebView = null;
            sPageLoaded = false;
        }
        if (webView != null) {
            webView.destroy();
        }
        super.onDestroy();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE_CHOOSER) {
            if (filePathCallback != null) {
                Uri[] results = null;
                if (resultCode == RESULT_OK && data != null) {
                    if (data.getClipData() != null) {
                        int count = data.getClipData().getItemCount();
                        results = new Uri[count];
                        for (int i = 0; i < count; i++) {
                            results[i] = data.getClipData().getItemAt(i).getUri();
                        }
                    } else if (data.getData() != null) {
                        results = new Uri[]{ data.getData() };
                    }
                }
                try {
                    filePathCallback.onReceiveValue(results);
                } catch (Throwable ignored) {
                }
                filePathCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }
}
