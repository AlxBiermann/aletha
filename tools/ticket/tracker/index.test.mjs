import { describe, expect, it } from "vitest";
import { Refusal } from "../github.mjs";
import { trackerFor } from "./index.mjs";

// The local tracker is the product's task store (local mode); the ticket tools stay on GitHub
// and refuse it before anything reads `board`, which a local policy may not have.
const localWithoutBoard = { schema: 1, tracker: { adapter: "local" } };

function refusal(fn) {
  try {
    fn();
  } catch (error) {
    if (error instanceof Refusal) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("the local tracker", () => {
  it("is refused by trackerFor by name, naming the adapters the ticket tools need", () => {
    const error = refusal(() => trackerFor(localWithoutBoard));
    expect(error.message).toBe(
      `tracker.adapter "local" is the product's task store (aletha task); tools/ticket.mjs needs github-labels or github-project`,
    );
    expect(error.next).toMatch(/github-labels or github-project/);
  });

  it("is refused even when the policy names a board", () => {
    const withBoard = { ...localWithoutBoard, board: { repo: "example/app" } };
    expect(refusal(() => trackerFor(withBoard)).message).toMatch(/^tracker\.adapter "local"/);
  });

  it("is refused when passed as the adapter name of a migration", () => {
    const labels = { schema: 1, board: { repo: "example/app" } };
    expect(refusal(() => trackerFor(labels, "local")).message).toMatch(/^tracker\.adapter "local"/);
  });
});
