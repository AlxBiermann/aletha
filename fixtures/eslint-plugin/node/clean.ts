export async function firstMessage(
  source: AsyncIterable<string>,
  signal: AbortSignal,
): Promise<string | undefined> {
  for await (const message of source) {
    return signal.aborted ? undefined : message;
  }
  return undefined;
}

export const fetchWithDeadline = (url: string): Promise<Response> =>
  fetch(url, { signal: AbortSignal.timeout(5000) });

export const stop = (handle: number): void => {
  clearTimeout(handle);
};

export function schedule(setTimeout: (run: () => void) => void, run: () => void): void {
  setTimeout(run);
}

export function readIfPresent(read: () => string): string | undefined {
  try {
    return read();
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    return undefined;
  }
}
