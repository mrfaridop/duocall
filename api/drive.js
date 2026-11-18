// Google Drive video/audio proxy for DuoCall "Listen Together".
// Streams a publicly-shared Google Drive file so the web app / APK WebView can
// play it with a normal <video>/<audio> element, including Range (seek) support.
//
// Usage: /api/drive?id=<FILE_ID>
// The file must be shared as "Anyone with the link" (public viewer).
// Nothing is stored — bytes are piped straight through from Google.

const ALLOWED_ORIGIN = "https://private-duocall.vercel.app";

function json(res, code, body) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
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
    if (!id || id.length < 10)
      return json(res, 400, { ok: false, error: "invalid file id" });

    // Google's user-content endpoint serves the file bytes for public files.
    // `confirm=t` skips the "virus scan" interstitial for most media files.
    const upstream = "https://drive.usercontent.google.com/download?id="
      + encodeURIComponent(id) + "&export=download&confirm=t";

    const headers = {};
    if (req.headers.range) headers.Range = req.headers.range;
    const up = await fetch(upstream, {
      headers,
      redirect: "follow",
      method: "GET",
    });

    if (!up.ok && up.status >= 400 && up.status < 500 && up.status !== 416) {
      return json(res, 502, { ok: false, error: "drive HTTP " + up.status,
        hint: "File ko 'Anyone with the link' par share karein" });
    }

    // Detect the HTML "cannot scan / confirmation" page and retry with the
    // confirm token embedded in its form action.
    let response = up;
    const ctype = String(up.headers.get("content-type") || "");
    if (ctype.indexOf("text/html") >= 0) {
      const html = await up.text();
      const m = html.match(/confirm=([A-Za-z0-9_-]+)/);
      if (m && m[1]) {
        const retryUrl = upstream + "&confirm=" + encodeURIComponent(m[1]);
        response = await fetch(retryUrl, { headers, redirect: "follow", method: "GET" });
        if (String(response.headers.get("content-type") || "").indexOf("text/html") >= 0) {
          return json(res, 502, { ok: false, error: "drive needs confirmation",
            hint: "File ko publicly share karein" });
        }
      } else {
        return json(res, 502, { ok: false, error: "drive returned HTML",
          hint: "File private ho sakta hai — 'Anyone with the link' karein" });
      }
    }

    // Forward streaming headers for <video>/<audio> + seeking.
    const pass = [
      "content-type", "content-length", "content-range",
      "accept-ranges", "etag", "last-modified",
    ];
    for (const h of pass) {
      const v = response.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    if (!res.getHeader("content-type")) res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.statusCode = response.status; // 200 or 206 (partial content)

    if (req.method === "HEAD") return res.end();

    if (response.body && typeof response.body.getReader === "function") {
      const reader = response.body.getReader();
      const pump = () => reader.read().then(({ done, value }) => {
        if (done) return res.end();
        res.write(Buffer.from(value));
        return pump();
      }).catch(() => { try { res.end(); } catch (e) {} });
      return pump();
    }
    const buf = await response.arrayBuffer();
    return res.end(Buffer.from(buf));
  } catch (e) {
    if (!res.headersSent) return json(res, 500, { ok: false, error: String(e && e.message || e) });
    try { res.end(); } catch (err) {}
  }
};
