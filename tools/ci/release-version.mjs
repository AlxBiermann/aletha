// The refusal step of the release workflow (.github/workflows/release.yml,
// docs/architecture/release.md): `node tools/ci/release-version.mjs [--root <dir>]`.
// Reads the pushed tag from `GITHUB_REF_NAME` and refuses (exit 1, `::error::release: …`) a tag
// that is not `v<major>.<minor>.<patch>`, a tag whose version differs from
// `packages/cli/package.json`'s (naming both), a checked-out commit that is not on `origin/main`
// (fetched first), and an npm older than 11.5.1, which cannot publish with Trusted Publishing.
// Exit 0 with one `release:` line otherwise.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, run } from "../lib/sh.mjs";

const MANIFEST = "packages/cli/package.json";
const TAG = /^v(\d+\.\d+\.\d+)$/;
/** The first npm that publishes with an OIDC token instead of an npm token (docs.npmjs.com/trusted-publishers). */
const TRUSTED_NPM = "11.5.1";
/** A version `major.minor.patch` as one comparable number. Pure. */
const rank = ([major, minor, patch]) => (major * 1000 + minor) * 1000 + patch;

/** The problem with the tag `tag` for the CLI version `version`, or null. Pure. */
export function tagProblem(tag, version) {
  const match = TAG.exec(tag ?? "");
  if (match === null) {
    return `the ref ${JSON.stringify(tag ?? "")} is not a tag v<major>.<minor>.<patch>; push a tag such as v${version}`;
  }
  if (match[1] !== version) {
    return `the tag ${tag} names version ${match[1]}, but ${MANIFEST} has version ${version}; tag v${version}, or bump the version first`;
  }
  return null;
}

/** The problem with the npm version `version` (`npm --version`), or null. Pure. */
export function npmProblem(version) {
  const parts = /^(\d+)\.(\d+)\.(\d+)/.exec(version)?.slice(1).map(Number);
  if (parts !== undefined && rank(parts) >= rank(TRUSTED_NPM.split(".").map(Number))) return null;
  return `npm ${version} cannot publish with Trusted Publishing, which needs npm ${TRUSTED_NPM} or newer`;
}

/** The problem with the commit checked out in `root` and `origin/main`, or null. */
function mainProblem(root) {
  const fetched = run(
    "git",
    ["fetch", "--quiet", "origin", "+refs/heads/main:refs/remotes/origin/main"],
    {
      cwd: root,
    },
  );
  if (fetched.code !== 0) return `git fetch of origin main failed: ${fetched.out.trim()}`;
  const head = run("git", ["rev-parse", "HEAD"], { cwd: root }).stdout.trim();
  const onMain = run("git", ["merge-base", "--is-ancestor", "HEAD", "origin/main"], { cwd: root });
  return onMain.code === 0
    ? null
    : `the tagged commit ${head} is not on origin/main; tag a commit of main`;
}

function main(argv) {
  const at = argv.indexOf("--root");
  const root = at === -1 ? ROOT : argv[at + 1];
  const version = JSON.parse(readFileSync(join(root, MANIFEST), "utf8")).version;
  const tag = process.env.GITHUB_REF_NAME;
  const npm = run("npm", ["--version"], { cwd: root }).stdout.trim();
  const problem = tagProblem(tag, version) ?? mainProblem(root) ?? npmProblem(npm);
  if (problem !== null) {
    console.log(`::error::release: ${problem}`);
    return 1;
  }
  console.log(`release: ${tag} is version ${version} of ${MANIFEST}, on origin/main; npm ${npm}`);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
