import { describe, expect, it } from "vitest";
import { parseSessionStart, sessionStartPath } from "./index.ts";

const FINGERPRINT = "a".repeat(64);

describe("parseSessionStart", () => {
  it("reads a record with a session id and a 64-hex fingerprint", () => {
    const text = JSON.stringify({ session: "s-1", fingerprint: FINGERPRINT });
    expect(parseSessionStart(text, "s-1")).toEqual({ session: "s-1", fingerprint: FINGERPRINT });
  });

  it("reads the record of another session id as none", () => {
    const text = JSON.stringify({ session: "s-other", fingerprint: FINGERPRINT });
    expect(parseSessionStart(text, "s-1")).toBeNull();
  });

  it("reads content that is not JSON as no record", () => {
    for (const text of ["", "not json", '{"session":"s-1",']) {
      expect(parseSessionStart(text, "s-1")).toBeNull();
    }
  });

  it("reads a record that lacks a field, or is no object, as none", () => {
    for (const value of [
      { session: "s-1" },
      { fingerprint: FINGERPRINT },
      { session: "", fingerprint: FINGERPRINT },
      { session: 7, fingerprint: FINGERPRINT },
      [],
      null,
      "s-1",
    ]) {
      expect(parseSessionStart(JSON.stringify(value), "s-1")).toBeNull();
    }
  });

  it("reads a fingerprint that is not 64 lowercase hex characters as no record", () => {
    for (const fingerprint of ["a".repeat(63), "a".repeat(65), "A".repeat(64), "g".repeat(64)]) {
      expect(parseSessionStart(JSON.stringify({ session: "s-1", fingerprint }), "s-1")).toBeNull();
    }
  });
});

describe("sessionStartPath", () => {
  it("names the record by the hash of the session id under the per-worktree cache", () => {
    const hashes: string[] = [];
    const fake = (text: string) => {
      hashes.push(text);
      return "f".repeat(64);
    };
    expect(sessionStartPath("../../etc/passwd", fake)).toBe(
      `.aletha/.cache/sessions/${"f".repeat(64)}.json`,
    );
    expect(hashes).toEqual(["../../etc/passwd"]);
  });
});
