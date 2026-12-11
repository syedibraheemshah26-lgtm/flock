# Flock

A local-first workspace where many Claude Code agents work side by side on canvases
you shape, on a stack of Claude accounts that switches when one runs out.

Flock is a new project. It follows the same ideas as Morphy (chats on a canvas,
projects as folders, notes and cards as files, focus mode, undo a turn), and adds
its own feature: **a stack of Claude accounts with automatic failover**.

Flock is an app you install on your own computer. See
[DEPLOY.md](DEPLOY.md) for the desktop build, the phone, and the optional server.

See [FEATURES.md](FEATURES.md) for the full plan, every feature, and what is
built, simplified or not built. See [DEPLOY.md](DEPLOY.md) to put it on a server
step by step.

## Run it

As a desktop app for your computer:

```bash
npm install
npm run desktop          # build, then open the app window
npm run desktop:dist     # make an installer in release/
```

Or in a browser, as a server you open yourself:

```bash
npm install
npm run dev
```

Open http://localhost:3000. Node 20 or newer is needed. Git must be on the PATH
for undo and for "its own copy"; Flock still runs without it.

```bash
npm run build     # typecheck + production bundle
npm start         # serve the built app
```

## Claude Code

A chat is a real agent: Flock spawns

```
claude -p --output-format stream-json --verbose --model <model> --permission-mode <mode> \
       --session-id <id>        # first turn
       --resume <id>            # later turns
```

in the project folder, with the account's own `CLAUDE_CONFIG_DIR`. Steps, tool
output and text stream into the card as the CLI emits them.

No `claude` command on the machine? Flock runs a **demo agent** instead. It writes
real files, takes real snapshots and can be undone, so the whole app works without
an account. The badge at the top of the sidebar says `claude` or `demo`.

## Engines: Claude, Codex, OpenCode, DeepSeek, or your own model

A chat runs on one **engine**. Pick it in the composer's model pill, or set it when
you open the panel **Agents**:

| Engine | Free allowance | Sign in |
|---|---|---|
| **Claude Code** | your Claude plan, 5-hour window per account | `claude setup-token` |
| **Codex** | ChatGPT plan limits, free allowance on some plans | `codex login` |
| **OpenCode** | free daily models (Grok Code, Qwen3 Coder) | `opencode auth login` |
| **DeepSeek Harness** | your own DeepSeek API key, paid per token | paste the API key |
| **Custom model** | whatever your endpoint allows | API key in Settings |
| **Demo agent** | none needed | none |

Every engine has a **model list**, so you choose the engine first and the model
right after it in the composer. DeepSeek Harness offers `deepseek-flash` and
`deepseek-v4-pro`; the harness has no model flag, so Flock writes the choice into
a small profile overlay inside the account folder.

Flock finds each CLI on the PATH, in `node_modules/.bin`, or through
`FLOCK_CLAUDE_BIN`, `FLOCK_CODEX_BIN`, `FLOCK_OPENCODE_BIN` and
`FLOCK_DEEPSEEK_BIN`. If a CLI is missing, the engine says *not installed* and
shows an **Install** button: it runs `npm install --save <package>` in the app
folder, so no server setup is needed. A signed-in account is always a separate
step.

**DeepSeek Harness** runs your turn with `dsh headless --approval-policy never`,
so it never stops to ask a question in a shell it cannot see. It needs Node.js
24.9 or newer, and it is a developer preview, so its flags can change.

Every engine has its own account stack, so free daily caps add up: two Codex
accounts, two opencode accounts and three Claude accounts give seven windows.

## The account stack

Each account is a separate Claude sign-in:

- `vault/accounts.json` holds the list: label, plan, priority, state, usage.
- Each account has a config dir at `~/.flock/accounts/<id>/claude`. That is where
  the sign-in lives, so two accounts never share credentials. Tokens are not kept
  in the vault and are never returned by the API.
- **Sign in** runs `claude setup-token` with that config dir and gives you the link.
  You can also paste a token (`CLAUDE_CODE_OAUTH_TOKEN` for that account).
- The **first ready account** in priority order runs a chat.
- When a turn hits a usage limit, Flock reads the error, parses the reset time
  ("resets at 3pm", "try again in 2 hours 30 minutes", an ISO date), marks the
  account `cooling` until then, and **runs the turn again on the next ready
  account**. The new session gets a digest of the chat and the steps so far, so the
  work continues where it stopped.
- A cooling account returns to `ready` by itself at its reset time.
- A chat can be pinned to one account, or set to auto-switch off.

To try the switch without a real limit, set `FLOCK_DEMO_LIMIT` to an account label:

```bash
FLOCK_DEMO_LIMIT="Work Max" npm run dev
```

## Where your work is

```
vault/
  settings.json
  accounts.json
  stats.json
  projects/<id>/project.json
  projects/<id>/chats/<id>.json        # transcript, steps, usage, account, queue
  projects/<id>/canvases/<id>.json     # cards with x, y, w, h, z
  notes/<id>.md
  cards/<id>.html                      # a card is one HTML file
  skills/<name>.md
  trash/                               # deleted items, kept 3 days
```

Project folders (your code) default to `./workspaces/<name>` and can point at any
folder. Every turn takes a snapshot in a hidden git repo at
`<project>/.flock/undo.git`, so ↶ undo puts back every file the turn changed and
removes the files it added.

## Solo: one agent at a time

Press **Solo** in the tab bar or the sidebar. Solo gives one agent the whole window:

- a rail on the left holds the agents of the current project;
- the header shows the project, the model and the account that will run it;
- `New agent` starts another one, and the rail switches between them;
- when an account hits its limit, the header shows how many are cooling and a
  button wakes the one that frees up first.

Solo is the same chat engine as the canvas, so queued messages, steps, undo and
account failover all work there.

## Animation studio

Press **Studio** in the tab bar, or the Studio button in the sidebar. The studio
makes short motion graphics as code, so a shot is one HTML file that plays in the
app and exports to video.

- **Shots** sit in the left rail. Each shot keeps its own style and its own agent.
- **Styles**: eight built-in looks (Minimal Mono, Neon Grid, Kinetic Type, Retro
  CRT and more), each with a palette and a note about the motion. **+ Style** adds
  your own; a custom style is never the default.
- **Make it**: write what happens. The agent gets the style, the shot rules and
  the animation skills, then returns one self-contained HTML document.
- **Change it**: ask for a fix. The agent gets the current shot and edits it.
- **Save HTML** downloads the shot.
- **Render** makes the video. Pick one of two ways, each with a description:
  **Cloud render · GitHub** builds the MP4 in your repository with
  `.github/workflows/render.yml` (the PC can be off, and the video stays in the
  repo), or **This device** records the browser tab (quick, but the file is lost
  if the window or the PC stops). See [RENDER.md](RENDER.md).
- Skills live in `vault/skills` as `animation-direction`, `motion-rules` and
  `video-export`, so you can edit the direction rules yourself.

Shots live in `vault/shots/<id>.json`, next to the rest of your work. Rendered
MP4s land in `vault/renders/`. The demo agent makes a real shot too, so the
studio works before any account exists.

## Skills, including 3D models with Sculta

A skill is a short file of rules that goes into the agent's prompt. Type `/` in
the composer to attach one to a chat. Flock writes these on the first open, in
`vault/skills`:

- `animation-direction`, `motion-rules`, `video-export`, plus one skill per
  studio style.
- `sculta-3d`: how to build real 3D parts with [Sculta](https://github.com/wrong-nebula/sculta),
  a small pure-Rust modeler. It needs no install — the skill tells the agent to
  run `npx -y sculta-3d eval --strict --scene --out part.glb`, so an agent can
  make a watertight part, a `.step` file for CAD, a PNG preview, or an SVG
  blueprint in one turn. Sculta also speaks MCP; the skill holds the JSON block
  if you want to wire that up.

Edit any file in `vault/skills` and the next turn reads your version.

## Custom models (OpenAI-compatible)

Settings → **Models** adds any endpoint that speaks the OpenAI chat-completions
API: OpenRouter, Groq, Together, LM Studio, Ollama (`http://localhost:11434/v1`),
vLLM or your own gateway. Give it a name, a base URL, a model id and a key.

The key is written to `~/.flock/providers/<id>.key`, never to the vault and never
to a browser. In any chat, click the model name in the composer to switch between
Claude Code and your models. The model gets five tools that run in the project
folder: list, read, write, edit and run a command. Read-only mode removes the
tools that can change files.

A local mock endpoint is included for testing the loop:

```bash
node scripts/mock-openai.mjs 4599
# then add base URL http://127.0.0.1:4599/v1 and model mock-1
```

## Themes

Settings → **Theme** changes the whole look, not just the accent: background,
panels, lines and text. **Midnight**, **Graphite**, **Dusk**, **Neon**,
**Daylight** and **Paper**, in dark, light or system mode, with five accents.

## Desktop app

Flock runs as a desktop app with its own window. It starts a local server on a
free port, keeps the vault in your user data folder, and stops when you quit.

```bash
npm run desktop          # build and open the app
npm run desktop:dist     # an installer in release/ (.exe, .dmg, .AppImage)
```

Menu → **File → Show data folder** opens the vault, the account sign-ins and the
log. The ready-made installers are on the Releases page; push a `v*` tag and
`.github/workflows/desktop.yml` builds all three systems.

## Phone

The phone opens the same app from your computer, so the work stays in one place.

1. Same Wi-Fi for both devices.
2. Desktop menu → **Phone → Turn on phone access** (Flock restarts).
3. In Flock, open Settings → Remote control, then scan the QR code.
4. In the phone browser use *Add to Home screen* (Android Chrome: menu →
   *Install app*; iPhone Safari: Share → *Add to Home Screen*).

Away from home, use a tunnel such as `cloudflared tunnel --url http://127.0.0.1:<port>`
and open the tunnel address on the phone. Turn phone access off again when you are
done. The app is also installable from any browser address it is served on.

### Termux: test engines on the phone first

No APK reinstall is needed to test an engine install. One script in the repo
gets Flock, builds it, installs Claude Code once, and starts the app:

```bash
pkg update -y && pkg install -y nodejs git
curl -fsSL https://raw.githubusercontent.com/syedibraheemshah26-lgtm/flock/main/scripts/termux-flock.sh -o ~/termux-flock.sh
sh ~/termux-flock.sh
```

Then open http://localhost:3000 in the phone browser.

The script also sets up a short start. After the first run, close Termux
and open it again, then just type `flock` and press Enter: it gets the
newest code, builds it, and starts Flock. (It also downloads the newest
copy of the script itself, so the script stays new.)

- Engines live in `~/.flock/engines`. The script installs Claude Code there
  once; later starts skip it.
- Claude Code 2.1.113 and later is a native Linux binary built for glibc.
  Android uses Bionic, so that binary cannot start in Termux. 2.1.112 is the
  last release that is plain JavaScript, so Flock installs 2.1.112 and sets
  `DISABLE_AUTOUPDATER=1`. `npm install -g @anthropic-ai/claude-code` alone
  will not work in Termux. For a current Claude Code, use the desktop app,
  or Ubuntu inside `proot-distro`.
- The downloaded app cannot read Termux home (Android sandbox). It checks
  its own `<app files>/.flock/engines` and the shared `/sdcard/Flock/engines`
  folder, so an engine there is detected after an app update too.
- The app data lives in `~/.flock` (`FLOCK_HOME`), in `~/.flock/vault`
  (`FLOCK_VAULT`), set by the script.
- To test the install button in the UI instead, remove the engine first:
  `rm -rf ~/.flock/engines/node_modules` and start the script again.
- In Termux the real Claude Code runs, so a custom model on Claude Code
  works there. In the downloaded app the engine binary cannot run (no
  subprocess support); the app still detects the install.
- No paid Claude account? In Agents press **+ Add account** and pick one of
  your own models. That account starts ready and needs no sign-in.

## Cloud: a landing page, and sync only

The cloud does not run the app and never runs an agent. It shows one landing
page — download the desktop app, download the phone app — and it keeps one
copy of your work so a chat you start on the desktop opens on the phone.

Turn it on for a host with `FLOCK_CLOUD=1` and `FLOCK_PASSWORD`. Full steps:
[CLOUD.md](CLOUD.md). In the app, pair a device under **Settings → Sync**:
type the cloud address and the account password once. Sync then runs on its
own every minute. Keys, tokens and account sign-ins never leave the device
that holds them.

Running the full app on a server (a VPS you own, awake while your computer is
off) is still possible — see [HOST.md](HOST.md) and [DEPLOY.md](DEPLOY.md) —
but it is not the plan anymore, and it is not what the bot host is for. The
bot host now serves the landing page and sync only.

## Environment

| Variable | Meaning |
|---|---|
| `PORT` | HTTP port, default 3000 |
| `SERVER_PORT` | Port a managed host assigns; used when `PORT` is not set |
| `HOST` | Bind address, default 0.0.0.0 |
| `FLOCK_VAULT` | Where the vault folder lives |
| `FLOCK_HOME` | Where account, provider keys and the database live, default `~/.flock` |
| `FLOCK_RUNNER` | `demo` forces the demo agent, `claude` forces the CLI |
| `FLOCK_CLAUDE_BIN` | Path to the `claude` command, if it is not on the PATH |
| `FLOCK_CODEX_BIN`, `FLOCK_OPENCODE_BIN`, `FLOCK_DEEPSEEK_BIN` | Same, for the other engines |
| `FLOCK_GITHUB_TOKEN` | A GitHub token for cloud renders, instead of pasting it in the studio |
| `FLOCK_STORE` | `sqlite` mirrors every write into a SQLite database |
| `FLOCK_PASSWORD` | Cloud gate: a password before anything opens |
| `FLOCK_REMOTE=1` | Every API and WebSocket call needs the remote token |
| `FLOCK_RUNTIME_DIR` | Fixed shared folder for engines (Termux: `~/.flock/engines`); survives app updates |
| `FLOCK_DEMO_LIMIT` | Demo mode: this account label reports a usage limit |

## Shortcuts

| Key | Does |
|---|---|
| `Ctrl/⌘ + K` | Find and go to any project, canvas, chat, note or card |
| `Enter` | Send |
| `Shift + Enter` | New line |
| `Shift + click` | Select more cards |
| `Alt + drag`, middle drag | Pan the canvas |
| `Ctrl + wheel` | Zoom |
| `Esc` | Close a panel |
