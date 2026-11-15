package com.duocall.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Handles notification action buttons: Decline (incoming) and End (active call).
 * Accept launches MainActivity directly via a notification PendingIntent.
 */
public class CallActionReceiver extends BroadcastReceiver {

    public static final String ACTION_DECLINE = "com.duocall.app.DECLINE_CALL";
    public static final String ACTION_END = "com.duocall.app.END_CALL";
    public static final String ACTION_DISMISS = "com.duocall.app.DISMISS_CALL";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || intent.getAction() == null) {
            return;
        }
        String action = intent.getAction();

        if (ACTION_DECLINE.equals(action)) {
            Notifications.cancelIncoming(context);
            MainActivity.evalJs("window.DuoCallNativeDecline && window.DuoCallNativeDecline()");
        } else if (ACTION_DISMISS.equals(action)) {
            // User swiped the background call notification: stop the ringer too.
            Notifications.cancelIncoming(context);
        } else if (ACTION_END.equals(action)) {
            Notifications.cancelIncoming(context);
            MainActivity.evalJs("window.DuoCallNativeEnd && window.DuoCallNativeEnd()");
            try {
                context.stopService(new Intent(context, CallService.class));
            } catch (Throwable ignored) {
            }
        }
    }
}
