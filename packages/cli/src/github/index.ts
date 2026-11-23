// The CLI's GitHub client: the token lookup and the calls, with the network boundary every
// command that talks to GitHub shares. Other modules reach it only through this file.
export { GithubApi, GithubFailure, RateLimited } from "./client.ts";
export type { FetchFn, GithubCaller, Reply } from "./client.ts";
export { githubToken } from "./token.ts";
