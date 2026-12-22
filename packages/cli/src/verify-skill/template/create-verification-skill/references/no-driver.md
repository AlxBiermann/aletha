# A surface without a driver

`aletha drive` drives pages in Chromium, HTTP APIs, commands in a terminal and Android apps on an
emulator. For anything else a user touches (an iOS app, a native desktop app that is not built on
Chromium, a device) Aletha has no driver.
The skill is still worth writing: the interview, `launch`, `doctor` and the feature maps are what
a driver will need on the day one exists, and a draft that says exactly what is missing is an
honest result. A skill that claims a pass nobody drove is not.

## First: is there really nothing to drive?

- **The app also has a web UI** (an admin page, a web build of the same screens). That is a
  surface of its own: write the skill for it with `references/web.md`, and name in the hand-over
  the surface it does not cover.
- **The app has an HTTP API other programs call, or a command.** Each is a surface of its own too:
  `references/http.md` and `references/tty.md`.
- **The app also has an Android build** of the same screens: `references/mobile.md`.
- **Neither:** go on here.

## What you still write

Everything the generator asks for, with these differences.

**`SKILL.md`.** All six sections, grounded in the interview. `Launch` and `Doctor` describe what
they really do (below). `Drive` says in its first sentence that Aletha has no driver for this
surface and that every feature is a draft, then how a person walks through a feature by hand: the
exact commands, the emulator or device it needs, the screens in order. `Evidence` says that a
run produces none, and what a person would capture instead. Nothing in the skill reads as if a
drive could pass.

**`app.mjs`.** `doctor` is written as for any app: it only reads, and names each missing piece
of the toolchain and the build with its fix. `launch` starts what the runner can start, usually the
backend the app talks to, with `ctx.start`, and resolves to `{ url, stop }` with its address. If
there is nothing to start, `launch` fails and says why:

```js
export async function launch(ctx) {
  ctx.fail(
    "nothing to launch for a drive: the app is an iOS app, and aletha has no driver for one",
  );
}
```

**The maps.** Three to five features, as for any app, from the user's point of view, each with
`status: draft`. `Driving it with aletha verify` describes what a driver would do and which end
state it would assert, with the handles a driver could hold on to (screen titles, accessibility
ids). The first bullet of `Gotchas` names the missing driver: the surface, that
Aletha cannot drive it, and that the feature has never been driven.

**The drivers.** Every map needs its driver file, and every driver fails with the reason:

```js
export default async function drive(ctx) {
  ctx.fail(
    "no driver for an iOS app: features/add-task.md describes the journey a driver would take",
  );
}
```

Never write a driver that passes without driving the feature: an empty function, a check that
the process starts, an assertion on the build's output. A recorded pass says that the feature
works for a user.

## Prove what can be proved

1. `aletha verify lint` on the skill folder until it prints `verify lint ok`, with `0 verified`.
2. `aletha verify doctor` until it prints `verify doctor ok`.
3. `aletha verify drive` with one feature, without `--record`. It must fail, and the line of the
   failure must be your reason, naming the surface. A failure for any other cause is a fault in
   the skill: fix it.
4. `aletha verify lint` with `--require-verified` refuses the skill as a draft. That is the
   expected end here; commit the skill as it is, without run records.

## Hand over

Say that the skill is a draft because Aletha has no driver for the surface, name the surface, and
say what was checked all the same: what `doctor` verifies, which part `launch` starts, how many
features are mapped. A person can follow `Drive` by hand until a driver exists.
