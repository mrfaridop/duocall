package com.duocall.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Restarts the always-on service after a reboot, an app update, or an OEM
 * "quick boot". BOOT_COMPLETED is delivered after the user unlocks the device,
 * which is when credential-protected storage and networking are available.
 */
public class BootReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (action == null) return;
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action)
                && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)
                && !"android.intent.action.QUICKBOOT_POWERON".equals(action)
                && !"com.htc.intent.action.QUICKBOOT_POWERON".equals(action)) {
            return;
        }
        Context app = context.getApplicationContext();
        if (PresenceService.isStopped(app)) return;
        KeepAliveJobService.schedule(app);
        PresenceService.start(app);
    }
}
