package com.duocall.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Notification media button receiver (Previous / Play-Pause / Next).
 * Runs without opening the app — calls MainActivity's static handler.
 */
public class MusicActionReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String action = intent.getStringExtra("action");
        if (action == null) return;

        // Control the native ExoPlayer directly. Sending this through the
        // WebView JS bridge does NOT work with the screen off, because Android
        // suspends the WebView renderer when the app is in the background.
        try {
            Intent svc = new Intent(context, MusicService.class);
            if ("play".equals(action)) {
                svc.putExtra("action", "resume_direct");
            } else if ("pause".equals(action)) {
                svc.putExtra("action", "pause_direct");
            } else if ("next".equals(action)) {
                svc.putExtra("action", "next_direct");
            } else if ("prev".equals(action)) {
                svc.putExtra("action", "prev_direct");
            } else {
                return;
            }
            if (android.os.Build.VERSION.SDK_INT >= 26) {
                context.startForegroundService(svc);
            } else {
                context.startService(svc);
            }
        } catch (Throwable ignored) {
        }

        // Also tell the JS queue to advance for prev/next (best effort while
        // the WebView is still alive).
        if ("next".equals(action) || "prev".equals(action)) {
            try {
                MainActivity.handleMusicActionFromNotification(action);
            } catch (Throwable ignored) {
            }
        }
    }
}
