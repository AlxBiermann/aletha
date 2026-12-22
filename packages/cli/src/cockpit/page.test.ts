import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { COCKPIT_STYLE, COCKPIT_STYLE_HASH } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { metricsHistory, runCli } from "../testing/index.ts";
import { runPage } from "./page.ts";

const { ENV, bundle, cleanup, commit, tempRepo } = metricsHistory();
afterEach(cleanup);

const DAY = "2026-12-21";

/** Writes the page of `dir`; its text without entities, and what the command printed. */
function pageOf(dir: string, ref = "main") {
  const lines: string[] = [];
  const errors: string[] = [];
  const code = runPage(
    { out: "pages/overview.html", ref, on: DAY },
    {
      cwd: dir,
      now: () => new Date(`${DAY}T12:00:00Z`),
      log: (line) => lines.push(line),
      error: (line) => errors.push(line),
    },
  );
  const path = join(dir, "pages/overview.html");
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  const shown = text
    .replace(/\s+/g, " ")
    .replace(/ ?(<[^>]+>) ?/g, "$1")
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&#39;", "'");
  return { code, lines, errors, shown: shown.replaceAll("&quot;", '"').replaceAll("&amp;", "&") };
}

describe("aletha cockpit page", () => {
  it("shows what `aletha level` prints for the same history and day", () => {
    const dir = tempRepo();
    commit(dir, "start", "2026-12-01T10:00:00Z", { "a.txt": "a" });
    // Twenty changes, the smallest sample a share is judged from; every fourth has evidence.
    for (let n = 1; n <= 20; n += 1) {
      const evidence = n % 4 === 0 ? bundle(n) : {};
      const files = { [`${String(n)}.txt`]: "x", ...evidence };
      commit(dir, `change (#${String(n)})`, "2026-12-10T10:00:00Z", files);
    }
    const { code, lines, shown } = pageOf(dir);
    expect([code, lines]).toEqual([0, ["page: pages/overview.html"]]);
    const level = runCli(["level", "--until", DAY], { cwd: dir, env: { ...process.env, ...ENV } });
    expect(level.status).toBe(0);
    const readings = [...level.stdout.matchAll(/^ {2}\[[^\]]+\] .+?: (.+)$/gm)].map(
      ([, text]) => text,
    );
    expect(readings.length).toBeGreaterThan(5);
    for (const reading of readings) expect(shown).toContain(`<td>${reading ?? ""}</td>`);
    expect(shown).toContain('<th scope="row">2026-12-21</th><td>0.2500</td>');
    expect(shown.match(/<th scope="row">2026-\d\d-\d\d<\/th>/g)).toHaveLength(30 * 7);
  });

  it("refuses an unknown ref and writes nothing", () => {
    const dir = tempRepo();
    commit(dir, "start", "2026-12-01T10:00:00Z", { "a.txt": "a" });
    const { code, errors } = pageOf(dir, "nowhere");
    expect(code).toBe(1);
    expect(errors[0]).toContain('unknown ref "nowhere"');
    expect(existsSync(join(dir, "pages"))).toBe(false);
  });
});

describe("the style sheet", () => {
  it("is the one the pages' policy admits", () => {
    const hash = createHash("sha256").update(COCKPIT_STYLE, "utf8").digest("base64");
    expect(COCKPIT_STYLE_HASH).toBe(`sha256-${hash}`);
  });
});
