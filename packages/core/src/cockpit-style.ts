// The look of the cockpit's pages: one table of colours the style sheet is built from, so that the
// contrast test and the pages cannot drift apart. The language is that of the public site
// (`docs/site/styles.css`): a black band that carries the verdict, paper to read on, square lamps.
// Green says proven or passed, red says broken or protected; neither appears for anything else.

const LIGHT = {
  ground: "#ffffff",
  slab: "#f3f3f3",
  text: "#000000",
  quiet: "#565656",
  line: "#767676",
  go: "#0a7340",
  hold: "#c22e17",
  band: "#000000",
  "band-text": "#ffffff",
  "band-quiet": "#cfcfcf",
  "band-go": "#2fd47c",
  "band-hold": "#ff5a3c",
} as const;

/** A colour of the pages; the style sheet names it `--<name>`. */
export type CockpitColour = keyof typeof LIGHT;

/**
 * Every colour of the pages, by the scheme the system asks for. `ground`, `slab` and `band` are the
 * surfaces: a `band-…` colour stands on `band`, every other one on `ground` and `slab`. A test
 * computes the contrast of each such pair: 4.5 for text, 3 for `line`.
 */
export const COCKPIT_COLOURS: Readonly<
  Record<"light" | "dark", Readonly<Record<CockpitColour, string>>>
> = {
  light: LIGHT,
  dark: {
    ...LIGHT,
    ground: "#141414",
    slab: "#262626",
    text: "#ffffff",
    quiet: "#cfcfcf",
    line: "#8c8c8c",
    go: "#2fd47c",
    hold: "#ff7a61",
  },
};

const variables = (scheme: "light" | "dark") =>
  Object.entries(COCKPIT_COLOURS[scheme])
    .map(([name, value]) => `--${name}:${value}`)
    .join(";");

/** The one style sheet of all pages; `COCKPIT_STYLE_HASH` admits it and no other. */
export const COCKPIT_STYLE = [
  `:root{color-scheme:light dark;${variables("light")}}`,
  `@media (prefers-color-scheme:dark){:root{${variables("dark")}}}`,
  "*,*::before,*::after{box-sizing:border-box}",
  `body{margin:0;background:var(--ground);color:var(--text);font-family:"Archivo","Helvetica Neue",Arial,sans-serif;font-size:1.0625rem;line-height:1.55;overflow-wrap:anywhere}`,
  "h1,h2,h3,p,ul,ol,dl,dd,figure,pre{margin:0}",
  "ul,ol{padding:0;list-style:none}",
  "a{color:inherit;text-underline-offset:.2em}",
  "a:hover{text-decoration-thickness:3px}",
  ":focus-visible{outline:3px solid currentColor;outline-offset:3px}",
  `code,pre{font-family:"Martian Mono",ui-monospace,"SF Mono",Menlo,monospace;font-size:.82em}`,
  "pre code{font-size:1em}",
  "pre{padding:.75rem 1rem;background:var(--slab);white-space:pre-wrap;line-height:1.5}",
  ".skip{position:absolute;top:-6rem;left:1rem;padding:.6rem 1rem;background:var(--ground);color:var(--text);font-weight:700}",
  ".skip:focus{top:.75rem;z-index:1}",
  ".in{max-width:68rem;margin:0 auto;padding:0 clamp(1rem,4.4vw,3rem)}",
  ".band{background:var(--band);color:var(--band-text);padding-bottom:clamp(2rem,5vw,3.5rem)}",
  ".band .in{display:grid;gap:1.25rem}",
  ".top{display:flex;flex-wrap:wrap;justify-content:space-between;gap:.5rem 2rem;padding:1.1rem 0;font-weight:600}",
  ".top ul{display:flex;gap:1.5rem}",
  ".top a{text-decoration:none}",
  ".top a:hover,.top a[aria-current]{text-decoration:underline;text-decoration-thickness:2px;text-underline-offset:.35em}",
  "h1{max-width:18ch;font-size:clamp(2.5rem,8vw,5rem);font-stretch:66%;font-weight:800;line-height:.95}",
  "h1.long{max-width:34ch;font-size:clamp(1.75rem,4.5vw,2.75rem);line-height:1.05}",
  ".band p{max-width:46rem}",
  ".band .quiet{color:var(--band-quiet)}.band .go{color:var(--band-go)}.band .hold{color:var(--band-hold)}",
  "main.in{display:grid;gap:clamp(2.5rem,6vw,4rem);padding-top:clamp(2rem,5vw,3.5rem);padding-bottom:5rem}",
  "main>section,.stack{display:grid;gap:1rem;align-content:start;min-width:0}",
  ".stack.wide{gap:2.5rem}",
  "h2{font-size:clamp(1.6rem,3.4vw,2.2rem);font-stretch:66%;font-weight:800;line-height:1.05}",
  "h3{font-size:1.1875rem;font-weight:700;line-height:1.3}",
  "p,li,dd{max-width:46rem}",
  ".quiet,.note,figcaption{color:var(--quiet);font-size:.9375rem}",
  ".go{color:var(--go)}.hold{color:var(--hold)}",
  ".state{font-weight:700;white-space:nowrap}",
  ".points{display:grid;gap:.5rem}",
  ".points li{padding-left:1.25rem;border-left:3px solid var(--line)}",
  ".points.hold-line li{border-left-color:var(--hold)}",
  ".panel{padding:1.25rem 1.5rem;background:var(--slab)}",
  ".item{display:grid;max-width:none;gap:.6rem;padding-top:1.25rem;border-top:1px solid var(--line)}",
  ".scroll{overflow-x:auto}",
  "table{width:100%;overflow-wrap:break-word;border-collapse:collapse;font-size:.9375rem}",
  "th,td{padding:.55rem .9rem .55rem 0;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}",
  "th{font-weight:700}",
  "td.number{font-variant-numeric:tabular-nums}",
  "details>summary{cursor:pointer;font-weight:600}",
  "details[open]>summary{margin-bottom:.75rem}",
  "svg{display:block;max-width:100%;height:auto}",
  "form{min-width:0}",
  ".buttons{display:flex;flex-wrap:wrap;gap:.75rem}",
  "button{min-height:2.75rem;padding:.5rem 1.25rem;border:2px solid currentColor;border-radius:0;background:none;color:inherit;font:inherit;font-weight:700;cursor:pointer}",
  "button:hover{text-decoration:underline;text-decoration-thickness:2px;text-underline-offset:.3em}",
  "button.solid{border-color:var(--text);background:var(--text);color:var(--ground)}",
  "button.solid:focus-visible{outline-color:var(--text)}",
  "label{display:block;margin-bottom:.4rem;font-weight:600}",
  "input{width:100%;min-height:2.75rem;padding:.5rem .75rem;border:2px solid var(--line);border-radius:0;background:var(--ground);color:var(--text);font:inherit}",
  "dialog{width:min(42rem,calc(100vw - 2rem));max-width:none;max-height:calc(100vh - 2rem);margin:auto;padding:1.5rem;overflow:auto;border:3px solid var(--text);background:var(--ground);color:var(--text)}",
  "dialog::backdrop{background:var(--band);opacity:.6}",
  ".lamps{width:auto}",
  ".lamp{fill:none;stroke:var(--line);stroke-width:2}",
  ".lamp.go{fill:var(--go);stroke:var(--go)}.lamp.hold{fill:var(--hold);stroke:var(--hold)}",
  ".band .lamp{stroke:var(--band-quiet)}",
  ".band .lamp.go{fill:var(--band-go);stroke:var(--band-go)}.band .lamp.hold{fill:var(--band-hold);stroke:var(--band-hold)}",
  ".trend path{fill:none;stroke:var(--text);stroke-width:2}.trend rect{fill:var(--text)}.trend line{stroke:var(--line);stroke-width:1}",
  "figure{display:grid;gap:.6rem;min-width:0}",
  "video,img{display:block;max-width:100%;border:1px solid var(--line)}",
  ".numbers{display:grid;gap:2.5rem;grid-template-columns:repeat(auto-fit,minmax(min(100%,19rem),1fr))}",
  ".value{font-size:2rem;font-stretch:66%;font-weight:800;line-height:1}",
].join("\n");

/**
 * sha256 of `COCKPIT_STYLE` as a Content Security Policy source. A constant, since core has no
 * hash of its own; a test in the CLI computes it, so a changed style without it is red there.
 */
export const COCKPIT_STYLE_HASH = "sha256-J8EfwCm4gXaoQP/0uZT/BwjsXO4EE8Rzp3dmnFv+BvE=";
