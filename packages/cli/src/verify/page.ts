import { DriveWebError } from "./failure.ts";
import { run } from "./session.ts";
import type { Context } from "./session.ts";

// `aletha drive web style <target> <property>`: one read of the page, through Playwright CLI's
// `eval <func> [target]`. `eval` runs any function in the page, so the function sent is fixed here
// and the caller chooses two things only: the target, which Playwright resolves as a snapshot
// ref, a selector or a locator and never as script, and the property name, which is checked
// against `PROPERTY` and then enters the function as a JSON string literal.

/** A CSS property name, standard, vendor-prefixed or custom: nothing that could end a string. */
const PROPERTY = /^-{0,2}[a-z][a-z0-9-]*$/;

/**
 * Refuses, before any Playwright call, what `style` must not hand over: a property that is no CSS
 * property name, and a target that is empty or starts with `-`, which Playwright would read as
 * one of `eval`'s own options (`--filename=<path>` writes the result to a file), not an element.
 */
function checkStyle(target: string, property: string): void {
  if (target === "" || target.startsWith("-")) {
    throw new DriveWebError(
      `style takes a snapshot ref, CSS selector or locator as target, got ${JSON.stringify(target)}`,
    );
  }
  if (!PROPERTY.test(property)) {
    throw new DriveWebError(
      `style takes a CSS property name such as background-color, got ${JSON.stringify(property)}`,
    );
  }
}

/**
 * The string in the first line of Playwright's `eval` answer, which is the value as JSON; what
 * follows it (the child's stderr, a Node warning) is not the answer. Anything else is refused.
 */
function evalString(answer: string): string {
  const [first = ""] = answer.trim().split("\n");
  let value: unknown;
  try {
    value = JSON.parse(first);
  } catch {
    value = undefined;
  }
  if (typeof value === "string") return value;
  throw new DriveWebError(
    `unexpected answer from \`playwright cli eval\`: "${first}"; Aletha expects Playwright 1.65.1`,
  );
}

/**
 * Prints the computed value of one CSS property of one element on one line (a line break inside a
 * custom property's value becomes a space). A property the element has no value for is refused.
 * The function is this text for every call; only the checked property name varies in it.
 */
export function style(ctx: Context): void {
  const [target = "", property = ""] = ctx.args;
  checkStyle(target, property);
  const read = `(element) => getComputedStyle(element).getPropertyValue(${JSON.stringify(property)})`;
  const value = evalString(run(ctx, ["eval", read, target]))
    .replace(/\s*[\n\r\u2028\u2029]\s*/g, " ")
    .trim();
  if (value === "") {
    throw new DriveWebError(`${target} has no computed value for "${property}"`);
  }
  console.log(value);
}
