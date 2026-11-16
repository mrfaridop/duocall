package com.duocall.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.drawable.Icon;
import android.os.Build;

/**
 * Notification helpers: incoming-call notification (Accept / Decline) and the
 * channel setup used by the call protection foreground service.
 */
public final class Notifications {

    public static final String INCOMING_CHANNEL = "duocall_incoming_v1";
    public static final String BACKGROUND_CALL_CHANNEL = "duocall_background_calls_v1";
    public static final int INCOMING_ID = 4712;
    public static final int BACKGROUND_INCOMING_ID = 4714;

    private Notifications() {
    }

    public static void ensureChannels(Context c) {
        if (Build.VERSION.SDK_INT < 26) {
            return;
        }
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) {
            return;
        }

        NotificationChannel incoming = new NotificationChannel(
                INCOMING_CHANNEL, "Incoming calls", NotificationManager.IMPORTANCE_HIGH);
        incoming.setDescription("Incoming DuoCall calls");
        incoming.setShowBadge(true);
        incoming.enableVibration(true);
        incoming.setVibrationPattern(new long[]{0, 600, 350, 600, 350, 600});
        incoming.setSound(null, null); // web app already plays its ringtone
        incoming.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(incoming);

        NotificationChannel background = new NotificationChannel(
                BACKGROUND_CALL_CHANNEL, "Background calls", NotificationManager.IMPORTANCE_HIGH);
        background.setDescription("Rings for a DuoCall web call after the app was swiped away");
        background.setShowBadge(true);
        background.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        // CallRinger plays the looping ringtone and vibration itself.
        background.setSound(null, null);
        background.enableVibration(false);
        nm.createNotificationChannel(background);

        NotificationChannel active = new NotificationChannel(
                CallService.CHANNEL_ID, "Call protection", NotificationManager.IMPORTANCE_LOW);
        active.setDescription("Keeps the microphone alive during a call");
        active.setShowBadge(false);
        nm.createNotificationChannel(active);

        NotificationChannel music = new NotificationChannel(
                MusicService.CHANNEL_ID, "Music playback", NotificationManager.IMPORTANCE_LOW);
        music.setDescription("Keeps YouTube and radio playing when the screen is off");
        music.setShowBadge(false);
        nm.createNotificationChannel(music);

        NotificationChannel presence = new NotificationChannel(
                PresenceService.CHANNEL_ID, "Background active", NotificationManager.IMPORTANCE_LOW);
        presence.setDescription("Keeps DuoCall online for SIM call alerts and Telegram presence");
        presence.setShowBadge(false);
        presence.setSound(null, null);
        presence.enableVibration(false);
        nm.createNotificationChannel(presence);
    }

    public static void showIncoming(Context c, String name, boolean hasVideo) {
        ensureChannels(c);
        cancelBackgroundIncoming(c);

        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) {
            return;
        }

        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }

        Intent open = new Intent(c, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        open.putExtra(MainActivity.EXTRA_NATIVE_ACTION, MainActivity.ACTION_ACCEPT);
        PendingIntent openPi = PendingIntent.getActivity(c, 10, open, flags);

        Intent accept = new Intent(c, MainActivity.class);
        accept.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        accept.putExtra(MainActivity.EXTRA_NATIVE_ACTION, MainActivity.ACTION_ACCEPT);
        PendingIntent acceptPi = PendingIntent.getActivity(c, 11, accept, flags);

        Intent decline = new Intent(c, CallActionReceiver.class);
        decline.setAction(CallActionReceiver.ACTION_DECLINE);
        PendingIntent declinePi = PendingIntent.getBroadcast(c, 12, decline, flags);

        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            b = new Notification.Builder(c, INCOMING_CHANNEL);
        } else {
            b = new Notification.Builder(c);
        }
        String who = (name == null || name.trim().isEmpty()) ? "Friend" : name.trim();
        b.setContentTitle("Incoming DuoCall")
                .setContentText(who + " is calling you" + (hasVideo ? " (video)" : ""))
                .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .setContentIntent(openPi)
                .setAutoCancel(true)
                .setOngoing(true)
                .setCategory(Notification.CATEGORY_CALL)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setPriority(Notification.PRIORITY_HIGH)
                .addAction(new Notification.Action.Builder(
                        Icon.createWithResource(c, android.R.drawable.ic_menu_call),
                        "Accept", acceptPi).build())
                .addAction(new Notification.Action.Builder(
                        Icon.createWithResource(c, android.R.drawable.ic_menu_close_clear_cancel),
                        "Decline", declinePi).build());

        try {
            nm.notify(INCOMING_ID, b.build());
        } catch (Throwable ignored) {
        }
    }

    public static void showBackgroundIncoming(Context c, String title, String body,
                                              String clickUrl) {
        ensureChannels(c);

        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) {
            CallRinger.start(c);
            return;
        }

        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }

        Intent open = new Intent(c, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (clickUrl != null && !clickUrl.isEmpty()) {
            open.putExtra(MainActivity.EXTRA_NATIVE_URL, clickUrl);
        }
        PendingIntent openPi = PendingIntent.getActivity(c, 13, open, flags);

        Intent dismiss = new Intent(c, CallActionReceiver.class);
        dismiss.setAction(CallActionReceiver.ACTION_DISMISS);
        PendingIntent dismissPi = PendingIntent.getBroadcast(c, 14, dismiss, flags);

        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            b = new Notification.Builder(c, BACKGROUND_CALL_CHANNEL);
        } else {
            b = new Notification.Builder(c);
        }
        b.setContentTitle(title)
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .setContentIntent(openPi)
                .setDeleteIntent(dismissPi)
                .setAutoCancel(true)
                .setOngoing(false)
                .setOnlyAlertOnce(true)
                .setCategory(Notification.CATEGORY_CALL)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setPriority(Notification.PRIORITY_MAX);
        // Full-screen incoming like WhatsApp: shows over the lock screen even
        // when the app is in the background. On Android 14+ this needs
        // USE_FULL_SCREEN_INTENT; without it the system falls back to a
        // heads-up notification and CallRinger still rings.
        try {
            b.setFullScreenIntent(openPi, true);
        } catch (Throwable ignored) {
        }
        if (Build.VERSION.SDK_INT >= 26) {
            b.setTimeoutAfter(60000L);
        }

        try {
            // Remove a stale web notification left over from the destroyed WebView.
            nm.cancel(INCOMING_ID);
            nm.notify(BACKGROUND_INCOMING_ID, b.build());
        } catch (Throwable ignored) {
        }
        CallRinger.start(c);
    }

    public static void cancelBackgroundIncoming(Context c) {
        try {
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancel(BACKGROUND_INCOMING_ID);
            }
        } catch (Throwable ignored) {
        }
        CallRinger.stop();
    }

    public static void cancelIncoming(Context c) {
        try {
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancel(INCOMING_ID);
                nm.cancel(BACKGROUND_INCOMING_ID);
            }
        } catch (Throwable ignored) {
        }
        CallRinger.stop();
    }
}
