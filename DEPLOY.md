# Putting this worker live without a command line

You do not need to clone anything or install anything. Everything below happens in a browser.

## 1. Connect the repository to Cloudflare

1. Sign in at [dash.cloudflare.com](https://dash.cloudflare.com).
2. Go to **Compute (Workers)** → **Create** → **Import a repository**.
3. Pick `nagendraanalytics/clinical-text-worker` and authorise Cloudflare if it asks.
4. Leave the build command empty. The deploy command is `npx wrangler deploy`, which is the default.
5. Press **Create and deploy**. The first build takes a minute or two.

When it finishes, Cloudflare shows the address, something like
`https://clinical-text-worker.nagendra-analytics.workers.dev`. Copy it.

The worker will answer with an error until you do step 2, which is correct: it refuses to run without a key.

## 2. Add your Anthropic key

1. Open the worker → **Settings** → **Variables and Secrets**.
2. **Add** → type **Secret** → name `ANTHROPIC_API_KEY` → paste your key → **Deploy**.

A secret is write-only. Nobody can read it back, including you, and it never reaches the page that calls the worker.

Get the key from [console.anthropic.com](https://console.anthropic.com) → API keys. While you are there, set a **spend limit** on the account, because every press of a button in the apps is a paid call.

## 3. Use it

Open either app, scroll to the model panel, paste the worker address, tick the box, and the buttons come alive.

- [Safety narrative drafter](https://nagendraanalytics.github.io/safety-narrative-drafter/)
- [Plain language checker](https://nagendraanalytics.github.io/plain-language-checker/)

The address is remembered in that browser only.

## 4. Add the daily limit (worth doing)

Without this there is nothing to stop a page running up a bill on your key.

1. **Storage & Databases** → **KV** → **Create a namespace**, name it `clinical-text-rate`.
2. Open the worker → **Settings** → **Bindings** → **Add** → **KV namespace**.
3. Variable name `RATE`, pick the namespace you made, **Deploy**.

The worker then allows `DAILY_LIMIT` requests a day from one address, 200 by default.

## Changing the settings

`ALLOWED_ORIGINS`, `MODEL` and `DAILY_LIMIT` live in `wrangler.toml`. Edit that file on github.com — press the pencil on the file, change it, commit — and Cloudflare rebuilds on its own.

Do not change them in the Cloudflare dashboard instead: the next deploy would put the file's values back.

- `ALLOWED_ORIGINS` is the list of pages allowed to call the worker. Keep it to your own. An open worker is a bill waiting to happen.
- `MODEL` is the default model: `claude-haiku-5-5` is cheapest, `claude-sonnet-5-6` is balanced, `claude-opus-5-6` is best.

## Checking it works

Open the worker's address in a browser tab. You should see:

    {"error":"Send a POST request."}

That means it is running. If you get "This page is not on the allowed list", that is also fine: it means the origin check is doing its job, because a browser address bar sends no `Origin` header the worker recognises.

## Checking the key is really set

Open this in a browser after deploying:

    https://clinical-text-worker.<your-name>.workers.dev/health

It answers with JSON and never shows the key itself. What to look for:

- `"key": { "present": true, "starts_with_sk_ant": true }` — the secret is bound and looks like an Anthropic key.
- `"present": false` — the Worker cannot see `ANTHROPIC_API_KEY`. Check the spelling in
  Settings -> Variables and Secrets, that it was added as a **Secret**, and that you pressed
  **Deploy** afterwards.
- `"bindings"` lists every name the Worker can see, so a typo shows up straight away.
- `"build"` tells you which version is live, so you can be sure a redeploy went through.
