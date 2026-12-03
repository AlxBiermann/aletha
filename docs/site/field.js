// The field: one cell per ticket branch in flight, drawn as braille characters on a canvas that
// covers the hero from window edge to window edge. A cell is a miniature gate board: 18 bars in
// three columns, one per check. A bar is dim until its check has run, then lit; one bar is red
// while its branch is held; the whole cell is green when its gate is, and then dissolves.
import { BARS, FAILS } from "./checks.js";
import { ASH, GREEN, PAPER, RED, Raster, SLATE, hash } from "./raster.js";

const GLYPH_W = 8;
const GLYPH_H = 14;
const DOT_W = GLYPH_W / 2;
const DOT_H = GLYPH_H / 4;
const COLS = 3;
const COL_PITCH = 8;
const ROW_PITCH = 2;
const CELL_W = COL_PITCH * (COLS - 1) + 6;
const CELL_H = ROW_PITCH * (BARS.length / COLS - 1) + 1;
const PITCH_X = 28;
const PITCH_Y = 17;
const STEP_MS = 140;
const STILL_MS = 9000;
// The checks a held branch is red on, in the field: the ones an agent trips over most plausibly.
const RED_ON = [1, 2, 15, FAILS, FAILS, 17];

const id = (col, row) => (col + 512) * 131 + row * 7919;

function branchState(k, t) {
  const period = 18000 + hash(k * 3 + 1) * 30000;
  const p = ((((t + hash(k * 5 + 2) * period) % period) + period) % period) / period;
  if (p < 0.12 || p >= 0.9) return { lit: 0, fail: -1, green: 0, fresh: -1 };
  if (p >= 0.84) return { lit: BARS.length, fail: -1, green: 1 - (p - 0.84) / 0.06, fresh: -1 };
  const running = p < 0.62;
  const lit = running ? Math.floor(((p - 0.12) / 0.5) * (BARS.length + 1)) : BARS.length;
  const red = RED_ON[Math.floor(hash(k * 13 + 3) * RED_ON.length)];
  const held = hash(k * 11 + 7) < 0.2 && lit > red && p < 0.78;
  return { lit, fail: held ? red : -1, green: 0, fresh: running ? lit - 1 : -1 };
}

function drawCell(g, x, y, s, tone) {
  for (let i = 0; i < BARS.length; i++) {
    const bx = x + (i % COLS) * COL_PITCH;
    const by = y + Math.floor(i / COLS) * ROW_PITCH;
    if (s.green > 0) g.fill(bx, by, bx + BARS[i], by + 1, GREEN, 0.1 + 0.9 * s.green);
    else if (i === s.fail) g.fill(bx, by, bx + BARS[i], by + 1, RED);
    else if (i < s.lit) g.fill(bx, by, bx + BARS[i], by + 1, i === s.fresh ? PAPER : tone);
    else g.fill(bx, by, bx + BARS[i], by + 1, SLATE);
  }
}

export function createField(canvas) {
  const g = new Raster(canvas, GLYPH_W, GLYPH_H);
  let ox = 0;
  let oy = 0;
  let cols = 0;
  let rows = 0;
  let focus = null;
  let hidden = new Set();
  let lastKey = "";

  function rect(col, row) {
    return {
      x: (ox + col * PITCH_X) * DOT_W,
      y: (oy + row * PITCH_Y) * DOT_H,
      width: CELL_W * DOT_W,
      height: CELL_H * DOT_H,
    };
  }

  /** Size the field to an area in px and cut the clearings (rects in px) out of it. */
  function measure(width, height, clearings) {
    g.size(Math.ceil(width / GLYPH_W), Math.ceil(height / GLYPH_H));
    // Cells are cut by every edge, so the field reads as running on past the window.
    ox = -Math.round(CELL_W * 0.45);
    oy = -Math.round(CELL_H * 0.4);
    cols = Math.ceil((g.W - ox) / PITCH_X);
    rows = Math.ceil((g.H - oy) / PITCH_Y);
    hidden = new Set();
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const c = rect(col, row);
        const cut = clearings.some(
          (r) =>
            c.x < r.x + r.width &&
            c.x + c.width > r.x &&
            c.y < r.y + r.height &&
            c.y + c.height > r.y,
        );
        if (cut) hidden.add(id(col, row));
      }
    }
    lastKey = "";
  }

  /** The cell whose center lies nearest to a point in px. */
  function cellNear(px, py) {
    const col = Math.max(0, Math.round((px / DOT_W - ox - CELL_W / 2) / PITCH_X));
    const row = Math.max(0, Math.round((py / DOT_H - oy - CELL_H / 2) / PITCH_Y));
    return { col, row, rect: rect(col, row) };
  }

  /**
   * Draw the field at time t. `own` is the state of the cell in focus, which the stage decides:
   * `{ lit, fail, green, fresh }`, or null while the stage covers it.
   */
  function render(t, still, own) {
    const key = `${still ? "still" : Math.floor(t / STEP_MS)}|${own ? `${own.lit}|${Math.round(own.green * 12)}` : ""}`;
    if (key === lastKey) return;
    lastKey = key;
    g.clear();
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const k = id(col, row);
        if (hidden.has(k)) continue;
        const x = ox + col * PITCH_X;
        const y = oy + row * PITCH_Y;
        if (focus && focus.col === col && focus.row === row) {
          if (own) drawCell(g, x, y, own, PAPER);
        } else {
          drawCell(g, x, y, branchState(k, still ? STILL_MS : t), ASH);
        }
      }
    }
    g.draw();
  }

  return {
    measure,
    cellNear,
    render,
    setFocus(cell) {
      focus = cell;
      lastKey = "";
    },
  };
}
