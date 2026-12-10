// Flock for desktop: starts the local server, then opens the app window.
// The server is bundled at dist-server/server.cjs. Nothing leaves the machine.
const { app, BrowserWindow, Menu, dialog, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

const root = app.getAppPath();
const dataRoot = app.getPath('userData');
const vaultDir = path.join(dataRoot, 'vault');
const homeDir = path.join(dataRoot, 'home');
const logFile = path.join(dataRoot, 'flock.log');
const settingsFile = path.join(dataRoot, 'desktop.json');

let server = null;
let win = null;
let port = 0;
const https = require('https');

function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  } catch {
    return {};
  }
}

function writeSettings(next) {
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.writeFileSync(settingsFile, JSON.stringify(next, null, 2));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

function log(line) {
  try {
    fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${line}\n`);
  } catch { /* ignore */ }
}

function waitForHealth(p, tries = 120) {
  return new Promise((resolve) => {
    const ping = (left) => {
      const req = http.get({ host: '127.0.0.1', port: p, path: '/api/health', timeout: 1500 }, (res) => {
        res.resume();
        if (res.statusCode === 200) resolve(true);
        else if (left > 0) setTimeout(() => ping(left - 1), 250);
        else resolve(false);
      });
      req.on('error', () => (left > 0 ? setTimeout(() => ping(left - 1), 250) : resolve(false)));
      req.on('timeout', () => req.destroy());
    };
    ping(tries);
  });
}

async function startServer() {
  const settings = readSettings();
  const lan = Boolean(settings.lan);
  port = await freePort();
  const entry = path.join(root, 'dist-server', 'server.cjs');
  if (!fs.existsSync(entry)) {
    throw new Error(`The server bundle is missing: ${entry}\nRun: npm run build:desktop`);
  }
  fs.mkdirSync(vaultDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });

  server = spawn(process.execPath, [entry], {
    cwd: root,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      PORT: String(port),
      HOST: lan ? '0.0.0.0' : '127.0.0.1',
      FLOCK_VAULT: vaultDir,
      FLOCK_HOME: homeDir,
      FLOCK_DIST: path.join(root, 'dist'),
      FLOCK_DESKTOP: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => log(String(d).trimEnd()));
  server.stderr.on('data', (d) => log(String(d).trimEnd()));
  server.on('exit', (code) => {
    log(`server exited with ${code}`);
    if (code && win && !win.isDestroyed()) {
      dialog.showErrorBox('Flock stopped', `The local server stopped (code ${code}).\nSee ${logFile}`);
    }
  });

  const ok = await waitForHealth(port);
  if (!ok) throw new Error(`The server did not answer on port ${port}.\nSee ${logFile}`);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0b0d12',
    title: 'Flock',
    show: false,
    autoHideMenuBar: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.loadURL(`http://127.0.0.1:${port}/`);
  // Links to other sites open in the real browser, not inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith(`http://127.0.0.1:${port}`)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('closed', () => { win = null; });
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'Flock', 'Accept': 'application/vnd.github+json' } }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

async function checkForUpdates(manual) {
  const settings = readSettings();
  try {
    const rel = await fetchJson('https://api.github.com/repos/syedibraheemshah26-lgtm/flock/releases/tags/desktop-app');
    const assets = rel.assets || [];
    const asset = assets.find((a) => /Setup\.exe$/i.test(a.name)) || assets[0];
    if (!asset) { if (manual) dialog.showMessageBox({ type: 'info', title: 'Flock', message: 'No update found.' }); return; }
    const updated = rel.published_at || asset.updated_at || '';
    if (!manual && settings.lastDesktopUpdate === updated) return;
    const choice = await dialog.showMessageBox({
      type: 'question',
      title: 'Flock update',
      message: manual ? 'Check for updates?' : 'A new version of Flock is available.',
      detail: asset.name,
      buttons: ['Update now', 'Later'],
      defaultId: 0,
    });
    if (choice.response !== 0) return;
    const tmp = path.join(app.getPath('temp'), asset.name);
    await new Promise((resolve, reject) => {
      const file = fs.createWriteStream(tmp);
      https.get(asset.browser_download_url, { headers: { 'User-Agent': 'Flock' } }, (res) => {
        res.pipe(file);
        file.on('finish', () => { file.close(); resolve(); });
      }).on('error', (e) => { fs.unlink(tmp, () => {}); reject(e); });
    });
    writeSettings({ ...settings, lastDesktopUpdate: updated });
    // Run installer silently, then quit.
    const child = require('child_process').spawn(tmp, ['/S'], { detached: true, stdio: 'ignore' });
    child.unref();
    app.quit();
  } catch (err) {
    if (manual) dialog.showErrorBox('Update check failed', String(err && err.message ? err.message : err));
  }
}

function buildMenu() {
  const lan = Boolean(readSettings().lan);
  const template = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Open in browser', click: () => shell.openExternal(`http://127.0.0.1:${port}/`) },
        { label: 'Show data folder', click: () => shell.openPath(dataRoot) },
        { label: 'Show log', click: () => shell.openPath(logFile) },
        { label: 'Check for updates', click: () => { void checkForUpdates(true); } },
        { type: 'separator' },
        { role: process.platform === 'darwin' ? 'close' : 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }],
    },
    {
      label: 'View',
      submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }],
    },
    {
      label: 'Phone',
      submenu: [
        {
          label: lan ? 'Phone access is on (click to turn off)' : 'Turn on phone access (this Wi-Fi)',
          click: async () => {
            writeSettings({ ...readSettings(), lan: !lan });
            const choice = await dialog.showMessageBox({
              type: 'info',
              title: 'Flock',
              message: lan ? 'Phone access is now off.' : 'Phone access is now on for this Wi-Fi network.',
              detail: lan
                ? 'Flock restarts and listens on this computer only.'
                : 'Flock restarts. Open Settings → Remote control in the app to see the address and the code for your phone.',
              buttons: ['Restart now', 'Later'],
              defaultId: 0,
            });
            if (choice.response === 0) {
              app.relaunch();
              app.exit(0);
            }
          },
        },
        {
          label: 'About phone access',
          click: () => {
            dialog.showMessageBox({
              type: 'info',
              title: 'Flock on your phone',
              message: 'Your phone opens the same app from this computer.',
              detail: '1. Turn on phone access.\n2. Put the phone on the same Wi-Fi.\n3. In Flock open Settings → Remote control and scan the code.\n4. On the phone, use “Add to Home screen”.\n\nAway from home? Use a tunnel such as Cloudflare Tunnel and open the tunnel address.',
            });
          },
        },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// One Flock at a time: a second launch focuses the first window.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
}

app.whenReady().then(async () => {
  try {
    await startServer();
    buildMenu();
    createWindow();
    // Auto-check for updates shortly after launch.
    setTimeout(() => { void checkForUpdates(false); }, 5000);
  } catch (err) {
    dialog.showErrorBox('Flock could not start', String(err && err.message ? err.message : err));
    app.quit();
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (server) {
    try { server.kill(); } catch { /* ignore */ }
  }
});
