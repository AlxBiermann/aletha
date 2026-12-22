import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Command } from "commander";
import { afterAll, describe, expect, it } from "vitest";
import { createProgram } from "../program.ts";
import { runCli } from "../testing/index.ts";

const TEMPLATE = join(import.meta.dirname, "template/correct");
const SCRATCH = mkdtempSync(join(tmpdir(), "aletha-install-correct-"));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

const FILES = (readdirSync(TEMPLATE, { recursive: true }) as string[]).filter((file) =>
  file.endsWith(".md"),
);
const textOf = (file: string) => readFileSync(join(TEMPLATE, file), "utf8");

/** The command `words` name below `program`, and the words left over: its arguments. */
function commandOf(
  program: Command,
  words: readonly string[],
): { command: Command; rest: string[] } {
  let command = program;
  const rest = [...words];
  for (;;) {
    const next = command.commands.find((child) => child.name() === rest[0]);
    if (next === undefined) return { command, rest };
    command = next;
    rest.shift();
  }
}

describe("the correct skill is self-contained", () => {
  it("the correct skill is self-contained: it passes skills lint and links only files it has", () => {
    const skill = join(SCRATCH, ".agents/skills/correct");
    cpSync(TEMPLATE, skill, { recursive: true });
    const { status, output } = runCli(["skills", "lint"], { cwd: SCRATCH });
    expect(output).toContain("1 skill(s)");
    expect(status, output).toBe(0);
    const named = FILES.flatMap((file) => textOf(file).match(/references\/[a-z-]+\.md/g) ?? []);
    expect([...new Set(named)].sort()).toEqual(FILES.filter((file) => file !== "SKILL.md").sort());
  });

  it("the correct skill is self-contained: it names only commands and options the CLI has", () => {
    const lines = FILES.flatMap((file) => textOf(file).match(/aletha [a-z][^`\n]*/g) ?? []);
    const program = createProgram();
    const used = new Set<string>();
    for (const line of lines.filter((text) => !text.startsWith("aletha below"))) {
      const [own = ""] = line.split(" -- ");
      const { command, rest } = commandOf(program, own.split(" ").slice(1));
      expect(command.commands, line).toEqual([]);
      used.add(command.name());
      const known = command.options.map((option) => option.long);
      for (const word of rest.filter((each) => each.startsWith("--"))) {
        expect(known, line).toContain(word);
      }
    }
    expect([...used]).toEqual(
      expect.arrayContaining(["add", "check", "collect", "fetch", "report", "propose"]),
    );
  });

  it("the correct skill is self-contained: it holds nothing of the repository it comes from", () => {
    for (const file of FILES) {
      expect(textOf(file)).not.toMatch(
        /tools\/|packages\/|docs\/architecture|fixtures\/|ticket\.mjs|AlxBiermann|pnpm|#\d/,
      );
    }
  });
});
