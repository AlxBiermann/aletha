import { verifyShowUrl } from "@trellis/core";

/**
 * Marks every line a run prints that Trellis did not write itself: the skill's own output and the
 * output of the commands it runs. So no such line can pass for the runner's own lines, the verdict
 * above all, which always start at the line's first column.
 */
const FOREIGN_PREFIX = "| ";

/** A line of foreign text as printed: prefixed, the launched URL shown as `<url>`, no controls. */
function foreignLine(line: string, url: string | null): string {
  const visible = line.replace(/(?!\t)\p{Cc}/gu, "");
  return `${FOREIGN_PREFIX}${verifyShowUrl(visible, url)}\n`;
}

/**
 * The report of one run, written to stdout only, so it keeps its order in any capture: foreign
 * text line by line (a partial line waits for its end), transcript blocks and the verdict. Writes
 * synchronously through `write`.
 */
export class RunOutput {
  readonly #partial = { stdout: "", stderr: "" };
  readonly #deferred: (() => void)[] = [];
  readonly #write: (text: string) => void;
  readonly #url: () => string | null;

  constructor(write: (text: string) => void, url: () => string | null) {
    this.#write = write;
    this.#url = url;
  }

  /**
   * Prints with `print` just before the next output, so it sees what is known by then: the block
   * of a started process waits until `launch` has resolved, and the URL it printed shows as `<url>`.
   */
  defer(print: () => void): void {
    this.#deferred.push(print);
  }

  #drain(): void {
    for (const print of this.#deferred.splice(0)) print();
  }

  /** Text the skill's process wrote to `stream`, in pieces of any size. */
  foreign(stream: "stdout" | "stderr", text: string): void {
    this.#drain();
    const lines = (this.#partial[stream] + text).split("\n");
    this.#partial[stream] = lines.pop() ?? "";
    for (const line of lines) this.#write(foreignLine(line, this.#url()));
  }

  /** Ends the partial lines, so the runner's next line starts a line of its own. */
  flush(): void {
    this.#drain();
    for (const stream of ["stdout", "stderr"] as const) {
      const rest = this.#partial[stream];
      this.#partial[stream] = "";
      if (rest !== "") this.#write(foreignLine(rest, this.#url()));
    }
  }

  /** A line of the runner's own, after the partial foreign lines. */
  line(text: string): void {
    this.flush();
    this.#write(`${text}\n`);
  }

  /**
   * A transcript block: `## <label>`, `$ <command>`, the output, and how the command ended. The
   * label and command are one line each already (`verifyOneLine`, `verifyCommandLine`).
   */
  block(label: string, command: string, output: string, ending: string): void {
    const url = this.#url();
    this.line(`## ${verifyShowUrl(label, url)}`);
    this.line(`$ ${verifyShowUrl(command, url)}`);
    const lines = output.split("\n");
    if (lines.at(-1) === "") lines.pop();
    for (const text of lines) this.#write(foreignLine(text, url));
    this.#write(`${ending}\n`);
  }
}
