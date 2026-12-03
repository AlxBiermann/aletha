// "How a change moves to main" as a scroll story. The page is the git graph: scrolling draws the
// branch from the ticket to the merge, the cell rides down it, and each step's artefact plays its
// beats while it crosses the window. Scroll position is the only clock; under reduced motion every
// artefact stands finished and nothing eases.
const { document, window, requestAnimationFrame, IntersectionObserver, ResizeObserver } =
  globalThis;
import { BARS, CHECKS, FAILS } from "./checks.js";

const clamp = (v) => Math.min(1, Math.max(0, v));
// An artefact starts its beats when its top edge is this far down the window, and has finished
// them when it has risen to the second mark.
const ENTER = 0.8;
const LEAVE = 0.3;
// Where the riding cell sticks, as a share of the window's height (`top` of `.rider`).
const RIDE = 0.44;
const STOP_GATE = 1;
const EVIDENCE = 2;

export function startStory(root) {
  const trail = root.querySelector("[data-trail]");
  const rider = root.querySelector("[data-rider]");
  const stripLabel = root.querySelector("[data-strip-label]");
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const steps = [...trail.querySelectorAll("[data-step]")].map((li) => {
    const art = li.querySelector("[data-art]");
    return {
      li,
      art,
      badge: art.querySelector("[data-badge-out]"),
      node: li.querySelector(".leg__node"),
      base: li.querySelector(".leg__base"),
      beats: [...art.querySelectorAll("[data-at]")].map((el) => ({
        el,
        at: Number(el.dataset.at),
      })),
      shown: "",
    };
  });
  const board = [...steps[STOP_GATE].art.querySelectorAll(".board li")];
  const gateRed = steps[STOP_GATE].art.querySelector(".verdict");
  const gateGreen = steps[EVIDENCE].art.querySelector(".verdict");
  const merge = trail.querySelector("[data-merge]");

  const riderName = rider.querySelector(".rider__n");
  const bars = CHECKS.map((_, i) => {
    const bar = document.createElement("i");
    bar.style.setProperty("--len", String(BARS[i]));
    rider.insertBefore(bar, riderName);
    return bar;
  });

  let raf = 0;
  let near = true;

  /** The lane the cell rides in: from the first station to the merge. */
  function layout() {
    const t = trail.getBoundingClientRect();
    const first = steps[0].node.getBoundingClientRect();
    const last = steps[steps.length - 2].node.getBoundingClientRect();
    const half = rider.offsetHeight / 2;
    const top = first.top + first.height / 2 - t.top - half;
    trail.style.setProperty("--lane-top", `${top}px`);
    trail.style.setProperty("--lane-h", `${last.top + last.height / 2 - t.top + half - top}px`);
    request();
  }

  function paintStep(step, p) {
    let label = "";
    let tone = "";
    for (const { el, at } of step.beats) {
      const on = p >= at;
      el.toggleAttribute("data-on", on);
      if (on && el.dataset.badge) {
        label = el.dataset.badge;
        tone = el.dataset.v || "";
      }
    }
    step.li.toggleAttribute("data-done", p >= 1);
    const key = `${label}|${tone}`;
    if (key !== step.shown) {
      step.shown = key;
      step.badge.textContent = label;
      step.badge.dataset.tone = tone === "plain" ? "" : tone;
    }
    return { label, tone };
  }

  function measure() {
    raf = 0;
    const h = window.innerHeight;
    const r = rider.getBoundingClientRect();
    // Past the merge the cell stays behind; the line it rode at goes on marking the place.
    const markY = Math.max(r.top + r.height / 2, h * RIDE + r.height / 2);
    let station = -1;
    let current = { label: "ticket #412", tone: "" };
    for (const [i, step] of steps.entries()) {
      const top = step.art.getBoundingClientRect().top;
      const p = reduced.matches ? 1 : clamp((h * ENTER - top) / (h * (ENTER - LEAVE)));
      const said = paintStep(step, p);
      if (said.label && (p > 0 || reduced.matches) && top < h) current = said;
      const node = step.node.getBoundingClientRect();
      if (node.top + node.height / 2 <= markY + 1) station = i;
      if (step.base) {
        const leg = step.base.getBoundingClientRect();
        const lit = reduced.matches ? 1 : clamp((markY - leg.top) / leg.height);
        step.li.style.setProperty("--lit", lit.toFixed(4));
      }
    }
    for (const [i, step] of steps.entries()) {
      step.li.dataset.state =
        i < station || reduced.matches ? "done" : i === station ? "now" : "next";
    }

    const green = gateGreen.hasAttribute("data-on");
    const red = gateRed.hasAttribute("data-on") && !green;
    const lit = green ? CHECKS.length : board.filter((li) => li.hasAttribute("data-on")).length;
    bars.forEach((bar, i) => {
      bar.dataset.s = green ? "go" : red && i === FAILS ? "fail" : i < lit ? "ok" : "wait";
    });
    rider.dataset.tone = green ? "green" : red ? "red" : "";
    steps[STOP_GATE].li.toggleAttribute("data-held", red);
    trail.toggleAttribute("data-merged", merge.hasAttribute("data-on"));
    if (stripLabel.textContent !== current.label) stripLabel.textContent = current.label;
    stripLabel.dataset.tone = current.tone === "plain" ? "" : current.tone;
  }

  function request() {
    if (near && !raf) raf = requestAnimationFrame(measure);
  }

  root.toggleAttribute("data-live", true);
  window.addEventListener("scroll", request, { passive: true });
  window.addEventListener("resize", request);
  reduced.addEventListener("change", request);
  new IntersectionObserver(
    ([entry]) => {
      near = entry.isIntersecting;
      request();
    },
    { rootMargin: "50% 0px" },
  ).observe(root);
  new ResizeObserver(layout).observe(trail);
  layout();
  measure();
}
