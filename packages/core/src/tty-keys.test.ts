import { expect, it } from "vitest";
import { ttyKeyBytes } from "./tty-keys.ts";

it("gives a key its bytes in both cursor modes, and refuses an unknown name", () => {
  expect(ttyKeyBytes("ArrowDown")).toEqual({ normal: "\u001b[B", application: "\u001bOB" });
  expect(ttyKeyBytes("Ctrl-C")?.normal).toBe("\u0003");
  expect(ttyKeyBytes("ä")?.normal).toBe("ä");
  expect(["Return", "Ctrl-1", "", "\n", "toString"].map(ttyKeyBytes)).toEqual([
    null,
    null,
    null,
    null,
    null,
  ]);
});
