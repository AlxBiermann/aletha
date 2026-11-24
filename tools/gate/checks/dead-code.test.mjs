// `dead-code`'s entry data and its reads of the judged tree (dead-code.mjs). The verdicts are in
// dead-code-graph.test.mjs.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DATA_FILE, check, parseData } from "./dead-code.mjs";
import { ROOT } from "../../lib/sh.mjs";

const temps = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const VALID = {
  analysed: ["tools/**"],
  skipped: [{ glob: "tools/vendor/**", reason: "bundles" }],
  entries: [{ glob: "tools/run.mjs", kind: "script", reason: "pnpm gate" }],
};

const errorOf = (value) =>
  parseData(typeof value === "string" ? value : JSON.stringify(value)).error;

describe("dead-code: entry data", () => {
  it("accepts this repository's data and a minimal valid file", () => {
    expect(parseData(readFileSync(join(ROOT, DATA_FILE), "utf8")).error).toBeUndefined();
    expect(parseData(JSON.stringify(VALID))).toEqual({ data: VALID });
  });

  it("rejects text that is not JSON, and JSON without the three lists", () => {
    expect(errorOf("{")).toMatch(/^tools\/gate\/checks\/dead-code\.json: not JSON: /);
    expect(errorOf([])).toBe(`${DATA_FILE}: needs the lists analysed, skipped, entries`);
    expect(errorOf({ ...VALID, skipped: undefined })).toBe(
      `${DATA_FILE}: needs the lists analysed, skipped, entries`,
    );
  });

  it("rejects an entry or a skipped glob without its reason, and a kind it does not know", () => {
    const data = {
      ...VALID,
      skipped: [{ glob: "tools/vendor/**" }],
      entries: [
        { glob: "tools/run.mjs", kind: "script", reason: " " },
        { glob: "tools/x.mjs", kind: "ignored", reason: "never" },
        "tools/y.mjs",
        { kind: "script", reason: "no glob" },
        { glob: "tools/z.mjs", reason: "no kind" },
      ],
    };
    expect(errorOf(data)?.split("\n")).toEqual([
      `${DATA_FILE}: skipped.0.reason: missing`,
      `${DATA_FILE}: entries.0.reason: missing`,
      `${DATA_FILE}: entries.2: not an object`,
      `${DATA_FILE}: entries.3.glob: missing`,
      `${DATA_FILE}: entries.4.kind: missing`,
      `${DATA_FILE}: entry tools/x.mjs: kind ignored; valid: public, script, test, support, importer`,
    ]);
  });

  it("rejects data that is no object, and an analysed list that is empty or holds no glob", () => {
    expect(errorOf("null")).toBe(`${DATA_FILE}: not an object`);
    expect(errorOf('"tools/**"')).toBe(`${DATA_FILE}: not an object`);
    expect(errorOf({ ...VALID, analysed: [] })).toBe(
      `${DATA_FILE}: analysed: empty; name the globs to judge`,
    );
    expect(errorOf({ ...VALID, analysed: ["tools/**", 3] })).toBe(
      `${DATA_FILE}: analysed: a glob is not a string`,
    );
  });
});

describe("dead-code: the judged tree", () => {
  function tree(files) {
    const root = mkdtempSync(join(tmpdir(), "trellis-dead-code-"));
    temps.push(root);
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    return root;
  }

  it("is red without its entry data, naming the file", () => {
    const root = tree({});
    expect(check(root)).toEqual({ status: "fail", output: `${DATA_FILE} not found in ${root}` });
  });

  it("is red on invalid entry data before it reads anything else", () => {
    const result = check(tree({ [DATA_FILE]: "{" }));
    expect(result.status).toBe("fail");
    expect(result.output).toMatch(/dead-code\.json: not JSON/);
  });

  it("is red without the judged tree's TypeScript, naming the install to run", () => {
    const root = tree({ [DATA_FILE]: JSON.stringify(VALID) });
    const result = check(root);
    expect(result.status).toBe("fail");
    expect(result.output).toContain(join(root, "node_modules", "typescript"));
    expect(result.output).toContain(`run \`pnpm install\` in ${root}`);
  });
});
