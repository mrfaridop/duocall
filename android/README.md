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
- `setPushTopic(topic)` – gives the native background listener the current ntfy
  call topic (derived from room key + role). Called on load and after role/room
  changes.
- `setMusicActive(bool)` – true when YouTube/radio starts, false on pause/stop/end.
- `setMusicMeta(title, artist, artworkUrl)` – updates the media notification text only; never touches playback or the stream.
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
- **Background web-call notification tap** → opens MainActivity with
  `native_url=<call URL>`, which runs `window.DuoCallNativeNotificationClick(url)`
  so the app switches room/role and joins the ringing call without a full reload.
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

  **Never re-schedule the job from `onStartJob`.** `JobScheduler.schedule()`
  with an id that is already queued cancels the running job, `onStopJob`
  asking for a retry re-dispatches it immediately, and the cycle repeats
  within milliseconds: each round runs `startForegroundService()` ->
  `ActivityManager` binder calls on the app's main thread. That alone dropped
  the whole app (native vsync included) to 3-4 fps while the page, the
  WebView version and the display were all healthy. Keep `onStartJob`
  start-only, return `false` from `onStopJob`, and make `schedule()` a no-op
  while `getPendingJob(JOB_ID) != null` (v1.4.23).
- The app asks for the battery-optimisation exemption on first launch. On
  Xiaomi/MIUI also enable **Autostart** and set battery saver to **No
  restrictions**; otherwise MIUI can still kill any background app.
- A permanent low-importance notification ("DuoCall active") keeps the service
  in the foreground. It has no action buttons; tapping it opens the app.

**Force-stop from Android Settings cannot be survived by any normal app.** After
a Settings force-stop Android blocks broadcasts and jobs until the app is opened
again, so the service cannot restart itself and no offline message can be sent.
The app is designed to be left running; to stop it, use Settings > Force stop or
uninstall it.

## Background web-call notifications (ntfy)

The web app already publishes an ntfy message to the callee's topic when a web
call starts. That covers browsers/PWAs, but a WebView's service worker cannot be
relied on after Android destroys the WebView.

The APK therefore keeps a second, native ntfy listener:

- `NtfyCallListener` runs an SSE connection to
  `https://ntfy.sh/<topic>/sse` inside the always-on `PresenceService`.
- The web app passes its **own** topic through `DuoCallNative.setPushTopic(topic)`;
  the topic is stored in SharedPreferences and survives swipe/reboot/app update.
- When a call message arrives and the WebView is **not** alive (Recents swipe,
  process restart, reboot), `Notifications.showBackgroundIncoming` posts a
  high-importance call notification and `CallRinger` starts a looping ringtone +
  vibration.
- If the WebView is alive, the native listener stays quiet and the web app rings
  as usual, so there is no duplicate notification.
- Tapping the notification opens the call URL through the JS bridge. The
  notification and ringer stop after 60 seconds, when the call is answered, or
  when the web app reports that ringing ended.
- Messages older than 90 seconds are ignored, and ntfy message ids are
  deduplicated so SSE replay does not ring twice.

This is intentionally **not** FCM: no Firebase/Google Play Services dependency,
and the push system already exists in the web app. The ntfy topic is public, so
the room key must remain private.

## Online/offline presence (native MQTT)

The web app detects presence through a PeerJS data connection. That dies when
Android backgrounds the WebView, so the APK tracks presence natively instead:

- `NativePresence` lives inside `PresenceService` and keeps an MQTT 3.1.1
  connection (QoS 0, clean session) to a public broker
  (`broker.emqx.io`, then `broker.hivemq.com`, then `test.mosquitto.org`).
- Topic prefix: `duocall/<roomHash>/p/`, where `roomHash` is the first 16 hex
  chars of `SHA-256("duocall-presence-v2:<room>")`. Both phones compute it from
  the room key, so no extra pairing step is needed.
- On connect it publishes a **retained** `{"online":true,...}` to its own topic
  and registers a retained **Last-Will** `{"online":false,...}`. When the TCP
  session dies (network loss, process kill, reboot), the broker publishes the
  will immediately, so offline is real and fast.
- It subscribes to `duocall/<roomHash>/p/+` and treats the other device's state
  as the partner's presence. Nothing is written every few seconds, so there is
  no daily message quota to burn (unlike ntfy heartbeats, which would exceed
  ntfy.sh's 250 messages/day free limit).
- `MqttMini` is a small hand-written MQTT client (packets: CONNECT, PUBACK-free
  QoS0 PUBLISH, SUBSCRIBE, PINGREQ) because this build has no Gradle/Maven
  dependencies.
- The result reaches the page through `window.DuoCallNativePresence(online)`.
  The page combines both sources: while visible, online wins if **either** the
  web or native presence reports online; in the background only native presence
  is used. This prevents the APK from showing "offline" while the web page still
  sees the partner.
- Settings `Push: ...` appends `presence ON · online/offline · broker · seen ...`
  for diagnostics; tapping the offline status row forces an immediate retained
  refresh.

Limitations:

- A Settings **Force stop** still blocks everything until the app is opened.
- The notification is tap-to-open only; it does not answer the call by itself.
- The native listener needs the topic to have been set once by opening the app
  after install. After that, it survives swipe/reboot.

## Telegram online/offline status

Native-only (no web code involved):

- App process / background service starts → `🟢 DuoCall: <device model> is online`.
- There is no notification action to send offline. A Settings force-stop or
  uninstall cannot send an offline message either.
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
  (`specialUse` type), persistent "DuoCall active" notification (no actions),
  and owner of the native ntfy call listener.
- `java/com/duocall/app/NtfyCallListener.java` – SSE listener for the web app's
  ntfy call topic; posts background call notifications when the WebView is gone.
- `java/com/duocall/app/CallRinger.java` – looping ringtone + vibration for the
  background call notification.
- `java/com/duocall/app/BootReceiver.java` – restarts the service after reboot /
  app update.
- `java/com/duocall/app/KeepAliveJobService.java` – 15-minute persisted watchdog.
- `java/com/duocall/app/MusicService.java` – foreground service (mediaPlayback type),
  notification with Pause, partial wake lock (12h safety timeout).
- `java/com/duocall/app/Notifications.java` – channels, in-app incoming-call
  notification with Accept/Decline actions, and the background-call notification.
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
cp android/DuoCall.apk DuoCall.apk
cd /root/duocall-code && vercel deploy --prod --yes --scope mr-farid --project private-duocall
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
5. Do not use **Force stop** in Settings if you want the app to stay online.
   To stop it, use Settings > Force stop or uninstall it; no offline message is
   sent.
6. Start a call: a "DuoCall call active" notification appears.
7. Swipe DuoCall out of Recents, then call it from the other phone. The native
   background-call notification should ring; tap it to open and join the call.
8. Screen off for 2-3 minutes, then check the other side still hears you.
9. Play YouTube/radio, turn the screen off: a "DuoCall music" notification appears
   and audio should keep playing. Use its **Pause** action to stop.

For future versions bump `android:versionCode` / `android:versionName` in
`AndroidManifest.xml` and rebuild with the same keystore.
