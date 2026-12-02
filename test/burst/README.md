# Offline request and processing tests

Run from the repository root, using installed package-lock dependencies:

```sh
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --ignore-scripts --no-audit --no-fund
node --require ./test/burst/offline.cjs --test --test-concurrency=1 test/burst-*.test.js
```

Coverage on the verified runtime (Node 24.22.0):

```sh
node --require ./test/burst/offline.cjs --test --test-concurrency=1 \
  --experimental-test-coverage --test-coverage-include='src/**' test/burst-*.test.js
```

The preload empties inherited environment variables ending in `_KEY`, `_TOKEN`, or `_SECRET`, empties DATABASE_URL, and blocks actual fetch/socket/TLS/DNS operations. It is opt-in: the original CI integration workflow is unchanged. Tests inject synthetic HTTP responses, database results, browser interfaces, and clocks/timers. They start no browser, HTTP listener, database, provider, or storage service. Actual document parsing uses the project's installed pdf-lib and marked libraries with synthetic documents created in memory.

`harness.cjs` compiles the original application source using its real filename, so Node/V8 coverage maps to production modules. Each load gets isolated module state. It refuses to load unmocked db/mail/Stripe/Playwright/process-execution dependencies. `api-fixture.cjs` records the registered final route handlers and invokes them with an authenticated request double; authentication and rate limiting are separately exercised as unit logic. These tests do not certify Express transport wiring or end-to-end rendering quality.

Cases cover request validation before charging, output modes, UTF-8 byte boundaries and large input, HTML/Markdown/options, PDF parsing and page accounting, metadata/watermarks, browser error translation and cleanup, bounded renderer queues, quota/auth/session handling, job cancellation, worker transitions, webhook retry budgets/signatures/lease fences, and plain rate-limit logic. Timers are controlled callbacks, not wall-clock sleeps.

Known findings have executable current-behavior observations and skipped desired-behavior regressions, each linked to the root `BUGS.md`. Six skips cover five findings. A production fix should replace the matching observation and enable its regression in the same change.

Baseline and combined full-suite coverage were measured with identical no-network preloading and Node native coverage flags, a three-second per-test timeout, four-core CPU affinity and a 512 MB Node heap. The existing integration tests fail/cancel without their real server/database/browser; their full-suite failure/cancellation counts are unchanged by this addition. Coverage totals describe the same 25 imported source modules, not every source file in the repository. No production source, dependency, package script, or CI file was edited.
