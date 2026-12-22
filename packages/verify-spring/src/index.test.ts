import { verifierReferences } from "@aletha/core";
import { describe, expect, it } from "vitest";
import { verifier } from "./index.ts";

/** What #850's runs measured, by the section that teaches it: each must reach the generator. */
const GUIDANCE = {
  "## The JDK": ["`java -version` and reads the exit code", "A run has no `JAVA_HOME`"],
  "## Build the jar with the wrapper": [
    "Prefer the built jar over `spring-boot:run` or `bootRun`",
    "`./mvnw -B clean package -DskipTests`",
    "`launch` never builds",
  ],
  "## Start it on a free port": [
    "`--server.port=0 --server.address=127.0.0.1`",
    "`Tomcat started on port 60156 (http) with context path '/'`",
    "the port is read from `output`",
    "the `stop` of `ctx.start` ends the server",
    "`-Djava.io.tmpdir`",
  ],
  "## What `doctor` reads": ["it builds nothing and starts nothing", "below `src/`"],
  "## A route is a feature": ["never write a feature about stored data on it"],
  "## Cleanup": ["The runner stops the server `launch` returned", "The build stays"],
  "## Measured on one app, no default": ["The app had no database"],
};

/** The text of the section `heading` opens, up to the next heading of its level. */
function section(heading: string): string {
  const start = verifier.reference.indexOf(`\n${heading}\n`);
  expect(start, heading).toBeGreaterThan(-1);
  const end = verifier.reference.indexOf("\n## ", start + 1);
  return verifier.reference.slice(start, end === -1 ? undefined : end);
}

describe("@aletha/verify-spring", () => {
  it("the Spring reference passes the verifier contract", () => {
    expect(verifierReferences([verifier], [])).toEqual({
      ok: true,
      files: [{ path: "references/spring.md", text: verifier.reference }],
    });
    expect(verifier.reference.split("\n", 1)[0]).toBe("# Spring");
    expect(verifier.reference).toMatch(/[^\n]\n$/);
    expect(verifier.reference.slice(0, 900)).toContain("driven with `aletha drive web`");
    for (const [heading, measured] of Object.entries(GUIDANCE)) {
      const text = section(heading);
      for (const guidance of measured) expect(text, heading).toContain(guidance);
    }
  });
});
