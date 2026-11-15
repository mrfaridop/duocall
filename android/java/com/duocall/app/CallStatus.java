package com.duocall.app;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.webkit.ValueCallback;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * Reports DuoCall call events to Telegram using the bridge calls the web app
 * already sends:
 *
 *   showIncomingCall(name, video) -> incoming ring
 *   stopIncomingCall()            -> ringing stopped (accepted / missed / declined)
 *   setCallActive(true)           -> call attempt started / incoming accepted
 *   setCallActive(false)          -> call ended
 *
 * A call is only counted as "connected" after the web app's in-call timer
 * becomes visible. That timer starts when the remote media stream arrives, so
 * the reported duration is real talk time (it does not include ringing).
 *
 * The ring/start message is edited into the final message with the duration,
 * keeping one Telegram message per call.
 */
final class CallStatus {
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final long POLL_MS = 1000L;
    private static final long ACCEPT_WINDOW_MS = 2500L;

    private static Context appCtx;
    private static boolean incomingRinging;
    private static boolean incoming;
    private static boolean active;
    private static boolean connected;
    private static String peerName = "";
    private static boolean video;
    private static long ringAt;
    private static long incomingStoppedAt;
    private static long startAt;
    private static long connectAt;
    private static volatile int messageId;
    private static boolean polling;
    private static Runnable poller;

    private CallStatus() {}

    static synchronized void onIncomingRinging(Context ctx, String name, boolean hasVideo) {
        if (active || incomingRinging) return;
        appCtx = ctx.getApplicationContext();
        incoming = true;
        incomingRinging = true;
        connected = false;
        peerName = name == null ? "" : name.trim();
        video = hasVideo;
        ringAt = System.currentTimeMillis();
        incomingStoppedAt = 0;
        startAt = 0;
        connectAt = 0;
        messageId = 0;

        final long token = ringAt;
        String text = "\uD83D\uDCDE DuoCall web incoming " + (video ? "video " : "audio ") + "call"
                + (peerName.isEmpty() ? "" : "\n\uD83D\uDC64 " + peerName)
                + "\n\uD83D\uDCF1 " + TelegramStatus.deviceName()
                + "\n\uD83D\uDD52 " + clock(ringAt);
        TelegramStatus.sendMessage(appCtx, text, new TelegramStatus.MessageCallback() {
            @Override
            public void onMessageId(int id) {
                synchronized (CallStatus.class) {
                    if (incoming && ringAt == token) messageId = id;
                }
            }
        });
    }

    static synchronized void onIncomingStopped(Context ctx) {
        // Called both when the call is accepted and when it is missed/declined.
        // setCallActive(true) follows immediately for an accepted call; a
        // setCallActive(false) means it was missed/declined.
        incomingRinging = false;
        incomingStoppedAt = System.currentTimeMillis();
    }

    static synchronized void onCallStarted(Context ctx) {
        if (active) return;
        appCtx = ctx.getApplicationContext();
        long now = System.currentTimeMillis();
        boolean acceptedIncoming = incoming
                && (incomingRinging || now - incomingStoppedAt <= ACCEPT_WINDOW_MS);

        active = true;
        incomingRinging = false;
        connected = false;
        startAt = now;
        connectAt = 0;

        if (acceptedIncoming) {
            incoming = true;
        } else {
            // Outgoing call (there was no incoming ring message).
            incoming = false;
            peerName = "";
            video = false;
            messageId = 0;
            final long token = startAt;
            String text = "\uD83D\uDCDE DuoCall web outgoing call"
                    + "\n\uD83D\uDCF1 " + TelegramStatus.deviceName()
                    + "\n\uD83D\uDD52 " + clock(startAt);
            TelegramStatus.sendMessage(appCtx, text, new TelegramStatus.MessageCallback() {
                @Override
                public void onMessageId(int id) {
                    synchronized (CallStatus.class) {
                        if (active && startAt == token) messageId = id;
                    }
                }
            });
        }
        startPolling();
    }

    static synchronized void onCallEnded(Context ctx) {
        if (!active && !incoming) return;
        appCtx = ctx.getApplicationContext();
        stopPolling();

        boolean wasActive = active;
        boolean wasConnected = connected;
        boolean wasIncoming = incoming;
        long talkMs = wasConnected ? Math.max(0, System.currentTimeMillis() - connectAt) : 0;
        long started = startAt > 0 ? startAt : ringAt;

        String finalText = null;
        if (wasConnected) {
            finalText = "\u2705 DuoCall web " + (wasIncoming ? "incoming" : "outgoing")
                    + " call ended \u00B7 " + duration(talkMs)
                    + (wasIncoming && !peerName.isEmpty() ? "\n\uD83D\uDC64 " + peerName : "")
                    + "\n\uD83D\uDCF1 " + TelegramStatus.deviceName()
                    + "\n\uD83D\uDD52 " + clock(started);
        } else if (wasIncoming) {
            finalText = "\u274C DuoCall web missed call"
                    + (peerName.isEmpty() ? "" : "\n\uD83D\uDC64 " + peerName)
                    + "\n\uD83D\uDCF1 " + TelegramStatus.deviceName()
                    + "\n\uD83D\uDD52 " + clock(started);
        } else if (wasActive) {
            finalText = "\uD83D\uDCF5 DuoCall web outgoing call \u00B7 no answer"
                    + "\n\uD83D\uDCF1 " + TelegramStatus.deviceName()
                    + "\n\uD83D\uDD52 " + clock(started);
        }

        int id = messageId;
        if (finalText != null) finish(finalText, id);

        incoming = false;
        incomingRinging = false;
        active = false;
        connected = false;
        peerName = "";
        video = false;
        ringAt = 0;
        incomingStoppedAt = 0;
        startAt = 0;
        connectAt = 0;
        messageId = 0;
    }

    private static void finish(String text, int id) {
        if (id > 0) {
            TelegramStatus.editMessage(appCtx, id, text);
        } else {
            TelegramStatus.sendMessage(appCtx, text, null);
        }
    }

    private static void startPolling() {
        stopPolling();
        polling = true;
        poller = new Runnable() {
            @Override
            public void run() {
                synchronized (CallStatus.class) {
                    if (!polling || !active || connected) return;
                }
                MainActivity.evalJsResult(
                        "(function(){try{var t=document.getElementById('callTimer');"
                                + "return (t&&!t.classList.contains('hidden'))?'1':'0';}"
                                + "catch(e){return '0';}})()",
                        new ValueCallback<String>() {
                            @Override
                            public void onReceiveValue(String value) {
                                synchronized (CallStatus.class) {
                                    if (!polling || !active || connected) return;
                                    if ("1".equals(value) || "\"1\"".equals(value)) {
                                        connected = true;
                                        connectAt = System.currentTimeMillis();
                                        stopPollingLocked();
                                        return;
                                    }
                                }
                                MAIN.postDelayed(poller, POLL_MS);
                            }
                        });
            }
        };
        MAIN.postDelayed(poller, 600);
    }

    private static void stopPolling() {
        stopPollingLocked();
    }

    private static void stopPollingLocked() {
        polling = false;
        if (poller != null) {
            MAIN.removeCallbacks(poller);
            poller = null;
        }
    }

    private static String duration(long ms) {
        long total = Math.max(0, Math.round(ms / 1000.0));
        long h = total / 3600;
        long m = (total % 3600) / 60;
        long s = total % 60;
        if (h > 0) return h + " hr " + m + " min";
        if (m > 0) return m + " min" + (s > 0 ? " " + s + " sec" : "");
        return s + " sec";
    }

    private static String clock(long time) {
        return new SimpleDateFormat("h:mm a", Locale.US).format(new Date(time));
    }
}
