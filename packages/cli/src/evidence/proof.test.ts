import { readFileSync } from "node:fs";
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
 * The shared cases (#414), read by Stage 0's test too: one variable set in the parent, and its
 * value in the proof (`null`: absent). Withheld are every `TOKEN_VAR` name of the launcher,
 * `GIT_CONFIG_PARAMETERS` and `SSH_AUTH_SOCK`; a prefixed, suffixed or differently cased name is
 * another variable, which neither `gh`, git nor `tools/identity/app-token.mjs` reads, and is kept.
 */
const SHARED = JSON.parse(
  readFileSync(join(REPO_ROOT, "fixtures/evidence/proof-env-cases.json"), "utf8"),
) as {
  neutral: Record<string, string>;
  cases: { name: string; parent: string; proof: string | null }[];
};
const ROWS = SHARED.cases.map(({ name, parent, proof }) => [name, parent, proof] as const);

describe("proofEnv", () => {
  it("uses Stage 0's neutral App config path", () => {
    expect(NO_APP_CONFIG).toBe(stage0.NO_APP_CONFIG);
  });

  it.each(ROWS)("%s=%j in the parent is %j in the proof, as in Stage 0", (name, parent, proof) => {
    const env = proofEnv({ [name]: parent });
    expect(env[name] ?? null).toBe(proof);
    const others = Object.entries(SHARED.neutral).filter(([key]) => key !== name);
    expect(env).toEqual({
      ...Object.fromEntries(others),
      ...(proof === null ? {} : { [name]: proof }),
    });
    expect(env).toEqual(stage0.proofEnv({ [name]: parent }));
  });

  it("drops every withheld credential, neutralises the App and gh configs, turns colour off, and sets CI and the evidence-run marker", () => {
    const parent = {
      PATH: "/bin",
      GH_TOKEN: "a",
      GITHUB_TOKEN: "b",
      GH_ENTERPRISE_TOKEN: "c",
      GITHUB_ENTERPRISE_TOKEN: "d",
      GITHUB_PERSONAL_ACCESS_TOKEN: "e",
      GIT_CONFIG_PARAMETERS: "'http.extraheader=x'",
      SSH_AUTH_SOCK: "/tmp/agent.sock",
      GH_CONFIG_DIR: "/home/a/.config/gh",
      ALETHA_APP_CONFIG: "/tmp/real.json",
      FORCE_COLOR: "3",
      NO_COLOR: "",
      CI: "",
    };
    const env = proofEnv(parent);
    expect(env).toEqual({ PATH: "/bin", ...SHARED.neutral });
    expect(env).toEqual(stage0.proofEnv(parent));
  });

  it("sets the neutral App and gh configs when the parent has none", () => {
    expect(proofEnv({ PATH: "/bin" })).toEqual({ PATH: "/bin", ...SHARED.neutral });
    expect(proofEnv({})).toEqual(SHARED.neutral);
    expect(SHARED.neutral.ALETHA_APP_CONFIG).toBe(NO_APP_CONFIG);
  });
});
