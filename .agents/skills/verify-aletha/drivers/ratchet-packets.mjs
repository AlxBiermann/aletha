// Driver of features/ratchet-packets.md: `aletha ratchet packets`. Contract: ../SKILL.md.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  DriveFailure,
  OWNER_MARKER,
  aletha,
  commitAt,
  expectExact,
  expectRun,
  initRepo,
  makeTempDir,
} from "../scripts/drive.mjs";

// The driver builds its history in an empty temp repo; it reads nothing under `fixtures/`.
export const fixtures = [];

const BASELINE = ".aletha/baseline.json";
const COUNTS = {
  "lib/hot.go": { "ast-grep/go/no-comments": 2 },
  "src/big.ts": { complexity: 12 },
  "src/a.ts": { complexity: 1, "max-lines": 1 },
  "src/b.ts": { complexity: 2 },
};
const GATE = {
  schema: 1,
  checks: [
    {
      id: "ratchet",
      run: "x",
      phase: "static",
      fix: "lower the baseline with `lint && npx aletha ratchet update --eslint-json r.json`",
    },
  ],
};

function write(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

const baseline = (counts) => `${JSON.stringify({ schema: 1, counts }, null, 2)}\n`;

/** A repository whose last commit changed `lib/hot.go`, with a test of `src/a.ts`. */
function repository() {
  const dir = makeTempDir();
  initRepo(dir, [OWNER_MARKER]);
  mkdirSync(join(dir, "lib"));
  write(dir, {
    [BASELINE]: baseline(COUNTS),
    ".aletha/gate.json": JSON.stringify(GATE),
    ".aletha/policy.json": JSON.stringify({
      schema: 1,
      tracker: { adapter: "local" },
      branchPrefix: "agent/",
      wip: { maxInProgress: 1 },
      protectedPaths: [".aletha/**"],
      autoMerge: { enabled: false, mode: "native", method: "squash" },
    }),
    "src/a.test.ts": "",
  });
  const now = new Date().toISOString();
  commitAt(dir, "base", now, { "README.md": "base\n" });
  commitAt(dir, "hot", now, { "lib/hot.go": "package lib\n" });
  return dir;
}

/** The packets of `dir` as JSON. */
function packetsOf(dir) {
  const { code, out } = aletha(["ratchet", "packets", "--format", "json"], dir);
  if (code !== 0) throw new DriveFailure(`ratchet packets --format json: exit ${code}\n${out}`);
  return JSON.parse(out).packets;
}

/** Every file in one packet, the hot one first, the one over the limit alone; ids stay. */
function drivePackets(dir) {
  const before = packetsOf(dir);
  const files = before.map((packet) => packet.files);
  const expected = [["lib/hot.go"], ["src/big.ts"], ["src/a.ts", "src/b.ts"]];
  console.log(`## the packets: ${JSON.stringify(files)}`);
  if (JSON.stringify(files) !== JSON.stringify(expected)) {
    throw new DriveFailure(`expected the packets ${JSON.stringify(expected)}`);
  }
  expectRun({
    label: "text: a heading per packet, its files, rules, a known fix and the tests by name",
    args: ["ratchet", "packets"],
    cwd: dir,
    exit: 0,
    includes: [
      `${before[0].id}: 2 violations in 1 file, `,
      "  ast-grep/go/no-comments: 2. Fix: ",
      `${before[2].id}: 4 violations in 2 files, `,
      "  complexity: 3\n  max-lines: 1\n  tests: src/a.test.ts\n",
      "ratchet packets: 3 packet(s), 18 violation(s)\n",
    ],
  });
  write(dir, {
    [BASELINE]: baseline(
      Object.fromEntries(Object.entries(COUNTS).filter(([f]) => f !== "src/b.ts")),
    ),
  });
  const after = packetsOf(dir);
  const ids = (packets) => packets.map(({ id }) => id);
  console.log(`## src/b.ts is fixed: ${ids(before).join(" ")} → ${ids(after).join(" ")}`);
  if (
    ids(after)[0] !== ids(before)[0] ||
    ids(after)[1] !== ids(before)[1] ||
    ids(after)[2] === ids(before)[2]
  ) {
    throw new DriveFailure("expected only the packet of the fixed file to change its id");
  }
  write(dir, { [BASELINE]: baseline(COUNTS) });
  console.log("ok\n");
}

/** Each task file is taken by the real `aletha task new`; the baseline keeps its bytes. */
function driveTasks(dir) {
  expectRun({
    label: "tasks: one file per packet",
    args: ["ratchet", "packets", "--format", "tasks", "--out", "packets"],
    cwd: dir,
    exit: 0,
    includes: packetsOf(dir).map(({ id }) => `packets/${id}.md\n`),
  });
  const names = readdirSync(join(dir, "packets"));
  console.log(readFileSync(join(dir, "packets", names[0]), "utf8"));
  for (const name of names) {
    expectRun({
      label: `aletha task new accepts ${name} as Ready`,
      args: ["task", "new", `packets/${name}`, "--status", "Ready"],
      cwd: dir,
      exit: 0,
    });
  }
  if (readFileSync(join(dir, BASELINE), "utf8") !== baseline(COUNTS)) {
    throw new DriveFailure("ratchet packets changed the baseline");
  }
}

function driveRefusals() {
  const dir = makeTempDir();
  expectRun({
    label: "without a baseline it says how to get one",
    args: ["ratchet", "packets"],
    cwd: dir,
    exit: 1,
    includes: ["ratchet packets: cannot read .aletha/baseline.json", "fix: "],
  });
  write(dir, { [BASELINE]: baseline({}) });
  expectExact({
    label: "an empty baseline says so",
    args: ["ratchet", "packets"],
    cwd: dir,
    exit: 0,
    out: "ratchet packets: .aletha/baseline.json is empty: nothing is left to fix\n",
  });
  expectRun({
    label: "--format tasks needs a folder",
    args: ["ratchet", "packets", "--format", "tasks"],
    cwd: dir,
    exit: 1,
    includes: ["--format tasks and --out <dir> go together"],
  });
}

export default function drive() {
  const dir = repository();
  drivePackets(dir);
  driveTasks(dir);
  driveRefusals();
}
