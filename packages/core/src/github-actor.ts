import { z } from "zod";

/**
 * Who acted on a pull request, never their login: `pr-author` is the pull request's own author,
 * `bot` an app or a `[bot]` account, `unknown` a deleted account.
 */
export const AUTHOR_KINDS = ["human", "pr-author", "bot", "unknown"] as const;
type AuthorKind = (typeof AUTHOR_KINDS)[number];

/** `{ __typename login }` of an actor in a GraphQL response. */
export const actorSchema = z.object({ __typename: z.string().min(1), login: z.string().min(1) });
type Actor = z.infer<typeof actorSchema>;

/**
 * The kind of `actor` on a pull request by `prAuthor` (a login; null: a deleted account), in this
 * order: `unknown` without an actor (a deleted account), `bot` for `__typename` `Bot` or a login
 * ending in `[bot]`, `pr-author` for the pull request's author (logins compared
 * case-insensitively, as GitHub does), else `human`.
 */
export function authorKind(actor: Actor | null, prAuthor: string | null): AuthorKind {
  if (actor === null) return "unknown";
  if (actor.__typename === "Bot" || actor.login.endsWith("[bot]")) return "bot";
  if (prAuthor?.toLowerCase() === actor.login.toLowerCase()) return "pr-author";
  return "human";
}
