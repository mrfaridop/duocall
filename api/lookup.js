// DuoCall number directory — LOOKUP (no OTP).
// GET /api/lookup?number=<phone> -> { ok, found, deviceId }

const crypto = require("crypto");

function normalize(raw) {
  return String(raw == null ? "" : raw).replace(/\D/g, "").slice(-15);
}
function keyFor(number) {
  return crypto.createHash("sha256").update("duocall-num-v1:" + number).digest("hex");
}
function json(res, code, body) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "https://private-duocall.vercel.app");
  res.setHeader("Vary", "Origin");
  try {
    const u = new URL(req.url, "https://private-duocall.vercel.app");
    const number = normalize(u.searchParams.get("number"));
    if (number.length < 8) return json(res, 400, { ok: false, error: "invalid number" });

    const blob = require("@vercel/blob");
    const pathname = "numbers/" + keyFor(number) + ".json";
    const listed = await blob.list({ prefix: pathname, token: process.env.BLOB_READ_WRITE_TOKEN });
    // Multiple overwritten versions may share a pathname — pick the newest.
    const matches = (listed.blobs || []).filter((x) => x.pathname === pathname);
    matches.sort((a, b) => new Date(b.uploadedAt || 0) - new Date(a.uploadedAt || 0));
    const b = matches[0];
    if (!b) return json(res, 200, { ok: true, found: false });

    // Private blob: fetch via its download URL using the bearer token.
    const resp = await fetch(b.url, {
      headers: { Authorization: "Bearer " + process.env.BLOB_READ_WRITE_TOKEN },
    });
    const data = await resp.json();
    const deviceId = String(data.deviceId || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(deviceId))
      return json(res, 200, { ok: true, found: false });
    return json(res, 200, { ok: true, found: true, deviceId });
  } catch (e) {
    return json(res, 500, { ok: false, error: String(e && e.message || e) });
  }
};
