import { verifierReferences } from "@aletha/core";
import { describe, expect, it } from "vitest";
import { verifier } from "./index.ts";

describe("@aletha/verify-next", () => {
  it("the Next.js reference passes the verifier contract", () => {
    expect(verifierReferences([verifier], [])).toEqual({
      ok: true,
      files: [{ path: "references/next.md", text: verifier.reference }],
    });
    expect(verifier.reference.split("\n", 1)[0]).toBe("# Next.js");
  });
});
