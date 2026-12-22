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
