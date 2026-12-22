// The readers behind the workflow tests: the YAML subset (workflow-yaml.mjs), GitHub's expressions
// (workflow-expr.mjs) and the order of the jobs (workflow-sim.mjs).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "../lib/sh.mjs";
import { evaluate } from "./workflow-expr.mjs";
import { jobOrder } from "./workflow-sim.mjs";
import { parseWorkflowYaml } from "./workflow-yaml.mjs";

const WORKFLOWS = join(ROOT, ".github", "workflows");

describe("the readers behind these tests", () => {
  it("parse every workflow of the repo into its jobs", () => {
    const files = readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f));
    expect(files.length).toBeGreaterThan(4);
    for (const file of files) {
      const workflow = parseWorkflowYaml(readFileSync(join(WORKFLOWS, file), "utf8"));
      expect(Object.keys(workflow.jobs ?? {}).length, file).toBeGreaterThan(0);
      expect(typeof workflow.name, file).toBe("string");
    }
  });

  it("read block scalars, quoted scalars, flow sequences and comments", () => {
    const yaml = [
      "on:",
      "  push:",
      "    branches: [main, 'a b'] # trailing",
      "jobs:",
      "  x:",
      "    # a comment",
      "    steps:",
      "      - name: 'it''s'",
      "        run: |",
      "          one",
      "",
      "            two # kept",
      '      - run: "plain # not a comment"',
    ].join("\n");
    expect(parseWorkflowYaml(yaml)).toEqual({
      on: { push: { branches: ["main", "a b"] } },
      jobs: {
        x: {
          steps: [{ name: "it's", run: "one\n\n  two # kept\n" }, { run: "plain # not a comment" }],
        },
      },
    });
    expect(() => parseWorkflowYaml("a: 1\n   b: 2\n")).toThrow(/line 2/);
  });

  it("evaluate expressions as GitHub does", () => {
    const github = { event_name: "push", ref: "refs/heads/main", event: {} };
    const value = (source) => evaluate(source, { github });
    expect(value("github.event.pull_request.head.sha || github.ref")).toBe("refs/heads/main");
    expect(value("github.event_name == 'pull_request' && 'x' || 'y'")).toBe("y");
    expect(value("github.event_name == 'PUSH'")).toBe(true);
    expect(value("github.event.schedule != '7 5 * * *'")).toBe(true);
    expect(value("github.event.pull_request == ''")).toBe(true);
    expect(value("!(github.event_name != 'push')")).toBe(true);
    expect(value("startsWith(github.ref, 'refs/heads/')")).toBe(true);
    expect(() => value("github.ref ==")).toThrow(/unexpected end/);
    expect(() => value("nope()")).toThrow(/unknown function nope/);
  });

  it("order jobs after the jobs they need, and refuse a cycle or an unknown need", () => {
    expect(jobOrder({ b: { needs: ["a"] }, a: {}, c: { needs: "b" } })).toEqual(["a", "b", "c"]);
    expect(() => jobOrder({ a: { needs: "b" }, b: { needs: ["a"] } })).toThrow(/needs cycle/);
    expect(() => jobOrder({ a: { needs: "x" } })).toThrow(/a needs unknown job x/);
  });
});
