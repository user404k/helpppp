export interface RecommendedVideo {
  title: string;
  channel: string;
  url: string;
  kind: 'playlist' | 'video';
  note: string;
}

type SubjectKey = 'java' | 'ds' | 'os' | 'ld' | 'maths';

/**
 * Every URL below was live-verified via YouTube oEmbed (HTTP 200 + exact title & author match).
 * Never add unverified URLs — students must never get redirected to unrelated videos.
 */
const VERIFIED_YOUTUBE_BY_SUBJECT: Record<SubjectKey, RecommendedVideo[]> = {
  java: [
    {
      title: 'Java & DSA in 30 days : Course for Placement',
      channel: 'Apna College',
      url: 'https://www.youtube.com/playlist?list=PLfqMhTWNBTe3LtFWcvwpqTkUSlB32kJop',
      kind: 'playlist',
      note: 'Full Java + OOP + problem-solving playlist.',
    },
    {
      title: 'Java OOPs in One Shot | Object Oriented Programming',
      channel: 'Apna College',
      url: 'https://www.youtube.com/watch?v=bSrm9RXwBaI',
      kind: 'video',
      note: 'Fast one-shot covering classes, inheritance, polymorphism & interfaces.',
    },
    {
      title: 'Java Tutorial for Beginners | Learn Java in 2 Hours',
      channel: 'Apna College',
      url: 'https://www.youtube.com/watch?v=UmnCZ7-9yDY',
      kind: 'video',
      note: 'Great quick refresher for Module 1–2 basics.',
    },
  ],
  ds: [
    {
      title: 'Java & DSA in 30 days : Course for Placement',
      channel: 'Apna College',
      url: 'https://www.youtube.com/playlist?list=PLfqMhTWNBTe3LtFWcvwpqTkUSlB32kJop',
      kind: 'playlist',
      note: 'Step-by-step arrays, recursion, linked lists, stacks, queues, trees & graphs.',
    },
    {
      title: 'Data Structures and Algorithms',
      channel: "Jenny's Lectures CS IT",
      url: 'https://www.youtube.com/playlist?list=PLdo5W4Nhv31bbKJzrsKfMpo_grxuLl8LU',
      kind: 'playlist',
      note: 'University-exam focused C-style DS playlist matching VTU/RNSIT syllabus closely.',
    },
  ],
  os: [
    {
      title: 'Operating System (Complete Playlist)',
      channel: 'Gate Smashers',
      url: 'https://www.youtube.com/playlist?list=PLxCzCOWd7aiGz9donHRrE9I3Mwn6XdP8p',
      kind: 'playlist',
      note: 'Full chapter-by-chapter OS playlist (scheduling, deadlocks, paging, disk).',
    },
    {
      title: 'Operating System',
      channel: 'Neso Academy',
      url: 'https://www.youtube.com/playlist?list=PLBlnK6fEyqRiVhbXDGLXDk_OQAeuVcp2O',
      kind: 'playlist',
      note: 'Crystal-clear structured lectures for deep concept clarity.',
    },
  ],
  ld: [
    {
      title: 'Digital Electronics',
      channel: 'Neso Academy',
      url: 'https://www.youtube.com/playlist?list=PLBlnK6fEyqRjMH3mWf6kwqiTbT798eAOm',
      kind: 'playlist',
      note: 'Complete logic gates, K-maps, MUX, decoders, flip-flops & counters playlist.',
    },
    {
      title: 'Computer Organization and Architecture (Complete Playlist)',
      channel: 'Gate Smashers',
      url: 'https://www.youtube.com/playlist?list=PLxCzCOWd7aiHMonh3G6QNKq53C6oNXGrX',
      kind: 'playlist',
      note: 'Full CO playlist covering addressing modes, DMA, cache & pipelining.',
    },
  ],
  maths: [
    {
      title: 'Statistics Fundamentals',
      channel: 'StatQuest with Josh Starmer',
      url: 'https://www.youtube.com/playlist?list=PLblh5JKOoLUK0FLuzwntyYI10UQFUhsY9',
      kind: 'playlist',
      note: 'Visual, intuitive breakdown of distributions, hypothesis tests & p-values.',
    },
    {
      title: 'MIT RES.6-012 Introduction to Probability',
      channel: 'MIT OpenCourseWare',
      url: 'https://www.youtube.com/playlist?list=PLUl4u3cNGP60hI9ATjSFgLZpbNJ7myAg6',
      kind: 'playlist',
      note: 'Complete probability distributions, random variables & Markov chains.',
    },
  ],
};

function detectStrictSubjectKey(subject: string, title: string): SubjectKey | null {
  const s = (subject || '').trim().toLowerCase();
  const t = (title || '').trim().toLowerCase();

  // Check explicit subject first, then title — strict keyword checks avoid false matches!
  for (const text of [s, t]) {
    if (!text) continue;
    if (text.includes('bcs303') || text.includes('operating system') || /\bos\b/.test(text)) {
      return 'os';
    }
    if (
      text.includes('bcs304') ||
      text.includes('data struct') ||
      /\bdsa\b/.test(text) ||
      /\bds\b/.test(text)
    ) {
      return 'ds';
    }
    if (text.includes('bcs306') || text.includes('java') || /\boop(?:s)?\b/.test(text)) {
      return 'java';
    }
    if (
      text.includes('bcs302') ||
      text.includes('ddco') ||
      text.includes('logic design') ||
      text.includes('digital design') ||
      text.includes('digital electronics') ||
      text.includes('computer organization') ||
      /\bld\b/.test(text)
    ) {
      return 'ld';
    }
    if (
      text.includes('bcs301') ||
      /\bmaths?\b/.test(text) ||
      text.includes('mathematics') ||
      text.includes('probability') ||
      text.includes('statistics') ||
      text.includes('anova')
    ) {
      return 'maths';
    }
  }

  return null;
}

/**
 * Returns strictly subject-matched, oEmbed-verified YouTube playlists/videos.
 * Returns [] if no verified match exists (never shows an unrelated video).
 */
export function getVerifiedYouTubeResources(subject: string, title: string): RecommendedVideo[] {
  const key = detectStrictSubjectKey(subject, title);
  return key ? VERIFIED_YOUTUBE_BY_SUBJECT[key] : [];
}
