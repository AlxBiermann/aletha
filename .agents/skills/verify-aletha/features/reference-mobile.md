---
covers:
  - "fixtures/reference/mobile/**"
  - "fixtures/verify-generated/mobile/**"
last_verified: 2026-12-22
status: verified
---

# reference-mobile

## Sub-features

- `fixtures/reference/mobile/` is an Android app in plain Java with the counter, the todos and the dark mode
  of the other reference apps. It depends on no library.
- `./gradlew assembleDebug` builds it, with every download checked against `gradle/verification-metadata.xml`.
- `node smoke.mjs` reads the application id, the start activity and the texts out of the APK, without a
  device, and ends with `smoke ok: mobile`.
- `fixtures/verify-generated/mobile/verify-reference-app/` drives the three journeys with
  `aletha verify drive`: `counter`, `todos` and `dark-mode`.

## How to get to it (user POV)

`./gradlew assembleDebug` in a copy of `fixtures/reference/mobile/`, then
`aletha verify drive counter --skill fixtures/verify-generated/mobile/verify-reference-app --root <copy>` with an
emulator running.

## Driving it with the CLI harness

`node .agents/skills/verify-aletha/scripts/drive.mjs reference-mobile` builds the app in a temp copy, runs the
smoke, the skill's doctor and its three features on the emulator. Without `adb`, an emulator, the SDK or JDK 21
it fails at once and names what is missing.

## Gotchas

- Build in a copy: Gradle writes `.gradle/` and `build/` into the project.
- Gradle on Linux and on macOS fetches different `aapt2` files; the metadata needs the checksums of both.
- The `fixtures` job builds the app and runs the smoke; it lints the skill and drives none of it.
