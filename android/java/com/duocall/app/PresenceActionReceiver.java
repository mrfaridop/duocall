package com.duocall.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Handles the "Stop" action on the ongoing DuoCall notification.
 * This is the only normal way to intentionally stop the always-on service:
 * it sends the Telegram offline message and disables auto-restart until the
 * app is opened again.
 */
public class PresenceActionReceiver extends BroadcastReceiver {

    public static final String ACTION_STOP = "com.duocall.app.action.STOP_PRESENCE";
    public static final String ACTION_STOP_UI = "com.duocall.app.action.STOP_UI";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !ACTION_STOP.equals(intent.getAction())) return;
        Context app = context.getApplicationContext();

        app.getSharedPreferences("duocall_keepalive", Context.MODE_PRIVATE)
                .edit().putBoolean("stopped", true).commit();
        KeepAliveJobService.cancel(app);
        try {
            CallStatus.onCallEnded(app);
        } catch (Throwable ignored) {
        }
        try {
            // Also close the WebView/activity so the app is really stopped.
            app.sendBroadcast(new Intent(ACTION_STOP_UI).setPackage(app.getPackageName()));
        } catch (Throwable ignored) {
        }
        // Keep the service alive until the offline Telegram message has been
        // sent, then stop it. If the user re-opens the app in the meantime,
        // isStopped() is false and the fresh service is left running.
        TelegramStatus.onExited(app, new Runnable() {
            @Override
            public void run() {
                try {
                    if (PresenceService.isStopped(app)) {
                        app.stopService(new Intent(app, PresenceService.class));
                    }
                } catch (Throwable ignored) {
                }
            }
        });
    }
}
