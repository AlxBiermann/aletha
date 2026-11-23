import type { EffectCallback } from "react";
import * as R from "react";
import { useEffect, useState } from "react";

export * from "react";

export type Effect = typeof R.useEffect;

const sync = useEffect;

export function Resize({ onResize }: { onResize: EffectCallback }) {
  R["useLayoutEffect"](onResize, [onResize]);
  return <div />;
}

export function Status({ online }: { online: boolean }) {
  const [label, setLabel] = useState("");
  sync(() => {
    setLabel(online ? "online" : "offline");
  }, [online]);
  return <p>{label}</p>;
}

export function Focus({ id }: { id: string }) {
  R.useEffect(() => {
    document.getElementById(id)?.focus();
  }, [id]);
  return <input id={id} />;
}
