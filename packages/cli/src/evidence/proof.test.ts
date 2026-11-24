import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { NO_APP_CONFIG, proofEnv } from "./proof.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");

// Imported by URL: tools/ is untyped Stage 0 ESM (and never imports packages/).
const stage0 = (await import(pathToFileURL(join(REPO_ROOT, "tools/evidence.mjs")).href)) as {
  NO_APP_CONFIG: string;
  proofEnv: (parentEnv: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
};

/**
 * One variable set in the parent, and its value in the proof (`null`: absent). Only the exact,
 * case-sensitive names count: a prefixed, suffixed or differently cased name is another variable,
 * which neither `gh` nor `tools/identity/app-token.mjs` reads, and is kept as Stage 0 keeps it.
 */
const ROWS: [name: string, parent: string, proof: string | null][] = [
  ["GH_TOKEN", "t", null],
  ["GITHUB_TOKEN", "t", null],
  ["GH_ENTERPRISE_TOKEN", "t", null],
  ["GITHUB_ENTERPRISE_TOKEN", "t", null],
  ["TRELLIS_APP_CONFIG", "/tmp/real.json", NO_APP_CONFIG],
  ["TRELLIS_APP_CONFIG", "", NO_APP_CONFIG],
  ["TRELLIS_APP_CONFIG", NO_APP_CONFIG, NO_APP_CONFIG],
  ["GH_TOKEN_FILE", "t", "t"],
  ["MY_GH_TOKEN", "t", "t"],
  ["TRELLIS_APP_CONFIG_DIR", "/tmp", "/tmp"],
  ["gh_token", "t", "t"],
  ["Github_Token", "t", "t"],
  ["trellis_app_config", "/tmp/real.json", "/tmp/real.json"],
  ["NO_COLOR", "", "1"],
  ["FORCE_COLOR", "3", "0"],
  ["CI", "", "1"],
  ["TRELLIS_EVIDENCE_RUN", "0", "1"],
  ["PATH", "/bin", "/bin"],
  ["HOME", "/home/a", "/home/a"],
];

describe("proofEnv", () => {
  it("uses Stage 0's neutral App config path", () => {
    expect(NO_APP_CONFIG).toBe(stage0.NO_APP_CONFIG);
  });

  it.each(ROWS)("%s=%j in the parent is %j in the proof, as in Stage 0", (name, parent, proof) => {
    const env = proofEnv({ [name]: parent });
    expect(env[name] ?? null).toBe(proof);
    expect(env).toEqual(stage0.proofEnv({ [name]: parent }));
  });

  it("drops every GitHub token, neutralises the App config, turns colour off, and sets CI and the evidence-run marker", () => {
    const parent = {
      PATH: "/bin",
      GH_TOKEN: "a",
      GITHUB_TOKEN: "b",
      GH_ENTERPRISE_TOKEN: "c",
      GITHUB_ENTERPRISE_TOKEN: "d",
      TRELLIS_APP_CONFIG: "/tmp/real.json",
      FORCE_COLOR: "3",
      NO_COLOR: "",
      CI: "",
    };
    const env = proofEnv(parent);
    expect(env).toEqual({
      PATH: "/bin",
      TRELLIS_APP_CONFIG: NO_APP_CONFIG,
      NO_COLOR: "1",
      FORCE_COLOR: "0",
      CI: "1",
      TRELLIS_EVIDENCE_RUN: "1",
    });
    expect(env).toEqual(stage0.proofEnv(parent));
  });

  it("sets the neutral App config when the parent has none", () => {
    expect(proofEnv({ PATH: "/bin" })).toEqual({
      PATH: "/bin",
      TRELLIS_APP_CONFIG: NO_APP_CONFIG,
      NO_COLOR: "1",
      FORCE_COLOR: "0",
      CI: "1",
      TRELLIS_EVIDENCE_RUN: "1",
    });
  });
});
