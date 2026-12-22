import { once, stored, tty } from "../app.mjs";

const QUESTION = '^remove "Walk dog"\\? \\[y/N\\]';

export default async function drive(ctx, app) {
  const all = [
    ["Buy milk", false],
    ["Walk dog", false],
    ["Water plants", false],
  ];
  for (const [title] of all) await once(ctx, app, `add ${title}`, ["add", title], { exit: 0 });

  for (const number of ["4", "0", "milk"]) {
    await once(ctx, app, `there is no todo ${number}`, ["rm", number], {
      exit: 2,
      includes: [`err: there is no todo "${number}"`],
      excludes: ["out: "],
    });
  }
  await once(ctx, app, "rm without a number is refused", ["rm"], {
    exit: 2,
    includes: ['err: there is no todo ""'],
    excludes: ["out: "],
  });
  await stored(ctx, app, "the refused calls removed nothing", all);

  /** Starts `todo rm 2`, types `answer` at the question and presses Enter. */
  const answer = async (text) => {
    await tty(ctx, "ask to remove the second todo", ["start", "--", ...app.command, "rm", "2"]);
    await tty(ctx, "the question names it", ["wait", `${QUESTION}$`]);
    if (text !== "") {
      await tty(ctx, `type ${text}`, ["send", text]);
      await tty(ctx, "the answer is on the screen", ["wait", `${QUESTION} ${text}$`]);
    }
    await tty(ctx, "confirm", ["press", "Enter"]);
  };

  await answer("n");
  await tty(ctx, "n ends the command with 1", ["exit-code", "--expect", "1"]);
  await tty(ctx, "and says that it kept it", ["screen", "--expect", "^kept$"]);
  await stored(ctx, app, "n removed nothing", all);

  await answer("");
  await tty(ctx, "Enter alone ends the command with 1", ["exit-code", "--expect", "1"]);
  await tty(ctx, "and says that it kept it", ["screen", "--expect", "^kept$"]);
  await stored(ctx, app, "Enter alone removed nothing", all);

  await answer("y");
  await tty(ctx, "y ends the command with 0", ["exit-code", "--expect", "0"]);
  await tty(ctx, "and says what it removed", ["screen", "--expect", "^removed 2: Walk dog$"], {
    excludes: ["kept"],
  });
  await stored(ctx, app, "only the second todo is gone", [all[0], all[2]]);
  await once(ctx, app, "the list numbers the rest anew", ["list"], {
    exit: 0,
    includes: ["out: 1. [ ] Buy milk\nout: 2. [ ] Water plants"],
    excludes: ["Walk dog", "out: 3."],
  });
}
