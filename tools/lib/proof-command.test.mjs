import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHECKS } from "../gate/run.mjs";
import {
  STATIC_GATE,
  TEST_CHECK,
  proofRefusal,
  simpleCommands,
  storedRunRefusals,
} from "./proof-command.mjs";
import { ROOT } from "./sh.mjs";

const WITH_COPY = "node .agents/skills/verify-aletha/scripts/with-copy.mjs";
const BY_PATH = "pnpm exec vitest run --config vitest.config.ts <path>";

// [command, expected exit, the replacement the refusal names]
const REFUSED = [
  ["pnpm gate", 0, STATIC_GATE],
  ["pnpm run gate", 0, STATIC_GATE],
  ["node tools/gate/checks/test.mjs --root .", 0, BY_PATH],
  ["node ./tools/gate/checks/test.mjs", 0, BY_PATH],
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
  ["ALETHA_TEST_WORKERS=2 env NO_COLOR=1 pnpm gate", 0, STATIC_GATE],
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
  ["node --no-warnings tools/gate/checks/test.mjs --root=./", 0, BY_PATH],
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
  ["node tools/gate/run.mjs", 0],
  ["node tools/gate/run.mjs --phase static --root=pr", 0],
  [`${WITH_COPY} --git -- 'pnpm gate'`, 0],
  [`${WITH_COPY} -- pnpm gate --only test`, 0],
  [`${WITH_COPY} --git -- "pnpm gate; test -f x"`, 0],
  ["pnpm gate --only test", 1],
  ["ALETHA_TEST_WORKERS=0 pnpm gate --only test", 1],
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
  ["pnpm --filter @aletha/cli gate", 0],
  ["command -v vitest", 0],
  ["pnpm --filter @aletha/cli exec vitest run", 0],
];

// Every way into this checkout's gate since #385 (#386): the launcher, the product CLI's
// `gate run` (bundle, sources, bin) and Stage 0's row flag. [command, expected exit, replacement]
const PRODUCT_REFUSED = [
  ["node tools/gate/launch.mjs", 0, STATIC_GATE],
  ["node ./tools/gate/launch.mjs --only lint,test", 0, "pnpm gate --only lint"],
  ["node tools/gate/launch.mjs --phase exec --durations", 0, BY_PATH],
  ["node tools/gate/launch.mjs -- --only test", 0, BY_PATH],
  ["node tools/gate/launch.mjs --changed --base origin/main", 0, STATIC_GATE],
  ["node tools/gate/launch.mjs --fix", 0, STATIC_GATE],
  ["node tools/gate/launch.mjs --budget 600 --only=test,format", 0, "pnpm gate --only format"],
  ["node tools/vendor/aletha.mjs gate run", 0, STATIC_GATE],
  ["node tools/vendor/aletha.mjs gate run --only=test", 0, BY_PATH],
  [
    "node tools/vendor/aletha.mjs gate run --durations --only lint,test",
    0,
    "pnpm gate --only lint",
  ],
  ["node tools/vendor/aletha.mjs gate run --phase static --phase exec", 0, BY_PATH],
  ["node --no-warnings ./tools/vendor/aletha.mjs gate run --changed", 0, STATIC_GATE],
  ["node packages/cli/src/bin.ts gate run --only lint,test", 0, "pnpm gate --only lint"],
  ["aletha gate run", 0, STATIC_GATE],
  ["node_modules/.bin/aletha gate run --phase=exec", 0, BY_PATH],
  ["pnpm exec aletha gate run --budget=900", 0, STATIC_GATE],
  ["pnpm -s exec aletha gate run --only test", 0, BY_PATH],
  ["pnpm aletha gate run", 0, STATIC_GATE],
  ["npx aletha gate run --only lint,test", 0, "pnpm gate --only lint"],
  ["pnpm exec node tools/gate/checks/test.mjs --root .", 0, BY_PATH],
  ["npx node ./tools/gate/checks/test.mjs --root=.", 0, BY_PATH],
  // The test row's script of another checkout still runs this checkout's suite with `--root .`.
  ["node base/tools/gate/checks/test.mjs --root .", 0, BY_PATH],
  ["node /tmp/base/tools/gate/checks/test.mjs --root ./", 0, BY_PATH],
  [`node "$base/tools/gate/checks/test.mjs" --root .`, 0, BY_PATH],
  ["node tools/gate/checks/./test.mjs --root .", 0, BY_PATH],
  // Environment prefixes, wrappers, compound commands and redirections, as for `pnpm gate`.
  ["CI=1 NO_COLOR=1 node tools/gate/launch.mjs --only test,lint", 0, "pnpm gate --only lint"],
  ["ALETHA_GATE_JUDGE=. timeout 900 node tools/vendor/aletha.mjs gate run", 0, STATIC_GATE],
  ["env -u GH_TOKEN aletha gate run --durations", 0, STATIC_GATE],
  ["pnpm promote --check && node tools/vendor/aletha.mjs gate run", 0, STATIC_GATE],
  ["node tools/vendor/aletha.mjs gate run 2>&1 | tail -n 3", 0, STATIC_GATE],
  ["node tools/gate/launch.mjs --only lint,test>gate.log 2>&1", 0, "pnpm gate --only lint"],
  ["node tools/gate/launch.mjs --phase static; aletha gate run", 0, STATIC_GATE],
  // The executable sources, `node <script>` through pnpm or npx, and a tree or config that is
  // this checkout's own (the last `--root` wins).
  ["./packages/cli/src/bin.ts gate run", 0, STATIC_GATE],
  ["packages/cli/src/bin.ts gate run --only test", 0, BY_PATH],
  ["pnpm exec node tools/gate/launch.mjs", 0, STATIC_GATE],
  ["pnpm node tools/vendor/aletha.mjs gate run --phase exec", 0, BY_PATH],
  ["npx node tools/gate/launch.mjs --only lint,test", 0, "pnpm gate --only lint"],
  ["node tools/vendor/aletha.mjs gate run --config .aletha/gate.json", 0, STATIC_GATE],
  ["node tools/gate/launch.mjs --root=.", 0, STATIC_GATE],
  ["pnpm gate --root ./ --config ./.aletha/gate.json", 0, STATIC_GATE],
  ["node tools/gate/launch.mjs --root pr --root .", 0, STATIC_GATE],
];

// [command, expected exit]
const PRODUCT_ACCEPTED = [
  ["node tools/gate/launch.mjs --phase static", 0],
  ["node tools/gate/launch.mjs --only corrections", 0],
  ["node tools/gate/launch.mjs --phase=static --fix", 0],
  ["node tools/gate/launch.mjs --phase static --root pr", 0],
  ["node tools/gate/launch.mjs --only lint,test --phase static --durations", 0],
  ["node tools/vendor/aletha.mjs gate run --phase static --changed", 0],
  ["node tools/vendor/aletha.mjs gate run --only skills,ratchet", 0],
  ["node tools/vendor/aletha.mjs gate run --root /tmp/copy", 0],
  ["node tools/vendor/aletha.mjs gate run --config fixtures/gate/other.json", 0],
  ["node tools/vendor/aletha.mjs gate run --config=fixtures/gate/other.json --only test", 0],
  ["node tools/vendor/aletha.mjs gate protected-paths --files-from x", 0],
  ["node tools/vendor/aletha.mjs --version", 0],
  ["node tools/vendor/aletha.mjs hook", 0],
  ["aletha gate run --phase static", 0],
  ["pnpm --filter @aletha/cli exec aletha gate run", 0],
  // `pnpm dlx` fetches npm's `aletha`, a foreign package: not this checkout's gate.
  ["pnpm dlx aletha gate run", 0],
  ["node tools/gate/launch.mjs --root . --root pr", 0],
  ["node tools/gate/launch.mjs --root=./pr/", 0],
  ["pnpm exec node tools/gate/launch.mjs --phase static", 0],
  ["./packages/cli/src/bin.ts gate run --phase static", 0],
  ["./packages/cli/src/bin.ts policy check", 0],
  ["node base/tools/gate/launch.mjs --phase exec", 0],
  ["node tools/gate/run.mjs --row lint", 0],
  ["node tools/gate/run.mjs --row test --root pr", 0],
  ["node tools/gate/checks/test.mjs --root pr", 0],
  ["node base/tools/gate/checks/test.mjs --root pr", 0],
  ["node /tmp/base/tools/gate/checks/test.mjs --root=/tmp/copy", 0],
  ["node tools/gate/checks/test.mjs.bak --root .", 0],
  ["node tools/gate/checks/typecheck.mjs --root .", 0],
  ["node tools/vendor/aletha.mjs gate run", 1],
  ["node tools/gate/launch.mjs --only test", 1],
  ["echo node tools/gate/launch.mjs", 0],
  ["grep -n 'aletha gate run' docs/architecture/one-command.md", 0],
  [`${WITH_COPY} --git -- 'node tools/vendor/aletha.mjs gate run'`, 0],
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

describe("proofRefusal: the product gate and the launcher", () => {
  it.each(PRODUCT_REFUSED)(
    "refuses %j (expect exit %i) and names %s",
    (command, exit, replacement) => {
      const [, capture] = proofRefusal(command, exit).split("\n");
      expect(capture).toMatch(/^capture instead: (specific tests by path: )?`/);
      expect(capture).toContain(replacement);
      expect(proofRefusal(command, exit)).toContain("the exec gate already runs it once");
    },
  );

  it.each(PRODUCT_ACCEPTED)("accepts %j (expect exit %i)", (command, exit) => {
    expect(proofRefusal(command, exit)).toBeNull();
  });

  it("names the product command it refuses, options and all", () => {
    const refusal = proofRefusal("CI=1 node tools/vendor/aletha.mjs gate run --durations 2>&1");
    expect(refusal.split("\n")[0]).toMatch(
      /^`node tools\/vendor\/aletha\.mjs gate run --durations` runs the test suite on this checkout/,
    );
  });
});

describe("storedRunRefusals: the rule on a stored bundle", () => {
  const FILE = ".aletha/evidence/7/evidence.json";
  const runs = (cases) =>
    cases.map(([command, expectExit], i) => ({ id: `P${i + 1}`, command, expectExit }));

  it("refuses exactly the runs proofRefusal refuses (pnpm and product gate forms), one line per run naming it", () => {
    const cases = [...REFUSED, ...PRODUCT_REFUSED, ...ACCEPTED, ...PRODUCT_ACCEPTED].map(
      ([command, exit]) => [command, exit],
    );
    const lines = storedRunRefusals(FILE, runs(cases));
    const refusedIds = runs(cases)
      .filter((r) => proofRefusal(r.command, r.expectExit) !== null)
      .map((r) => r.id);
    expect(refusedIds).toHaveLength(REFUSED.length + PRODUCT_REFUSED.length);
    expect(lines.map((line) => line.split(": ")[1])).toEqual(refusedIds);
    for (const line of lines) {
      expect(line).toMatch(
        /^\.aletha\/evidence\/7\/evidence\.json: P\d+: runs the test suite on this tree \(`/,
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
  const rows = JSON.parse(readFileSync(join(ROOT, ".aletha", "gate.json"), "utf8")).checks;
  // The product's `checkPhase`: a built-in (`use`) is static, a `run` row its phase, else exec.
  const phaseOf = (row) => ("use" in row ? "static" : (row.phase ?? "exec"));

  it("test is the only exec row of the product gate's config (a run row without phase is exec)", () => {
    const exec = rows.filter((row) => phaseOf(row) === TEST_CHECK.phase).map((row) => row.id);
    expect(exec).toEqual([TEST_CHECK.id]);
  });

  it("refuses the test row's command on this checkout, and on another tree not", () => {
    const { run } = rows.find((row) => row.id === TEST_CHECK.id);
    const on = (root) =>
      run.replace('"$ALETHA_GATE_JUDGE/', '"./').replace('"$ALETHA_GATE_ROOT"', root);
    expect(on(".")).toBe('node "./tools/gate/checks/test.mjs" --root .');
    expect(proofRefusal(on("."))).toContain(BY_PATH);
    expect(proofRefusal(on("pr"))).toBeNull();
  });

  it("Stage 0's runner has no exec check since #393, so none of its forms is refused", () => {
    expect(CHECKS.filter((check) => check.phase === TEST_CHECK.phase)).toEqual([]);
    for (const { id } of CHECKS)
      expect(proofRefusal(`node tools/gate/run.mjs --row ${id}`)).toBeNull();
    expect(proofRefusal("node tools/gate/run.mjs --durations")).toBeNull();
  });
});
