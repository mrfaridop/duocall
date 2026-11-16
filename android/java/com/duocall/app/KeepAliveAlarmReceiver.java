package com.duocall.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Fires from KeepAliveAlarm: brings the presence service back after an OEM
 * "Boost"/RAM cleaner killed the process, then re-arms the next alarm.
 * Exact alarms are allowed to start a foreground service on Android 12+.
 */
public class KeepAliveAlarmReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        Context app = context.getApplicationContext();
        try {
            PresenceService.start(app);
        } catch (Throwable ignored) {
        }
        KeepAliveAlarm.schedule(app);
        KeepAliveJobService.schedule(app);
    }
}
