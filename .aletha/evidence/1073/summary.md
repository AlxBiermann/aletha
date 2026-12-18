## Summary

Check an optional advisory provider with `aletha policy check`. The product now validates and keeps `decisionModel` in a schema 1 policy instead of dropping it. Without the key there is no provider. This change makes no model calls and changes neither this repository’s policy nor the defaults from `aletha init`.

## Changes

- Set `provider` to `typesafe` with a pinned model name. The moving aliases `jev-latest` and `jev-preview` and any `baseUrl` override are refused.
- Set `provider` to `local` with a model name and an HTTP or HTTPS origin on literal `127.0.0.1`, `localhost` or `[::1]`. An optional port must be 1–65535. Alternate host spellings and non-root paths are refused.
- Both providers require a non-blank model name. Extra keys, including credentials and headers, are refused. Errors name the offending key without printing its value.
- The policy check drive now checks both a loopback opt-in and a remote-host refusal in a temporary copy. The evidence, codeowners and protected-paths drives still use policies without a provider.

## After merge

none

## Risks and deviations

- Only the product reader changes here. The Stage 0 reader and shared fixtures are separate work in #1075.
- Checking an origin is not a connection guarantee. The transport in #1078 must independently keep local requests on loopback. Advice cannot change gate verdicts, merges, levels or protected paths.

## Untested until merge

none
