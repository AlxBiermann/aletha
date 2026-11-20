import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { syncTokenSource } from "./sync-token.mjs";

/** A source module as a data: URL; `make(options)` returns the async getter. */
function sourceModule(code) {
  return `data:text/javascript,${encodeURIComponent(code)}`;
}

const COUNTING = sourceModule(`
let calls = 0;
export function make(options) {
  return async () => {
    await new Promise((done) => setTimeout(done, 20));
    calls += 1;
    return { token: options.prefix + calls, calls };
  };
}
`);

describe("syncTokenSource", () => {
  it("returns the async source's value synchronously, keeping one source per getter", () => {
    const token = syncTokenSource({
      module: COUNTING,
      exportName: "make",
      options: { prefix: "t" },
    });
    expect(token()).toEqual({ token: "t1", calls: 1 });
    expect(token()).toEqual({ token: "t2", calls: 2 });
  });

  it("throws the source's error message, and answers again afterwards", () => {
    const module = sourceModule(`
let n = 0;
export function make() {
  return async () => {
    n += 1;
    if (n === 1) throw new Error("GET /app: HTTP 401");
    return "second";
  };
}
`);
    const token = syncTokenSource({ module, exportName: "make", options: {} });
    expect(() => token()).toThrow("GET /app: HTTP 401");
    expect(token()).toBe("second");
  });

  it("refuses after the timeout when the source never answers", () => {
    const module = sourceModule("export function make() { return () => new Promise(() => {}); }");
    const token = syncTokenSource({ module, exportName: "make", options: {}, timeoutMs: 200 });
    expect(() => token()).toThrow("no answer within 0.2 s");
  });

  it("does not keep the process alive", () => {
    const script = `
import { syncTokenSource } from ${JSON.stringify(new URL("./sync-token.mjs", import.meta.url).href)};
const token = syncTokenSource({ module: ${JSON.stringify(COUNTING)}, exportName: "make", options: { prefix: "p" } });
console.log(token().token);
`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8",
      timeout: 10_000,
    });
    expect(child.stderr).toBe("");
    expect(child.stdout).toBe("p1\n");
    expect(child.status).toBe(0);
  });
});
