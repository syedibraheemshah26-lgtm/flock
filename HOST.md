# Run Flock on a server

This page is for the case where Flock runs on a machine that is not your desk
computer: a bot host, a VPS or a home server. The desktop app needs none of it —
see [DEPLOY.md](DEPLOY.md).

Flock is a Node server. It starts agent processes, writes files and keeps a vault
on disk. It is not a static site.

| Host | Works? | Why |
|---|---|---|
| **bot-hosting.net** | Yes, one deployment | Node.js runtime, one port, a folder that stays, WebSockets |
| **A VPS with Docker** | Yes, best fit | Full control, your own disk, the included `Dockerfile` |
| **Cloudflare Workers or Pages** | No | No child processes, no lasting disk, short requests only |
| **Cloudflare Containers** | With work | Disk is wiped when it sleeps, so sign-ins and the vault go away |

Cloudflare still helps in front of a server you run: **Cloudflare Tunnel** gives
an HTTPS name without opening a port.

---

## bot-hosting.net, step by step

Plans: Free is 256 MB RAM and 512 MB storage. **Starter** ($2.29/month) gives
1 GB RAM, 5 GB storage and backups every 15 minutes — take it for real agents.

### 1. Create the deployment

1. Open https://bot-hosting.net and make an account.
2. **New deployment** → name it `flock` → type **Application** →
   runtime **Node.js 24** → RAM 1 GB → storage 5 GB → **Launch deployment**.

### 2. Bring in the code

1. **Files** → **Import from GitHub**.
2. Repository `yuu-san25/morphy`, branch `main`. Leave the folder empty.
3. `package.json` must sit at the root, not in a subfolder.

### 3. Set the start command

Open **Startup** (under **More**).

| Field | Value |
|---|---|
| Runtime | Node.js **24** |
| Entry file | `server/index.ts` |
| Start command | `npm install --include=dev && npm run build && npm start` |

`--include=dev` matters: the build needs TypeScript and Vite. `npm start` runs the
server with `tsx`, which is a normal dependency. Click **Save and apply**.

### 4. Add the environment variables

**Environment** → **Add variable** for each row.

| Key | Value | Secret? |
|---|---|---|
| `FLOCK_PASSWORD` | a long password you pick | yes |
| `FLOCK_VAULT` | `/home/container/data/vault` | no |
| `FLOCK_HOME` | `/home/container/data/home` | no |
| `FLOCK_STORE` | `sqlite` | no |
| `FLOCK_RUNNER` | `demo` to start, `claude` later | no |
| `FLOCK_CLAUDE_BIN` | `/home/container/node_modules/.bin/claude` (after step 8) | no |

Do not set `PORT`. The host gives the port in `SERVER_PORT`, and Flock reads it.

`/home/container` is the deployment folder. It stays across restarts, so the
vault, the account folders and the database stay too.

### 5. Start it

1. Click **Start**.
2. Watch **Console**: you should see
   `Flock on http://0.0.0.0:<port>  (runner: demo, vault: /home/container/data/vault)`.
3. A crash means a missing package or a failed build. Read the last lines.

### 6. Get the address

1. **Domains** → activate the free address, for example
   `flock-xxxx.apps.bot-hosting.cloud`. HTTPS is automatic.
2. Open it and sign in with `FLOCK_PASSWORD`.

### 7. Make a folder for the agents

1. **Files** → make `workspaces/demo`.
2. In Flock, set the project folder to `/home/container/workspaces/demo`.

### 8. Turn on Claude Code (optional)

1. **Console** → shell icon → `npm install --save @anthropic-ai/claude-code`
2. Restart. Set `FLOCK_CLAUDE_BIN=/home/container/node_modules/.bin/claude` and
   `FLOCK_RUNNER=claude`.
3. Sign in from the shell, using the account id from Settings → Accounts:
   ```bash
   CLAUDE_CONFIG_DIR=/home/container/data/home/accounts/<id>/claude \
     node_modules/.bin/claude setup-token
   ```
4. Press **Test** in the app. Green means turns will run.

Without step 8 the demo agent still works, and custom OpenAI-compatible models
work with no extra setup.

### Free plan notes

- 256 MB RAM is enough for the app plus one small agent, not for large builds.
- Click **Renew** every 4 days or the deployment stops.
- One port only. Flock needs just one.

---

## A VPS with Docker

```bash
git clone https://github.com/yuu-san25/morphy.git flock
cd flock
echo "FLOCK_PASSWORD=$(openssl rand -base64 18)" > .env
docker compose up -d --build
```

Open `http://your-server-ip:3000`. The `flock-data` volume keeps the vault, and
`./workspaces` holds your code. Put Nginx or Caddy in front for a domain and HTTPS.
Health route: `GET /api/health`.

Without Docker:

```bash
npm ci && npm run build
FLOCK_PASSWORD=… FLOCK_VAULT=/srv/flock/vault npm start
```

---

## Why not Cloudflare Workers

Workers and Pages run small functions for a short time with no disk. Flock starts
`claude`, keeps a process alive for a whole turn and writes the vault to disk.
Containers could run the image, but the disk is empty again after every sleep, so
the vault and the sign-ins would be lost. Use Cloudflare for a tunnel, not for
the app.

## Checklist for any host

- [ ] `FLOCK_PASSWORD` is set, and the address starts with `https://`.
- [ ] `FLOCK_VAULT` and `FLOCK_HOME` point inside a folder that survives a restart.
- [ ] The app listens on `0.0.0.0` and on `SERVER_PORT` when the host gives one.
- [ ] `GET /api/health` returns `{"ok":true,…}`.
- [ ] One test turn runs, and ↶ undo puts the files back.
