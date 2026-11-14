# Private DuoCall

P2P WebRTC voice/video room for exactly two people. No login, no server-side
media — calls are negotiated directly between the two browsers (PeerJS
signalling). The web app is a PWA, and `android/` contains a thin WebView shell
that keeps mic/audio alive with the screen off.

- Web app: repo root (static files + one Vercel serverless function in `api/`)
- Android shell: `android/`
- Live web: https://private-duocall.vercel.app
- APK downloads: GitHub Releases (not committed to git)

## Layout

```
.
├── index.html                 # app shell and UI
├── app.js                     # app logic (minified build)
├── app.pretty.js              # beautified copy of app.js, for reading/debugging
├── sw.js                      # service worker (offline shell)
├── manifest.webmanifest       # PWA manifest
├── icon-*.png, favicon-32.png, apple-touch-icon.png
├── vercel.json                # headers (APK download content-type)
├── api/search.js              # Vercel function (YouTube/Piped search proxy)
└── android/                   # WebView shell + foreground services (no Gradle)
    ├── AndroidManifest.xml
    ├── build.sh               # javac + d8 + aapt2 + apksigner pipeline
    ├── java/com/duocall/app/  # MainActivity, CallService, MusicService, …
    └── res/
```

## Music / media

The same paste box accepts:

- YouTube links and bare 11-character video IDs
- Direct video/audio URLs ending in `.mp4`, `.webm`, `.m4v`, `.mov`,
  `.m3u8`, `.mp3`, `.m4a`, `.aac`, `.ogg`, `.oga`, `.wav`, `.flac`,
  or `.opus`

YouTube uses the YouTube IFrame API. Direct media uses HTML5 `<video>` /
`<audio>` playback. Direct links with expiring tokens or hotlink protection
can return `403` or stop working; the app shows an error instead of trying to
bypass restrictions.

Radio, direct audio, and direct video can continue with the screen off in the
APK because `MusicService` runs a `mediaPlayback` foreground service. YouTube
may pause itself when the app is backgrounded; that is controlled by YouTube.

## TV / large screens

Phones keep the fixed app-like layout. TVs and wide browsers (900px+) switch
to normal page scrolling, and inner scroll panels get `tabindex` so D-pad
arrows can scroll them.

## Local development

```bash
python3 -m http.server 8765
# open http://127.0.0.1:8765/index.html
```

## Deploy

```bash
vercel --prod --yes
```

Version bumps for web changes:

- `index.html`: `app.js?v=N`
- `app.js`: `sw.js?v=N`
- `sw.js`: `CACHE_NAME` and `./app.js?v=N`

## Android build

Needs JDK 17, Android SDK (build-tools + platform 34) and `zip`; no Gradle.

```bash
export JAVA_HOME=/path/to/jdk17
export ANDROID_HOME=/path/to/Android/Sdk
export DUOCALL_KS_PASS='…'          # keystore password, not stored here
cp /path/to/private/duocall.keystore android/
cd android && bash build.sh         # -> android/build/DuoCall.apk (signed v2+v3)
```

See `android/README.md` for the native ↔ JS bridge (`window.DuoCallNative`) and
the service/notification behaviour.

## What is intentionally not in this repo

| Excluded | Why |
| --- | --- |
| `duocall.keystore` | App signing identity — leak would allow fake updates |
| `DUOCALL_KS_PASS` | Keystore password (env var only) |
| `*.apk`, `*.idsig`, `DuoCall.apk` | Binaries — publish via Releases |
| `android/build/` | Generated build output |
| `.env.local`, `.vercel/` | Live secrets (`BLOB_READ_WRITE_TOKEN`, `VERCEL_OIDC_TOKEN`) |

## Restore / backup

Full backups are private Vercel Blobs created by `tools/backup.sh`; restore steps
are in `tools/RESTORE.md`. Backups exclude `.env.local` — restore it with
`vercel env pull`. No tokens are stored in this repo; both scripts read
`BLOB_READ_WRITE_TOKEN` from the environment.
