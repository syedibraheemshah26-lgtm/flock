// Makes the PWA icons with no dependencies: a rounded amber tile with three
// stacked cards, drawn straight into a PNG buffer.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const crcTable = new Int32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c;
}

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function png(size, pixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x += 1) {
      const [r, g, b, a] = pixel(x, y, size);
      const i = y * (size * 4 + 1) + 1 + x * 4;
      raw[i] = r; raw[i + 1] = g; raw[i + 2] = b; raw[i + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const inside = (x, y, rx, ry, rw, rh, r) => {
  const cx = Math.max(rx + r, Math.min(x, rx + rw - r));
  const cy = Math.max(ry + r, Math.min(y, ry + rh - r));
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r && x >= rx && x <= rx + rw && y >= ry && y <= ry + rh;
};

const icon = (x, y, s) => {
  const u = s / 100;
  const X = x / u;
  const Y = y / u;
  if (!inside(x, y, 0, 0, s, s, 22 * u)) return [0, 0, 0, 0];
  // warm diagonal background
  const t = (X + Y) / 200;
  const bg = [
    Math.round(28 + t * 12),
    Math.round(30 + t * 10),
    Math.round(42 + t * 14),
    255,
  ];
  // three stacked cards, back to front
  const cards = [
    { x: 22, y: 20, w: 42, h: 56, c: [255, 138, 61], a: 120 },
    { x: 30, y: 26, w: 42, h: 56, c: [255, 209, 102], a: 170 },
    { x: 38, y: 32, w: 40, h: 44, c: [255, 255, 255], a: 240 },
  ];
  for (const card of cards) {
    if (inside(X, Y, card.x, card.y, card.w, card.h, 6)) {
      const px = [card.c[0], card.c[1], card.c[2], card.a];
      return px;
    }
  }
  // a small dot row on the front card
  for (let row = 0; row < 3; row += 1) {
    if (inside(X, Y, 44, 40 + row * 9, 18 - row * 4, 3.4, 1.7)) return [60, 60, 70, 255];
  }
  return bg;
};

const out = path.join(process.cwd(), 'public');
fs.mkdirSync(out, { recursive: true });
for (const size of [192, 512]) {
  fs.writeFileSync(path.join(out, `icon-${size}.png`), png(size, icon));
}
fs.writeFileSync(path.join(out, 'icon-512-maskable.png'), png(512, (x, y, s) => {
  // The maskable icon keeps its art inside the safe circle.
  const u = s / 100;
  const X = x / u;
  const Y = y / u;
  const t = (X + Y) / 200;
  const bg = [Math.round(26 + t * 14), Math.round(28 + t * 12), Math.round(40 + t * 16), 255];
  const rx = X - 50;
  const ry = Y - 50;
  if (rx * rx + ry * ry > 44 * 44) return bg;
  const inner = icon(Math.round(x), Math.round(y), s);
  return inner[3] > 0 && !(inner[0] < 40 && inner[1] < 42 && inner[2] < 50) ? inner : bg;
}));
console.log('icons written');
