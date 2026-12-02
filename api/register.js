// DuoCall number directory — REGISTER (no OTP).
// Stores number -> deviceId in Vercel Blob in PLAIN format so you can read it
// directly in the Vercel dashboard. Pathname = digits of the number, and the
// JSON body also contains the original number as entered.

function normalize(raw) {
  const d = String(raw == null ? "" : raw).replace(/\D/g, "");
  // Canonical 10-digit key: +91 / 91 prefix optional, stripped on both register
  // and lookup so direct 10-digit numbers match.
  if (d.length === 12 && d.startsWith("91")) return d.slice(2);
  return d.slice(-10);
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

    const rawNumber = String(body.number == null ? "" : body.number).trim();
    const digits = normalize(rawNumber);
    const deviceId = String(body.deviceId == null ? "" : body.deviceId)
      .replace(/[^A-Za-z0-9_-]/g, "")
      .slice(0, 64);
    if (digits.length < 8) return json(res, 400, { ok: false, error: "invalid number" });
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(deviceId))
      return json(res, 400, { ok: false, error: "invalid deviceId" });

    const blob = require("@vercel/blob");
    // PLAIN: pathname is the digits, body has the original number + deviceId.
    const data = JSON.stringify({ number: rawNumber, deviceId, ts: Date.now() });
    await blob.put("numbers/" + digits + ".json", data, {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
    });
    return json(res, 200, { ok: true, digits });
  } catch (e) {
    return json(res, 500, { ok: false, error: String(e && e.message || e) });
  }
};
