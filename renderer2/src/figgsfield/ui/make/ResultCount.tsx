/* How many results one press of Generate makes. */
import type { KeyboardEvent } from "react";
import { Minus, Plus } from "lucide-react";
import { MAX_RESULTS } from "../../core/choices";
import "./make-bar.css";

export function ResultCount({ value, onChange }: { value: number; onChange(value: number): void }) {
  const keys: Record<string, number> = { ArrowUp: value + 1, ArrowRight: value + 1, ArrowDown: value - 1, ArrowLeft: value - 1, Home: 1, End: MAX_RESULTS };
  const onKeyDown = (e: KeyboardEvent) => {
    const next = keys[e.key];
    if (next === undefined) return;
    e.preventDefault();
    if (next >= 1 && next <= MAX_RESULTS) onChange(next);
  };
  const step = (by: 1 | -1, label: string, Icon: typeof Plus) => (
    <button type="button" tabIndex={-1} aria-label={label} title={label} disabled={by > 0 ? value >= MAX_RESULTS : value <= 1} onClick={() => onChange(value + by)}>
      <Icon size={14} />
    </button>
  );
  return (
    <div className="fg-results" role="group" aria-label={`Results, ${value} per press`}>
      {step(-1, "Fewer results", Minus)}
      <span role="spinbutton" tabIndex={0} aria-label="Results" aria-valuenow={value} aria-valuemin={1} aria-valuemax={MAX_RESULTS} aria-valuetext={`${value} of ${MAX_RESULTS}`} onKeyDown={onKeyDown}>
        <b>{value}</b>/{MAX_RESULTS}
      </span>
      {step(1, "More results", Plus)}
    </div>
  );
}
