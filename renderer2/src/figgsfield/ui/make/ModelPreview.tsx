import { useEffect, useRef, useState } from "react";
import { LazyVideo } from "../../../components/LazyVideo";
import { makesLine, previewCredit, type ModelCard } from "../../../lib/modelCards";
import type { PickerCard } from "./modelCards";

/* The first frame of a video that has no saved still, drawn by the video itself
   and copied once onto the soft backdrop. Nothing plays here. */
function FirstFrame({ src, onSize, onError }: { src: string; onSize: (w: number, h: number) => void; onError: () => void }) {
  const back = useRef<HTMLCanvasElement>(null);
  return (
    <>
      <canvas ref={back} className="fg-mp-back" width={64} height={64} aria-hidden />
      <video
        className="fg-mp-media"
        src={`${src}#t=0.1`}
        muted
        playsInline
        preload="auto"
        aria-hidden tabIndex={-1}
        onLoadedMetadata={(e) => onSize(e.currentTarget.videoWidth, e.currentTarget.videoHeight)}
        onLoadedData={(e) => back.current?.getContext("2d")?.drawImage(e.currentTarget, 0, 0, 64, 64)}
        onSeeked={(e) => back.current?.getContext("2d")?.drawImage(e.currentTarget, 0, 0, 64, 64)}
        onError={onError}
      />
    </>
  );
}

/* The whole picture is always shown. Whatever room is left around it is filled
   by a blurred, enlarged copy of the same picture, so no head is ever cut off. */
export function ModelPreview({ card, active, big }: { card: PickerCard; active: boolean; big?: boolean }) {
  const p = card.preview;
  const [failed, setFailed] = useState(false);
  const [stillFailed, setStillFailed] = useState(false);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => { // another picture starts clean
    setFailed(false);
    setStillFailed(false);
  }, [p?.url]);
  const cls = `fg-mp-thumb${big ? " fg-mp-thumb--big" : ""}`;
  if (!p || failed) {
    return (
      <span className={`${cls} fg-mp-thumb--empty`} data-preview-state={failed ? "failed" : card.loading ? "loading" : "none"}>
        <span className="fg-mp-empty-makes">{makesLine(card)}</span>
        <span>{failed ? "Its picture could not be opened" : card.loading ? "Getting its picture" : "No example picture yet"}</span>
      </span>
    );
  }
  const w = p.width || size?.w;
  const h = p.height || size?.h;
  const onSize = (nw: number, nh: number) => nw > 0 && nh > 0 && setSize({ w: nw, h: nh });
  /* Tiles use the small saved still (sharp enough, quick to open); the detail panel shows the full picture. */
  const still = stillFailed ? undefined : p.thumbnailUrl;
  const img = p.type === "image" ? (big ? p.url : still || p.url) : still;
  return (
    <span className={cls} style={big && w && h ? { aspectRatio: `${w} / ${h}` } : undefined}>
      {img && (
        <>
          <img className="fg-mp-back" src={still || img} alt="" aria-hidden loading="lazy" decoding="async" onError={() => (still ? setStillFailed(true) : setFailed(true))} />
          <img
            key={img}
            className="fg-mp-media"
            src={img}
            alt=""
            loading="lazy"
            decoding="async"
            onLoad={(e) => onSize(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)}
            onError={() => (img === still ? setStillFailed(true) : setFailed(true))}
          />
        </>
      )}
      {p.type === "video" && !img && <FirstFrame src={p.url} onSize={onSize} onError={() => setFailed(true)} />}
      {p.type === "video" && (
        <LazyVideo className="fg-mp-media" src={p.url} poster={still} playOnHover active={active} label={`Example for ${card.title}`} onError={() => setFailed(true)} />
      )}
    </span>
  );
}

/* A picture that is not the creator's says so on its tile too, under the picture. */
export function PictureCredit({ card }: { card: ModelCard }) {
  const credit = previewCredit(card);
  if (!credit || credit.from === "creator") return null;
  return <span className="fg-mp-from">{credit.from === "own" ? "Picture: your own render" : "Picture: from the model’s page"}</span>;
}
