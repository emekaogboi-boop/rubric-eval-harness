"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowRight, Check, Code2, FileText, ListChecks, Scale, X } from "lucide-react";
import { assessClaims } from "@/lib/engine";
import { ThemeToggle } from "./components/theme-toggle";

const source = { id: "brief", title: "Quarterly brief", content: "Subscription revenue grew by 12% this quarter." };
const repo = "https://github.com/emekaogboi-boop/rubric-eval-harness";
const features = [
  [ListChecks, "Score each criterion", "Set weights and see where an answer earns or loses points."],
  [FileText, "Trace the evidence", "Compare each claim with the closest passage in your sources."],
  [Scale, "Compare judges", "Import scores to measure agreement and check for position bias."],
] as const;

export default function Home() {
  const [corrected, setCorrected] = useState(false);
  const amount = corrected ? "12%" : "21%";
  const [claim] = assessClaims("Subscription revenue grew by " + amount + " this quarter.", [source]);
  const supported = claim.verdict === "supported";
  return (
    <div className="rc-home">
      <header className="rc-nav">
        <span className="rc-word"><span className="rc-mark" aria-hidden="true" />RubricCheck</span>
        <nav aria-label="Main">
          <a href={repo} aria-label="View source on GitHub"><Code2 size={18}/> <span>GitHub</span></a>
          <ThemeToggle />
          <Link href="/studio">Open studio <ArrowRight size={16}/></Link>
        </nav>
      </header>
      <main>
        <div className="rc-hero">
          <section>
            <div className="rc-label">Open-source AI evaluation</div>
            <h1>Check the answer.<br/><em>See the evidence.</em></h1>
            <p>Score AI responses against your rubric, spot claims that conflict with your sources, and compare two answers side by side.</p>
            <Link className="rc-start" href="/studio">Try the evaluation studio <ArrowRight size={18}/></Link>
            <small>Run a sample locally in your browser. No API key needed.</small>
          </section>
          <section aria-label="Interactive claim check" className="rc-trace">
            <div className="rc-line"><b>Claim check</b><span>Interactive example</span></div>
            <div className="rc-label">Model answer</div>
            <p>Subscription revenue grew by <mark data-pass={supported}>{amount}</mark> this quarter.</p>
            <div className="rc-result" aria-live="polite" data-pass={supported}>
              {supported ? <Check size={18}/> : <X size={18}/>} {claim.verdict}
            </div>
            <div className="rc-source">
              <div className="rc-label"><FileText size={15}/> {source.title}</div>
              <p>Subscription revenue grew by <strong>12%</strong> this quarter.</p>
            </div>
            <button onClick={() => setCorrected(!corrected)}>
              {corrected ? "Restore original answer" : "Correct the answer to 12%"} <ArrowRight size={16}/>
            </button>
          </section>
        </div>
        <section className="rc-features" aria-label="Studio features">
          {features.map(([Icon, title, detail]) => <article key={title}><Icon size={22}/><h2>{title}</h2><p>{detail}</p></article>)}
        </section>
      </main>
      <footer>Claim checks use word and number matching. Review the evidence before relying on a verdict. <a href={repo + "#limitations"}>Read limitations</a></footer>
    </div>
  );
}
