# Flock renders

This repository holds the shots and the videos of the Flock animation studio.

- `renders/in/` — the shot HTML that Flock sends here.
- `renders/out/` — the finished MP4 files.
- `.github/workflows/render.yml` — the render job.
- `scripts/render-shot.mjs` — the renderer: Playwright takes one screenshot per
  frame, ffmpeg turns the frames into an MP4.

Set this repository in the Flock studio, under **Render → GitHub repo**. The
token you paste there needs **Contents**, **Actions** and **Workflows** rights on
this repository.

Make a video by hand: **Actions → Render studio shot → Run workflow**, and give
the path of a shot in `renders/in/`.
