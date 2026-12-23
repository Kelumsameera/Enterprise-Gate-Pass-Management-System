#!/bin/bash
# First installation on AlmaLinux/RHEL 10 without Docker: Node.js, MongoDB and nginx as normal services. Safe to run again.
# Run as root:  /opt/gpms-deploy/setup.sh <public address>
# Passwords and keys are made here at random, written only to /etc/gpms*.env, and never shown.
set -euo pipefail
ADDRESS=${1:?public address}; HERE=$(dirname "$(readlink -f "$0")")
REPO=https://github.com/Kelumsameera/Enterprise-Gate-Pass-Management-System.git
step() { echo "== $(date +%T) $*"; }

step swap
if [ -z "$(swapon --noheadings)" ]; then
  dd if=/dev/zero of=/swapfile bs=1M count=4096 status=none; chmod 600 /swapfile; mkswap -q /swapfile; swapon /swapfile
fi
[ ! -f /swapfile ] || grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap defaults 0 0' >> /etc/fstab

step packages
if [ ! -f /etc/yum.repos.d/mongodb-org-8.0.repo ]; then
  printf '%s\n' '[mongodb-org-8.0]' 'name=MongoDB' 'baseurl=https://repo.mongodb.org/yum/redhat/10/mongodb-org/8.0/x86_64/' 'gpgcheck=1' 'enabled=1' 'gpgkey=https://pgp.mongodb.com/server-8.0.asc' > /etc/yum.repos.d/mongodb-org-8.0.repo
fi
dnf install -yq nodejs24 nodejs24-npm nginx nftables git openssl policycoreutils-python-utils mongodb-org-server mongodb-mongosh
mkdir -p "$HERE/bin"; ln -sf "$(command -v node-24)" "$HERE/bin/node"; ln -sf "$(command -v npm-24)" "$HERE/bin/npm"
id gpms >/dev/null 2>&1 || useradd --system --home /var/lib/gpms --shell /usr/sbin/nologin gpms
id gpmsbuild >/dev/null 2>&1 || useradd --system --home /var/lib/gpms-build --shell /usr/sbin/nologin gpmsbuild
install -d -o gpms -g gpms -m 750 /var/lib/gpms /var/lib/gpms/backups /var/lib/gpms/archives
install -d -o gpmsbuild -g gpmsbuild -m 755 /var/lib/gpms-build
install -d /opt/gpms /opt/gpms/releases

step settings
umask 077
if [ ! -f /etc/gpms.env ]; then
  tail='@localhost:27017/?replicaSet=gpms&authSource=admin&tls=true&tlsCAFile=/etc/gpms-db/ca.pem'
  app="mongodb://gpms_app:$(openssl rand -hex 24)$tail"; backup="mongodb://gpms_backup:$(openssl rand -hex 24)$tail"
  common="NODE_ENV=production
APP_URL=https://$ADDRESS
APP_KEY=$(openssl rand -base64 32)"
  cat > /etc/gpms-owner.env <<ENV
$common
MONGODB_URI=mongodb://gpms_owner:$(openssl rand -hex 24)$tail
MONGODB_APP_URI=$app
MONGODB_BACKUP_URI=$backup
ENV
  cat > /etc/gpms-backup.env <<ENV
$common
MONGODB_URI=$backup
BACKUP_KEY=$(openssl rand -base64 32)
BACKUP_DIR=/var/lib/gpms/backups
BACKUP_KEEP_DAYS=30
ENV
  cat > /etc/gpms.env <<ENV
$common
MONGODB_URI=$app
DEPLOYMENT_MODE=local
TRUST_PROXY=1
SMTP_URL=
MAIL_FROM=
ENV
fi
if [ ! -f /etc/nginx/certs/fullchain.pem ]; then
  install -d -m 700 /etc/nginx/certs
  openssl req -x509 -newkey rsa:3072 -nodes -days 397 -subj "/CN=$ADDRESS" -addext "subjectAltName=IP:$ADDRESS" -keyout /etc/nginx/certs/privkey.pem -out /etc/nginx/certs/fullchain.pem 2>/dev/null
fi

step database
if [ ! -f /etc/gpms-db/server.pem ]; then
  install -d -m 755 /etc/gpms-db; cd /etc/gpms-db
  openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -subj /CN=localhost -addext subjectAltName=DNS:localhost -keyout private.key -out ca.pem 2>/dev/null
  openssl rand -base64 96 | tr -d '\n' > replica.key
  cat private.key ca.pem > server.pem; rm private.key
  chown mongod:mongod server.pem replica.key; chmod 400 server.pem replica.key; chmod 644 ca.pem; cd /
fi
[ -f /etc/mongod.conf.original ] || cp -p /etc/mongod.conf /etc/mongod.conf.original
cat > /etc/mongod.conf <<'CONF'
# Written by /opt/gpms-deploy/setup.sh. Only programs on this server can connect, over TLS and with a password.
systemLog: { destination: file, logAppend: true, path: /var/log/mongodb/mongod.log }
storage: { dbPath: /var/lib/mongo, wiredTiger: { engineConfig: { cacheSizeGB: 0.25 } } }
net:
  port: 27017
  bindIp: 127.0.0.1
  tls: { mode: requireTLS, certificateKeyFile: /etc/gpms-db/server.pem, CAFile: /etc/gpms-db/ca.pem, allowConnectionsWithoutCertificates: true }
security: { authorization: enabled, keyFile: /etc/gpms-db/replica.key }
replication: { replSetName: gpms }
CONF
chmod 644 /etc/mongod.conf
restorecon -R /etc/gpms-db /etc/mongod.conf
systemctl enable -q mongod; systemctl restart mongod
SH=(mongosh --quiet --host localhost --tls --tlsCAFile /etc/gpms-db/ca.pem)
for try in $(seq 30); do
  "${SH[@]}" --eval 'db.hello().ok' >/dev/null 2>&1 && break
  [ "$try" = 30 ] && { echo 'MongoDB does not answer'; exit 1; }; sleep 2
done
owner=$(sed -nE 's#^MONGODB_URI=mongodb://gpms_owner:([0-9a-f]{48})@.*#\1#p' /etc/gpms-owner.env); [ -n "$owner" ]
js=$(mktemp); cat > "$js" <<JS
try { rs.initiate({ _id: 'gpms', members: [{ _id: 0, host: 'localhost:27017' }] }) } catch (e) { if (![13, 23].includes(e.code)) throw e }
for (let i = 0; !db.hello().isWritablePrimary; i++) { if (i > 60) throw new Error('MongoDB is not ready'); sleep(1000) }
try { db.getSiblingDB('admin').createUser({ user: 'gpms_owner', pwd: '$owner', roles: ['root'] }) } catch (e) { if (e.code !== 13) throw e }
JS
r=0; "${SH[@]}" --file "$js" || r=$?; rm -f "$js"; [ $r = 0 ]

step services
umask 022
common='User=gpms
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true'
cat > /etc/systemd/system/gpms-api.service <<UNIT
[Unit]
Description=Gate Pass API
After=network-online.target mongod.service
Wants=network-online.target mongod.service
[Service]
$common
WorkingDirectory=/opt/gpms/current
EnvironmentFile=/etc/gpms.env
ExecStart=/usr/bin/node-24 --max-old-space-size=192 backend/src/server.ts
[Install]
WantedBy=multi-user.target
UNIT
cat > /etc/systemd/system/gpms-web.service <<UNIT
[Unit]
Description=Gate Pass web pages
After=network.target
[Service]
$common
WorkingDirectory=/opt/gpms/current/web
Environment=NODE_ENV=production PORT=3000 HOSTNAME=127.0.0.1 NEXT_TELEMETRY_DISABLED=1
ExecStart=/usr/bin/node-24 --max-old-space-size=192 frontend/server.js
[Install]
WantedBy=multi-user.target
UNIT
cat > /etc/systemd/system/gpms-backup.service <<'UNIT'
[Unit]
Description=Gate Pass encrypted backup
After=mongod.service
[Service]
Type=oneshot
User=gpms
WorkingDirectory=/opt/gpms/current
EnvironmentFile=/etc/gpms-backup.env
ExecStart=/usr/bin/node-24 backend/src/database/backup.ts backup
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/gpms
UNIT
cat > /etc/systemd/system/gpms-backup.timer <<'UNIT'
[Unit]
Description=Gate Pass backup every day
[Timer]
OnCalendar=*-*-* 20:30:00 UTC
Persistent=true
[Install]
WantedBy=timers.target
UNIT
# A build uses much memory and processor time, so every other service goes first.
cat > /etc/systemd/system/gpms-update.service <<UNIT
[Unit]
Description=Gate Pass deployment of the newest commit
After=network-online.target mongod.service
[Service]
Type=oneshot
ExecStart=$HERE/update.sh
StandardOutput=append:/var/log/gpms-deploy.log
StandardError=append:/var/log/gpms-deploy.log
TimeoutStartSec=90min
Nice=15
CPUWeight=10
IOWeight=10
OOMScoreAdjust=800
UNIT
cat > /etc/systemd/system/gpms-update.timer <<'UNIT'
[Unit]
Description=Look for a new Gate Pass commit every two minutes
[Timer]
OnBootSec=3min
OnUnitInactiveSec=2min
[Install]
WantedBy=timers.target
UNIT
# The API listens on every address; only nginx on this server may reach it.
cat > /etc/gpms-firewall.nft <<'NFT'
table inet gpms
delete table inet gpms
table inet gpms {
  chain input { type filter hook input priority filter; policy accept; iifname != "lo" tcp dport { 3000, 4000, 27017 } drop; }
}
NFT
cat > /etc/systemd/system/gpms-firewall.service <<'UNIT'
[Unit]
Description=Keep the inner Gate Pass ports closed to the network
Before=gpms-api.service gpms-web.service
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f /etc/gpms-firewall.nft
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable -q gpms-firewall gpms-api gpms-web nginx; systemctl restart gpms-firewall
setsebool -P httpd_can_network_connect 1
[ -d /opt/gpms/repo ] || git clone -q --bare "$REPO" /opt/gpms/repo

step deploy
"$HERE/update.sh" --migrate
systemctl enable -q --now gpms-backup.timer gpms-update.timer
step ready
