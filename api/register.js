// DuoCall number directory — REGISTER (no OTP).
// Stores a normalized phone number -> deviceId mapping in Vercel Blob.
// The raw number is NEVER stored: only a SHA-256 hash is used as blob pathname.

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
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    return res.end();
  }
  if (req.method !== "POST") return json(res, 405, { ok: false, error: "POST only" });

  try {
    let body = req.body;
    if (typeof body === "string") body = JSON.parse(body || "{}");
    if (!body || typeof body !== "object") throw new Error("bad body");

    const number = normalize(body.number);
    const deviceId = String(body.deviceId == null ? "" : body.deviceId)
      .replace(/[^A-Za-z0-9_-]/g, "")
      .slice(0, 64);
    if (number.length < 8) return json(res, 400, { ok: false, error: "invalid number" });
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(deviceId))
      return json(res, 400, { ok: false, error: "invalid deviceId" });

    const blob = require("@vercel/blob");
    const data = JSON.stringify({ deviceId, ts: Date.now() });
    await blob.put("numbers/" + keyFor(number) + ".json", data, {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
    });
    return json(res, 200, { ok: true });
  } catch (e) {
    return json(res, 500, { ok: false, error: String(e && e.message || e) });
  }
};
