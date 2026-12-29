// YouTube in three plain jobs. Every section of the route contract belongs to exactly one job; '' is the page
// YouTube opens on. The shell shows the three jobs as pills (lib/railNav.ts) and the page shows the sections of
// the open job (views/StudioIQ.tsx), so nothing is listed twice and every old link still has its own place.
export interface YoutubeJob { id: string; label: string; sections: readonly string[] }
export const YT_HOME_LABEL = 'Best ideas'
export const YT_JOBS: readonly YoutubeJob[] = [
  { id: 'next', label: 'What to make', sections: ['', 'outliers', 'trends', 'competitors', 'ideas'] },
  { id: 'write', label: 'Write it', sections: ['scripts', 'captions', 'helpers'] },
  { id: 'doing', label: 'How it is doing', sections: ['channels', 'seo', 'rank', 'comments', 'coach'] },
]
export const youtubeJob = (section: string | null | undefined): YoutubeJob => YT_JOBS.find(j => j.sections.includes(section || '')) || YT_JOBS[0]
/** The link of a section; the first one is the YouTube page itself. */
export const youtubeRoute = (section: string) => section ? 'youtube?tab=' + section : 'youtube'
