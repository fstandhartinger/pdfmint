# Round-two offline observations

Base: `1adb200074e5cd85bda08ffa165954c79f0b7b92`. Synthetic inputs and mocked dependencies only. Production source is unchanged. The lead owns classification and follow-up; these reproductions do not establish production impact.

## BUG2-FORM — non-ASCII form-token signature throws during validation

- Source: `src/formtoken.js`, `check`.
- Reproduction: pass a timestamp at least 3 seconds old and a signature consisting of 64 `é` characters, separated by a dot. `sig.length` equals the expected hexadecimal signature's 64-character length, while `Buffer.from(sig)` has 128 UTF-8 bytes.
- Observed: `crypto.timingSafeEqual` throws `RangeError` (`ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH`) rather than returning false from `check`.
- Desired behavior under test: malformed signature input is rejected without throwing.
- Test: `BUG2-FORM: non-ASCII signature is rejected without throwing` in `test/burst2-formtoken.test.js`.
- Scope: direct helper reproduction only; request/middleware behavior for this input has not been exercised. No external service, account or real credential was used.

## BUG2-USAGE — generated dotted-field usage example does not resolve

- Source: `src/api.js`, `templateUsageData` together with `fillTemplate`.
- Reproduction: discover placeholders for `{{customer.name}}`, generate usage data and render that same source with the generated data.
- Observed usage data: `{ "customer.name": "value" }`. The renderer traverses nested fields, so it emits empty text and reports `customer.name` unresolved.
- Desired behavior under test: the generated input example resolves the placeholders from which it was constructed. The same renderer accepts `{ "customer": { "name": "value" } }` in a passing control.
- Test: `BUG2-USAGE: dotted placeholder usage example roundtrips` in `test/burst2-templates.test.js`.
- Scope: plain dotted scalar field; this report makes no claim about nested section support or changing the renderer's syntax.

## Strict expected failures

Both desired-behavior tests execute their assertions on every run. `strictXfail` accepts only an `AssertionError` from the desired assertion and marks that case TODO. A successful desired assertion raises an ordinary `XPASS` error and fails the run; an unrelated exception also fails. This contract has five passing tests in `test/burst2-harness.test.js`. No new cases are skipped.

Run after `npm ci --ignore-scripts --no-audit --no-fund`:

```sh
node --require ./test/burst/offline.cjs --test --test-concurrency=1 test/burst2-formtoken.test.js test/burst2-templates.test.js test/burst2-harness.test.js
```
