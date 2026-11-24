import { describe, expect, it } from "vitest";
import { changeKey, fileEntry, fileHunks, hunkText, isBinary, staleReason } from "./change-key.ts";
import type { BlobReader, ChangeSide } from "./change-key.ts";

// The pure half of the change key; that it equals Stage 0's on real git histories is pinned by
// `packages/cli/src/evidence/change-key.test.ts`. A transparent "hash" shows each preimage.
const sha = (text: string) => `sha(${text})`;
const side = (mode: string, oid: string): ChangeSide => ({ mode, oid });
const text = (rows: readonly string[]) => `${rows.join("\n")}\n`;

describe("hunkText", () => {
  const base = text(["a", "b", "c", "x", "a", "b", "c", "d"]);
  const diff = [
    "diff --git a/x b/x",
    "index 1111111..2222222 100644",
    "--- a/x",
    "+++ b/x",
    "@@ -5,3 +5,3 @@ function f() {",
    " a",
    "-b",
    "+b ",
    " c",
    "@@ -8 +8 @@",
    "-d",
    "\\ No newline at end of file",
    "+e",
    "",
  ].join("\n");

  it("drops line numbers and function names, keeps whitespace, and numbers the place", () => {
    // The first hunk's old side (a, b, c) occurs twice; the hunk is at the second place.
    expect(hunkText(diff, base)).toBe(
      [
        "@@ 1",
        " a",
        "-b",
        "+b ",
        " c",
        "@@ 0",
        "-d",
        "\\ No newline at end of file",
        "+e",
        "",
      ].join("\n"),
    );
    expect(hunkText(diff.replace("@@ -5,3 +5,3", "@@ -1,3 +1,3"), base)).toMatch(/^@@ 0\n/);
  });

  it("is empty without a hunk and -1 for a hunk whose old side is not where it says", () => {
    expect(hunkText("diff --git a/x b/x\nold mode 100644\nnew mode 100755\n", base)).toBe("");
    expect(hunkText("@@ -2,1 +2,1 @@\n-zzz\n+y\n", base)).toBe("@@ -1\n-zzz\n+y\n");
  });
});

describe("isBinary", () => {
  it("is true for a NUL byte or a replaced invalid byte, false for text", () => {
    expect(isBinary("a\0b")).toBe(true);
    expect(isBinary("caf\uFFFD x\n")).toBe(true);
    expect(isBinary("a\nb\n")).toBe(false);
  });
});

describe("fileHunks", () => {
  const blobs: Record<string, string> = { t1: "a\n", t2: "b\n", bin: "\0" };
  const asked: string[] = [];
  const reader: BlobReader = {
    blob: (oid) => {
      asked.push(oid);
      return blobs[oid] ?? "";
    },
    diff: (from, to) => `@@ -1 +1 @@\n-${blobs[from] ?? ""}+${blobs[to] ?? ""}`,
  };

  it("diffs two regular text blobs; nothing else", () => {
    expect(fileHunks(side("100644", "t1"), side("100755", "t2"), reader)).toBe("@@ 0\n-a\n+b\n");
    expect(fileHunks(side("100644", "t1"), side("100755", "t1"), reader)).toBe("");
    expect(fileHunks(side("100644", "t1"), side("100644", "bin"), reader)).toBeNull();
    expect(fileHunks(side("100644", "bin"), side("100644", "t1"), reader)).toBeNull();
    expect(fileHunks(side("120000", "t1"), side("100644", "t2"), reader)).toBeNull();
    expect(fileHunks(side("100644", "t1"), side("160000", "t2"), reader)).toBeNull();
    expect(fileHunks(null, side("100644", "t2"), reader)).toBeNull();
    expect(fileHunks(side("100644", "t1"), null, reader)).toBeNull();
    // Only the text pairs and the binary pairs read their blobs.
    expect(asked).toEqual(["t1", "t2", "t1", "bin", "bin"]);
  });
});

describe("fileEntry and changeKey", () => {
  const file = (path: string, before: ChangeSide | null, after: ChangeSide | null) => ({
    path,
    before,
    after,
    hunks: null,
  });

  it("keys an added, deleted, whole and text file by the sides the entry names", () => {
    expect(fileEntry(file("a", null, side("100644", "1")), sha)).toBe("add 100644 1");
    expect(fileEntry(file("a", side("100644", "1"), null), sha)).toBe("delete 100644 1");
    expect(fileEntry(file("a", null, null), sha)).toBe("absent");
    expect(fileEntry(file("a", side("100644", "1"), side("120000", "2")), sha)).toBe(
      "whole 100644 1 120000 2",
    );
    const text = { ...file("a", side("100644", "1"), side("100755", "2")), hunks: "@@ 0\n-a\n+b" };
    expect(fileEntry(text, sha)).toBe("diff 100644 100755 sha(@@ 0\n-a\n+b)");
  });

  it("hashes one line per file sorted by UTF-16 code units, and nothing for no file", () => {
    const files = [
      file("b", null, side("100644", "2")),
      file("ä", null, side("100644", "3")),
      file("B", side("100644", "1"), null),
    ];
    expect(changeKey(files, sha)).toBe(
      "sha(B\0delete 100644 1\nb\0add 100644 2\nä\0add 100644 3\n)",
    );
    expect(changeKey([], sha)).toBe("sha()");
  });
});

describe("staleReason", () => {
  it("is null for the current key and names why otherwise", () => {
    expect(staleReason("k", "k")).toBeNull();
    expect(staleReason(undefined, "k")).toBe("recorded without changeHash");
    expect(staleReason("old", "k")).toBe(
      "the branch's own change differs from when it ran (its edit, or a merge of main inside or within 3 lines of its hunks; changeHash differs)",
    );
  });
});
