// Server-side YouTube audio stream resolver for DuoCall.
// Returns a direct googlevideo.com audio URL that the Android app can play
// with a native MediaPlayer, bypassing the YouTube iframe/WebView entirely.
//
// GET /api/yt-direct?id=VIDEO_ID
// Response: { ok: true, url, itag, mime, bitrate, via, expiresInSeconds }
//
// Strategy: youtubei/v1/player with several public clients (no auth, no cookies),
// then Piped instances as a last resort. Audio-only formats are preferred.

const API_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
const PLAYER_URL = `https://www.youtube.com/youtubei/v1/player?key=${API_KEY}&prettyPrint=false`;

const CACHE_TTL_MS = 45 * 60 * 1000; // stream URLs live ~6h; refresh well before that
const CACHE_MAX = 200;
const cache = new Map();

const CLIENTS = [
  {
    name: "ANDROID",
    version: "20.10.38",
    clientName: 3,
    androidSdkVersion: 35,
    ua: "com.google.android.youtube/20.10.38 (Linux; U; Android 13) gzip",
  },
  {
    name: "ANDROID",
    version: "19.44.38",
    clientName: 3,
    androidSdkVersion: 30,
    ua: "com.google.android.youtube/19.44.38 (Linux; U; Android 11) gzip",
  },
  {
    name: "IOS",
    version: "20.10.4",
    clientName: 5,
    extra: {
      deviceMake: "Apple",
      deviceModel: "iPhone16,2",
      osName: "iPhone",
      osVersion: "18.3.1.22D72",
    },
    ua: "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_1 like Mac OS X;)",
  },
];

const PIPED_INSTANCES = [
  "https://pipedapi.ducks.party",
  "https://pipedapi.kavin.rocks",
  "https://pipedapi.reallyaweso.me",
];

const ALLOWED_ORIGINS = new Set([
  "https://private-duocall.vercel.app",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
]);

function setCors(req, res) {
  const origin = (req.headers && req.headers.origin) || "";
  if (ALLOWED_ORIGINS.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Cache-Control", "no-store");
}

function getCached(id) {
  const entry = cache.get(id);
  if (!entry) return null;
  if (Date.now() - entry.ts > CACHE_TTL_MS) {
    cache.delete(id);
    return null;
  }
  return entry.data;
}

function putCache(id, data) {
  if (cache.size >= CACHE_MAX) {
    cache.delete(cache.keys().next().value);
  }
  cache.set(id, { ts: Date.now(), data });
}

// Pick the best audio-only format. Prefer AAC (universal Android support),
// then Opus (better quality), then whatever else is available.
function pickAudioFormat(formats) {
  const audio = (formats || []).filter(
    (f) => f && f.url && /^audio\//.test(f.mimeType || "")
  );
  if (!audio.length) return null;
  const byItag = (itag) => audio.find((f) => f.itag === itag);
  let chosen =
    byItag(140) || // audio/mp4 AAC ~128kbps — works everywhere
    byItag(251) || // audio/webm Opus ~160kbps
    null;
  if (!chosen) {
    chosen = audio.slice().sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
  }
  return chosen;
}

async function fetchJson(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || 8000);
  try {
    const r = await fetch(url, { ...options, signal: controller.signal });
    return { status: r.status, data: await r.json() };
  } finally {
    clearTimeout(timer);
  }
}

async function viaYoutubei(id, diagnostics) {
  for (const client of CLIENTS) {
    try {
      const contextClient = {
        clientName: client.name,
        clientVersion: client.version,
        hl: "en",
        gl: "US",
        ...(client.androidSdkVersion
          ? { androidSdkVersion: client.androidSdkVersion }
          : {}),
        ...(client.extra || {}),
      };
      const body = {
        context: { client: contextClient },
        videoId: id,
        contentCheckOk: true,
        racyCheckOk: true,
      };
      const headers = {
        "Content-Type": "application/json",
        "User-Agent": client.ua,
        "X-Youtube-Client-Name": String(client.clientName),
        "X-Youtube-Client-Version": client.version,
      };
      const { status, data } = await fetchJson(
        PLAYER_URL,
        { method: "POST", headers, body: JSON.stringify(body) },
        8000
      );
      const playability = (data.playabilityStatus || {}).status;
      if (diagnostics) {
        diagnostics.push(
          `${client.name}/${client.version}: HTTP ${status} playability=${playability} reason=${String((data.playabilityStatus || {}).reason || "").slice(0, 100)} formats=${(((data.streamingData || {}).formats || []).length + ((data.streamingData || {}).adaptiveFormats || []).length)}`
        );
      }
      if (status !== 200 || playability !== "OK") continue;

      const all = [
        ...((data.streamingData || {}).formats || []),
        ...((data.streamingData || {}).adaptiveFormats || []),
      ];
      const fmt = pickAudioFormat(all);
      if (!fmt || !fmt.url) continue;
      return {
        ok: true,
        url: fmt.url,
        itag: fmt.itag,
        mime: fmt.mimeType,
        bitrate: fmt.bitrate || 0,
        via: `youtubei-${client.name}-${client.version}`,
        expiresInSeconds: fmt.url.includes("expire=")
          ? (() => {
              try {
                const exp = Number(
                  new URL(fmt.url).searchParams.get("expire")
                );
                return Math.max(0, exp - Math.floor(Date.now() / 1000));
              } catch (e) {
                return 21600;
              }
            })()
          : 21600,
      };
    } catch (e) {
      // try next client
    }
  }
  return null;
}

async function viaPiped(id) {
  for (const base of PIPED_INSTANCES) {
    try {
      const { status, data } = await fetchJson(
        `${base}/streams/${encodeURIComponent(id)}`,
        {
          headers: {
            "User-Agent": "DuoCall/1.6.24 (+https://private-duocall.vercel.app)",
            Accept: "application/json",
          },
        },
        8000
      );
      if (status !== 200 || !Array.isArray(data.audioStreams)) continue;
      const candidates = data.audioStreams.filter((s) => s && s.url);
      if (!candidates.length) continue;
      candidates.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      const fmt = candidates[0];
      return {
        ok: true,
        url: fmt.url,
        itag: fmt.quality || fmt.format || "piped",
        mime: fmt.mimeType || "audio/mp4",
        bitrate: fmt.bitrate || 0,
        via: `piped:${new URL(base).hostname}`,
        expiresInSeconds: 21600,
      };
    } catch (e) {
      // try next instance
    }
  }
  return null;
}


module.exports = async (req, res) => {
  setCors(req, res);
  const id = ((req.query && req.query.id) || "").toString().trim();
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) {
    res.statusCode = 400;
    return res.json({ ok: false, error: "invalid video id" });
  }

  const cached = getCached(id);
  if (cached) {
    res.statusCode = 200;
    return res.json(cached);
  }

  const wantDebug = !!(req.query && req.query.debug);
  const diagnostics = [];
  let result = await viaYoutubei(id, diagnostics);
  if (!result) result = await viaPiped(id);

  if (!result) {
    res.statusCode = 502;
    return res.json({
      ok: false,
      error: "no audio stream available",
      detail: "all youtube clients and piped instances failed",
      ...(wantDebug ? { diagnostics } : {}),
    });
  }

  putCache(id, result);
  res.statusCode = 200;
  return res.json(result);
};
