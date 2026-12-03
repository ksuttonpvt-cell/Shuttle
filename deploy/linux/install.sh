#!/usr/bin/env bash
# Turas Lúbtha on a Linux server (Ubuntu / Debian, or any Linux with systemd).
#
# Two ways to install:
#
#   The owner's server (from the code on GitHub; updates come from GitHub):
#     sudo bash install.sh --git https://github.com/<owner>/<repo>.git
#
#   A business's own server (with a license from Turas Lúbtha; signed updates, no access to the code):
#     curl -fsSL https://turaslubtha.com/api/releases/install.sh | sudo bash -s -- --license tll_… --from https://turaslubtha.com
#
# Options:
#   --dir /opt/turas-lubtha   where it's installed (data/ and .env live there too)
#   --user turas              the system user it runs as (made if missing)
#   --port 3000               the website's port (Shuttle Control uses 3001, this server only)
#   --branch main             (git) which branch to follow
#   --no-service              install only; don't set up the systemd service (tests, containers)
#   --no-node-install         don't install Node.js automatically if it's missing or too old
#   --takeover CODE           (license) this is the backup server: picks up its settings from the
#                             shuttle PC with the one-time code from Admin → Server → Backup server
#
# Running it again updates the code and keeps data/ and .env.
set -euo pipefail

DIR=/opt/turas-lubtha; RUN_USER=turas; PORT=3000; BRANCH=main
MODE=""; GIT_URL=""; LICENSE=""; FROM=""; SERVICE=1; NODE_INSTALL=1; TAKEOVER=""
say()  { printf '\n  %s\n' "$*"; }
fail() { printf '\n  PROBLEM: %s\n\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --git) MODE=git; GIT_URL="${2:-}"; shift 2 ;;
    --license) MODE=license; LICENSE="${2:-}"; shift 2 ;;
    --from) FROM="${2%/}"; shift 2 ;;
    --dir) DIR="${2:-}"; shift 2 ;;
    --user) RUN_USER="${2:-}"; shift 2 ;;
    --port) PORT="${2:-}"; shift 2 ;;
    --branch) BRANCH="${2:-}"; shift 2 ;;
    --no-service) SERVICE=0; shift ;;
    --no-node-install) NODE_INSTALL=0; shift ;;
    --takeover) TAKEOVER="${2:-}"; shift 2 ;;
    -h|--help) sed -n '2,24p' "$0" 2>/dev/null || true; exit 0 ;;
    *) fail "Unknown option: $1 (see --help)" ;;
  esac
done

[ -n "$MODE" ] || fail "Use --git <repository URL> (the owner's server) or --license <key> --from <address> (a business's own server)."
[ "$MODE" != license ] || { [ -n "$LICENSE" ] && [ -n "$FROM" ]; } || fail "--license needs the key and --from https://turaslubtha.com"
[[ "$PORT" =~ ^[0-9]+$ ]] || fail "--port must be a number."
[ -z "$TAKEOVER" ] || [ "$MODE" = license ] || fail "--takeover goes with --license and --from (copy the whole command from the Server page)."
[[ -z "$TAKEOVER" || "$TAKEOVER" =~ ^[A-Za-z0-9_-]{8,64}$ ]] || fail "That --takeover code doesn't look right. Copy the whole command again from the Server page."
AS_ROOT=0; [ "$(id -u)" = 0 ] && AS_ROOT=1
[ "$SERVICE" = 0 ] || [ "$AS_ROOT" = 1 ] || fail "Run it with sudo (it sets up a system service), or add --no-service."

# ---------- what it needs ----------
node_ok() { command -v node >/dev/null 2>&1 && node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)"; }
if ! node_ok; then
  if [ "$NODE_INSTALL" = 1 ] && [ "$AS_ROOT" = 1 ] && command -v apt-get >/dev/null 2>&1; then
    say "Installing Node.js 22 (from NodeSource)..."
    apt-get update -qq && apt-get install -y -qq ca-certificates curl gnupg >/dev/null
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
    apt-get install -y -qq nodejs >/dev/null
  fi
  node_ok || fail "Node.js 22.13 or newer is needed. Install it from https://nodejs.org (or your system's packages), then run this again."
fi
for c in npm tar curl; do command -v "$c" >/dev/null 2>&1 || fail "'$c' is missing. Install it (for example: sudo apt-get install -y $c) and run this again."; done
[ "$MODE" != git ] || command -v git >/dev/null 2>&1 || fail "git is missing. Install it (sudo apt-get install -y git) and run this again."

if [ "$AS_ROOT" = 1 ] && ! id "$RUN_USER" >/dev/null 2>&1; then
  say "Making the system user '$RUN_USER'..."
  useradd --system --create-home --home-dir "/var/lib/$RUN_USER" --shell /usr/sbin/nologin "$RUN_USER"
fi
mkdir -p "$DIR"
cd "$DIR"

# ---------- the code ----------
if [ "$MODE" = git ]; then
  if [ -d .git ]; then
    say "Updating the code from GitHub..."
    git fetch --quiet origin "$BRANCH" && git merge --ff-only --quiet "origin/$BRANCH"
  else
    [ -z "$(ls -A . 2>/dev/null | grep -v -e '^data$' -e '^\.env$')" ] || fail "$DIR already has files in it. Pick an empty folder with --dir."
    say "Getting the code from GitHub..."
    tmp="$(mktemp -d)"; git clone --quiet --branch "$BRANCH" "$GIT_URL" "$tmp/code"
    cp -a "$tmp/code/." "$DIR/"; rm -rf "$tmp"
  fi
else
  say "Asking Turas Lúbtha for the newest version..."
  tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
  curl -fsS "$FROM/api/releases/key" -o "$tmp/key.json" || fail "Couldn't reach $FROM."
  code=$(curl -sS -o "$tmp/latest.json" -w '%{http_code}' -H "Authorization: Bearer $LICENSE" "$FROM/api/releases/latest") || fail "Couldn't reach $FROM."
  [ "$code" = 200 ] || fail "Turas Lúbtha said no ($code): $(cat "$tmp/latest.json")"
  url=$(node -e "const r=require('$tmp/latest.json'); if(!r.commit){console.error('No release is available yet.');process.exit(1)} process.stdout.write(r.url)")
  curl -fsS -H "Authorization: Bearer $LICENSE" "$FROM$url" -o "$tmp/release.tar.gz" || fail "The download failed."
  # The hash and signature are checked here, before anything is unpacked into the install folder.
  RELEASE_KEY=$(node - "$tmp" <<'NODE'
const fs = require('fs'); const crypto = require('crypto'); const dir = process.argv[2];
const r = JSON.parse(fs.readFileSync(`${dir}/latest.json`, 'utf8')); const key = JSON.parse(fs.readFileSync(`${dir}/key.json`, 'utf8')).key;
const buf = fs.readFileSync(`${dir}/release.tar.gz`);
if (buf.length !== r.size || crypto.createHash('sha256').update(buf).digest('hex') !== r.sha256) { console.error('The download was damaged (hash mismatch).'); process.exit(1); }
const pub = crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(key, 'base64')]), format: 'der', type: 'spki' });
if (!crypto.verify(null, Buffer.from(`turas-release|${r.commit}|${r.version}|${r.sha256}|${r.size}`), pub, Buffer.from(r.signature, 'base64'))) { console.error('The signature does not match.'); process.exit(1); }
process.stdout.write(key);
NODE
) || fail "The new version didn't pass its checks, so nothing was installed."
  VERSION=$(node -e "process.stdout.write(require('$tmp/latest.json').version)")
  say "Installing Turas Lúbtha $VERSION..."
  mkdir -p "$tmp/new" && tar -xzf "$tmp/release.tar.gz" -C "$tmp/new"
  cp -a "$tmp/new/." "$DIR/"
  mkdir -p "$DIR/data"
  node -e "const r=require('$tmp/latest.json'); require('fs').writeFileSync('$DIR/data/release.json', JSON.stringify({commit:r.commit,version:r.version,date:r.date,installed_at:new Date().toISOString()},null,2))"
fi

# ---------- settings ----------
mkdir -p "$DIR/data"
if [ ! -f .env ]; then
  say "Writing .env (your settings)..."
  { echo "# Turas Lúbtha settings. See .env.example for everything you can set."
    echo "PORT=$PORT"
    if [ "$MODE" = license ]; then
      echo "TURAS_UPDATE_URL=$FROM"
      echo "TURAS_LICENSE_KEY=$LICENSE"
      echo "TURAS_RELEASE_KEY=$RELEASE_KEY"
    fi
  } > .env
elif [ "$MODE" = license ]; then
  # Keep their settings; make sure the update settings are there and current.
  for kv in "TURAS_UPDATE_URL=$FROM" "TURAS_LICENSE_KEY=$LICENSE" "TURAS_RELEASE_KEY=$RELEASE_KEY"; do
    k="${kv%%=*}"; grep -v "^$k=" .env > .env.tmp || true; echo "$kv" >> .env.tmp; mv .env.tmp .env
  done
fi
chmod 600 .env

# ---------- the backup server (takeover) ----------
if [ -n "$TAKEOVER" ]; then
  say "Picking up the backup server's settings from the shuttle PC..."
  tk="$(mktemp)"
  code=$(curl -sS -o "$tk" -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d "{\"code\":\"$TAKEOVER\"}" "$FROM/_takeover/join") || fail "Couldn't reach $FROM."
  [ "$code" = 200 ] || { msg=$(cat "$tk"); rm -f "$tk"; fail "The shuttle PC said no ($code): $msg"; }
  node - "$tk" "$DIR" <<'NODE' || { rm -f "$tk"; fail "The settings from the shuttle PC didn't look right."; }
const fs = require('fs'); const [file, dir] = process.argv.slice(2);
const got = JSON.parse(fs.readFileSync(file, 'utf8'));
if (!got.config || got.config.me !== 'cloud' || !/^eyJ/.test(got.tunnel_token || '')) process.exit(1);
fs.writeFileSync(`${dir}/data/takeover.json`, JSON.stringify(got.config, null, 2), { mode: 0o600 });
const env = fs.readFileSync(`${dir}/.env`, 'utf8').split('\n').filter((l) => l && !/^CLOUDFLARE_TUNNEL_TOKEN=/.test(l));
env.push(`CLOUDFLARE_TUNNEL_TOKEN=${got.tunnel_token}`);
fs.writeFileSync(`${dir}/.env`, `${env.join('\n')}\n`, { mode: 0o600 });
NODE
  rm -f "$tk"
  say "This is the backup server: it keeps a copy of the shuttle and takes over if the PC goes down."
fi

say "Installing the app's parts (a minute or two)..."
npm install --omit=dev --no-audit --no-fund --loglevel=error >/dev/null

if [ "$AS_ROOT" = 1 ]; then chown -R "$RUN_USER:$RUN_USER" "$DIR"; fi

# ---------- the service ----------
if [ "$SERVICE" = 1 ]; then
  command -v systemctl >/dev/null 2>&1 || fail "systemd isn't available here. Start it with: cd $DIR && node src/supervisor.js (or use --no-service)."
  NODE_BIN="$(command -v node)"
  cat > /etc/systemd/system/turas-lubtha.service <<UNIT
[Unit]
Description=Turas Lúbtha (shuttle website, updates and Cloudflare connection)
After=network-online.target
Wants=network-online.target

[Service]
User=$RUN_USER
WorkingDirectory=$DIR
ExecStart=$NODE_BIN src/supervisor.js
Restart=always
RestartSec=5
KillSignal=SIGTERM
TimeoutStopSec=30
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload
  systemctl enable --now turas-lubtha >/dev/null 2>&1 || systemctl restart turas-lubtha
  systemctl restart turas-lubtha
  say "Started. It starts again by itself after a reboot, a crash or an update."
fi

cat <<DONE

  ✅ Turas Lúbtha is installed in $DIR

  Website:          http://<this server>:$PORT  (put it behind Cloudflare; see below)
  Log:              sudo journalctl -u turas-lubtha -f
  Restart / stop:   sudo systemctl restart turas-lubtha   /   sudo systemctl stop turas-lubtha
  Shuttle Control:  only on this server, at http://127.0.0.1:3001. From your computer:
                    ssh -L 3001:127.0.0.1:3001 <you>@<this server>   then open http://127.0.0.1:3001
  Cloudflare:       paste your tunnel token in Shuttle Control (or add CLOUDFLARE_TUNNEL_TOKEN=… to .env
                    and restart); it downloads and runs cloudflared for you.
  First time:       the log shows a setup code; open /setup on your web address and use it.
  Updates:          $( [ "$MODE" = git ] && echo "from GitHub ($BRANCH), checked every 5 minutes" || echo "signed releases from $FROM, checked every 5 minutes" )

DONE
