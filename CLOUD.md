# Flock cloud: a landing page, and sync only

The cloud does not run the app. It does two small jobs:

1. It shows a landing page with buttons to download the desktop app and the phone app.
2. It keeps one copy of your work, so a chat you start on the desktop opens on the phone.

The full app runs on your own computer (Electron) and on your phone (the web app from your desktop, or the APK). On the app you press **Install** for Claude Code, Codex, OpenCode or the DeepSeek Harness. Nothing about agents runs on the cloud.

**The cloud must stay light.** It runs `server/cloud.ts`, a small entry file that loads only the landing page, sign-in and sync — no vault, no runner. On a 256 MB host, `npm install` of the *full* app runs out of memory and is killed before the server ever starts. `npm install --omit=dev` of the cloud entry is tiny (a few dozen small packages), so it fits.

## Turn on cloud mode

Set this variable on the host, and set the start command:

| Key | Value |
|---|---|
| `FLOCK_HOME` | a folder that stays across restarts, for example `/home/container/data/home` |

The start command is `npm run cloud`, which installs only the small packages
and then runs `server/cloud.ts`. Do not use `npm start` on the cloud. That
loads the full app, and it will not fit.

Accounts are made by people, not by the host. There is no master password
anymore. A person signs up with an email and a password on the landing page
(`/signup`) or in the app, and the cloud stores only a salted hash of the
password — never the password itself. Each of your devices then signs in
once and keeps a token of its own. (Older hosts that still set
`FLOCK_PASSWORD` keep working for the app's local login gate, but sync now
uses accounts.)

Do not set `FLOCK_VAULT`. In cloud mode there is no vault and no runner.
Do not set `PORT`. The host gives the port in `SERVER_PORT`.

With these set, the host serves:

- `/` — the landing page, with the download buttons.
- `/downloads/<file>` — the desktop file and the APK, if you put them in the folder below.
- `/signup` and `/signin` — make an account, sign in.
- `/api/auth/*` — sign up, sign in, list and revoke a device's token.
- `/api/sync/*` — pull and push. These check the device token from sign-in.

Every account's sync space is separate. One person's chats never appear in
another person's pull.

## Get the two app files

A Windows installer needs Windows tools, and an APK needs the Android tools.
The cloud host has neither, so **GitHub builds both for you** and puts them on
the Releases page of the `syedibraheemshah26-lgtm/flock` repository.

- Desktop: `https://github.com/syedibraheemshah26-lgtm/flock/releases/tag/desktop-app`
  gives `Flock-desktop-Setup.exe` (Windows) and `Flock-desktop.AppImage` (Linux).
- Phone: `https://github.com/syedibraheemshah26-lgtm/flock/releases/tag/phone-app`
  gives `Flock-phone.apk` (Android).

You must be signed in to GitHub to download, because the repository is private.

To build them again after a code change: open the repository's **Actions** tab,
pick **Build desktop app** or **Build phone APK**, and press **Run workflow**.
The job takes about five minutes and refreshes that same Release.

### The phone app

The APK is a window onto your own Flock server. It is 13 KB because it holds no
agent of its own.

1. Install the APK on the phone. Android asks you to allow an install from your
   browser the first time; that is expected, the app is unsigned by a shop key.
2. In the desktop app, open the **Flock** menu and turn on **Phone access (this Wi-Fi)**.
3. In the desktop app, open **Settings → Remote control**. It shows an address
   like `http://192.168.1.5:3000/?token=abc123`.
4. Open the phone app and type that whole address, including `?token=…`.
5. Keep the phone on the same Wi-Fi. The desktop must be running.

## Put the download files on the host

Make a folder `downloads` inside the folder from `FLOCK_HOME` (for example `/home/container/data/home/downloads`). Put files there:

- the desktop build, with `desktop` in the name: `Flock-desktop-win.exe`, `Flock-desktop-mac.dmg`, `Flock-desktop.AppImage`
- the Android build: any `.apk` file

The landing page finds them by name and links to them. Until a file is there, its button says *coming soon*.

Build the desktop file with `npm run desktop:dist` on your own computer. The result is in the `release` folder.

## Make an account, then sign in a device

1. Open the cloud address in a browser and press **Sign up**. Type an email and a password (at least 8 characters). That is your account.
2. Open the app on the device (desktop, or phone through your desktop).
3. Open **Settings → Sync**.
4. Type the cloud address (for example `https://flock-xxxx.apps.bot-hosting.cloud`), a name for the device, your email and your password.
5. Press **Sign in**. The password is sent once, never stored. If you have no account yet, press **Make account** in the app instead.

Sync then runs by itself every minute, and when you press **Sync now**.

## What syncs, and what never does

Syncs: projects, chats, canvases, notes, cards, skills, shots, focuses, providers (name, address, model — not the key), stats and settings (with no token in them).

Never syncs: account sign-ins, provider keys, engine tokens, account folders, and rendered videos. Each device keeps its own sign-ins and keys. If you open a chat on the phone that needs Claude Code, the phone needs its own Claude Code account ready — sync carries the *work*, not the sign-in.

Newer wins, file by file. If two devices change the same file at the same time, the later save wins. The cloud keeps no history of its own; your vault files on each device, and the app's own undo, are the history.

## Cut off a lost device

Sign in on any device you still hold, open **Settings → Sync** and **Sign out this device** there — or, on the cloud itself, revoke that device's token from the account. The lost device can no longer sync; your other devices keep working. The password did not change, so nothing else breaks.
