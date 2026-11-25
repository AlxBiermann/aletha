import { describe, expect, it } from "vitest";
import { GateWorkflowError, renderGateWorkflow } from "./index.ts";

// The file as data (shape, permissions, pins, conditions) is tested with Stage 0's workflow
// readers in `packages/cli/src/gate/workflow.test.ts`; core stays pure, so it reads no files.
const CLI = "node tools/vendor/aletha.mjs";
const INSTALL = "corepack enable && pnpm install --frozen-lockfile --ignore-scripts";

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

  it("prints the two command lines with the given CLI, and install twice only when given", () => {
    const gate = `${CLI} gate run --phase static --root ../pr --results "$RUNNER_TEMP/aletha-gate.json"`;
    const publish = `${CLI} gate publish --results "$RUNNER_TEMP/aletha-gate.json" --sha "$HEAD_SHA"`;
    expect(runLines(renderGateWorkflow({ cli: CLI }))).toEqual([gate, publish]);
    expect(runLines(renderGateWorkflow({ cli: CLI, install: INSTALL }))).toEqual([
      INSTALL,
      INSTALL,
      gate,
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
      (start) => `${start}x it's b`,
    ),
    "make install:",
    " npm ci",
    "null",
    "No",
  ];

  it("single-quotes a command YAML would not read back as written", () => {
    const [install, , gate] = runLines(
      renderGateWorkflow({ cli: '"$NODE" it\'s.mjs', install: "echo a: b # c" }),
    );
    expect(install).toBe("'echo a: b # c'");
    expect(gate).toBe(
      `'"$NODE" it''s.mjs gate run --phase static --root ../pr --results "$RUNNER_TEMP/aletha-gate.json"'`,
    );
    expect(runLines(renderGateWorkflow({ cli: CLI, install: "true" }))[0]).toBe("'true'");
    expect(runLines(renderGateWorkflow({ cli: CLI, install: "npm ci " }))[0]).toBe("'npm ci '");
    for (const command of AWKWARD) {
      expect(runLines(renderGateWorkflow({ cli: CLI, install: command }))[0]).toBe(
        `'${command.replaceAll("'", "''")}'`,
      );
    }
    for (const command of ["./install.sh", "../x", "/usr/bin/env pnpm i", "$PNPM i", "_x"]) {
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
    expect(issuesOf({ cli: CLI, install: "pnpm\tinstall" })).toEqual([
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
    expect(issuesOf({ cli: CLI, install: "echo ${{secrets.X}}" })).toEqual([
      "install: must not contain ${{ (Actions would evaluate it inside the script)",
    ]);
  });

  it("reports every problem of both inputs, cli first", () => {
    expect(issuesOf({ cli: " ", install: "a\n${{ x }}" })).toEqual([
      "cli: must not be blank",
      "install: must hold printable ASCII only, found \\u000a",
      "install: must not contain ${{ (Actions would evaluate it inside the script)",
    ]);
  });
});
