import { describe, expect, it } from "vitest";
import { verifierReferences } from "./index.ts";
import type { Verifier } from "./index.ts";

const NEXT: Verifier = { id: "next", reference: "# Next.js\n\nRoutes live in `app/`.\n" };
const ELECTRON: Verifier = { id: "electron", reference: "# Electron\n\nTwo processes.\n" };
const TEMPLATE = ["SKILL.md", "references/web.md", "references/no-driver.md"];

describe("verifierReferences", () => {
  it("lists the reference of each verifier, sorted by path", () => {
    expect(verifierReferences([NEXT, ELECTRON], TEMPLATE)).toEqual({
      ok: true,
      files: [
        { path: "references/electron.md", text: ELECTRON.reference },
        { path: "references/next.md", text: NEXT.reference },
      ],
    });
  });

  it("refuses a verifier listed twice", () => {
    expect(verifierReferences([NEXT, ELECTRON, NEXT], TEMPLATE)).toEqual({
      ok: false,
      problems: ["verifier next is listed twice"],
    });
  });

  it("refuses a reference without its heading, or without exactly one final newline", () => {
    const untitled: Verifier = { id: "next", reference: "Next.js\n" };
    const unterminated: Verifier = { id: "electron", reference: "# Electron" };
    const padded: Verifier = { id: "angular", reference: "# Angular\n\n" };
    const result = verifierReferences([untitled, unterminated, padded], TEMPLATE);
    expect(result).toEqual({
      ok: false,
      problems: [
        "verifier next: reference: the first line is not a title `# <title>`",
        "verifier electron: reference: does not end in exactly one newline",
        "verifier angular: reference: does not end in exactly one newline",
      ],
    });
  });

  it("refuses a reference the template already holds", () => {
    const result = verifierReferences([ELECTRON, NEXT], [...TEMPLATE, "references/next.md"]);
    expect(result).toEqual({
      ok: false,
      problems: ["verifier next: references/next.md is also a file of the generator template"],
    });
  });

  it("refuses an id that is no verifier stack and a key the contract does not know", () => {
    const unknown = { id: "foo", reference: NEXT.reference } as unknown as Verifier;
    const viteReact = { id: "vite-react", reference: NEXT.reference } as unknown as Verifier;
    const extra = { ...ELECTRON, driver: "drive.mjs" } as unknown as Verifier;
    const result = verifierReferences([unknown, viteReact, extra], TEMPLATE);
    expect(result.ok ? [] : result.problems).toEqual([
      expect.stringMatching(/^verifier foo: id: .*"next"/),
      expect.stringMatching(/^verifier vite-react: id: /),
      expect.stringMatching(/^verifier electron: \(root\): .*driver/),
    ]);
  });
});
