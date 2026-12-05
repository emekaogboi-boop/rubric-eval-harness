import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { redactSecrets, redactValues } from "./redact.ts";

export type Provider = "openai" | "anthropic" | "gemini" | "ollama";

interface LiveEvaluationRequest {
  provider: Provider;
  model: string;
  prompt: string;
  context?: string;
  apiKey?: string;
  ollamaBaseUrl?: string;
}

interface UpstreamRequest {
  url: string;
  headers: Record<string, string>;
  payload: Record<string, unknown>;
}

type Env = Record<string, string | undefined>;

export interface RateLimitVerdict {
  allowed: boolean;
  retryAfterSeconds: number;
}

/** Anything that can count requests per key: the in-memory limiter, Upstash, or a custom store. */
export interface RateLimitStore {
  check(key: string, limit: number, windowMs: number, now: number): RateLimitVerdict | Promise<RateLimitVerdict>;
}

export interface LiveEvaluationDeps {
  env?: Env;
  fetch?: typeof fetch;
  now?: () => number;
  limiter?: RateLimitStore;
  /** Used only for the distributed rate limiter's own calls. Defaults to the global fetch. */
  rateLimitFetch?: typeof fetch;
}

const PROVIDERS: readonly Provider[] = ["openai", "anthropic", "gemini", "ollama"];
const MAX_BODY_BYTES = 256 * 1024;
const MAX_UPSTREAM_BYTES = 2 * 1024 * 1024;
const MAX_MODEL_LENGTH = 100;
const MAX_PROMPT_LENGTH = 20_000;
const MAX_CONTEXT_LENGTH = 100_000;
const MAX_API_KEY_LENGTH = 512;
const MAX_ANSWER_LENGTH = 50_000;
const MAX_URL_LENGTH = 2048;
const UPSTREAM_TIMEOUT_MS = 30_000;
const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434";
const DEFAULT_RATE_LIMIT = 30;
const DEFAULT_RATE_WINDOW_SECONDS = 60;
const MAX_TRACKED_CLIENTS = 10_000;
const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;
const UNEXPECTED_RESPONSE = "Provider returned an unexpected response.";

class HttpError extends Error {
  status: number;
  headers: Record<string, string>;

  constructor(message: string, status: number, headers: Record<string, string> = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

/** Sliding-window counter kept in this process's memory. Each server instance counts separately. */
export class RateLimiter implements RateLimitStore {
  private hits = new Map<string, number[]>();

  check(key: string, limit: number, windowMs: number, now: number): RateLimitVerdict {
    const recent = (this.hits.get(key) ?? []).filter((time) => now - time < windowMs);
    if (recent.length >= limit) {
      this.hits.set(key, recent);
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000)) };
    }
    recent.push(now);
    this.hits.delete(key);
    this.hits.set(key, recent);
    if (this.hits.size > MAX_TRACKED_CLIENTS) this.prune(windowMs, now);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  private prune(windowMs: number, now: number) {
    for (const [key, times] of this.hits) {
      if (!times.some((time) => now - time < windowMs)) this.hits.delete(key);
    }
    while (this.hits.size > MAX_TRACKED_CLIENTS) {
      const oldest = this.hits.keys().next().value;
      if (oldest === undefined) break;
      this.hits.delete(oldest);
    }
  }
}

const sharedLimiter = new RateLimiter();

const UPSTASH_TIMEOUT_MS = 2_000;
const MAX_UPSTASH_BYTES = 64 * 1024;

/**
 * Fixed-window counter in Upstash Redis (REST API), shared by every server instance.
 * If Upstash is unreachable or answers with something unexpected, the check falls back to the
 * in-memory limiter, so an outage degrades to per-instance limits instead of disabling them.
 */
export class UpstashRateLimiter implements RateLimitStore {
  private baseUrl: string;
  private token: string;
  private fetchImpl: typeof fetch;
  private fallback: RateLimitStore;

  constructor(baseUrl: string, token: string, fetchImpl: typeof fetch = fetch, fallback: RateLimitStore = new RateLimiter()) {
    this.baseUrl = baseUrl;
    this.token = token;
    this.fetchImpl = fetchImpl;
    this.fallback = fallback;
  }

  async check(key: string, limit: number, windowMs: number, now: number): Promise<RateLimitVerdict> {
    const window = Math.floor(now / windowMs);
    const redisKey = `rubriccheck:rl:${createHash("sha256").update(key).digest("hex")}:${window}`;
    try {
      const count = await this.increment(redisKey, windowMs);
      if (count <= limit) return { allowed: true, retryAfterSeconds: 0 };
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(((window + 1) * windowMs - now) / 1000)) };
    } catch {
      return this.fallback.check(key, limit, windowMs, now);
    }
  }

  private async increment(redisKey: string, windowMs: number): Promise<number> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPSTASH_TIMEOUT_MS);
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/pipeline`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
        // The key is unique per window; the extra second keeps it alive until the window ends.
        body: JSON.stringify([["INCR", redisKey], ["PEXPIRE", redisKey, String(windowMs + 1000)]]),
        cache: "no-store",
        redirect: "error",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("Rate limit store rejected the request.");
      const text = await readLimited(response.body, MAX_UPSTASH_BYTES, () => new HttpError(UNEXPECTED_RESPONSE, 502));
      const reply: unknown = JSON.parse(text);
      const first = Array.isArray(reply) ? reply[0] : undefined;
      const count = isRecord(first) ? first.result : undefined;
      if (typeof count !== "number" || !Number.isInteger(count) || count < 1) {
        throw new Error("Rate limit store returned an unexpected response.");
      }
      return count;
    } finally {
      clearTimeout(timer);
    }
  }
}

function upstashBaseUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    const plain = url.protocol === "https:" && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash;
    return plain ? url.origin : null;
  } catch {
    return null;
  }
}

let upstashCache: { signature: string; fetchImpl: typeof fetch; store: RateLimitStore } | undefined;

/**
 * Uses Upstash (or Vercel KV) when its REST URL and token are set and the URL is a plain https
 * origin. Otherwise requests are counted in this process's memory.
 */
function resolveRateLimiter(env: Env, deps: LiveEvaluationDeps): RateLimitStore {
  if (deps.limiter) return deps.limiter;
  const url = (env.UPSTASH_REDIS_REST_URL ?? env.KV_REST_API_URL ?? "").trim();
  const token = (env.UPSTASH_REDIS_REST_TOKEN ?? env.KV_REST_API_TOKEN ?? "").trim();
  const baseUrl = url && token ? upstashBaseUrl(url) : null;
  if (!baseUrl) return sharedLimiter;
  const fetchImpl = deps.rateLimitFetch ?? fetch;
  const signature = `${baseUrl}\n${token}`;
  if (!upstashCache || upstashCache.signature !== signature || upstashCache.fetchImpl !== fetchImpl) {
    upstashCache = { signature, fetchImpl, store: new UpstashRateLimiter(baseUrl, token, fetchImpl, sharedLimiter) };
  }
  return upstashCache.store;
}

function nonNegativeInteger(raw: string | undefined, fallback: number): number {
  const value = raw?.trim();
  if (!value || !/^\d{1,9}$/.test(value)) return fallback;
  return Number(value);
}

// Request headers are only trusted for the client address when the operator says a proxy sets them.
function clientKey(request: Request, env: Env): string {
  const trustProxy = ["1", "true"].includes((env.RUBRICCHECK_TRUST_PROXY ?? "").trim().toLowerCase());
  if (trustProxy) {
    const forwarded = request.headers.get("x-forwarded-for")?.split(",").pop()?.trim();
    const candidate = forwarded || request.headers.get("x-real-ip")?.trim();
    if (candidate && isIP(candidate)) return candidate.toLowerCase();
  }
  return "shared";
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function requireAuth(request: Request, env: Env, token: string | undefined) {
  if (!token) {
    const optedOut = (env.RUBRICCHECK_ALLOW_UNAUTHENTICATED ?? "").trim() === "1";
    if (env.NODE_ENV === "production" && !optedOut) {
      throw new HttpError("The server requires authentication but has no access token configured.", 503);
    }
    return;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "");
  const provided = match?.[1] ?? "";
  if (!timingSafeEqual(digest(provided), digest(token))) {
    throw new HttpError("A valid access token is required.", 401, { "WWW-Authenticate": "Bearer" });
  }
}

function parseOllamaUrl(raw: string, label: string, status: number): URL {
  if (raw.length > MAX_URL_LENGTH || /[?#\s]/.test(raw)) {
    throw new HttpError(`${label} must be a plain http(s) address without spaces, query, or fragment.`, status);
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(`${label} is not a valid URL or has an invalid port.`, status);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new HttpError(`${label} must use http or https.`, status);
  }
  if (url.username || url.password) {
    throw new HttpError(`${label} must not contain credentials.`, status);
  }
  if (url.port === "0") {
    throw new HttpError(`${label} has an invalid port.`, status);
  }
  if (url.pathname !== "/") {
    throw new HttpError(`${label} must not include a path.`, status);
  }
  return url;
}

/**
 * Ollama requests may only reach the single server the operator configured with OLLAMA_BASE_URL
 * (default http://127.0.0.1:11434). A request-supplied URL must match it exactly, so callers
 * cannot point the server at other ports, hosts, or internal services.
 */
export function resolveOllamaChatUrl(requested: string | undefined, env: Env = {}): string {
  const configured = parseOllamaUrl(
    env.OLLAMA_BASE_URL?.trim() || DEFAULT_OLLAMA_BASE_URL,
    "The server's Ollama URL",
    500,
  );
  const wanted = requested?.trim();
  if (wanted) {
    const url = parseOllamaUrl(wanted, "Ollama base URL", 400);
    if (url.origin !== configured.origin) {
      throw new HttpError("Ollama base URL does not match the server's configured Ollama URL.", 400);
    }
  }
  return `${configured.origin}/api/chat`;
}

function isOptionalString(value: unknown, maxLength: number): value is string | undefined {
  return value === undefined || (typeof value === "string" && value.length <= maxLength);
}

function parseRequest(value: unknown): LiveEvaluationRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError("Request body must be a JSON object.", 400);
  }
  const body = value as Record<string, unknown>;
  if (typeof body.provider !== "string" || !PROVIDERS.includes(body.provider as Provider)) {
    throw new HttpError("Provider must be one of openai, anthropic, gemini, or ollama.", 400);
  }
  const provider = body.provider as Provider;
  if (
    typeof body.model !== "string" ||
    body.model.length > MAX_MODEL_LENGTH ||
    !MODEL_PATTERN.test(body.model.trim())
  ) {
    throw new HttpError("Model must be a short identifier of letters, digits, and . _ : / - characters.", 400);
  }
  if (typeof body.prompt !== "string" || !body.prompt.trim()) {
    throw new HttpError("Prompt is required.", 400);
  }
  if (body.prompt.length > MAX_PROMPT_LENGTH) {
    throw new HttpError(`Prompt must be at most ${MAX_PROMPT_LENGTH} characters.`, 413);
  }
  if (!isOptionalString(body.context, MAX_CONTEXT_LENGTH)) {
    throw new HttpError(`Context must be a string of at most ${MAX_CONTEXT_LENGTH} characters.`, 400);
  }
  if (!isOptionalString(body.apiKey, MAX_API_KEY_LENGTH)) {
    throw new HttpError("API key must be a string of reasonable length.", 400);
  }
  if (!isOptionalString(body.ollamaBaseUrl, MAX_URL_LENGTH)) {
    throw new HttpError("Ollama base URL must be a string.", 400);
  }
  const apiKey = body.apiKey?.trim();
  if (provider !== "ollama") {
    if (!apiKey) throw new HttpError("A session-only API key is required for this provider.", 400);
    if (/[\r\n\0]/.test(apiKey)) throw new HttpError("API key contains invalid characters.", 400);
  }
  return {
    provider,
    model: body.model.trim(),
    prompt: body.prompt,
    context: body.context,
    apiKey,
    ollamaBaseUrl: body.ollamaBaseUrl,
  };
}

async function readJsonBody(request: Request): Promise<unknown> {
  const type = request.headers.get("content-type") ?? "";
  if (!/^application\/json\b/i.test(type)) {
    throw new HttpError("Content-Type must be application/json.", 415);
  }
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    throw new HttpError("Request body is too large.", 413);
  }
  const text = await readLimited(request.body, MAX_BODY_BYTES, () => new HttpError("Request body is too large.", 413));
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError("Request body must be valid JSON.", 400);
  }
}

async function readLimited(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  tooLarge: () => HttpError,
): Promise<string> {
  const reader = body?.getReader();
  if (!reader) throw new HttpError("Request body must be valid JSON.", 400);
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf-8");
}

function buildUpstream(input: LiveEvaluationRequest, env: Env): UpstreamRequest {
  const prompt = input.context ? `${input.prompt}\n\nReference material:\n${input.context}` : input.prompt;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const messages = [{ role: "user", content: prompt }];
  switch (input.provider) {
    case "openai":
      headers.Authorization = `Bearer ${input.apiKey}`;
      return {
        url: "https://api.openai.com/v1/chat/completions",
        headers,
        payload: { model: input.model, messages },
      };
    case "anthropic":
      headers["x-api-key"] = input.apiKey ?? "";
      headers["anthropic-version"] = "2023-06-01";
      return {
        url: "https://api.anthropic.com/v1/messages",
        headers,
        payload: { model: input.model, max_tokens: 2048, messages },
      };
    case "gemini":
      headers["x-goog-api-key"] = input.apiKey ?? "";
      return {
        url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(input.model)}:generateContent`,
        headers,
        payload: { contents: [{ parts: [{ text: prompt }] }] },
      };
    case "ollama":
      return {
        url: resolveOllamaChatUrl(input.ollamaBaseUrl, env),
        headers,
        payload: { model: input.model, messages, stream: false },
      };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function firstRecord(value: unknown): Record<string, unknown> {
  if (!Array.isArray(value) || value.length === 0 || !isRecord(value[0])) throw new HttpError(UNEXPECTED_RESPONSE, 502);
  return value[0];
}

function textParts(value: unknown, isText: (part: Record<string, unknown>) => boolean): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new HttpError(UNEXPECTED_RESPONSE, 502);
  const texts: string[] = [];
  for (const part of value) {
    if (!isRecord(part)) throw new HttpError(UNEXPECTED_RESPONSE, 502);
    if (!isText(part)) continue;
    if (typeof part.text !== "string") throw new HttpError(UNEXPECTED_RESPONSE, 502);
    texts.push(part.text);
  }
  return texts;
}

/** Accepts only the documented success shape of each provider and rejects anything else. */
export function extractAnswer(provider: Provider, result: unknown): string {
  if (!isRecord(result)) throw new HttpError(UNEXPECTED_RESPONSE, 502);
  let answer: string;
  if (provider === "openai") {
    const message = firstRecord(result.choices).message;
    if (!isRecord(message) || typeof message.content !== "string") throw new HttpError(UNEXPECTED_RESPONSE, 502);
    answer = message.content;
  } else if (provider === "anthropic") {
    answer = textParts(result.content, (part) => part.type === "text").join("\n");
  } else if (provider === "gemini") {
    const content = firstRecord(result.candidates).content;
    if (!isRecord(content)) throw new HttpError(UNEXPECTED_RESPONSE, 502);
    answer = textParts(content.parts, (part) => "text" in part).join("\n");
  } else {
    const message = result.message;
    if (!isRecord(message) || typeof message.content !== "string") throw new HttpError(UNEXPECTED_RESPONSE, 502);
    answer = message.content;
  }
  if (!answer.trim()) throw new HttpError("Provider returned no text response.", 502);
  return answer;
}

async function callProvider(
  upstream: UpstreamRequest,
  input: LiveEvaluationRequest,
  fetchImpl: typeof fetch,
): Promise<{ answer: string; truncated: boolean }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const response = await fetchImpl(upstream.url, {
      method: "POST",
      headers: upstream.headers,
      body: JSON.stringify(upstream.payload),
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
    });
    if (!response.ok) throw new HttpError(`Provider request failed with status ${response.status}.`, 502);
    if (!/\bjson\b/i.test(response.headers.get("content-type") ?? "")) throw new HttpError(UNEXPECTED_RESPONSE, 502);
    const text = await readLimited(response.body, MAX_UPSTREAM_BYTES, () => new HttpError(UNEXPECTED_RESPONSE, 502));
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new HttpError(UNEXPECTED_RESPONSE, 502);
    }
    const answer = extractAnswer(input.provider, parsed);
    return { answer: answer.slice(0, MAX_ANSWER_LENGTH), truncated: answer.length > MAX_ANSWER_LENGTH };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error instanceof Error && error.name === "AbortError") throw new HttpError("Provider request timed out.", 504);
    throw new HttpError("Provider request could not be completed.", 502);
  } finally {
    clearTimeout(timer);
  }
}

function errorResponse(message: string, status: number, secrets: Array<string | undefined>, headers = {}): Response {
  return Response.json(
    { error: redactSecrets(message, secrets) },
    { status, headers: { "Cache-Control": "no-store", ...headers } },
  );
}

export async function handleLiveEvaluation(request: Request, deps: LiveEvaluationDeps = {}): Promise<Response> {
  const env = deps.env ?? process.env;
  const token = env.RUBRICCHECK_API_TOKEN?.trim() || undefined;
  const secrets: Array<string | undefined> = [token];
  try {
    const limit = nonNegativeInteger(env.RUBRICCHECK_RATE_LIMIT, DEFAULT_RATE_LIMIT);
    if (limit > 0) {
      const windowSeconds = nonNegativeInteger(env.RUBRICCHECK_RATE_WINDOW_SECONDS, DEFAULT_RATE_WINDOW_SECONDS) || DEFAULT_RATE_WINDOW_SECONDS;
      const windowMs = windowSeconds * 1000;
      const verdict = await resolveRateLimiter(env, deps).check(
        clientKey(request, env),
        limit,
        windowMs,
        (deps.now ?? Date.now)(),
      );
      if (!verdict.allowed) {
        throw new HttpError("Too many requests. Try again shortly.", 429, {
          "Retry-After": String(verdict.retryAfterSeconds),
        });
      }
    }
    requireAuth(request, env, token);

    const input = parseRequest(await readJsonBody(request));
    secrets.push(input.apiKey);
    const upstream = buildUpstream(input, env);
    const { answer, truncated } = await callProvider(upstream, input, deps.fetch ?? fetch);
    return Response.json(
      {
        answer: redactValues(answer, secrets),
        provider: input.provider,
        model: input.model,
        truncated,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof HttpError) return errorResponse(error.message, error.status, secrets, error.headers);
    return errorResponse("Request could not be processed.", 400, secrets);
  }
}
