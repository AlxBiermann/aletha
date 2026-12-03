// A character raster on canvas: every glyph is a braille pattern, so the field is drawn from
// characters, two dots wide and four dots high per glyph. Glyphs are cached in one atlas per
// color; only glyphs that changed since the last frame are redrawn.
const { document, window } = globalThis;

const BRAILLE_DOTS = [
  [1, 8],
  [2, 16],
  [4, 32],
  [64, 128],
];
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);

export const PAPER = 0;
export const ASH = 1;
export const SLATE = 2;
export const GREEN = 3;
export const RED = 4;

const PALETTE = ["#ffffff", "#8c8c8c", "#484848", "#2fd47c", "#ff5a3c"];
// When two colors claim one dot, the signal colors win, then paper, then the greys.
const RANK = [3, 2, 1, 5, 4];

export function bayer(x, y) {
  return BAYER[(y & 3) * 4 + (x & 3)];
}

export function hash(n) {
  let m = Math.imul(n ^ (n >>> 15), 0x2c1b3c6d);
  m = Math.imul(m ^ (m >>> 12), 0x297a2d39);
  return ((m ^ (m >>> 15)) >>> 0) / 4294967296;
}

function buildAtlas(kw, kh) {
  const sheet = document.createElement("canvas");
  sheet.width = 256 * kw;
  sheet.height = kh;
  const x = sheet.getContext("2d");
  x.fillStyle = "#fff";
  const r = Math.max(0.6, Math.min(kw / 4, kh / 8) * 0.74);
  for (let bits = 1; bits < 256; bits++) {
    const ox = bits * kw;
    x.beginPath();
    BRAILLE_DOTS.forEach((row, py) => {
      row.forEach((bit, px) => {
        if (!(bits & bit)) return;
        const cx = ox + kw * (0.25 + 0.5 * px);
        const cy = kh * (0.125 + 0.25 * py);
        x.moveTo(cx + r, cy);
        x.arc(cx, cy, r, 0, 7);
      });
    });
    x.fill();
  }
  return PALETTE.map((color) => {
    const tinted = document.createElement("canvas");
    tinted.width = sheet.width;
    tinted.height = sheet.height;
    const t = tinted.getContext("2d");
    t.drawImage(sheet, 0, 0);
    t.globalCompositeOperation = "source-in";
    t.fillStyle = color;
    t.fillRect(0, 0, tinted.width, tinted.height);
    return tinted;
  });
}

export class Raster {
  #canvas;
  #ctx;
  #atlas = null;
  #kw;
  #kh;
  cols = 0;
  rows = 0;
  W = 0;
  H = 0;
  #dots = new Uint8Array(0);
  #last = new Int32Array(0);

  constructor(canvas, glyphWidth, glyphHeight) {
    this.#canvas = canvas;
    this.#ctx = canvas.getContext("2d");
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.#kw = Math.round(glyphWidth * dpr);
    this.#kh = Math.round(glyphHeight * dpr);
    this.glyphWidth = this.#kw / dpr;
    this.glyphHeight = this.#kh / dpr;
  }

  size(cols, rows) {
    this.#atlas ??= buildAtlas(this.#kw, this.#kh);
    if (cols === this.cols && rows === this.rows) return;
    this.cols = cols;
    this.rows = rows;
    this.W = cols * 2;
    this.H = rows * 4;
    this.#dots = new Uint8Array(this.W * this.H);
    this.#last = new Int32Array(cols * rows).fill(-1);
    this.#canvas.width = cols * this.#kw;
    this.#canvas.height = rows * this.#kh;
    this.#canvas.style.width = `${cols * this.glyphWidth}px`;
    this.#canvas.style.height = `${rows * this.glyphHeight}px`;
  }

  clear() {
    this.#dots.fill(0);
  }

  dot(x, y, c) {
    if (x < 0 || y < 0 || x >= this.W || y >= this.H) return;
    const i = y * this.W + x;
    const old = this.#dots[i];
    if (!old || RANK[c] > RANK[old - 1]) this.#dots[i] = c + 1;
  }

  fill(x0, y0, x1, y1, c, density = 1) {
    if (density <= 0) return;
    const ax = Math.max(0, Math.round(x0));
    const ay = Math.max(0, Math.round(y0));
    const bx = Math.min(this.W, Math.round(x1));
    const by = Math.min(this.H, Math.round(y1));
    for (let y = ay; y < by; y++) {
      for (let x = ax; x < bx; x++) {
        if (density >= 1 || density > bayer(x, y)) this.dot(x, y, c);
      }
    }
  }

  outline(x0, y0, x1, y1, c) {
    this.fill(x0, y0, x1, y0 + 1, c);
    this.fill(x0, y1 - 1, x1, y1, c);
    this.fill(x0, y0 + 1, x0 + 1, y1 - 1, c);
    this.fill(x1 - 1, y0 + 1, x1, y1 - 1, c);
  }

  #glyph(row, col) {
    let bits = 0;
    let best = 0;
    let color = 0;
    for (let py = 0; py < 4; py++) {
      const start = (row * 4 + py) * this.W + col * 2;
      for (let px = 0; px < 2; px++) {
        const d = this.#dots[start + px];
        if (!d) continue;
        bits |= BRAILLE_DOTS[py][px];
        if (RANK[d - 1] > best) {
          best = RANK[d - 1];
          color = d - 1;
        }
      }
    }
    return bits ? bits * 8 + color : 0;
  }

  draw() {
    const atlas = this.#atlas;
    if (atlas === null) return;
    const kw = this.#kw;
    const kh = this.#kh;
    for (let row = 0; row < this.rows; row++) {
      for (let col = 0; col < this.cols; col++) {
        const i = row * this.cols + col;
        const key = this.#glyph(row, col);
        if (this.#last[i] === key) continue;
        this.#last[i] = key;
        this.#ctx.clearRect(col * kw, row * kh, kw, kh);
        if (!key) continue;
        const bits = key >> 3;
        this.#ctx.drawImage(atlas[key & 7], bits * kw, 0, kw, kh, col * kw, row * kh, kw, kh);
      }
    }
  }
}
