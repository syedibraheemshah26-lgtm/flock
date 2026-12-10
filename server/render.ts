import fs from 'node:fs';
import path from 'node:path';
import type { StudioShot } from '../shared/types';
import type { Vault } from './vault';

// Cloud render: the shot HTML goes to the user's GitHub repository, a GitHub
// Actions run turns it into an MP4, and the file comes back into the vault.
// The video then lives in the repository too, so a stopped PC cannot lose it.

const API = 'https://api.github.com';
const WORKFLOW = 'render.yml';

export interface RenderConfig {
  repo: string;
  branch: string;
  token: string;
  fps: number;
  seconds: number;
  width: number;
  height: number;
  /** Empty when the settings are complete. */
  problem: string;
}

const clamp = (value: number, low: number, high: number, fallback: number) =>
  Number.isFinite(value) ? Math.min(high, Math.max(low, Math.round(value))) : fallback;

export function renderConfig(vault: Vault): RenderConfig {
  const s = vault.settings;
  const repo = String(s.githubRepo || '')
    .trim()
    .replace(/^https?:\/\/github\.com\//, '')
    .replace(/\.git$/, '')
    .replace(/\/$/, '');
  const branch = String(s.githubBranch || 'main').trim() || 'main';
  const token = String(s.githubToken || '').trim();
  const fps = clamp(Number(s.renderFps), 12, 60, 30);
  const seconds = clamp(Number(s.renderSeconds), 2, 30, 8);
  const [width, height] = String(s.renderSize || '1920x1080').split('x').map((v) => Number(v));

  const problem = !repo
    ? 'Add your GitHub repository first, as owner/name.'
    : !/^[\w.-]+\/[\w.-]+$/.test(repo)
      ? 'The repository must look like owner/name, for example me/flock-shots.'
      : !token
        ? 'Add a GitHub token that can write to the repository.'
        : '';

  return {
    repo,
    branch,
    token,
    fps,
    seconds,
    width: Number.isFinite(width) ? width : 1920,
    height: Number.isFinite(height) ? height : 1080,
    problem,
  };
}

interface GhInit {
  method?: string;
  body?: unknown;
}

async function gh<T>(cfg: RenderConfig, route: string, init: GhInit = {}): Promise<T> {
  const res = await fetch(`${API}${route}`, {
    method: init.method || 'GET',
    headers: {
      authorization: `Bearer ${cfg.token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'flock-studio',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const message = (data as { message?: string }).message || `GitHub said ${res.status}`;
    throw new Error(humanGitHubError(message, res.status));
  }
  return data as T;
}

function humanGitHubError(message: string, status: number): string {
  if (status === 401) return 'GitHub refused the token. Make a new token and save it again.';
  if (status === 403) return 'The token is not allowed to do this. It needs the repo and workflow rights.';
  if (status === 404) return 'GitHub could not find the repository or the render workflow. Check the name, and that the branch holds .github/workflows/render.yml.';
  return `GitHub: ${message}`;
}

/** Write a text file into the repository, replacing it when it is there. */
async function putFile(cfg: RenderConfig, filePath: string, body: string, message: string): Promise<void> {
  let sha: string | undefined;
  try {
    const found = await gh<{ sha?: string }>(cfg, `/repos/${cfg.repo}/contents/${filePath}?ref=${encodeURIComponent(cfg.branch)}`);
    sha = found.sha;
  } catch {
    // A missing file is the normal case on the first render.
  }
  await gh(cfg, `/repos/${cfg.repo}/contents/${filePath}`, {
    method: 'PUT',
    body: {
      message,
      content: Buffer.from(body, 'utf8').toString('base64'),
      branch: cfg.branch,
      ...(sha ? { sha } : {}),
    },
  });
}

interface Run {
  id: number;
  status: string;
  conclusion: string | null;
  created_at: string;
  html_url: string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function latestRun(cfg: RenderConfig, since: number): Promise<Run | undefined> {
  const data = await gh<{ workflow_runs?: Run[] }>(
    cfg,
    `/repos/${cfg.repo}/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&branch=${encodeURIComponent(cfg.branch)}&per_page=10`,
  );
  return (data.workflow_runs || []).find((run) => Date.parse(run.created_at) >= since - 10_000);
}

async function waitForRun(cfg: RenderConfig, since: number, say: (text: string) => void): Promise<Run | undefined> {
  const deadline = Date.now() + 20 * 60_000;
  let run: Run | undefined;
  while (Date.now() < deadline) {
    if (!run) {
      run = await latestRun(cfg, since);
      if (run) say('GitHub is building the video. This takes one to three minutes.');
    } else {
      const fresh = await gh<Run>(cfg, `/repos/${cfg.repo}/actions/runs/${run.id}`);
      run = fresh;
      if (fresh.status === 'completed') return fresh;
      say(`GitHub is building the video (${fresh.status}).`);
    }
    await sleep(12_000);
  }
  return run;
}

async function downloadMp4(cfg: RenderConfig, filePath: string): Promise<Buffer> {
  const data = await gh<{ content?: string }>(cfg, `/repos/${cfg.repo}/contents/${filePath}?ref=${encodeURIComponent(cfg.branch)}`);
  if (!data.content) throw new Error('The render finished, but the MP4 is not in the repository.');
  return Buffer.from(data.content.replace(/\n/g, ''), 'base64');
}

export function startCloudRender(vault: Vault, shot: StudioShot, emit: () => void): { ok: boolean; text: string } {
  const cfg = renderConfig(vault);
  if (cfg.problem) return { ok: false, text: cfg.problem };
  if (!shot.html.trim()) return { ok: false, text: 'This shot has no HTML yet. Ask the agent to make it first.' };
  if (shot.renderStatus === 'queued' || shot.renderStatus === 'running') {
    return { ok: false, text: 'This shot is already rendering on GitHub.' };
  }

  shot.renderWhere = 'cloud';
  shot.renderStatus = 'queued';
  shot.renderMessage = 'Sending the shot to GitHub…';
  vault.saveShot(shot);
  emit();

  void runCloud(vault, shot.id, cfg, emit).catch((err: unknown) => {
    finish(vault, shot.id, 'failed', String((err as Error)?.message || err), emit);
  });

  return { ok: true, text: 'Rendering on GitHub. You can close this window; the video also goes into your repository.' };
}

function finish(vault: Vault, shotId: string, status: StudioShot['renderStatus'], message: string, emit: () => void, mp4?: string): void {
  const shot = vault.shot(shotId);
  if (!shot) return;
  shot.renderStatus = status;
  shot.renderMessage = message;
  if (mp4 !== undefined) shot.mp4 = mp4;
  vault.saveShot(shot);
  emit();
}

async function runCloud(vault: Vault, shotId: string, cfg: RenderConfig, emit: () => void): Promise<void> {
  const shot = vault.shot(shotId);
  if (!shot) return;
  const say = (text: string) => finish(vault, shotId, 'running', text, emit);

  say('Uploading the shot to GitHub…');
  const inPath = `renders/in/${shotId}.html`;
  const outPath = `renders/out/${shotId}.mp4`;
  await putFile(cfg, inPath, shot.html, `Flock: shot for render ${shotId}`);

  const since = Date.now();
  await gh(cfg, `/repos/${cfg.repo}/actions/workflows/${WORKFLOW}/dispatches`, {
    method: 'POST',
    body: {
      ref: cfg.branch,
      inputs: {
        shot: inPath,
        out: outPath,
        fps: String(cfg.fps),
        seconds: String(cfg.seconds),
        width: String(cfg.width),
        height: String(cfg.height),
      },
    },
  });

  const run = await waitForRun(cfg, since, say);
  if (!run) {
    return finish(vault, shotId, 'failed', 'No render run showed up on GitHub. Check that the branch holds .github/workflows/render.yml.', emit);
  }
  if (run.conclusion !== 'success') {
    return finish(vault, shotId, 'failed', `The GitHub render did not finish well (${run.conclusion || 'no result'}). Open the run log: ${run.html_url}`, emit);
  }

  say('Downloading the MP4 into your vault…');
  const bytes = await downloadMp4(cfg, outPath);
  const dir = path.join(vault.root, 'renders');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${shotId}.mp4`), bytes);
  finish(
    vault,
    shotId,
    'done',
    `Ready: ${(bytes.length / 1_048_576).toFixed(1)} MB. The MP4 is in your vault and in the repository under ${outPath}.`,
    emit,
    `renders/${shotId}.mp4`,
  );
}
