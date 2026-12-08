export function readConfig(read: () => string): string {
  try {
    return read();
  } catch {
    return "{}";
  }
}

export function closeQuietly(close: () => void): void {
  try {
    close();
  } catch {}
}

export function parseOr(text: string, fallback: unknown): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    return fallback;
  }
}

export function readIfPresent(read: () => string): string | null {
  try {
    return read();
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    return null;
  }
}
