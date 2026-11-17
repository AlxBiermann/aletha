import { describe, expect, it } from "vitest";
import { checkCommand } from "./command-guard.mjs";

const forbidden = [
  "gh pr merge 12 --squash",
  "gh pr merge --auto --squash --delete-branch",
  "gh api -X PUT repos/AlxBiermann/trellis/pulls/12/merge",
  "gh api repos/AlxBiermann/trellis/rulesets",
  "gh api -X POST repos/AlxBiermann/trellis/rulesets --input rules.json",
  "gh api -X PUT repos/AlxBiermann/trellis/branches/main/protection",
  "git push --force",
  "git push -f origin agent/12-x",
  "git push -uf origin agent/12-x",
  "git push --force-with-lease origin agent/12-x",
  "git push --force-with-lease=agent/12-x:abc origin agent/12-x",
  "git push origin +agent/12-x",
  "git push --no-verify",
  "git push origin main",
  "git push origin HEAD:main",
  "git push origin HEAD:refs/heads/main",
  "git push origin --delete main",
  "git commit --no-verify -m wip",
  "git commit -n -m wip",
  "git commit -anm wip",
  "git config core.hooksPath /dev/null",
  "git config --unset core.hooksPath",
  "git -c core.hooksPath=/dev/null push -u origin HEAD",
  "git -C /tmp/repo push --force",
  "/usr/bin/git push --force",
  "pnpm gate && git push --force origin agent/12-x",
  "true; gh pr merge 12",
  "echo ok | git push origin main",
  'sh -c "git push --force"',
  "bash -lc 'gh pr merge 12'",
  "GIT_TRACE=1 git push origin main",
  "env FOO=1 git push --no-verify",
  "timeout 30 git push origin main",
  'echo "$(git push --force)"',
  "eval git push origin main",
];

const allowed = [
  "node tools/ticket.mjs ship",
  "git push -u origin HEAD",
  "git push origin agent/12-x",
  'git commit -m "fix: -n flag"',
  "git commit -m 'docs: explain git push --force'",
  "git commit -am wip",
  "git push --dry-run origin agent/12-x",
  "gh pr view 12",
  "gh issue comment 3 --body 'see rulesets docs'",
  "gh pr checks 12 --watch",
  "gh pr create --title x --body y",
  "gh api repos/AlxBiermann/trellis/rules/branches/main",
  "git config user.name x",
  "git config --get user.email",
  "git checkout main && git pull --ff-only",
  "git log --oneline main",
  "echo 'git push --force'",
  "pnpm gate --only lint,test",
  "gh issue create --body-file - <<'EOF'\nNever run gh pr merge by hand.\nEOF",
];

describe("checkCommand", () => {
  it.each(forbidden)("forbids %s", (cmd) => {
    const verdict = checkCommand(cmd);
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toContain("node tools/ticket.mjs ship");
  });

  it.each(allowed)("allows %s", (cmd) => {
    expect(checkCommand(cmd)).toEqual({ allowed: true, reason: null });
  });
});
