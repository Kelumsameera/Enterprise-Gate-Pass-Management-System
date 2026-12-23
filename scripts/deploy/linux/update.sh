#!/bin/bash
# Puts the newest commit of main on this server. Started every two minutes by gpms-update.timer. Log: /var/log/gpms-deploy.log
#   update.sh             deploy, if there is something new
#   update.sh --migrate   also update the database (a backup is made first). Needed when the log says WAITING
#   update.sh --settings  apply changes in /etc/gpms.env, without a new version
#   update.sh --retry     try again after a failed deployment
set -euo pipefail
HERE=$(dirname "$(readlink -f "$0")"); BASE=/opt/gpms; REPO=$BASE/repo; BUILD=/var/lib/gpms-build
STOPPED=$BASE/stopped; MODE=${1:-}
say() { echo "$(date '+%F %T') $*"; }
exec 9>/run/gpms-update.lock; flock -n 9 || exit 0

git -C $REPO fetch -q origin '+refs/heads/main:refs/heads/main'
target=$(git -C $REPO rev-parse refs/heads/main)
deployed=$(cat $BASE/deployed 2>/dev/null || true)
[ "$target" = "$deployed" ] && [ "$MODE" != --migrate ] && [ "$MODE" != --settings ] && exit 0
[ -z "$MODE" ] && [ "$target" = "$(cat $STOPPED 2>/dev/null || true)" ] && exit 0
# Never go back to an older commit by accident.
if [ -n "$deployed" ] && [ "$target" != "$deployed" ] && git -C $REPO merge-base --is-ancestor "$target" "$deployed"; then exit 0; fi
if [ "$MODE" != --migrate ] && [ "$MODE" != --settings ] && { [ -z "$deployed" ] || ! git -C $REPO diff --quiet "$deployed" "$target" -- backend/src/database/migrate.ts backend/src/database/reference.ts shared/domain.ts; }; then
  echo "$target" > $STOPPED; say "WAITING $target needs a database update. Run: $HERE/update.sh --migrate"; exit 0
fi

new=$BASE/releases/$target; old=$(readlink -f $BASE/current 2>/dev/null || true); switched=
one() { systemd-run --quiet --wait --pipe --collect -p User=gpms -p WorkingDirectory="$new" -p EnvironmentFile="$1" /usr/bin/node-24 "${@:2}" </dev/null; }
healthy() {
  for try in $(seq 40); do
    curl -fsk --max-time 5 -o /dev/null https://127.0.0.1/api/v1/health/ready -H "Host: $NAME" && curl -fsk --max-time 5 -o /dev/null https://127.0.0.1/login -H "Host: $NAME" && return 0
    sleep 3
  done; return 1
}
use() { # use <release folder>
  ln -sfn "$1" $BASE/current.new; mv -T $BASE/current.new $BASE/current
  sed -e "s/\${SERVER_NAME}/$NAME/g" -e '/^ *resolver /d' -e 's#http://api:4000#http://127.0.0.1:4000#' -e 's#http://web:3000#http://127.0.0.1:3000#' \
    -e 's#^    return 301 .*#    location /.well-known/acme-challenge/ { root /var/www/gpms-acme; }\n    location / { return 301 https://$host$request_uri; }#' \
    "$1/infrastructure/nginx/gpms.conf.template" > /etc/nginx/conf.d/gpms.conf
  # The Windows and Android apps, made by apps/build.ps1. Replaced by hand, so a deployment never touches them.
  sed -i 's#^    location /api/ {#    location /downloads/ {\n        root /var/www/gpms-apps; types { application/json json; application/vnd.android.package-archive apk; } default_type application/octet-stream;\n        add_header Cache-Control no-cache always; add_header X-Content-Type-Options nosniff always; add_header Strict-Transport-Security "max-age=31536000" always;\n    }\n&#' /etc/nginx/conf.d/gpms.conf
  # A second address with a port in APP_URL (https://name,https://name:8080) is served too. Plain http on that port is sent to https.
  local port; port=$(sed -nE 's#^APP_URL=.*,https://[^,/:]+:([0-9]+)$#\1#p' /etc/gpms.env)
  [ -z "$port" ] || sed -i "s#^    listen 443 ssl;#&\n    listen $port ssl;\n    error_page 497 =301 https://\$host:$port\$request_uri;#" /etc/nginx/conf.d/gpms.conf
  nginx -t -q; systemctl restart gpms-api gpms-web; systemctl reload-or-restart nginx
}
NAME=$(sed -nE 's#^APP_URL=https://([^,/]+).*#\1#p' /etc/gpms.env)
failed() {
  trap - ERR; set +e; [ "$MODE" != --settings ] || { say "SETTINGS failed (line $1). Correct /etc/gpms.env and run this again."; exit 1; }
  say "FAILED $target (line $1)"; echo "$target" > $STOPPED
  if [ -n "$switched" ] && [ -d "$old" ]; then use "$old"; healthy && say "RESTORED $(basename "$old")"; fi
  [ "$new" = "$old" ] || rm -rf "$new"; rm -rf $BUILD/src; exit 1
}
trap 'failed $LINENO' ERR
if [ "$MODE" = --settings ]; then use "$old"; healthy; say "SETTINGS applied"; exit 0; fi

say "START $target"
if [ ! -f "$new/.complete" ]; then
  rm -rf "$new" $BUILD/src; install -d -o gpmsbuild -g gpmsbuild $BUILD/src
  git -C $REPO archive "$target" | tar x -C $BUILD/src --no-same-owner; chown -R gpmsbuild: $BUILD/src
  # The build runs as a user that can read no settings or keys.
  (cd $BUILD/src; runuser -u gpmsbuild -- env HOME=$BUILD PATH="$HERE/bin:/usr/bin:/bin" NEXT_TELEMETRY_DISABLED=1 bash -euc '
    npm ci --no-audit --no-fund --loglevel=error
    BUILD_STANDALONE=1 API_ORIGIN=http://127.0.0.1:4000 NODE_OPTIONS=--max-old-space-size=1536 npm run build
    npm ci --omit=dev -w backend --no-audit --no-fund --loglevel=error')
  mkdir "$new"
  cp -a $BUILD/src/{package.json,backend,shared,docs,infrastructure,node_modules} "$new/"
  cp -a $BUILD/src/frontend/.next/standalone "$new/web"; cp -a $BUILD/src/frontend/.next/static "$new/web/frontend/.next/static"
  chown -R root: "$new"; chmod -R go-w,a+rX "$new"; restorecon -R "$new"; touch "$new/.complete"; rm -rf $BUILD/src
fi
if [ "$MODE" = --migrate ]; then
  if [ -n "$deployed" ]; then systemctl start gpms-backup; fi
  one /etc/gpms-owner.env backend/src/database/migrate.ts
  one /etc/gpms-owner.env backend/src/database/local-accounts.ts
  one /etc/gpms.env backend/src/database/check.ts
fi
switched=1; use "$new"; healthy
echo "$target" > $BASE/deployed; rm -f $STOPPED
# Keep the release before this one, for a quick return.
for d in $BASE/releases/*; do [ "$d" = "$new" ] || [ "$d" = "$old" ] || rm -rf "$d"; done
say "DONE $target"
