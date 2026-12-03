// The stage: the branch in focus opens into the board where the stop gate runs. One authored loop
// of 15 s, rendered as a pure function of the loop time, so pause, reduced motion and resizing all
// show the same frame for the same time.
import { CHECKS, FAILS, SKIPS } from "./checks.js";

export const LOOP_MS = 15000;
export const PAYOFF_MS = 11500;

const PROOF =
  'aletha evidence run P1 "a timed-out request is retried once" -- node scripts/retry-check.mjs';

const T = {
  open: 1400,
  cmd1: 1900,
  sweep1: 2250,
  step1: 185,
  held: 5850,
  type: 6600,
  typeEnd: 8200,
  exit: 8400,
  cmd2: 9000,
  sweep2: 9150,
  step2: 32,
  green: 9850,
  close: 13000,
  fade: 13700,
  free: 14500,
};

const VERDICTS = {
  wait: { v: null, word: "gate: …", why: "" },
  red: { v: "red", word: "gate: RED", why: "P1 has no captured proof" },
  green: { v: "green", word: "gate: GREEN", why: "the session may end" },
};

function set(el, name, value) {
  if (value === null || value === false) {
    if (el.hasAttribute(name)) el.removeAttribute(name);
  } else if (el.getAttribute(name) !== String(value)) {
    el.setAttribute(name, String(value));
  }
}

function text(el, value) {
  if (el.textContent !== value) el.textContent = value;
}

function checkState(i, t) {
  if (t >= T.green) return i === SKIPS ? "skip" : "go";
  const second = t >= T.cmd2;
  const start = second ? T.sweep2 + i * T.step2 : T.sweep1 + i * T.step1;
  if (t < start) return "wait";
  if (i === SKIPS) return "skip";
  return i === FAILS && !second ? "fail" : "ok";
}

/** What the cell in focus shows in the field at loop time t; null while the stage covers it. */
export function ownCell(t) {
  const n = CHECKS.length;
  if (t < T.open) {
    // The agent finishes its work: every check it can pass alone lights up, evidence stays dark.
    const lit = Math.min(FAILS, Math.floor((t / (T.open - 300)) * (FAILS + 1)));
    return { lit, fail: -1, green: 0, fresh: lit - 1 };
  }
  if (t < T.close) return null;
  if (t < T.free) {
    return {
      lit: n,
      fail: -1,
      green: 1 - Math.max(0, (t - T.fade) / (T.free - T.fade)),
      fresh: -1,
    };
  }
  return { lit: 0, fail: -1, green: 0, fresh: -1 };
}

export function createStage(root) {
  const face = root.querySelector("[data-face]");
  const faceLabel = root.querySelector("[data-face-label]");
  const gate = root.querySelector("[data-gate]");
  const typed = root.querySelector("[data-type]");
  const rest = root.querySelector("[data-rest]");
  const verdict = root.querySelector("[data-verdict]");
  const word = root.querySelector("[data-verdict-word]");
  const why = root.querySelector("[data-verdict-why]");
  const lines = Object.fromEntries(
    [...root.querySelectorAll("[data-ln]")].map((el) => [el.dataset.ln, el]),
  );
  const lamps = [...root.querySelectorAll("[data-board] li")];
  let typedLength = -1;

  /**
   * Put the frame on the field's cell under the stage's upper left part and aim the stage's
   * clip at it. `origin` is the canvas's corner in the window; the frame is placed in `root`.
   */
  function layout(field, origin) {
    const host = root.getBoundingClientRect();
    const r = gate.getBoundingClientRect();
    const cell = field.cellNear(
      r.left - origin.left + Math.min(150, r.width * 0.25),
      r.top - origin.top + Math.min(110, r.height * 0.3),
    );
    field.setFocus(cell);
    const pad = 7;
    const x = cell.rect.x + origin.left - pad;
    const y = cell.rect.y + origin.top - pad;
    const w = cell.rect.width + 2 * pad;
    const h = cell.rect.height + 2 * pad;
    Object.assign(face.style, {
      left: `${x - host.left}px`,
      top: `${y - host.top}px`,
      width: `${w}px`,
      height: `${h}px`,
    });
    gate.style.setProperty("--ct", `${y - r.top}px`);
    gate.style.setProperty("--cl", `${x - r.left}px`);
    gate.style.setProperty("--cb", `${r.bottom - y - h}px`);
    gate.style.setProperty("--cr", `${r.right - x - w}px`);
  }

  function render(t) {
    let faceState = "mark";
    if (t >= T.free) faceState = "free";
    else if (t >= T.close) faceState = "green";
    else if (t >= T.open) faceState = "hidden";
    set(face, "data-state", faceState);
    text(faceLabel, faceState === "green" ? "gate: GREEN" : "agent/412-…");

    set(gate, "data-open", t >= T.open && t < T.close ? "" : null);
    let state = VERDICTS.wait;
    if (t >= T.green) state = VERDICTS.green;
    else if (t >= T.held && t < T.cmd2) state = VERDICTS.red;
    set(verdict, "data-v", state.v);
    text(word, state.word);
    text(why, state.why);

    set(lines.cmd1, "data-on", t >= T.cmd1 ? "" : null);
    set(lines.proof, "data-on", t >= T.type ? "" : null);
    set(lines.exit, "data-on", t >= T.exit ? "" : null);
    set(lines.cmd2, "data-on", t >= T.cmd2 ? "" : null);

    const share = Math.min(1, Math.max(0, (t - T.type) / (T.typeEnd - T.type)));
    const n = Math.round(share * PROOF.length);
    if (n !== typedLength) {
      typedLength = n;
      typed.textContent = PROOF.slice(0, n);
      rest.textContent = PROOF.slice(n);
    }
    set(lines.proof, "data-typing", t >= T.type && t < T.exit ? "" : null);

    lamps.forEach((li, i) => set(li, "data-s", checkState(i, t)));
  }

  return { layout, render };
}
