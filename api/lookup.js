// DuoCall number directory — LOOKUP (no OTP).
// GET /api/lookup?number=<phone> -> { ok, found, deviceId }
// Reads the plain pathname (digits) written by /api/register.

function normalize(raw) {
  const d = String(raw == null ? "" : raw).replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) return d.slice(2);
  return d.slice(-10);
}
function json(res, code, body) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

const { applyCors } = require("./_cors");

module.exports = async (req, res) => {
  applyCors(req, res);
  try {
    const u = new URL(req.url, "https://private-duocall.vercel.app");
    const digits = normalize(u.searchParams.get("number"));
    if (digits.length < 8) return json(res, 400, { ok: false, error: "invalid number" });

    const pathname = "numbers/" + digits + ".json";
    let data = null;
    if (process.env.BLOB_READ_WRITE_TOKEN) {
      const blob = require("@vercel/blob");
      const listed = await blob.list({ prefix: pathname, token: process.env.BLOB_READ_WRITE_TOKEN });
      const matches = (listed.blobs || []).filter((x) => x.pathname === pathname);
      matches.sort((a, b) => new Date(b.uploadedAt || 0) - new Date(a.uploadedAt || 0));
      const b = matches[0];
      if (!b) return json(res, 200, { ok: true, found: false });

      const resp = await fetch(b.url, {
        headers: { Authorization: "Bearer " + process.env.BLOB_READ_WRITE_TOKEN },
      });
      data = await resp.json();
    } else {
      const blobStore = require("./_blobStore");
      const rec = await blobStore.get(pathname);
      if (!rec) return json(res, 200, { ok: true, found: false });
      data = JSON.parse(rec.value);
    }

    const deviceId = String(data.deviceId || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(deviceId))
      return json(res, 200, { ok: true, found: false });
    return json(res, 200, { ok: true, found: true, deviceId, number: data.number || "" });
  } catch (e) {
    return json(res, 500, { ok: false, error: String(e && e.message || e) });
  }
};
