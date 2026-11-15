package com.duocall.app;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;

/**
 * Periodic watchdog (minimum 15 minutes) that re-starts the always-on
 * PresenceService if an OEM/Android killed it. Persisted across reboots via
 * RECEIVE_BOOT_COMPLETED.
 */
public class KeepAliveJobService extends JobService {

    private static final int JOB_ID = 4714;
    private static final long PERIOD_MS = 15L * 60L * 1000L;

    static void schedule(Context ctx) {
        try {
            JobScheduler js = (JobScheduler) ctx.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (js == null) return;
            JobInfo.Builder b = new JobInfo.Builder(
                    JOB_ID, new ComponentName(ctx, KeepAliveJobService.class))
                    .setPeriodic(PERIOD_MS)
                    .setPersisted(true)
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_NONE);
            js.schedule(b.build());
        } catch (Throwable ignored) {
        }
    }

    static void cancel(Context ctx) {
        try {
            JobScheduler js = (JobScheduler) ctx.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (js != null) js.cancel(JOB_ID);
        } catch (Throwable ignored) {
        }
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        if (!PresenceService.isStopped(this)) {
            PresenceService.start(this);
            schedule(this);
        }
        jobFinished(params, false);
        return false;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return !PresenceService.isStopped(this);
    }
}
