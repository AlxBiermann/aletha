import { describe, expect, it } from "vitest";
import { parsePorcelainZ, trustedMainRed } from "./github.mjs";

describe("parsePorcelainZ", () => {
  it("lists both sides of a rename", () => {
    const out = " M a.txt\0R  new.txt\0old.txt\0?? .trellis/evidence/3/P1.txt\0";
    const paths = ["a.txt", "new.txt", "old.txt", ".trellis/evidence/3/P1.txt"];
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
