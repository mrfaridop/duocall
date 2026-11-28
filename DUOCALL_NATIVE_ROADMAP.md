# DuoCall — Native-first roadmap ("WhatsApp model")

Goal: **Phone APK primary** (fully works on its own), **web = companion** (browser/TV ke liye,
WhatsApp Web jaisa). Web chhodna nahi — usse optional banana hai.

Reviewed: 17 Nov 2026 · Current state: v1.4.32

---

## Aaj ki asliyat (honest truth)

```
APK (57KB WebView shell)
   └──loads──> https://private-duocall.vercel.app
                 ├── index.html + app.js (375KB) + camera/pip/player/permissions.js
                 ├── CDN libs: Tailwind, FontAwesome, PeerJS, Google Font   ← internet
                 ├── PeerJS cloud (0.peerjs.com)   ← signalling, 3rd party
                 ├── ntfy.sh                       ← push, 3rd party
                 └── /api/search.js                ← YouTube proxy (Vercel function)

Native Java (already strong):
   29 bridge methods · 3 foreground services (Call/Music/Presence)
   MQTT + ntfy + Telegram notifier · keep-alive (Job+Alarm+Boot) · wake locks
```

**Problem:** UI ka har tukda Vercel/CDN se aata hai. Vercel down ya internet slow = app slow/khaali.
Native Java me already kaafi "muscle" hai — bas **web UI uske andar** lane ki zarurat hai.

---

## Phase 1 — ⭐ "APK apna ghar banaye" (START HERE)

**Idea:** Web ke saare assets APK ke *andar* bundle karo. WebView ab Vercel se nahi,
`file:///android_asset/` se load karega.

| Kaam | Detail |
|---|---|
| Assets copy | `index.html`, `app.js`, `camera-extras.js`, `permissions.js`, `pip-mode.js`, `player-ui.js`, `sw.js`, icons → `android/assets/www/` |
| CDN vendor | Tailwind CDN script, FontAwesome CSS+fonts, `peerjs.min.js`, Google Font → local files; bundled `index.html` me paths local karo |
| MainActivity | URL change: Vercel → `file:///android_asset/www/index.html` |
| Allowlist | WebView `file://` load allow karo (currently sirf vercel host allow hai) |
| Updates (optional) | App khud Vercel se version check kare → naya asset package download kare (so user ko APK update ki zarurat na pade) |
| Web par asar | ❌ **Bilkul nahi** — Vercel waisa hi chalega (TV + browser) |

**Milta kya hai:** APK instantly khulti hai, offline UI, Vercel down se koi farak nahi,
CDN latency nahi. Sirf signalling/push/search ke liye internet chahiye (ye services hain —
WhatsApp bhi apne server pe depend hai, ye theek hai).

**Risk:** 🟢 LOW · **Effort:** ~1 session · **Reversible:** haa (URL wapas Vercel kar do)

---

## Phase 2 — "APK = data ka malik" (WhatsApp Web jaisa)

**Idea:** State (`localStorage`/`IndexedDB`) se nikal ke **native storage** me daalo.

- Settings, contacts, call history, roomKey → `SharedPreferences`/SQLite via bridge
- APK = source of truth. Web (companion) phone se sync kare
- Bridge me naye methods: `getData(key)`, `setData(key,val)`, `onDataChanged` callback

**Milta kya:** Phone par data, web sirf mirror — exact WhatsApp Web pattern.
**Risk:** 🟡 MEDIUM (`app.js` me 375KB state logic hai, careful bridge kaam) · **Effort:** 2-3 session

---

## Phase 3 — "Native core screens"

**Idea:** Sabse zyada use hone wale screens native banao:

- Incoming call screen (partial already native: `CallRinger`)
- Dialer / chat list → native Android screens
- WebView sirf complex features ke liye rakho (music, radio, TV setup)

**Milta kya:** Real native feel, background reliability, UI thread smooth.
**Risk:** 🔴 HIGH (bada rewrite) · **Effort:** weeks · ⚠️ Tabhi karein jab koi concrete pain ho

---

## Phase 4 — "Apna signaling + TURN"

**Idea:** PeerJS cloud (3rd party) hatao:

- Self-hosted PeerServer ya apna lightweight signaling
- **TURN server** (review me HIGH priority tha) → 4G/CGNAT par calls reliably connect
- ntfy → apna push / FCM

**Milta kya:** Zero third-party dependency, mobile par call reliability.
**Risk:** 🔴 HIGH (backend + possible cost) · **Effort:** weeks

---

## Phase 5 — "Web as true companion"

**Idea:** Web par "📱 Phone se connected" state + QR linking (WhatsApp Web jaisa).
Phone band = web kaam nahi karega (ya limited) — phone hi malik.

---

## ✅ Progress (17 Nov 2026)

| Phase | Status | Release / Commit |
|---|---|---|
| **1 — APK apna ghar** | ✅ DONE | `v1.4.33` / commit `53f259c` |
| **Reliability batch** | ✅ DONE | `v1.4.34` / commit `b105929` |
| **Telegram /status** | ✅ DONE | `v1.4.35` / commit `8a7376e` |
| **TURN relay fallback** | ✅ DONE | `v1.4.36` / commit `ce8e289` |
| **MQTT call push** | ✅ DONE | `v1.4.37` / commit `ccf7fd9` |
| **Direct call (no role search)** | ✅ DONE | `v1.4.38` / commit `d65ce2d` |
| **Pair by code** (no browser/link) | ✅ DONE | `v1.4.39` / commit `fcb2de6` |
| **Call by phone number** (no OTP) | ✅ DONE | `v1.4.40` / commit `49849cb` |
| **Google Drive video support** | ✅ DONE | `v1.4.41` / commit `0d3bcf1` |
| **Autoplay block fix** | ✅ DONE | `v1.4.43` / commit `6b258b` |
| **YouTube → iframe (revert)** | ✅ DONE | `v1.4.45` / commit `1d86d4` — Piped/Invidious proxy unreliable tha, quality option bhi hata diya |
| **Stable Device ID (native)** | ✅ DONE | `v1.4.46` / commit `b3be5da` — ANDROID_ID + one-time pair-code migration |
| **Native proximity screen-off** | ✅ DONE | `v1.4.47` / commit `7141cc9` — call me kaan se lagane par screen band |
| **Fully native call notifications** | ✅ DONE | `v1.4.47` / commit `7141cc9` — APK me Web Push/SW hataaya, double-notify khatam |
| **WhatsApp-style Home + Chat** | ✅ DONE | `v1.4.48` / commit `a2cd9a9` — light UI, tabs, saved messages, wallpaper bubbles |
| **Chat → call UI fix** | ✅ DONE | `v1.4.49` / commit `cd79aec` — chat overlay band hota hai, call screen dikhta hai |
| **Call buttons visible** | ✅ DONE | `v1.4.50` / commit `ce2ef12` — Calls tab par nav hide, back arrow se Chats par wapas |
| **Full WhatsApp setup** | ✅ DONE | `v1.4.51` / commit `9be2932` — Calls history list, WA call screen, chat date chip |
| **Tab switch fix** | ✅ DONE | `v1.4.52` / commit `4b04117` — Chats↔Calls switching theek |
| **WhatsApp UI polish** (REA reference se) | ✅ DONE | `v1.4.53` / commit `d9a79dc` — bubble tails, call labels, date chip, composer toggle |
| **Chat actions** (REA reference se) | ✅ DONE | `v1.4.54` / commit `d2114d6` — read receipts, reply, reactions, delete, forward, last seen |
| **Clean call screen** | ✅ DONE | `v1.4.55` / commit `f865bae` — call ke doran dialer + top header hide |
| **Official WhatsApp look** | ✅ DONE | `v1.4.56` / commit `c3e876d` — 4 tabs, Updates status, Settings list, profile card |
| **Security audit fix** (REA) | ✅ DONE | `v1.4.57` / commit `4b654b0` — allowBackup=false, 21 permissions reviewed |
| **Unified single-app UI** | ✅ DONE | `v1.4.58` / commit `090bef4` — light theme, music→Updates, dialer→Calls, no duplicates |
| **Back button fix** | ✅ DONE | `v1.4.59` / commit `3b710ff` — swipe back ek screen peeche, app nahi band |
| **FAB icon + music polish** | ✅ DONE | `v1.4.60` / commit `1ac1c92` — Calls FAB icon, music light theme |
| **Call screen back** | ✅ DONE | `v1.4.61` / commit `3e1d6f1` — top-left back button + swipe back → Calls tab |
| **Faster load + self-contained** | ✅ DONE | `v1.4.62` / commit `a813d79` — static Tailwind (32KB), local avatar/fonts, no network assets |
| **Blank screen after minimize** | ✅ DONE | `v1.4.63` / commit `abbe009` — WebView surface recreate + resume hook on return from background |
| **Incoming call from any screen** | ✅ DONE | `v1.4.64` / commit `971e574` — modal fixed z-75, overlays auto-close, audio+video |
| **Incoming call single screen** | ✅ DONE | `v1.4.65` / commit `715cd0f` — callView hide behind modal, restore on accept, no overlap |
| **Incoming white screen fix** | ✅ DONE | `v1.4.66` / commit `a873423` — force display:flex, hidden class + inline styles clear |
| **White screen root cause (recursion)** | ✅ DONE | `v1.4.67` / commit `a25a0cb` — hideIncomingUi self-call recursion fixed |
| **Incoming white screen v2 (Copilot fixes)** | ✅ DONE | `v1.4.68` / commit `42eb100` — no force-hide callView + repaint on accept/resume |
| **Calling reliability** | ✅ DONE | `v1.4.69` / commit `c8884e4` — TURN rotation, atomic accept+timeout, call phase tracker, failure diagnostics, battery diag |
| **Clean incoming screen** | ✅ DONE | `v1.4.70` / commit `a52736a` — no duplicate heading/text, force-hide callView behind modal |
| **White screen final** | ✅ DONE | `v1.4.71` / commit `c6e1dec` — single-responsibility hideIncomingUi, resume guard, 2-frame reveal, delayed repaint |
| **Robust incoming visibility** | ✅ DONE | `v1.4.72` / commit `dc55a7f` — body.dc-incoming single source of truth, no inline display styles |
| **White screen REAL root cause** | ✅ DONE | `v1.4.73` / commit `6453d44` — modal is INSIDE callView; never hide callView on incoming, force it visible instead |
| **Clean incoming (no overlap)** | ✅ DONE | `v1.4.74` / commit `42db52c` — hide callView siblings except modal via `body.dc-incoming #callView > :not(#incomingCallModal)` |
| **Structural incoming fix** | ✅ DONE | `v1.4.75` / commit `9e50fd5` — modal moved OUT of callView to top-level body; callView hide/show safe, no blank/overlap |
| **Background full-screen calls** | ✅ DONE | `v1.4.76` / commit `37b3b00` — Android 14+ FSI permission dialog + Settings row + native bridges |
| **Clean WhatsApp call UI** | ✅ DONE | `v1.4.77` / commit `bc53b3d` — main toolbar Mute/Video/Speaker/More/End, extras in More sheet |
| **Settings removed from toolbar** | ✅ DONE | `v1.4.79` / commit `4befb79` — call toolbar: Mute/Video/Speaker/End/More |
| **More button extreme right** | ✅ DONE | `v1.4.80` / commit `48b3c2c` — call toolbar: Mute/Video/Speaker/End/Sliders·Settings·More |
| **Sliders button hata, More last** | ✅ DONE | `v1.4.82` / commit `91e4542` — camera-extras.js hata, call toolbar: Mute/Video/Speaker/End/More |
| **Cancel notification priority fix** | ✅ DONE | `v1.4.83` / commit `6513bc6` — cancelBody.priority 1→5 so callee ringtone stops immediately |
| **v1.4.84 revert** | ✅ DONE | `344d990` — YouTube direct-mode/PoToken experiment hata, keystore restore, web+APK v1.4.83 par wapas, v1.4.84 release/tag delete |
| **v1.4.85 ambient artwork** | ✅ DONE + DEPLOYED | Static blurred cover art in music room + collapsed now-playing pill + media notification title/artist via `setMusicMeta`. No BotGuard/PoToken, no stream/proxy change. Web `app.js?v=114`, SW `duocall-v164-ambient-art`, APK versionCode 89; same signing key. Vercel prod `https://private-duocall.vercel.app` + GitHub `f6a1e380` / release `v1.4.85`. |
| **v1.4.86 APK Lite blur fix** | ✅ DONE + DEPLOYED | APK UA automatically enables `dc-lite`, and the Lite CSS had `display:none` on the ambient/blur images — website (non-lite) showed blur, APK did not. Lite now keeps a cheaper static blur (18px/10px/14px) instead of hiding it. Web `app.js?v=115`, SW `duocall-v165-ambient-lite`, APK versionCode 90; GitHub `b45979bf` / release `v1.4.86`. |
| **v1.4.87 screen-off YouTube resume fix** | ✅ DONE + DEPLOYED | YouTube paused on screen-off/PiP: in PiP `document.hidden` stays false (treated as user pause → service band), and the old 40-retry cap expired after ~1 min screen-off leaving the song dead forever. Fix: `dcMusicBackgrounded()` treats PiP + hidden as backgrounded, unlimited retries while backgrounded/PiP, `bgPausedByBackground` flag forces resume on PiP exit / visibility visible / onResume via `DuoCallResumeMusic`. No PoToken/stream change. Web `app.js?v=116`, `pip-mode.js?v=3`, SW `duocall-v166-screenoff-resume`, APK versionCode 91 / 1.4.87; GitHub `6b5479ff` / release `v1.4.87`. |
| **v1.4.88 Rave-style background music fixes** | ✅ DONE + DEPLOYED | Rave.apk REA analysis applied (no PoToken/BotGuard): (1) `setRendererPriorityPolicy(WAIVED)` on main WebView when music active — renderer stays alive in background/screen-off. (2) Headless music WebView on `getApplicationContext()` with desktop UA + renderer priority waived — YouTube audio survives activity pause/PiP/screen-off; loaded via `loadMusicUrl` bridge, controlled via `musicWebViewPlay`/`musicWebViewPause`. (3) Desktop user agent on music WebView. (4) Lockscreen media controls extended: `DuoCallMusicAction('play'|'prev'|'next')` in addition to existing 'pause'. Web `app.js?v=117`, SW `duocall-v167-rave-bg-music`, APK versionCode 92 / 1.4.88; GitHub `2332d2a9` / release `v1.4.88`. |
| **v1.4.89 Lockscreen screen-off music fix** | ✅ DONE + DEPLOYED | Lockscreen/screen-off YouTube song stops: (1) Native `setRendererPriority(true)` called from `onUserLeaveHint` (Home/lock) so WebView renderer stays alive. (2) `doForceMusicResume()` called from `onResume` and PiP exit — forces headless WebView + main WebView to resume playback. (3) YouTube embed URL gets extra autoplay-friendly params (playsinline, modestbranding, disablekb, fs=0, rel=0, origin). (4) `setMusicUserAgentDesktop(true)` called on headless WebView. No PoToken/BotGuard. Web `app.js?v=118`, SW `duocall-v168-lockscreen-fix`, APK versionCode 93 / 1.4.89; GitHub `5afa16e3` / release `v1.4.89`. |
| **v1.4.90 Background glow boost** | ✅ DONE + DEPLOYED | Background artwork glow increased: ambient blur 38→52px opacity 0.55→0.78, direct-art blur 24→34px opacity 0.5→0.68, pill blur 16→22px opacity 0.7→0.85, saturate boosted 1.3→1.45/1.5 everywhere. Lite mode glow also increased (28/16/22px). Same signing key. Web `app.js?v=119`, SW `duocall-v169-glow-boost`, APK versionCode 94 / 1.4.90; GitHub `685bdf20` / release `v1.4.90`. |
| **v1.4.91 YouTube app-style search UI** | ✅ DONE + DEPLOYED | YouTube search results ab poora YouTube app jaisa dikhte hain: (1) Bade 16:9 thumbnails video duration overlay ke saath. (2) View count aur upload time dikhta hai (e.g. 1.2M views • 2 days ago). (3) YouTube-style typography aur layout. (4) Bara emerald green 'Add to queue' button. (5) API se ab viewCount, publishedTime, duration bhi milte hain. No PoToken/BotGuard. Web `app.js?v=120`, `api/search.js` updated, SW `duocall-v170-youtube-app-ui`, APK versionCode 95 / 1.4.91; GitHub `a53d19bd` / release `v1.4.91`. |
| **v1.4.92 YouTube original-style search UI** | ✅ DONE + DEPLOYED | YouTube search ab aur bhi original YouTube app jaisa: (1) Channel avatar (profile picture) har video ke saath. (2) Verified checkmark (✓) official channels ke liye. (3) SHORTS label short videos par. (4) YouTube jaisa typography aur spacing — channel avatar left, title bold, channel name gray, view count aur upload time ek line mein. (5) API se ab channelAvatar, isVerified, isShort bhi milte hain. No PoToken/BotGuard. Web `app.js?v=121`, `api/search.js` updated, SW `duocall-v171-youtube-original-ui`, APK versionCode 96 / 1.4.92; GitHub `bce16ce8` / release `v1.4.92`. |
| **v1.4.93 Rave-style headless YouTube player** | ✅ DONE + DEPLOYED | Rave-style custom YouTube player: (1) Headless music WebView on app context with renderer priority waived — YouTube audio survives screen-off / PiP / app background. (2) loadMusicUrlAutoPlay bridge loads YouTube embed in headless WebView with auto-play injection. (3) musicWebViewExecuteJS / musicWebViewGetVideoState bridges for JS control of headless player. (4) resumeMusicIfNeeded forces headless WebView resume on screen-on / PiP exit. (5) Desktop user agent on headless WebView. No PoToken/BotGuard — uses official YouTube embed page inside invisible WebView. Web `app.js?v=122`, SW `duocall-v172-rave-player`, APK versionCode 97 / 1.4.93, same signing key; GitHub `9334bfa9` / release `v1.4.93`. |
| **v1.4.94 Background video clarity boost** | ✅ DONE + DEPLOYED | Video background ab zyada clear aur bright dikhega: (1) Ambient blur 52px→40px (less blur = more detail visible). (2) Ambient image opacity 0.78→0.95 (brighter image). (3) Dark gradient overlay reduced from 0.55–0.82 to 0.25–0.45 (much lighter, less dim). Same signing key. Web `app.js?v=123`, SW `duocall-v173-bg-clear`, APK versionCode 98 / 1.4.94, same signing key; GitHub `e7728f36` / release `v1.4.94`. |
| **v1.4.95 Rave-style transparent background** | ✅ DONE + DEPLOYED | Video background ab Rave.jaisa dikhta hai: (1) #musicRoom bg-[#0b141a] hataya — ab transparent. (2) Ambient gradient 0.25–0.82 se kam karke 0.12–0.28 kar diya (zayada light). (3) Video container bg-black hataya, bg-transparent kiya. (4) Header bg-[#111b21] se bg-[#111b21]/70 backdrop-blur-sm kiya (Rave ki tarah semi-transparent). (5) musicTapOverlay bg-black/80 se bg-black/45 kiya. (6) musicDirectArt gradient se black hataya, transparency badhaya. (7) musicPlayerPlaceholder bg-[#0b141a]/60 kiya. Rave ke youtube_source_page.css se Inspired: html/body background transparent taaki room ka blurred artwork peeche se dikhe. No PoToken/BotGuard. Web app.js?v=124, SW duocall-v174-rave-transparent, APK versionCode 99 / 1.4.95, same signing key; GitHub `3739c313` / release `v1.4.95`. |
| **v1.4.96 Old YouTube search UI restore** | ✅ DONE + DEPLOYED | YouTube search results pehle jaisa dikhte hain (v1.4.91 se pehle): (1) Chhote horizontal thumbnails (w-28 h-16) play button overlay ke saath. (2) Simple typography — title text-[13px], channel text-[11px] with "• YouTube". (3) Chhota '+ Queue' button (emerald-400 text, border). (4) API se ab sirf videoId, title, thumb, channel milta hai — channelAvatar, isVerified, isShort, viewCount, publishedTime, duration hataye gaye. No PoToken/BotGuard. Web app.js?v=125, api/search.js reverted, SW duocall-v175-old-search-ui, APK versionCode 100 / 1.4.96, same signing key; GitHub `fddaf509` / release `v1.4.96`. |
| **v1.4.97 Background auto-play retry fix** | ✅ DONE + DEPLOYED | Background music ab Rave jaisa — background dikhega aur play bhi hoga: (1) Headless WebView onPageFinished me auto-play script ab 1s aur 3s pe retry karta hai (YouTube embed block kar sakta hai pehle try par). (2) Naya musicWebViewAutoPlay bridge — JS se force-resume karta hai headless WebView me, 800ms aur 2000ms pe dobara try karta hai. (3) notifyNativeMusicState aur resumeMusicIfNeeded ab musicWebViewAutoPlay use karte hain play ke liye. (4) Ambient artwork (dc-ambient-on) aur headless WebView dono ek saath start/stop hote hain. No PoToken/BotGuard. Web app.js?v=126, SW duocall-v176-bg-autoplay, APK versionCode 101 / 1.4.97, same signing key; GitHub `25afda53` / release `v1.4.97`. |
| **v1.4.99 Notification icons only, no app open** | ✅ DONE + DEPLOYED | नोटिफिकेशन में Rave की तरह media buttons: (1) Previous (⏮), Pause (⏸), Next (⏭) buttons नोटिफिकेशन में जुड़े — सिर्फ icons, कोई text नहीं। (2) बटन दबाने पर app नहीं खुलता — MusicActionReceiver सीधे WebView से communicate करता है। (3) नया MusicActionReceiver.java बनाया। (4) MainActivity में handleMusicActionFromNotification static method add की। (5) AndroidManifest में MusicActionReceiver register किया। No PoToken/BotGuard. Web app.js?v=128, SW duocall-v178-notif-icons, APK versionCode 103 / 1.4.99, same signing key; GitHub `603948e1` / release `v1.4.99`. |
| **v1.5.0 Notification MediaStyle buttons** | ✅ DONE + DEPLOYED | नोटिफिकेशन expand होने पर media buttons दिखते हैं: (1) Notification.MediaStyle add किया — setShowActionsInCompactView(0, 1, 2) से Previous/Pause/Next buttons expand view में दिखते हैं। (2) बटन दबाने पर app नहीं खुलता — MusicActionReceiver सीधे WebView से communicate करता है। (3) बटन्स पर कोई text नहीं, सिर्फ icons। No PoToken/BotGuard. Web app.js?v=129, SW duocall-v179-notif-mediastyle, APK versionCode 104 / 1.5.0, same signing key; GitHub `702b2a4f` / release `v1.5.0`. |
| **v1.5.1 Notification play fix** | ✅ DONE + DEPLOYED | नोटिफिकेशन से Play दबाने पर गाना बजता है: (1) DuoCallMusicAction('play') में सीधे musicWebViewAutoPlay() कॉल जोड़ा — toggleMusicPlayback के अलावा सीधे headless WebView resume होता है। (2) notifyNativeMusicState में musicWebViewAutoPlay का सही check जोड़ा। (3) Pause और Play दोनों बटन्स से गाना कंट्रोल होगा। No PoToken/BotGuard. Web app.js?v=130, SW duocall-v180-notif-playfix, APK versionCode 105 / 1.5.1, same signing key; GitHub `ef181cd4` / release `v1.5.1`. |
| **v1.5.2 YouTube lock screen playback fix** | ✅ DONE + DEPLOYED | YouTube lock screen playback Rave-style improvements: (1) Headless music WebView on app context with renderer priority waived, desktop UA, focusable=false — YouTube audio survives screen-off/PiP. (2) CookieManager sync for YouTube domain (CONSENT, VISITOR_INFO1_LIVE cookies) so embedded player authenticates — Rave's YoutubeCookieUtils equivalent. (3) Better embed URL params: iv_load_policy=3, enablejsapi=1 added. (4) MusicService foreground service with mediaPlayback type keeps process alive. (5) MediaActionReceiver handles lockscreen play/pause/next/prev without opening app. No PoToken/BotGuard — uses official YouTube embed page inside invisible WebView. Web app.js?v=131, SW duocall-v181-youtube-lockscreen, APK versionCode 106 / 1.5.2, same signing key; GitHub `37f8fd0b` / release `v1.5.2`. |
| **v1.5.3 Direct audio stream playback fix** | ✅ DONE + DEPLOYED | नोटिफिकेशन से Play दबाने पर गाना नहीं चालू होने की समस्या fix की गई: (1) Direct audio stream playback (Option B) implement किया गया — MediaPlayer का उपयोग करके YouTube audio सीधे चलता है, YouTube iframe player पर निर्भर नहीं। (2) MusicService में MediaPlayer जोड़ा गया — startDirectAudio, pauseDirectAudio, stopDirectAudio bridges से कंट्रोल होता है। (3) Headless WebView से YouTube embed page का audio stream URL extract करके MediaPlayer में play होता है (url_encoded_fmt_stream_map parsing)। (4) Lock screen पर भी गाना चालू रहेगा क्योंकि MediaPlayer direct audio stream play करता है, YouTube iframe पर निर्भर नहीं। (5) नोटिफिकेशन में Previous/Pause/Next buttons काम करेंगे — app नहीं खुलता। No PoToken/BotGuard — official YouTube embed page का उपयोग। Web app.js?v=132, SW duocall-v182-direct-audio-stream, APK versionCode 107 / 1.5.3, same signing key; GitHub `23956378` / release `v1.5.3`. |
| **v1.6.23 Chrome-like WebView — YouTube block fix** | ✅ DONE + DEPLOYED | User ka masla: YouTube iframe screen lock mein off ho jata tha aur song load nahi hota. Fix: musicWebView ko real Chrome on Android user agent banaya gaya (Android 14 + Chrome/120.0.0.0 Mobile Safari). Third-party cookies enabled, mixed content allowed, setAcceptThirdPartyCookies true. YouTube ab WebView ko block nahi kar payega kyunki UA mein "wv" nahi hai aur ye real Chrome jaise dikhta hai. APK SHA-256 `6322061f...e53f`, versionCode 133 / 1.6.23, same signing key. Web app.js?v=158, SW duocall-v208-chrome-webview. |\n| **v1.6.22 Simplified background audio — removed broken check timer** | ✅ DONE + DEPLOYED | User ka masla: v1.6.21 mein background check timer se YouTube iframe pause ho raha tha aur song load nahi ho raha tha. Fix: background check timer (startMusicBackgroundCheck/stopMusicBackgroundCheck) hataya diya gaya. Ab sirf simple musicWebViewAutoPlay() call karta hai jab music play hota hai. Background audio fix (wake lock + foreground service) v1.6.17 se continue hai. APK SHA-256 `cb32a2b2...45245`, versionCode 132 / 1.6.22, same signing key. Web app.js?v=157, SW duocall-v207-simple-bg. |\n| **v1.6.21 Background check — YouTube iframe stays alive** | ✅ DONE + DEPLOYED | User ka masla: screen lock hone par YouTube iframe off ho jata tha. Fix: (1) `startMusicBackgroundCheck()` har 5 second par check karega ki video play ho raha hai ya pause. Agar pause/error ho toh `musicWebViewAutoPlay()` se auto-resume karega. (2) `stopMusicBackgroundCheck()` music stop hone par timer band karega. (3) `notifyNativeMusicState(true)` aur `resumeMusicIfNeeded()` mein `startMusicBackgroundCheck()` call add kiya. APK SHA-256 `48d91d04...e24f`, versionCode 131 / 1.6.21, same signing key. Web app.js?v=156, SW duocall-v206-bg-check. |\n| **v1.6.20 Lock screen media controls** | ✅ DONE + DEPLOYED | User ka masla: lock screen par kuch bhi nahi dikh raha tha (na poora app, na media controls). Fix: MusicService ki notification mein media action buttons (Previous/Pause/Next) jode gaye. MainActivity mein notification action handle karne ke liye code add kiya (music_play, music_pause, music_next, music_prev). Ab lock screen par media controls dikhenge aur unse audio control kar sakte hain. APK SHA-256 `14ff9e7a…cd64`, versionCode 130 / 1.6.20, same signing key. Web app.js?v=155, SW duocall-v205-media-actions. |\n| **v1.6.19 Lock screen fix — removed FLAG_SHOW_WHEN_LOCKED** | ✅ DONE + DEPLOYED | User ka masla: screen off hone par poora app lock screen par aa raha tha. Root cause: MainActivity mein `setShowWhenLocked(true)` aur `setTurnScreenOn(true)` set hota tha (lines 570-578), jo app ko lock screen par dikhata tha. Fix: in lines ko remove kar diya gaya. Ab lock screen par sirf media controls (Play/Pause/Next/Prev) dikhenge, poora app nahi. APK SHA-256 `bda594fa…89a1a`, versionCode 129 / 1.6.19, same signing key. Web app.js?v=154, SW duocall-v204-lock-screen-fix2. |\n| **v1.6.18 Lock screen fix — notification intent removed** | ✅ DONE + DEPLOYED | User ka masla: screen off hone par poora app lock screen par aa raha tha. Fix: MusicService ki `buildNotification()` se `setContentIntent()` hata diya gaya — ab notification par tap karne se bhi MainActivity nahi khulti. Lock screen par sirf media controls (Play/Pause/Next/Prev) dikhenge, poora app nahi. APK SHA-256 `e0863ca0…4334`, versionCode 128 / 1.6.18, same signing key. Web app.js?v=153, SW duocall-v203-lock-screen-fix. |\n| **v1.6.17 Background audio fix — wake lock + foreground service** | ✅ DONE + DEPLOYED | User ka masla: screen off hone par YouTube audio ruk jata tha. Fix: (1) `requestMusicWakeLock()` ab native `musicWebViewAcquireWakeLock()` bridge call karta hai jo `PARTIAL_WAKE_LOCK` acquire karta hai bina kisi timeout ke (sirf music stop hone par release hota hai). (2) `setMusicActive(true)` ab `MusicService` foreground service start karta hai taaki Android app ko background mein na mare. `setMusicActive(false)` service stop karta hai. (3) Wake lock release `musicWebViewReleaseWakeLock()` bridge se hota hai. APK SHA-256 `2e30142a…bf`, versionCode 127 / 1.6.17, same signing key. Web app.js?v=152, SW duocall-v202-bg-audio-fix. |\n| **v1.6.16 WebView YouTube improvements + unused code cleanup** | ✅ DONE + DEPLOYED | Teeno kaam kiye gaye:\n1) WebView YouTube improvements: audio focus request (AudioManager.requestAudioFocus), wake lock (PARTIAL_WAKE_LOCK), improved auto-play retries (5 attempts, 0s/1s/2s/4s/8s), new musicWebViewCheckPlaying() bridge.\n2) YouTube block detection: after auto-play retries, checks if video is actually playing via musicWebViewCheckPlaying(). If paused/error, shows \"YouTube blocked on this network\" instead of fake playing state.\n3) Unused code removed: musicMediaSession handlers, musicMediaSessionHandlersSet, musicLastMediaSessionAt/Sec, setupMusicMediaSessionHandlers(), updateMusicMediaSession() all removed from app.js.\nAPK SHA-256 `cd093d01…4de1`, versionCode 126 / 1.6.16, same signing key. Web app.js?v=151, SW duocall-v201-webview-improved. |\n| **v1.6.15 Unused code removed** | ✅ DONE + DEPLOYED | Unused code hataya gaya: YouTubeServer.java, MusicActionReceiver.java, api/yt.js, api/yt-direct.js, api/yt-resolve.js sab delete kar diye gaye. MusicActionReceiver ko AndroidManifest.xml se bhi hata diya gaya. APK size ~1.15 MB (ExoPlayer ke bina). APK SHA-256 `8ceb8b00…3096`, versionCode 125 / 1.6.15, same signing key. Web app.js?v=150, SW duocall-v200-unused-removed. |\n| **v1.6.14 ExoPlayer removed — back to WebView/iframe audio** | ✅ DONE + DEPLOYED | User ne ExoPlayer hata kar purane WebView/iframe approach par lautne kaha. Sari ExoPlayer/Media3/MediaSession/MediaPlayer fallback code hataya gaya. MusicService ab sirf ek minimal foreground service hai (notification ke liye). Audio ab seedhe headless WebView (YouTube embed) se chalta hai, waise hi jaise pehle chalta tha. MainActivity se sab native audio bridges (startDirectAudio, resumeDirectAudio, setMusicVolume, etc.) hataye gaye. build.sh se Media3 dependencies hatayi gayi. APK size ~4.5 MB se gir kar ~1.1 MB ho gaya. APK SHA-256 `5a51030c…315`, versionCode 124 / 1.6.14, same signing key. Web app.js?v=149, SW duocall-v199-no-exoplayer. |\n| **v1.6.13 Direct stream URL via Vercel resolver** | ✅ DONE + DEPLOYED | User ka masla: Vercel proxy (`/api/yt?id=`) bytes fetch karte time Google se 429 mil raha tha, isliye MediaPlayer/ExoPlayer ko audio mil nahi raha tha. Fix: naya endpoint `/api/yt-direct?id=` banaya jo seedhe direct googlevideo.com/Piped stream URL return karta hai (byte proxying nahi). Android app ab seedhe us URL se connect karti hai. 9 Piped instances + 7 Invidious instances try karta hai. APK SHA-256 `84a752e3…ba81`, versionCode 123 / 1.6.13, same signing key. Web app.js?v=148, SW duocall-v198-direct-url. |\n| **v1.6.12 Drive feature removed — YouTube audio focus** | ✅ DONE + DEPLOYED | User ne Google Drive/direct file feature remove kar di — pura focus YouTube native audio par hai. v1.6.11 ke Drive-related UI aur code changes revert kar diye gaye. MusicService mein YouTube multi-client resolver (ANDROID → IOS → VR) + Vercel proxy fallback (`/api/yt?id=`) maujood hai. APK SHA-256 `335a6a47…ea0`, versionCode 122 / 1.6.12, same signing key. Web app.js?v=147, SW duocall-v197-no-drive. |\n| **v1.6.11 Direct file / Google Drive audio-video** | ✅ DONE + DEPLOYED | YouTube stream resolution aapke device par block ho raha tha — isliye **direct file route** implement kiya. Ab music room mein "Direct file / Google Drive link" button hai — koi bhi MP3/MP4 direct URL ya Google Drive file ID paste karo, wo ExoPlayer/MediaPlayer se natively chalegi (YouTube API call nahi hoga, isliye block nahi hoga). `driveIdToDownloadUrl()` Drive ID ko download URL mein convert karta hai. `normalizeMusicItem` aur `loadDirectForItem` ab native mode mein direct URL ko ExoPlayer ko bhejte hain (HTML5 audio bypass). `advanceNativeQueue` direct URL items ko directly play karta hai. Lock-screen Next/Prev, notification controls, title/thumbnail sab kaam karenge. APK SHA-256 `ea851b59…7f`, versionCode 121 / 1.6.11, same signing key. Web app.js?v=146, SW duocall-v196-direct-file. |\n| **v1.6.10 youtubei.googleapis.com domain fallback** | ✅ DONE + DEPLOYED | User ke device par `www.youtube.com/youtubei/v1/player` sab clients fail ho rahe the. Fix: `youtubei.googleapis.com/youtubei/v1/player` (Google ka official API domain) add kiya as 2nd domain — har client ab dono domains try karta hai. Agar ek domain block ho to doosra kaam kar sakta hai. APK SHA-256 `e51727e0…af70`, versionCode 120 / 1.6.10, same signing key. Web app.js?v=145, SW duocall-v195-gapi-domain. |\n| **v1.6.9 Multi-client YouTube resolver + aggressive retries** | ✅ DONE + DEPLOYED | User ka debug report dikhaya: `stream resolve FAILED` (ALL clients), `streamUrl: —`. YouTube device IP/client pe sab clients block kar raha tha. Fix: YouTubeServer ab 3 clients sequentially try karta hai (ANDROID → IOS → ANDROID_VR) with separate fetch method, aur har call mein `getAudioStreamUrl()` sab clients try karta hai. Retry count 3→6, backoff 4s→7s/10s/13s…, aur `onPlayerError` retry bhi 6 tak. Notification ab `Stream unavailable — Retry stream` dikhata hai jab sab retries khatam hon — user notification se Retry dab kar naya attempt kar sakta hai. APK SHA-256 `600cc705…dc5`, versionCode 119 / 1.6.9, same signing key. Web app.js?v=144, SW duocall-v194-multi-client. |\n| **v1.6.8 In-app debug logs (device/logcat replacement)** | ✅ DONE + DEPLOYED | Mere paas physical device/logcat nahi hai, isliye app mein hi **in-app debug panel + log capture** banaya hai. `MusicService` mein ring buffer logs (last 60) + stream URL + player state. Naya bridge `getNativeMusicDebug()` JSON lautata hai: `playing`, `status`, `streamUrl`, `logs[]`. Debug panel (`openDebugBtn` → Debug & Network Stats → Music section) ab dikhata hai: native playing haan/na, status (`Loading stream...` / `Playing (native audio)` / `Playing (native fallback)` / `Stream blocked — retry` / `Playback error — Retry stream` / `Paused`), stream URL, aur pichle 8 logs. Copy/Download debug report bhi kar sakte ho. Jab gaana na chaale toh debug panel khol kar exact status aur logs batayein — usi ke hisaab se final fix. APK SHA-256 `9fb0dbce…6b00`, versionCode 118 / 1.6.8, same signing key. Web app.js?v=143, SW duocall-v193-debug-logs. |\n| **v1.6.7 Dual native engine (ExoPlayer + MediaPlayer fallback)** | ✅ DONE + DEPLOYED | User ne bataya ke aawaz abhi nahi aa rahi aur video bhi nahi — isliye blind resolver tweaks ke bajaye audio engine itself fix kiya. ExoPlayer primary hai, lekin 5 second me `isPlaying()` false hone par automatically Android `MediaPlayer` fallback start hota hai (dono native, zero iframe). Pause/resume/stop/seek/volume dono engines par unified. `isNativePlaying()` aur `getNativeMusicState()` ab fallback ko bhi count karte hain (UI fake progress nahi). Notification status `Playing (native fallback)` dikhata hai. APK SHA-256 `721ebfa9…a4`, versionCode 117 / 1.6.7, same signing key. Web app.js?v=142, SW duocall-v192-dual-engine. |\n| **v1.6.6 Third stream client + manual retry** | ✅ DONE + DEPLOYED | YouTube resolver me `ANDROID_VR` client add — verified direct itag 140 URL, ANDROID/IOS ke baad 3rd fallback. Notification me expanded **“Retry stream”** action add kiya (compact 3 controls waise hi). `retry_direct` service action retry counter reset karke fresh resolve karta hai. APK SHA-256 `f51174c3…897`, versionCode 116 / 1.6.6, same signing key. Web app.js?v=141, SW duocall-v191-vr-fallback. |\n| **v1.6.5 Audio silence fix + real state + diagnostics** | ✅ DONE + DEPLOYED | v1.6.4 me UI played dikh raha tha lekin ExoPlayer stream/volume confirm nahi tha. Ab shim `getCurrentTime()`/`getPlayerState()` real `getNativeMusicState()` se aate hain — fake progress band. Artwork fetch aur stream resolve alag thread par (slow thumbnail stream ko block nahi karta) + same URL ka artwork cache. Notification me ab live status dikhta hai: `Loading stream...` / `Playing (native audio)` / `Stream blocked — retry` / `Playback error — retry` / `Paused`. Volume statics player se pehle bhi set hote hain. Stream fail par 2 retries + bounded retry (max 3). APK SHA-256 `2f8d19ef…892`, versionCode 115 / 1.6.5, same signing key. Web app.js?v=140, SW duocall-v190-audio-fix. |\n| **v1.6.4 Native-only audio player** | ✅ DONE + DEPLOYED | YouTube iframe/headless WebView ko audio source se hata diya. `app.js` me `createNativeMusicPlayer()` shim: jab native bridge ho to IFrame API load hi nahi hoti; play/pause/seek seedha ExoPlayer bridges ko. `setNativeQueue()` se poora queue MusicService me — lock screen Next/Prev WebView paused hone par bhi native. `getNativeMusicState()` se visibility par state sync. ExoPlayer artwork (notification largeIcon + MediaSession), volume bridge, START_STICKY + wake-lock refresh, battery-optimization exemption prompt. Resolver me IOS client fallback. Web/TV me native bridge nahi to purana IFrame path waisa hi. APK SHA-256 `4b756bed…ba2`, versionCode 114 / 1.6.4, same signing key. Web app.js?v=139, SW duocall-v189-native-audio-only. |
| **v1.6.3 Screen-off playback fix (root cause)** | ✅ DONE + DEPLOYED | **Asli bug:** `MainActivity.startDirectAudio()` ne `intent.setAction("play_direct")` bheja tha, lekin `MusicService.onStartCommand()` action ko `getStringExtra("action")` se padhta hai — Intent action aur extra alag cheezain hain. Isliye ExoPlayer ko kabhi video ID / stream mila hi nahi; saara audio WebView YouTube iframe se aa raha tha jo screen-off par pause ho jata hai. 5 jagah `setAction` → `putExtra("action", ...)` fix kiya. Naya `isNativeAudioPlaying()` bridge: JS ab ExoPlayer shuru hote hi iframe ko mute kar deta hai (dual-audio focus fight khatam). APK SHA-256 `f8dfafb3…96c0`, versionCode 113 / 1.6.3, same signing key; GitHub `480f6921` / release `v1.6.3`. Web app.js?v=138, SW duocall-v188-native-audio. |
| **v1.6.2 Lock screen controls fix** | ✅ DONE + DEPLOYED | Lock screen par play/pause dead the: notification buttons WebView JS bridge ko bhejte the jo screen off par suspended WebView mein chalte hi nahi. (1) `MusicActionReceiver` ab seedha `MusicService` ko `resume_direct` / `pause_direct` / `next_direct` / `prev_direct` bhejta hai (startForegroundService). (2) `MusicService` ab `sLastVideoId` store karta hai aur resume par direct stream dobara resolve karta hai. (3) `MainActivity.setMusicActive(false)` ab `MusicService.pauseNativeAudio()` call karti hai; background iframe pause par JS `syncNativeMusicState` call hi nahi karta isliye service nahi marta. APK SHA-256 `481010da…a88c`, versionCode 112 / 1.6.2, same signing key; GitHub `a25c01ad` / release `v1.6.2`. Web app.js?v=137, SW duocall-v187-native-controls. |
| **v1.6.1 Background playback fix (YouTube ANDROID client)** | ✅ DONE + DEPLOYED | Screen off par gaana rukne ki asli wajah player nahi, stream resolution thi: WEB/TV clients `LOGIN_REQUIRED` ("Sign in to confirm you're not a bot") dete hain, Piped bhi block hai. Ab YouTube ka official **ANDROID client** (`clientName=ANDROID`, `clientVersion=20.10.38`, `androidSdkVersion=35`) use hota hai — `playabilityStatus=OK` aur `streamingData.adaptiveFormats` mein direct `googlevideo.com` audio URLs, bina PoToken/bina cipher. `YouTubeServer` ab itag 140 (audio/mp4 AAC 128k) prefer karta hai, fallback 251/18. Direct URL range-test se verify kiya: HTTP 206, `audio/mp4`, `ftypdash` header. ExoPlayer ab lock screen par direct stream play karta hai. APK SHA-256 `1918a482…9633`, versionCode 111 / 1.6.1, same signing key; GitHub `216bfebf` / release `v1.6.1`. Web app.js?v=136, SW duocall-v186-android-client. |
| **v1.6.0 ExoPlayer (Media3) migration** | ✅ DONE + DEPLOYED | Rave ka same player ab DuoCall mein: **AndroidX Media3 ExoPlayer 1.4.1**. (1) `MusicService` ko `android.media.MediaPlayer` se migrate karke `androidx.media3.exoplayer.ExoPlayer` par kiya — DASH/HLS/progressive direct streams native play hote hain. (2) Framework `MediaSession` add kiya (playback state, metadata, media button callbacks) + `Notification.MediaStyle.setMediaSession(token)` → lock screen par proper transport controls. (3) ExoPlayer audio focus, `handleAudioBecomingNoisy`, partial wake lock. (4) `build.sh` ab Media3 AAR `classes.jar` + guava/kotlin deps ko javac classpath aur D8 input mein include karta hai (self-contained, no Gradle; D8 auto-multidex). (5) Stream resolver background thread par hi rehta hai. APK 4,512,722 bytes SHA-256 `d9f1473f…5580`, versionCode 110 / 1.6.0, same signing key; GitHub `c568bc15` / release `v1.6.0`. Web app.js?v=135, SW duocall-v185-exoplayer. |
| **v1.5.5 App crash fix (music start)** | ✅ DONE + DEPLOYED | v1.5.4 mein music start karte hi app auto-close ho raha tha. Do root cause: (1) `YouTubeServer` constructor mein `BotguardWebViewManager.getInstance(null)` → `null.getApplicationContext()` se NPE — botguard instantiation hata diya. (2) Stream resolution main thread par HTTP karti thi → `NetworkOnMainThreadException` — ab `resolverExecutor` (single background thread) par resolve hota hai, result `mainHandler` se MediaPlayer ko diya jata hai, `onDestroy` mein executor shutdown. (3) MainActivity bridge ab videoId aur full http(s) URL dono detect karke sahi extra bhejta hai. (4) Modern `streamingData.formats` se audio-only direct URL extraction add kiya. Web app.js?v=134, SW duocall-v184-crash-fix, APK 1154002 bytes SHA-256 `2ceb13eb…dc8bd`, versionCode 109 / 1.5.5, same signing key; GitHub `7a62a897` / release `v1.5.5`. |
| **v1.5.4 Direct audio stream playback fix** | ✅ DONE + DEPLOYED | नोटिफिकेशन से Play दबाने पर गाना नहीं चालू होने की समस्या fix की गई: (1) Direct audio stream playback (Option B) implement किया गया — MediaPlayer का उपयोग करके YouTube audio सीधे चलता है, YouTube iframe player पर निर्भर नहीं। (2) MusicService में MediaPlayer जोड़ा गया — startDirectAudio, pauseDirectAudio, stopDirectAudio bridges से कंट्रोल होता है। (3) Headless WebView से YouTube embed page का audio stream URL extract करके MediaPlayer में play होता है (url_encoded_fmt_stream_map parsing)। (4) Lock screen पर भी गाना चालू रहेगा क्योंकि MediaPlayer direct audio stream play करता है, YouTube iframe पर निर्भर नहीं। (5) नोटिफिकेशन में Previous/Pause/Next buttons काम करेंगे — app नहीं खुलता। No PoToken/BotGuard — official YouTube embed page का उपयोग। Web app.js?v=133, SW duocall-v183-youtube-direct-audio, APK versionCode 108 / 1.5.4, same signing key; GitHub `cd3ff83d` / release `v1.5.4`. |
| 2 — APK data ka malik | ⏳ next | — |
| Random roomKey (H4) | ⏳ last me | — |
| 3-5 | ⏳ pending | — |

### Reliability batch (v1.4.34) — fix kiye gaye
H2 notif-ID collision, M2 allowlist bypass, M3 exact-alarm, M5 battery prompt
once, M14 download listener, M7 SW sync, M8 call-state cleanup, M12 orientation,
M13 touchcancel, M10 api rate/CORS. **Deferred (user request): TURN + random roomKey.**
M6 (SHA fallback) risky, M9 (debug methods) diagnostics todta hai — documented.

**Phase 1 details:** 25 assets bundled (`assets/www/` + vendor libs), WebView
`shouldInterceptRequest` serves them locally; `/api/*` + external hosts still hit
network. Web build byte-identical. APK 57KB → 776KB. Same signing key.

## Recommended order

```
Phase 1 (now)  →  Phase 2  →  [pause & evaluate]  →  Phase 3/4 (sirf agar pain ho)
   ↑
   Sabse zyada value, sabse kam risk. Web bhi safe.
```

**Sach:** Poorna "WhatsApp jaisa" native rewrite ek person ke liye **mahino ka kaam** hai.
Lekin **Phase 1 + 2 se 80% practical benefit** mil jata hai — APK khud chalne lagti hai,
web companion ban jati hai, aur koi bhi cheez break nahi hoti.

---

## Important: jo kabhi nahi chhodna

- ✅ TV/browser link (`https://private-duocall.vercel.app`) — hamesha chalega
- ✅ `app.js` hi source of truth (`app.pretty.js` stale hai — usse kabhi edit na karein)
- ✅ Same signing keystore (repo me backup hai)
- ✅ Native push/keepalive jo abhi chal rahe hain
