import { describe, expect, it } from "vitest";
import { messageFindings } from "./message-contract.ts";

describe("messageFindings", () => {
  it("passes messages that name their fix", () => {
    expect(
      messageFindings("python/no-comments", {
        "comments.py:1": "Comments drift. Fix: say it in code.",
        "comments.py:2": "Comments drift. Fix: put a tool setting in the tool's config.",
      }),
    ).toEqual([]);
  });

  it("names each message without a fix, and one whose fix is empty", () => {
    expect(
      messageFindings("python/no-imperative-timers", {
        "timers.py:8": "`time.sleep` waits for a guessed duration.",
        "timers.py:9": "`nap` waits for a guessed duration. Fix: ",
        "timers.py:10": "`asyncio.sleep` waits. Fix: wait on the event.",
      }),
    ).toEqual([
      'rule python/no-imperative-timers: message timers.py:8 has no ". Fix: <the fix>" part',
      'rule python/no-imperative-timers: message timers.py:9 has no ". Fix: <the fix>" part',
    ]);
  });

  it("names a rule without messages", () => {
    const finding =
      "rule silent: no meta.messages; every report needs a message that names its fix";
    expect(messageFindings("silent", undefined)).toEqual([finding]);
    expect(messageFindings("silent", {})).toEqual([finding]);
  });
});
