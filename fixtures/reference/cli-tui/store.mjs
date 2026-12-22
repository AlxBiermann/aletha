// The todos of the reference CLI, in the JSON file `TODO_FILE` names.
import { readFileSync, writeFileSync } from "node:fs";

/** A wrong call: its message goes to standard error and the exit code is 2. */
export class UsageError extends Error {}

function filePath() {
  const { TODO_FILE } = process.env;
  if (TODO_FILE) return TODO_FILE;
  throw new UsageError("TODO_FILE is not set; it names the file that holds the todos");
}

/** The todos in the order they were added; none while the file does not exist. */
export function readTodos() {
  const file = filePath();
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

export function writeTodos(todos) {
  const file = filePath();
  try {
    writeFileSync(file, `${JSON.stringify(todos, null, 2)}\n`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    throw new UsageError(`the folder of TODO_FILE does not exist: ${file}`);
  }
}
