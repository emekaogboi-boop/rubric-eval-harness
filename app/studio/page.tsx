"use client";

import { Vault } from "../components/vault";
import { BatchPanel, type Batch } from "../components/batch-panel";
import { StudioNav, RunChart } from "../components/studio-nav";
import Link from "next/link";
import { useEffect, useId, useMemo, useState } from "react";
import {
  Check,
  Clipboard,
  Download,
  FileJson2,
  FileText,
  FolderInput,
  KeyRound,
  Play,
  Plus,
  RotateCcw,
  Trash2,
  WandSparkles,
} from "lucide-react";
import { evaluateAnswer, lintRubric } from "@/lib/engine";
import { evaluationSuites } from "@/lib/presets";
import { redactDeep, redactSecrets } from "@/lib/redact";
import { buildHtmlReport, buildJsonReport, type ReportInput } from "@/lib/report";
import type { EvaluationRubric, JudgeTrust, RubricCriterion, RubricScale, SourceDocument } from "@/lib/types";
import { JudgeTrustPanel } from "../components/judge-trust-panel";
import { ResultsDashboard, type Decision, type RunRecord, type RunResult } from "../components/results-dashboard";
import { ThemeToggle } from "../components/theme-toggle";
import {

  Button,
  Card,
  Disclosure,
  EmptyState,
  Input,
  Notice,
  RubricCell,
  RubricRow,
  RubricTable,
  Segmented,
  Select,
  StatusPill,
  Tabs,
  Textarea,
  tabIds,
} from "../components/ui";

type Provider = "openai" | "anthropic" | "gemini" | "ollama";
type TabId = "rubric" | "evidence" | "output";
type RunStatus = "idle" | "loading" | "done";
type OutputMode = "paste" | "live";

const HISTORY_KEY = "evalguard-history-v1";
const CI_COMMAND = "python cli/evaluate.py --suite sample.json --min-score 85";
const CUSTOM_PRESET = "custom";

const providers: { id: Provider; label: string; model: string }[] = [
  { id: "openai", label: "OpenAI", model: "gpt-4o-mini" },
  { id: "anthropic", label: "Anthropic", model: "claude-3-5-haiku-latest" },
  { id: "gemini", label: "Gemini", model: "gemini-2.0-flash" },
  { id: "ollama", label: "Ollama", model: "llama3.2" },
];

const tabs: Array<{ id: TabId; label: string; step: number }> = [
  { id: "rubric", label: "Rubric", step: 1 },
  { id: "evidence", label: "Evidence", step: 2 },
  { id: "output", label: "Model output", step: 3 },
];

const emptyRubric: EvaluationRubric = { id: "custom", name: "Custom rubric", scale: "1-5", criteria: [] };

function downloadFile(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function isRunRecord(item: unknown): item is RunRecord {
  if (!item || typeof item !== "object") return false;
  const record = item as Record<string, unknown>;
  return (
    typeof record.id === "string" &&
    typeof record.suite === "string" &&
    typeof record.createdAt === "string" &&
    typeof record.modelA === "number" &&
    (typeof record.modelB === "number" || record.modelB === null) &&
    (typeof record.agreement === "number" || record.agreement === null)
  );
}

export default function Home() {
  const initial = evaluationSuites[0];
  const [presetId, setPresetId] = useState(initial.id);
  const [prompt, setPrompt] = useState(initial.prompt);
  const [sourceText, setSourceText] = useState(initial.sources.map((source) => source.content).join("\n\n"));
  const [answers, setAnswers] = useState<[string, string]>([initial.modelOutputs[0].answer, initial.modelOutputs[1].answer]);
  const [names, setNames] = useState<[string, string]>([initial.modelOutputs[0].modelName, initial.modelOutputs[1].modelName]);
  const [rubric, setRubric] = useState<EvaluationRubric>(initial.rubric);

  const [tab, setTab] = useState<TabId>("rubric");
  const [mode, setMode] = useState<OutputMode>("paste");
  const [provider, setProvider] = useState<Provider>("openai");
  const [model, setModel] = useState(providers[0].model);
  const [apiKey, setApiKey] = useState("");
  const [accessToken, setAccessToken] = useState("");

  const [status, setStatus] = useState<RunStatus>("idle");
  const [reviews, setReviews] = useState<Decision[]>([]);
  const [batch,setBatch]=useState<Batch>();
  const [revision,bump]=useState(0);
  const [result, setResult] = useState<RunResult | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [runError, setRunError] = useState("");
  const [notice, setNotice] = useState("");
  const [history, setHistory] = useState<RunRecord[]>([]);
  const [exportOpen, setExportOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [judgeTrust, setJudgeTrust] = useState<JudgeTrust | null>(null);
  const tabBase = useId();

  useEffect(() => {
    let timeout: number | undefined;
    try {
      const saved = window.localStorage.getItem(HISTORY_KEY);
      const parsed: unknown = saved ? JSON.parse(saved) : [];
      if (Array.isArray(parsed)) {
        const runs = parsed.filter(isRunRecord);
        timeout = window.setTimeout(() => setHistory(runs), 0);
      }
    } catch (error) {
      console.error("Could not load evaluation history.", error);
    }
    return () => {
      if (timeout !== undefined) window.clearTimeout(timeout);
    };
  }, []);

  const sources: SourceDocument[] = useMemo(
    () => (sourceText.trim() ? [{ id: "workspace-reference", title: "Workspace reference", content: sourceText }] : []),
    [sourceText],
  );
  const lint = useMemo(() => lintRubric(rubric), [rubric]);
  const suite = evaluationSuites.find((item) => item.id === presetId);
  const currentProvider = providers.find((item) => item.id === provider) ?? providers[0];
  const signature = JSON.stringify([prompt, sourceText, answers, rubric, names]);
  const sampleReady = mode === "paste" && suite && signature === JSON.stringify([
    suite.prompt,
    suite.sources.map((source) => source.content).join("\n\n"),
    suite.modelOutputs.slice(0, 2).map((output) => output.answer),
    suite.rubric,
    suite.modelOutputs.slice(0, 2).map((output) => output.modelName),
  ]);
  const stale = status === "done" && result !== null && result.signature !== signature;
  const secrets = [apiKey, accessToken];

  function clearRun() {
    setStatus("idle");
    setReviews([]);
    setResult(null);
    setActiveIndex(0);
    setRunError("");
    setNotice("");
  }

  function loadPreset(id: string) {
    const next = evaluationSuites.find((item) => item.id === id);
    if (!next) return;
    setPresetId(id);
    setPrompt(next.prompt);
    setSourceText(next.sources.map((source) => source.content).join("\n\n"));
    setAnswers([next.modelOutputs[0].answer, next.modelOutputs[1].answer]);
    setNames([next.modelOutputs[0].modelName, next.modelOutputs[1].modelName]);
    setRubric(next.rubric);
    setMode("paste");
    clearRun();
  }

  function resetWorkspace() {
    setPresetId(CUSTOM_PRESET);
    setPrompt("");
    setSourceText("");
    setAnswers(["", ""]);
    setNames(["Pasted output", "Pasted output"]);
    setRubric(emptyRubric);
    setMode("paste");
    setApiKey("");
    setAccessToken("");
    setTab("rubric");
    clearRun();
  }

  function editCriterion(id: string, changes: Partial<RubricCriterion>) {
    setRubric((current) => ({
      ...current,
      criteria: current.criteria.map((criterion) => (criterion.id === id ? { ...criterion, ...changes } : criterion)),
    }));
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

  function removeCriterion(id: string) {
    setRubric((current) => ({ ...current, criteria: current.criteria.filter((criterion) => criterion.id !== id) }));
  }

  function applyFix(warningId: string) {
    const warning = lint.warnings.find((item) => item.id === warningId);
    if (!warning) return;
    if (warning.code === "weight_mismatch") {
      setRubric((current) => {
        const criteria = current.criteria.map((criterion) =>
          warning.criterionIds.includes(criterion.id) && (!Number.isFinite(criterion.weight) || criterion.weight <= 0)
            ? { ...criterion, weight: 1 }
            : criterion,
        );
        return { ...current, criteria, totalWeight: criteria.reduce((total, criterion) => total + criterion.weight, 0) };
      });
      setNotice("Criterion weights normalized and the declared total updated.");
      return;
    }
    if (warning.code === "duplicate_criterion_id") {
      setRubric((current) => {
        const taken = new Set(current.criteria.map((criterion) => criterion.id));
        let seen = false;
        const criteria = current.criteria.map((criterion) => {
          if (criterion.id !== warning.criterionIds[0]) return criterion;
          if (!seen) {
            seen = true;
            return criterion;
          }
          let suffix = 2;
          while (taken.has(`${criterion.id}-${suffix}`)) suffix += 1;
          const id = `${criterion.id}-${suffix}`;
          taken.add(id);
          return { ...criterion, id };
        });
        return { ...current, criteria };
      });
      setNotice("Duplicate criterion IDs renamed so every criterion is scored on its own.");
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
    const next = [record, ...history].slice(0, 12);
    setHistory(next);
    try {
      window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
    } catch (error) {
      console.error("Could not save evaluation history.", error);
      setNotice("Evaluation finished, but browser storage could not save the history.");
    }
  }

  async function generateAnswer(): Promise<string> {
    const response = await fetch("/api/evaluate-live", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(accessToken.trim() ? { Authorization: `Bearer ${accessToken.trim()}` } : {}),
      },
      body: JSON.stringify({
        provider,
        model: model.trim() || currentProvider.model,
        prompt,
        context: sourceText,
        ...(provider === "ollama" ? {} : { apiKey }),
      }),
    });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    if (!response.ok || typeof record.answer !== "string") {
      throw new Error(typeof record.error === "string" ? record.error : "The live model request failed.");
    }
    return record.answer;
  }

  async function runEvaluation() {
    setRunError("");
    setNotice("");
    setExportOpen(false);
    const live = mode === "live";
    if (live && provider !== "ollama" && !apiKey.trim()) {
      setTab("output");
      setRunError("Enter an API key in step 3, or switch to “Paste outputs”.");
      return;
    }
    if (live && !prompt.trim()) {
      setTab("output");
      setRunError("Add a prompt in step 3 so the live model has something to answer.");
      return;
    }
    setStatus("loading");
    try {
      let nextAnswers = answers;
      let nextNames = names;
      if (live) {
        nextAnswers = [await generateAnswer(), answers[1]];
        nextNames = [`${currentProvider.label} · ${model.trim() || currentProvider.model}`, names[1]];
        setAnswers(nextAnswers);
        setNames(nextNames);
        setApiKey("");
      } else {
        await new Promise((resolve) => window.setTimeout(resolve, 0));
      }
      const outputs = nextAnswers
        .map((answer, index) => ({ answer, label: `Output ${index === 0 ? "A" : "B"}`, modelName: nextNames[index] }))
        .filter((item) => item.answer.trim())
        .map((item) => ({ ...item, evaluation: evaluateAnswer(item.answer, sources, rubric) }));
      if (!outputs.length) {
        setTab("output");
        throw new Error("Add at least one model output in step 3 before running.");
      }
      const run: RunResult = {
        suiteTitle: suite?.title ?? "Custom evaluation",
        ranAt: new Date().toISOString(),
        rubric,
        outputs,
        signature: JSON.stringify([prompt, sourceText, nextAnswers, rubric, nextNames]),
        prompt,
        evidence: sourceText,
      };
      setReviews([]);
      setResult(run);
      setActiveIndex(0);
      setStatus("done");
      saveHistory({
        id: crypto.randomUUID(),
        suite: run.suiteTitle,
        createdAt: run.ranAt,
        modelA: outputs[0].evaluation.overallQualityScore,
        modelB: outputs[1]?.evaluation.overallQualityScore ?? null,
        agreement: null,
      });
    } catch (error) {
      setStatus(result ? "done" : "idle");
      setRunError(redactSecrets(error instanceof Error ? error.message : "The evaluation failed.", secrets));
    }
  }

  const canExport = result !== null && status === "done" && !stale;

  function exportReport(kind: "json" | "html") {
    setExportOpen(false);
    if (!result || !canExport) return;
    const input: ReportInput = {
      suiteTitle: result.suiteTitle,
      prompt: result.prompt,
      rubric: result.rubric,
      evidence: result.evidence,
      outputs: result.outputs,
      generatedAt: result.ranAt,
    };
    if (kind === "json") downloadFile("rubriccheck-report.json", buildJsonReport(input, secrets), "application/json");
    else downloadFile("rubriccheck-report.html", buildHtmlReport(input, secrets), "text/html");
  }

  async function copyCiCommand() {
    try {
      await navigator.clipboard.writeText(CI_COMMAND);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch (error) {
      console.error("Could not copy the CI command.", error);
      setNotice(`Clipboard access failed. Copy this command: ${CI_COMMAND}`);
    }
  }

  const totalWeight = rubric.criteria.reduce((total, criterion) => total + (Number.isFinite(criterion.weight) ? criterion.weight : 0), 0);
  const ids = tabIds(tabBase, tab);

  return (
    <>
      <header className="app-header">
        <div className="app-header__inner">
          <div className="brand">
            <Link href="/" aria-label="RubricCheck home" className="rc-mark" />
            <div>
              <h1 className="brand__title">RubricCheck</h1>
              <p className="brand__subtitle">Score AI answers against your rubric and your sources.</p>
            </div>
          </div>
          <div className="header-controls">
            <Select
              label="Preset"
              value={presetId}
              onChange={(event) => loadPreset(event.target.value)}
            >
              {presetId === CUSTOM_PRESET && <option value={CUSTOM_PRESET}>Blank workspace</option>}
              {evaluationSuites.map((item) => (
                <option key={item.id} value={item.id}>{item.title}</option>
              ))}
            </Select>
            <ThemeToggle />
          </div>
        </div>
      </header>

      <div className="studio-frame">
      <StudioNav ready={!!result} />
      <main className="shell">
        <RunChart history={history} />
        <Vault disabled={status==="loading"} capture={()=>{
          const snapshot={presetId,prompt,sourceText,answers,names,rubric,result,reviews,batch};
          const safe=redactDeep(snapshot,secrets);
          if(JSON.stringify(safe)!==JSON.stringify(snapshot))throw Error("Remove possible secrets before saving.");
          return snapshot;
        }} restore={(saved,onlyRubric)=>{
          if(onlyRubric){setRubric(saved.rubric);return;}
          clearRun();setPresetId(saved.presetId);setPrompt(saved.prompt);setSourceText(saved.sourceText);
          setAnswers(saved.answers);setNames(saved.names);setRubric(saved.rubric);setResult(saved.result);
          setReviews(saved.reviews);setBatch(saved.batch);setMode("paste");setTab("rubric");setApiKey("");setAccessToken("");
          setStatus(saved.result?"done":"idle");setJudgeTrust(null);bump(x=>x+1);
        }} clear={()=>{resetWorkspace();setBatch(undefined);setApiKey("");setAccessToken("");setJudgeTrust(null);bump(x=>x+1);}}/>
        <div className="stack" id="inputs">
          <Card
            flush
            title="Set up your evaluation"
            description={suite ? suite.description : "Fill in the three steps, then run the evaluation."}
            footer={
              <div className="stack">
                <div className="actions">
                  <Button
                    variant="primary"
                    large
                    icon={<Play size={16} aria-hidden="true" />}
                    loading={status === "loading"}
                    onClick={runEvaluation}
                  >
                    {status === "loading" ? "Evaluating…" : "Run Evaluation"}
                  </Button>
                  <div className="actions__secondary" role="group" aria-label="More actions">
                    <Button icon={<FolderInput size={16} aria-hidden="true" />} onClick={() => loadPreset(suite?.id ?? evaluationSuites[0].id)}>
                      Load Sample
                    </Button>
                    <Button icon={<RotateCcw size={16} aria-hidden="true" />} onClick={resetWorkspace}>
                      Reset
                    </Button>
                    <div
                      className="menu-anchor"
                      onBlur={(event) => {
                        if (!event.currentTarget.contains(event.relatedTarget)) setExportOpen(false);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") setExportOpen(false);
                      }}
                    >
                      <Button
                        icon={<Download size={16} aria-hidden="true" />}
                        disabled={!canExport}
                        aria-haspopup="menu"
                        aria-expanded={exportOpen}
                        onClick={() => setExportOpen((open) => !open)}
                      >
                        Export Report
                      </Button>
                      {exportOpen && canExport && (
                        <div className="menu" role="menu" aria-label="Export format">
                          <button type="button" role="menuitem" className="menu__item" onClick={() => exportReport("html")}>
                            <FileText size={16} aria-hidden="true" /> HTML report
                          </button>
                          <button type="button" role="menuitem" className="menu__item" onClick={() => exportReport("json")}>
                            <FileJson2 size={16} aria-hidden="true" /> JSON data
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
                {runError && <Notice tone="error">{runError}</Notice>}
                {notice && <Notice>{notice}</Notice>}
              </div>
            }
          >
            <Tabs idBase={tabBase} label="Evaluation inputs" value={tab} tabs={tabs} onChange={setTab} />
            <div className="tabpanel" role="tabpanel" id={ids.panel} aria-labelledby={ids.tab}>
              {tab === "rubric" && (
                <>
                  <p className="caption">List what a good answer must do. Each criterion is scored on its own and weighted by importance.</p>
                  <div className="row row--between">
                    <div style={{ minWidth: 180 }}>
                      <Select
                        label="Score scale"
                        value={rubric.scale}
                        onChange={(event) => setRubric((current) => ({ ...current, scale: event.target.value as RubricScale }))}
                      >
                        <option value="1-5">1 to 5</option>
                        <option value="1-10">1 to 10</option>
                        <option value="pass_fail">Pass / fail</option>
                      </Select>
                    </div>
                    <Button icon={<Plus size={16} aria-hidden="true" />} onClick={addCriterion}>Add criterion</Button>
                  </div>

                  {rubric.criteria.length ? (
                    <RubricTable columns={["Criterion", "Weight", "Health", ""]} template="minmax(0,1fr) 84px 96px 40px">
                      {rubric.criteria.map((criterion) => {
                        const flagged = lint.warnings.some((warning) => warning.criterionIds.includes(criterion.id));
                        return (
                          <RubricRow key={criterion.id}>
                            <RubricCell>
                              <Input
                                label="Criterion name"
                                hideLabel
                                value={criterion.name}
                                onChange={(event) => editCriterion(criterion.id, { name: event.target.value })}
                              />
                            </RubricCell>
                            <RubricCell numeric label="Weight">
                              <Input
                                label={`Weight for ${criterion.name}`}
                                hideLabel
                                type="number"
                                min="0.1"
                                step="0.5"
                                value={criterion.weight}
                                onChange={(event) => editCriterion(criterion.id, { weight: Number(event.target.value) })}
                              />
                            </RubricCell>
                            <RubricCell label="Health">
                              <div style={{ minHeight: 40, display: "flex", alignItems: "center" }}>
                                <StatusPill tone={flagged ? "warn" : "pass"}>{flagged ? "Review" : "Clear"}</StatusPill>
                              </div>
                            </RubricCell>
                            <RubricCell>
                              <Button
                                variant="ghost"
                                aria-label={`Remove criterion ${criterion.name}`}
                                icon={<Trash2 size={16} aria-hidden="true" />}
                                onClick={() => removeCriterion(criterion.id)}
                              />
                            </RubricCell>
                            <RubricCell span>
                              <Textarea
                                label={`Description for ${criterion.name}`}
                                hideLabel
                                rows={2}
                                value={criterion.description}
                                onChange={(event) => editCriterion(criterion.id, { description: event.target.value })}
                              />
                            </RubricCell>
                          </RubricRow>
                        );
                      })}
                    </RubricTable>
                  ) : (
                    <EmptyState icon={<Plus size={22} />} title="No criteria yet">
                      Add a criterion, or press Load Sample to start from an example rubric.
                    </EmptyState>
                  )}
                  <p className="caption">{rubric.criteria.length} {rubric.criteria.length === 1 ? "criterion" : "criteria"} · total weight {totalWeight}</p>

                  <div className="disclosure-box">
                    <Disclosure
                      eyebrow="Rubric health check"
                      title={lint.warnings.length ? `${lint.warnings.length} ${lint.warnings.length === 1 ? "thing" : "things"} to improve` : "Your rubric reads clean"}
                      caption="Flags vague or unmeasurable criteria and suggests a fix for each."
                      badge={<StatusPill tone={lint.warnings.length ? "warn" : "pass"}>{lint.warnings.length ? `${lint.warnings.length} found` : "All clear"}</StatusPill>}
                      defaultOpen={false}
                    >
                      {lint.warnings.length ? (
                        <div className="stack">
                          {lint.warnings.map((warning) => (
                            <div className="stack stack--tight" key={warning.id}>
                              <span className="eyebrow">{warning.code.replaceAll("_", " ")}</span>
                              <p>{warning.message}</p>
                              <div>
                                <Button variant="ghost" icon={<WandSparkles size={16} aria-hidden="true" />} onClick={() => applyFix(warning.id)}>
                                  Apply suggested fix
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="secondary">No vague wording, missing weights, or contradictions were found.</p>
                      )}
                    </Disclosure>
                  </div>
                </>
              )}

              {tab === "evidence" && (
                <>
                  <p className="caption">These passages are the only ground truth. Statements in the answer are checked against them, nothing else.</p>
                  <Textarea
                    label="Source passages"
                    hint="Paste the reference text the answer should be checked against. Separate passages with a blank line."
                    rows={14}
                    value={sourceText}
                    placeholder="Paste your source text here…"
                    onChange={(event) => setSourceText(event.target.value)}
                  />
                </>
              )}

              {tab === "output" && (
                <>
                  <div className="row row--between">
                    <Segmented
                      label="Where the output comes from"
                      value={mode}
                      onChange={setMode}
                      options={[
                        { value: "paste", label: "Paste outputs" },
                        { value: "live", label: "Generate live" },
                      ]}
                    />
                  </div>
                  <Textarea
                    label="Prompt"
                    hint={mode === "live" ? "Sent to the live model together with your source passages." : "The question the model was asked. Used for the report and live runs."}
                    rows={3}
                    value={prompt}
                    onChange={(event) => setPrompt(event.target.value)}
                  />
                  {mode === "live" && (
                    <div className="subpanel">
                      <div className="grid-2">
                        <Select
                          label="Provider"
                          value={provider}
                          onChange={(event) => {
                            const next = event.target.value as Provider;
                            setProvider(next);
                            setModel(providers.find((item) => item.id === next)?.model ?? "");
                          }}
                        >
                          {providers.map((item) => (
                            <option key={item.id} value={item.id}>{item.label}</option>
                          ))}
                        </Select>
                        <Input label="Model" value={model} placeholder={currentProvider.model} onChange={(event) => setModel(event.target.value)} />
                      </div>
                      {provider === "ollama" ? (
                        <p className="caption">Ollama runs on the server this app is deployed to. The server decides which Ollama address is used.</p>
                      ) : (
                        <Input
                          label="API key"
                          type="password"
                          autoComplete="off"
                          value={apiKey}
                          placeholder="Paste your key for this session"
                          hint="Held in memory for this tab only and cleared after each run. Never saved or exported."
                          onChange={(event) => setApiKey(event.target.value)}
                        />
                      )}
                      <Input
                        label="Server access token (optional)"
                        type="password"
                        autoComplete="off"
                        value={accessToken}
                        placeholder="Only if the server requires one"
                        hint="Needed when the server sets RUBRICCHECK_API_TOKEN."
                        onChange={(event) => setAccessToken(event.target.value)}
                      />
                      <p className="caption" style={{ display: "flex", gap: 8 }}>
                        <KeyRound size={14} aria-hidden="true" style={{ flex: "none", marginTop: 3 }} />
                        The live answer replaces Output A when you run the evaluation.
                      </p>
                    </div>
                  )}
                  <Textarea
                    label={`Output A${names[0] ? ` · ${names[0]}` : ""}`}
                    rows={6}
                    value={answers[0]}
                    placeholder="Paste the model's answer here…"
                    onChange={(event) => setAnswers((current) => [event.target.value, current[1]])}
                  />
                  <Textarea
                    label={`Output B${names[1] ? ` · ${names[1]}` : ""} (optional, to compare)`}
                    rows={6}
                    value={answers[1]}
                    placeholder="Paste a second answer to compare…"
                    onChange={(event) => setAnswers((current) => [current[0], event.target.value])}
                  />
                </>
              )}
            </div>
          </Card>

          <Card
            title="Use this check in CI"
            description="Run the same scoring from the command line and fail a build below your minimum score."
          >
            <div className="code-line">
              <code>{CI_COMMAND}</code>
              <Button variant="ghost" icon={copied ? <Check size={16} aria-hidden="true" /> : <Clipboard size={16} aria-hidden="true" />} onClick={copyCiCommand}>
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
          </Card>
        </div>

        <div id="scores">
        <ResultsDashboard key={revision} reviews={reviews} saveDecision={item=>setReviews(old=>[...old,item])} secrets={secrets}
          onRunSample={sampleReady ? runEvaluation : undefined}
          state={status}
          result={result}
          stale={stale}
          activeIndex={activeIndex}
          onActiveChange={setActiveIndex}
          history={history}
          judgeTrust={judgeTrust}
        />

        </div>
        <BatchPanel key={revision} batch={batch} set={setBatch} rubric={rubric} secrets={secrets}/>
        <div className="shell__wide" id="judges">
          <JudgeTrustPanel key={revision} onAnalyzed={setJudgeTrust} />
        </div>
      </main></div>

      <footer className="footer">
        Live generation sends credentials to the server for the request. Review exports before sharing them.
      </footer>
    </>
  );
}
