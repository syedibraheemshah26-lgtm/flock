# Flock cloud: a landing page, and sync only

The cloud does not run the app. It does two small jobs:

1. It shows a landing page with buttons to download the desktop app and the phone app.
2. It keeps one copy of your work, so a chat you start on the desktop opens on the phone.

The full app runs on your own computer (Electron) and on your phone (the web app from your desktop, or the APK). On the app you press **Install** for Claude Code, Codex, OpenCode or the DeepSeek Harness. Nothing about agents runs on the cloud.

## Turn on cloud mode

Set one variable on the host:

| Key | Value |
|---|---|
| `FLOCK_CLOUD` | `1` |
| `FLOCK_PASSWORD` | a long password you pick |
| `FLOCK_HOME` | a folder that stays across restarts, for example `/home/container/data/home` |

Do not set `FLOCK_VAULT`. In cloud mode there is no vault and no runner.
Do not set `PORT`. The host gives the port in `SERVER_PORT`.

With these set, the host serves:

- `/` — the landing page, with the download buttons.
- `/downloads/<file>` — the desktop file and the APK, if you put them in the folder below.
- `/api/sync/*` — pairing, pull and push. These check the password; there is no login page.

## Put the download files on the host

Make a folder `downloads` inside the folder from `FLOCK_HOME` (for example `/home/container/data/home/downloads`). Put files there:

- the desktop build, with `desktop` in the name: `Flock-desktop-win.exe`, `Flock-desktop-mac.dmg`, `Flock-desktop.AppImage`
- the Android build: any `.apk` file

The landing page finds them by name and links to them. Until a file is there, its button says *coming soon*.

Build the desktop file with `npm run desktop:dist` on your own computer. The result is in the `release` folder.

## Pair a device

1. Open the app on the device (desktop, or phone through your desktop).
2. Open **Settings → Sync**.
3. Type the cloud address (this host's address, for example `https://flock-xxxx.apps.bot-hosting.cloud`) and a name for the device.
4. Type the account password once. It is sent once to pair, and never stored.
5. Press **Pair this device**.

Sync then runs by itself every minute, and when you press **Sync now**.

## What syncs, and what never does

Syncs: projects, chats, canvases, notes, cards, skills, shots, focuses, providers (name, address, model — not the key), stats and settings (with no token in them).

Never syncs: account sign-ins, provider keys, engine tokens, account folders, and rendered videos. Each device keeps its own sign-ins and keys. If you open a chat on the phone that needs Claude Code, the phone needs its own Claude Code account ready — sync carries the *work*, not the sign-in.

Newer wins, file by file. If two devices change the same file at the same time, the later save wins. The cloud keeps no history of its own; your vault files on each device, and the app's own undo, are the history.

## Cut off a lost device

Open the cloud host's environment and change `FLOCK_PASSWORD`. Every paired device must pair again. That is the whole account system: one password, one account.
