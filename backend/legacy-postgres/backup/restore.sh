#!/bin/sh
# Restores a backup folder into an EMPTY database and an EMPTY files folder. Never overwrites data.
# Usage: restore.sh /backups/20260101T000000Z   (same environment variables as backup.sh)
set -eu
src=${1:?usage: restore.sh <backup folder>}
(cd "$src" && sha256sum -c SHA256SUMS)
tables=$(psql -Atc "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")
[ "$tables" = 0 ] || { echo "Refusing: database $PGDATABASE already has $tables tables." >&2; exit 1; }
mkdir -p "$STORAGE_DIR"
[ -z "$(ls -A "$STORAGE_DIR")" ] || { echo "Refusing: $STORAGE_DIR is not empty." >&2; exit 1; }
pg_restore --no-owner --no-privileges --exit-on-error --single-transaction --dbname="$PGDATABASE" "$src/db.dump"
tar -xzf "$src/files.tar.gz" -C "$STORAGE_DIR"
echo "Restored. Now run the migrations to grant the application role its permissions."
