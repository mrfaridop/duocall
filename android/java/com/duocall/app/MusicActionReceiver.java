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
        MainActivity.handleMusicActionFromNotification(action);
    }
}
