"use client";

import {
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import {
  ChevronDown,
  CircleCheck,
  CircleHelp,
  CircleX,
  Info,
  LoaderCircle,
  TriangleAlert,
} from "lucide-react";

export type Tone = "pass" | "fail" | "warn" | "neutral";

const toneIcon: Record<Tone, typeof CircleCheck> = {
  pass: CircleCheck,
  fail: CircleX,
  warn: TriangleAlert,
  neutral: CircleHelp,
};

function cx(...parts: Array<string | false | undefined>) {
  return parts.filter(Boolean).join(" ");
}

/* Button: one primary per screen; everything else is secondary or ghost. */
interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "ghost";
  large?: boolean;
  icon?: ReactNode;
  loading?: boolean;
}

export function Button({ variant = "secondary", large, icon, loading, children, className, disabled, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      className={cx("btn", `btn--${variant}`, large && "btn--lg", !children && "btn--icon", className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : icon}
      {children}
    </button>
  );
}

/* BrandMark: a rubric of three score bars with a check badge. Colors come from CSS tokens only. */
export function BrandMark({ size = 36 }: { size?: number }) {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <rect className="brand-mark__bg" width="64" height="64" rx="14" />
      <rect className="brand-mark__bar" x="14" y="16" width="24" height="6" rx="3" />
      <rect className="brand-mark__bar" x="14" y="28" width="30" height="6" rx="3" />
      <rect className="brand-mark__bar" x="14" y="40" width="16" height="6" rx="3" />
      <circle className="brand-mark__badge" cx="46" cy="46" r="10" />
      <path className="brand-mark__check" d="M41 46.5l3.5 3.5 6.5-7.5" fill="none" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/* StatusPill: semantic color is only ever used with an icon and a text label. */
export function StatusPill({ tone, children }: { tone: Tone; children: ReactNode }) {
  const Icon = toneIcon[tone];
  return (
    <span className={`pill pill--${tone}`}>
      <Icon size={14} aria-hidden="true" />
      {children}
    </span>
  );
}

interface CardProps {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  children?: ReactNode;
  className?: string;
  flush?: boolean;
}

export function Card({ title, description, actions, footer, children, className, flush }: CardProps) {
  return (
    <section className={cx("card", className)}>
      {(title || actions) && (
        <header className="card__header">
          <div className="stack stack--tight">
            {title && <h2 className="card__title">{title}</h2>}
            {description && <p className="caption">{description}</p>}
          </div>
          {actions}
        </header>
      )}
      {children !== undefined && <div className={flush ? undefined : "card__body"}>{children}</div>}
      {footer && <footer className="card__footer">{footer}</footer>}
    </section>
  );
}

/* ScoreRing: indigo progress arc with a single cyan highlight at its leading edge (decorative). */
export function ScoreRing({ value, size = 132, label }: { value: number; size?: number; label: string }) {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  const stroke = 11;
  const radius = (120 - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const arc = (clamped / 100) * circumference;
  const highlight = Math.min(arc, 12);
  return (
    <div className="score-ring" style={{ width: size, height: size }} role="img" aria-label={`${label}: ${clamped} out of 100`}>
      <svg width={size} height={size} viewBox="0 0 120 120" aria-hidden="true">
        <circle className="ring__track" cx="60" cy="60" r={radius} fill="none" strokeWidth={stroke} />
        <circle
          className="ring__value"
          cx="60"
          cy="60"
          r={radius}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${arc} ${circumference}`}
        />
        {highlight > 0.5 && (
          <circle
            className="ring__highlight"
            cx="60"
            cy="60"
            r={radius}
            fill="none"
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${highlight} ${circumference}`}
            strokeDashoffset={-(arc - highlight)}
          />
        )}
      </svg>
      <div className="ring__label" aria-hidden="true">
        <span className="ring__number">{clamped}</span>
        <span className="ring__unit">out of 100</span>
      </div>
    </div>
  );
}

/* Form fields */
interface FieldChrome {
  label: string;
  hint?: string;
  hideLabel?: boolean;
}

function Field({ id, label, hint, hideLabel, children }: FieldChrome & { id: string; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id} className={cx("field__label", hideLabel && "sr-only")}>
        {label}
      </label>
      {children}
      {hint && <span className="field__hint" id={`${id}-hint`}>{hint}</span>}
    </div>
  );
}

export function Input({ label, hint, hideLabel, className, ...rest }: FieldChrome & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <Field id={id} label={label} hint={hint} hideLabel={hideLabel}>
      <input id={id} className={cx("input", className)} aria-describedby={hint ? `${id}-hint` : undefined} {...rest} />
    </Field>
  );
}

export function Textarea({ label, hint, hideLabel, className, ...rest }: FieldChrome & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const id = useId();
  return (
    <Field id={id} label={label} hint={hint} hideLabel={hideLabel}>
      <textarea id={id} className={cx("textarea", className)} aria-describedby={hint ? `${id}-hint` : undefined} {...rest} />
    </Field>
  );
}

export function Select({ label, hint, hideLabel, className, children, ...rest }: FieldChrome & SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId();
  return (
    <Field id={id} label={label} hint={hint} hideLabel={hideLabel}>
      <select id={id} className={cx("select", className)} aria-describedby={hint ? `${id}-hint` : undefined} {...rest}>
        {children}
      </select>
    </Field>
  );
}

/* Segmented control for a small, mutually exclusive choice. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: ReactNode }>;
  onChange: (value: T) => void;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className="segmented__item"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** Ids shared by Tabs and the tabpanel that the page renders for the active tab. */
export function tabIds(idBase: string, tab: string) {
  return { tab: `${idBase}-tab-${tab}`, panel: `${idBase}-panel` };
}

/* Tabs with roving focus and arrow-key navigation. */
export function Tabs<T extends string>({
  idBase,
  label,
  value,
  tabs,
  onChange,
}: {
  idBase: string;
  label: string;
  value: T;
  tabs: Array<{ id: T; label: string; step: number }>;
  onChange: (value: T) => void;
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);

  function onKeyDown(event: KeyboardEvent, index: number) {
    const keys: Record<string, number> = {
      ArrowRight: (index + 1) % tabs.length,
      ArrowLeft: (index - 1 + tabs.length) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    };
    if (!(event.key in keys)) return;
    event.preventDefault();
    const next = keys[event.key];
    onChange(tabs[next].id);
    refs.current[next]?.focus();
  }

  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {tabs.map((tab, index) => (
        <button
          key={tab.id}
          ref={(node) => {
            refs.current[index] = node;
          }}
          type="button"
          role="tab"
          id={tabIds(idBase, tab.id).tab}
          aria-selected={tab.id === value}
          aria-controls={tabIds(idBase, tab.id).panel}
          tabIndex={tab.id === value ? 0 : -1}
          className="tab"
          onClick={() => onChange(tab.id)}
          onKeyDown={(event) => onKeyDown(event, index)}
        >
          <span className="tab__step" aria-hidden="true">{tab.step}</span>
          {tab.label}
        </button>
      ))}
    </div>
  );
}

/* Collapsible panel used for the results detail sections. */
export function Disclosure({
  eyebrow,
  title,
  caption,
  badge,
  defaultOpen = false,
  children,
}: {
  eyebrow?: string;
  title: string;
  caption?: string;
  badge?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <div className="disclosure">
      <button type="button" className="disclosure__trigger" aria-expanded={open} aria-controls={id} onClick={() => setOpen((current) => !current)}>
        <span className="disclosure__text">
          {eyebrow && <span className="eyebrow">{eyebrow}</span>}
          <span className="disclosure__title">{title}</span>
          {caption && <span className="caption">{caption}</span>}
        </span>
        {badge}
        <ChevronDown size={18} className="disclosure__chevron" aria-hidden="true" />
      </button>
      {open && (
        <div className="disclosure__body" id={id}>
          {children}
        </div>
      )}
    </div>
  );
}

/* Rubric table: a sunken header row plus rows that share one column template. */
export function RubricTable({ columns, template, children }: { columns: string[]; template: string; children: ReactNode }) {
  return (
    <div className="rubric-table" role="table" style={{ "--cols": template } as CSSProperties}>
      <div className="table__head" role="row">
        {columns.map((column, index) => (
          <span key={`${column}-${index}`} role="columnheader">
            {column}
          </span>
        ))}
      </div>
      {children}
    </div>
  );
}

export function RubricRow({ children }: { children: ReactNode }) {
  return (
    <div className="table__row" role="row">
      {children}
    </div>
  );
}

export function RubricCell({ children, numeric, span, label }: { children: ReactNode; numeric?: boolean; span?: boolean; label?: string }) {
  return (
    <div className={cx("table__cell", numeric && "table__cell--num", span && "table__cell--span")} role="cell" data-label={label}>
      {children}
    </div>
  );
}

/* States */
export function EmptyState({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="state">
      <span className="state__icon" aria-hidden="true">{icon}</span>
      <h3 className="state__title">{title}</h3>
      {children && <p>{children}</p>}
    </div>
  );
}

export function LoadingState({ label }: { label: string }) {
  return (
    <div className="stack" role="status" aria-live="polite">
      <span className="sr-only">{label}</span>
      <div className="skeleton skeleton--block" />
      <div className="skeleton" style={{ width: "70%" }} />
      <div className="skeleton" style={{ width: "90%" }} />
      <div className="skeleton" style={{ width: "55%" }} />
    </div>
  );
}

export function Notice({ tone = "info", children }: { tone?: "info" | "error"; children: ReactNode }) {
  const Icon = tone === "error" ? TriangleAlert : Info;
  return (
    <div className={cx("notice", tone === "error" && "notice--error")} role={tone === "error" ? "alert" : "status"}>
      <Icon size={16} aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}
