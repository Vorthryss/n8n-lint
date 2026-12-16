/* n8n workflow review: reads an exported n8n workflow (JSON) and raises what a careful review would,
   each with why it matters and the fix. Runs in the browser and in Node. No DOM, no network.
   Exports: review(input), quick(input), SAMPLES. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.N8nLint = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var ORDER = { high: 0, medium: 1, low: 2, info: 3 };
  var BASE = "n8n-nodes-base.";

  // ---------- reading the input ----------

  function load(input) {
    if (input === null || input === undefined || input === "") return { error: "Nothing to read." };
    var data = input;
    if (typeof input === "string") {
      try { data = JSON.parse(input); } catch (e) { return { error: "Not valid JSON (" + String(e.message).slice(0, 80) + ")." }; }
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) return { error: "Not a workflow object." };
    if (!Array.isArray(data.nodes)) return { error: "No nodes list." };
    var nodes = data.nodes.filter(function (n) {
      return n && typeof n === "object" && typeof n.name === "string" && n.name && typeof n.type === "string";
    });
    if (!nodes.length) return { error: "The nodes list has no usable nodes." };
    var byName = {};
    nodes.forEach(function (n) { byName[n.name] = n; });
    var edges = [];
    var conns = data.connections && typeof data.connections === "object" ? data.connections : {};
    Object.keys(conns).forEach(function (from) {
      var main = conns[from] && conns[from].main;
      if (!Array.isArray(main)) return;
      main.forEach(function (targets, output) {
        (Array.isArray(targets) ? targets : []).forEach(function (t) {
          if (t && typeof t.node === "string") edges.push({ from: from, to: t.node, output: output });
        });
      });
    });
    var settings = data.settings && typeof data.settings === "object" ? data.settings : {};
    return { nodes: nodes, byName: byName, edges: edges, settings: settings };
  }

  function short(type) { return type.indexOf(BASE) === 0 ? type.slice(BASE.length) : type; }
  function isTrigger(n) { return /trigger$/i.test(n.type) || /\.(webhook|cron|interval)$/i.test(n.type); }
  function isWebhook(n) { return short(n.type) === "webhook"; }
  function isNote(n) { return short(n.type) === "stickyNote"; }
  function params(n) { return n.parameters && typeof n.parameters === "object" ? n.parameters : {}; }
  function q(name) { return "“" + name + "”"; }

  // ---------- secrets ----------

  var SECRET_KEY = /^(api[_-]?key|apikey|x-api-key|access[_-]?token|auth[_-]?token|token|secret|client[_-]?secret|password|passwd|authorization|bearer|private[_-]?key)$/i;
  var SECRET_SHAPES = [
    /\bBearer\s+[A-Za-z0-9._~+\/-]{16,}/,
    /\bsk_(live|test)_[A-Za-z0-9]{16,}/,
    /\bAKIA[0-9A-Z]{16}\b/,
    /\bgh[pousr]_[A-Za-z0-9]{30,}/,
    /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /[?&](api_?key|token|access_token|key|secret)=[A-Za-z0-9._-]{12,}/i
  ];
  var PLACEHOLDER = /^(your[_ -]|<|\$\{|x{3,}|\*{3,}|changeme|example|placeholder|todo|none|null|undefined)/i;

  function isExpression(v) { return typeof v === "string" && /^=/.test(v) && v.indexOf("{{") >= 0; }

  // Walks the parameters with an explicit stack (no recursion, so any depth is searched without
  // exhausting the call stack). Each entry keeps a link to its parent; the path text is built only
  // for a hit, so deep nesting does not build ever-longer strings at every level.
  function secretPaths(value, path, key, out) {
    var stack = [{ value: value, key: key, seg: path, up: null }];
    function fullPath(e) {
      var parts = [];
      for (var p = e; p; p = p.up) parts.push(p.seg);
      return parts.reverse().join("");
    }
    while (stack.length) {
      var e = stack.pop(), v = e.value;
      if (typeof v === "string") {
        var shaped = SECRET_SHAPES.some(function (re) { return re.test(v); });
        var named = e.key && SECRET_KEY.test(e.key) && !isExpression(v) &&
          v.trim().length >= 8 && !PLACEHOLDER.test(v.trim());
        if (shaped || named) out.push(fullPath(e) + (e.key ? " (" + e.key + ")" : ""));
      } else if (Array.isArray(v)) {
        for (var i = v.length - 1; i >= 0; i--) {
          var item = v[i];
          if (item && typeof item === "object" && typeof item.name === "string" && "value" in item) {
            stack.push({ value: item.value, key: item.name, seg: "[" + i + "]", up: e });
          } else {
            stack.push({ value: item, key: e.key, seg: "[" + i + "]", up: e });
          }
        }
      } else if (v && typeof v === "object") {
        var ks = Object.keys(v);
        for (var j = ks.length - 1; j >= 0; j--) stack.push({ value: v[ks[j]], key: ks[j], seg: "." + ks[j], up: e });
      }
    }
    return out;
  }

  // ---------- graph ----------

  function reachable(g) {
    var seen = {};
    var stack = g.nodes.filter(isTrigger).map(function (n) { return n.name; });
    while (stack.length) {
      var name = stack.pop();
      if (seen[name]) continue;
      seen[name] = true;
      g.edges.forEach(function (e) { if (e.from === name && !seen[e.to]) stack.push(e.to); });
    }
    return seen;
  }

  // Tarjan's algorithm, iterative: an explicit stack of frames instead of recursion, so a
  // workflow with thousands of nodes in one loop cannot exhaust the call stack.
  function stronglyConnected(g) {
    var index = 0, stack = [], on = {}, idx = {}, low = {}, out = [], next = {};
    var names = g.nodes.map(function (n) { return n.name; });
    names.forEach(function (n) { next[n] = []; });
    g.edges.forEach(function (e) { if (next[e.from] && g.byName[e.to]) next[e.from].push(e.to); });
    names.forEach(function (start) {
      if (idx[start] !== undefined) return;
      var frames = [{ v: start, i: 0 }];
      idx[start] = low[start] = index++; stack.push(start); on[start] = true;
      while (frames.length) {
        var f = frames[frames.length - 1], v = f.v;
        if (f.i < next[v].length) {
          var w = next[v][f.i++];
          if (idx[w] === undefined) {
            idx[w] = low[w] = index++; stack.push(w); on[w] = true;
            frames.push({ v: w, i: 0 });
          } else if (on[w]) {
            low[v] = Math.min(low[v], idx[w]);
          }
          continue;
        }
        frames.pop();
        if (frames.length) {
          var parent = frames[frames.length - 1].v;
          low[parent] = Math.min(low[parent], low[v]);
        }
        if (low[v] === idx[v]) {
          var comp = [], x;
          do { x = stack.pop(); on[x] = false; comp.push(x); } while (x !== v);
          out.push(comp);
        }
      }
    });
    return out;
  }

  var NORMAL_OUTPUTS = { "if": 2, splitInBatches: 2, compareDatasets: 4 };
  function errorOutputWired(g, n) {
    var errIndex = NORMAL_OUTPUTS[short(n.type)] || 1;
    return g.edges.some(function (e) { return e.from === n.name && e.output >= errIndex; });
  }

  // ---------- writes ----------

  var WRITE_OPS = /^(insert|create|append|add|send|post|sendMessage|executeQuery_insert)$/i;
  var SAFE_OPS = /^(upsert|update|appendOrUpdate|insertOrUpdate|createOrUpdate|get|getAll|read|select|delete)$/i;
  var STORE_TYPES = /^(postgres|mySql|microsoftSql|mongoDb|googleSheets|airtable|supabase|notion|hubspot|salesforce|stripe|gmail|slack|telegram|twilio)$/;

  function headerNames(p) {
    var list = p.headerParameters && Array.isArray(p.headerParameters.parameters) ? p.headerParameters.parameters : [];
    return list.map(function (h) { return String(h && h.name || "").toLowerCase(); });
  }

  function writeKind(n) {
    var p = params(n), t = short(n.type);
    if (t === "httpRequest") {
      var method = String(p.method || p.requestMethod || "GET").toUpperCase();
      if (method !== "POST" && method !== "PATCH") return null;
      var keyed = headerNames(p).some(function (h) { return /^(x-)?idempotency-key$/.test(h); });
      return keyed ? null : "an HTTP " + method + " with no Idempotency-Key header";
    }
    if (t === "emailSend") return "an email send";
    if (STORE_TYPES.test(t)) {
      var op = String(p.operation || "");
      if (!op || SAFE_OPS.test(op) || !WRITE_OPS.test(op)) return null;
      return "a " + t + " " + op;
    }
    return null;
  }

  // ---------- review ----------

  function review(input) {
    var findings = [];
    function add(id, severity, title, detail, fix) {
      findings.push({ id: id, severity: severity, title: title, detail: detail, fix: fix });
    }
    var g = load(input);
    if (g.error) {
      add("not-json", "high", "This is not an n8n workflow export", g.error,
        "In n8n, open the workflow, choose Download (or select all nodes and copy), and paste the JSON here.");
      return { findings: findings, passed: [], summary: "Could not read a workflow: " + g.error };
    }
    var fired = {};
    function note(id) { fired[id] = true; }

    var live = g.nodes.filter(function (n) { return !isNote(n); });
    var triggers = live.filter(isTrigger);
    var webhookReach = {};
    (function () {
      var stack = live.filter(isWebhook).map(function (n) { return n.name; });
      while (stack.length) {
        var name = stack.pop();
        if (webhookReach[name]) continue;
        webhookReach[name] = true;
        g.edges.forEach(function (e) { if (e.from === name) stack.push(e.to); });
      }
    })();

    live.forEach(function (n) {
      var p = params(n), t = short(n.type);
      if (n.disabled === true) {
        note("disabled-node");
        add("disabled-node", "low", "Disabled node left in: " + n.name,
          "Node " + q(n.name) + " is switched off. Disabled steps hide what the workflow really does and are easy to switch back on by mistake.",
          "Delete it, or keep the old version in version history instead of in the live workflow.");
        return;
      }
      if (isWebhook(n) && (!p.authentication || p.authentication === "none")) {
        note("webhook-no-auth");
        add("webhook-no-auth", "high", "Webhook open to anyone: " + n.name,
          "Webhook " + q(n.name) + " has no authentication, so anyone who learns the URL can start this workflow with any data.",
          "Set Authentication to Header auth, Basic auth or JWT auth, and check a signature or shared secret before acting.");
      }
      var leaks = secretPaths(p, "parameters", null, []);
      if (leaks.length) {
        note("secret-in-parameters");
        add("secret-in-parameters", "high", "Secret written into a node: " + n.name,
          "Node " + q(n.name) + " holds what looks like a key, token or password at " + leaks.join(", ") +
          ". It travels with every export and copy of this workflow. The value is not shown here.",
          "Move it into an n8n credential, reference the credential from the node, and rotate the exposed value.");
      }
      if (t === "httpRequest") {
        if (n.retryOnFail !== true) {
          note("http-no-retry");
          add("http-no-retry", "medium", "No retry on a network call: " + n.name,
            "HTTP request " + q(n.name) + " fails the whole run on the first timeout or brief outage of the other service.",
            "Turn on Retry On Fail with a few tries and a wait between them, and make the call safe to repeat.");
        }
        var opts = p.options && typeof p.options === "object" ? p.options : {};
        if (!(Number(opts.timeout) > 0)) {
          note("http-no-timeout");
          add("http-no-timeout", "low", "No timeout set: " + n.name,
            "HTTP request " + q(n.name) + " relies on the default timeout of five minutes, so a hung service holds the run that long.",
            "Set Options > Timeout to what the service should need, usually a few seconds.");
        }
        if (n.onError !== "continueErrorOutput") {
          note("http-no-error-path");
          add("http-no-error-path", "medium", "No error path for a network call: " + n.name,
            "When " + q(n.name) + " fails there is no branch that records it, alerts someone or tries another way.",
            "Set On Error to Continue (using error output) and connect that output to a step that records or alerts.");
        }
      }
      if (n.continueOnFail === true || n.onError === "continueRegularOutput" ||
          (n.onError === "continueErrorOutput" && !errorOutputWired(g, n))) {
        note("swallowed-errors");
        add("swallowed-errors", "medium", "Errors swallowed silently: " + n.name,
          "Node " + q(n.name) + " carries on after an error without sending it anywhere, so failures look like successes.",
          "Use Continue (using error output) and connect the error output, or let the workflow stop and reach the error workflow.");
      }
      var kind = writeKind(n);
      if (kind && (n.retryOnFail === true || webhookReach[n.name])) {
        note("unsafe-retry-write");
        add("unsafe-retry-write", "high", "A write that can happen twice: " + n.name,
          "Node " + q(n.name) + " is " + kind + (n.retryOnFail === true ? ", and it retries on failure" : ", behind a webhook that senders retry") +
          ". A retry after a lost response repeats the write: a second charge, row or email.",
          "Send an Idempotency-Key built from the event id, or use an upsert keyed on that id, so a repeat changes nothing.");
      }
    });

    var ew = g.settings.errorWorkflow;
    if (!ew || ew === "DEFAULT") {
      note("no-error-workflow");
      add("no-error-workflow", "medium", "No error workflow set",
        "If a run fails, nothing tells anyone. Failures are only found when someone notices missing results.",
        "Create a workflow that starts with an Error Trigger and alerts you, then choose it in Workflow Settings > Error workflow.");
    }

    g.edges.forEach(function (e) {
      if (!g.byName[e.from] || !g.byName[e.to]) {
        note("broken-connection");
        add("broken-connection", "medium", "Connection to a missing node",
          "A connection runs from " + q(e.from) + " to " + q(e.to) + ", but one of them is not in the workflow.",
          "Reconnect the step in the editor, or remove the leftover connection.");
      }
    });

    if (!triggers.length) {
      note("no-trigger");
      add("no-trigger", "medium", "Nothing starts this workflow",
        "There is no trigger node, so the workflow can only be run by hand from the editor.",
        "Add the trigger it is meant to have: a webhook, a schedule or an app trigger.");
    } else {
      var seen = reachable(g);
      live.forEach(function (n) {
        if (!seen[n.name] && !isTrigger(n) && n.disabled !== true) {
          note("unreachable-node");
          add("unreachable-node", "medium", "Step that never runs: " + n.name,
            "No trigger leads to " + q(n.name) + ", so it never runs, though readers will assume it does.",
            "Connect it where it belongs, or delete it.");
        }
      });
    }

    stronglyConnected(g).forEach(function (comp) {
      var inComp = {};
      comp.forEach(function (c) { inComp[c] = true; });
      var selfLoop = g.edges.some(function (e) { return inComp[e.from] && e.from === e.to; });
      if (comp.length < 2 && !selfLoop) return;
      // A connection to a step that does not exist leads nowhere, so it is not a way out.
      var exits = g.edges.some(function (e) { return inComp[e.from] && !inComp[e.to] && g.byName[e.to]; });
      if (!exits) {
        note("cycle-no-exit");
        add("cycle-no-exit", "high", "Loop with no way out",
          "Steps " + comp.map(q).join(", ") + " feed back into each other and no connection leads out, so a run can loop until it is killed.",
          "Give the loop an exit: an IF that leaves after a set number of rounds, or Loop Over Items with its done output connected.");
      }
    });

    findings.sort(function (a, b) { return ORDER[a.severity] - ORDER[b.severity]; });

    var CHECKS = [
      ["webhook-no-auth", "Every webhook asks for authentication"],
      ["secret-in-parameters", "No keys, tokens or passwords written into node parameters"],
      ["http-no-retry", "Every HTTP request retries on failure"],
      ["http-no-timeout", "Every HTTP request sets a timeout"],
      ["http-no-error-path", "Every HTTP request has an error path"],
      ["swallowed-errors", "No step swallows errors silently"],
      ["no-error-workflow", "An error workflow is set"],
      ["disabled-node", "No disabled steps left behind"],
      ["unreachable-node", "Every step is reachable from a trigger"],
      ["cycle-no-exit", "Every loop has a way out"],
      ["broken-connection", "Every connection points at a real step"],
      ["unsafe-retry-write", "Every write that could repeat on a retry is safe to repeat"]
    ];
    var passed = CHECKS.filter(function (c) { return !fired[c[0]]; }).map(function (c) { return c[1]; });
    var count = { high: 0, medium: 0, low: 0, info: 0 };
    findings.forEach(function (f) { count[f.severity]++; });
    var summary = findings.length
      ? count.high + " high, " + count.medium + " medium, " + count.low + " low, " + count.info + " info across " +
        live.length + " steps; " + passed.length + " of " + CHECKS.length + " checks passed."
      : "No problems found across " + live.length + " steps; all " + CHECKS.length + " checks passed.";
    return { findings: findings, passed: passed, summary: summary };
  }

  // ---------- quick (the shallow check most people stop at) ----------

  function quick(input) {
    var g = load(input);
    if (g.error) return { passed: false, why: g.error.indexOf("JSON") >= 0 ? g.error : "Valid JSON is not enough: " + g.error };
    var t = g.nodes.filter(isTrigger);
    if (!t.length) return { passed: false, why: "Valid JSON with " + g.nodes.length + " nodes, but no trigger, so nothing would start it." };
    return { passed: true, why: "Valid JSON with a nodes list of " + g.nodes.length + " and a trigger (" + t[0].name + ")." };
  }

  // ---------- samples (made-up data) ----------

  function n(name, type, extra) {
    var o = { id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), name: name, type: BASE + type, typeVersion: 1, position: [0, 0], parameters: {} };
    Object.keys(extra || {}).forEach(function (k) { o[k] = extra[k]; });
    return o;
  }
  function chain(pairs) {
    var c = {};
    pairs.forEach(function (p) {
      var out = p[2] || 0;
      var entry = (c[p[0]] = c[p[0]] || { main: [] });
      while (entry.main.length <= out) entry.main.push([]);
      entry.main[out].push({ node: p[1], type: "main", index: 0 });
    });
    return c;
  }
  function pretty(o) { return JSON.stringify(o, null, 2); }

  var SAMPLES = [
    { id: "order-intake", label: "Order intake: looks fine at a glance", input: pretty({
      name: "Order intake (made-up shop)", active: true, settings: { executionOrder: "v1" },
      nodes: [
        n("New order", "webhook", { parameters: { httpMethod: "POST", path: "new-order", authentication: "none" } }),
        n("Save order", "postgres", { parameters: { operation: "insert", table: "orders" } }),
        n("Tell the CRM", "httpRequest", { retryOnFail: true, maxTries: 5, parameters: {
          method: "POST", url: "https://crm.example.test/api/deals", sendHeaders: true,
          headerParameters: { parameters: [{ name: "Authorization", value: "Bearer demo_FAKE_9c41e7b2a6d8f035e1" }] } } }),
        n("Email receipt", "emailSend", { onError: "continueRegularOutput", parameters: { toEmail: "={{ $json.email }}", subject: "Your order" } }),
        n("Old Slack alert", "slack", { disabled: true, parameters: { operation: "post" } })
      ],
      connections: chain([["New order", "Save order"], ["Save order", "Tell the CRM"], ["Tell the CRM", "Email receipt"]])
    }) },
    { id: "order-intake-hardened", label: "The same workflow, hardened", input: pretty({
      name: "Order intake, hardened (made-up shop)", active: true,
      settings: { executionOrder: "v1", errorWorkflow: "wf-alerts-001" },
      nodes: [
        n("New order", "webhook", { parameters: { httpMethod: "POST", path: "new-order", authentication: "headerAuth" },
          credentials: { httpHeaderAuth: { id: "11", name: "Shop webhook secret" } } }),
        n("Save order", "postgres", { parameters: { operation: "upsert", table: "orders", columnToMatchOn: "order_id" } }),
        n("Tell the CRM", "httpRequest", { retryOnFail: true, maxTries: 3, waitBetweenTries: 2000, onError: "continueErrorOutput",
          credentials: { httpHeaderAuth: { id: "12", name: "CRM API key" } },
          parameters: { method: "POST", url: "https://crm.example.test/api/deals", authentication: "genericCredentialType",
            sendHeaders: true, headerParameters: { parameters: [{ name: "Idempotency-Key", value: "={{ $json.order_id }}" }] },
            options: { timeout: 10000 } } }),
        n("Reply received", "respondToWebhook", { parameters: { respondWith: "json" } }),
        n("Flag for review", "noOp")
      ],
      connections: chain([["New order", "Save order"], ["Save order", "Tell the CRM"], ["Tell the CRM", "Reply received", 0],
        ["Tell the CRM", "Flag for review", 1]])
    }) },
    { id: "stuck-poller", label: "A poller that can never finish", input: pretty({
      name: "Status poller (made-up)", settings: { executionOrder: "v1", errorWorkflow: "wf-alerts-001" },
      nodes: [
        n("Every hour", "scheduleTrigger"),
        n("Check status", "httpRequest", { retryOnFail: true, onError: "continueErrorOutput", parameters: { url: "https://status.example.test", options: { timeout: 5000 } } }),
        n("Wait a minute", "wait", { parameters: { amount: 1, unit: "minutes" } }),
        n("Write report", "set")
      ],
      connections: chain([["Every hour", "Check status"], ["Check status", "Wait a minute"], ["Wait a minute", "Check status"],
        ["Check status", "Wait a minute", 1], ["Check status", "Archive"]])
    }) },
    { id: "not-a-workflow", label: "Something that is not a workflow", input: pretty({ name: "Shopping list", items: ["milk", "bread"] }) }
  ];

  return { review: review, quick: quick, SAMPLES: SAMPLES };
});
