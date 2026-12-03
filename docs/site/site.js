// Page behavior: the hero's field and stage on one clock, the pause button, reduced motion, the
// scroll story, and the docs page's contents that follow the reader.
const {
  document,
  window,
  performance,
  requestAnimationFrame,
  cancelAnimationFrame,
  IntersectionObserver,
  ResizeObserver,
} = globalThis;
import { createField } from "./field.js";
import { LOOP_MS, PAYOFF_MS, createStage, ownCell } from "./stage.js";
import { startStory } from "./story.js";

const CLEAR_PAD = 18;
const EDGE = 120;

function startHero(hero) {
  const top = document.querySelector("[data-top]");
  const canvas = hero.querySelector("canvas");
  const field = createField(canvas);
  const stage = createStage(hero);
  const button = hero.querySelector("[data-pause]");
  const buttonLabel = button.querySelector("[data-pause-label]");
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const stacked = window.matchMedia("(max-width: 999px)");
  const clears = [...document.querySelectorAll("[data-clear]")];

  let loopT = 0;
  let fieldT = 0;
  let last = 0;
  let raf = 0;
  let playing = true;
  let visible = true;

  const running = () => playing && visible && !document.hidden && !reduced.matches;

  function paint() {
    const t = reduced.matches ? PAYOFF_MS : loopT;
    stage.render(t);
    field.render(fieldT, reduced.matches, ownCell(t));
  }

  function frame(now) {
    raf = 0;
    const dt = Math.min(100, now - last);
    last = now;
    loopT = (loopT + dt) % LOOP_MS;
    fieldT += dt;
    paint();
    schedule();
  }

  function schedule() {
    if (raf || !running()) return;
    last = performance.now();
    raf = requestAnimationFrame(frame);
  }

  function halt() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  // The field lies under the top bar and the hero; the words stand in clearings cut into it.
  function relayout() {
    const topHeight = top.offsetHeight;
    hero.style.setProperty("--top-h", `${topHeight}px`);
    const box = hero.getBoundingClientRect();
    const origin = { left: box.left, top: box.top - topHeight };
    // A clearing that ends less than a cell short of the window's edge runs on to the edge, so no
    // sliver of a cell is left beside the words.
    const clearings = clears.map((el) => {
      const r = el.getBoundingClientRect();
      const left = r.left - origin.left - CLEAR_PAD;
      const right = r.right - origin.left + CLEAR_PAD;
      const x = left < EDGE ? 0 : left;
      return {
        x,
        y: r.top - origin.top - CLEAR_PAD,
        width: (box.width - right < EDGE ? box.width : right) - x,
        height: r.height + 2 * CLEAR_PAD,
      };
    });
    if (stacked.matches) {
      const words = clearings[clearings.length - 1];
      clearings.push({ x: 0, y: 0, width: box.width, height: words.y + words.height });
    }
    field.measure(box.width, box.height + topHeight, clearings);
    stage.layout(field, origin);
    paint();
  }

  function update() {
    button.hidden = reduced.matches;
    button.setAttribute("aria-pressed", String(!playing));
    buttonLabel.textContent = playing ? "Pause animation" : "Play animation";
    if (running()) schedule();
    else halt();
    paint();
  }

  button.addEventListener("click", () => {
    playing = !playing;
    update();
  });
  reduced.addEventListener("change", update);
  document.addEventListener("visibilitychange", update);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    update();
  }).observe(hero);
  new ResizeObserver(relayout).observe(hero);
  document.fonts.ready.then(relayout);

  hero.toggleAttribute("data-live", true);
  relayout();
  update();
}

function startToc(toc) {
  const links = new Map(
    [...toc.querySelectorAll("a[href^='#']")].map((a) => [a.getAttribute("href").slice(1), a]),
  );
  const seen = new Set();
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) seen.add(entry.target.id);
        else seen.delete(entry.target.id);
      }
      const first = [...links.keys()].find((id) => seen.has(id));
      if (first === undefined) return;
      for (const [id, a] of links) {
        if (id === first) a.setAttribute("aria-current", "location");
        else a.removeAttribute("aria-current");
      }
    },
    { rootMargin: "-10% 0px -60% 0px" },
  );
  for (const id of links.keys()) {
    const section = document.getElementById(id);
    if (section) observer.observe(section);
  }
}

// The docs sidebar is a disclosure on narrow screens and always open beside the text.
const side = document.querySelector("[data-side]");
if (side) {
  const wide = window.matchMedia("(min-width: 801px)");
  const sync = () => {
    side.open = wide.matches;
  };
  wide.addEventListener("change", sync);
  sync();
}

const hero = document.querySelector("[data-hero]");
if (hero) startHero(hero);
const toc = document.querySelector("[data-toc]");
if (toc) startToc(toc);
const story = document.querySelector("[data-story]");
if (story) startStory(story);
