import { describe, expect, it } from "vitest";
import { RatchetInputError, countViolations, parseSarifResults } from "./index.ts";

type Json = Record<string, unknown>;

/** A SARIF 2.1.0 log of `runs`. */
const log = (...runs: Json[]): Json => ({ version: "2.1.0", runs });

/** A run of the tool `name` with `results`, run-level keys `extra` and the driver's `rules`. */
const run = (name: string, results: Json[], extra: Json = {}, rules?: Json[]): Json => ({
  tool: { driver: rules === undefined ? { name } : { name, rules } },
  results,
  ...extra,
});

/** A result at `uri` (relative unless it has a scheme), with `extra` keys. */
const at = (uri: string, extra: Json = {}, region: Json = {}): Json => ({
  message: { text: "found it" },
  locations: [{ physicalLocation: { artifactLocation: { uri }, region } }],
  ...extra,
});

function issuesOf(input: unknown): readonly string[] {
  try {
    parseSarifResults(input);
  } catch (error) {
    if (error instanceof RatchetInputError) return error.issues;
    throw error;
  }
  throw new Error("expected parseSarifResults to throw");
}

describe("parseSarifResults", () => {
  it("reads the rule id from ruleId, rule.id or a rule index, prefixed with the tool", () => {
    const rules = [{ id: "C901" }, { id: "E501" }];
    const results = parseSarifResults(
      log(
        run(
          "ruff",
          [
            at("a.py", { ruleId: "F401" }),
            at("a.py", { rule: { id: "PLR0913" } }),
            at("a.py", { ruleIndex: 1 }),
            at("a.py", { rule: { index: 0 } }),
            at("a.py"),
          ],
          {},
          rules,
        ),
      ),
    );
    expect(results).toEqual([
      {
        filePath: "a.py",
        messages: [
          { ruleId: "ruff/F401", message: "found it", line: undefined, column: undefined },
          { ruleId: "ruff/PLR0913", message: "found it", line: undefined, column: undefined },
          { ruleId: "ruff/E501", message: "found it", line: undefined, column: undefined },
          { ruleId: "ruff/C901", message: "found it", line: undefined, column: undefined },
          { ruleId: null, message: "found it", line: undefined, column: undefined },
        ],
      },
    ]);
  });

  it("reads the path from a relative URI, chained uriBaseIds, a file: URI, an artifact index and percent-encoding", () => {
    const bases = {
      originalUriBaseIds: {
        ROOT: { uri: "file:///work/repo/" },
        SRC: { uri: "src/", uriBaseId: "ROOT" },
        REL: { uri: "lib" },
      },
      artifacts: [{ location: { uri: "pkg/x.go", uriBaseId: "REL" } }],
    };
    const results = parseSarifResults(
      log(
        run(
          "golangci-lint",
          [
            at("cmd/main.go", { ruleId: "funlen" }),
            at("a b.go", { ruleId: "funlen" }),
            {
              ruleId: "cyclop",
              locations: [
                { physicalLocation: { artifactLocation: { uri: "core.go", uriBaseId: "SRC" } } },
              ],
            },
            at("file:///C:/work/win.go", { ruleId: "cyclop" }),
            at("file:///work/repo/space%20dir/y.go", { ruleId: "cyclop" }),
            {
              ruleId: "nestif",
              locations: [{ physicalLocation: { artifactLocation: { index: 0 } } }],
            },
            {
              ruleId: "nestif",
              locations: [{ physicalLocation: { artifactLocation: { uri: "caf%C3%A9.go" } } }],
            },
          ],
          bases,
        ),
      ),
    );
    expect(results.map(({ filePath }) => filePath)).toEqual([
      "cmd/main.go",
      "a b.go",
      "/work/repo/src/core.go",
      "C:/work/win.go",
      "/work/repo/space dir/y.go",
      "lib/pkg/x.go",
      "café.go",
    ]);
  });

  it("reads line and column from the region and merges the files of two runs", () => {
    const results = parseSarifResults(
      log(
        run("ruff", [at("app.py", { ruleId: "C901" }, { startLine: 12, startColumn: 5 })]),
        run("mypy", [
          at("app.py", { ruleId: "arg-type" }, { startLine: 3 }),
          at("db.py", { ruleId: "misc" }),
        ]),
      ),
    );
    expect(results).toEqual([
      {
        filePath: "app.py",
        messages: [
          { ruleId: "ruff/C901", message: "found it", line: 12, column: 5 },
          { ruleId: "mypy/arg-type", message: "found it", line: 3, column: undefined },
        ],
      },
      {
        filePath: "db.py",
        messages: [
          { ruleId: "mypy/misc", message: "found it", line: undefined, column: undefined },
        ],
      },
    ]);
  });

  it("reads the message id when a result has no text", () => {
    const [file] = parseSarifResults(
      log(run("psalm", [{ ...at("x.php", { ruleId: "Unused" }), message: { id: "default" } }])),
    );
    expect(file?.messages[0]?.message).toBe("default");
  });

  it("reads ruleId before rule.id, ruleIndex before rule.index and a uri before an artifact index", () => {
    const results = parseSarifResults(
      log(
        run(
          "ruff",
          [
            at("a.py", { ruleId: "F401", rule: { id: "E501" } }),
            at("a.py", { ruleIndex: 1, rule: { index: 0 } }),
            {
              ruleId: "C901",
              locations: [{ physicalLocation: { artifactLocation: { uri: "own.py", index: 0 } } }],
            },
          ],
          { artifacts: [{ location: { uri: "artifact.py" } }] },
          [{ id: "C901" }, { id: "PLR0913" }],
        ),
      ),
    );
    expect(
      results.map(({ filePath, messages }) => [filePath, messages.map((m) => m.ruleId)]),
    ).toEqual([
      ["a.py", ["ruff/F401", "ruff/PLR0913"]],
      ["own.py", ["ruff/C901"]],
    ]);
  });

  it("reads an index of -1 as no index, as SARIF's default", () => {
    const results = parseSarifResults(
      log(
        run("ruff", [
          at("a.py", { ruleId: "C901", ruleIndex: -1 }),
          at("a.py", { ruleIndex: -1, rule: { index: -1 } }),
          {
            ruleId: "C901",
            locations: [{ physicalLocation: { artifactLocation: { uri: "b.py", index: -1 } } }],
          },
        ]),
      ),
    );
    expect(
      results.map(({ filePath, messages }) => [filePath, messages.map((m) => m.ruleId)]),
    ).toEqual([
      ["a.py", ["ruff/C901", null]],
      ["b.py", ["ruff/C901"]],
    ]);
  });

  it("reads a path-absolute reference below a file: base, and drops query and fragment", () => {
    const results = parseSarifResults(
      log(
        run(
          "ruff",
          [
            {
              ruleId: "C901",
              locations: [
                { physicalLocation: { artifactLocation: { uri: "/x/a.py", uriBaseId: "ROOT" } } },
              ],
            },
            at("b.py#L3", { ruleId: "C901" }),
            at("c.py?v=1", { ruleId: "C901" }),
            at("file://localhost/work/d.py#L9", { ruleId: "C901" }),
          ],
          { originalUriBaseIds: { ROOT: { uri: "file:///r/" } } },
        ),
      ),
    );
    expect(results.map(({ filePath }) => filePath)).toEqual([
      "/x/a.py",
      "b.py",
      "c.py",
      "/work/d.py",
    ]);
  });

  it("counts every kind but pass and notApplicable, and a suppressed result", () => {
    const results = parseSarifResults(
      log(
        run("pmd", [
          at("A.java", { ruleId: "GodClass", kind: "fail" }),
          at("A.java", { ruleId: "GodClass", kind: "review" }),
          at("A.java", { ruleId: "GodClass", kind: "open", level: "note" }),
          at("A.java", { ruleId: "GodClass", kind: "informational", level: "none" }),
          at("A.java", { ruleId: "GodClass", suppressions: [{ kind: "inSource" }] }),
          at("A.java", { ruleId: "GodClass", kind: "pass" }),
          at("B.java", { ruleId: "GodClass", kind: "notApplicable" }),
        ]),
      ),
    );
    expect(results.map(({ filePath, messages }) => [filePath, messages.length])).toEqual([
      ["A.java", 5],
    ]);
  });

  it("counts a result occurrenceCount times", () => {
    const [file] = parseSarifResults(
      log(run("pmd", [at("A.java", { ruleId: "GodClass", occurrenceCount: 3 })])),
    );
    expect(file?.messages.map((m) => m.ruleId)).toEqual([
      "pmd/GodClass",
      "pmd/GodClass",
      "pmd/GodClass",
    ]);
  });

  it("reads a rule index whose toolComponent names the driver itself from the driver's rules", () => {
    const [file] = parseSarifResults(
      log(
        run(
          "ruff",
          [
            at("a.py", { rule: { index: 0, toolComponent: { index: -1 } } }),
            at("a.py", { rule: { index: 1, toolComponent: { name: "ruff" } } }),
          ],
          {},
          [{ id: "C901" }, { id: "E501" }],
        ),
      ),
    );
    expect(file?.messages.map((m) => m.ruleId)).toEqual(["ruff/C901", "ruff/E501"]);
  });

  it("counts per file and rule through countViolations, rule-less results apart", () => {
    const parsed = parseSarifResults(
      log(
        run("ruff", [at("a.py", { ruleId: "C901" }), at("a.py", { ruleId: "C901" })]),
        run("mypy", [at("a.py", { ruleId: "misc" }, { startLine: 4, startColumn: 1 }), at("b.py")]),
      ),
    );
    const { counts, ruleLess } = countViolations(
      parsed.map(({ filePath, messages }) => ({ file: filePath, messages })),
    );
    expect(counts).toEqual(
      new Map([
        [
          "a.py",
          new Map([
            ["ruff/C901", 2],
            ["mypy/misc", 1],
          ]),
        ],
      ]),
    );
    expect(ruleLess).toEqual([
      { file: "b.py", line: undefined, column: undefined, message: "found it" },
    ]);
  });

  it("counts nothing for a run whose results are empty", () => {
    expect(parseSarifResults(log(run("clippy", [])))).toEqual([]);
  });

  it.each([
    [
      "a version other than 2.1.0",
      { version: "2.0.0", runs: [run("ruff", [])] },
      "version: expected SARIF version 2.1.0",
    ],
    [
      "no runs key",
      { version: "2.1.0" },
      "runs: Invalid input: expected array, received undefined",
    ],
    ["an empty runs list", log(), "runs: expected at least one run"],
    [
      "a run without a tool name",
      log({ tool: { driver: {} }, results: [] }),
      "runs.0.tool.driver.name: Invalid input: expected string, received undefined",
    ],
    [
      "a run whose tool name is empty",
      log({ tool: { driver: { name: "" } }, results: [] }),
      "runs.0.tool.driver.name: expected the tool's name, the prefix of its rule ids",
    ],
    [
      "a run without results",
      log({ tool: { driver: { name: "ruff" } } }),
      "runs.0.results: missing: a run without results did not determine them",
    ],
    [
      "a run whose results are null",
      log({ tool: { driver: { name: "ruff" } }, results: null }),
      "runs.0.results: missing: a run without results did not determine them",
    ],
    [
      "a run whose tool did not finish",
      log(
        run("ruff", [at("a.py", { ruleId: "C901" })], {
          invocations: [{ executionSuccessful: true }, { executionSuccessful: false }],
        }),
      ),
      "runs.0.invocations.1.executionSuccessful: false: the tool did not finish, so its results are incomplete",
    ],
    ...[
      { index: 0 },
      { name: "ruff-plugin" },
      { guid: "1e7d6f02-0000-4000-8000-000000000000" },
    ].map((toolComponent) => [
      `a rule index into a tool extension (${JSON.stringify(toolComponent)})`,
      log(run("ruff", [at("a.py", { rule: { index: 0, toolComponent } })], {}, [{ id: "C901" }])),
      "runs.0.results.0.rule.toolComponent: a rule of a tool extension is not read by index",
    ]),
    [
      "occurrences above the bound of one log, summed over its runs",
      log(
        run("pmd", [at("A.java", { ruleId: "GodClass", occurrenceCount: 600_000 })]),
        run("pmd", [at("B.java", { ruleId: "GodClass", occurrenceCount: 400_001 })]),
      ),
      "runs.1.results.0.occurrenceCount: the log passes the 1000000 occurrences one log may hold here; split it into several logs, by file",
    ],
    [
      "a file: URI on another host",
      log(run("ruff", [at("file://server/share/a.py", { ruleId: "C901" })])),
      'runs.0.results.0.locations.0.physicalLocation.artifactLocation.uri: "file://server/share/a.py" names the host "server"',
    ],
    [
      "a result without a location",
      log(run("ruff", [{ ruleId: "C901", message: { text: "x" } }])),
      "runs.0.results.0.locations: a result without a file location cannot be counted per file",
    ],
    [
      "a location without a uri",
      log(
        run("ruff", [
          { ruleId: "C901", locations: [{ physicalLocation: { artifactLocation: {} } }] },
        ]),
      ),
      "runs.0.results.0.locations.0.physicalLocation.artifactLocation: a result without a file location",
    ],
    [
      "an undefined uriBaseId",
      log(
        run("ruff", [
          {
            ruleId: "C901",
            locations: [
              { physicalLocation: { artifactLocation: { uri: "a.py", uriBaseId: "SRC" } } },
            ],
          },
        ]),
      ),
      'runs.0.results.0.locations.0.physicalLocation.artifactLocation.uriBaseId: "SRC" is not in originalUriBaseIds',
    ],
    [
      "an undefined uriBaseId further up the chain",
      log(
        run(
          "ruff",
          [
            {
              ruleId: "C901",
              locations: [
                { physicalLocation: { artifactLocation: { uri: "a.py", uriBaseId: "SRC" } } },
              ],
            },
          ],
          { originalUriBaseIds: { SRC: { uri: "src/", uriBaseId: "ROOT" } } },
        ),
      ),
      'runs.0.originalUriBaseIds.SRC.uriBaseId: "ROOT" is not in originalUriBaseIds',
    ],
    [
      "a uriBaseId chain that returns to itself",
      log(
        run(
          "ruff",
          [
            {
              ruleId: "C901",
              locations: [
                { physicalLocation: { artifactLocation: { uri: "a.py", uriBaseId: "A" } } },
              ],
            },
          ],
          {
            originalUriBaseIds: {
              A: { uri: "a/", uriBaseId: "B" },
              B: { uri: "b/", uriBaseId: "A" },
            },
          },
        ),
      ),
      "runs.0.originalUriBaseIds.A: the uriBaseId chain returns to itself",
    ],
    [
      "a base without a uri",
      log(
        run(
          "ruff",
          [
            {
              ruleId: "C901",
              locations: [
                { physicalLocation: { artifactLocation: { uri: "a.py", uriBaseId: "SRC" } } },
              ],
            },
          ],
          { originalUriBaseIds: { SRC: {} } },
        ),
      ),
      "runs.0.originalUriBaseIds.SRC: has no uri, so a path below it is unknown",
    ],
    [
      "a ruleIndex out of range",
      log(run("ruff", [at("a.py", { ruleIndex: 3 })], {}, [{ id: "C901" }])),
      "runs.0.results.0.ruleIndex: rule 3 is not in tool.driver.rules",
    ],
    [
      "a rule.index out of range",
      log(run("ruff", [at("a.py", { rule: { index: 0 } })])),
      "runs.0.results.0.rule.index: rule 0 is not in tool.driver.rules",
    ],
    [
      "an artifact index out of range",
      log(
        run("ruff", [
          { ruleId: "C901", locations: [{ physicalLocation: { artifactLocation: { index: 2 } } }] },
        ]),
      ),
      "runs.0.results.0.locations.0.physicalLocation.artifactLocation.index: artifact 2 is not in run.artifacts",
    ],
    [
      "a URI that is no file",
      log(run("ruff", [at("https://example.com/a.py", { ruleId: "C901" })])),
      'runs.0.results.0.locations.0.physicalLocation.artifactLocation.uri: "https://example.com/a.py" is no file URI',
    ],
    [
      "a broken percent-encoding",
      log(run("ruff", [at("a%ZZ.py", { ruleId: "C901" })])),
      'runs.0.results.0.locations.0.physicalLocation.artifactLocation.uri: "a%ZZ.py" is not a valid URI',
    ],
  ])("refuses %s, naming the key path", (_name, input, issue) => {
    const issues = issuesOf(input);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain(issue);
  });

  it("refuses a log past its bound once, at the result that crosses it, keyed on that result", () => {
    const issues = issuesOf(
      log(
        run("pmd", [
          at("A.java", { ruleId: "GodClass", occurrenceCount: 999_999 }),
          at("A.java", { ruleId: "GodClass" }),
          at("B.java", { ruleId: "GodClass" }),
          at("C.java", { ruleId: "GodClass" }),
        ]),
      ),
    );
    expect(issues).toEqual([
      "runs.0.results.2: the log passes the 1000000 occurrences one log may hold here; split it into several logs, by file",
    ]);
  });

  it("refuses every bad result of a log at once, each problem of a result on its own line", () => {
    const issues = issuesOf(
      log(
        run("ruff", [
          at("a.py", { ruleIndex: 0 }),
          { ruleId: "C901" },
          { ruleIndex: 4 },
          at("ok.py", { ruleId: "C901" }),
        ]),
      ),
    );
    const missing =
      "a result without a file location cannot be counted per file; let the tool report where it found it";
    expect(issues).toEqual([
      "runs.0.results.0.ruleIndex: rule 0 is not in tool.driver.rules",
      `runs.0.results.1.locations: ${missing}`,
      "runs.0.results.2.ruleIndex: rule 4 is not in tool.driver.rules",
      `runs.0.results.2.locations: ${missing}`,
    ]);
  });
});
