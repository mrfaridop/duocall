package com.duocall.app;

/**
 * Telegram bot credentials.
 *
 * The real values are injected by build.sh from android/telegram.properties
 * (git-ignored), so they never land in the repository. When the placeholders
 * are left untouched the notifier simply stays disabled.
 */
final class TelegramConfig {
    static final String BOT_TOKEN = "__TELEGRAM_BOT_TOKEN__";
    static final String CHAT_ID = "__TELEGRAM_CHAT_ID__";

    private TelegramConfig() {}
}
