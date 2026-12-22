import { describe, expect, it } from "vitest";
import {
  ELECTRON_BOUNDARIES_PATH,
  boundariesRow,
  electronBoundaries,
  electronBoundariesConfig,
  electronSources,
  initialGateConfig,
  layoutOf,
  parseGateConfig,
} from "./index.ts";

/** A repository holding `paths`, a trailing `/` marking a folder. */
const holding = (paths: readonly string[]) => (path: string) => {
  if (paths.includes(`${path}/`)) return "folder" as const;
  return paths.includes(path) ? ("file" as const) : null;
};

describe("electronSources", () => {
  it.each([
    [
      "electron-vite, whose entry is build output",
      "./out/main/index.js",
      ["src/main/", "src/preload/", "src/renderer/", "src/shared/"],
      {
        main: "src/main/",
        preload: "src/preload/",
        renderer: "src/renderer/",
        shared: "src/shared/",
        targets: ["src"],
      },
    ],
    [
      "Electron Forge's Vite template",
      ".vite/build/main.js",
      ["src/main.ts", "src/preload.ts", "src/renderer.ts"],
      {
        main: "src/main.ts",
        preload: "src/preload.ts",
        renderer: "src/renderer.ts",
        targets: ["src"],
      },
    ],
    [
      "files next to an entry that is a source",
      "main.js",
      ["main.js", "preload.cjs", "renderer.js"],
      {
        main: "main.js",
        preload: "preload.cjs",
        renderer: "renderer.js",
        targets: ["main.js", "preload.cjs", "renderer.js"],
      },
    ],
    [
      "an entry inside the main folder of an unusual source folder",
      "./code/main/start.js",
      ["code/main/start.js", "code/preload/", "code/renderer/"],
      {
        main: "code/main/",
        preload: "code/preload/",
        renderer: "code/renderer/",
        targets: ["code"],
      },
    ],
  ])("finds %s", (_name, entry, paths, sources) => {
    expect(electronSources(entry, holding(paths))).toEqual(sources);
  });

  it.each([
    ["no renderer", null, ["src/main/", "src/preload/"]],
    [
      "two folders for one process",
      null,
      ["src/main/", "src/main.ts", "src/preload/", "src/renderer/"],
    ],
    [
      "two complete source folders",
      null,
      ["src/main/", "src/preload/", "src/renderer/", "app/main/", "app/preload/", "app/renderer/"],
    ],
    ["nothing it knows", "index.js", ["index.js", "lib/"]],
    [
      "what electron-vite built",
      "./out/main/index.js",
      ["out/main/index.js", "out/preload/", "out/renderer/"],
    ],
    ["what tsc built", "dist/main.js", ["dist/main.js", "dist/preload.js", "dist/renderer.js"]],
  ])("names no layout for %s", (_name, entry, paths) => {
    expect(electronSources(entry, holding(paths))).toBeNull();
  });
});

describe("layoutOf", () => {
  it("anchors each pattern and takes the characters of a path literally", () => {
    const layout = layoutOf({ main: "a+b/main.js", preload: "p/", renderer: "r/", targets: [] });
    expect(new RegExp(layout.main).test("a+b/main.js")).toBe(true);
    expect(new RegExp(layout.main).test("aab/main.js")).toBe(false);
    expect(new RegExp(layout.main).test("a+b/main.json")).toBe(false);
    expect(new RegExp(layout.renderer).test("src/r/x.js")).toBe(false);
  });
});

describe("electronBoundariesConfig", () => {
  const layout = { main: "^src/main/", preload: "^src/preload/", renderer: "^src/renderer/" };

  it("holds the preset's rules as data and loads no package", () => {
    const text = electronBoundariesConfig({ ...layout, shared: "^src/shared/" });
    expect(text).not.toMatch(/\brequire\((?!"node:fs"\))|\bimport\(|@aletha\/core/);
    for (const { name, comment } of electronBoundaries({ ...layout, shared: "^src/shared/" })) {
      expect(text).toContain(`name: ${JSON.stringify(name)},`);
      expect(text).toContain(JSON.stringify(comment));
    }
  });

  it("refuses a pattern that is no regular expression", () => {
    expect(() => electronBoundariesConfig({ ...layout, main: "(" })).toThrow(
      "main: is not a valid regular expression",
    );
  });
});

describe("boundariesRow", () => {
  const row = boundariesRow({
    cli: "npx aletha",
    exec: "npx --no --",
    sources: { main: "my app/m.js", preload: "p.js", renderer: "r/", targets: ["my app", "r"] },
  });

  it("is a static guardrails row after the ratchet that the gate reader accepts", () => {
    const config = initialGateConfig({
      cli: "npx aletha",
      eslint: "npx eslint",
      typescript: false,
      boundaries: row,
    });
    const { checks } = parseGateConfig(config);
    expect(checks.slice(0, 3).map(({ id }) => id)).toEqual(["ratchet", "boundaries", "skills"]);
    expect(row).toMatchObject({ phase: "static", group: "guardrails" });
    expect(row.run).toContain(
      `npx --no -- dependency-cruiser --config ${ELECTRON_BOUNDARIES_PATH} --output-type json 'my app' r)`,
    );
    expect(row.fix).toContain("install `dependency-cruiser` as a dev dependency");
    expect(row.fix).toContain("`npx aletha gate boundaries --main <regex>");
  });
});
