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
  it("lists Spring alongside JavaScript verifiers: four sorted files with their own texts", () => {
    const spring: Verifier = { id: "spring", reference: "# Spring\n\nOne jar.\n" };
    const angular: Verifier = { id: "angular", reference: "# Angular\n\nHashed names.\n" };
    expect(verifierReferences([spring, NEXT, ELECTRON, angular], TEMPLATE)).toEqual({
      ok: true,
      files: [
        { path: "references/angular.md", text: angular.reference },
        { path: "references/electron.md", text: ELECTRON.reference },
        { path: "references/next.md", text: NEXT.reference },
        { path: "references/spring.md", text: spring.reference },
      ],
    });
  });

  // Build tools, a language and the two stacks of web.md are no verifier ids.
  it.each(["maven", "gradle", "java", "node", "vite-react", "Spring", "quarkus", "../spring"])(
    "holds the closed Spring verifier contract against the id %s",
    (id) => {
      const other = { id, reference: "# Spring\n" } as unknown as Verifier;
      const result = verifierReferences([other, NEXT], TEMPLATE);
      expect(result.ok ? [] : result.problems).toEqual([
        expect.stringMatching(new RegExp(`^verifier ${id.replaceAll(".", "\\.")}: id: `)),
      ]);
    },
  );

  it.each([
    [{ reference: "Spring\n" }, "reference: the first line is not a title"],
    [{ reference: "# Spring" }, "reference: does not end in exactly one newline"],
    [{ driver: "drive.mjs" }, '(root): Unrecognized key: "driver"'],
  ])("holds the closed Spring verifier contract against %j", (change, problem) => {
    const spring = { id: "spring", reference: "# Spring\n", ...change } as unknown as Verifier;
    const result = verifierReferences([spring, NEXT], TEMPLATE);
    expect(result.ok ? [] : result.problems).toEqual([
      expect.stringContaining(`verifier spring: ${problem}`),
    ]);
  });
});
