import type { EffectCallback } from "react";
import { useState, useSyncExternalStore } from "react";
import { useDarkMode } from "./framework/use-dark-mode.jsx";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

function useEffect(run: EffectCallback): void {
  run();
}

export function Status() {
  const online = useSyncExternalStore(subscribe, () => navigator.onLine);
  return <p>{online ? "online" : "offline"}</p>;
}

export function Counter({ step }: { step: number }) {
  const [count, setCount] = useState(0);
  const [dark, setDark] = useDarkMode();
  const label = `${count} clicks${dark ? " in the dark" : ""}`;
  useEffect(() => undefined);
  return (
    <div>
      <button type="button" onClick={() => setCount(count + step)}>
        {label}
      </button>
      <button type="button" onClick={() => setDark(!dark)}>
        Toggle dark mode
      </button>
    </div>
  );
}
