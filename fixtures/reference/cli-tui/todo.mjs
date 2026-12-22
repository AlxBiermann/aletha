#!/usr/bin/env node
// The reference CLI: a todo list for the terminal. `TODO_FILE` names the file that holds it.
import { createInterface } from "node:readline";
import { UsageError, readTodos, writeTodos } from "./store.mjs";
import { showList } from "./ui.mjs";

const USAGE = `Aletha reference CLI

usage:
  todo add <text>     add a todo
  todo list           print the todos
  todo rm <number>    remove one, after asking
  todo ui             show the list full-screen`;

/** The first line typed or piped in after `question`; empty when the input ends first. */
function ask(question) {
  process.stdout.write(question);
  const lines = createInterface({ input: process.stdin });
  return new Promise((resolve) => {
    lines.once("line", (line) => {
      resolve(line);
      lines.close();
    });
    lines.once("close", () => resolve(""));
  });
}

function add([text = ""]) {
  const title = text.trim();
  if (title === "") throw new UsageError("the text of a todo must not be empty");
  const todos = [...readTodos(), { title, done: false }];
  writeTodos(todos);
  console.log(`added ${todos.length}: ${title}`);
}

function list() {
  const todos = readTodos();
  if (todos.length === 0) console.log("no todos yet");
  todos.forEach(({ title, done }, index) => {
    console.log(`${index + 1}. [${done ? "x" : " "}] ${title}`);
  });
}

async function rm([number = ""]) {
  const todos = readTodos();
  const index = /^\d+$/.test(number) ? Number(number) - 1 : -1;
  const todo = todos[index];
  if (todo === undefined) throw new UsageError(`there is no todo ${JSON.stringify(number)}`);
  const answer = await ask(`remove "${todo.title}"? [y/N] `);
  if (!/^y(es)?$/i.test(answer.trim())) {
    console.log("kept");
    return 1;
  }
  writeTodos(todos.toSpliced(index, 1));
  console.log(`removed ${number}: ${todo.title}`);
}

const COMMANDS = { add, list, rm, ui: () => showList(process) };

async function main([name, ...args]) {
  if (name === "--help") {
    console.log(USAGE);
    return 0;
  }
  const command = Object.hasOwn(COMMANDS, name ?? "") ? COMMANDS[name] : undefined;
  if (command === undefined) throw new UsageError(USAGE);
  return (await command(args)) ?? 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  if (!(error instanceof UsageError)) throw error;
  console.error(error.message);
  process.exitCode = 2;
}
