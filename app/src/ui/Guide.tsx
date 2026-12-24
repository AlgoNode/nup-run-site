// The shared pieces of the Validator guides: one question per step, a line under every button that says what it does
// and why, and what happens when something goes wrong.
import { type ReactNode, useEffect, useRef } from 'react'

export type Pair = [string, ReactNode]

export function Guide({
  title,
  steps,
  at,
  heading,
  onClose,
  onBack,
  backNote,
  children,
}: {
  title: string
  steps: string[]
  at: number
  /** The question or statement this step is about. */
  heading: string
  onClose: () => void
  onBack?: () => void
  backNote?: string
  children: ReactNode
}) {
  const h = useRef<HTMLHeadingElement>(null)
  const first = useRef(true)
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new step moves focus and the page to its heading
  useEffect(() => {
    if (first.current) first.current = false
    else h.current?.focus({ preventScroll: true })
    scrollTo({ top: 0 })
  }, [at])
  return (
    <div className="guide">
      <div className="guide-head">
        <h1>{title}</h1>
        <button type="button" className="btn" onClick={onClose}>
          Leave this guide
        </button>
      </div>
      <p className="hint guide-count">
        Step {at + 1} of {steps.length}
      </p>
      <ol className="guide-steps">
        {steps.map((s, i) => (
          <li key={s} aria-current={i === at ? 'step' : undefined} className={i < at ? 'past' : undefined}>
            {s}
          </li>
        ))}
      </ol>
      <section className="panel guide-step">
        <h2 ref={h} tabIndex={-1}>
          {heading}
        </h2>
        {children}
        {onBack && <Act label="Back" note={backNote ?? 'Goes one step back. Nothing is sent.'} onClick={onBack} />}
      </section>
    </div>
  )
}

/** One button and, beside it, what it does. */
export function Act({
  label,
  note,
  onClick,
  primary,
  disabled,
}: {
  label: string
  note: ReactNode
  onClick: () => void
  primary?: boolean
  disabled?: boolean
}) {
  return (
    <div className="act">
      <button type="button" className={primary ? 'btn btn-primary' : 'btn'} disabled={disabled} onClick={onClick}>
        {label}
      </button>
      <span>{note}</span>
    </div>
  )
}

/** A button that opens a file, with its explanation. */
export function FileAct({
  label,
  note,
  accept,
  disabled,
  onFile,
}: {
  label: string
  note: string
  accept?: string
  disabled?: boolean
  onFile: (f: File) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <Act label={label} note={note} disabled={disabled} onClick={() => input.current?.click()} />
      <input
        ref={input}
        type="file"
        hidden
        accept={accept}
        aria-label={label}
        onChange={(ev) => {
          const f = ev.target.files?.[0]
          ev.target.value = ''
          if (f) onFile(f)
        }}
      />
    </>
  )
}

export interface Option<T> {
  value: T
  title: ReactNode
  note: ReactNode
  disabled?: boolean
}
export function Choice<T extends string | number>({
  legend,
  options,
  value,
  onChange,
}: {
  legend: string
  options: Option<T>[]
  value: T | null
  onChange: (v: T) => void
}) {
  return (
    <fieldset className="choice">
      <legend>{legend}</legend>
      {options.map((o) => (
        <label key={o.value}>
          <input
            type="radio"
            name={legend}
            checked={value === o.value}
            disabled={o.disabled}
            onChange={() => onChange(o.value)}
          />
          <span>
            <strong>{o.title}</strong>
            <span>{o.note}</span>
          </span>
        </label>
      ))}
    </fieldset>
  )
}

export function Facts({ rows }: { rows: Pair[] }) {
  return (
    <dl className="facts">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  )
}

export function Trouble({ title = 'What if something goes wrong?', rows }: { title?: string; rows: Pair[] }) {
  return (
    <section className="trouble">
      <h3>{title}</h3>
      <dl>
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

/** The whole idea in three steps; on the Validator page and at the start of the setup guide. */
export function HowItWorks() {
  return (
    <ol className="flow">
      <li>
        <strong>Governors approve</strong>
        More than half of them must agree on the exact files of a new Algorand version.
      </li>
      <li>
        <strong>You book a time</strong>
        You sign the booking with your booking key. Without a booking, nothing is installed.
      </li>
      <li>
        <strong>Your node installs</strong>
        NodeUp on your node checks every file against the approval, then restarts the node in the time you booked.
      </li>
    </ol>
  )
}
