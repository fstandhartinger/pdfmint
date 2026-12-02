# Round-two service and handler unit tests

These tests complement the merged first-round `burst-*` suite. Run from the repository root:

```sh
node --require ./test/burst/offline.cjs --test --test-concurrency=1 --test-timeout=3000 test/burst2-*.test.js
```

All external operations use explicit mocks. The existing offline preload empties inherited variables ending in `_KEY`, `_TOKEN`, `_SECRET`, empties DATABASE_URL and blocks HTTP fetch, TCP/TLS and DNS. Synthetic credentials in module-injected `process.env` objects exercise provider/auth branches without modifying the real process environment. No SMTP connection, browser, database, HTTP listener or provider call is started.

Production functions are compiled from the original files using the first-round harness so native V8 coverage retains the real source filenames. State, clocks, timers, database clients and router/response objects are isolated per fixture. Template handler tests reuse the first-round API fixture and invoke the final registered handler with an authenticated synthetic account; transport and authentication middleware integration are outside these tests.

- `burst2-formtoken.test.js`: age boundaries, kind binding, malformed values, signature alterations, expected failure.
- `burst2-recovery.test.js`: email/password validation, UTF-8 boundaries, cooldown/caps, transaction and delivery ordering, error propagation, routes and response parity.
- `burst2-services.test.js`: pool options, query forwarding, BEGIN/COMMIT/ROLLBACK/release paths; SMTP and mocked HTTP-provider envelope/settings/failure paths.
- `burst2-migrate.test.js`: sequential execution, extension composition, replay, early stop and UTC-default/backfill statement shape. This checks orchestration and SQL text, not SQL execution or schema correctness.
- `burst2-status.test.js`: rates, nullable durations, origin/cohort predicates, failures, JSON/HTML handlers, hour slots and uptime boundaries.
- `burst2-visit-counter.test.js`: page delivery/exclusion, disabled counting, flush coalescing, restoration/retry, schema/retention scheduling and operator handler.
- `burst2-templates.test.js`: escaping/raw values, sections/scopes, discovery/usage examples, template CRUD handlers, name/input/byte limits and DB failures.
- `burst2-harness.test.js`: strict expected-failure helper contract.

Two strict expected failures are documented in BUGS.md. They are executed TODO cases, with unexpected passes and unrelated exceptions failing the suite. All new code is test code or test documentation. The repository has no separate SDK, model registry, storage-adapter package or documentation-generator package to target; template logic lives in `src/api.js` and hosted storage uses SQL there. Dedicated API/storage/webhook request paths were already covered in round one.
