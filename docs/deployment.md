# Live generation and deployment

## Security model

- Cloud provider API keys are sent with each request and used for that one upstream call. The app doesn't store or log them, and they are stripped from error messages, model answers, and exported reports. The server you deploy to can still see them, so use HTTPS.
- The route rejects bodies over 256 KB (declared or streamed), caps field lengths, requires `application/json`, times upstream calls out after 30 seconds, refuses upstream redirects, and returns generic error messages.
- Provider responses are validated strictly. The route accepts only the documented success shape of each provider, as JSON under 2 MB, with a non-empty text answer. Anything else becomes a generic 502.
- **Ollama is locked to one URL.** The server talks only to `OLLAMA_BASE_URL` (default `http://127.0.0.1:11434`). A request may include `ollamaBaseUrl`, but it must resolve to exactly that origin, or the request gets a 400 and nothing is fetched. Other ports, other hosts, credentials, paths, queries, and non-http(s) schemes are all rejected. A bad `OLLAMA_BASE_URL` makes Ollama requests fail with a 500. `OLLAMA_ALLOWED_HOSTS` is no longer read.
- **Bearer token, required in production.** Set `RUBRICCHECK_API_TOKEN` and every request needs `Authorization: Bearer <token>` (the web app has an optional token field in step 3). Use a long random value; the token is checked in constant time. When `NODE_ENV=production` and no token is set, the endpoint refuses every request with a 503 until you set one, or set `RUBRICCHECK_ALLOW_UNAUTHENTICATED=1` to run open on purpose (only the exact value `1` counts). That opt-out never loosens a configured token. Outside production the token stays optional.
- **Rate limit.** Each client gets 30 requests per 60 seconds by default (`RUBRICCHECK_RATE_LIMIT`, `RUBRICCHECK_RATE_WINDOW_SECONDS`; set the limit to `0` to turn it off). Over the limit returns 429 with `Retry-After`. Rejected auth attempts count too, because the limiter runs first. By default counts live in one process's memory, so each server instance counts separately and a restart resets them. For a shared limit across instances, set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (the Vercel KV names `KV_REST_API_URL` and `KV_REST_API_TOKEN` work too). The URL must be a plain `https://` origin or it is ignored. If the store is unreachable or answers oddly, that request is counted in memory instead, so limiting never switches off. `RateLimitStore` in `lib/live-evaluation.ts` is the interface for plugging in another backend. The client address is read from `X-Forwarded-For` or `X-Real-IP` only when `RUBRICCHECK_TRUST_PROXY` is `1` or `true`, and only the last forwarded address is used; without it every caller shares one bucket.
- The CLI escapes all dynamic text in the HTML report.
- Outside production, with no token, the endpoint is open to anyone who can reach it. Keep it on localhost, and put a gateway in front of a public deployment if you need strict quotas.

### Deploying behind a reverse proxy (Vercel)

- Set `RUBRICCHECK_TRUST_PROXY=true` when the app runs behind a reverse proxy like Vercel. Each visitor then gets their own rate-limit bucket, keyed on the client address the proxy forwards. Without it, every caller falls into the single `"shared"` bucket, so one noisy client can use up the limit for everyone.
- In production, `/api/evaluate-live` needs either `RUBRICCHECK_API_TOKEN` or `RUBRICCHECK_ALLOW_UNAUTHENTICATED=1`. With neither set, the endpoint answers every request with a 503.

See [SECURITY.md](SECURITY.md) for reporting and scope.

