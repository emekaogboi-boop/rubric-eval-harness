import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve, dirname } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const live = await import(pathToFileURL(resolve(root, "lib", "live-evaluation.ts")).href);
const { handleLiveEvaluation, resolveOllamaChatUrl, extractAnswer, RateLimiter } = live;

const KEY = "sk-test-secret-key-1234567890";

function jsonResponse(body, init = {}) {
  return Response.json(body, init);
}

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

const openAiBody = { provider: "openai", model: "gpt-4o-mini", prompt: "Hi", apiKey: KEY };
const openAiReply = () => jsonResponse({ choices: [{ message: { content: "Hello there" } }] });

function deps(extra = {}) {
  return { env: {}, limiter: new RateLimiter(), fetch: recordingFetch(openAiReply), ...extra };
}

test("forwards a valid OpenAI request and returns the answer", async () => {
  const d = deps();
  const response = await handleLiveEvaluation(post(openAiBody), d);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.answer, "Hello there");
  assert.equal(result.truncated, false);
  assert.equal(d.fetch.calls[0].url, "https://api.openai.com/v1/chat/completions");
});

test("ollama defaults to the configured local server", async () => {
  const d = deps({ fetch: recordingFetch(jsonResponse({ message: { role: "assistant", content: "ok" } })) });
  const response = await handleLiveEvaluation(post({ provider: "ollama", model: "llama3.2", prompt: "Hi" }), d);
  assert.equal(response.status, 200);
  assert.equal(d.fetch.calls[0].url, "http://127.0.0.1:11434/api/chat");
});

test("ollama accepts only the exact configured URL", () => {
  const env = { OLLAMA_BASE_URL: "http://ollama.internal:11434" };
  assert.equal(resolveOllamaChatUrl(undefined, env), "http://ollama.internal:11434/api/chat");
  assert.equal(resolveOllamaChatUrl("http://ollama.internal:11434/", env), "http://ollama.internal:11434/api/chat");
  assert.equal(resolveOllamaChatUrl("HTTP://OLLAMA.INTERNAL:11434", env), "http://ollama.internal:11434/api/chat");
});

const ssrfPayloads = [
  "http://127.0.0.1:8080",
  "http://127.0.0.1:22",
  "http://localhost:11434",
  "http://[::1]:11434",
  "http://169.254.169.254",
  "http://169.254.169.254/latest/meta-data",
  "http://metadata.google.internal",
  "http://10.0.0.5:11434",
  "http://0.0.0.0:11434",
  "http://127.0.0.1.nip.io:11434",
  "http://localhost.:11434",
  "https://127.0.0.1:11434",
  "http://127.0.0.1:11434@evil.example",
  "http://user:pass@127.0.0.1:11434",
  "http://evil.example\\@127.0.0.1:11434",
  "http://127.0.0.1:11434/../admin",
  "http://127.0.0.1:11434/api/delete",
  "http://127.0.0.1:11434?host=evil.example",
  "http://127.0.0.1:11434#@evil.example",
  "http://127.0.0.1:11434 evil.example",
  "file:///etc/passwd",
  "gopher://127.0.0.1:11434",
  "ftp://127.0.0.1:11434",
  "javascript:alert(1)",
];

test("rejects SSRF payloads aimed at Ollama without making a request", async () => {
  for (const ollamaBaseUrl of ssrfPayloads) {
    const d = deps();
    const response = await handleLiveEvaluation(
      post({ provider: "ollama", model: "llama3.2", prompt: "Hi", ollamaBaseUrl }),
      d,
    );
    assert.equal(response.status, 400, ollamaBaseUrl);
    assert.equal(d.fetch.calls.length, 0, ollamaBaseUrl);
  }
});

test("rejects invalid or unexpected ports", async () => {
  const invalidPorts = [
    "http://127.0.0.1:0",
    "http://127.0.0.1:65536",
    "http://127.0.0.1:99999",
    "http://127.0.0.1:-1",
    "http://127.0.0.1:abc",
    "http://127.0.0.1:11434:11434",
    "http://127.0.0.1:11435",
    "http://127.0.0.1:80",
    "http://127.0.0.1",
  ];
  for (const ollamaBaseUrl of invalidPorts) {
    const d = deps();
    const response = await handleLiveEvaluation(
      post({ provider: "ollama", model: "llama3.2", prompt: "Hi", ollamaBaseUrl }),
      d,
    );
    assert.equal(response.status, 400, ollamaBaseUrl);
    assert.equal(d.fetch.calls.length, 0, ollamaBaseUrl);
  }
});

test("a misconfigured server Ollama URL fails closed", async () => {
  for (const OLLAMA_BASE_URL of ["http://127.0.0.1:99999", "http://127.0.0.1:0", "ftp://localhost", "http://localhost/api"]) {
    const d = deps({ env: { OLLAMA_BASE_URL } });
    const response = await handleLiveEvaluation(post({ provider: "ollama", model: "llama3.2", prompt: "Hi" }), d);
    assert.equal(response.status, 500, OLLAMA_BASE_URL);
    assert.equal(d.fetch.calls.length, 0);
  }
});

test("OLLAMA_ALLOWED_HOSTS no longer widens access", async () => {
  const d = deps({ env: { OLLAMA_ALLOWED_HOSTS: "evil.example" } });
  const response = await handleLiveEvaluation(
    post({ provider: "ollama", model: "llama3.2", prompt: "Hi", ollamaBaseUrl: "http://evil.example:11434" }),
    d,
  );
  assert.equal(response.status, 400);
  assert.equal(d.fetch.calls.length, 0);
});

test("rejects oversized bodies by declared length and by streamed size", async () => {
  const declared = post(openAiBody, { "content-length": String(300 * 1024) });
  const d = deps();
  assert.equal((await handleLiveEvaluation(declared, d)).status, 413);

  const filler = "x".repeat(300 * 1024);
  const streamed = post(JSON.stringify({ ...openAiBody, context: filler }));
  streamed.headers.delete("content-length");
  assert.equal((await handleLiveEvaluation(streamed, d)).status, 413);
  assert.equal(d.fetch.calls.length, 0);
});

test("rejects oversized fields, bad JSON, and wrong content type", async () => {
  const d = deps();
  assert.equal((await handleLiveEvaluation(post({ ...openAiBody, prompt: "x".repeat(20_001) }), d)).status, 413);
  assert.equal((await handleLiveEvaluation(post({ ...openAiBody, context: "x".repeat(100_001) }), d)).status, 400);
  assert.equal((await handleLiveEvaluation(post("{not json"), d)).status, 400);
  assert.equal((await handleLiveEvaluation(post("[]"), d)).status, 400);
  assert.equal((await handleLiveEvaluation(post(openAiBody, { "content-type": "text/plain" }), d)).status, 415);
  assert.equal(d.fetch.calls.length, 0);
});

test("rate limits per client and resets after the window", async () => {
  let now = 1_000_000;
  const d = deps({ env: { RUBRICCHECK_RATE_LIMIT: "2", RUBRICCHECK_RATE_WINDOW_SECONDS: "60" }, now: () => now });
  assert.equal((await handleLiveEvaluation(post(openAiBody), d)).status, 200);
  assert.equal((await handleLiveEvaluation(post(openAiBody), d)).status, 200);
  const blocked = await handleLiveEvaluation(post(openAiBody), d);
  assert.equal(blocked.status, 429);
  assert.equal(Number(blocked.headers.get("retry-after")) > 0, true);
  assert.equal(d.fetch.calls.length, 2);

  now += 61_000;
  assert.equal((await handleLiveEvaluation(post(openAiBody), d)).status, 200);
});

test("rate limit keys come from forwarded addresses only when the proxy is trusted", async () => {
  const env = { RUBRICCHECK_RATE_LIMIT: "1", RUBRICCHECK_TRUST_PROXY: "1" };
  const d = deps({ env });
  const from = (ip) => post(openAiBody, { "x-forwarded-for": `203.0.113.99, ${ip}` });
  assert.equal((await handleLiveEvaluation(from("198.51.100.1"), d)).status, 200);
  assert.equal((await handleLiveEvaluation(from("198.51.100.2"), d)).status, 200);
  assert.equal((await handleLiveEvaluation(from("198.51.100.1"), d)).status, 429);

  const untrusted = deps({ env: { RUBRICCHECK_RATE_LIMIT: "1" } });
  assert.equal((await handleLiveEvaluation(from("198.51.100.1"), untrusted)).status, 200);
  assert.equal((await handleLiveEvaluation(from("198.51.100.2"), untrusted)).status, 429);
});

test("rate limit of 0 disables limiting", async () => {
  const d = deps({ env: { RUBRICCHECK_RATE_LIMIT: "0" } });
  for (let i = 0; i < 5; i += 1) assert.equal((await handleLiveEvaluation(post(openAiBody), d)).status, 200);
});

test("bearer token is enforced when RUBRICCHECK_API_TOKEN is set", async () => {
  const token = "a-long-random-access-token-value";
  const env = { RUBRICCHECK_API_TOKEN: token };
  const d = deps({ env });
  const missing = await handleLiveEvaluation(post(openAiBody), d);
  assert.equal(missing.status, 401);
  assert.equal(missing.headers.get("www-authenticate"), "Bearer");
  assert.equal((await handleLiveEvaluation(post(openAiBody, { authorization: "Bearer wrong-token" }), d)).status, 401);
  assert.equal((await handleLiveEvaluation(post(openAiBody, { authorization: `Basic ${token}` }), d)).status, 401);
  assert.equal(d.fetch.calls.length, 0);
  assert.equal((await handleLiveEvaluation(post(openAiBody, { authorization: `Bearer ${token}` }), d)).status, 200);
});

test("no token configured means no authentication is required", async () => {
  assert.equal((await handleLiveEvaluation(post(openAiBody), deps())).status, 200);
});

test("failed authentication attempts count against the rate limit", async () => {
  const d = deps({ env: { RUBRICCHECK_API_TOKEN: "a-long-random-access-token-value", RUBRICCHECK_RATE_LIMIT: "2" } });
  assert.equal((await handleLiveEvaluation(post(openAiBody), d)).status, 401);
  assert.equal((await handleLiveEvaluation(post(openAiBody), d)).status, 401);
  assert.equal((await handleLiveEvaluation(post(openAiBody), d)).status, 429);
});

const malformedReplies = {
  openai: [
    {},
    { choices: [] },
    { choices: "x" },
    { choices: [null] },
    { choices: [{ message: null }] },
    { choices: [{ message: { content: null } }] },
    { choices: [{ message: { content: 42 } }] },
    { choices: [{ message: { content: "   " } }] },
  ],
  anthropic: [
    {},
    { content: [] },
    { content: "text" },
    { content: [null] },
    { content: [{ type: "text", text: 5 }] },
    { content: [{ type: "tool_use" }] },
  ],
  gemini: [
    {},
    { candidates: [] },
    { candidates: [{}] },
    { candidates: [{ content: { parts: [] } }] },
    { candidates: [{ content: { parts: [{ text: 7 }] } }] },
    { candidates: [{ content: { parts: "no" } }] },
  ],
  ollama: [{}, { message: null }, { message: { content: 5 } }, { message: { content: "" } }, { error: "boom" }],
};

test("rejects malformed provider responses for every provider", () => {
  for (const [provider, replies] of Object.entries(malformedReplies)) {
    for (const reply of replies) {
      assert.throws(() => extractAnswer(provider, reply), (error) => error.status === 502, `${provider} ${JSON.stringify(reply)}`);
    }
  }
  for (const reply of [null, [], "text", 7]) {
    assert.throws(() => extractAnswer("openai", reply), (error) => error.status === 502);
  }
});

test("extracts text from each provider's documented shape", () => {
  assert.equal(extractAnswer("openai", { choices: [{ message: { content: "a" } }] }), "a");
  assert.equal(
    extractAnswer("anthropic", { content: [{ type: "text", text: "a" }, { type: "thinking" }, { type: "text", text: "b" }] }),
    "a\nb",
  );
  assert.equal(extractAnswer("gemini", { candidates: [{ content: { parts: [{ text: "a" }, { text: "b" }] } }] }), "a\nb");
  assert.equal(extractAnswer("ollama", { message: { role: "assistant", content: "a" } }), "a");
});

test("upstream failures return generic errors without leaking keys or upstream bodies", async () => {
  const leaky = new Response(`invalid key ${KEY} Bearer abcdefghijklmnop`, { status: 401, headers: { "content-type": "text/plain" } });
  const response = await handleLiveEvaluation(post(openAiBody), deps({ fetch: recordingFetch(leaky) }));
  assert.equal(response.status, 502);
  const text = await response.text();
  assert.doesNotMatch(text, /sk-test|Bearer abcdefgh|invalid key/);

  const thrown = await handleLiveEvaluation(
    post(openAiBody),
    deps({ fetch: async () => { throw new Error(`connect failed with ${KEY}`); } }),
  );
  assert.equal(thrown.status, 502);
  assert.doesNotMatch(await thrown.text(), /sk-test/);
});

test("rejects non-JSON, oversized, and invalid upstream bodies", async () => {
  const cases = [
    new Response("<html>nope</html>", { status: 200, headers: { "content-type": "text/html" } }),
    new Response("{broken", { status: 200, headers: { "content-type": "application/json" } }),
    new Response(`{"choices":[],"pad":"${"x".repeat(2 * 1024 * 1024)}"}`, { status: 200, headers: { "content-type": "application/json" } }),
  ];
  for (const reply of cases) {
    const response = await handleLiveEvaluation(post(openAiBody), deps({ fetch: recordingFetch(reply) }));
    assert.equal(response.status, 502);
  }
});

test("scrubs the caller's key and token from a model answer", async () => {
  const token = "a-long-random-access-token-value";
  const echoing = jsonResponse({ choices: [{ message: { content: `Your key is ${KEY} and token ${token}` } }] });
  const response = await handleLiveEvaluation(
    post(openAiBody, { authorization: `Bearer ${token}` }),
    deps({ env: { RUBRICCHECK_API_TOKEN: token }, fetch: recordingFetch(echoing) }),
  );
  const { answer } = await response.json();
  assert.doesNotMatch(answer, /sk-test|a-long-random/);
});

test("truncates oversized answers and says so", async () => {
  const big = jsonResponse({ choices: [{ message: { content: "a".repeat(60_000) } }] });
  const response = await handleLiveEvaluation(post(openAiBody), deps({ fetch: recordingFetch(big) }));
  const result = await response.json();
  assert.equal(result.answer.length, 50_000);
  assert.equal(result.truncated, true);
});

test("sends the key only in the provider's header and never in the URL or payload", async () => {
  const d = deps();
  await handleLiveEvaluation(post(openAiBody), d);
  const { url, options } = d.fetch.calls[0];
  assert.equal(options.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(url.includes(KEY), false);
  assert.equal(options.body.includes(KEY), false);
  assert.equal(options.redirect, "error");
});
