"use client";

import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Play, X } from "lucide-react";
import { SaveFile } from "../components/SaveFile";
import { usePoll } from '../lib/visibility';
import "./music.css";
import { cc, type ComfyProgress } from "../lib/api";
import { onHandoff } from "../lib/handoff";
import { sendSongToLyrics } from "../lib/lyricStudio";
import { onFileSent } from "../lib/sendFile";
import { type SendItem } from "../lib/sendTo";
import { SendTo } from "../components/SendTo";
import { MusicHead, XportTouch, useXport } from "../components/XportRoom";
import { AssetPicker } from "../components/AssetPicker";
import { RunAgain } from "../components/RunAgain";
import { MediaThumb } from "../components/MediaThumb";
import { PresetsBar } from "../components/PresetsBar";
import { NeedsSetup } from "../components/NeedsSetup";
import { cancelMessage, newStudioJobId } from "../lib/studioCancel";
import { addSongParts, fmtLength, PLAN_CHOICES, planWords, scoreFileName, trackIsInstrumental, type Plan } from "../lib/musicSong";

/** One entry of cc().musicHistory(): a song that was made, or a try that failed. */
interface SavedSong {
  id: string | null;
  ts: number;
  prompt: string;
  media: { url: string; type: string; filename: string }[];
  status: string;
  error?: string;
  seed?: number;
  settings?: { engine?: string; style?: string; lyrics?: string; instrumental?: boolean; plan?: string; seconds?: number; cover?: string | null; remixOf?: string | null } | null;
  /** The score it was sung from, and the file that keeps it. */
  abc?: string | null;
  abcFile?: string;
  scoreSource?: string | null;
  mode?: string;
  precision?: string;
  durationSec?: number;
  timings?: { score?: number; render?: number; total?: number };
  notes?: string[];
}

interface MusicStatus { ok: boolean; ready?: boolean; need?: 'engine' | 'model' | null; why?: string; model?: string | null; precision?: string | null; fallback?: boolean; cover?: boolean; maxSeconds?: number; defaultSeconds?: number; error?: string }

type MusicOrder = Omit<Parameters<NonNullable<ReturnType<typeof cc>["studioMusicGenerate"]>>[0], "jobId">;

/** What 'Remix this one' or an edited score carries into the next run. */
interface Reuse { from: SavedSong; abc: string; seed: number; edited: boolean }

/** "42s", or "3m 5s" from a minute on. */
function clockText(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return whole < 60 ? `${whole}s` : `${Math.floor(whole / 60)}m ${whole % 60}s`;
}
const songUrl = (song: SavedSong | null | undefined) => song?.media?.[0]?.url || null;

function trackTitle(t: SavedSong): string {
  return (t.settings?.style || t.prompt || "").replace(/\s*\[instrumental\]\s*$/i, "") || "Untitled";
}
/** A track for the Send to menu, with the words it was made with for Lyric videos. */
function trackItem(t: SavedSong): SendItem {
  const inst = trackIsInstrumental(t);
  return { type: "audio", url: t.media?.[0]?.url, title: trackTitle(t), song: { lyrics: inst ? "" : t.settings?.lyrics || "", title: t.settings?.style || "", instrumental: inst } };
}

/**
 * Music Generator: YuE2 on this PC. New song or Cover a song, Instrumental, song parts, length up
 * to 6 minutes, a plan choice, and every track keeps its score so it can be saved, edited or
 * remixed. Advanced sampling sits under More. One <audio> is the single player.
 */
export function MusicStudio({ choice }: { choice?: ReactNode }) {
  const ccApi = cc();

  const [tab, setTab] = useState<"new" | "cover">("new");
  const [style, setStyle] = useState("");
  const [lyrics, setLyrics] = useState("");
  const [instrumental, setInstrumental] = useState(false);
  const [seconds, setSeconds] = useState(150);
  const [plan, setPlan] = useState<Plan>("full");
  const [cover, setCover] = useState<{ file: string; title: string } | null>(null);
  const [more, setMore] = useState(false);
  const [seed, setSeed] = useState("");
  const [temperature, setTemperature] = useState(1.0);
  const [cfgScale, setCfgScale] = useState(1.0);
  const [topP, setTopP] = useState(0.95);
  const [model, setModel] = useState<"auto" | "int8">("auto");
  // 'Send to Music Generator' from the Home chat or the enhancer fills the style box.
  // Library > Remix also brings the lyrics, length and seed the track was made with.
  useEffect(() => onHandoff("music", (h) => {
    setStyle(h.text);
    const r = (h.settings || {}) as { lyrics?: string; instrumental?: boolean; seconds?: number | null; seed?: number | null };
    if (typeof r.lyrics === "string") setLyrics(r.lyrics);
    if (typeof r.instrumental === "boolean") setInstrumental(r.instrumental);
    if (typeof r.seconds === "number" && r.seconds > 0) setSeconds(r.seconds);
    if (r.seed != null && Number(r.seed) >= 0) { setSeed(String(r.seed)); setMore(true); }
  }), []);
  const [reuse, setReuse] = useState<Reuse | null>(null);
  // A song from a Send to menu becomes the song to cover. Nothing is made until the button is pressed.
  useEffect(() => onFileSent("cover", (f) => {
    setReuse(null); setTab("cover");
    setCover({ file: f, title: (f.split(/[\\/]/).pop() || f).replace(/\.[^.]+$/, "") });
  }), []);
  const [status, setStatus] = useState<MusicStatus | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<ComfyProgress | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const startedAt = useRef(0);
  // Id of the track in flight, so Cancel stops exactly that ComfyUI prompt.
  const jobRef = useRef<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const [tracks, setTracks] = useState<SavedSong[]>([]);
  const [current, setCurrent] = useState<SavedSong | null>(null);
  const [currentUrl, setCurrentUrl] = useState<string | null>(null);
  // Goes up by one each time the player should start; choosing the same song again counts too.
  const [plays, setPlays] = useState(0);
  const [showScore, setShowScore] = useState(false);
  const [scoreText, setScoreText] = useState("");
  const [drawn, setDrawn] = useState(40);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const styleRef = useRef<HTMLTextAreaElement | null>(null);

  /** Puts a song in the one player. */
  const load = useCallback((song: SavedSong, play: boolean) => {
    setCurrent(song);
    setCurrentUrl(songUrl(song));
    setShowScore(false);
    if (play && songUrl(song)) setPlays((n) => n + 1);
  }, []);

  /* On opening: the songs made before, and whether songs can be made at all. The newest song with a file
     waits in the player, paused. */
  useEffect(() => {
    let left = false;
    void ccApi.musicHistory?.().then((found) => {
      if (left || !Array.isArray(found)) return;
      const songs = found as SavedSong[];
      setTracks(songs);
      const newest = songs.find(songUrl);
      if (newest) load(newest, false);
    }, () => {});
    void ccApi.musicStatus?.().then((s) => { if (!left) setStatus(s as MusicStatus); }, () => {});
    return () => { left = true; };
  }, []);

  useEffect(() => { setScoreText(current?.abc || ""); }, [current?.id, current?.abc]);

  // Asked once a second while a song is made and this page is on screen. The start time is set by run(), so
  // looking at another page meanwhile does not turn the clock back.
  usePoll(() => {
    setElapsed((Date.now() - startedAt.current) / 1000);
    void ccApi.studioProgress?.().then(setProgress, () => {});
  }, 1000, busy);

  useEffect(() => {
    // The browser may refuse to start sound by itself; the player's own button is still there then.
    if (plays) void audioRef.current?.play().catch(() => {});
  }, [plays, currentUrl]);

  const run = useCallback(async (payload: MusicOrder) => {
    const jobId = newStudioJobId("music");
    jobRef.current = jobId;
    startedAt.current = Date.now();
    setElapsed(0);
    setProgress(null);
    setError(null);
    setBusy(true);
    try {
      const answer = await ccApi.studioMusicGenerate?.({ ...payload, jobId });
      if (answer?.ok && answer.record) {
        const song = answer.record as SavedSong;
        setTracks((older) => [song, ...older.filter((t) => t.id !== song.id)]);
        load(song, true);
        setReuse(null);
      } else {
        setError(answer?.cancelled ? "Cancelled. No track was made." : answer?.error || "The song did not work. Try again.");
      }
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      jobRef.current = null;
      setCancelling(false);
      setBusy(false);
    }
  }, [load]);

  const generate = useCallback(() => {
    const words = style.trim();
    const covering = tab === "cover";
    if (!words) return setError("Say what the song should sound like first.");
    if (covering && !cover && !reuse) return setError("Pick the song to cover first.");
    void run({
      style: words,
      lyrics: instrumental ? "" : lyrics.trim(),
      instrumental,
      seconds,
      plan: covering ? "melody" : plan,
      seed: reuse?.seed ?? (Number(seed) || 0),
      ...(reuse ? { abc: reuse.abc, remixOf: reuse.from.id } : covering ? { coverPath: cover?.file } : {}),
      ...(model === "int8" ? { model } : {}),
      ...(more ? { temperature, cfgScale, topP } : {}),
    });
  }, [style, lyrics, instrumental, seconds, plan, seed, tab, cover, reuse, more, temperature, cfgScale, topP, model, run]);

  const cancel = useCallback(async () => {
    const id = jobRef.current;
    if (!id || cancelling) return;
    setCancelling(true);
    const r = await ccApi.studioCancel?.(id);
    if (!r?.ok) { setCancelling(false); setError(cancelMessage(r)); }
  }, [cancelling]);

  const chooseSong = useCallback((song: SavedSong) => {
    if (songUrl(song)) load(song, true);
  }, [load]);

  /** Remix: same score and seed, a new style. Fills the form; the user changes the style and presses Remix. */
  const remix = useCallback((track: SavedSong, abc?: string) => {
    const score = abc ?? track.abc ?? "";
    if (!score || !track.seed) { setError("This track has no saved score, so it cannot be remixed. Tracks made from now on keep theirs."); return; }
    setReuse({ from: track, abc: score, seed: track.seed, edited: abc != null && abc !== track.abc });
    setInstrumental(trackIsInstrumental(track));
    if (track.settings?.lyrics && !trackIsInstrumental(track)) setLyrics(track.settings.lyrics);
    if (track.settings?.seconds) setSeconds(track.settings.seconds);
    setStyle(trackTitle(track));
    setError(null);
    window.setTimeout(() => { styleRef.current?.focus(); styleRef.current?.select(); }, 0);
  }, []);

  const { phase, step, max, etaSec } = progress ?? { phase: "idle", step: null, max: null, etaSec: null };
  const pct = phase === "sampling" && max != null ? progress?.pct ?? 0 : null;
  let phaseText = phase === "running" ? "Getting ready" : "Starting…";
  // The three stages are told apart by how many steps they have; composing counts 25 steps for a second of song.
  if (step != null && max != null) {
    if (max === 8192) phaseText = `Writing the notes, ${step} of up to ${max} notes and marks`;
    else if (max <= 64) phaseText = `Making the sound, step ${step} of ${max}`;
    else phaseText = `Composing the song, ${fmtLength(step / 25)} of up to ${fmtLength(max / 25)}`;
  }
  const eta = etaSec != null ? ` · ~${clockText(etaSec)} left` : "";
  const maxSec = status?.maxSeconds || 360;
  const coverMissing = status?.ok && status.cover === false;
  const notReady = status?.ok === true && status.ready === false;
  const curInst = trackIsInstrumental(current);
  const xp = useXport();

  return (
    <div className="mus" role="region" aria-label="Music studio" data-music-scroll>
      <div className="mus-inner">
        <MusicHead />
        {choice}

        {notReady && <NeedsSetup why={status?.why || "Making songs is not set up yet."} need={status?.need} onReady={() => { void ccApi.musicStatus?.().then((s) => setStatus(s as MusicStatus)).catch(() => {}); }} />}
        <PresetsBar panel="music" />
        <div className="mus-split">
        <div className="mus-col">
        <section className="card mus-card">
          <div className="subnav-track self-start" role="group" aria-label="What to make">
            <button type="button" aria-pressed={tab === "new"} className="subnav-pill" onClick={() => setTab("new")} disabled={busy}>New song</button>
            <button type="button" aria-pressed={tab === "cover"} className="subnav-pill" onClick={() => setTab("cover")} disabled={busy}>Cover a song</button>
          </div>

          {reuse && (
            <div className="mus-note" role="status">
              <span>
                {reuse.edited ? "Using your edited score" : "Remix"} of “{trackTitle(reuse.from)}”: same tune and seed ({reuse.seed}). Change the style below, then press {reuse.edited ? "Make it" : "Remix"}.
              </span>
              <button type="button" className="btn btn-ghost btn-sm btn-icon" onClick={() => setReuse(null)} aria-label="Stop remixing" title="Stop remixing"><X size={14} aria-hidden="true" /></button>
            </div>
          )}

          {tab === "cover" && !reuse && (
            <div className="mus-cover">
              {coverMissing ? (
                <p className="mus-help">This needs one more download: sheetsage2_bf16.safetensors. New song works now.</p>
              ) : (
                <>
                  <p className="mus-help">Pick a song. Get the same tune in a new style.</p>
                  <div className="mus-cover-row">
                    <AssetPicker types={["audio"]} label={cover ? "Pick another song" : "Pick a song"} title="Song to cover" onPick={(a) => a[0] && setCover({ file: a[0].file, title: a[0].title || a[0].file })} className="btn btn-sm" />
                    <span className="mus-cover-name" title={cover?.file}>{cover ? cover.title : "No song picked yet"}</span>
                  </div>
                </>
              )}
            </div>
          )}

          <div className="mus-field">
          <label className="field-label" htmlFor="mus-style">
            What should it sound like?
          </label>
          <textarea
            id="mus-style"
            ref={styleRef}
            className="input mus-input"
            rows={2}
            placeholder="Slow jazz, rainy night, soft piano"
            value={style}
            onChange={(e) => setStyle(e.target.value)}
            disabled={busy}
          />
          </div>

          <label className="mus-check">
            <input type="checkbox" checked={instrumental} onChange={(e) => setInstrumental(e.target.checked)} disabled={busy} />
            <span>
              No singing, just music
            </span>
          </label>

          {!instrumental && (
            <div className="mus-field">
              <div className="mus-labelrow">
                <label className="field-label" htmlFor="mus-lyrics">
                  Words to sing <span className="mus-opt">leave empty and it may make up its own</span>
                </label>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLyrics((l) => addSongParts(l))} disabled={busy}>
                  Add verse and chorus
                </button>
              </div>
              <textarea
                id="mus-lyrics"
                className="input mus-input"
                rows={6}
                placeholder={"[Verse]\nStreetlights shimmer on the pavement\n\n[Chorus]\nStay with me until the morning"}
                value={lyrics}
                onChange={(e) => setLyrics(e.target.value)}
                disabled={busy}
              />
            </div>
          )}

          <div className="mus-field">
            <label className="field-label" htmlFor="mus-len">
              How long · up to {fmtLength(seconds)}
            </label>
            <input id="mus-len" className="mus-range" type="range" min={30} max={maxSec} step={10} value={seconds} onChange={(e) => setSeconds(Number(e.target.value))} disabled={busy} />
            <span className="mus-help">Most songs are 2 to 4 minutes.</span>
          </div>

          <button type="button" className="btn btn-ghost btn-sm mus-more" onClick={() => setMore((m) => !m)} aria-expanded={more}>
            {more ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />} More
          </button>
          {more && (
            <div className="mus-moregrid">
              {tab === "new" && !reuse && (
                <div className="mus-field">
                  <span className="field-label">How to start</span>
                  <div className="mus-plans" role="radiogroup" aria-label="How the song is planned">
                    {PLAN_CHOICES.map((c) => (
                      <button key={c.id} type="button" role="radio" aria-checked={plan === c.id} className="btn btn-sm" onClick={() => setPlan(c.id)} disabled={busy} title={c.says}>
                        {c.label}
                      </button>
                    ))}
                  </div>
                  <span className="mus-help">
                    {PLAN_CHOICES.find((c) => c.id === plan)?.says}
                    {instrumental && plan === "off" ? " With no singing it uses Melody and chords." : ""}
                  </span>
                </div>
              )}
              <label className="mus-field">
                <span className="field-label">Seed (same number, same song)</span>
                <input className="input mus-input" type="number" inputMode="numeric" placeholder="random" value={reuse ? String(reuse.seed) : seed} onChange={(e) => setSeed(e.target.value)} disabled={busy || !!reuse} />
              </label>
              <label className="mus-field">
                <span className="field-label">Wildness · {temperature.toFixed(2)}</span>
                <input className="mus-range" type="range" min={0.6} max={1.4} step={0.05} value={temperature} onChange={(e) => setTemperature(Number(e.target.value))} disabled={busy} />
              </label>
              <label className="mus-field">
                <span className="field-label">Stick to my words · {cfgScale.toFixed(2)}</span>
                <input className="mus-range" type="range" min={1} max={2} step={0.05} value={cfgScale} onChange={(e) => setCfgScale(Number(e.target.value))} disabled={busy} />
              </label>
              <label className="mus-field">
                <span className="field-label">Surprise notes · {topP.toFixed(2)}</span>
                <input className="mus-range" type="range" min={0.8} max={1} step={0.01} value={topP} onChange={(e) => setTopP(Number(e.target.value))} disabled={busy} />
              </label>
              <label className="mus-field">
                <span className="field-label">Brain</span>
                <select className="input mus-input" value={model} onChange={(e) => setModel(e.target.value as "auto" | "int8")} disabled={busy}>
                  <option value="auto">Best quality</option>
                  <option value="int8">Smaller, for a busy PC</option>
                </select>
              </label>
              <span className="mus-help">Normal: wildness 1.00, my words 1.00, surprise notes 0.95. These three count only while More is open.</span>
            </div>
          )}

          <button type="button" className="btn btn-accent mus-generate" disabled={busy || notReady || !style.trim() || (tab === "cover" && !cover && !reuse) || (tab === "cover" && coverMissing && !reuse)} onClick={generate}>
            {busy ? "Making it…" : reuse ? (reuse.edited ? "Make it with this score" : "Remix") : tab === "cover" ? "Make the cover" : "Make the song"}
          </button>
          {!busy && notReady && <span className="mus-help">Finish the setup at the top first.</span>}
        </section>

        {busy && (
          <div className="mus-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined} aria-busy="true">
            <div className="mus-progress-track">
              <div className={pct != null ? "mus-progress-fill" : "mus-progress-fill mus-progress-fill--indeterminate"} style={pct != null ? { width: `${pct}%` } : undefined} />
            </div>
            <div className="mus-progress-text">
              {phaseText}
              {eta} · {clockText(elapsed)}
            </div>
            <button type="button" className="btn btn-sm self-start" onClick={() => void cancel()} disabled={cancelling} aria-label="Cancel this track">
              {cancelling ? "Cancelling…" : "Cancel"}
            </button>
          </div>
        )}

        {error && (
          <div className="mus-error" role="alert">
            {error}
          </div>
        )}

        </div>
        <div className="mus-col">
        {currentUrl && current && (
          <section className="card mus-card">
            <div className="mus-now-head">
              <span className="ui-caps">Now playing</span>
              <SaveFile className="btn btn-ghost btn-sm" url={currentUrl} name={current.media[0]?.filename || "track.mp3"}>Download</SaveFile>
            </div>
            {/* The track's own picture of its sound (or its cover art), made once from the real file. */}
            <MediaThumb file={currentUrl} kind="audio" alt={"Sound wave of " + trackTitle(current)} width={720} className="mus-now-wave" />
            <audio key={currentUrl} ref={audioRef} src={currentUrl} controls className="mus-audio" />
            <p className="mus-now-style">{trackTitle(current)}</p>
            <p className="mus-meta">
              {[
                curInst ? "instrumental" : "with vocals",
                current.durationSec ? fmtLength(current.durationSec) + " long" : "",
                planWords(current.settings?.plan) ? "plan: " + planWords(current.settings?.plan) : "",
                current.precision === "int8" ? "smaller model" : "",
                current.seed ? "seed " + current.seed : "",
                current.timings?.total ? "made in " + clockText(current.timings.total) : "",
              ].filter(Boolean).join(" · ")}
            </p>
            {current.notes?.length ? <p className="mus-help">{current.notes.join(" ")}</p> : null}
            <div className="mus-actions">
              <button type="button" className="btn btn-sm" onClick={() => setShowScore((s) => !s)} disabled={!current.abc} title={current.abc ? "The notes it played, as a score" : "This track was made without a score"}>
                {showScore ? "Hide score" : "Show score"}
              </button>
              <SaveFile className="btn btn-sm" text={current.abc || ""} name={scoreFileName(current.media?.[0]?.filename)} label="Save score" disabled={!current.abc}>Save score</SaveFile>
              <button type="button" className="btn btn-sm" onClick={() => { remix(current); setTab("new"); }} disabled={!current.abc || busy}>Remix this one</button>
              {current.id && <RunAgain target={{ panel: "music", id: current.id }} seed={current.seed ?? null} title={"Music: " + (current.settings?.style || "song")} />}
            </div>
            {showScore && current.abc && (
              <div className="mus-score">
                <span className="mus-help">
                  These are the notes. Change them, then press Use this score. Saved as {scoreFileName(current.media?.[0]?.filename)}.
                </span>
                <textarea className="input mus-input mus-input--score" rows={12} spellCheck={false} value={scoreText} onChange={(e) => setScoreText(e.target.value)} aria-label="Score in ABC" />
                <div className="mus-actions">
                  <button type="button" className="btn btn-sm" onClick={() => { remix(current, scoreText); setTab("new"); }} disabled={busy || !scoreText.trim()}>Use this score</button>
                  <SaveFile className="btn btn-sm" text={scoreText} name={scoreFileName(current.media?.[0]?.filename)} label="Save this score" disabled={!scoreText.trim()}>Save this score</SaveFile>
                  {scoreText !== current.abc && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setScoreText(current.abc || "")}>Undo my edits</button>}
                </div>
              </div>
            )}
            {current.media?.[0]?.filename ? (
              <div className="mus-actions" data-lyric-handoff>
                <button type="button" className="btn btn-sm" title={curInst ? "Opens Lyric videos with this song" : "Opens Lyric videos with this song and its words"}
                  onClick={() => { sendSongToLyrics({ musicFile: current.media[0].filename, lyrics: curInst ? "" : current.settings?.lyrics || "", title: current.settings?.style || "", instrumental: curInst }); window.location.hash = "#/lyrics"; }}>
                  {curInst ? "Make a music video" : "Make a lyric video"}
                </button>
                <SendTo item={trackItem(current)} />
              </div>
            ) : null}
            {current.media?.[0]?.filename ? <XportTouch dismissed={xp.dismissed} onDismiss={xp.dismiss} /> : null}
          </section>
        )}

        <section className="mus-history">
          <h2 className="section-title">Your songs</h2>
          {tracks.length === 0 ? (
            <p className="mus-empty">No songs yet. Your first one shows up here.</p>
          ) : (
            <ul className="mus-list">
              {tracks.slice(0, drawn).map((track, i) => {
                const key = track.id ?? `${track.ts}-${i}`;
                const active = current?.id != null && current.id === track.id;
                const inst = trackIsInstrumental(track);
                return (
                  <li key={key} className="mus-row-item" data-active={active || undefined}>
                    <button type="button" className="btn btn-sm btn-icon" aria-label="Play track" title="Play" onClick={() => chooseSong(track)}>
                      {active && currentUrl ? (
                        <span className="mus-eq" aria-hidden>
                          <i /><i /><i />
                        </span>
                      ) : (
                        <Play size={14} aria-hidden="true" />
                      )}
                    </button>
                    <MediaThumb file={track.media?.[0]?.url} kind="audio" alt="" width={160} label={false} className="mus-row-wave" />
                    <span className="mus-row-style" title={trackTitle(track)}>
                      {trackTitle(track)}
                    </span>
                    {inst && <span className="chip">Instrumental</span>}
                    {track.abc && <span className="chip">Score</span>}
                    {track.durationSec ? <span className="mus-row-time">{fmtLength(track.durationSec)}</span> : null}
                    <span className="mus-row-time">{new Date(track.ts).toLocaleDateString()}</span>
                    {track.abc && (
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => { remix(track); setTab("new"); }} disabled={busy} aria-label="Remix this track">Remix</button>
                    )}
                    <SendTo iconOnly className="btn btn-ghost btn-sm btn-icon" item={trackItem(track)} />
                    <SaveFile className="btn btn-ghost btn-sm btn-icon" url={songUrl(track)} name={track.media?.[0]?.filename || "track.mp3"} label="Download track" />
                  </li>
                );
              })}
            </ul>
          )}
          {tracks.length > drawn && <button type="button" className="btn btn-sm self-start" onClick={() => setDrawn((n) => n + 40)} data-tracks-older>Show older ({tracks.length - drawn})</button>}
        </section>
        </div>
        </div>

      </div>
    </div>
  );
}
