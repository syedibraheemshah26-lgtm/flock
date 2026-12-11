#!/data/data/com.termux/files/usr/bin/sh
# Flock on Termux: one shared folder for app data and engines.
# Termux and the downloaded Flock app both look in this folder, so an
# engine installed here once is found again on every later start.
# Run it:  sh scripts/termux-flock.sh
set -eu

APP="$HOME/flock"
ENGINES="$HOME/.flock/engines"
mkdir -p "$APP" "$ENGINES"
if [ ! -f "$ENGINES/package.json" ]; then
  printf '{\n  "name": "flock-engines",\n  "private": true,\n  "version": "0.0.0"\n}\n' > "$ENGINES/package.json"
fi

# Node + npm. (Termux Node 26 has no corepack, so this script uses npm only.)
if ! command -v node >/dev/null 2>&1; then
  echo "Installing Node.js in Termux..."
  pkg update -y && pkg install -y nodejs
fi

# The 'flock' shortcut: later you just type flock and it starts (same script).
PREFIX="${PREFIX:-/data/data/com.termux/files/usr}"
if [ ! -f "$PREFIX/bin/flock" ]; then
  cat > "$PREFIX/bin/flock" <<'EOF'
#!/data/data/com.termux/files/usr/bin/sh
exec sh "$HOME/termux-flock.sh"
EOF
  chmod +x "$PREFIX/bin/flock"
fi

# App code: reuse a clone if it is there, else clone it.
if [ ! -f "$APP/package.json" ]; then
  echo "Getting Flock..."
  rm -rf "$APP"
  git clone --depth 1 https://github.com/syedibraheemshah26-lgtm/flock.git "$APP"
fi
cd "$APP"
if [ ! -d node_modules ]; then
  echo "Installing app packages (one time)..."
  npm install
fi
echo "Building the app..."
npm run build
npm run build:desktop

# Engines: install once, into the shared folder. Later starts skip this.
if [ ! -x "$ENGINES/node_modules/.bin/claude" ] && ! command -v claude >/dev/null 2>&1; then
  echo "Installing Claude Code into $ENGINES (one time)..."
  (cd "$ENGINES" && npm install --save --no-audit --no-fund @anthropic-ai/claude-code)
fi

export FLOCK_HOME="$HOME/.flock"
export FLOCK_VAULT="$HOME/.flock/vault"
export FLOCK_RUNTIME_DIR="$ENGINES"
export PATH="$ENGINES/node_modules/.bin:$PATH"
echo "Flock is on http://localhost:${PORT:-3000}"
NODE_ENV=production PORT="${PORT:-3000}" exec node "$APP/dist-server/server.cjs" "$APP"
