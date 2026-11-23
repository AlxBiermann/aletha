"use client";

import { useEffect, useState } from "react";

const DARK_MODE_KEY = "dark-mode";

// Once when the page's client code loads, as in the Vite fixture: the server also evaluates this
// module while rendering, and an effect would run twice under `next dev` (React Strict Mode).
if (typeof window !== "undefined") console.info("reference app ready");

function Counter() {
  const [count, setCount] = useState(0);
  return (
    <button type="button" onClick={() => setCount((n) => n + 1)}>
      Count: {count}
    </button>
  );
}

function Todos() {
  const [todos, setTodos] = useState([]);
  const [text, setText] = useState("");
  const [error, setError] = useState("");

  function add(event) {
    event.preventDefault();
    const todo = text.trim();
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
        <label htmlFor="new-todo">New todo</label>
        <input id="new-todo" value={text} onChange={(event) => setText(event.target.value)} />
        <button type="submit">Add</button>
      </form>
      {error !== "" && <p role="alert">{error}</p>}
      <ul>
        {todos.map((todo, index) => (
          <li key={index}>{todo}</li>
        ))}
      </ul>
    </section>
  );
}

function DarkMode() {
  // `localStorage` exists only in the browser: the server renders the box unchecked (`null`), and
  // the first effect after hydration reads the stored setting.
  const [dark, setDark] = useState(null);
  useEffect(() => {
    setDark(localStorage.getItem(DARK_MODE_KEY) === "on");
  }, []);
  useEffect(() => {
    if (dark === null) return;
    document.documentElement.classList.toggle("dark", dark);
    localStorage.setItem(DARK_MODE_KEY, dark ? "on" : "off");
  }, [dark]);
  return (
    <label>
      <input
        type="checkbox"
        checked={dark === true}
        onChange={(event) => setDark(event.target.checked)}
      />
      Dark mode
    </label>
  );
}

export function ReferenceApp() {
  return (
    <main>
      <h1>Trellis reference app</h1>
      <Counter />
      <Todos />
      <DarkMode />
    </main>
  );
}
