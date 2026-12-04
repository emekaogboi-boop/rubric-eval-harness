# Security policy

## Reporting a vulnerability

Please don't open a public issue for a security problem. Use GitHub's private
vulnerability reporting on this repository (Security tab, "Report a vulnerability").
Include the affected file, steps to reproduce, and what an attacker gains. I'll
acknowledge the report and follow up in the same thread. This is a small
project with no formal response-time commitment.

## What is in scope

- `app/api/evaluate-live/route.ts`, the only server-side endpoint. It forwards one
  request to OpenAI, Anthropic, Gemini, or an Ollama server.
- `cli/evaluate.py` and `engine/evaluator.py`, including the HTML report writer.
- Anything that leaks a user-supplied API key.

## Security model

- **API keys.** Cloud provider keys arrive in the request body, are used for one
  upstream call, and are not stored or logged by this app. The route runs on
  whatever server you deploy it to, so that server and anything in front of it
  (proxies, access logs) can see the key. Use HTTPS.
- **Request limits.** Bodies over 256 KB are rejected. Prompt, context, model name,
  and key lengths are capped. Upstream calls time out after 30 seconds, and
  redirects from upstream are refused.
- **Ollama host allowlist.** A request-supplied or `OLLAMA_BASE_URL` host must be
  `localhost`, `127.0.0.1`, or `::1`, unless it is listed in `OLLAMA_ALLOWED_HOSTS`.
  URLs with credentials or a non-http(s) scheme are rejected. This limits SSRF but
  does not remove it: anything you add to `OLLAMA_ALLOWED_HOSTS` is reachable by
  every caller of the endpoint.
- **Errors.** The route returns generic error messages and does not echo upstream
  response bodies.
- **HTML reports.** All dynamic text in the report written by the CLI is escaped.

## Known gaps

- The endpoint has no authentication and no rate limiting. If you expose it to the
  internet, anyone can use it to proxy requests with their own keys and to probe
  hosts in `OLLAMA_ALLOWED_HOSTS`. Put it behind your own auth and rate limiter, or
  run it locally.
- The size limit and timeout bound a single request, not total load.
- Dependencies are not scanned automatically. Run `npm audit` yourself.
