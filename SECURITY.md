# Security policy

## Reporting a vulnerability

Please don't open a public issue for a security problem. Use GitHub's private
vulnerability reporting on this repository (Security tab, "Report a vulnerability").
Include the affected file, steps to reproduce, and what an attacker gains. I'll
acknowledge the report and follow up in the same thread. This is a small
project with no formal response-time commitment.

## What is in scope

- `app/api/evaluate-live/route.ts` and `lib/live-evaluation.ts`, the only server-side
  endpoint. It forwards one request to OpenAI, Anthropic, Gemini, or an Ollama server.
- `lib/redact.ts` and `lib/report.ts`, which strip secrets from errors and exported reports.
- `cli/evaluate.py` and `engine/evaluator.py`, including the HTML report writer.
- Anything that leaks a user-supplied API key or the access token.

## Security model

- **API keys.** Cloud provider keys arrive in the request body, are used for one
  upstream call, and are not stored or logged by this app. The route runs on
  whatever server you deploy it to, so that server and anything in front of it
  (proxies, access logs) can see the key. Use HTTPS.
- **Secrets in output.** Error messages are generic and never echo upstream response
  bodies. The caller's key and token are removed from model answers, and from every
  field of the exported JSON and HTML reports, along with strings shaped like
  `Bearer ...`, `sk-...`, and `AIza...` keys. This is pattern matching, so an
  unusual key format that was pasted into a prompt could still be exported.
- **Request limits.** Bodies over 256 KB are rejected, whether the size is declared
  or only discovered while streaming. The body must be `application/json`. Prompt,
  context, model name, and key lengths are capped. Upstream calls time out after 30
  seconds, and redirects from upstream are refused.
- **Strict provider responses.** An upstream reply must be JSON under 2 MB and match
  the provider's documented success shape with a non-empty text answer. Anything else
  returns a generic 502. Answers over 50,000 characters are truncated and flagged
  with `truncated: true`.
- **Ollama is pinned to one URL.** Requests go only to `OLLAMA_BASE_URL` (default
  `http://127.0.0.1:11434`). A request-supplied `ollamaBaseUrl` must have exactly the
  same origin, so another port on localhost, an internal address, a cloud metadata
  address, or a look-alike host is refused with a 400 before any network call.
  Credentials, paths, queries, fragments, port 0, out-of-range ports, and non-http(s)
  schemes are rejected too. An invalid `OLLAMA_BASE_URL` fails closed with a 500.
  `OLLAMA_ALLOWED_HOSTS` is no longer supported.
- **Bearer token (optional).** With `RUBRICCHECK_API_TOKEN` set, requests must send
  `Authorization: Bearer <token>`. The comparison is constant-time and failures return
  401. Pick a long random value.
- **Rate limiting (optional tuning).** An in-memory sliding window allows 30 requests
  per 60 seconds per client by default (`RUBRICCHECK_RATE_LIMIT`,
  `RUBRICCHECK_RATE_WINDOW_SECONDS`; `0` disables it) and answers 429 with
  `Retry-After`. It runs before the token check, so guessing tokens is limited too.
  Clients are told apart by address only when `RUBRICCHECK_TRUST_PROXY=1`, using the
  last `X-Forwarded-For` entry, which your proxy must set itself. Otherwise all callers
  share one bucket.
- **HTML reports.** All dynamic text in the CLI report and the web report is escaped.

## Known gaps

- With no `RUBRICCHECK_API_TOKEN`, the endpoint is open. If you expose it to the
  internet, anyone can use it to proxy requests with their own keys. Set a token, or
  run it locally.
- The rate limiter lives in one process's memory. With several server instances or a
  serverless platform, each instance counts on its own and a restart clears the
  counts, so it slows abuse but is not a global quota. Use a gateway for strict limits.
- If `RUBRICCHECK_TRUST_PROXY` is set but the proxy does not overwrite
  `X-Forwarded-For`, clients can choose their own bucket.
- The size limit and timeout bound a single request, not total load.
- Dependencies are not scanned automatically. Run `npm audit` yourself.
