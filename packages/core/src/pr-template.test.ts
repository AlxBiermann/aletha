import { describe, expect, it } from "vitest";
import { renderPullRequestTemplate } from "./index.ts";

const text = renderPullRequestTemplate({ cli: " pnpm exec aletha " });

describe("the pull-request template", () => {
  it("renders the template the same for the same input, with the repository's CLI line", () => {
    expect(renderPullRequestTemplate({ cli: "pnpm exec aletha" })).toBe(text);
    expect(text).toContain("`pnpm exec aletha evidence summary`");
    expect(text).toContain('pnpm exec aletha evidence run <P-id> "<claim>" -- <command>');
    expect(text).toContain("once the workflow of `pnpm exec aletha gate workflow` runs here:");
    expect(text).toContain("| pnpm exec aletha gate protected-paths --files-from /dev/stdin");
  });

  it("renders the template without a checkbox and with its guidance hidden from the pull request", () => {
    expect(text).not.toMatch(/\[[ x]\]/i);
    const shown = text.replaceAll(/<!--[^]*?-->/g, "").trim();
    expect(shown.split(/\n+/)).toEqual([
      "## Goal",
      "## Proof",
      "## Protected paths",
      "## Look here first",
    ]);
  });
});
