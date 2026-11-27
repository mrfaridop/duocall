// Server-side YouTube stream URL resolver.
// Returns a direct googlevideo.com stream URL that the client can play directly.
// No byte proxying — avoids Vercel IP being rate-limited by Google.
// Usage: /api/yt-direct?id=<videoId>  -> { ok: true, url: "<googlevideo.com url>" }
const INSTANCES = [
  "pipedapi.ducks.party",
  "api.piped.private.coffee",
  "pipedapi.kavin.rocks",
  "api.piped.yt",
  "piped.adminforge.de",
  "piped.mint.lgbt",
  "piped.repriv.re",
  "piped.video",
  "pipedapi.repriv.re",
];

const INVIDIOUS_INSTANCES = [
  "inv.nadeko.net",
  "inv.tux.pizza",
  "yewtu.be",
  "invidious.f5.si",
  "invidious.jing.rocks",
  "invidious.nerdvpn.de",
  "invidious.privacyredirect.com",
];

const ALLOWED_ORIGIN = "https://private-duocall.vercel.app";

function json(res, code, body) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

function pickStream(data) {
  const all = data && (data.videoStreams || []);
  const progressive = all.filter((s) => !s.videoOnly && (s.format || "").toUpperCase().indexOf("MP4") >= 0);
  const pool = progressive.length ? progressive : all.filter((s) => !s.videoOnly);
  if (!pool.length) return null;
  const ranked = pool.slice().sort((a, b) => {
    const q = (s) => parseInt(String(s.quality || "").replace(/\D/g, ""), 10) || 999;
    return q(a) - q(b);
  });
  return ranked[0];
}

async function resolveStream(videoId) {
  // 1) Piped instances
  for (const host of INSTANCES) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 10000);
      const r = await fetch("https://" + host + "/streams/" + encodeURIComponent(videoId), {
        signal: ctl.signal,
        headers: { Accept: "application/json" },
      });
      clearTimeout(t);
      if (!r.ok) continue;
      const data = await r.json();
      const stream = pickStream(data);
      if (stream && stream.url) {
        return { url: stream.url, host };
      }
    } catch (e) {
      // try next instance
    }
  }

  // 2) Invidious fallback
  const ITAGS = [18, 22, 134, 133];
  for (const host of INVIDIOUS_INSTANCES) {
    for (const itag of ITAGS) {
      try {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 10000);
        const r = await fetch(
          "https://" + host + "/latest_version?id=" + encodeURIComponent(videoId)
            + "&itag=" + itag + "&local=true",
          { signal: ctl.signal, redirect: "follow", method: "GET" },
        );
        clearTimeout(t);
        if (!r.ok) continue;
        const ct = String(r.headers.get("content-type") || "");
        if (ct.indexOf("video") < 0 && ct.indexOf("audio") < 0 && ct.indexOf("octet-stream") < 0) continue;
        return {
          url: "https://" + host + "/latest_version?id=" + encodeURIComponent(videoId)
            + "&itag=" + itag + "&local=true",
          host,
        };
      } catch (e) {
        // try next
      }
    }
  }
  return null;
}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
  res.setHeader("Vary", "Origin");
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Range");
    return res.end();
  }
  if (req.method !== "GET") return json(res, 405, { ok: false, error: "GET only" });

  try {
    const u = new URL(req.url, "https://private-duocall.vercel.app");
    const id = String(u.searchParams.get("id") || "").replace(/[^A-Za-z0-9_-]/g, "");
    if (!/^[A-Za-z0-9_-]{11}$/.test(id))
      return json(res, 400, { ok: false, error: "invalid video id" });

    const resolved = await resolveStream(id);
    if (!resolved)
      return json(res, 502, { ok: false,
        error: "YouTube stream resolve nahi hua",
        hint: "Thodi der baad try karein" });

    return json(res, 200, { ok: true, url: resolved.url, via: resolved.host });
  } catch (e) {
    if (!res.headersSent) return json(res, 500, { ok: false, error: String(e && e.message || e) });
    try { res.end(); } catch (err) {}
  }
};
