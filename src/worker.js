// A small Cloudflare Worker that improves the wording of a draft, using the Anthropic API.
// The API key lives only as a Worker secret. The page that calls this never sees it.
// Nothing is logged: the text passes through and is not stored.
export const TASKS = {
  narrative: {
    max: 9000, out: 1600,
    system: `You improve the wording of draft safety case narratives for a pharmacovigilance team.

Rules you must not break:
- Keep every fact exactly as given: dates, doses, ages, test results, drug names, outcomes, causality wording.
- Add nothing. If a fact is missing, leave it missing. Never infer, estimate or fill a gap.
- Remove nothing. Every statement in the draft must still be there.
- Keep the chronological order.
- Do not change a causality assessment, a seriousness criterion or an outcome.
- Write plain, clear English in the third person, past tense, in one or more paragraphs.
- Do not add headings, bullet points, commentary or a preamble.

Return only the improved narrative.`,
  },
  plain: {
    max: 9000, out: 1600,
    system: `You rewrite patient-facing clinical text in plain English.

Rules you must not break:
- Keep every fact exactly as given: numbers, doses, times, risks, contact details.
- Add nothing and remove nothing. If the draft does not say it, you do not say it.
- Aim for a reading age of about 13: short sentences, everyday words, the active voice, "you" and "we".
- Keep any heading that is already there.
- Do not add commentary, notes or a preamble.

Return only the rewritten text.`,
  },
  queries: {
    max: 6000, out: 900,
    system: `You write follow-up questions for a pharmacovigilance team to send to a reporting site about an incomplete case.

Rules you must not break:
- Ask only about what the case is missing or unclear. Do not ask about facts already given.
- One question per line, numbered. No preamble and no closing remarks.
- Polite, short, specific. Each question must be answerable in a sentence.
- Never suggest an answer or imply what the answer should be.

Return only the numbered questions.`,
  },
};
const MODELS = new Set(["claude-haiku-5-5", "claude-sonnet-5-6", "claude-opus-5-6"]);
// Bumped by hand when the worker changes, so /health shows which build is live.
export const BUILD = "2026-12-29c";
const json = (body, status, headers) => new Response(JSON.stringify(body), { status, headers: { ...headers, "content-type": "application/json; charset=utf-8" } });

export function allowedOrigin(origin, env) {
  const list = String(env.ALLOWED_ORIGINS ?? "").split(/[,\s]+/).filter(Boolean);
  if (!list.length) return false;
  if (list.includes("*")) return true;
  return list.includes(origin);
}
export const cors = (origin, env) => ({
  "access-control-allow-origin": allowedOrigin(origin, env) ? origin : "null",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
  "vary": "Origin",
});
// A plain per-day counter in KV, so one page cannot run up a large bill unnoticed.
export async function underLimit(env, key) {
  const cap = Number(env.DAILY_LIMIT ?? 200);
  if (!env.RATE || !(cap > 0)) return { ok: true, used: null, cap };
  const day = new Date().toISOString().slice(0, 10), k = `${day}:${key}`;
  const used = Number(await env.RATE.get(k)) || 0;
  if (used >= cap) return { ok: false, used, cap };
  await env.RATE.put(k, String(used + 1), { expirationTtl: 172800 });
  return { ok: true, used: used + 1, cap };
}
export async function handle(req, env, fetchImpl = fetch) {
  const origin = req.headers.get("Origin") || "", head = cors(origin, env);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: head });
  // A check you can open in a browser. It never returns the key itself, only whether one is there.
  if (req.method === "GET" && new URL(req.url).pathname === "/health") {
    const k = env.ANTHROPIC_API_KEY;
    return json({
      ok: true, build: BUILD,
      key: { present: Boolean(k), type: typeof k, length: typeof k === "string" ? k.length : null, starts_with_sk_ant: typeof k === "string" && k.startsWith("sk-ant-") },
      model: env.MODEL ?? null,
      allowed_origins: env.ALLOWED_ORIGINS ?? null,
      daily_limit: env.DAILY_LIMIT ?? null,
      rate_kv: Boolean(env.RATE),
      bindings: Object.keys(env ?? {}).sort(),
    }, 200, head);
  }
  if (req.method !== "POST") return json({ error: "Send a POST request." }, 405, head);
  if (!allowedOrigin(origin, env)) return json({ error: "This page is not on the allowed list for this worker." }, 403, head);
  if (!env.ANTHROPIC_API_KEY) return json({ error: "The worker has no API key set. Add ANTHROPIC_API_KEY as a secret." }, 500, head);
  let body; try { body = await req.json(); } catch { return json({ error: "The request body was not JSON." }, 400, head); }
  const task = TASKS[body?.task];
  if (!task) return json({ error: `Unknown task. Use one of: ${Object.keys(TASKS).join(", ")}.` }, 400, head);
  const text = String(body?.text ?? "");
  if (!text.trim()) return json({ error: "There is no text to improve." }, 400, head);
  if (text.length > task.max) return json({ error: `That text is ${text.length} characters. The limit is ${task.max}.` }, 413, head);
  const model = MODELS.has(body?.model) ? body.model : (env.MODEL && MODELS.has(env.MODEL) ? env.MODEL : "claude-sonnet-5-6");
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  const lim = await underLimit(env, ip);
  if (!lim.ok) return json({ error: `This worker has reached its limit of ${lim.cap} requests a day. Try again tomorrow.` }, 429, head);

  let res;
  try {
    res = await fetchImpl("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
      // No temperature: the current models reject it as deprecated.
      body: JSON.stringify({ model, max_tokens: task.out, system: task.system,
        messages: [{ role: "user", content: `Here is the draft. Improve it and return only the improved text.\n\n<draft>\n${text}\n</draft>` }] }),
    });
  } catch { return json({ error: "The worker could not reach the model." }, 502, head); }
  if (!res.ok) {
    // Pass the API's own wording through. It names the real problem (wrong model, no credit,
    // key not allowed) and never contains the key itself.
    let said = "";
    try { const e = await res.json(); said = String(e?.error?.message ?? e?.message ?? "").slice(0, 300); } catch { /* not JSON */ }
    const detail = res.status === 401 ? "The API key was refused." : res.status === 429 ? "The model is rate limited. Wait a moment." : res.status >= 500 ? "The model had a problem. Try again." : "The model refused the request.";
    return json({ error: said ? `${detail} The API said: ${said}` : detail, status: res.status, model }, res.status === 401 ? 500 : 502, head);
  }
  let data; try { data = await res.json(); } catch { return json({ error: "The model sent something unreadable." }, 502, head); }
  const out = (data?.content ?? []).filter((p) => p?.type === "text").map((p) => p.text).join("").trim();
  if (!out) return json({ error: "The model sent nothing back." }, 502, head);
  return json({ text: out, model, usage: data?.usage ?? null, used: lim.used, cap: lim.cap }, 200, head);
}
export default { fetch: (req, env) => handle(req, env) };
