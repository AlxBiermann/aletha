// Exercise the Composer route of the real workflow offline: no PHP, packages or advisory service.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALL,
  DRIVE_STEPS,
  LISTED,
  discover,
  fake,
  label,
  runFixtureStep,
  step,
  stepsFor,
  workflow,
} from "./fixtures-workflow.mjs";

const PHP = "fixtures/reference/php-web";
const VERSION = `${PHP}/.php-version`;
const LOCK = `${PHP}/composer.lock`;
const files = {
  [`${PHP}/composer.json`]: "{}\n",
  [LOCK]: "{}\n",
  [VERSION]: "8.5\n",
  [`${PHP}/src/Kernel.php`]: "<?php\n",
  [`${PHP}/smoke.mjs`]: "",
};
const projects = { ...ALL, ...files };
const incomplete = "php-web needs exactly one complete fixture project";
const linked = "reference fixtures cannot contain symlinks or submodules";

function refused({ code, out, fixtures }, message) {
  expect(code, out).toBe(1);
  expect(out).toContain(message);
  expect(fixtures).toBeNull();
}

describe("Composer discovery", () => {
  it("lists the fixture beside the other stacks from the sparse checkout, without its sources", () => {
    const { code, out, fixtures, repo } = discover(projects);
    expect(code, out).toBe(0);
    expect(fixtures).toEqual([{ fixture: "php-web", tool: "composer" }, ...LISTED]);
    expect(existsSync(join(repo, VERSION))).toBe(true);
    expect(existsSync(join(repo, PHP, "src"))).toBe(false);
  });

  it.each([
    ["a missing composer.json", { [`${PHP}/composer.json`]: null }],
    ["a missing composer.lock", { [LOCK]: null }],
    ["a missing .php-version", { [VERSION]: null }],
    ["a folder for composer.lock", { [LOCK]: null, [`${LOCK}/x`]: "" }],
    ["a package.json beside it", { [`${PHP}/package.json`]: "{}" }],
    [
      "a complete Go project beside it",
      { [`${PHP}/go.mod`]: "go 1.27.5\n", [`${PHP}/go.sum`]: "" },
    ],
  ])("refuses %s", (_, change) => {
    refused(discover({ ...projects, ...change }), incomplete);
  });

  it.each(["latest", "8", "8.x", "8.5 ", "8.5\n8.4", ""])("refuses the PHP version %j", (text) => {
    refused(discover({ ...projects, [VERSION]: text }), ".php-version must hold one PHP version");
  });

  it.each(["vendor/autoload.php", "Vendor/autoload.php"])("refuses a committed %s", (path) => {
    refused(discover({ ...projects, [`${PHP}/${path}`]: "<?php\n" }), "a committed vendor/");
  });

  it.each([
    [{ config: { "vendor-dir": "lib" } }, "must not set config.vendor-dir"],
    [{ config: { "Vendor-Dir": "lib" } }, "must not set config.vendor-dir"],
    [{ config: "x" }, "composer.json is not a JSON object"],
    [[], "composer.json is not a JSON object"],
  ])("refuses the composer.json %j", (manifest, message) => {
    const text = JSON.stringify(manifest);
    refused(discover({ ...projects, [`${PHP}/composer.json`]: text }), message);
  });

  it.each([{ config: { "sort-packages": true } }, { config: [] }])("lists %j", (manifest) => {
    const text = JSON.stringify(manifest);
    const { code, out } = discover({ ...projects, [`${PHP}/composer.json`]: text });
    expect(code, out).toBe(0);
  });

  it("refuses a link in place of the lockfile or of vendor", () => {
    refused(discover({ ...projects, [LOCK]: null }, { [LOCK]: "../python-web/uv.lock" }), linked);
    refused(discover(projects, { [`${PHP}/vendor`]: "../elsewhere" }), linked);
  });
});

const php = { fixture: "php-web", files, variables: ["COMPOSER_HOME", "COMPOSER_CACHE_DIR"] };
const FLAGS = "--no-interaction --no-plugins --no-scripts";
const VALIDATE = `composer validate ${FLAGS} --no-check-publish`;
const INSTALL = "composer install --no-interaction --no-progress --no-scripts --no-plugins";

function smoke({
  version = "8.5.8",
  validate = 0,
  install = 0,
  output = "smoke ok: php-web",
  status = 0,
} = {}) {
  return runFixtureStep(
    php,
    step("fixtures", "Smoke").run,
    ({ bin, record }) => {
      fake(bin, "php", `echo ${version}`);
      fake(bin, "composer", `${record}\n[[ $1 == validate ]] && exit ${validate}\nexit ${install}`);
      fake(bin, "node", `${record}\nprintf '%s\\n' "$OUTPUT"\nexit ${status}`);
    },
    { TOOL: "composer", CI: "1", OUTPUT: output, COMPOSER_HOME: "/other" },
  );
}

function audit(report, status) {
  return runFixtureStep(
    php,
    step("audit", "composer audit").run,
    ({ bin, record }) => {
      fake(bin, "composer", `${record}\nprintf '%s\\n' "$REPORT"\nexit ${status}`);
    },
    { REPORT: typeof report === "string" ? report : JSON.stringify(report) },
  );
}

const commands = ({ calls }) => calls.map(([command]) => command);

/** Every call used the same fresh Composer home and cache under the runner's temp folder. */
function expectIsolation({ calls, root }, prefix) {
  const work = dirname(calls[0][2]);
  expect(work.startsWith(join(root, "runner", prefix))).toBe(true);
  for (const [, , home, cache] of calls) {
    expect([home, cache]).toEqual([join(work, "home"), join(work, "cache")]);
  }
}

describe("Composer jobs", () => {
  it.each([
    [
      "fixtures",
      ["actions/checkout", "shivammathur/setup-php", "actions/setup-node", "Smoke", ...DRIVE_STEPS],
    ],
    ["audit", ["actions/checkout", "shivammathur/setup-php", "composer audit"]],
  ])("routes %s to the pinned PHP without a token", (id, names) => {
    const steps = stepsFor(id, "composer");
    expect(steps.map(label)).toEqual(names);
    expect(steps[1].uses).toBe("shivammathur/setup-php@eb7c497e18156a6bbabfef1d3a82760b9eda3962");
    expect(steps[1].env).toEqual({ "fail-fast": "true" });
    expect(steps[1].with).toEqual({
      "php-version-file": "fixtures/reference/${{ matrix.fixture }}/.php-version",
      coverage: "none",
      "github-token": "",
    });
    expect(workflow.jobs[id]["timeout-minutes"]).toBe("10");
    for (const s of steps) {
      expect(JSON.stringify(s)).not.toMatch(/github\.token|secrets\./);
      expect(s.run ?? "").not.toContain("${{");
    }
  });

  it("checks the lock, installs without scripts or plugins, then runs the smoke", () => {
    const result = smoke();
    expect(result.code, result.out).toBe(0);
    expect(commands(result)).toEqual([VALIDATE, INSTALL, "node smoke.mjs"]);
    expectIsolation(result, "composer.");
    for (const [, cwd] of result.calls) expect(cwd).toBe(join(result.workspace, PHP));
  });

  it.each([
    ["another PHP", { version: "8.50.1" }, 1, "php is not the 8.5", []],
    ["a stale lock", { validate: 2 }, 2, "", [VALIDATE]],
    ["a failed install", { install: 4 }, 4, "", [VALIDATE, INSTALL]],
  ])("stops before the smoke on %s", (_, scenario, status, message, ran) => {
    const result = smoke(scenario);
    expect(result.code, result.out).toBe(status);
    expect(result.out).toContain(message);
    expect(commands(result)).toEqual(ran);
  });

  it.each([
    ["smoke ok: php-web", 9, 9],
    ["smoke ok: php-web\ntrailing", 0, 1],
    ["smoke ok: php-web-2", 0, 1],
  ])("refuses smoke output %j with status %i", (output, status, expected) => {
    const { code, out } = smoke({ output, status });
    expect(code, out).toBe(expected);
  });

  it("audits the lockfile and passes a clean report", () => {
    const result = audit({ advisories: [], abandoned: { "old/lib": null } }, 0);
    expect(result.code, result.out).toBe(0);
    expect(commands(result)).toEqual([
      `composer audit --working-dir ${PHP} --locked --abandoned=report --format=json ${FLAGS}`,
    ]);
    expectIsolation(result, "composer-audit.");
  });

  it.each([
    ["a list", [{ advisoryId: "PKSA-1", title: "Escape" }]],
    ["a map", { 1: { advisoryId: "PKSA-1", title: "Escape" } }],
  ])("reports an advisory given as %s", (_, found) => {
    const { code, out } = audit({ advisories: { "twig/twig": found } }, 1);
    expect(code).toBe(1);
    expect(out).toContain("PKSA-1 twig/twig: Escape");
    expect(out).toContain("composer audit reports 1 advisories");
  });

  it.each([
    ["an unreachable service", "", 100],
    ["no report with exit 0", "", 0],
    ["another shape", { advisories: "none" }, 0],
    ["a clean report with a failing exit", { advisories: [] }, 4],
  ])("fails without claiming a finding on %s", (_, report, status) => {
    const { code, out } = audit(report, status);
    expect(code, out).toBe(1);
    expect(out).toContain(`composer audit exited ${status} without an advisory`);
    expect(out).not.toContain("composer audit reports");
  });
});
