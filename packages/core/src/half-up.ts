// The rounding of every metrics rate and per-change value: half up from the exact fraction,
// computed in whole numbers so no binary fraction can tip it. A leaf module, so the metrics
// modules that import each other can all use it.

/** `a / b` rounded half up to `decimals` (default 0), for whole `a ≥ 0` and `b > 0`. */
export function halfUp(a: number, b: number, decimals = 0): number {
  const scale = 10 ** decimals;
  return Math.floor((2 * a * scale + b) / (2 * b)) / scale;
}
