// The GitHub project board of `.trellis/policy.json` (`board.owner`, `board.number`): items,
// single-select fields, and Status changes, over GraphQL and `gh project`.
// The board is a user-owned Project, which a GitHub App cannot use: its calls always act as the
// ambient login, also under `identity.agent: "app"` (#125; #127 makes it one tracker adapter).
import {
  Refusal,
  ambientGh as gh,
  ambientGhJson as ghJson,
  ambientGhOk as ghOk,
  tail,
} from "./github.mjs";

/** Value of a project field on a board item (`status`, `priority`). */
export function fieldValue(item, name) {
  return item[name.toLowerCase()] ?? null;
}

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
      "check `gh auth status` and the GitHub API rate limit (gh api rate_limit), then run the command again",
    );
  }
  return parsed.data;
}

/**
 * GitHub project board. Project id and single-select fields are read once per process; items are
 * read with minimal GraphQL selections (one point per 100 items).
 */
export class Board {
  constructor(policy) {
    this.owner = policy.board.owner;
    this.number = Number(policy.board.number);
    const [repoOwner, repoName] = policy.board.repo.split("/");
    this.repo = policy.board.repo;
    this.repoOwner = repoOwner;
    this.repoName = repoName;
  }

  get project() {
    if (!this.cachedProject) {
      const data = graphql(PROJECT_QUERY, { owner: this.owner, number: this.number });
      const project = data.repositoryOwner?.projectV2;
      if (!project) {
        throw new Refusal(
          `project ${this.owner}/${this.number} not found`,
          "fix board.owner and board.number in .trellis/policy.json",
        );
      }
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

  /**
   * Issue items of this repo on the board:
   * `{ id, status, priority, content: { type, number, state, title, repository } }`.
   */
  items() {
    const items = [];
    let cursor = null;
    do {
      const variables = { owner: this.owner, number: this.number, cursor };
      const page = graphql(BOARD_QUERY, variables).repositoryOwner?.projectV2?.items;
      if (!page) {
        throw new Refusal(
          `project ${this.owner}/${this.number} not found`,
          "fix board.owner and board.number in .trellis/policy.json",
        );
      }
      for (const node of page.nodes) {
        const content = node.content;
        if (typeof content?.number !== "number") continue;
        const repo = content.repository.nameWithOwner;
        if (repo.toLowerCase() !== this.repo.toLowerCase()) continue;
        items.push({
          id: node.id,
          status: node.status?.name ?? null,
          priority: node.priority?.name ?? null,
          content: {
            type: "Issue",
            number: content.number,
            state: content.state,
            title: content.title,
            repository: repo,
          },
        });
      }
      cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    } while (cursor !== null);
    return items;
  }

  /** The board item of one issue as `{ id, status }`, or null when it is not on the board. */
  item(n) {
    const variables = { owner: this.repoOwner, name: this.repoName, number: n };
    const nodes = graphql(ISSUE_ITEMS_QUERY, variables).repository?.issue?.projectItems.nodes;
    const node = (nodes ?? []).find((candidate) => candidate.project?.number === this.number);
    return node ? { id: node.id, status: node.status?.name ?? null } : null;
  }

  addItem(url) {
    return ghJson([
      "project",
      "item-add",
      String(this.number),
      "--owner",
      this.owner,
      "--url",
      url,
      "--format",
      "json",
    ]).id;
  }

  /** Re-reads the issue's Status and sets it only if it differs (adds a missing item). */
  ensureStatus(n, url, option) {
    const item = this.item(n);
    if (item && item.status === option.name) return;
    this.set(item?.id ?? this.addItem(url), option);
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
