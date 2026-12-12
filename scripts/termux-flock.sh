#!/data/data/com.termux/files/usr/bin/sh
# Flock on Termux: one shared folder for app data and engines.
# Termux and the downloaded Flock app both look in this folder, so an
# engine installed here once is found again on every later start.
# Run it:  sh scripts/termux-flock.sh
set -eu

# Keep this script itself new: get the newest copy, then restart with it.
if [ "${FLOCK_UPDATED:-}" != "1" ] && [ -f "$HOME/termux-flock.sh" ] && command -v curl >/dev/null 2>&1; then
  if curl -fsSL https://raw.githubusercontent.com/syedibraheemshah26-lgtm/flock/main/scripts/termux-flock.sh -o "$HOME/termux-flock.sh.new" 2>/dev/null; then
    mv "$HOME/termux-flock.sh.new" "$HOME/termux-flock.sh"
    export FLOCK_UPDATED=1
    exec sh "$HOME/termux-flock.sh"
  fi
  rm -f "$HOME/termux-flock.sh.new"
fi

APP="$HOME/flock"
ENGINES="$HOME/.flock/engines"
mkdir -p "$APP" "$ENGINES"
if [ ! -f "$ENGINES/package.json" ]; then
  printf '{\n  "name": "flock-engines",\n  "private": true,\n  "version": "0.0.0"\n}\n' > "$ENGINES/package.json"
fi

# Node + npm (npm comes with Node in Termux, so this script uses npm only).
# Node must really run, not just exist: it can stop with a "cannot locate
# symbol" error when its C++ library is older than Node. Reinstall both.
# (No full 'pkg upgrade': that upgrades every package and takes a long time.)
if ! node --version >/dev/null 2>&1; then
  echo "Fixing Node (reinstall, about 1 minute)..."
  pkg install -y libc++ >/dev/null 2>&1 || true
  pkg reinstall -y nodejs npm >/dev/null 2>&1 || pkg install -y nodejs npm >/dev/null 2>&1 || true
fi
if ! node --version >/dev/null 2>&1; then
  echo "Node still does not run. Run this once by hand, then start again:"
  echo "  pkg upgrade -y"
  echo "  pkg reinstall -y nodejs npm"
  exit 1
fi

# Graphify (the project map) needs Python. Install it here once, so the app
# never stops to ask, and an engine install never fails on a missing Python.
if ! command -v python3 >/dev/null 2>&1 && ! command -v python >/dev/null 2>&1; then
  echo "Installing Python (needed for the project map)..."
  pkg install -y python || echo "Python did not install. The rest of Flock still works."
fi

# Short start: type flock and it runs this script. Termux already has a
# system program called flock, so this is a shell shortcut, not a new file.
# It goes into every shell start file: Termux may start bash as a login
# shell (reads .bash_profile), as a normal shell (reads .bashrc), or zsh.
SHORTCUT='flock() { sh "$HOME/termux-flock.sh"; }'
for rc_file in "$HOME/.bashrc" "$HOME/.bash_profile" "$HOME/.zshrc" "$HOME/.profile"; do
  case "$rc_file" in
    *.zshrc) [ -f "$rc_file" ] || continue ;;
  esac
  [ -f "$rc_file" ] || : > "$rc_file"
  if ! grep -q "flock() {" "$rc_file" 2>/dev/null; then
    printf '\n%s\n' "$SHORTCUT" >> "$rc_file"
  fi
done
# A login shell reads .bash_profile, not .bashrc. Make it load .bashrc too.
if [ -f "$HOME/.bashrc" ] && ! grep -q '\.bashrc' "$HOME/.bash_profile" 2>/dev/null; then
  printf '\n[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"\n' >> "$HOME/.bash_profile"
fi
# Graphify (the project map) needs Python. Install it here once, so the app
# never stops to ask, and an engine install never fails on a missing Python.
if ! command -v python3 >/dev/null 2>&1 && ! command -v python >/dev/null 2>&1; then
  echo "Installing Python (needed for the project map)..."
  pkg install -y python || echo "Python did not install. The rest of Flock still works."
fi

echo "Shortcut saved. Close Termux completely, open it again, then type: flock"

# App code: get the newest code on every start, then build it.
if [ -d "$APP/.git" ]; then
  echo "Getting the newest Flock..."
  git -C "$APP" pull --ff-only || echo "Could not update Flock. Using the copy on this phone."
elif [ -f "$APP/package.json" ]; then
  echo "Getting the newest Flock..."
  rm -rf "$APP"
  git clone --depth 1 https://github.com/syedibraheemshah26-lgtm/flock.git "$APP"
else
  echo "Getting Flock..."
  rm -rf "$APP"
  git clone --depth 1 https://github.com/syedibraheemshah26-lgtm/flock.git "$APP"
fi
cd "$APP"
if [ ! -f node_modules/.flock-stamp ] || [ package-lock.json -nt node_modules/.flock-stamp ]; then
  echo "Installing app packages..."
  npm install
  touch node_modules/.flock-stamp
fi
echo "Building the app..."
npm run build
npm run build:desktop

# Claude Code 2.1.113 and later is a glibc binary, and Android has no glibc.
# 2.1.112 is the last release that is plain JavaScript, so pin it here.
CLAUDE_VERSION="2.1.112"
CLAUDE_HAVE=$(node -e "try{process.stdout.write(require('$ENGINES/node_modules/@anthropic-ai/claude-code/package.json').version)}catch(e){}" 2>/dev/null)
if [ "$CLAUDE_HAVE" != "$CLAUDE_VERSION" ]; then
  echo "Installing Claude Code $CLAUDE_VERSION (the last version that runs on Android)..."
  (cd "$ENGINES" && npm install --save --no-audit --no-fund "@anthropic-ai/claude-code@$CLAUDE_VERSION")
fi
# An update would replace it with the glibc build, which cannot start here.
export DISABLE_AUTOUPDATER=1

export FLOCK_HOME="$HOME/.flock"
export FLOCK_VAULT="$HOME/.flock/vault"
export FLOCK_RUNTIME_DIR="$ENGINES"
export PATH="$ENGINES/node_modules/.bin:$PATH"
echo "Flock is on http://localhost:${PORT:-3000}"
NODE_ENV=production PORT="${PORT:-3000}" exec node "$APP/dist-server/server.cjs" "$APP"
