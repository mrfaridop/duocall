# DuoCall APK (WebView shell + call/music foreground services)

Purpose: keep the microphone, WebRTC audio and YouTube/radio playback alive when the
Android screen is off. The app is a thin WebView wrapper around
https://private-duocall.vercel.app, plus:

- `CallService` — foreground service of type `microphone` while a call runs.
- `MusicService` — foreground service of type `mediaPlayback` while YouTube/radio
  plays, with a partial wake lock so the WebView is not frozen with the screen off.
- Picture-in-Picture — while music/YouTube is playing, pressing Home floats the
  player above the home screen (Android 8+). `pip-mode.js` strips the WebView
  layout down to the video, so the floating window looks like a normal video PiP.

The web app talks to the native side through `window.DuoCallNative`:

- `setCallActive(bool)` – true from `setupCallEvents()` (outgoing, incoming and reconnect),
  false from `endCall()` and `declineIncomingCall()`. true starts the microphone
  foreground service + wake lock; false stops it.
- `showIncomingCall(name, hasVideo)` – called when an incoming call starts ringing.
  Shows a high-importance notification with **Accept** and **Decline** actions.
- `stopIncomingCall()` – called when the incoming notification is no longer relevant
  (accepted, declined, missed, caller cancelled).
- `setMusicActive(bool)` – true when YouTube/radio starts, false on pause/stop/end.
  Starts/stops `MusicService` (mediaPlayback + partial wake lock). On Android 12+
  this is called from a user play action while the app is visible.

Native actions call back into the page:

- **Accept** → opens MainActivity (over the lock screen) with `native_action=accept`,
  which runs `window.DuoCallNativeAccept()` (answers the call).
- **Decline** → `CallActionReceiver` runs `window.DuoCallNativeDecline()`.
- **End call** (active-call notification) → `CallActionReceiver` runs
  `window.DuoCallNativeEnd()` and stops the service.
- **Pause music** (music notification) → opens MainActivity with
  `native_action=music_pause`, which runs `window.DuoCallMusicAction('pause')`.
- **PiP** → `onPictureInPictureModeChanged` runs `window.DuoCallPip(true/false)`
  so the page can switch to a video-only layout (`pip-mode.js`).

In a normal browser `window.DuoCallNative` is undefined, so all of this is a no-op.

## Always-on background service

DuoCall is designed to stay active in the background:

- `PresenceService` runs as a low-importance **foreground service** with
  `START_STICKY`; it is **not** stopped when the user swipes the app out of
  Recents or presses Back.
- `BootReceiver` starts the service again after a reboot or an app update
  (`BOOT_COMPLETED`, `MY_PACKAGE_REPLACED`, OEM `QUICKBOOT_POWERON`).
- `KeepAliveJobService` is a persisted 15-minute `JobScheduler` watchdog that
  restarts the service if Android/OEM kills it.
- The app asks for the battery-optimisation exemption on first launch. On
  Xiaomi/MIUI also enable **Autostart** and set battery saver to **No
  restrictions**; otherwise MIUI can still kill any background app.
- A permanent low-importance notification ("DuoCall active") keeps the service
  in the foreground. Its **Stop** action intentionally stops the service and
  sends the Telegram offline message. Opening the app again resumes it.

**Force-stop from Android Settings cannot be survived by any normal app.** After
a Settings force-stop Android blocks broadcasts and jobs until the app is opened
again, so the service cannot restart itself and no offline message can be sent.
Use the notification **Stop** action (or simply leave it running) instead.

## Telegram online/offline status

Native-only (no web code involved):

- App process / background service starts → `🟢 DuoCall: <device model> is online`.
- The **Stop** action on the ongoing notification → `🔴 DuoCall: <device model> is offline`.
- Home / PiP / Recents swipe / Back-exit does **not** send offline: the app and
  its SIM call alerts stay active.

Credentials are injected at build time, never committed:

```bash
cp android/telegram.properties.example android/telegram.properties
# fill TELEGRAM_BOT_TOKEN (and optional TELEGRAM_CHAT_ID)
```

`build.sh` substitutes the values into `TelegramConfig.java` while compiling. When
`TELEGRAM_CHAT_ID` is empty the app discovers the latest private chat through
`getUpdates`, so sending `/start` to the bot once is enough.

### Call events (DuoCall web calls)

One Telegram message per DuoCall in-app call, edited in place:

- Incoming ring → `📞 DuoCall web incoming audio/video call` with friend name, device name and time.
- Outgoing start → `📞 DuoCall web outgoing call` with device name and time.
- Answered call ends → the same message becomes
  `✅ DuoCall web incoming/outgoing call ended · 5 min 32 sec` (talk time, not ringing time).
- Not answered → `❌ DuoCall web missed call` (incoming) or
  `📵 DuoCall web outgoing call · no answer`.

Talk time starts when the web app's in-call timer appears, i.e. when the remote
media stream connects. Direction/outcome detection reuses the existing
`showIncomingCall`, `stopIncomingCall` and `setCallActive` bridge calls, so no
web code or extra permissions are involved.

### SIM (normal phone) call events

The phone's own calls (SIM / carrier calls) are reported separately and are
prefixed with `SIM` so they are easy to tell apart from DuoCall web calls:

- Incoming ring → `☎️ SIM incoming call` with number (when available) + device + time.
- Outgoing → `☎️ SIM outgoing call` + device + time.
- Answered → the same message becomes `✅ SIM incoming/outgoing call ended · 5 min 32 sec`.
- Missed / declined / no answer → `❌ SIM missed call`, `❌ SIM declined call`,
  `📵 SIM outgoing call · no answer`.
- Voicemail / blocked calls are labelled too.

The final type, contact name, number and **real talk duration** come from the
system `CallLog` provider. `PHONE_STATE` is received by the manifest
`SimCallReceiver`, so it also works when DuoCall is not open. The first message
is sent live; the final message edits it in place.

Required Android permissions (requested at app start):

- **Phone** (`READ_PHONE_STATE`) – receive call state changes.
- **Call logs** (`READ_CALL_LOG`) – read number/name/type/duration after the call.
- **Notifications** (`POST_NOTIFICATIONS`) – show the ongoing "DuoCall active"
  notification required by the foreground service.
- **Boot / background** (`RECEIVE_BOOT_COMPLETED`,
  `FOREGROUND_SERVICE_SPECIAL_USE`) – restart the always-on service after a
  reboot and keep it in the foreground.

On Xiaomi/MIUI also enable **Autostart** for DuoCall, set battery saver to
**No restrictions**, and lock DuoCall in Recents. Otherwise MIUI may block the
background phone-state receiver or kill the service.


## Files

- `AndroidManifest.xml` – package `com.duocall.app`, targetSdk 34, FGS types
  `microphone`, `mediaPlayback` and `specialUse`, plus the boot receiver.
- `java/com/duocall/app/MainActivity.java` – WebView, WebRTC permission grant, runtime
  permissions, battery-optimisation exemption prompt, back handling.
- `java/com/duocall/app/CallService.java` – foreground service (mic type), notification,
  partial wake lock (6h safety timeout), End-call action.
- `java/com/duocall/app/PresenceService.java` – always-on foreground service
  (`specialUse` type), persistent "DuoCall active" notification, Stop action.
- `java/com/duocall/app/BootReceiver.java` – restarts the service after reboot /
  app update.
- `java/com/duocall/app/KeepAliveJobService.java` – 15-minute persisted watchdog.
- `java/com/duocall/app/PresenceActionReceiver.java` – notification Stop action.
- `java/com/duocall/app/MusicService.java` – foreground service (mediaPlayback type),
  notification with Pause, partial wake lock (12h safety timeout).
- `java/com/duocall/app/Notifications.java` – channels + incoming-call notification
  with Accept/Decline actions.
- `java/com/duocall/app/CallActionReceiver.java` – notification action handling
  (Decline / End → JS bridge).
- `java/com/duocall/app/CallStatus.java` – DuoCall web-call events → Telegram.
- `java/com/duocall/app/SimCallReceiver.java` – manifest `PHONE_STATE` receiver for
  normal SIM calls.
- `java/com/duocall/app/SimCallStatus.java` – SIM call state + `CallLog` → Telegram.
- `res/mipmap-xxxhdpi/ic_launcher.png` – app icon.
- `build.sh` – builds and signs `DuoCall.apk` without Gradle.
- `duocall.keystore` – **not in this repo.** Signing key, kept private in the encrypted
  backup. Future updates must be signed with the same key to install over the old
  version, so restore it before building a release. Password comes from
  `DUOCALL_KS_PASS`.

## Toolchain

`build.sh` auto-detects the toolchain, so it works on this machine and on a
fresh one:

- **JDK 17** — uses `JAVA_HOME`, then `javac` on `PATH`, then `/opt/jdk17`.
- **Android SDK** — uses `ANDROID_HOME` / `ANDROID_SDK_ROOT`, then common
  install paths, then `/opt/apk-tools/extract/usr/lib/android-sdk`.
- **Build-tools** — highest installed version containing `aapt2`, `zipalign`
  and `apksigner`.
- **android.jar** — `platforms/android-34` (or the highest installed platform),
  then `/opt/apk-tools/platform34/android-34-ext12/android.jar`.
- **d8** — build-tools `d8`, then `/opt/apk-tools/r8.jar`, then `d8` on `PATH`.
- **apksigner** — `/opt` jar fallback, then build-tools `apksigner`.

Requirements: JDK 17, Android SDK build-tools + platform 34, and `zip`.

## Build

```bash
cd duocall-apk
bash build.sh
# -> duocall-apk/DuoCall.apk (signed, v2+v3)
```

On a new machine:

```bash
export JAVA_HOME=/path/to/jdk17
export ANDROID_HOME=/path/to/Android/Sdk
bash build.sh
```

The build script requires the keystore password in `DUOCALL_KS_PASS`; it is not
stored in this repo. Keep the existing `duocall.keystore` — a new
key produces an APK that cannot install over the old one.

When the APK changes, also copy it to the deployed site so it can be downloaded
from any device:

```bash
cp duocall-apk/DuoCall.apk private-duocall-code/DuoCall.apk
cd private-duocall-code && vercel deploy --prod --yes --scope mr-farid
```

Download URL: https://private-duocall.vercel.app/DuoCall.apk

## Install (phone)

1. Open Downloads, tap `DuoCall.apk`.
2. Allow "install unknown apps" for the browser/file manager when asked.
3. Open DuoCall, grant Camera + Mic + Notifications + **Phone + Call logs**
   (Phone/Call logs are only used for the SIM call Telegram alerts).
4. Allow the battery-optimisation exemption prompt. A permanent **DuoCall
   active** notification confirms the background service is running. On
   Xiaomi/MIUI also enable **Autostart**, set battery saver to **No
   restrictions**, and lock DuoCall in Recents.
5. Do not use **Force stop** in Settings if you want the app to stay online;
   use the notification's **Stop** action for an intentional stop.
6. Start a call: a "DuoCall call active" notification appears.
7. Screen off for 2-3 minutes, then check the other side still hears you.
8. Play YouTube/radio, turn the screen off: a "DuoCall music" notification appears
   and audio should keep playing. Use its **Pause** action to stop.

For future versions bump `android:versionCode` / `android:versionName` in
`AndroidManifest.xml` and rebuild with the same keystore.
