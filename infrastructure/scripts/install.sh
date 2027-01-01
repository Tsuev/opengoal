#!/usr/bin/env bash
# Idempotent initial setup for OpenGoal on Ubuntu/Debian.
# Safe to re-run: never overwrites existing .env, SQLite data, VAPID keys or sessions.
set -euo pipefail

if [ "${EUID:-$(id -u)}" -ne 0 ]; then
  echo "Run as root: sudo APP_DOMAIN=opengoal.alwib.ru DEPLOY_USER=qarimansur bash install.sh" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INFRA_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
APP_DOMAIN="${APP_DOMAIN:-opengoal.alwib.ru}"
APP_URL="${APP_URL:-https://${APP_DOMAIN}}"
DEPLOY_USER="${DEPLOY_USER:-${SUDO_USER:-root}}"
BASE=/var/www/opengoal
ENV_FILE="$BASE/shared/.env"
SERVICE_NAME=opengoal
SITE_NAME=opengoal
LETSENCRYPT_EMAIL="${LETSENCRYPT_EMAIL:-admin@${APP_DOMAIN}}"

echo "== OpenGoal initial setup =="
echo "Domain: $APP_DOMAIN"
echo "App URL: $APP_URL"
echo "Deploy user: $DEPLOY_USER"

export DEBIAN_FRONTEND=noninteractive
apt_update_needed=0
need_pkg() {
  dpkg -s "$1" >/dev/null 2>&1 || return 0
  return 1
}
packages=()
for pkg in curl ca-certificates nginx certbot python3-certbot-nginx rsync; do
  if need_pkg "$pkg"; then packages+=("$pkg"); fi
done
if [ "${#packages[@]}" -gt 0 ]; then
  echo "Installing packages: ${packages[*]}"
  apt-get update -qq
  apt-get install -y -qq "${packages[@]}"
fi

# --- Node.js check ---
NODE_BIN=""
if [ -x /opt/node/bin/node ]; then
  NODE_BIN=/opt/node/bin/node
elif command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
fi
if [ -n "$NODE_BIN" ]; then
  NODE_MAJOR="$("$NODE_BIN" -p 'process.versions.node.split(".")[0]')"
else
  NODE_MAJOR=0
fi
if [ "${NODE_MAJOR:-0}" -lt 20 ]; then
  echo "Node.js >= 20 is required (found: ${NODE_BIN:-none}). Installing Node.js 22 via NodeSource..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y -qq nodejs
  NODE_BIN="$(command -v node)"
  NODE_MAJOR="$("$NODE_BIN" -p 'process.versions.node.split(".")[0]')"
fi
echo "Node.js: $("$NODE_BIN" -v) ($NODE_BIN)"

# --- Application user ---
if ! id -u opengoal >/dev/null 2>&1; then
  useradd --system --home-dir "$BASE" --shell /usr/sbin/nologin opengoal
fi
if [ "$DEPLOY_USER" != "root" ] && id -u "$DEPLOY_USER" >/dev/null 2>&1; then
  usermod -aG opengoal "$DEPLOY_USER" || true
fi

# --- Directories & permissions ---
install -d -m 755 -o "$DEPLOY_USER" -g opengoal "$BASE"
install -d -m 2775 -o "$DEPLOY_USER" -g opengoal "$BASE/releases"
install -d -m 2775 -o "$DEPLOY_USER" -g opengoal "$BASE/shared"
install -d -m 750 -o opengoal -g opengoal "$BASE/shared/logs"
install -d -m 755 -o "$DEPLOY_USER" -g opengoal "$BASE/shared/acme"
install -d -m 2775 -o "$DEPLOY_USER" -g opengoal "$BASE/incoming"
if [ ! -f "$BASE/shared/opengoal.sqlite" ]; then
  install -m 660 -o opengoal -g opengoal /dev/null "$BASE/shared/opengoal.sqlite"
fi
chown opengoal:opengoal "$BASE/shared/opengoal.sqlite"
chmod 660 "$BASE/shared/opengoal.sqlite"

# --- .env (create once; never overwrite) ---
generate_vapid() {
  "$NODE_BIN" - <<'NODE'
const { generateKeyPairSync } = require('node:crypto');
const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const pub = publicKey.export({ format: 'jwk' });
const priv = privateKey.export({ format: 'jwk' });
const x = Buffer.from(pub.x, 'base64url');
const y = Buffer.from(pub.y, 'base64url');
const raw = Buffer.concat([Buffer.from([0x04]), x, y]).toString('base64url');
process.stdout.write(raw + '\n' + priv.d + '\n');
NODE
}

if [ ! -f "$ENV_FILE" ]; then
  echo "Creating $ENV_FILE"
  SESSION_SECRET="$(openssl rand -hex 32)"
  VAPID_OUT="$(generate_vapid)"
  VAPID_PUBLIC="$(printf '%s\n' "$VAPID_OUT" | sed -n '1p')"
  VAPID_PRIVATE="$(printf '%s\n' "$VAPID_OUT" | sed -n '2p')"
  AUTH_USER="${AUTH_USERNAME:-owner}"
  AUTH_HASH="${AUTH_PASSWORD_HASH:-}"
  cat > "$ENV_FILE" <<EOF
NODE_ENV=production
PORT=3100
HOST=127.0.0.1
APP_URL=$APP_URL
TZ=Europe/Moscow

DATABASE_PATH=$BASE/shared/opengoal.sqlite

AUTH_USERNAME=$AUTH_USER
AUTH_PASSWORD_HASH=$AUTH_HASH
SESSION_SECRET=$SESSION_SECRET

DEEPSEEK_API_KEY=${DEEPSEEK_API_KEY:-}
DEEPSEEK_BASE_URL=${DEEPSEEK_BASE_URL:-https://api.deepseek.com}
DEEPSEEK_MODEL=${DEEPSEEK_MODEL:-deepseek-flash}
DEEPSEEK_DISABLE_THINKING=true

VAPID_PUBLIC_KEY=$VAPID_PUBLIC
VAPID_PRIVATE_KEY=$VAPID_PRIVATE
VAPID_SUBJECT=mailto:$LETSENCRYPT_EMAIL

LOG_LEVEL=warn
LOG_DIRECTORY=$BASE/shared/logs
LOG_MAX_TOTAL_BYTES=5242880
EOF
  chown root:opengoal "$ENV_FILE"
  chmod 640 "$ENV_FILE"
else
  echo "Keeping existing $ENV_FILE (not overwritten)"
  chown root:opengoal "$ENV_FILE"
  chmod 640 "$ENV_FILE"
fi

# --- Password hash helper ---
cat > /usr/local/bin/opengoal-hash-password <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
NODE=/opt/node/bin/node
[ -x "$NODE" ] || NODE="$(command -v node)"
CLI=/var/www/opengoal/current/backend/dist/cli/hash-password.js
if [ ! -f "$CLI" ]; then
  echo "Сначала задеплойте приложение (current/backend), затем повторите команду." >&2
  exit 1
fi
exec "$NODE" "$CLI" "$@"
EOF
chmod 755 /usr/local/bin/opengoal-hash-password

# --- systemd ---
SERVICE_TMP="$(mktemp)"
sed "s|__NODE_BIN__|$NODE_BIN|g" "$INFRA_DIR/systemd/opengoal.service" > "$SERVICE_TMP"
install -m 644 "$SERVICE_TMP" "/etc/systemd/system/${SERVICE_NAME}.service"
rm -f "$SERVICE_TMP"
systemctl daemon-reload
systemctl enable "$SERVICE_NAME" >/dev/null 2>&1 || true
if [ -e "$BASE/current/backend/dist/index.js" ]; then
  systemctl restart "$SERVICE_NAME"
fi

# --- Nginx + HTTPS ---
if [ -z "${NGINX_LISTEN_PORT:-}" ]; then
  if ss -ltn 2>/dev/null | awk '{print $4}' | grep -qE ':443$' && ! ss -ltnp 2>/dev/null | grep ':443 ' | grep -q nginx; then
    NGINX_LISTEN_PORT=8444
  else
    NGINX_LISTEN_PORT=443
  fi
fi
SITE_AVAILABLE="/etc/nginx/sites-available/${SITE_NAME}"
SITE_ENABLED="/etc/nginx/sites-enabled/${SITE_NAME}"
CERT_FULL="/etc/letsencrypt/live/${APP_DOMAIN}/fullchain.pem"

write_http_site() {
  cat > "$SITE_AVAILABLE" <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name ${APP_DOMAIN};
    location ^~ /.well-known/acme-challenge/ {
        root ${BASE}/shared/acme;
        default_type text/plain;
    }
    location / {
        return 301 https://\$host\$request_uri;
    }
}
EOF
  ln -sfn "$SITE_AVAILABLE" "$SITE_ENABLED"
  nginx -t
  systemctl reload nginx
}

if [ ! -f "$CERT_FULL" ]; then
  echo "Requesting Let's Encrypt certificate for $APP_DOMAIN via webroot..."
  write_http_site
  certbot certonly --webroot -w "$BASE/shared/acme" -d "$APP_DOMAIN" \
    --non-interactive --agree-tos --email "$LETSENCRYPT_EMAIL" --keep-until-expiring
fi

write_ssl_site() {
  sed -e "s|__DOMAIN__|${APP_DOMAIN}|g" -e "s|__LISTEN_PORT__|${NGINX_LISTEN_PORT}|g" \
    "$INFRA_DIR/nginx/opengoal.conf.template" > "$SITE_AVAILABLE"
  ln -sfn "$SITE_AVAILABLE" "$SITE_ENABLED"
  nginx -t
  systemctl reload nginx
}
write_ssl_site

echo
echo "Готово."
echo "Домен: $APP_URL (nginx слушает :$NGINX_LISTEN_PORT)"
echo "Сервис: systemctl status $SERVICE_NAME"
echo "Пароль: sudo opengoal-hash-password  →  вставить хеш в AUTH_PASSWORD_HASH в $ENV_FILE, затем systemctl restart $SERVICE_NAME"
echo "Деплой: push в main запускает GitHub Actions."
