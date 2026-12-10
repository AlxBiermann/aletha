import { spawnSync } from "node:child_process";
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
  initGitRepo,
  makeTempDir,
  withFixtures,
} from "../scripts/drive.mjs";

export const fixtures = ["delos-receipt/repo/.aletha/policy.json", "delos-receipt/repo/src/app.js"];

// `aletha receipt check` in a temp repo: `main`, also `refs/remotes/origin/main`, pins the public
// halves of an Ed25519 and a P-256 key pair made for this drive; the ticket branch holds a receipt
// signed with a private half over the change key an `aletha evidence run` recorded. No key is
// stored in a file of this repo.

const POLICY_FILE = ".aletha/policy.json";
const ISSUE = 1;
const RECEIPT = `.delos/receipts/${ISSUE}.json`;
const BUNDLE = `.delos/receipts/${ISSUE}.bundle.json`;
const ID = "bel_01KB7R2M9Q4V6X8Z0A2C4E6G8J";
const REPORT = `https://delos.example/bundles/${ID}`;
const RERUN = "fix: run `delos run` or MCP `verify_run` again";
const PIN = "fix: pin the key on main under .delos/keys/<origin>/<name>.pub";
/** The order n of P-256; Delos signs with a low `s` (at most n/2), and the check refuses a high one. */
const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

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

/**
 * Makes a key pair (`ed25519`, or `p256` for ECDSA on P-256) and writes its public half to
 * `.delos/keys/local/<name>.pub` in `repo`; returns `{ alg, privateKey }`.
 */
function newKey(repo, name, type = "ed25519") {
  const { publicKey, privateKey } =
    type === "p256"
      ? generateKeyPairSync("ec", { namedCurve: "prime256v1" })
      : generateKeyPairSync("ed25519");
  write(repo, `.delos/keys/local/${name}.pub`, publicKey.export({ type: "spki", format: "pem" }));
  console.log(`## a fresh ${type} key pair; its public half at .delos/keys/local/${name}.pub\n`);
  return { alg: type === "p256" ? "ecdsa-p256-sha256" : "ed25519", privateKey };
}

/** A key pair whose public half is written nowhere: it signs, but nothing pins it. */
function unpinnedKey() {
  return { alg: "ed25519", privateKey: generateKeyPairSync("ed25519").privateKey };
}

/** `text` signed with `privateKey` under `alg`, base64; ECDSA as IEEE P1363 `r‖s` with a low `s`. */
function signText(alg, privateKey, text) {
  const data = Buffer.from(text, "utf8");
  if (alg === "ed25519") return sign(null, data, privateKey).toString("base64");
  const signature = sign("sha256", data, { key: privateKey, dsaEncoding: "ieee-p1363" });
  const s = BigInt(`0x${signature.subarray(32).toString("hex")}`);
  if (s > P256_ORDER >> 1n) {
    Buffer.from((P256_ORDER - s).toString(16).padStart(64, "0"), "hex").copy(signature, 32);
  }
  return signature.toString("base64");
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

/** The commit `HEAD` of `repo`. */
function head(repo) {
  const result = spawnSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8", env: ENV });
  if (result.status !== 0) throw new DriveFailure(`git rev-parse HEAD: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

/** A bundle of a passing container run of issue 1 in `example/app` over `changeHash`, unsigned. */
function unsignedBundle(repo, changeHash) {
  return {
    schema: 1,
    id: ID,
    repo: "example/app",
    commit: head(repo),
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
 * Signs the bundle over `changeHash` (changed by `edit` before signing) with `key` as `keyId`,
 * writes it and its receipt (changed by `editReceipt` after hashing the bundle) to
 * `.delos/receipts/`; returns both texts as written.
 */
function writeReceipt(repo, { key, keyId, changeHash, edit = {}, editReceipt = {} }) {
  const unsigned = { ...unsignedBundle(repo, changeHash), ...edit };
  const { alg, privateKey } = key;
  const value = signText(
    alg,
    privateKey,
    canonicalJson({ ...unsigned, signature: { alg, keyId } }),
  );
  const bundle = { ...unsigned, signature: { alg, keyId, value } };
  const receipt = {
    schema: 1,
    bundleId: ID,
    bundleSha256: createHash("sha256").update(canonicalJson(bundle), "utf8").digest("hex"),
    signature: bundle.signature,
    changeHash: bundle.changeHash,
    isolation: bundle.run.isolation,
    reportUrl: REPORT,
    ...editReceipt,
  };
  const texts = {
    bundle: `${JSON.stringify(bundle, null, 2)}\n`,
    receipt: `${JSON.stringify(receipt, null, 2)}\n`,
  };
  write(repo, BUNDLE, texts.bundle);
  write(repo, RECEIPT, texts.receipt);
  const changes = [...Object.keys(edit), ...Object.keys(editReceipt).map((k) => `receipt ${k}`)];
  const note = changes.length === 0 ? "" : ` (changed before signing: ${changes.join(", ")})`;
  console.log(`## signed ${BUNDLE} with ${alg} as ${keyId}${note}; ${RECEIPT} names it\n`);
  return texts;
}

/** `receipt check [args]` in `repo` prints exactly `line` and exits `exit`. */
function expectCheck(repo, label, exit, line, args = []) {
  expectExact({ label, args: ["receipt", "check", ...args], cwd: repo, exit, out: `${line}\n` });
}

/** Runs `callback` with `ENV[name]` set to `value`, then restores `ENV` as it was. */
function withEnv(name, value, callback) {
  const before = ENV[name];
  ENV[name] = value;
  try {
    callback();
  } finally {
    if (before === undefined) delete ENV[name];
    else ENV[name] = before;
  }
}

const green = (keyId) =>
  `receipt ok: ${ID} for #${ISSUE}, locally signed (${keyId}), isolation container; unsigned link ${REPORT}`;
const GREEN = green("local:drive");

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
  withEnv("ALETHA_EVIDENCE_RUN", "1", () =>
    expectCheck(
      repo,
      "inside a proof run the check passes unread",
      0,
      "receipt ok: inside an evidence run",
    ),
  );
}

/** Each file: missing, not JSON, a directory, over its cap, a symlink; restored after each. */
function driveFiles(repo, texts) {
  const cases = [
    [
      "bundle",
      "missing",
      () => rmSync(join(repo, BUNDLE)),
      `receipt bundle-missing: ${BUNDLE} is missing; ${RERUN}`,
    ],
    [
      "bundle",
      "not JSON",
      () => write(repo, BUNDLE, "{"),
      `receipt bundle-invalid: ${BUNDLE} is not JSON; ${RERUN}`,
    ],
    [
      "bundle",
      "a directory",
      () => (rmSync(join(repo, BUNDLE)), mkdirSync(join(repo, BUNDLE))),
      `receipt bundle-invalid: ${BUNDLE} is not a regular file; ${RERUN}`,
    ],
    [
      "receipt",
      "over 16384 bytes",
      () => write(repo, RECEIPT, texts.receipt + " ".repeat(16_384)),
      `receipt receipt-invalid: ${RECEIPT} is larger than 16384 bytes; ${RERUN}`,
    ],
    [
      "receipt",
      "a symlink to the bundle",
      () => (rmSync(join(repo, RECEIPT)), symlinkSync(`${ISSUE}.bundle.json`, join(repo, RECEIPT))),
      `receipt receipt-invalid: ${RECEIPT} is not a regular file; ${RERUN}`,
    ],
  ];
  for (const [file, what, change, line] of cases) {
    change();
    expectCheck(repo, `a ${file} that is ${what} is never judged as current`, 1, line);
    for (const path of [BUNDLE, RECEIPT])
      rmSync(join(repo, path), { recursive: true, force: true });
    write(repo, BUNDLE, texts.bundle);
    write(repo, RECEIPT, texts.receipt);
  }
  write(repo, BUNDLE, texts.bundle.replace('"proofs": "pass"', '"proofs": "fail"'));
  console.log(`## ${BUNDLE} edited after signing: proofs pass → fail\n`);
  expectCheck(
    repo,
    "a bundle edited after signing is bundle-hash",
    1,
    `receipt bundle-hash: the bundle's canonical sha256 is not the receipt's bundleSha256; ${RERUN}`,
  );
  write(repo, BUNDLE, texts.bundle);
  expectCheck(repo, "the restored files are green again", 0, GREEN);
}

/**
 * Receipts the CLI's signer accepts the bundle of but whose content breaks a rule; each red with
 * its exact line. `key` is the pinned `local:drive` key, `p256` the pinned `local:p256` key.
 */
function driveSignedFaults(repo, { key, p256, changeHash }) {
  const keyId = "local:drive";
  const cases = [
    [
      "a receipt claiming another isolation than its bundle is receipt-mismatch",
      { key, keyId, editReceipt: { isolation: "microvm" } },
      `receipt receipt-mismatch: the bundle has another isolation; ${RERUN}`,
    ],
    [
      "a P-256 key pinned for an ed25519 signature is key-invalid",
      { key, keyId: "local:p256" },
      `receipt key-invalid: .delos/keys/local/p256.pub is no SPKI PEM key for ed25519; fix: pin an SPKI PEM key of the signature's alg on main under .delos/keys/<origin>/<name>.pub`,
    ],
    [
      "a bundle signed by another key under local:drive is signature",
      { key: unpinnedKey(), keyId },
      `receipt signature: the bundle's signature does not verify against .delos/keys/local/drive.pub; ${RERUN}`,
    ],
    [
      "a signed bundle of another repository is repo",
      { key, keyId, edit: { repo: "example/other" } },
      `receipt repo: the bundle is for example/other, not example/app; ${RERUN}`,
    ],
    [
      "a signed bundle of another issue is issue",
      { key, keyId, edit: { issue: 2 } },
      `receipt issue: the bundle is for #2, not #${ISSUE}; ${RERUN}`,
    ],
    [
      "a signed bundle of a run whose proofs failed is verdict",
      { key, keyId, edit: { verdict: { reviewer: "approve", proofs: "fail", gate: "green" } } },
      `receipt verdict: the run did not pass: proofs fail; ${RERUN}`,
    ],
  ];
  for (const [label, signing, line] of cases) {
    writeReceipt(repo, { changeHash, ...signing });
    expectCheck(repo, label, 1, line);
  }
  writeReceipt(repo, { key: p256, keyId: "local:p256", changeHash });
  expectCheck(repo, "a receipt signed with the pinned P-256 key is green", 0, green("local:p256"));
  writeReceipt(repo, { key, keyId, changeHash });
  expectCheck(repo, "the receipt signed with local:drive again is green", 0, GREEN);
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
  expectCheck(repo, "with the edit undone the receipt is current again", 0, GREEN);
}

/**
 * `refs/remotes/origin/main` moved to a commit whose policy drops `.delos/keys/**`: refused with
 * the fix, although the branch's own policy still protects the keys; moved back: green.
 */
function driveUnprotectedKeys(repo, branch) {
  git(["switch", "-q", "-c", "unprotected", "main"], repo);
  const policy = JSON.parse(readFileSync(join(repo, POLICY_FILE), "utf8"));
  policy.protectedPaths = policy.protectedPaths.filter((pattern) => pattern !== ".delos/keys/**");
  writeFileSync(join(repo, POLICY_FILE), `${JSON.stringify(policy, null, 2)}\n`);
  git(["commit", "-qam", "the base drops .delos/keys/**"], repo);
  git(["update-ref", "refs/remotes/origin/main", "unprotected"], repo);
  git(["switch", "-q", branch], repo);
  console.log(
    "## refs/remotes/origin/main is a commit whose policy lacks .delos/keys/**; the branch's has it\n",
  );
  expectCheck(
    repo,
    "a base policy that leaves the keys unprotected is refused, whatever the branch's says",
    1,
    'receipt check: .delos/keys/** is not a protected path in .aletha/policy.json on refs/remotes/origin/main. Fix: add ".delos/keys/**" to protectedPaths and merge it',
  );
  git(["update-ref", "refs/remotes/origin/main", "main"], repo);
  expectCheck(repo, "with the base protecting the keys again the receipt is green", 0, GREEN);
}

/**
 * Under the gate the judge's policy names the ticket branch (this repo's prefix), not the judged
 * tree's; a work-tree policy without `branchPrefix` is refused.
 */
function driveBranchRule(repo, branch, ownPrefix) {
  withEnv("ALETHA_GATE_JUDGE", ROOT, () =>
    expectCheck(
      repo,
      "under the gate the judge's policy names the ticket branch",
      0,
      `receipt ok: branch "${branch}" is not ${ownPrefix}<N>-…`,
    ),
  );
  const policy = readFileSync(join(repo, POLICY_FILE), "utf8");
  const parsed = JSON.parse(policy);
  delete parsed.branchPrefix;
  writeFileSync(join(repo, POLICY_FILE), `${JSON.stringify(parsed, null, 2)}\n`);
  expectExact({
    label: "a policy without branchPrefix is refused",
    args: ["receipt", "check"],
    cwd: repo,
    exit: 1,
    out: [
      `receipt check: the ticket branch prefix (branchPrefix) comes from ${POLICY_FILE}, which cannot be used:`,
      "  branchPrefix: Invalid input: expected string, received undefined",
      "fix the policy, then check it from the repo root: aletha policy check",
      "",
    ].join("\n"),
  });
  writeFileSync(join(repo, POLICY_FILE), policy);
}

/** A key pair the branch pins for itself signs a receipt over the current change key. */
function driveBranchKey(repo) {
  const key = newKey(repo, "branch");
  git(["add", "-A", ".delos/keys"], repo);
  git(["commit", "-q", "-m", "the branch pins its own key"], repo);
  writeReceipt(repo, { key, keyId: "local:branch", changeHash: recordedChangeKey(repo) });
  expectCheck(
    repo,
    "a key pinned only on the branch is key-missing",
    1,
    `receipt key-missing: refs/remotes/origin/main has no .delos/keys/local/branch.pub; ${PIN}`,
  );
}

/** Off a ticket branch, also one whose name holds a bidi character, written as `\u{…}`. */
function driveOffBranch(repo, prefix) {
  const offBranch = (name) => `receipt ok: branch "${name}" is not ${prefix}<N>-…`;
  expectCheck(repo, "off a ticket branch the check passes", 0, offBranch("feature"));
  git(["switch", "-q", "-c", "feature\u202e"], repo);
  expectCheck(
    repo,
    "a bidi character in the branch name is written as \\u{202e}",
    0,
    offBranch("feature\\u{202e}"),
  );
  git(["switch", "-q", "feature"], repo);
}

/** Outside a git repository the check is refused, naming git's reason. */
function driveNoRepo() {
  expectRun({
    label: "outside a git repository the check is refused",
    args: ["receipt", "check"],
    cwd: makeTempDir(),
    exit: 1,
    includes: ["receipt check: `git symbolic-ref HEAD` failed: fatal: not a git repository"],
  });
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
  const key = newKey(repo, "drive");
  const p256 = newKey(repo, "p256", "p256");
  initGitRepo(repo);
  git(["update-ref", "refs/remotes/origin/main", "main"], repo);
  console.log("## main pins both keys and is refs/remotes/origin/main; on branch feature\n");
  driveNoRepo();
  driveOffBranch(repo, prefix);
  const branch = `${prefix}${ISSUE}-probe`;
  git(["switch", "-q", "-c", branch], repo);
  writeFileSync(join(repo, "src/app.js"), "export const greet = (name) => `hi ${name}`;\n");
  git(["commit", "-qam", "change"], repo);
  console.log(`## on ${branch}, src/app.js changed and committed\n`);
  expectCheck(
    repo,
    "a ticket branch without a receipt is receipt-missing",
    1,
    `receipt receipt-missing: ${RECEIPT} is missing; ${RERUN}`,
  );
  const changeHash = recordedChangeKey(repo);
  const texts = writeReceipt(repo, { key, keyId: "local:drive", changeHash });
  driveCurrent(repo);
  driveFiles(repo, texts);
  driveSignedFaults(repo, { key, p256, changeHash });
  driveBaseAndStale(repo);
  driveUnprotectedKeys(repo, branch);
  driveBranchRule(repo, branch, ownPrefix);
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
