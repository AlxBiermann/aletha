import { describe, expect, it } from "vitest";
import {
  PACKET_LIMITS,
  lintTaskBody,
  packetTask,
  packetText,
  parseTaskFile,
  workPackets,
} from "./index.ts";
import type { PacketInput, WorkPacket } from "./index.ts";

/** A stand-in for sha256: 16 hex digits that spread over near-equal paths (FNV-1a, 64 bit). */
function sha256(text: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const char of `${text}#`) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(char.codePointAt(0) ?? 0)) * 0x100000001b3n);
  }
  return BigInt.asUintN(64, hash * 0x9e3779b97f4a7c15n)
    .toString(16)
    .padStart(16, "0");
}

const counts = (files: Record<string, Record<string, number>>) =>
  new Map(Object.entries(files).map(([file, rules]) => [file, new Map(Object.entries(rules))]));

const packets = (files: Record<string, Record<string, number>>, input: Partial<PacketInput> = {}) =>
  workPackets({
    counts: counts(files),
    limits: PACKET_LIMITS,
    sha256,
    changes: null,
    repoFiles: [],
    fixes: new Map(),
    ...input,
  });

/** 40 files of one folder with 1 to 4 violations, and a second folder that fits one packet. */
const MANY: Record<string, Record<string, number>> = {
  ...Object.fromEntries(
    Array.from({ length: 40 }, (_, i) => [`src/a/f${String(i)}.ts`, { complexity: (i % 4) + 1 }]),
  ),
  "src/b/x.ts": { eqeqeq: 2 },
  "src/b/y.ts": { complexity: 1, eqeqeq: 1 },
};

describe("workPackets", () => {
  it("puts every file in exactly one packet of its folder, within both limits", () => {
    const made = packets(MANY);
    expect(made.flatMap(({ files }) => files).sort()).toEqual(Object.keys(MANY).sort());
    expect(new Set(made.map(({ id }) => id)).size).toBe(made.length);
    for (const { files, violations } of made) {
      expect(files.length).toBeLessThanOrEqual(5);
      expect(violations).toBeLessThanOrEqual(10);
      expect(new Set(files.map((file) => file.slice(0, 6))).size).toBe(1);
    }
    const together = made.find(({ files }) => files.includes("src/b/x.ts"));
    expect(together).toMatchObject({
      files: ["src/b/x.ts", "src/b/y.ts"],
      violations: 4,
      rules: [
        { rule: "eqeqeq", count: 3, fix: null },
        { rule: "complexity", count: 1, fix: null },
      ],
    });
  });

  it("keeps a file over the violation limit alone and whole", () => {
    const made = packets({ "a/big.ts": { complexity: 11 }, "a/small.ts": { complexity: 1 } });
    expect(made.map(({ files, violations }) => [files, violations])).toEqual([
      [["a/big.ts"], 11],
      [["a/small.ts"], 1],
    ]);
  });

  it("gives the same ids for the same baseline, whatever the order of its files", () => {
    const reversed = Object.fromEntries(Object.entries(MANY).reverse());
    expect(packets(reversed)).toEqual(packets(MANY));
  });

  it("changes only the packet of a fixed file, or joins it with one it now fits together with", () => {
    const before = packets(MANY);
    const idsOf = (made: readonly WorkPacket[]) => new Set(made.map(({ id }) => id));
    for (const fixed of Object.keys(MANY)) {
      const after = packets(
        Object.fromEntries(Object.entries(MANY).filter(([file]) => file !== fixed)),
      );
      const own = before.find(({ files }) => files.includes(fixed));
      const gone = before.filter(({ id }) => !idsOf(after).has(id));
      const made = after.filter(({ id }) => !idsOf(before).has(id));
      expect(gone).toContainEqual(own);
      // Whatever is left of the packets that went is one packet: nothing moved between others.
      expect(made.length).toBeLessThanOrEqual(1);
      expect(made.flatMap(({ files }) => files)).toEqual(
        gone
          .flatMap(({ files }) => files)
          .filter((file) => file !== fixed)
          .sort(),
      );
    }
  });

  it("orders by the hotspot's changes first, then by violations", () => {
    const files = { "a/x.ts": { r: 9 }, "b/x.ts": { r: 1 }, "c/x.ts": { r: 3 } };
    const order = (input: Partial<PacketInput>) => packets(files, input).map((p) => p.files[0]);
    expect(order({})).toEqual(["a/x.ts", "c/x.ts", "b/x.ts"]);
    expect(order({ changes: new Map([["b/x.ts", 4]]) })).toEqual(["b/x.ts", "a/x.ts", "c/x.ts"]);
  });

  it("finds a file's tests by name, next to it before those in a test folder", () => {
    const repoFiles = [
      "src/a.test.ts",
      "tests/a.test.ts",
      "src/b.ts",
      "tests/test_b.py",
      "other/b_test.py",
      "app/src/test/java/x/CTest.java",
      "src/latest.ts",
    ];
    const tests = (file: string) => packets({ [file]: { r: 1 } }, { repoFiles })[0]?.tests;
    expect(tests("src/a.tsx")).toEqual(["src/a.test.ts"]);
    expect(tests("lib/b.py")).toEqual(["tests/test_b.py"]);
    expect(tests("app/src/main/java/x/C.java")).toEqual(["app/src/test/java/x/CTest.java"]);
    expect(tests("src/la.ts")).toEqual([]);
  });
});

const CONTEXT = {
  lower: "pnpm exec aletha ratchet update --eslint-json r.json",
  cli: "pnpm exec aletha",
  base: "refs/remotes/origin/main",
};

describe("packetTask", () => {
  const lint = (text: string) => {
    const file = parseTaskFile(text);
    return file === null ? ["no title"] : lintTaskBody(file.body, file.bodyStart);
  };

  it("writes a task the task lint accepts, with the packet's files as its scope", () => {
    const [packet] = packets(
      { "src/a.ts": { complexity: 2 }, "src/b.ts": { complexity: 1 } },
      { repoFiles: ["src/a.test.ts"], fixes: new Map([["complexity", "split the function"]]) },
    );
    if (packet === undefined) throw new Error("no packet");
    const text = packetTask(packet, CONTEXT);
    expect(lint(text)).toEqual([]);
    expect(text).toContain(`# Baseline ${packet.id}: remove 3 violations in src\n`);
    expect(text).toContain("- `complexity`: 3. Fix: split the function\n");
    expect(text).toContain("## Scope\n\n- `src/a.ts`\n- `src/b.ts`\n- `.aletha/baseline.json` ");
    expect(text).toContain("git diff --exit-code refs/remotes/origin/main -- 'src/a.test.ts'");
    expect(text).toContain(CONTEXT.lower);
    expect(packetText(packet)).toBe(
      [
        `${packet.id}: 3 violations in 2 files`,
        "  src/a.ts",
        "  src/b.ts",
        "  complexity: 3. Fix: split the function",
        "  tests: src/a.test.ts",
      ].join("\n"),
    );
  });

  it("asks a packet that holds a test for the same cases, not for an unedited file", () => {
    const task = (files: Record<string, Record<string, number>>, repoFiles: readonly string[]) => {
      const [packet] = packets(files, { repoFiles });
      if (packet === undefined) throw new Error("no packet");
      return packetTask(packet, CONTEXT);
    };
    const own = { "src/a.ts": { complexity: 1 }, "src/a.test.ts": { "max-lines": 1 } };
    const alone = task(own, ["src/a.test.ts"]);
    expect(lint(alone)).toEqual([]);
    expect(alone).toContain("**P1** The cases of `src/a.test.ts` are the same after the change");
    expect(alone).not.toContain("git diff");
    const mixed = task({ ...own, "src/b.ts": { complexity: 1 } }, [
      "src/a.test.ts",
      "src/b.test.ts",
    ]);
    expect(lint(mixed)).toEqual([]);
    expect(mixed).toContain("The cases of `src/a.test.ts` are the same");
    expect(mixed).toContain("-- 'src/b.test.ts'`");
  });

  it("stays a valid task for paths, rules and fixes with characters its grammar uses", () => {
    const hostile = [
      "app/[id]/page.tsx",
      "app/(x) y/{z}!.ts",
      "a/`b`*.ts",
      "a/new\nline.ts",
      "'q'.ts",
    ];
    for (const file of hostile) {
      const fixes = new Map([["r`x`", "one\n## Goal\n```\ntwo"]]);
      const [packet] = packets({ [file]: { "r`x`": 1 } }, { fixes });
      if (packet === undefined) throw new Error("no packet");
      expect([file, lint(packetTask(packet, CONTEXT))]).toEqual([file, []]);
    }
  });
});
