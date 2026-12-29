// The prompt builder: picks and an idea become one prompt. The list in taste.json, its words and the rules here come from
// "taste", a free prompt site by the maker of LimeSauce, made shorter for models on this PC:
// one shot, no picture tags, and film colors as words, since a small model may paint a color code as letters.
import type { MakeKind } from "./kinds.ts";
import { pageText } from "./storage.ts";
import type { TextBox } from "./storage.ts";
import list from "./taste.json" with { type: "json" };

export type TasteStep = "style" | "genre" | "era" | "camera" | "color" | "tempo" | "size" | "angle" | "layout" | "lens" | "focus" | "move" | "light";
export interface TasteItem {
  id: string;
  step: TasteStep;
  group: string;
  title: string;
  /** What goes in the prompt after the name. */
  text: string;
  /** Under public/taste. Film colors have none: they show their colors. */
  img?: string;
  /** Three moments side by side in one picture. */
  strip?: boolean;
  /** Only means something in a video. */
  motion?: boolean;
  colors?: string[];
}
export type TastePicks = Partial<Record<TasteStep, string>>;

export const TASTE = list as TasteItem[];
const byId = new Map(TASTE.map((item) => [item.id, item]));
export const tasteItem = (id: string | undefined): TasteItem | undefined => (id ? byId.get(id) : undefined);

interface StepInfo { name: string; ask: string; video?: boolean }
/** In the order they are shown. */
export const TASTE_STEPS: Readonly<Record<TasteStep, StepInfo>> = {
  style: { name: "Style", ask: "What should it look like?" },
  color: { name: "Colors", ask: "Borrow the colors of a film" },
  light: { name: "Light", ask: "Where does the light come from?" },
  size: { name: "Shot size", ask: "How much do we see?" },
  angle: { name: "Camera angle", ask: "Where is the camera?" },
  move: { name: "Camera move", ask: "How does the camera move?", video: true },
  layout: { name: "Layout", ask: "How is the picture arranged?" },
  lens: { name: "Lens", ask: "Which lens?" },
  focus: { name: "Focus", ask: "What is sharp, and what is soft?" },
  camera: { name: "Filmed on", ask: "Which camera or film?" },
  genre: { name: "Genre", ask: "What kind of film?" },
  era: { name: "Era", ask: "Which years?" },
  tempo: { name: "Pace", ask: "How fast does it feel?", video: true },
};
const ALL_STEPS = Object.keys(TASTE_STEPS) as TasteStep[];
/** A start picture already holds the look, the place and the light, so only movement is left to say. */
export const stepsFor = (kind: MakeKind, startPicture = false): TasteStep[] =>
  startPicture ? ["move", "tempo"] : ALL_STEPS.filter((step) => kind === "video" || !TASTE_STEPS[step].video);
export const itemsFor = (kind: MakeKind, steps: readonly TasteStep[]): TasteItem[] =>
  TASTE.filter((item) => steps.includes(item.step) && (kind === "video" || !item.motion));

/** Every word has to be somewhere in the name, the group, the step or the text. */
export function searchTaste(items: readonly TasteItem[], query: string): TasteItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const inName = (item: TasteItem) => (words.every((word) => item.title.toLowerCase().includes(word)) ? 0 : 1);
  return items
    .filter((item) => {
      const text = `${item.title} ${item.group} ${TASTE_STEPS[item.step].name} ${item.text}`.toLowerCase();
      return words.every((word) => text.includes(word));
    })
    .sort((a, b) => inName(a) - inName(b));
}

export interface TasteStart { name: string; line: string; cover: string; picks: TastePicks }
/** Ready sets of picks. What only works in a video is left out of a picture. */
export const TASTE_STARTS: readonly TasteStart[] = [
  { name: "One portrait", line: "Soft window light, close and calm.", cover: "shot-170", picks: { style: "art-121", camera: "shot-269", size: "shot-007", angle: "shot-016", lens: "shot-285", focus: "shot-136", light: "shot-170" } },
  { name: "Night drive", line: "Neon and headlights after dark.", cover: "shot-310", picks: { genre: "shot-315", camera: "shot-251", color: "shot-395", tempo: "shot-326", size: "shot-002", move: "shot-181", light: "shot-310" } },
  { name: "Big landscape", line: "A small person in a huge place.", cover: "shot-001", picks: { style: "art-121", genre: "shot-320", camera: "shot-255", color: "shot-332", tempo: "shot-326", size: "shot-001", move: "shot-101", light: "shot-303" } },
  { name: "Product ad", line: "One product, slow camera, clean light.", cover: "shot-201", picks: { camera: "shot-269", tempo: "shot-326", layout: "shot-201", move: "shot-093", focus: "shot-136", light: "shot-171" } },
  { name: "Home video", line: "A 1990s family tape, shaky and warm.", cover: "shot-264", picks: { era: "shot-323", camera: "shot-264", tempo: "shot-329", size: "shot-006", angle: "shot-016", move: "shot-104", light: "shot-170" } },
  { name: "Talking to camera", line: "A phone look, straight to the viewer.", cover: "shot-045", picks: { style: "art-122", camera: "shot-272", size: "shot-007", angle: "shot-016", layout: "shot-045", light: "shot-170" } },
];

// ---- the words
const dot = (text: string) => { const t = text.trim().replace(/\s+/g, " "); return !t || /[.!?…。！？]["”']?$/.test(t) ? t : `${t}.`; };
const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** What every prompt starts with. */
const lead = (idea: string) => cap(dot(idea));
/** Models know these names, so they need no explanation. */
const KNOWN = /^shot-(01[6-9]|28[1-7])$/;
const label = (item: TasteItem) => item.title.replace(/ \([A-Z]{2,4}\)$/, "");
const spell = (item: TasteItem) => {
  if (item.colors) return dot(item.text);
  if (KNOWN.test(item.id)) return `${label(item)}${/^\d/.test(item.title) ? " lens" : ""}.`;
  return `${label(item)}. ${dot(cap(item.text))}`;
};

/** Where the frame starts and stops: for a person, and for anything else. */
const EDGE: Record<string, [person: string, thing: string]> = {
  "shot-001": ["The figure is small, and the place fills the frame.", "The place fills the frame."],
  "shot-002": ["The whole figure is in the frame, with open space above the head and below the feet.", "The whole scene fits in the frame, with open space around it."],
  "shot-003": ["The whole figure is in the frame, from just above the head to just below the feet.", "The whole subject is in the frame, with a little space around it."],
  "shot-004": ["The frame runs from just above the head to the knees.", "The subject fills about two thirds of the height."],
  "shot-005": ["The frame runs from just above the head to mid-thigh.", "The subject fills about three quarters of the height."],
  "shot-006": ["The frame runs from just above the head to the waist.", "The subject is large, with some space around it."],
  "shot-007": ["The frame runs from the top of the head to the middle of the chest.", "The subject is large and close, with a thin space around it."],
  "shot-008": ["The frame runs from the top of the hair to the collar.", "The main detail fills the frame."],
  "shot-009": ["Both eyes fill the width of the frame.", "One small part of the subject fills the frame from edge to edge."],
};
const ANIMALS = "dog|puppy|cat|kitten|fox|wolf|bear|lion|tiger|horse|cow|pig|sheep|goat|rabbit|mouse|monkey|elephant|bird|owl|duck|chicken|fish|frog|dragon|panda|penguin|deer|turtle|snake|whale|dolphin|shark|octopus|animal";
const ANIMAL = new RegExp(String.raw`\b(?:${ANIMALS})(?:s|es)?\b`, "i");
/** "a model train", "a king size bed", "a baby elephant": the first word is no person here. */
const NOT_PERSON = new RegExp(String.raw`\b(?:model|king|queen|baby|mother|father|boy|girl|police|child)[ -](?:train|car|plane|airplane|ship|boat|rocket|house|kit|city|size|sized|bed|crab|bee|bottle|${ANIMALS})s?\b`, "gi");
const PEOPLE = "persons?|people|boys?|girls?|guys?|lady|ladies|gentlem[ae]n|child|children|kids?|toddlers?|teens?|teenagers?|bab(?:y|ies)|couples?|famil(?:y|ies)|crowd|(?:grand)?(?:mother|father)s?|grand(?:ma|pa)s?|mom|mum|dad|parents?|sisters?|brothers?|sons?|daughters?|chefs?|cooks?|bakers?|baristas?|waiters?|waitress(?:es)?|bartenders?|drivers?|pilots?|astronauts?|doctors?|nurses?|teachers?|students?|scientists?|soldiers?|farmers?|workers?|cowboys?|cowgirls?|musicians?|drummers?|guitarists?|pianists?|violinists?|djs?|presenters?|hosts?|travell?ers?|tourists?|hikers?|climbers?|surfers?|skaters?|skateboarders?|cyclists?|bikers?|riders?|swimmers?|athletes?|boxers?|runners?|hero(?:es)?|singers?|rappers?|artists?|painters?|dancers?|ballerinas?|actors?|actress(?:es)?|models?|brides?|grooms?|warriors?|knights?|samurai|ninjas?|pirates?|kings?|queens?|princes?|princess(?:es)?|witch(?:es)?|wizards?|detectives?|monks?|nuns?";
/** Also businessman, fisherman, policewoman; not specimen or snowman. */
const NOUN = new RegExp(String.raw`\b(?:${PEOPLE}|(?!(?:speci|o|abdo|ra|regi|acu|sta|hy)men\b|(?:ger|ro|otto|cai|talis|dober|snow)m[ae]n)\w*m[ae]n)\b`, "i");
const PRONOUN = /\b(friends?|he|she|him|his|hers?|me|my|i|we|someone|somebody)\b/i;
/** Who the picture is about: the one that comes first. "A woman walks her dog" is a person, "a fox and his friends" is not. */
export function aboutPerson(idea: string): boolean {
  const text = idea.replace(NOT_PERSON, (match) => (ANIMAL.test(match) ? match.replace(/^\w+[ -]/, "") : " "));
  const person = text.search(NOUN), animal = text.search(ANIMAL);
  if (animal < 0) return person >= 0 || PRONOUN.test(text);
  return person >= 0 && person < animal;
}
const size = (item: TasteItem, idea: string) => {
  const edge = EDGE[item.id];
  return edge ? `${label(item)}. ${edge[aboutPerson(idea) ? 0 : 1]}` : spell(item);
};

export interface TasteAsk {
  kind: MakeKind;
  idea: string;
  picks: TastePicks;
  /** MiniMax H3 follows a prompt with headings best. Every other model gets plain sentences. */
  headings?: boolean;
  startPicture?: boolean;
}

/** The finished prompt. Empty when there is nothing to say. */
export function tastePrompt({ kind, idea, picks, headings, startPicture }: TasteAsk): string {
  const can = stepsFor(kind, startPicture);
  const get = (step: TasteStep) => {
    const item = can.includes(step) ? tasteItem(picks[step]) : undefined;
    return item?.step === step && (kind === "video" || !item.motion) ? item : undefined;
  };
  const said = (steps: TasteStep[]) => steps.flatMap((step) => { const item = get(step); return item ? [step === "size" ? size(item, idea) : spell(item)] : []; });
  const what = lead(idea);
  const frame = said(["size", "angle", "layout", "lens", "focus"]);
  const light = said(["light"]);
  const looks: TasteStep[] = ["style", "genre", "era", "camera", "color"];
  if (kind === "image") return [what, ...frame, ...light, ...said(looks)].filter(Boolean).join(" ");

  const named = looks.flatMap((step) => said([step]).map((words) => `${TASTE_STEPS[step].name}: ${words}`));
  const move = said(["move"]).map((words) => `Camera: ${words}`);
  const lit = light.map((words) => `Light: ${words}`);
  const pace = said(["tempo"]).map((words) => `Pace: ${words}`);
  if (![...frame, ...move, ...lit, ...named, ...pace].length) return what;
  if (!headings) return [what, ...frame, ...move, ...lit, ...named, ...pace].filter(Boolean).join(" ");

  const cuts = picks.tempo === "shot-327" || picks.tempo === "shot-328";
  const shot = [...frame, ...move, ...lit];
  // "Single shot" says it in its own words.
  const limits = [...(cuts || picks.tempo === "shot-329" ? [] : ["One continuous take with no cuts."]), ...pace, "No subtitles, no logo, no watermark."];
  return [
    what,
    shot.length && `[SHOT]\n${shot.join(" ")}`,
    named.length && `[STYLE]\n${named.join("\n")}`,
    `[LIMITS]\n${limits.map((line, at) => `${at + 1}. ${line}`).join("\n")}`,
  ].filter(Boolean).join("\n\n");
}

// ---- what was picked last time
export interface TasteDraft {
  idea: string;
  picks: TastePicks;
  /** The last prompt that went in the box, and the idea it was made from. */
  built: string;
  builtIdea: string;
}
const KEY = (kind: MakeKind) => `figgsfield.taste.${kind}`;

/** Only real picks in their own step come back. */
export function cleanPicks(saved: unknown): TastePicks {
  const picks: TastePicks = {};
  if (saved && typeof saved === "object") for (const step of ALL_STEPS) {
    const id = (saved as Record<string, unknown>)[step];
    if (typeof id === "string" && tasteItem(id)?.step === step) picks[step] = id;
  }
  return picks;
}

const oneLine = (text: string) => text.trim().replace(/\s+/g, " ");

/** The idea with what was changed by hand in a prompt the builder wrote, or null when the box holds something else.
    A change in the part that comes from the picks is added to the idea, so it is not lost. */
function editedIdea(words: string, built: string, idea: string): string | null {
  const rest = built.slice(lead(idea).length);
  if (rest.trim() && words.endsWith(rest)) return words.slice(0, -rest.length);
  /** The letter that is `back` places before the end. */
  const from = (text: string, back: number) => text[text.length - 1 - back] ?? "";
  let start = 0, end = 0;
  const most = Math.min(words.length, built.length);
  while (start < most && words[start] === built[start]) start++;
  while (end < most - start && from(words, end) === from(built, end)) end++;
  if (start + end < built.length * 0.6) return null;
  // Whole words only.
  while (start && /\w/.test(words[start - 1]!) && /\w/.test(words[start] ?? built[start] ?? "")) start--;
  while (end && /\w/.test(from(words, end - 1)) && /\w/.test(from(words, end))) end--;
  const added = words.slice(start, Math.max(start, words.length - end)).trim();
  return /\w/.test(added) ? [dot(idea), added].filter(Boolean).join(" ") : idea;
}

/** Opens on what is in the box, and gives back what was picked last time. The words the builder wrote itself come back as the
    idea and the picks they were made from, so nothing is said twice. */
export function openDraft(kind: MakeKind, words: string, text: Pick<TextBox, "getItem"> | undefined = pageText()): TasteDraft {
  let saved: Record<string, unknown> = {};
  try { saved = JSON.parse(text?.getItem(KEY(kind)) || "{}") ?? {}; } catch { /* starts empty */ }
  const said = (key: string) => (typeof saved[key] === "string" ? (saved[key] as string) : "");
  const box = words.trim(), built = said("built").trim();
  const draft = { idea: said("idea"), picks: cleanPicks(saved.picks), built, builtIdea: said("builtIdea") };
  if (typeof saved.words === "string" && said("words").trim() === box) return draft;
  const edited = built && box ? editedIdea(box, built, draft.builtIdea) : null;
  if (edited !== null) return { ...draft, idea: oneLine(edited) };
  // Picks that never went in the box still wait to be used. Used ones belong to the words that are gone.
  const waiting = said("words").trim() !== built;
  return { ...draft, idea: oneLine(words), picks: waiting ? draft.picks : {} };
}
/** `words`: what is in the box now. */
export function keepDraft(kind: MakeKind, draft: TasteDraft, words: string, text: Pick<TextBox, "setItem"> | undefined = pageText()): void {
  try { text?.setItem(KEY(kind), JSON.stringify({ ...draft, words })); } catch { /* only not remembered */ }
}
