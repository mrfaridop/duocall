// Shared CORS helper for DuoCall API endpoints.
// Allows the production Vercel origin, local dev origins, and same-host origins
// (such as Cloud Run / AI Studio preview URLs) without falling back to "*".

const STATIC_ALLOWED_ORIGINS = new Set([
  "https://private-duocall.vercel.app",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
]);

function isAllowedOrigin(origin, hostHeader) {
  if (!origin) return false;
  if (STATIC_ALLOWED_ORIGINS.has(origin)) return true;
  if (!hostHeader) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host.toLowerCase() === String(hostHeader).toLowerCase();
  } catch (e) {
    return false;
  }
}

function applyCors(req, res) {
  const origin = (req.headers && req.headers.origin) || "";
  const host = (req.headers && (req.headers["x-forwarded-host"] || req.headers.host)) || "";
  if (isAllowedOrigin(origin, host)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  }
  res.setHeader("Vary", "Origin");
}

module.exports = { applyCors, isAllowedOrigin };
