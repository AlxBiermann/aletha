import { mobile, noCrash, restart, screen } from "../app.mjs";

export default async function drive(ctx) {
  await screen(ctx, "the list starts empty");
  await mobile(ctx, "start the video", ["video", "start", "--name", "todos"]);
  await mobile(ctx, "add with an empty field", ["tap", "Add"]);
  await screen(ctx, "an empty todo is refused", { refused: true });
  await mobile(ctx, "save the refusal", ["screenshot", "--name", "todos-refused"]);

  await mobile(ctx, "go into the field", ["tap", "New todo"]);
  await mobile(ctx, "type a todo", ["type", "Buy milk"]);
  await screen(ctx, "the field holds it", { field: "Buy milk", refused: true });
  await mobile(ctx, "add it with the button", ["tap", "Add"]);
  await screen(ctx, "it is listed, the field empty, the refusal gone", { todos: ["Buy milk"] });

  await mobile(ctx, "type only blanks", ["type", "   "]);
  await mobile(ctx, "submit them with Enter", ["press", "enter"]);
  await screen(ctx, "blanks are refused", { field: "   ", refused: true, todos: ["Buy milk"] });

  await mobile(ctx, "type a todo behind the blanks", ["type", 'Call Ada\'s "$5" shop ']);
  await mobile(ctx, "submit it with Enter", ["press", "enter"]);
  await screen(ctx, "the second one stands below the first, without the blanks around it", {
    todos: ["Buy milk", 'Call Ada\'s "$5" shop'],
  });
  await mobile(ctx, "stop the video", ["video", "stop"]);
  await mobile(ctx, "save the list", ["screenshot", "--name", "todos-listed"]);

  await restart(ctx);
  await screen(ctx, "the list starts over");
  await noCrash(ctx);
}
