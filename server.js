const path = require("path");
const express = require("express");

const registerHandler = require("./api/register");
const lookupHandler = require("./api/lookup");
const searchHandler = require("./api/search");
const driveHandler = require("./api/drive");
const ytHandler = require("./api/yt");
const ytDirectHandler = require("./api/yt-direct");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";
const ROOT_DIR = __dirname;

app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));

// Mount API routes (previously Vercel serverless functions)
function wrapHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res)).catch(next);
  };
}

app.all("/api/register", wrapHandler(registerHandler));
app.all("/api/lookup", wrapHandler(lookupHandler));
app.all("/api/search", wrapHandler(searchHandler));
app.all("/api/drive", wrapHandler(driveHandler));
app.all("/api/yt", wrapHandler(ytHandler));
app.all("/api/yt-direct", wrapHandler(ytDirectHandler));

// Match vercel.json headers for APK downloads
app.get("/DuoCall.apk", (req, res, next) => {
  res.setHeader("Content-Disposition", 'attachment; filename="DuoCall.apk"');
  res.setHeader("Content-Type", "application/vnd.android.package-archive");
  next();
});

// Block static access to server/source/config directories and files
const BLOCKED_PREFIXES = [
  "/api",
  "/android",
  "/duocall",
  "/tools",
  "/node_modules",
  "/.git",
  "/.playwright-cli",
  "/.aistudio",
];
const BLOCKED_FILES = new Set([
  "/server.js",
  "/server.test.js",
  "/package.json",
  "/package-lock.json",
  "/vercel.json",
  "/metadata.json",
  "/.env",
  "/.env.example",
  "/.gitignore",
  "/.vercelignore",
]);

app.use((req, res, next) => {
  const reqPath = req.path.toLowerCase();
  if (
    BLOCKED_FILES.has(reqPath) ||
    BLOCKED_PREFIXES.some((prefix) => reqPath === prefix || reqPath.startsWith(prefix + "/")) ||
    path.basename(reqPath).startsWith(".env")
  ) {
    return res.status(404).end();
  }
  return next();
});

// Serve static web assets from repository root
app.use(
  express.static(ROOT_DIR, {
    index: "index.html",
    dotfiles: "ignore",
  })
);

app.use((err, req, res, _next) => {
  console.error("[server] Unhandled error:", err);
  if (!res.headersSent) {
    res.status(500).json({ ok: false, error: "Internal server error" });
  }
});

if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(`DuoCall server listening on http://${HOST}:${PORT}`);
  });
}

module.exports = { app };
