import { describe, expect, it } from "vitest";
import { Refusal } from "../github.mjs";
import { newTicket } from "./new.mjs";

describe("rerun safety", () => {
  const status = { field: "Status", name: "Ready" };
  const size = { field: "Size", name: "S" };

  function newOps(existing, { failOn = null, existingStatus = null } = {}) {
    const calls = [];
    const step = (name, result) => (arg) => {
      calls.push(arg === undefined ? name : `${name} ${typeof arg === "object" ? arg.name : arg}`);
      if (failOn === name) throw new Refusal(`${name} failed`, "check gh auth status");
      return result;
    };
    const ops = {
      findOpenIssue: step("find", existing),
      itemStatus: () => existingStatus,
      createIssue: step("create", { number: 12, url: "https://x/issues/12" }),
      addItem: step("item-add", "ITEM"),
      set: (itemId, option) => step("set")(option),
      settle: step("settle"),
      ensureStatus: (n, url, option) => step("ensure")(option),
      itemAddCommand: (url) => `gh project item-add 1 --owner o --url ${url}`,
      say: (text) => calls.push(`say ${text}`),
    };
    return { ops, calls };
  }

  function refusal(fn) {
    try {
      fn();
    } catch (error) {
      if (error instanceof Refusal) return error;
      throw error;
    }
    throw new Error("expected a refusal");
  }

  it("new with an open issue of the same title reuses it and never creates", () => {
    for (const existingStatus of [null, "Backlog", "Ready"]) {
      const { ops, calls } = newOps({ number: 7, url: "https://x/issues/7" }, { existingStatus });
      const n = newTicket({ title: "t", fieldOptions: [size], statusOption: status }, ops);
      expect(n).toBe(7);
      expect(calls.some((c) => c.startsWith("create"))).toBe(false);
      expect(calls).toEqual([
        "find t",
        "say new: #7 has this title and is open; reusing it (body, labels, milestone unchanged)",
        "item-add https://x/issues/7",
        "set S",
        "set Ready",
        "settle",
        "ensure Ready",
      ]);
    }
  });

  it("new refuses to reuse a same-title issue that is in work and changes nothing", () => {
    for (const existingStatus of ["In progress", "In review", "Done"]) {
      const { ops, calls } = newOps({ number: 7, url: "https://x/issues/7" }, { existingStatus });
      const error = refusal(() =>
        newTicket({ title: "t", fieldOptions: [size], statusOption: status }, ops),
      );
      expect(error.message).toBe(
        `#7 has this title and is ${existingStatus}; new does not touch a ticket in work`,
      );
      expect(calls).toEqual(["find t"]);
    }
  });

  it("new without one creates the issue once", () => {
    const { ops, calls } = newOps(null);
    expect(newTicket({ title: "t", fieldOptions: [], statusOption: status }, ops)).toBe(12);
    expect(calls.filter((c) => c === "create")).toHaveLength(1);
  });

  it("a board failure after creation names the issue and the item-add command", () => {
    const { ops } = newOps(null, { failOn: "item-add" });
    const error = refusal(() =>
      newTicket({ title: "t", fieldOptions: [], statusOption: status }, ops),
    );
    expect(error.message).toBe("#12 created, not on board:\nitem-add failed");
    expect(error.next).toContain("check gh auth status; then run the same new command again");
    expect(error.next).toContain("gh project item-add 1 --owner o --url https://x/issues/12");
  });

  it("a field failure after item-add says the issue is on the board", () => {
    const { ops } = newOps({ number: 7, url: "https://x/issues/7" }, { failOn: "set" });
    const error = refusal(() =>
      newTicket({ title: "t", fieldOptions: [size], statusOption: status }, ops),
    );
    expect(error.message).toBe("#7 reused, on board, fields not set:\nset failed");
  });

  it("new lets an unexpected error through unchanged", () => {
    const { ops } = newOps(null);
    ops.addItem = () => {
      throw new TypeError("bug");
    };
    expect(() => newTicket({ title: "t", fieldOptions: [], statusOption: status }, ops)).toThrow(
      TypeError,
    );
  });
});
