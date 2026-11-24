import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { verifyRecordMapText, verifyRunRecordSchema } from "@trellis/core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import packageJson from "../../package.json" with { type: "json" };

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = join(REPO_ROOT, "packages/cli/src/bin.ts");
const FIXTURES = join(REPO_ROOT, "fixtures/verify-skill");
const MAP = "features/counter.md";
const RECORD = "features/counter.run.json";
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A driver that passes without a browser: one `ctx.run` whose expectation holds. */
const PASSING = [
  "export default async function drive(ctx) {",
  "  await ctx.run(process.execPath, ['-e', 'process.exit(0)'], { label: 'the app is up' });",
  "}",
  "",
].join("\n");

const FAILING = [
  "export default async function drive(ctx) {",
  "  ctx.fail('the counter does not count');",
  "}",
  "",
].join("\n");

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A temp folder with `verify-ok/` (the fixture skill with the passing driver) and `app/`. */
function setup(skill = join(FIXTURES, "verify-ok")): string {
  const parent = mkdtempSync(join(tmpdir(), "trellis-verify-record-test-"));
  temps.push(parent);
  cpSync(skill, join(parent, "verify-ok"), { recursive: true });
  cpSync(join(FIXTURES, "app"), join(parent, "app"), { recursive: true });
  if (skill === join(FIXTURES, "verify-ok")) write(parent, "drivers/counter.mjs", PASSING);
  return parent;
}

const path = (parent: string, file: string): string => join(parent, "verify-ok", file);
const read = (parent: string, file: string): string => readFileSync(path(parent, file), "utf8");
function write(parent: string, file: string, text: string): void {
  writeFileSync(path(parent, file), text);
}

/** Runs `trellis verify <args>` in `cwd`; the whole output, stdout then stderr. */
function verify(cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [BIN, "verify", ...args], { cwd, encoding: "utf8" });
  return { code: result.status, out: result.stdout + result.stderr };
}

/** `verify drive counter --skill verify-ok --root app` with `extra` arguments. */
function drive(parent: string, ...extra: string[]) {
  return verify(parent, "drive", "counter", "--skill", "verify-ok", "--root", "app", ...extra);
}

const lines = (out: string): string[] => out.trimEnd().split("\n");
const sha256 = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex");
const statusLine = (parent: string): string | undefined =>
  read(parent, MAP)
    .split("\n")
    .find((line) => line.startsWith("status:"));

/** A skill recorded once after a pass, copied by the tests that change it. */
let recorded = "";

beforeAll(() => {
  const parent = mkdtempSync(join(tmpdir(), "trellis-verify-record-test-"));
  cpSync(join(FIXTURES, "verify-ok"), join(parent, "verify-ok"), { recursive: true });
  cpSync(join(FIXTURES, "app"), join(parent, "app"), { recursive: true });
  write(parent, "drivers/counter.mjs", PASSING);
  const { code, out } = drive(parent, "--record");
  if (code !== 0) throw new Error(`the recording drive failed:\n${out}`);
  recorded = parent;
});

afterAll(() => {
  rmSync(recorded, { recursive: true, force: true });
});

describe("trellis verify drive --record", () => {
  it("after a pass writes the record and sets only the map's status and last_verified", () => {
    const parent = setup();
    const before = read(parent, MAP);
    const { code, out } = drive(parent, "--record");
    const record = verifyRunRecordSchema.parse(JSON.parse(read(parent, RECORD)));
    expect(record.date).toMatch(DATE);
    expect(lines(out).slice(-2)).toEqual([
      `recorded ${RECORD}: ${MAP} is verified, last_verified ${record.date}`,
      "verify drive counter: ok",
    ]);
    expect(code).toBe(0);
    expect(record).toEqual({
      schema: 1,
      feature: "counter",
      verdict: "ok",
      date: record.date,
      trellis: packageJson.version,
      files: {
        "app.mjs": sha256(readFileSync(path(parent, "app.mjs"))),
        "drivers/counter.mjs": sha256(PASSING),
        [MAP]: sha256(verifyRecordMapText(before)),
      },
    });
    const expected = before
      .replace(/^status: .*$/m, "status: verified")
      .replace(/^last_verified: .*$/m, `last_verified: ${record.date}`);
    expect(read(parent, MAP)).toBe(expected);
    expect(verify(parent, "lint", "verify-ok", "--require-verified")).toEqual({
      code: 0,
      out: "verify lint ok: verify-ok (1 feature(s), 1 verified)\n",
    });
    expect(verify(parent, "list", "--skill", "verify-ok").out).toBe("counter\tverified\n");
  });

  it("writes nothing without --record", () => {
    const parent = setup();
    const before = read(parent, MAP);
    expect(drive(parent).code).toBe(0);
    expect(read(parent, MAP)).toBe(before);
    expect(existsSync(path(parent, RECORD))).toBe(false);
  });

  it("after a failure removes the record of an earlier pass and makes the map a draft", () => {
    const parent = setup(join(recorded, "verify-ok"));
    const date = /^last_verified: (.*)$/m.exec(read(parent, MAP))?.[1];
    write(parent, "drivers/counter.mjs", FAILING);
    const { code, out } = drive(parent, "--record");
    expect(lines(out).slice(-3)).toEqual([
      `${MAP} is a draft; removed ${RECORD}`,
      "✖ counter: the counter does not count",
      "verify drive counter: failed",
    ]);
    expect(code).toBe(1);
    expect(existsSync(path(parent, RECORD))).toBe(false);
    expect(statusLine(parent)).toBe("status: draft");
    expect(read(parent, MAP)).toContain(`last_verified: ${String(date)}\n`);
  });

  it("records nothing for a run that times out", () => {
    const parent = setup(join(recorded, "verify-ok"));
    write(parent, "drivers/counter.mjs", "export default () => new Promise(() => {});\n");
    const { code, out } = drive(parent, "--record", "--timeout", "2");
    expect(lines(out).slice(-2)).toEqual([
      "✖ timeout: no verdict after 2 s",
      "verify drive counter: failed",
    ]);
    expect(code).toBe(1);
    expect(existsSync(path(parent, RECORD))).toBe(false);
    expect(statusLine(parent)).toBe("status: draft");
  });

  it("does not record a pass whose driver changed during the run", () => {
    const parent = setup();
    write(
      parent,
      "drivers/counter.mjs",
      [
        "import { appendFileSync } from 'node:fs';",
        "export default function drive(ctx) {",
        "  appendFileSync(`${ctx.skill}/drivers/counter.mjs`, '// edited\\n');",
        "}",
        "",
      ].join("\n"),
    );
    const { code, out } = drive(parent, "--record");
    expect(lines(out).slice(-3)).toEqual([
      `${MAP} is a draft; no record`,
      "✖ record: drivers/counter.mjs changed during the run, so it is not recorded; drive again",
      "verify drive counter: failed",
    ]);
    expect(code).toBe(1);
    expect(existsSync(path(parent, RECORD))).toBe(false);
  });
});

/** `verify lint verify-ok` on a copy of the recorded skill after `change`. */
function lintChanged(change: (parent: string) => void) {
  const parent = setup(join(recorded, "verify-ok"));
  change(parent);
  return verify(parent, "lint", "verify-ok");
}

const refusal = (reason: string): string =>
  [
    `verify-ok/${MAP}:5 status verified without a recorded passing run of these files (${reason}); run trellis verify drive counter --record`,
    "verify lint: 1 finding(s) in verify-ok",
    "",
  ].join("\n");

const editRecord = (parent: string, change: Record<string, unknown>): void => {
  write(parent, RECORD, JSON.stringify({ ...JSON.parse(read(parent, RECORD)), ...change }));
};

describe("trellis verify lint: a verified map needs its recorded passing run", () => {
  it("refuses a hand-set verified without a record, and list shows it unrecorded", () => {
    const parent = setup();
    write(parent, MAP, read(parent, MAP).replace("status: draft", "status: verified"));
    expect(verify(parent, "lint", "verify-ok")).toEqual({
      code: 1,
      out: refusal(`no record ${RECORD}`),
    });
    expect(verify(parent, "list", "--skill", "verify-ok").out).toBe("counter\tunrecorded\n");
  });

  it.each<[string, (parent: string) => void, string]>([
    [
      "a record for another feature",
      (p) => {
        editRecord(p, { feature: "other" });
      },
      'the record is for feature "other"',
    ],
    [
      "a file changed after the run",
      (p) => {
        write(p, "app.mjs", `${read(p, "app.mjs")}// changed\n`);
      },
      "changed since the recorded run: app.mjs",
    ],
    [
      "a record with a failing verdict",
      (p) => {
        editRecord(p, { verdict: "failed" });
      },
      `${RECORD} is not a valid record: verdict: must be "ok": only a passing run is recorded`,
    ],
    [
      "a record that is no JSON",
      (p) => {
        write(p, RECORD, "{");
      },
      `${RECORD} is not valid JSON`,
    ],
    [
      "a record dated other than last_verified",
      (p) => {
        editRecord(p, { date: "2000-01-01" });
        write(p, MAP, read(p, MAP).replace(/^last_verified: .*$/m, "last_verified: 2000-01-02"));
      },
      "the record's date 2000-01-01 is not last_verified 2000-01-02",
    ],
  ])("refuses %s", (_label, change, reason) => {
    expect(lintChanged(change)).toEqual({ code: 1, out: refusal(reason) });
  });

  it("refuses a record without its map", () => {
    const { code, out } = lintChanged((p) => {
      write(p, "features/gone.run.json", read(p, RECORD));
    });
    expect({ code, out }).toEqual({
      code: 1,
      out: "verify-ok/features/gone.run.json: a run record without its feature map features/gone.md; remove the record or restore the map\nverify lint: 1 finding(s) in verify-ok\n",
    });
  });

  it("ignores a record next to a draft map, and refuses the draft where verified is required", () => {
    const parent = setup(join(recorded, "verify-ok"));
    write(parent, MAP, read(parent, MAP).replace("status: verified", "status: draft"));
    write(parent, RECORD, "not a record");
    expect(verify(parent, "lint", "verify-ok")).toEqual({
      code: 0,
      out: "verify lint ok: verify-ok (1 feature(s), 0 verified)\n",
    });
    expect(verify(parent, "lint", "verify-ok", "--require-verified")).toEqual({
      code: 1,
      out: "verify lint: verify-ok is a draft: no feature has a recorded passing run; run trellis verify drive <feature> --record (features: counter)\n",
    });
  });

  it("still drives a skill whose verified map lost its record", () => {
    const parent = setup(join(recorded, "verify-ok"));
    rmSync(path(parent, RECORD));
    const { code, out } = drive(parent);
    expect(lines(out).at(-1)).toBe("verify drive counter: ok");
    expect(code).toBe(0);
  });

  it("reports a record it cannot read as a finding of its map and still runs the skill", () => {
    const parent = setup(join(recorded, "verify-ok"));
    chmodSync(path(parent, RECORD), 0o000);
    // Root reads a file of mode 000, so there the record still matches.
    const root = process.getuid?.() === 0;
    expect(verify(parent, "lint", "verify-ok")).toEqual(
      root
        ? { code: 0, out: "verify lint ok: verify-ok (1 feature(s), 1 verified)\n" }
        : { code: 1, out: refusal(`${RECORD} cannot be read: EACCES`) },
    );
    const doctor = verify(parent, "doctor", "--skill", "verify-ok", "--root", "app");
    expect(lines(doctor.out).at(-1)).toBe("verify doctor ok: verify-ok (1 feature(s))");
    write(parent, MAP, read(parent, MAP).replace("status: verified", "status: draft"));
    expect(verify(parent, "lint", "verify-ok").code).toBe(0);
  });
});
