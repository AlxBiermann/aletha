import { z } from "zod";
import { GithubResponseError } from "./github-snapshot-api.ts";
import { issueLines } from "./github-snapshot.ts";

// The issues and comments the factory writes, as GitHub's REST API lists them. Pure.

/** An issue or a comment on one, and whether someone with a say in the repository wrote it. */
export interface Written {
  readonly number: number | null;
  readonly body: string;
  readonly trusted: boolean;
}

const writtenSchema = z.object({
  number: z.int().positive().optional(),
  body: z.string().nullable(),
  author_association: z.string(),
  user: z.object({ type: z.string() }).nullable(),
  pull_request: z.unknown().optional(),
});

const MEMBERS = ["OWNER", "MEMBER", "COLLABORATOR"];

/**
 * A page of issues or comments, pull requests left out. `trusted`: a bot or a member wrote it. Anyone
 * can open an issue in a public repository, with any first line.
 */
export function parseWritten(json: unknown): Written[] {
  const result = z.array(writtenSchema).safeParse(json);
  if (!result.success) throw new GithubResponseError(issueLines(result.error.issues));
  return result.data
    .filter((entry) => entry.pull_request === undefined)
    .map(({ number, body, author_association: association, user }) => ({
      number: number ?? null,
      body: body ?? "",
      trusted: user?.type === "Bot" || MEMBERS.includes(association),
    }));
}

/** The number of the issue or pull request GitHub's answer names. */
export function parseNumber(json: unknown): number {
  const result = z.object({ number: z.int().positive() }).safeParse(json);
  if (result.success) return result.data.number;
  throw new GithubResponseError(issueLines(result.error.issues));
}

export const ATTENTION_LABEL = "aletha-factory";
const ATTENTION_MARKER = "<!-- aletha:factory -->";

/** The issue for what a merge run left in a state only a person can settle. */
export function attentionNotice(problems: readonly string[]): { title: string; body: string } {
  const lines = [
    ATTENTION_MARKER,
    "A merge run of the factory could not finish something it had begun:",
    "",
    ...problems.map((problem) => `- ${problem}`),
    "",
    "Look at each pull request named here, then close this issue.",
  ];
  return { title: "A merge run needs a person", body: `${lines.join("\n")}\n` };
}

export const isAttentionNotice = (body: string): boolean => body.startsWith(ATTENTION_MARKER);
