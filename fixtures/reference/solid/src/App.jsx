import { For, Show, createEffect, createMemo, createSignal } from "solid-js";

const DARK_MODE_KEY = "dark-mode";

function Counter() {
  const [count, setCount] = createSignal(0);
  const label = createMemo(() => `Count: ${count()}`);
  return (
    <button type="button" onClick={() => setCount((n) => n + 1)}>
      {label()}
    </button>
  );
}

function Todos() {
  const [todos, setTodos] = createSignal([]);
  const [text, setText] = createSignal("");
  const [error, setError] = createSignal("");

  function add(event) {
    event.preventDefault();
    const todo = text().trim();
    if (todo === "") {
      setError("Enter a todo first");
      return;
    }
    setTodos((list) => [...list, todo]);
    setText("");
    setError("");
  }

  return (
    <section aria-label="Todos">
      <h2>Todos</h2>
      <form onSubmit={add}>
        <label for="new-todo">New todo</label>
        <input id="new-todo" value={text()} onInput={(event) => setText(event.target.value)} />
        <button type="submit">Add</button>
      </form>
      <Show when={error() !== ""}>
        <p role="alert">{error()}</p>
      </Show>
      <ul>
        <For each={todos()}>{(todo) => <li>{todo}</li>}</For>
      </ul>
    </section>
  );
}

function DarkMode() {
  const [dark, setDark] = createSignal(localStorage.getItem(DARK_MODE_KEY) === "on");
  createEffect(() => {
    document.documentElement.classList.toggle("dark", dark());
    localStorage.setItem(DARK_MODE_KEY, dark() ? "on" : "off");
  });
  return (
    <label>
      <input type="checkbox" checked={dark()} onChange={(event) => setDark(event.target.checked)} />
      Dark mode
    </label>
  );
}

export function App() {
  return (
    <main>
      <h1>Aletha reference app</h1>
      <Counter />
      <Todos />
      <DarkMode />
    </main>
  );
}
