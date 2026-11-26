import { afterEach, describe, expect, it } from "vitest";
import {
  actions,
  calls,
  cleanTemps,
  drive,
  expectOneLine,
  workspace,
} from "./drive-web-harness.ts";

afterEach(cleanTemps);

/** The function `style` hands to Playwright's `eval` for `property`. */
const read = (property: string) =>
  `(element) => getComputedStyle(element).getPropertyValue("${property}")`;

/** The fake Playwright's answer to `eval`: `value` as JSON, as Playwright 1.65.1 prints it. */
const answers = (value: unknown) => ({
  replies: { eval: { out: `${JSON.stringify(value)}\n`, code: 0 } },
});

describe("drive web", () => {
  it("drive web reload hands Playwright `reload` with the session and prints ok: reload", () => {
    const ws = workspace();
    expect(drive(ws, ["reload", "--session", "s1"])).toEqual({ code: 0, out: "ok: reload\n" });
    expect(calls(ws).map((call) => call.args)).toEqual([["cli", "-s=s1", "reload", "--raw"]]);
  });

  it("drive web reload on a session that is not open exits 1 with the not-open line", () => {
    const ws = workspace();
    const out =
      "The browser 'aletha' is not open, please run open first\n\n  playwright-cli open\n";
    const result = drive(ws, ["reload"], { replies: { reload: { out, code: 1 } } });
    expect(result.code).toBe(1);
    expectOneLine(
      result.out,
      'drive web: session "aletha" is not open; run `aletha drive web open <url> --session aletha` or `aletha drive web attach <endpoint> --session aletha`',
    );
  });

  it("drive web reload takes no argument", () => {
    const ws = workspace();
    const result = drive(ws, ["reload", "http://localhost:1/"]);
    expect(result.code).toBe(1);
    expect(result.out).toContain("error: too many arguments for 'reload'");
    expect(actions(ws)).toEqual([]);
  });

  it("drive web style hands Playwright `eval` with the fixed function and prints the value without quotes", () => {
    const ws = workspace();
    const args = ["style", "body", "background-color", "--session", "s1"];
    expect(drive(ws, args, answers("rgb(17, 17, 17)"))).toEqual({
      code: 0,
      out: "rgb(17, 17, 17)\n",
    });
    expect(calls(ws).map((call) => call.args)).toEqual([
      ["cli", "-s=s1", "eval", read("background-color"), "body", "--raw"],
    ]);
  });

  it("drive web style passes a target with quotes and backticks as one argument, never into the function", () => {
    const ws = workspace();
    const target = `body'"\`); document.title = "pwned"; ('`;
    const args = ["style", "--", target, "--accent"];
    expect(drive(ws, args, answers("#0af")).out).toBe("#0af\n");
    expect(calls(ws)[0]?.args).toEqual([
      "cli",
      "-s=aletha",
      "eval",
      read("--accent"),
      target,
      "--raw",
    ]);
  });

  it("drive web style takes a custom property only after --: commander reads it as an option", () => {
    const ws = workspace();
    const result = drive(ws, ["style", "body", "--accent"], answers("#0af"));
    expect(result).toEqual({ code: 1, out: "error: unknown option '--accent'\n" });
    expect(actions(ws)).toEqual([]);
  });

  it("drive web style prints a value with line breaks on one line", () => {
    const ws = workspace();
    const result = drive(ws, ["style", "--", "body", "--stack"], answers(" a,\n  b\r\nc "));
    expect(result).toEqual({ code: 0, out: "a, b c\n" });
  });

  it("drive web style reads the value from the first line: what the child wrote to stderr follows it", () => {
    const ws = workspace();
    const out = '"red"\n(node:1) Warning: something is deprecated\n';
    const result = drive(ws, ["style", "body", "color"], { replies: { eval: { out, code: 0 } } });
    expect(result).toEqual({ code: 0, out: "red\n" });
  });

  const badProperties = [
    "background color",
    "color;fetch(1)",
    'color")+fetch(1)+("',
    "color'",
    "color`",
    "Color",
    "---x",
    "-",
    "",
    "color\n",
    "color\r\u001b[2Kok: forged",
  ];
  for (const property of badProperties) {
    it(`drive web style refuses the property ${JSON.stringify(property)} without a Playwright call`, () => {
      const ws = workspace();
      const result = drive(ws, ["style", "--", "body", property], answers("red"));
      expect(result.code).toBe(1);
      expectOneLine(
        result.out,
        `drive web: style takes a CSS property name such as background-color, got ${JSON.stringify(property)}`,
      );
      expect(actions(ws)).toEqual([]);
    });
  }

  for (const target of ["--filename=/tmp/leak", "-x", ""]) {
    it(`drive web style refuses the target ${JSON.stringify(target)} without a Playwright call`, () => {
      const ws = workspace();
      const result = drive(ws, ["style", "--", target, "color"], answers("red"));
      expect(result.code).toBe(1);
      expectOneLine(
        result.out,
        `drive web: style takes a snapshot ref, CSS selector or locator as target, got ${JSON.stringify(target)}`,
      );
      expect(actions(ws)).toEqual([]);
    });
  }

  it("drive web style refuses an empty value in one line", () => {
    const ws = workspace();
    const result = drive(ws, ["style", "body", "no-such-prop"], answers(""));
    expect(result.code).toBe(1);
    expectOneLine(result.out, 'drive web: body has no computed value for "no-such-prop"');
  });

  const notStrings: [string, string, string][] = [
    ["a number", "17\n", "17"],
    ["an object", '{"value":"red"}\n', '{"value":"red"}'],
    ["no JSON", "- [Evaluation result](result.txt)\nmore\n", "- [Evaluation result](result.txt)"],
    ["nothing", "", ""],
  ];
  for (const [what, out, shown] of notStrings) {
    it(`drive web style refuses an answer that is ${what}, not a JSON string`, () => {
      const ws = workspace();
      const result = drive(ws, ["style", "body", "color"], { replies: { eval: { out, code: 0 } } });
      expect(result.code).toBe(1);
      expectOneLine(
        result.out,
        `drive web: unexpected answer from \`playwright cli eval\`: "${shown}"; Aletha expects Playwright 1.65.1`,
      );
    });
  }

  it("drive web style on a target that matches nothing names snapshot in one line", () => {
    const ws = workspace();
    const out = '### Error\nError: "#missing" does not match any elements.\n';
    const result = drive(ws, ["style", "#missing", "color"], {
      replies: { eval: { out, code: 1 } },
    });
    expect(result.code).toBe(1);
    expectOneLine(
      result.out,
      'drive web: "#missing" does not match any elements; run `aletha drive web snapshot --session aletha` and use a ref or selector from it',
    );
  });
});
