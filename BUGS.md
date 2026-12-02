# Observations on base 3539cf6c7b4338c0d2c23ee5cb7fccf369bab5b9

These are offline unit reproductions against the repository source, with synthetic inputs and mocked dependencies. No production service or customer data was used. Production code is unchanged. Active observation tests pin the current outputs; desired-behavior tests are skipped with an explicit reason until the lead resolves each finding.

Run all reproductions after `npm ci --ignore-scripts`:

```sh
node --require ./test/burst/offline.cjs --test --test-concurrency=1 test/burst-known-bugs.test.js test/burst-render.test.js
```

## BUG1 — async enqueue failure retains a reserved credit

Path: `src/api.js`, POST `/pdf`, asynchronous branch.

Minimal setup: call the final request handler with `{html:'x',async:true}` and a synthetic authenticated account. Mock `consumeCredits` to succeed; make `jobs.enqueue` reject. The handler rejects, with one recorded reservation and zero refunds. A caller has no returned job to retrieve. `BUG1 observation` executes this setup; the corresponding desired refund regression is skipped.

## BUG2 — hosted image/merge storage failure retains a reserved credit

Paths: `src/api.js`, POST `/image` and POST `/merge`, output `url`.

Minimal setup: let rendering/merging and credit reservation succeed, then reject `INSERT INTO files`. The request rejects after one reservation and zero refunds. Reproduce image input `{html:'x',output:'url'}` or merge input `{files:['YQ==','Yg=='],output:'url'}` with a mocked successful merger. The equivalent PDF route refunds on this failure, covered by a passing control test. Two observation cases pass; two desired refund regressions are skipped.

## BUG3 — cancellation reports success when the refund write rejects

Path: `src/jobs.js`, `cancel(accountId,id)`.

Minimal setup: return one cancelled job from `UPDATE jobs`; reject the following `UPDATE accounts`. `cancel` still resolves `{job_id:'job_unit',status:'cancelled'}` because the rejection is caught. A later cancellation has no eligible state transition left to perform that refund. The active observation tests the first call only; it does not claim database race or crash testing. The desired error propagation regression is skipped.

## BUG4 — truncated PDF can bypass the documented invalid-PDF error

Path: `src/render.js`, `mergePdfs`.

Minimal input: `Buffer.from('%PDF-1.7\ntruncated')`. The installed `pdf-lib` load returns a document whose page traversal throws `TypeError` outside the load-error handler. Observed: raw TypeError, rather than `{status:400,code:'invalid_pdf'}`. The observation passes; the desired invalid-PDF mapping test is skipped. Plain text, empty, HTML and Unicode non-PDF inputs have passing invalid-PDF controls.

## BUG5 — zero-page merge contributions differ from emitted page count

Path: `src/render.js`, `mergePdfs` output save.

Make a synthetic zero-page PDF with `PDFDocument.create()` and `save({addDefaultPage:false})`; merge two copies. Observed `pageCounts` is `[0,0]`, while `countPages(output.buffer)` is `1`, because the output save inserts a default page. The observation passes; the desired equality test is skipped. Mixed zero/nonzero input contributions have passing controls. The strict route still rejects all-empty contributions; this finding concerns the merge helper output and non-strict behavior.

## Parsing limitation recorded without treating it as a contractual defect

A leading U+FEFF before a Markdown heading (`'\ufeff# Title'`) is preserved as paragraph text by the current parser, rather than normalized into an h1. The input test records that behavior. No encoding-normalization contract was found, so no production fix or failing regression is proposed here.
