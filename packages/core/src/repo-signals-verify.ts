// The signal `verified-features` (docs/architecture/level-signals.md): the check `aletha verify
// lint` makes of a map marked verified against its run record (#370), on the files of one tree.
import { readFrontmatter } from "./feature-map.ts";
import { none, oneLine } from "./repo-signals-files.ts";
import type { SignalResult, TextHash, Tree } from "./repo-signals-files.ts";
import {
  verifyMapPath,
  verifyRecordFiles,
  verifyRecordMapText,
  verifyRecordPath,
  verifyRecordProblem,
} from "./verify-skill-record.ts";
import { VERIFY_SKILL_FILES, VERIFY_SKILL_NAME } from "./verify-skill.ts";

const SKILLS_DIR = ".agents/skills";
const SKILL_FILE = /^\.agents\/skills\/([^/]+)\/(.+)$/;
const MAP_FILE = /^features\/([^/]+)\.md$/;
/** The files of a verify skill a record binds or is, relative to the skill folder. */
const READ_FILE = /^(?:app\.mjs|drivers\/[^/]+\.mjs|features\/[^/]+\.(?:md|run\.json))$/;
const LOOKED_FOR = `${SKILLS_DIR}/verify-<app>/features/<id>.md`;

/** `path` as a file of a verify skill: the skill folder and the path inside it, or null. */
function inVerifySkill(path: string): { skill: string; file: string } | null {
  const [, name, file] = SKILL_FILE.exec(path) ?? [];
  if (name === undefined || file === undefined || !VERIFY_SKILL_NAME.test(name)) return null;
  return { skill: `${SKILLS_DIR}/${name}`, file };
}

/** True for a file of a verify skill whose text the signal reads. */
export function isVerifySignalPath(path: string): boolean {
  const found = inVerifySkill(path);
  return found !== null && READ_FILE.test(found.file);
}

/** A feature of a verify skill: its skill folder, its id and its map, all from the map's path. */
interface Feature {
  readonly skill: string;
  readonly id: string;
  readonly map: string;
}

/** Every feature map of every verify skill of the tree (not `features/README.md`), by path. */
function featuresOf(tree: Tree): Feature[] {
  return tree.paths.flatMap((path) => {
    const found = inVerifySkill(path);
    if (found === null || found.file === VERIFY_SKILL_FILES.readme) return [];
    const id = MAP_FILE.exec(found.file)?.[1];
    return id === undefined ? [] : [{ skill: found.skill, id, map: path }];
  });
}

/** The hash of each file a record of the feature binds, as `aletha verify lint` takes them. */
function hashesOf(tree: Tree, { skill, id }: Feature, sha256: TextHash) {
  return Object.fromEntries(
    verifyRecordFiles(id).map((file) => {
      const text = tree.text(`${skill}/${file}`);
      if (text === undefined) return [file, null];
      return [file, sha256(file === verifyMapPath(id) ? verifyRecordMapText(text) : text)];
    }),
  );
}

/**
 * One map judged. `backed`: marked verified and its record backs it. `unbacked`: marked verified
 * without that. `unverified`: not marked verified, so no record is looked at.
 */
interface Judged {
  readonly map: string;
  readonly state: "backed" | "unbacked" | "unverified";
  readonly why: string;
}

function judge(tree: Tree, feature: Feature, sha256: TextHash): Judged {
  const { map, skill, id } = feature;
  const text = tree.text(map);
  if (text === undefined) return { map, state: "unverified", why: "its text was not read" };
  const fields = readFrontmatter(text).fields;
  if (fields?.status !== "verified") {
    const status = typeof fields?.status === "string" ? fields.status : "missing";
    return { map, state: "unverified", why: `status is ${status}, not verified` };
  }
  const record = `${skill}/${verifyRecordPath(id)}`;
  const problem = verifyRecordProblem({
    id,
    lastVerified: fields.last_verified,
    record: tree.text(record),
    unreadable: tree.has(record) && tree.text(record) === undefined ? "not read" : undefined,
    hashes: hashesOf(tree, feature, sha256),
  });
  if (problem === null) return { map, state: "backed", why: "" };
  const why = `status verified without a run record that backs it (${oneLine(problem)})`;
  return { map, state: "unbacked", why };
}

/**
 * The number of features, over every folder `.agents/skills/verify-<app>/` of the tree, whose map
 * `features/<id>.md` has `status: verified` and whose record `features/<id>.run.json` backs it
 * (`verifyRecordProblem`): a passing run of the map's `last_verified` date on exactly the present
 * `app.mjs`, driver and map. The detail names the first map marked verified that is not backed;
 * with no map marked verified, the first map and its status.
 */
export function verifiedFeatures(tree: Tree, sha256: TextHash): SignalResult {
  const judged = featuresOf(tree).map((feature) => judge(tree, feature, sha256));
  const backed = judged.filter(({ state }) => state === "backed").length;
  const total = `${String(judged.length)} feature map(s)`;
  const first =
    judged.find(({ state }) => state === "unbacked") ??
    judged.find(({ state }) => state === "unverified");
  if (backed === 0) {
    if (first === undefined) return none(`no feature map ${LOOKED_FOR}`);
    return none(`${first.map}: ${first.why}; none of ${total} is verified by a run record`);
  }
  const rest =
    first?.state === "unbacked" ? `; the first that is not: ${first.map}: ${first.why}` : "";
  return {
    value: backed,
    detail: `${String(backed)} of ${total} under ${LOOKED_FOR} verified by their run record${rest}`,
  };
}
