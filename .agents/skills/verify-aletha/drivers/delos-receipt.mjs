import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  DriveFailure,
  ENV,
  ROOT,
  expectExact,
  expectRun,
  git,
  gitAt,
  initGitRepo,
  withFixtures,
} from "../scripts/drive.mjs";

export const fixtures = ["delos-receipt/repo/.aletha/policy.json", "delos-receipt/repo/src/app.js"];

// `aletha receipt check` in a temp repo: `main`, also `refs/remotes/origin/main`, pins the public
// half of an Ed25519 key pair made for this drive; the ticket branch holds a receipt signed with
// its private half over the change key an `aletha evidence run` recorded. No key is stored.

const POLICY_FILE = ".aletha/policy.json";
const ISSUE = 1;
const RECEIPT = `.delos/receipts/${ISSUE}.json`;
const BUNDLE = `.delos/receipts/${ISSUE}.bundle.json`;
const ID = "bel_01KB7R2M9Q4V6X8Z0A2C4E6G8J";
const REPORT = `https://delos.example/bundles/${ID}`;
const RERUN = "fix: run `delos run` or MCP `verify_run` again";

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

/**
 * The canonical form the Delos spec signs and hashes: no spaces, object keys sorted by UTF-16 code
 * units at every depth, arrays in order. Written here from the spec, not imported, so the drive
 * also checks that the product's form is the spec's.
 */
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : 1));
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}

/** Writes `content` to `path` in `repo`, making its folders. */
function write(repo, path, content) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
}

/** Makes an Ed25519 key pair, writes its public half to `.delos/keys/local/<name>.pub` in `repo`. */
function newKey(repo, name) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  write(repo, `.delos/keys/local/${name}.pub`, publicKey.export({ type: "spki", format: "pem" }));
  console.log(`## a fresh Ed25519 key pair; its public half at .delos/keys/local/${name}.pub\n`);
  return privateKey;
}

/** Captures a proof of issue 1 with `aletha evidence run` and returns its recorded `changeHash`. */
function recordedChangeKey(repo) {
  expectRun({
    label: "evidence run records the branch's change key",
    args: ["evidence", "run", "P1", "the branch's change", "--", "true"],
    cwd: repo,
    exit: 0,
    includes: ["✔ P1 exit 0"],
  });
  const record = JSON.parse(readFileSync(join(repo, `.aletha/evidence/${ISSUE}/evidence.json`)));
  const changeHash = record.runs.find((run) => run.id === "P1")?.changeHash;
  if (!/^[0-9a-f]{64}$/.test(changeHash ?? "")) {
    throw new DriveFailure(`evidence.json: P1 has no changeHash, got ${String(changeHash)}`);
  }
  console.log(`evidence.json: P1 changeHash ${changeHash}\n`);
  return changeHash;
}

/** A bundle of a passing container run of issue 1 in `example/app` over `changeHash`, unsigned. */
function unsignedBundle(repo, changeHash) {
  return {
    schema: 1,
    id: ID,
    repo: "example/app",
    commit: gitAt(["rev-parse", "HEAD"], repo, "2026-12-01T21:14:03Z"),
    changeHash,
    issue: ISSUE,
    pr: null,
    featureMap: null,
    run: {
      id: "run_01KB7R1Z3N5P7R9T1V3X5Z7B9D",
      backend: "docker",
      isolation: "container",
      region: "local",
      readyMs: 1830,
    },
    verdict: { reviewer: "approve", proofs: "pass", gate: "green" },
    files: [{ path: "evidence.json", role: "aletha-evidence", sha256: "0".repeat(64), bytes: 2 }],
    createdAt: "2026-12-01T21:14:03Z",
  };
}

/**
 * Signs the bundle over `changeHash` with `privateKey` as `keyId` and writes it and its receipt to
 * `.delos/receipts/`; returns both texts as written.
 */
function writeReceipt(repo, { privateKey, keyId, changeHash }) {
  const unsigned = unsignedBundle(repo, changeHash);
  const alg = "ed25519";
  const signed = canonicalJson({ ...unsigned, signature: { alg, keyId } });
  const value = sign(null, Buffer.from(signed, "utf8"), privateKey).toString("base64");
  const bundle = { ...unsigned, signature: { alg, keyId, value } };
  const receipt = {
    schema: 1,
    bundleId: ID,
    bundleSha256: createHash("sha256").update(canonicalJson(bundle), "utf8").digest("hex"),
    signature: bundle.signature,
    changeHash,
    isolation: bundle.run.isolation,
    reportUrl: REPORT,
  };
  const texts = {
    bundle: `${JSON.stringify(bundle, null, 2)}\n`,
    receipt: `${JSON.stringify(receipt, null, 2)}\n`,
  };
  write(repo, BUNDLE, texts.bundle);
  write(repo, RECEIPT, texts.receipt);
  console.log(`## signed ${BUNDLE} as ${keyId}; ${RECEIPT} names it\n`);
  return texts;
}

/** `receipt check [args]` in `repo` prints exactly `line` and exits `exit`. */
function expectCheck(repo, label, exit, line, args = []) {
  expectExact({
    label,
    args: ["receipt", "check", ...args],
    cwd: repo,
    exit,
    out: `${line}\n`,
  });
}

const GREEN = `receipt ok: ${ID} for #${ISSUE}, locally signed (local:drive), isolation container; unsigned link ${REPORT}`;

/** On the current receipt: green, also at its own isolation; red above it. */
function driveCurrent(repo) {
  expectCheck(repo, "a current receipt is green, naming key and isolation", 0, GREEN);
  expectCheck(repo, "--min-isolation container admits the container run", 0, GREEN, [
    "--min-isolation",
    "container",
  ]);
  expectCheck(
    repo,
    "--min-isolation microvm refuses the container run",
    1,
    `receipt isolation: the run's isolation container is below microvm; ${RERUN}`,
    ["--min-isolation", "microvm"],
  );
}

/** A bundle edited after signing, and a receipt that is a symlink: red, then restored. */
function driveTampered(repo, texts) {
  write(repo, BUNDLE, texts.bundle.replace('"proofs": "pass"', '"proofs": "fail"'));
  console.log(`## ${BUNDLE} edited after signing: proofs pass → fail\n`);
  expectCheck(
    repo,
    "a bundle edited after signing is bundle-hash",
    1,
    `receipt bundle-hash: the bundle's canonical sha256 is not the receipt's bundleSha256; ${RERUN}`,
  );
  write(repo, BUNDLE, texts.bundle);
  rmSync(join(repo, RECEIPT));
  symlinkSync(`${ISSUE}.bundle.json`, join(repo, RECEIPT));
  console.log(`## ${RECEIPT} replaced by a symlink to ${ISSUE}.bundle.json\n`);
  expectCheck(
    repo,
    "a symlinked receipt is never read",
    1,
    `receipt receipt-invalid: ${RECEIPT} is not a regular file; ${RERUN}`,
  );
  rmSync(join(repo, RECEIPT));
  write(repo, RECEIPT, texts.receipt);
  expectCheck(repo, "the restored files are green again", 0, GREEN);
}

/** Without `refs/remotes/origin/main`: base-missing; then an edit after the run: stale. */
function driveBaseAndStale(repo) {
  git(["update-ref", "-d", "refs/remotes/origin/main"], repo);
  console.log("## refs/remotes/origin/main deleted\n");
  expectCheck(
    repo,
    "without the base ref the check is base-missing, never key-missing",
    1,
    "receipt base-missing: refs/remotes/origin/main or its .aletha/policy.json is missing; fix: `git fetch origin main`",
  );
  git(["update-ref", "refs/remotes/origin/main", "main"], repo);
  const app = readFileSync(join(repo, "src/app.js"), "utf8");
  writeFileSync(join(repo, "src/app.js"), `${app}// edited after the run\n`);
  console.log("## src/app.js edited after the run, uncommitted\n");
  expectCheck(
    repo,
    "an edit after the run is stale",
    1,
    `receipt stale: the branch changed since the run: its change key differs; ${RERUN}`,
  );
  writeFileSync(join(repo, "src/app.js"), app);
}

/** A key pair the branch pins for itself signs a receipt over the current change key. */
function driveBranchKey(repo) {
  const privateKey = newKey(repo, "branch");
  git(["add", "-A", ".delos/keys"], repo);
  git(["commit", "-q", "-m", "the branch pins its own key"], repo);
  writeReceipt(repo, { privateKey, keyId: "local:branch", changeHash: recordedChangeKey(repo) });
  expectCheck(
    repo,
    "a key pinned only on the branch is key-missing",
    1,
    "receipt key-missing: refs/remotes/origin/main has no .delos/keys/local/branch.pub; fix: pin the key on main under .delos/keys/<origin>/<name>.pub",
  );
}

function driveRepo(repo) {
  const prefix = branchPrefixOf(repo, `fixtures/delos-receipt/repo/${POLICY_FILE}`);
  const ownPrefix = branchPrefixOf(ROOT, POLICY_FILE);
  if (prefix === ownPrefix) {
    throw new DriveFailure(
      `fixtures/delos-receipt/repo/${POLICY_FILE}: branchPrefix must differ from this repo's ` +
        `(${JSON.stringify(ownPrefix)}), or the drive cannot tell that the CLI reads it`,
    );
  }
  const privateKey = newKey(repo, "drive");
  initGitRepo(repo);
  git(["update-ref", "refs/remotes/origin/main", "main"], repo);
  console.log("## main pins the key and is refs/remotes/origin/main; on branch feature\n");
  expectCheck(
    repo,
    "off a ticket branch the check passes",
    0,
    `receipt ok: branch "feature" is not ${prefix}<N>-…`,
  );
  git(["switch", "-q", "-c", `${prefix}${ISSUE}-probe`], repo);
  writeFileSync(join(repo, "src/app.js"), "export const greet = (name) => `hi ${name}`;\n");
  git(["commit", "-qam", "change"], repo);
  console.log(`## on ${prefix}${ISSUE}-probe, src/app.js changed and committed\n`);
  expectCheck(
    repo,
    "a ticket branch without a receipt is receipt-missing",
    1,
    `receipt receipt-missing: ${RECEIPT} is missing; ${RERUN}`,
  );
  const changeHash = recordedChangeKey(repo);
  const texts = writeReceipt(repo, { privateKey, keyId: "local:drive", changeHash });
  driveCurrent(repo);
  driveTampered(repo, texts);
  driveBaseAndStale(repo);
  expectCheck(repo, "with the edit undone the receipt is current again", 0, GREEN);
  driveBranchKey(repo);
}

/**
 * What `receipt check` and `evidence run` read from their environment: the marker of a proof run
 * (the check passes unread) and the gate's judge (its policy names the ticket branch).
 */
const CHECK_VARS = ["ALETHA_EVIDENCE_RUN", "ALETHA_GATE_JUDGE"];

/**
 * Drives the temp repo with `CHECK_VARS` out of the CLI's environment and puts them back: the
 * proof that drives this feature is itself a proof run.
 */
export default function drive() {
  const inherited = CHECK_VARS.map((name) => [name, ENV[name]]);
  for (const name of CHECK_VARS) delete ENV[name];
  try {
    withFixtures(["delos-receipt/repo"], driveRepo);
  } finally {
    for (const [name, value] of inherited) if (value !== undefined) ENV[name] = value;
  }
}
