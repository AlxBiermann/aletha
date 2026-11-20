// Tracker adapter `github-project` (#127): a GitHub Project of `.trellis/policy.json`
// (`board.owner`, `board.number`) holds Status, Priority and Size as single-select fields, read
// over GraphQL and written with `gh project`. A GitHub App cannot use a user-owned Project, so its
// calls always act as the ambient login, also under `identity.agent: "app"` (#125).
import {
  Refusal,
  ambientGh as gh,
  ambientGhJson as ghJson,
  ambientGhOk as ghOk,
  tail,
} from "../github.mjs";

export const NAME = "github-project";

const SINGLE_SELECT_NAME = "... on ProjectV2ItemFieldSingleSelectValue { name }";

const PROJECT_QUERY = `query($owner: String!, $number: Int!) {
  repositoryOwner(login: $owner) { ... on ProjectV2Owner { projectV2(number: $number) {
    id
    fields(first: 30) { nodes { ... on ProjectV2SingleSelectField { id name options { id name } } } }
  } } }
}`;

const BOARD_QUERY = `query($owner: String!, $number: Int!, $cursor: String) {
  repositoryOwner(login: $owner) { ... on ProjectV2Owner { projectV2(number: $number) {
    items(first: 100, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        content { ... on Issue { number state title repository { nameWithOwner } } }
        status: fieldValueByName(name: "Status") { ${SINGLE_SELECT_NAME} }
        priority: fieldValueByName(name: "Priority") { ${SINGLE_SELECT_NAME} }
        size: fieldValueByName(name: "Size") { ${SINGLE_SELECT_NAME} }
      }
    }
  } } }
}`;

const ISSUE_ITEMS_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { issue(number: $number) {
    projectItems(first: 10) { nodes {
      id
      project { number }
      status: fieldValueByName(name: "Status") { ${SINGLE_SELECT_NAME} }
    } }
  } }
}`;

const FIELD_NAMES = ["Status", "Priority", "Size"];

const QUERY_HINT =
  "check `gh auth status` and the GitHub API rate limit (gh api rate_limit), then run the command again; an App token cannot use a user-owned Project: set tracker.adapter to github-labels in .trellis/policy.json, or run with the owner's login";

/** `gh api graphql`; numbers are passed typed, null variables are omitted. Returns `data`. */
function graphql(query, variables) {
  const args = ["api", "graphql", "-f", `query=${query}`];
  for (const [name, value] of Object.entries(variables)) {
    if (value === null || value === undefined) continue;
    args.push(typeof value === "number" ? "-F" : "-f", `${name}=${value}`);
  }
  const result = gh(args);
  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    parsed = null;
  }
  if (result.code !== 0 || !parsed?.data) {
    throw new Refusal(
      `GitHub GraphQL query failed (${JSON.stringify(variables)}):\n${tail(result.out, 20)}`,
      QUERY_HINT,
    );
  }
  return parsed.data;
}

/** The interface's item of a board node, or null for a draft, a PR or an issue of another repo. */
function itemOfNode(node, repo) {
  const content = node.content;
  if (typeof content?.number !== "number") return null;
  if (content.repository.nameWithOwner.toLowerCase() !== repo.toLowerCase()) return null;
  return {
    ref: node.id,
    number: content.number,
    title: content.title,
    state: content.state,
    status: node.status?.name ?? null,
    priority: node.priority?.name ?? null,
    size: node.size?.name ?? null,
  };
}

/**
 * GitHub Project tracker. Project id and single-select fields are read once per process; items are
 * read with minimal GraphQL selections (one point per 100 items). `ref` is the board item id.
 */
export class GithubProject {
  constructor(policy) {
    this.name = NAME;
    this.settleMs = 3000;
    this.where = "the project board";
    /** Issue items of other repositories the last `items()` skipped (migrate-labels reports them). */
    this.foreign = 0;
    this.owner = policy.board.owner;
    this.number = Number(policy.board.number);
    const [repoOwner, repoName] = policy.board.repo.split("/");
    this.repo = policy.board.repo;
    this.repoOwner = repoOwner;
    this.repoName = repoName;
  }

  notFound() {
    return new Refusal(
      `project ${this.owner}/${this.number} not found`,
      "fix board.owner and board.number in .trellis/policy.json",
    );
  }

  get project() {
    if (!this.cachedProject) {
      const data = graphql(PROJECT_QUERY, { owner: this.owner, number: this.number });
      const project = data.repositoryOwner?.projectV2;
      if (!project) throw this.notFound();
      this.cachedProject = {
        id: project.id,
        fields: project.fields.nodes.filter((field) => field.name !== undefined),
      };
    }
    return this.cachedProject;
  }

  get projectId() {
    return this.project.id;
  }

  field(name) {
    const field = this.project.fields.find((f) => f.name === name);
    if (!field || !Array.isArray(field.options)) {
      throw new Refusal(
        `project ${this.owner}/${this.number} has no single-select field "${name}"`,
        `add the field to the project board, then run the command again`,
      );
    }
    return field;
  }

  /** `{ Status, Priority, Size }`: option names in board order (empty for a missing field). */
  fields() {
    const names = (name) => this.project.fields.find((f) => f.name === name)?.options ?? [];
    return Object.fromEntries(FIELD_NAMES.map((name) => [name, names(name).map((o) => o.name)]));
  }

  /** `{ fieldId, optionId, field, name }`; an unknown option name refuses with the options. */
  option(fieldName, optionName) {
    const field = this.field(fieldName);
    const option = field.options.find((o) => o.name === optionName);
    if (!option) {
      throw new Refusal(
        `unknown ${fieldName} "${optionName}"; existing: ${field.options.map((o) => o.name).join(", ")}`,
        `use one of the existing ${fieldName} names`,
      );
    }
    return { fieldId: field.id, optionId: option.id, field: fieldName, name: optionName };
  }

  /** Rank of an option in board order (unset or unknown sorts last). */
  rank(fieldName, optionName) {
    const index = this.field(fieldName).options.findIndex((o) => o.name === optionName);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  }

  /** Issue items of this repo on the board, open and closed (see `itemOfNode`). */
  items() {
    const items = [];
    let foreign = 0;
    let cursor = null;
    do {
      const variables = { owner: this.owner, number: this.number, cursor };
      const page = graphql(BOARD_QUERY, variables).repositoryOwner?.projectV2?.items;
      if (!page) throw this.notFound();
      for (const node of page.nodes) {
        const item = itemOfNode(node, this.repo);
        if (item !== null) items.push(item);
        else if (typeof node.content?.number === "number") foreign++;
      }
      cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    } while (cursor !== null);
    this.foreign = foreign;
    return items;
  }

  /** The board item of one issue as `{ ref, status }`, or null when it is not on the board. */
  item(n) {
    const variables = { owner: this.repoOwner, name: this.repoName, number: n };
    const nodes = graphql(ISSUE_ITEMS_QUERY, variables).repository?.issue?.projectItems.nodes;
    const node = (nodes ?? []).find((candidate) => candidate.project?.number === this.number);
    return node ? { ref: node.id, status: node.status?.name ?? null } : null;
  }

  /** Adds the issue `{ url }` to the board; returns the item id. */
  add(issue) {
    return ghJson([
      "project",
      "item-add",
      String(this.number),
      "--owner",
      this.owner,
      "--url",
      issue.url,
      "--format",
      "json",
    ]).id;
  }

  addCommand(issue) {
    return `gh project item-add ${this.number} --owner ${this.owner} --url ${issue.url}`;
  }

  /** Re-reads the issue's Status and sets it only if it differs (adds a missing item). */
  ensureStatus(n, url, option) {
    const item = this.item(n);
    if (item && item.status === option.name) return;
    this.set(item?.ref ?? this.add({ number: n, url }), option);
  }

  set(itemId, option) {
    ghOk([
      "project",
      "item-edit",
      "--id",
      itemId,
      "--project-id",
      this.projectId,
      "--field-id",
      option.fieldId,
      "--single-select-option-id",
      option.optionId,
    ]);
  }
}
