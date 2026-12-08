import { describe, expect, it } from "vitest";
import { lineDiff } from "./index.ts";

const names = { from: "a/file", to: "b/file" };

/** `diff -u`'s output for the two texts, without its two header lines. */
function hunks(before: string, after: string): string[] {
  return lineDiff(before, after, names).split("\n").slice(2, -1);
}

function numbered(count: number, change: (line: number) => string = String): string {
  return Array.from({ length: count }, (_, index) => `${change(index + 1)}\n`).join("");
}

/** `before` with the diff's hunks applied, and how many lines they remove and add. */
function applied(before: string, diff: string): { text: string; edits: number } {
  const lines = before.split("\n").slice(0, -1);
  const out: string[] = [];
  let next = 0;
  let edits = 0;
  for (const line of diff.split("\n").slice(2, -1)) {
    const header = /^@@ -(\d+)(?:,(\d+))? /.exec(line);
    if (header !== null) {
      const start = Number(header[1]) - (header[2] === "0" ? 0 : 1);
      out.push(...lines.slice(next, start));
      next = start;
    } else if (line.startsWith("+")) {
      out.push(line.slice(1));
      edits += 1;
    } else {
      if (line.startsWith(" ")) out.push(line.slice(1));
      next += 1;
      edits += Number(line.startsWith("-"));
    }
  }
  out.push(...lines.slice(next));
  return { text: out.map((line) => `${line}\n`).join(""), edits };
}

/** The length of the longest common subsequence of two line lists, by the textbook table. */
function commonLength(a: readonly string[], b: readonly string[]): number {
  let row = new Array<number>(b.length + 1).fill(0);
  for (const line of a) {
    const next = [0];
    for (const [j, other] of b.entries()) {
      next.push(line === other ? (row[j] ?? 0) + 1 : Math.max(row[j + 1] ?? 0, next[j] ?? 0));
    }
    row = next;
  }
  return row[b.length] ?? 0;
}

describe("lineDiff hunks", () => {
  it("is empty for equal texts, empty ones too", () => {
    expect(lineDiff("a\nb\n", "a\nb\n", names)).toBe("");
    expect(lineDiff("", "", names)).toBe("");
  });

  it("prints a changed line between its context under the names, as diff -u does", () => {
    expect(lineDiff("a\nb\nc\n", "a\nB\nc\n", names)).toBe(
      "--- a/file\n+++ b/file\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n",
    );
  });

  it("numbers an added and a removed line as diff -u does, one line without a count", () => {
    expect(hunks("x\nz\n", "x\ny\nz\n")).toEqual(["@@ -1,2 +1,3 @@", " x", "+y", " z"]);
    expect(hunks("x\na\n", "x\n")).toEqual(["@@ -1,2 +1 @@", " x", "-a"]);
    expect(hunks("a\n", "b\n")).toEqual(["@@ -1 +1 @@", "-a", "+b"]);
  });

  it("numbers an empty side from the line before the first, as diff -u does", () => {
    expect(hunks("", "a\nb\n")).toEqual(["@@ -0,0 +1,2 @@", "+a", "+b"]);
    expect(hunks("a\nb\n", "")).toEqual(["@@ -1,2 +0,0 @@", "-a", "-b"]);
  });

  it("puts removed lines before added ones and keeps a moved line as context", () => {
    expect(hunks("a\nb\nc\n", "c\nb\na\n")).toEqual([
      "@@ -1,3 +1,3 @@",
      "-a",
      "-b",
      " c",
      "+b",
      "+a",
    ]);
  });
});

describe("lineDiff context", () => {
  it("splits changes seven unchanged lines apart into two hunks", () => {
    const after = numbered(20, (line) => ({ 3: "X", 11: "Y" })[line] ?? String(line));
    expect(hunks(numbered(20), after)).toEqual([
      "@@ -1,6 +1,6 @@",
      ...[" 1", " 2", "-3", "+X", " 4", " 5", " 6"],
      "@@ -8,7 +8,7 @@",
      ...[" 8", " 9", " 10", "-11", "+Y", " 12", " 13", " 14"],
    ]);
  });

  it("joins changes six unchanged lines apart into one hunk", () => {
    const after = numbered(20, (line) => ({ 3: "X", 10: "Y" })[line] ?? String(line));
    const lines = hunks(numbered(20), after);
    expect(lines[0]).toBe("@@ -1,13 +1,13 @@");
    expect(lines.filter((line) => line.startsWith("@@"))).toHaveLength(1);
  });

  it("marks the last line of a text without a final newline, as git does", () => {
    expect(hunks("a\nb\nc\n", "a\nb")).toEqual([
      "@@ -1,3 +1,2 @@",
      " a",
      "-b",
      "-c",
      "+b",
      "\\ No newline at end of file",
    ]);
    expect(hunks("a\nb", "a\nb\n")).toEqual([
      "@@ -1,2 +1,2 @@",
      " a",
      "-b",
      "\\ No newline at end of file",
      "+b",
    ]);
    expect(hunks("a\nb", "A\nb")).toEqual([
      "@@ -1,2 +1,2 @@",
      "-a",
      "+A",
      " b",
      "\\ No newline at end of file",
    ]);
  });
});

describe("lineDiff unprintable", () => {
  it("escapes an ANSI escape, a tab and a bidi override in lines and names", () => {
    const diff = lineDiff("a\n", "\u001b[31mred\tx\u202egnp.exe\n", {
      from: "a/\u2066file",
      to: "b/file\u001b[0m",
    });
    expect(diff).toBe(
      "--- a/\\u{2066}file\n+++ b/file\\u{1b}[0m\n@@ -1 +1 @@\n-a\n+\\u{1b}[31mred\\u{9}x\\u{202e}gnp.exe\n",
    );
  });

  it("escapes the \\r of CRLF lines, a lone \\r and a line separator", () => {
    expect(hunks("a\r\nb\r\n", "a\r\nc\rd\u2028e\r\n")).toEqual([
      "@@ -1,2 +1,2 @@",
      " a\\u{d}",
      "-b\\u{d}",
      "+c\\u{d}d\\u{2028}e\\u{d}",
    ]);
  });

  it("tells a CRLF line from the same line with LF", () => {
    expect(hunks("a\nb\n", "a\r\nb\n")).toEqual(["@@ -1,2 +1,2 @@", "-a", "+a\\u{d}", " b"]);
  });

  it("leaves no raw control or format character in its output", () => {
    const hostile =
      "\u0000\u0007\u001b\u007f\u0085\u200b\u202a\u202b\u202c\u202d\u2067\u2068\u2069\u2029\r";
    const diff = lineDiff(`${hostile}\n`, `x${hostile}`, names);
    expect(diff.split("\n").slice(0, -1).join("")).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
  });
});

describe("lineDiff edits", () => {
  it("turns before into after with the fewest removed and added lines", () => {
    let seed = 7;
    const random = (): number => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647;
    };
    const text = (): string[] =>
      Array.from(
        { length: Math.floor(random() * 30) },
        () => "abcde"[Math.floor(random() * 5)] ?? "",
      );
    for (let round = 0; round < 300; round += 1) {
      const a = text();
      const b = text();
      const before = a.map((line) => `${line}\n`).join("");
      const after = b.map((line) => `${line}\n`).join("");
      const { text: rebuilt, edits } = applied(before, lineDiff(before, after, names));
      expect(rebuilt).toBe(after);
      expect(edits).toBe(a.length + b.length - 2 * commonLength(a, b));
    }
  });

  it("diffs two unrelated texts of 3000 lines each as every line removed and added", () => {
    const before = numbered(3000, (line) => `old ${String(line)}`);
    const after = numbered(3000, (line) => `new ${String(line)}`);
    const diff = lineDiff(before, after, names);
    expect(diff.split("\n").filter((line) => /^[-+][on]/.test(line))).toHaveLength(6000);
  });

  it("shows a part needing over 2000 edits replaced whole, still turning before into after", () => {
    const shared = (line: number): string | undefined =>
      line % 10 === 5 ? `shared ${String(line)}` : undefined;
    const before = numbered(3000, (line) => shared(line) ?? `old ${String(line)}`);
    const after = numbered(3000, (line) => shared(line) ?? `new ${String(line)}`);
    const { text, edits } = applied(before, lineDiff(before, after, names));
    expect(text).toBe(after);
    expect(edits).toBe(6000);
  });

  it("diffs a 5000-line text with scattered edits into one hunk per edit", () => {
    const before = numbered(5000);
    const after = numbered(5000, (line) =>
      line % 500 === 0 ? `changed ${String(line)}` : String(line),
    );
    expect(hunks(before, after).filter((line) => line.startsWith("@@"))).toHaveLength(10);
  });

  it("prints a hunk of 200000 added lines", () => {
    const lines = hunks("", "x\n".repeat(200_000));
    expect(lines[0]).toBe("@@ -0,0 +1,200000 @@");
    expect(lines.slice(1).filter((line) => line === "+x")).toHaveLength(200_000);
  });
});
