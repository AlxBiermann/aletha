import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import packageJson from "../../../package.json" with { type: "json" };
import { runInit } from "./run.ts";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the install step of aletha init (#1273)", () => {
  const { version } = packageJson;
  const linters = `eslint, eslint-plugin-aletha@${version}`;
  it.each([
    ["the default command and no dependency", {}, {}, `aletha@${version}, ${linters}`],
    ["a declared dependency", { devDependencies: { aletha: "0.1.0" } }, {}, linters],
    ["another command", {}, { cli: "aletha" }, linters],
  ])("names aletha to install only when needed: %s", (_, manifest, options, packages) => {
    const root = mkdtempSync(join(tmpdir(), "aletha-install-step-"));
    temps.push(root);
    writeFileSync(join(root, "package.json"), JSON.stringify(manifest));
    const result = runInit({ root, repo: "acme/shop", ...options });
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toContain(`\n1. Install ${packages} as dev dependencies`);
  });
});
