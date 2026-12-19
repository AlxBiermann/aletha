import { lstatSync, statSync } from "node:fs";
import { join } from "node:path";
import { onOneLine, readNoul, type DecisionResult, type Policy } from "@aletha/core";
import { LocalError, stateRoot, workTreeTop } from "../local/index.ts";
import { DEFAULT_POLICY_PATH, readPolicyFile } from "../policy/index.ts";

const probe = {
  state: "The sky is blue.",
  questions: { skyBlue: { type: "noul", instructions: "Does the text say the sky is blue?" } },
} as const;

type Decide = (
  policy: Policy,
  env: NodeJS.ProcessEnv,
  request: typeof probe,
) => Promise<DecisionResult | { skipped: string }>;

function selectedPolicy(tree: string): Policy | undefined | "invalid policy" {
  const root = stateRoot(tree);
  // A dangling policy link is still a repository entry. Never probe a local fallback for it.
  const entry = lstatSync(join(tree, DEFAULT_POLICY_PATH), { throwIfNoEntry: false });
  if (root === tree && !entry) return undefined;
  if (root !== tree && entry) return "invalid policy";
  const file = join(root, DEFAULT_POLICY_PATH);
  if (!statSync(file).isFile()) return "invalid policy";
  const result = readPolicyFile(file);
  return "policy" in result ? result.policy : "invalid policy";
}

function probePolicy(): Policy | undefined | "invalid policy" | "cannot locate policy" {
  let tree: string;
  try {
    tree = workTreeTop(process.cwd());
  } catch (error) {
    if (!(error instanceof LocalError)) throw error;
    return lstatSync(DEFAULT_POLICY_PATH, { throwIfNoEntry: false })
      ? "cannot locate policy"
      : undefined;
  }
  try {
    return selectedPolicy(tree);
  } catch (error) {
    if (error instanceof LocalError) return "cannot locate policy";
    if (error instanceof Error && "code" in error) return "invalid policy";
    throw error;
  }
}

// Model IDs are free text, including the ID returned by a local server.
function displayModel(name: string): string {
  if (/\/\/|authorization\s*:|\bbearer\s/i.test(name)) return "[redacted]";
  return onOneLine(name);
}

function refuse(reason: string, fix: string): number {
  console.error(`decision model: ${reason}\nfix: ${fix}`);
  return 1;
}

/** Test access, not whether the answer is favorable. Only the explicit doctor can fail here. */
export async function runDoctor(decide: Decide): Promise<number> {
  const policy = probePolicy();
  if (policy === "cannot locate policy") {
    return refuse(policy, "run inside a Git work tree and use an absolute ALETHA_HOME if set");
  }
  if (policy === "invalid policy") {
    return refuse(policy, `check ${DEFAULT_POLICY_PATH} with aletha policy check`);
  }
  if (!policy?.decisionModel) {
    console.log("decision model: not configured");
    return 0;
  }
  const { provider, model } = policy.decisionModel;
  const label = `${provider} ${displayModel(model)}`;
  const result = await decide(policy, process.env, probe);
  if ("skipped" in result) {
    const fix =
      result.skipped === "no access"
        ? "set TYPESAFE_API_KEY and retry aletha decide doctor"
        : "check the provider service and configured model, then retry aletha decide doctor";
    return refuse(`${label}: ${result.skipped}`, fix);
  }
  const answer = result.answers.skyBlue;
  if (answer?.type !== "noul") {
    return refuse(`${label}: invalid response`, "check the provider's System One support");
  }
  console.log(`decision model: ${label}: answered`);
  console.log(
    `decision: skyBlue = ${readNoul(answer.noul)} (model: ${displayModel(result.model)})`,
  );
  return 0;
}
