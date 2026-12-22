const { document, localStorage } = globalThis;
const counter = document.getElementById("counter");
let count = 0;
counter.addEventListener("click", () => {
  count += 1;
  counter.textContent = `Count: ${count}`;
});

const input = document.getElementById("new-todo");
const error = document.getElementById("todo-error");
const todos = document.getElementById("todos");
document.getElementById("todo-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const todo = input.value.trim();
  error.hidden = todo !== "";
  if (!todo) return;
  const item = document.createElement("li");
  item.textContent = todo;
  todos.append(item);
  input.value = "";
});

const dark = document.getElementById("dark-mode");
dark.checked = localStorage.getItem("dark-mode") === "on";
document.documentElement.classList.toggle("dark", dark.checked);
dark.addEventListener("change", () => {
  document.documentElement.classList.toggle("dark", dark.checked);
  localStorage.setItem("dark-mode", dark.checked ? "on" : "off");
});

console.info("reference app ready");
