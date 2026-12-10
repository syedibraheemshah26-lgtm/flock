// The cloud entry point. Landing page, sign-in, downloads and sync only.
// No vault, no runner, no agent, no engine install. This file imports almost
// nothing, so the cloud boots with just express and tsx installed — light
// enough for a 256 MB host. The desktop and phone apps do all the heavy work.
import express from 'express';
import { mountAuth } from './auth';
import { mountSync } from './sync';
import { mountLanding } from './landing';
import { mountRelay } from './relay';
import { mountCloudState } from './cloudState';

const PORT = Number(process.env.PORT || process.env.SERVER_PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

const app = express();
app.use(express.json({ limit: '8mb' }));
app.use(express.urlencoded({ extended: false }));

app.get('/api/health', (_req, res) => res.json({ ok: true, version: '0.2.0', cloud: true }));

mountAuth(app);
mountSync(app);
mountRelay(app);
mountCloudState(app);
mountLanding(app);

app.listen(PORT, HOST, () => {
  console.log(`Flock cloud on http://${HOST}:${PORT}  (landing + sign-in + sync only — no vault, no runner)`);
});
