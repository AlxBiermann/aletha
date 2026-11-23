import { describe, expect, it } from "vitest";
import { CHECKS, parseArgs, selectChecks } from "../gate/run.mjs";
import {
  STATIC_GATE,
  TEST_CHECK,
  gateSelection,
  proofRefusal,
  simpleCommands,
  storedRunRefusals,
} from "./proof-command.mjs";

const WITH_COPY = "node .agents/skills/verify-trellis/scripts/with-copy.mjs";
const BY_PATH = "pnpm exec vitest run --config vitest.config.ts <path>";

// [command, expected exit, the replacement the refusal names]
const REFUSED = [
  ["pnpm gate", 0, STATIC_GATE],
  ["pnpm run gate", 0, STATIC_GATE],
  ["node tools/gate/run.mjs", 0, STATIC_GATE],
  ["node ./tools/gate/run.mjs --durations", 0, STATIC_GATE],
  ["pnpm gate --only lint,test", 0, "pnpm gate --only lint"],
  ["pnpm gate --only=test", 0, BY_PATH],
  ["pnpm gate --only test", 0, BY_PATH],
  ["pnpm gate --phase exec", 0, BY_PATH],
  ["pnpm gate --phase=exec --only lint,test", 0, BY_PATH],
  ["pnpm gate --phase static --phase exec", 0, BY_PATH],
  ["pnpm gate --only lint --only lint,test", 0, "pnpm gate --only lint"],
  ["pnpm promote --check && pnpm gate", 0, STATIC_GATE],
  ["pnpm gate --phase static; pnpm gate", 0, STATIC_GATE],
  ["true || pnpm gate", 0, STATIC_GATE],
  ["pnpm gate 2>&1 | tail -n 3", 0, STATIC_GATE],
  ["(cd . && pnpm gate)", 0, STATIC_GATE],
  ["pnpm gate --phase static\npnpm gate --only format,test", 0, "pnpm gate --only format"],
  ["CI=1 pnpm gate -- --only lint,test", 0, "pnpm gate --only lint"],
  ["TRELLIS_TEST_WORKERS=2 env NO_COLOR=1 pnpm gate", 0, STATIC_GATE],
  [`"pnpm" 'gate'`, 0, STATIC_GATE],
  [`pnpm gate --only "lint, test"`, 0, "pnpm gate --only lint"],
  ["pnpm gate --root .\\\n && pnpm gate", 0, STATIC_GATE],
  ["if pnpm gate; then echo ok; fi", 0, STATIC_GATE],
  ["pnpm exec vitest run --config vitest.config.ts", 0, BY_PATH],
  [`pnpm exec vitest run -t "suite once"`, 0, BY_PATH],
  ["pnpm exec vitest run --config=vitest.config.ts --reporter verbose", 0, BY_PATH],
  ["pnpm vitest run", 0, BY_PATH],
  ["npx vitest", 0, BY_PATH],
  ["node_modules/.bin/vitest run", 0, BY_PATH],
  // Redirections are no file filter and no gate argument.
  ["pnpm exec vitest run --config vitest.config.ts 2>&1", 0, BY_PATH],
  [
    `out=$(NO_COLOR=1 pnpm exec vitest run --config vitest.config.ts 2>&1); echo "$out"`,
    0,
    BY_PATH,
  ],
  ["pnpm exec vitest run --config vitest.config.ts > out.txt", 0, BY_PATH],
  ["pnpm exec vitest run --config vitest.config.ts </dev/null", 0, BY_PATH],
  ["pnpm gate --only lint,test>gate.log", 0, "pnpm gate --only lint"],
  ["pnpm gate &>/dev/null", 0, STATIC_GATE],
  // Launcher options and wrappers before the command name.
  ["pnpm -s gate", 0, STATIC_GATE],
  ["pnpm --silent run gate", 0, STATIC_GATE],
  ["node --no-warnings tools/gate/run.mjs", 0, STATIC_GATE],
  ["timeout 900 pnpm gate", 0, STATIC_GATE],
  ["timeout -s KILL 900 pnpm gate", 0, STATIC_GATE],
  ["nice -n 5 pnpm gate", 0, STATIC_GATE],
  ["env -i PATH=/usr/bin pnpm gate", 0, STATIC_GATE],
  ["time -p pnpm gate", 0, STATIC_GATE],
  ["exec pnpm gate", 0, STATIC_GATE],
  ["pnpm --silent exec vitest run --config vitest.config.ts", 0, BY_PATH],
  ["pnpm -s vitest run", 0, BY_PATH],
  ["npx --yes vitest run", 0, BY_PATH],
];

// [command, expected exit]
const ACCEPTED = [
  ["pnpm gate --phase static", 0],
  ["pnpm gate --phase=static", 0],
  ["pnpm gate --only format,lint", 0],
  ["pnpm gate --only skills", 0],
  ["pnpm gate --only lint,test --phase static", 0],
  ["pnpm gate --root /tmp/copy", 0],
  ["node tools/gate/run.mjs --phase static --root=pr", 0],
  [`${WITH_COPY} --git -- 'pnpm gate'`, 0],
  [`${WITH_COPY} -- pnpm gate --only test`, 0],
  [`${WITH_COPY} --git -- "pnpm gate; test -f x"`, 0],
  ["pnpm gate --only test", 1],
  ["TRELLIS_TEST_WORKERS=0 pnpm gate --only test", 1],
  ["pnpm gate", 2],
  ["echo 'pnpm gate'", 0],
  ["grep -n 'pnpm gate' AGENTS.md", 0],
  ["echo pnpm gate # pnpm gate", 0],
  ["bash -c 'pnpm gate'", 0],
  ["pnpm promote --check", 0],
  ["pnpm test", 0],
  ["pnpm exec vitest run --config vitest.config.ts tools/lib/glob.test.mjs", 0],
  [`pnpm exec vitest run --config vitest.config.ts tools -t "suite once"`, 0],
  ["pnpm exec vitest run tools/lib/glob.test.mjs --reporter verbose", 0],
  ["pnpm exec vitest run --dir packages/core", 0],
  ["pnpm exec vitest list", 0],
  ["pnpm exec vitest run --config vitest.config.ts", 1],
  ["node packages/cli/src/bin.ts gate protected-paths --files-from x", 0],
  ["pnpm gate --phase static 2>&1 | tail -n 3", 0],
  ["pnpm gate --phase static >gate.log", 0],
  ["pnpm exec vitest run --config vitest.config.ts tools/lib/glob.test.mjs 2>&1", 0],
  ["pnpm -C fixtures/reference/vite-react gate", 0],
  ["pnpm --filter @trellis/cli gate", 0],
  ["command -v vitest", 0],
  ["pnpm --filter @trellis/cli exec vitest run", 0],
];

describe("proofRefusal: the rule's cases", () => {
  it.each(REFUSED)("refuses %j (expect exit %i) and names %s", (command, exit, replacement) => {
    const refusal = proofRefusal(command, exit);
    expect(refusal).toContain(replacement);
    expect(refusal).toContain("the exec gate already runs it once");
    expect(refusal).toContain("no criteria change");
  });

  it.each(ACCEPTED)("accepts %j (expect exit %i)", (command, exit) => {
    expect(proofRefusal(command, exit)).toBeNull();
  });

  it("names the offending simple command, not the whole compound one", () => {
    const refusal = proofRefusal("pnpm promote --check && CI=1 pnpm gate");
    expect(refusal.split("\n")[0]).toMatch(/^`pnpm gate` runs the test suite on this checkout/);
  });

  it("names the whole-gate replacement and the proof by path for a whole gate", () => {
    expect(proofRefusal("pnpm gate")).toBe(
      [
        "`pnpm gate` runs the test suite on this checkout, and the exec gate already runs it once (`gate-exec` in CI, the pre-push hook in `ship`): no proof runs it again.",
        "capture instead: `pnpm gate --phase static` (every static check)",
        `  or specific tests by path: \`pnpm exec vitest run --config vitest.config.ts <path> -t "<name>"\` with \`--expect-output 'Tests +[1-9][0-9]* passed'\``,
        'A frozen criterion that names `pnpm gate` is captured with the replacement: no criteria change (`coverage` compares proof ids and the frozen criteria text, not commands); say so in summary.md under "Risks and deviations".',
      ].join("\n"),
    );
  });

  it("quotes a word of the named command that needs it", () => {
    const refusal = proofRefusal(`pnpm exec vitest run -t "suite once"`);
    expect(refusal.split("\n")[0]).toMatch(/^`pnpm exec vitest run -t 'suite once'` runs/);
  });
});

describe("storedRunRefusals: the rule on a stored bundle", () => {
  const FILE = ".trellis/evidence/7/evidence.json";
  const runs = (cases) =>
    cases.map(([command, expectExit], i) => ({ id: `P${i + 1}`, command, expectExit }));

  it("refuses exactly the runs proofRefusal refuses, one line per run naming it", () => {
    const cases = [...REFUSED.map(([command, exit]) => [command, exit]), ...ACCEPTED];
    const lines = storedRunRefusals(FILE, runs(cases));
    const refusedIds = runs(cases)
      .filter((r) => proofRefusal(r.command, r.expectExit) !== null)
      .map((r) => r.id);
    expect(refusedIds).toHaveLength(REFUSED.length);
    expect(lines.map((line) => line.split(": ")[1])).toEqual(refusedIds);
    for (const line of lines) {
      expect(line).toMatch(
        /^\.trellis\/evidence\/7\/evidence\.json: P\d+: runs the test suite on this tree \(`/,
      );
      expect(line).not.toContain("\n");
    }
  });

  it("names the same replacement as the capture refusal", () => {
    const [line] = storedRunRefusals(FILE, runs([["pnpm gate --only lint,test", 0]]));
    expect(proofRefusal("pnpm gate --only lint,test")).toContain(
      "capture instead: `pnpm gate --only lint` (the same list without test)",
    );
    expect(line).toContain(
      're-capture it with node tools/evidence.mjs run P1 "<claim>" -- <command>, the command: `pnpm gate --only lint` (the same list without test) or specific tests by path',
    );
  });
});

describe("simpleCommands", () => {
  it("splits at unquoted operators and resolves quotes and escapes", () => {
    expect(simpleCommands(`a "b c" 'd;e' f\\ g && h | i; (j) 2>&1 &>x # k\nl`)).toEqual([
      ["a", "b c", "d;e", "f g"],
      ["h"],
      ["i"],
      ["j"],
      ["l"],
    ]);
  });

  it("drops redirections with their target, glued or not, and keeps the word before them", () => {
    expect(simpleCommands(`a b>c 2> "d e" x <f >>g 3>&- h &>i`)).toEqual([["a", "b", "x", "h"]]);
  });

  it("keeps an empty quoted word and a double-quoted escape", () => {
    expect(simpleCommands(`x '' "a\\"b"`)).toEqual([["x", "", 'a"b']]);
  });
});

describe("the rule matches the gate it guards", () => {
  it("test is the only check of the exec phase", () => {
    const exec = CHECKS.filter((c) => c.phase === TEST_CHECK.phase).map((c) => c.id);
    expect(exec).toEqual([TEST_CHECK.id]);
  });

  const ARGVS = [
    [],
    ["--only", "lint,test"],
    ["--only=format", "--only", "test"],
    ["--only", "lint"],
    ["--phase", "static"],
    ["--phase=exec"],
    ["--only", "lint,test", "--phase", "static"],
    ["--phase", "exec", "--only", "test", "--", "--durations"],
  ];

  it.each(ARGVS.map((argv) => [argv.join(" ") || "(none)", argv]))(
    "selects test exactly when the gate would: %s",
    (_, args) => {
      const selected = selectChecks(parseArgs(args)).checks ?? [];
      const { only, phase } = gateSelection(args);
      const rule =
        (phase === null || phase === TEST_CHECK.phase) &&
        (only === null || only.includes(TEST_CHECK.id));
      expect(rule).toBe(selected.some((c) => c.id === TEST_CHECK.id));
    },
  );
});
