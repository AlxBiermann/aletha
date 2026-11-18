import { describe, expect, it } from "vitest";
import { proofEnv } from "./proof.ts";

describe("proofEnv", () => {
  it("drops every GitHub token, turns colour off, and sets CI and the evidence-run marker", () => {
    const env = proofEnv({
      PATH: "/bin",
      GH_TOKEN: "a",
      GITHUB_TOKEN: "b",
      GH_ENTERPRISE_TOKEN: "c",
      GITHUB_ENTERPRISE_TOKEN: "d",
      FORCE_COLOR: "3",
      NO_COLOR: "",
      CI: "",
    });
    expect(env).toEqual({
      PATH: "/bin",
      NO_COLOR: "1",
      FORCE_COLOR: "0",
      CI: "1",
      TRELLIS_EVIDENCE_RUN: "1",
    });
  });
});
