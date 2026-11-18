package com.duocall.app;

import android.app.Activity;
import android.content.Context;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.os.Build;
import android.os.PowerManager;
import android.util.Log;
import android.view.WindowManager;

/**
 * Screen-off on ear during a DuoCall call.
 *
 * Uses the platform proximity screen-off wake lock when the device supports
 * it; on devices that do not, falls back to dimming the window to near-zero.
 * Started and stopped by MainActivity.setCallActive() so no web code is
 * involved and the browser/TV build is untouched.
 */
final class ProximityController implements SensorEventListener {
    private static final String TAG = "DuoCallProx";
    private static ProximityController sInstance;

    static synchronized ProximityController get(Context c) {
        if (sInstance == null) {
            sInstance = new ProximityController(c.getApplicationContext());
        }
        return sInstance;
    }

    private final SensorManager sensors;
    private final Sensor proximity;
    private final PowerManager power;
    private PowerManager.WakeLock lock;
    private final boolean supported;
    private boolean listening;
    private boolean near;
    private Activity activity;

    private ProximityController(Context c) {
        sensors = (SensorManager) c.getSystemService(Context.SENSOR_SERVICE);
        proximity = sensors != null ? sensors.getDefaultSensor(Sensor.TYPE_PROXIMITY) : null;
        power = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
        boolean ok = false;
        try {
            ok = Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP
                    && power != null
                    && power.isWakeLockLevelSupported(
                            PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK);
            if (ok) {
                lock = power.newWakeLock(
                        PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "duocall:proximity");
                lock.setReferenceCounted(false);
            }
        } catch (Throwable t) {
            ok = false;
        }
        supported = ok;
    }

    /** Main thread only. */
    void start(Activity a) {
        activity = a;
        if (listening || proximity == null || sensors == null) return;
        near = false;
        try {
            sensors.registerListener(this, proximity, SensorManager.SENSOR_DELAY_NORMAL);
            listening = true;
        } catch (Throwable t) {
            Log.w(TAG, "proximity register failed", t);
        }
    }

    /** Main thread only. */
    void stop() {
        if (listening) {
            try {
                sensors.unregisterListener(this);
            } catch (Throwable ignored) {
            }
            listening = false;
        }
        setNear(false);
        activity = null;
    }

    /** For native diagnostics. */
    String diag() {
        return "proximity=" + (proximity != null)
                + " listening=" + listening
                + " near=" + near
                + " wakeLock=" + supported;
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        if (event == null || event.sensor == null
                || event.sensor.getType() != Sensor.TYPE_PROXIMITY
                || event.values == null || event.values.length == 0) return;
        float value = event.values[0];
        // Binary sensors report 0 / maxRange; analogue ones ramp down.
        // maxRange <= 1 => treat only ~0 as near, otherwise half of range.
        float threshold = proximity.getMaximumRange() <= 1.01f
                ? 0.5f
                : proximity.getMaximumRange() * 0.6f;
        setNear(value < threshold);
    }

    private void setNear(boolean value) {
        if (near == value) return;
        near = value;
        if (supported && lock != null) {
            try {
                if (value) {
                    if (!lock.isHeld()) lock.acquire();
                } else {
                    if (lock.isHeld()) {
                        try {
                            lock.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY);
                        } catch (Throwable t) {
                            lock.release();
                        }
                    }
                }
                return;
            } catch (Throwable t) {
                Log.w(TAG, "proximity wake lock failed", t);
            }
        }
        // Fallback: dim the window when the platform lock is unavailable.
        if (activity != null) {
            try {
                WindowManager.LayoutParams lp = activity.getWindow().getAttributes();
                lp.screenBrightness = value
                        ? 0.01f
                        : WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
                activity.getWindow().setAttributes(lp);
            } catch (Throwable ignored) {
            }
        }
    }
}
