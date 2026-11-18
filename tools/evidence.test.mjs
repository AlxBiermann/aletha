import { describe, expect, it } from "vitest";
import {
  EVIDENCE_RUN_ENV,
  SUMMARY_LINES,
  proofEnv,
  renderSummary,
  shellJoin,
  upsertRun,
} from "./evidence.mjs";
import { transcriptPath } from "./lib/evidence-bundle.mjs";

describe("shellJoin", () => {
  it("keeps a single argument as a shell script", () => {
    const script = "grep -q AGENTS.md README.md && echo ok";
    expect(shellJoin([script])).toBe(script);
  });

  it("quotes arguments that need it", () => {
    expect(shellJoin(["grep", "-q", "a b", "it's"])).toBe(`grep -q 'a b' 'it'\\''s'`);
  });
});

describe("proof environment", () => {
  const TOKENS = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];

  it("turns colour off, sets CI and marks the evidence run", () => {
    const env = proofEnv({ PATH: "/usr/bin", NO_COLOR: "", FORCE_COLOR: "3", CI: "true" });
    expect(env).toMatchObject({
      NO_COLOR: "1",
      FORCE_COLOR: "0",
      CI: "1",
      [EVIDENCE_RUN_ENV]: "1",
    });
  });

  it("keeps the rest of the parent environment, PATH included", () => {
    const env = proofEnv({ PATH: "/opt/bin:/usr/bin", HOME: "/home/a" });
    expect(env.PATH).toBe("/opt/bin:/usr/bin");
    expect(env.HOME).toBe("/home/a");
  });

  it("removes the four token variables even when the parent sets them", () => {
    const parent = { PATH: "/usr/bin", ...Object.fromEntries(TOKENS.map((t) => [t, "secret"])) };
    const env = proofEnv(parent);
    for (const name of TOKENS) expect(Object.hasOwn(env, name)).toBe(false);
    expect(parent.GH_TOKEN).toBe("secret");
  });
});

describe("upsertRun", () => {
  it("replaces a run with the same id and adds new ids", () => {
    const runs = [{ id: "P1", exitCode: 1 }, { id: "P2" }];
    const replaced = upsertRun(runs, { id: "P1", exitCode: 0 });
    expect(replaced.map((r) => r.id)).toEqual(["P1", "P2"]);
    expect(replaced[0].exitCode).toBe(0);
    expect(upsertRun(runs, { id: "P3" }).map((r) => r.id)).toEqual(["P1", "P2", "P3"]);
  });

  it("orders runs by the number in their id", () => {
    const runs = upsertRun(upsertRun([{ id: "P10" }], { id: "P2" }), { id: "P1" });
    expect(runs.map((r) => r.id)).toEqual(["P1", "P2", "P10"]);
  });
});

describe("renderSummary", () => {
  const run = {
    id: "P1",
    claim: "README | names AGENTS.md",
    command: "grep -q AGENTS.md README.md",
    expectExit: 0,
    exitCode: 0,
    transcript: transcriptPath(7, "P1"),
  };

  it("renders a table row and a transcript per run", () => {
    const text = renderSummary([run, { ...run, id: "P2", exitCode: 1 }], () => "ok\n");
    expect(text).toContain("| id | claim | command | result |");
    const row = "| P1 | README \\| names AGENTS.md | `grep -q AGENTS.md README.md` | ✔ exit 0 |";
    expect(text).toContain(row);
    expect(text).toContain("✖ exit 1, expected 0");
    expect(text).toContain("<code>P2</code> transcript");
  });

  it("shows the output regex in the result column", () => {
    const asserted = { ...run, expectOutput: "^(ok|fine)$" };
    expect(renderSummary([asserted], () => "ok\n")).toContain(
      "| ✔ exit 0, output matches `/^(ok\\|fine)$/` |",
    );
    expect(renderSummary([asserted], () => "no\n")).toContain(
      "| ✖ exit 0, output does not match `/^(ok\\|fine)$/` |",
    );
  });

  it("truncates long transcripts and points to the file", () => {
    const long = Array.from({ length: SUMMARY_LINES + 5 }, (_, i) => `line ${i}`).join("\n");
    const text = renderSummary([run], () => long);
    expect(text).toContain(`line ${SUMMARY_LINES - 1}\n`);
    expect(text).not.toContain(`line ${SUMMARY_LINES}\n`);
    expect(text).toContain("… 5 more lines in `.trellis/evidence/7/P1.txt`");
  });

  it("marks a missing transcript", () => {
    expect(renderSummary([run], () => null)).toContain("(transcript missing)");
  });
});
