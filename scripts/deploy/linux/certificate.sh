#!/bin/bash
# A trusted certificate from Let's Encrypt for the server's public IP address. Run once as root, after setup.sh:
#   /opt/gpms-deploy/certificate.sh <public address>       This accepts the Let's Encrypt terms of service.
# Such certificates last about 6 days, so gpms-certificate.timer looks twice a day. Port 80 must stay open to the internet.
set -euo pipefail
ADDRESS=${1:?public address}; HERE=$(dirname "$(readlink -f "$0")"); CERTBOT=$HERE/certbot/bin/certbot; WEB=/var/www/gpms-acme
[ -x "$CERTBOT" ] || { python3 -m venv "$HERE/certbot"; "$HERE/certbot/bin/pip" install -q --disable-pip-version-check certbot; }
install -d -m 755 /var/www $WEB; restorecon -R /var/www
cat > "$HERE/use-certificate.sh" <<'HOOK'
#!/bin/bash
# Started by Certbot after every new certificate.
set -euo pipefail
install -m 600 "$RENEWED_LINEAGE/privkey.pem" /etc/nginx/certs/privkey.pem
install -m 600 "$RENEWED_LINEAGE/fullchain.pem" /etc/nginx/certs/fullchain.pem
restorecon -R /etc/nginx/certs; nginx -t -q; systemctl reload nginx
HOOK
chmod 755 "$HERE/use-certificate.sh"
get=("$CERTBOT" certonly --non-interactive --agree-tos --register-unsafely-without-email --webroot -w $WEB --ip-address "$ADDRESS" --cert-name gpms --required-profile shortlived)
"${get[@]}" --dry-run
"${get[@]}" --deploy-hook "$HERE/use-certificate.sh"
cat > /etc/systemd/system/gpms-certificate.service <<UNIT
[Unit]
Description=Renew the Gate Pass certificate when it is due
After=network-online.target
Wants=network-online.target
[Service]
Type=oneshot
ExecStart=$CERTBOT renew --non-interactive --quiet
UNIT
cat > /etc/systemd/system/gpms-certificate.timer <<'UNIT'
[Unit]
Description=Look twice a day whether the Gate Pass certificate must be renewed
[Timer]
OnCalendar=*-*-* 03,15:00:00
RandomizedDelaySec=1h
Persistent=true
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload; systemctl enable -q --now gpms-certificate.timer
