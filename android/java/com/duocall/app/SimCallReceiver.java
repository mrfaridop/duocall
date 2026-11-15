package com.duocall.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.telephony.TelephonyManager;

/**
 * Receives the normal phone (SIM) call state changes. The broadcast is
 * manifest-registered, so it can start the app process even when DuoCall is
 * not open. All work is handed to SimCallStatus, which uses goAsync() to stay
 * alive until the Telegram message is sent.
 */
public class SimCallReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String state = intent.getStringExtra(TelephonyManager.EXTRA_STATE);
        if (state == null) return;
        String number = intent.getStringExtra(TelephonyManager.EXTRA_INCOMING_NUMBER);
        final PendingResult pending = goAsync();
        SimCallStatus.onState(context.getApplicationContext(), state, number, new Runnable() {
            @Override
            public void run() {
                try {
                    pending.finish();
                } catch (Throwable ignored) {
                }
            }
        });
    }
}
