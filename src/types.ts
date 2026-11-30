/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface Member {
  id: string; // e.g. "rm", "jin"
  name: string;
  fullName: string;
  portraitUrl: string;
  bannerUrl: string;
  cardCoverUrl?: string;
  biography: string;
  birthday: string;
  age: number;
  height: string;
  bloodGroup: string;
  mbti: string;
  position: string[];
  emoji: string;
  funFacts: string[];
  soloActivities: string[];
  // Batch 160 — Solo Era: rich solo releases (album cards with
  // tracklist + Spotify link) on the member profile page. Optional:
  // members stored before Batch 160 are filled from the code seed at
  // serve time (see migrateMemberPhotos); the Admin Panel member
  // editor can add/edit/delete releases per member.
  soloReleases?: SoloRelease[];
  discography: string[];
  awards: string[];
  gallery: string[];
  videoIds: string[]; // Youtube Video IDs
  quotes: string[];
  timeline: {
    year: string;
    event: string;
  }[];
  instagramUrl?: string;
  facebookUrl?: string;
  youtubeUrl?: string;
  tiktokUrl?: string;
  spotifyUrl?: string;
  weverseUrl?: string;
  weversePicUrl?: string;
  twitterUrl?: string;
  websiteUrl?: string;
  introductionText?: string;
  description?: string;
}

export interface Track {
  id?: string;
  title: string;
  duration: string;
  lyrics?: string;
  lyricsKo?: string;
  lyricsEn?: string;
  audioUrl?: string;
  hidden?: boolean;
  artist?: string;
  albumName?: string;
  coverUrl?: string;
  description?: string;
  genre?: string;
  releaseDate?: string;
  spotifyUrl?: string;
  youtubeUrl?: string;
  appleMusicUrl?: string;
  soundCloudUrl?: string;
  customExternalUrl?: string;
  isSpotlight?: boolean;
  isPinned?: boolean;
}

export interface Album {
  id: string;
  title: string;
  type: 'album' | 'single' | 'solo' | 'group_song';
  coverUrl: string;
  releaseDate: string;
  description: string;
  tracks: Track[];
  spotifyEmbed: string; // Embed source url
  appleMusicEmbed: string; // Embed source url
  youtubeEmbed: string; // Embed video url
  relatedVideos: { title: string; videoId: string }[];
  gallery: string[];
}

export interface Video {
  id: string;
  videoId: string; // Youtube standard 11 charter code
  title: string;
  description: string;
  playlist: string;
  category: 'MV' | 'Live Performance' | 'Variety' | 'Festa' | 'Documentary';
  uploadedAt: string;
}

export interface GalleryItem {
  id: string;
  url: string;
  title: string;
  category: 'BTS' | 'RM' | 'Jin' | 'SUGA' | 'j-hope' | 'Jimin' | 'V' | 'Jung Kook' | 'Concert' | 'Festa' | 'Fan Art' | 'Memes';
}

export interface TimelineEvent {
  year: string;
  date: string;
  title: string;
  description: string;
  category: 'Debut' | 'Albums' | 'Awards' | 'Tours' | 'Military' | 'Solo Era' | 'Comebacks';
}

// Batch 160 — group discography (admin-editable, stored in the
// published config as `discography`, seeded from
// src/data/discography.ts when the config has no list yet).
export interface DiscographyEntry {
  id: string;
  title: string;
  type: string; // e.g. 'Studio Album' | 'Mini Album' | 'Digital Single'
  releaseDate: string; // ISO 'YYYY-MM-DD'
  titleTrack: string;
  era: string; // e.g. 'School Trilogy' | 'HYYH' | 'WINGS' | 'ARIRANG' | 'Singles'
  coverUrl?: string; // Batch 168 — the album's own cover art, shown as the vinyl disc's round label
  spotifyUrl?: string; // Batch 169 — the album's Spotify page; the whole card links to it
  discColor?: string; // Batch 171 — the vinyl disc's base colour, matched to the album's own cover art (hex, e.g. '#3b5bdb'); the light/dark shades are derived from it
  tracks?: string[]; // Batch 211 — the album's tracklist (titles only, no lyrics). The Music tab shows these; entries seeded from code use ALBUM_TRACKLISTS by id, admin-added releases carry their own list here (one track per line in the Admin Panel).
}

// Batch 160 — group awards (admin-editable, stored in the published
// config as `awards`, seeded from src/data/discography.ts).
// result is 'Won' for wins; nominations are listed ONLY as
// 'Nominated' and are never shown as wins (e.g. the Grammy entries).
export interface AwardEntry {
  id: string;
  show: string; // e.g. 'MAMA Awards' | 'Billboard Music Awards'
  category: string;
  year: number;
  work?: string; // song / album the award was for, when known
  result: 'Won' | 'Nominated';
  note?: string;
}

// Batch 160 — one solo release on a member's profile page. Lives on
// the member object (member.soloReleases) so it stays admin-editable
// through the same member editor as soloActivities.
export interface SoloRelease {
  id: string;
  title: string;
  type: 'Studio Album' | 'Mini Album' | 'Mixtape' | 'Single' | 'Special Album';
  releaseDate: string; // ISO 'YYYY-MM-DD', or just 'YYYY' when only the year is verified
  tracks: string[];
  spotifyUrl?: string; // verified open.spotify.com album/track link, or a Spotify search link
  coverUrl?: string; // Batch 188 — real album cover (Spotify oEmbed / iTunes artwork); shown on the release card instead of the letter tile
}

export interface ArticleLink {
  id?: string;
  label: string;
  url: string;
}

export interface NewsArticle {
  id: string;
  title: string;
  date: string;
  summary: string;
  content: string;
  category: 'Announcement' | 'Comeback' | 'Schedule' | 'Award' | 'Festa';
  imageUrl: string;
  slug?: string;
  tags?: string[];
  seoDescription?: string;
  featuredImage?: string;
  published?: boolean;
  gallery?: string[];
  links?: ArticleLink[];
}

export interface DownloadItem {
  id: string;
  name: string;
  type: 'Wallpaper' | 'Icon' | 'Photo' | 'Logo' | 'PDF' | 'ZIP';
  url: string;
  size: string;
}

export interface FanArt {
  id: string;
  imageUrl: string;
  title: string;
  artist: string;
  likes: number;
  userLiked?: boolean;
}

export interface BTSEvent {
  id: string;
  title: string;
  type: 'Upcoming' | 'Past';
  date: string; // ISO or human format
  time: string;
  location: string;
  details: string;
  countdownTarget?: string; // For calculations
}

export interface FAQItem {
  id: string;
  question: string;
  answer: string;
  category: string;
}

export interface UserPreferences {
  theme: 'dark' | 'light' | 'system' | 'arirang';
  accentColor: 'indigo' | 'purple' | 'crimson' | 'violet' | 'amber';
  animationsEnabled: boolean;
  fontSize: 'sm' | 'base' | 'lg' | 'xl';
  language: 'EN' | 'KR' | 'JP';
}

export interface VotingEvent {
  id: string;
  title: string;
  description: string;
  platform: string;
  coverUrl: string;
  voteNowUrl: string;
  startDate: string;
  endDate: string;
  status: 'published' | 'unpublished';
  isPinned?: boolean;
  isFeatured?: boolean;
  order?: number;
}

export interface VotingSubmission {
  id: string;
  title: string;
  description: string;
  coverUrl: string;
  voteNowUrl: string;
  platform: string;
  startDate: string;
  endDate: string;
  caption?: string;
  additionalInfo?: string;
  submittedBy: string;
  submittedAt: string;
  editedAt?: string;
  status: 'pending' | 'approved' | 'rejected';
  isPinned?: boolean;
  isFeatured?: boolean;
}

export interface SpotifyEmbed {
  id: string;
  title: string;
  badge: string;
  url: string;
  color: string;
  order: number;
}

export interface ConcertReplay {
  id: string;
  title: string;
  slug: string;
  shortDescription: string;
  fullDescription?: string;
  partNumber?: string;
  location?: string;
  date?: string;
  category?: string;
  tags?: string[];
  coverUrl: string;
  coverAltText?: string;
  videoUrl: string;
  videoStorageRef?: string;
  videoFileName?: string;
  videoFileSize?: string;
  videoDuration?: string;
  videoQuality?: '4K' | '1080p' | '720p';
  watchNowEnabled?: boolean;
  watchNowText?: string;
  videoPosterUrl?: string;
  downloadEnabled?: boolean;
  downloadText?: string;
  telegramDownloadUrl: string;
  seoTitle?: string;
  seoDescription?: string;
  socialShareImage?: string;
  ogTitle?: string;
  ogDescription?: string;
  twitterCardImage?: string;
  published: boolean;
  isFeatured?: boolean;
  displayOrder?: number;
}

export interface MusicSubmission {
  id: string;
  youtubeUrl: string;
  title: string;
  thumbnailUrl: string;
  artist?: string;
  album?: string;
  submittedBy?: string;
  submittedAt: string;
  status: 'pending' | 'approved' | 'rejected';
  notes?: string;
}

export interface VideoSubmission {
  id: string;
  youtubeUrl: string;
  title: string;
  thumbnailUrl: string;
  category?: string;
  description?: string;
  submittedBy?: string;
  submittedAt: string;
  status: 'pending' | 'approved' | 'rejected';
}

