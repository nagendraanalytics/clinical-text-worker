# Clinical text worker

A small Cloudflare Worker that improves the wording of a draft, using the Anthropic API. The API key lives only as a Worker secret, so the pages that call this never see it.

Used by the optional "improve the wording" buttons in:

- [safety-narrative-drafter](https://github.com/nagendraanalytics/safety-narrative-drafter)
- [plain-language-checker](https://github.com/nagendraanalytics/plain-language-checker)

Both work fully without it. The buttons stay switched off until you fill in a worker address and tick the box.

## What it does

`POST /` with JSON:

    { "task": "narrative" | "plain" | "queries", "text": "...", "model": "claude-sonnet-5-6" }

It answers with `{ "text": "...", "model": "...", "usage": {...}, "used": 3, "cap": 200 }`, or `{ "error": "..." }` and a status code.

Each task has a fixed prompt that forbids adding, removing or changing any fact. `narrative` tidies a safety narrative, `plain` rewrites patient-facing text at about a reading age of 13, and `queries` turns a list of gaps into follow-up questions for a site.

## Set it up

    npm install -g wrangler        # or use npx
    npx wrangler login
    npx wrangler secret put ANTHROPIC_API_KEY     # paste your key when asked
    npx wrangler deploy

Then edit `wrangler.toml`:

- `ALLOWED_ORIGINS` — the pages allowed to call this worker, separated by commas. Nothing can call it until you list it. `*` allows anything, which you should not use.
- `MODEL` — the default model. `claude-haiku-5-5` is cheapest, `claude-opus-5-6` is best.
- `DAILY_LIMIT` — requests allowed from one address a day.

The daily limit needs a KV namespace. Create one and uncomment the block in `wrangler.toml`:

    npx wrangler kv namespace create RATE

Without it the worker still runs, but nothing stops a page from running up a bill.

## Costs and care

Every press of a button is a paid API call on your key. Watch the usage in the Anthropic console and set a spend limit there. Keep `ALLOWED_ORIGINS` to your own pages, because an open worker is a bill waiting to happen.

The worker does not store or log the text it receives, but it does send it to the Anthropic API. **Do not send real patient data, real case data or anything confidential through it.** The pages that call it say the same.

## Checks

    npm test

Ten tests cover the origin list, the preflight, every request that must be refused before the model is called, a missing key, the shape of the call that reaches the API, the model allow-list, the prompts, every kind of failure from the API, and the daily limit. The key never appears in any response.

## Limits

Proof of concept, not validated. No streaming, no retries, no per-user accounts, and the daily limit is per address, which anyone can change.
