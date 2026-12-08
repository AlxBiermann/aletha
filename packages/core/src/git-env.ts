/**
 * Variables a calling harness or git hook may set that point git at another repository, index or
 * work tree, or change how it reads pathspecs: none of them may decide which tree git judges.
 */
const REDIRECTS =
  /^GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|PREFIX|\w+_PATHSPECS)$/;

/** `env` without the variables that would make git judge anything but the tree at its cwd. */
export function gitEnv(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !REDIRECTS.test(key)));
}
