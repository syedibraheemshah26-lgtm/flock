# Flock — feature plan

Flock is a local-first agent workspace. Every Morphy idea is present, plus an account
stack that switches Claude accounts when one runs out.

Legend: **[x]** built, **[~]** built in a simpler form (said so in the row), **[ ]** not built yet.

## 1. The vault: your work is files

| # | Feature | Detail | State |
|---|---|---|---|
| 1.1 | Vault folder | All work is plain files under `vault/`. Open it in git or an editor. | [x] |
| 1.2 | `vault/projects/<id>/project.json` | Name, code folder, chat and canvas ids, created time. | [x] |
| 1.3 | `vault/projects/<id>/chats/<id>.json` | Full transcript, steps, usage, account, queue, schedule. | [x] |
| 1.4 | `vault/projects/<id>/canvases/<id>.json` | Cards with x, y, w, h, z and kind. | [x] |
| 1.5 | `vault/notes/<id>.md` | Notes are Markdown files with a small JSON sidecar. | [x] |
| 1.6 | `vault/cards/<id>.html` | A card is one HTML file, sandboxed when shown. | [x] |
| 1.7 | `vault/accounts.json` | Account list. No tokens: each account has its own Claude config dir. | [x] |
| 1.8 | `vault/trash/` | Deleted items move here. Restore for 3 days, then gone. | [x] |
| 1.9 | Atomic writes | Write to `.tmp`, then rename. No half files on crash. | [x] |

## 2. Projects, canvases, layout

| # | Feature | Detail | State |
|---|---|---|---|
| 2.1 | Project = folder of code | Each project links a code folder. Chats run work there. | [x] |
| 2.2 | Many canvases per project | Each canvas has its own cards and wallpaper. | [x] |
| 2.3 | Infinite canvas | Pan with space-drag or middle-drag, zoom 25–200% with wheel. | [x] |
| 2.4 | Snap to 8px grid | Drag, resize and arrange all snap. | [x] |
| 2.5 | Multi-select | Shift-click, or marquee drag on empty canvas. | [x] |
| 2.6 | Arrange | Tidy selected cards into a grid, one click. | [x] |
| 2.7 | Focus mode | Selected chats fill the screen. | [x] |
| 2.8 | Saved focus views | Name a focus and come back to it. | [x] |
| 2.9 | Focus layouts | Stage (one big, rest small), Strip (columns), Wall (tiles). | [x] |
| 2.10 | Split view | Drag a tab to the right side to show two canvases at once. | [x] |
| 2.11 | Open in new window | Button opens a canvas or focus in a real browser window. | [x] |
| 2.12 | Card kinds | chat, note, card, web page, terminal, browser preview. | [x] |
| 2.13 | Bring to front | Click a card, it goes to the top z. | [x] |
| 2.14 | Canvas-only mode | Hide sidebar and tabs: cards on a wallpaper. | [x] |

## 3. Chats and agents

| # | Feature | Detail | State |
|---|---|---|---|
| 3.1 | Chat = one agent | Own model, permissions, account, folder, session id. | [x] |
| 3.2 | Runs Claude Code | Spawns `claude -p --output-format stream-json --verbose`. | [x] |
| 3.3 | Session continue | First turn uses `--session-id`, later turns use `--resume`. | [x] |
| 3.4 | Live stream | Text and steps stream over WebSocket as the CLI emits them. | [x] |
| 3.5 | Folded steps | Every tool use folds into one line. Click to open input and output. | [x] |
| 3.6 | Step kinds | read, write, edit, bash, search, think, subagent, todo, result. | [x] |
| 3.7 | Permissions per chat | `plan` (read only), `default` (ask), `acceptEdits`, `bypass`. | [x] |
| 3.8 | Model per chat | `opus`, `sonnet`, `haiku`, or a full model id. | [x] |
| 3.9 | Stop | Kill the turn; partial text and steps stay. | [x] |
| 3.10 | Send while working | Message goes in the queue; sent when the turn ends. | [x] |
| 3.11 | Undo a turn | ↶ restores every file the turn changed, from a git snapshot. | [x] |
| 3.12 | Its own copy | Chat runs in a git worktree on branch `flock/<chat>`. | [x] |
| 3.13 | Bring changes back | Merge the chat branch into the project folder, one click. | [x] |
| 3.14 | Bell | Chat rings when its turn is done. Sidebar keeps finished chats. | [x] |
| 3.15 | Open as terminal | Toggle a chat card to a command box in the same folder. | [x] |
| 3.16 | @ tags | `@` lists notes, chats, canvases, files and URLs to read. | [x] |
| 3.17 | / skills | `vault/skills/*.md` attached with `/name`. | [x] |
| 3.18 | Schedule a message | Pick a time; the server sends the prompt then. | [x] |
| 3.19 | Retry an error | Resend the last prompt. | [x] |
| 3.20 | Open in editor | Opens the folder with `code`, `cursor`, `zed`, `xdg-open`. | [x] |
| 3.21 | Demo runner | No Claude CLI? A simulated agent writes real files so the app works. | [x] |
| 3.22 | Step budget | Cap steps per turn (default 120); stop with a clear message. | [x] |

## 4. The account stack (Flock's own feature)

| # | Feature | Detail | State |
|---|---|---|---|
| 4.1 | Many Claude accounts | Each account has its own `CLAUDE_CONFIG_DIR`, so sign-ins never mix. | [x] |
| 4.2 | Add account | Runs `claude setup-token` with that config dir, streams the URL. | [x] |
| 4.3 | Paste token | Or store a token for the account; used as `CLAUDE_CODE_OAUTH_TOKEN`. | [x] |
| 4.4 | States | `ready`, `cooling`, `exhausted`, `needs_login`, `paused`. | [x] |
| 4.5 | Limit detect | Reads stream text and result errors for usage and 5-hour limits. | [x] |
| 4.6 | Reset time | Parses "resets at …" and "try again at …" into a real timestamp. | [x] |
| 4.7 | Auto-switch | Turn hits a limit → next ready account runs the rest of the turn. | [x] |
| 4.8 | Carry-over context | On switch, a digest of the chat goes to the new session. Work continues. | [x] |
| 4.9 | Priority order | Lower number is used first. Drag to reorder. | [x] |
| 4.10 | Pin a chat | A chat can stay on one account instead of moving. | [x] |
| 4.11 | Manual switch | Pick an account for the next turn, mid chat. | [x] |
| 4.12 | Cooldown ends | Timer returns a cooling account to `ready` at its reset time. | [x] |
| 4.13 | Usage per account | Turns, input and output tokens, last used, last error. | [x] |
| 4.14 | Test an account | One cheap turn to check that the sign-in works. | [x] |
| 4.15 | Health icon | Each chat header shows which account ran the turn. | [x] |

## 5. Cards

| # | Feature | Detail | State |
|---|---|---|---|
| 5.1 | Live cards | HTML file in a sandboxed iframe. ⟳ reloads it. | [x] |
| 5.2 | Card data | Cards call `/api/cards/<id>/data` to keep key/value state. | [x] |
| 5.3 | Notes on canvas | Markdown note card, edited in place. | [x] |
| 5.4 | Web page card | Any URL in an iframe, with reload and open-in-tab. | [x] |
| 5.5 | Browser preview | Beside a chat: the project's dev server page. | [x] |
| 5.6 | Terminal card | Run a shell command in the project folder, see output. | [~] no PTY: no interactive prompts, no curses |
| 5.7 | Make a card | Ask a chat; it writes `vault/cards/<id>.html`. | [x] |

## 6. Flows

| # | Feature | Detail | State |
|---|---|---|---|
| 6.1 | Chain chats | A chat's finished reply goes to the next chat as its prompt. | [x] |
| 6.2 | Flow arrows | Link drawn on the canvas between the two chat cards. | [x] |
| 6.3 | Break a link | Click an arrow to remove the link. | [x] |

## 7. Assistant

| # | Feature | Detail | State |
|---|---|---|---|
| 7.1 | Conductor chat | Always-there chat. Starts, lists, reads and stops other agents. | [x] |
| 7.2 | Actions | A `flock` JSON block in the reply is executed by the server. | [x] |
| 7.3 | Guard rail | Only known action names run; output is capped. | [x] |

## 8. Look

| # | Feature | Detail | State |
|---|---|---|---|
| 8.1 | Dark, light, system | Settings → Appearance. | [x] |
| 8.2 | Wallpaper | Image URL, gradient or animated canvas shader behind cards. | [x] |
| 8.3 | Card opacity | Slider for cosy focus. | [x] |
| 8.4 | Skins | Accent colour sets, whole app. | [x] |
| 8.5 | Reduced motion | Follows the OS setting. | [x] |

## 9. Find, restore, stats

| # | Feature | Detail | State |
|---|---|---|---|
| 9.1 | Ctrl+K palette | Jump to any project, canvas, chat, note, card. | [x] |
| 9.2 | Search | Server-side search over chats, notes, cards. | [x] |
| 9.3 | Undelete | Deleted items in `vault/trash` come back for 3 days. | [x] |
| 9.4 | Leaderboard (local) | Tokens and lines written today, this week, this month. | [x] |
| 9.5 | Voice typing | Browser speech-to-text in the composer, free and on device. | [x] |

## 10. Remote and safety

| # | Feature | Detail | State |
|---|---|---|---|
| 10.1 | Remote control | QR code to a phone page on your own Wi-Fi, with a token. | [x] |
| 10.2 | Local only | Server binds 0.0.0.0 for remote, but every API call needs the token when `FLOCK_REMOTE=1`. | [x] |
| 10.3 | No secrets in the vault | Tokens live in the account config dir only; the API never sends them. | [x] |
| 10.4 | Sandboxed cards | `sandbox="allow-scripts"`, no same-origin. | [x] |

## Not built (deliberately)

- Codex, Copilot, Gemini, Grok, OpenCode, Ollama and ACP agents. Flock has an
  `AgentAdapter` seam, but only Claude Code is wired.
- A real PTY. The terminal card runs one command at a time with pipes.
- Electron/Tauri window and installer. Flock runs in your browser against a local
  server; "open in new window" uses a popup.
- Discord leaderboard, plugin store, shader wallpapers, its own copy merge UI beyond
  a single button.

## 11. Solo: one agent at a time

| # | Feature | Detail | State |
|---|---|---|---|
| 11.1 | Solo view | One agent fills the window, with a rail of the project's agents. | [x] |
| 11.2 | Rail | Initials, live status dot, click to switch, `+` for a new agent. | [x] |
| 11.3 | Project picker | The rail head picks the project; the choice is remembered. | [x] |
| 11.4 | Header | Shows the model, the account that will run the turn, and work in progress. | [x] |
| 11.5 | Cooling accounts | Shows how many are cooling and wakes the one that frees up first. | [x] |
| 11.6 | Same engine | Queue, steps, undo, follow-up messages, account failover. | [x] |
| 11.7 | Remembered place | The last solo agent comes back when you open Solo again. | [x] |

## 12. Custom OpenAI-compatible models

| # | Feature | Detail | State |
|---|---|---|---|
| 12.1 | Add a model | Name, base URL, model id, key. Settings → Models. | [x] |
| 12.2 | Any endpoint | OpenRouter, Groq, Together, LM Studio, Ollama, vLLM, a gateway. | [x] |
| 12.3 | Key storage | `~/.flock/providers/<id>.key`, outside the vault, never in a response. | [x] |
| 12.4 | Tools | list_files, read_file, write_file, edit_file, run_command. | [x] |
| 12.5 | Path guard | Every path must stay inside the project folder. | [x] |
| 12.6 | Read-only mode | Permission `plan` removes the tools that can change files. | [x] |
| 12.7 | Steps and usage | Each tool call shows as a step; token counts come from the reply. | [x] |
| 12.8 | Switch per chat | The composer's model menu moves a chat between Claude and any model. | [x] |
| 12.9 | Test button | One small request to see whether the endpoint answers. | [x] |
| 12.10 | Mock server | `scripts/mock-openai.mjs` for testing with no key. | [x] |

## 13. Look and feel

| # | Feature | Detail | State |
|---|---|---|---|
| 13.1 | Whole-UI themes | Midnight, Graphite, Dusk, Neon, Daylight, Paper. | [x] |
| 13.2 | Theme picker | Swatches in Settings, saved in `vault/settings.json`. | [x] |
| 13.3 | Accents | Ember, Mint, Violet, Ocean, Rose on top of any theme. | [x] |
| 13.4 | Solo polish | Wider reading column, bigger composer, calmer header. | [x] |
| 13.5 | Retry bar | When a turn stops, retry, switch model, or add an account. | [x] |

## 14. Phone, desktop, cloud

| # | Feature | Detail | State |
|---|---|---|---|
| 14.1 | Installable app | Web app manifest, icons and a service worker. | [x] |
| 14.2 | Offline shell | The window opens without a network; agents need the server. | [x] |
| 14.3 | iPhone, Android, desktop | Add to Home Screen, or the browser's install button. | [x] |
| 14.4 | Dockerfile | One container, `/data` volume, health check, non-root port env. | [x] |
| 14.5 | Compose file | Port, password, volume, SQLite mirror in one file. | [x] |
| 14.6 | Password gate | `FLOCK_PASSWORD` protects every page and API call. | [x] |
| 14.7 | SQLite mirror | Optional `FLOCK_STORE=sqlite`: every write also goes to a database. | [x] |
| 14.8 | Health route | `GET /api/health` for hosts and load balancers. | [x] |

## Not built (deliberately)

- Codex, Copilot, Gemini, Grok, OpenCode, Ollama's CLI and ACP agents as first
  class providers. Flock has Claude Code and the OpenAI-compatible HTTP path.
- A real PTY. The terminal card runs one command at a time with pipes.
- A native installer or store listing. Flock installs as a web app (PWA) and runs
  in a container on a server.
- A real database backend for the vault. The SQLite mirror keeps documents in a
  database next to the files, but files are still the source of truth.
- Discord leaderboard, plugin store, shader wallpapers, its own copy merge UI
  beyond a single button.
