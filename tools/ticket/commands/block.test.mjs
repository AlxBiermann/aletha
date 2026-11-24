import { describe, expect, it } from "vitest";
import { blockTicket } from "./block.mjs";

describe("rerun safety", () => {
  function blockOps(lastComment) {
    const calls = [];
    const comments = lastComment === null ? [] : [lastComment];
    const ops = {
      addLabel: () => calls.push("label"),
      setStatus: () => calls.push("status"),
      writeMarker: () => calls.push("marker"),
      lastComment: () => comments.at(-1) ?? null,
      postComment: (text) => {
        calls.push("comment");
        comments.push(text);
      },
    };
    return { ops, calls };
  }

  it("block sets the label and status before the comment", () => {
    const { ops, calls } = blockOps(null);
    expect(blockTicket("question\n", ops)).toBe(true);
    expect(calls).toEqual(["label", "status", "marker", "comment"]);
  });

  it("a second block with the same question posts no second comment", () => {
    const { ops, calls } = blockOps(null);
    blockTicket("question\n", ops);
    expect(blockTicket("question\n", ops)).toBe(false);
    expect(calls.filter((c) => c === "comment")).toHaveLength(1);
    expect(calls.slice(4)).toEqual(["label", "status", "marker"]);
  });

  it("block with a different last comment posts the comment", () => {
    const { ops, calls } = blockOps("an answer from a human");
    expect(blockTicket("question\n", ops)).toBe(true);
    expect(calls).toContain("comment");
  });
});
