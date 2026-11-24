import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import { describe, it } from "vitest";
import { noFlakeWorkarounds } from "./no-flake-workarounds.ts";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const ruleTester = new RuleTester();
const typescript = { parser: tseslint.parser };
const PLAYWRIGHT_CONFIG =
  'import * as pw from "@playwright/test"; export default pw.defineConfig({ retries: process.env.CI ? 2 : 0, projects: [{ name: "a", retries: 1 }] });';

type MessageId = "skipped" | "retried" | "slept";

/** One expected report at the first occurrence of `snippet` in a one-line `code`. */
function error(code: string, messageId: MessageId, shown: string, snippet = shown) {
  const column = code.indexOf(snippet) + 1;
  if (column === 0) throw new Error(`${snippet} not in ${code}`);
  const data = messageId === "retried" ? { key: shown } : { call: shown };
  return { messageId, data, line: 1, column };
}

/** A one-line case with one report of `shown` at `snippet` (default: at `shown`). */
function invalid(
  name: string,
  code: string,
  messageId: MessageId,
  shown: string,
  options: {
    snippet?: string;
    languageOptions?: RuleTester.InvalidTestCase["languageOptions"];
  } = {},
): RuleTester.InvalidTestCase {
  return {
    name,
    code,
    languageOptions: options.languageOptions ?? {},
    errors: [error(code, messageId, shown, options.snippet)],
  };
}

ruleTester.run("no-flake-workarounds", noFlakeWorkarounds, {
  assertionOptions: { requireMessage: "messageId", requireData: true },
  valid: [
    {
      name: "a wait on a condition: expect.poll",
      code: 'import { expect, it } from "vitest"; it("a", async () => { await expect.poll(() => count()).toBe(1); });',
    },
    {
      name: "a wait on a condition: vi.waitFor",
      code: 'import { vi } from "vitest"; await vi.waitFor(() => ready());',
    },
    {
      name: "a wait on a condition: toPass",
      code: 'import { expect, test } from "@playwright/test"; test("a", async () => { await expect(check).toPass({ timeout: 5000 }); });',
    },
    {
      name: "a wait on a locator and a response",
      code: 'await page.getByRole("button").waitFor(); await page.waitForResponse("**/api");',
    },
    {
      name: "skipIf with a platform condition",
      code: 'it.skipIf(process.platform === "win32")("a", () => {});',
    },
    { name: "runIf with a computed condition", code: 'it.runIf(isLinux)("a", () => {});' },
    {
      name: "a literal condition that keeps the test on",
      code: 'it.skipIf(false)("a", () => {}); it.runIf(true)("b", () => {});',
    },
    {
      name: "a computed skip option of node:test",
      code: 'import { test } from "node:test"; test("a", { skip: process.platform === "win32" }, () => {});',
    },
    { name: "skip: false", code: 'it("a", { skip: false, todo: false }, () => {});' },
    {
      name: "Playwright's conditional skip and fixme",
      code: 'import { test } from "@playwright/test"; test("a", async ({ browserName }) => { test.skip(browserName === "webkit", "no WebGL"); test.fixme(isMobile); test.skip(false); });',
    },
    {
      name: "Playwright's skip with a callback condition",
      code: 'import { test } from "@playwright/test"; test.skip(({ browserName }) => browserName === "webkit");',
    },
    { name: ".only", code: 'it.only("a", () => {}); describe.only("b", () => {});' },
    { name: "skip on an object that is no test", code: "queue.skip(); items.todo();" },
    {
      name: "retry options handed to an HTTP client",
      code: "await got(url, { retry: 3 }); await fetchWithRetry(url, { retries: 3 });",
    },
    { name: "retry: 0", code: 'it("a", { retry: 0 }, () => {});' },
    {
      name: "retries: 0 in a config",
      code: 'import { defineConfig } from "@playwright/test"; export default defineConfig({ retries: 0 });',
    },
    {
      name: "a local function named it",
      code: 'function it(name) { return name; } it.skip("a"); xit = it;',
    },
    { name: "a parameter named it", code: 'function run(it) { it.skip("a"); }' },
    {
      name: "an import from another module",
      code: 'import { it, defineConfig } from "./helpers.js"; it.skip("a"); defineConfig({ retries: 2 });',
    },
    {
      name: "a type-only import of a runner",
      code: 'import type { test } from "vitest"; type T = typeof test;',
      languageOptions: typescript,
    },
    {
      name: "a retry inside a call in a config",
      code: 'import { defineConfig } from "vitest/config"; export default defineConfig({ plugins: [retrying({ retries: 3 })] });',
    },
    {
      name: "a config and options the rule cannot see",
      code: 'import { defineConfig } from "vite"; defineConfig(base); defineConfig({ ...base }); it("a", options, () => {});',
    },
    { name: "cy.wait on an alias", code: 'cy.wait("@getUser");' },
    {
      name: "a local cy and jest",
      code: "const cy = robot(); cy.wait(100); const jest = runner(); jest.retryTimes(3);",
    },
    { name: "jest.retryTimes(0)", code: "jest.retryTimes(0);" },
    {
      name: "this.retries outside a test call, in an arrow, and as a getter",
      code: 'before(function () { this.retries(2); }); it("a", () => { this.retries(2); }); it("b", function () { this.retries(); });',
    },
    {
      name: "a test function held in a variable",
      code: 'import { test } from "vitest"; const slow = test.extend({}); slow.skip("a", () => {});',
    },
    {
      name: "a skip inside the test body",
      code: 'it("a", (ctx) => { ctx.skip(); }); it("b", function () { this.skip(); });',
    },
    {
      name: "retry keys in each's table",
      code: 'it.each([{ retry: 3 }])("a", () => {});',
    },
    {
      name: "an empty skip reason, which node:test reads as no skip",
      code: 'import { test } from "node:test"; test("a", { skip: "" }, () => {}); test("b", { todo: `` }, () => {});',
    },
    {
      name: "this.retries(0 as const)",
      code: 'it("a", function () { this.retries(0 as const); });',
      languageOptions: typescript,
    },
    {
      name: "Playwright's conditional skip through a cast",
      code: 'import { test } from "@playwright/test"; test("a", async () => { (test.skip as Skip)(isMobile, "no touch"); });',
      languageOptions: typescript,
    },
  ],
  invalid: [
    invalid("it.skip as a global", 'it.skip("a", () => {});', "skipped", "it.skip"),
    invalid("it.skip on a configured global", 'it.skip("a", () => {});', "skipped", "it.skip", {
      languageOptions: { globals: { it: "readonly" } },
    }),
    invalid(
      "test.todo from vitest",
      'import { test } from "vitest"; test.todo("a");',
      "skipped",
      "test.todo",
    ),
    invalid(
      "describe.skip from @jest/globals",
      'import { describe } from "@jest/globals"; describe.skip("a", () => {});',
      "skipped",
      "describe.skip",
    ),
    invalid(
      "test.skip on the default import of node:test",
      'import test from "node:test"; test.skip("a", () => {});',
      "skipped",
      "test.skip",
    ),
    invalid(
      "suite.todo from node:test",
      'import { suite } from "node:test"; suite.todo("a");',
      "skipped",
      "suite.todo",
    ),
    invalid(
      "it.todo from bun:test",
      'import { it } from "bun:test"; it.todo("a");',
      "skipped",
      "it.todo",
    ),
    invalid(
      "test.fixme with a title from @playwright/test",
      'import { test } from "@playwright/test"; test.fixme("a", async () => {});',
      "skipped",
      "test.fixme",
    ),
    invalid(
      "test.skip() without a condition in a Playwright test",
      'import { test } from "@playwright/test"; test("a", async () => { test.skip(); });',
      "skipped",
      "test.skip",
    ),
    invalid(
      "test.skip(true) in a Playwright test",
      'import test from "@playwright/test"; test("a", async () => { test.skip(true, "flaky"); });',
      "skipped",
      "test.skip",
    ),
    invalid(
      "test.describe.skip, chained, from @playwright/test",
      'import { test } from "@playwright/test"; test.describe.skip("a", () => {});',
      "skipped",
      "test.describe.skip",
    ),
    invalid(
      "it.concurrent.skip, chained",
      'it.concurrent.skip("a", async () => {});',
      "skipped",
      "it.concurrent.skip",
    ),
    invalid(
      "it.skip.each: one report for the chain",
      'it.skip.each([1, 2])("a %i", () => {});',
      "skipped",
      "it.skip",
    ),
    invalid(
      "a renamed import",
      'import { it as check } from "vitest"; check.skip("a", () => {});',
      "skipped",
      "check.skip",
    ),
    invalid(
      "a member of a namespace import",
      'import * as v from "vitest"; v.describe.skip("a", () => {});',
      "skipped",
      "v.describe.skip",
    ),
    invalid("xit", 'xit("a", () => {});', "skipped", "xit"),
    invalid("xtest", 'xtest("a", () => {});', "skipped", "xtest"),
    invalid("xdescribe", 'xdescribe("a", () => {});', "skipped", "xdescribe"),
    invalid("Mocha's xcontext", 'xcontext("a", () => {});', "skipped", "xcontext"),
    invalid("Mocha's xspecify", 'xspecify("a", () => {});', "skipped", "xspecify"),
    invalid("Mocha's context.skip", 'context.skip("a", () => {});', "skipped", "context.skip"),
    invalid(
      "xit from @jest/globals",
      'import { xit as pending } from "@jest/globals"; pending("a", () => {});',
      "skipped",
      "pending",
      { snippet: "pending(" },
    ),
    invalid("skipIf(true)", 'it.skipIf(true)("a", () => {});', "skipped", "it.skipIf(true)"),
    invalid(
      "runIf(false)",
      'describe.runIf(false)("a", () => {});',
      "skipped",
      "describe.runIf(false)",
    ),
    invalid(
      "Bun's test.if(false)",
      'import { test } from "bun:test"; test.if(false)("a", () => {});',
      "skipped",
      "test.if(false)",
    ),
    invalid(
      "Bun's todoIf(true)",
      'import { test } from "bun:test"; test.todoIf(true)("a", () => {});',
      "skipped",
      "test.todoIf(true)",
    ),
    invalid(
      "the skip option of vitest",
      'import { it } from "vitest"; it("a", { skip: true }, () => {});',
      "skipped",
      "skip: true",
    ),
    invalid(
      "the skip reason of node:test",
      'import { it } from "node:test"; it("a", { skip: "flaky on CI" }, () => {});',
      "skipped",
      'skip: "flaky on CI"',
    ),
    invalid(
      "the todo option as a template",
      "test('a', { todo: `later` }, () => {});",
      "skipped",
      "todo: `later`",
    ),
    invalid(
      "the retry option of vitest",
      'import { it } from "vitest"; it("a", { retry: 3 }, () => {});',
      "retried",
      "retry",
      { snippet: "retry: 3" },
    ),
    invalid(
      "a computed retry option on describe",
      "describe('a', { retry: process.env.CI ? 2 : 0 }, () => {});",
      "retried",
      "retry",
      { snippet: "retry:" },
    ),
    invalid(
      "the retry option as the third argument, from bun:test",
      'import { test } from "bun:test"; test("a", () => {}, { retry: 2 });',
      "retried",
      "retry",
      { snippet: "retry:" },
    ),
    invalid(
      "test.describe.configure from @playwright/test",
      'import { test } from "@playwright/test"; test.describe.configure({ retries: 2 });',
      "retried",
      "retries",
      { snippet: "retries:" },
    ),
    invalid(
      "the retry of a vitest config",
      'import { defineConfig } from "vitest/config"; export default defineConfig({ test: { retry: 2 } });',
      "retried",
      "retry",
      { snippet: "retry:" },
    ),
    invalid(
      "the retry of a vite config returned by an arrow",
      'import { defineConfig } from "vite"; export default defineConfig(() => ({ test: { retry: 1 } }));',
      "retried",
      "retry",
      { snippet: "retry:" },
    ),
    invalid(
      "the retry of a vitest project",
      'import { defineProject as project } from "vitest/config"; export default project({ test: { retry: 1 } });',
      "retried",
      "retry",
      { snippet: "retry:" },
    ),
    {
      name: "the retries of a Playwright config and of one of its projects",
      code: PLAYWRIGHT_CONFIG,
      errors: [
        error(PLAYWRIGHT_CONFIG, "retried", "retries", "retries: process"),
        error(PLAYWRIGHT_CONFIG, "retried", "retries", "retries: 1"),
      ],
    },
    invalid("jest.retryTimes as a global", "jest.retryTimes(3);", "retried", "jest.retryTimes"),
    invalid(
      "jest.retryTimes from @jest/globals",
      'import { jest } from "@jest/globals"; jest.retryTimes(2, { logErrorsBeforeRetry: true });',
      "retried",
      "jest.retryTimes",
    ),
    invalid(
      "Mocha's this.retries in a test",
      'it("a", function () { this.retries(2); });',
      "retried",
      "this.retries",
    ),
    invalid(
      "Mocha's this.retries in a suite",
      'describe("a", function () { this.retries(4); });',
      "retried",
      "this.retries",
    ),
    invalid(
      "Playwright's waitForTimeout",
      'test("a", async ({ page }) => { await page.waitForTimeout(500); });',
      "slept",
      "page.waitForTimeout",
    ),
    invalid(
      "Puppeteer's waitForTimeout through optional chaining",
      "await browserPage?.waitForTimeout(100);",
      "slept",
      "browserPage?.waitForTimeout",
    ),
    invalid("cy.wait with a duration", "cy.wait(1000);", "slept", "cy.wait"),
    invalid(
      "a TypeScript test file: skip, typed body",
      'import { test } from "vitest"; test.skip("a", (): void => {});',
      "skipped",
      "test.skip",
      { languageOptions: typescript },
    ),
    invalid(
      "a TypeScript test file: retry options with satisfies",
      'import { it, type TestOptions } from "vitest"; it("a", { retry: 3 } satisfies TestOptions, () => {});',
      "retried",
      "retry",
      { snippet: "retry:", languageOptions: typescript },
    ),
    invalid(
      "a TypeScript test file: waitForTimeout on a cast",
      "await (page as Page).waitForTimeout(100);",
      "slept",
      "(page as Page).waitForTimeout",
      { languageOptions: typescript },
    ),
    invalid(
      "a TypeScript test file: skip through a cast",
      'import { it } from "vitest"; (it as Runner).skip("a", () => {});',
      "skipped",
      "(it as Runner).skip",
      { languageOptions: typescript },
    ),
    invalid(
      "a TypeScript test file: skip through a non-null assertion",
      'import { it } from "vitest"; it!.skip("a", () => {});',
      "skipped",
      "it!.skip",
      { languageOptions: typescript },
    ),
    invalid(
      "Playwright's test.describe.skip with a computed title has no conditional form",
      'import { test } from "@playwright/test"; for (const c of cases) test.describe.skip(c.name, () => {});',
      "skipped",
      "test.describe.skip",
    ),
    invalid(
      "Playwright's test.step.skip with a computed title",
      'import { test } from "@playwright/test"; test("a", async () => { await test.step.skip(title, async () => {}); });',
      "skipped",
      "test.step.skip",
    ),
    invalid(
      "Playwright's test.skip with a computed title and a test body",
      'import { test } from "@playwright/test"; test.skip(c.name, async ({ page }) => {});',
      "skipped",
      "test.skip",
    ),
    invalid(
      "Playwright's test.skip with a computed title, details and a test body",
      'import { test } from "@playwright/test"; test.skip(c.name, { tag: "@slow" }, async () => {});',
      "skipped",
      "test.skip",
    ),
    invalid(
      "skipIf(true) through a cast",
      'import { it } from "vitest"; (it.skipIf as SkipIf)(true)("a", () => {});',
      "skipped",
      "(it.skipIf as SkipIf)(true)",
      { languageOptions: typescript },
    ),
    {
      name: "a chain over two lines is shown on one",
      code: 'describe\n  .skip("a", () => {});',
      errors: [{ messageId: "skipped", data: { call: "describe.skip" }, line: 1, column: 1 }],
    },
  ],
});
