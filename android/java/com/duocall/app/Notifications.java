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
    public static final int INCOMING_ID = 4712;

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

    public static void cancelIncoming(Context c) {
        try {
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancel(INCOMING_ID);
            }
        } catch (Throwable ignored) {
        }
    }
}
