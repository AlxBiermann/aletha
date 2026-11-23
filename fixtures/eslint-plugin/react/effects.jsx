import React, { useEffect, useLayoutEffect as useBeforePaint, useState } from "react";

export { useInsertionEffect } from "react";

export function Clock({ zone }) {
  const [now, setNow] = useState("");
  useEffect(() => {
    setNow(new Date().toLocaleTimeString("en", { timeZone: zone }));
  }, [zone]);
  return <time>{now}</time>;
}

export function Panel({ open }) {
  useBeforePaint(() => {
    document.body.classList.toggle("panel-open", open);
  }, [open]);
  return <aside hidden={!open}>Panel</aside>;
}

export function Accent({ color }) {
  React.useInsertionEffect(() => {
    document.documentElement.style.setProperty("--accent", color);
  }, [color]);
  return <span>{color}</span>;
}

const { useEffect: onChange } = React;

export function Title({ text }) {
  onChange(() => {
    document.title = text;
  }, [text]);
  return <h1>{text}</h1>;
}
