# Private DuoCall

WhatsApp-style, direct P2P voice and video calling web app (PWA). No backend and no
account needed — calls are negotiated peer-to-peer in the browser via WebRTC
(PeerJS signalling).

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Full UI: call screen, incoming-call sheet, chat, camera test, settings |
| `app.js` | App logic (minified build): WebRTC/PeerJS, media handling, effects, chat |
| `app.pretty.js` | Readable version of `app.js` for debugging |
| `sw.js` | Service worker — offline caching of core assets |
| `manifest.webmanifest` | PWA manifest (installable, standalone) |
| `icon-*.png` | App icons (192, 512, maskable) |

## Features

- Direct P2P 1:1 voice and video calls (WebRTC, no server relays for media)
- Mobile-first WhatsApp-style UI, installable PWA with offline shell
- Call controls: mute, camera on/off, front/rear flip, torch, speaker, snapshots
- Camera test modal with device / quality / source selection
- Live stats: bitrate graph (audio / video / data), call quality, timer
- In-call chat, emoji, snapshot sharing
- Audio/video effects and bitrate tuning

## Run locally

Any static file server works; service workers need `http://localhost` or HTTPS.

```bash
python3 -m http.server 8080
# open http://localhost:8080
```

## Deploy

Static hosting is enough (GitHub Pages, Netlify, Cloudflare Pages, any web server).
Serve over HTTPS — camera/microphone access requires a secure context.

## Notes

- Signalling uses the public PeerJS cloud broker by default. For anything beyond
  personal use, run your own PeerJS server and TURN service.
- The default room key in `app.js` (`secret-call-room-99`) is a placeholder —
  change it before real use.
