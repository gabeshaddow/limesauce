// What each YouTube section is called, what it is for in one line, and where to go after it.
import type { SiqTab } from '../../lib/studioIq'

/** The road one video takes. `to` is the section name the shell routes on; '' is the first page. */
export const FLOW = [
  { id: 'idea', label: 'Find an idea', to: '' },
  { id: 'script', label: 'Write the script', to: 'scripts' },
  { id: 'seo', label: 'Check title and tags', to: 'seo' },
  { id: 'captions', label: 'Make captions', to: 'captions' },
  { id: 'rank', label: 'Track your rank', to: 'rank' },
] as const
export type FlowStep = typeof FLOW[number]['id']

export interface SectionInfo { title: string; sub: string; step: FlowStep | null; next: FlowStep; why: string }
export const SECTIONS: Record<SiqTab, SectionInfo> = {
  keywords: { title: 'Best ideas', sub: 'Video ideas that people already love.', step: 'idea', next: 'script', why: 'Picked an idea? Write what you will say.' },
  channel: { title: 'My channels', sub: 'See how your videos are doing.', step: null, next: 'idea', why: 'Know what works? Pick your next video.' },
  trends: { title: 'Trends', sub: 'What more and more people are watching.', step: 'idea', next: 'script', why: 'Found one? Write it now.' },
  competitors: { title: 'Competitors', sub: 'See what works for channels like yours.', step: 'idea', next: 'script', why: 'Seen a good one? Write your own.' },
  scripts: { title: 'Scripts', sub: 'Write what you will say in your video.', step: 'script', next: 'seo', why: 'Recorded it? Check the title and tags.' },
  seo: { title: 'Fix my videos', sub: 'See which videos to fix, and how.', step: 'seo', next: 'captions', why: 'Title and tags done? Add captions.' },
  captions: { title: 'Captions and titles', sub: 'Get the words of a video, and a title.', step: 'captions', next: 'rank', why: 'Uploaded it? See where it shows up.' },
  ranks: { title: 'Search rank', sub: 'See where your videos show up in search.', step: 'rank', next: 'idea', why: 'Done with this one? Find the next idea.' },
  comments: { title: 'Comments', sub: 'See what people like and ask for.', step: 'idea', next: 'script', why: 'A question people ask is a good video.' },
  ideas: { title: 'Idea list', sub: 'All your ideas. The best ones come first.', step: 'idea', next: 'script', why: 'Picked an idea? Write what you will say.' },
  outliers: { title: 'Breakout videos', sub: 'Videos that did much better than normal.', step: 'idea', next: 'script', why: 'Found a good one? Write your own.' },
  coach: { title: 'Ask the coach', sub: 'Ask anything about your channel.', step: 'idea', next: 'script', why: 'Got your answer? Start on the script.' },
  tools: { title: 'Title and tag tools', sub: 'Get titles and tags, and check your video.', step: 'seo', next: 'captions', why: 'Title and tags done? Add captions.' },
}
