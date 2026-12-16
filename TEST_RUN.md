# n8n-lint test runs (15 December 2026)

Command, from this folder: `node --test test/*.test.js` (Node 24.22.1, built-in test runner, no packages).

## Run 1: tests written, no code yet

```
Error: Cannot find module '../n8n-lint.js'
Require stack:
- .../code/n8n-lint/test/n8n-lint.test.js
```

## Run 2: first implementation

```
ℹ tests 29
ℹ pass 29
ℹ fail 0
```

All 29 passed on the first implementation, so I checked that they can fail. On temporary copies of the file, with one
fault planted each time:

| Fault planted | Result |
|---|---|
| Secrets found by parameter name switched off | 1 test fails |
| Loop-without-exit check switched off | 1 test fails |
| Idempotency-Key header ignored | 3 tests fail |
| Credential expressions treated as secrets | 1 test fails (the "not fooled" test) |

Reading the samples' own output then showed a real bug the tests had missed: in the stuck-poller sample, a connection to a
step that does not exist was counted as a way out of the loop, so the loop was not reported.

## Run 3: a test for that bug, before the fix

```
✖ not fooled: a connection to a missing node is not a way out of a loop
ℹ tests 30
ℹ pass 29
ℹ fail 1
```

## Run 4: fixed, passing

```
✔ exports exactly review, quick and SAMPLES
✔ review returns exactly findings, passed, summary with exact finding fields
✔ quick returns exactly passed and why
✔ samples: first passes quick but review finds serious problems; one sample is clean
✔ quick fails on text that is not JSON
✔ quick fails without a nodes list, or with an empty one
✔ quick fails without a trigger
✔ review never throws on junk
✔ a webhook with no authentication is high
✔ an authenticated webhook passes
✔ a disabled webhook is reported as disabled, not as open
✔ a token in a header list is found and never printed
✔ a secret nested deep in options is found
✔ a known key shape inside a URL is found
✔ not fooled: credential expressions, placeholders and look-alike names are not secrets
✔ an HTTP request with no retry is flagged; with retry it passes
✔ an HTTP request with no timeout is flagged low
✔ an HTTP request with no error path is flagged; a connected error output passes
✔ errors swallowed silently are flagged three ways
✔ no error workflow is flagged; DEFAULT counts as none; a set one passes
✔ a node nothing can reach is flagged; sticky notes are ignored
✔ a cycle with no exit is high; a loop with an exit is not flagged
✔ not fooled: a connection to a missing node is not a way out of a loop
✔ a connection to a node that does not exist is flagged
✔ a POST with retry and no idempotency key is high
✔ an Idempotency-Key header makes the POST safe; a PUT is safe by design
✔ a database insert behind a webhook is flagged; an upsert passes
✔ string and object input give the same review, input is not changed, output is stable
✔ findings are ordered high, medium, low, info and the summary counts them
✔ the clean sample lists what it passed
ℹ tests 30
ℹ pass 30
ℹ fail 0
```

## Secret scan of this project (15 Dec, 23:07)

`gitleaks dir . --redact` found two made-up values in `test/n8n-lint.test.js`
that look real enough to block a push: rule `generic-api-key` (line 127) and
rule `stripe-access-token` (line 132). Both are now built at run time from
pieces, so the source holds no token-shaped string and the tests still see
the same values. Rerun: Gitleaks "no leaks found"; `node --test
test/*.test.js` 30 pass, 0 fail.

## Runs 5 and 6: size and depth (15 Dec, 23:35)

A stress run (each page tool given large and adversarial input in Node) showed `review()` throwing
`RangeError: Maximum call stack size exceeded` on a workflow whose 3,000 nodes form one loop: the loop search
(Tarjan's algorithm) and the secret search both recursed once per level. On the site that input would break the check.

Run 5, two tests first: a 3,000-node loop must be reported as `cycle-no-exit`, and parameters nested 20,000 deep must
not crash. Result: 32 tests, 30 pass, 2 fail, both with the RangeError.

Run 6, after rewriting both walks with explicit stacks (the secret search builds a path only when it finds something):
32 pass, 0 fail. The four samples give the same verdicts as before (5 high, 3 medium, 2 low; clean; 1 high, 2 medium;
fails quick). The 487 KB stress workflow now takes 6 ms. Gitleaks over the project: no leaks.

## Browser check

Loaded in a bare JavaScript context with only `self` defined (no `module`, no DOM): `self.N8nLint` exposes `review`,
`quick` and 4 `SAMPLES`, and the first sample passes `quick`. The file contains no `document`, `window`, `fetch`,
`XMLHttpRequest` or `require(`.

## Sample results

| Sample | quick | review |
|---|---|---|
| order-intake | passes | 5 high, 3 medium, 2 low; 4 of 12 checks passed |
| order-intake-hardened | passes | no problems; all 12 checks passed |
| stuck-poller | passes | 1 high (loop with no way out), 2 medium |
| not-a-workflow | fails ("No nodes list") | one finding: not a workflow |
