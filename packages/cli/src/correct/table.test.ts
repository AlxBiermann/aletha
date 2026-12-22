import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";

const AGENTS = "AGENTS.md";
const QUEUE = ".aletha/corrections.jsonl";
const START = "<!-- aletha:rules -->";
const END = "<!-- /aletha:rules -->";
const RULE = JSON.stringify({
  date: "2026-12-01",
  class: "swallowed-error",
  source: "https://example.invalid/pull/1",
  note: "Handle every error.",
  rule: "gate:lint",
});
const FILES = {
  [AGENTS]: `# Guide\n\n${START}\n${END}\n\nMore.\n`,
  [QUEUE]: `${RULE}\n`,
  ".aletha/gate.json": JSON.stringify({ schema: 1, checks: [{ id: "lint", run: "x" }] }),
  ".github/workflows/ci.yml": "jobs:\n  audit:\n    steps: []\n",
  ".claude/settings.json": JSON.stringify({
    hooks: { Stop: [{ hooks: [{ command: "npx aletha hook stop --harness claude" }] }] },
  }),
};

/** The environment without inherited `GIT_*` variables (a git hook sets `GIT_DIR`). */
const ENV = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
);

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folder(files: Readonly<Record<string, string>> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-table-"));
  temps.push(dir);
  for (const [path, text] of Object.entries({ ...FILES, ...files })) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

const read = (dir: string, path: string) => readFileSync(join(dir, path), "utf8");
const table = (dir: string, ...args: string[]) =>
  runCli(["correct", "table", ...args, "--root", dir]);
const withRow = (row: string) =>
  `${START}\n| Rule | Enforced by |\n| --- | --- |\n${row}\n${END}\n`;

describe("aletha correct table", () => {
  it("is red until --write made the row, then green, and a second write changes nothing", () => {
    const dir = folder();
    const red = table(dir, "--check");
    expect(red.status).toBe(1);
    expect(red.stderr).toMatch(/^AGENTS\.md: the table lacks the row: Rule \| Enforced by\n/);
    expect(red.stderr).toMatch(/\nfix: aletha correct table --write\n$/);
    expect(read(dir, AGENTS)).toBe(FILES[AGENTS]);
    const ok = "rule table ok: 1 rule(s) in AGENTS.md, 0 without an enforcer, each in the queue\n";
    expect(table(dir, "--write")).toMatchObject({ status: 0, stdout: ok });
    const written = read(dir, AGENTS);
    expect(written).toMatch(/^# Guide\n\n<!-- aletha:rules -->\n\n\| Rule/);
    expect(written).toContain(
      "| Handle every error. <!-- class: swallowed-error --> | `gate:lint` |",
    );
    expect(written.endsWith(`\n\n${END}\n\nMore.\n`)).toBe(true);
    expect(table(dir, "--check")).toMatchObject({ status: 0, stdout: ok });
    table(dir, "--write");
    expect([read(dir, AGENTS), read(dir, QUEUE)]).toEqual([written, `${RULE}\n`]);
  });

  it("knows the gate rows, workflow jobs, wired hooks and files of the folder", () => {
    const dir = folder({
      [AGENTS]: withRow("| A | `gate:lint` `ci:audit` `hook:stop` `.github/workflows/ci.yml` |"),
      [QUEUE]: "",
    });
    expect(table(dir, "--check").status).toBe(0);
    for (const gone of ["gate:test", "ci:lint", "hook:edit", "no.txt", "../x", "/etc/hosts"]) {
      writeFileSync(join(dir, AGENTS), withRow(`| A | \`${gone}\` |`));
      expect([gone, table(dir, "--check").status]).toEqual([gone, 1]);
    }
  });

  it("stays red for a marked rule until it is in the queue, and queues it once", () => {
    const dir = folder({ [AGENTS]: withRow("| No force-push | **none** |"), [QUEUE]: "" });
    const red = table(dir, "--check");
    expect(red.stderr).toBe(
      'AGENTS.md: a rule without an enforcer is not in the queue: "AGENTS.md: No force-push"\nfix: aletha correct table --write\n',
    );
    expect(table(dir, "--write").stdout).toMatch(/^no enforcer: No force-push\nrule table ok: /);
    const queue = read(dir, QUEUE);
    expect(queue.match(/"class":"rule-without-enforcer"/g)).toHaveLength(1);
    table(dir, "--write");
    expect(read(dir, QUEUE)).toBe(queue);
    expect(table(dir, "--check")).toMatchObject({ status: 0 });
    expect(runCli(["correct", "check", "--file", join(dir, QUEUE)]).status).toBe(0);
  });

  it("refuses broken markers, a link, bytes that are no UTF-8 and an invalid queue without a write", () => {
    const cases: [string, (dir: string) => void][] = [
      [
        "needs exactly one",
        (dir) => {
          writeFileSync(join(dir, AGENTS), `${START}\n`);
        },
      ],
      [
        "has no lines",
        (dir) => {
          writeFileSync(join(dir, AGENTS), "# Guide\n");
        },
      ],
      [
        "is missing",
        (dir) => {
          rmSync(join(dir, AGENTS));
        },
      ],
      [
        "no regular file",
        (dir) => {
          rmSync(join(dir, AGENTS));
          symlinkSync(join(dir, QUEUE), join(dir, AGENTS));
        },
      ],
      [
        "not valid UTF-8",
        (dir) => {
          writeFileSync(join(dir, AGENTS), Buffer.from([0xff, 0x0a]));
        },
      ],
      [
        "is invalid",
        (dir) => {
          writeFileSync(join(dir, QUEUE), "{}\n");
        },
      ],
      [
        "is no gate config",
        (dir) => {
          writeFileSync(join(dir, ".aletha/gate.json"), "{");
        },
      ],
    ];
    for (const [problem, breakIt] of cases) {
      const dir = folder();
      breakIt(dir);
      const queue = read(dir, QUEUE);
      for (const mode of ["--write", "--check"]) {
        const { status, stdout, stderr } = table(dir, mode);
        expect([problem, status, stdout]).toEqual([problem, 1, ""]);
        expect(stderr).toContain(problem);
      }
      expect(read(dir, QUEUE)).toBe(queue);
    }
  });

  it("works at the root of the repository around the working directory", () => {
    const dir = folder({ "sub/x.txt": "" });
    initScratchGit({ cwd: dir, env: ENV, quiet: true });
    expect(
      runCli(["correct", "table", "--write"], { cwd: join(dir, "sub"), env: ENV }).status,
    ).toBe(0);
    expect(read(dir, AGENTS)).toContain("swallowed-error");
  });

  it("asks for exactly one of --write and --check", () => {
    const dir = folder();
    for (const args of [[], ["--write", "--check"]]) {
      expect(table(dir, ...args)).toMatchObject({ status: 1, stdout: "" });
    }
    expect(read(dir, AGENTS)).toBe(FILES[AGENTS]);
  });
});
