import type { StudioStyle } from '../shared/types';

// Styles are the look of a shot. The built-in ones are starting points; a custom
// style is a name, a palette and a note you write yourself.
export const BUILTIN_STYLES: StudioStyle[] = [
  {
    id: 'minimal-mono',
    name: 'Minimal Mono',
    note: 'Black and white, one accent, generous space. Slow fades and precise type. No shadows.',
    palette: ['#0b0b0c', '#ffffff', '#f5f5f4', '#8b8b8f', '#ff4d2e'],
    custom: false,
  },
  {
    id: 'flat-corporate',
    name: 'Flat Corporate',
    note: 'Clean flat shapes, soft blue and grey, simple icons. Slides in from the side, small overshoot.',
    palette: ['#0e1726', '#1d4ed8', '#3b82f6', '#e8eef7', '#f8fafc'],
    custom: false,
  },
  {
    id: 'neon-grid',
    name: 'Neon Grid',
    note: 'Dark violet background, grid floor, glowing cyan and magenta lines. Fast motion, light trails.',
    palette: ['#08040f', '#7c3aed', '#22d3ee', '#f472b6', '#e9d5ff'],
    custom: false,
  },
  {
    id: 'paper-ink',
    name: 'Paper and Ink',
    note: 'Warm paper, ink black, hand drawn underlines and wobbly strokes. Gentle 2D motion.',
    palette: ['#f7f1e3', '#1c1917', '#b45309', '#0f766e', '#e7dcc3'],
    custom: false,
  },
  {
    id: 'kinetic-type',
    name: 'Kinetic Type',
    note: 'Type is the picture: huge words, tight tracking, words that slide, stack and cut. Bold.',
    palette: ['#000000', '#fafafa', '#ffd166', '#ef476f', '#118ab2'],
    custom: false,
  },
  {
    id: 'iso-tech',
    name: 'Isometric Tech',
    note: 'Isometric blocks and arrows in 3D, teal and orange, clean perspective, camera-like moves.',
    palette: ['#0b1220', '#14b8a6', '#f59e0b', '#334155', '#e2e8f0'],
    custom: false,
  },
  {
    id: 'retro-crt',
    name: 'Retro CRT',
    note: 'Scanlines, chromatic edges, chunky pixel type, green phosphor. Slight flicker and roll.',
    palette: ['#04110a', '#39ff14', '#0aff9d', '#0a2a1a', '#c8ffd4'],
    custom: false,
  },
  {
    id: 'soft-gradient',
    name: 'Soft Gradient',
    note: 'Large blurred gradients, glass cards, calm easing. Depth from blur, not lines.',
    palette: ['#101828', '#6366f1', '#ec4899', '#22d3ee', '#f9fafb'],
    custom: false,
  },
  {
    id: 'graph',
    name: 'Line graph',
    note: 'One smooth line draws itself, then a big number counts up. Black on white or white on black. No grid, no legend, one quiet caption.',
    palette: ['#ffffff', '#0a0a0a', '#8a8a8a', '#f4f4f4', '#111111'],
    custom: false,
  },
  {
    id: 'voxel',
    name: 'Voxel build',
    note: 'Minecraft-like blocks that stack themselves into a small scene. Chunky cubes, hard light, colours from a small palette. Each block lands with a snap.',
    palette: ['#7ec8ff', '#4f9d3a', '#8b5a2b', '#c0c0c0', '#f7d35b'],
    custom: false,
  },
  {
    id: 'low-poly',
    name: 'Low-poly 3D',
    note: 'PS1-era triangles, wobbling vertices and light dithering. Slow camera drift, small caps in yellow at the bottom.',
    palette: ['#0d1b2a', '#d8e2dc', '#e9edc9', '#f4d35e', '#7f8c8d'],
    custom: false,
  },
  {
    id: 'space',
    name: 'Flat space',
    note: 'Flat vector space: glowing planets with a dark crescent, twinkling stars, bright label tags and a scale line. Calm, wide, lots of black.',
    palette: ['#05060f', '#1b2a4a', '#6ea8ff', '#ffd166', '#e8eefc'],
    custom: false,
  },
  {
    id: 'line-art',
    name: 'Line art',
    note: 'Black and white line art on plain paper: hairline strokes, one dot that travels and leaves the drawing behind. No fills, no shadows.',
    palette: ['#fafafa', '#111111', '#7a7a7a', '#e5e5e5', '#111111'],
    custom: false,
  },
  {
    id: 'exploded',
    name: 'Exploded view',
    note: 'One object opens into layers, each layer slides apart, then leader lines and small labels name every part. Clean product look.',
    palette: ['#0e1116', '#d7dde6', '#8a97a8', '#4f9dff', '#f5f7fa'],
    custom: false,
  },
  {
    id: 'route-map',
    name: 'Route map',
    note: 'A white map seen at an angle. A route draws itself, a pin drops, an ETA counts down and a small card shows the destination.',
    palette: ['#f7f9fc', '#c9d4e2', '#2b6cff', '#111827', '#e8eef7'],
    custom: false,
  },
  {
    id: 'stick',
    name: 'Stick explainer',
    note: 'Bright cartoon world, stick people with big faces, snappy whip transitions, one or two words per beat and a clean caption bar.',
    palette: ['#ffffff', '#111111', '#ffd23f', '#4cc9f0', '#f72585'],
    custom: false,
  },
];

// The extra rules a style brings. The studio attaches the matching skill to the
// chat, so the agent reads the full note in the prompt and in the chat itself.
export const STYLE_SKILLS: Record<string, { name: string; body: string }> = {
  graph: {
    name: 'anim-graph',
    body: '# Line graph shot\n\n- One line, one number. The line draws left to right in 1.2 s with ease-out.\n- The number counts up in step with the line, same duration, no separate beat.\n- Put the value in the top third; the line sits low. No axes, no grid, no legend.\n- A single caption, under 8 words, fades in last.\n- End on 1.5 s of stillness so the loop restarts clean.\n',
  },
  voxel: {
    name: 'anim-voxel',
    body: '# Voxel build shot\n\n- Every shape is a cube drawn with CSS 3D transforms or small divs. No images.\n- Build bottom to top, 40 to 80 ms per block, with a 1.05 scale snap on landing.\n- Three light angles only: top bright, left mid, right dark. One colour per material.\n- The camera stays still. Motion comes from the build, not the view.\n- Finish with one small change: a light, a flag or a puff of smoke.\n',
  },
  'low-poly': {
    name: 'anim-low-poly',
    body: '# Low-poly shot\n\n- Build shapes from triangles (SVG polygons or CSS clip-path), 8 to 20 faces per object.\n- Shade each face with a flat colour from the palette, then add a 2 step dither overlay.\n- The camera drifts slowly: 4 percent scale over 8 s, no shake.\n- Small yellow captions, 14 px at 1080p, bottom left, one line.\n- Keep vertices still. Wobble reads as noise at small sizes.\n',
  },
  space: {
    name: 'anim-space',
    body: '# Flat space shot\n\n- Deep background, then planets: a lit face plus a dark crescent, drawn with two circles.\n- Stars: 40 to 80 dots, 0.3 to 1 px, twinkle by opacity only, offset so they never pulse together.\n- Motion is slow and wide: parallax at 0.2x and 0.5x, one 6 s push in.\n- Labels are bright tags with a thin leader line and a small number for scale.\n- Never add lens flares or glow blobs. Flat and quiet wins.\n',
  },
  'line-art': {
    name: 'anim-line-art',
    body: '# Line art shot\n\n- Paper background, one black stroke weight (1.5 to 2 px at 1080p), no fills.\n- Draw with stroke-dasharray and stroke-dashoffset over 1 to 2 s, one path after another.\n- One dot marks the moving point. It leads, the line follows.\n- At the end, only one short line of text appears. Nothing else moves.\n- Keep the drawing inside the middle 80 percent.\n',
  },
  exploded: {
    name: 'anim-exploded',
    body: '# Exploded view shot\n\n- One object in 4 to 6 layers, drawn as simple rounded shapes at a slight angle.\n- Hold the assembled object 1 s, then slide layers apart on the Y axis with a 60 ms stagger.\n- Each layer gets a 1 px leader line to a small label. Labels appear after the layer lands.\n- Labels are two words at most. Align them on one side.\n- Close by sliding everything back together.\n',
  },
  'route-map': {
    name: 'anim-route-map',
    body: '# Route map shot\n\n- A pale map plane tilted with CSS 3D (rotateX 55deg), blocks in light grey for buildings.\n- The route is one path that draws itself in 2 s with a rounded cap.\n- The start dot pulses once. The end pin drops and overshoots by 10 percent.\n- A small card slides in with the distance and the ETA, digits counting down.\n- Keep the whole route inside the middle 70 percent of the frame.\n',
  },
  stick: {
    name: 'anim-stick',
    body: '# Stick explainer shot\n\n- Flat bright background, black stick figures with a big head circle and two dot eyes.\n- One idea per beat. Cut, do not pan: a 120 ms whip or a hard cut between beats.\n- Captions: one or two words, bottom centre, in a solid bar.\n- Add one small effect per beat (a shake, a pop, three speed lines). Never two.\n- Keep the figure the same size between beats so the cut reads as a cut.\n',
  },
};

export function skillForStyle(styleId: string): string | null {
  return STYLE_SKILLS[styleId]?.name || null;
}

export function styleById(id: string, custom: StudioStyle[]): StudioStyle {
  return [...BUILTIN_STYLES, ...custom].find((s) => s.id === id) || BUILTIN_STYLES[0];
}

const RULES = `Rules for every shot:
- One self-contained HTML file: no network requests, no external fonts, no CDN. Inline CSS and JS only.
- Stage is 1920x1080 and scales with the frame. Use \`--w\`/\`--h\` units or percentages, never fixed px inside the stage.
- Animation loops forever, about 6 to 12 seconds, and looks correct in the first frame.
- Text is short and readable at phone size. No lorem ipsum.
- Respect the palette. Do not add extra accent colours.
- Use requestAnimationFrame or CSS animation with easing curves. No random positions each loop.
- Return only the HTML document, in one \`\`\`html code block, then one short line about what it shows.`;

export function studioPrompt(style: StudioStyle, request: string, current?: string): string {
  const bits = [
    'You are the Flock animation studio. You make short motion graphics as code.',
    `Style: ${style.name}. ${style.note}\nPalette: ${style.palette.join(', ')}`,
    RULES,
  ];
  if (current) {
    bits.push(`The current shot is below. Change only what the request needs, and keep the rest.\n\n\`\`\`html\n${current.slice(0, 40000)}\n\`\`\``);
  }
  bits.push(`Request: ${request}`);
  return bits.join('\n\n');
}

/** Pull the HTML document out of an agent reply. */
export function extractHtml(text: string): string {
  const fence = text.match(/```(?:html)?\s*\n([\s\S]*?)```/i);
  const body = fence ? fence[1] : text;
  const start = body.search(/<!doctype html|<html/i);
  if (start < 0) return '';
  const html = body.slice(start);
  const end = html.toLowerCase().lastIndexOf('</html>');
  return (end >= 0 ? html.slice(0, end + 7) : html).trim();
}