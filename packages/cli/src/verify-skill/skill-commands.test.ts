import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createProgram } from "../index.ts";
import { initScratchGit, runCli } from "../testing/index.ts";
import { VERIFIERS } from "./verifiers.ts";

const commands = new Set(
  createProgram().commands.flatMap((group) =>
    group.commands.map((command) => `aletha ${group.name()} ${command.name()}`),
  ),
);

/** Include alternatives like `aletha verify doctor|drive` and commands inside evidence runs. */
function unknownCommands(text: string): string[] {
  const missing: string[] = [];
  for (const [span] of text.matchAll(/`aletha\s+[^`]+`/g)) {
    // The generator quotes the process runner's diagnostic, not a command (start.ts).
    if (span === "`aletha cannot stop it`") continue;
    for (const [, group = "", names = ""] of span.matchAll(/\baletha\s+([\w-]+)\s+(\w[\w|-]*)/g)) {
      for (const name of names.split("|")) {
        const command = `aletha ${group} ${name}`;
        if (!commands.has(command)) missing.push(command);
      }
    }
  }
  return missing;
}

/** The pointer is rendered at user level, not stored in the template tree. */
function installedPointer(): string {
  const home = mkdtempSync(join(tmpdir(), "aletha-skill-commands-"));
  try {
    const cwd = join(home, "app");
    mkdirSync(cwd);
    copyFileSync(
      join(import.meta.dirname, "../../../../fixtures/reference/vite-react/package.json"),
      join(cwd, "package.json"),
    );
    const env = {
      PATH: process.env.PATH,
      HOME: home,
      ALETHA_HOME: join(home, "local"),
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      GIT_CONFIG_NOSYSTEM: "1",
    };
    initScratchGit({ cwd, env, branch: "main", quiet: true });
    const init = runCli(["init", "--local", "--harness", "claude"], { cwd, env });
    expect(init.status, init.output).toBe(0);
    return readFileSync(join(env.CLAUDE_CONFIG_DIR, "skills/aletha-local/SKILL.md"), "utf8");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

it("each template skill names real commands, including references and the user-level pointer", () => {
  const templates = join(import.meta.dirname, "template");
  for (const entry of readdirSync(templates, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(md|txt)$/.test(entry.name)) continue;
    const file = join(entry.parentPath, entry.name);
    expect(unknownCommands(readFileSync(file, "utf8")), file).toEqual([]);
  }
  for (const { id, reference } of VERIFIERS) {
    expect(unknownCommands(reference), id).toEqual([]);
  }
  expect(unknownCommands(installedPointer()), "aletha-local").toEqual([]);
});

it("names real commands only: reports invented groups, subcommands and nested alternatives", () => {
  const text = "`aletha task show 1` or `aletha imaginary show` and `aletha task made-up --flag`";
  expect(unknownCommands(text)).toEqual(["aletha imaginary show", "aletha task made-up"]);
  const nested = '`aletha evidence run P1 "drive" -- aletha verify doctor|invented`';
  expect(unknownCommands(nested)).toEqual(["aletha verify invented"]);
});
