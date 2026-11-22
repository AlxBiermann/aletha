/// <reference types="node" />
// Keep in sync with the server.
export const port = 8080;

/** Parses a port; returns undefined for anything else. */
export function parsePort(text: string): number | undefined {
  const value = Number(text); /* NaN for junk */
  return Number.isInteger(value) ? value : undefined;
}

// @ts-expect-error
export const fallback: number = "8080";
