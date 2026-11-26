// YouTube search proxy for DuoCall "Listen Together".
// Response shape:
//   { query, items: [{ videoId, title, thumb, channel, channelAvatar, viewCount, publishedTime, duration, isShort, isVerified }] }
// Adds in-memory caching (5 min) and a basic per-IP rate limit.

const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX_ENTRIES = 100;
const RATE_LIMIT = 30; // requests per IP per minute

const resultCache = new Map();
const rateBuckets = new Map();

function hitCache(key) {
  const entry = resultCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > CACHE_TTL_MS) {
    resultCache.delete(key);
    return null;
  }
  // refresh insertion order for a cheap LRU
  resultCache.delete(key);
  resultCache.set(key, entry);
  return entry.data;
}

function putCache(key, data) {
  if (resultCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = resultCache.keys().next().value;
    resultCache.delete(oldest);
  }
  resultCache.set(key, { ts: Date.now(), data });
}

function rateLimited(ip) {
  const now = Date.now();
  // M10 fix: prune expired buckets so the map cannot grow without bound
  // under rotating client IPs.
  if ((rateBuckets.size & 63) === 0 && rateBuckets.size > 64) {
    for (const [k, v] of rateBuckets) {
      if (now - v.start > 60 * 1000) rateBuckets.delete(k);
    }
  }
  const bucket = rateBuckets.get(ip);
  if (!bucket || now - bucket.start > 60 * 1000) {
    rateBuckets.set(ip, { start: now, count: 1 });
    return false;
  }
  bucket.count++;
  return bucket.count > RATE_LIMIT;
}

function extractInitialData(html) {
  const patterns = [
    /var ytInitialData\s*=\s*(\{.+?\});<\/script>/s,
    /window\["ytInitialData"\]\s*=\s*(\{.+?\});/s,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m) {
      try {
        return JSON.parse(m[1]);
      } catch (e) {}
    }
  }
  return null;
}

function collectVideoRenderers(node, out, depth) {
  if (!node || typeof node !== "object" || depth > 12) return;
  if (Array.isArray(node)) {
    for (const item of node) collectVideoRenderers(item, out, depth + 1);
    return;
  }
  if (node.videoRenderer && node.videoRenderer.videoId) {
    out.push(node.videoRenderer);
  }
  for (const key of Object.keys(node)) {
    const val = node[key];
    if (val && typeof val === "object") collectVideoRenderers(val, out, depth + 1);
  }
}

function mapItems(data) {
  const renderers = [];
  collectVideoRenderers(data, renderers, 0);
  const seen = new Set();
  const items = [];
  for (const r of renderers) {
    try {
      const videoId = r.videoId;
      if (!videoId || seen.has(videoId)) continue;
      seen.add(videoId);
      const title =
        r.title && r.title.runs && r.title.runs[0] ? r.title.runs[0].text : "";
      const channel =
        r.ownerText && r.ownerText.runs && r.ownerText.runs[0]
          ? r.ownerText.runs[0].text
          : r.longBylineText && r.longBylineText.runs && r.longBylineText.runs[0]
            ? r.longBylineText.runs[0].text
            : "";
      let thumb = "";
      if (r.thumbnail && Array.isArray(r.thumbnail.thumbnails)) {
        const thumbs = r.thumbnail.thumbnails;
        thumb = (thumbs[thumbs.length - 1] || {}).url || "";
      }
      if (!thumb) thumb = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
      // View count (short form like "1.2M views" or "50K views")
      let viewCount = "";
      if (r.viewCountText && r.viewCountText.simpleText) {
        viewCount = r.viewCountText.simpleText;
      } else if (r.shortViewCountText && r.shortViewCountText.simpleText) {
        viewCount = r.shortViewCountText.simpleText;
      }
      // Upload time (e.g. "2 days ago", "1 year ago")
      let publishedTime = "";
      if (r.publishedTimeText && r.publishedTimeText.simpleText) {
        publishedTime = r.publishedTimeText.simpleText;
      }
      // Duration (e.g. "4:23", "1:12:05")
      let duration = "";
      if (r.lengthSeconds) {
        const secs = Number(r.lengthSeconds);
        if (!isNaN(secs)) {
          const h = Math.floor(secs / 3600);
          const m = Math.floor((secs % 3600) / 60);
          const s = secs % 60;
          duration = h > 0 ? h + ":" + String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0") : m + ":" + String(s).padStart(2, "0");
        }
      }
      // Channel avatar
      let channelAvatar = "";
      if (r.channelThumbnail && Array.isArray(r.channelThumbnail.thumbnails)) {
        const ct = r.channelThumbnail.thumbnails;
        channelAvatar = (ct[ct.length - 1] || {}).url || "";
      }
      // Verification badge
      let isVerified = false;
      if (Array.isArray(r.badges)) {
        for (const b of r.badges) {
          if (b.metadataBadgeRenderer && b.metadataBadgeRenderer.label && /verified/i.test(b.metadataBadgeRenderer.label)) {
            isVerified = true;
            break;
          }
        }
      }
      // Shorts detection
      let isShort = false;
      if (Array.isArray(r.badges)) {
        for (const b of r.badges) {
          if (b.metadataBadgeRenderer && b.metadataBadgeRenderer.label && /short/i.test(b.metadataBadgeRenderer.label)) {
            isShort = true;
            break;
          }
        }
      }
      if (title) items.push({ videoId, title, thumb, channel, channelAvatar, viewCount, publishedTime, duration, isShort, isVerified });
    } catch (e) {}
    if (items.length >= 20) break;
  }
  return items;
}

// M10 fix: restrict CORS to the DuoCall origin instead of "*". The web app,
// TV browser and APK WebView all load from the same Vercel host, so this stays
// same-origin; localhost is allowed for local development only.
const ALLOWED_ORIGINS = new Set([
  "https://private-duocall.vercel.app",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
]);

module.exports = async (req, res) => {
  const origin = (req.headers && req.headers.origin) || "";
  if (ALLOWED_ORIGINS.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Cache-Control", "no-store");

  const q = ((req.query && req.query.q) || "").toString().trim();
  if (!q) {
    res.statusCode = 400;
    return res.json({ error: "missing q" });
  }

  const ip =
    (req.headers && (req.headers["x-forwarded-for"] || "").split(",")[0]) ||
    "unknown";
  if (rateLimited(ip)) {
    res.statusCode = 429;
    return res.json({ error: "too many requests" });
  }

  const noCache = !!(req.query && req.query.r);
  if (!noCache) {
    const cached = hitCache(q.toLowerCase());
    if (cached) {
      res.statusCode = 200;
      return res.json({ query: q, items: cached });
    }
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const url =
      "https://www.youtube.com/results?search_query=" +
      encodeURIComponent(q) +
      "&hl=en";
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
        "Accept-Language": "en-US,en;q=0.9",
        Accept: "text/html",
      },
    });
    clearTimeout(timer);
    if (!response.ok) throw new Error("youtube status " + response.status);
    const html = await response.text();
    const data = extractInitialData(html);
    if (!data) throw new Error("could not parse results");
    const items = mapItems(data);
    if (!items.length) throw new Error("no results parsed");
    if (!noCache) putCache(q.toLowerCase(), items);
    res.statusCode = 200;
    return res.json({ query: q, items });
  } catch (e) {
    res.statusCode = 502;
    return res.json({ error: "search failed", detail: String(e.message || e) });
  }
};
