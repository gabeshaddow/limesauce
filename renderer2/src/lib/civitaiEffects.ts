// Effects > Get more effects: Civitai add-ons (LoRAs) for the MiniMax H3 video engine. The button hands
// off to Library > Models > Get models with this filter set (ROUTE below); there is one Civitai browser.
// A finished download becomes an effect card through the same user-preset store
// "Save as preset" uses, so it shows under My presets and runs like any other effect.

/** Civitai's base model name for H3 add-ons. The H3 router reads the same name. */
export const EFFECT_BASE = 'MiniMax H3'

/** Where 'Get more effects' goes: the Models Civitai browser, opened on the effect filter. */
export const GET_EFFECTS_ROUTE = 'models?get=effects'
/** Fired when an effect card was saved, so the Effects list reloads even while another page is showing. */
export const EFFECTS_CHANGED_EVENT = 'ls:effects-changed'

/** A Civitai version is an effect when it is an add-on (LoRA) for the H3 engine. */
export function isEffectVersion(type: string, baseModel: string): boolean {
  return String(type).toUpperCase() === 'LORA' && String(baseModel).trim().toLowerCase() === EFFECT_BASE.toLowerCase()
}

/** Words in a title, tag or trigger that mark an add-on as adult. Civitai's own rating misses many of them. */
const ADULT_WORDS = /\b(nsfw|porn\w*|xxx|sex\w*|nude\w*|naked|nudity|hentai|erotic\w*|boobs?|breasts?|tits?|pussy|penis|dick|cock|cum\w*|nipples?|blow ?jobs?|hand ?jobs?|deepthroat\w*|fellatio|cunnilingus|orgasm\w*|masturbat\w*|fuck\w*|anal|creampie|doggy ?style|missionary|cowgirl|genitals?|vagina|lingerie|topless|undress\w*|strip ?tease|bdsm|fetish|bondage|futa\w*|milf|onlyfans|bukkake|threesome|squirt\w*|jiggle|twerk\w*|thrust\w*|uncensored)\b/i

/** Used only to tidy the list while adult effects are hidden. It never touches what a model can make. */
export function looksAdult(m: { name: string; tags?: string[]; versions?: { trainedWords?: string[] }[] }): boolean {
  return [m.name, ...(m.tags || []), ...(m.versions || []).flatMap(v => v.trainedWords || [])].some(t => ADULT_WORDS.test(String(t).replace(/_/g, ' ')))
}

export interface EffectSource {
  modelName: string
  versionId: number
  fileName: string
  trainedWords: string[]
  creator?: string
}

/** The preset draft saved when an effect finishes downloading. */
export function effectPreset(s: EffectSource) {
  const words = s.trainedWords.map(w => w.trim()).filter(Boolean).slice(0, 4)
  const name = s.modelName.trim().slice(0, 80) || s.fileName.replace(/\.[a-z0-9]+$/i, '')
  return {
    id: `civitai-${s.versionId}`,
    name,
    engine: 'h3',
    model: s.fileName,
    inputs: ['prompt'],
    optional: ['image'],
    defaultPrompt: words.length ? `${words.join(', ')}, ` : '',
    description: `Downloaded from Civitai${s.creator ? `, made by ${s.creator}` : ''}. Describe what you want to see.`,
    settings: { aspectRatio: '9:16', duration: 5 },
  }
}
