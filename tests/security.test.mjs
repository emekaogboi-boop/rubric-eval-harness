import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve, dirname } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { handleLiveEvaluation, RateLimiter, UpstashRateLimiter } = await import(
  pathToFileURL(resolve(root, "lib", "live-evaluation.ts")).href
);

const KEY = "sk-test-secret-key-1234567890";
const TOKEN = "a-long-random-access-token-value";
const UPSTASH_URL = "https://example-123.upstash.io";

const openAiBody = { provider: "openai", model: "gpt-4o-mini", prompt: "Hi", apiKey: KEY };
const openAiReply = () => Response.json({ choices: [{ message: { content: "Hello there" } }] });
const ollamaReply = () => Response.json({ message: { role: "assistant", content: "ok" } });

function recordingFetch(reply) {
  const calls = [];
  const impl = async (url, options) => {
    calls.push({ url, options });
    return typeof reply === "function" ? reply(url, options) : reply;
  };
  impl.calls = calls;
  return impl;
}

function post(body, headers = {}) {
  return new Request("http://localhost/api/evaluate-live", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function deps(extra = {}) {
  return { env: {}, limiter: new RateLimiter(), fetch: recordingFetch(openAiReply), ...extra };
}

const production = (extra = {}) => ({ NODE_ENV: "production", ...extra });

function fakeRedis() {
  const counters = new Map();
  const impl = async (url, options) => {
    impl.calls.push({ url, options });
    const results = JSON.parse(options.body).map(([command, key]) => {
      if (command !== "INCR") return { result: 1 };
      counters.set(key, (counters.get(key) ?? 0) + 1);
      return { result: counters.get(key) };
    });
    return Response.json(results);
  };
  impl.calls = [];
  impl.counters = counters;
  return impl;
}

test("production refuses unauthenticated requests when no token is configured", async () => {
  const d = deps({ env: production() });
  const response = await handleLiveEvaluation(post(openAiBody), d);
  assert.equal(response.status, 503);
  assert.equal(d.fetch.calls.length, 0);
  assert.doesNotMatch(await response.text(), /sk-test/);

  const withHeader = await handleLiveEvaluation(post(openAiBody, { authorization: "Bearer anything" }), d);
  assert.equal(withHeader.status, 503);
  assert.equal(d.fetch.calls.length, 0);
});

test("production with a token rejects missing, wrong, and malformed credentials", async () => {
  const d = deps({ env: production({ RUBRICCHECK_API_TOKEN: TOKEN }) });
  const attempts = [
    {},
    { authorization: "" },
    { authorization: "Bearer " },
    { authorization: "Bearer wrong-token" },
    { authorization: `Bearer ${TOKEN}x` },
    { authorization: TOKEN },
    { authorization: `Basic ${TOKEN}` },
    { authorization: `Bearer ${TOKEN} extra` },
    { "x-api-key": TOKEN },
  ];
  for (const headers of attempts) {
    const response = await handleLiveEvaluation(post(openAiBody, headers), d);
    assert.equal(response.status, 401, JSON.stringify(headers));
    assert.equal(response.headers.get("www-authenticate"), "Bearer");
  }
  assert.equal(d.fetch.calls.length, 0);
  assert.equal((await handleLiveEvaluation(post(openAiBody, { authorization: `Bearer ${TOKEN}` }), d)).status, 200);
});

test("only RUBRICCHECK_ALLOW_UNAUTHENTICATED=1 opens a production server with no token", async () => {
  for (const value of ["true", "yes", "0", "2", "", "on"]) {
    const d = deps({ env: production({ RUBRICCHECK_ALLOW_UNAUTHENTICATED: value }) });
    assert.equal((await handleLiveEvaluation(post(openAiBody), d)).status, 503, `value ${JSON.stringify(value)}`);
    assert.equal(d.fetch.calls.length, 0);
  }
  const opened = deps({ env: production({ RUBRICCHECK_ALLOW_UNAUTHENTICATED: "1" }) });
  assert.equal((await handleLiveEvaluation(post(openAiBody), opened)).status, 200);
});

test("the opt-out never weakens a configured token", async () => {
  const d = deps({ env: production({ RUBRICCHECK_API_TOKEN: TOKEN, RUBRICCHECK_ALLOW_UNAUTHENTICATED: "1" }) });
  assert.equal((await handleLiveEvaluation(post(openAiBody), d)).status, 401);
  assert.equal(d.fetch.calls.length, 0);
});

test("authentication stays optional outside production", async () => {
  for (const NODE_ENV of [undefined, "development", "test"]) {
    const d = deps({ env: { NODE_ENV } });
    assert.equal((await handleLiveEvaluation(post(openAiBody), d)).status, 200, String(NODE_ENV));
  }
});

test("a burst of concurrent requests cannot exceed the rate limit", async () => {
  const d = deps({ env: { RUBRICCHECK_RATE_LIMIT: "5" } });
  const responses = await Promise.all(Array.from({ length: 50 }, () => handleLiveEvaluation(post(openAiBody), d)));
  const statuses = responses.map((response) => response.status);
  assert.equal(statuses.filter((status) => status === 200).length, 5);
  assert.equal(statuses.filter((status) => status === 429).length, 45);
  assert.equal(d.fetch.calls.length, 5);
  assert.ok(responses.every((response) => response.status !== 429 || Number(response.headers.get("retry-after")) >= 1));
});

test("spoofed forwarding headers cannot dodge the limit unless a proxy is trusted", async () => {
  const d = deps({ env: { RUBRICCHECK_RATE_LIMIT: "2" } });
  const statuses = [];
  for (let i = 0; i < 6; i += 1) {
    const headers = { "x-forwarded-for": `198.51.100.${i}`, "x-real-ip": `203.0.113.${i}` };
    statuses.push((await handleLiveEvaluation(post(openAiBody, headers), d)).status);
  }
  assert.deepEqual(statuses, [200, 200, 429, 429, 429, 429]);

  const trusted = deps({ env: { RUBRICCHECK_RATE_LIMIT: "1", RUBRICCHECK_TRUST_PROXY: "1" } });
  for (const forged of ["not-an-ip", "999.1.1.1", "1.1.1.1:99999", ""]) {
    const response = await handleLiveEvaluation(post(openAiBody, { "x-forwarded-for": forged }), trusted);
    assert.ok([200, 429].includes(response.status));
  }
  assert.equal(trusted.fetch.calls.length, 1, "malformed addresses all share one bucket");
});

test("rejected unauthenticated production requests still use up the rate limit", async () => {
  const d = deps({ env: production({ RUBRICCHECK_RATE_LIMIT: "2" }) });
  assert.equal((await handleLiveEvaluation(post(openAiBody), d)).status, 503);
  assert.equal((await handleLiveEvaluation(post(openAiBody), d)).status, 503);
  assert.equal((await handleLiveEvaluation(post(openAiBody), d)).status, 429);
});

test("token guessing is cut off by the rate limit, even for the right token", async () => {
  const d = deps({ env: production({ RUBRICCHECK_API_TOKEN: TOKEN, RUBRICCHECK_RATE_LIMIT: "3" }) });
  const statuses = [];
  for (let i = 0; i < 6; i += 1) {
    statuses.push((await handleLiveEvaluation(post(openAiBody, { authorization: `Bearer guess-${i}` }), d)).status);
  }
  statuses.push((await handleLiveEvaluation(post(openAiBody, { authorization: `Bearer ${TOKEN}` }), d)).status);
  assert.deepEqual(statuses, [401, 401, 401, 429, 429, 429, 429]);
  assert.equal(d.fetch.calls.length, 0);
});

test("the distributed limiter enforces one limit across server instances", async () => {
  const redis = fakeRedis();
  const first = new UpstashRateLimiter(UPSTASH_URL, "token-a", redis);
  const second = new UpstashRateLimiter(UPSTASH_URL, "token-a", redis);
  const now = 120_000;
  assert.equal((await first.check("203.0.113.7", 3, 60_000, now)).allowed, true);
  assert.equal((await second.check("203.0.113.7", 3, 60_000, now)).allowed, true);
  assert.equal((await first.check("203.0.113.7", 3, 60_000, now)).allowed, true);
  const blocked = await second.check("203.0.113.7", 3, 60_000, now);
  assert.deepEqual(blocked, { allowed: false, retryAfterSeconds: 60 });
  assert.equal((await first.check("203.0.113.7", 3, 60_000, now + 59_000)).retryAfterSeconds, 1);
  assert.equal((await first.check("203.0.113.8", 3, 60_000, now)).allowed, true, "other clients are counted apart");
  assert.equal((await first.check("203.0.113.7", 3, 60_000, now + 60_000)).allowed, true, "a new window resets the count");

  const [{ url, options }] = redis.calls;
  assert.equal(url, `${UPSTASH_URL}/pipeline`);
  assert.equal(options.headers.Authorization, "Bearer token-a");
  assert.equal(options.redirect, "error");
  assert.ok([...redis.counters.keys()].every((key) => !key.includes("203.0.113")), "client addresses are hashed");
});

test("the limiter falls back to local counting when the shared store misbehaves", async () => {
  const broken = {
    "network error": async () => {
      throw new Error("connect ECONNREFUSED");
    },
    "server error": async () => new Response("nope", { status: 500 }),
    "redirect": async () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } }),
    "not json": async () => new Response("<html>", { status: 200 }),
    "wrong shape": async () => Response.json({ result: 1 }),
    "error entry": async () => Response.json([{ error: "NOAUTH" }]),
    "zero count": async () => Response.json([{ result: 0 }]),
    "string count": async () => Response.json([{ result: "1" }]),
  };
  for (const [name, impl] of Object.entries(broken)) {
    const limiter = new UpstashRateLimiter(UPSTASH_URL, "token-b", impl, new RateLimiter());
    const verdicts = [];
    for (let i = 0; i < 3; i += 1) verdicts.push((await limiter.check("client", 2, 60_000, 1_000_000 + i)).allowed);
    assert.deepEqual(verdicts, [true, true, false], name);
  }
});

test("the handler uses the distributed limiter when Upstash is configured and degrades when it fails", async () => {
  const redis = fakeRedis();
  const env = {
    RUBRICCHECK_RATE_LIMIT: "2",
    RUBRICCHECK_TRUST_PROXY: "1",
    UPSTASH_REDIS_REST_URL: UPSTASH_URL,
    UPSTASH_REDIS_REST_TOKEN: "token-c",
  };
  const d = { env, fetch: recordingFetch(openAiReply), rateLimitFetch: redis };
  const call = (ip) => handleLiveEvaluation(post(openAiBody, { "x-forwarded-for": ip }), d);
  assert.equal((await call("192.0.2.10")).status, 200);
  assert.equal((await call("192.0.2.10")).status, 200);
  assert.equal((await call("192.0.2.10")).status, 429);
  assert.equal(redis.calls.length, 3);
  assert.equal(d.fetch.calls.length, 2, "rate limit traffic never goes through the provider fetch");

  const down = {
    env: { ...env, UPSTASH_REDIS_REST_TOKEN: "token-d" },
    fetch: recordingFetch(openAiReply),
    rateLimitFetch: async () => {
      throw new Error("down");
    },
  };
  const callDown = (ip) => handleLiveEvaluation(post(openAiBody, { "x-forwarded-for": ip }), down);
  assert.equal((await callDown("192.0.2.11")).status, 200);
  assert.equal((await callDown("192.0.2.11")).status, 200);
  assert.equal((await callDown("192.0.2.11")).status, 429);
});

test("an unsafe or incomplete Upstash configuration is ignored", async () => {
  const unsafeUrls = [
    "http://example-123.upstash.io",
    "https://user:pass@example-123.upstash.io",
    "https://example-123.upstash.io/path",
    "https://example-123.upstash.io/?x=1",
    "ftp://example-123.upstash.io",
    "not a url",
  ];
  let octet = 20;
  for (const url of unsafeUrls) {
    octet += 1;
    const redis = fakeRedis();
    const d = {
      env: { RUBRICCHECK_RATE_LIMIT: "1", RUBRICCHECK_TRUST_PROXY: "1", UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: "token-e" },
      fetch: recordingFetch(openAiReply),
      rateLimitFetch: redis,
    };
    const headers = { "x-forwarded-for": `192.0.2.${octet}` };
    assert.equal((await handleLiveEvaluation(post(openAiBody, headers), d)).status, 200, url);
    assert.equal((await handleLiveEvaluation(post(openAiBody, headers), d)).status, 429, url);
    assert.equal(redis.calls.length, 0, `${url} must not be contacted`);
  }
  const missingToken = fakeRedis();
  const d = { env: { UPSTASH_REDIS_REST_URL: UPSTASH_URL }, fetch: recordingFetch(openAiReply), rateLimitFetch: missingToken };
  await handleLiveEvaluation(post(openAiBody), d);
  assert.equal(missingToken.calls.length, 0);
});

const ollamaTargets = [
  "http://2130706433:11434",
  "http://0x7f.0.0.1:11434",
  "http://0177.0.0.1:11434",
  "http://127.1:11434",
  "http://[::ffff:127.0.0.1]:11434",
  "http://[::ffff:7f00:1]:11434",
  "http://[::1]:11434",
  "http://localhost%2e:11434",
  "http://127.0.0.1%2509:11434",
  "http://127。0。0。1:11434",
  "http://169.254.169.254:11434",
  "http://100.100.100.200:11434",
  "http://192.168.0.1:11434",
  "http://[fd00::1]:11434",
  "http://[fe80::1%25eth0]:11434",
  "http://metadata.google.internal:11434",
  "http://127.0.0.1:11434/api/chat",
  "http://127.0.0.1:11434//evil",
  "http://127.0.0.1:11434\\@evil.example",
  "http://evil.example#@127.0.0.1:11434",
  "//127.0.0.1:11434",
  "127.0.0.1:11434",
  "",
];

test("every Ollama address spelling either reaches only the configured server or is refused", async () => {
  for (const ollamaBaseUrl of ollamaTargets) {
    const d = deps({ fetch: recordingFetch(ollamaReply) });
    const response = await handleLiveEvaluation(
      post({ provider: "ollama", model: "llama3.2", prompt: "Hi", ollamaBaseUrl }),
      d,
    );
    if (response.status === 200) {
      assert.equal(d.fetch.calls.length, 1, ollamaBaseUrl);
      assert.equal(d.fetch.calls[0].url, "http://127.0.0.1:11434/api/chat", ollamaBaseUrl);
    } else {
      assert.equal(response.status, 400, ollamaBaseUrl);
      assert.equal(d.fetch.calls.length, 0, ollamaBaseUrl);
    }
  }
});

test("a remote configured Ollama server cannot be swapped for loopback or metadata addresses", async () => {
  const env = { OLLAMA_BASE_URL: "http://ollama.internal:11434" };
  for (const ollamaBaseUrl of ["http://127.0.0.1:11434", "http://localhost:11434", "http://169.254.169.254", "http://ollama.internal:11435"]) {
    const d = deps({ env, fetch: recordingFetch(ollamaReply) });
    const response = await handleLiveEvaluation(post({ provider: "ollama", model: "m", prompt: "Hi", ollamaBaseUrl }), d);
    assert.equal(response.status, 400, ollamaBaseUrl);
    assert.equal(d.fetch.calls.length, 0, ollamaBaseUrl);
  }
});

test("cloud providers ignore caller-supplied URLs and always hit their fixed hosts", async () => {
  const hosts = {
    openai: "api.openai.com",
    anthropic: "api.anthropic.com",
    gemini: "generativelanguage.googleapis.com",
  };
  const replies = {
    openai: () => Response.json({ choices: [{ message: { content: "ok" } }] }),
    anthropic: () => Response.json({ content: [{ type: "text", text: "ok" }] }),
    gemini: () => Response.json({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }),
  };
  for (const [provider, host] of Object.entries(hosts)) {
    const d = deps({ fetch: recordingFetch(replies[provider]) });
    const response = await handleLiveEvaluation(
      post({
        provider,
        model: "model-1",
        prompt: "Hi",
        apiKey: KEY,
        ollamaBaseUrl: "http://169.254.169.254",
        baseUrl: "http://169.254.169.254",
        url: "http://127.0.0.1:8080",
        endpoint: "http://10.0.0.5",
      }),
      d,
    );
    assert.equal(response.status, 200, provider);
    assert.equal(d.fetch.calls.length, 1, provider);
    const upstream = new URL(d.fetch.calls[0].url);
    assert.equal(upstream.protocol, "https:");
    assert.equal(upstream.host, host);
  }
});

test("a model name cannot rewrite the upstream host, path, or query", async () => {
  const hostile = [
    "gemini@evil.example",
    "gemini?key=stolen",
    "gemini#frag",
    "gemini\\..\\admin",
    "../../../etc/passwd",
    "gemini%2f..%2f..",
    "gemini evil",
    "http://evil.example",
    "",
    " ",
  ];
  for (const model of hostile) {
    const d = deps({
      fetch: recordingFetch(() => Response.json({ candidates: [{ content: { parts: [{ text: "ok" }] } }] })),
    });
    const response = await handleLiveEvaluation(post({ provider: "gemini", model, prompt: "Hi", apiKey: KEY }), d);
    if (response.status === 200) {
      const upstream = new URL(d.fetch.calls[0].url);
      assert.equal(upstream.host, "generativelanguage.googleapis.com", model);
      assert.equal(upstream.search, "", model);
      assert.match(upstream.pathname, /^\/v1beta\/models\/[^/]+:generateContent$/, model);
    } else {
      assert.equal(response.status, 400, JSON.stringify(model));
      assert.equal(d.fetch.calls.length, 0, JSON.stringify(model));
    }
  }

  const slashes = deps({
    fetch: recordingFetch(() => Response.json({ candidates: [{ content: { parts: [{ text: "ok" }] } }] })),
  });
  await handleLiveEvaluation(post({ provider: "gemini", model: "a/../../v1/other", prompt: "Hi", apiKey: KEY }), slashes);
  assert.match(new URL(slashes.fetch.calls[0].url).pathname, /^\/v1beta\/models\/[^/]+:generateContent$/);
});

test("unknown providers are refused before any request is made", async () => {
  for (const provider of ["http://evil.example", "openai/../ollama", "OPENAI", "", null, 7, ["openai"]]) {
    const d = deps();
    const response = await handleLiveEvaluation(post({ ...openAiBody, provider }), d);
    assert.equal(response.status, 400, JSON.stringify(provider));
    assert.equal(d.fetch.calls.length, 0);
  }
});

test("upstream redirects are never followed", async () => {
  const d = deps({
    fetch: recordingFetch(() => {
      throw new TypeError("redirect mode is set to error");
    }),
  });
  const response = await handleLiveEvaluation(post(openAiBody), d);
  assert.equal(response.status, 502);
  assert.equal(d.fetch.calls[0].options.redirect, "error");
  assert.doesNotMatch(await response.text(), /redirect|sk-test/);

  const moved = deps({
    fetch: recordingFetch(() => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest" } })),
  });
  assert.equal((await handleLiveEvaluation(post(openAiBody), moved)).status, 502);
  assert.equal(moved.fetch.calls.length, 1);
});
