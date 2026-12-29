// Change a picture by typing: say what should be different and Qwen-Image 2.1 makes a new picture on this PC.
// The original stays as it is. Opening the box starts nothing; only the button (or Ctrl+Enter) does.
import { useState } from "react";

import { BeforeAfter } from "../../../components/BeforeAfter";
import { Sparkles } from "lucide-react";
import { buttonClass } from "../controls";
import "./viewer.css";

export const CHANGE_MISSING = "Changing a picture needs Qwen-Image 2.1, and it is not ready on this PC. Look in Models.";

export function ChangePicture({ available, initialText = "", fromOriginal = false, onStart }: { available: boolean; initialText?: string; fromOriginal?: boolean; onStart: (text: string) => void }) {
  const [text, setText] = useState(initialText);
  const words = text.trim();
  const start = () => {
    if (words) onStart(words);
  };
  return (
    <section className="fg-part" data-testid="change-picture">
      <h3 className="fg-caps">{fromOriginal ? "Change the original again" : "Change this picture"}</h3>
      {available ? (
        <>
          <textarea
            className="fg-change-box"
            rows={3}
            maxLength={1000}
            aria-label="What should be different"
            placeholder="Say what should be different. For example: make it night, with warm light in the windows"
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
              event.preventDefault();
              start();
            }}
          />
          <div>
            <button type="button" className={buttonClass("plain")} disabled={!words} onClick={start}>
              <Sparkles size={14} />
              Make the change
            </button>
          </div>
          <p className="fg-small-note">
            {fromOriginal ? "Starts from the original shown under Changed from, not from this result." : "You get a new picture. This one stays as it is."} Takes about 10 to 20 seconds once the model is loaded, the first one takes longer.
          </p>
          <p className="fg-small-note">Made on this PC with Qwen-Image 2.1, licensed for non-commercial use.</p>
        </>
      ) : (
        <p className="fg-small-note">{CHANGE_MISSING}</p>
      )}
    </section>
  );
}

/** What a changed picture was made from. A file that is gone says so instead of showing a broken picture. */
export function ChangedFrom({ before, after, width, height, onOpen }: { before?: string; after?: string; width?: number; height?: number; onOpen?: () => void }) {
  const [gone, setGone] = useState(false);
  const there = !!before && !gone;
  return (
    <section className="fg-part" data-testid="changed-from">
      <h3 className="fg-caps">Changed from</h3>
      {there && <img src={before} alt="" hidden onError={() => setGone(true)} />}
      {there && after && (
        <div className="fg-changed-pair">
          <BeforeAfter before={before} after={after} outW={width} outH={height} label="Before and after" />
        </div>
      )}
      {there && onOpen && (
        <div>
          <button type="button" className={buttonClass("plain")} onClick={onOpen}>
            Open the original
          </button>
        </div>
      )}
      {!there && <p className="fg-small-note">The original picture is not here any more.</p>}
    </section>
  );
}
