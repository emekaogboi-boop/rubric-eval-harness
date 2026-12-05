import { analyzeJudgeTrust } from "./engine.ts";
import type { JudgeTrust } from "./types.ts";

export const MAX_JUDGE_INPUT_CHARS = 1_000_000;
export const MAX_JUDGE_SCORES = 20_000;

export interface JudgeInputSettings {
  min: string;
  max: string;
  /** Blank means the engine default of 5% of the score range. */
  tolerance: string;
}

export type JudgeInputResult =
  | { status: "empty" }
  | { status: "error"; error: string }
  | { status: "ok"; trust: JudgeTrust; scoreCount: number };

function parseNumber(label: string, text: string): number {
  const value = text.trim() === "" ? Number.NaN : Number(text);
  if (!Number.isFinite(value)) throw new Error(`${label} must be a finite number.`);
  return value;
}

function extractScores(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (typeof payload === "object" && payload !== null) {
    const record = payload as Record<string, unknown>;
    const extra = Object.keys(record).filter((key) => key !== "scores");
    if (extra.length > 0) {
      throw new Error(
        `Unknown field "${extra[0]}". Paste an array of scores, or an object with only a "scores" array. Set the score range and tolerance in the fields above.`,
      );
    }
    if (Array.isArray(record.scores)) return record.scores;
  }
  throw new Error('Expected a JSON array of judge scores, or an object with a "scores" array.');
}

/** Parses pasted or uploaded JSON and runs JudgeTrust on it. Never throws. */
export function parseJudgeInput(text: string, settings: JudgeInputSettings): JudgeInputResult {
  if (text.trim() === "") return { status: "empty" };
  if (text.length > MAX_JUDGE_INPUT_CHARS) {
    return { status: "error", error: `Input is over ${MAX_JUDGE_INPUT_CHARS.toLocaleString("en-US")} characters. Split it into smaller trials.` };
  }
  try {
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch (error) {
      throw new Error(`Not valid JSON: ${error instanceof Error ? error.message : "could not parse the input."}`);
    }
    const scores = extractScores(payload);
    if (scores.length > MAX_JUDGE_SCORES) {
      throw new Error(`Found ${scores.length} scores; the limit is ${MAX_JUDGE_SCORES.toLocaleString("en-US")}.`);
    }
    const scoreRange = { min: parseNumber("Minimum score", settings.min), max: parseNumber("Maximum score", settings.max) };
    const tolerance = settings.tolerance.trim() === "" ? undefined : parseNumber("Tolerance", settings.tolerance);
    const trust = analyzeJudgeTrust(scores as Parameters<typeof analyzeJudgeTrust>[0], { scoreRange, tolerance });
    return { status: "ok", trust, scoreCount: scores.length };
  } catch (error) {
    return { status: "error", error: error instanceof Error ? error.message : "The scores could not be analysed." };
  }
}
