import { setTimeout as sleep } from "node:timers/promises";
import * as timers from "timers";

export const pause = (ms: number): Promise<void> => sleep(ms);

export function poll(check: () => boolean, done: () => void): void {
  const handle = setInterval(() => {
    if (check()) {
      clearInterval(handle);
      done();
    }
  }, 50);
}

export const later = (run: () => void): void => {
  globalThis.setTimeout(run, 100);
};

export const next = (run: () => void): void => {
  timers.setImmediate(run);
};
