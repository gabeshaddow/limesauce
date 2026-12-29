'use strict';
// Post Studio platform facts, one place. Numbers come from docs/evolve/RESEARCH-POST-STUDIO.md
// (checked 2026-10-18). post-variants, post-captions, post-schedule and postiz-client all read this.

const PLATFORMS = {
  'youtube-shorts': {
    label: 'YouTube Shorts', postiz: 'youtube', kind: 'video', aspect: '9:16', size: [1080, 1920],
    minSec: 3, maxSec: 180, idealSec: [20, 50], safe: { top: 0.10, bottom: 0.20, right: 0.12 },
    captionMax: 5000, titleMax: 100, hashtags: [1, 3], hashtagWhere: 'description', cta: 'Subscribe for the next one',
    aiField: 'Tick "Altered or synthetic content" in YouTube Studio', gate: 'Uploads stay private until your Google project passes the YouTube API audit.',
    bestWindows: ['12:00-15:00', '18:00-21:00'],
  },
  'youtube-long': {
    label: 'YouTube', postiz: 'youtube', kind: 'video', aspect: '16:9', size: null, minSec: 1, maxSec: 12 * 3600,
    captionMax: 5000, titleMax: 100, hashtags: [0, 3], hashtagWhere: 'description', cta: 'Subscribe for more sessions',
    aiField: 'Tick "Altered or synthetic content" in YouTube Studio', gate: 'Uploads stay private until your Google project passes the YouTube API audit.',
    bestWindows: ['15:00-18:00'], untouched: true,
  },
  tiktok: {
    label: 'TikTok', postiz: 'tiktok', kind: 'video', aspect: '9:16', size: [1080, 1920],
    minSec: 3, maxSec: 600, idealSec: [15, 45], safe: { top: 0.12, bottom: 0.25, right: 0.15 },
    captionMax: 2200, titleMax: 90, hashtags: [3, 5], hashtagWhere: 'caption', cta: 'Follow for part two',
    aiField: 'video_made_with_ai', gate: 'Posts are private (only you) until your TikTok app passes the content-sharing audit.',
    bestWindows: ['18:00-22:00', '11:00-13:00'],
  },
  'instagram-reels': {
    label: 'Instagram Reels', postiz: 'instagram', kind: 'video', aspect: '9:16', size: [1080, 1920],
    minSec: 3, maxSec: 900, idealSec: [15, 60], safe: { top: 0.14, bottom: 0.22, right: 0.12 },
    captionMax: 2200, hashtags: [3, 5], hashtagMaxHard: 5, mentionsMax: 20, hashtagWhere: 'caption', cta: 'Save this for later',
    aiField: 'Add "AI info" in the Instagram app', gate: 'Needs a Professional account linked to a Facebook Page and your Meta app.',
    bestWindows: ['18:00-21:00', '11:00-13:00'],
  },
  'facebook-reels': {
    label: 'Facebook Reels', postiz: 'facebook', kind: 'video', aspect: '9:16', size: [1080, 1920],
    minSec: 3, maxSec: 90, idealSec: [15, 45], safe: { top: 0.12, bottom: 0.25, right: 0.12 },
    captionMax: 63206, captionSoft: 500, hashtags: [0, 3], hashtagWhere: 'caption', cta: 'Share it with someone who needs it',
    aiField: 'Add "AI info" in Meta Business Suite', gate: 'Needs a Facebook Page and your Meta app.',
    bestWindows: ['09:00-12:00', '18:00-20:00'],
  },
  'instagram-feed': {
    label: 'Instagram feed', postiz: 'instagram', kind: 'image', aspect: '4:5', size: [1080, 1350], carouselMax: 10,
    captionMax: 2200, hashtags: [3, 5], hashtagMaxHard: 5, mentionsMax: 20, hashtagWhere: 'caption', cta: 'Swipe through',
    aiField: 'Add "AI info" in the Instagram app', gate: 'Needs a Professional account linked to a Facebook Page and your Meta app.',
    bestWindows: ['09:00-12:00'],
  },
  threads: {
    label: 'Threads', postiz: 'threads', kind: 'image', aspect: '4:5', size: [1080, 1350], carouselMax: 20,
    captionMax: 500, hashtags: [0, 1], hashtagWhere: 'caption', cta: 'What would you add?',
    aiField: null, gate: 'Needs your Meta app with the Threads use case.', bestWindows: ['08:00-10:00', '19:00-21:00'],
  },
  x: {
    label: 'X', postiz: 'x', kind: 'image', aspect: '1:1', size: [1080, 1080], carouselMax: 4,
    captionMax: 280, hashtags: [0, 1], hashtagWhere: 'caption', cta: '',
    aiField: 'made_with_ai', gate: 'Needs your X developer app (Free: 500 posts a month).', bestWindows: ['09:00-11:00'],
  },
  bluesky: {
    label: 'Bluesky', postiz: 'bluesky', kind: 'image', aspect: '1:1', size: [1080, 1080], carouselMax: 4,
    captionMax: 300, hashtags: [0, 2], hashtagWhere: 'caption', cta: '',
    aiField: null, gate: 'Needs only a Bluesky app password (no developer app).', bestWindows: ['09:00-12:00'],
  },
  linkedin: {
    label: 'LinkedIn', postiz: 'linkedin', kind: 'image', aspect: '1:1', size: [1080, 1080], carouselMax: 9,
    captionMax: 3000, hashtags: [0, 0], hashtagWhere: 'none', cta: '',
    aiField: null, gate: 'Needs your LinkedIn app with Share on LinkedIn.', bestWindows: ['08:00-10:00'],
  },
  pinterest: {
    label: 'Pinterest', postiz: 'pinterest', kind: 'image', aspect: '2:3', size: [1000, 1500],
    captionMax: 500, titleMax: 100, hashtags: [0, 2], hashtagWhere: 'caption', cta: 'Save it to your board',
    aiField: null, gate: 'Pins stay sandbox-only (visible to you) until your Pinterest app gets Standard access.', bestWindows: ['20:00-23:00'],
  },
};

const ORDER = Object.keys(PLATFORMS);
const VIDEO_PLATFORMS = ORDER.filter(k => PLATFORMS[k].kind === 'video');

/** Map a loose platform name from the account map to the Post Studio platform keys it produces. */
const EXPANDS = {
  youtube: ['youtube-shorts'], tiktok: ['tiktok'], instagram: ['instagram-reels', 'instagram-feed'], facebook: ['facebook-reels'],
  threads: ['threads'], x: ['x'], bluesky: ['bluesky'], linkedin: ['linkedin'], pinterest: ['pinterest'],
};
function expandPlatforms(list, { long = false } = {}) {
  const out = [];
  for (const p of list || []) {
    if (PLATFORMS[p]) { if (!out.includes(p)) out.push(p); continue; }
    const keys = p === 'youtube' && long ? ['youtube-long'] : (EXPANDS[p] || []);
    for (const k of keys) if (!out.includes(k)) out.push(k);
  }
  return out;
}

/** Characters as platforms count them (code points; X weighting ignored on purpose, we stay well under). */
const charLen = (s) => Array.from(String(s || '')).length;

module.exports = { PLATFORMS, ORDER, VIDEO_PLATFORMS, expandPlatforms, charLen };
