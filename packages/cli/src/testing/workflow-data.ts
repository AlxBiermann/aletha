// The rendered pull-request workflow as data, for the tests of the gate's and the evidence jobs.
export interface Step {
  name?: string;
  uses?: string;
  with?: Record<string, string>;
  if?: string;
  "working-directory"?: string;
  env?: Record<string, string>;
  run?: string;
}
export interface Job {
  name: string;
  needs?: string;
  if?: string;
  permissions: Record<string, string>;
  steps: Step[];
  [key: string]: unknown;
}
interface Workflow {
  name: string;
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<string, Job>;
}

/** The step that puts the head commit on a branch of its own name, as `judge` and `evidence` run it. */
export const NAME_BRANCH =
  'test "$(git rev-parse HEAD)" = "$HEAD_SHA" && git switch --quiet --force-create "$HEAD_REF"';

export type JobId = "judge" | "publish" | "evidence" | "evidence-link";
/** The jobs that read the pull request, and those whose token can write. */
export const READERS: readonly JobId[] = ["judge", "evidence"];
export const WRITERS: readonly JobId[] = ["publish", "evidence-link"];
export const JOBS: readonly JobId[] = ["judge", "publish", "evidence", "evidence-link"];

/** Stage 0's YAML reader: each test file loads it itself, so what it imports stays literal. */
type ParseYaml = (text: string) => unknown;

/** `parse` for a rendering, and `job` for one of its jobs; a job it has not fails the test there. */
export function workflowReader(parseYaml: ParseYaml): {
  readonly parse: (text: string) => Workflow;
  readonly job: (text: string, id: JobId) => Job;
} {
  const parse = (text: string) => parseYaml(text) as Workflow;
  const job = (text: string, id: JobId) => {
    const found = parse(text).jobs[id];
    if (found === undefined) throw new Error(`the rendering has no job ${id}`);
    return found;
  };
  return { parse, job };
}

/** The `uses:` values of `text` with their trailing tag comment, as written. */
export const usesLines = (text: string): string[] =>
  text.split("\n").flatMap((line) => {
    const match = /^\s*(?:- )?uses: (.+)$/.exec(line);
    return match?.[1] === undefined ? [] : [match[1]];
  });
