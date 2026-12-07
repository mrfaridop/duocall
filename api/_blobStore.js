// In-memory replacement for @vercel/blob so /api/register and /api/lookup
// work out-of-the-box in Node.js without external Vercel Blob credentials.
// Data is ephemeral and resets when the server restarts.

const store = new Map();

async function put(pathname, body) {
  const value = typeof body === "string" ? body : JSON.stringify(body);
  const record = {
    pathname,
    value,
    uploadedAt: new Date().toISOString(),
  };
  store.set(pathname, record);
  return { pathname, uploadedAt: record.uploadedAt };
}

async function get(pathname) {
  return store.get(pathname) || null;
}

async function list(prefix = "") {
  const blobs = [];
  for (const record of store.values()) {
    if (!prefix || record.pathname.startsWith(prefix)) {
      blobs.push(record);
    }
  }
  return { blobs };
}

function clear() {
  store.clear();
}

module.exports = { put, get, list, clear };
