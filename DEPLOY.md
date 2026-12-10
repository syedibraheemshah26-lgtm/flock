# Get Flock on your devices

Flock is an app you install. The agents, the projects and the vault run on your
own computer. Cloud is optional, and it is only for reaching the app from far away
or for a copy of the data.

| Where | What runs there |
|---|---|
| **Your computer** | The Flock app: the server, the agents, git, the vault |
| **Your phone** | The same app, opened from your computer over Wi-Fi |
| **Cloud (optional)** | A tunnel for access from anywhere, or a copy of the data |

There is no account to make and no sign-up. Nothing is sent anywhere unless you
add an API key or open a tunnel.

---

## Desktop

### Install the ready build

1. Open the Releases page: https://github.com/yuu-san25/morphy/releases
2. Download the file for your system:
   - **Windows**: `Flock Setup x.y.z.exe` → run it.
   - **macOS**: `Flock-x.y.z.dmg` → open, drag Flock to Applications. The build is
     not signed yet, so the first time: right-click the app → **Open** → **Open**.
   - **Linux**: `Flock-x.y.z.AppImage` → `chmod +x` it, then run it.
3. Open **Flock**. It starts its own server on a free local port and shows the app
   in a normal window. No terminal, no browser tab.

Your data lives in the app's data folder:
- Windows: `%APPDATA%\Flock`
- macOS: `~/Library/Application Support/Flock`
- Linux: `~/.config/Flock`

Menu → **File → Show data folder** opens it. The folder holds `vault/` (projects,
chats, notes, cards), `home/` (account sign-ins, model keys, the SQLite copy) and
`flock.log`.

### Build it yourself

Needs Node.js 20 or newer.

```bash
npm install
npm run desktop          # build and open the app
npm run desktop:dist     # build an installer into release/
```

`npm run desktop:dist` makes the installer for the system you run it on. A
Windows `.exe` needs Windows (or Wine), a macOS `.dmg` needs macOS.

### Get installers from GitHub

Push a tag. GitHub builds Windows, macOS and Linux files and keeps them as
artifacts of the run:

```bash
git tag v0.1.0
git push origin v0.1.0
```

Then attach the files to a Release, or add `--publish always` to
`electron-builder` with a `GH_TOKEN` to publish them for you. `.github/workflows/desktop.yml`
holds the job.

### Agents on the desktop

The app runs the same engine as the server build:

- **Claude Code**: install the CLI once (`npm install -g @anthropic-ai/claude-code`),
  sign in from Settings → Accounts. If the command is not found, Flock uses the
  demo agent.
- **Custom models**: Settings → Models, any OpenAI-compatible endpoint with a key.

---

## Phone

The phone shows the same app, running on your computer. It is not a second copy,
so a chat you start on the phone continues on the desktop.

1. Put the phone and the computer on the same Wi-Fi.
2. In the desktop app: menu **Phone → Turn on phone access**. Flock restarts and
   listens on your network.
3. In Flock: **Settings → Remote control**. A QR code and a link appear.
4. Scan the QR code with the phone, or type the link.
5. In the phone browser, use **Add to Home screen** (Android Chrome: menu →
   *Install app*; iPhone Safari: Share → *Add to Home Screen*).

Turn phone access off with the same menu item when you are done. While it is on,
anyone on your Wi-Fi can open the app, so use it on a network you trust.

### Phone away from home

Pick one:

**Cloudflare Tunnel (free, no open ports).** On the computer:

```bash
cloudflared tunnel --url http://127.0.0.1:<port>
```

`<port>` is the number in the app's log (File → Show log) or in Settings → Remote
control. Cloudflare prints an `https://…trycloudflare.com` address. Open it on the
phone. The address changes each time you start the tunnel; a named tunnel with
your own domain gives a fixed one. Set `FLOCK_PASSWORD` for the desktop app if the
address is public.

**A small server.** Put Flock on a host that stays on, with `FLOCK_PASSWORD` set,
and open its address on the phone. See "Cloud, optional" below.

---

## Cloud, optional

You do not need cloud to use Flock. Two cloud jobs still make sense.

### 1. Access, instead of running the app elsewhere

Any always-on Linux machine works (a VPS, a home server, a bot host):

```bash
git clone https://github.com/yuu-san25/morphy.git flock
cd flock
docker compose up -d --build      # put FLOCK_PASSWORD in .env first
```

That gives a web address on port 3000, a volume for the vault and the password
gate. Details and the bot-hosting.net steps are in [HOST.md](HOST.md). The app is
the same; only the place it runs changes.

### 2. A database

Flock already writes a copy of every document to SQLite when `FLOCK_STORE=sqlite`
is set (`home/flock.db`, table `documents`). Files stay the source of truth, so you
can pull the folder into git or back it up.

A hosted database (Cloudflare D1, Postgres, a bot host's database) needs a sync
step that is not built yet: the server would have to push and pull documents and
resolve conflicts. Say the word and it can be added as an optional mirror.

Backups without any code: copy the data folder, or zip the vault from
**Settings → Backups**.

---

## What is not done

- The installers are unsigned. Windows shows a SmartScreen warning, macOS needs
  the right-click → Open step.
- The phone app is the web app added to the home screen, not a store app.
- Cloudflare Workers and Pages cannot run Flock: no child processes, no lasting
  disk. Cloudflare is used for the tunnel only.
