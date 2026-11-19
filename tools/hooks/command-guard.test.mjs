import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkCommand } from "./command-guard.mjs";

const GUARD = fileURLToPath(new URL("./command-guard.mjs", import.meta.url));

function hook(stdin) {
  return spawnSync(process.execPath, [GUARD], { input: stdin, encoding: "utf8" });
}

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
  // Shell reserved words, groups and subshells
  "if pnpm gate; then git push --force; fi",
  "for i in 1 2 3; do gh pr merge 12 --auto --squash && break; sleep 5; done",
  "while ! gh pr merge 12 --squash; do sleep 10; done",
  "until gh pr merge 12; do sleep 10; done",
  "if false; then :; elif true; then gh pr merge 12; else git push -f; fi",
  "! git push -f",
  "{ gh pr merge 3; }",
  "( gh pr merge 3 )",
  "pnpm gate || { git commit --no-verify -m wip; }",
  "if true; then gh pr merge 12; fi",
  // gh subcommands after flags, or hidden in a variable or substitution
  "gh pr -R o/r merge 3",
  "gh pr -R AlxBiermann/trellis merge 12 --squash",
  "gh pr --repo=o/r merge 3",
  "gh -R o/r pr merge 3",
  "m=merge; gh pr $m 12",
  'gh pr "$m" 12',
  "gh pr `echo merge` 12",
  "gh pr $(echo merge) 12",
  "gh auth token",
  "gh auth -h github.com token",
  "gh workflow disable protected-paths",
  "gh workflow -R o/r disable gate",
  "gh repo edit --visibility public",
  "gh api -X PATCH -H 'Accept: application/json' repos/o/r/rulesets/1",
  // Wrappers
  "pnpm exec gh pr merge 12",
  "pnpm dlx gh pr merge 12",
  "npx gh pr merge 12",
  "npx -p gh gh pr merge 12",
  "echo 12 | xargs gh pr merge",
  "xargs -I {} gh pr merge {} < prs.txt",
  "pnpm exec git push --force",
  // API merges by URL or mutation
  "gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }'",
  "gh api graphql -F 'query=mutation { enablePullRequestAutoMerge(input: {}) { clientMutationId } }'",
  "gh api graphql --raw-field=query='mutation { mergePullRequest(input: {}) { clientMutationId } }'",
  'curl -X PUT -H "Authorization: Bearer $(gh auth token)" https://api.github.com/repos/o/r/pulls/12/merge',
  'curl -X PUT -H "Authorization: Bearer $TOKEN" https://api.github.com/repos/o/r/pulls/12/merge',
  "curl --url https://api.github.com/repos/o/r/pulls/12/merge -X PUT",
  'curl -sd \'{"query":"mutation { mergePullRequest(input: {}) { clientMutationId } }"}\' https://api.github.com/graphql',
  'curl --data-raw=\'{"query":"mutation { enablePullRequestAutoMerge(input: {}) { x } }"}\' https://api.github.com/graphql',
  'wget --method=PUT --header="Authorization: Bearer $TOKEN" https://api.github.com/repos/o/r/pulls/12/merge',
  'wget --post-data=\'{"query":"mutation { mergePullRequest(input: {}) { x } }"}\' https://api.github.com/graphql',
  // Hooks path via the environment
  "export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null; git push",
  "declare -x GIT_CONFIG_KEY_0=core.hooksPath",
  "export GIT_CONFIG_PARAMETERS=\"'core.hooksPath'='/dev/null'\"",
  "env GIT_CONFIG_PARAMETERS=\"'core.hooksPath'='/dev/null'\" git push",
  // The App token helper: its credential reply and the child of `exec` hold a token (#123)
  "node tools/identity/app-token.mjs git-credential get",
  "node ./tools/identity/app-token.mjs git-credential get < req.txt",
  "printf 'protocol=https\\nhost=github.com\\n' | node tools/identity/app-token.mjs git-credential get",
  "node --no-warnings tools/identity/app-token.mjs git-credential get",
  "cd tools/identity && node app-token.mjs git-credential get",
  "TRELLIS_APP_CONFIG=/x.json env node tools/identity/app-token.mjs git-credential get",
  "pnpm exec node tools/identity/app-token.mjs git-credential get",
  "bash -c 'node tools/identity/app-token.mjs git-credential get'",
  "tools/identity/app-token.mjs git-credential get",
  'node tools/identity/app-token.mjs "$OP" get',
  'node "$HELPER" git-credential get',
  "printf 'protocol=https\\nhost=github.com\\n' | git credential fill",
  "git -C /tmp/repo credential fill",
  "node tools/identity/app-token.mjs exec -- gh pr merge 1 --squash",
  "node tools/identity/app-token.mjs exec gh pr merge 1",
  "node tools/identity/app-token.mjs exec -- git push --force",
  "node tools/identity/app-token.mjs exec -- gh auth token",
  "node tools/identity/app-token.mjs exec -- gh auth status --show-token",
  "node tools/identity/app-token.mjs exec -- gh auth status -t",
  "node tools/identity/app-token.mjs exec -- printenv",
  "node tools/identity/app-token.mjs exec -- printenv GH_TOKEN",
  "node tools/identity/app-token.mjs exec -- env",
  "node tools/identity/app-token.mjs exec -- bash -c 'echo $GH_TOKEN'",
  "node tools/identity/app-token.mjs exec -- sh -c env",
  "node tools/identity/app-token.mjs exec -- node -e 'console.log(process.env)'",
  "node tools/identity/app-token.mjs exec -- gh api -H 'X: GH_TOKEN' user",
  // Review of #123: other runners, wrappers, expansions and what `exec` may run
  "node $EMPTY tools/identity/app-token.mjs git-credential get",
  'node --require "$X" tools/identity/app-token.mjs git-credential get',
  "node tools/identity/app-token.mj? git-credential get",
  "node tools/identity/app-token.mjs {git-credential,} get",
  "node tools/identity/app-token.mjs {exec,} -- printenv",
  "node tools/identity/app-token.mj? {git-credential,} get",
  "pnpm node tools/identity/app-token.mjs git-credential get",
  "npm exec -- node tools/identity/app-token.mjs git-credential get",
  "sudo -u me node tools/identity/app-token.mjs git-credential get",
  "arch -arm64 node tools/identity/app-token.mjs git-credential get",
  "S=tools/identity/app-token.mjs; node $S git-credential get",
  "git credential $OP",
  "git -c alias.cf='credential fill' cf",
  "node tools/identity/app-token.mjs exec -- gh auth git-credential get",
  "node tools/identity/app-token.mjs exec -- gh auth status --show-token=true",
  "node tools/identity/app-token.mjs exec -- gh auth status -at",
  "node tools/identity/app-token.mjs exec -- gh --hostname github.com auth status --show-token",
  "node tools/identity/app-token.mjs exec -- gh alias set x '!env'",
  "node tools/identity/app-token.mjs exec -- gh extension exec x",
  "node tools/identity/app-token.mjs exec -- gh config get editor",
  "node tools/identity/app-token.mjs exec -- git -c alias.x='!env' x",
  "node tools/identity/app-token.mjs exec -- git config alias.x '!env'",
  "node tools/identity/app-token.mjs exec -- git rebase -x env main",
  "node tools/identity/app-token.mjs exec -- git submodule foreach env",
  "node tools/identity/app-token.mjs exec -- env -S'sh -c env' gh",
  "node tools/identity/app-token.mjs exec -- time -o gh printenv",
  "node tools/identity/app-token.mjs exec -- pnpm exec gh pr create --title x --body y",
  "node tools/identity/app-token.mjs exec -- node tools/ticket.mjs ship",
  "node tools/identity/app-token.mjs exec -- git $SUB",
  // Re-review of #123
  "node tools/identity/app-token.mjs exec -- git fetch --upload-pack='env>&2;git-upload-pack' .",
  "node tools/identity/app-token.mjs exec -- git ls-remote --upload-pack=x .",
  "node tools/identity/app-token.mjs exec -- git ls-remote -u x .",
  "node tools/identity/app-token.mjs exec -- git push --receive-pack=x origin HEAD",
  "node tools/identity/app-token.mjs exec -- git push --exec=x origin HEAD",
  "node tools/identity/app-token.mjs exec -- git pull origin main",
  "node tools/identity/app-token.mjs exec -- gh api user --jq env",
  "node tools/identity/app-token.mjs exec -- gh api user -q '$ENV'",
  "node tools/identity/app-token.mjs exec -- gh repo clone o/r -- --upload-pack=x",
  "node tools/identity/App-Token.mjs exec -- printenv",
  "node tools/identity/APP-TOKEN.mjs git-credential get",
  "node {tools/identity/app-token.mjs,git-credential,get}",
  "{node,tools/identity/app-token.mjs,exec,--,printenv}",
  "echo exec -- printenv | xargs node tools/identity/app-token.mjs",
  "printf 'git-credential\\nget\\n' | xargs node tools/identity/app-token.mjs",
  "GIT_SSH_COMMAND='sh -c env' node tools/identity/app-token.mjs exec -- git fetch ssh://h/r",
  "PATH=/tmp/x:$PATH node tools/identity/app-token.mjs exec -- gh pr view 1",
  "env PATH=/tmp/x node tools/identity/app-token.mjs exec -- gh pr view 1",
  "sudo -u me git credential fill",
  "arch -arm64 git credential fill",
  "nice -n 5 git credential fill",
  "npm exec -- git credential fill",
  "echo fill | xargs git credential",
  "GIT credential fill",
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
  "git commit -uno -m x",
  "git commit -u -m x",
  "gh issue comment 3 --body 'enablePullRequestAutoMerge is off here'",
  "gh pr create --title x --body 'see pulls/12/merge and mergePullRequest'",
  "gh pr view 12 --json mergeStateStatus",
  "gh pr -R o/r view 12",
  "pnpm exec gh pr view 12",
  "npx gh pr view 12",
  "gh api repos/o/r/pulls/12 --jq .mergeable",
  "curl -H 'X-Note: mergePullRequest' https://api.github.com/repos/o/r/pulls/12",
  "if pnpm gate; then echo green; fi",
  "for f in a b; do echo $f; done",
  "( cd packages/core && pnpm exec vitest run )",
  "export GIT_CONFIG_COUNT=0",
  "gh auth status",
  "bash tools/smoke.sh",
  "node tools/identity/app-token.mjs check",
  "node tools/identity/app-token.mjs exec -- gh pr view 12",
  "node tools/identity/app-token.mjs exec -- gh -R o/r pr create --title x --body y",
  "node tools/identity/app-token.mjs exec -- gh api repos/o/r/pulls/12",
  "node tools/identity/app-token.mjs exec -- git fetch origin",
  "TRELLIS_APP_CONFIG=/x.json node tools/identity/app-token.mjs exec -- gh pr view 1",
  "node tools/identity/app-token.mjs exec -- git push -u origin HEAD",
  "node tools/identity/app-token.mjs exec -- gh pr create --title x --body y --editor",
  "wc -l tools/identity/app-token.mjs tools/identity/*.test.mjs",
  "pnpm exec eslint tools/identity/app-token.mjs tools/hooks/*.mjs",
  "git add tools/identity/app-token.mjs tools/hooks/*.mjs",
  "rg -n app-token.mjs $FILES",
  "cat tools/identity/app-token.mjs | head -5",
  "git add tools/identity/app-token.mjs tools/identity/app-token.test.mjs",
  "pnpm exec prettier --write tools/identity/app-token.mjs",
  "git grep credential fill",
  "git commit -m credential fill",
  "node tools/identity/app-token.mjs exec -- git push -u origin HEAD",
  "git credential-cache exit",
  "git commit -m 'git credential fill is denied'",
  "node tools/ticket.mjs ship -- exec git-credential",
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

describe("hook CLI", () => {
  it("denies a forbidden command", () => {
    const result = hook(JSON.stringify({ tool_input: { command: "pnpm exec gh pr merge 12" } }));
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
  });

  it("prints nothing for an allowed command", () => {
    const result = hook(JSON.stringify({ tool_input: { command: "git commit -uno -m x" } }));
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
  });

  it.each(["not json", "", "{"])("fails closed on unreadable input %j", (stdin) => {
    const result = hook(stdin);
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout).hookSpecificOutput;
    expect(output.permissionDecision).toBe("deny");
    expect(output.permissionDecisionReason).toContain("unreadable hook input");
  });
});
