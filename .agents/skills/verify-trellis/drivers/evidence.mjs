// Driver of features/evidence.md: `trellis evidence run|rerun|summary|artifacts|page`. Contract: ../SKILL.md.
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  DriveFailure,
  ENV,
  FIXTURES,
  ROOT,
  commitChange,
  expectExact,
  expectRun,
  git,
  initGitRepo,
  node,
  withFixtures,
} from "../scripts/drive.mjs";

export const fixtures = [
  "evidence/repo/src/app.js",
  "evidence/repo/.trellis/policy.json",
  "evidence/media/demo.mjs",
];

/**
 * Reads a bundle with the Stage 0 modules; runs in a child process with `ENV`, so an inherited
 * GIT_DIR cannot point Stage 0's git calls at this repo. Prints `{ errors, runs, hash }` as JSON.
 */
const STAGE0_READ = `
const [bundleModule, hashModule, dir, issue] = process.argv.slice(1);
const { readBundle } = await import(bundleModule);
const { sourceHash } = await import(hashModule);
const { bundle, errors } = readBundle(dir, Number(issue));
const runs = bundle === null ? null : bundle.runs.map((r) => ({ id: r.id, sourceHash: r.sourceHash, artifacts: r.artifacts }));
process.stdout.write(JSON.stringify({ errors, runs, hash: sourceHash(dir) }));
`;

/**
 * Asserts that the Stage 0 reader (`tools/lib/evidence-bundle.mjs`) accepts the bundle the CLI
 * wrote for `issue` in `dir`, and that every run's `sourceHash` equals Stage 0's `sourceHash`.
 * Returns what Stage 0 read: `{ errors, runs: [{ id, sourceHash, artifacts }], hash }`.
 */
function expectStage0Accepts(dir, issue) {
  console.log(`## Stage 0 reads the bundle the CLI wrote`);
  const modules = ["tools/lib/evidence-bundle.mjs", "tools/lib/source-hash.mjs"].map(
    (path) => pathToFileURL(join(ROOT, path)).href,
  );
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", STAGE0_READ, ...modules, dir, String(issue)],
    { cwd: dir, encoding: "utf8", env: ENV },
  );
  if (result.error) throw result.error;
  let read;
  try {
    read = JSON.parse(result.stdout);
  } catch {
    throw new DriveFailure(`Stage 0 read failed (exit ${result.status}): ${result.stderr.trim()}`);
  }
  if (read.runs === null) {
    throw new DriveFailure(`Stage 0 rejects the bundle: ${read.errors.join("; ") || "missing"}`);
  }
  const differing = read.runs.filter((r) => r.sourceHash !== read.hash).map((r) => r.id);
  if (differing.length > 0) {
    throw new DriveFailure(`sourceHash differs from tools/lib/source-hash.mjs: ${differing}`);
  }
  console.log(`tools/lib/evidence-bundle.mjs: ${read.runs.length} run(s) valid`);
  console.log(`tools/lib/source-hash.mjs: ${read.hash} = sourceHash of every run\nok\n`);
  return read;
}

const POLICY_FILE = ".trellis/policy.json";

/**
 * `branchPrefix` of the policy in `dir`, the prefix of its ticket branches; a non-empty string.
 * `source` names the policy in messages (a temp copy is gone once the drive fails).
 */
function branchPrefixOf(dir, source) {
  let prefix;
  try {
    prefix = JSON.parse(readFileSync(join(dir, POLICY_FILE), "utf8"))?.branchPrefix;
  } catch (error) {
    throw new DriveFailure(`${source}: cannot read the policy (${error.message})`);
  }
  if (typeof prefix !== "string" || prefix === "") {
    throw new DriveFailure(`${source}: branchPrefix must be a non-empty string`);
  }
  return prefix;
}

const evidenceTranscript = (id) => `→ .trellis/evidence/1/${id}.txt`;

/** On a ticket branch of issue 1: captures runs, then checks, summarizes and reads them back. */
function driveEvidenceCapture(repo) {
  expectRun({
    label: "run records a passing run and its transcript",
    args: ["evidence", "run", "P1", "true succeeds", "--", "true"],
    cwd: repo,
    exit: 0,
    includes: [`✔ P1 exit 0 ${evidenceTranscript("P1")}`],
  });
  if (!existsSync(join(repo, ".trellis/evidence/1/P1.txt"))) {
    throw new DriveFailure("run: transcript .trellis/evidence/1/P1.txt was not written");
  }
  expectRun({
    label: "--expect-exit 1 on a failing command records a passing run",
    args: ["evidence", "run", "P2", "false fails", "--expect-exit", "1", "--", "false"],
    cwd: repo,
    exit: 0,
    includes: [`✔ P2 exit 1 ${evidenceTranscript("P2")}`],
  });
  expectRun({
    label: "an output assertion that does not match fails the run",
    args: ["evidence", "run", "P3", "greets", "--expect-output", "^bye$", "--", "echo hello"],
    cwd: repo,
    exit: 1,
    includes: ["✖ P3 output does not match /^bye$/", "hello"],
  });
  expectRun({
    label: "capturing the same id again replaces the run",
    args: ["evidence", "run", "P3", "greets", "--expect-output", "^hello$", "--", "echo hello"],
    cwd: repo,
    exit: 0,
    includes: [`✔ P3 exit 0, output matches /^hello$/ ${evidenceTranscript("P3")}`],
  });
  expectStage0Accepts(repo, 1);
  expectRun({
    label: "rerun --check passes on unchanged sources",
    args: ["evidence", "rerun", "--check"],
    cwd: repo,
    exit: 0,
    includes: ["✔ P1", "✔ P2", "✔ P3"],
  });
  expectRun({
    label: "summary lists every run",
    args: ["evidence", "summary"],
    cwd: repo,
    exit: 0,
    includes: ["| P1 | true succeeds |", "| P2 | false fails |", "| P3 | greets |"],
  });
}

/** After a source change: every run is stale until `rerun` captures it again. */
function driveEvidenceStale(repo) {
  commitChange(repo, ["src/app.js"]);
  expectRun({
    label: "rerun --check after a source change reports every run as stale",
    args: ["evidence", "rerun", "--check"],
    cwd: repo,
    exit: 1,
    includes: ["stale: P1", "stale: P2", "stale: P3", "3 run(s) stale"],
  });
  expectRun({
    label: "rerun captures again on the current sources",
    args: ["evidence", "rerun"],
    cwd: repo,
    exit: 0,
    includes: ["✔ P1", "✔ P2", "✔ P3"],
  });
  expectRun({
    label: "rerun --check passes again",
    args: ["evidence", "rerun", "--check"],
    cwd: repo,
    exit: 0,
  });
  expectStage0Accepts(repo, 1);
}

/**
 * Off a ticket branch of the policy's `prefix` (on `feature`, then on a branch with this repo's
 * `ownPrefix`), and without a `branchPrefix` in the policy: refused, `rerun --check` excepted.
 */
function driveEvidenceRefusals(dir, prefix, ownPrefix) {
  const offBranch = `not on a ticket branch (${prefix}<N>-…)`;
  const run = ["evidence", "run", "P1", "true succeeds", "--", "true"];
  expectRun({
    label: "run off a ticket branch is refused with the policy's branch pattern and the next step",
    args: run,
    cwd: dir,
    exit: 1,
    includes: [`evidence run: ${offBranch}`, "node tools/ticket.mjs start <N>"],
  });
  expectRun({
    label: "rerun --check off a ticket branch has nothing to re-run",
    args: ["evidence", "rerun", "--check"],
    cwd: dir,
    exit: 0,
    includes: [`evidence: ${offBranch}, nothing to re-run`],
  });
  git(["switch", "-q", "-c", `${ownPrefix}1-probe`], dir);
  expectRun({
    label: `run on ${ownPrefix}1-probe is refused: the fixture's policy says ${prefix}`,
    args: run,
    cwd: dir,
    exit: 1,
    includes: [`evidence run: ${offBranch}`],
  });
  const policy = JSON.parse(readFileSync(join(dir, POLICY_FILE), "utf8"));
  delete policy.branchPrefix;
  writeFileSync(join(dir, POLICY_FILE), `${JSON.stringify(policy, null, 2)}\n`);
  expectRun({
    label: "rerun --check is refused when the policy has no branchPrefix",
    args: ["evidence", "rerun", "--check"],
    cwd: dir,
    exit: 1,
    includes: [
      `evidence rerun: the ticket branch prefix (branchPrefix) comes from ${POLICY_FILE}, which cannot be used:\n  branchPrefix: `,
    ],
  });
}

const MEDIA = ".trellis/.cache/drive/demo";
/** What `fixtures/evidence/media/demo.mjs` prints, in its order: the list P1 must register. */
const MEDIA_ARTIFACTS = [
  { kind: "screenshot", path: `${MEDIA}/home.png` },
  { kind: "video", path: `${MEDIA}/walk.webm` },
  { kind: "trace", path: `${MEDIA}/flow.zip` },
];

/** Throws unless run `id` of the bundle of issue 1 in `dir` lists `expected`; `who` wrote it. */
function expectArtifacts(dir, id, expected, who) {
  const bundle = JSON.parse(readFileSync(join(dir, ".trellis/evidence/1/evidence.json"), "utf8"));
  const actual = JSON.stringify(bundle.runs.find((r) => r.id === id)?.artifacts);
  if (actual !== JSON.stringify(expected)) {
    throw new DriveFailure(`${who}: ${id} lists ${actual}, expected ${JSON.stringify(expected)}`);
  }
  console.log(`evidence.json: ${id} lists ${(expected ?? []).length} artifact(s) after ${who}`);
}

/**
 * Makes `repo` a git repo for the media proof: the fixture script at `media/demo.mjs`, an
 * unchanged copy of this repo's `tools/` (Stage 0 works on the repo it sits in) and
 * `.trellis/.cache/` both git-ignored, so neither writer's `sourceHash` sees them, `origin/main`
 * at the base commit for Stage 0's `changeHash`, and branch `<prefix>1-probe` checked out.
 */
function prepareMediaRepo(repo, prefix) {
  cpSync(join(FIXTURES, "evidence/media"), join(repo, "media"), { recursive: true });
  initGitRepo(repo);
  appendFileSync(join(repo, ".git/info/exclude"), "/.trellis/.cache/\n/tools/\n");
  cpSync(join(ROOT, "tools"), join(repo, "tools"), { recursive: true });
  git(["update-ref", "refs/remotes/origin/main", "main"], repo);
  git(["switch", "-q", "-c", `${prefix}1-probe`], repo);
}

/** `node tools/evidence.mjs rerun` in `repo` rewrites P1 (no `changeHash` yet) and keeps its list. */
function expectStage0RerunKeeps(repo) {
  console.log("## Stage 0's rerun rewrites P1 and keeps its artifacts");
  console.log("$ node tools/evidence.mjs rerun   (cwd: temp copy, tools/ copied from this repo)");
  const { code, stdout, stderr } = node(["tools/evidence.mjs", "rerun"], repo);
  process.stdout.write(stdout + stderr);
  console.log(`exit ${code}`);
  if (code !== 0) throw new DriveFailure(`node tools/evidence.mjs rerun: exit ${code}`);
  if (!stdout.includes("P1") || !stdout.includes("transcript rewritten")) {
    throw new DriveFailure(
      "node tools/evidence.mjs rerun did not rewrite P1, which proves nothing",
    );
  }
  expectArtifacts(repo, "P1", MEDIA_ARTIFACTS, "node tools/evidence.mjs rerun");
  console.log("ok\n");
}

/** A proof that prints `screenshot-1.png` is refused and leaves `evidence.json` as it was. */
function expectAutoNumberedRefused(repo) {
  expectRun({
    label: "a second proof prints an auto-numbered screenshot",
    args: [
      "evidence",
      "run",
      "P2",
      "prints screenshot-1.png",
      "--",
      "node media/demo.mjs --auto-numbered",
    ],
    cwd: repo,
    exit: 0,
  });
  const file = join(repo, ".trellis/evidence/1/evidence.json");
  const before = readFileSync(file, "utf8");
  expectRun({
    label: "artifacts refuses the auto-numbered name",
    args: ["evidence", "artifacts", "P2"],
    cwd: repo,
    exit: 1,
    includes: [
      `evidence artifacts: P2 prints screenshot ${MEDIA}/screenshot-1.png, an auto-numbered name`,
    ],
  });
  if (readFileSync(file, "utf8") !== before) {
    throw new DriveFailure("evidence artifacts P2: the refusal changed evidence.json");
  }
  console.log("evidence.json: unchanged by the refusal\n");
}

/** The exact output of `evidence artifacts P1` for the media proof's three files. */
const MEDIA_REPORT = [
  `artifact: P1 screenshot ${MEDIA}/home.png`,
  `artifact: P1 video ${MEDIA}/walk.webm (2 chapters)`,
  `artifact: P1 trace ${MEDIA}/flow.zip`,
  "",
].join("\n");

/**
 * On the bundle Stage 0's `rerun` just wrote (P1 now has its `changeHash`): `artifacts P1`
 * registers again and keeps `changeHash`, the product's `rerun` keeps the list, and a new `run`
 * of P1 drops it.
 */
function expectProductKeepsAndRunDrops(repo) {
  expectExact({
    label: "artifacts registers again on the bundle Stage 0 wrote",
    args: ["evidence", "artifacts", "P1"],
    cwd: repo,
    exit: 0,
    out: MEDIA_REPORT,
  });
  const bundle = JSON.parse(readFileSync(join(repo, ".trellis/evidence/1/evidence.json"), "utf8"));
  if (typeof bundle.runs[0]?.changeHash !== "string") {
    throw new DriveFailure("evidence artifacts dropped the changeHash Stage 0 wrote for P1");
  }
  console.log("evidence.json: P1 keeps the changeHash Stage 0 wrote\n");
  expectRun({
    label: "the product's rerun keeps the list",
    args: ["evidence", "rerun"],
    cwd: repo,
    exit: 0,
    includes: [`✔ P1 exit 0 ${evidenceTranscript("P1")}`],
  });
  expectArtifacts(repo, "P1", MEDIA_ARTIFACTS, "trellis evidence rerun");
  expectRun({
    label: "a new run of P1 drops the list",
    args: ["evidence", "run", "P1", "prints its media", "--", "node media/demo.mjs"],
    cwd: repo,
    exit: 0,
  });
  expectArtifacts(repo, "P1", undefined, "trellis evidence run P1");
  console.log("");
}

/** The media proof's files become P1's `artifacts`, which both writers keep; numbered names fail. */
function driveEvidenceArtifacts(repo, prefix) {
  prepareMediaRepo(repo, prefix);
  expectRun({
    label: "a proof writes three media files and prints their artifact lines",
    args: ["evidence", "run", "P1", "prints its media", "--", "node media/demo.mjs"],
    cwd: repo,
    exit: 0,
    includes: [`✔ P1 exit 0 ${evidenceTranscript("P1")}`],
  });
  expectExact({
    label: "artifacts registers the three files in transcript order",
    args: ["evidence", "artifacts", "P1"],
    cwd: repo,
    exit: 0,
    out: MEDIA_REPORT,
  });
  expectArtifacts(repo, "P1", MEDIA_ARTIFACTS, "trellis evidence artifacts P1");
  const read = expectStage0Accepts(repo, 1);
  if (JSON.stringify(read.runs[0]?.artifacts) !== JSON.stringify(MEDIA_ARTIFACTS)) {
    throw new DriveFailure("tools/lib/evidence-bundle.mjs does not read P1's artifacts as written");
  }
  console.log("tools/lib/evidence-bundle.mjs: reads P1's artifacts as written\n");
  expectStage0RerunKeeps(repo);
  expectProductKeepsAndRunDrops(repo);
  expectAutoNumberedRefused(repo);
}

const PAGE = ".trellis/.cache/evidence/1/evidence-1.html";
const PAGE_CSP = "default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'";

/** Throws unless the page `html` shows P3's fixture media and nothing that runs or fetches. */
function expectPageContent(html) {
  const problems = [];
  const count = (text) => html.split(text).length - 1;
  if (count("<video") !== 1) problems.push(`${count("<video")} <video, expected 1`);
  if (count("<img") !== 1) problems.push(`${count("<img")} <img, expected 1`);
  if (count("download=") !== 1) problems.push(`${count("download=")} download=, expected 1`);
  const first = html.indexOf("open the page");
  if (first === -1 || html.indexOf("submit the form") < first) {
    problems.push("the chapter titles are missing or out of order");
  }
  if (!html.includes(`<meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}">`)) {
    problems.push("no Content-Security-Policy meta tag");
  }
  if (!html.includes("&lt;b&gt;the&lt;/b&gt;") || html.includes("<b>")) {
    problems.push("the claim's <b> is not escaped");
  }
  if (html.includes("<script")) problems.push("a <script");
  // `http-equiv` of the CSP meta tag is an attribute name, not a URL.
  if (/https?:/.test(html)) problems.push("an http: or https: URL");
  const values = [...html.matchAll(/\s(?:src|href)="([^"]*)"/g)].map((m) => m[1]);
  if (values.some((value) => !value.startsWith("data:"))) problems.push("a non-data: src or href");
  if (problems.length > 0) throw new DriveFailure(`${PAGE}: ${problems.join("; ")}`);
  console.log(
    `${PAGE}: 1 <video>, 1 <img>, 1 download link, chapters in order, CSP, claim escaped, no <script>, no http: or https:, ${values.length} src/href all data:\nok\n`,
  );
}

/** Builds the page again and compares it with `cmp` to the first build. */
function expectSameBytes(repo) {
  writeFileSync(join(repo, "first.html"), readFileSync(join(repo, PAGE)));
  expectExact({
    label: "a second build",
    args: ["evidence", "page"],
    cwd: repo,
    exit: 0,
    out: `page: ${PAGE}\n`,
  });
  const result = spawnSync("cmp", ["first.html", PAGE], { cwd: repo, encoding: "utf8" });
  console.log(`$ cmp first.html ${PAGE}\n${result.stdout}${result.stderr}exit ${result.status}`);
  if (result.status !== 0) throw new DriveFailure("the second build is not byte-identical");
  rmSync(join(repo, "first.html"));
  console.log("ok\n");
}

/**
 * On the media repo after the artifacts drive (no run lists artifacts): `page: none`; then a proof
 * P3 whose claim holds `<b>` registers the fixture media, the page shows them, a second build is
 * byte-identical, and with the PNG deleted the build is refused and the earlier page is gone.
 */
function driveEvidencePage(repo) {
  expectExact({
    label: "page without registered artifacts writes nothing",
    args: ["evidence", "page"],
    cwd: repo,
    exit: 0,
    out: "page: none (no run registered artifacts)\n",
  });
  expectRun({
    label: "a proof whose claim holds markup prints the media again",
    args: ["evidence", "run", "P3", "shows <b>the</b> media", "--", "node media/demo.mjs"],
    cwd: repo,
    exit: 0,
  });
  expectRun({
    label: "artifacts registers them for P3",
    args: ["evidence", "artifacts", "P3"],
    cwd: repo,
    exit: 0,
  });
  expectExact({
    label: "page writes the page and prints its path",
    args: ["evidence", "page"],
    cwd: repo,
    exit: 0,
    out: `page: ${PAGE}\n`,
  });
  expectPageContent(readFileSync(join(repo, PAGE), "utf8"));
  expectSameBytes(repo);
  rmSync(join(repo, MEDIA, "home.png"));
  expectRun({
    label: "with the registered PNG deleted, page is refused naming run and path",
    args: ["evidence", "page"],
    cwd: repo,
    exit: 1,
    includes: [`evidence page: P3 screenshot ${MEDIA}/home.png does not exist; re-run the proof`],
  });
  if (existsSync(join(repo, PAGE))) throw new DriveFailure(`${PAGE} was left by the refused build`);
  console.log(`${PAGE}: removed by the refused build\n`);
}

export default function drive() {
  withFixtures(["evidence/repo", "evidence/repo", "evidence/repo"], (repo, offBranch, media) => {
    const prefix = branchPrefixOf(repo, `fixtures/evidence/repo/${POLICY_FILE}`);
    const ownPrefix = branchPrefixOf(ROOT, POLICY_FILE);
    if (prefix === ownPrefix) {
      throw new DriveFailure(
        `fixtures/evidence/repo/.trellis/policy.json: branchPrefix must differ from this repo's ` +
          `(${JSON.stringify(ownPrefix)}), or the drive cannot tell that the CLI reads it`,
      );
    }
    console.log(`## the fixture's branchPrefix is ${prefix}, this repo's ${ownPrefix}\n`);
    initGitRepo(repo);
    git(["switch", "-q", "-c", `${prefix}1-probe`], repo);
    driveEvidenceCapture(repo);
    driveEvidenceStale(repo);
    initGitRepo(offBranch);
    driveEvidenceRefusals(offBranch, prefix, ownPrefix);
    driveEvidenceArtifacts(media, prefix);
    driveEvidencePage(media);
  });
}
