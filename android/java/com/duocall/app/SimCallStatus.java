package com.duocall.app;

import android.Manifest;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.provider.CallLog;
import android.telephony.TelephonyManager;
import android.text.TextUtils;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Normal phone (SIM) call -> Telegram.
 *
 * Uses the protected PHONE_STATE broadcast for the live state and the system
 * CallLog for the final type, contact and real talk duration. The CallLog is
 * the authoritative source: it gives INCOMING / OUTGOING / MISSED / REJECTED
 * and duration in seconds after the call ends.
 *
 * One Telegram message per call: the ring/start message is edited with the
 * final result. If the process was killed and restarted, the message id is
 * restored from SharedPreferences so it can still be edited.
 *
 * Requires READ_PHONE_STATE (broadcast) and READ_CALL_LOG (number/name/type/
 * duration). Without call-log permission it falls back to the broadcast state
 * and an approximate OFFHOOK -> IDLE duration.
 */
final class SimCallStatus {
    private static final String PREFS = "duocall_sim_calls";
    private static final ExecutorService IO = Executors.newSingleThreadExecutor();
    private static final Object LOCK = new Object();
    private static final long RECENT_MS = 15 * 60 * 1000L;
    private static final long MAX_CALL_MS = 3 * 60 * 60 * 1000L;
    private static final long MATCH_MS = 6 * 60 * 60 * 1000L;

    private static boolean finalizing = false;

    private SimCallStatus() {}

    static void onState(final Context ctx, final String state, final String number,
                        final Runnable done) {
        final Context app = ctx.getApplicationContext();
        if (!hasPhoneState(app)) {
            run(done);
            return;
        }
        if (TelephonyManager.EXTRA_STATE_RINGING.equals(state)) {
            onRinging(app, number, done);
        } else if (TelephonyManager.EXTRA_STATE_OFFHOOK.equals(state)) {
            onOffhook(app, done);
        } else if (TelephonyManager.EXTRA_STATE_IDLE.equals(state)) {
            onIdle(app, done);
        } else {
            run(done);
        }
    }

    private static void onRinging(final Context ctx, String number, final Runnable done) {
        final SharedPreferences p = prefs(ctx);
        final long now = System.currentTimeMillis();
        synchronized (LOCK) {
            boolean active = p.getBoolean("active", false);
            long started = p.getLong("started_at", 0);
            if (active && now - started < MAX_CALL_MS) {
                // Already tracking a call/ring. Ignore call-waiting so the
                // active call's final message is not overwritten.
                run(done);
                return;
            }
            if (active) {
                clearSession(p);
            }
            p.edit()
                    .putBoolean("active", true)
                    .putBoolean("incoming", true)
                    .putBoolean("ringing", true)
                    .putLong("started_at", now)
                    .putLong("offhook_at", 0)
                    .putInt("message_id", 0)
                    .putString("number", number == null ? "" : number.trim())
                    .apply();
        }

        String who = display("", number);
        if (who.isEmpty()) who = "Unknown number";
        String text = "\u260E\uFE0F SIM incoming call"
                + "\n\uD83D\uDC64 " + who
                + "\n\uD83D\uDCF1 " + TelegramStatus.deviceName()
                + "\n\uD83D\uDD52 " + clock(now);
        TelegramStatus.sendMessage(ctx, text, new TelegramStatus.MessageCallback() {
            @Override
            public void onMessageId(int id) {
                if (id > 0) {
                    synchronized (LOCK) {
                        if (p.getLong("started_at", 0) == now) {
                            p.edit().putInt("message_id", id).apply();
                        }
                    }
                }
                run(done);
            }
        });
    }

    private static void onOffhook(final Context ctx, final Runnable done) {
        final SharedPreferences p = prefs(ctx);
        final long now = System.currentTimeMillis();
        boolean newOutgoing = false;
        synchronized (LOCK) {
            boolean active = p.getBoolean("active", false);
            boolean incoming = p.getBoolean("incoming", false);
            boolean ringing = p.getBoolean("ringing", false);
            long started = p.getLong("started_at", 0);
            if (active && now - started > MAX_CALL_MS) {
                clearSession(p);
                active = false;
            }
            if (!active) {
                newOutgoing = true;
                p.edit()
                        .putBoolean("active", true)
                        .putBoolean("incoming", false)
                        .putBoolean("ringing", false)
                        .putLong("started_at", now)
                        .putLong("offhook_at", now)
                        .putInt("message_id", 0)
                        .putString("number", "")
                        .apply();
            } else if (incoming && ringing) {
                // Incoming call answered.
                p.edit().putBoolean("ringing", false).putLong("offhook_at", now).apply();
            }
        }
        if (!newOutgoing) {
            run(done);
            return;
        }

        String text = "\u260E\uFE0F SIM outgoing call"
                + "\n\uD83D\uDCF1 " + TelegramStatus.deviceName()
                + "\n\uD83D\uDD52 " + clock(now);
        TelegramStatus.sendMessage(ctx, text, new TelegramStatus.MessageCallback() {
            @Override
            public void onMessageId(int id) {
                if (id > 0) {
                    synchronized (LOCK) {
                        if (p.getLong("started_at", 0) == now) {
                            p.edit().putInt("message_id", id).apply();
                        }
                    }
                }
                run(done);
            }
        });
    }

    private static void onIdle(final Context ctx, final Runnable done) {
        final SharedPreferences p = prefs(ctx);
        final boolean sessionActive;
        final boolean incoming;
        final boolean ringing;
        final long started;
        final int messageId;
        final String number;
        final long offhookAt;
        synchronized (LOCK) {
            sessionActive = p.getBoolean("active", false);
            incoming = p.getBoolean("incoming", false);
            ringing = p.getBoolean("ringing", false);
            started = p.getLong("started_at", 0);
            messageId = p.getInt("message_id", 0);
            number = p.getString("number", "");
            offhookAt = p.getLong("offhook_at", 0);
            if (sessionActive) {
                p.edit().putBoolean("active", false).apply();
                finalizing = true;
            } else if (finalizing) {
                // Another IDLE is already being finalised.
                run(done);
                return;
            }
        }

        IO.execute(new Runnable() {
            @Override
            public void run() {
                if (!sessionActive) {
                    reportRecent(ctx, true, done);
                    return;
                }
                CallEntry e = null;
                for (int i = 0; i < 3 && e == null; i++) {
                    if (i > 0) sleep(800);
                    e = latestCall(ctx, started - 60000L, 0);
                }
                String text;
                if (e != null) {
                    p.edit().putLong("last_log_id", e.id).apply();
                    text = finalText(e.type, e.duration, incoming, e.name, e.number, started);
                } else {
                    long talk = offhookAt > 0
                            ? Math.max(0, (System.currentTimeMillis() - offhookAt) / 1000)
                            : 0;
                    text = fallbackText(incoming, ringing, talk, number, started);
                }
                sendOrEdit(ctx, messageId, text, new Runnable() {
                    @Override
                    public void run() {
                        synchronized (LOCK) {
                            clearSessionIf(p, started);
                            finalizing = false;
                        }
                        SimCallStatus.run(done);
                    }
                });
            }
        });
    }

    /**
     * Called on app start / after permission grant. Reports a SIM call that
     * ended while the app process was not running, if the manifest receiver
     * missed it. Skips when a call is still active.
     */
    static void checkRecent(final Context ctx) {
        final Context app = ctx.getApplicationContext();
        IO.execute(new Runnable() {
            @Override
            public void run() {
                reportRecent(app, false, null);
            }
        });
    }

    private static void reportRecent(Context ctx, boolean fromIdle, Runnable done) {
        if (fromIdle) {
            // Give the system a moment to write the CallLog row.
            sleep(1200);
        }

        boolean phoneIdle = true;
        try {
            TelephonyManager tm = (TelephonyManager)
                    ctx.getSystemService(Context.TELEPHONY_SERVICE);
            phoneIdle = tm == null || tm.getCallState() == TelephonyManager.CALL_STATE_IDLE;
        } catch (Throwable ignored) {
            phoneIdle = false;
        }

        final SharedPreferences p = prefs(ctx);
        long lastId;
        long started;
        int messageId;
        synchronized (LOCK) {
            if (finalizing) {
                run(done);
                return;
            }
            if (p.getBoolean("active", false)) {
                if (fromIdle || !phoneIdle) {
                    run(done);
                    return;
                }
                // App restarted after a call; the IDLE broadcast was missed.
                p.edit().putBoolean("active", false).apply();
            }
            lastId = p.getLong("last_log_id", 0);
            started = p.getLong("started_at", 0);
            messageId = p.getInt("message_id", 0);
        }
        if (!fromIdle && !phoneIdle) {
            run(done);
            return;
        }

        long now = System.currentTimeMillis();
        CallEntry e = latestCall(ctx, now - RECENT_MS, lastId);
        if (e == null) {
            run(done);
            return;
        }
        if (now - e.date < 5000L) {
            sleep(2000);
            e = latestCall(ctx, now - RECENT_MS, lastId);
            if (e == null) {
                run(done);
                return;
            }
        }

        p.edit().putLong("last_log_id", e.id).apply();
        int editId = started > 0 && Math.abs(e.date - started) < MATCH_MS ? messageId : 0;
        long shownAt = started > 0 ? started : e.date;
        String text = finalText(e.type, e.duration, isIncomingType(e.type),
                e.name, e.number, shownAt);
        sendOrEdit(ctx, editId, text, new Runnable() {
            @Override
            public void run() {
                synchronized (LOCK) {
                    clearSessionIf(p, started);
                }
                SimCallStatus.run(done);
            }
        });
    }

    /**
     * On first run remember the latest existing call-log row, so installing the
     * feature does not replay old calls. A call that just ended (within 2 min)
     * is left for checkRecent() to report.
     */
    static void init(final Context ctx) {
        final Context app = ctx.getApplicationContext();
        IO.execute(new Runnable() {
            @Override
            public void run() {
                if (!hasCallLog(app)) return;
                SharedPreferences p = prefs(app);
                synchronized (LOCK) {
                    if (p.getBoolean("initialized", false)) return;
                    if (p.getBoolean("active", false)) {
                        // Let checkRecent() finalise the stored session.
                        p.edit().putBoolean("initialized", true).apply();
                        return;
                    }
                    CallEntry latest = latestCall(app, 0, 0);
                    if (latest == null) {
                        p.edit().putBoolean("initialized", true).apply();
                        return;
                    }
                    if (System.currentTimeMillis() - latest.date > 120000L) {
                        p.edit().putLong("last_log_id", latest.id).apply();
                    }
                    p.edit().putBoolean("initialized", true).apply();
                }
            }
        });
    }

    private static CallEntry latestCall(Context ctx, long since, long minId) {
        if (!hasCallLog(ctx)) return null;
        Cursor c = null;
        try {
            c = ctx.getContentResolver().query(
                    CallLog.Calls.CONTENT_URI,
                    new String[]{
                            CallLog.Calls._ID,
                            CallLog.Calls.NUMBER,
                            CallLog.Calls.CACHED_NAME,
                            CallLog.Calls.TYPE,
                            CallLog.Calls.DATE,
                            CallLog.Calls.DURATION
                    },
                    CallLog.Calls.DATE + ">=?",
                    new String[]{String.valueOf(Math.max(0, since))},
                    CallLog.Calls.DATE + " DESC");
            if (c != null && c.moveToFirst()) {
                long id = c.getLong(0);
                if (id <= minId) return null;
                return new CallEntry(
                        id,
                        c.getString(1),
                        c.getString(2),
                        c.getInt(3),
                        c.getLong(4),
                        c.getLong(5));
            }
        } catch (Throwable ignored) {
        } finally {
            if (c != null) c.close();
        }
        return null;
    }

    private static String finalText(int type, long durationSec, boolean sessionIncoming,
                                    String name, String number, long time) {
        String who = display(name, number);
        String whoLine = who.isEmpty() ? "" : "\n\uD83D\uDC64 " + who;
        String head;
        switch (type) {
            case CallLog.Calls.MISSED_TYPE:
                head = "\u274C SIM missed call";
                break;
            case CallLog.Calls.REJECTED_TYPE:
                head = "\u274C SIM declined call";
                break;
            case CallLog.Calls.VOICEMAIL_TYPE:
                head = "\uD83D\uDCE9 SIM voicemail";
                break;
            case CallLog.Calls.BLOCKED_TYPE:
                head = "\uD83D\uDEAB SIM blocked call";
                break;
            case CallLog.Calls.OUTGOING_TYPE:
                head = durationSec > 0
                        ? "\u2705 SIM outgoing call ended \u00B7 " + duration(durationSec)
                        : "\uD83D\uDCF5 SIM outgoing call \u00B7 no answer";
                break;
            case CallLog.Calls.INCOMING_TYPE:
            case CallLog.Calls.ANSWERED_EXTERNALLY_TYPE:
                head = durationSec > 0
                        ? "\u2705 SIM incoming call ended \u00B7 " + duration(durationSec)
                        : "\u274C SIM missed call";
                break;
            default:
                if (durationSec > 0) {
                    head = "\u2705 SIM " + (sessionIncoming ? "incoming" : "outgoing")
                            + " call ended \u00B7 " + duration(durationSec);
                } else {
                    head = sessionIncoming
                            ? "\u274C SIM missed call"
                            : "\uD83D\uDCF5 SIM outgoing call \u00B7 no answer";
                }
                break;
        }
        return head + whoLine
                + "\n\uD83D\uDCF1 " + TelegramStatus.deviceName()
                + "\n\uD83D\uDD52 " + clock(time);
    }

    private static String fallbackText(boolean incoming, boolean ringing, long talkSec,
                                       String number, long time) {
        String who = display("", number);
        String whoLine = who.isEmpty() ? "" : "\n\uD83D\uDC64 " + who;
        String head;
        if (incoming) {
            head = ringing || talkSec <= 0
                    ? "\u274C SIM missed call"
                    : "\u2705 SIM incoming call ended \u00B7 " + duration(talkSec);
        } else {
            head = talkSec > 0
                    ? "\u2705 SIM outgoing call ended \u00B7 " + duration(talkSec)
                    : "\uD83D\uDCF5 SIM outgoing call \u00B7 no answer";
        }
        return head + whoLine
                + "\n\uD83D\uDCF1 " + TelegramStatus.deviceName()
                + "\n\uD83D\uDD52 " + clock(time);
    }

    private static boolean isIncomingType(int type) {
        return type == CallLog.Calls.INCOMING_TYPE
                || type == CallLog.Calls.MISSED_TYPE
                || type == CallLog.Calls.REJECTED_TYPE
                || type == CallLog.Calls.VOICEMAIL_TYPE
                || type == CallLog.Calls.ANSWERED_EXTERNALLY_TYPE;
    }

    private static void sendOrEdit(Context ctx, int messageId, String text,
                                   final Runnable done) {
        if (messageId > 0) {
            TelegramStatus.editMessage(ctx, messageId, text, done);
        } else {
            TelegramStatus.sendMessage(ctx, text, new TelegramStatus.MessageCallback() {
                @Override
                public void onMessageId(int id) {
                    run(done);
                }
            });
        }
    }

    private static void clearSessionIf(SharedPreferences p, long started) {
        long current = p.getLong("started_at", 0);
        if (started <= 0) {
            if (current == 0) clearSession(p);
        } else if (current == started) {
            clearSession(p);
        }
    }

    private static void clearSession(SharedPreferences p) {
        p.edit()
                .remove("active")
                .remove("incoming")
                .remove("ringing")
                .remove("started_at")
                .remove("offhook_at")
                .remove("message_id")
                .remove("number")
                .apply();
    }

    private static String display(String name, String number) {
        if (!TextUtils.isEmpty(name)) return name.trim();
        if (!TextUtils.isEmpty(number)) return number.trim();
        return "";
    }

    private static String duration(long seconds) {
        long total = Math.max(0, seconds);
        long h = total / 3600;
        long m = (total % 3600) / 60;
        long s = total % 60;
        if (h > 0) return h + " hr " + m + " min";
        if (m > 0) return m + " min" + (s > 0 ? " " + s + " sec" : "");
        return s + " sec";
    }

    private static String clock(long time) {
        return new SimpleDateFormat("h:mm a", Locale.US).format(new Date(time));
    }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext()
                .getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static boolean hasPhoneState(Context ctx) {
        try {
            return ctx.checkSelfPermission(Manifest.permission.READ_PHONE_STATE)
                    == PackageManager.PERMISSION_GRANTED;
        } catch (Throwable t) {
            return false;
        }
    }

    private static boolean hasCallLog(Context ctx) {
        try {
            return ctx.checkSelfPermission(Manifest.permission.READ_CALL_LOG)
                    == PackageManager.PERMISSION_GRANTED;
        } catch (Throwable t) {
            return false;
        }
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (Throwable ignored) {
        }
    }

    private static void run(Runnable r) {
        if (r == null) return;
        try {
            r.run();
        } catch (Throwable ignored) {
        }
    }

    private static final class CallEntry {
        final long id;
        final String number;
        final String name;
        final int type;
        final long date;
        final long duration;

        CallEntry(long id, String number, String name, int type, long date, long duration) {
            this.id = id;
            this.number = number;
            this.name = name;
            this.type = type;
            this.date = date;
            this.duration = duration;
        }
    }
}
