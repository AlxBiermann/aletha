---
covers:
  - "packages/cli/src/verify/mobile*"
  - "packages/cli/src/verify/drive-options.ts"
  - "packages/cli/src/verify/drive-state.ts"
  - "packages/core/src/mobile*"
  - "packages/core/src/drive-state.ts"
  - "fixtures/mobile/**"
last_verified: 2026-12-22
status: verified
---

# drive-mobile

## Sub-features

- `aletha drive mobile attach [device]` attaches to the Android emulator that runs and prints its name and
  Android version. Several need a name; a phone is refused unless
  `--allow-device <serial>` names it.
- `install <apk>` installs an app, `launch <app> [--clear]` starts it anew, with its data removed first on
  `--clear`, and returns once it is in front.
- `snapshot` prints the accessibility tree: role, name, states and a ref per element.
- `tap <target>` and `wait <target>` take a text, `id=<accessibility id>` or a ref, and refuse one that names
  no element or several. `--timeout` is 10 seconds.
- `type <text>` sends printable ASCII as typed, quotes and `$` included. `press` knows `back`, `home`, `enter`.
- `screenshot --name <n>` saves a PNG, `video start --name <n>` and `video stop` a WebM of up to 170 seconds,
  `colour [target]` prints the most frequent colour, `logs [level]` what the app logged since its launch.
- `close` stops the app and a running recording, and leaves the emulator. Without a session it says so, exit 0.
- One line and exit 1 without `adb`, without an emulator, and for every refusal above.

## How to get to it (user POV)

Start an emulator, then `aletha drive mobile attach`, `aletha drive mobile install app-debug.apk`,
`aletha drive mobile launch com.example.app`, `aletha drive mobile snapshot`, `aletha drive mobile tap "Add"`.
`docs/architecture/drive.md`, "Mobile", has the set-up.

## Driving it with the CLI harness

`node .agents/skills/verify-aletha/scripts/drive.mjs drive-mobile` builds the reference app in a temp copy and
runs every action against it on the emulator: refs that expire, a text two elements have, a text full of shell
characters, a screenshot, a video and a colour before and after the dark mode, a restart, the log. It needs
`adb`, an emulator that runs, `ANDROID_HOME` with platform 36 and JDK 21, and fails at once without them. The
logic without a device: `packages/cli/src/verify/mobile.test.ts`, against a stub of `adb`.

## Gotchas

- Two drives at the same time on one emulator disturb each other.
- After a key press Android shades the element with the focus until the next tap, which changes `colour`.
- "System UI isn't responding" on a busy machine covers the app: `snapshot` starts with `screen of android:`.
- CI drives no emulator. A change to the driver needs this drive on a machine that has one.
