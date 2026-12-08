import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectRepo } from "@aletha/core";
import { afterAll, describe, expect, it } from "vitest";
import { readRepoFacts } from "../detect.ts";
import { pinnedCliHelp, resolveInputs } from "./inputs.ts";
import type { InitSource } from "./inputs.ts";

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "aletha-init-inputs-")));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

/** What `aletha init` reads of a fresh Cargo root without `package.json`. */
function cargoSource(): InitSource {
  const root = mkdtempSync(join(SCRATCH, "cargo-"));
  writeFileSync(join(root, "Cargo.toml"), '[package]\nname = "app"\n');
  const reading = readRepoFacts(root);
  if (!("facts" in reading)) throw new Error(reading.problems.join("\n"));
  const detected = detectRepo(reading.facts);
  if (!("detection" in detected)) throw new Error(detected.problems.join("\n"));
  return {
    root,
    detection: detected.detection,
    packageJson: undefined,
    entries: reading.facts.entries,
  };
}

describe("resolveInputs on a root without package.json", () => {
  it("pins a release of the running aletha as its npx line, and --cli given wins over it", () => {
    const source = cargoSource();
    const pinned = resolveInputs({ repo: "o/r" }, source, "1.2.3");
    expect("inputs" in pinned && pinned.inputs.cli).toBe("npx --yes aletha@1.2.3");
    const given = resolveInputs({ repo: "o/r", cli: " node tools/aletha.mjs " }, source, "1.2.3");
    expect("inputs" in given && given.inputs.cli).toBe("node tools/aletha.mjs");
    expect(pinnedCliHelp("1.2.3")).toBe("`npx --yes aletha@1.2.3`");
  });

  it.each(["0.0.0", "0.2.0-rc.1", "1.2.3+build"])(
    "refuses without --cli when the running aletha %s is no npm release, naming that version",
    (version) => {
      expect(resolveInputs({ repo: "o/r" }, cargoSource(), version)).toEqual({
        problems: [
          `--cli: no package.json here pins aletha, and this aletha (${version}) is no npm release to pin: pass the command line that runs it, such as --cli "npx --yes aletha@<release>"`,
        ],
      });
      expect(pinnedCliHelp(version)).toBe(
        `none, so required: this aletha (${version}) is no npm release to pin`,
      );
    },
  );
});
