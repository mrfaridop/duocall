# DuoCall — Private Vercel Backup

Project: `mr-farid/private-duocall`
Store: `duocall-backup` (private access)

## Latest backup

Read `backups/LATEST.txt` for the exact filename, size and SHA256.
All backups are stored under `backups/` as `duocall-full-YYYY-MM-DD-HHMMSS.tar.gz`.

Direct blob URLs are private: without a token they return **403**.

## What is inside

- `private-duocall-code/` — live web app (app.js, index.html, sw.js, manifest, icons,
  DuoCall.apk, api/search.js, .vercel/project.json)
- `duocall-apk/` — Android source (MainActivity.java, CallService.java, Notifications.java,
  CallActionReceiver.java, AndroidManifest.xml, build.sh, res/, DuoCall.apk, duocall.keystore,
  README.md; build/ excluded)
- `app.pretty.reference.js` — readable reference snapshot
- `backup.sh`, `RESTORE.md` — this backup tooling

`.env.local` is intentionally **not** included; restore it with `vercel env pull`.

Keep `duocall.keystore` private — it signs APK updates.

## Restore on a new device

```bash
npm i -g vercel
vercel login

mkdir duocall-restore && cd duocall-restore
vercel link --project private-duocall --scope mr-farid
vercel env pull .env.local --environment development

TOKEN=$(grep '^BLOB_READ_WRITE_TOKEN=' .env.local | cut -d= -f2- | tr -d '"')

# See which backup is latest:
# Add a cache-buster so a just-uploaded LATEST.txt is not served stale:
vercel blob get "backups/LATEST.txt?ts=$(date +%s)" \
  --access private -o LATEST.txt --rw-token "$TOKEN"
cat LATEST.txt

# Download the filename shown in LATEST.txt:
vercel blob get backups/<FILE-FROM-LATEST.txt> \
  --access private -o duocall-backup.tar.gz --rw-token "$TOKEN"

tar -xzf duocall-backup.tar.gz
sha256sum duocall-backup.tar.gz   # must match LATEST.txt
```

If a command complains that `VERCEL_OIDC_TOKEN` and `BLOB_STORE_ID` must both be set:

```bash
unset VERCEL_OIDC_TOKEN
```

## Make a new backup

From the project root:

```bash
./backup.sh
```

The script creates a dated archive, uploads it privately, and refreshes
`backups/LATEST.txt` and `backups/RESTORE.txt`.
