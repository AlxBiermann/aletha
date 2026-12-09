import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  HARNESS_FILES,
  claudeHookScripts,
  codeStrings,
  hookErrors,
  nodeScript,
  ompHookScripts,
} from "./agents-md-hooks.mjs";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const repoFile = (path) => readFileSync(join(ROOT, path), "utf8");

function settings(hooks, extra = {}) {
  return JSON.stringify({ hooks, ...extra });
}

const stopEntry = { type: "command", command: 'node "$CLAUDE_PROJECT_DIR/tools/hooks/stop.mjs"' };

describe("nodeScript", () => {
  it("returns the script node runs, without the project directory", () => {
    expect(nodeScript('node "$CLAUDE_PROJECT_DIR/tools/hooks/stop.mjs" --harness claude')).toBe(
      "tools/hooks/stop.mjs",
    );
    expect(nodeScript("node ${CLAUDE_PROJECT_DIR}/tools/hooks/stop.mjs")).toBe(
      "tools/hooks/stop.mjs",
    );
    expect(nodeScript("/usr/bin/node ./tools/hooks/a.mjs --flag")).toBe("tools/hooks/a.mjs");
    expect(nodeScript("node 'tools/hooks/a b.mjs'")).toBe("tools/hooks/a b.mjs");
    expect(nodeScript('node "tools/hooks/a.mjs" "x > y" \'$(z)\'')).toBe("tools/hooks/a.mjs");
  });

  it("returns null for another program, a script in a later command, or no script", () => {
    expect(nodeScript("bash tools/hooks/stop.mjs")).toBeNull();
    expect(nodeScript("true && node tools/hooks/stop.mjs")).toBeNull();
    expect(nodeScript("nodejs tools/hooks/stop.mjs")).toBeNull();
    expect(nodeScript("node --version")).toBeNull();
    expect(nodeScript("")).toBeNull();
  });

  it("returns null when an option precedes the script", () => {
    expect(nodeScript("node --check tools/hooks/stop.mjs")).toBeNull();
    expect(nodeScript("node -r tools/hooks/x.mjs app.mjs")).toBeNull();
    expect(nodeScript("node --no-warnings tools/hooks/stop.mjs")).toBeNull();
  });

  it("returns null when the command redirects, pipes, chains or substitutes", () => {
    for (const tail of [
      "> /dev/null",
      "2>&1",
      "| cat",
      "; true",
      "&",
      "\ntrue",
      "$(true)",
      "`x`",
      "${UNSET_VAR:?}",
      '"it\'s" $(kill $PPID) "\'"',
      "\\' $(true) \\'",
      '"unclosed',
      "'unclosed",
    ]) {
      expect(nodeScript(`node tools/hooks/stop.mjs ${tail}`)).toBeNull();
    }
    expect(nodeScript('node tools/hooks/stop.mjs "$(true)"')).toBeNull();
    expect(nodeScript("node tools/hooks/stop.mjs;")).toBeNull();
  });
});

describe("claudeHookScripts", () => {
  it("reads the scripts of this repo's settings", () => {
    expect(claudeHookScripts(repoFile(".claude/settings.json"))).toEqual({
      scripts: [
        "tools/hooks/start.mjs",
        "tools/hooks/stop.mjs",
        "tools/hooks/command-guard.mjs",
        "tools/hooks/edit.mjs",
      ],
      error: null,
    });
  });

  it("counts only command entries under hooks.<Event>[].hooks", () => {
    const text = settings(
      {
        Stop: [{ hooks: [{ type: "prompt", command: "node tools/hooks/a.mjs" }] }],
        PreToolUse: [
          { matcher: "Bash", hooks: [stopEntry, { type: "command" }, "node tools/hooks/b.mjs"] },
          { hooks: { type: "command", command: "node tools/hooks/c.mjs" } },
        ],
        Notification: { hooks: [{ type: "command", command: "node tools/hooks/d.mjs" }] },
      },
      { note: "node tools/hooks/e.mjs", env: { X: "node tools/hooks/f.mjs" } },
    );
    expect(claudeHookScripts(text)).toEqual({ scripts: ["tools/hooks/stop.mjs"], error: null });
  });

  it("does not count a script named as an argument of another hook's command", () => {
    const entry = {
      type: "command",
      command: 'node "$CLAUDE_PROJECT_DIR/tools/hooks/command-guard.mjs" tools/hooks/stop.mjs',
    };
    expect(claudeHookScripts(settings({ PreToolUse: [{ hooks: [entry] }] })).scripts).toEqual([
      "tools/hooks/command-guard.mjs",
    ]);
  });

  it("reports text that is no JSON, and finds nothing without hooks", () => {
    expect(claudeHookScripts("{ nope")).toEqual({
      scripts: [],
      error: expect.stringMatching(/^is not valid JSON \(.+\); fix: repair the file$/),
    });
    expect(claudeHookScripts("[]")).toEqual({ scripts: [], error: null });
    expect(claudeHookScripts('{"hooks": null}')).toEqual({ scripts: [], error: null });
  });

  it('reports settings that switch every hook off with "disableAllHooks"', () => {
    const text = settings({ Stop: [{ hooks: [stopEntry] }] }, { disableAllHooks: true });
    expect(claudeHookScripts(text)).toEqual({
      scripts: [],
      error: 'sets "disableAllHooks": true, so no hook runs; fix: remove the key',
    });
    const off = settings({ Stop: [{ hooks: [stopEntry] }] }, { disableAllHooks: false });
    expect(claudeHookScripts(off).scripts).toEqual(["tools/hooks/stop.mjs"]);
  });
});

describe("codeStrings", () => {
  it("returns literal values outside line and block comments", () => {
    const source = [
      'import x from "a.mjs"; // "b.mjs"',
      "/* 'c.mjs'",
      "   still a comment */ const y = 'd\\'s.mjs';",
      "const url = `e/${y}.mjs`; const z = a / b / c;",
      'const s = "f // not a comment"; /* unclosed "g.mjs"',
    ].join("\n");
    expect(codeStrings(source)).toEqual(["a.mjs", "d's.mjs", "e/${y}.mjs", "f // not a comment"]);
  });
});

describe("ompHookScripts", () => {
  it("reads the scripts this repo's omp extension names", () => {
    expect(ompHookScripts(repoFile(".omp/hooks/pre/aletha.ts"))).toEqual([
      "tools/hooks/command-guard.mjs",
      "tools/hooks/stop.mjs",
      "tools/hooks/edit.mjs",
      "tools/hooks/start.mjs",
    ]);
  });

  it("does not count a script named only in a comment or in a longer path", () => {
    const source = [
      "// tools/hooks/stop.mjs",
      '/* spawn("tools/hooks/stop.mjs") */',
      'const other = "tools/hooks/stop.mjs.bak";',
      'const near = "tools/hooks/sub/stop.mjs";',
      'const mine = "../../../tools/hooks/guard.mjs";',
    ].join("\n");
    expect(ompHookScripts(source)).toEqual(["tools/hooks/guard.mjs"]);
  });
});

describe("hookErrors", () => {
  const wired = {
    files: ["stop"],
    contents: {
      ".claude/settings.json": settings({ Stop: [{ hooks: [stopEntry] }] }),
      ".omp/hooks/pre/aletha.ts": 'spawnSync("node", ["../../../tools/hooks/stop.mjs"]);',
    },
  };

  it("lists the harness files this repo ships", () => {
    expect(HARNESS_FILES).toEqual([".claude/settings.json", ".omp/hooks/pre/aletha.ts"]);
  });

  it("accepts a hook that exists and both harnesses register", () => {
    expect(hookErrors("stop", wired)).toEqual([]);
  });

  it("resolves each hook of this repo's AGENTS.md rule table to entries both harnesses wire", () => {
    const contents = Object.fromEntries(HARNESS_FILES.map((path) => [path, repoFile(path)]));
    const files = readdirSync(join(ROOT, "tools/hooks"))
      .filter((name) => name.endsWith(".mjs"))
      .map((name) => name.slice(0, -4));
    const hooks = { files, contents };
    const tokens = [...repoFile("AGENTS.md").matchAll(/`hook:([\w-]+)`/g)].map((m) => m[1]);
    expect([...new Set(tokens)].sort()).toEqual(["command-guard", "edit", "start", "stop"]);
    expect(tokens.flatMap((name) => hookErrors(name, hooks))).toEqual([]);
  });

  it("names the token, the file without an entry, and the fix", () => {
    const hooks = {
      files: [],
      contents: {
        ".claude/settings.json": settings({}, { note: "node tools/hooks/stop.mjs" }),
        ".omp/hooks/pre/aletha.ts": "// tools/hooks/stop.mjs\n",
      },
    };
    expect(hookErrors("stop", hooks)).toEqual([
      "hook:stop: tools/hooks/stop.mjs does not exist; fix: add the script or drop the token",
      'hook:stop: .claude/settings.json has no hook entry whose command runs tools/hooks/stop.mjs; fix: add {"type": "command", "command": "node \\"$CLAUDE_PROJECT_DIR/tools/hooks/stop.mjs\\" …"} with the arguments the script\'s usage names to a "hooks" event\'s "hooks" list, or drop the token',
      'hook:stop: .omp/hooks/pre/aletha.ts names tools/hooks/stop.mjs in no string literal outside comments; fix: import it or spawn "../../../tools/hooks/stop.mjs" from a pi.on(…) handler there, or drop the token',
    ]);
  });

  it("names a missing harness file and settings that are no JSON", () => {
    const hooks = { files: ["stop"], contents: { ".claude/settings.json": "{" } };
    const errors = hookErrors("stop", hooks);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toMatch(
      /^hook:stop: \.claude\/settings\.json is not valid JSON \(.+\); fix: repair the file$/,
    );
    expect(errors[1]).toBe(
      'hook:stop: .omp/hooks/pre/aletha.ts is missing; fix: import it or spawn "../../../tools/hooks/stop.mjs" from a pi.on(…) handler there, or drop the token',
    );
  });

  it('rejects a wired hook while "disableAllHooks" switches every hook off', () => {
    const contents = {
      ...wired.contents,
      ".claude/settings.json": settings(
        { Stop: [{ hooks: [stopEntry] }] },
        { disableAllHooks: true },
      ),
    };
    expect(hookErrors("stop", { ...wired, contents })).toEqual([
      'hook:stop: .claude/settings.json sets "disableAllHooks": true, so no hook runs; fix: remove the key',
    ]);
  });
});
