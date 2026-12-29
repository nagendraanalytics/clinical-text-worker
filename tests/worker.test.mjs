import test from "node:test"; import assert from "node:assert/strict"; import { handle, allowedOrigin, cors, TASKS } from "../src/worker.js";
const ENV = (o = {}) => ({ ANTHROPIC_API_KEY: "sk-test", ALLOWED_ORIGINS: "https://nagendraanalytics.github.io", ...o });
const REQ = (body, o = {}) => new Request("https://w.example/", { method: o.method ?? "POST", headers: { "content-type": "application/json", Origin: o.origin ?? "https://nagendraanalytics.github.io", ...(o.headers ?? {}) }, body: o.method === "OPTIONS" || o.method === "GET" ? undefined : JSON.stringify(body) });
const okFetch = (captured = {}) => async (url, init) => { captured.url = url; captured.init = init; captured.body = JSON.parse(init.body);
  return new Response(JSON.stringify({ content: [{ type: "text", text: "A better narrative." }], usage: { input_tokens: 10, output_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } }); };

test("only pages on the list may call it", async () => {
  assert.equal(allowedOrigin("https://nagendraanalytics.github.io", ENV()), true);
  assert.equal(allowedOrigin("https://evil.example", ENV()), false);
  assert.equal(allowedOrigin("", ENV()), false);
  assert.equal(allowedOrigin("https://anything", ENV({ ALLOWED_ORIGINS: "*" })), true);
  assert.equal(allowedOrigin("https://x", { }), false, "with nothing set, nobody is allowed");
  const r = await handle(REQ({ task: "narrative", text: "hi" }, { origin: "https://evil.example" }), ENV(), okFetch());
  assert.equal(r.status, 403); assert.equal(r.headers.get("access-control-allow-origin"), "null");
});
test("the preflight answers without doing any work", async () => { let called = false;
  const r = await handle(REQ(null, { method: "OPTIONS" }), ENV(), async () => { called = true; });
  assert.equal(r.status, 204); assert.equal(called, false); assert.equal(r.headers.get("access-control-allow-methods"), "POST, OPTIONS"); assert.equal(r.headers.get("vary"), "Origin");
});
test("the request is checked before the model is called", async () => { let calls = 0; const f = async () => { calls++; return new Response("{}", { status: 200 }); };
  const bad = async (body, status, o) => { const r = await handle(REQ(body, o), ENV(), f); assert.equal(r.status, status, JSON.stringify(body)); const j = await r.json(); assert.ok(j.error, "an error is explained"); };
  await bad({ task: "narrative", text: "hi" }, 405, { method: "GET" });
  await bad({ task: "nonsense", text: "hi" }, 400);
  await bad({ task: "narrative", text: "   " }, 400);
  await bad({ task: "narrative", text: "x".repeat(TASKS.narrative.max + 1) }, 413);
  assert.equal(calls, 0, "the model was never called");
  const r = await handle(new Request("https://w.example/", { method: "POST", headers: { Origin: "https://nagendraanalytics.github.io" }, body: "not json" }), ENV(), f);
  assert.equal(r.status, 400); assert.equal(calls, 0);
});
test("a missing key is reported, not sent as empty", async () => { let calls = 0;
  const r = await handle(REQ({ task: "narrative", text: "hi" }), { ALLOWED_ORIGINS: "https://nagendraanalytics.github.io" }, async () => { calls++; });
  assert.equal(r.status, 500); assert.match((await r.json()).error, /ANTHROPIC_API_KEY/); assert.equal(calls, 0);
});
test("a good request reaches the model with the right shape", async () => { const cap = {};
  const r = await handle(REQ({ task: "narrative", text: "The patient was given the drug." }), ENV(), okFetch(cap));
  assert.equal(r.status, 200); const j = await r.json();
  assert.equal(j.text, "A better narrative."); assert.equal(j.model, "claude-sonnet-5-6");
  assert.equal(cap.url, "https://api.anthropic.com/v1/messages");
  assert.equal(cap.init.headers["x-api-key"], "sk-test"); assert.equal(cap.init.headers["anthropic-version"], "2023-06-01");
  assert.equal(cap.body.model, "claude-sonnet-5-6"); assert.equal(cap.body.max_tokens, TASKS.narrative.out);
  assert.ok(cap.body.system.includes("Keep every fact exactly as given"));
  assert.ok(cap.body.messages[0].content.includes("The patient was given the drug."));
  assert.equal(r.headers.get("access-control-allow-origin"), "https://nagendraanalytics.github.io");
});
test("the model can be chosen, but only from the list", async () => { const cap = {};
  await handle(REQ({ task: "plain", text: "hi", model: "claude-haiku-5-5" }), ENV(), okFetch(cap)); assert.equal(cap.body.model, "claude-haiku-5-5");
  await handle(REQ({ task: "plain", text: "hi", model: "gpt-9" }), ENV(), okFetch(cap)); assert.equal(cap.body.model, "claude-sonnet-5-6", "an unknown model falls back");
  await handle(REQ({ task: "plain", text: "hi" }), ENV({ MODEL: "claude-haiku-5-5" }), okFetch(cap)); assert.equal(cap.body.model, "claude-haiku-5-5", "the worker default is used");
});
test("every task has a prompt that forbids inventing facts", () => { for (const [name, t] of Object.entries(TASKS)) {
  assert.ok(t.system.length > 100, name); assert.ok(/Add nothing|Ask only about what the case is missing/.test(t.system), name); assert.ok(t.max > 0 && t.out > 0, name); } });
test("failures from the model are explained, not passed through raw", async () => {
  for (const [status, want] of [[401, 500], [429, 502], [500, 502], [400, 502]]) {
    const r = await handle(REQ({ task: "narrative", text: "hi" }), ENV(), async () => new Response("{}", { status }));
    assert.equal(r.status, want, `model ${status}`); const j = await r.json(); assert.ok(j.error.length > 10); assert.ok(!/sk-test/.test(JSON.stringify(j)), "the key never appears");
  }
  const dead = await handle(REQ({ task: "narrative", text: "hi" }), ENV(), async () => { throw new Error("network"); });
  assert.equal(dead.status, 502);
  const empty = await handle(REQ({ task: "narrative", text: "hi" }), ENV(), async () => new Response(JSON.stringify({ content: [] }), { status: 200 }));
  assert.equal(empty.status, 502);
  const junk = await handle(REQ({ task: "narrative", text: "hi" }), ENV(), async () => new Response("<html>", { status: 200 }));
  assert.equal(junk.status, 502);
});
test("the daily limit counts and then refuses", async () => {
  const store = new Map(), env = ENV({ DAILY_LIMIT: "3", RATE: { get: async (k) => store.get(k) ?? null, put: async (k, v) => { store.set(k, v); } } });
  const go = () => handle(REQ({ task: "narrative", text: "hi" }, { headers: { "CF-Connecting-IP": "1.2.3.4" } }), env, okFetch());
  for (let i = 1; i <= 3; i++) { const r = await go(); assert.equal(r.status, 200); assert.equal((await r.json()).used, i); }
  const over = await go(); assert.equal(over.status, 429); assert.match((await over.json()).error, /limit of 3/);
  const other = await handle(REQ({ task: "narrative", text: "hi" }, { headers: { "CF-Connecting-IP": "5.6.7.8" } }), env, okFetch());
  assert.equal(other.status, 200, "a different address has its own count");
});
test("with no KV the worker still runs", async () => { const r = await handle(REQ({ task: "narrative", text: "hi" }), ENV(), okFetch()); assert.equal(r.status, 200); assert.equal((await r.json()).used, null); });

test("the health check reports the key without revealing it", async () => {
  const r = await handle(new Request("https://w.example/health", { method: "GET" }), ENV(), async () => { throw new Error("must not call the model"); });
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.equal(b.ok, true);
  assert.equal(b.key.present, true);
  assert.equal(b.key.type, "string");
  assert.equal(b.key.starts_with_sk_ant, false, "sk-test is not a real key prefix");
  assert.ok(b.bindings.includes("ANTHROPIC_API_KEY"));
  assert.equal(b.allowed_origins, "https://nagendraanalytics.github.io");
  const text = JSON.stringify(b);
  assert.ok(!text.includes("sk-test"), "the key value must never appear");
});
test("the health check says plainly when no key is set", async () => {
  const r = await handle(new Request("https://w.example/health", { method: "GET" }), { ALLOWED_ORIGINS: "https://x" }, async () => {});
  const b = await r.json();
  assert.equal(b.key.present, false);
  assert.equal(b.key.type, "undefined");
  assert.ok(!b.bindings.includes("ANTHROPIC_API_KEY"));
});
test("a plain GET on the root is still refused", async () => {
  const r = await handle(new Request("https://w.example/", { method: "GET" }), ENV(), async () => {});
  assert.equal(r.status, 405);
});

test("an API error is passed through in the user's words, without the key", async () => {
  const f = async () => new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "model: claude-nope not found" } }), { status: 404, headers: { "content-type": "application/json" } });
  const r = await handle(REQ({ task: "narrative", text: "hi" }), ENV(), f);
  assert.equal(r.status, 502);
  const b = await r.json();
  assert.match(b.error, /The API said: model: claude-nope not found/);
  assert.equal(b.status, 404);
  assert.equal(b.model, "claude-sonnet-5-6");
  assert.ok(!JSON.stringify(b).includes("sk-test"));
});
test("a refused key still reads plainly even with no body", async () => {
  const f = async () => new Response("not json", { status: 401 });
  const r = await handle(REQ({ task: "narrative", text: "hi" }), ENV(), f);
  const b = await r.json();
  assert.equal(b.error, "The API key was refused.");
  assert.equal(r.status, 500);
});

test("the call to the model carries no deprecated temperature", async () => {
  const cap = {};
  const r = await handle(REQ({ task: "narrative", text: "A draft." }), ENV(), okFetch(cap));
  assert.equal(r.status, 200);
  assert.ok(!("temperature" in cap.body), "temperature must not be sent");
  assert.equal(cap.body.model, "claude-sonnet-5-6");
  assert.equal(cap.init.headers["x-api-key"], "sk-test");
  assert.equal((await r.json()).text, "A better narrative.");
});
