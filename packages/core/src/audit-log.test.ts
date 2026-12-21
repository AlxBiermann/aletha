import { describe, expect, it } from "vitest";
import {
  AuditLogError,
  auditCsv,
  auditLine,
  auditPath,
  auditText,
  parseAuditLog,
} from "./index.ts";
import type { AuditEntry } from "./index.ts";

const ENTRY: AuditEntry = {
  schema: 1,
  at: "2026-12-22T10:00:00.000Z",
  run: "123.1",
  automation: "maps",
  action: "agent-run",
  subject: "#12",
  head: "a".repeat(40),
  level: null,
  policy: "b".repeat(64),
  outcome: "done",
  reason: "agent run passed the gate",
  tokens: 1200,
};

function issuesOf(run: () => unknown): readonly string[] {
  try {
    run();
  } catch (error) {
    if (error instanceof AuditLogError) return error.issues;
    throw error;
  }
  return [];
}

describe("the audit log refuses", () => {
  it.each<[string, object, string]>([
    ["a line break in the reason", { reason: "one\ntwo" }, "reason"],
    ["an escape sequence", { reason: "\u001b[2J" }, "reason"],
    ["a text direction override", { reason: "ok \u202e ko" }, "reason"],
    ["a line separator", { reason: "one\u2028two" }, "reason"],
    ["an empty reason", { reason: "" }, "reason"],
    ["a reason over 300 characters", { reason: "x".repeat(301) }, "reason"],
    ["an unknown action", { action: "deploy" }, "action"],
    ["an unknown automation", { automation: "deploy" }, "automation"],
    ["an unknown key", { title: "text of a pull request" }, "title"],
    ["a branch as subject", { subject: "main" }, "subject"],
    ["a short commit", { head: "abc123" }, "head"],
    ["a run without its attempt", { run: "123" }, "run"],
    ["a local time", { at: "2026-12-22T10:00:00+01:00" }, "at"],
    ["tokens before the run ended", { outcome: "intended" }, "tokens"],
    ["tokens of another action", { action: "merge" }, "tokens"],
  ])("%s, at its key", (_name, change, key) => {
    const entry = { ...ENTRY, ...change } as AuditEntry;
    const written = issuesOf(() => auditLine(entry));
    expect(written.map((issue) => issue.split(": ")[0])).toEqual([key]);
    const text = `${auditLine(ENTRY)}${JSON.stringify(entry)}\n`;
    expect(issuesOf(() => parseAuditLog(text))).toEqual(written.map((issue) => `line 2: ${issue}`));
  });

  it("the whole text for one line that is not JSON", () => {
    expect(issuesOf(() => parseAuditLog(`${auditLine(ENTRY)}{"schema":1\n`))).toEqual([
      "line 2: not JSON",
    ]);
  });
});

describe("the audit log", () => {
  it("reads back what it writes, in the order written", () => {
    const { tokens: _tokens, ...rest } = ENTRY;
    const intended: AuditEntry = { ...rest, outcome: "intended" };
    expect(parseAuditLog(auditLine(intended) + auditLine(ENTRY))).toEqual([intended, ENTRY]);
    expect(parseAuditLog("")).toEqual([]);
  });

  it("belongs to the month of the line in UTC", () => {
    expect(auditPath("2026-12-31T23:59:59.999Z")).toBe("audit/2026-12.jsonl");
    expect(auditPath("2027-01-01T00:00:00.000Z")).toBe("audit/2027-01.jsonl");
  });

  it("prints one row per entry with an empty cell for what is not known", () => {
    const { tokens: _tokens, ...unmeasured } = ENTRY;
    const [head, row] = auditCsv([{ ...unmeasured, reason: 'a "b", c' }]).split("\n");
    expect(head).toBe("at,run,automation,action,subject,head,level,policy,outcome,reason,tokens");
    expect(row).toBe(
      `2026-12-22T10:00:00.000Z,123.1,maps,agent-run,#12,${"a".repeat(40)},,${"b".repeat(64)},done,"a ""b"", c",`,
    );
    expect(auditText([ENTRY])).toBe(
      "2026-12-22T10:00:00.000Z maps agent-run #12 done: agent run passed the gate (1200 tokens)\n",
    );
  });
});
