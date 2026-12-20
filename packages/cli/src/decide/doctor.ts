import { lstatSync, statSync } from "node:fs";
import { join } from "node:path";
import { onOneLine, readNoul, type DecisionResult, type Policy } from "@aletha/core";
import { LocalError, localFolder, stateRoot, workTreeTop } from "../local/index.ts";
import { DEFAULT_POLICY_PATH, readPolicyFile } from "../policy/index.ts";
import type { AccountingStatus } from "./accounting.ts";

const probe = {
  state: "The sky is blue.",
  questions: { skyBlue: { type: "noul", instructions: "Does the text say the sky is blue?" } },
} as const;

/** The bound invocation of `decide/index.ts`: the probe's dispatch is staged for the work ticket. */
interface Invocation {
  readonly decide: (
    policy: Policy,
    env: NodeJS.ProcessEnv,
    request: typeof probe,
  ) => Promise<DecisionResult | { skipped: string }>;
  readonly accounting: () => AccountingStatus;
}

type PolicyLocation = "work tree root" | "repository's local folder";

function policyAt(root: string, location: PolicyLocation): Policy | PolicyLocation {
  const file = join(root, DEFAULT_POLICY_PATH);
  if (!statSync(file).isFile()) return location;
  const result = readPolicyFile(file);
  return "policy" in result ? result.policy : location;
}

function selectedPolicy(tree: string): Policy | undefined | PolicyLocation {
  const root = stateRoot(tree);
  let location: PolicyLocation = "work tree root";
  try {
    // stateRoot follows links. A broken policy link in either location is not an opt-out.
    const entry = lstatSync(join(tree, DEFAULT_POLICY_PATH), { throwIfNoEntry: false });
    if (entry && root !== tree) return location;
    if (!entry) {
      location = "repository's local folder";
      if (root === tree) {
        const file = join(localFolder(tree), DEFAULT_POLICY_PATH);
        return lstatSync(file, { throwIfNoEntry: false }) ? location : undefined;
      }
    }
    return policyAt(root, location);
  } catch (error) {
    if (error instanceof Error && "code" in error) return location;
    throw error;
  }
}

function probePolicy(): Policy | undefined | PolicyLocation | "cannot locate policy" {
  let tree: string | undefined;
  try {
    tree = workTreeTop(process.cwd());
    return selectedPolicy(tree);
  } catch (error) {
    if (error instanceof LocalError) {
      if (!tree && !lstatSync(DEFAULT_POLICY_PATH, { throwIfNoEntry: false })) return undefined;
      return "cannot locate policy";
    }
    if (error instanceof Error && "code" in error) return "cannot locate policy";
    throw error;
  }
}

// Model IDs are free text, including the ID returned by a local server.
function displayModel(name: string): string {
  // URL parsers also accept forms like https:/user:pass@host and backslashes.
  const userinfo = name.includes("@") && /[:\\]|\/\//.test(name);
  if (userinfo || /authorization\s*:|\bbearer\s/i.test(name)) return "[redacted]";
  return onOneLine(name);
}

function refuse(reason: string, fix: string): number {
  console.error(`decision model: ${reason}\nfix: ${fix}`);
  return 1;
}

/**
 * Test access, not whether the answer is favorable. Only the explicit doctor can fail here. A
 * probe whose usage could not be staged adds one fixed stderr line; the exit code and every other
 * line stay as they are, and nothing is sent again.
 */
export async function runDoctor(call: Invocation): Promise<number> {
  const code = await diagnose(call);
  if (call.accounting() === "failed") console.error("decision model: usage not staged");
  return code;
}

async function diagnose({ decide }: Invocation): Promise<number> {
  const policy = probePolicy();
  if (policy === "cannot locate policy") {
    return refuse(policy, "run inside a Git work tree and use an absolute ALETHA_HOME if set");
  }
  if (typeof policy === "string") {
    return refuse(
      "invalid policy",
      `run aletha policy check ${DEFAULT_POLICY_PATH} from the ${policy}`,
    );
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
