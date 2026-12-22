// The planted faults (fixtures/verify-controls/faults.json) and what a run of one depends on: the
// app's files, the fault's definition and the generated skill, each as one hash.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { committablePaths } from "../lib/git.mjs";

const FAULTS_FILE = "fixtures/verify-controls/faults.json";

/** The faults defined under `root`; throws on an empty list, which would prove nothing. */
export function readFaults(root) {
  const faults = JSON.parse(readFileSync(join(root, FAULTS_FILE), "utf8"));
  if (!Array.isArray(faults) || faults.length === 0) throw new Error(`${FAULTS_FILE}: no fault`);
  return faults;
}

/** `source` with the fault planted; throws unless its target is there exactly once. Pure. */
export function plant(source, { file, find, replace }) {
  const places = source.split(find).length - 1;
  if (places !== 1) throw new Error(`the edit target is in ${file} ${places} times, not once`);
  return source.replace(find, () => replace);
}

function hashFiles(root, paths) {
  const hash = createHash("sha256");
  for (const path of paths) {
    const content = createHash("sha256")
      .update(readFileSync(join(root, path)))
      .digest("hex");
    hash.update(`${path}\0${content}\n`);
  }
  return hash.digest("hex");
}

/** `{ app, fault, skill }`: what a run of `fault` was made with, build output and installs left out. */
export function inputsOf(root, fault) {
  const paths = committablePaths(root);
  const under = (dir) => paths.filter((path) => path.startsWith(`${dir}/`));
  return {
    app: hashFiles(root, under(fault.app)),
    fault: createHash("sha256").update(JSON.stringify(fault)).digest("hex"),
    skill: hashFiles(root, under(fault.skill)),
  };
}
