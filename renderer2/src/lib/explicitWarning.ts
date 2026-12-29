// The words of the explicit content warning, and whether it was put away on this PC.
export const EXPLICIT_TITLE = 'Explicit content, adults only (18+).'
export const EXPLICIT_TEXT = 'Example pictures can show nudity and sex, and LimeSauce does not filter what you make.'
export const EXPLICIT_WHERE = 'To hide those pictures, open Settings, then Model previews, and pick Safe only.'
/** Get models: Civitai's own pictures, which are blurred there whatever the setting says. */
export const EXPLICIT_BLURRED = 'Adult pictures here stay blurred until you click them.'
const KEY = 'ls-explicit-ok'
export const warningHidden = (): boolean => { try { return localStorage.getItem(KEY) === '1' } catch { return false } }
export const hideWarning = (): void => { try { localStorage.setItem(KEY, '1') } catch { /* hidden for this visit only */ } }
