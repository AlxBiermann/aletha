import { describe, expect, it } from "vitest";
import { parsePorcelainZ, trustedAuthor, trustedMainRed } from "./github.mjs";

describe("parsePorcelainZ", () => {
  it("lists both sides of a rename", () => {
    const out = " M a.txt\0R  new.txt\0old.txt\0?? .aletha/evidence/3/P1.txt\0";
    const paths = ["a.txt", "new.txt", "old.txt", ".aletha/evidence/3/P1.txt"];
    expect(parsePorcelainZ(out)).toEqual(paths);
  });
});

describe("trusted main-red", () => {
  const labels = [{ name: "main-red" }];

  it("trusts a main-red issue the Actions bot filed (gh JSON and REST)", () => {
    expect(trustedMainRed({ labels, author: { is_bot: true, login: "app/github-actions" } })).toBe(
      true,
    );
    expect(trustedMainRed({ labels, user: { login: "github-actions[bot]", type: "Bot" } })).toBe(
      true,
    );
  });

  it("does not trust a self-labelled issue, another bot, or a CI issue without the label", () => {
    expect(trustedMainRed({ labels, author: { is_bot: false, login: "AlxBiermann" } })).toBe(false);
    expect(trustedMainRed({ labels, author: { is_bot: true, login: "app/dependabot" } })).toBe(
      false,
    );
    expect(trustedMainRed({ labels, author: { is_bot: false, login: "app/github-actions" } })).toBe(
      false,
    );
    expect(trustedMainRed({ labels })).toBe(false);
    expect(
      trustedMainRed({ labels: [], author: { is_bot: true, login: "app/github-actions" } }),
    ).toBe(false);
  });
});

describe("trusted ticket author", () => {
  const logins = ["AlxBiermann", "trellis-ai-workflow-agent[bot]"];
  const by = (author) => ({ number: 7, author });

  it("trusts the code owner in any case and the App in both spellings", () => {
    expect(trustedAuthor(by({ is_bot: false, login: "alxbiermann" }), logins)).toBe(true);
    expect(trustedAuthor(by({ login: "ALXBIERMANN" }), logins)).toBe(true);
    const app = { is_bot: true, login: "app/trellis-ai-workflow-agent" };
    expect(trustedAuthor(by(app), logins)).toBe(true);
    const rest = { user: { login: "trellis-ai-workflow-agent[bot]", type: "Bot" } };
    expect(trustedAuthor(rest, logins)).toBe(true);
  });

  it("rejects a stranger, another bot, the App's spelling without is_bot, and no author", () => {
    expect(trustedAuthor(by({ is_bot: false, login: "stranger" }), logins)).toBe(false);
    expect(trustedAuthor(by({ is_bot: true, login: "app/dependabot" }), logins)).toBe(false);
    const fake = { is_bot: false, login: "app/trellis-ai-workflow-agent" };
    expect(trustedAuthor(by(fake), logins)).toBe(false);
    expect(trustedAuthor({ number: 7 }, logins)).toBe(false);
    expect(trustedAuthor(by(null), logins)).toBe(false);
    expect(trustedAuthor(by({ login: "AlxBiermann" }), [])).toBe(false);
  });
});
