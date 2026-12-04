"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertCircle,
  ArrowDown,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleHelp,
  Clipboard,
  Code2,
  Download,
  FileJson2,
  FileText,
  FlaskConical,
  KeyRound,
  LockKeyhole,
  Plus,
  RotateCcw,
  Scale,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { assessClaims, lintRubric } from "@/lib/engine";
import { evaluationSuites } from "@/lib/presets";
import type {
  ClaimAssessment,
  EvaluationRubric,
  RubricCriterion,
  RubricScale,
  SourceDocument,
} from "@/lib/types";

type Provider = "openai" | "anthropic" | "gemini" | "ollama";
type RunRecord = {
  id: string;
  suite: string;
  createdAt: string;
  modelA: number;
  modelB: number;
  agreement: number | null;
};

const HISTORY_KEY = "evalguard-history-v1";
const providers: { id: Provider; label: string; model: string }[] = [
  { id: "openai", label: "OpenAI", model: "gpt-4o-mini" },
  { id: "anthropic", label: "Anthropic", model: "claude-3-5-haiku-latest" },
  { id: "gemini", label: "Gemini", model: "gemini-2.0-flash" },
  { id: "ollama", label: "Ollama", model: "llama3.2" },
];

const verdictLabel: Record<ClaimAssessment["verdict"], string> = {
  supported: "Supported",
  unsupported: "Unsupported",
  contradicted: "Contradicted",
  unverifiable: "Unverifiable",
};

const scoreValue: Record<ClaimAssessment["verdict"], number> = {
  supported: 1,
  unsupported: 0.25,
  contradicted: 0,
  unverifiable: 0.5,
};

function weightedEvidenceScore(claims: ClaimAssessment[], rubric: EvaluationRubric) {
  if (!claims.length || !rubric.criteria.length) return 0;
  const totalWeight = rubric.criteria.reduce(
    (total, criterion) => total + (Number.isFinite(criterion.weight) && criterion.weight > 0 ? criterion.weight : 0),
    0,
  );
  if (!totalWeight) return 0;
  const weightedScore = rubric.criteria.reduce((total, criterion) => {
    const terms = `${criterion.name} ${criterion.description}`.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    const relevantClaims = claims.filter((claim) =>
      terms.some((term) => term.length > 3 && claim.claim.toLowerCase().includes(term)),
    );
    const judgedClaims = relevantClaims.length ? relevantClaims : claims;
    const criterionScore = judgedClaims.reduce((sum, claim) => sum + scoreValue[claim.verdict], 0) / judgedClaims.length;
    const weight = Number.isFinite(criterion.weight) && criterion.weight > 0 ? criterion.weight : 0;
    return total + criterionScore * weight;
  }, 0);
  return Math.round((weightedScore / totalWeight) * 100);
}

function verdictFromQuality(score: number, rubric: EvaluationRubric): string {
  if (rubric.scale === "pass_fail") return score >= 75 ? "PASS" : "FAIL";
  const max = rubric.scale === "1-5" ? 5 : 10;
  return `${((score / 100) * max).toFixed(1)} / ${max}`;
}

function downloadFile(filename: string, content: string, type: string) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function InlineEvidence({ claims }: { claims: ClaimAssessment[] }) {
  const cited = claims.flatMap((claim) =>
    claim.evidence.map((evidence) => ({ ...evidence, claim: claim.claim })),
  );
  if (!cited.length) {
    return <p className="empty-evidence">No matching source passage found for these claims.</p>;
  }
  return (
    <div className="evidence-list">
      {cited.slice(0, 3).map((item, index) => (
        <div className={`evidence-quote ${item.relation}`} key={`${item.sourceId}-${index}`}>
          <span className="evidence-marker" aria-hidden="true" />
          <div>
            <p>“{item.quotedPassage}”</p>
            <small>{item.sourceTitle}{item.locator ? ` · ${item.locator}` : ""}</small>
          </div>
        </div>
      ))}
    </div>
  );
}

function ClaimList({ claims }: { claims: ClaimAssessment[] }) {
  if (!claims.length) return <p className="empty-evidence">Add an answer to see claim-level evidence.</p>;
  return (
    <div className="claim-list">
      {claims.slice(0, 5).map((claim) => (
        <details className="claim-row" key={claim.claimId}>
          <summary>
            <span className={`verdict-pill ${claim.verdict}`}>{verdictLabel[claim.verdict]}</span>
            <span className="claim-text">{claim.claim}</span>
            <ChevronDown size={14} aria-hidden="true" />
          </summary>
          <div className="claim-detail">
            <p>{claim.rationale}</p>
            <InlineEvidence claims={[claim]} />
          </div>
        </details>
      ))}
    </div>
  );
}

export default function Home() {
  const [suiteId, setSuiteId] = useState(evaluationSuites[0].id);
  const suite = evaluationSuites.find((item) => item.id === suiteId) ?? evaluationSuites[0];
  const [prompt, setPrompt] = useState(suite.prompt);
  const [sourceText, setSourceText] = useState(suite.sources.map((source) => source.content).join("\n\n"));
  const [answers, setAnswers] = useState<[string, string]>([
    suite.modelOutputs[0].answer,
    suite.modelOutputs[1].answer,
  ]);
  const [rubric, setRubric] = useState<EvaluationRubric>(suite.rubric);
  const [showEditor, setShowEditor] = useState(false);
  const [showKeyDrawer, setShowKeyDrawer] = useState(false);
  const [provider, setProvider] = useState<Provider>("openai");
  const [model, setModel] = useState("gpt-4o-mini");
  const [isLiveOutput, setIsLiveOutput] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [runError, setRunError] = useState("");
  const [history, setHistory] = useState<RunRecord[]>([]);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let timeout: number | undefined;
    try {
      const saved = window.localStorage.getItem(HISTORY_KEY);
      if (saved) {
        const parsed: unknown = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          const validRuns = parsed.filter((item): item is RunRecord =>
            Boolean(item) &&
            typeof item === "object" &&
            typeof item.id === "string" &&
            typeof item.suite === "string" &&
            typeof item.createdAt === "string" &&
            typeof item.modelA === "number" &&
            typeof item.modelB === "number" &&
            (typeof item.agreement === "number" || item.agreement === null),
          );
          timeout = window.setTimeout(() => setHistory(validRuns), 0);
        }
      }
    } catch (error) {
      console.error("Could not load evaluation history.", error);
    }
    return () => {
      if (timeout !== undefined) window.clearTimeout(timeout);
    };
  }, []);

  const sources: SourceDocument[] = useMemo(
    () => sourceText.trim()
      ? [{ id: "workspace-reference", title: "Workspace reference", content: sourceText }]
      : [],
    [sourceText],
  );
  const claimsA = useMemo(() => assessClaims(answers[0], sources), [answers, sources]);
  const claimsB = useMemo(() => assessClaims(answers[1], sources), [answers, sources]);
  const scoreA = weightedEvidenceScore(claimsA, rubric);
  const scoreB = weightedEvidenceScore(claimsB, rubric);
  const lint = useMemo(() => lintRubric(rubric), [rubric]);
  const currentProvider = providers.find((item) => item.id === provider) ?? providers[0];

  function chooseSuite(id: string) {
    const nextSuite = evaluationSuites.find((item) => item.id === id);
    if (!nextSuite) return;
    setSuiteId(id);
    setPrompt(nextSuite.prompt);
    setSourceText(nextSuite.sources.map((source) => source.content).join("\n\n"));
    setAnswers([nextSuite.modelOutputs[0].answer, nextSuite.modelOutputs[1].answer]);
    setIsLiveOutput(false);
    setRubric(nextSuite.rubric);
    setRunError("");
    setShowEditor(false);
    setNotice("");
  }

  function editCriterion(id: string, changes: Partial<RubricCriterion>) {
    setRubric((current) => ({
      ...current,
      criteria: current.criteria.map((criterion) =>
        criterion.id === id ? { ...criterion, ...changes } : criterion,
      ),
    }));
  }

  function applyFix(warningId: string) {
    const warning = lint.warnings.find((item) => item.id === warningId);
    if (!warning) return;
    if (warning.code === "weight_mismatch") {
      setRubric((current) => {
        const criteria = current.criteria.map((criterion) =>
          warning.criterionIds.includes(criterion.id) &&
          (!Number.isFinite(criterion.weight) || criterion.weight <= 0)
            ? { ...criterion, weight: 1 }
            : criterion,
        );
        const totalWeight = criteria.reduce((total, criterion) => total + criterion.weight, 0);
        return { ...current, criteria, totalWeight };
      });
      setNotice("Criterion weights normalized and the declared total updated.");
      return;
    }
    const rewrite = lint.rewrites.find((item) => item.criterionId === warning.criterionIds[0]);
    if (!rewrite) {
      setNotice("No direct rewrite is available for this warning. Edit the criterion to resolve it.");
      return;
    }
    editCriterion(rewrite.criterionId, { description: rewrite.improved });
    setNotice("Suggested rubric fix applied.");
  }

  function saveHistory(record: RunRecord) {
    setHistory((previous) => {
      const next = [record, ...previous].slice(0, 12);
      try {
        window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
      } catch (error) {
        console.error("Could not save evaluation history.", error);
        setNotice("Run completed, but browser storage could not save the history.");
      }
      return next;
    });
  }

  async function runLiveEvaluation() {
    setBusy(true);
    setRunError("");
    try {
      const response = await fetch("/api/evaluate-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider,
          model: model.trim() || currentProvider.model,
          prompt,
          context: sourceText,
          ...(provider === "ollama" ? {} : { apiKey }),
        }),
      });
      const result: unknown = await response.json();
      if (!response.ok || !result || typeof result !== "object" || !("answer" in result) || typeof result.answer !== "string") {
        const message = result && typeof result === "object" && "error" in result && typeof result.error === "string"
          ? result.error
          : "The evaluation request failed.";
        throw new Error(message);
      }
      const nextAnswers: [string, string] = [result.answer, answers[1]];
      const nextClaimsA = assessClaims(nextAnswers[0], sources);
      const nextScoreA = weightedEvidenceScore(nextClaimsA, rubric);
      setAnswers(nextAnswers);
      setIsLiveOutput(true);
      saveHistory({
        id: crypto.randomUUID(),
        suite: suite.title,
        createdAt: new Date().toISOString(),
        modelA: nextScoreA,
        modelB: scoreB,
        agreement: null,
      });
      setNotice(`${currentProvider.label} response evaluated. Scores come from a lexical/numeric matching heuristic, not semantic entailment.`);
      setApiKey("");
      setShowKeyDrawer(false);
    } catch (error) {
      setRunError(error instanceof Error ? error.message : "The evaluation request failed.");
    } finally {
      setBusy(false);
    }
  }

  function updateScale(scale: RubricScale) {
    setRubric((current) => ({ ...current, scale }));
  }

  function exportJson() {
    downloadFile(
      "rubriccheck-report.json",
      JSON.stringify({
        suite: suite.title,
        prompt,
        rubric,
        scores: { modelA: scoreA, modelB: scoreB, unit: "weighted evidence score / 100" },
        claims: { modelA: claimsA, modelB: claimsB },
        history,
      }, null, 2),
      "application/json",
    );
  }

  function exportHtml() {
    const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[character] ?? character);
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>RubricCheck report</title><style>body{font:15px system-ui;max-width:920px;margin:40px auto;padding:0 20px;color:#17221e}h1{font-size:28px}section{border:1px solid #dfe7e2;border-radius:12px;padding:20px;margin:16px 0}small{color:#64736c}.score{font-size:28px;font-weight:700;color:#116e51}li{margin:12px 0}blockquote{background:#f2f7f4;padding:12px;border-left:3px solid #3aa982}</style></head><body><h1>RubricCheck · ${escapeHtml(suite.title)}</h1><p>${escapeHtml(prompt)}</p><section><h2>Weighted evidence scores</h2><p>Model A <span class="score">${scoreA}</span> / 100 &nbsp; Model B <span class="score">${scoreB}</span> / 100</p><small>Lexical and numeric matching heuristic; not semantic entailment and not an LLM rubric judgment.</small></section><section><h2>Model A claims</h2><ul>${claimsA.map((claim) => `<li><b>${escapeHtml(verdictLabel[claim.verdict])}</b> — ${escapeHtml(claim.claim)}${claim.evidence[0] ? `<blockquote>${escapeHtml(claim.evidence[0].quotedPassage)}</blockquote>` : ""}</li>`).join("")}</ul></section><section><h2>Model B claims</h2><ul>${claimsB.map((claim) => `<li><b>${escapeHtml(verdictLabel[claim.verdict])}</b> — ${escapeHtml(claim.claim)}${claim.evidence[0] ? `<blockquote>${escapeHtml(claim.evidence[0].quotedPassage)}</blockquote>` : ""}</li>`).join("")}</ul></section><section><h2>Judge trust</h2><p>Not measured — no independent judge scores are attached to this run.</p></section></body></html>`;
    downloadFile("rubriccheck-report.html", html, "text/html");
  }

  async function copyCiCommand() {
    const command = "python cli/evaluate.py --suite sample.json --min-score 85";
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch (error) {
      console.error("Could not copy the CI command.", error);
      setNotice("Clipboard access failed. Copy this command: " + command);
    }
  }

  function addCriterion() {
    const criterion: RubricCriterion = {
      id: `criterion-${Date.now()}`,
      name: "New criterion",
      description: "Describe an observable requirement and what the response must avoid.",
      weight: 1,
    };
    setRubric((current) => ({ ...current, criteria: [...current.criteria, criterion] }));
  }

  return (
    <main className="workspace">
      <header className="topbar">
        <a className="brand" href="#" aria-label="RubricCheck home">
          <span className="brand-mark"><ShieldCheck size={18} /></span>
          <span>rubric<span className="brand-accent">check</span></span>
          <span className="brand-version">WORKSPACE</span>
        </a>
        <div className="top-actions">
          <span className="connection-status"><span /> Local-first</span>
          <button type="button" className="button button-quiet compact" aria-label="BYOK settings" onClick={() => setShowKeyDrawer(true)}>
            <KeyRound size={14} /> <span>BYOK settings</span>
          </button>
          <button type="button" className="button button-primary compact" aria-label="Run evaluation" onClick={() => { document.getElementById("compare")?.scrollIntoView({ behavior: "smooth" }); void runLiveEvaluation(); }}>
            <FlaskConical size={14} /> <span>Run evaluation</span>
          </button>
        </div>
      </header>

      <div className="page-shell">
        <section className="hero">
          <div className="hero-copy">
            <div className="eyebrow"><span className="eyebrow-line" /> EVALUATION WORKSPACE <span className="eyebrow-dot">·</span> v0.1</div>
            <h1>Evaluate the answer.<br /><span>Check the judge.</span> Trace the evidence.</h1>
            <p>Test model outputs against your rubric, then trace every claim back to its source.</p>
          </div>
          <div className="hero-aside">
            <div className="live-indicator"><span className="live-pulse" /> READY TO EVALUATE</div>
            <span className="hero-aside-copy">A repeatable harness for<br />the answers that matter.</span>
          </div>
        </section>

        <section className="suite-bar panel" aria-label="Evaluation suite selector">
          <div className="suite-label">
            <span className="icon-tile"><SlidersHorizontal size={17} /></span>
            <div><strong>Evaluation suite</strong><small>Start with a scenario, customize it below</small></div>
          </div>
          <div className="suite-options" role="group" aria-label="Choose an evaluation preset">
            {evaluationSuites.map((item) => (
              <button
                type="button"
                key={item.id}
                aria-pressed={item.id === suiteId}
                className={`suite-option ${item.id === suiteId ? "selected" : ""}`}
                onClick={() => chooseSuite(item.id)}
              >
                {item.category === "finance" ? <Scale size={14} /> : item.category === "safety" ? <ShieldCheck size={14} /> : <Code2 size={14} />}
                <span>{item.category === "finance" ? "Finance" : item.category === "safety" ? "Safety" : "Code"}</span>
              </button>
            ))}
          </div>
          <div className="suite-current">
            <span className="suite-current-title">{suite.title}</span>
            <span className="suite-current-desc">{suite.description}</span>
          </div>
          <button type="button" className="text-button edit-trigger" onClick={() => setShowEditor((current) => !current)}>
            {showEditor ? <X size={14} /> : <SlidersHorizontal size={14} />}
            {showEditor ? "Close editor" : "Edit inputs"}
          </button>
        </section>

        {showEditor && (
          <section className="input-editor panel">
            <div className="section-title compact-title">
              <div><span className="section-kicker">01 / SETUP</span><h2>Prompt & reference</h2></div>
              <span className="local-note"><LockKeyhole size={12} /> Stays in this session</span>
            </div>
            <label className="field-label" htmlFor="prompt">Evaluation prompt</label>
            <textarea id="prompt" className="editor-textarea" value={prompt} onChange={(event) => setPrompt(event.target.value)} rows={3} />
            <label className="field-label" htmlFor="reference">Reference material <span>— used for claim matching</span></label>
            <textarea id="reference" className="editor-textarea" value={sourceText} onChange={(event) => setSourceText(event.target.value)} rows={5} />
            <div className="answer-edit-grid">
              {(["Model A", "Model B"] as const).map((label, index) => (
                <div key={label}>
                  <label className="field-label" htmlFor={`answer-${index}`}>{label} output</label>
                  <textarea id={`answer-${index}`} className="editor-textarea" value={answers[index]} onChange={(event) => setAnswers((current) => index === 0 ? [event.target.value, current[1]] : [current[0], event.target.value])} rows={4} />
                </div>
              ))}
            </div>
          </section>
        )}

        <section className="module-section rubric-section">
          <div className="section-title">
            <div><span className="section-kicker">02 / RUBRIC DOCTOR</span><h2>Make the rubric measurable.</h2></div>
            <div className="rubric-controls">
              <label htmlFor="scale-select">Score scale</label>
              <select id="scale-select" value={rubric.scale} onChange={(event) => updateScale(event.target.value as RubricScale)}>
                <option value="1-5">1–5</option><option value="1-10">1–10</option><option value="pass_fail">Pass / fail</option>
              </select>
              <button type="button" className="button button-quiet compact" onClick={addCriterion}><Plus size={14} /> Add criterion</button>
            </div>
          </div>

          <div className="rubric-grid">
            <div className="rubric-card panel">
              <div className="rubric-card-head">
                <span className="table-heading">CRITERION</span><span className="table-heading weight-heading">WEIGHT</span><span className="table-heading">SIGNAL</span>
              </div>
              {rubric.criteria.map((criterion) => {
                const hasWarning = lint.warnings.some((warning) => warning.criterionIds.includes(criterion.id));
                return (
                  <div className="criterion-row" key={criterion.id}>
                    <div className="criterion-main">
                      <input className="criterion-name" aria-label="Criterion name" value={criterion.name} onChange={(event) => editCriterion(criterion.id, { name: event.target.value })} />
                      <textarea className="criterion-description" aria-label={`Description for ${criterion.name}`} value={criterion.description} rows={2} onChange={(event) => editCriterion(criterion.id, { description: event.target.value })} />
                    </div>
                    <label className="weight-input"><span className="sr-only">Weight for {criterion.name}</span><input type="number" min="0.1" step="0.5" value={criterion.weight} onChange={(event) => editCriterion(criterion.id, { weight: Number(event.target.value) })} /></label>
                    <span className={`criterion-signal ${hasWarning ? "warning" : "clean"}`}>
                      {hasWarning ? <><AlertCircle size={13} /> Review</> : <><CheckCircle2 size={13} /> Clear</>}
                    </span>
                  </div>
                );
              })}
              <div className="rubric-total"><span>{rubric.criteria.length} criteria</span><span>Combined weight <strong>{rubric.criteria.reduce((total, item) => total + item.weight, 0)}</strong></span></div>
            </div>

            <aside className="doctor-card panel">
              <div className="doctor-heading">
                <span className="doctor-icon"><Sparkles size={16} /></span>
                <div><strong>RubricDoctor</strong><small>Live lint · {lint.warnings.length} {lint.warnings.length === 1 ? "finding" : "findings"}</small></div>
                <span className={`doctor-count ${lint.warnings.length ? "has-findings" : ""}`}>{lint.warnings.length}</span>
              </div>
              {lint.warnings.length ? (
                <div className="warning-list">
                  {lint.warnings.slice(0, 4).map((warning) => (
                    <div className="warning-item" key={warning.id}>
                      <div className="warning-topline"><span className={`severity-dot ${warning.severity}`} /> <span>{warning.code.replaceAll("_", " ")}</span></div>
                      <p>{warning.message}</p>
                      <button type="button" className="fix-button" onClick={() => applyFix(warning.id)}>
                        Apply suggested fix <ArrowRight size={13} />
                      </button>
                    </div>
                  ))}
                  {lint.warnings.length > 4 && <div className="more-warnings">+ {lint.warnings.length - 4} more findings</div>}
                </div>
              ) : (
                <div className="all-clear"><CheckCircle2 size={18} /><span>No lint warnings. Your rubric reads clean.</span></div>
              )}
              {notice && <p className="notice-inline" role="status">{notice}</p>}
            </aside>
          </div>
        </section>

        <section className="module-section compare-section" id="compare">
          <div className="section-title">
            <div><span className="section-kicker">03 / CLAIMGUARD + EVIDENCETRACE</span><h2>Compare answers. Follow the evidence.</h2></div>
            <div className="compare-tools">
              <span className="heuristic-note"><CircleHelp size={13} /> Lexical/numeric heuristic, not semantic entailment</span>
              <button type="button" className="button button-primary run-button" disabled={busy} onClick={runLiveEvaluation}>
                {busy ? <Activity size={15} className="spin" /> : <FlaskConical size={15} />}
                {busy ? "Evaluating…" : "Run live evaluation"}
              </button>
            </div>
          </div>
          {runError && <div className="error-banner" role="alert"><AlertCircle size={16} /> {runError}</div>}
          <div className="comparison-grid">
            {[{ label: "Model A", name: isLiveOutput ? `${currentProvider.label} · ${model}` : suite.modelOutputs[0].modelName, answer: answers[0], claims: claimsA, score: scoreA, tone: "mint", side: "A" }, { label: "Model B", name: suite.modelOutputs[1].modelName, answer: answers[1], claims: claimsB, score: scoreB, tone: "lilac", side: "B" }].map((modelData) => (
              <article className="model-card panel" key={modelData.side}>
                <div className="model-card-header">
                  <div className="model-identity"><span className={`model-avatar ${modelData.tone}`}>{modelData.side}</span><div><strong>{modelData.label}</strong><small>{modelData.name}</small></div></div>
                  <span className="weighted-label">WEIGHTED EVIDENCE SCORE</span>
                </div>
                <div className="score-line">
                  <span className="score-number">{modelData.score}<small>/100</small></span>
                  <span className={`score-grade ${modelData.score >= 75 ? "grade-good" : "grade-low"}`}>{verdictFromQuality(modelData.score, rubric)}</span>
                </div>
                <div className="score-track"><span style={{ width: `${modelData.score}%` }} /></div>
                <p className="score-caveat">Weighted by rubric total · lexical/numeric claim matching</p>
                <div className="answer-preview"><span className="subsection-label">OUTPUT</span><p>{modelData.answer || <i>No output provided.</i>}</p></div>
                <div className="claims-area"><div className="subsection-heading"><span className="subsection-label">CLAIM CHECKS</span><span className="claim-count">{modelData.claims.length} analyzed</span></div><ClaimList claims={modelData.claims} /></div>
              </article>
            ))}
          </div>
          <div className="source-strip panel">
            <div className="source-strip-heading"><div className="source-heading-icon"><FileText size={16} /></div><div><strong>EvidenceTrace</strong><small>{sources.length ? "Matching source passages are highlighted below" : "No reference material supplied"}</small></div></div>
            <div className="source-evidence-columns">
              <div><span className="evidence-model-label model-a-label">MODEL A · TOP MATCHES</span><InlineEvidence claims={claimsA} /></div>
              <div><span className="evidence-model-label model-b-label">MODEL B · TOP MATCHES</span><InlineEvidence claims={claimsB} /></div>
            </div>
            {sources.length > 0 && <details className="source-full-text"><summary>Open full reference material <ArrowDown size={13} /></summary><pre>{sourceText}</pre></details>}
          </div>
        </section>

        <section className="module-section trust-section">
          <div className="section-title">
            <div><span className="section-kicker">04 / JUDGETRUST + HISTORY</span><h2>Know if the judge is consistent.</h2></div>
            <div className="export-actions">
              <button type="button" className="button button-quiet compact" onClick={exportJson}><FileJson2 size={14} /> Export JSON</button>
              <button type="button" className="button button-quiet compact" onClick={exportHtml}><Download size={14} /> HTML report</button>
            </div>
          </div>
          <div className="trust-grid">
            <div className="trust-card panel">
              <div className="trust-card-head"><div><span className="subsection-label">MULTI-JUDGE AGREEMENT</span><p>Pairwise score consistency</p></div><span className="trust-spark"><Activity size={16} /></span></div>
              <div className="agreement-meter">
                <div className="agreement-ring" style={{ "--agreement": "0%" } as React.CSSProperties}><span>—</span></div>
                <div className="agreement-copy"><strong>Awaiting judge data</strong><small>No independent judge scores yet</small></div>
              </div>
              <div className="trust-breakdown">
                <div><span><Check size={13} /> Judge agreement</span><strong>Not measured</strong></div>
                <div><span><Activity size={13} /> Score variance</span><strong>—</strong></div>
                <div><span><RotateCcw size={13} /> Position bias</span><strong>Not measured</strong></div>
                <div><span><ArrowRight size={13} /> Position delta</span><strong>—</strong></div>
              </div>
              <p className="trust-method">Metrics stay blank until multiple independent judges provide scores. Evidence-match results are not judge-agreement data.</p>
            </div>
            <div className="history-card panel">
              <div className="history-head"><div><span className="subsection-label">SAVED RUN HISTORY</span><p>Stored in this browser only</p></div><span className="history-count">{history.length} / 12</span></div>
              {history.length ? (
                <div className="history-list">
                  {history.map((run) => (
                    <div className="history-row" key={run.id}>
                      <span className="history-mark"><CheckCircle2 size={15} /></span>
                      <div className="history-info"><strong>{run.suite}</strong><small>{new Date(run.createdAt).toLocaleString()}</small></div>
                      <div className="history-score-pair"><span>A {run.modelA}</span><span>B {run.modelB}</span></div>
                      <span className="history-agreement">{run.agreement === null ? "No judge data" : `${run.agreement}% agree`}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="history-empty"><Clipboard size={20} /><span>Your completed runs will appear here.</span><small>History is saved locally; API keys are never included.</small></div>
              )}
            </div>
          </div>
          <div className="ci-card">
            <div className="ci-icon"><Code2 size={17} /></div>
            <div className="ci-copy"><strong>Ship the check with your code.</strong><span>Run a suite file through EvalGuard CI before a response reaches production.</span></div>
            <code>python cli/evaluate.py --suite sample.json --min-score 85</code>
            <button type="button" className="button button-light compact" onClick={copyCiCommand}>{copied ? <Check size={14} /> : <Clipboard size={14} />}{copied ? "Copied" : "Copy command"}</button>
          </div>
        </section>

        <footer className="workspace-footer"><span><span className="footer-mark">R</span> RubricCheck <span className="footer-divider">/</span> Evaluation harness</span><span><LockKeyhole size={12} /> BYOK keys are session-only and never stored in browser history.</span></footer>
      </div>

      {showKeyDrawer && (
        <div className="drawer-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowKeyDrawer(false); }}>
          <aside className="key-drawer" role="dialog" aria-modal="true" aria-labelledby="key-drawer-title">
            <div className="drawer-head"><div><span className="section-kicker">SESSION CONFIGURATION</span><h2 id="key-drawer-title">Bring your own key</h2></div><button type="button" className="icon-button" aria-label="Close settings" onClick={() => setShowKeyDrawer(false)}><X size={18} /></button></div>
            <p className="drawer-description">Connect a model for live answer generation. Keys stay in memory for this tab and are cleared after a successful run.</p>
            <label className="field-label" htmlFor="provider-select">Provider</label>
            <select id="provider-select" className="drawer-input" value={provider} onChange={(event) => { const next = event.target.value as Provider; setProvider(next); setModel(providers.find((item) => item.id === next)?.model ?? ""); }}>
              {providers.map((item) => <option value={item.id} key={item.id}>{item.label}</option>)}
            </select>
            <label className="field-label" htmlFor="model-input">Model ID</label>
            <input id="model-input" className="drawer-input" value={model} onChange={(event) => setModel(event.target.value)} placeholder={currentProvider.model} />
            {provider !== "ollama" && <><label className="field-label" htmlFor="api-key">API key</label><input id="api-key" className="drawer-input" type="password" autoComplete="off" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="Paste your key for this session" /></>}
            {provider === "ollama" && <div className="ollama-note"><Activity size={14} /> Connects to the local Ollama server at 127.0.0.1:11434.</div>}
            <div className="key-safety"><LockKeyhole size={16} /><div><strong>Never persisted.</strong><span>The key is held in React state only. It is not written to localStorage, reports, or run history.</span></div></div>
            <button type="button" className="button button-primary drawer-run" onClick={() => { setShowKeyDrawer(false); void runLiveEvaluation(); }} disabled={busy || (provider !== "ollama" && !apiKey.trim())}>
              <FlaskConical size={15} /> Use this provider & run
            </button>
          </aside>
        </div>
      )}
    </main>
  );
}
