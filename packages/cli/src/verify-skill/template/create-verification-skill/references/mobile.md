# Driving an Android app with `aletha drive mobile`

For an app that runs on an Android emulator. `drive mobile` reads the accessibility tree of the
screen, taps the element a text names and types into the field that has the focus. It needs `adb`
(Android's platform tools, on the `PATH` or in `ANDROID_HOME`) and an emulator that runs. An app for
iOS only, and an app that needs a real phone, have no driver: read `references/no-driver.md`.

## The emulator is the person's, the app is the run's

`drive mobile` starts no emulator and stops none: a start takes a minute or more and one emulator
serves many drives. So `doctor` checks that one runs and says how to start it, `launch` attaches,
installs the built app and starts it with its data removed, and the runner stops the app at the end.
Nothing has to be stopped, and there is no address: `launch` resolves to `{ url: null, stop }`.

```js
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const APK = "app/build/outputs/apk/debug/app-debug.apk";
const ID = "com.example.app";

export function doctor(ctx) {
  if (!existsSync(join(ctx.root, APK))) ctx.fail(`${APK} is missing; run ./gradlew assembleDebug`);
  const sdk = process.env.ANDROID_HOME;
  const adb = [["adb"], sdk ? [join(sdk, "platform-tools/adb")] : []].flat();
  const answers = adb.map((command) => spawnSync(command, ["devices"], { encoding: "utf8" }));
  const answer = answers.find(({ status }) => status === 0);
  if (answer === undefined) ctx.fail("adb is not installed; install Android's platform tools");
  if (!/^emulator-\d+\tdevice$/m.test(answer.stdout)) {
    ctx.fail("no emulator runs; start one: emulator -avd <name> (emulator -list-avds names them)");
  }
}

export function mobile(ctx, label, args, expect = {}) {
  return ctx.aletha(["drive", "mobile", ...args, "--session", ctx.session], { label, ...expect });
}

export async function launch(ctx) {
  await mobile(ctx, "attach to the emulator", ["attach"]);
  await mobile(ctx, "install the built app", ["install", APK]);
  await mobile(ctx, "start it as after a fresh install", ["launch", ID, "--clear"]);
  return { url: null, stop: () => {} };
}
```

`doctor` also compares the APK with its inputs by modification time, as for any build
(`references/next.md`): the sources, every `*.gradle` or `*.gradle.kts` file, `gradle.properties` and
the folder `gradle/`. `com.example.app` is the `applicationId` of the module's build file, which can
differ from the package of the sources, and a build variant may add a suffix.

A run passes on `ANDROID_HOME`, `ANDROID_SDK_ROOT` and `ANDROID_ADB_SERVER_PORT`, and no other
variable of Android. The build is no part of a run.

## The actions

| Action                            | What it does                                                                   |
| --------------------------------- | ------------------------------------------------------------------------------ |
| `attach [device]`                 | attaches to the emulator that runs; name it when there are several             |
| `install <apk>`                   | installs over an older one of the same id                                      |
| `launch <id> [--clear]`           | starts the app anew and waits for it; `--clear` removes its data first         |
| `snapshot`                        | prints the screen: one element per line with role, name, states and ref        |
| `tap <target>`, `wait <target>`   | taps one element; waits until one is there (10 seconds, `--timeout <s>`)       |
| `type <text>`                     | types into the field that has the focus: tap it first                          |
| `press back\|home\|enter`         | presses the key                                                                |
| `colour [target]`                 | prints the most frequent colour of an element or of the screen, its background |
| `screenshot --name <n>`           | saves a PNG                                                                    |
| `video start --name <n>` / `stop` | records the screen, 170 seconds at most                                        |
| `logs [level]`                    | prints what the app logged since its launch                                    |

- **A target is a whole text** as `snapshot` prints it (`"Add"`), or an accessibility id
  (`id=Close`, the element's `contentDescription`). It has to name exactly one element. A ref (`e4`)
  is for exploring by hand: it changes with the screen, so none goes into a driver. There are no
  coordinates.
- `snapshot` waits until the screen is at rest, so it shows what a tap led to. What comes later (an
  answer of a server) needs a `wait` for its text. A screen that never rests (an endless animation)
  gives no tree: the action fails and says so.
- **Compare whole screens.** A screen has few elements: compare all lines of the snapshot, without
  their `[ref=…]`, with the ones you expect. Then a line that should not be there fails the drive too.
- An empty field prints its hint as its name and no value; a filled one `textbox "New todo": "Milk"`.
- **Only what is on the screen is in the tree.** There is no action that scrolls. A journey that needs
  it stays a draft (step 3 of the generator).
- The transcript shows the text of `type` as it is, and a snapshot or a video what is on the screen:
  type a password made for the test, never a real one.
- `type` knows the printable characters of ASCII: Android's `input` cannot type `ü` or an emoji.
- The colour of a text is not readable, its background is: `colour` on the screen for a dark mode.
- After a key press or `type` Android marks the element that has the focus with a shade of its own,
  until the next tap and in every app: a container that takes the focus, such as a `ScrollView`,
  turns a whole white screen `#e0e0e0`. Read the colour of a smaller element then, or switch the mark
  off in the layout (`android:defaultFocusHighlightEnabled="false"`).
- When a system dialog is in front ("… isn't responding"), `snapshot` starts with
  `screen of android:`. On a busy machine `adb shell settings put global hide_error_dialogs 1` keeps
  them away; a person sets it on their emulator, a driver never does.

## What a restart shows

`launch <id>` without `--clear` ends the app and starts it again: what it kept only in memory is gone,
what it stored is there. For a setting that has to survive, change something in memory first and assert
after the launch that it started over; otherwise nothing shows that the app was really restarted.

## A driver

```js
import { mobile, screen } from "../app.mjs";

export default async function drive(ctx) {
  await screen(ctx, "the count starts at 0", ['text "My app"', 'button "Count: 0"']);
  await mobile(ctx, "tap the counter", ["tap", "Count: 0"]);
  await screen(ctx, "the count is 1", ['text "My app"', 'button "Count: 1"']);
  await mobile(ctx, "save the counted state", ["screenshot", "--name", "counter-one"]);
}
```

with this helper in `app.mjs`; it fails on any line more, less or different:

```js
export async function screen(ctx, label, expected) {
  const { out } = await mobile(ctx, label, ["snapshot"]);
  const [, ...lines] = out.trimEnd().split("\n");
  const found = lines.map((line) =>
    line.replace(/^ *- /, "").replace(/(?: \[focused\])? \[ref=e\d+\]$/, ""),
  );
  if (JSON.stringify(found) !== JSON.stringify(expected)) {
    ctx.fail(`${label}: expected ${JSON.stringify(expected)}, found ${JSON.stringify(found)}`);
  }
}
```

## What goes into the generated skill

- `Launch`: the build command, the application id, that the emulator is started by a person and how,
  the image it was driven on, and that two drives never run at the same time on one emulator.
- `Doctor`: the APK and its age, `adb`, a running emulator, each with its fix.
- `Evidence`: the screenshots and videos below `.aletha/.cache/drive/<session>/`, as for the web.
  `git check-ignore -q .aletha/.cache/probe` exits 0 when git ignores them; otherwise add the line
  `.aletha/.cache/` to the `.gitignore`.
- `Cleanup`: the runner stops the app and a running video. The app stays installed with the data of
  the last run (`adb uninstall <id>` removes it), and the emulator runs on.
- A map's `covers`: the screen's code, its layout and its texts, and what it stores.
