import { createEffect, createMemo, createSignal, on, untrack } from "solid-js";
import { createEffect as createLoggedEffect } from "./effects.js";

export function Profile(props) {
  const [first, setFirst] = createSignal(props.first);
  const [last] = createSignal(props.last);
  const fullName = createMemo(() => `${first()} ${last()}`);
  const initials = () => `${first()[0]}${last()[0]}`;
  const [draft, setDraft] = createSignal(() => props.first);
  const [count, setCount] = createSignal(0);
  const [saved, setSaved] = createSignal(false);
  const [page, setPage] = createSignal(1);
  const [opened, setOpened] = createSignal("");

  createEffect(
    () => fullName(),
    (name) => localStorage.setItem("name", name),
  );
  createEffect(
    () => fullName(),
    async (name) => {
      setSaved(false);
      await fetch("/profile", { method: "POST", body: name });
      setSaved(true);
    },
  );
  createEffect(() => setCount(Math.min(count(), 10)));
  createEffect(() => setOpened(untrack(fullName)));
  createEffect(on(first, () => setPage(1), { defer: true }));
  createEffect(() => {
    if (props.reset) setDraft(props.first);
  });
  createLoggedEffect(() => setPage(first().length));

  return (
    <form>
      <input value={draft()} onInput={(event) => setDraft(event.currentTarget.value)} />
      <button type="button" onClick={() => setFirst(draft())}>
        {initials()} {count()} {saved() ? "saved" : "unsaved"} {page()} {opened()}
      </button>
    </form>
  );
}
