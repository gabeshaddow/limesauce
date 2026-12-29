// Home bar: lookup or chat?
// Short, noun-like text ("wan", "jazz club", "fireplace loop") is a lookup: notes and models
// show instantly under the bar while typing. Questions, requests and longer sentences are
// chat: the instant results stay hidden so the page does not fill with noise while you write.
// A plain request ("make a lyric video", "cut this into clips") opens its page on Enter, with or without a chat model:
// barPlace(). Everything else goes to the chat.

export type BarIntent = 'none' | 'lookup' | 'chat'

/** Most words a lookup can have. Five or more words read as a sentence. */
export const LOOKUP_MAX_WORDS = 4

// First words that turn text into a question or a request.
const CHAT_STARTERS = new Set([
  'what', "what's", 'whats', 'who', "who's", 'why', 'how', "how's", 'when', 'where', 'which', 'whose',
  'is', 'are', 'am', 'was', 'were', 'can', 'could', 'should', 'would', 'will', 'shall', 'may', 'might',
  'do', 'does', 'did', "don't", 'have', 'has', 'had',
  'make', 'write', 'create', 'generate', 'draw', 'render', 'tell', 'explain', 'summarize', 'summarise',
  'give', 'help', 'plan', 'draft', 'compare', 'improve', 'fix', 'rewrite', 'translate', 'brainstorm',
  'suggest', 'turn', 'convert', 'analyze', 'analyse', 'research', 'remind', 'schedule', 'send', 'post',
  'i', "i'm", 'im', "i've", 'we', "let's", 'lets', 'please', 'hey', 'hi', 'hello', 'thanks', 'ok', 'okay',
])

export function barIntent(text: string | null | undefined): BarIntent {
  const t = String(text ?? '').trim()
  if (!t) return 'none'
  if (t.includes('?')) return 'chat'
  const words = t.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length > LOOKUP_MAX_WORDS) return 'chat'
  const first = words[0].replace(/\u2019/g, "'").replace(/[^a-z0-9']/g, '')
  if (CHAT_STARTERS.has(first)) return 'chat'
  // A short sentence with closing punctuation ("Love it!") is talk, not a search.
  if (words.length >= 2 && /[.!]$/.test(t)) return 'chat'
  return 'lookup'
}

/** Should the instant results (notes, models, brain match) show for this text? */
export const showInstantResults = (text: string | null | undefined) => barIntent(text) === 'lookup'

export interface BarPlace { to: string; label: string }
// The first rule that fits wins, so the more exact ones come first. The words are what people type, not page names.
const PLACES: [RegExp, string, string][] = [
  [/\blyrics?\b.*\bvideos?\b|\bvideos?\b.*\b(with|of) (the |my )?lyrics\b|\bkaraoke\b/, 'lyrics', 'Lyric videos'],
  [/\bgifs?\b/, 'tools?tool=gif', 'GIF maker'],
  [/\b(shrink|compress)\b|\b(make|get)\b.*\bsmaller\b|\breduce\b.*\bsize\b/, 'tools?tool=shrink', 'File shrinker'],
  [/\b(find|get|download|browse|more|new)\b.*\b(styles?|loras?)\b/, 'models?get=styles', 'Get more styles'],
  [/\b(web ?page|web ?site|article|page)\b.*\btext\b|\btext\b.*\b(web ?page|web ?site|article)\b/, 'tools?tool=scrapling', 'Web page to text'],
  [/\bdownload\b.*\b(videos?|music|songs?|sound|clips?|links?|youtube|tiktok|instagram)\b|\bsave\b.*\bfrom (youtube|tiktok|instagram|a link)\b/, 'tools?tool=downloader', 'Downloader'],
  // Words on the picture are made in the Editor. A captions file for YouTube has its own page.
  [/\b(add|put|burn|show)\b.*\b(captions?|subtitles?)\b.*\b(to|on|in|into|over)\b.*\b(videos?|clips?|reels?|movies?|this|it)\b/, 'editor', 'Editor'],
  [/\b(captions?|subtitles?)\b/, 'youtube?tab=captions', 'Captions and titles'],
  [/\b(cut|chop|split|turn|make|create|get|find)\b.*\b(clips?|shorts|reels?|highlights?)\b|\bclip (this|my|a)\b/, 'clips', 'Clips'],
  [/\b(schedule|plan)\b.*\bposts?\b|\bpost (this|my|a)\b/, 'post', 'Schedule post'],
  [/\b(upscale|sharpen)\b|\bmake\b.*\b(sharper|bigger|4k)\b/, 'upscale', 'Make it sharper'],
  [/\b(edit|trim|join|merge|put together)\b.*\b(videos?|clips?|movies?|footage)\b/, 'editor', 'Editor'],
  [/\b(stock|free) (footage|photos?|videos?)\b|\bb-?roll\b/, 'broll', 'Free clips and photos'],
  [/\b(make|create|write|generate|cover)\b.*\b(songs?|music(?! ?videos?)|tracks?|beats?|instrumentals?)\b/, 'music', 'Music'],
  [/\b(write|make|create)\b.*\b(video )?scripts?\b/, 'youtube?tab=scripts', 'Scripts'],
  [/\b(make|create|generate|draw)\b.*\b(pictures?|images?|photos?|drawings?|videos?|art|movies?)\b/, 'higgsfield', 'Figgsfield'],
]
const QUESTION = /\?|^(what|what's|whats|who|why|when|where|which|is|are|was|were|does|did|should|would|tell|explain|summari[sz]e|suggest|give)\b/
/** The most words a plain request has. More than that says details a page cannot take, so a chat model gets it. */
export const PLAIN_MAX_WORDS = 8

/**
 * The page a request is about, or null. hasChat: with a chat model, only a plain request goes straight to its page and
 * one with details ("make a picture of a rainy city window at night") goes to the chat, which can do it. Without one,
 * the page is the best answer there is, for a "how do I" as well.
 */
export function barPlace(text: string | null | undefined, hasChat = true): BarPlace | null {
  const t = String(text ?? '').trim().toLowerCase().replace(/\u2019/g, "'").replace(/\s+/g, ' ')
  if (barIntent(t) !== 'chat' && !/^(cut|clip|shrink|compress|download|edit|trim|upscale|sharpen|add|save|chop|split|join|merge|get|find)\b/.test(t)) return null
  if (/https?:\/\//.test(t) && hasChat) return null
  if (hasChat && (QUESTION.test(t) || /^how\b/.test(t) || t.split(' ').length > PLAIN_MAX_WORDS || pictureOf(t))) return null
  if (QUESTION.test(t.replace(/\?$/, '')) ) return null
  const hit = PLACES.find(([re]) => re.test(t))
  return hit ? { to: hit[1], label: hit[2] } : null
}

// A short text that is only the name of a page, or what people call it. Nothing else may be in it, so "jazz club" stays a search.
const NAMED: [RegExp, string, string][] = [
  [/^(my )?(lyrics?( videos?)?|karaoke( videos?)?)$/, 'lyrics', 'Lyric videos'],
  [/^(my )?(clips?|clipper|shorts|reels|short clips|video clips)$/, 'clips', 'Clips'],
  [/^((get|find|add|more|new) )*(a )?(more )?(styles?|loras?)$/, 'models?get=styles', 'Get models and styles'],
  [/^((get|find|add|download) )?((a|my|more|new|first) )*models?$/, 'models', 'Models'],
  [/^(video )?(editor|editing)$/, 'editor', 'Editor'],
  [/^(captions?|subtitles?)$/, 'youtube?tab=captions', 'Captions and titles'],
  [/^(downloads?|downloader)$/, 'tools?tool=downloader', 'Downloader'],
  [/^gifs?( maker)?$/, 'tools?tool=gif', 'GIF maker'],
  [/^thumbnails?( maker)?$/, 'tools?tool=thumbnail', 'Thumbnail maker'],
  [/^(upscaler?|upscaling)$/, 'upscale', 'Make it sharper'],
  [/^(music|songs?)$/, 'music', 'Music'],
  [/^(pictures?|images?|photos?|videos?)$/, 'higgsfield', 'Figgsfield'],
  [/^(settings|setup|set up|options)$/, 'settings', 'Settings'],
  [/^(get )?helpers?$/, 'helpers', 'Get helpers'],
]
/** The page a short text names, or null. 'settings' and 'helpers' are windows, not routes: Home opens those itself. */
export function barPage(text: string | null | undefined): BarPlace | null {
  const t = String(text ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
  const hit = NAMED.find(([re]) => re.test(t))
  return hit ? { to: hit[1], label: hit[2] } : null
}

/** What to draw or film, from "make a picture of ...". null when nothing is described. */
export function pictureOf(text: string): { kind: 'image' | 'video'; text: string } | null {
  const m = /\b(pictures?|images?|photos?|drawings?|art|videos?|movies?)\b\s+(?:of|about|showing|with)\s+(.{3,})$/i.exec(String(text || '').trim())
  return m ? { kind: /^(v|m)/i.test(m[1]) ? 'video' : 'image', text: m[2].trim() } : null
}
