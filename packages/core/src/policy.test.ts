import { describe, expect, it } from "vitest";
import { PolicyError, parsePolicy } from "./index.ts";

// Acceptance and rejection per constraint, and the real `.aletha/policy.json`, are pinned by the
// shared cases in `fixtures/policy/cases/` (`packages/cli/src/policy/policy-cases.test.ts`; core
// stays pure, so it reads no files). This file also covers decisionModel until the Stage 0 twin.
const policy = {
  schema: 1,
  board: { owner: "example", number: 1, repo: "example/app" },
  branchPrefix: "agent/",
  wip: { maxInProgress: 1 },
  protectedPaths: ["tools/**"],
  autoMerge: {
    enabled: true,
    mode: "native",
    method: "squash",
    override: { grantedBy: "example", grantedAt: "2026-01-01", reason: "Fixture." },
  },
};

function issuesOf(input: unknown): readonly string[] {
  try {
    parsePolicy(input);
  } catch (error) {
    if (error instanceof PolicyError) return error.issues;
    throw error;
  }
  throw new Error("expected parsePolicy to throw");
}

describe("parsePolicy", () => {
  it("returns the parsed policy", () => {
    expect(parsePolicy(policy)).toEqual(policy);
  });

  it("names the dotted path of nested keys", () => {
    const badMode = { ...policy, autoMerge: { ...policy.autoMerge, mode: "yolo" } };
    expect(issuesOf(badMode)[0]).toMatch(/^autoMerge\.mode: /);
  });

  it("names array indices in the path", () => {
    expect(issuesOf({ ...policy, protectedPaths: ["tools/**", ""] })[0]).toMatch(
      /^protectedPaths\.1: /,
    );
  });

  it("explains empty protectedPaths", () => {
    expect(issuesOf({ ...policy, protectedPaths: [] })).toEqual([
      "protectedPaths: must list at least one pattern",
    ]);
  });

  it("names the supported glob syntax", () => {
    const issues = issuesOf({ ...policy, protectedPaths: ["tools/**", "a{b}.yml"] });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/^protectedPaths\.1: unsupported glob syntax/);
    expect(issues[0]).toContain("only *, ? and ** are supported");
  });

  it("rejects a non-object at the root", () => {
    expect(issuesOf(null)[0]).toMatch(/^\(root\): /);
  });

  it("puts every issue into the error message", () => {
    expect(() => parsePolicy({})).toThrow(/branchPrefix: [\s\S]*protectedPaths: /);
  });

  describe("board and the local tracker", () => {
    const withoutBoard = Object.fromEntries(Object.entries(policy).filter(([k]) => k !== "board"));

    it("requires board unless the tracker is local, and says so", () => {
      expect(issuesOf(withoutBoard)).toEqual(['board: required unless tracker.adapter is "local"']);
      const project = { ...withoutBoard, tracker: { adapter: "github-project" } };
      expect(issuesOf(project)).toEqual(['board: required unless tracker.adapter is "local"']);
      const local = { ...withoutBoard, tracker: { adapter: "local" } };
      expect(parsePolicy(local)).toEqual(local);
    });

    it("still checks a board that a local policy names", () => {
      const local = { ...policy, board: { repo: "no-slash" }, tracker: { adapter: "local" } };
      expect(issuesOf(local)).toEqual(["board.repo: expected <owner>/<repo>"]);
    });
  });

  describe("base", () => {
    it.each(["refs/heads/main", "refs/remotes/origin/trunk", "refs/heads/release/1.2"])(
      "accepts the full ref %s",
      (base) => {
        expect(parsePolicy({ ...policy, base }).base).toBe(base);
      },
    );

    it.each([
      "",
      "main",
      "origin/main",
      "refs/",
      "refs/heads/a b",
      "refs/heads/a..b",
      "refs/heads/a~1",
      "refs/heads/a^",
      "refs/heads/a:b",
      "refs/heads/a?",
      "refs/heads/a*",
      "refs/heads/a[b",
      "refs/heads/a\\b",
    ])("refuses %j on the key base", (base) => {
      const issues = issuesOf({ ...policy, base });
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatch(/^base: expected a full ref name/);
    });
  });

  describe("autoMerge.override", () => {
    const { override } = policy.autoMerge;
    const withAutoMerge = (autoMerge: Record<string, unknown>) => ({
      ...policy,
      autoMerge: { enabled: false, mode: "native", method: "squash", ...autoMerge },
    });

    it("is not required beside a level that unlocks auto-merge, confirmed or by an override", () => {
      const level = (confirmed: number) => ({
        ...withAutoMerge({ enabled: true }),
        level: { confirmed, confirmedBy: "example", confirmedAt: "2026-01-01" },
      });
      expect(parsePolicy(level(3)).autoMerge.enabled).toBe(true);
      expect(issuesOf(level(2))).toEqual([
        "autoMerge.override: Invalid input: expected object, received undefined",
      ]);
    });

    it("is required exactly while auto-merge is on", () => {
      expect(parsePolicy(withAutoMerge({})).autoMerge).not.toHaveProperty("override");
      expect(issuesOf(withAutoMerge({ enabled: true }))).toEqual([
        "autoMerge.override: Invalid input: expected object, received undefined",
      ]);
      expect(parsePolicy(withAutoMerge({ enabled: true, override })).autoMerge.override).toEqual(
        override,
      );
    });

    it("is accepted while auto-merge is off, and checked like any override", () => {
      expect(parsePolicy(withAutoMerge({ override })).autoMerge.override).toEqual(override);
      const issues = issuesOf(withAutoMerge({ override: { ...override, reason: "" } }));
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatch(/^autoMerge\.override\.reason: /);
      expect(issuesOf(withAutoMerge({ override: null }))[0]).toMatch(/^autoMerge\.override: /);
    });

    it("reports a missing override next to the other cross-key issues", () => {
      expect(issuesOf({ ...withAutoMerge({ enabled: true }), codeOwner: "example" })).toEqual([
        "agentPaths: required with codeOwner",
        "autoMerge.override: Invalid input: expected object, received undefined",
      ]);
    });
  });

  it("accepts the code-owner keys together and a policy without both", () => {
    const owned = { ...policy, codeOwner: "Example-Owner-1", agentPaths: ["packages/**"] };
    expect(parsePolicy(owned)).toEqual(owned);
    expect(parsePolicy(policy)).not.toHaveProperty("codeOwner");
  });

  it("requires codeOwner and agentPaths together", () => {
    expect(issuesOf({ ...policy, codeOwner: "example" })).toEqual([
      "agentPaths: required with codeOwner",
    ]);
    expect(issuesOf({ ...policy, agentPaths: ["packages/**"] })).toEqual([
      "codeOwner: required with agentPaths",
    ]);
  });

  it("rejects a codeOwner that is not a GitHub login", () => {
    const tooLong = "a".repeat(40);
    for (const codeOwner of ["@example", "org/team", "", "a b", "-", "a--b", "-a", "a-", tooLong]) {
      expect(issuesOf({ ...policy, codeOwner, agentPaths: ["packages/**"] })).toEqual([
        "codeOwner: expected a GitHub login (1 to 39 letters, digits or inner single hyphens)",
      ]);
    }
    const longest = "a".repeat(39);
    expect(parsePolicy({ ...policy, codeOwner: longest, agentPaths: ["a/**"] }).codeOwner).toBe(
      longest,
    );
  });

  it("restricts agentPaths like protectedPaths", () => {
    const owned = { ...policy, codeOwner: "example" };
    expect(issuesOf({ ...owned, agentPaths: ["packages/**", "src/{a,b}/**"] })).toEqual([
      "agentPaths.1: unsupported glob syntax ({, }, [, ] or !); only *, ? and ** are supported",
    ]);
    expect(issuesOf({ ...owned, agentPaths: [] })).toEqual([
      "agentPaths: must list at least one pattern",
    ]);
    expect(issuesOf({ ...owned, agentPaths: [""] })[0]).toMatch(/^agentPaths\.0: /);
  });

  it("accepts identity.agent shared or app, keeps it optional, and names it otherwise", () => {
    expect(parsePolicy({ ...policy, identity: { agent: "app" } }).identity).toEqual({
      agent: "app",
    });
    expect(parsePolicy({ ...policy, identity: { agent: "shared" } }).identity?.agent).toBe(
      "shared",
    );
    expect(parsePolicy(policy).identity).toBeUndefined();
    for (const agent of ["bot", "App", "", undefined]) {
      expect(issuesOf({ ...policy, identity: { agent } })[0]).toMatch(/^identity\.agent: /);
    }
    expect(issuesOf({ ...policy, identity: "app" })[0]).toMatch(/^identity: /);
  });

  it("accepts usage commit or local, keeps it optional, and names it otherwise", () => {
    expect(parsePolicy({ ...policy, usage: "local" }).usage).toBe("local");
    expect(parsePolicy({ ...policy, usage: "commit" }).usage).toBe("commit");
    expect(parsePolicy(policy).usage).toBeUndefined();
    for (const usage of ["off", "", true]) {
      expect(issuesOf({ ...policy, usage })[0]).toMatch(/^usage: /);
    }
  });

  describe("decisionModel", () => {
    const hosted = { provider: "typesafe", model: "jev-1.14.0" };
    const local = { provider: "local", model: "kev-latest", baseUrl: "http://127.0.0.1:8009" };

    it("decisionModel accepts a policy without adding a provider", () => {
      expect(parsePolicy(policy)).not.toHaveProperty("decisionModel");
    });

    it.each([
      hosted,
      local,
      { ...local, baseUrl: "https://localhost" },
      { ...local, baseUrl: "http://[::1]:1/" },
      { ...local, baseUrl: "https://127.0.0.1:65535" },
      { ...local, baseUrl: "http://localhost:80" },
    ])("decisionModel accepts %j unchanged", (decisionModel) => {
      const input = { ...policy, decisionModel };
      expect(parsePolicy(input)).toStrictEqual(input);
    });

    it.each([
      ["decisionModel", null],
      ["decisionModel", ["private-marker"]],
      ["decisionModel", "private-marker"],
      ["decisionModel.provider", { model: hosted.model }],
      ["decisionModel.provider", { ...hosted, provider: "private-marker" }],
      ["decisionModel.provider", { ...hosted, provider: 42 }],
      ["decisionModel.model", { provider: "typesafe" }],
      ["decisionModel.model", { ...hosted, model: 42 }],
      ["decisionModel.model", { ...hosted, model: "" }],
      ["decisionModel.model", { ...hosted, model: " \t\n" }],
      ["decisionModel.model", { ...hosted, model: "\u0085" }],
      ["decisionModel.model", { ...local, model: " " }],
      ["decisionModel.model", { ...hosted, model: "jev-latest" }],
      ["decisionModel.model", { ...hosted, model: "jev-preview" }],
      ["decisionModel.model", { ...hosted, model: "\tjev-latest " }],
      ["decisionModel.model", { ...hosted, model: "jev-\npreview" }],
      ["decisionModel.model", { ...hosted, model: "jev-\u0085latest" }],
      ["decisionModel.baseUrl", { ...hosted, baseUrl: "https://api.typesafe.ai" }],
      ["decisionModel.baseUrl", { provider: "local", model: local.model }],
      ["decisionModel.baseUrl", { ...local, baseUrl: 42 }],
      ["decisionModel.apiKey", { ...hosted, apiKey: "private-marker" }],
      ["decisionModel.headers", { ...local, headers: { authorization: "private-marker" } }],
      ["decisionModel.auth", { ...local, auth: "private-marker" }],
      ["decisionModel.extra", { ...hosted, extra: "private-marker" }],
      ["decisionModel.a\\u{a}\\u{1b}[31m", { ...hosted, "a\n\u001b[31m": "private-marker" }],
    ] as const)("decisionModel rejects configuration at %s: %j", (path, decisionModel) => {
      const issues = issuesOf({ ...policy, decisionModel });
      expect(issues).toHaveLength(1);
      expect(issues[0]?.split(": ")[0]).toBe(path);
      expect(issues[0]).not.toMatch(/private-marker|api\.typesafe\.ai|jev-|42/);
    });

    it.each([
      "",
      "not a URL",
      "ftp://localhost",
      "//localhost:8009",
      "http:localhost",
      "http:///localhost",
      "http://[::1",
      "http://localhost:",
      "http://localhost:abc",
      "http://localhost:-1",
      "http://localhost:0",
      "http://localhost:65536",
      "https://remote.example",
      "http://localhost.example",
      "http://localhost.",
      "http://127.0.0.2",
      "http://127.1",
      "http://2130706433",
      "http://0x7f000001",
      "http://0177.0.0.1",
      "http://%31%32%37.0.0.1",
      "http://%6cocalhost",
      "http://local\thost",
      "http://[0:0:0:0:0:0:0:1]",
      "http://[::ffff:127.0.0.1]",
      "http://private-marker:password@localhost",
      "http://@localhost",
      "http://localhost@remote.example",
      "http://localhost?private-marker",
      "http://localhost?",
      "http://localhost#private-marker",
      "http://localhost#",
      "http://localhost\\remote.example",
      "http://localhost/v1",
      "http://localhost/..",
      "http://localhost//remote.example",
    ])("decisionModel rejects local URL %j", (baseUrl) => {
      const issues = issuesOf({ ...policy, decisionModel: { ...local, baseUrl } });
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatch(/^decisionModel\.baseUrl: /);
      expect(issues[0]).not.toMatch(/private-marker|password|remote\.example/);
      if (baseUrl !== "") expect(issues[0]).not.toContain(baseUrl);
    });
  });

  describe("overrides", () => {
    const entry = {
      rule: "The required check gate.",
      grantedBy: "example",
      grantedAt: "2026-11-23",
      until: "2026-12-01",
      reason: "CI is down.",
      see: "docs/ci.md",
    };
    const withEntries = (...overrides: unknown[]) => ({ ...policy, overrides });

    it("accepts dated entries and keeps the key optional", () => {
      expect(parsePolicy(withEntries(entry)).overrides).toEqual([entry]);
      expect(parsePolicy(withEntries()).overrides).toEqual([]);
      expect(parsePolicy(policy).overrides).toBeUndefined();
    });

    it("refuses an entry without an end date and names its key path", () => {
      const issues = issuesOf(withEntries(entry, { ...entry, until: undefined }));
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatch(/^overrides\.1\.until: /);
    });

    it("refuses an end date on or before grantedAt", () => {
      for (const until of ["2026-11-23", "2026-11-22"]) {
        expect(issuesOf(withEntries({ ...entry, until }))).toEqual([
          "overrides.0.until: must be after grantedAt",
        ]);
      }
    });

    it("allows 14 days at most", () => {
      expect(parsePolicy(withEntries({ ...entry, until: "2026-12-07" })).overrides).toHaveLength(1);
      expect(issuesOf(withEntries({ ...entry, until: "2026-12-08" }))).toEqual([
        "overrides.0.until: must be at most 14 days after grantedAt",
      ]);
    });
  });
});
