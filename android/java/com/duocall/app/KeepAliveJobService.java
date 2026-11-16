package com.duocall.app;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.os.Build;

/**
 * Periodic watchdog (minimum 15 minutes) that re-starts the always-on
 * PresenceService if an OEM/Android killed it. Persisted across reboots via
 * RECEIVE_BOOT_COMPLETED.
 *
 * Careful: this job must never re-schedule itself from onStartJob. Doing that
 * cancels the job that is currently running, onStopJob then asks for a retry
 * and the whole cycle repeats within milliseconds: PresenceService.start()
 * runs ActivityManager binder calls on the main thread over and over and the
 * app drops to ~3 fps everywhere.
 */
public class KeepAliveJobService extends JobService {

    private static final int JOB_ID = 4714;
    private static final long PERIOD_MS = 15L * 60L * 1000L;

    static void schedule(Context ctx) {
        try {
            JobScheduler js = (JobScheduler) ctx.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (js == null) return;
            // schedule() with an id that is already queued cancels and re-adds
            // the job, which restarts the cycle described above.
            try {
                if (Build.VERSION.SDK_INT >= 24 && js.getPendingJob(JOB_ID) != null) {
                    return;
                }
            } catch (Throwable ignored) {
            }
            JobInfo.Builder b = new JobInfo.Builder(
                    JOB_ID, new ComponentName(ctx, KeepAliveJobService.class))
                    .setPeriodic(PERIOD_MS)
                    .setPersisted(true)
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_NONE);
            js.schedule(b.build());
        } catch (Throwable ignored) {
        }
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        // Start only; never re-schedule from here.
        PresenceService.start(this);
        jobFinished(params, false);
        return false;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        // Periodic jobs are re-run by the framework on their own schedule.
        // Returning true asks for an immediate retry, which is what turned
        // this into a busy loop.
        return false;
    }
}
