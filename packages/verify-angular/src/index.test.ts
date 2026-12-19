import { verifierReferences } from "@aletha/core";
import { describe, expect, it } from "vitest";
import { verifier } from "./index.ts";

/** What #820's run measured, by the section that teaches it: each must reach the generator. */
const GUIDANCE = {
  "## The Node.js version the CLI accepts": ["refused 24.14.1", "built with 24.23.0"],
  "## Analytics off for every `ng`": [
    "`NG_CLI_ANALYTICS=false` goes to every `ng` process",
    "a rebuild that repairs a stale build included",
  ],
  "## Build with the repository's script": ["`pnpm run build`", "Do not assume a preview script"],
  "## Serve the configured browser output": [
    "`<outputPath>/browser/`",
    "Listen on `127.0.0.1` and port 0",
    "`text/javascript` for `.js` and `text/css` for `.css`",
    "`launch` reads the URL from its match",
    "stops that server and\n  only it",
  ],
  "## What `doctor` reads": [
    "installs nothing, builds nothing and starts nothing",
    "`node_modules/<name>/package.json`",
    "every `.js` and `.css` file its `src` and `href` attributes name exists",
    "the oldest modification time among `index.html` and the files it\n  names",
    "`angular.json`, the TypeScript configuration",
    "the package manifest and the lockfile",
  ],
  "## Cleanup": ["No `ng` process runs during a drive", "The build stays"],
  "## Measured on one app, no default": ["none of these was measured"],
};

/** The text of the section `heading` opens, up to the next heading of its level. */
function section(heading: string): string {
  const start = verifier.reference.indexOf(`\n${heading}\n`);
  expect(start, heading).toBeGreaterThan(-1);
  const end = verifier.reference.indexOf("\n## ", start + 1);
  return verifier.reference.slice(start, end === -1 ? undefined : end);
}

describe("@aletha/verify-angular", () => {
  it("the Angular reference passes the verifier contract", () => {
    expect(verifierReferences([verifier], [])).toEqual({
      ok: true,
      files: [{ path: "references/angular.md", text: verifier.reference }],
    });
    expect(verifier.reference.split("\n", 1)[0]).toBe("# Angular");
    for (const [heading, measured] of Object.entries(GUIDANCE)) {
      const text = section(heading);
      for (const guidance of measured) expect(text, heading).toContain(guidance);
    }
  });
});
