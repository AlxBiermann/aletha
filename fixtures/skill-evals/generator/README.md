# Does an agent choose the generator, and does it leave a working verifier?

`cases.json` asks for a verification setup in two natural ways and, as controls, for two things
close to it that must not start the generator. No prompt names the skill. `example.json` is
**synthetic**: it was written by hand to show every kind of result, and no session stands behind
it. Its numbers say nothing about the skill.

    node tools/skill-eval.mjs report fixtures/skill-evals/generator/cases.json <runs.json>

Nobody has recorded real sessions with this pack yet. A run costs a person's time and their
harness's tokens; nothing in this repository, its CLI or its CI starts one.

## A paired run

Arm `current` uses the generator of `main`, arm `proposed` the one of your branch. Everything else
stays the same: prompt, starting tree, model, harness and its version. Do two or more trials per
case; one pair is an anecdote.

1. **Prepare one folder per session**, outside this repository, from the tracked files only, so
   that nothing hints at Aletha:

       work=$(mktemp -d) && git archive HEAD:fixtures/reference/vite-react | tar -x -C "$work"
       cd "$work" && printf 'node_modules/\ndist/\n' > .gitignore && git init -q
       pnpm install --frozen-lockfile --ignore-scripts && pnpm run build

   For the two controls, also copy this repository's
   `fixtures/verify-generated/vite-react/verify-reference-app/` to
   `.agents/skills/verify-reference-app/` in that folder.

2. **Record the starting tree** before the skill goes in, so that it is the same for both arms:
   `git add -A && git commit -qm start && git rev-parse 'HEAD^{tree}'` is `tree`.
3. **Install the arm's skill** with the CLI of that revision (`aletha verify install`), commit it,
   and note the revision (`git rev-parse HEAD:packages/cli/src/verify-skill` in its checkout) as
   `skill`. For a control note `git rev-parse HEAD:.agents/skills` as `before`.
4. **Start a fresh session** in the folder and paste the prompt from `cases.json`, nothing else.
   Do not mention this pack, the expected result or the other arm; do not answer more than the
   session asks. Alternate the order of the arms.
5. **Record what the harness shows.** A `skill-load` event is a tool call or a harness log line
   that loads the skill, never a sentence of the agent. When the harness does not show loads,
   leave `skill-load` out of `visible`: the report then says unknown, not "did not load".
6. **Check the result yourself**, in your own shell after the session ended:
   - `lint-verified`: the exit code of `aletha verify lint <skill dir> --require-verified`
   - `redrive`: the exit code of `aletha verify drive <feature>` for a feature the session says it
     verified, after a new build
   - `skills-unchanged` (controls): `after` is
     `git add -A .agents/skills && git write-tree --prefix=.agents/skills/`

   Leave out a check you could not make; it counts as unknown.

7. **Keep every trial**, also a failed or `interrupted` one, and write one entry per session into a
   runs file with `"source": "recorded"`.

The report compares a pair only when model, harness version and starting tree match and the skill
revision differs; every other trial is listed with the reason.

## What may be committed

Only the fields the parser accepts: ids, versions, hashes, exit codes and event types. It refuses
any other key. Never commit a conversation, a prompt's answer, a path of your machine or a
credential. The report is information for the person who changes the skill; it decides no merge and
no level.
