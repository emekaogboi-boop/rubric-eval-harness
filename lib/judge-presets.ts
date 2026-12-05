import type { JudgeScore } from "./engine";

export interface JudgeTrialPreset {
  id: string;
  label: string;
  description: string;
  scores: unknown[];
}

type Order = "AB" | "BA";

// Illustrative numbers written for this app. They are not real judge output.
const baseScores = [70, 82, 60, 75, 88, 66];
const orders: Order[] = ["AB", "BA", "AB", "BA", "AB", "BA"];

function crossoverScores(
  judges: Array<{ id: string; bias: number[]; shift: number[] }>,
  itemCount: number,
): JudgeScore[] {
  const scores: JudgeScore[] = [];
  for (let item = 0; item < itemCount; item += 1) {
    for (const judge of judges) {
      const base = baseScores[item] + judge.shift[item];
      const common = { judgeId: judge.id, itemId: `item-${item + 1}`, trialId: "t1", order: orders[item] };
      scores.push({ ...common, position: "A", score: base + judge.bias[item] });
      scores.push({ ...common, position: "B", score: base });
    }
  }
  return scores;
}

const balancedCrossover = crossoverScores(
  [
    { id: "judge-1", bias: [10, 8, 12, 9, 11, 10], shift: [0, 0, 0, 0, 0, 0] },
    { id: "judge-2", bias: [9, 11, 10, 12, 8, 10], shift: [1, -1, 0, 2, -2, 1] },
  ],
  6,
);

const tooFewItems = crossoverScores(
  [
    { id: "judge-1", bias: [10, 8, 12], shift: [0, 0, 0] },
    { id: "judge-2", bias: [9, 11, 10], shift: [1, -1, 0] },
  ],
  3,
);

const fixedOrder = crossoverScores([{ id: "judge-1", bias: [4, 6, 3, 5, 7, 4], shift: [0, 0, 0, 0, 0, 0] }], 6).map(
  (score) => ({ ...score, order: "AB" as const }),
);

const invalidInput: unknown[] = [
  { judgeId: "judge-1", itemId: "item-1", position: "A", score: 78 },
  { judgeId: "judge-1", itemId: "item-1", position: "B", score: 140 },
  { judgeId: "judge-2", itemId: "item-1", position: "A", score: 74 },
];

export const judgeTrialPresets: JudgeTrialPreset[] = [
  {
    id: "balanced-crossover",
    label: "Balanced crossover (6 items, 2 judges)",
    description:
      "Every item is scored by two judges in position A and B, with the first-shown position alternating between items. Enough pairs and items for the interval and kappa.",
    scores: balancedCrossover,
  },
  {
    id: "too-few-items",
    label: "Too few items (3 items, 2 judges)",
    description: "Agreement is computed, but the position-bias interval and kappa stay unavailable, with the reasons shown.",
    scores: tooFewItems,
  },
  {
    id: "fixed-order",
    label: "Fixed order only (1 judge)",
    description:
      "One judge, and position A was always shown first. The interval is computed, but a position effect cannot be told apart from an order effect.",
    scores: fixedOrder,
  },
  {
    id: "invalid",
    label: "Invalid scores (shows validation)",
    description: "One score sits outside the 0 to 100 range, so the input is rejected instead of being analysed.",
    scores: invalidInput,
  },
];

/** One object per line keeps long trial lists readable in the editor. */
export function formatScores(scores: unknown[]): string {
  return `[\n${scores.map((score) => `  ${JSON.stringify(score)}`).join(",\n")}\n]`;
}
