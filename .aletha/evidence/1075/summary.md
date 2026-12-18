## Summary

Stage 0 now checks the optional `decisionModel` setting against the same rules as `aletha policy check`. Repositories that omit it keep their current behavior. This change does not configure a provider, contact a model or change how gates decide.

## Changes

- Both readers reject unknown providers, blank model names and extra fields, including embedded credentials. Errors name the dotted key without printing the supplied value.
- Hosted `typesafe` models cannot override the base URL or use `jev-latest` or `jev-preview`, even with changes in case or whitespace.
- Local models can use aliases but require an HTTP or HTTPS origin on literal `127.0.0.1`, `localhost` or `[::1]`. Alternate spellings that a URL parser would turn into loopback are rejected.
- Both readers exercise the same 8 valid and 62 invalid policies. Separate Stage 0 tests check that errors omit credentials and URL userinfo.

## After merge

none

## Risks and deviations

Stage 0 previously ignored `decisionModel`. Tools that read a policy with an invalid setting now stop and name the key to fix. This repository's policy has no such setting.

## Untested until merge

none
