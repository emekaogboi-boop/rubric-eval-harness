type Provider = "openai" | "anthropic" | "gemini" | "ollama";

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

const PROVIDERS: readonly Provider[] = ["openai", "anthropic", "gemini", "ollama"];
const MAX_BODY_BYTES = 256 * 1024;
const MAX_MODEL_LENGTH = 100;
const MAX_PROMPT_LENGTH = 20_000;
const MAX_CONTEXT_LENGTH = 100_000;
const MAX_API_KEY_LENGTH = 512;
const MAX_ANSWER_LENGTH = 50_000;
const UPSTREAM_TIMEOUT_MS = 30_000;
const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434";
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;

class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

function fail(message: string, status: number): Response {
  return Response.json({ error: message }, { status });
}

// Non-loopback Ollama hosts must be listed explicitly in OLLAMA_ALLOWED_HOSTS (comma-separated host names).
function allowedOllamaHosts(): Set<string> {
  const extra = (process.env.OLLAMA_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  return new Set([...LOOPBACK_HOSTS, ...extra]);
}

function resolveOllamaChatUrl(requested: string | undefined): string {
  const raw = requested?.trim() || process.env.OLLAMA_BASE_URL?.trim() || DEFAULT_OLLAMA_BASE_URL;
  let base: URL;
  try {
    base = new URL(raw);
  } catch {
    throw new HttpError("Ollama base URL is not a valid URL.", 400);
  }
  if (base.protocol !== "http:" && base.protocol !== "https:") {
    throw new HttpError("Ollama base URL must use http or https.", 400);
  }
  if (base.username || base.password) {
    throw new HttpError("Ollama base URL must not contain credentials.", 400);
  }
  if (!allowedOllamaHosts().has(base.hostname.toLowerCase())) {
    throw new HttpError("Ollama host is not allowed. Only localhost is permitted unless the server allows it.", 400);
  }
  return new URL("/api/chat", base.origin).toString();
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
  if (!isOptionalString(body.ollamaBaseUrl, 2048)) {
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
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    throw new HttpError("Request body is too large.", 413);
  }
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError("Request body must be valid JSON.", 400);

  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new HttpError("Request body is too large.", 413);
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf-8"));
  } catch {
    throw new HttpError("Request body must be valid JSON.", 400);
  }
}

function buildUpstream(input: LiveEvaluationRequest): UpstreamRequest {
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
        url: resolveOllamaChatUrl(input.ollamaBaseUrl),
        headers,
        payload: { model: input.model, messages, stream: false },
      };
  }
}

function extractAnswer(provider: Provider, record: Record<string, unknown>): string | undefined {
  if (provider === "openai") {
    const choices = record.choices as Array<{ message?: { content?: unknown } }> | undefined;
    const content = choices?.[0]?.message?.content;
    return typeof content === "string" ? content : undefined;
  }
  if (provider === "anthropic") {
    const content = record.content as Array<{ type?: string; text?: unknown }> | undefined;
    return content
      ?.filter((part) => part.type === "text")
      .map((part) => part.text)
      .filter((text): text is string => typeof text === "string")
      .join("\n");
  }
  if (provider === "gemini") {
    const candidates = record.candidates as Array<{ content?: { parts?: Array<{ text?: unknown }> } }> | undefined;
    return candidates?.[0]?.content?.parts
      ?.map((part) => part.text)
      .filter((text): text is string => typeof text === "string")
      .join("\n");
  }
  const response = record.message as { content?: unknown } | undefined;
  return typeof response?.content === "string" ? response.content : undefined;
}

export async function POST(request: Request): Promise<Response> {
  let input: LiveEvaluationRequest;
  let upstreamRequest: UpstreamRequest;
  try {
    input = parseRequest(await readJsonBody(request));
    upstreamRequest = buildUpstream(input);
  } catch (error) {
    if (error instanceof HttpError) return fail(error.message, error.status);
    return fail("Request could not be processed.", 400);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const upstream = await fetch(upstreamRequest.url, {
      method: "POST",
      headers: upstreamRequest.headers,
      body: JSON.stringify(upstreamRequest.payload),
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
    });
    if (!upstream.ok) {
      return fail(`Provider request failed with status ${upstream.status}.`, 502);
    }
    const result: unknown = await upstream.json();
    if (!result || typeof result !== "object") return fail("Provider returned an unexpected response.", 502);

    const answer = extractAnswer(input.provider, result as Record<string, unknown>);
    if (!answer) return fail("Provider returned no text response.", 502);
    return Response.json({
      answer: answer.slice(0, MAX_ANSWER_LENGTH),
      provider: input.provider,
      model: input.model,
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return fail("Provider request timed out.", 504);
    }
    return fail("Provider request could not be completed.", 502);
  } finally {
    clearTimeout(timer);
  }
}
