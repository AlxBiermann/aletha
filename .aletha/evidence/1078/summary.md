## Summary

Add optional System One advice and keep it out of deterministic checks in the same change. A workspace caller can pass explicit text and questions to `decide(policy, env, request)` from `@aletha/cli` and get matched answers, the answering model and input token count, or a skip. Nothing in this repository is opted in, and no CLI command or gate starts calling a model.

## Changes

- Return a skip before network access for missing configuration or access, invalid policy or invalid input. Discard the whole batch on a bad answer.
- Send only the configured model and the validated state and questions. Only hosted calls read the caller's `TYPESAFE_API_KEY`, for `https://api.typesafe.ai/v1/systemone` only.
- Pin local calls to numeric loopback and bypass ambient proxies and credentials. Refuse redirects for both providers.
- Share ten seconds across requests, response reads and at most two retries with backoff for HTTP 429 or 529. Report only a status or a fixed failure category.
- Reject direct and indirect imports from gate, ratchet and map, including re-exports through the CLI package and linked workspace packages. Refuse dynamic imports that hide a dependency from the checker.
- Reject invalid final HTTP statuses and echoes of the hosted credential or private state in an answering model. Use a one-shot request body to prevent Node from replaying a POST on HTTP 421.

## After merge

none

## Risks and deviations

- The local connection uses Node fetch's dispatcher interface with a private HTTP or HTTPS agent. The proxy trap exercises that boundary on Node 24. A runtime change to the dispatcher contract could make local calls skip.
- Dependency checks resolve Node import conditions. Deterministic chains reject unscanned repository helpers outside `packages/` and `fixtures/`, opaque dynamic imports, encoded targets and separate module loaders. Test-only file URL imports of Stage 0 tools remain supported. This is a static import boundary, not a sandbox for arbitrary code execution.
- A model identifier that happens to contain the entire input state can produce a conservative skip, especially for short inputs.

## Untested until merge

- No live provider, production credentials or local TLS service were used. Tests use synthetic replies and temporary HTTP loopback listeners.
