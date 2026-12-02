type Provider = "openai" | "anthropic" | "gemini" | "ollama";

interface LiveEvaluationRequest {
  provider: Provider;
  model: string;
  prompt: string;
  context?: string;
  apiKey?: string;
}

function isRequest(value: unknown): value is LiveEvaluationRequest {
  if (!value || typeof value !== "object") return false;
  const body = value as Record<string, unknown>;
  return (
    ["openai", "anthropic", "gemini", "ollama"].includes(String(body.provider)) &&
    typeof body.model === "string" &&
    body.model.trim().length > 0 &&
    typeof body.prompt === "string" &&
    body.prompt.trim().length > 0 &&
    (body.context === undefined || typeof body.context === "string") &&
    (body.apiKey === undefined || typeof body.apiKey === "string")
  );
}

function message(body: LiveEvaluationRequest): string {
  return body.context ? `${body.prompt}\n\nReference material:\n${body.context}` : body.prompt;
}

export async function POST(request: Request): Promise<Response> {
  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  if (!isRequest(input)) {
    return Response.json({ error: "Provider, model, and prompt are required." }, { status: 400 });
  }
  if (input.provider !== "ollama" && !input.apiKey?.trim()) {
    return Response.json({ error: "A session-only API key is required for this provider." }, { status: 400 });
  }

  const prompt = message(input);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  let url: string;
  let payload: Record<string, unknown>;

  switch (input.provider) {
    case "openai":
      url = "https://api.openai.com/v1/chat/completions";
      headers.Authorization = `Bearer ${input.apiKey}`;
      payload = { model: input.model, messages: [{ role: "user", content: prompt }] };
      break;
    case "anthropic":
      url = "https://api.anthropic.com/v1/messages";
      headers["x-api-key"] = input.apiKey ?? "";
      headers["anthropic-version"] = "2023-06-01";
      payload = { model: input.model, max_tokens: 2048, messages: [{ role: "user", content: prompt }] };
      break;
    case "gemini":
      url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(input.model)}:generateContent`;
      headers["x-goog-api-key"] = input.apiKey ?? "";
      payload = { contents: [{ parts: [{ text: prompt }] }] };
      break;
    case "ollama":
      url = "http://127.0.0.1:11434/api/chat";
      payload = { model: input.model, messages: [{ role: "user", content: prompt }], stream: false };
      break;
  }

  try {
    const upstream = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      cache: "no-store",
      signal: AbortSignal.timeout(60_000),
    });
    if (!upstream.ok) {
      return Response.json(
        { error: `Provider request failed with status ${upstream.status}.` },
        { status: 502 },
      );
    }
    const result: unknown = await upstream.json();
    const record = result as Record<string, unknown>;
    let answer: string | undefined;
    if (input.provider === "openai") {
      const choices = record.choices as Array<{ message?: { content?: unknown } }> | undefined;
      const content = choices?.[0]?.message?.content;
      if (typeof content === "string") answer = content;
    } else if (input.provider === "anthropic") {
      const content = record.content as Array<{ type?: string; text?: unknown }> | undefined;
      answer = content?.filter((part) => part.type === "text").map((part) => part.text).filter((text): text is string => typeof text === "string").join("\n");
    } else if (input.provider === "gemini") {
      const candidates = record.candidates as Array<{ content?: { parts?: Array<{ text?: unknown }> } }> | undefined;
      answer = candidates?.[0]?.content?.parts?.map((part) => part.text).filter((text): text is string => typeof text === "string").join("\n");
    } else {
      const response = record.message as { content?: unknown } | undefined;
      if (typeof response?.content === "string") answer = response.content;
    }

    if (!answer) return Response.json({ error: "Provider returned no text response." }, { status: 502 });
    return Response.json({ answer, provider: input.provider, model: input.model });
  } catch {
    return Response.json({ error: "Provider request could not be completed." }, { status: 502 });
  }
}
