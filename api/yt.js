// YouTube playback WITHOUT the official iframe player.
// Uses Piped's public API to resolve a direct video stream, then proxies the
// bytes through this Vercel function (Piped stream URLs are IP/header-bound and
// cannot be played directly by the browser).
//
// Usage: /api/yt?id=<videoId>  -> streamed video/mp4 (with Range support)
// Fallback chain tries several Piped instances in order.

const INSTANCES = [
  "pipedapi.ducks.party",
  "api.piped.private.coffee",
  "pipedapi.kavin.rocks",
  "api.piped.yt",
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
  // Prefer a progressive (video+audio) MP4 we can feed to a single <video>.
  const progressive = all.filter((s) => !s.videoOnly && (s.format || "").toUpperCase().indexOf("MP4") >= 0);
  const pool = progressive.length ? progressive : all.filter((s) => !s.videoOnly);
  if (!pool.length) return null;
  // Prefer 360p/480p (small + reliable), else first.
  const ranked = pool.slice().sort((a, b) => {
    const q = (s) => parseInt(String(s.quality || "").replace(/\D/g, ""), 10) || 999;
    return q(a) - q(b);
  });
  return ranked[0];
}

async function resolveStream(videoId) {
  // 1) Piped — progressive (video+audio) MP4, best quality.
  for (const host of INSTANCES) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 9000);
      const r = await fetch("https://" + host + "/streams/" + encodeURIComponent(videoId), {
        signal: ctl.signal,
        headers: { Accept: "application/json" },
      });
      clearTimeout(t);
      if (!r.ok) continue;
      const data = await r.json();
      const stream = pickStream(data);
      if (stream && stream.url) {
        return { url: stream.url, host, hasAudio: !stream.videoOnly };
      }
    } catch (e) {
      // try next instance
    }
  }

  // 2) Invidious fallback — YouTube often bot-blocks Piped's shared IP but an
  //    Invidious instance on a different IP can still resolve the same video.
  //    Prefer combined (itag 18/22); else a progressive-looking itag 134/18.
  const INVIDIOUS = ["yt.chocolatemoo53.com", "inv.nadeko.net", "invidious.f5.si"];
  const ITAGS = [18, 22, 134, 133]; // 18/22 combined, 134/133 360p/240p video
  for (const host of INVIDIOUS) {
    for (const itag of ITAGS) {
      try {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 8000);
        const r = await fetch(
          "https://" + host + "/latest_version?id=" + encodeURIComponent(videoId)
            + "&itag=" + itag + "&local=true",
          { signal: ctl.signal, redirect: "follow", method: "GET" },
        );
        clearTimeout(t);
        if (!r.ok) continue;
        const ct = String(r.headers.get("content-type") || "");
        if (ct.indexOf("video") < 0 && ct.indexOf("octet-stream") < 0) continue;
        // Re-fetch with Range to stream properly (this first call consumed headers).
        return { url: "https://" + host + "/latest_version?id=" + encodeURIComponent(videoId)
          + "&itag=" + itag + "&local=true", host, hasAudio: itag === 18 || itag === 22,
          needReferer: false };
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
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Range");
    return res.end();
  }
  if (req.method !== "GET" && req.method !== "HEAD")
    return json(res, 405, { ok: false, error: "GET/HEAD only" });

  try {
    const u = new URL(req.url, "https://private-duocall.vercel.app");
    const id = String(u.searchParams.get("id") || "").replace(/[^A-Za-z0-9_-]/g, "");
    if (!/^[A-Za-z0-9_-]{11}$/.test(id))
      return json(res, 400, { ok: false, error: "invalid video id" });

    const resolved = await resolveStream(id);
    if (!resolved)
      return json(res, 502, { ok: false,
        error: "YouTube stream resolve nahi hua",
        hint: "Thodi der baad try karein (public Piped instance busy ho sakta hai)" });

    // Piped's proxy requires a Referer; Invidious' own proxy does not need it.
    const headers = { "User-Agent": "Mozilla/5.0" };
    if (!resolved.needReferer) headers.Referer = "https://piped.video/";
    if (req.headers.range) headers.Range = req.headers.range;
    const up = await fetch(resolved.url, { headers, redirect: "follow" });
    if (!up.ok && up.status !== 416)
      return json(res, 502, { ok: false, error: "stream HTTP " + up.status,
        via: resolved.host });

    const pass = ["content-type", "content-length", "content-range", "accept-ranges", "etag"];
    for (const h of pass) {
      const v = up.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    if (!res.getHeader("content-type")) res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Cache-Control", "public, max-age=1800");
    res.setHeader("X-DuoCall-Via", resolved.host);
    res.statusCode = up.status; // 200 or 206

    if (req.method === "HEAD") return res.end();
    if (up.body && typeof up.body.getReader === "function") {
      const reader = up.body.getReader();
      const pump = () => reader.read().then(({ done, value }) => {
        if (done) return res.end();
        res.write(Buffer.from(value));
        return pump();
      }).catch(() => { try { res.end(); } catch (e) {} });
      return pump();
    }
    const buf = await up.arrayBuffer();
    return res.end(Buffer.from(buf));
  } catch (e) {
    if (!res.headersSent) return json(res, 500, { ok: false, error: String(e && e.message || e) });
    try { res.end(); } catch (err) {}
  }
};
