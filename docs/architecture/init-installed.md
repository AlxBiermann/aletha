# What Aletha installed: `.aletha/installed.json`

- **The record of what Aletha wrote (#739, J1).** `aletha update` (#581) replaces a file that came
  from an Aletha template only when the repository has not changed it since. No marker in the
  written files tells that, so `aletha init` and `aletha update` keep a manifest,
  `.aletha/installed.json` (`INSTALLED_PATH`), of the hashes of what they wrote and rendered.
  `packages/core/src/init-installed.ts` holds its model and the rule that classifies a file; it is
  pure: the CLI reads the files, hashes them and writes the manifest (#743 writes it from `init`,
  #744 and #745 read it in `update --check` and `update`).

## The format, version 1

```json
{
  "version": 1,
  "inputs": { "cli": "pnpm exec aletha", "harnesses": ["claude", "omp"], "repo": "acme/shop" },
  "files": {
    ".aletha/gate.json": { "written": "sha256:<64 hex>", "rendered": "sha256:<64 hex>" },
    "AGENTS.md": { "written": null, "rendered": "sha256:<64 hex>" }
  }
}
```

| Key                     | Value                                                                                                                                                                                     |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`               | `1`, the only version                                                                                                                                                                     |
| `inputs.cli`            | `--cli` as `init` used it, under `init`'s own rule (`isCliLine`): one line, not blank, no C0 or C1 control character (TAB and NEL among them), no line or paragraph separator             |
| `inputs.harnesses`      | the harnesses whose files were rendered, names of `STOP_HOOK_HARNESSES`, each once                                                                                                        |
| `inputs.repo`           | `<owner>/<repo>` of letters, digits, `_`, `.` and `-`, neither part `.` or `..`, `init`'s `--repo` rule (`isRepoName`); `null` when none was known                                        |
| `files.<path>`          | one entry per path Aletha rendered: relative to the root, `/`-separated, not empty, no `.`, `..`, `.git` (any case) or empty segment, no backslash, no control character, not `__proto__` |
| `files.<path>.written`  | the hash of the bytes Aletha last wrote there; `null` when Aletha never wrote the path (it was there before, such as an `AGENTS.md` `init` only advises on)                               |
| `files.<path>.rendered` | the hash of what Aletha last rendered for the path, written or only shown                                                                                                                 |

`inputs` are the values that decide the rendered variant, so `update` renders what `init`
rendered. A hash is `sha256:` and 64 lower-case hex digits of the file's bytes; core checks only
that form, the caller computes it.

- **Reading.** `readInstalled(text)` is what a command calls on the file's text, in any
  formatting (a repository may run a formatter over it). It refuses a text longer than 1048576
  characters, one that is not JSON, and a key an object holds twice (`<key>: the key appears
twice`): `JSON.parse` keeps the last of two, while a person reviewing the diff reads the first.
  Then it checks the value as `parseInstalled(value)` does, which returns the manifest or throws
  an `InstalledError` whose `issues` hold one `<key>: <message>` line per problem (the
  `PolicyError` pattern): a version other than 1, a hash of another form, a refused path, an
  unknown or repeated harness, a `cli` or `repo` that `init` would refuse as an option, and each
  unknown key. A key names its place as `files["AGENTS.md"].written`, so a path holding dots stays
  readable. The values `update` renders hooks, the workflow and the policy from pass the same
  rules as `init`'s options, so an edited manifest smuggles nothing into them.
- **Writing.** `renderInstalled(manifest)` gives two-space JSON with a final newline, keys in the
  order above, paths sorted by code unit and harnesses in `STOP_HOOK_HARNESSES` order: equal
  manifests are equal bytes, and a run that changes nothing leaves the file as it was.

## Untouched or changed: `fileState`

`fileState({ entry, present, rendered })` compares three hashes: `entry`, the path's record or
undefined; `present`, the hash of the file there now or `null` when nothing is there; `rendered`,
the hash of what this Aletha renders for the path. The first row that matches decides:

| Case                                                | `state`            | `behind`                                  |
| --------------------------------------------------- | ------------------ | ----------------------------------------- |
| `present` equals `rendered`                         | `current`          | no                                        |
| absent, an entry                                    | `deleted locally`  | no: deleted on purpose, not brought back  |
| absent, no entry                                    | `will be created`  | yes                                       |
| `present` equals `entry.written`                    | `will be replaced` | yes                                       |
| otherwise (no entry, or changed since Aletha wrote) | `changed locally`  | yes unless `entry.rendered` is `rendered` |

`behind` is what `update --check` fails on. A file without a record that differs from the template
counts as changed locally: a repository set up before the manifest existed loses no local change.
A changed file stays behind until `update` has shown the person its new template once and recorded
that rendering as `rendered`; a later Aletha with another template makes it behind again.
Hook files follow `init`'s merge (`planStopHook`), not this rule (#581).
