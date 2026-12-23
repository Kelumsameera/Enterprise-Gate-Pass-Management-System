#!/usr/bin/env bash
# Checks a running Docker installation. Changes no business data.
# Usage, from the project folder on the server:  bash scripts/verify-deployment.sh [--ca path/to/ca.pem]
set -uo pipefail
cd "$(dirname "$0")/.."
CA=(); [ "${1:-}" = --ca ] && CA=(--cacert "$2")
value() { sed -n "s/^$1=//p" .env | tail -1; }
NAME=$(value SERVER_NAME); HTTP_PORT=$(value HTTP_PORT); HTTP_PORT=${HTTP_PORT:-80}
CURL=(curl -sS --max-time 10 --resolve "$NAME:443:127.0.0.1" --resolve "$NAME:$HTTP_PORT:127.0.0.1" "${CA[@]}")
fails=0
check() { # check "description" command...
  local what=$1; shift
  if "$@" >/dev/null 2>&1; then echo "PASS  $what"; else echo "FAIL  $what"; fails=$((fails + 1)); fi
}
has() { grep -qiE "$1" <<<"$2"; }
hasnt() { [ -n "$2" ] && ! has "$1" "$2"; } # no answer at all is a failure, not a pass
healthy() { [ "$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q "$1")")" = healthy ]; }
user_is() { [ "$(docker compose exec -T "$1" id -u)" = "$2" ]; }

check "Compose file is valid" docker compose config -q
check "nginx configuration is valid" docker compose exec -T proxy nginx -t
for s in api web; do check "$s is healthy" healthy "$s"; done
check "API does not run as root" user_is api 1000
check "Web app does not run as root" user_is web 1000
PORTS=$(docker compose ps --format '{{.Service}} {{.Ports}}')
check "Only the proxy publishes ports" hasnt '^(api|web|backup) .*(0\.0\.0\.0|\[::\]):' "$PORTS"
api() { docker compose exec -T api node --input-type=module -e "import { client, database } from '/app/backend/src/database/db.ts'; $1; await client.close()"; }
check "The database is complete" docker compose exec -T api node backend/src/database/check.ts
# Filters that match nothing, so no record changes even if the rights are wrong.
check "The application account cannot change history" api "const r = await database.collection('audit_logs').deleteOne({ _id: 'none' }).then(() => 1, (e) => (e.code === 13 ? 0 : 1)); process.exitCode = r"
check "The application account cannot remove collections" api "const r = await database.collection('does_not_exist').drop().then(() => 1, (e) => (e.code === 13 ? 0 : 1)); process.exitCode = r"

check "Trusted HTTPS connection" "${CURL[@]}" -f "https://$NAME/api/v1/health/ready"
OLD=$("${CURL[@]}" --tls-max 1.2 "https://$NAME/login" 2>&1); check "TLS 1.2 is refused" has "protocol version|alert" "$OLD"
R=$("${CURL[@]}" -I "http://$NAME:$HTTP_PORT/login" 2>&1); check "HTTP redirects to HTTPS" has '^location: https://' "$R"
PAGE=$("${CURL[@]}" -D - "https://$NAME/login" 2>&1)
check "Sign-in page opens" has 'HTTP/[0-9.]+ 200' "$PAGE"
check "HSTS header" has '^strict-transport-security' "$PAGE"
check "Content security policy" has '^content-security-policy:.*nonce-' "$PAGE"
check "Software versions are hidden" hasnt '^(server: nginx/|x-powered-by)' "$PAGE"
LOGIN=$("${CURL[@]}" -D - -H 'Content-Type: application/json' -d '{"username":"deployment-check","password":"not-a-real-password"}' "https://$NAME/api/v1/auth/login" 2>&1)
check "Wrong sign-in is refused, without details" has 'BAD_CREDENTIALS' "$LOGIN"
ORIGIN=$("${CURL[@]}" -H 'Origin: https://other.example' -H 'Content-Type: application/json' -d '{"username":"a","password":"b"}' "https://$NAME/api/v1/auth/login" 2>&1)
check "Requests from other sites are refused" has 'BAD_ORIGIN' "$ORIGIN"
replaced() { docker compose up -d --force-recreate --wait api && sleep 12 && "${CURL[@]}" -f "https://$NAME/api/v1/health/ready"; }
check "The proxy finds a replaced API container" replaced
if [ -n "$(value BACKUP_KEY)" ]; then check "A backup can be made" docker compose exec -T backup node backend/src/database/backup.ts backup; else echo "SKIP  Backups are not set up (BACKUP_KEY)"; fi

echo; [ $fails = 0 ] && echo "All automatic checks passed. Finish the manual checks in docs/deployment-verification.md." || echo "$fails check(s) failed."
exit $((fails > 0))
