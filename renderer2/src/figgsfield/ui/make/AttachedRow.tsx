/* The attached files as small tiles over the prompt. */
import { useState } from "react";
import { Film, X } from "lucide-react";
import type { PickedInput } from "../../core/kinds";
import { SLOTS, slotWords } from "../../core/labels";
import { fixMediaUrl } from "../../../lib/mediaUrl";
import "./make-bar.css";

/** A picture that cannot be read leaves the plain tile, with its tag and its X. */
function Still({ url }: { url: string }) {
  const [src, setSrc] = useState(url);
  // The link may name the port of an earlier launch: the live one gets a try first.
  const failed = () => setSrc((now) => { const live = fixMediaUrl(now); return live === now ? "" : live; });
  return src ? <img src={src} alt="" draggable={false} onError={failed} /> : null;
}

export function AttachedRow({ items, onRemove }: { items: readonly PickedInput[]; onRemove(id: string): void }) {
  if (!items.length) return null;
  return (
    <ul className="fg-attached" aria-label="Attached files">
      {items.map(({ id, url, role }) => (
        <li key={id} className="fg-attached-file" title={SLOTS[role].name}>
          <span className="fg-attached-look">
            {SLOTS[role].holds === "video" ? <Film size={16} aria-hidden /> : <Still key={url} url={url} />}
            <span className="fg-attached-tag">{SLOTS[role].tag}</span>
          </span>
          <button type="button" className="fg-attached-off" aria-label={`Remove ${slotWords(role, 1)}`} title={`Remove ${slotWords(role, 1)}`} onClick={() => onRemove(id)}>
            <X size={12} />
          </button>
        </li>
      ))}
    </ul>
  );
}
