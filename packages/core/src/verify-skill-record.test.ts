import { describe, expect, it } from "vitest";
import {
  formatVerifyRunRecord,
  lintVerifyRecords,
  setVerifyMapStatus,
  verifyRecordFiles,
  verifyRecordMapText,
  verifyRecordProblem,
  verifyRunRecordSchema,
} from "./index.ts";
import type { VerifyRecordCheck, VerifyRunRecord } from "./index.ts";

const MAP = [
  "---",
  "covers:",
  '  - "app/**"',
  "last_verified: 2026-11-20",
  "status: draft",
  "---",
  "",
  "# counter",
  "",
  "status: this body line is no frontmatter key",
  "last_verified: neither is this one",
  "",
].join("\n");

const HASH = {
  app: "a".repeat(64),
  driver: "b".repeat(64),
  map: "c".repeat(64),
};

const HASHES = {
  "app.mjs": HASH.app,
  "drivers/counter.mjs": HASH.driver,
  "features/counter.md": HASH.map,
};

const RECORD: VerifyRunRecord = {
  schema: 1,
  feature: "counter",
  verdict: "ok",
  date: "2026-11-24",
  trellis: "0.0.0",
  files: HASHES,
};

/** A check of `counter` whose record is `RECORD` with `change` applied, as text. */
function check(change: Record<string, unknown> = {}, extra: Partial<VerifyRecordCheck> = {}) {
  return {
    id: "counter",
    lastVerified: "2026-11-24",
    record: JSON.stringify({ ...RECORD, ...change }),
    hashes: HASHES,
    ...extra,
  };
}

describe("verifyRunRecordSchema", () => {
  it("accepts the record --record writes", () => {
    expect(verifyRunRecordSchema.parse(RECORD)).toEqual(RECORD);
  });

  it.each([
    ["a failed verdict", { verdict: "failed" }],
    ["an unknown key", { extra: true }],
    ["a hash that is not sha256 hex", { files: { "app.mjs": "ABC" } }],
    ["a hash in uppercase hex", { files: { "app.mjs": "A".repeat(64) } }],
    ["a hash one digit short", { files: { "app.mjs": "a".repeat(63) } }],
    ["a date that is not ISO", { date: "24.11.2026" }],
    ["another schema version", { schema: 2 }],
    ["an empty CLI version", { trellis: "" }],
    ["a missing feature", { feature: undefined }],
  ])("refuses %s", (_label, change) => {
    expect(verifyRunRecordSchema.safeParse({ ...RECORD, ...change }).success).toBe(false);
  });
});

describe("verifyRecordFiles", () => {
  it("binds app.mjs, the driver and the map, not SKILL.md", () => {
    expect(verifyRecordFiles("counter")).toEqual([
      "app.mjs",
      "drivers/counter.mjs",
      "features/counter.md",
    ]);
  });
});

describe("verifyRecordMapText", () => {
  it("leaves out only the frontmatter lines of status and last_verified", () => {
    const lines = MAP.split("\n");
    expect(verifyRecordMapText(MAP)).toBe(lines.filter((_, i) => i !== 3 && i !== 4).join("\n"));
  });

  it("is the same for any status and date, and differs for any other change", () => {
    const verified = setVerifyMapStatus(MAP, "verified", "2026-11-24") ?? "";
    expect(verifyRecordMapText(verified)).toBe(verifyRecordMapText(MAP));
    expect(verifyRecordMapText(MAP.replace("# counter", "# counter!"))).not.toBe(
      verifyRecordMapText(MAP),
    );
  });
});

describe("setVerifyMapStatus", () => {
  it("sets status and last_verified and keeps every other byte", () => {
    const expected = MAP.replace(
      "last_verified: 2026-11-20\nstatus: draft",
      ["last_verified: 2026-11-24", "status: verified"].join("\n"),
    );
    expect(setVerifyMapStatus(MAP, "verified", "2026-11-24")).toBe(expected);
  });

  it("leaves last_verified alone without a date, and keeps CRLF line ends", () => {
    const crlf = MAP.replace("status: draft", "status: verified").replaceAll("\n", "\r\n");
    expect(setVerifyMapStatus(crlf, "draft", null)).toBe(MAP.replaceAll("\n", "\r\n"));
  });

  it("returns null for a frontmatter without a status line", () => {
    expect(setVerifyMapStatus(MAP.replace("status: draft\n", ""), "draft", null)).toBeNull();
  });
});

describe("formatVerifyRunRecord", () => {
  it("writes two-space JSON with a final newline and the files sorted", () => {
    const files = { "features/counter.md": HASH.map, "app.mjs": HASH.app };
    const text = formatVerifyRunRecord({ ...RECORD, files });
    expect(text.endsWith("}\n")).toBe(true);
    expect(Object.keys((JSON.parse(text) as VerifyRunRecord).files)).toEqual([
      "app.mjs",
      "features/counter.md",
    ]);
  });
});

describe("verifyRecordProblem", () => {
  it("accepts a record of the feature with the map's date and the current hashes", () => {
    expect(verifyRecordProblem(check())).toBeNull();
  });

  it.each<[string, VerifyRecordCheck, string]>([
    ["no record", check({}, { record: undefined }), "no record features/counter.run.json"],
    [
      "a record that is no JSON",
      check({}, { record: "{" }),
      "features/counter.run.json is not valid JSON",
    ],
    [
      "a record with a failing verdict",
      check({ verdict: "failed" }),
      'features/counter.run.json is not a valid record: verdict: must be "ok": only a passing run is recorded',
    ],
    [
      "a record for another feature",
      check({ feature: "other" }),
      'the record is for feature "other"',
    ],
    [
      "a date other than last_verified",
      check({}, { lastVerified: "2026-11-23" }),
      "the record's date 2026-11-24 is not last_verified 2026-11-23",
    ],
    [
      "a record naming other files",
      check({ files: { "app.mjs": HASH.app } }),
      "the record names app.mjs, not app.mjs, drivers/counter.mjs, features/counter.md",
    ],
    [
      "a file changed since the run",
      check({}, { hashes: { ...HASHES, "drivers/counter.mjs": "d".repeat(64) } }),
      "changed since the recorded run: drivers/counter.mjs",
    ],
    [
      "a file missing or unreadable since the run",
      check({}, { hashes: { ...HASHES, "app.mjs": null } }),
      "missing or unreadable since the recorded run: app.mjs",
    ],
    [
      "a record that cannot be read",
      check({}, { record: undefined, unreadable: "EACCES" }),
      "features/counter.run.json cannot be read: EACCES",
    ],
  ])("refuses %s", (_label, input, reason) => {
    expect(verifyRecordProblem(input)).toBe(reason);
  });
});

describe("lintVerifyRecords", () => {
  const verifiedMap = setVerifyMapStatus(MAP, "verified", "2026-11-24") ?? "";
  const record = JSON.stringify(RECORD);

  it("counts a verified map with a matching record and ignores records of drafts and stale maps", () => {
    const lint = lintVerifyRecords({
      features: [
        { id: "counter", status: "verified", mapText: verifiedMap },
        { id: "draft", status: "draft", mapText: MAP },
        { id: "old", status: "stale", mapText: MAP.replace("status: draft", "status: stale") },
      ],
      recordFiles: [
        "features/counter.run.json",
        "features/draft.run.json",
        "features/old.run.json",
      ],
      records: { "features/counter.run.json": record },
      unreadable: { "features/old.run.json": "EACCES" },
      hashes: HASHES,
    });
    expect(lint).toEqual({ verified: ["counter"], unrecorded: [], findings: [] });
  });

  it("reports a verified map without a matching record at its status line, and an orphan record", () => {
    const lint = lintVerifyRecords({
      features: [{ id: "counter", status: "verified", mapText: verifiedMap }],
      recordFiles: ["features/gone.run.json"],
      records: {},
      unreadable: {},
      hashes: HASHES,
    });
    expect(lint).toEqual({
      verified: [],
      unrecorded: ["counter"],
      findings: [
        {
          file: "features/counter.md",
          line: 5,
          message:
            "status verified without a recorded passing run of these files (no record features/counter.run.json); run trellis verify drive counter --record",
        },
        {
          file: "features/gone.run.json",
          line: null,
          message:
            "a run record without its feature map features/gone.md; remove the record or restore the map",
        },
      ],
    });
  });
});
