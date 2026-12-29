// Whether the first-run welcome was shown on this PC. On its own so the shell can ask without loading the welcome.
const SEEN_KEY = 'ls-welcome-seen'
export const hasSeenWelcome = (): boolean => { try { return localStorage.getItem(SEEN_KEY) === '1' } catch { return true } }
export const markWelcomeSeen = (): void => { try { localStorage.setItem(SEEN_KEY, '1') } catch { /* private mode */ } }
