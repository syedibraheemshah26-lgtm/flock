import fs from 'node:fs';
import path from 'node:path';
import { safeSpawnSync } from './engines';

/**
 * A small map of a project, made by Flock itself.
 *
 * The agent reads this map instead of opening many source files. The map lists
 * every file, the names it exports and what it imports. When `ctags` is on the
 * machine, its symbols are added too. No Python is needed, so this works on a
 * phone in Termux and on the desktop.
 */

const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'dist-server', 'build', '.next', '.flock', '.venv',
  '__pycache__', 'coverage', '.cache', '.turbo', 'out', 'release', 'target', 'Pods',
]);
const CODE_EXT = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.java', '.kt',
  '.swift', '.rb', '.php', '.c', '.h', '.cpp', '.hpp', '.cs', '.sh', '.sql', '.css', '.html',
]);
const MAX_FILES = 400;
const MAX_DEPTH = 6;
const MAX_READ = 200 * 1024;
const MAX_SYMBOLS = 25;
const MAX_IMPORTS = 10;
const MAX_MAP_CHARS = 14_000;
const FRESH_MS = 10 * 60 * 1000;

export interface MapResult {
  ok: boolean;
  /** Short sentence for the app. */
  text: string;
  /** The map itself. */
  map: string;
  path: string;
  files: number;
  symbols: number;
  tool: 'ctags' | 'node';
}

/** Where the map is saved inside a project. */
export function mapFile(folder: string): string {
  return path.join(folder, '.flock', 'project-map.md');
}

function walk(folder: string): string[] {
  const out: string[] = [];
  const visit = (dir: string, depth: number) => {
    if (out.length >= MAX_FILES || depth > MAX_DEPTH) return;
    let list: fs.Dirent[] = [];
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of list) {
      if (out.length >= MAX_FILES) return;
      const name = entry.name;
      if (name.startsWith('.') || SKIP_DIRS.has(name)) continue;
      const full = path.join(dir, name);
      if (entry.isDirectory()) { visit(full, depth + 1); continue; }
      if (!CODE_EXT.has(path.extname(name).toLowerCase())) continue;
      out.push(path.relative(folder, full));
    }
  };
  visit(folder, 0);
  return out;
}

function namesIn(src: string): string[] {
  const names = new Set<string>();
  const add = (n: string) => {
    const t = n.trim();
    if (/^[A-Za-z_$][\w$]*$/.test(t)) names.add(t);
  };
  for (const m of src.matchAll(/\bexport\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)/g)) add(m[1]);
  for (const m of src.matchAll(/\bexport\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(',')) add((part.trim().split(/\s+as\s+/).pop() || ''));
  }
  for (const m of src.matchAll(/^[ \t]*(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)/gm)) add(m[1]);
  for (const m of src.matchAll(/^[ \t]*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/gm)) add(m[1]);
  return [...names].slice(0, MAX_SYMBOLS);
}

function importsIn(src: string): string[] {
  const out = new Set<string>();
  for (const m of src.matchAll(/(?:from\s*|require\(\s*|import\s*)['"]([^'"]+)['"]/g)) out.add(m[1]);
  return [...out].slice(0, MAX_IMPORTS);
}

/** ctags on this machine, or null. A phone without Termux has no ctags. */
function ctagsBin(): string | null {
  for (const bin of ['ctags', 'universal-ctags']) {
    const r = safeSpawnSync(bin, ['--version'], { timeout: 8000, encoding: 'utf8' });
    if (!r.error && r.status === 0) return bin;
  }
  return null;
}

/** Symbols per file from ctags `-x` output (name, kind, line, file, ...). */
function ctagsSymbols(bin: string, folder: string): Map<string, string[]> | null {
  const r = safeSpawnSync(
    bin,
    ['-R', '-x', '--exclude=node_modules', '--exclude=.git', '--exclude=dist', '--exclude=build', '.'],
    { cwd: folder, timeout: 25_000, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
  );
  if (r.error || r.status !== 0 || !r.stdout) return null;
  const out = new Map<string, string[]>();
  for (const line of String(r.stdout).split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 4) continue;
    const [name, , , file] = cols;
    const rel = file.replace(/^\.\//, '');
    if (!name || !rel) continue;
    const list = out.get(rel) || [];
    if (list.length < MAX_SYMBOLS && !list.includes(name)) list.push(name);
    out.set(rel, list);
  }
  return out.size ? out : null;
}

/**
 * Build the map and save it to <project>/.flock/project-map.md.
 * Returns a short sentence for the app and the map text.
 */
export function buildProjectMap(folder: string): MapResult {
  const file = mapFile(folder);
  const files = walk(folder);
  const bin = ctagsBin();
  const tagged = bin ? ctagsSymbols(bin, folder) : null;

  const lines: string[] = [
    '# Project map',
    '',
    `Folder: ${folder}`,
    '',
    'Each line: file | names it exports | what it imports.',
    '',
  ];
  let symbols = 0;
  for (const rel of files) {
    let src = '';
    try {
      const stat = fs.statSync(path.join(folder, rel));
      if (stat.size > MAX_READ) continue;
      src = fs.readFileSync(path.join(folder, rel), 'utf8');
    } catch { continue; }
    const fromCtags = tagged?.get(rel) || [];
    const names = fromCtags.length ? fromCtags : namesIn(src);
    const imports = importsIn(src);
    symbols += names.length;
    const parts = [`\`${rel}\``];
    if (names.length) parts.push(`exports: ${names.join(', ')}`);
    if (imports.length) parts.push(`imports: ${imports.join(', ')}`);
    lines.push(parts.join(' | '));
    if (lines.join('\n').length > MAX_MAP_CHARS) {
      lines.push('', `The map stops here. ${files.length} files in all. Use ls or grep for the rest.`);
      break;
    }
  }
  const map = lines.join('\n');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, map + '\n');
  } catch { /* a read-only folder still gets the text for this turn */ }

  const how = tagged ? 'ctags' : 'source names';
  const text = files.length
    ? `Project map ready: ${files.length} files and ${symbols} names (${how}). It is saved at ${file}.`
    : 'This folder has no code files, so the project map is empty.';
  return { ok: files.length > 0, text, map, path: file, files: files.length, symbols, tool: tagged ? 'ctags' : 'node' };
}

/** The saved map, when it is younger than `freshMs`. */
export function readProjectMap(folder: string, freshMs = FRESH_MS): string | null {
  try {
    const file = mapFile(folder);
    const stat = fs.statSync(file);
    if (Date.now() - stat.mtimeMs > freshMs) return null;
    const text = fs.readFileSync(file, 'utf8');
    return text.trim() ? text : null;
  } catch { return null; }
}

/**
 * The prompt section for a chat. The first turn gets the whole map, so the
 * agent can find a file without reading many others. Later turns get only the
 * path, because the agent already saw the map.
 */
export async function mapPrompt(folder: string, firstTurn: boolean): Promise<string | null> {
  const map = await ensureProjectMap(folder);
  if (!map) return null;
  if (!firstTurn) {
    return `# Project map\n\nIt is saved at ${mapFile(folder)}. Read it only when you need the file list. Do not re-read files you already know.`;
  }
  return [
    '# Project map',
    '',
    'This lists every file, the names it exports and what it imports.',
    'Use it to pick the file you need. Open a file only when you will change it.',
    'Do not read a file again just to look around.',
    '',
    map.replace(/^# Project map\r?\n+/, '').slice(0, 12_000),
  ].join('\n');
}

/** The map text, rebuilt when it is missing or old. */
export async function ensureProjectMap(folder: string, freshMs = FRESH_MS): Promise<string | null> {
  const fresh = readProjectMap(folder, freshMs);
  if (fresh) return fresh;
  try {
    const made = buildProjectMap(folder);
    return made.map || null;
  } catch {
    return null;
  }
}
