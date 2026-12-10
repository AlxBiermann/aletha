import { verifierReferences } from "@aletha/core";
import { describe, expect, it } from "vitest";
import { verifier } from "./index.ts";

describe("@aletha/verify-electron", () => {
  it("the Electron reference passes the verifier contract", () => {
    expect(verifierReferences([verifier], [])).toEqual({
      ok: true,
      files: [{ path: "references/electron.md", text: verifier.reference }],
    });
    expect(verifier.reference.split("\n", 1)[0]).toBe("# Electron");
  });
});
