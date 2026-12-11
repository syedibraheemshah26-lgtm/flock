import fs from 'node:fs';
import path from 'node:path';
import { isPhoneRuntime, safeSpawn, safeSpawnSync } from './engines';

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

/** A Python binary that runs on this machine, or null. */
export function pythonBin(): string | null {
  // Phones have no child_process, so spawning Python can kill the app.
  if (isPhoneRuntime()) return null;
  for (const bin of ['python3', 'python']) {
    try {
      const out = safeSpawnSync(bin, ['--version'], { timeout: 3000, encoding: 'utf8' });
      if (!out.error) return bin;
    } catch { /* ignore */ }
  }
  return null;
}

/** Is Python available on this machine? */
export function hasPython(): boolean {
  return pythonBin() !== null;
}

function runLines(
  cmd: string,
  args: string[],
  cwd: string,
  onLine: (line: string) => void,
  timeoutMs: number,
): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = safeSpawn(cmd, args, { cwd, env: process.env });
    if (!child) { resolve({ code: 1, out: `${cmd} could not start` }); return; }
    let out = '';
    let done = false;
    const keep = (chunk: Buffer) => {
      const text = chunk.toString();
      out = (out + text).slice(-3000);
      text.split(/\r?\n/).forEach((line) => { if (line.trim()) onLine(line); });
    };
    const finish = (code: number) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, out });
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', (err) => { out += ` ${String(err)}`; finish(1); });
    child.on('close', (code) => finish(code ?? 1));
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      finish(1);
    }, timeoutMs);
  });
}

const PYTHON_HINT = 'In Termux run: pkg install python';

/**
 * Install Python and Graphify when they are missing. Runs the package manager
 * this machine has, then pip. Every line goes to onLine, so the install log in
 * the app shows what happened.
 */
export async function ensureGraphify(
  folder: string,
  onLine: (line: string) => void = () => {},
): Promise<{ ok: boolean; text: string }> {
  if (isPhoneRuntime()) {
    return { ok: false, text: 'Graphify needs Python, and the phone app cannot run it. Use the desktop app or Termux to get the project map.' };
  }
  let python = pythonBin();
  if (!python) {
    onLine('Python is missing. Trying to install it...');
    const installers: { cmd: string; args: string[] }[] = [];
    if ((process.env.PREFIX || '').includes('com.termux')) {
      installers.push({ cmd: 'pkg', args: ['install', '-y', 'python'] });
    }
    if (process.platform === 'linux') {
      installers.push({ cmd: 'sudo', args: ['-n', 'apt-get', 'install', '-y', 'python3', 'python3-pip'] });
      installers.push({ cmd: 'apt-get', args: ['install', '-y', 'python3', 'python3-pip'] });
      installers.push({ cmd: 'dnf', args: ['install', '-y', 'python3', 'python3-pip'] });
    }
    if (process.platform === 'darwin') installers.push({ cmd: 'brew', args: ['install', 'python'] });
    for (const step of installers) {
      onLine(`> ${step.cmd} ${step.args.join(' ')}`);
      const result = await runLines(step.cmd, step.args, folder, onLine, 240_000);
      python = pythonBin();
      if (python) break;
      if (result.code === 0) break;
    }
  }
  if (!python) {
    return { ok: false, text: `Python is not installed, so Graphify is skipped. Install Python, then press Reinstall. ${PYTHON_HINT}` };
  }
  onLine(`Python found: ${python}`);

  const hasPip = await runLines(python, ['-m', 'pip', '--version'], folder, () => {}, 30_000);
  if (hasPip.code !== 0) {
    onLine('pip is missing. Trying to add it...');
    await runLines(python, ['-m', 'ensurepip', '--upgrade'], folder, onLine, 120_000);
  }

  const base = ['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', 'graphifyy'];
  const tries = [base, [...base, '--user'], [...base, '--break-system-packages']];
  let last = '';
  for (const args of tries) {
    onLine(`> ${python} ${args.join(' ')}`);
    const result = await runLines(python, args, folder, onLine, 300_000);
    last = result.out;
    if (result.code === 0) {
      onLine('Graphify is ready.');
      return { ok: true, text: 'Graphify is ready. Press Build project map in Settings when you want a map.' };
    }
    if (!/externally-managed|permission denied|no module named pip/i.test(result.out)) break;
  }
  return { ok: false, text: `Graphify did not install. Run it by hand: pip install graphifyy. Last lines: ${last.trim().split('\n').slice(-3).join(' ')}` };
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
