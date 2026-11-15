package com.duocall.app;

import android.app.Service;
import android.content.Intent;
import android.os.IBinder;

/**
 * Keeps the process alive long enough for MainActivity.onDestroy() to be missed
 * when the user swipes the app out of Recents; onTaskRemoved() is the reliable
 * "app is gone" signal and sends the Telegram offline message.
 */
public class PresenceService extends Service {

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_NOT_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        try {
            CallStatus.onCallEnded(this);
        } catch (Throwable ignored) {
        }
        TelegramStatus.onExited(this);
        stopSelf();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
