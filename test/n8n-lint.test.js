// Tests for n8n-lint. Run from code/n8n-lint: node --test test/*.test.js
// Written before the code. All workflows here are made up.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Lint = require("../n8n-lint.js");

// ---- tiny builders for made-up workflows ----
function node(name, type, extra) {
  return Object.assign({ id: name.toLowerCase().replace(/\W+/g, "-"), name: name, type: "n8n-nodes-base." + type,
    typeVersion: 1, position: [0, 0], parameters: {} }, extra || {});
}
function link(from, to, output) {
  return { from: from, to: to, output: output || 0 };
}
function wf(nodes, links, settings) {
  const connections = {};
  (links || []).forEach(function (l) {
    const c = (connections[l.from] = connections[l.from] || { main: [] });
    while (c.main.length <= l.output) c.main.push([]);
    c.main[l.output].push({ node: l.to, type: "main", index: 0 });
  });
  return { name: "Made-up workflow", nodes: nodes, connections: connections,
    settings: settings === undefined ? { executionOrder: "v1", errorWorkflow: "wf-errors-001" } : settings };
}
const SAFE_HOOK = node("Order webhook", "webhook", { parameters: { httpMethod: "POST", path: "orders", authentication: "headerAuth" },
  credentials: { httpHeaderAuth: { id: "1", name: "Webhook header" } } });
const NOTIFY = node("Notify team", "noOp");
function ids(input) { return Lint.review(input).findings.map(function (f) { return f.id; }); }
function has(input, id) { return ids(input).indexOf(id) >= 0; }

// ---- exported shapes (the website mounts these) ----
test("exports exactly review, quick and SAMPLES", function () {
  assert.deepEqual(Object.keys(Lint).sort(), ["SAMPLES", "quick", "review"]);
});

test("review returns exactly findings, passed, summary with exact finding fields", function () {
  const r = Lint.review(Lint.SAMPLES[0].input);
  assert.deepEqual(Object.keys(r).sort(), ["findings", "passed", "summary"]);
  assert.ok(r.findings.length > 0);
  r.findings.forEach(function (f) {
    assert.deepEqual(Object.keys(f).sort(), ["detail", "fix", "id", "severity", "title"]);
    assert.ok(["high", "medium", "low", "info"].indexOf(f.severity) >= 0);
    ["id", "title", "detail", "fix"].forEach(function (k) { assert.equal(typeof f[k], "string"); assert.ok(f[k].length > 0); });
  });
  assert.ok(Array.isArray(r.passed) && r.passed.every(function (p) { return typeof p === "string"; }));
  assert.equal(typeof r.summary, "string");
});

test("quick returns exactly passed and why", function () {
  const q = Lint.quick(Lint.SAMPLES[0].input);
  assert.deepEqual(Object.keys(q).sort(), ["passed", "why"]);
  assert.equal(typeof q.passed, "boolean");
  assert.equal(typeof q.why, "string");
});

test("samples: first passes quick but review finds serious problems; one sample is clean", function () {
  assert.ok(Lint.SAMPLES.length >= 2);
  Lint.SAMPLES.forEach(function (s) { assert.deepEqual(Object.keys(s).sort(), ["id", "input", "label"]); });
  const first = Lint.SAMPLES[0];
  assert.equal(Lint.quick(first.input).passed, true);
  assert.ok(Lint.review(first.input).findings.some(function (f) { return f.severity === "high"; }));
  const clean = Lint.SAMPLES.filter(function (s) {
    return Lint.quick(s.input).passed && Lint.review(s.input).findings.length === 0;
  });
  assert.equal(clean.length, 1);
});

// ---- quick ----
test("quick fails on text that is not JSON", function () {
  const q = Lint.quick("{ this is not json");
  assert.equal(q.passed, false);
  assert.match(q.why, /JSON/);
});

test("quick fails without a nodes list, or with an empty one", function () {
  assert.equal(Lint.quick("{}").passed, false);
  assert.equal(Lint.quick({ nodes: "Start" }).passed, false);
  assert.equal(Lint.quick({ nodes: [] }).passed, false);
});

test("quick fails without a trigger", function () {
  const q = Lint.quick(wf([node("Tidy data", "set")], []));
  assert.equal(q.passed, false);
  assert.match(q.why, /trigger/i);
});

test("review never throws on junk", function () {
  [null, undefined, 42, "", "[]", "null", "{\"nodes\":[null,7,\"x\"]}", { nodes: [{}] }].forEach(function (junk) {
    const r = Lint.review(junk);
    assert.ok(Array.isArray(r.findings));
  });
  assert.ok(has("{ broken", "not-json"));
});

// ---- webhook authentication ----
test("a webhook with no authentication is high", function () {
  const open = node("Order webhook", "webhook", { parameters: { httpMethod: "POST", path: "orders" } });
  const r = Lint.review(wf([open, NOTIFY], [link("Order webhook", "Notify team")]));
  const f = r.findings.find(function (x) { return x.id === "webhook-no-auth"; });
  assert.equal(f.severity, "high");
  assert.ok(has(wf([node("H", "webhook", { parameters: { authentication: "none" } })], []), "webhook-no-auth"));
});

test("an authenticated webhook passes", function () {
  assert.ok(!has(wf([SAFE_HOOK, NOTIFY], [link("Order webhook", "Notify team")]), "webhook-no-auth"));
});

test("a disabled webhook is reported as disabled, not as open", function () {
  const off = node("Old hook", "webhook", { disabled: true, parameters: { authentication: "none" } });
  const i = ids(wf([SAFE_HOOK, off, NOTIFY], [link("Order webhook", "Notify team")]));
  assert.ok(i.indexOf("disabled-node") >= 0);
  assert.ok(i.indexOf("webhook-no-auth") < 0);
});

// ---- secrets in parameters ----
const FAKE_BEARER = "Bearer FAKEtokenFAKEtoken1234567890";
test("a token in a header list is found and never printed", function () {
  const http = node("Call CRM", "httpRequest", { parameters: { url: "https://crm.example.test/api", method: "POST",
    sendHeaders: true, headerParameters: { parameters: [{ name: "Authorization", value: FAKE_BEARER }] } } });
  const r = Lint.review(wf([SAFE_HOOK, http], [link("Order webhook", "Call CRM")]));
  assert.ok(r.findings.some(function (f) { return f.id === "secret-in-parameters" && f.severity === "high"; }));
  assert.ok(JSON.stringify(r).indexOf("FAKEtokenFAKEtoken") < 0);
});

test("a secret nested deep in options is found", function () {
  const http = node("Call API", "httpRequest", { parameters: { options: { body: { data: { api_key: ["k", "9f8e7d6c5b4a39281706"].join("_") } } } } });
  assert.ok(has(wf([SAFE_HOOK, http], [link("Order webhook", "Call API")]), "secret-in-parameters"));
});

test("a known key shape inside a URL is found", function () {
  const http = node("Call API", "httpRequest", { parameters: { url: "https://pay.example.test/v1?key=" + ["sk", "live", "FAKE0000000000000000"].join("_") } });
  assert.ok(has(wf([SAFE_HOOK, http], [link("Order webhook", "Call API")]), "secret-in-parameters"));
});

test("not fooled: credential expressions, placeholders and look-alike names are not secrets", function () {
  const ok = node("Call API", "httpRequest", { parameters: {
    headerParameters: { parameters: [{ name: "Authorization", value: "={{ 'Bearer ' + $credentials.apiToken }}" }] },
    options: { tokenizer: "whitespace", password_hint: "", api_key: "YOUR_API_KEY", secretMode: "off" } } });
  assert.ok(!has(wf([SAFE_HOOK, ok], [link("Order webhook", "Call API")]), "secret-in-parameters"));
});

// ---- HTTP robustness ----
test("an HTTP request with no retry is flagged; with retry it passes", function () {
  const bare = node("Fetch rates", "httpRequest", { parameters: { url: "https://rates.example.test", options: { timeout: 10000 } } });
  assert.ok(has(wf([SAFE_HOOK, bare], [link("Order webhook", "Fetch rates")]), "http-no-retry"));
  const retry = Object.assign({}, bare, { retryOnFail: true, maxTries: 3 });
  assert.ok(!has(wf([SAFE_HOOK, retry], [link("Order webhook", "Fetch rates")]), "http-no-retry"));
});

test("an HTTP request with no timeout is flagged low", function () {
  const bare = node("Fetch rates", "httpRequest", { retryOnFail: true, parameters: { url: "https://rates.example.test" } });
  const f = Lint.review(wf([SAFE_HOOK, bare], [link("Order webhook", "Fetch rates")])).findings
    .find(function (x) { return x.id === "http-no-timeout"; });
  assert.equal(f.severity, "low");
});

test("an HTTP request with no error path is flagged; a connected error output passes", function () {
  const http = node("Fetch rates", "httpRequest", { retryOnFail: true, parameters: { options: { timeout: 5000 } } });
  assert.ok(has(wf([SAFE_HOOK, http], [link("Order webhook", "Fetch rates")]), "http-no-error-path"));
  const guarded = Object.assign({}, http, { onError: "continueErrorOutput" });
  const w = wf([SAFE_HOOK, guarded, NOTIFY], [link("Order webhook", "Fetch rates"), link("Fetch rates", "Notify team", 1)]);
  assert.ok(!has(w, "http-no-error-path"));
  assert.ok(!has(w, "swallowed-errors"));
});

// ---- swallowed errors and error workflow ----
test("errors swallowed silently are flagged three ways", function () {
  const a = node("Step A", "set", { continueOnFail: true });
  const b = node("Step B", "set", { onError: "continueRegularOutput" });
  const c = node("Step C", "set", { onError: "continueErrorOutput" });   // error output wired to nothing
  const r = Lint.review(wf([SAFE_HOOK, a, b, c], [link("Order webhook", "Step A"), link("Step A", "Step B"), link("Step B", "Step C")]));
  assert.equal(r.findings.filter(function (f) { return f.id === "swallowed-errors"; }).length, 3);
});

test("no error workflow is flagged; DEFAULT counts as none; a set one passes", function () {
  assert.ok(has(wf([SAFE_HOOK], [], {}), "no-error-workflow"));
  assert.ok(has(wf([SAFE_HOOK], [], { errorWorkflow: "DEFAULT" }), "no-error-workflow"));
  assert.ok(has(wf([SAFE_HOOK], [], null), "no-error-workflow"));
  assert.ok(!has(wf([SAFE_HOOK], []), "no-error-workflow"));
});

// ---- graph checks ----
test("a node nothing can reach is flagged; sticky notes are ignored", function () {
  const lost = node("Lost step", "set");
  const note = node("Read me", "stickyNote");
  const i = ids(wf([SAFE_HOOK, NOTIFY, lost, note], [link("Order webhook", "Notify team")]));
  assert.equal(i.filter(function (x) { return x === "unreachable-node"; }).length, 1);
});

test("a cycle with no exit is high; a loop with an exit is not flagged", function () {
  const a = node("Poll", "httpRequest", { retryOnFail: true, onError: "continueErrorOutput", parameters: { options: { timeout: 1000 } } });
  const b = node("Wait", "wait");
  const trap = wf([SAFE_HOOK, a, b], [link("Order webhook", "Poll"), link("Poll", "Wait"), link("Wait", "Poll"), link("Poll", "Wait", 1)]);
  assert.ok(Lint.review(trap).findings.some(function (f) { return f.id === "cycle-no-exit" && f.severity === "high"; }));
  const loop = node("Batches", "splitInBatches");
  const work = node("Work", "set");
  const ok = wf([SAFE_HOOK, loop, work, NOTIFY],
    [link("Order webhook", "Batches"), link("Batches", "Notify team", 0), link("Batches", "Work", 1), link("Work", "Batches")]);
  assert.ok(!has(ok, "cycle-no-exit"));
});

test("not fooled: a connection to a missing node is not a way out of a loop", function () {
  const a = node("Poll", "httpRequest", { retryOnFail: true, onError: "continueErrorOutput", parameters: { options: { timeout: 1000 } } });
  const b = node("Wait", "wait");
  const fake = wf([SAFE_HOOK, a, b], [link("Order webhook", "Poll"), link("Poll", "Wait"), link("Wait", "Poll"),
    link("Poll", "Wait", 1), link("Poll", "Deleted step")]);
  assert.ok(has(fake, "cycle-no-exit"));
  assert.ok(has(Lint.SAMPLES.find(function (s) { return s.id === "stuck-poller"; }).input, "cycle-no-exit"));
});

test("a connection to a node that does not exist is flagged", function () {
  assert.ok(has(wf([SAFE_HOOK], [link("Order webhook", "Ghost node")]), "broken-connection"));
});

// ---- writes that could run twice ----
test("a POST with retry and no idempotency key is high", function () {
  const post = node("Create invoice", "httpRequest", { retryOnFail: true, onError: "continueErrorOutput",
    parameters: { method: "POST", url: "https://billing.example.test/invoices", options: { timeout: 8000 } } });
  const w = wf([SAFE_HOOK, post, NOTIFY], [link("Order webhook", "Create invoice"), link("Create invoice", "Notify team", 1)]);
  assert.ok(Lint.review(w).findings.some(function (f) { return f.id === "unsafe-retry-write" && f.severity === "high"; }));
});

test("an Idempotency-Key header makes the POST safe; a PUT is safe by design", function () {
  const keyed = node("Create invoice", "httpRequest", { retryOnFail: true, onError: "continueErrorOutput",
    parameters: { method: "POST", sendHeaders: true, options: { timeout: 8000 },
      headerParameters: { parameters: [{ name: "Idempotency-Key", value: "={{ $json.order_id }}" }] } } });
  const put = node("Update invoice", "httpRequest", { retryOnFail: true, onError: "continueErrorOutput",
    parameters: { method: "PUT", options: { timeout: 8000 } } });
  const w = wf([SAFE_HOOK, keyed, put, NOTIFY], [link("Order webhook", "Create invoice"), link("Create invoice", "Update invoice"),
    link("Create invoice", "Notify team", 1), link("Update invoice", "Notify team", 1)]);
  assert.ok(!has(w, "unsafe-retry-write"));
});

test("a database insert behind a webhook is flagged; an upsert passes", function () {
  const insert = node("Save order", "postgres", { parameters: { operation: "insert", table: "orders" } });
  assert.ok(has(wf([SAFE_HOOK, insert], [link("Order webhook", "Save order")]), "unsafe-retry-write"));
  const upsert = node("Save order", "postgres", { parameters: { operation: "upsert", table: "orders" } });
  assert.ok(!has(wf([SAFE_HOOK, upsert], [link("Order webhook", "Save order")]), "unsafe-retry-write"));
});

// ---- behaviour ----
test("string and object input give the same review, input is not changed, output is stable", function () {
  const obj = JSON.parse(Lint.SAMPLES[0].input);
  const before = JSON.stringify(obj);
  const a = Lint.review(obj);
  assert.equal(JSON.stringify(obj), before);
  assert.deepEqual(a, Lint.review(Lint.SAMPLES[0].input));
  assert.deepEqual(a, Lint.review(obj));
});

test("findings are ordered high, medium, low, info and the summary counts them", function () {
  const r = Lint.review(Lint.SAMPLES[0].input);
  const rank = { high: 0, medium: 1, low: 2, info: 3 };
  for (let i = 1; i < r.findings.length; i++) assert.ok(rank[r.findings[i - 1].severity] <= rank[r.findings[i].severity]);
  const highs = r.findings.filter(function (f) { return f.severity === "high"; }).length;
  assert.match(r.summary, new RegExp(highs + " high"));
});

test("the clean sample lists what it passed", function () {
  const clean = Lint.SAMPLES.find(function (s) { return Lint.review(s.input).findings.length === 0; });
  assert.ok(Lint.review(clean.input).passed.length >= 6);
});

// ---- size and depth (found 15 Dec by a stress run: a 3,000-node loop overflowed the call stack) ----
test("not fooled: a 3,000-node loop is reported, not a crash", function () {
  const nodes = [SAFE_HOOK];
  const links = [link("Order webhook", "Step 0")];
  for (let i = 0; i < 3000; i++) {
    nodes.push(node("Step " + i, "set"));
    links.push(link("Step " + i, "Step " + ((i + 1) % 3000)));
  }
  let r;
  assert.doesNotThrow(function () { r = Lint.review(wf(nodes, links)); });
  assert.ok(r.findings.some(function (f) { return f.id === "cycle-no-exit"; }));
});

test("not fooled: parameters nested 20,000 deep do not crash the secret search", function () {
  let deep = { value: "end" };
  for (let i = 0; i < 20000; i++) deep = { next: deep };
  const http = node("Call API", "httpRequest", { parameters: { options: deep } });
  assert.doesNotThrow(function () { Lint.review(wf([SAFE_HOOK, http], [link("Order webhook", "Call API")])); });
});
