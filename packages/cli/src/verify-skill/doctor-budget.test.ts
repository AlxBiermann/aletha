import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import { doctorCommand } from "./doctor.ts";
import { driveCommand } from "./drive.ts";
import type { Clock } from "./process.ts";
import { verifyRun } from "./run-command.ts";

const BIN = resolve(import.meta.dirname, "../bin.ts");
const FIXTURES = resolve(import.meta.dirname, "../../../../fixtures/verify-skill");
const ENTRY = process.argv[1];

const temps: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  process.argv[1] = ENTRY ?? "";
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A clock on which `now` seconds pass at once: longer waits never end. */
class ReachedClock implements Clock {
  readonly waits: number[] = [];
  readonly #now: number;

  constructor(now: number) {
    this.#now = now;
  }

  after(ms: number): AbortSignal {
    this.waits.push(ms / 1000);
    return ms / 1000 <= this.#now ? AbortSignal.timeout(200) : new AbortController().signal;
  }
}

/** The fixture skill, its doctor and driver replaced by ones that end by themselves or never. */
function skill(hangs: boolean): { skill: string; root: string } {
  const dir = mkdtempSync(join(tmpdir(), "aletha-doctor-budget-"));
  temps.push(dir);
  const paths = { skill: join(dir, "verify-ok"), root: join(dir, "app") };
  cpSync(join(FIXTURES, "verify-ok"), paths.skill, { recursive: true });
  cpSync(join(FIXTURES, "app"), paths.root, { recursive: true });
  const wait = hangs ? "await new Promise(() => setInterval(() => {}, 1000));" : "";
  writeFileSync(
    join(paths.skill, "app.mjs"),
    `export async function doctor() { ${wait} }\nexport const launch = async () => ({ url: "http://127.0.0.1:9/", stop: async () => {} });\n`,
  );
  writeFileSync(
    join(paths.skill, "drivers/counter.mjs"),
    'export default async (ctx) => { await ctx.run(process.execPath, ["-e", ""], { label: "ok" }); };\n',
  );
  return paths;
}

/** `aletha verify <name>` with the options its command parses from `args`, on `clock`. */
async function verify(
  command: Command,
  hangs: boolean,
  clock: Clock,
  args: readonly string[] = [],
): Promise<{ code: number; out: string }> {
  const printed: string[] = [];
  const note = (text: unknown) => {
    printed.push(String(text));
  };
  vi.spyOn(console, "log").mockImplementation(note);
  vi.spyOn(console, "error").mockImplementation(note);
  vi.spyOn(process.stdout, "write").mockImplementation((text) => {
    note(text);
    return true;
  });
  process.argv[1] = BIN;
  const name = command.name();
  command.parseOptions([...args]);
  const { timeout } = command.opts<{ timeout: string }>();
  const feature = name === "drive" ? "counter" : null;
  const code = await verifyRun(name, feature, { ...skill(hangs), timeout }, clock);
  vi.restoreAllMocks();
  return { code, out: printed.join("\n") };
}

describe("the doctor budget", { timeout: 60_000 }, () => {
  it("doctor budget: a doctor still running at 30 s fails with the timeout line", async () => {
    const clock = new ReachedClock(30);
    const { code, out } = await verify(doctorCommand(), true, clock);
    expect(code).toBe(1);
    expect(out).toContain("✖ timeout: no verdict after 30 s");
    expect(clock.waits).toContain(30);
  });

  it("doctor budget: a drive goes on at 30 s, its own doctor step included", async () => {
    const clock = new ReachedClock(30);
    const { out } = await verify(driveCommand(), false, clock);
    expect(clock.waits).toContain(300);
    expect(clock.waits).not.toContain(30);
    expect(out).not.toContain("✖ timeout");
  });

  it("an explicit timeout wins for both commands, and an invalid one is refused", async () => {
    for (const command of [doctorCommand, driveCommand]) {
      const clock = new ReachedClock(7);
      const { code, out } = await verify(command(), true, clock, ["--timeout", "7"]);
      expect([code, clock.waits.includes(7)]).toEqual([1, true]);
      expect(out).toContain("✖ timeout: no verdict after 7 s");
      const refused = await verify(command(), true, new ReachedClock(0), ["--timeout", "0"]);
      expect(refused.code).toBe(1);
      expect(refused.out).toContain('--timeout takes whole seconds above 0, got "0"');
    }
  });
});
