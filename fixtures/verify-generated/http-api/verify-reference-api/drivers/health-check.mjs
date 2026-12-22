// A monitor's request: the health route answers, and only to a GET.
import { client } from "../app.mjs";

export default async function drive(ctx, app) {
  const { http } = client(ctx);
  const health = `${app.url}/api/health`;

  await http("the API reports that it is up", [
    ...["GET", health, "--expect-status", "200", "--expect-json", '={"ok":true}'],
    ...["--expect-header", "content-type: application/json"],
  ]);
  await http("another method is refused", [
    ...["POST", health, "--body", "{}", "--expect-status", "405"],
    ...["--expect-json", '/error="POST is not allowed here"'],
  ]);
}
