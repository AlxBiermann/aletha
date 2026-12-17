import { createEffect, createRenderEffect as renderEffect, createSignal, on } from "solid-js";
import * as Solid from "solid-js";
import { createStore } from "solid-js/store";

export function Profile(props) {
  const [first, setFirst] = createSignal(props.first);
  const [last] = createSignal(props.last);
  const [fullName, setFullName] = createSignal("");
  const [initials, setInitials] = createSignal("");
  const [state, setState] = createStore({ greeting: "", length: 0 });
  const [shout, setShout] = createSignal("");

  createEffect(() => setFullName(`${first()} ${last()}`));
  renderEffect(() => {
    setInitials(`${first()[0]}${last()[0]}`);
  });
  Solid.createEffect(
    () => fullName(),
    (name) => {
      setState("greeting", `Hello ${name}`);
      setState("length", name.length);
    },
  );
  createEffect(on(fullName, (name) => setShout(name.toUpperCase())));
  createEffect(
    () => fullName(),
    (name) => localStorage.setItem("name", name),
  );

  return (
    <section>
      <input value={first()} onInput={(event) => setFirst(event.currentTarget.value)} />
      <h1 title={initials()}>{state.greeting}</h1>
      <p>{shout()}</p>
    </section>
  );
}
