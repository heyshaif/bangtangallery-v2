import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Play, Music, Plus, Search, Heart, Disc,
  AlertCircle, X, ExternalLink, Calendar, User,
  ChevronDown, CheckCircle2, Clock, Send,
  SlidersHorizontal, ListMusic
} from 'lucide-react';
import { useBackend } from '../context/BackendContext';
import { DiscographyEntry } from '../types';
import { DISCOGRAPHY_ENTRIES } from '../data/discography';
import { ALBUM_TRACKLISTS } from '../data/albumTracklists';
import { getYoutubeVideoId, getYoutubeEmbedUrl } from './youtubeUtils';
import CountrySelect from './CountrySelect';
import { getSavedCountry, saveCountry, pinCountry } from '../utils/armyMap';
import { ensureProfile, profileName, profileHandle } from '../utils/profile';
import StreamingGoals from './StreamingGoals';
import { useAudioPlayer } from '../context/AudioPlayerContext'; // Batch 240 — lyrics overlay only; custom audio off
import AdsterraAd from './AdsterraAd';

// Batch 211 — Music is a year-by-year album browser powered by
// Spotify embeds: every BTS Korean release 2013–2026, year nav,
// each album card with its verified tracklist + a lazy-loaded
// Spotify album embed. Batch 240 — custom audio OFF again: the
// ARIRANG track list below the album browser offers Spotify
// embed listening (one lazy embed at a time) + lyrics; no
// self-hosted playback. The Spotify browser itself is unchanged. The album data is the
// SAME discography list the Discography tab / Admin Panel uses
// (config `discography`, seeded from src/data/discography.ts), so
// a future album the owner adds in the Admin Panel Discography CMS
// appears here automatically with its year.

// Helper to parse any Spotify track, album, playlist, artist URL or iframe embed code
export const parseSpotifyInput = (input: string | undefined): { type: string; id: string; embedUrl: string; canonicalUrl: string } | null => {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  // 1. If an iframe embed code was pasted, extract src
  let target = trimmed;
  const srcMatch = trimmed.match(/src=["']([^"']+)["']/i);
  if (srcMatch) {
    target = srcMatch[1];
  }

  // 2. Extract Spotify type and ID
  // Handles intl-xx prefixes like /intl-es/track/ID and embed paths
  const regex = /(?:intl-[a-z]{2}\/)?(?:embed\/)?(playlist|album|track|artist)[\/:]([a-zA-Z0-9]+)/i;
  const match = target.match(regex);
  if (match) {
    const type = match[1].toLowerCase();
    const id = match[2];
    return {
      type,
      id,
      embedUrl: `https://open.spotify.com/embed/${type}/${id}?utm_source=generator&theme=0`,
      canonicalUrl: `https://open.spotify.com/${type}/${id}`
    };
  }

  return null;
};

export const getEmbeddedPlayerUrl = (url: string | undefined): string | null => {
  if (!url) return null;
  const parsed = parseSpotifyInput(url);
  return parsed ? parsed.embedUrl : null;
};

// Batch 211 — an album with its tracklist resolved. Entries seeded
// from code take their list from ALBUM_TRACKLISTS (verified from
// each album's Spotify embed page); an admin-added release carries
// its own `tracks` field from the Admin Panel.
export interface MusicAlbum extends DiscographyEntry {
  tracks: string[];
  spotifyEmbedUrl: string | null;
  spotifyCanonicalUrl: string | null;
}

function resolveAlbums(entries: DiscographyEntry[]): MusicAlbum[] {
  return entries.map((e) => {
    const parsed = parseSpotifyInput(e.spotifyUrl);
    return {
      ...e,
      tracks: (e.tracks && e.tracks.length > 0) ? e.tracks : (ALBUM_TRACKLISTS[e.id] || []),
      spotifyEmbedUrl: parsed ? parsed.embedUrl : null,
      spotifyCanonicalUrl: parsed ? parsed.canonicalUrl : null,
    };
  });
}

function formatReleaseDate(iso: string): string {
  if (!iso) return '';
  const d = new Date(`${iso}T00:00:00`);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

// Community pick: an admin-approved visitor submission. Only
// Spotify / YouTube sources are ever shown — a legacy submission
// whose only source is a self-hosted audio file is skipped.
interface CommunityPick {
  id: string;
  title: string;
  artist: string;
  coverUrl: string;
  spotifyUrl: string;
  spotifyEmbed: string;
  youtubeUrl: string;
  genre: string;
  submittedBy: string;
  displayName: string;
  description: string;
}

const TIMELINE_YEARS = [
  'All Eras', '2013', '2014', '2015', '2016', '2017', '2018', '2019', '2020', '2021', '2022', '2023', '2024', '2025', '2026'
];

// Years shown in the year nav: every year from the debut to now.
const YEAR_NAV_START = 2013;
const YEAR_NAV_END = 2026;

export default function MusicSection({ config: passedConfig }: { config?: any }) {
  const { currentUser, registerUser } = useBackend();
  const audioPlayer = useAudioPlayer(); // Batch 239 — restored playback

  // Inline sign-in or name chosen if missing session
  const [registerUsername, setRegisterUsername] = useState('');
  const [registerDisplayName, setRegisterDisplayName] = useState('');
  const [registerError, setRegisterError] = useState('');
  const [registerSuccess, setRegisterSuccess] = useState('');

  // Local storage persisted favorites list (album ids, Batch 211 —
  // the same key the old track favorites used; old track ids in
  // there simply never match an album and are ignored).
  const [favorites, setFavorites] = useState<string[]>(() => {
    try {
      const stored = localStorage.getItem('bts_music_favorites');
      return stored ? JSON.parse(stored) : [];
    } catch {
      return [];
    }
  });

  // Batch 211 — year browser state. Default = the newest year that
  // has a release (2026, ARIRANG).
  const [selectedYear, setSelectedYear] = useState<number | 'All'>(() => {
    let latest = YEAR_NAV_START;
    for (const e of DISCOGRAPHY_ENTRIES) {
      const y = parseInt((e.releaseDate || '').slice(0, 4), 10);
      if (!isNaN(y) && y > latest) latest = y;
    }
    return latest;
  });
  const [expandedAlbumId, setExpandedAlbumId] = useState<string | null>(null);
  const [spotifyTrackId, setSpotifyTrackId] = useState<string | null>(null); // Batch 240 — one Spotify track embed at a time
  const [expandedTracks, setExpandedTracks] = useState<Record<string, boolean>>({});

  // Filters state
  const [searchQuery, setSearchQuery] = useState('');
  const [showFavoritesOnly, setShowFavoritesOnly] = useState(false); // Batch 104
  // Batch 195 — mobile: the search/filter panel starts hidden behind
  // a drop-down toggle (owner 2026-11-23); desktop ignores this.
  const [filtersOpen, setFiltersOpen] = useState(false);

  // Community picks (approved submissions with a Spotify/YouTube source)
  const [communityPicks, setCommunityPicks] = useState<CommunityPick[]>([]);

  // Submit Modal state
  const [showSubmissionForm, setShowSubmissionForm] = useState(false);
  // Batch 211 — the 'custom' (file-upload) type is gone: no new
  // self-hosted audio may be added anywhere, for AdSense.
  const [submissionType, setSubmissionType] = useState<'youtube' | 'spotify' | 'status'>('youtube');
  const [spotifyLink, setSpotifyLink] = useState('');
  const [isResolving, setIsResolving] = useState(false);
  const [formTitle, setFormTitle] = useState('');
  const [formArtist, setFormArtist] = useState('');
  const [formCoverUrl, setFormCoverUrl] = useState('');
  const [formEra, setFormEra] = useState('2026');
  const [formDescription, setFormDescription] = useState('');
  const [formCountry, setFormCountry] = useState(() => getSavedCountry()); // Batch 91
  const [formError, setFormError] = useState('');
  const [formSuccess, setFormSuccess] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Track user submissions & status view
  const [mySubmissionsList, setMySubmissionsList] = useState<any[]>([]);
  const [isLoadingMySubmissions, setIsLoadingMySubmissions] = useState(false);

  // YouTube Submission states (integrated directly into Submit Track modal)
  const [identityYoutubeUrl, setIdentityYoutubeUrl] = useState('');
  const [identityVideoTitle, setIdentityVideoTitle] = useState('');
  const [identityArtist, setIdentityArtist] = useState('BTS');
  const [identityThumbnail, setIdentityThumbnail] = useState('');
  const [identityVideoId, setIdentityVideoId] = useState('');
  const [identityEra, setIdentityEra] = useState('2026');
  const [identityNotes, setIdentityNotes] = useState('');
  const [isValidatingYoutube, setIsValidatingYoutube] = useState(false);

  // The album list: the published config's discography when it has
  // entries (same source as the Discography tab), otherwise the
  // verified seed — so a future Admin-added album/year appears here
  // automatically after publish.
  const discographyEntries: DiscographyEntry[] = (passedConfig?.discography && Array.isArray(passedConfig.discography) && passedConfig.discography.length > 0)
    ? passedConfig.discography
    : DISCOGRAPHY_ENTRIES;
  const albums = resolveAlbums(discographyEntries);

  // Batch 240 — ARIRANG tracks from config digitalTracks (the 15
  // album tracks; no audioUrl anymore — custom audio is OFF).
  // Listening is via each track's Spotify embed; lyrics stay.
  const arirangTracks: any[] = (Array.isArray(passedConfig?.digitalTracks) ? passedConfig.digitalTracks : [])
    .filter((t: any) => t && t.album === 'ARIRANG' && t.spotifyUrl);
  const spotifyTrack = arirangTracks.find((t: any) => t.id === spotifyTrackId) || null;
  const spotifyTrackEmbed = spotifyTrack ? getEmbeddedPlayerUrl(spotifyTrack.spotifyUrl) : null;

  const yearsWithAlbums = new Set<number>();
  for (const a of albums) {
    const y = parseInt((a.releaseDate || '').slice(0, 4), 10);
    if (!isNaN(y)) yearsWithAlbums.add(y);
  }
  const yearNav: number[] = [];
  for (let y = YEAR_NAV_START; y <= YEAR_NAV_END; y++) yearNav.push(y);

  // Sync favorites back to localStorage
  useEffect(() => {
    localStorage.setItem('bts_music_favorites', JSON.stringify(favorites));
  }, [favorites]);

  // Batch 104: the bottom player's heart writes the same key —
  // stay in sync while both are on screen.
  useEffect(() => {
    const reload = () => {
      try {
        const stored = localStorage.getItem('bts_music_favorites');
        if (stored) setFavorites(JSON.parse(stored));
      } catch { /* noop */ }
    };
    window.addEventListener('bts-favorites-changed', reload);
    return () => window.removeEventListener('bts-favorites-changed', reload);
  }, []);

  const toggleFavorite = (albumId: string, event: React.MouseEvent) => {
    event.stopPropagation();
    event.preventDefault();
    const next = favorites.includes(albumId)
      ? favorites.filter(id => id !== albumId)
      : [...favorites, albumId];
    setFavorites(next);
    try {
      localStorage.setItem('bts_music_favorites', JSON.stringify(next));
    } catch { /* noop */ }
    window.dispatchEvent(new Event('bts-favorites-changed'));
  };

  // Batch 211 — only community picks are fetched now (the album
  // list comes from the discography config above). Approved
  // submissions whose only source is a self-hosted audio file are
  // never shown — they cannot play anymore.
  const fetchCommunityPicks = async () => {
    try {
      const subRes = await fetch('/api/music/submissions');
      if (!subRes.ok) return;
      const subData = await subRes.json();
      if (!subData || !Array.isArray(subData.submissions)) return;
      const picks: CommunityPick[] = subData.submissions
        .filter((s: any) => {
          if (s.status !== 'approved') return false;
          const hasSpotify = !!(s.spotifyUrl || s.spotifyEmbed);
          const yt = s.youtubeUrl || '';
          const audioIsYt = typeof s.audioUrl === 'string' && /youtu\.?be/i.test(s.audioUrl);
          return hasSpotify || !!yt || audioIsYt;
        })
        .map((s: any) => ({
          id: s.id,
          title: s.title || 'Official Track',
          artist: s.artist || 'BTS',
          spotifyUrl: s.spotifyUrl || '',
          spotifyEmbed: s.spotifyEmbed || '',
          youtubeUrl: s.youtubeUrl || (typeof s.audioUrl === 'string' && /youtu\.?be/i.test(s.audioUrl) ? s.audioUrl : ''),
          coverUrl: s.coverUrl || s.thumbnailUrl || 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg',
          genre: s.genre || s.album || '2026',
          submittedBy: s.submittedBy || 'admin',
          displayName: s.displayName || 'ARMY Curator',
          description: s.description || s.notes || 'Curated track',
        }));
      setCommunityPicks(picks);
    } catch {
      // quiet ignore
    }
  };

  // Poll for fresh submissions occasionally (Batch 148: 60s is plenty fresh)
  useEffect(() => {
    fetchCommunityPicks();
    const interval = setInterval(fetchCommunityPicks, 60000);
    return () => clearInterval(interval);
  }, []);

  // Handle auto-fetching when pasting Spotify, YouTube, or music link
  const syncMusicMetadata = async (urlStr: string) => {
    if (!urlStr || !urlStr.trim()) return;
    const cleanInput = urlStr.trim();

    setIsResolving(true);
    setFormError('');
    setFormSuccess('');

    try {
      // 1. If it's a Spotify link/embed, try direct oEmbed
      const parsedSpotify = parseSpotifyInput(cleanInput);
      if (parsedSpotify) {
        try {
          const oembedUrl = `https://open.spotify.com/oembed?url=${encodeURIComponent(parsedSpotify.canonicalUrl)}`;
          const response = await fetch(oembedUrl);
          if (response.ok) {
            const oembedData = await response.json();
            if (oembedData && oembedData.title) {
              let title = oembedData.title;
              let artist = oembedData.author_name || 'BTS';
              if (title.includes(' - Song by ')) {
                const parts = title.split(' - Song by ');
                title = parts[0];
                artist = parts[1] || artist;
              } else if (title.includes(' - song by ')) {
                const parts = title.split(' - song by ');
                title = parts[0];
                artist = parts[1] || artist;
              }
              setFormTitle(title);
              setFormArtist(artist);
              setFormCoverUrl(oembedData.thumbnail_url || 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg');
              setFormSuccess('Spotify metadata synchronized in real-time! 🎧🎉');
              setIsResolving(false);
              return;
            }
          }
        } catch (e) {
          console.warn('Direct spotify oEmbed error:', e);
        }
      }

      // 2. Call backend universal identifier (handles YouTube, Spotify, and song titles)
      const res = await fetch('/api/music/identify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: cleanInput, query: cleanInput })
      });

      if (res.ok) {
        const data = await res.json();
        if (data && data.title) {
          setFormTitle(data.title);
          setFormArtist(data.artist || 'BTS');
          if (data.coverUrl || data.thumbnail) {
            setFormCoverUrl(data.coverUrl || data.thumbnail);
          }
          if (data.era || data.genre) {
            setFormEra(data.era || data.genre);
          }
          if (data.type === 'youtube') {
            // Batch 211 — a YouTube link resolves into the YouTube
            // tab now (the old 'custom' audio tab is gone).
            setSubmissionType('youtube');
            setIdentityYoutubeUrl(data.youtubeUrl || cleanInput);
            validateYoutubeMusicUrl(data.youtubeUrl || cleanInput);
          }
          setFormSuccess(`Music recognized: "${data.title}" by ${data.artist || 'BTS'}! 🎧🎉`);
          setIsResolving(false);
          return;
        }
      }

      // Fallback
      if (parsedSpotify) {
        setFormTitle(`Spotify ${parsedSpotify.type.toUpperCase()}`);
        setFormArtist('BTS');
        setFormCoverUrl('https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg');
      }
    } catch (err) {
      console.error('Music resolver error:', err);
    } finally {
      setIsResolving(false);
    }
  };

  const syncSpotifyMetadata = syncMusicMetadata;

  // Watch input link to trigger real-time auto-fetch
  useEffect(() => {
    const trimmed = spotifyLink.trim();
    if (trimmed) {
      const timer = setTimeout(() => {
        syncMusicMetadata(trimmed);
      }, 500);
      return () => clearTimeout(timer);
    }
  }, [spotifyLink]);

  // YouTube Song Validator & Metadata Handler for User Submissions
  const validateYoutubeMusicUrl = async (urlStr: string) => {
    const trimmed = urlStr.trim();
    if (!trimmed) {
      setIdentityVideoId('');
      setIdentityThumbnail('');
      return;
    }

    const vidId = getYoutubeVideoId(trimmed);
    if (!vidId) {
      setIdentityVideoId('');
      setIdentityThumbnail('');
      return;
    }

    setIdentityVideoId(vidId);
    const thumb = `https://img.youtube.com/vi/${vidId}/hqdefault.jpg`;
    setIdentityThumbnail(thumb);
    setIsValidatingYoutube(true);

    try {
      const oembedRes = await fetch(`https://noembed.com/embed?url=https://www.youtube.com/watch?v=${vidId}`);
      if (oembedRes.ok) {
        const oembedData = await oembedRes.json();
        if (oembedData && oembedData.title) {
          let title = oembedData.title;
          let artist = oembedData.author_name || 'BTS';
          if (title.includes(' - ')) {
            const parts = title.split(' - ');
            artist = parts[0].trim();
            title = parts.slice(1).join(' - ').trim();
          }
          title = title.replace(/\(Official MV\)|\(Official Music Video\)|\[Official MV\]|\(MV\)/gi, '').trim();
          setIdentityVideoTitle(title);
          setIdentityArtist(artist);
        }
      }
    } catch {
      if (!identityVideoTitle) {
        setIdentityVideoTitle('BTS Music Video');
      }
    } finally {
      setIsValidatingYoutube(false);
    }
  };

  // Inline registration handle
  const handleRegisterUserInline = async (e: React.FormEvent) => {
    e.preventDefault();
    setRegisterError('');
    setRegisterSuccess('');
    if (!registerUsername.trim()) {
      setRegisterError('Username is required.');
      return;
    }
    if (!registerDisplayName.trim()) {
      setRegisterError('Display name is required.');
      return;
    }
    const cleanUsername = registerUsername.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (cleanUsername.length < 3) {
      setRegisterError('Username must be at least 3 letters/numbers without spaces.');
      return;
    }
    const ok = await registerUser(cleanUsername, registerDisplayName.trim());
    if (ok) {
      setRegisterSuccess('Identity established successfully! 💜');
    } else {
      setRegisterError('Registration failed. Username may be taken.');
    }
  };

  // Fetch user submission statuses
  const fetchMySubmissions = async () => {
    setIsLoadingMySubmissions(true);
    try {
      const res = await fetch('/api/music/submissions');
      if (res.ok) {
        const data = await res.json();
        const list = Array.isArray(data.submissions) ? data.submissions : [];
        const uname = (currentUser?.username || registerUsername || localStorage.getItem('bts_music_curator_username') || '').toLowerCase();
        const filtered = uname ? list.filter((s: any) => (s.username || s.submittedBy || '').toLowerCase().includes(uname)) : list;
        setMySubmissionsList(filtered.length > 0 ? filtered : list.slice(0, 10));
      }
    } catch {
    } finally {
      setIsLoadingMySubmissions(false);
    }
  };

  // Submit music request to Admin Panel
  const handleMusicSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    setFormSuccess('');

    // Batch 241 — username only, no login/password.
    if (!formCountry) {
      setFormError('Please select your country — it lights up on the ARMY World Map!');
      return;
    }

    const submitUsername = profileHandle() || currentUser?.username || registerUsername.trim() || `army_${Math.floor(1000 + Math.random() * 9000)}`;
    const submitDisplayName = profileName() || currentUser?.displayName || registerDisplayName.trim() || 'ARMY Fan';

    let finalTitle = formTitle.trim();
    let finalArtist = formArtist.trim() || 'BTS';
    let finalAudioUrl = '';
    let finalSpotifyUrl = '';
    let finalSpotifyEmbed = '';
    let finalCover = formCoverUrl.trim();

    if (submissionType === 'youtube') {
      const cleanYt = identityYoutubeUrl.trim();
      if (!cleanYt) {
        setFormError('Please enter a YouTube video URL.');
        return;
      }
      const vidId = identityVideoId || getYoutubeVideoId(cleanYt);
      if (!vidId) {
        setFormError('Please enter a valid YouTube music video link.');
        return;
      }
      finalTitle = identityVideoTitle.trim() || 'BTS Music Video';
      finalArtist = identityArtist.trim() || 'BTS';
      finalAudioUrl = cleanYt;
      finalCover = identityThumbnail || `https://img.youtube.com/vi/${vidId}/hqdefault.jpg`;
    } else if (submissionType === 'spotify') {
      const linkTrimmed = spotifyLink.trim();
      if (!linkTrimmed) {
        setFormError('A valid Spotify track, album, playlist or YouTube music link is required.');
        return;
      }
      if (linkTrimmed.includes('youtube.com') || linkTrimmed.includes('youtu.be')) {
        finalAudioUrl = linkTrimmed;
        finalTitle = finalTitle || 'BTS Broadcast Audio';
      } else {
        const parsed = parseSpotifyInput(linkTrimmed);
        if (parsed) {
          finalTitle = finalTitle || `Spotify ${parsed.type.toUpperCase()}`;
          finalSpotifyUrl = parsed.canonicalUrl;
          finalSpotifyEmbed = parsed.embedUrl;
        } else {
          finalTitle = finalTitle || linkTrimmed;
          finalSpotifyUrl = linkTrimmed;
        }
      }
      if (!finalCover) {
        finalCover = 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg';
      }
    }

    setSubmitting(true);

    const submissionPayload = {
      id: 'msub_' + Date.now(),
      title: finalTitle,
      artist: finalArtist,
      audioUrl: finalAudioUrl,
      youtubeUrl: submissionType === 'youtube' ? finalAudioUrl : '',
      spotifyUrl: finalSpotifyUrl,
      spotifyEmbed: finalSpotifyEmbed,
      description: formDescription.trim() || identityNotes.trim() || `${submissionType.toUpperCase()} track pitch by ARMY`,
      genre: submissionType === 'youtube' ? identityEra : formEra,
      album: `Era ${submissionType === 'youtube' ? identityEra : formEra}`,
      tags: [submissionType, 'request', 'community'],
      coverUrl: finalCover,
      thumbnailUrl: finalCover,
      submittedBy: submitDisplayName,
      username: submitUsername,
      country: formCountry, // Batch 91
      submittedAt: new Date().toISOString(),
      status: 'pending' // Must be approved by Admin before appearing in public catalog!
    };

    try {
      const res = await fetch('/api/music/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(submissionPayload)
      });

      // Cache locally to ensure immediate visibility in requests queue
      try {
        const cached = localStorage.getItem('fs_col_cache_music_submissions');
        const list = cached ? JSON.parse(cached) : [];
        list.unshift(submissionPayload);
        localStorage.setItem('fs_col_cache_music_submissions', JSON.stringify(list));
      } catch {}

      saveCountry(formCountry);
      pinCountry(formCountry);
      ensureProfile(submitDisplayName || submitUsername, { country: formCountry });
      setFormSuccess('Track request submitted directly to Admin Music Requests queue! ⏳ Once reviewed and approved by an administrator, your track will be published live to the public music catalog. 💜');
      setSpotifyLink('');
      setFormTitle('');
      setFormArtist('');
      setFormCoverUrl('');
      setFormDescription('');
      setIdentityYoutubeUrl('');
      setIdentityVideoTitle('');
      setIdentityThumbnail('');
      setIdentityVideoId('');
      setIdentityNotes('');
      fetchMySubmissions();
    } catch (err: any) {
      setFormError(err.message || 'Error submitting music request. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  // Format Date cleanly
  const formatDate = (isoStr: string | undefined) => {
    if (!isoStr) return 'Recently Shared';
    try {
      const date = new Date(isoStr);
      return date.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric'
      });
    } catch {
      return 'Recently';
    }
  };

  // Batch 211 — album filtering: search across titles, title
  // tracks and track names; the year nav filters by release year;
  // 'All' shows every year. Favorites filter applies on top.
  const filteredAlbums = albums.filter((album) => {
    const query = searchQuery.toLowerCase().trim();
    const matchesSearch = !query ||
      album.title.toLowerCase().includes(query) ||
      (album.titleTrack || '').toLowerCase().includes(query) ||
      (album.type || '').toLowerCase().includes(query) ||
      album.tracks.some((t) => t.toLowerCase().includes(query));
    const year = parseInt((album.releaseDate || '').slice(0, 4), 10);
    const matchesYear = selectedYear === 'All' || year === selectedYear;
    const matchesFav = !showFavoritesOnly || favorites.includes(album.id);
    return matchesSearch && matchesYear && matchesFav;
  }).sort((a, b) => (a.releaseDate || '').localeCompare(b.releaseDate || ''));

  // Batch 104: Streaming Goals cover art + play always use the
  // FULL list, never a filtered view (e.g. Favorites-only).
  const trackMetaForGoals: Record<string, { coverUrl: string; spotifyUrl: string }> = {};
  for (const album of albums) {
    for (const t of album.tracks) {
      trackMetaForGoals[t.toLowerCase()] = {
        coverUrl: album.coverUrl || '',
        spotifyUrl: album.spotifyCanonicalUrl || album.spotifyUrl || '',
      };
    }
  }

  // Streaming Goals "play" — jump to the album that holds the song
  // and open its Spotify embed (the audio player is retired here).
  const jumpToAlbumForTrack = (title: string) => {
    const norm = (s: string) => s.toLowerCase().replace(/\s*\([^)]*\)\s*/g, '').replace(/['’]/g, "'").trim();
    const want = norm(title);
    const found = albums.find((a) =>
      a.tracks.some((t) => {
        const n = norm(t);
        return n === want || n.startsWith(want) || want.startsWith(n);
      })
    );
    if (!found) return;
    const year = parseInt((found.releaseDate || '').slice(0, 4), 10);
    if (!isNaN(year)) setSelectedYear(year);
    setExpandedAlbumId(found.id);
    window.setTimeout(() => {
      document.getElementById(`music-album-${found.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 120);
  };

  const toggleAlbumTracks = (albumId: string) => {
    setExpandedTracks((prev) => ({ ...prev, [albumId]: !prev[albumId] }));
  };

  return (
    <div className="min-h-screen bg-[#070412] text-stone-100 py-4 px-4 md:px-8 font-sans" id="spotify-music-page-root">
      <div className="max-w-7xl mx-auto space-y-6">

        {/* Batch 231 — the Music header (title + subtitle + Spotify
            tip) is removed entirely at the owner's word ("full katba").
            The year navigation follows directly. */}

        {/* Batch 211 — year navigation (owner 2026-11-30): 2013 to
            2026, derived from each album's release year. Years with
            no release are greyed out; 'All' lists every year. */}
        <div
          className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1 music-year-nav"
          role="tablist"
          aria-label="Browse music by year"
        >
          <button
            onClick={() => setSelectedYear('All')}
            className={`shrink-0 px-3.5 py-2 rounded-full text-xs font-extrabold font-mono transition-all cursor-pointer border ${
              selectedYear === 'All'
                ? 'bg-gradient-to-r from-purple-600 to-pink-600 text-white border-purple-400/40 shadow-lg shadow-purple-900/30'
                : 'bg-black/30 text-stone-300 border-purple-500/20 hover:border-purple-400/50'
            }`}
          >
            All Years
          </button>
          {yearNav.map((year) => {
            const hasAlbums = yearsWithAlbums.has(year);
            const count = albums.filter((a) => parseInt((a.releaseDate || '').slice(0, 4), 10) === year).length;
            const isActive = selectedYear === year;
            return (
              <button
                key={year}
                onClick={() => { if (hasAlbums) setSelectedYear(year); }}
                disabled={!hasAlbums}
                title={hasAlbums ? `${count} release${count === 1 ? '' : 's'} in ${year}` : `No BTS release in ${year}`}
                className={`shrink-0 px-3.5 py-2 rounded-full text-xs font-extrabold font-mono transition-all border ${
                  isActive
                    ? 'bg-gradient-to-r from-purple-600 to-pink-600 text-white border-purple-400/40 shadow-lg shadow-purple-900/30'
                    : hasAlbums
                      ? 'bg-black/30 text-stone-300 border-purple-500/20 hover:border-purple-400/50 cursor-pointer'
                      : 'bg-black/15 text-stone-600 border-white/5 cursor-not-allowed opacity-50'
                }`}
              >
                {year}{hasAlbums && count > 1 ? ` (${count})` : ''}
              </button>
            );
          })}
        </div>

        {/* Batch 195 — mobile: the controls hide behind a drop-down
            toggle (owner 2026-11-23) so the album list starts higher.
            The grid-rows trick animates the drop; on desktop
            (lg:grid-rows-[1fr]) the panel is always open. The dot
            shows when any filter is active. */}
        <button
          onClick={() => setFiltersOpen(o => !o)}
          aria-expanded={filtersOpen}
          className="lg:hidden w-full flex items-center justify-between px-4 py-3 rounded-2xl bg-black/30 border border-purple-500/15 text-stone-200 cursor-pointer"
        >
          <span className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider font-mono">
            <SlidersHorizontal className="w-4 h-4 text-purple-400" />
            Search &amp; Filters
            {(searchQuery || showFavoritesOnly) && (
              <span className="w-2 h-2 rounded-full bg-purple-400" title="A filter is active" />
            )}
          </span>
          <ChevronDown className={`w-4 h-4 text-purple-400 transition-transform duration-300 ${filtersOpen ? 'rotate-180' : ''}`} />
        </button>
        <div className={`grid transition-all duration-300 ease-in-out lg:grid-rows-[1fr] ${filtersOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}>
          <div className="overflow-hidden min-h-0">
        {/* Central Controls: Search, Favorites and Share Button */}
        <div className="bg-black/30 border border-purple-500/10 backdrop-blur-md p-4 sm:p-6 rounded-3xl flex flex-col md:flex-row gap-4 items-center justify-between shadow-2xl">

          {/* Leftside: Search */}
          <div className="flex flex-col sm:flex-row items-stretch gap-3 w-full md:w-auto flex-1">
            <div className="relative flex-grow max-w-md">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-purple-400/60" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search albums, songs, or title tracks..."
                className="w-full bg-[#0a061b]/80 border border-purple-500/15 hover:border-purple-500/30 focus:border-purple-400 rounded-2xl pl-10 pr-4 py-2.5 text-xs text-stone-200 focus:outline-none placeholder:text-stone-600 transition-all font-sans"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-stone-500 hover:text-white"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Rightside: Favorites + Submit Track Action Button */}
          <div className="flex items-center gap-2.5 w-full md:w-auto">
            {/* Batch 104 — Favorites filter (owner's pick #7), now for albums */}
            <button
              onClick={() => setShowFavoritesOnly((v) => !v)}
              className={`flex-1 md:flex-none px-4 py-3 font-mono text-xs font-bold uppercase rounded-2xl flex items-center justify-center gap-2 transition-all select-none cursor-pointer border ${
                showFavoritesOnly
                  ? 'bg-gradient-to-r from-pink-600 to-rose-600 text-white border-pink-400/40 shadow-lg shadow-pink-600/25'
                  : 'bg-black/30 text-pink-300 border-pink-500/25 hover:border-pink-400/50'
              }`}
              title="Show only your favorite albums"
            >
              <Heart className={`w-4 h-4 ${showFavoritesOnly ? 'fill-current' : ''}`} />
              <span>Favorites ({favorites.length})</span>
            </button>
            <button
              onClick={() => {
                // Batch 241 — username only, no login.
                setShowSubmissionForm(true);
                setFormError('');
                setFormSuccess('');
              }}
              className="w-full md:w-auto px-6 py-3 bg-gradient-to-r from-purple-600 to-pink-600 hover:from-purple-500 hover:to-pink-500 active:scale-95 text-white font-mono text-xs font-bold uppercase rounded-2xl flex items-center justify-center gap-2 transition-all select-none cursor-pointer shadow-lg shadow-purple-600/25 hover:shadow-purple-600/40"
            >
              <Plus className="w-4 h-4" />
              <span>Submit Track</span>
            </button>
          </div>
        </div>
          </div>
        </div>

        {/* Batch 211 — album list for the selected year */}
        {filteredAlbums.length === 0 ? (
          <div className="text-center py-24 bg-black/15 border border-purple-500/5 rounded-3xl p-8 max-w-md mx-auto space-y-4">
            <Disc className="w-12 h-12 text-purple-500/30 mx-auto animate-spin" style={{ animationDuration: '8s' }} />
            <h3 className="font-bold text-stone-300 text-sm font-mono uppercase tracking-wide">No Releases Found</h3>
            <p className="text-xs text-stone-500 leading-relaxed">
              {showFavoritesOnly
                ? 'No favorite albums in this selection yet. Tap the heart on any album below to add it here.'
                : searchQuery
                  ? 'No album or song matches that search. Try another title.'
                  : 'No BTS release in this year yet.'}
            </p>
            {(searchQuery || showFavoritesOnly) && (
              <button
                onClick={() => { setSearchQuery(''); setShowFavoritesOnly(false); }}
                className="px-4 py-2 bg-purple-950/60 hover:bg-purple-900/60 border border-purple-500/25 rounded-xl text-stone-300 font-mono text-[10px] uppercase font-bold"
              >
                Clear Filters
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start pb-4" id="music-album-list">
            {filteredAlbums.map((album) => {
              const isFav = favorites.includes(album.id);
              const isExpanded = expandedAlbumId === album.id;
              const showAll = !!expandedTracks[album.id];
              const visibleTracks = showAll ? album.tracks : album.tracks.slice(0, 8);
              const discColor = album.discColor || '#9333ea';
              return (
                <article
                  key={album.id}
                  id={`music-album-${album.id}`}
                  className="music-album-card w-full rounded-3xl bg-black/30 border border-purple-500/10 overflow-hidden shadow-2xl scroll-mt-24"
                >
                  {/* Album header: cover + meta */}
                  <div className="flex gap-4 p-4 sm:p-5">
                    <div className="relative shrink-0">
                      <img
                        src={album.coverUrl || 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg'}
                        alt={`${album.title} cover`}
                        referrerPolicy="no-referrer"
                        loading="lazy"
                        className="w-20 h-20 sm:w-24 sm:h-24 rounded-2xl object-cover border border-white/10 shadow-lg"
                      />
                      <span
                        className="absolute -bottom-1.5 -right-1.5 w-5 h-5 rounded-full ring-2 ring-[#070412]"
                        style={{ background: `radial-gradient(circle at 35% 30%, ${discColor} 0%, #17131f 75%)` }}
                        title="Album colour"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <h2 className="font-extrabold text-stone-100 text-base sm:text-lg leading-tight">
                          {album.title}
                        </h2>
                        <button
                          onClick={(e) => toggleFavorite(album.id, e)}
                          className={`p-2 rounded-xl border transition-all cursor-pointer shrink-0 ${
                            isFav
                              ? 'bg-pink-600/25 border-pink-500/50 text-pink-400 hover:bg-pink-500/30'
                              : 'bg-black/40 border-purple-500/10 text-stone-400 hover:text-pink-300 hover:bg-black/60'
                          }`}
                          title={isFav ? 'Remove from Favorites' : 'Mark Favorite'}
                        >
                          <Heart className={`w-4 h-4 ${isFav ? 'fill-current' : ''}`} />
                        </button>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                        <span className="px-2 py-0.5 rounded-full bg-purple-950/50 border border-purple-500/10 text-[9px] text-purple-300 font-bold uppercase tracking-wider">
                          {album.type || 'Album'}
                        </span>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/40 border border-white/5 text-[9px] text-stone-400 font-mono">
                          <Calendar className="w-2.5 h-2.5" /> {formatReleaseDate(album.releaseDate)}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-black/40 border border-white/5 text-[9px] text-stone-400 font-mono">
                          {album.tracks.length} track{album.tracks.length === 1 ? '' : 's'}
                        </span>
                      </div>
                      {album.titleTrack && (
                        <p className="text-[11.5px] text-stone-400 mt-1.5 truncate">
                          Title track: <span className="text-purple-300 font-semibold">{album.titleTrack}</span>
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Numbered tracklist (titles only — no lyrics) */}
                  {album.tracks.length > 0 && (
                    <div className="px-4 sm:px-5 pb-3">
                      <p className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-purple-400 font-bold pb-2">
                        <ListMusic className="w-3.5 h-3.5" /> Tracklist
                      </p>
                      <ol className="space-y-1">
                        {visibleTracks.map((track, i) => (
                          <li key={`${album.id}-${i}`} className="flex items-baseline gap-2.5 text-xs text-stone-300">
                            <span className="w-5 shrink-0 text-right font-mono text-[10px] text-stone-500">{i + 1}.</span>
                            <span className="truncate">{track}</span>
                          </li>
                        ))}
                      </ol>
                      {album.tracks.length > 8 && (
                        <button
                          onClick={() => toggleAlbumTracks(album.id)}
                          className="mt-2 text-[11px] font-mono font-bold text-purple-300 hover:text-purple-200 cursor-pointer flex items-center gap-1"
                        >
                          {showAll ? 'Show fewer tracks' : `Show all ${album.tracks.length} tracks`}
                          <ChevronDown className={`w-3 h-3 transition-transform ${showAll ? 'rotate-180' : ''}`} />
                        </button>
                      )}
                    </div>
                  )}

                  {/* Spotify play controls */}
                  <div className="px-4 sm:px-5 pb-4 sm:pb-5 space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      {album.spotifyEmbedUrl ? (
                        <button
                          onClick={() => setExpandedAlbumId(isExpanded ? null : album.id)}
                          className={`px-4 py-2.5 rounded-full text-xs font-extrabold flex items-center gap-1.5 cursor-pointer transition-all ${
                            isExpanded
                              ? 'bg-[#1db954] text-white shadow-lg shadow-green-950/30'
                              : 'bg-gradient-to-r from-purple-600 to-pink-600 text-white hover:opacity-90 shadow-lg shadow-purple-900/30'
                          }`}
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                          {isExpanded ? 'Hide Spotify Player' : 'Play on Spotify'}
                        </button>
                      ) : null}
                      {album.spotifyCanonicalUrl ? (
                        <a
                          href={album.spotifyCanonicalUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="spotify-badge px-3 py-2.5 text-[11px] font-mono font-bold rounded-full flex items-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <Music className="w-3.5 h-3.5" /> Open on Spotify
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      ) : (
                        <span className="text-[11px] text-stone-500">Spotify link not added yet — the admin can add it in the Discography settings.</span>
                      )}
                    </div>

                    {/* Lazy Spotify album embed — the iframe is only
                        rendered once the album is expanded, so the
                        page stays light with 21 albums on it. */}
                    {isExpanded && album.spotifyEmbedUrl && (
                      <div className="rounded-2xl overflow-hidden border border-[#1db954]/30 shadow-inner bg-black">
                        <iframe
                          src={album.spotifyEmbedUrl}
                          width="100%"
                          height="352"
                          frameBorder="0"
                          allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
                          loading="lazy"
                          title={`Listen to ${album.title} on Spotify`}
                        />
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {/* Batch 211 — Community Picks: admin-approved visitor
            submissions that play on Spotify or YouTube. Legacy
            self-hosted audio submissions are never listed here. */}
        {communityPicks.length > 0 && (
          <section className="space-y-3 pb-4">
            <div className="space-y-1">
              <h2 className="text-base md:text-lg font-extrabold tracking-tight text-white">
                💜 Community Picks
              </h2>
              <p className="text-stone-400 text-xs">
                Tracks shared by ARMY and approved by the admin — playing on Spotify or YouTube.
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {communityPicks.map((pick) => {
                const spotifyEmbed = getEmbeddedPlayerUrl(pick.spotifyEmbed || pick.spotifyUrl);
                const ytEmbed = !spotifyEmbed && pick.youtubeUrl ? getYoutubeEmbedUrl(pick.youtubeUrl) : '';
                return (
                  <article key={pick.id} className="rounded-3xl bg-black/30 border border-purple-500/10 overflow-hidden shadow-2xl">
                    <div className="flex items-center gap-3 p-4">
                      <img
                        src={pick.coverUrl}
                        alt=""
                        referrerPolicy="no-referrer"
                        loading="lazy"
                        className="w-12 h-12 rounded-xl object-cover border border-white/10 shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <h3 className="font-extrabold text-stone-100 text-sm truncate">{pick.title}</h3>
                        <p className="text-[11.5px] text-stone-400 truncate">
                          {pick.artist} · <span className="inline-flex items-center gap-1"><User className="w-3 h-3 text-purple-400" />@{pick.submittedBy}</span>
                        </p>
                      </div>
                      <span className="px-2 py-0.5 rounded-full bg-purple-950/50 border border-purple-500/10 text-[9px] text-purple-300 font-bold uppercase tracking-wider shrink-0">
                        Era {pick.genre || 'BTS'}
                      </span>
                    </div>
                    {spotifyEmbed ? (
                      <div className="px-4 pb-4">
                        <div className="rounded-xl overflow-hidden border border-[#1db954]/30 bg-black">
                          <iframe
                            src={spotifyEmbed}
                            width="100%"
                            height="152"
                            frameBorder="0"
                            allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
                            loading="lazy"
                            title={`Listen to ${pick.title} on Spotify`}
                          />
                        </div>
                      </div>
                    ) : ytEmbed ? (
                      <div className="px-4 pb-4">
                        <div className="rounded-xl overflow-hidden border border-red-500/30 bg-black aspect-video">
                          <iframe
                            src={ytEmbed}
                            width="100%"
                            height="100%"
                            frameBorder="0"
                            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                            allowFullScreen
                            loading="lazy"
                            title={`Watch ${pick.title} on YouTube`}
                          />
                        </div>
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          </section>
        )}

        {/* Batch 240 — ARIRANG track list: Spotify embed listening
            (one lazy embed at a time) + lyrics. Custom audio OFF. */}
        {arirangTracks.length > 0 && (
          <section className="rounded-3xl border border-purple-500/20 bg-black/40 p-4 md:p-6 space-y-3" id="arirang-track-list">
            <div className="flex items-center gap-2">
              <ListMusic className="w-5 h-5 text-purple-400" />
              <h2 className="text-base md:text-lg font-extrabold text-white uppercase tracking-wide">ARIRANG — Spotify &amp; Lyrics</h2>
              <span className="text-[10px] font-mono text-purple-300">{arirangTracks.length} songs</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {arirangTracks.map((t: any, i: number) => {
                const isSelected = spotifyTrackId === t.id;
                return (
                  <div key={t.id || i} className={`flex items-center gap-3 rounded-2xl border px-3 py-2.5 ${isSelected ? 'border-purple-400/60 bg-purple-950/40' : 'border-white/10 bg-white/[0.03]'}`}>
                    {t.coverUrl ? (
                      <img src={t.coverUrl} alt="" className="w-10 h-10 rounded-lg object-cover shrink-0" loading="lazy" referrerPolicy="no-referrer" />
                    ) : (
                      <span className="w-10 h-10 rounded-lg bg-purple-950/60 flex items-center justify-center shrink-0"><Music className="w-4 h-4 text-purple-300" /></span>
                    )}
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-bold text-white truncate">{t.title}</p>
                      <p className="text-[11px] text-stone-400 truncate">{t.artist || 'BTS'}{t.duration ? ` · ${t.duration}` : ''}</p>
                    </div>
                    <button
                      onClick={() => setSpotifyTrackId(isSelected ? null : t.id)}
                      className="shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-gradient-to-r from-purple-600 to-pink-600 text-white text-xs font-extrabold cursor-pointer hover:opacity-90"
                      title={`Listen to ${t.title} on Spotify`}
                    >
                      <Play className="w-3.5 h-3.5" /> Spotify
                    </button>
                    {(t.lyrics || t.lyricsKo || t.lyricsEn) && (
                      <button
                        onClick={() => audioPlayer.openLyrics({
                          id: t.id, title: t.title, artist: t.artist || 'BTS', duration: t.duration || '3:30',
                          audioUrl: '', lyrics: t.lyrics || '', lyricsKo: t.lyricsKo || '', lyricsEn: t.lyricsEn || '',
                          spotifyUrl: t.spotifyUrl || '', coverUrl: t.coverUrl || '',
                        } as any)}
                        className="shrink-0 px-3 py-1.5 rounded-full border border-purple-500/40 text-purple-200 text-xs font-bold cursor-pointer hover:bg-purple-500/15"
                        title={`${t.title} lyrics`}
                      >
                        Lyrics
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            {spotifyTrack && spotifyTrackEmbed && (
              <iframe
                key={spotifyTrack.id}
                src={spotifyTrackEmbed}
                title={`Spotify — ${spotifyTrack.title}`}
                className="w-full rounded-2xl border border-white/10"
                height={152}
                loading="lazy"
                allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
              />
            )}
          </section>
        )}

        {/* ARMY Streaming Goals (Batch 93) — AFTER the album list
            (owner's placement): one box, five rows visible, the
            rest scroll down inside it.
            Batch 236: the tall Type 6 skyscraper sits on the RIGHT
            of this section — moved here from the end of news
            articles (owner: 2 ads at the article end, move the
            tall one beside Streaming Goals). On mobile it stacks
            below the goals box. */}
        <div className="pb-28 flex flex-col lg:flex-row gap-4 items-start">
          <div className="flex-1 min-w-0 w-full">
            <StreamingGoals
              goals={passedConfig?.streamingGoals}
              trackMeta={trackMetaForGoals}
              onPlay={jumpToAlbumForTrack}
            />
          </div>
          <div className="space-y-1.5 shrink-0 mx-auto lg:mx-0">
            <p className="text-center text-[9px] font-mono tracking-[0.25em] text-zinc-500">ADVERTISEMENT</p>
            <AdsterraAd type={6} />
          </div>
        </div>

        {/* SUBMISSION MODAL DRAWER OVERLAY */}
        <AnimatePresence>
          {showSubmissionForm && (
            <div id="spotify-music-submission-overlay" className="fixed inset-0 z-[100000] flex items-center justify-center bg-black/80 backdrop-blur-md p-4 overflow-y-auto">
              <motion.div
                initial={{ opacity: 0, scale: 0.95, y: 15 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: 15 }}
                transition={{ duration: 0.25 }}
                className="w-full max-w-xl bg-[#090618] border border-purple-500/20 rounded-3xl p-6 md:p-8 space-y-6 shadow-2xl relative"
              >

                {/* Header title */}
                <div className="flex justify-between items-center pb-3 border-b border-purple-500/10">
                  <div className="flex items-center gap-2 text-stone-100">
                    <div className="p-1.5 bg-purple-950/60 border border-purple-500/20 rounded-lg">
                      <Music className="w-4 h-4 text-purple-400" />
                    </div>
                    <div>
                      <h3 className="font-extrabold text-sm md:text-base uppercase tracking-wider font-mono bg-clip-text text-transparent bg-gradient-to-r from-purple-200 to-pink-200">
                        Submit Music Request
                      </h3>
                      <p className="text-[10px] text-stone-400">Routes directly to Admin Music Requests queue for review</p>
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      setShowSubmissionForm(false);
                      setFormError('');
                      setFormSuccess('');
                    }}
                    className="text-stone-400 hover:text-white p-1 rounded-full bg-black/40 border border-purple-500/5 hover:border-purple-500/20 transition-all select-none cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* Verification/Registration block inside if NO established ARMY user session */}
                {!currentUser && !profileName() ? (
                  <div className="space-y-4 p-4 md:p-5 rounded-2xl bg-purple-950/15 border border-purple-500/20">
                    <div className="flex gap-2 text-stone-300">
                      <AlertCircle className="w-5 h-5 text-purple-400 shrink-0" />
                      <div className="space-y-1">
                        <span className="font-mono text-xs uppercase font-extrabold text-white block">Identity Required</span>
                        <p className="text-[11px] text-stone-400 leading-relaxed">
                          To keep track of curation history and prevent duplicate pitches, you need active, unique username coordinates to share songs. Pitch your custom handle below!
                        </p>
                      </div>
                    </div>

                    <form onSubmit={handleRegisterUserInline} className="space-y-3 pt-2">
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <label className="text-[10px] font-mono text-purple-300 uppercase block font-bold">Curator Username*</label>
                          <input
                            type="text"
                            required
                            placeholder="e.g. bts_fan_99"
                            value={registerUsername}
                            onChange={(e) => setRegisterUsername(e.target.value)}
                            className="w-full bg-[#04020a]/90 text-stone-200 border border-purple-500/10 hover:border-purple-500/25 focus:border-purple-400 rounded-xl px-3 py-2 text-xs focus:outline-none placeholder:text-stone-700 font-mono"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[10px] font-mono text-purple-300 uppercase block font-bold">Display Profile Name*</label>
                          <input
                            type="text"
                            required
                            placeholder="e.g. Taehyung Lover"
                            value={registerDisplayName}
                            onChange={(e) => setRegisterDisplayName(e.target.value)}
                            className="w-full bg-[#04020a]/90 text-stone-200 border border-purple-500/10 hover:border-purple-500/25 focus:border-purple-400 rounded-xl px-3 py-2 text-xs focus:outline-none placeholder:text-stone-700"
                          />
                        </div>
                      </div>

                      {registerError && <p className="text-xxs text-red-400 font-mono">⚠️ {registerError}</p>}
                      {registerSuccess && <p className="text-xxs text-emerald-400 font-mono">✓ {registerSuccess}</p>}

                      <button
                        type="submit"
                        className="w-full py-2 bg-purple-600 hover:bg-purple-500 text-white font-mono text-xs font-bold uppercase rounded-xl transition-all cursor-pointer select-none"
                      >
                        Verify Curator Identity ⚡
                      </button>
                    </form>
                  </div>
                ) : (

                  // Active Submission cassettes form
                  <form onSubmit={handleMusicSubmit} className="space-y-5 font-sans">

                    {/* User profile identifier bar */}
                    <div className="bg-[#05030e] p-3 rounded-2xl border border-purple-500/10 flex items-center justify-between text-xs text-stone-400">
                      <span className="font-sans">Curator: <span className="text-purple-300 font-mono font-bold">@{currentUser.username}</span></span>
                      <span className="text-[9px] uppercase font-mono px-2 py-0.5 bg-purple-950/60 border border-purple-500/10 text-purple-400 rounded-md font-bold">Verified Account 💜</span>
                    </div>

                    {/* Submission Type Switcher Tabs — Batch 211: the
                        'Custom Audio File' tab is gone (no new
                        self-hosted audio, for AdSense). */}
                    <div className="flex border-b border-purple-500/15 gap-2 sm:gap-4 overflow-x-auto pb-1 text-xs font-mono font-bold uppercase">
                      <button
                        type="button"
                        onClick={() => { setSubmissionType('youtube'); setFormError(''); setFormSuccess(''); }}
                        className={`pb-2 border-b-2 transition-all cursor-pointer whitespace-nowrap ${
                          submissionType === 'youtube'
                            ? 'text-pink-400 border-pink-400'
                            : 'text-stone-400 border-transparent hover:text-white'
                        }`}
                      >
                        YouTube Music
                      </button>
                      <button
                        type="button"
                        onClick={() => { setSubmissionType('spotify'); setFormError(''); setFormSuccess(''); }}
                        className={`pb-2 border-b-2 transition-all cursor-pointer whitespace-nowrap ${
                          submissionType === 'spotify'
                            ? 'text-pink-400 border-pink-400'
                            : 'text-stone-400 border-transparent hover:text-white'
                        }`}
                      >
                        Spotify Embed
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSubmissionType('status');
                          setFormError('');
                          setFormSuccess('');
                          fetchMySubmissions();
                        }}
                        className={`pb-2 border-b-2 transition-all cursor-pointer whitespace-nowrap flex items-center gap-1.5 ${
                          submissionType === 'status'
                            ? 'text-purple-300 border-purple-400'
                            : 'text-stone-400 border-transparent hover:text-white'
                        }`}
                      >
                        <Clock className="w-3.5 h-3.5" />
                        <span>My Requests Status</span>
                      </button>
                    </div>

                    {/* TAB 3: MY REQUESTS STATUS */}
                    {submissionType === 'status' ? (
                      <div className="space-y-4">
                        <div className="flex items-center justify-between">
                          <p className="text-xs text-stone-300">
                            Submissions by <span className="text-purple-300 font-mono font-bold">@{currentUser?.username || 'You'}</span>:
                          </p>
                          <button
                            type="button"
                            onClick={fetchMySubmissions}
                            disabled={isLoadingMySubmissions}
                            className="px-3 py-1 bg-white/5 hover:bg-white/10 rounded-lg text-[10px] font-mono text-purple-300 border border-purple-500/20 transition-all cursor-pointer"
                          >
                            {isLoadingMySubmissions ? 'Refreshing...' : 'Refresh Status'}
                          </button>
                        </div>

                        {isLoadingMySubmissions ? (
                          <div className="text-center py-8">
                            <div className="w-6 h-6 border-2 border-purple-500 border-t-transparent rounded-full animate-spin mx-auto mb-2" />
                            <span className="text-xs text-stone-400 font-mono">Loading request statuses...</span>
                          </div>
                        ) : mySubmissionsList.length === 0 ? (
                          <div className="p-8 text-center bg-black/40 border border-white/5 rounded-2xl space-y-2">
                            <Clock className="w-8 h-8 text-purple-400/40 mx-auto" />
                            <p className="text-xs text-stone-300">No requests submitted yet.</p>
                            <p className="text-[11px] text-stone-500">
                              Submit a YouTube link or Spotify URL to request tracks from the admin team.
                            </p>
                          </div>
                        ) : (
                          <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
                            {mySubmissionsList.map((item, idx) => (
                              <div
                                key={item.id || idx}
                                className="p-3 bg-[#0e0720] border border-purple-500/20 rounded-xl flex items-center justify-between gap-3"
                              >
                                <div className="flex items-center gap-3 min-w-0">
                                  {item.coverUrl || item.thumbnailUrl ? (
                                    <img
                                      src={item.coverUrl || item.thumbnailUrl}
                                      alt={item.title}
                                      className="w-10 h-10 rounded-lg object-cover border border-purple-500/20 shrink-0"
                                    />
                                  ) : (
                                    <div className="w-10 h-10 rounded-lg bg-purple-900/40 border border-purple-500/20 flex items-center justify-center text-purple-300 shrink-0">
                                      <Music className="w-4 h-4" />
                                    </div>
                                  )}
                                  <div className="min-w-0">
                                    <h4 className="text-xs font-bold text-white truncate">{item.title}</h4>
                                    <p className="text-[10px] text-stone-400 truncate">{item.artist || 'BTS'}</p>
                                  </div>
                                </div>

                                <div className="shrink-0 text-right">
                                  {item.status === 'approved' ? (
                                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-mono font-bold bg-emerald-950/60 border border-emerald-500/40 text-emerald-300">
                                      <CheckCircle2 className="w-3 h-3" />
                                      <span>Approved & Live</span>
                                    </span>
                                  ) : item.status === 'rejected' ? (
                                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-mono font-bold bg-rose-950/60 border border-rose-500/40 text-rose-300">
                                      <AlertCircle className="w-3 h-3" />
                                      <span>Declined</span>
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-mono font-bold bg-amber-950/60 border border-amber-500/40 text-amber-300">
                                      <Clock className="w-3 h-3 animate-pulse" />
                                      <span>Pending Admin Review</span>
                                    </span>
                                  )}
                                  <div className="text-[9px] text-stone-500 font-mono mt-0.5">
                                    {formatDate(item.submittedAt)}
                                  </div>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ) : (
                      <>
                        {/* TAB 1: YOUTUBE MUSIC */}
                        {submissionType === 'youtube' && (
                          <div className="space-y-3">
                            <div className="space-y-1.5 p-3.5 rounded-2xl bg-black/40 border border-purple-500/15">
                              <label className="text-[11px] font-mono font-bold text-purple-300 uppercase block tracking-wider">
                                YouTube Music Video Link *
                              </label>
                              <div className="flex gap-2">
                                <input
                                  type="text"
                                  required
                                  value={identityYoutubeUrl}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setIdentityYoutubeUrl(val);
                                    validateYoutubeMusicUrl(val);
                                  }}
                                  placeholder="https://www.youtube.com/watch?v=... or https://youtu.be/..."
                                  className="flex-grow bg-[#04020a]/80 text-stone-200 border border-purple-500/20 focus:border-purple-400 rounded-xl px-3.5 py-2 text-xs focus:outline-none placeholder:text-stone-600 font-mono"
                                />
                                <button
                                  type="button"
                                  onClick={() => validateYoutubeMusicUrl(identityYoutubeUrl)}
                                  disabled={isValidatingYoutube}
                                  className="px-3.5 py-2 bg-purple-950/60 hover:bg-purple-900/60 border border-purple-500/25 text-purple-200 font-mono text-xs font-bold uppercase rounded-xl transition-all cursor-pointer shrink-0"
                                >
                                  {isValidatingYoutube ? 'Validating...' : 'Inspect'}
                                </button>
                              </div>
                            </div>

                            {identityVideoId && (
                              <div className="p-3.5 rounded-2xl bg-[#0e0720] border border-purple-500/25 flex flex-col sm:flex-row gap-3 items-center">
                                <div className="relative w-full sm:w-36 aspect-video rounded-xl overflow-hidden border border-purple-500/20 bg-black shrink-0">
                                  <img
                                    src={identityThumbnail || `https://img.youtube.com/vi/${identityVideoId}/hqdefault.jpg`}
                                    alt="Thumbnail"
                                    className="w-full h-full object-cover"
                                  />
                                </div>
                                <div className="min-w-0 flex-1 space-y-1 text-left w-full">
                                  <span className="text-[9px] font-mono text-pink-400 uppercase font-bold">Auto-Resolved Track</span>
                                  <h4 className="text-xs font-bold text-white truncate">{identityVideoTitle || 'BTS Video'}</h4>
                                  <p className="text-[10px] text-stone-400 font-mono truncate">{identityArtist || 'BTS'}</p>
                                </div>
                              </div>
                            )}

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              <div className="space-y-1">
                                <label className="text-[10px] font-mono text-purple-300 uppercase block font-bold">Track Title *</label>
                                <input
                                  type="text"
                                  required
                                  value={identityVideoTitle}
                                  onChange={(e) => setIdentityVideoTitle(e.target.value)}
                                  placeholder="e.g. Run BTS, Like Crazy"
                                  className="w-full bg-[#04020a]/80 text-stone-200 border border-purple-500/15 focus:border-purple-400 rounded-xl px-3 py-2 text-xs focus:outline-none placeholder:text-stone-600"
                                />
                              </div>
                              <div className="space-y-1">
                                <label className="text-[10px] font-mono text-purple-300 uppercase block font-bold">Artist Name *</label>
                                <input
                                  type="text"
                                  required
                                  value={identityArtist}
                                  onChange={(e) => setIdentityArtist(e.target.value)}
                                  placeholder="e.g. BTS, Jimin"
                                  className="w-full bg-[#04020a]/80 text-stone-200 border border-purple-500/15 focus:border-purple-400 rounded-xl px-3 py-2 text-xs focus:outline-none placeholder:text-stone-600"
                                />
                              </div>
                            </div>
                          </div>
                        )}

                        {submissionType === 'spotify' && (
                      <>
                        {/* Spotify URL pastable link input */}
                        <div className="space-y-1.5 p-4 rounded-2xl bg-black/40 border border-purple-500/10">
                          <label className="font-mono text-xxs text-purple-300 uppercase block font-extrabold tracking-wider">
                            Spotify Music Link or Embed Code *
                          </label>
                          <p className="text-[10px] text-stone-400 leading-normal pb-1">
                            Paste a track, album, playlist URL (e.g. open.spotify.com/track/...) or Spotify &lt;iframe...&gt; embed code.
                          </p>
                          <div className="flex gap-2">
                            <input
                              type="text"
                              required
                              value={spotifyLink}
                              onChange={(e) => {
                                const val = e.target.value;
                                setSpotifyLink(val);
                                if (val.includes('spotify.com') || val.includes('spotify:')) {
                                  syncSpotifyMetadata(val);
                                }
                              }}
                              placeholder="e.g. https://open.spotify.com/track/... or <iframe src=...>"
                              className="flex-grow bg-[#04020a]/80 text-stone-300 border border-purple-500/15 focus:border-purple-400 rounded-xl px-3 py-2 text-xs focus:outline-none placeholder:text-stone-700 font-mono"
                            />
                            <button
                              type="button"
                              disabled={isResolving}
                              onClick={() => syncSpotifyMetadata(spotifyLink)}
                              className="px-3 py-2 bg-purple-950/40 hover:bg-purple-900 border border-purple-500/20 text-purple-300 font-mono text-[10px] uppercase font-bold rounded-xl transition-all shrink-0 cursor-pointer select-none"
                            >
                              {isResolving ? 'Syncing...' : 'Sync ⚡'}
                            </button>
                          </div>
                        </div>

                        {/* Auto Resolved Preview area */}
                        {(formTitle || isResolving || getEmbeddedPlayerUrl(spotifyLink)) && (
                          <div className="p-4 rounded-2xl bg-[#05030e]/95 border border-purple-500/15 space-y-4">
                            <span className="font-mono text-[9px] text-pink-400 uppercase tracking-widest block font-extrabold">Auto-fetched Metadata Preview</span>

                            {isResolving ? (
                              <div className="text-center py-6 space-y-2">
                                <div className="w-5 h-5 border-2 border-t-purple-400 border-r-purple-400 border-b-transparent border-l-transparent rounded-full animate-spin mx-auto"></div>
                                <span className="text-[10px] font-mono text-purple-400/70 block uppercase">Fetching oEmbed streams...</span>
                              </div>
                            ) : (
                              <div className="space-y-4">
                                <div className="flex items-center gap-3">
                                  <img
                                    src={formCoverUrl || 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg'}
                                    className="w-14 h-14 object-cover rounded-xl border border-purple-500/10 shadow-md"
                                    alt="Cover preview"
                                    referrerPolicy="no-referrer"
                                  />
                                  <div className="text-xs space-y-1">
                                    <h5 className="font-extrabold text-white text-xs">{formTitle || 'Spotify Track'}</h5>
                                    <p className="text-stone-400 text-xxs font-mono truncate">{formArtist || 'BTS'}</p>
                                  </div>
                                </div>

                                {getEmbeddedPlayerUrl(spotifyLink) && (
                                  <div className="space-y-1.5">
                                    <span className="font-mono text-[8.5px] text-purple-300 uppercase block font-bold">Embedded Player preview</span>
                                    <div className="rounded-xl overflow-hidden border border-[#1db954]/30 shadow-inner bg-black">
                                      <iframe
                                        src={getEmbeddedPlayerUrl(spotifyLink) || undefined}
                                        width="100%"
                                        height="152"
                                        frameBorder="0"
                                        allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
                                        loading="lazy"
                                      ></iframe>
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </>
                    )}

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {/* Era Timeline selector mapping */}
                      <div className="space-y-1.5">
                        <label className="text-[10.5px] font-mono text-purple-300 uppercase block font-bold">BTS Era Timeline Year</label>
                        <select
                          value={submissionType === 'youtube' ? identityEra : formEra}
                          onChange={(e) => {
                            if (submissionType === 'youtube') setIdentityEra(e.target.value);
                            else setFormEra(e.target.value);
                          }}
                          className="w-full bg-[#04020a]/80 text-stone-200 border border-purple-500/15 focus:border-purple-400 rounded-xl px-3 py-2 text-xs focus:outline-none font-sans"
                        >
                          {TIMELINE_YEARS.filter(y => y !== 'All Eras').map(yr => (
                            <option key={yr} value={yr}>BTS Era {yr}</option>
                          ))}
                        </select>
                      </div>

                      {/* Descriptive short caption */}
                      <div className="space-y-1.5">
                        <label className="text-[10.5px] font-mono text-purple-300 uppercase block font-bold">Curator Accolade Description</label>
                        <input
                          type="text"
                          placeholder="e.g. Absolutely loving Jimin's Solo vocals! 💜"
                          value={submissionType === 'youtube' ? identityNotes : formDescription}
                          onChange={(e) => {
                            if (submissionType === 'youtube') setIdentityNotes(e.target.value);
                            else setFormDescription(e.target.value);
                          }}
                          className="w-full bg-[#04020a]/80 text-stone-200 border border-purple-500/15 focus:border-purple-400 rounded-xl px-3 py-2 text-xs focus:outline-none placeholder:text-stone-700"
                        />
                      </div>
                    </div>

                    {/* Country (Batch 91) — required; lights the ARMY World Map */}
                    <div className="space-y-1.5">
                      <label className="text-[10.5px] font-mono text-purple-300 uppercase block font-bold">Your Country *</label>
                      <CountrySelect value={formCountry} onChange={setFormCountry} className="!bg-[#04020a]/80 !border-purple-500/15 !rounded-xl !px-3 !py-2 !text-xs" />
                    </div>

                    {/* Admin Moderation Notice */}
                    <p className="text-[10px] text-stone-400 leading-relaxed font-sans bg-black/30 p-2.5 rounded-xl border border-white/5">
                      🛡️ <strong className="text-purple-300 font-mono">Real Media & Moderation Policy:</strong> Submissions are sent to the Admin Panel’s Music Requests queue. Once approved by an administrator, your track will be published live to the public catalog.
                    </p>

                    {formError && <p className="text-xxs text-red-400 p-2.5 bg-red-950/15 border border-red-500/10 rounded-xl font-mono text-center">⚠️ {formError}</p>}
                    {formSuccess && <p className="text-xxs text-emerald-400 p-2.5 bg-emerald-950/15 border border-emerald-500/10 rounded-xl font-mono text-center leading-relaxed">✓ {formSuccess}</p>}

                    <button
                      type="submit"
                      disabled={submitting || isResolving}
                      className="w-full py-3 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 disabled:opacity-40 text-white font-mono text-xs font-bold uppercase rounded-2xl transition-all select-none cursor-pointer hover:shadow-lg shadow-purple-600/10 flex items-center justify-center gap-2"
                    >
                      {submitting ? (
                        <span>Submitting to Admin Queue...</span>
                      ) : (
                        <>
                          <Send className="w-3.5 h-3.5 -rotate-12" />
                          <span>Submit Track to Admin Requests Queue</span>
                        </>
                      )}
                    </button>
                      </>
                    )}

                  </form>
                )}

              </motion.div>
            </div>
          )}
        </AnimatePresence>

      </div>
    </div>
  );
}
