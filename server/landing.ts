import fs from 'node:fs';
import path from 'node:path';
import type { Express } from 'express';
import { FLOCK_HOME } from './vault';

// The cloud's front door. One page: what Flock is, and two buttons. The buttons
// point at files you put in the `downloads` folder on the host, next to the
// code. Until you put files there, they say "coming soon" instead of breaking.

const HTML = (downloads: { desktop: string | null; android: string | null; apkName: string | null; exeName: string | null }) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Flock — many agents, one canvas</title>
<meta name="description" content="Flock runs coding agents on one canvas, on your own computer. Your work syncs between your devices. Nothing runs on the cloud.">
<style>
  :root{--bg:#0b0d12;--panel:#141922;--line:#252b38;--ink:#e8ecf4;--muted:#9aa3b5;--accent:#ff8a3d}
  *{box-sizing:border-box}
  body{margin:0;background:radial-gradient(900px 500px at 20% -10%,#2a1c12 0,transparent 60%),radial-gradient(800px 500px at 90% 0,#12203a 0,transparent 55%),var(--bg);color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
  .wrap{max-width:880px;margin:0 auto;padding:56px 20px 72px}
  .eyebrow{display:inline-flex;gap:8px;align-items:center;border:1px solid var(--line);background:rgba(20,25,34,.7);padding:6px 12px;border-radius:999px;font-size:13px;color:var(--muted)}
  .eyebrow b{color:var(--accent);font-weight:700}
  h1{font-size:clamp(38px,7vw,64px);line-height:1.02;margin:22px 0 14px;letter-spacing:-.02em}
  h1 span{background:linear-gradient(92deg,#ff8a3d,#ffb25e 45%,#ff6b4a);-webkit-background-clip:text;background-clip:text;color:transparent}
  .lead{color:var(--muted);max-width:620px;font-size:18px;margin:0 0 30px}
  .cards{display:grid;grid-template-columns:1fr 1fr;gap:14px}
  @media(max-width:640px){.cards{grid-template-columns:1fr}}
  .card{background:rgba(20,25,34,.82);border:1px solid var(--line);border-radius:18px;padding:22px}
  .card h2{margin:0 0 6px;font-size:19px}
  .card p{margin:0 0 16px;color:var(--muted);font-size:14.5px}
  .btn{display:inline-flex;align-items:center;gap:8px;border-radius:12px;padding:12px 18px;font-weight:650;text-decoration:none;font-size:15px;border:1px solid transparent}
  .btn.primary{background:linear-gradient(120deg,#ff8a3d,#ff6b4a);color:#171310}
  .btn.ghost{background:#fff1;border-color:var(--line);color:var(--ink)}
  .btn[aria-disabled="true"]{opacity:.55;pointer-events:none}
  .rows{display:grid;gap:10px;margin-top:34px}
  .row{display:flex;gap:14px;background:rgba(20,25,34,.6);border:1px solid var(--line);border-radius:14px;padding:16px 18px}
  .row b{display:block}
  .row p{margin:2px 0 0;color:var(--muted);font-size:14.5px}
  .num{flex:none;width:30px;height:30px;border-radius:50%;background:#ff8a3d22;color:var(--accent);display:grid;place-items:center;font-weight:700;font-size:14px;border:1px solid #ff8a3d55}
  footer{margin-top:40px;color:var(--muted);font-size:13px}
  code{background:#fff1;padding:1px 6px;border-radius:6px}
</style>
</head>
<body>
<main class="wrap">
  <span class="eyebrow"><b>●</b> Runs on your computer — not in this page</span>
  <h1>Many agents.<br>One <span>canvas</span>.</h1>
  <p class="lead">Flock puts your coding agents on one board. Each agent has its own chat, its own account, and its own place to work. When one account runs out, the next one carries on. And your projects stay in step across your devices, so you can start on the desktop and finish on the phone.</p>

  <div class="cards">
    <section class="card">
      <h2>Desktop app</h2>
      <p>The full Flock. Open it, press <b>Install</b> for Claude Code, Codex, OpenCode or the DeepSeek Harness, add your accounts, and work. Everything stays on this machine.</p>
      ${downloads.desktop
        ? `<a class="btn primary" href="/downloads/${downloads.desktop}">⬇ Download for desktop</a>`
        : `<a class="btn primary" aria-disabled="true">⬇ Desktop download — coming soon</a>`}
    </section>
    <section class="card">
      <h2>Phone app</h2>
      <p>Open the same Flock on your phone, pair it with your account below, and pick up where the desktop stopped. Android APK, or add the page to your home screen.</p>
      ${downloads.android
        ? `<a class="btn primary" href="/downloads/${downloads.android}">⬇ Download the APK</a>`
        : `<a class="btn ghost" aria-disabled="true">⬇ APK — coming soon</a>`}
    </section>
  </div>

  <div class="rows">
    <div class="row"><span class="num">1</span><div><b>Install the app on your device</b><p>Desktop or phone. The app runs the agents locally — this cloud page never runs a chat for you.</p></div></div>
    <div class="row"><span class="num">2</span><div><b>Pair with your account</b><p>In the app, open Settings → Sync, type this cloud address and your account password once. The password is not stored.</p></div></div>
    <div class="row"><span class="num">3</span><div><b>Work on any device</b><p>Chats, canvases, notes and settings sync between your devices. Keys, tokens and account sign-ins never leave the device that holds them.</p></div></div>
  </div>

  <footer>
    <p>This page is only a doorway. The app itself runs on your own computer and phone — see the Desktop and Phone buttons above. Your account password guards the sync, and nothing else lives here.</p>
  </footer>
</main>
</body>
</html>`;

function firstFile(dir: string, test: (name: string) => boolean): string | null {
  try {
    const names = fs.readdirSync(dir);
    const hit = names.find(test);
    return hit || null;
  } catch {
    return null;
  }
}

/** Serve the landing page and the download files, for cloud mode only. */
export function mountLanding(app: Express): void {
  const downloadsDir = path.join(FLOCK_HOME, 'downloads');
  fs.mkdirSync(downloadsDir, { recursive: true });

  app.get('/', (_req, res) => {
    const desktop = firstFile(downloadsDir, (n) => /desktop/i.test(n) && /\.(exe|dmg|appimage|zip|tar\.gz)$/i.test(n));
    const android = firstFile(downloadsDir, (n) => /\.apk$/i.test(n));
    res.type('html').send(HTML({ desktop, android, apkName: android, exeName: desktop }));
  });

  app.get('/downloads/:name', (req, res, next) => {
    const name = path.basename(String(req.params.name || ''));
    if (!name || name.startsWith('.')) return next();
    const file = path.join(downloadsDir, name);
    if (!fs.existsSync(file)) return next();
    res.download(file, name);
  });

  app.get('/api/downloads', (_req, res) => {
    const desktop = firstFile(downloadsDir, (n) => /desktop/i.test(n) && /\.(exe|dmg|appimage|zip|tar\.gz)$/i.test(n));
    const android = firstFile(downloadsDir, (n) => /\.apk$/i.test(n));
    res.json({ desktop, android });
  });
}
