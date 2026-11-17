package com.duocall.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.text.TextUtils;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Sends a Telegram message when the DuoCall APK comes online (process/service
 * starts). Going to Home / PiP / Recents / Back is NOT offline: the app stays
 * active. There is no notification Stop action; onExited() is kept for a
 * possible explicit in-app stop path later.
 *
 * Bot token and optional chat id are injected at build time (TelegramConfig).
 * When no chat id is configured the latest private chat from getUpdates is
 * discovered automatically, so messaging the bot once (/start) is enough.
 */
final class TelegramStatus {
    private static final String API = "https://api.telegram.org/bot";
    private static final String PREFS = "duocall_telegram";
    private static final ExecutorService IO = Executors.newSingleThreadExecutor();

    /* /status command polling ------------------------------------------------ */
    private static final long CMD_POLL_MS = 20000L;
    private static final AtomicBoolean CMD_POLLING = new AtomicBoolean(false);
    private static final AtomicBoolean COMMANDS_REGISTERED = new AtomicBoolean(false);

    private static final AtomicBoolean ONLINE_SENT = new AtomicBoolean(false);
    private static final AtomicBoolean OFFLINE_SENT = new AtomicBoolean(false);
    private static final Object LOCK = new Object();

    private TelegramStatus() {}

    interface MessageCallback {
        void onMessageId(int messageId);
    }

    static void onStarted(final Context ctx) {
        if (!configured()) return;
        synchronized (LOCK) {
            if (ONLINE_SENT.getAndSet(true)) return;
            OFFLINE_SENT.set(false);
        }
        final Context app = ctx.getApplicationContext();
        sendAsync(app, true, null);
        startCommandPoller(app);
        registerCommands(app);
    }

    static void onExited(final Context ctx) {
        onExited(ctx, null);
    }

    static void onExited(final Context ctx, final Runnable done) {
        if (!configured()) {
            if (done != null) done.run();
            return;
        }
        synchronized (LOCK) {
            if (OFFLINE_SENT.getAndSet(true)) {
                if (done != null) done.run();
                return;
            }
        }
        sendAsync(ctx, false, done);
    }

    private static boolean configured() {
        return isReal(TelegramConfig.BOT_TOKEN);
    }

    private static boolean isReal(String value) {
        return value != null && value.length() > 10 && !value.startsWith("__");
    }

    static String deviceName() {
        String maker = Build.MANUFACTURER == null ? "" : Build.MANUFACTURER.trim();
        String model = Build.MODEL == null ? "" : Build.MODEL.trim();
        if (model.isEmpty()) return maker.isEmpty() ? "Android device" : maker;
        if (maker.isEmpty()) return model;
        if (model.toLowerCase(Locale.US).startsWith(maker.toLowerCase(Locale.US))) return model;
        return maker + " " + model;
    }

    private static String message(boolean online) {
        String time = new SimpleDateFormat("dd MMM, h:mm a", Locale.US).format(new Date());
        return (online ? "\uD83D\uDFE2 " : "\uD83D\uDD34 ")
                + "DuoCall: "
                + deviceName()
                + (online ? " is online" : " is offline")
                + "\n" + time;
    }

    private static void sendAsync(final Context ctx, final boolean online, final Runnable done) {
        IO.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    String chatId = chatId(ctx);
                    if (TextUtils.isEmpty(chatId)) return;
                    String body = "chat_id=" + enc(chatId)
                            + "&text=" + enc(message(online))
                            + "&disable_web_page_preview=true";
                    post("sendMessage", body);
                } catch (Throwable ignored) {
                } finally {
                    if (done != null) done.run();
                }
            }
        });
    }

    /**
     * Sends a normal message and reports its Telegram message_id so the call
     * tracker can edit the same message with the final duration/outcome.
     */
    static void sendMessage(final Context ctx, final String text, final MessageCallback callback) {
        if (!configured()) {
            if (callback != null) callback.onMessageId(0);
            return;
        }
        IO.execute(new Runnable() {
            @Override
            public void run() {
                int id = 0;
                try {
                    String chatId = chatId(ctx);
                    if (!TextUtils.isEmpty(chatId)) {
                        String body = "chat_id=" + enc(chatId)
                                + "&text=" + enc(text)
                                + "&disable_web_page_preview=true";
                        String json = postForResponse("sendMessage", body);
                        try {
                            JSONObject result = new JSONObject(json).optJSONObject("result");
                            if (result != null) id = result.optInt("message_id", 0);
                        } catch (Throwable ignored) {
                        }
                    }
                } catch (Throwable ignored) {
                } finally {
                    if (callback != null) callback.onMessageId(id);
                }
            }
        });
    }

    static void editMessage(final Context ctx, final int messageId, final String text) {
        editMessage(ctx, messageId, text, null);
    }

    static void editMessage(final Context ctx, final int messageId, final String text,
                            final Runnable done) {
        if (!configured() || messageId <= 0) {
            if (done != null) done.run();
            return;
        }
        IO.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    String chatId = chatId(ctx);
                    if (TextUtils.isEmpty(chatId)) return;
                    String body = "chat_id=" + enc(chatId)
                            + "&message_id=" + messageId
                            + "&text=" + enc(text)
                            + "&disable_web_page_preview=true";
                    postForResponse("editMessageText", body);
                } catch (Throwable ignored) {
                } finally {
                    if (done != null) done.run();
                }
            }
        });
    }

    /* ------------------------------------------------------------------ *
     * Telegram /status command
     *
     * The always-on PresenceService calls onStarted() once per process, which
     * starts a daemon poller. getUpdates is offset-tracked in SharedPreferences
     * so an old /status isn't answered twice after a restart. Telegram confirms
     * getUpdates globally per bot, so of the paired phones normally only one
     * receives a given command anyway; that one answers using shared MQTT state.
     * ------------------------------------------------------------------ */

    private static void startCommandPoller(final Context ctx) {
        if (!CMD_POLLING.compareAndSet(false, true)) return;
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                // Give MQTT presence a few seconds to populate before the
                // first possible /status reply.
                sleep(8000L);
                while (CMD_POLLING.get()) {
                    try {
                        pollCommands(ctx);
                    } catch (Throwable ignored) {
                    }
                    sleep(CMD_POLL_MS);
                }
            }
        }, "duocall-telegram-cmds");
        t.setDaemon(true);
        t.start();
    }

    private static void pollCommands(Context ctx) {
        try {
            pollCommandsInner(ctx);
        } catch (Throwable ignored) {
        }
    }

    private static void pollCommandsInner(Context ctx) throws Exception {
        SharedPreferences p = prefs(ctx);
        long offset = p.getLong("cmd_offset", 0L);
        String json = get("getUpdates?offset=" + offset + "&limit=30&timeout=0");
        JSONObject root = new JSONObject(json);
        if (!root.optBoolean("ok", false)) return;
        JSONArray updates = root.optJSONArray("result");
        if (updates == null || updates.length() == 0) return;

        long maxId = offset;
        boolean wantsStatus = false;
        String learnedChatId = "";
        for (int i = 0; i < updates.length(); i++) {
            JSONObject update = updates.optJSONObject(i);
            if (update == null) continue;
            long id = update.optLong("update_id", 0L);
            if (id >= maxId) maxId = id + 1L;
            JSONObject msg = update.optJSONObject("message");
            if (msg == null) msg = update.optJSONObject("edited_message");
            if (msg == null) continue;
            JSONObject chat = msg.optJSONObject("chat");
            if (chat != null && "private".equals(chat.optString("type"))) {
                learnedChatId = chat.optString("id", learnedChatId);
            }
            String text = msg.optString("text", "");
            if (isStatusCommand(text)) wantsStatus = true;
        }
        SharedPreferences.Editor ed = p.edit();
        if (maxId > offset) ed.putLong("cmd_offset", maxId);
        if (!learnedChatId.isEmpty() && TextUtils.isEmpty(p.getString("chat_id", ""))) {
            ed.putString("chat_id", learnedChatId);
        }
        ed.apply();

        if (wantsStatus) {
            // Telegram confirms getUpdates globally per bot, so normally only
            // one of the paired phones even receives the command. Always answer
            // when we see it — gating on an election risks ZERO replies when the
            // phone that received it isn't the "elected" one. The report is built
            // from shared MQTT retained state, so it lists every device anyway.
            String snapshot = NativePresence.statusSnapshot(ctx);
            sendMessage(ctx, snapshot, null);
        }
    }

    /** Matches /status and /status@YourBot, case-insensitively, ignoring args. */
    private static boolean isStatusCommand(String text) {
        if (text == null) return false;
        String t = text.trim();
        if (!t.startsWith("/")) return false;
        int sp = t.indexOf(' ');
        String cmd = (sp < 0 ? t : t.substring(0, sp)).toLowerCase(Locale.US);
        int at = cmd.indexOf('@');
        if (at >= 0) cmd = cmd.substring(0, at);
        return "/status".equals(cmd) || "/devices".equals(cmd);
    }

    /** Register the commands so they show in Telegram's command menu. Once/process. */
    private static void registerCommands(final Context ctx) {
        if (!COMMANDS_REGISTERED.compareAndSet(false, true)) return;
        IO.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    String commands = "["
                            + "{\"command\":\"status\",\"description\":\"Devices logged in to DuoCall + battery\"},"
                            + "{\"command\":\"devices\",\"description\":\"Same as /status\"}"
                            + "]";
                    post("setMyCommands", "commands=" + enc(commands));
                } catch (Throwable ignored) {
                }
            }
        });
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ignored) {
        }
    }

    private static String enc(String value) {
        try {
            return URLEncoder.encode(value == null ? "" : value, "UTF-8");
        } catch (Throwable t) {
            return "";
        }
    }

    private static String chatId(Context ctx) throws Exception {
        if (isReal(TelegramConfig.CHAT_ID)) {
            return TelegramConfig.CHAT_ID.trim();
        }
        SharedPreferences p = prefs(ctx);
        String saved = p.getString("chat_id", "");
        if (!TextUtils.isEmpty(saved)) return saved;

        String json = get("getUpdates?limit=20&timeout=0");
        JSONObject root = new JSONObject(json);
        JSONArray updates = root.optJSONArray("result");
        if (updates == null) return "";

        String found = "";
        for (int i = 0; i < updates.length(); i++) {
            JSONObject update = updates.optJSONObject(i);
            if (update == null) continue;
            JSONObject msg = update.optJSONObject("message");
            if (msg == null) msg = update.optJSONObject("edited_message");
            if (msg == null) continue;
            JSONObject chat = msg.optJSONObject("chat");
            if (chat == null || !"private".equals(chat.optString("type"))) continue;
            found = chat.optString("id", found);
        }
        if (!TextUtils.isEmpty(found)) {
            p.edit().putString("chat_id", found).apply();
        }
        return found;
    }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext()
                .getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static String get(String method) throws Exception {
        HttpURLConnection c = (HttpURLConnection)
                new URL(API + TelegramConfig.BOT_TOKEN + "/" + method).openConnection();
        c.setConnectTimeout(8000);
        c.setReadTimeout(8000);
        try {
            return read(c.getInputStream());
        } finally {
            c.disconnect();
        }
    }

    private static void post(String method, String body) throws Exception {
        postForResponse(method, body);
    }

    private static String postForResponse(String method, String body) throws Exception {
        HttpURLConnection c = (HttpURLConnection)
                new URL(API + TelegramConfig.BOT_TOKEN + "/" + method).openConnection();
        c.setConnectTimeout(8000);
        c.setReadTimeout(8000);
        c.setRequestMethod("POST");
        c.setDoOutput(true);
        c.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
        OutputStream out = c.getOutputStream();
        out.write(body.getBytes(StandardCharsets.UTF_8));
        out.close();
        try {
            return read(c.getInputStream());
        } catch (Throwable ignored) {
            return "";
        } finally {
            c.disconnect();
        }
    }

    private static String read(InputStream in) throws Exception {
        BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        String line;
        while ((line = reader.readLine()) != null) sb.append(line);
        reader.close();
        return sb.toString();
    }
}
