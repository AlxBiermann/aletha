import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { metricsApi } from "../testing/index.ts";
import { runFetch } from "./fetch.ts";

const { JOBS, RUNS, TOKEN, daily, fixtures, json, refusing, stubbed } = metricsApi;
type Handler = metricsApi.Handler;

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const limited = () => json({ message: "slow down" }, 429, { "retry-after": "60" });

/** The same call without and with `--allow-rate-limit`, each in a directory of its own. */
async function both(handler: Handler, options: { since?: string; maxCalls?: string } = {}) {
  const run = async (allowRateLimit: boolean) => {
    const dir = mkdtempSync(join(tmpdir(), "aletha-rate-limit-"));
    temps.push(dir);
    const fetch: typeof runFetch = (given, context) =>
      runFetch({ ...given, allowRateLimit }, context);
    const { code, out, err, file } = await stubbed(fetch, handler, { dir, options });
    return { code, out, err, written: existsSync(file) };
  };
  return { plain: await run(false), allowed: await run(true) };
}

const warnings = (lines: readonly string[]) => lines.filter((line) => line.startsWith("::"));

describe("metrics fetch: allow rate limit", () => {
  it("turns a stop in a listing into one warning line and exit 0; the lines on stderr stay", async () => {
    const { plain, allowed } = await both(limited);
    expect([plain.code, plain.out, plain.written]).toEqual([1, [], false]);
    expect(allowed).toEqual({
      code: 0,
      err: plain.err,
      written: false,
      out: [`::warning::metrics fetch stopped at the rate limit: ${plain.err.join(" ")}`],
    });
  });

  it("keeps the complete days a stop wrote", async () => {
    const stop = daily((day) => (day === "2026-11-04" ? limited() : undefined));
    const { plain, allowed } = await both(stop, { since: "2026-11-03" });
    expect([plain.code, allowed.code]).toEqual([1, 0]);
    expect([plain.written, allowed.written]).toEqual([true, true]);
    expect(warnings(allowed.out)[0]).toContain("wrote snapshot.json for 2026-11-05 to 2026-11-05");
  });

  it.each([
    ["2026-11-04T12:00:01Z", "2026-11-01", true],
    ["2026-11-03T12:00:00Z", "2026-11-01", false],
    ["2026-11-04T12:00:01Z", "2026-11-05", false],
  ])("a snapshot of %s from %s stays as it was: %s", async (fetchedAt, since, stays) => {
    const stop = daily((day) => (day === "2026-11-04" ? limited() : undefined));
    const run = async (allowRateLimit: boolean) => {
      const dir = mkdtempSync(join(tmpdir(), "aletha-rate-limit-"));
      temps.push(dir);
      const text = JSON.stringify({
        schema: 1,
        repo: "acme/widgets",
        since,
        fetchedAt,
        pulls: [],
        runs: [],
      });
      writeFileSync(join(dir, "snapshot.json"), text);
      const fetch: typeof runFetch = (given, context) =>
        runFetch({ ...given, allowRateLimit }, context);
      const result = await stubbed(fetch, stop, { dir, options: { since: "2026-11-03" } });
      return { ...result, kept: readFileSync(result.file, "utf8") === text };
    };
    const allowed = await run(true);
    expect([allowed.code, allowed.kept]).toEqual([0, stays]);
    expect(allowed.err[1]?.includes("reaches back to 2026-11-01 and stays as it was")).toBe(stays);
    const plain = await run(false);
    expect([plain.code, plain.kept]).toEqual([1, false]);
  });

  it("warns of a stop in the jobs calls, which exits 0 either way", async () => {
    const { plain, allowed } = await both((request) =>
      request.call.endsWith(JOBS) ? limited() : fixtures(request),
    );
    expect([plain.code, allowed.code]).toEqual([0, 0]);
    expect(warnings(plain.out)).toEqual([]);
    expect(allowed.out).toEqual([
      ...plain.out,
      `::warning::metrics fetch stopped at the rate limit: ${String(plain.out.at(-1))}`,
    ]);
  });

  it.each<[string, Handler, { maxCalls?: string }]>([
    ["a 401", refusing(["/graphql"], 401), {}],
    ["a 403 that is no rate limit", refusing([`${RUNS}/501/attempts/1`], 403), {}],
    ["a server error on every try", refusing(["/graphql"], 502), {}],
    ["its own --max-calls", fixtures, { maxCalls: "3" }],
    ["a --max-calls it refuses", fixtures, { maxCalls: "0" }],
  ])("fails for %s as without it", async (_name, handler, options) => {
    const { plain, allowed } = await both(handler, options);
    expect(plain.code).toBe(1);
    expect(allowed).toEqual(plain);
  });

  it("gives no warning for a complete fetch, nor for --max-calls in the jobs calls", async () => {
    for (const options of [{}, { maxCalls: "8" }]) {
      const { plain, allowed } = await both(fixtures, options);
      expect(allowed).toEqual(plain);
      expect([allowed.code, warnings(allowed.out)]).toEqual([0, []]);
    }
  });

  it("never prints the token in the warning", async () => {
    const { allowed } = await both(limited);
    expect(allowed.out.join("\n")).not.toContain(TOKEN);
  });
});
