# n8n-lint

A reviewer for n8n workflows. Paste an exported workflow and it reports what I would raise in a review before the workflow
goes live: who can start it, where its secrets are, what happens when a call fails, and whether a retry can do something twice.
One dependency-free JavaScript file that runs in a browser and in Node, with no DOM and no network.

## Why

Most checks stop at "it is valid JSON with nodes and a trigger". That check passes for workflows that anyone can trigger,
that carry an API token in plain text, and that create a second invoice every time a call is retried. `quick()` is that
shallow check; `review()` is the real one. The first sample shows the difference.

## What it checks

| Finding | Severity |
|---|---|
| Webhook trigger with no authentication | high |
| Key, token or password written into node parameters instead of the credential store (value never printed) | high |
| A write that can run twice on a retry with nothing to make it idempotent (POST or PATCH with no Idempotency-Key, database insert, email send) | high |
| Loop with no way out | high |
| HTTP request with no retry | medium |
| HTTP request with no error path | medium |
| Step that swallows errors silently (Continue On Fail, Continue, or an error output wired to nothing) | medium |
| No error workflow set | medium |
| Step no trigger can reach; connection to a step that does not exist; no trigger at all | medium |
| HTTP request with no timeout (falls back to five minutes) | low |
| Disabled step left in the workflow | low |

It is built not to be fooled. A credential expression such as `={{ $credentials.apiToken }}` is not a secret; `tokenizer`
and `YOUR_API_KEY` are not secrets; a token hidden in a header list, deep in options or in a URL query string is. A PUT is
idempotent by design and is not flagged; an Idempotency-Key header or an upsert makes a write safe. A connection to a deleted
step is not counted as a way out of a loop.

## Use

```js
const N8nLint = require("./n8n-lint.js");          // in a browser: <script src="n8n-lint.js"></script>, then window.N8nLint
N8nLint.review(jsonTextOrObject);
// { findings: [{ id, severity: "high"|"medium"|"low"|"info", title, detail, fix }], passed: [strings], summary: string }
N8nLint.quick(jsonTextOrObject);
// { passed: boolean, why: string }   the shallow check: valid JSON, a nodes list and a trigger
N8nLint.SAMPLES;
// [{ id, label, input }]   input is workflow JSON text. The first passes quick() while review() finds five high problems;
//                          "order-intake-hardened" is the same workflow fixed, and passes both.
```

`review` never throws: anything that is not a workflow comes back as one finding. It does not change its input, and the same
input always gives the same result.

## Tests

```
node --test test/*.test.js
```

32 tests with Node's built-in test runner, including the exact export shapes, every finding in both its failing and
passing form, junk input, the inputs designed to fool it listed above, a loop of 3,000 nodes and parameters nested
20,000 deep (both crashed an earlier version). `TEST_RUN.md` has the failing and passing runs.

## How I checked the n8n format

- **From a workflow n8n actually ran.** My own platform generates a workflow and runs it in an isolated, pinned n8n container
  (`n8n import:workflow` then `n8n execute`); its acceptance record passed. That export uses `id`, `name`, `active`,
  `settings.executionOrder`, `settings.executionTimeout`, and nodes with `id`, `name`, `type` (`n8n-nodes-base.*`),
  `typeVersion`, `position` and `parameters`, with `connections` keyed by step name as `main: [[{ node, type, index }]]`.
- **From n8n's own source code** (the `INode` and `IWorkflowSettings` interfaces in `packages/workflow`, 15 Dec 2026):
  `disabled`, `retryOnFail`, `maxTries`, `waitBetweenTries`, `continueOnFail`, `onError` (`stopWorkflow`,
  `continueRegularOutput`, `continueErrorOutput`), `credentials`, and `settings.errorWorkflow`.
- **From the node sources and n8n's documentation:** the Webhook node's `authentication` values (`none`, `basicAuth`,
  `headerAuth`, `jwtAuth`) and `httpMethod`; the HTTP Request node's `options.timeout` (default five minutes), `sendHeaders`
  and `headerParameters.parameters`; the Error workflow setting and On Error options in the docs.
- **Not verified:** the exact operation names of every database and app node. The write check covers the common ones
  (`insert`, `create`, `append`, `send`, `post`) and treats `upsert`, `update` and `appendOrUpdate` as safe.

## What it does not do

- It does not run the workflow or call anything; it reads the JSON only.
- It cannot know whether a service treats a POST as idempotent on its own, or whether a downstream step removes duplicates.
- It does not read Code node JavaScript for problems inside the code.
- It does not check credentials themselves, only whether secrets sit outside the credential store.
