#!/bin/sh
# Backs up the database and uploaded files into one checksummed folder.
# Connection: PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE. Files: STORAGE_DIR. Target: BACKUP_DIR.
set -eu
umask 077
stamp=$(date -u +%Y%m%dT%H%M%SZ)
tmp="$BACKUP_DIR/.partial-$stamp"
mkdir -p "$tmp"
trap 'rm -rf "$tmp"' EXIT
# The database goes first: every file it refers to was written earlier, so the archive contains it.
pg_dump --format=custom --no-owner --no-privileges --file="$tmp/db.dump"
pg_restore --list "$tmp/db.dump" >/dev/null
tar -czf "$tmp/files.tar.gz" -C "$STORAGE_DIR" .
(cd "$tmp" && sha256sum db.dump files.tar.gz > SHA256SUMS)
mv "$tmp" "$BACKUP_DIR/$stamp"
find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '20*T*Z' -mtime +"${BACKUP_KEEP_DAYS:-30}" -exec rm -rf {} +
echo "backup complete: $stamp"
