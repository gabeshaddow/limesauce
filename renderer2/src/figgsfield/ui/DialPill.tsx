// One setting of a model: the pill in the prompt bar and what opens over it.
import { Clock, Scan } from "lucide-react";

import { dialHint, dialName, dialText } from "../core/dials";
import type { Dial } from "../core/kinds";
import { shapeSides } from "../core/labels";
import { Field, OptionList, Slider } from "./controls";
import { Popover } from "./popover";

/** Little drawing of a shape; four corners when the model picks one by itself. */
function Shape({ value }: { value: unknown }) {
  const drawn = shapeSides(value);
  if (!drawn) return <Scan size={16} aria-hidden="true" />;
  const [width, height] = drawn;
  return (
    <svg className="fg-shape" viewBox="-8 -8 16 16" aria-hidden="true">
      <rect x={-width / 2} y={-height / 2} width={width} height={height} rx="2" />
    </svg>
  );
}

/** One setting in the prompt bar: name for screen readers, value on the pill. */
export function DialPill({ name, value, open, onToggle }: { name: string; dial: Dial; value: unknown; open: boolean; onToggle(trigger: HTMLElement): void }) {
  const words = dialText(name, value);
  return (
    <button type="button" className="fg-pill" aria-label={`${dialName(name)}, ${words}`} aria-haspopup="dialog" aria-expanded={open} onClick={(event) => onToggle(event.currentTarget)}>
      {name === "aspectRatio" && <Shape value={value} />}
      {name === "duration" && <Clock size={16} aria-hidden="true" />}
      <span className="fg-pill-value">{words}</span>
    </button>
  );
}

/** What opens over it, frame included. It stays open after a choice, so several can be tried. */
export function DialPanel({ name, dial, value, onChange }: { name: string; dial: Dial; value: unknown; onChange(value: unknown): void }) {
  const label = dialName(name), hint = dialHint(name, dial);
  const words = (v: unknown) => dialText(name, v);
  if (dial.type === "enum") {
    return (
      <Popover label={label} width="list">
        <Field label={label} hint={hint}>
          <OptionList label={label} value={String(value ?? dial.default)} options={dial.values} text={words} lead={name === "aspectRatio" ? (v) => <Shape value={v} /> : undefined} onChange={onChange} />
        </Field>
      </Popover>
    );
  }
  const amount = typeof value === "number" ? value : dial.default;
  return (
    <Popover label={label} width="slider">
      <Field label={label} value={words(amount)} hint={hint}>
        <Slider label={label} value={amount} min={dial.min} max={dial.max} step={dial.step} text={words} onChange={onChange} />
      </Field>
    </Popover>
  );
}
