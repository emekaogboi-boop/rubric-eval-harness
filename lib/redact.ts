const REDACTED = "[redacted]";

// Shapes of credentials that commonly leak through pasted prompts or upstream error text.
const SECRET_PATTERNS: RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/g,
  /\bAIza[A-Za-z0-9_-]{30,}/g,
  /\b(?:x-api-key|x-goog-api-key|api[_-]?key|authorization)\s*[:=]\s*["']?[^\s"',;]{8,}/gi,
];

/** Replaces each exact secret value (API key, access token) found in the text. */
export function redactValues(text: string, secrets: Array<string | undefined> = []): string {
  let result = text;
  for (const secret of secrets) {
    const value = secret?.trim();
    if (value && value.length >= 4) result = result.split(value).join(REDACTED);
  }
  return result;
}

/** Removes exact secret values and well-known credential shapes from text. */
export function redactSecrets(text: string, secrets: Array<string | undefined> = []): string {
  let result = redactValues(text, secrets);
  for (const pattern of SECRET_PATTERNS) result = result.replace(pattern, REDACTED);
  return result;
}

/** Applies redactSecrets to every string inside a JSON-like value without changing its shape. */
export function redactDeep<T>(value: T, secrets: Array<string | undefined> = []): T {
  if (typeof value === "string") return redactSecrets(value, secrets) as T;
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, secrets)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactDeep(item, secrets)]),
    ) as T;
  }
  return value;
}
