import { describe, expect, it } from "vitest";
import { mergePrBody, parseSections, shipPrBody } from "./body.mjs";
import { shipPlan } from "./plan.mjs";
import {
  MERGE_TODOS,
  UPDATE_BRANCH_TODO,
  SUMMARY_HINT,
  lintSummary,
  ownerTodos,
  overlapAuthors,
  overlapTodo,
  parseSummary,
  summaryDecision,
} from "./summary.mjs";

const SECTIONS = {
  Summary: "The owner asked for X. This PR makes `ship` do Y, so he reads Z first.",
  Changes: "- One behaviour.\n- Another behaviour.",
  "After merge": "- Run `node tools/setup/github.mjs --apply`.\n- Comment on #12 by hand.",
  "Risks and deviations": "none",
  "Untested until merge": "The workflow that runs from the base branch.",
};

/** A summary.md with `SECTIONS` overridden by `overrides` (null drops a section), in order. */
function summary(overrides = {}, order = Object.keys(SECTIONS)) {
  const all = { ...SECTIONS, ...overrides };
  return order
    .filter((name) => all[name] !== null)
    .map((name) => `## ${name}\n\n${all[name]}\n`)
    .join("\n");
}

describe("lintSummary", () => {
  it("lint accepts a valid file, code spans, fenced code and indented continuation lines", () => {
    expect(lintSummary(summary())).toEqual([]);
    const changes =
      "- One `<placeholder>` in code.\n  continued `TODO` line\n- Two.\n\n  ```text\n  <x> TODO\n  ```";
    expect(lintSummary(summary({ Changes: changes }))).toEqual([]);
    const risks = "A block:\n\n```text\n<x> TODO\n```";
    expect(lintSummary(summary({ "Risks and deviations": risks }))).toEqual([]);
    expect(lintSummary(summary().replaceAll("\n", "\r\n"))).toEqual([]);
  });

  it("lint rejects a missing section, naming it and the line where it belongs", () => {
    expect(lintSummary(summary({ "After merge": null }))).toEqual([
      'line 10: "## After merge" is missing',
    ]);
    expect(lintSummary(summary({ "Untested until merge": null }))).toEqual([
      'line 18: "## Untested until merge" is missing',
    ]);
  });

  it("lint rejects an out-of-order section", () => {
    const order = [
      "Summary",
      "After merge",
      "Changes",
      "Risks and deviations",
      "Untested until merge",
    ];
    expect(lintSummary(summary({}, order))).toEqual([
      'line 10: "## Changes" is out of order; the order is Summary, Changes, After merge, Risks and deviations, Untested until merge',
    ]);
  });

  it("lint rejects an empty, a duplicated and an unknown section, a # heading and text before", () => {
    expect(lintSummary(summary({ "Risks and deviations": "  " }))).toEqual([
      'line 15: "## Risks and deviations" is empty',
    ]);
    const twice = `${summary()}\n## Changes\n\n- again\n`;
    expect(lintSummary(twice)).toEqual(['line 23: "## Changes" appears again (first on line 5)']);
    expect(lintSummary(`intro\n\n${summary()}\n## Notes\n\n# Title\n`)).toEqual([
      'line 1: text before "## Summary"',
      'line 25: "## Notes" is not a summary section; use exactly: Summary, Changes, After merge, Risks and deviations, Untested until merge',
      'line 27: a "# " heading; the file has only the five "## " sections',
    ]);
  });

  it("lint rejects placeholders outside code: TODO, TBD and <…>", () => {
    expect(lintSummary(summary({ Summary: "We changed TBD things." }))).toEqual([
      'line 3: "## Summary" placeholder "TBD"; write the real text',
    ]);
    expect(lintSummary(summary({ "Risks and deviations": "Run <command> later. TODO" }))).toEqual([
      'line 17: "## Risks and deviations" placeholder "<command>"; write the real text',
    ]);
    expect(lintSummary(summary({ "Untested until merge": "Waits for <PR-URL>." }))).toEqual([
      'line 21: "## Untested until merge" placeholder "<PR-URL>"; write the real text',
    ]);
  });

  it("lint rejects 9 bullets and accepts 8; Changes needs a bullet, After merge may be none", () => {
    const bullets = (n) => Array.from({ length: n }, (_, i) => `- Step ${i + 1}.`).join("\n");
    expect(lintSummary(summary({ Changes: bullets(8) }))).toEqual([]);
    expect(lintSummary(summary({ Changes: bullets(9) }))).toEqual([
      'line 15: "## Changes" has 9 bullets; at most 8',
    ]);
    expect(lintSummary(summary({ "After merge": bullets(9) }))).toEqual([
      'line 20: "## After merge" has 9 bullets; at most 8',
    ]);
    expect(lintSummary(summary({ "After merge": "none" }))).toEqual([]);
    expect(lintSummary(summary({ Changes: "none" }))).toEqual([
      'line 5: "## Changes" needs 1–8 bullets',
      'line 7: "## Changes" is not a bullet ("- …") or a line indented under one',
    ]);
  });

  it("lint rejects a Summary of 901 characters and accepts 900", () => {
    expect(lintSummary(summary({ Summary: "a".repeat(900) }))).toEqual([]);
    expect(lintSummary(summary({ Summary: "a".repeat(901) }))).toEqual([
      'line 1: "## Summary" has 901 characters; at most 900',
    ]);
  });

  it("lint rejects a closing keyword before an issue reference, in any case and in code", () => {
    expect(lintSummary(summary({ Changes: "- Fixes #12 for good." }))).toEqual([
      'line 7: "## Changes" "Fixes #12" would close an issue when the PR merges; name the issue without the keyword',
    ]);
    for (const text of [
      "closes: #3",
      "RESOLVED owner/repo#7",
      "`fixed #9`",
      "closes https://github.com/o/r/issues/4",
    ]) {
      expect(lintSummary(summary({ Summary: text })), text).toEqual([
        expect.stringMatching(/^line 3: "## Summary" ".+" would close an issue/),
      ]);
    }
    expect(lintSummary(summary({ Summary: "Follows #12; the fix is in #13." }))).toEqual([]);
  });

  it("lint rejects an HTML comment, also inside code", () => {
    expect(lintSummary(summary({ "Risks and deviations": "none <!-- hidden -->" }))).toEqual([
      'line 17: "## Risks and deviations" HTML comment; GitHub hides it, write the text instead',
    ]);
    const indented = "Text.\n\n    ```\n<!-- hidden -->\n";
    expect(lintSummary(summary({ "Untested until merge": indented }))).toEqual([
      'line 24: "## Untested until merge" HTML comment; GitHub hides it, write the text instead',
    ]);
    const fenced = "Text.\n\n```\n<!-- hidden -->\n```";
    expect(lintSummary(summary({ "Untested until merge": fenced }))).toEqual([
      'line 24: "## Untested until merge" HTML comment; GitHub hides it, write the text instead',
    ]);
  });

  it("lint accepts an autolink and a comparison, which are no placeholders", () => {
    const text = "See <https://github.com/o/r/issues/4>; the count went from a < 3 to b > 2.";
    expect(lintSummary(summary({ Summary: text }))).toEqual([]);
  });

  it("lint rejects code outside a bullet, a fence never closed and a none bullet", () => {
    const loose = "- Run this:\n\n```sh\nnode tools/setup/github.mjs --apply\n```";
    expect(lintSummary(summary({ "After merge": loose }))).toEqual([
      'line 14: "## After merge" has code outside a bullet; indent the fence under its bullet',
      'line 15: "## After merge" has code outside a bullet; indent the fence under its bullet',
      'line 16: "## After merge" has code outside a bullet; indent the fence under its bullet',
    ]);
    const indented = "- Run this:\n\n  ```sh\n  node tools/setup/github.mjs --apply\n  ```";
    expect(lintSummary(summary({ "After merge": indented }))).toEqual([]);
    expect(parseSummary(summary({ "After merge": indented })).afterMerge).toEqual([
      "Run this:\n  ```sh\n  node tools/setup/github.mjs --apply\n  ```",
    ]);
    expect(lintSummary(summary({ "Untested until merge": "Text.\n\n```text\nopen" }))).toEqual([
      'line 23: "## Untested until merge" opens a code fence that is never closed; close it, or it swallows the rest of the PR body',
    ]);
    // A marker followed by text does not close the fence on GitHub.
    const trailing = "Text.\n\n```text\nopen\n``` done";
    expect(lintSummary(summary({ "Untested until merge": trailing }))).toEqual([
      'line 23: "## Untested until merge" opens a code fence that is never closed; close it, or it swallows the rest of the PR body',
    ]);
    expect(lintSummary(summary({ "After merge": "- none" }))).toEqual([
      'line 12: "## After merge" has the bullet "none"; write the bare word none instead',
    ]);
    expect(lintSummary(summary({ Changes: "- none" }))).toEqual([
      'line 7: "## Changes" has the bullet "none"; name a change',
    ]);
  });

  it("lint rejects other heading forms: underlined, indented, in a bullet or quote, after a deep fence", () => {
    const heading =
      'has a heading ("#" indented or after a bullet or quote marker, or a "=" or "-" underline); the file has only the five "## " sections';
    expect(lintSummary(summary({ Summary: "What you need to do\n---" }))).toEqual([
      `line 4: "## Summary" ${heading}`,
    ]);
    expect(lintSummary(summary({ "Risks and deviations": "  ## Notes\n\nnone" }))).toEqual([
      `line 17: "## Risks and deviations" ${heading}`,
    ]);
    expect(lintSummary(summary({ Changes: "- ## What you need to do" }))).toEqual([
      `line 7: "## Changes" ${heading}`,
    ]);
    expect(lintSummary(summary({ "Risks and deviations": "> ## What you need to do" }))).toEqual([
      `line 17: "## Risks and deviations" ${heading}`,
    ]);
    // Four spaces outside a bullet make an indented code block, not a fence: the lint goes on.
    const deep = "Text.\n\n    ```\n## What you need to do\n\nTODO";
    expect(lintSummary(summary({ "Untested until merge": deep }))).toEqual([
      'line 24: "## What you need to do" is not a summary section; use exactly: Summary, Changes, After merge, Risks and deviations, Untested until merge',
    ]);
  });
});

describe("lint as GitHub renders (#151)", () => {
  const tabFence =
    "has a code fence indented with a tab, which GitHub renders as indented code; indent it with 0–3 spaces, or 2–5 under its bullet";
  const heading =
    'has a heading ("#" indented or after a bullet or quote marker, or a "=" or "-" underline); the file has only the five "## " sections';
  const unclosed =
    "opens a code fence that is never closed; close it, or it swallows the rest of the PR body";

  it("rejects a tab-indented fence: GitHub renders indented code, so the heading or TODO after it counts", () => {
    const headingAfter = "Text.\n\n\t```\n## What you need to do\n\nTODO\n\t```";
    expect(lintSummary(summary({ "Risks and deviations": headingAfter }))).toEqual([
      'line 20: "## What you need to do" is not a summary section; use exactly: Summary, Changes, After merge, Risks and deviations, Untested until merge',
    ]);
    const todoAfter = "Text.\n\n\t```\nTODO\n\t```";
    expect(lintSummary(summary({ "Risks and deviations": todoAfter }))).toEqual([
      'line 20: "## Risks and deviations" placeholder "TODO"; write the real text',
    ]);
    const underBullet = "- Run:\n\n\t```sh\n\tnode x\n\t```";
    expect(lintSummary(summary({ "After merge": underBullet }))).toEqual([
      `line 14: "## After merge" ${tabFence}`,
      `line 16: "## After merge" ${tabFence}`,
    ]);
  });

  it("rejects a fence under a bullet whose content sits at column 0", () => {
    const layout = "- Run:\n\n  ```sh\nnode x\n  ```";
    expect(lintSummary(summary({ "Risks and deviations": layout }))).toEqual([
      'line 20: "## Risks and deviations" is indented less than the code fence opened on line 19; indent it at least as far as the fence: GitHub ends the fence and its list item here and renders the rest as text',
      `line 21: "## Risks and deviations" ${unclosed}`,
      'line 23: "## Risks and deviations" is indented less than the code fence opened on line 21; indent it at least as far as the fence',
      'line 26: "## Untested until merge" is missing',
    ]);
  });

  it("rejects a fence under a bullet indented eight spaces", () => {
    const layout = "- Run:\n\n        ```sh\n        node x\n        ```";
    const fault =
      "has a code fence indented with 8 spaces, which GitHub renders as indented code; indent it with 0–3 spaces, or 2–5 under its bullet";
    expect(lintSummary(summary({ "After merge": layout }))).toEqual([
      `line 14: "## After merge" ${fault}`,
      `line 16: "## After merge" ${fault}`,
    ]);
  });

  it("rejects a closer indented four spaces after a column-0 opener", () => {
    const layout = "Text.\n\n```\ncode\n    ```";
    expect(lintSummary(summary({ "Untested until merge": layout }))).toEqual([
      `line 23: "## Untested until merge" ${unclosed}`,
    ]);
  });

  it("rejects a heading after more than one bullet or quote marker", () => {
    const layout = "- - ## X\n> > ## X\n- > # X\n>## X";
    expect(lintSummary(summary({ "Risks and deviations": layout }))).toEqual(
      [17, 18, 19, 20].map((n) => `line ${n}: "## Risks and deviations" ${heading}`),
    );
  });

  it("accepts fences at 0–3 spaces or 0–3 beyond their bullet's text, closed at the opener's indentation", () => {
    const changes = [
      "- One:",
      "",
      "  ```sh",
      "  node x",
      "",
      "    deeper",
      "  ```",
      "- Two:",
      "     ~~~",
      "     y",
      "     ~~~",
      "  - Nested:",
      "",
      "    ```",
      "    z",
      "    ```",
      "- ```sh",
      "  node on the bullet line",
      "  ```",
      // A backtick run with a backtick after it on the line is inline code, not a fence.
      "- ```js``` is inline code",
    ].join("\n");
    const untested =
      "Text.\n\n   ```\n   TODO in code\n   ```\n\n```inline``` code at the start of a line.";
    expect(lintSummary(summary({ Changes: changes, "Untested until merge": untested }))).toEqual(
      [],
    );
  });
});

describe("parseSummary", () => {
  it("keeps After merge steps verbatim, continuation lines included, and none as no step", () => {
    const steps = "- Run `a`.\n  Then check `b`.\n- Comment on #12 by hand.";
    expect(parseSummary(summary({ "After merge": steps })).afterMerge).toEqual([
      "Run `a`.\n  Then check `b`.",
      "Comment on #12 by hand.",
    ]);
    expect(parseSummary(summary({ "After merge": "none" })).afterMerge).toEqual([]);
    expect(parseSummary(summary()).sections.get("Untested until merge")).toBe(
      SECTIONS["Untested until merge"],
    );
  });
});

const override = { grantedBy: "AlxBiermann", grantedAt: "2026-11-17", reason: "Fixture." };
const native = { enabled: true, mode: "native", method: "squash", override };
/** `shipPlan`'s `author` for a ticket the code owner wrote (trusted: no reason on its own). */
const OWNED = { number: 1, login: "AlxBiermann", trusted: true };
const shared = { kind: "shared", reason: 'identity.agent is "shared" in .aletha/policy.json' };
const BOT = "trellis-ai-workflow-agent[bot]";
const hits = ["a", "b", "c", "d", "e"].map((name) => ({
  file: `tools/${name}.mjs`,
  pattern: "tools/**",
}));

/** `ownerTodos` with defaults: the shared login opened it, no criteria change, review or steps. */
function todos(input) {
  return ownerTodos({
    hits: [],
    opener: null,
    codeOwner: "AlxBiermann",
    criteriaChanges: 0,
    review: null,
    afterMerge: [],
    ...input,
  });
}

describe("owner todos", () => {
  it("auto-merge: nothing to do", () => {
    const plan = shipPlan({
      author: OWNED,
      hits: [],
      autoMerge: native,
      protectedCheck: "success",
      armed: false,
      ruleset: { problems: [], error: null },
    });
    expect(plan.path).toBe("merge");
    expect(todos({ plan })).toEqual(["Nothing: merges automatically when the checks are green."]);
    // Before the plan is settled (protected-paths check pending) ship says the same.
    expect(
      todos({
        plan: shipPlan({
          author: OWNED,
          hits: [],
          autoMerge: native,
          protectedCheck: null,
          armed: false,
        }),
      }),
    ).toEqual([MERGE_TODOS.auto]);
  });

  it("code-owner approval of a PR the App's bot opened (app)", () => {
    const plan = shipPlan({
      author: OWNED,
      hits: hits.slice(0, 1),
      autoMerge: native,
      protectedCheck: null,
      armed: false,
    });
    // GitHub keeps an approval across a merge of main that leaves the PR's diff unchanged (#211,
    // #271, #311); only a push that changes the diff dismisses it (#225). So: approve, arm, update;
    // once armed, keep-current (#326) updates it for him.
    const expected = [
      'Approve as code owner ("Review changes" → "Approve" → "Submit review"), then click "Enable auto-merge": GitHub squashes it once the branch is up to date and the checks are green (when it already is, the button reads "Squash and merge").',
      `Click "Update branch" whenever GitHub shows this branch behind main: it keeps approvals and an enabled auto-merge, because GitHub dismisses an approval only when the PR's own diff changes, and merging main leaves it unchanged. Ask the agent to ship again instead when GitHub shows a conflict, or when the gate turns red after an update (main changed lines within 3 lines of this PR's changes): the re-ship dismisses every approval and cancels auto-merge, so do the first step again after it. Once you have approved and enabled auto-merge, the orchestrator's \`node tools/ticket.mjs keep-current\` updates this PR for you when main moves.`,
      "1 file needs a human: `tools/a.mjs` ← `tools/**`.",
    ];
    // A new PR the bot opens, and an open one whose author `gh pr list` reports as `app/<slug>`.
    const fromBot = todos({ plan, hits: hits.slice(0, 1), opener: BOT });
    expect(fromBot).toEqual(expected);
    expect(
      todos({ plan, hits: hits.slice(0, 1), opener: "app/trellis-ai-workflow-agent" }),
    ).toEqual(expected);
    for (const todo of fromBot) {
      expect(todo).not.toContain("dismisses approvals");
      expect(todo).not.toContain("before you approve");
    }
  });

  it("admin bypass for a PR the code owner's account opened (shared), with five files", () => {
    const plan = shipPlan({
      author: OWNED,
      hits,
      autoMerge: native,
      protectedCheck: null,
      armed: false,
    });
    expect(todos({ plan, hits })).toEqual([
      'Merge with "Merge without waiting for requirements to be met (bypass rules)": your own account opened this PR, so you cannot approve it. Check that gate, gate-exec and workflow-lint are green first; the bypass does not enforce them.',
      UPDATE_BRANCH_TODO,
      '5 files need a human: `tools/a.mjs` ← `tools/**`, `tools/b.mjs` ← `tools/**`, `tools/c.mjs` ← `tools/**` and 2 more under "Protected paths".',
    ]);
    // A PR the owner's account opened and the App re-ships still needs the bypass; without a code
    // owner in the policy, the approval path.
    expect(todos({ plan, hits, opener: "AlxBiermann" })[0]).toBe(MERGE_TODOS.bypass);
    expect(todos({ plan, hits, codeOwner: undefined })[0]).toBe(MERGE_TODOS.approve);
  });

  it("a stranger's ticket with protected hits: the author's line before the files", () => {
    const author = { number: 9, login: "eve", trusted: false };
    const plan = shipPlan({ author, hits, autoMerge: native, protectedCheck: null, armed: false });
    expect(todos({ plan, hits })).toEqual([
      MERGE_TODOS.bypass,
      UPDATE_BRANCH_TODO,
      "#9 was written by @eve, not by the code owner: a human merges.",
      '5 files need a human: `tools/a.mjs` ← `tools/**`, `tools/b.mjs` ← `tools/**`, `tools/c.mjs` ← `tools/**` and 2 more under "Protected paths".',
    ]);
  });

  it("compares the opener with the code owner's login without case", () => {
    const plan = shipPlan({
      author: OWNED,
      hits: hits.slice(0, 1),
      autoMerge: native,
      protectedCheck: null,
      armed: false,
    });
    expect(todos({ plan, hits: hits.slice(0, 1), opener: "alxbiermann" })[0]).toBe(
      MERGE_TODOS.bypass,
    );
  });

  it("ruleset differs or is unreadable, auto-merge disabled, protected-paths failed: merge by hand", () => {
    const settled = (fields) =>
      shipPlan({
        author: OWNED,
        hits: [],
        autoMerge: native,
        protectedCheck: "success",
        armed: false,
        ...fields,
      });
    const differs = {
      problems: ["pull_request.required_approving_review_count: live 0, expected 1"],
      error: null,
    };
    expect(todos({ plan: settled({ ruleset: differs }) })).toEqual([
      'Merge by hand ("Squash and merge" once the checks are green): ruleset on main differs from .github/ruleset-main.json: pull_request.required_approving_review_count: live 0, expected 1.',
      UPDATE_BRANCH_TODO,
    ]);
    const unreadable = { problems: [], error: "HTTP 404" };
    expect(todos({ plan: settled({ ruleset: unreadable }) })[0]).toBe(
      'Merge by hand ("Squash and merge" once the checks are green): ruleset on main could not be checked: HTTP 404.',
    );
    const disabled = settled({ autoMerge: { ...native, enabled: false }, protectedCheck: null });
    expect(todos({ plan: disabled })[0]).toBe(
      'Merge by hand ("Squash and merge" once the checks are green): autoMerge.enabled is false in .aletha/policy.json.',
    );
    expect(todos({ plan: settled({ protectedCheck: "failure" }) })[0]).toBe(
      'Merge by hand ("Squash and merge" once the checks are green): check protected-paths concluded failure on the PR head.',
    );
  });

  it("criteria changed, open review findings, and two After merge steps verbatim and in order", () => {
    const plan = shipPlan({
      author: OWNED,
      hits: [],
      autoMerge: native,
      protectedCheck: null,
      armed: false,
    });
    const review = {
      verdict: "approve",
      findings: [
        { severity: "major", resolution: "fixed" },
        { severity: "minor", resolution: "ticket:#141" },
        { severity: "nit", resolution: "wontfix: style" },
        { severity: "nit" },
      ],
    };
    const afterMerge = [
      "Run `node tools/setup/github.mjs --apply`.",
      "Re-run the `ruleset-drift`\n  workflow.",
    ];
    expect(todos({ plan, criteriaChanges: 2, review, afterMerge })).toEqual([
      MERGE_TODOS.auto,
      'Proof criteria changed after start: 2 changes, see "Proof criteria".',
      'Review left 3 findings not fixed in this PR (follow-up ticket, wontfix or no resolution), see "Review".',
      "After merge: Run `node tools/setup/github.mjs --apply`.",
      "After merge: Re-run the `ruleset-drift`\n  workflow.",
    ]);
    expect(
      todos({
        plan,
        criteriaChanges: 1,
        review: { ...review, findings: review.findings.slice(1, 2) },
      }),
    ).toEqual([
      MERGE_TODOS.auto,
      'Proof criteria changed after start: 1 change, see "Proof criteria".',
      'Review left 1 finding not fixed in this PR (follow-up ticket, wontfix or no resolution), see "Review".',
    ]);
  });

  it("names the changed files outside Scope in one to-do, after the overlap one", () => {
    const plan = shipPlan({
      author: OWNED,
      hits: [],
      autoMerge: native,
      protectedCheck: null,
      armed: false,
    });
    const outsideScope = ["README.md", "tools/x.mjs"];
    expect(todos({ plan, overlap: "Started while …", outsideScope })).toEqual([
      MERGE_TODOS.auto,
      "Started while …",
      "2 changed files are outside the ticket's Scope: `README.md`, `tools/x.mjs`. A report only: check that this ticket needed the change; the merge path does not depend on the Scope.",
    ]);
    expect(todos({ plan, outsideScope: [] })).toEqual([MERGE_TODOS.auto]);
  });
});

describe("overlap todo", () => {
  // As REST names comment authors (`issueComments`): an App's bot `<slug>[bot]` of type `Bot`.
  const user = (login, type = login.endsWith("[bot]") ? "Bot" : "User") => ({ login, type });
  const comment = (body, by = user("aletha-ai-workflow-agent[bot]")) => ({ user: by, body });
  const started = (pairs, reason, by) =>
    comment(`Started with overlapping Scope: ${pairs}\r\nReason: ${reason}`, by);
  // As ship passes them: the code owner and the App's bot login.
  const authors = ["AlxBiermann", "aletha-ai-workflow-agent[bot]"];

  it("carries the pairs and the reason of the newest start comment", () => {
    const comments = [
      started("#20 `tools/**` ∩ `tools/ticket.mjs`", "an older reason"),
      comment("**Blocked: needs a human decision.**"),
      started(
        "#30 `AGENTS.md` ∩ `AGENTS.md`; #20 `docs/**` ∩ `docs/x.md`",
        "the owner asked for both",
      ),
      comment("A later remark."),
    ];
    expect(overlapTodo(comments, authors)).toBe(
      "Started while tickets with overlapping Scope were in flight (#30 `AGENTS.md` ∩ `AGENTS.md`; #20 `docs/**` ∩ `docs/x.md`): the owner asked for both. If one of them merges first, this PR may need another ship.",
    );
  });

  it("is absent without a start comment, also when the words appear later in a comment", () => {
    expect(overlapTodo([], authors)).toBeNull();
    const quoted = comment("I Started with overlapping Scope: no");
    expect(overlapTodo([quoted, comment("")], authors)).toBeNull();
  });

  it("counts only comments by the logins that run start, the owner by hand too", () => {
    const stranger = started("#20 `a` ∩ `a`", "a stranger's text", user("someone-else"));
    expect(overlapTodo([stranger], authors)).toBeNull();
    const own = started("#20 `a` ∩ `a`", "the agent's reason");
    expect(overlapTodo([own, stranger], authors)).toContain(": the agent's reason. If one");
    const owner = started("#20 `a` ∩ `a`", "the owner's reason", user("alxbiermann"));
    expect(overlapTodo([own, owner], authors)).toContain(": the owner's reason. If one");
    // Under the shared login only the owner's account starts tickets.
    expect(overlapTodo([own], ["AlxBiermann", undefined])).toBeNull();
  });

  it("rejects a user named like the App's slug and the App's login without the bot flag", () => {
    const own = started("#20 `a` ∩ `a`", "the agent's reason");
    const namesake = started(
      "#20 `a` ∩ `a`",
      "a namesake's text",
      user("aletha-ai-workflow-agent"),
    );
    expect(overlapTodo([namesake], authors)).toBeNull();
    expect(overlapTodo([own, namesake], authors)).toContain(": the agent's reason. If one");
    const unflagged = user("aletha-ai-workflow-agent[bot]", "User");
    expect(overlapTodo([started("#20 `a` ∩ `a`", "x", unflagged)], authors)).toBeNull();
    expect(overlapTodo([started("#20 `a` ∩ `a`", "x", null)], authors)).toBeNull();
    // A trusted plain login does not stand for its `[bot]` account either.
    const slugAuthors = ["AlxBiermann", "aletha-ai-workflow-agent"];
    expect(overlapTodo([own], slugAuthors)).toBeNull();
  });

  it("trusts the code owner and whoever runs start: the App, or the ambient login when shared", () => {
    const app = { kind: "app", login: "aletha-ai-workflow-agent[bot]" };
    const noLookup = () => {
      throw new Error("ambient login read");
    };
    expect(overlapAuthors(app, "AlxBiermann", noLookup)).toEqual(authors);
    const shared = { kind: "shared", reason: "identity.agent is shared" };
    expect(overlapAuthors(shared, undefined, () => "someone")).toEqual(["someone"]);
    expect(overlapAuthors(shared, "AlxBiermann", () => null)).toEqual(["AlxBiermann"]);
    // A repo without codeOwner, whose shared login started the ticket: the comment still counts.
    const own = started("#20 `a` ∩ `a`", "the shared login's reason", user("someone"));
    expect(
      overlapTodo(
        [own],
        overlapAuthors(shared, undefined, () => "someone"),
      ),
    ).toContain(": the shared login's reason. If one");
  });

  it("says so when the reason line is missing", () => {
    const bare = comment("Started with overlapping Scope: #20 `a` ∩ `a`");
    expect(overlapTodo([bare], authors)).toBe(
      "Started while tickets with overlapping Scope were in flight (#20 `a` ∩ `a`): no reason recorded. If one of them merges first, this PR may need another ship.",
    );
  });

  it("lands after the criteria change and before the review in the owner's to-dos", () => {
    const plan = shipPlan({
      author: OWNED,
      hits: [],
      autoMerge: native,
      protectedCheck: null,
      armed: false,
    });
    const overlap = overlapTodo([started("#20 `a` ∩ `a`", "why")], authors);
    const review = { verdict: "approve", findings: [{ severity: "minor" }] };
    expect(todos({ plan, criteriaChanges: 1, overlap, review })).toEqual([
      MERGE_TODOS.auto,
      'Proof criteria changed after start: 1 change, see "Proof criteria".',
      overlap,
      'Review left 1 finding not fixed in this PR (follow-up ticket, wontfix or no resolution), see "Review".',
    ]);
    expect(todos({ plan, overlap: null })).toEqual([MERGE_TODOS.auto]);
  });
});

describe("summary decision", () => {
  const read = (text) => ({ text, errors: [] });
  const code = ["tools/x.mjs", ".aletha/evidence/7/P1.txt"];

  it("refuses a missing file on a code diff whatever origin/main's bundle module names, and an invalid one", () => {
    const missing = {
      refuse: true,
      cause: ".aletha/evidence/7/summary.md is missing",
      next: SUMMARY_HINT,
    };
    expect(summaryDecision({ issue: 7, read: read(null), changed: code })).toEqual(missing);
    // The input the transition read (#150) no longer changes the decision.
    expect(
      summaryDecision({ issue: 7, read: read(null), judgeKnows: false, changed: code }),
    ).toEqual(missing);
    expect(
      summaryDecision({ issue: 7, read: read("## Summary\n\nx\n"), changed: code }),
    ).toMatchObject({
      refuse: true,
      cause: expect.stringContaining(
        '.aletha/evidence/7/summary.md is invalid:\n  line 4: "## Changes" is missing',
      ),
    });
  });

  it("falls back to a generated summary when the diff changes only Markdown", () => {
    expect(summaryDecision({ issue: 7, read: read(null), changed: ["README.md"] })).toEqual({
      summary: null,
      fallback:
        "the diff changes only Markdown, so `summary.md` is optional and this branch has none",
    });
    expect(
      summaryDecision({ issue: 7, read: read(summary()), changed: code }).summary.afterMerge,
    ).toHaveLength(2);
  });
});

describe("PR body order", () => {
  const policy = { autoMerge: native, codeOwner: "AlxBiermann" };
  const review = {
    schema: 1,
    issue: 7,
    reviewer: "omp task/reviewer",
    changedHash: "a".repeat(64),
    verdict: "approve",
    findings: [
      { severity: "major", file: "tools/x.mjs", line: 4, summary: "bug", resolution: "fixed" },
    ],
  };
  const MACHINE = ["Proof criteria", "Evidence", "Review", "Protected paths", "Identity"];

  function body(decision, hitsOf = hits.slice(0, 2), extra = {}) {
    const parts = {
      issue: 7,
      summary: decision,
      evidence: {
        summary: "| id |\n\n<details><summary>P1</summary>\n\nok\n\n</details>\n",
        total: 2,
        failed: [],
      },
      hits: hitsOf,
      review,
      criteria: "Frozen.",
      frozen: { changes: [] },
      facts: shared,
      opener: null,
      policy,
      ...extra,
    };
    return shipPrBody(
      parts,
      shipPlan({
        author: OWNED,
        hits: hitsOf,
        autoMerge: native,
        protectedCheck: null,
        armed: false,
      }),
    );
  }

  const written = { summary: parseSummary(summary()), fallback: null };

  it("puts Summary and What you need to do before every machine section, then Changes, Risks, Untested", () => {
    const text = body(written);
    const headings = [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    expect(headings).toEqual([
      "Summary",
      "What you need to do",
      "Changes",
      "Risks and deviations",
      "Untested until merge",
      ...MACHINE,
    ]);
    expect(
      text.startsWith(
        `Closes #7\n\n## Summary\n\n${SECTIONS.Summary}\n\n## What you need to do\n\n- ${MERGE_TODOS.bypass}\n`,
      ),
    ).toBe(true);
    expect(text).toContain(
      "- After merge: Run `node tools/setup/github.mjs --apply`.\n- After merge: Comment on #12 by hand.\n",
    );
    expect(text).not.toContain("## After merge");
  });

  it("folds the evidence table and transcripts, and the review findings, into <details>", () => {
    const sections = parseSections(body(written)).sections;
    expect(sections.get("Evidence")).toBe(
      "2 proofs, all as expected.\n\n<details><summary>Proof table and transcripts</summary>\n\n| id |\n\n<details><summary>P1</summary>\n\nok\n\n</details>\n\n</details>",
    );
    const reviewText = sections.get("Review");
    expect(reviewText.split("\n")[0]).toBe("approve; 1 major fixed");
    expect(reviewText).toMatch(
      /^approve; 1 major fixed\n\n<details><summary>Reviewer and findings<\/summary>\n\nReviewer: .*\| major \|.*\n\n<\/details>$/s,
    );
  });

  it("keeps a hand-added section and its text over a second ship, and marks a fallback as generated", () => {
    const first = body(written);
    const edited = `${first}\n## Notes\n\nSee the owner checklist.\n`;
    const second = mergePrBody(edited, body(written));
    expect(second).toBe(`${first.trimEnd()}\n\n## Notes\n\nSee the owner checklist.\n`);
    const fallback = body(
      {
        summary: null,
        fallback:
          "the diff changes only Markdown, so `summary.md` is optional and this branch has none",
      },
      [],
    );
    expect(parseSections(fallback).sections.get("Summary")).toBe(
      "_Generated by `ship`, not written by the agent: the diff changes only Markdown, so `summary.md` is optional and this branch has none. The PR title and #7 say what this PR does._",
    );
    // A later body without a summary drops the old Changes instead of keeping it as hand-added.
    const merged = mergePrBody(second, fallback);
    expect(merged).not.toContain("## Changes");
    expect(merged.endsWith("## Notes\n\nSee the owner checklist.\n")).toBe(true);
  });

  it("the PR body's to-dos name the files outside Scope, and hold no such item without them", () => {
    const todoOf = (text) => parseSections(text).sections.get("What you need to do");
    const outside = todoOf(body(written, [], { outsideScope: ["README.md"] }));
    expect(outside).toContain(
      "- 1 changed file is outside the ticket's Scope: `README.md`. A report only: check that this ticket needed the change; the merge path does not depend on the Scope.",
    );
    expect(todoOf(body(written, [], { outsideScope: [] }))).not.toContain("outside the ticket's");
    expect(todoOf(body(written, []))).not.toContain("outside the ticket's");
  });
});
