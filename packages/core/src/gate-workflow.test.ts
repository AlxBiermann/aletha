import { describe, expect, it } from "vitest";
import { GateWorkflowError, renderGateWorkflow } from "./index.ts";

// The file as data (jobs, permissions, pins, conditions) is tested with Stage 0's workflow
// readers in `packages/cli/src/gate/workflow.test.ts`; core stays pure, so it reads no files.
const CLI = "node tools/vendor/aletha.mjs";
const INSTALL = "corepack enable && pnpm install --frozen-lockfile --ignore-scripts";
const GATE_ARGS = 'gate run --phase static --root ../pr --results "$RUNNER_TEMP/aletha-gate.json"';
const PUBLISH_ARGS =
  'gate publish --results "$RUNNER_TEMP/aletha-gate-results/aletha-gate.json" --sha "$HEAD_SHA"';
const SCRIPTS_ON =
  "install: must switch lifecycle scripts off (--ignore-scripts, or --mode=skip-build for Yarn 2+): the judging job runs it in the pull request's tree";

function issuesOf(input: Parameters<typeof renderGateWorkflow>[0]): readonly string[] {
  try {
    renderGateWorkflow(input);
  } catch (error) {
    if (error instanceof GateWorkflowError) return error.issues;
    throw error;
  }
  throw new Error("expected renderGateWorkflow to throw");
}

const runLines = (text: string): string[] =>
  text.split("\n").flatMap((line) => {
    const match = /^ {8}run: (.*)$/.exec(line);
    return match?.[1] === undefined ? [] : [match[1]];
  });

describe("renderGateWorkflow", () => {
  it("gives the same bytes for the same inputs, newline-terminated", () => {
    const text = renderGateWorkflow({ cli: CLI, install: INSTALL });
    expect(renderGateWorkflow({ cli: CLI, install: INSTALL })).toBe(text);
    expect(text.endsWith('--sha "$HEAD_SHA"\n')).toBe(true);
    expect(text.endsWith("\n\n")).toBe(false);
  });

  it("prints the two command lines with the given CLI, and the install only when given", () => {
    const gate = `${CLI} ${GATE_ARGS}`;
    const publish = `${CLI} ${PUBLISH_ARGS}`;
    expect(runLines(renderGateWorkflow({ cli: CLI }))).toEqual([gate, publish]);
    // judge: base/, pr/, the gate; publish: base/, the publishing.
    expect(runLines(renderGateWorkflow({ cli: CLI, install: INSTALL }))).toEqual([
      INSTALL,
      INSTALL,
      gate,
      INSTALL,
      publish,
    ]);
  });

  it("says in the file what a pull request from a fork gets", () => {
    expect(renderGateWorkflow({ cli: CLI })).toContain(
      "# A pull request from a fork gets a read-only token",
    );
  });

  // A plain scalar starting with one of these, or ending in a colon, is not the string written.
  const AWKWARD = [
    ...["-", "[", "{", "&", "*", "!", "|", ">", "%", "@", "`", "'", "#", "?", "2", ".", "~"].map(
      (start) => `${start}x it's b --ignore-scripts`,
    ),
    "--ignore-scripts make install:",
    " npm ci --ignore-scripts",
    "npm ci --ignore-scripts ",
    "echo a: b --ignore-scripts # c",
    // One trigger each, after a plain start.
    "echo a: b --ignore-scripts",
    "npm ci --ignore-scripts # c",
    "npm ci --ignore-scripts x:",
    "--ignore-scripts",
  ];

  it("single-quotes a command YAML would not read back as written", () => {
    expect(runLines(renderGateWorkflow({ cli: '"$NODE" it\'s.mjs' }))[0]).toBe(
      `'"$NODE" it''s.mjs ${GATE_ARGS}'`,
    );
    for (const command of AWKWARD) {
      expect(runLines(renderGateWorkflow({ cli: CLI, install: command }))[0]).toBe(
        `'${command.replaceAll("'", "''")}'`,
      );
    }
    for (const start of ["./install.sh", "../x", "/usr/bin/env pnpm i", "$PNPM i", "_x"]) {
      const command = `${start} --ignore-scripts`;
      expect(runLines(renderGateWorkflow({ cli: CLI, install: command }))[0]).toBe(command);
    }
  });

  it("refuses a blank input", () => {
    expect(issuesOf({ cli: "" })).toEqual(["cli: must not be blank"]);
    expect(issuesOf({ cli: CLI, install: " " })).toEqual(["install: must not be blank"]);
  });

  it("refuses a character outside printable ASCII, naming it", () => {
    expect(issuesOf({ cli: "node x.mjs\n      - run: evil" })).toEqual([
      "cli: must hold printable ASCII only, found \\u000a",
    ]);
    expect(issuesOf({ cli: CLI, install: "pnpm\tinstall --ignore-scripts" })).toEqual([
      "install: must hold printable ASCII only, found \\u0009",
    ]);
    expect(issuesOf({ cli: "node \u00e4.mjs" })).toEqual([
      "cli: must hold printable ASCII only, found \\u00e4",
    ]);
  });

  it("refuses an Actions expression", () => {
    expect(issuesOf({ cli: "node x.mjs ${{ github.token }}" })).toEqual([
      "cli: must not contain ${{ (Actions would evaluate it inside the script)",
    ]);
    expect(issuesOf({ cli: CLI, install: "echo ${{secrets.X}} --ignore-scripts" })).toEqual([
      "install: must not contain ${{ (Actions would evaluate it inside the script)",
    ]);
  });

  it("refuses an install command that leaves lifecycle scripts on", () => {
    for (const install of [
      "pnpm install --frozen-lockfile",
      "npm ci --ignore-scripts=false",
      "npm ci --no-ignore-scripts",
      "npm ci x--ignore-scripts",
      "yarn install --mode=update-lockfile",
    ]) {
      expect(issuesOf({ cli: CLI, install })).toEqual([SCRIPTS_ON]);
    }
    for (const install of [
      "npm ci --ignore-scripts",
      "--ignore-scripts",
      "yarn install --immutable --mode=skip-build",
      "yarn install --mode skip-build",
    ]) {
      expect(runLines(renderGateWorkflow({ cli: CLI, install }))).toHaveLength(5);
    }
    // `cli` is the default branch's own command line and carries no such demand.
    expect(runLines(renderGateWorkflow({ cli: "npx aletha" }))).toHaveLength(2);
  });

  it("reports every problem of both inputs, cli first", () => {
    expect(issuesOf({ cli: " ", install: "a\n${{ x }}" })).toEqual([
      "cli: must not be blank",
      "install: must hold printable ASCII only, found \\u000a",
      "install: must not contain ${{ (Actions would evaluate it inside the script)",
      SCRIPTS_ON,
    ]);
  });
});
