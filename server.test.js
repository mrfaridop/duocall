const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const { app } = require("./server");
const blobStore = require("./api/_blobStore");

let server;
let baseUrl;

test.before(async () => {
  await new Promise((resolve) => {
    server = http.createServer(app).listen(0, "127.0.0.1", () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test.beforeEach(() => {
  blobStore.clear();
});

test("serves index.html at root and blocks internal server files", async () => {
  const home = await fetch(`${baseUrl}/`);
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /Private DuoCall/);

  const blockedServer = await fetch(`${baseUrl}/server.js`);
  assert.equal(blockedServer.status, 404);

  const blockedPkg = await fetch(`${baseUrl}/package.json`);
  assert.equal(blockedPkg.status, 404);

  const blockedApiSource = await fetch(`${baseUrl}/api/_blobStore.js`);
  assert.equal(blockedApiSource.status, 404);
});

test("registers and looks up phone numbers using in-memory store with +91 normalization", async () => {
  const before = await fetch(`${baseUrl}/api/lookup?number=9876543210`);
  assert.equal(before.status, 200);
  assert.deepEqual(await before.json(), { ok: true, found: false });

  const reg = await fetch(`${baseUrl}/api/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ number: "+91 98765 43210", deviceId: "user_dev_42" }),
  });
  assert.equal(reg.status, 200);
  assert.deepEqual(await reg.json(), { ok: true, digits: "9876543210" });

  const after = await fetch(`${baseUrl}/api/lookup?number=9876543210`);
  assert.equal(after.status, 200);
  const lookupBody = await after.json();
  assert.equal(lookupBody.ok, true);
  assert.equal(lookupBody.found, true);
  assert.equal(lookupBody.deviceId, "user_dev_42");
  assert.equal(lookupBody.number, "+91 98765 43210");
});

test("validates bad inputs on API routes", async () => {
  const badRegister = await fetch(`${baseUrl}/api/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ number: "123", deviceId: "ab" }),
  });
  assert.equal(badRegister.status, 400);

  const badSearch = await fetch(`${baseUrl}/api/search`);
  assert.equal(badSearch.status, 400);
  assert.deepEqual(await badSearch.json(), { error: "missing q" });

  const badDrive = await fetch(`${baseUrl}/api/drive?id=short`);
  assert.equal(badDrive.status, 400);

  const badYt = await fetch(`${baseUrl}/api/yt?id=bad`);
  assert.equal(badYt.status, 400);

  const badYtDirect = await fetch(`${baseUrl}/api/yt-direct?id=bad`);
  assert.equal(badYtDirect.status, 400);
});

test("allows trusted and same-host origins while blocking untrusted CORS origins", async () => {
  const { isAllowedOrigin } = require("./api/_cors");
  assert.equal(isAllowedOrigin("https://private-duocall.vercel.app", "example.com"), true);
  assert.equal(isAllowedOrigin("http://localhost:3000", "localhost:3000"), true);
  assert.equal(isAllowedOrigin("https://preview-123.run.app", "preview-123.run.app"), true);
  assert.equal(isAllowedOrigin("https://evil.example.com", "preview-123.run.app"), false);

  const allowedRes = await fetch(`${baseUrl}/api/lookup?number=9876543210`, {
    headers: { Origin: baseUrl },
  });
  assert.equal(allowedRes.headers.get("access-control-allow-origin"), baseUrl);

  const blockedRes = await fetch(`${baseUrl}/api/lookup?number=9876543210`, {
    headers: { Origin: "https://evil.example.com" },
  });
  assert.equal(blockedRes.headers.get("access-control-allow-origin"), null);
});
