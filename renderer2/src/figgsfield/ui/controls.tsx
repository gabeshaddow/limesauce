// Buttons, hints and the parts of a settings panel. Everything on the page is put together from these.
import { useLayoutEffect, useRef, useState } from "react";
import type { ComponentPropsWithoutRef, CSSProperties, ReactNode } from "react";
import { Check } from "lucide-react";

import "./controls.css";

/** main: filled in the accent, 32 px. plain: solid neutral, 32 px. compact: plain at 28 px. small: quiet text button, 24 px. */
export type ButtonLook = "main" | "plain" | "compact" | "small";

const names = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(" ");

/** The class names of a look, for a link or a component that takes className. */
export function buttonClass(look: ButtonLook, extra?: string): string {
  return names("fg-button", `fg-button--${look}`, extra);
}

export function Button({ look = "plain", className, ...rest }: { look?: ButtonLook } & ComponentPropsWithoutRef<"button">) {
  return <button type="button" {...rest} className={buttonClass(look, className)} />;
}

/** Square button with one icon. The label is the accessible name; `title` defaults to it. */
export function IconButton({ label, size = 32, tone = "solid", danger, className, ...rest }: {
  label: string;
  /** 32 is the default. */
  size?: 24 | 28 | 32;
  /** plate: dark plate for use on a picture. solid: on a panel. bare: no box until pointed at. */
  tone?: "plate" | "solid" | "bare";
  /** Red on hover, for Delete. */
  danger?: boolean;
} & Omit<ComponentPropsWithoutRef<"button">, "aria-label">) {
  return (
    <button
      type="button"
      title={label}
      {...rest}
      aria-label={label}
      className={names("fg-icon-button", `fg-icon-button--${tone}`, size !== 32 && `fg-icon-button--${size}`, danger && "fg-icon-button--danger", className)}
    />
  );
}

/** Turning ring, 16 px by default. Pass a label only when nothing beside it says what is going on. */
export function Spinner({ size = 16, label }: { size?: number; label?: string }) {
  const said = label ? { role: "status", "aria-label": label } : { "aria-hidden": true };
  return <span className="fg-spinner" style={{ width: size, height: size }} {...said} />;
}

/** Puts the small hint bubble on its only child: 350 ms after pointing at it or focusing it by keyboard. `keys` is shown
 *  fainter after the text. It is decoration, the child needs its own accessible name. */
export function Tip({ text, keys, children }: { text: string; keys?: string; children: ReactNode }) {
  const box = useRef<HTMLSpanElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const [side, setSide] = useState<"start" | "middle" | "end">("middle");
  // Centred over the control, unless that would push it past the edge of the page.
  const place = () => {
    const at = box.current?.getBoundingClientRect();
    const room = box.current?.closest(".fg-root")?.getBoundingClientRect();
    if (!at || !room || !bubble.current) return;
    const over = (bubble.current.offsetWidth - at.width) / 2 + 8;
    setSide(at.left - over < room.left ? "start" : at.right + over > room.right ? "end" : "middle");
  };
  return (
    <span ref={box} className="fg-tip" onPointerEnter={place} onFocus={place}>
      {children}
      <span ref={bubble} className="fg-tip-bubble" data-side={side} aria-hidden="true">
        {text}
        {keys && <span className="fg-tip-keys">{keys}</span>}
      </span>
    </span>
  );
}

/** Label, current value and hint above a control in a settings panel. */
export function Field({ label, value, hint, children }: { label: string; value?: string; hint?: string | null; children: ReactNode }) {
  return (
    <div className="fg-field">
      <div className="fg-field-head">
        <span className="fg-field-name">{label}</span>
        {value !== undefined && <span className="fg-field-value">{value}</span>}
      </div>
      {hint && <p className="fg-field-hint">{hint}</p>}
      {children}
    </div>
  );
}

/** The rows of a choice. When it opens, the chosen row is in the middle. */
export function OptionList({ label, value, options, onChange, text, lead }: {
  label: string;
  value: string;
  options: readonly string[];
  onChange(value: string): void;
  /** Words for a row; the value itself without it. */
  text?(value: string): string;
  /** Drawing in front of a row. */
  lead?(value: string): ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const middle = (part: Element) => { const { top, height } = part.getBoundingClientRect(); return top + height / 2; };
    const chosen = list.current?.children[options.indexOf(value)];
    if (chosen) list.current!.scrollTop += middle(chosen) - middle(list.current!);
  }, []);
  return (
    <div ref={list} className="fg-opts fg-scrolls" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option} type="button" className="fg-opt" aria-pressed={option === value} onClick={() => onChange(option)}>
          {lead?.(option)}
          <span className="fg-opt-text">{text ? text(option) : option}</span>
          {option === value && <Check size={14} aria-hidden="true" />}
        </button>
      ))}
    </div>
  );
}

export function Slider({ label, value, min, max, step, text, onChange }: {
  label: string; value: number; min: number; max: number; step?: number; text(value: number): string; onChange(value: number): void;
}) {
  const filled = max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0;
  return (
    <input
      type="range"
      className="fg-slider"
      aria-label={label}
      aria-valuetext={text(value)}
      min={min}
      max={max}
      step={step ?? 1}
      value={value}
      style={{ "--fg-filled": filled } as CSSProperties}
      onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
    />
  );
}
