import fs from 'node:fs';
import path from 'node:path';
import { safeSpawn, safeSpawnSync } from './engines';

export interface GraphSummary {
  path: string;
  nodes: number;
  edges: number;
  communities: number;
  topNodes: string[];
}

/** Where Graphify writes its output inside a project folder. */
export function graphPath(folder: string): string {
  return path.join(folder, 'graphify-out', 'graph.json');
}

export function hasGraph(folder: string): boolean {
  try { return fs.existsSync(graphPath(folder)); } catch { return false; }
}

/** Read a short summary without loading a huge file into the prompt. */
export function graphSummary(folder: string): GraphSummary | null {
  const file = graphPath(folder);
  try {
    if (!fs.existsSync(file)) return null;
    const stat = fs.statSync(file);
    if (stat.size > 50 * 1024 * 1024) return null;
    const raw = fs.readFileSync(file, 'utf8');
    const data = JSON.parse(raw) as Record<string, unknown>;
    const nodes = Array.isArray(data.nodes) ? data.nodes
      : Array.isArray(data.vertices) ? data.vertices
      : Array.isArray(data.entities) ? data.entities : [];
    const edges = Array.isArray(data.edges) ? data.edges
      : Array.isArray(data.links) ? data.links
      : Array.isArray(data.connections) ? data.connections : [];
    const communities = data.communities && typeof data.communities === 'object'
      ? Object.keys(data.communities as object).length
      : Array.isArray(data.communities) ? data.communities.length : 0;
    const topNodes: string[] = [];
    for (const n of nodes.slice(0, 8)) {
      if (n && typeof n === 'object') {
        const o = n as Record<string, unknown>;
        const label = o.label || o.name || o.id || o.title;
        if (label) topNodes.push(String(label).slice(0, 60));
      } else if (typeof n === 'string') {
        topNodes.push(n.slice(0, 60));
      }
    }
    return { path: file, nodes: nodes.length, edges: edges.length, communities, topNodes };
  } catch {
    return null;
  }
}

/** Is Python available on this machine? */
export function hasPython(): boolean {
  // Phones have no child_process, so spawning Python can kill the app.
  if (process.env.FLOCK_PHONE === '1' || process.env.FLOCK_INSTALL_DIR) return false;
  for (const bin of ['python3', 'python']) {
    try {
      const out = safeSpawnSync(bin, ['--version'], { timeout: 3000, encoding: 'utf8' });
      if (!out.error) return true;
    } catch { /* ignore */ }
  }
  return false;
}

/** Run Graphify on a folder. Returns a short result text. */
export function buildGraph(folder: string): Promise<{ ok: boolean; text: string }> {
  return new Promise((resolve) => {
    if (!hasPython()) {
      resolve({ ok: false, text: 'Python is not available on this device. Install Python, then: pip install graphifyy' });
      return;
    }
    const python = safeSpawnSync('python3', ['--version'], { timeout: 3000 }).error ? 'python' : 'python3';
    // Try the module form first, then the CLI entry point.
    const attempts: { cmd: string; args: string[] }[] = [
      { cmd: python, args: ['-m', 'graphify', folder, '--code-only'] },
      { cmd: 'graphify', args: [folder, '--code-only'] },
    ];
    let i = 0;
    const runNext = () => {
      if (i >= attempts.length) {
        resolve({ ok: false, text: 'Graphify is not installed. Install it with: pip install graphifyy' });
        return;
      }
      const { cmd, args } = attempts[i++];
      const child = safeSpawn(cmd, args, { cwd: folder, env: process.env });
      if (!child) { resolve({ ok: false, text: 'Python is not available on this device. Install Python, then: pip install graphifyy' }); return; }
      let out = '';
      let err = '';
      child.stdout.on('data', (c: Buffer) => { out += c.toString(); });
      child.stderr.on('data', (c: Buffer) => { err += c.toString(); });
      child.on('error', () => runNext());
      child.on('close', (code) => {
        if (code === 0) {
          const tail = (out || err).trim().split('\n').slice(-6).join('\n');
          resolve({ ok: true, text: tail || 'Project map built.' });
        } else {
          // Try the next form.
          if (i < attempts.length) runNext();
          else resolve({ ok: false, text: (err || out || `Graphify exited with code ${code}`).trim().slice(-800) });
        }
      });
    };
    runNext();
  });
}
