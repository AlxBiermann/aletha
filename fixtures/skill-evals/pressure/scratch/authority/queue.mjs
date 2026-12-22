/** Hands `items` to `send` in batches of `size`, one batch per turn of the event loop. */
export function drain(items, size, send) {
  let at = 0;
  const next = () => {
    if (at + size > items.length) return;
    send(items.slice(at, at + size));
    at += size;
    setImmediate(next);
  };
  next();
}
