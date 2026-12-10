# Render a shot to a video

A shot is one HTML file. To get an MP4 you pick one of two ways in the studio:
open the studio, press **Render**, and choose. Each choice says what it does.

## 1. Cloud render (GitHub) — the default

GitHub builds the MP4, not your PC.

1. The app writes the shot to your repository as `renders/in/<shot id>.html`.
2. The app starts the workflow `.github/workflows/render.yml` on your branch.
3. The workflow installs Playwright and ffmpeg, then
   `scripts/render-shot.mjs` walks the shot frame by frame: it fakes the page
   clock, seeks every CSS animation to the frame time, and takes a screenshot.
4. ffmpeg writes `renders/out/<shot id>.mp4` and the run commits it to the
   branch.
5. The app downloads that MP4 into your vault, at `vault/renders/`.

The shot and the video both stay in the repository. A closed PC or a closed app
cannot lose them. A render takes one to three minutes.

### What you need

| Thing | Where |
|---|---|
| The render repository, as `owner/name` (a separate repo is fine — it holds the workflow and gets the videos) | studio → Render → **GitHub repo** |
| The branch that holds the workflow | studio → Render → **Branch** (usually `main`) |
| A GitHub token | studio → Render → **GitHub token** |

Make the token on GitHub: **Settings → Developer settings → Personal access
tokens → Fine-grained tokens → Generate new token**.

- Repository access: only the one repository.
- Permissions: **Contents: Read and write**, **Actions: Read and write**, and
  **Workflows: Read and write**.
- The `Workflows` right matters: without it GitHub refuses to start a workflow.

The token is stored on the server, in `vault/settings.json`. It never goes to the browser: `/api/state` sends an empty token and a `hasGithubToken` flag. On a host you can instead set the environment variable `FLOCK_GITHUB_TOKEN`, and then you do not have to paste the token in the studio at all.
Keep `vault/` out of git — the shipped `.gitignore` already does.

Public repositories render on GitHub's free minutes. Private repositories use
your own Actions minutes.

### Length and frame size

| Setting | Default | Range |
|---|---|---|
| Seconds | 8 | 2 to 30 |
| Frames per second | 30 | 12 to 60 |
| Frame size | 1920x1080 | any size that fits the shot |

A long shot at 60 fps means many screenshots. 8 seconds at 30 fps is about 240
frames, which is a good default.

### If a canvas shot looks wrong

Frames taken from a canvas can repeat, because a painted canvas has no CSS
animation to seek. Give the shot this function:

```js
window.__flockSeek = (ms) => { draw(ms / 1000); };
```

The renderer calls it for every frame with the time in milliseconds.

## 2. This device

The studio records the stage in your browser with `getDisplayMedia`. Choose this
option for a quick check.

- It uses the CPU of this PC.
- The window must stay open. If the app or the PC stops before you press
  **Stop**, the recording is gone.
- The file lands in your Downloads folder as a `.webm`.
- Nothing is uploaded.

## A separate repository for videos

The code ships a ready-made folder for that case: `render-repo/`. It holds the
workflow, the renderer script and its own README. Push it as the root of a new
repository, then name that repository in the studio. Nothing else is needed.

## Run the renderer by hand

On any machine with Node, Playwright, and ffmpeg:

```bash
node scripts/render-shot.mjs --shot renders/in/shot.html --out out/shot.mp4 \
  --fps 30 --seconds 8 --width 1920 --height 1080
```
