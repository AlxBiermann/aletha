// Renderer of the reference app: plain DOM, no framework, no Node. The page's globals come from
// `globalThis` because this repository lints `.js` files as Node code.
const { document, localStorage } = globalThis;
const DARK_MODE_KEY = "dark-mode";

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
  error.textContent = todo === "" ? "Enter a todo first" : "";
  if (todo === "") return;
  const item = document.createElement("li");
  item.textContent = todo;
  todos.append(item);
  input.value = "";
});

const darkMode = document.getElementById("dark-mode");
function applyDarkMode() {
  document.documentElement.classList.toggle("dark", darkMode.checked);
  localStorage.setItem(DARK_MODE_KEY, darkMode.checked ? "on" : "off");
}
darkMode.checked = localStorage.getItem(DARK_MODE_KEY) === "on";
applyDarkMode();
darkMode.addEventListener("change", applyDarkMode);

// The Electron-only part: the main process answers over IPC.
document.getElementById("version").textContent = await globalThis.app.version();

console.info("reference app ready");
