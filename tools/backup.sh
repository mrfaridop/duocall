#!/usr/bin/env bash
# Create a private Vercel Blob backup of the DuoCall workspace.
# Usage: ./backup.sh
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WEB="$ROOT/private-duocall-code"
ENVFILE="$WEB/.env.local"
SCOPE="${VERCEL_SCOPE:-mr-farid}"
STAMP="$(date -u +%Y-%m-%d-%H%M%S)"
NAME="duocall-full-$STAMP.tar.gz"
OUT="/tmp/opencode/$NAME"

TOKEN="$(grep '^BLOB_READ_WRITE_TOKEN=' "$ENVFILE" 2>/dev/null | head -1 | cut -d= -f2- | tr -d '"')"
if [ -z "${TOKEN:-}" ]; then
  echo "ERROR: BLOB_READ_WRITE_TOKEN not found in $ENVFILE" >&2
  echo "Run: vercel env pull .env.local --environment development" >&2
  exit 1
fi
unset VERCEL_OIDC_TOKEN
mkdir -p /tmp/opencode

echo "Creating $NAME ..."
if ! tar -czf "$OUT" \
  --exclude='duocall-apk/build' \
  --exclude='node_modules' \
  --exclude='.git' \
  --exclude='.env.local' \
  -C "$ROOT" \
  private-duocall-code duocall-apk app.pretty.reference.js backup.sh RESTORE.md; then
  echo "ERROR: tar failed" >&2
  exit 1
fi

SHA="$(sha256sum "$OUT" | cut -d' ' -f1)"
SIZE="$(stat -c%s "$OUT")"
echo "Archive: $OUT"
echo "Size   : $SIZE bytes"
echo "SHA256 : $SHA"

upload() {
  local file="$1" pathname="$2" out status
  out="$(cd "$WEB" && vercel blob put "$file" --access private --pathname "$pathname" \
    --rw-token "$TOKEN" --scope "$SCOPE" --force 2>&1)"
  status=$?
  printf '%s\n' "$out"
  if [ "$status" -ne 0 ] && ! printf '%s' "$out" | grep -q 'Success!'; then
    echo "ERROR: upload failed: $pathname" >&2
    return 1
  fi
}

upload "$OUT" "backups/$NAME" || exit 1

cat > /tmp/opencode/LATEST.txt <<EOF
Latest backup: backups/$NAME
SHA256: $SHA
Size: $SIZE
Created: $(date -u +%Y-%m-%dT%H:%M:%SZ)
EOF
upload /tmp/opencode/LATEST.txt "backups/LATEST.txt" || exit 1
upload "$ROOT/RESTORE.md" "backups/RESTORE.txt" || exit 1

echo
echo "Done: backups/$NAME"
echo "SHA256: $SHA"
