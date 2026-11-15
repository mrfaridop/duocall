package com.duocall.app;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;

/**
 * Looping ringtone + vibration for a web call that arrives after the WebView
 * has been destroyed (Recents swipe, process restart, reboot).
 *
 * The normal in-app ringtone is still played by the web app. This helper is
 * only used by the native ntfy listener, and every path that cancels the
 * incoming-call notification also stops it.
 */
final class CallRinger {

    private static final long TIMEOUT_MS = 60000L;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    private static MediaPlayer player;
    private static Vibrator vibrator;
    private static Runnable timeout;
    private static boolean ringing;

    private CallRinger() {
    }

    static synchronized void start(Context ctx) {
        final Context app = ctx.getApplicationContext();
        if (ringing) {
            // A second call arrived while the first was still ringing: keep the
            // sound alive and give the new notification a fresh 60s window.
            scheduleTimeout(app);
            return;
        }
        stopLocked();
        ringing = true;

        try {
            Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            if (uri == null) {
                uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            }
            if (uri != null) {
                MediaPlayer mp = new MediaPlayer();
                mp.setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build());
                mp.setDataSource(app, uri);
                mp.setLooping(true);
                mp.prepare();
                mp.start();
                player = mp;
            }
        } catch (Throwable ignored) {
        }

        try {
            vibrator = (Vibrator) app.getSystemService(Context.VIBRATOR_SERVICE);
            if (vibrator != null && vibrator.hasVibrator()) {
                long[] pattern = new long[]{0, 600, 350, 600, 350, 600};
                if (Build.VERSION.SDK_INT >= 26) {
                    vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0));
                } else {
                    vibrator.vibrate(pattern, 0);
                }
            }
        } catch (Throwable ignored) {
        }

        scheduleTimeout(app);
    }

    private static void scheduleTimeout(final Context app) {
        if (timeout != null) {
            MAIN.removeCallbacks(timeout);
            timeout = null;
        }
        timeout = new Runnable() {
            @Override
            public void run() {
                stop();
                try {
                    Notifications.cancelBackgroundIncoming(app);
                } catch (Throwable ignored) {
                }
            }
        };
        MAIN.postDelayed(timeout, TIMEOUT_MS);
    }

    static synchronized void stop() {
        if (!ringing && player == null && vibrator == null) {
            return;
        }
        ringing = false;
        stopLocked();
    }

    private static void stopLocked() {
        if (timeout != null) {
            MAIN.removeCallbacks(timeout);
            timeout = null;
        }
        if (player != null) {
            try {
                player.stop();
            } catch (Throwable ignored) {
            }
            try {
                player.release();
            } catch (Throwable ignored) {
            }
            player = null;
        }
        if (vibrator != null) {
            try {
                vibrator.cancel();
            } catch (Throwable ignored) {
            }
            vibrator = null;
        }
    }
}
