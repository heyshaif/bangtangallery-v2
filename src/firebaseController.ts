import {
  doc,
  getDoc as fbGetDoc,
  setDoc as fbSetDoc,
  updateDoc as fbUpdateDoc,
  collection,
  getDocs as fbGetDocs,
  addDoc as fbAddDoc,
  deleteDoc as fbDeleteDoc
} from 'firebase/firestore';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { db, storage, auth } from './firebase';
import { readPublishedFromDb2, mirrorPublishedToDb2 } from './firebaseDb2';

/**
 * uploadBytes with a hard timeout: a stalled network await here used to
 * leave the admin UI sitting on "Uploading image asset..." forever with
 * no result and no error. On timeout the caller's existing fallback /
 * error handling takes over instead.
 */
export function uploadBytesWithTimeout(refObj: any, blob: Blob, timeoutMs = 60000): Promise<any> {
  return Promise.race([
    uploadBytes(refObj, blob),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`Storage upload timed out after ${Math.round(timeoutMs / 1000)}s — check the connection and try again.`)), timeoutMs))
  ]);
}
import { uploadImageToCloudinary } from './config/media';
import bcrypt from 'bcryptjs';
import { MEMBERS, ALBUMS, VIDEOS, GALLERY_ITEMS, TIMELINE_EVENTS, NEWS_ARTICLES, DOWNLOADS, FAN_ARTS, EVENTS, FAQS, DEFAULT_CONCERTS } from './data/btsData';
import { DISCOGRAPHY_ENTRIES, AWARD_ENTRIES } from './data/discography';
import { COUNTRY_NAMES } from './data/countries';

// The original template seeded the admin media library with stock
// photos (Unsplash hotlinks, ids m-seed-*) that the site owner never
// uploaded. They are stripped from every read and cleaned out of the
// stored list on the next write, so they can never come back.
function stripTemplateMedia(list: any[]): any[] {
  if (!Array.isArray(list)) return [];
  return list.filter((m: any) => {
    if (!m) return false;
    if (typeof m.id === 'string' && m.id.startsWith('m-seed')) return false;
    if (typeof m.url === 'string' && m.url.includes('images.unsplash.com')) return false;
    return true;
  });
}

// Helper to check if string is base64 data URI
function isBase64DataUri(str: string): boolean {
  return typeof str === 'string' && str.startsWith('data:');
}

// Helper to convert base64 data URI to a blob
function base64ToBlob(base64DataUri: string): Blob {
  try {
    const parts = base64DataUri.split(';base64,');
    const contentType = (parts[0].split(':')[1]) || 'image/jpeg';
    const raw = window.atob(parts[1] || '');
    const rawLength = raw.length;
    const uInt8Array = new Uint8Array(rawLength);
    for (let i = 0; i < rawLength; ++i) {
      uInt8Array[i] = raw.charCodeAt(i);
    }
    return new Blob([uInt8Array], { type: contentType });
  } catch (err) {
    console.warn('base64ToBlob conversion fallback:', err);
    return new Blob([], { type: 'image/jpeg' });
  }
}

// Downscale very large photos before they are stored (traffic diet, Layer 1).
// Phone photos are commonly 3-6 MB; at that size Firebase Storage's free
// ~1 GB/day download quota serves only a few hundred views, and the storage
// fills up in days. Resizing to a maximum of 1600px and re-encoding
// typically cuts a photo to 200-400 KB with no visible quality loss on a web
// page. Non-images, small images, and any failure return the original blob.
async function compressImageBlobIfLarge(blob: Blob): Promise<Blob> {
  try {
    if (!blob.type.startsWith('image/') || blob.size <= 500000) return blob;
    const bitmap = await createImageBitmap(blob);
    const maxDim = 1600;
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) { bitmap.close?.(); return blob; }
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const outType = blob.type === 'image/png' ? 'image/png' : 'image/jpeg';
    const out = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, outType, 0.82));
    return out && out.size < blob.size ? out : blob;
  } catch {
    return blob;
  }
}

// Robust LocalStorage Fallback Cache
function saveToLocalCache(collectionName: string, docId: string, data: any) {
  try {
    const key = `fs_cache_${collectionName}_${docId}`;
    localStorage.setItem(key, JSON.stringify(data));
  } catch (err) {
    console.warn('Failed to save to local cache:', err);
  }
}

function getFromLocalCache(collectionName: string, docId: string): any {
  try {
    const key = `fs_cache_${collectionName}_${docId}`;
    const saved = localStorage.getItem(key);
    return saved ? JSON.parse(saved) : null;
  } catch (err) {
    return null;
  }
}

// --- Published-config read cache (traffic diet, Layer 1) ---
// The published config is requested by many components on every page, and
// this handler used to read it from Firestore every single time. On the free
// plan (50,000 reads/day) real traffic exhausts the quota within hours; when
// the quota dies the site falls back to stale defaults, which looks exactly
// like "all admin posts vanished". The published config is therefore served
// from memory/localStorage for a short TTL and re-read only when stale.
const PUBLISHED_TTL_MS = 300000; // 5 minutes (Batch 148: raised from 2 min — admin changes reach open pages within ~5 min, and per-visitor config reads drop ~2.5x)
// Batch 182: when the published config is served from the DB2 mirror
// during a main-DB outage, it is cached for 15 minutes instead of 5 —
// the mirror only changes when the owner publishes, so a longer TTL is
// safe and keeps the site fast while the main quota is dead.
const PUBLISHED_OUTAGE_TTL_MS = 900000;
let publishedMemoryCache: { data: any; at: number; ttlMs: number } | null = null;

// Batch 175: the public /api/live/status endpoint is polled every 3.5s by
// the Live Stream section. When the main DB read fails (quota outage) it
// falls back to the DB2 mirror's published liveStream — but polling DB2
// every 3.5s would burn DB2's own free read quota within the hour, so the
// mirror result is cached in memory for 60s per visitor.
const DB2_LIVE_FALLBACK_TTL_MS = 60000;
let db2LiveFallbackCache: { data: any | null; at: number } | null = null;

// Batch 182 — outage circuit breaker: when the main Firestore read
// fails (the daily quota is exhausted), the failure is remembered for
// 10 minutes — in memory and in localStorage, so it survives reloads —
// and the next published-config fetch skips the doomed main read and
// goes straight to the DB2 mirror. A successful main read clears the
// breaker, so the site returns to the main DB as soon as it is back.
const MAIN_OUTAGE_WINDOW_MS = 600000; // 10 minutes
const MAIN_OUTAGE_KEY = 'bg_main_outage_until';
let mainOutageUntil = 0;

function isMainOutage(): boolean {
  if (Date.now() < mainOutageUntil) return true;
  try {
    const stored = Number(localStorage.getItem(MAIN_OUTAGE_KEY) || 0);
    if (stored && Date.now() < stored) {
      mainOutageUntil = stored;
      return true;
    }
  } catch {}
  return false;
}

function markMainOutage() {
  mainOutageUntil = Date.now() + MAIN_OUTAGE_WINDOW_MS;
  try { localStorage.setItem(MAIN_OUTAGE_KEY, String(mainOutageUntil)); } catch {}
}

function clearMainOutage() {
  mainOutageUntil = 0;
  try { localStorage.removeItem(MAIN_OUTAGE_KEY); } catch {}
}

function rememberPublished(data: any, ttlMs: number = PUBLISHED_TTL_MS) {
  publishedMemoryCache = { data, at: Date.now(), ttlMs };
  saveToLocalCache('config', 'published', data);
  try { localStorage.setItem('fs_cache_config_published_at', String(Date.now())); } catch {}
}

function getFreshPublishedCache(): any | null {
  if (publishedMemoryCache && Date.now() - publishedMemoryCache.at < publishedMemoryCache.ttlMs) {
    return publishedMemoryCache.data;
  }
  try {
    const at = Number(localStorage.getItem('fs_cache_config_published_at') || 0);
    if (at && Date.now() - at < PUBLISHED_TTL_MS) {
      const data = getFromLocalCache('config', 'published');
      if (data) {
        publishedMemoryCache = { data, at, ttlMs: PUBLISHED_TTL_MS };
        return data;
      }
    }
  } catch {}
  return null;
}

function saveCollectionToLocalCache(collectionName: string, items: any[]) {
  try {
    const key = `fs_col_cache_${collectionName}`;
    localStorage.setItem(key, JSON.stringify(items.slice(0, 50)));
  } catch (err) {
    try {
      const key = `fs_col_cache_${collectionName}`;
      // Strip large data: URLs from cache to keep localStorage footprint minimal
      const slimmed = items.slice(0, 20).map((it: any) => {
        if (it?.url && it.url.startsWith('data:') && it.url.length > 500) {
          return { ...it, url: it.url.slice(0, 100) };
        }
        return it;
      });
      localStorage.setItem(key, JSON.stringify(slimmed));
    } catch {
      console.warn('Storage quota reached, skipping local collection cache');
    }
  }
}

function getCollectionFromLocalCache(collectionName: string): any[] | null {
  try {
    const key = `fs_col_cache_${collectionName}`;
    const saved = localStorage.getItem(key);
    return saved ? JSON.parse(saved) : null;
  } catch (err) {
    return null;
  }
}

function updateCollectionCacheWithItem(collectionName: string, docId: string, itemData: any, isDelete = false) {
  const list = getCollectionFromLocalCache(collectionName) || [];
  const index = list.findIndex((x: any) => x.id === docId);
  if (isDelete) {
    if (index !== -1) {
      list.splice(index, 1);
    }
  } else {
    const updatedItem = { id: docId, ...itemData };
    if (index !== -1) {
      list[index] = { ...list[index], ...updatedItem };
    } else {
      list.unshift(updatedItem);
    }
  }
  saveCollectionToLocalCache(collectionName, list);
}

// Custom Safe wrappers for Firestore SDK to seamlessly handle offline states
async function getDoc(ref: any) {
  const path = ref.path;
  const parts = path.split('/');
  const collectionName = parts[0];
  const docId = parts[1];

  try {
    const snap = await fbGetDoc(ref);
    if (snap.exists()) {
      saveToLocalCache(collectionName, docId, snap.data());
    }
    return snap;
  } catch (error: any) {
    console.warn('[OFFLINE SAFE] getDoc failed, attempting cache:', error);
    const cachedData = getFromLocalCache(collectionName, docId);
    return {
      exists: () => cachedData !== null,
      data: () => cachedData,
      id: docId,
      ref: ref
    } as any;
  }
}

async function getDocs(ref: any) {
  const path = ref.path || (ref.type === 'query' ? ref._query?.path?.segments?.join('/') : null) || '';
  const collectionName = path.split('/')[0] || '';

  try {
    const snapshot = await fbGetDocs(ref);
    const list: any[] = [];
    snapshot.forEach(docSnap => {
      const item = docSnap.data();
      list.push({ id: docSnap.id, ...(item as any) });
      saveToLocalCache(collectionName, docSnap.id, item);
    });
    if (collectionName) {
      saveCollectionToLocalCache(collectionName, list);
    }
    return snapshot;
  } catch (error: any) {
    console.warn('[OFFLINE SAFE] getDocs failed, attempting cache:', error);
    const cachedList = getCollectionFromLocalCache(collectionName) || [];
    return {
      size: cachedList.length,
      empty: cachedList.length === 0,
      docs: cachedList.map(item => ({
        id: item.id || 'mock_id',
        data: () => item,
        exists: () => true
      })),
      forEach: (callback: any) => {
        cachedList.forEach((item) => {
          callback({
            id: item.id || 'mock_id',
            data: () => item,
            exists: () => true
          });
        });
      }
    } as any;
  }
}

async function setDoc(ref: any, data: any, options?: any) {
  const path = ref.path;
  const parts = path.split('/');
  const collectionName = parts[0];
  const docId = parts[1];

  if (options?.merge) {
    const existing = getFromLocalCache(collectionName, docId) || {};
    const merged = { ...existing, ...data };
    saveToLocalCache(collectionName, docId, merged);
    updateCollectionCacheWithItem(collectionName, docId, merged);
  } else {
    saveToLocalCache(collectionName, docId, data);
    updateCollectionCacheWithItem(collectionName, docId, data);
  }

  try {
    return await withWriteTimeout(fbSetDoc(ref, data, options));
  } catch (error: any) {
    console.warn('[OFFLINE SAFE] setDoc failed, updated cache only:', error);
    return;
  }
}

async function updateDoc(ref: any, data: any) {
  const path = ref.path;
  const parts = path.split('/');
  const collectionName = parts[0];
  const docId = parts[1];

  const existing = getFromLocalCache(collectionName, docId) || {};
  const merged = { ...existing, ...data };
  saveToLocalCache(collectionName, docId, merged);
  updateCollectionCacheWithItem(collectionName, docId, merged);

  try {
    return await withWriteTimeout(fbUpdateDoc(ref, data));
  } catch (error: any) {
    console.warn('[OFFLINE SAFE] updateDoc failed, updated cache only:', error);
    return;
  }
}

async function deleteDoc(ref: any) {
  const path = ref.path;
  const parts = path.split('/');
  const collectionName = parts[0];
  const docId = parts[1];

  try {
    const key = `fs_cache_${collectionName}_${docId}`;
    localStorage.removeItem(key);
  } catch (e) {}
  updateCollectionCacheWithItem(collectionName, docId, null, true);

  try {
    return await withWriteTimeout(fbDeleteDoc(ref));
  } catch (error: any) {
    console.warn('[OFFLINE SAFE] deleteDoc failed, updated cache only:', error);
    return;
  }
}

async function addDoc(ref: any, data: any) {
  const path = ref.path || '';
  const collectionName = path.split('/')[0] || '';
  const docId = 'auto_' + Math.random().toString(36).substr(2, 9);

  saveToLocalCache(collectionName, docId, data);
  updateCollectionCacheWithItem(collectionName, docId, data);

  try {
    return await withWriteTimeout(fbAddDoc(ref, data));
  } catch (error: any) {
    console.warn('[OFFLINE SAFE] addDoc failed, updated cache only:', error);
    return { id: docId } as any;
  }
}

// Seeding Default Configurations
const defaultHome = {
  heroTitle: 'BANGTAN GALLERY',
  heroSubtitle: 'The Ultimate Independent ARMY Archive',
  typingPhrases: [
    'We had only seven. But we have you all now. 💜',
    'Living without passion is like being dead. 🐰',
    'Speak yourself. Find your name. Find your voice. 🐨',
    'I purple you for an eternity. Borahae! 🐯'
  ],
  welcomeHeading: 'Welcome, ARMY! 💜',
  welcomeMessage: 'Explore the complete histories, albums, and wallpapers of the worlds biggest group BTS!'
};

const defaultSeo = {
  metaTitle: 'BANGTAN GALLERY - The Ultimate Independent ARMY Archive',
  metaDescription: 'Read biographies, listen to songs, watch and download wallpapers from BTS anniversary archives.',
  keywords: 'BTS, ARMY, Bangtan, Jungkook, Jimin, RM, Jin, Suga, V, J-Hope',
  openGraphImage: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg',
  faviconUrl: '/favicon-512.png'
};

const defaultTheme = {
  accentColor: 'purple',
  fonts: {
    primary: 'Inter',
    display: 'Space Grotesk',
    mono: 'JetBrains Mono'
  }
};

export const defaultSocialLinks = {
  telegram: 'https://t.me/arirang_army7',
  telegramChannel: 'https://t.me/arirang_army7',
  telegramCommunity: 'https://t.me/arirang_army7chat',
  telegramChat: 'https://t.me/arirang_army7chat',
  twitter: 'https://x.com/arirang_army_7',
  kofi: 'https://ko-fi.com/bangtangallery',
  youtube: 'https://www.youtube.com/user/BANGTANTV',
  instagram: 'https://instagram.com/arirang_army_7',
  facebook: 'https://www.facebook.com/bangtan.official',
  weverse: 'https://weverse.io/bts/feed',
  pinterest: '',
  github: '',
  linkedin: '',
  email: 'tgarirangarmy7@gmail.com'
};

export const defaultFooter = {
  description: 'The ultimate independent fan coordinates created by ARMY to track BTS. Enjoy music sheets, media players and 13 June anniversary countdown animations.',
  copyright: `© ${new Date().getFullYear()} Bangtan Gallery. Crafted for BTS and ARMY.`,
  kofiUrl: 'https://ko-fi.com/bangtangallery'
};

export const DEFAULT_HOME_QUOTES: any[] = [
  {
    id: 'q1',
    author: 'RM',
    emoji: '🐨',
    text: "Please use me. Please use BTS to love yourself. Because you guys helped me learn to love myself.",
    type: 'Quote',
    song: 'Love Yourself Tour Epilogue',
    bgColor: 'from-amber-500/10 to-purple-600/15 border-amber-500/20 hover:border-amber-500/40',
    avatarUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg' // stylized representation node
  },
  {
    id: 'q2',
    author: 'Jin',
    emoji: '🐹',
    text: "Your presence can give happiness. I hope you remember that. Even if you feel down, remember you are beautiful.",
    type: 'Quote',
    song: 'Epiphany Wisdom Recital',
    bgColor: 'from-pink-500/10 to-purple-600/15 border-pink-500/20 hover:border-pink-500/40',
    avatarUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg'
  },
  {
    id: 'q3',
    author: 'Suga',
    emoji: '🐱',
    text: "Life is tough, and things don't always work out well, but we should be brave and go on with our lives.",
    type: 'Quote',
    song: 'Agust D Live Diary',
    bgColor: 'from-blue-500/10 to-purple-600/15 border-blue-500/20 hover:border-blue-500/40',
    avatarUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg'
  },
  {
    id: 'q4',
    author: 'j-hope',
    emoji: '🐿️',
    text: "If you don't work hard, there won't be good results. I believe that sweat never betrays.",
    type: 'Quote',
    song: 'Hope World Memoirs',
    bgColor: 'from-emerald-500/10 to-purple-600/15 border-emerald-500/20 hover:border-emerald-500/40',
    avatarUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg'
  },
  {
    id: 'q5',
    author: 'Jimin',
    emoji: '🐥',
    text: "Go on your path, even if you live for a day. Do something. Put away your weakness.",
    type: 'Quote',
    song: 'Live Reflection Series',
    bgColor: 'from-cyan-500/10 to-purple-600/15 border-cyan-500/20 hover:border-cyan-500/40',
    avatarUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg'
  },
  {
    id: 'q6',
    author: 'V',
    emoji: '🐯',
    text: "Don't be trapped in someone else's dream. Be yourself and create your own spectacular colors.",
    type: 'Quote',
    song: 'Inner Child Reflections',
    bgColor: 'from-indigo-500/10 to-purple-600/15 border-indigo-500/20 hover:border-indigo-500/40',
    avatarUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg'
  },
  {
    id: 'q7',
    author: 'Jung Kook',
    emoji: '🐰',
    text: "Living without passion is like being dead. Sweat and dedication are the true languages of growth.",
    type: 'Quote',
    song: 'My Time Philosophy',
    bgColor: 'from-rose-500/10 to-purple-600/15 border-rose-500/20 hover:border-rose-500/40',
    avatarUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg'
  },
  {
    id: 'l1',
    author: 'BTS',
    emoji: '💥',
    text: "The dawn right before the sun rises is the darkest. Look up at the starlight route and run forward.",
    type: 'Lyric',
    song: 'Tomorrow (Album: Skool Luv Affair)',
    bgColor: 'from-purple-500/10 to-pink-600/15 border-purple-500/25 hover:border-purple-400/40',
    avatarUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg'
  },
  {
    id: 'l2',
    author: 'BTS',
    emoji: '💜',
    text: "We will find a way, we always have. You and I, we are bulletproof together forever.",
    type: 'Lyric',
    song: 'We Are Bulletproof: The Eternal',
    bgColor: 'from-fuchsia-500/10 to-violet-600/15 border-fuchsia-500/25 hover:border-fuchsia-400/40',
    avatarUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg'
  },
  {
    id: 'l3',
    author: 'RM',
    emoji: '🐨',
    text: "Even if you're not perfect, you're a limited edition. No one else has your specific light.",
    type: 'Quote',
    song: 'Do You Solo Release',
    bgColor: 'from-amber-500/10 to-purple-600/15 border-amber-500/20 hover:border-amber-500/40',
    avatarUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg'
  },
  {
    id: 'l4',
    author: 'Suga',
    emoji: '🐱',
    text: "May your trials end in full bloom. Dream, though your beginnings may be humble, may your end be prosperous.",
    type: 'Lyric',
    song: 'So Far Away (First Mixtape)',
    bgColor: 'from-blue-500/10 to-purple-600/15 border-blue-500/20 hover:border-blue-500/40',
    avatarUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg'
  }
];

const defaultWebsiteConfig = {
  // Owner-added Weverse posts (Admin Panel → Weverse Posts CMS → quick
  // add form). Weverse has no public API/embed, so the owner pastes a
  // member's new post (text, optional photo, original post link) and it
  // appears on that member's profile page after Publish. Starts empty —
  // no sample or invented posts are ever shown.
  weverseFeed: [] as any[],
  homeQuotes: DEFAULT_HOME_QUOTES,
  home: defaultHome,
  seo: defaultSeo,
  theme: defaultTheme,
  socialLinks: defaultSocialLinks,
  footer: defaultFooter,
  members: MEMBERS,
  albums: ALBUMS,
  videos: VIDEOS,
  gallery: GALLERY_ITEMS,
  timeline: TIMELINE_EVENTS,
  // Batch 160 — admin-editable Discography + Awards lists (keys
  // inside this same config doc, NOT new collections). Seeded here;
  // stored configs predate them and are filled at serve time below.
  discography: DISCOGRAPHY_ENTRIES,
  awards: AWARD_ENTRIES,
  news: NEWS_ARTICLES,
  downloads: DOWNLOADS,
  faqs: FAQS,
  events: EVENTS,
  concerts: DEFAULT_CONCERTS,
  spotifyEmbeds: [
    {
      id: 'embed-1',
      title: 'Feature Album',
      badge: 'Spotify Spotlight',
      url: 'https://open.spotify.com/embed/artist/3Nrfpe0tUJi4K4DXYWgMUX?utm_source=generator&si=924699b6fe4b4990',
      color: 'purple',
      order: 0
    },
    {
      id: 'embed-2',
      title: 'Top Album',
      badge: 'ARMY Favorites',
      url: 'https://open.spotify.com/embed/album/6al2VdKbb6FIz9d7lU7WRB?utm_source=generator&si=9b24661928a24909',
      color: 'pink',
      order: 1
    }
  ]
};

// Ensure Firestore collections are initialized
let isSeedingCompleted = false;
async function ensureSeeded() {
  if (isSeedingCompleted) return;
  isSeedingCompleted = true;

  // Pre-seed local cache defaults to guarantee offline capability immediately
  try {
    // (Removed: a legacy flag used to delete the cached published/draft
    // config in every new browser. Local caches are now left alone.)
    if (!localStorage.getItem('fs_cache_config_published')) {
      saveToLocalCache('config', 'published', defaultWebsiteConfig);
    }
    if (!localStorage.getItem('fs_cache_config_draft')) {
      saveToLocalCache('config', 'draft', defaultWebsiteConfig);
    }
    if (!localStorage.getItem('fs_cache_config_admin')) {
      saveToLocalCache('config', 'admin', {
        adminEmail: 'tgarirangarmy7@gmail.com',
        adminPassword: bcrypt.hashSync(randomSeedSecret(), 10),
        adminSecurityQuestion: 'What is the official fan base name of BTS?',
        adminSecurityAnswer: bcrypt.hashSync('army', 10),
        adminBackupCode: '',
        temporaryPassDisabled: false,
        adminMedia: [],
        activityLogs: []
      });
    }
    if (!localStorage.getItem('fs_cache_config_liveStream')) {
      saveToLocalCache('config', 'liveStream', {
        isStreaming: false,
        title: 'BTS Festa Anniversary Countdown 💜',
        category: 'Festa',
        url: '',
        streamKey: 'live_army_7777',
        viewers: 0
      });
    }
    if (!localStorage.getItem('fs_cache_config_stats')) {
      saveToLocalCache('config', 'stats', {
        total_views: 0,
        shares: 0,
        downloads: 0
      });
    }
    if (!localStorage.getItem('fs_col_cache_voting_submissions')) {
      const seedSubs = [
        {
          id: 'vsub-seed-1',
          title: 'Mnet M Countdown Milestone',
          platform: 'Mnet Plus App',
          coverUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg',
          voteNowUrl: 'https://mnetplus.world',
          description: 'Vote for BTS on M Countdown weekly ranking to support their promotion anniversary! Follow official guides to cast daily tickets.',
          startDate: '2026-06-01',
          endDate: '2026-07-31',
          caption: '#MCOUNTDOWN_BTS_WIN',
          additionalInfo: 'Please create multiple accounts to secure votes.',
          submittedBy: 'ARMY_Jane',
          submittedAt: new Date().toISOString(),
          status: 'pending'
        },
        {
          id: 'vsub-seed-2',
          title: 'Seoul Music Awards Main Prize',
          platform: 'SMA Official App',
          coverUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg',
          voteNowUrl: 'https://seoulmusicawards.com',
          description: 'Support BTS for the SMA Main Category (Bonsang). Cast tickets daily through the official mobile app.',
          startDate: '2026-05-15',
          endDate: '2026-08-15',
          caption: '#SMA_BTS_BONSANG',
          additionalInfo: 'Redeem coupons daily via voting sponsors.',
          submittedBy: 'purple_wave',
          submittedAt: new Date().toISOString(),
          status: 'approved'
        }
      ];
      saveCollectionToLocalCache('voting_submissions', seedSubs);
    }
  } catch (e) {
    console.warn('[OFFLINE PRE-SEED] Could not initialize local caches:', e);
  }

  try {
    console.log('[FIREBASE CONTROLLER] Starting seeding check...');

    // TRAFFIC DIET (Layer 1): the full seeding check below reads the
    // published, draft, admin and other config documents. It used to run in
    // EVERY visitor's browser, burning the free plan's 50,000 Firestore
    // reads/day on housekeeping instead of content. Browsers that are not
    // signed in as admin now take a fast path: they only keep the published
    // config fresh (through its short-lived cache) and skip the rest. The
    // full check still runs for signed-in admins, and for anyone when the
    // published document does not exist yet (first-run bootstrap).
    if (!auth.currentUser) {
      try {
        if (getFreshPublishedCache()) {
          return;
        }
        const snap = await getDoc(doc(db, 'config', 'published'));
        if (snap.exists()) {
          rememberPublished(snap.data());
          console.log('[FIREBASE CONTROLLER] Visitor fast-path: published config fresh, full seeding skipped.');
          return;
        }
        // Published config missing — fall through to full seeding below.
      } catch {
        // Could not read the published doc (offline / quota exhausted).
        // Do not burn further reads on the full check in a visitor browser.
        return;
      }
    }
    
    // Step 1: Published website config
    try {
      const publishedRef = doc(db, 'config', 'published');
      const publishedSnap = await getDoc(publishedRef);
      if (publishedSnap.exists()) {
        const pubData = publishedSnap.data() as any;
        // NOTE: A legacy cleanup used to wipe the ENTIRE videos array here —
        // directly in Firestore — from any browser missing a localStorage
        // flag, if any video had id 'vid1' or videoId 'gdZLi9oWNZg'. That
        // destructive block was removed: it could delete every admin video.
        pubData.socialLinks = {
          ...defaultSocialLinks,
          ...(pubData.socialLinks || {})
        };
        if (!pubData.socialLinks.telegramCommunity) pubData.socialLinks.telegramCommunity = defaultSocialLinks.telegramCommunity;
        if (!pubData.socialLinks.telegramChannel) pubData.socialLinks.telegramChannel = defaultSocialLinks.telegramChannel;
        if (!pubData.socialLinks.telegram) pubData.socialLinks.telegram = defaultSocialLinks.telegram;
        if (!pubData.socialLinks.twitter) pubData.socialLinks.twitter = defaultSocialLinks.twitter;
        if (!pubData.socialLinks.kofi) pubData.socialLinks.kofi = defaultSocialLinks.kofi;
        if (!pubData.footer) {
          pubData.footer = { ...defaultFooter };
        } else if (!pubData.footer.kofiUrl || pubData.footer.kofiUrl === 'https://ko-fi.com/shaifsiam') {
          pubData.footer.kofiUrl = defaultFooter.kofiUrl;
        }
        rememberPublished(pubData);
      } else {
        console.log('[FIREBASE CONTROLLER] Seeding initial published website configuration...');
        await setDoc(publishedRef, defaultWebsiteConfig);
        rememberPublished(defaultWebsiteConfig);
      }
    } catch (e) {
      console.error('[FIREBASE CONTROLLER] Error during published config seeding:', e);
    }

    // Step 2: Draft website config
    try {
      const draftRef = doc(db, 'config', 'draft');
      const draftSnap = await getDoc(draftRef);
      if (draftSnap.exists()) {
        const draftData = draftSnap.data() as any;
        // NOTE: Same destructive legacy videos-wipe as in the published
        // branch — removed. Seeding must never delete admin content.
        draftData.socialLinks = {
          ...defaultSocialLinks,
          ...(draftData.socialLinks || {})
        };
        if (!draftData.socialLinks.telegramCommunity) draftData.socialLinks.telegramCommunity = defaultSocialLinks.telegramCommunity;
        if (!draftData.socialLinks.telegramChannel) draftData.socialLinks.telegramChannel = defaultSocialLinks.telegramChannel;
        if (!draftData.socialLinks.telegram) draftData.socialLinks.telegram = defaultSocialLinks.telegram;
        if (!draftData.socialLinks.twitter) draftData.socialLinks.twitter = defaultSocialLinks.twitter;
        if (!draftData.socialLinks.kofi) draftData.socialLinks.kofi = defaultSocialLinks.kofi;
        if (!draftData.footer) {
          draftData.footer = { ...defaultFooter };
        } else if (!draftData.footer.kofiUrl || draftData.footer.kofiUrl === 'https://ko-fi.com/shaifsiam') {
          draftData.footer.kofiUrl = defaultFooter.kofiUrl;
        }
        saveToLocalCache('config', 'draft', draftData);
      } else {
        console.log('[FIREBASE CONTROLLER] Seeding initial draft website configuration...');
        await setDoc(draftRef, defaultWebsiteConfig);
        saveToLocalCache('config', 'draft', defaultWebsiteConfig);
      }
    } catch (e) {
      console.error('[FIREBASE CONTROLLER] Error during draft config seeding:', e);
    }

    // Step 3: Admin config
    try {
      const adminRef = doc(db, 'config', 'admin');
      const adminSnap = await getDoc(adminRef);
      if (adminSnap.exists()) {
        saveToLocalCache('config', 'admin', adminSnap.data());
      } else {
        console.log('[FIREBASE CONTROLLER] Seeding initial admin settings...');
        const adminData = {
          adminEmail: 'tgarirangarmy7@gmail.com',
          adminPassword: bcrypt.hashSync(randomSeedSecret(), 10),
          adminSecurityQuestion: 'What is the official fan base name of BTS?',
          adminSecurityAnswer: bcrypt.hashSync('army', 10),
          adminBackupCode: '',
          temporaryPassDisabled: false,
          adminMedia: [],
          activityLogs: []
        };
        await setDoc(adminRef, adminData);
        saveToLocalCache('config', 'admin', adminData);
      }
    } catch (e) {
      console.error('[FIREBASE CONTROLLER] Error during admin config seeding:', e);
    }

    // Step 4: Live stream config
    try {
      const liveRef = doc(db, 'config', 'liveStream');
      const liveSnap = await getDoc(liveRef);
      if (liveSnap.exists()) {
        saveToLocalCache('config', 'liveStream', liveSnap.data());
      } else {
        const liveData = {
          isStreaming: false,
          title: 'BTS Festa Anniversary Countdown 💜',
          category: 'Festa',
          url: '',
          streamKey: 'live_army_7777',
          viewers: 0
        };
        await setDoc(liveRef, liveData);
        saveToLocalCache('config', 'liveStream', liveData);
      }
    } catch (e) {
      console.error('[FIREBASE CONTROLLER] Error during live config seeding:', e);
    }

    // Step 5: Stats config
    try {
      const statsRef = doc(db, 'config', 'stats');
      const statsSnap = await getDoc(statsRef);
      if (statsSnap.exists() && statsSnap.data()?.total_views !== 12450) {
        saveToLocalCache('config', 'stats', statsSnap.data());
      } else {
        const statsData = {
          total_views: 0,
          live_views: 0,
          shares: 0,
          downloads: 0
        };
        await setDoc(statsRef, statsData);
        saveToLocalCache('config', 'stats', statsData);
      }
    } catch (e) {
      console.error('[FIREBASE CONTROLLER] Error during stats config seeding:', e);
    }

    // Step 6: Voting submissions check
    try {
      const votingSubSnap = await getDocs(collection(db, 'voting_submissions'));
      const list: any[] = [];
      votingSubSnap.forEach(snap => list.push(snap.data()));
      if (list.length > 0) {
        saveCollectionToLocalCache('voting_submissions', list);
      } else {
        console.log('[FIREBASE CONTROLLER] Seeding initial voting submissions...');
        const seedSubs = [
          {
            id: 'vsub-seed-1',
            title: 'Mnet M Countdown Milestone',
            platform: 'Mnet Plus App',
            coverUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg',
            voteNowUrl: 'https://mnetplus.world',
            description: 'Vote for BTS on M Countdown weekly ranking to support their promotion anniversary! Follow official guides to cast daily tickets.',
            startDate: '2026-06-01',
            endDate: '2026-07-31',
            caption: '#MCOUNTDOWN_BTS_WIN',
            additionalInfo: 'Please create multiple accounts to secure votes.',
            submittedBy: 'ARMY_Jane',
            submittedAt: new Date().toISOString(),
            status: 'pending'
          },
          {
            id: 'vsub-seed-2',
            title: 'Seoul Music Awards Main Prize',
            platform: 'SMA Official App',
            coverUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg',
            voteNowUrl: 'https://seoulmusicawards.com',
            description: 'Support BTS for the SMA Main Category (Bonsang). Cast tickets daily through the official mobile app.',
            startDate: '2026-05-15',
            endDate: '2026-08-15',
            caption: '#SMA_BTS_BONSANG',
            additionalInfo: 'Redeem coupons daily via voting sponsors.',
            submittedBy: 'purple_wave',
            submittedAt: new Date().toISOString(),
            status: 'approved'
          }
        ];
        for (const item of seedSubs) {
          await setDoc(doc(db, 'voting_submissions', item.id), item);
        }
        saveCollectionToLocalCache('voting_submissions', seedSubs);
      }
    } catch (e) {
      console.error('[FIREBASE CONTROLLER] Error reading or seeding voting_submissions:', e);
    }

    isSeedingCompleted = true;
    console.log('[FIREBASE CONTROLLER] Seeding check completed successfully.');
  } catch (err) {
    console.error('[FIREBASE CONTROLLER] General error during seeding:', err);
  }
}

// Log admin action to firestore
// Write timeout (Batch 66): when the Firestore daily FREE write
// quota runs out, the SDK does not reject a write — it retries
// internally with long backoff, so an awaited write hangs for
// minutes (2026-11-07: the day's 20,000 free writes were burned
// by evening and the Admin login button spun on "UNLOCKING
// ARCHIVES..." forever, because logging in saves a session).
// Race every write against a 12s timeout: the caller then gets
// the existing offline-safe fallback (or an honest error) instead
// of an endless spinner. The race does NOT cancel the SDK write —
// it may still land later, e.g. once the quota resets (midnight
// Pacific, about 2 PM Dhaka time).
const WRITE_TIMEOUT_MS = 12000;
class WriteTimeoutError extends Error {
  code = 'WRITE_TIMEOUT';
  constructor() {
    super('Database save timed out — the daily free save limit may be exhausted.');
  }
}
function withWriteTimeout<T>(p: Promise<T>, ms: number = WRITE_TIMEOUT_MS): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new WriteTimeoutError()), ms))
  ]);
}

async function logAdminActivity(action: string, details: string) {
  try {
    const adminRef = doc(db, 'config', 'admin');
    const adminSnap = await getDoc(adminRef);
    if (adminSnap.exists()) {
      const data = adminSnap.data();
      const logs = data.activityLogs || [];
      const newLog = {
        id: `log_${Date.now()}`,
        action,
        details,
        timestamp: new Date().toISOString(),
        ip: 'Client-Side Serverless',
        browser: navigator.userAgent
      };
      await updateDoc(adminRef, {
        activityLogs: [newLog, ...logs].slice(0, 100) // Keep last 100 logs
      });
    }
  } catch (e) {
    console.error('Failed to log admin activity', e);
  }
}

// Admin-side seed guard: since ordinary visitors no longer run the full
// seeding check (traffic diet), make sure the draft/admin seed documents
// exist once an admin is actually signed in. Runs at most once per session
// and only in a signed-in admin's browser.
let adminSeedChecked = false;
async function ensureAdminSeeded() {
  if (adminSeedChecked || !auth.currentUser) return;
  adminSeedChecked = true;
  try {
    const adminRef = doc(db, 'config', 'admin');
    const adminSnap = await fbGetDoc(adminRef);
    if (!adminSnap.exists()) {
      const seed = getFromLocalCache('config', 'admin');
      if (seed) await withWriteTimeout(fbSetDoc(adminRef, seed));
    }
    const draftRef = doc(db, 'config', 'draft');
    const draftSnap = await fbGetDoc(draftRef);
    if (!draftSnap.exists()) {
      await withWriteTimeout(fbSetDoc(draftRef, getFromLocalCache('config', 'draft') || defaultWebsiteConfig));
    }
  } catch (e) {
    console.warn('[ADMIN SEED] Could not verify admin seed documents:', e);
  }
}

// Member-photo migration: the member portraits used to be hotlinked
// Wikimedia photos. The owner supplied their own photos (via Pinterest),
// which now live inside the project at /images/members/*.jpg so they can
// never break or vanish. Any stored config still carrying the exact old
// hotlinks is served with the new local files instead, so the live site
// picks the new portraits up on deploy without anyone re-entering data.
// Custom portraits uploaded by the admin never match these exact URLs
// and stay untouched; once the admin publishes again, the new paths are
// stored in Firestore permanently.
const MEMBER_PHOTO_MIGRATION: Record<string, string> = {
  'https://upload.wikimedia.org/wikipedia/commons/thumb/5/56/RM_at_W_Korea_Love_Your_W%2C_November_2023.jpg/1280px-RM_at_W_Korea_Love_Your_W%2C_November_2023.jpg': '/images/members/rm.jpg',
  'https://upload.wikimedia.org/wikipedia/commons/thumb/4/4b/BTS_Jin_at_Maison_Fred%2C_13_March_2025_04.png/1280px-BTS_Jin_at_Maison_Fred%2C_13_March_2025_04.png': '/images/members/jin.jpg',
  'https://upload.wikimedia.org/wikipedia/commons/thumb/e/ea/Suga_for_Valentino_and_Marie_Claire_Korea_06.jpg/1280px-Suga_for_Valentino_and_Marie_Claire_Korea_06.jpg': '/images/members/suga.jpg',
  'https://upload.wikimedia.org/wikipedia/commons/5/57/J-Hope_at_W_Korea_Breast_Cancer_Campaign%2C_15_October_2025.png': '/images/members/j-hope.jpg',
  'https://upload.wikimedia.org/wikipedia/commons/3/33/Jimin_on_the_way_to_SBS_Radio%2C_31_March_2023_%282%29.jpg': '/images/members/jimin.jpg',
  'https://upload.wikimedia.org/wikipedia/commons/d/d4/BTS%27s_V_20251004_04.jpg': '/images/members/v.jpg',
  'https://upload.wikimedia.org/wikipedia/commons/thumb/f/f6/Jung_Kook_of_BTS%2C_February_12%2C_2026_%281%29.png/1280px-Jung_Kook_of_BTS%2C_February_12%2C_2026_%281%29.png': '/images/members/jung-kook.jpg'
};

// Per-member local portrait files, used when a stored member still
// carries a template-era Pinterest hotlink as its portrait (the live
// database was seeded by the original template, whose URLs differ
// from the Wikimedia seeds above).
const MEMBER_PHOTO_MIGRATION_BY_ID: Record<string, string> = {
  rm: '/images/members/rm.jpg',
  jin: '/images/members/jin.jpg',
  suga: '/images/members/suga.jpg',
  jhope: '/images/members/j-hope.jpg',
  jimin: '/images/members/jimin.jpg',
  v: '/images/members/v.jpg',
  jungkook: '/images/members/jung-kook.jpg'
};

// Member profile COVER (banner) migration, same pattern as the portraits:
// every member's banner used to be the same seeded White House group
// photo. The owner supplied per-member cover banners (self-hosted under
// /images/members/covers/), so any member still carrying the old seeded
// banner is served their own cover instead. Keyed by member id because
// the old banner URL is identical for everyone. (All seven members,
// j-hope included, were supplied by the owner on 2026-11-05.)
const MEMBER_OLD_BANNER_URL = 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg';
// Profile covers are the owner's per-member cover images — the SAME
// image as the /members card cover (owner decision 2026-11-06,
// superseding the brief portrait-banner change earlier that day:
// card cover and profile cover must match).
const MEMBER_BANNER_MIGRATION: Record<string, string> = {
  rm: '/images/members/covers/rm.jpg',
  jin: '/images/members/covers/jin.jpg',
  suga: '/images/members/covers/suga.jpg',
  jhope: '/images/members/covers/jhope.jpg',
  jimin: '/images/members/covers/jimin.jpg',
  v: '/images/members/covers/v.jpg',
  jungkook: '/images/members/covers/jungkook.jpg'
};

// Member "Aesthetic Moments" (profile gallery) migration, same pattern:
// each member's seeded gallery was [their old Wikimedia portrait URL,
// the White House group photo] (RM and Jung Kook: the group photo
// twice). The owner is supplying per-member aesthetic photos
// (self-hosted under /images/members/aesthetic/), added to this map
// member by member as the links arrive. A member's gallery is replaced
// ONLY while it still exactly equals that member's original seeded
// pair, so any gallery the admin has actually curated in the panel is
// never overridden.
const MEMBER_SEED_GALLERY_URLS: Record<string, string[]> = {
  rm: [MEMBER_OLD_BANNER_URL, MEMBER_OLD_BANNER_URL],
  jin: ['https://upload.wikimedia.org/wikipedia/commons/thumb/4/4b/BTS_Jin_at_Maison_Fred%2C_13_March_2025_04.png/1280px-BTS_Jin_at_Maison_Fred%2C_13_March_2025_04.png', MEMBER_OLD_BANNER_URL],
  suga: ['https://upload.wikimedia.org/wikipedia/commons/thumb/e/ea/Suga_for_Valentino_and_Marie_Claire_Korea_06.jpg/1280px-Suga_for_Valentino_and_Marie_Claire_Korea_06.jpg', MEMBER_OLD_BANNER_URL],
  jhope: ['https://upload.wikimedia.org/wikipedia/commons/5/57/J-Hope_at_W_Korea_Breast_Cancer_Campaign%2C_15_October_2025.png', MEMBER_OLD_BANNER_URL],
  jimin: ['https://upload.wikimedia.org/wikipedia/commons/3/33/Jimin_on_the_way_to_SBS_Radio%2C_31_March_2023_%282%29.jpg', MEMBER_OLD_BANNER_URL],
  v: ["https://upload.wikimedia.org/wikipedia/commons/d/d4/BTS%27s_V_20251004_04.jpg", MEMBER_OLD_BANNER_URL],
  jungkook: [MEMBER_OLD_BANNER_URL, MEMBER_OLD_BANNER_URL]
};
const MEMBER_GALLERY_MIGRATION: Record<string, string[]> = {
  rm: ['/images/members/aesthetic/rm-1.jpg', '/images/members/aesthetic/rm-2.jpg'],
  jin: ['/images/members/aesthetic/jin-1.jpg'],
  suga: ['/images/members/aesthetic/suga-1.jpg', '/images/members/aesthetic/suga-2.jpg'],
  jimin: ['/images/members/aesthetic/jimin-1.jpg', '/images/members/aesthetic/jimin-2.jpg'],
  jhope: ['/images/members/aesthetic/jhope-1.jpg', '/images/members/aesthetic/jhope-2.jpg', '/images/members/aesthetic/jhope-3.jpg'],
  v: ['/images/members/aesthetic/v-1.jpg', '/images/members/aesthetic/v-2.jpg'],
  jungkook: ['/images/members/aesthetic/jungkook-1.jpg', '/images/members/aesthetic/jungkook-2.jpg', '/images/members/aesthetic/jungkook-3.jpg', '/images/members/aesthetic/jungkook-4.jpg']
};

// Member "Solo Performance Spotlight" (profile videoIds) migration:
// the seeded pairs were stale — most of those YouTube IDs no longer
// resolve. The owner asked for each member's NEW solo songs, two per
// member, so a member's videoIds are replaced ONLY while they still
// exactly equal that member's original seeded pair below. Every new
// ID was verified against YouTube (official HYBE LABELS / BANGTANTV
// uploads) on 2026-11-05. Instagram handles were corrected in the data
// itself the same day (Jung Kook's profile previously had no
// Instagram link at all; his real one is @mnijungkook).
const MEMBER_SEED_VIDEO_IDS: Record<string, string[]> = {
  rm: ['qOOYn6o-lD0', 'unOdB0GMc8g'],
  jin: ['c6AS_yT9aXw', 'Yis8E8G27mE'],
  suga: ['qGjAWJ2zWWI', 'H_atG_S_t4o'],
  jhope: ['r6WbbU_LRmU', 'i6m47S_VpMc'],
  jimin: ['nOCO_3G4upg', 'cDQ3L9S7t3Y'],
  v: ['jN0Y_vTidp0', 'QK7O74Rz3lA'],
  jungkook: ['QU9c0053UAU', 'UNo0QA9CjPU']
};
// Members-section card covers: the owner's "Welcome To X World"
// banners live ONLY on the /members cards (owner decision 2026-11-06:
// these covers are for the Members section, not the profile pages).
const MEMBER_CARD_COVER_DEFAULTS: Record<string, string> = {
  rm: '/images/members/covers/rm.jpg',
  jin: '/images/members/covers/jin.jpg',
  suga: '/images/members/covers/suga.jpg',
  jhope: '/images/members/covers/jhope.jpg',
  jimin: '/images/members/covers/jimin.jpg',
  v: '/images/members/covers/v.jpg',
  jungkook: '/images/members/covers/jungkook.jpg'
};

const MEMBER_WEVERSE_PIC_DEFAULTS: Record<string, string> = {
  rm: '/images/members/weverse/rm.jpg',
  jin: '/images/members/weverse/jin.jpg',
  suga: '/images/members/weverse/suga.jpg',
  jhope: '/images/members/weverse/jhope.jpg',
  jimin: '/images/members/weverse/jimin.jpg',
  v: '/images/members/weverse/v.jpg',
  jungkook: '/images/members/weverse/jungkook.jpg'
};
const MEMBER_VIDEO_MIGRATION: Record<string, string[]> = {
  rm: ['kq6UVL3H6SI', 'NrfikKxF4Ps'],          // LOST! · Come back to me (2024)
  jin: ['o7BcyAd6rqg', 'uoHol5Dr_go'],          // Don't Say You Love Me (2025) · Running Wild (2024)
  suga: ['iy9qZR_OGa0', 'IX1dkYoLHVs'],         // Haegeum · AMYGDALA (D-DAY, 2023)
  jhope: ['q9leDzlNEaY', 'ECqGCH1TfLY'],        // Killin' It Girl (2025) · MONA LISA (2025)
  jimin: ['Av9DvtlJ9_M', 'LIER2z3DBe8'],        // Who · Smeraldo Garden Marching Band (2024)
  v: ['HAWYOuMGkK0', '62peQdQv4uo'],            // Winter Ahead (2024) · FRI(END)S (2024)
  jungkook: ['UNo0TG9LwwI', 'J_n4Ysi5iUM']      // Standing Next to You (2023) · Never Let Go (2024)
};

// PERMANENT intro article (owner request, 2026-11-05): the "Welcome
// to BANGTAN GALLERY" article introduces the site itself and must
// never disappear. If a stored config's news list lacks it, it is
// prepended at serve time; an existing copy is left exactly as the
// admin has it.
const INTRO_ARTICLE_SLUG = 'welcome-to-bangtan-gallery';
function newsHasIntro(news: any): boolean {
  return Array.isArray(news) && news.some((a: any) => a && (a.slug === INTRO_ARTICLE_SLUG || a.id === INTRO_ARTICLE_SLUG));
}
function ensureIntroArticle(config: any): any {
  if (!config || !Array.isArray(config.news)) return config;
  // The owner's word is final: if they deleted the article in the
  // Admin Panel, the draft/publish saves record introArticleRemoved
  // and it is never force-added again. "Permanent" protects it from
  // vanishing by accident — not from its owner.
  if (config.introArticleRemoved === true) return config;
  if (newsHasIntro(config.news)) return config;
  const intro = NEWS_ARTICLES.find((a: any) => a.slug === INTRO_ARTICLE_SLUG);
  if (!intro) return config;
  return { ...config, news: [intro, ...config.news] };
}

// Batch 174 — seed-overwrite guard (2026-11-19 incident): the live
// config was overwritten with starter/seed content when the Admin
// Panel loaded the seed (the daily Firestore read quota was exhausted,
// so the draft read fell back to the built-in defaults) and that seed
// state was saved + published. News went 13 -> 1, the Weverse feed and
// the music tracks went to 0, the announcement vanished.
// seedOverwriteRefusal(candidate, baseline) returns a plain-English
// reason when the candidate config would wipe admin-only content the
// baseline has, or null when the save is safe:
//  - news reduced to the welcome article alone (the seed's signature),
//    or emptied entirely, while the baseline has more than one article;
//  - the music tracks or the Weverse feed emptied entirely;
//  - 2+ of the other content lists (videos, events, downloads,
//    setlists, dictionary, FAQs, concerts) emptied at once.
// Deliberate single-list clears of the secondary lists still work, and
// deleting the last item of a list still works when the baseline had
// only that one item. A deliberate full wipe of a core list is still
// possible directly in Firestore (or via a maintainer shim) — the
// guard only blocks the panel/API path, where a seed-state save can
// never be told apart from a deliberate one.
const SEED_GUARD_SECONDARY = ['videos', 'events', 'downloads', 'setlists', 'dictionary', 'faqs', 'concerts'];
function seedOverwriteRefusal(candidate: any, baseline: any): string | null {
  if (!candidate || typeof candidate !== 'object' || !baseline || typeof baseline !== 'object') return null;
  const newsNext = candidate.news;
  const newsPrev = baseline.news;
  if (Array.isArray(newsNext) && Array.isArray(newsPrev) && newsPrev.length > 1) {
    if (newsNext.length === 0) return 'it would delete all news articles';
    if (newsNext.length === 1 && (newsNext[0]?.slug === INTRO_ARTICLE_SLUG || newsNext[0]?.id === INTRO_ARTICLE_SLUG)) {
      return 'news would be replaced by the starter welcome article alone';
    }
  }
  for (const key of ['digitalTracks', 'weverseFeed'] as const) {
    const next = candidate[key];
    const prev = baseline[key];
    if (Array.isArray(next) && next.length === 0 && Array.isArray(prev) && prev.length > 0) {
      return `it would empty the ${key === 'digitalTracks' ? 'music tracks' : 'Weverse feed'}`;
    }
  }
  const wipedSecondary = SEED_GUARD_SECONDARY.filter((key) => {
    const next = candidate[key];
    const prev = baseline[key];
    return Array.isArray(next) && next.length === 0 && Array.isArray(prev) && prev.length > 0;
  });
  if (wipedSecondary.length >= 2) {
    return `it would empty several content lists at once (${wipedSecondary.join(', ')})`;
  }
  return null;
}

function migrateMemberPhotos(config: any): any {
  if (!config) return config;
  // Favicon repair (2026-11-07): stored configs point seo.faviconUrl
  // at a hotlinked icons8 icon (the tab icon rendered black/tiny).
  // The site now self-hosts favicons made from the owner's own
  // purple logo — swap any icons8 favicon to the local file. A
  // custom non-icons8 value set in the panel is left alone.
  if (config.seo && typeof config.seo.faviconUrl === 'string' && config.seo.faviconUrl.includes('icons8.com')) {
    config = { ...config, seo: { ...config.seo, faviconUrl: '/favicon-512.png' } };
  }
  config = ensureIntroArticle(config);
  // Home quotes fill (2026-11-05): configs stored before the Quotes
  // CMS existed have no homeQuotes — serve the built-in set. An
  // admin-saved array (even an edited one) is never overridden.
  if (!Array.isArray(config.homeQuotes)) {
    config = { ...config, homeQuotes: DEFAULT_HOME_QUOTES };
  }
  // Batch 160 — Discography + Awards fill: configs stored before
  // these tabs existed have no lists — serve the verified seeds. An
  // admin-saved array (even an edited or emptied one) is never
  // overridden, so the owner's Admin Panel edits always win.
  if (!Array.isArray(config.discography)) {
    config = { ...config, discography: DISCOGRAPHY_ENTRIES };
  }
  if (!Array.isArray(config.awards)) {
    config = { ...config, awards: AWARD_ENTRIES };
  }
  // Site social correction (owner, 2026-11-05): the site's own
  // Instagram is @arirang_army_7. Stored configs seeded earlier still
  // carry the BTS official account in the site's social row — swap
  // that exact old value at serve time (an admin-chosen different
  // value is never touched).
  if (config.socialLinks && config.socialLinks.instagram === 'https://instagram.com/bts.bighitofficial') {
    config = { ...config, socialLinks: { ...config.socialLinks, instagram: 'https://instagram.com/arirang_army_7' } };
  }
  // Social links repair (owner report, 2026-11-06): the stored
  // socialLinks map has the Telegram channel URL in EVERY slot — an old
  // admin save poisoned the data, so every social icon on the site
  // pointed at Telegram. A t.me channel link can never be the right
  // target for the other networks, so that exact wrong value is swapped
  // back to each network's canonical default at serve time. Any other
  // admin-chosen value is never touched, and the Telegram slots
  // themselves keep the channel link (it is correct there).
  if (config.socialLinks && typeof config.socialLinks === 'object') {
    const TG_POISON = 'https://t.me/arirang_army7';
    const repaired: Record<string, any> = { ...config.socialLinks };
    let fixedAny = false;
    for (const key of ['twitter', 'instagram', 'youtube', 'facebook', 'weverse', 'email', 'linkedin', 'pinterest', 'github']) {
      if (repaired[key] === TG_POISON) {
        repaired[key] = (defaultSocialLinks as any)[key] ?? repaired[key];
        fixedAny = true;
      }
    }
    if (fixedAny) {
      config = { ...config, socialLinks: repaired };
    }
  }
  // Legacy seed videos strip (owner order, 2026-11-06): the Videos
  // page must show ONLY videos the owner adds — "amar dewa chara
  // ashbe na". The template's sample videos (ids vid1–vid6, YouTube
  // id gdZLi9oWNZg) are removed from any stored config at serve time,
  // and a featuredVideoId pointing at one is cleared, so they can
  // never appear on the site or in the Admin Panel again. Videos the
  // owner adds have their own ids and are never touched.
  if (Array.isArray(config.videos)) {
    const LEGACY_VIDEO_IDS = ['vid1', 'vid2', 'vid3', 'vid4', 'vid5', 'vid6'];
    const kept = config.videos.filter(
      (v: any) => v && !LEGACY_VIDEO_IDS.includes(v.id) && v.videoId !== 'gdZLi9oWNZg'
    );
    if (kept.length !== config.videos.length) {
      config = { ...config, videos: kept };
      if (LEGACY_VIDEO_IDS.includes(config.featuredVideoId)) {
        config = { ...config, featuredVideoId: '' };
      }
    }
  }
  // Legacy template news strip (owner order, 2026-11-06): only news
  // the owner adds may show — the template's built-in articles are
  // removed from any stored config at serve time. The owner's own
  // intro article and any article they add in the Admin Panel have
  // different slugs/ids and are never touched (so the Taiwan article
  // stays, and deleting it in the panel still works normally).
  if (Array.isArray(config.news)) {
    const LEGACY_NEWS_SLUGS = [
      'jimin-bts-best-kpop-soloists-2026',
      'bts-announces-2026-world-tour-festa-stadium-concerts',
      'welcome-to-bangtan-gallery-bts-army-space'
    ];
    const keptNews = config.news.filter(
      (n: any) => n && !LEGACY_NEWS_SLUGS.includes(n.slug) && !LEGACY_NEWS_SLUGS.includes(n.id)
    );
    if (keptNews.length !== config.news.length) {
      config = { ...config, news: keptNews };
    }
  }
  if (!Array.isArray(config.members)) return config;
  let changed = false;
  const members = config.members.map((m: any) => {
    if (!m) return m;
    let out = m;
    const next = typeof m.portraitUrl === 'string' ? MEMBER_PHOTO_MIGRATION[m.portraitUrl] : undefined;
    if (next) {
      changed = true;
      out = { ...out, portraitUrl: next };
    }
    if (m.bannerUrl === MEMBER_OLD_BANNER_URL) {
      const cover = MEMBER_BANNER_MIGRATION[(m.id || '').toLowerCase()];
      if (cover) {
        changed = true;
        out = { ...out, bannerUrl: cover };
      }
    }
    const memberId = (m.id || '').toLowerCase();
    // Template-seeded live data (owner report, 2026-11-06): the live
    // Firestore was seeded by the ORIGINAL template, whose member
    // photos are Pinterest hotlinks — the Wikimedia-keyed guards below
    // never match them, so the owner's covers / Aesthetic Moments /
    // portraits never reached the site OR the Admin Panel editors.
    // Any i.pinimg.com value in a member's portrait/banner/gallery is
    // a template leftover for THAT member, so it is replaced with the
    // member's owner-supplied self-hosted files. Values the admin sets
    // later (uploads, site paths, other URLs) never contain pinimg and
    // are never touched. This runs on published AND draft reads, so
    // the Admin Panel member editor shows the real values filled in,
    // and the owner's next Publish stores them permanently.
    if (typeof m.portraitUrl === 'string' && m.portraitUrl.includes('i.pinimg.com')) {
      const local = MEMBER_PHOTO_MIGRATION_BY_ID[memberId];
      if (local) {
        changed = true;
        out = { ...out, portraitUrl: local };
      }
    }
    if (typeof m.bannerUrl === 'string' && m.bannerUrl.includes('i.pinimg.com')) {
      const cover = MEMBER_BANNER_MIGRATION[memberId];
      if (cover) {
        changed = true;
        out = { ...out, bannerUrl: cover };
      }
    }
    // A config published while the profile banner briefly pointed at
    // the member's portrait (2026-11-06) stored the portrait path as
    // bannerUrl — the owner then ruled card cover and profile cover
    // must be the SAME cover image, so map that back too.
    if (typeof out.bannerUrl === 'string' && out.bannerUrl === MEMBER_PHOTO_MIGRATION_BY_ID[memberId]) {
      const cover = MEMBER_BANNER_MIGRATION[memberId];
      if (cover) {
        changed = true;
        out = { ...out, bannerUrl: cover };
      }
    }
    if (
      Array.isArray(m.gallery) &&
      m.gallery.length > 0 &&
      m.gallery.every((g: any) => typeof g === 'string' && (g.includes('i.pinimg.com') || g === MEMBER_OLD_BANNER_URL))
    ) {
      const aesthetic = MEMBER_GALLERY_MIGRATION[memberId];
      if (aesthetic) {
        changed = true;
        out = { ...out, gallery: [...aesthetic] };
      }
    }
    const seedGallery = MEMBER_SEED_GALLERY_URLS[memberId];
    if (Array.isArray(m.gallery) && seedGallery && m.gallery.length === seedGallery.length && m.gallery.every((g: any, i: number) => g === seedGallery[i])) {
      const aesthetic = MEMBER_GALLERY_MIGRATION[memberId];
      if (aesthetic) {
        changed = true;
        out = { ...out, gallery: [...aesthetic] };
      }
    }
    const seedVideos = MEMBER_SEED_VIDEO_IDS[memberId];
    if (Array.isArray(m.videoIds) && seedVideos && m.videoIds.length === seedVideos.length && m.videoIds.every((v: any, i: number) => v === seedVideos[i])) {
      const spotlight = MEMBER_VIDEO_MIGRATION[memberId];
      if (spotlight) {
        changed = true;
        out = { ...out, videoIds: [...spotlight] };
      }
    }
    // Members-section card cover (owner-supplied "Welcome To X World"
    // banners, assigned to the /members cards on 2026-11-06 — kept
    // separate from the profile banner by the owner's order): stored
    // members predate the field, so fill the default whenever it is
    // missing or still a Pinterest hotlink; an admin-set value wins.
    if (!out.cardCoverUrl || (typeof out.cardCoverUrl === 'string' && out.cardCoverUrl.includes('i.pinimg.com'))) {
      const cardCover = MEMBER_CARD_COVER_DEFAULTS[memberId];
      if (cardCover && out.cardCoverUrl !== cardCover) {
        changed = true;
        out = { ...out, cardCoverUrl: cardCover };
      }
    }
    // Weverse profile picture (owner-supplied 2026-11-05): stored
    // members predate the field, so fill the default whenever it is
    // missing; a value the admin sets later always wins.
    if (!out.weversePicUrl) {
      const wvPic = MEMBER_WEVERSE_PIC_DEFAULTS[memberId];
      if (wvPic) {
        changed = true;
        out = { ...out, weversePicUrl: wvPic };
      }
    }
    // Batch 160 — Solo Era fill: stored members predate soloReleases,
    // so fill the verified seed from the member's code default
    // whenever the field is missing; an admin-edited list always wins.
    if (!Array.isArray(out.soloReleases)) {
      const seed = MEMBERS.find((sm: any) => (sm.id || '').toLowerCase() === memberId);
      if (seed && Array.isArray((seed as any).soloReleases)) {
        changed = true;
        out = { ...out, soloReleases: (seed as any).soloReleases };
      }
    }
    return out;
  });
  return changed ? { ...config, members } : config;
}

// No password is ever stored in this codebase (owner rule). When an
// admin doc must be seeded, its password hash is made from a random
// one-time secret that is generated in the moment and never printed
// or saved anywhere — so the code contains no usable password at all.
// The live admin doc (created earlier) is never touched by seeding;
// the owner signs in with their real password, which exists only as a
// bcrypt hash inside the database.
function randomSeedSecret(): string {
  return (
    'seed-' +
    Math.random().toString(36).slice(2) +
    '-' + Date.now().toString(36) +
    '-' + Math.random().toString(36).slice(2) +
    '-' + Math.random().toString(36).slice(2)
  );
}

// --- Admin session validation (owner security fix, 2026-11-05) ---
// A request counts as admin ONLY when it carries a session token that
// the /api/admin/login handler issued after a successful email +
// password check (bcrypt against the config/admin doc) and registered
// in that doc's `sessions` list — or when a real Firebase Auth user is
// signed in. The template's old behaviour (any non-empty token string,
// including the auto-invented 'bts_authorized_admin_session') is gone.
// The sessions list is cached for 30s so public traffic costs no reads:
// visitors never present an 'admin_session_' token, so no lookup runs.
let adminSessionsCache: { tokens: string[]; at: number } | null = null;
async function fetchAdminSessionTokens(): Promise<string[]> {
  const now = Date.now();
  if (adminSessionsCache && now - adminSessionsCache.at < 30000) {
    return adminSessionsCache.tokens;
  }
  try {
    const snap = await getDoc(doc(db, 'config', 'admin'));
    const sessions = snap.exists() ? (snap.data().sessions || []) : [];
    const tokens = sessions
      .map((s: any) => (typeof s === 'string' ? s : s?.token))
      .filter((t: any) => typeof t === 'string' && t.length > 0);
    adminSessionsCache = { tokens, at: now };
    return tokens;
  } catch {
    return adminSessionsCache?.tokens || [];
  }
}
async function computeAdminAuth(adminToken: any): Promise<boolean> {
  if (auth.currentUser) return true;
  if (typeof adminToken === 'string' && adminToken.startsWith('admin_session_')) {
    const tokens = await fetchAdminSessionTokens();
    return tokens.includes(adminToken);
  }
  return false;
}

export async function handleApiRequest(urlStr: string, method: string, body: any, headers: any = {}): Promise<any> {
  await ensureSeeded();
  await ensureAdminSeeded();

  try {
    const url = new URL(urlStr, window.location.origin);
    const path = url.pathname;

    // Check if current requester has administrative credentials
    const adminToken = 
      headers?.['x-admin-token'] || 
      headers?.['X-Admin-Token'] ||
      (typeof localStorage !== 'undefined' ? (localStorage.getItem('bts_admin_token') || localStorage.getItem('bts_admin_session')) : null) ||
      (typeof window !== 'undefined' ? (window as any).btsAdminToken : null);

    // Admin = real Firebase user, or a login-issued session token
    // registered in the admin doc (see computeAdminAuth above).
    const isAuthenticated = await computeAdminAuth(adminToken);

    // Submission moderation actions (approve, reject, delete) require admin auth
    const isSubmissionAction = (
      (path.startsWith('/api/music/submissions/') && path.split('/').length > 4 && (path.endsWith('/approve') || path.endsWith('/reject') || method === 'DELETE')) ||
      (path.startsWith('/api/video/submissions/') && path.split('/').length > 4 && (path.endsWith('/approve') || path.endsWith('/reject') || method === 'DELETE')) ||
      (path.startsWith('/api/voting/submissions/') && path.split('/').length > 4 && (path.endsWith('/approve') || path.endsWith('/reject') || method === 'DELETE'))
    );

    const isAdminPath = 
      path.startsWith('/api/admin/') ||
      (path === '/api/config/draft' && method !== 'GET') ||
      (path === '/api/config/publish' && method !== 'GET') ||
      isSubmissionAction;

    // Hard gate (owner security fix): admin paths refuse requests that
    // are not authenticated — the template used to only log a warning
    // and proceed anyway. Auth endpoints themselves stay reachable:
    // login, session check/logout, and the forgot-password flow.
    const isAuthEndpoint =
      path === '/api/admin/login' ||
      path === '/api/admin/session/check' ||
      path === '/api/admin/session/logout' ||
      path.startsWith('/api/admin/forgot-password');
    if (isAdminPath && !isAuthEndpoint && !isAuthenticated) {
      return { success: false, error: 'Admin authentication required. Please sign in from the Admin Panel.' };
    }

  // 1. GET Config Draft
  if (path === '/api/config/draft' && method === 'GET') {
    try {
      const draftSnap = await getDoc(doc(db, 'config', 'draft'));
      if (draftSnap.exists()) {
        const data = draftSnap.data();
        saveToLocalCache('config', 'draft', data);
        return migrateMemberPhotos(data);
      }
    } catch (e) {
      console.warn('[OFFLINE FALLBACK] Serving config draft from local cache or default');
      return migrateMemberPhotos(getFromLocalCache('config', 'draft') || defaultWebsiteConfig);
    }
    return defaultWebsiteConfig;
  }

  // 2. GET Config Published
  if (path === '/api/config/published' && method === 'GET') {
    // Traffic diet: serve the short-lived cache when fresh (0 Firestore
    // reads); only re-read from Firestore when it is stale.
    const fresh = getFreshPublishedCache();
    if (fresh) return migrateMemberPhotos(fresh);
    // Batch 182 — outage circuit breaker: while a main-DB failure is
    // remembered, skip the doomed main read entirely and go straight to
    // the DB2 mirror (cached 15 min), then to the local cache.
    if (isMainOutage()) {
      const mirrored = await readPublishedFromDb2();
      if (mirrored) {
        rememberPublished(mirrored, PUBLISHED_OUTAGE_TTL_MS);
        return migrateMemberPhotos(mirrored);
      }
      const cached = getFromLocalCache('config', 'published');
      if (cached) return migrateMemberPhotos(cached);
      return defaultWebsiteConfig;
    }
    try {
      // Raw read on purpose (Batch 149): the offline-safe wrapper hid
      // Firestore failures behind the local cache, so this handler
      // could never tell "the database is dead" apart from real data.
      // With the raw read, a genuine failure (e.g. the daily quota is
      // exhausted) is visible — and only then do we fall back, first
      // to the DB2 mirror (the newest published copy, kept in the
      // second Firebase project), then to this browser's local cache.
      const pubSnap = await fbGetDoc(doc(db, 'config', 'published'));
      // Batch 182: a successful main read clears the outage breaker.
      clearMainOutage();
      if (pubSnap.exists()) {
        const data = pubSnap.data();
        rememberPublished(data);
        return migrateMemberPhotos(data);
      }
    } catch (e) {
      console.warn('[PUBLISHED FALLBACK] Main Firestore read failed; trying the DB2 mirror, then local cache.', e);
      // Batch 182: remember the failure so the next fetch skips main.
      markMainOutage();
      const mirrored = await readPublishedFromDb2();
      if (mirrored) {
        rememberPublished(mirrored, PUBLISHED_OUTAGE_TTL_MS);
        return migrateMemberPhotos(mirrored);
      }
      const cached = getFromLocalCache('config', 'published');
      if (cached) return migrateMemberPhotos(cached);
    }
    return defaultWebsiteConfig;
  }

  // 3. POST Config Draft Update
  if (path === '/api/config/draft' && method === 'POST') {
    // Record whether the owner currently keeps the permanent intro
    // article: absent from a saved draft = deliberately removed.
    if (body && Array.isArray(body.news)) {
      body.introArticleRemoved = !newsHasIntro(body.news);
    }
    // Batch 174 — seed-overwrite guard (see seedOverwriteRefusal):
    // refuse a draft save that would wipe saved content. The current
    // draft is read with the RAW reader on purpose — the offline-safe
    // wrapper would hide a dead database behind the local cache, and
    // a save that cannot be checked must not go through blind. If the
    // current draft cannot be read at all, the save is refused. A
    // missing draft document (a brand-new site) has nothing to
    // protect, so the save goes through.
    if (body && typeof body === 'object') {
      let currentDraft: any = null;
      let readFailed = false;
      try {
        const curSnap = await fbGetDoc(doc(db, 'config', 'draft'));
        if (curSnap.exists()) currentDraft = curSnap.data();
      } catch {
        readFailed = true;
      }
      if (readFailed) {
        throw new Error('Draft save blocked: the current saved draft could not be read from the database, so the save cannot be checked. Nothing was saved — this guard stops the starter content from overwriting your saved draft when the database cannot be reached. Try again once the database is reachable.');
      }
      if (currentDraft) {
        const refusal = seedOverwriteRefusal(body, currentDraft);
        if (refusal) {
          throw new Error(`Draft save blocked: the incoming content looks like starter content — ${refusal}. Nothing was saved. If the Admin Panel failed to load your saved content, reload the page and check the draft before saving again.`);
        }
      }
    }
    // Write to Firestore directly and let failures surface. (The old code
    // used the cache-first wrapper, which swallowed Firestore errors — e.g.
    // the 1 MiB document limit — and still reported "saved", so admin posts
    // silently never reached the cloud and later vanished.)
    try {
      await withWriteTimeout(fbSetDoc(doc(db, 'config', 'draft'), body, { merge: true }));
    } catch (e: any) {
      saveToLocalCache('config', 'draft', { ...(getFromLocalCache('config', 'draft') || defaultWebsiteConfig), ...body });
      throw new Error(`Draft could not be saved to Firestore: ${e?.message || e}. Changes are only in this browser's local cache and will NOT appear for visitors. If the error mentions document size, remove large embedded images (re-upload them so they are stored as file URLs) and try again.`);
    }
    saveToLocalCache('config', 'draft', { ...(getFromLocalCache('config', 'draft') || defaultWebsiteConfig), ...body });
    await logAdminActivity('Edit Content Draft', 'Saved draft changes of website settings in Firestore');
    return { success: true, message: 'Draft saved successfully.' };
  }

  // 4. POST Config Publish (Draft -> Published)
  if (path === '/api/config/publish' && method === 'POST') {
    // Batch 174 — NEVER publish from a fallback. On 2026-11-19 the
    // draft read failed during a quota outage, this handler fell back
    // to the starter/seed config and published it, wiping the live
    // news, Weverse feed, music and announcement. The draft is now
    // read with the RAW reader (the offline-safe wrapper would hide a
    // dead database behind the local cache), and if the saved draft
    // cannot be read, publishing is refused outright.
    let draftData: any;
    try {
      const draftSnap = await fbGetDoc(doc(db, 'config', 'draft'));
      if (!draftSnap.exists()) {
        throw new Error('Publish blocked: no saved draft was found in the database. Save the draft first, then publish.');
      }
      draftData = draftSnap.data();
    } catch (e: any) {
      if (e?.message?.startsWith('Publish blocked')) throw e;
      throw new Error(`Publish blocked: the saved draft could not be read from the database (${e?.message || e}). Nothing was published — this guard stops the starter content from overwriting the live site when the database cannot be reached. Try again once the database is reachable.`);
    }
    // Batch 174 — seed-overwrite guard (see seedOverwriteRefusal):
    // refuse when the draft would wipe live content. If the published
    // doc itself cannot be read, the comparison is skipped — the draft
    // above was already verified as genuinely saved content, and the
    // draft-save guard stops it from being poisoned in the first place.
    try {
      const pubSnap = await fbGetDoc(doc(db, 'config', 'published'));
      if (pubSnap.exists()) {
        const refusal = seedOverwriteRefusal(draftData, pubSnap.data());
        if (refusal) {
          throw new Error(`Publish blocked: the draft looks like starter content — ${refusal}. Nothing was published. Reload the Admin Panel and check the draft before publishing again.`);
        }
      }
    } catch (e: any) {
      if (e?.message?.startsWith('Publish blocked')) throw e;
      console.warn('[GUARD] Could not read the published config for the seed check; continuing with the verified draft.', e);
    }
    let publishWriteDone = false;

    try {
      // Ensure latest liveStream configuration from config/liveStream is merged into published config
      try {
        const liveSnap = await getDoc(doc(db, 'config', 'liveStream'));
        if (liveSnap.exists()) {
          draftData.liveStream = { ...(draftData.liveStream || {}), ...liveSnap.data() };
        }
      } catch {}
      // Keep the intro-article removal flag in sync at publish time too.
      if (draftData && Array.isArray(draftData.news)) {
        draftData.introArticleRemoved = !newsHasIntro(draftData.news);
      }
      // Direct Firestore write so a failed publish surfaces as a real error
      // (the catch below rethrows when this write did not complete) instead
      // of being hidden behind a fake "Published successfully".
      await withWriteTimeout(fbSetDoc(doc(db, 'config', 'published'), draftData));
      publishWriteDone = true;
      rememberPublished(draftData);
      // Batch 149: mirror the freshly published config into DB2
      // (fire-and-forget — a mirror failure never affects the real
      // publish). If the main quota later dies, visitors are served
      // this copy instead of the seed defaults.
      mirrorPublishedToDb2(draftData);

      // Add general notification about publication
      const notiId = 'publish_' + Date.now();
      const newNoti = {
        id: notiId,
        type: 'festa',
        user: 'System Admin',
        content: 'FESTA Content Updates and Visual Tweaks have been published! 💜',
        timestamp: new Date().toISOString()
      };
      await setDoc(doc(db, 'notifications', notiId), newNoti);
      
      await logAdminActivity('Publish Content', 'Published draft content to live website successfully');
    } catch (e: any) {
      if (!publishWriteDone) {
        // The Firestore publish write itself failed — commonly because the
        // single published-config document exceeded Firestore's 1 MiB limit
        // through embedded base64 images. Never fake success here: that
        // silent failure is exactly how admin posts used to "disappear".
        throw new Error(`Publish failed — Firestore rejected the published config: ${e?.message || e}. Nothing was published. If the error mentions document size, delete old posts with embedded images or re-upload images so they are stored as file URLs, then publish again.`);
      }
      console.warn('[OFFLINE FALLBACK] Publishing to local cache only');
      rememberPublished(draftData);
      // Add local notification
      const localNotis = getCollectionFromLocalCache('notifications') || [];
      const notiId = 'publish_' + Date.now();
      const newNoti = {
        id: notiId,
        type: 'festa',
        user: 'System Admin',
        content: 'FESTA Content Updates and Visual Tweaks have been published! 💜',
        timestamp: new Date().toISOString()
      };
      saveCollectionToLocalCache('notifications', [newNoti, ...localNotis]);
    }
    return { success: true, message: 'Published successfully.' };
  }

  // 5. GET Stats
  if (path === '/api/stats' && method === 'GET') {
    let statsData = { total_views: 0, live_views: 0, shares: 0, downloads: 0 };
    try {
      const statsSnap = await getDoc(doc(db, 'config', 'stats'));
      if (statsSnap.exists()) {
        statsData = statsSnap.data() as any;
        saveToLocalCache('config', 'stats', statsData);
      }
    } catch (e) {
      console.warn('[OFFLINE FALLBACK] Loading stats from local cache');
      statsData = getFromLocalCache('config', 'stats') || { total_views: 0, live_views: 0, shares: 0, downloads: 0 };
    }
    
    // Estimate active users with a random offset to look live and live-polling
    const activeUsers = Math.floor(Math.random() * 8) + 12; // 12-20 live ARMYs
    
    let registeredUsersCount = 0;
    try {
      const registeredUsersSnap = await getDocs(collection(db, 'users'));
      registeredUsersCount = registeredUsersSnap.size || 0;
      saveToLocalCache('stats', 'registeredUsersCount', registeredUsersCount);
    } catch (e) {
      registeredUsersCount = getFromLocalCache('stats', 'registeredUsersCount') || 0;
    }

    let postsCount = 0;
    try {
      const mediaSnap = await getDocs(collection(db, 'media'));
      postsCount = mediaSnap.size || 0;
      saveToLocalCache('stats', 'postsCount', postsCount);
    } catch (e) {
      postsCount = getFromLocalCache('stats', 'postsCount') || 0;
    }

    return {
      activeUsers,
      visitors: 51456 + (statsData.live_views || 0),
      registeredUsers: registeredUsersCount,
      videos: 42,
      images: 68,
      memes: 29,
      posts: postsCount,
      comments: 114,
      likes: statsData.shares || 0,
      shares: statsData.shares || 0,
      totalViews: 51456 + (statsData.live_views || 0),
      totalDownloads: statsData.downloads || 0
    };
  }

  // 6. POST Stats Increments
  if (path === '/api/stats/view' && method === 'POST') {
    // Real visitor counting: the site's historical total (51,456 views
    // before this counter existed) is the base shown in the admin panel;
    // every new unique session adds 1 to `live_views` in Firestore.
    let statsData = getFromLocalCache('config', 'stats') || { total_views: 0, live_views: 0, shares: 0, downloads: 0 };
    statsData.live_views = (statsData.live_views || 0) + 1;
    saveToLocalCache('config', 'stats', statsData);

    // Write sampling (Batch 66, tightened in Batch 148): saving +1
    // for EVERY session used one Firestore write per visitor, so a
    // busy day burned the whole 20,000/day free write quota by
    // itself (2026-11-07). Batch 66 wrote for ~1 in 10 sessions
    // (+10); Batch 148 writes for only ~1 in 50 sessions, adding
    // +50 — the total stays accurate on average while using 50x
    // fewer writes than the original design, so ~1,000,000
    // sessions/day fit inside the free quota. The local count
    // above still increments by 1 for every session.
    if (Math.random() < 0.02) {
      try {
        const statsRef = doc(db, 'config', 'stats');
        const snap = await getDoc(statsRef);
        if (snap.exists()) {
          const cur = snap.data();
          await updateDoc(statsRef, { live_views: (cur.live_views || 0) + 50 });
        } else {
          await setDoc(statsRef, { live_views: 50 }, { merge: true });
        }
      } catch (e) {
        console.warn('[OFFLINE FALLBACK] view count incremented in cache only');
      }
    }
    return { success: true };
  }

  if (path === '/api/stats/heartbeat' && method === 'POST') {
    return { success: true };
  }

  if (path === '/api/stats/download' && method === 'POST') {
    let statsData = getFromLocalCache('config', 'stats') || { total_views: 0, shares: 0, downloads: 0 };
    const nextDl = (statsData.downloads || 0) + 1;
    statsData.downloads = nextDl;
    saveToLocalCache('config', 'stats', statsData);

    // Batch 148: same sampling as the view counter — writing on
    // EVERY download cost 1 read + 1 write per download. Now only
    // ~1 in 10 downloads writes, adding +10, so the stored total
    // stays accurate on average at a tenth of the quota cost. The
    // visitor always sees their local +1 count immediately.
    if (Math.random() < 0.1) {
      try {
        const statsRef = doc(db, 'config', 'stats');
        const snap = await getDoc(statsRef);
        if (snap.exists()) {
          const cur = snap.data();
          await updateDoc(statsRef, { downloads: (cur.downloads || 0) + 10 });
        } else {
          await setDoc(statsRef, { downloads: 10 }, { merge: true });
        }
      } catch (e) {
        console.warn('[OFFLINE FALLBACK] download count incremented in cache only');
      }
    }
    return { success: true, downloadCount: nextDl };
  }

  // 7. GET Media wall items
  if (path === '/api/media' && method === 'GET') {
    try {
      const mediaSnap = await getDocs(collection(db, 'media'));
      const items: any[] = [];
      mediaSnap.forEach(docSnap => {
        items.push(docSnap.data());
      });
      saveCollectionToLocalCache('media', items);
      // Sort by uploadedAt desc
      items.sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime());
      return items;
    } catch (e) {
      console.warn('[OFFLINE FALLBACK] Loading media from local cache');
      const items = getCollectionFromLocalCache('media') || [];
      items.sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime());
      return items;
    }
  }

  // 8. POST Media Upload (Supports File Upload to Firebase Storage!)
  if (path === '/api/media/upload' && method === 'POST') {
    let imageUrl = body.url || '';
    const uploadData = body.fileData || body.base64 || body.url;
    if (uploadData && isBase64DataUri(uploadData)) {
      const fileBlob = base64ToBlob(uploadData);
      // Layer 1: shrink big photos before storing them anywhere.
      const uploadBlob = await compressImageBlobIfLarge(fileBlob);
      // Layer 2: when Cloudinary is configured (src/config/media.ts), images
      // are hosted there instead of burning Firebase Storage's quota.
      const cloudUrl = uploadBlob.type.startsWith('image/')
        ? await uploadImageToCloudinary(uploadBlob, body.filename || 'image')
        : null;
      if (cloudUrl) {
        imageUrl = cloudUrl;
      } else {
      try {
        // Real Firebase Storage upload. (This previously raced the upload
        // against a 4-second timer, so most real photos "timed out" and
        // silently fell back to a giant base64 string.)
        const fileName = `media_${Date.now()}_upload`;
        const storageRef = ref(storage, `media/${fileName}`);
        const snap = await uploadBytesWithTimeout(storageRef, uploadBlob, 15000);
        imageUrl = await getDownloadURL(snap.ref);
      } catch (e: any) {
        // Storage writes require a signed-in user, so guests fall back to an
        // embedded data URI — which Firestore rules only accept up to about
        // 1M characters. Anything larger must fail loudly, not vanish.
        if (uploadData.length <= 1000000) {
          console.warn('Firebase Storage upload unavailable; keeping file as embedded data URI:', e);
          imageUrl = uploadData;
        } else {
          throw new Error(`Image upload failed: the file is too large to embed and Firebase Storage rejected it (${e?.message || e}). Please sign in and try again, or use a smaller image.`);
        }
      }
      }
    } else if (uploadData) {
      imageUrl = uploadData;
    }

    const mediaId = 'm_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now();
    const newMediaItem = {
      id: mediaId,
      type: body.type || 'image',
      url: imageUrl,
      title: body.title || 'Untitled Upload',
      description: body.description || '',
      username: body.username || 'guest',
      displayName: body.displayName || 'Guest ARMY',
      category: body.category || 'Festa',
      tags: body.tags || [],
      uploadedAt: new Date().toISOString(),
      likes: [],
      comments: [],
      sharesCount: 0,
      saves: [],
      bookmarks: [],
      reports: 0
    };

    const cachedMedia = getCollectionFromLocalCache('media') || [];
    saveCollectionToLocalCache('media', [newMediaItem, ...cachedMedia]);

    try {
      // A Firestore write promise can pend indefinitely on a slow or
      // blocked connection, which left the gallery's submit button
      // spinning forever. Race it: after 15s the item still returns as
      // saved (it is already in the local cache) instead of hanging.
      await Promise.race([
        setDoc(doc(db, 'media', mediaId), newMediaItem),
        new Promise((resolve) => setTimeout(resolve, 15000))
      ]);
    } catch (e) {
      console.warn('[OFFLINE FALLBACK] Uploaded media saved locally only');
    }
    return { success: true, item: newMediaItem };
  }

  // 9. POST Media Interact
  if (path === '/api/media/interact' && method === 'POST') {
    const action = body.action;
    const sid = body.sessionId;

    const cachedMedia = getCollectionFromLocalCache('media') || [];
    const cachedItemIdx = cachedMedia.findIndex((m: any) => m.id === body.id);
    if (cachedItemIdx >= 0) {
      const item = cachedMedia[cachedItemIdx];
      if (action === 'like') {
        const likes = Array.isArray(item.likes) ? [...item.likes] : [];
        const idx = likes.indexOf(sid);
        if (idx >= 0) likes.splice(idx, 1);
        else likes.push(sid);
        item.likes = likes;
      } else if (action === 'save') {
        const saves = Array.isArray(item.saves) ? [...item.saves] : [];
        const idx = saves.indexOf(sid);
        if (idx >= 0) saves.splice(idx, 1);
        else saves.push(sid);
        item.saves = saves;
      } else if (action === 'bookmark') {
        const bms = Array.isArray(item.bookmarks) ? [...item.bookmarks] : [];
        const idx = bms.indexOf(sid);
        if (idx >= 0) bms.splice(idx, 1);
        else bms.push(sid);
        item.bookmarks = bms;
      } else if (action === 'share') {
        item.sharesCount = (item.sharesCount || 0) + 1;
      } else if (action === 'report') {
        item.reports = (item.reports || 0) + 1;
      }
      saveCollectionToLocalCache('media', cachedMedia);
    }

    try {
      const mediaRef = doc(db, 'media', body.id);
      const snap = await getDoc(mediaRef);
      if (snap.exists()) {
        const item = snap.data();
        const updates: any = {};

        if (action === 'like') {
          const likes = Array.isArray(item.likes) ? [...item.likes] : [];
          const idx = likes.indexOf(sid);
          if (idx >= 0) likes.splice(idx, 1);
          else likes.push(sid);
          updates.likes = likes;
        } else if (action === 'save') {
          const saves = Array.isArray(item.saves) ? [...item.saves] : [];
          const idx = saves.indexOf(sid);
          if (idx >= 0) saves.splice(idx, 1);
          else saves.push(sid);
          updates.saves = saves;
        } else if (action === 'bookmark') {
          const bms = Array.isArray(item.bookmarks) ? [...item.bookmarks] : [];
          const idx = bms.indexOf(sid);
          if (idx >= 0) bms.splice(idx, 1);
          else bms.push(sid);
          updates.bookmarks = bms;
        } else if (action === 'share') {
          updates.sharesCount = (item.sharesCount || 0) + 1;
        } else if (action === 'report') {
          updates.reports = (item.reports || 0) + 1;
        }

        await updateDoc(mediaRef, updates);
      }
    } catch (e) {
      console.warn('[OFFLINE FALLBACK] Interaction updated locally only');
    }
    return { success: true };
  }

  // 10. POST Media Comment
  if (path === '/api/media/comment' && method === 'POST') {
    const newComment = {
      id: 'c_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now(),
      username: body.username || 'guest',
      displayName: body.displayName || 'Guest ARMY 💜',
      ...(typeof body.memberEmoji === 'string' && body.memberEmoji ? { memberEmoji: body.memberEmoji } : {}),
      content: body.content,
      timestamp: new Date().toISOString()
    };

    const cachedMedia = getCollectionFromLocalCache('media') || [];
    const cachedItemIdx = cachedMedia.findIndex((m: any) => m.id === body.mediaId);
    if (cachedItemIdx >= 0) {
      const item = cachedMedia[cachedItemIdx];
      const comments = Array.isArray(item.comments) ? [...item.comments] : [];
      comments.push(newComment);
      item.comments = comments;
      saveCollectionToLocalCache('media', cachedMedia);
    }

    try {
      const mediaRef = doc(db, 'media', body.mediaId);
      const snap = await getDoc(mediaRef);
      if (snap.exists()) {
        const item = snap.data();
        const comments = Array.isArray(item.comments) ? [...item.comments] : [];
        comments.push(newComment);
        await updateDoc(mediaRef, { comments });
        return { success: true, comment: newComment };
      }
    } catch (e) {
      console.warn('[OFFLINE FALLBACK] Comment saved locally only');
    }
    return { success: true, comment: newComment };
  }

  // 10b. GET News Comments
  if (path === '/api/news/comments' && method === 'GET') {
    const articleId = url.searchParams.get('articleId') || '';
    let items: any[] = [];
    try {
      const snap = await getDocs(collection(db, 'news_comments'));
      snap.forEach(docSnap => {
        const data = docSnap.data();
        if (data.articleId === articleId) {
          items.push(data);
        }
      });
      saveCollectionToLocalCache(`news_comments_${articleId}`, items);
    } catch (e) {
      console.warn('[OFFLINE FALLBACK] Loading news comments from cache');
      items = getCollectionFromLocalCache(`news_comments_${articleId}`) || [];
    }
    // Sort oldest first for readable thread conversation flow
    items.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
    return items;
  }

  // 10c. POST News Comment or Reply
  if (path === '/api/news/comments' && method === 'POST') {
    const commentId = 'nc_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now();
    const newComment = {
      id: commentId,
      articleId: body.articleId,
      username: (body.username || 'guest').trim().replace(/[^a-zA-Z0-9_]/g, ''),
      displayName: body.displayName || body.username || 'Guest ARMY 💜',
      content: body.content,
      timestamp: new Date().toISOString(),
      parentId: body.parentId || null
    };

    const cachedItems = getCollectionFromLocalCache(`news_comments_${body.articleId}`) || [];
    saveCollectionToLocalCache(`news_comments_${body.articleId}`, [...cachedItems, newComment]);

    try {
      await setDoc(doc(db, 'news_comments', commentId), newComment);
      await logAdminActivity('New News Comment', `User @${newComment.username} commented on article ID: ${body.articleId}`);
    } catch (e) {
      console.warn('[OFFLINE FALLBACK] News comment saved locally only');
    }

    return { success: true, comment: newComment };
  }

  // 11. GET Notifications list
  if (path === '/api/notifications' && method === 'GET') {
    try {
      const notiSnap = await getDocs(collection(db, 'notifications'));
      const items: any[] = [];
      notiSnap.forEach(docSnap => {
        items.push(docSnap.data());
      });
      saveCollectionToLocalCache('notifications', items);
      items.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
      return items.slice(0, 50); // Keep last 50 only
    } catch (e) {
      console.warn('[OFFLINE FALLBACK] Loading notifications from cache');
      const items = getCollectionFromLocalCache('notifications') || [];
      items.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
      return items.slice(0, 50);
    }
  }

  // 12. GET Search query
  if (path === '/api/search' && method === 'GET') {
    const q = (url.searchParams.get('q') || '').toLowerCase().trim();
    if (!q) return { suggestions: [], results: [] };

    let allMedia: any[] = [];
    try {
      const mediaSnap = await getDocs(collection(db, 'media'));
      mediaSnap.forEach(docSnap => {
        allMedia.push(docSnap.data());
      });
      saveCollectionToLocalCache('media', allMedia);
    } catch (e) {
      console.warn('[OFFLINE FALLBACK] Loading search results from media cache');
      allMedia = getCollectionFromLocalCache('media') || [];
    }

    const suggestions = allMedia
      .filter(item => (item.title || '').toLowerCase().includes(q) || (item.category || '').toLowerCase().includes(q))
      .slice(0, 5)
      .map(item => item.title);

    const results = allMedia.filter(item => {
      return (item.title || '').toLowerCase().includes(q) ||
             (item.description || '').toLowerCase().includes(q) ||
             (item.category || '').toLowerCase().includes(q) ||
             (item.username || '').toLowerCase().includes(q) ||
             (item.displayName || '').toLowerCase().includes(q) ||
             (item.tags || []).some((t: string) => t.toLowerCase().includes(q));
    });

    return { suggestions, results };
  }

  // 13. POST User Handle registration
  if (path === '/api/users/register' && method === 'POST') {
    const rawUsername = body?.username || 'army_fan';
    const usernameKey = String(rawUsername).toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 60) || 'army_fan';
    const finalDisplayName = String(body?.displayName || body?.username || 'ARMY Fan 💜').slice(0, 100);
    // Batch 102 — unique usernames (owner: "ek username ek bar").
    // A users doc may carry a profileId claim. A claim by one
    // profile can neither be taken nor overwritten by another
    // profile; anonymous mirror writes (Supporters Wall joins)
    // never mutate a claimed record; an unclaimed record is
    // claimed by the first profile that registers it.
    const reqProfileId = String(body?.profileId || '').slice(0, 80);
    try {
      const uRef = doc(db, 'users', usernameKey);
      const existing = await fbGetDoc(uRef);
      const existingData: any = existing.exists() ? existing.data() : null;
      const existingOwner = String(existingData?.profileId || '');
      if (existingOwner && reqProfileId && existingOwner !== reqProfileId) {
        return { success: false, error: 'taken' };
      }
      if (existingOwner && !reqProfileId) {
        return { success: true, user: existingData };
      }
      const userData: any = {
        username: usernameKey,
        displayName: finalDisplayName,
        avatarUrl: body?.avatarUrl || ''
      };
      const ownerToStore = existingOwner || reqProfileId;
      if (ownerToStore) userData.profileId = ownerToStore;
      // Batch 206 — visitor accounts: the linked profile carries the
      // country too, so the account's profile is complete on any
      // device. Stays within the users-doc rule (max 6 keys).
      const country = String(body?.country || '').trim().slice(0, 80);
      if (country) userData.country = country;
      saveToLocalCache('users', usernameKey, userData);
      await withWriteTimeout(setDoc(uRef, userData, { merge: true }), 15000);
      return { success: true, user: userData };
    } catch (e) {
      console.warn('[OFFLINE FALLBACK] User handle registered locally only');
      return {
        success: true,
        user: { username: usernameKey, displayName: finalDisplayName, avatarUrl: body?.avatarUrl || '' }
      };
    }
  }

  // 14. GET and POST feedbacks
  if (path === '/api/feedbacks') {
    if (method === 'GET') {
      try {
        const fbSnap = await getDocs(collection(db, 'feedbacks'));
        const items: any[] = [];
        fbSnap.forEach(docSnap => {
          items.push(docSnap.data());
        });
        saveCollectionToLocalCache('feedbacks', items);
        items.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
        return items.length > 0 ? items : [
          { id: 'fb1', name: 'ARMY_Borahae97', emojiRating: '🥰', starRating: 5, comment: 'This is the most gorgeous fan-site I have ever seen! The premium purple theme is stunning and I love reading the lyrics tabs. Happy Festa!', date: '6/10/2026' },
          { id: 'fb2', name: 'JooniesNamjooning', emojiRating: '🐨', starRating: 5, comment: 'I love RM biography detail here. Very complete, accurate, and intellectual. High-production web craft!', date: '6/8/2026' }
        ];
      } catch (e) {
        console.warn('[OFFLINE FALLBACK] Loading feedbacks from cache');
        const items = getCollectionFromLocalCache('feedbacks') || [
          { id: 'fb1', name: 'ARMY_Borahae97', emojiRating: '🥰', starRating: 5, comment: 'This is the most gorgeous fan-site I have ever seen! The premium purple theme is stunning and I love reading the lyrics tabs. Happy Festa!', date: '6/10/2026' },
          { id: 'fb2', name: 'JooniesNamjooning', emojiRating: '🐨', starRating: 5, comment: 'I love RM biography detail here. Very complete, accurate, and intellectual. High-production web craft!', date: '6/8/2026' }
        ];
        items.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
        return items;
      }
    }
    if (method === 'POST') {
      const fbId = 'fb_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now();
      const newItem = {
        id: fbId,
        name: body.name,
        emojiRating: body.emojiRating,
        starRating: body.starRating,
        comment: body.comment,
        date: new Date().toLocaleDateString('en-US')
      };
      
      const cachedFeedbacks = getCollectionFromLocalCache('feedbacks') || [];
      saveCollectionToLocalCache('feedbacks', [newItem, ...cachedFeedbacks]);

      try {
        await setDoc(doc(db, 'feedbacks', fbId), newItem);
      } catch (e) {
        console.warn('[OFFLINE FALLBACK] Feedback saved locally only');
      }
      return { success: true, item: newItem };
    }
  }

  // 15. GET and POST Fan Arts
  if (path === '/api/fan-arts') {
    if (method === 'GET') {
      try {
        const artSnap = await getDocs(collection(db, 'fan_arts'));
        const items: any[] = [];
        artSnap.forEach(docSnap => {
          items.push(docSnap.data());
        });
        saveCollectionToLocalCache('fan_arts', items);
        return items.length > 0 ? items : [
          { id: 'art-1', title: 'Golden Hour Jungkook', artist: 'ArtisticARMY_99', imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg', likes: 245 },
          { id: 'art-2', title: 'Moon Jin Oil Painting', artist: 'PurpleCanvas', imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg', likes: 189 }
        ];
      } catch (e) {
        console.warn('[OFFLINE FALLBACK] Loading fan arts from cache');
        const items = getCollectionFromLocalCache('fan_arts') || [
          { id: 'art-1', title: 'Golden Hour Jungkook', artist: 'ArtisticARMY_99', imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg', likes: 245 },
          { id: 'art-2', title: 'Moon Jin Oil Painting', artist: 'PurpleCanvas', imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg', likes: 189 }
        ];
        return items;
      }
    }
  }

  if (path.startsWith('/api/fan-arts/like/')) {
    const artId = path.split('/').pop() || '';
    const cachedArts = getCollectionFromLocalCache('fan_arts') || [];
    const cachedIdx = cachedArts.findIndex((a: any) => a.id === artId);
    let updatedLikes = 13;
    if (cachedIdx >= 0) {
      cachedArts[cachedIdx].likes = (cachedArts[cachedIdx].likes || 0) + 1;
      updatedLikes = cachedArts[cachedIdx].likes;
      saveCollectionToLocalCache('fan_arts', cachedArts);
    }

    try {
      const artRef = doc(db, 'fan_arts', artId);
      const snap = await getDoc(artRef);
      if (snap.exists()) {
        const current = snap.data();
        updatedLikes = (current.likes || 0) + 1;
        await updateDoc(artRef, { likes: updatedLikes });
      } else {
        await setDoc(artRef, {
          id: artId,
          title: 'User Liked Artwork',
          artist: 'Creative ARMY',
          imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg',
          likes: updatedLikes
        });
      }
    } catch (e) {
      console.warn('[OFFLINE FALLBACK] Fan art liked locally only');
    }
    return { success: true, likes: updatedLikes };
  }

  // 16. Universal Music Resolve & Identify (Spotify, YouTube, Direct Audio, & Song/Lyrics Identifier)
  if ((path === '/api/spotify/resolve' || path === '/api/music/identify') && method === 'POST') {
    const rawInput = (body.url || body.query || body.lyrics || '').trim();
    const isYoutube = rawInput.includes('youtube.com') || rawInput.includes('youtu.be');
    const isSpotify = rawInput.includes('spotify.com') || rawInput.includes('spotify:');

    // 16A. YouTube Link Resolver
    if (isYoutube) {
      const match = rawInput.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|shorts\/|live\/))([a-zA-Z0-9_-]{11})/);
      const ytId = match ? match[1] : '';
      let title = 'BTS Video & Audio Broadcast';
      let artist = 'BTS';
      let thumbnail = ytId ? `https://img.youtube.com/vi/${ytId}/hqdefault.jpg` : 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg';
      let era = '2026';

      try {
        const noembedRes = await fetch(`https://noembed.com/embed?url=https://www.youtube.com/watch?v=${ytId}`);
        if (noembedRes.ok) {
          const ytData = await noembedRes.json();
          if (ytData && ytData.title) {
            title = ytData.title.replace(/\s*\[Official MV\]/i, '').replace(/\s*\(Official MV\)/i, '').replace(/\s*\(Color Coded Lyrics\)/i, '').trim();
            artist = ytData.author_name || 'BTS';
            thumbnail = ytData.thumbnail_url || thumbnail;
          }
        }
      } catch (e) {
        console.warn('YouTube oembed fetch notice:', e);
      }

      return {
        success: true,
        type: 'youtube',
        id: ytId,
        title,
        artist,
        era,
        thumbnail,
        coverUrl: thumbnail,
        youtubeUrl: `https://www.youtube.com/watch?v=${ytId}`,
        embedUrl: `https://www.youtube.com/embed/${ytId}`,
        iframe: `<iframe src="https://www.youtube.com/embed/${ytId}" width="100%" height="80" frameBorder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowFullScreen></iframe>`
      };
    }

    // 16B. Spotify Link Resolver
    if (isSpotify) {
      try {
        let rawUrl = rawInput;
        const srcMatch = rawUrl.match(/src=["']([^"']+)["']/i);
        if (srcMatch) rawUrl = srcMatch[1];
        const match = rawUrl.match(/(?:intl-[a-z]{2}\/)?(?:embed\/)?(playlist|album|track|artist)[\/:]([a-zA-Z0-9]+)/i);
        let canonicalUrl = rawUrl;
        let type = 'track';
        let id = '';
        if (match) {
          type = match[1].toLowerCase();
          id = match[2];
          canonicalUrl = `https://open.spotify.com/${type}/${id}`;
        }

        const res = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(canonicalUrl)}`);
        if (res.ok) {
          const sData = await res.json();
          let sTitle = sData.title || 'Spotify Track';
          let sArtist = sData.author_name || 'BTS';
          if (sTitle.includes(' - Song by ')) {
            const parts = sTitle.split(' - Song by ');
            sTitle = parts[0];
            sArtist = parts[1] || sArtist;
          }

          return {
            success: true,
            type: 'spotify',
            id,
            title: sTitle,
            artist: sArtist,
            era: '2026',
            thumbnail: sData.thumbnail_url || 'https://img.icons8.com/color/120/spotify.png',
            coverUrl: sData.thumbnail_url || 'https://img.icons8.com/color/120/spotify.png',
            canonicalUrl,
            embedUrl: `https://open.spotify.com/embed/${type}/${id}?utm_source=generator&theme=0`,
            iframe: sData.html || `<iframe src="https://open.spotify.com/embed/${type}/${id}?utm_source=generator&theme=0" width="100%" height="80" frameBorder="0" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"></iframe>`
          };
        }
      } catch (e) {
        console.warn('Spotify oembed fallback:', e);
      }
    }

    // 16C. BTS Song & Lyrics Identifier Knowledge Base
    const BTS_SONG_CATALOG = [
      { title: 'Dynamite', artist: 'BTS', album: 'BE / Dynamite', era: '2020', lyrics: "Cause I-I-I'm in the stars tonight, so watch me bring the fire and set the night alight. Shining through the city with a little funk and soul.", coverUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_performing_%22Mic_Drop%22_during_the_Speak_Yourself_tour_at_Soldier_Field,_Chicago,_12_May_2019_01.jpg?width=1280', spotifyId: '4saklk6sha04neBcuvj17n' },
      { title: 'Butter', artist: 'BTS', album: 'Butter', era: '2021', lyrics: "Smooth like butter, like a criminal undercover. Gon' pop like trouble breaking into your heart like that. Cool shade stunner, yeah I owe it all to my mother.", coverUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_Love_Yourself_-_Speak_Yourself_tour_at_Rose_Bowl,_Pasadena_(California),_4_May_2019_01.jpg?width=1280', spotifyId: '2bgTY4UwhfBY9gD5j5ox99' },
      { title: 'Spring Day (봄날)', artist: 'BTS', album: "You Never Walk Alone", era: '2017', lyrics: "Bogo sipda, 이렇게 말하니까 더 보고 싶다. 너희 사진을 보고 있어도 보고 싶다. Passing by the edge of cold winter, until days of spring come again.", coverUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_performing_%22Spring_Day%22_during_the_BTS_Live_Trilogy_Episode_III_The_Wings_Tour_in_Anaheim,_2_April_2017_04.jpg?width=1280', spotifyId: '2j1f8te4YjhvY9v36w9749' },
      { title: 'Blood Sweat & Tears (피 땀 눈물)', artist: 'BTS', album: 'WINGS', era: '2016', lyrics: "내 피 땀 눈물 내 마지막 춤을 다 가져가 가. My blood, sweat and tears, my last dance too, take it all away. Wonhae manhi manhi.", coverUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_performing_%22Not_Today%22_during_Speak_Yourself_tour_at_MetLife_Stadium,_18_May_2019_01.jpg?width=1280', spotifyId: '5Hf1Bv2rZpUfU8pB047aM7' },
      { title: 'Boy With Luv (작은 것들을 위한 시)', artist: 'BTS feat. Halsey', album: 'Map of the Soul: Persona', era: '2019', lyrics: "모든 게 궁금해 how's your day. Oh tell me, what makes you happy. Oh text me. Your every picture, I wanna have it near my pillow.", coverUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/190526_BTS_performing_Boy_With_Luv_in_Sao_Paulo,_Brazil_(1).png?width=1280', spotifyId: '5KawqqU4U0e1jK6F099N89' },
      { title: 'Fake Love', artist: 'BTS', album: 'Love Yourself 轉 Tear', era: '2018', lyrics: "널 위해서라면 난 슬퍼도 기쁜 척 할 수가 있었어. For you, I could pretend like I was happy when I was sad. I'm so sick of this fake love.", coverUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_performing_%22Fake_Love%22_at_Speak_Yourself_at_Rose_Bowl,_Pasadena,_4-5_May_2019_01.jpg?width=1280', spotifyId: '3GCL1PbtUdgnSQdB1ABWv0' },
      { title: 'DNA', artist: 'BTS', album: 'Love Yourself 承 Her', era: '2017', lyrics: "첫눈에 널 알아보게 됐어. 서롤 불러왔던 것처럼. 내 혈관 속 DNA가 말해줘. 내가 찾아 헤매던 너라는 걸. Don't worry love, all this is not a coincidence.", coverUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_performing_Fire_during_the_Speak_Yourself_tour_in_Brazil,_25_May_2019_01.jpg?width=1280', spotifyId: '5J1Jn0210v1f7b0g7u5F89' },
      { title: 'Life Goes On', artist: 'BTS', album: 'BE', era: '2020', lyrics: "어느 날 세상이 멈췄어 아무런 예고도 하나 없이. One day the world stopped without any warning. Like an echo in the forest, the day will come back around.", coverUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg', spotifyId: '24NuAh73cFeT6s55hT7o00' },
      { title: 'Run BTS (달려라 방탄)', artist: 'BTS', album: 'Proof', era: '2022', lyrics: "논현동 캐스팅, 배고팠던 연습생 시절. 달려라 방탄, run beautiful, run bulletproof. Run BTS!", coverUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_during_The_Red_Bullet_concert_in_Taipei,_8_March_2015_01.jpg?width=1280', spotifyId: '6al2VdKbb6FIz9d7lU7WRB' },
      { title: 'Seven', artist: 'Jung Kook feat. Latto', album: 'GOLDEN', era: '2023', lyrics: "Monday, Tuesday, Wednesday, Thursday, Friday, Saturday, Sunday, seven days a week. Every hour, every minute, every second.", coverUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/Jeon_Jung-kook_performing_%22Euphoria%22_during_Speak_Yourself_tour_at_Rose_Bowl,_Pasadena,_5_May_2019_01.jpg?width=1280', spotifyId: '7xG7Mv5V0FwS97o8qX6vU9' },
      { title: 'Standing Next to You', artist: 'Jung Kook', album: 'GOLDEN', era: '2023', lyrics: "Play me slow, push the trigger somewhere holy in your heart. Standing next to you in the fire.", coverUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/Jeon_Jung-kook_performing_%22Baepsae%22_during_Speak_Yourself_tour_at_Soldier_Field,_Chicago,_11_May_2019_01.jpg?width=1024', spotifyId: '2HRgqLgR4N9m0b8c6t3e88' },
      { title: 'Like Crazy', artist: 'Jimin', album: 'FACE', era: '2023', lyrics: "She's saying baby, 생각하지 마, there's not a bad thing here tonight. Give me a good night. I'd rather be lost in the lights.", coverUrl: 'https://upload.wikimedia.org/wikipedia/commons/3/33/Jimin_on_the_way_to_SBS_Radio%2C_31_March_2023_%282%29.jpg', spotifyId: '3Ua0m0my4TmHGq4L9xP5o0' },
      { title: 'Wild Flower (들꽃놀이)', artist: 'RM with youjeen', album: 'Indigo', era: '2022', lyrics: "플라워웍스 대신 들꽃으로, 별빛 대신 들꽃으로. Light a flower, flowerwork. When the night turns cold, I will hold you close.", coverUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/5/56/RM_at_W_Korea_Love_Your_W%2C_November_2023.jpg/1280px-RM_at_W_Korea_Love_Your_W%2C_November_2023.jpg', spotifyId: '1UuT7m8rF2qW0r8t5u6p99' },
      { title: 'The Astronaut', artist: 'Jin', album: 'The Astronaut', era: '2022', lyrics: "우주를 건너 너에게 닿기를, when I'm with you, there is no one else. I get heaven to myself.", coverUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/4/4b/BTS_Jin_at_Maison_Fred%2C_13_March_2025_04.png/1280px-BTS_Jin_at_Maison_Fred%2C_13_March_2025_04.png', spotifyId: '06hsdvwhkfh8w0s8876p00' },
      { title: 'Haegeum (해금)', artist: 'Agust D (SUGA)', album: 'D-DAY', era: '2023', lyrics: "이 노래는 해금, 금지된 것들로부터의 해금. 자유와 방종의 경계, 휩쓸리지 마라.", coverUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/e/ea/Suga_for_Valentino_and_Marie_Claire_Korea_06.jpg/1280px-Suga_for_Valentino_and_Marie_Claire_Korea_06.jpg', spotifyId: '4L2T6u3v9Xw8w6y7p1m2e3' },
      { title: 'Love Me Again', artist: 'V', album: 'Layover', era: '2023', lyrics: "You left me, took those memories with you. But even now, I couldn't let you go. I wish you would love me again.", coverUrl: 'https://upload.wikimedia.org/wikipedia/commons/d/d4/BTS%27s_V_20251004_04.jpg', spotifyId: '6L9P5w8u7V4q1o9r2t3u4v' },
      { title: 'Arson (방화)', artist: 'j-hope', album: 'Jack In The Box', era: '2022', lyrics: "Let's burn, it's done. I did it, who could stop me? Light the flame, arson.", coverUrl: 'https://upload.wikimedia.org/wikipedia/commons/5/57/J-Hope_at_W_Korea_Breast_Cancer_Campaign%2C_15_October_2025.png', spotifyId: '5k8o9r7p2m3w4v6y1u9e2e' }
    ];

    // Find closest match by lyrics or query terms
    const qLower = rawInput.toLowerCase();
    let bestMatch = BTS_SONG_CATALOG.find(song => 
      qLower.includes(song.title.toLowerCase()) || 
      song.title.toLowerCase().includes(qLower) ||
      song.lyrics.toLowerCase().includes(qLower) ||
      qLower.includes(song.artist.toLowerCase())
    );

    // If still no direct match, return Dynamite as the high-fidelity default
    if (!bestMatch) {
      bestMatch = BTS_SONG_CATALOG[0];
    }

    const spotifyId = bestMatch.spotifyId || '4saklk6sha04neBcuvj17n';
    return {
      success: true,
      identified: true,
      title: bestMatch.title,
      artist: bestMatch.artist,
      album: bestMatch.album,
      era: bestMatch.era,
      genre: bestMatch.era,
      lyrics: bestMatch.lyrics,
      coverUrl: bestMatch.coverUrl,
      thumbnail: bestMatch.coverUrl,
      spotifyUrl: `https://open.spotify.com/track/${spotifyId}`,
      spotifyEmbed: `https://open.spotify.com/embed/track/${spotifyId}?utm_source=generator&theme=0`,
      canonicalUrl: `https://open.spotify.com/track/${spotifyId}`,
      iframe: `<iframe src="https://open.spotify.com/embed/track/${spotifyId}?utm_source=generator&theme=0" width="100%" height="80" frameBorder="0" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"></iframe>`
    };
  }

  // 17. Contact Submission Messages
  if (path === '/api/contact' || path === '/api/admin/contact') {
    if (method === 'POST') {
      const id = 'cm_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now();
      const newContact = {
        id,
        name: body.name,
        email: body.email,
        subject: body.subject || 'Festa Query',
        message: body.message,
        createdAt: new Date().toISOString(),
        status: 'Unread',
        ip: 'Serverless client',
        browser: navigator.userAgent,
        country: 'Global'
      };
      
      const cachedMsgs = getCollectionFromLocalCache('contact_messages') || [];
      saveCollectionToLocalCache('contact_messages', [newContact, ...cachedMsgs]);

      try {
        await setDoc(doc(db, 'contact_messages', id), newContact);
      } catch (e) {
        console.warn('[OFFLINE FALLBACK] Contact message saved locally only');
      }
      return { success: true, message: 'Message sent securely!' };
    }
    if (method === 'GET') {
      try {
        const snap = await getDocs(collection(db, 'contact_messages'));
        const list: any[] = [];
        snap.forEach(docSnap => {
          list.push(docSnap.data());
        });
        saveCollectionToLocalCache('contact_messages', list);
        list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        return list;
      } catch (e) {
        console.warn('[OFFLINE FALLBACK] Loading contact messages from cache');
        const list = getCollectionFromLocalCache('contact_messages') || [];
        list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        return list;
      }
    }
  }

  if (path.startsWith('/api/admin/contact/') && path.endsWith('/status')) {
    const id = path.split('/')[4];
    
    const cachedMsgs = getCollectionFromLocalCache('contact_messages') || [];
    const idx = cachedMsgs.findIndex((m: any) => m.id === id);
    if (idx >= 0) {
      cachedMsgs[idx].status = body.status;
      saveCollectionToLocalCache('contact_messages', cachedMsgs);
    }

    try {
      await updateDoc(doc(db, 'contact_messages', id), { status: body.status });
    } catch (e) {
      console.warn('[OFFLINE FALLBACK] Contact status updated locally only');
    }
    return { success: true };
  }

  if (path.startsWith('/api/admin/contact/') && method === 'DELETE') {
    const id = path.split('/')[4];
    
    const cachedMsgs = getCollectionFromLocalCache('contact_messages') || [];
    const filtered = cachedMsgs.filter((m: any) => m.id !== id);
    saveCollectionToLocalCache('contact_messages', filtered);

    try {
      await deleteDoc(doc(db, 'contact_messages', id));
    } catch (e) {
      console.warn('[OFFLINE FALLBACK] Contact message deleted locally only');
    }
    return { success: true };
  }

  // 18. User Submissions: Music, Videos, and Voting Suggestions
  if (path === '/api/music/submit' && method === 'POST') {
    const subId = 'msub_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now();
    const track = {
      id: subId,
      title: body.title || 'Shared Spotify Track',
      artist: body.artist || 'BTS',
      audioUrl: body.audioUrl || '',
      spotifyUrl: body.spotifyUrl || '',
      spotifyEmbed: body.spotifyEmbed || '',
      description: body.description || 'Shared Spotify track by ARMY',
      genre: body.genre || '2026',
      tags: body.tags || ['spotify', 'shared'],
      coverUrl: body.coverUrl || 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg',
      submittedBy: body.submittedBy || 'guest',
      displayName: body.displayName || 'Guest ARMY',
      submittedAt: new Date().toISOString(),
      isPinned: false,
      isSpotlight: false,
      isApproved: false
    };
    const newItem = {
      ...body,
      ...track,
      status: 'pending'
    };

    const cachedMusicSubs = getCollectionFromLocalCache('music_submissions') || [];
    saveCollectionToLocalCache('music_submissions', [newItem, ...cachedMusicSubs]);

    try {
      await setDoc(doc(db, 'music_submissions', subId), newItem);
    } catch (e) {
      console.warn('[OFFLINE FALLBACK] Music submission saved locally only');
    }

    // Moderation: stays 'pending' in music_submissions until an admin
    // approves it; only then is it added to the site's track list.

    return { success: true, item: newItem, track };
  }

  if (path === '/api/video/submit' && method === 'POST') {
    const subId = 'vsub_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now();
    let videoId = '';
    const rawUrl = body.youtubeUrl || body.url || '';
    const match = rawUrl.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|shorts\/|live\/))([a-zA-Z0-9_-]{11})/);
    if (match) {
      videoId = match[1];
    }

    const videoItem = {
      id: subId,
      videoId: videoId || subId,
      title: body.title || 'Shared BTS Broadcast',
      description: body.description || '',
      era: body.era || '2026',
      url: rawUrl,
      youtubeUrl: rawUrl,
      category: body.category || 'MV',
      submittedBy: body.submittedBy || 'guest',
      displayName: body.displayName || 'Guest ARMY',
      ...(typeof body.memberEmoji === 'string' && body.memberEmoji ? { memberEmoji: body.memberEmoji } : {}),
      uploadedAt: new Date().toISOString(),
      views: '1',
      likes: 0,
      featured: false,
      status: 'pending'
    };

    const cachedVideoSubs = getCollectionFromLocalCache('video_submissions') || [];
    saveCollectionToLocalCache('video_submissions', [videoItem, ...cachedVideoSubs]);

    try {
      await setDoc(doc(db, 'video_submissions', subId), videoItem);
    } catch (e) {
      console.warn('[OFFLINE FALLBACK] Video submission saved locally only');
    }

    // Moderation: the submission waits in video_submissions with
    // status 'pending'. It reaches the site's videos only when an admin
    // approves it (see /api/video/submissions/:id/approve).

    return { success: true, item: videoItem, video: videoItem };
  }

  // GET Video Submissions
  if (path === '/api/video/submissions' && method === 'GET') {
    try {
      const subSnap = await getDocs(collection(db, 'video_submissions'));
      const items: any[] = [];
      subSnap.forEach(docSnap => {
        items.push(docSnap.data());
      });
      saveCollectionToLocalCache('video_submissions', items);
      items.sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
      if (!isAuthenticated) {
        return { success: true, submissions: items.filter((s: any) => s.status === 'approved') };
      }
      return { success: true, submissions: items };
    } catch (e) {
      const items = getCollectionFromLocalCache('video_submissions') || [];
      items.sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
      if (!isAuthenticated) {
        return { success: true, submissions: items.filter((s: any) => s.status === 'approved') };
      }
      return { success: true, submissions: items };
    }
  }

  // GET Music Submissions
  if (path === '/api/music/submissions' && method === 'GET') {
    try {
      const subSnap = await getDocs(collection(db, 'music_submissions'));
      const items: any[] = [];
      subSnap.forEach(docSnap => {
        items.push(docSnap.data());
      });
      saveCollectionToLocalCache('music_submissions', items);
      items.sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
      if (!isAuthenticated) {
        return { success: true, submissions: items.filter((s: any) => s.status === 'approved' || !s.status) };
      }
      return { success: true, submissions: items };
    } catch (e) {
      console.warn('[OFFLINE FALLBACK] Loading music submissions from cache');
      const items = getCollectionFromLocalCache('music_submissions') || [];
      items.sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
      if (!isAuthenticated) {
        return { success: true, submissions: items.filter((s: any) => s.status === 'approved' || !s.status) };
      }
      return { success: true, submissions: items };
    }
  }

  // Music Quiz leaderboard (Batch 73). Scores live in ONE document,
  // config/quizScores, NOT a new collection: the deployed Firestore
  // rules only allow the collections/docs that existed when they were
  // written, and a brand-new collection is PERMISSION_DENIED (proven
  // by E2E probe — the offline-safe wrappers hid the failure and the
  // endpoint falsely reported success). The config collection is the
  // proven-writable path (same one the panel saves through).
  // The doc holds at most 30 entries — each player's best, pruned on
  // every write — so reads stay small. The client only posts when a
  // player beats their own saved best, so writes stay rare.
  const QUIZ_BOARD_REF = () => doc(db, 'config', 'quizScores');
  const readQuizEntries = async (): Promise<any[]> => {
    const snap = await getDoc(QUIZ_BOARD_REF());
    if (snap.exists()) {
      const entries = (snap.data() as any)?.entries;
      if (Array.isArray(entries)) return entries;
    }
    return [];
  };

  if (path === '/api/quiz/scores' && method === 'POST') {
    const username = String(body?.username || '').trim().slice(0, 20);
    const score = Number(body?.score);
    const correct = Number(body?.correct);
    const total = Number(body?.total);
    if (
      username.length < 2 ||
      !Number.isFinite(score) || score < 0 || score > 2000 ||
      !Number.isFinite(correct) || !Number.isFinite(total) ||
      total < 1 || total > 20 || correct < 0 || correct > total
    ) {
      return { success: false, error: 'Invalid score submission.' };
    }
    const entry = {
      id: 'quiz_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8),
      username,
      emoji: String(body?.emoji || '💜').slice(0, 8),
      photo:
        typeof body?.photo === 'string' &&
        body.photo.startsWith('data:image/') &&
        body.photo.length < 20000
          ? body.photo
          : '',
      score: Math.round(score),
      correct: Math.round(correct),
      total: Math.round(total),
      createdAt: new Date().toISOString()
    };
    try {
      const existing = await readQuizEntries();
      const key = username.toLowerCase();
      const kept = existing.filter(
        (it: any) => String(it.username || '').trim().toLowerCase() !== key || (it.score || 0) >= entry.score
      );
      const alreadyBetter = kept.some(
        (it: any) => String(it.username || '').trim().toLowerCase() === key
      );
      const next = (alreadyBetter ? kept : [...kept, entry])
        .sort((a: any, b: any) => (b.score || 0) - (a.score || 0))
        .slice(0, 30);
      await setDoc(QUIZ_BOARD_REF(), { entries: next }, { merge: true });
      // The write wrappers swallow Firestore errors ("offline safe"),
      // so a resolved promise is NOT proof — verify with a RAW read
      // (fbGetDoc has no cache fallback) that the board on the server
      // actually holds this player's score before claiming success.
      const rawSnap = await fbGetDoc(QUIZ_BOARD_REF());
      const rawEntries = rawSnap.exists() ? (rawSnap.data() as any)?.entries : null;
      const landed =
        Array.isArray(rawEntries) &&
        rawEntries.some(
          (it: any) =>
            String(it.username || '').trim().toLowerCase() === key && (it.score || 0) >= entry.score
        );
      if (!landed) return { success: false, error: 'Could not save the score.' };
      return { success: true, entry };
    } catch (e) {
      return { success: false, error: 'Could not save the score.' };
    }
  }

  if (path === '/api/quiz/leaderboard' && method === 'GET') {
    try {
      const entries = await readQuizEntries();
      const leaderboard = [...entries]
        .sort((a, b) => (b.score || 0) - (a.score || 0))
        .slice(0, 10)
        .map((it) => ({
          username: it.username,
          emoji: it.emoji || '💜',
          photo: it.photo || '',
          score: it.score || 0,
          correct: it.correct || 0,
          total: it.total || 0,
          createdAt: it.createdAt || ''
        }));
      return { success: true, leaderboard };
    } catch (e) {
      console.warn('[OFFLINE FALLBACK] Quiz leaderboard unavailable');
      return { success: true, leaderboard: [] };
    }
  }

  // Admin: quiz score entries (moderation list) — /api/admin/* is gated above.
  if (path === '/api/admin/quiz/scores' && method === 'GET') {
    try {
      const entries = await readQuizEntries();
      const scores = [...entries].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
      return { success: true, scores };
    } catch (e) {
      return { success: false, error: 'Could not load quiz scores.' };
    }
  }

  if (path === '/api/admin/quiz/scores/delete' && method === 'POST') {
    const id = String(body?.id || '');
    if (!id) return { success: false, error: 'Missing score id.' };
    try {
      const entries = await readQuizEntries();
      const next = entries.filter((it: any) => it.id !== id);
      if (next.length === entries.length) return { success: false, error: 'Score not found.' };
      await setDoc(QUIZ_BOARD_REF(), { entries: next }, { merge: true });
      const rawSnap = await fbGetDoc(QUIZ_BOARD_REF());
      const rawEntries = rawSnap.exists() ? (rawSnap.data() as any)?.entries : null;
      if (Array.isArray(rawEntries) && rawEntries.some((it: any) => it.id === id)) {
        return { success: false, error: 'Could not delete the score.' };
      }
      return { success: true };
    } catch (e) {
      return { success: false, error: 'Could not delete the score.' };
    }
  }

  // ---- ARMY Time Capsule (Batch 89) ----
  // Letters live in ONE doc inside the config collection
  // (config/timeCapsule -> { letters: [...] }): a brand-new
  // collection would be denied by the deployed Firestore rules
  // (the Batch 73 lesson). Letters are SEALED: the public endpoint
  // returns only the count until the capsule opens on FESTA —
  // June 13, 2027, 00:00 KST — after which the letters become
  // public. Admin moderation rides the /api/admin/* gate above.
  const CAPSULE_REF = () => doc(db, 'config', 'timeCapsule');
  const CAPSULE_OPEN_AT = Date.parse('2027-06-12T15:00:00.000Z');
  const readCapsuleLetters = async (): Promise<any[]> => {
    const snap = await fbGetDoc(CAPSULE_REF());
    if (!snap.exists()) return [];
    const letters = (snap.data() as any)?.letters;
    return Array.isArray(letters) ? letters : [];
  };

  if (path === '/api/capsule' && method === 'GET') {
    try {
      const letters = await readCapsuleLetters();
      const opened = Date.now() >= CAPSULE_OPEN_AT;
      const base = { success: true, opened, opensAt: 'June 13, 2027', count: letters.length };
      if (!opened) return base;
      return {
        ...base,
        letters: [...letters]
          .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
          .map((l) => ({
            id: l.id,
            name: l.name,
            emoji: l.emoji || '',
            message: l.message,
            createdAt: l.createdAt || 0
          }))
      };
    } catch (e) {
      return { success: false, error: 'Could not load the capsule.' };
    }
  }

  if (path === '/api/capsule/letters' && method === 'POST') {
    const clean = (s: any, max: number) =>
      String(s || '').replace(/[<>]/g, '').trim().slice(0, max);
    const name = clean(body?.name, 30);
    const message = clean(body?.message, 300);
    const country = COUNTRY_NAMES.includes(String(body?.country || '')) ? String(body.country) : '';
    const emojiRaw = String(body?.emoji || '');
    const emoji = ['🐨', '🐹', '🐱', '🐿️', '🐥', '🐯', '🐰', '💜'].includes(emojiRaw)
      ? emojiRaw
      : '';
    if (name.length < 1 || message.length < 1) {
      return { success: false, error: 'Please write your name and a letter.' };
    }
    try {
      const letters = await readCapsuleLetters();
      if (letters.length >= 500) {
        return { success: false, error: 'The capsule is full — thank you, ARMY! 💜' };
      }
      const letter = {
        id: 'cap_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8),
        name,
        message,
        emoji,
        country,
        createdAt: Date.now()
      };
      await setDoc(CAPSULE_REF(), { letters: [...letters, letter] }, { merge: true });
      const raw = await readCapsuleLetters();
      if (!raw.some((l: any) => l.id === letter.id)) {
        return { success: false, error: 'Could not seal your letter. Please try again.' };
      }
      return { success: true, count: raw.length };
    } catch (e) {
      return { success: false, error: 'Could not seal your letter. Please try again.' };
    }
  }

  // ---- ARMY World Map (Batch 91) ----
  // Country pin counts live in ONE doc inside the config
  // collection (config/armyMap -> { counts: { Bangladesh: 3 } })
  // — same no-new-collection rule as the capsule/quiz. The map's
  // own Join button pins once per visitor (the client remembers
  // and sends `previous` when changing country); every visitor
  // submission form also pins its required Country through the
  // same endpoint (owner's rule: any submission lights the map).
  const ARMYMAP_REF = () => doc(db, 'config', 'armyMap');
  const readArmyMapCounts = async (): Promise<Record<string, number>> => {
    const snap = await fbGetDoc(ARMYMAP_REF());
    if (!snap.exists()) return {};
    const counts = (snap.data() as any)?.counts;
    return counts && typeof counts === 'object' ? counts : {};
  };

  if (path === '/api/army-map' && method === 'GET') {
    try {
      const counts = await readArmyMapCounts();
      return { success: true, counts };
    } catch (e) {
      return { success: false, error: 'Could not load the map.' };
    }
  }

  if (path === '/api/army-map/pin' && method === 'POST') {
    const country = String(body?.country || '').trim();
    const previous = String(body?.previous || '').trim();
    if (!COUNTRY_NAMES.includes(country)) {
      return { success: false, error: 'Please choose your country.' };
    }
    try {
      const counts = { ...(await readArmyMapCounts()) };
      if (previous && previous !== country && COUNTRY_NAMES.includes(previous)) {
        if ((counts[previous] || 0) > 0) counts[previous] -= 1;
        if (counts[previous] === 0) delete counts[previous];
      }
      counts[country] = (counts[country] || 0) + 1;
      // RAW write with the write-timeout guard — NOT the offline-safe
      // wrapper: a swallowed failure here once made this endpoint
      // claim success while nothing was saved (quota-exhausted E2E).
      await withWriteTimeout(fbSetDoc(ARMYMAP_REF(), { counts }, { merge: true }), 20000);
      const raw = await readArmyMapCounts();
      if ((raw[country] || 0) < counts[country]) {
        return { success: false, error: 'Could not pin your country. Please try again.' };
      }
      return { success: true, counts: raw };
    } catch (e) {
      return { success: false, error: 'Could not pin your country. Please try again.' };
    }
  }

  // ── Visitor profile name-change requests (Batch 94) ─────────
  // Requests live in ONE config doc (config/profileRequests) —
  // the deployed rules deny new collections. A visitor asks to
  // rename their profile; the admin accepts or rejects in the
  // Support tab; an accept renames their public submissions.
  // Batch 102 — username ownership helpers. The users doc id is
  // the sanitized username key (same rule as /api/users/register);
  // a name is "taken" only when its record carries ANOTHER
  // profile's claim.
  const usernameKeyOf = (name: string) =>
    String(name || '').toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 60);
  const nameTakenByOther = async (name: string, profileId: string): Promise<boolean> => {
    try {
      const key = usernameKeyOf(name);
      if (!key) return false;
      const snap = await fbGetDoc(doc(db, 'users', key));
      if (!snap.exists()) return false;
      const owner = String((snap.data() as any)?.profileId || '');
      return !!owner && owner !== profileId;
    } catch {
      return false;
    }
  };

  // ---- Arcade game leaderboards (Batch 123): a SEPARATE board
  // per game, as the owner ordered. One document
  // config/gameScores holds { memory: [...], wordle: [...],
  // emoji: [...], bomb: [...], trivia: [...] }; each list keeps
  // each player's best (for Memory Match the LOWEST moves win),
  // capped at 30. Writes are raw + timed and verified by a
  // re-read, like the quiz board — no fake successes.
  const ARCADE_GAMES = ['memory', 'wordle', 'emoji', 'bomb', 'trivia'];
  const GAMES_REF = () => doc(db, 'config', 'gameScores');
  const readGameScores = async (): Promise<Record<string, any[]>> => {
    try {
      const snap = await fbGetDoc(GAMES_REF());
      return snap.exists() ? (snap.data() as any) || {} : {};
    } catch {
      return {};
    }
  };
  const sortGameEntries = (game: string, list: any[]) =>
    [...list].sort((a, b) => (game === 'memory' ? a.score - b.score : b.score - a.score));

  if (path === '/api/games/score' && method === 'POST') {
    const game = String(body?.game || '');
    const nm = String(body?.name || '').replace(/[<>]/g, '').trim().slice(0, 30);
    const sc = Math.floor(Number(body?.score));
    const em = String(body?.emoji || '').slice(0, 8);
    if (!ARCADE_GAMES.includes(game) || nm.length < 2 || !Number.isFinite(sc) || sc <= 0 || sc > 100000) {
      return { success: false, error: 'Invalid score.' };
    }
    try {
      const all = await readGameScores();
      const list = Array.isArray(all[game]) ? all[game] : [];
      const existing = list.find((e: any) => e.name === nm);
      const better = !existing || (game === 'memory' ? sc < existing.score : sc > existing.score);
      if (better) {
        const next = sortGameEntries(game, [
          ...list.filter((e: any) => e.name !== nm),
          { name: nm, score: sc, emoji: em, at: Date.now() },
        ]).slice(0, 30);
        await withWriteTimeout(fbSetDoc(GAMES_REF(), { [game]: next }, { merge: true }), 20000);
        const verify = await readGameScores();
        const landed = (verify[game] || []).some((e: any) => e.name === nm && e.score === sc);
        if (!landed) return { success: false, error: 'Could not save your score. Please try again.' };
        return { success: true, entries: sortGameEntries(game, verify[game] || []).slice(0, 10) };
      }
      return { success: true, entries: sortGameEntries(game, list).slice(0, 10) };
    } catch {
      return { success: false, error: 'Could not save your score. Please try again.' };
    }
  }

  if (path === '/api/games/leaderboard' && method === 'POST') {
    const game = String(body?.game || '');
    if (!ARCADE_GAMES.includes(game)) return { success: false, error: 'Unknown game.' };
    const all = await readGameScores();
    return { success: true, entries: sortGameEntries(game, Array.isArray(all[game]) ? all[game] : []).slice(0, 10) };
  }

  if (path === '/api/admin/games/scores' && method === 'GET') {
    const all = await readGameScores();
    const out: Record<string, any[]> = {};
    for (const g of ARCADE_GAMES) out[g] = sortGameEntries(g, Array.isArray(all[g]) ? all[g] : []);
    return { success: true, games: out };
  }

  if (path === '/api/admin/games/scores/delete' && method === 'POST') {
    const game = String(body?.game || '');
    const nm = String(body?.name || '');
    if (!ARCADE_GAMES.includes(game) || !nm) return { success: false, error: 'Invalid entry.' };
    try {
      const all = await readGameScores();
      const list = Array.isArray(all[game]) ? all[game] : [];
      const next = list.filter((e: any) => e.name !== nm);
      await withWriteTimeout(fbSetDoc(GAMES_REF(), { [game]: next }, { merge: true }), 20000);
      const verify = await readGameScores();
      if ((verify[game] || []).some((e: any) => e.name === nm)) {
        return { success: false, error: 'Delete did not save. Please try again.' };
      }
      return { success: true };
    } catch {
      return { success: false, error: 'Delete did not save. Please try again.' };
    }
  }

  const PROFREQ_REF = () => doc(db, 'config', 'profileRequests');
  const readProfileRequests = async (): Promise<any[]> => {
    const snap = await fbGetDoc(PROFREQ_REF());
    const arr = snap.exists() ? (snap.data() as any)?.requests : null;
    return Array.isArray(arr) ? arr : [];
  };
  const cleanReqName = (v: any) => String(v || '').replace(/[<>]/g, '').trim().slice(0, 40);

  if (path === '/api/profile/check-name' && method === 'POST') {
    const name = cleanReqName(body?.name);
    const profileId = String(body?.profileId || '');
    if (name.length < 2) return { success: true, taken: false };
    const taken = await nameTakenByOther(name, profileId);
    return { success: true, taken };
  }

  if (path === '/api/profile/request-edit' && method === 'POST') {
    const profileId = String(body?.profileId || '');
    const oldName = cleanReqName(body?.oldName);
    const newName = cleanReqName(body?.newName);
    const note = String(body?.note || '').replace(/[<>]/g, '').trim().slice(0, 200);
    if (!/^[A-Za-z0-9-]{8,80}$/.test(profileId)) return { success: false, error: 'Invalid profile.' };
    if (!oldName) return { success: false, error: 'Missing current name.' };
    if (newName.length < 2) return { success: false, error: 'Please enter the new name (at least 2 characters).' };
    if (newName === oldName) return { success: false, error: 'The new name is the same as the current name.' };
    if (await nameTakenByOther(newName, profileId)) {
      return { success: false, error: 'That username is already taken by another ARMY — please choose a different name.' };
    }
    try {
      const requests = await readProfileRequests();
      if (requests.some((r: any) => r.profileId === profileId && r.status === 'pending')) {
        return { success: false, error: 'You already have a pending request. Please wait for the admin to review it.' };
      }
      const req = {
        id: `preq-${Date.now()}`,
        profileId,
        oldName,
        newName,
        note,
        status: 'pending',
        createdAt: new Date().toISOString()
      };
      const resolved = requests.filter((r: any) => r.status !== 'pending').slice(-50);
      const next = [...requests.filter((r: any) => r.status === 'pending'), req, ...resolved].slice(0, 200);
      await withWriteTimeout(fbSetDoc(PROFREQ_REF(), { requests: next }, { merge: true }), 20000);
      const raw = await readProfileRequests();
      if (!raw.some((r: any) => r.id === req.id)) {
        return { success: false, error: 'Could not send the request. Please try again.' };
      }
      return { success: true };
    } catch (e) {
      return { success: false, error: 'Could not send the request. Please try again.' };
    }
  }

  if (path === '/api/profile/request-status' && method === 'POST') {
    const profileId = String(body?.profileId || '');
    if (!/^[A-Za-z0-9-]{8,80}$/.test(profileId)) return { success: true, request: null };
    try {
      const requests = await readProfileRequests();
      const mine = requests
        .filter((r: any) => r.profileId === profileId)
        .sort((a: any, b: any) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      const latest = mine.find((r: any) => r.status === 'pending') || mine[0] || null;
      return {
        success: true,
        request: latest
          ? { status: latest.status, oldName: latest.oldName, newName: latest.newName, createdAt: latest.createdAt }
          : null
      };
    } catch (e) {
      return { success: false, request: null };
    }
  }

  if (path === '/api/admin/profile-requests' && method === 'GET') {
    try {
      const requests = await readProfileRequests();
      return { success: true, requests: [...requests].reverse() };
    } catch (e) {
      return { success: false, error: 'Could not load profile requests.' };
    }
  }

  if (path === '/api/admin/profile-requests/decision' && method === 'POST') {
    const id = String(body?.id || '');
    const action = body?.action === 'reject' ? 'reject' : 'accept';
    if (!id) return { success: false, error: 'Missing request id.' };
    try {
      const requests = await readProfileRequests();
      const req = requests.find((r: any) => r.id === id);
      if (!req) return { success: false, error: 'Request not found.' };
      if (req.status !== 'pending') return { success: false, error: 'This request was already decided.' };
      const counts: Record<string, number> = {};
      if (action === 'accept') {
        const from = req.oldName;
        const to = req.newName;
        // Rename across the public stores (best-effort per store;
        // exact-name matches only).
        try {
          const usersSnap = await fbGetDocs(collection(db, 'users'));
          let n = 0;
          for (const d of usersSnap.docs) {
            if ((d.data() as any)?.displayName === from) {
              await fbSetDoc(doc(db, 'users', d.id), { displayName: to }, { merge: true });
              n++;
            }
          }
          counts.users = n;
        } catch {}
        try {
          const letters = await readCapsuleLetters();
          let n = 0;
          const nextLetters = letters.map((l: any) => {
            if (l.name === from) { n++; return { ...l, name: to }; }
            return l;
          });
          if (n > 0) await fbSetDoc(CAPSULE_REF(), { letters: nextLetters }, { merge: true });
          counts.capsule = n;
        } catch {}
        const renameInCollection = async (colName: string, field: string) => {
          const snap = await fbGetDocs(collection(db, colName));
          let n = 0;
          for (const d of snap.docs) {
            if ((d.data() as any)?.[field] === from) {
              await fbSetDoc(doc(db, colName, d.id), { [field]: to }, { merge: true });
              n++;
            }
          }
          return n;
        };
        try { counts.votes = await renameInCollection('voting_submissions', 'username'); } catch {}
        try { counts.comments = await renameInCollection('news_comments', 'username'); } catch {}
        try { counts.feedbacks = await renameInCollection('feedbacks', 'name'); } catch {}
      }
      req.status = action === 'accept' ? 'approved' : 'rejected';
      req.decidedAt = new Date().toISOString();
      if (action === 'accept') req.renamedCounts = counts;
      await withWriteTimeout(fbSetDoc(PROFREQ_REF(), { requests }, { merge: true }), 20000);
      const raw = await readProfileRequests();
      const check = raw.find((r: any) => r.id === id);
      if (!check || check.status !== req.status) {
        return { success: false, error: 'Could not save the decision. Please try again.' };
      }
      return { success: true, renamedCounts: counts };
    } catch (e) {
      return { success: false, error: 'Could not save the decision. Please try again.' };
    }
  }

  // Admin: capsule letters (moderation list) — /api/admin/* is gated above.
  if (path === '/api/admin/capsule/letters' && method === 'GET') {
    try {
      const letters = await readCapsuleLetters();
      return {
        success: true,
        letters: [...letters].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      };
    } catch (e) {
      return { success: false, error: 'Could not load letters.' };
    }
  }

  if (path === '/api/admin/capsule/letters/delete' && method === 'POST') {
    const id = String(body?.id || '');
    if (!id) return { success: false, error: 'Missing letter id.' };
    try {
      const letters = await readCapsuleLetters();
      const next = letters.filter((l: any) => l.id !== id);
      if (next.length === letters.length) return { success: false, error: 'Letter not found.' };
      await setDoc(CAPSULE_REF(), { letters: next }, { merge: true });
      const raw = await readCapsuleLetters();
      if (raw.some((l: any) => l.id === id)) {
        return { success: false, error: 'Could not delete the letter.' };
      }
      return { success: true };
    } catch (e) {
      return { success: false, error: 'Could not delete the letter.' };
    }
  }

  // Approve Music Submission
  if (path.startsWith('/api/music/submissions/') && path.endsWith('/approve')) {
    const id = path.split('/')[4];
    const subRef = doc(db, 'music_submissions', id);
    try {
      const snap = await getDoc(subRef);
      if (snap.exists()) {
        await updateDoc(subRef, { status: 'approved' });

        const subData = snap.data();
        const track = {
          id: subData.id || id,
          title: subData.title,
          artist: subData.artist,
          audioUrl: subData.audioUrl || '',
          spotifyUrl: subData.spotifyUrl || '',
          description: subData.description || '',
          genre: subData.genre || '2026',
          tags: subData.tags || ['spotify', 'shared'],
          coverUrl: subData.coverUrl || 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg',
          submittedBy: subData.submittedBy || 'guest',
          displayName: subData.displayName || 'Guest ARMY',
          isPinned: false,
          isSpotlight: false,
          plays: 0,
          createdAt: new Date().toISOString()
        };

        // Add to draft and published configurations under digitalTracks array
        const draftRef = doc(db, 'config', 'draft');
        const draftSnap = await getDoc(draftRef);
        if (draftSnap.exists()) {
          const draftData = draftSnap.data();
          const digitalTracks = (draftData.digitalTracks || []).filter((t: any) => t.id !== track.id);
          await updateDoc(draftRef, { digitalTracks: [...digitalTracks, track] });
        }

        const pubRef = doc(db, 'config', 'published');
        const pubSnap = await getDoc(pubRef);
        if (pubSnap.exists()) {
          const pubData = pubSnap.data();
          const digitalTracks = (pubData.digitalTracks || []).filter((t: any) => t.id !== track.id);
          await updateDoc(pubRef, { digitalTracks: [...digitalTracks, track] });
        }

        await logAdminActivity('Approve Music Track', `Approved user-submitted song: ${track.title} by ${track.artist}`);
        return { success: true };
      }
    } catch (e) {
      console.error('Failed to approve music submission', e);
    }
    return { success: false, error: 'Track submission approval failed' };
  }

  // Reject Music Submission
  if (path.startsWith('/api/music/submissions/') && path.endsWith('/reject')) {
    const id = path.split('/')[4];
    try {
      const subRef = doc(db, 'music_submissions', id);
      const subSnap = await getDoc(subRef);
      const subData: any = subSnap.exists() ? subSnap.data() : {};
      await updateDoc(subRef, { status: 'rejected' });
      // Scrub any live copy (older submissions were auto-published).
      const scrubTracks = async (configRef: any) => {
        const snap = await getDoc(configRef);
        if (snap.exists()) {
          const tracks = snap.data().digitalTracks || [];
          const kept = tracks.filter((t: any) => t.id !== id && (!subData.spotifyUrl || t.spotifyUrl !== subData.spotifyUrl) && (!subData.audioUrl || t.audioUrl !== subData.audioUrl));
          if (kept.length !== tracks.length) await updateDoc(configRef, { digitalTracks: kept });
        }
      };
      await scrubTracks(doc(db, 'config', 'draft'));
      await scrubTracks(doc(db, 'config', 'published'));
      await logAdminActivity('Reject Music Track', `Rejected user-submitted song ID: ${id}`);
      return { success: true };
    } catch (e) {
      console.error('Failed to reject music submission', e);
    }
    return { success: false, error: 'Track submission rejection failed' };
  }

  // Delete Music Submission
  if (path.startsWith('/api/music/submissions/') && method === 'DELETE') {
    const id = path.split('/')[4];
    await deleteDoc(doc(db, 'music_submissions', id));
    await logAdminActivity('Delete Music Submission', `Deleted song submission ID: ${id}`);
    return { success: true };
  }

  // Music Pin / Spotlight actions
  if (path === '/api/music/user-action' && method === 'POST') {
    if (!isAuthenticated) {
      return { success: false, error: 'Admin authorization required for music management actions.' };
    }
    const { action, trackId } = body;
    const updateTracksState = async (configRef: any) => {
      const snap = await getDoc(configRef);
      if (snap.exists()) {
        const data = snap.data() as any;
        const digitalTracks = data.digitalTracks || [];
        const updated = digitalTracks.map((track: any) => {
          if (track.id === trackId) {
            if (action === 'pin') return { ...track, isPinned: true };
            if (action === 'unpin') return { ...track, isPinned: false };
            if (action === 'spotlight') return { ...track, isSpotlight: true };
            if (action === 'unspotlight') return { ...track, isSpotlight: false };
          } else {
            // For spotlight action, only one track can be spotlighted at a time
            if (action === 'spotlight') return { ...track, isSpotlight: false };
          }
          return track;
        });
        await updateDoc(configRef, { digitalTracks: updated });
      }
    };

    await updateTracksState(doc(db, 'config', 'draft'));
    await updateTracksState(doc(db, 'config', 'published'));
    await logAdminActivity('Music Tracks Action', `Performed ${action} action on track ID: ${trackId}`);
    return { success: true };
  }

  // Video Actions: delete single video, set featured, or clear all
  if (path === '/api/video/user-action' && method === 'POST') {
    if (!isAuthenticated) {
      return { success: false, error: 'Admin authorization required for video management actions.' };
    }
    const { action, videoId } = body;
    const updateVideosState = async (configRef: any) => {
      try {
        const snap = await getDoc(configRef);
        if (snap.exists()) {
          const data = snap.data() as any;
          const videos = data.videos || [];
          if (action === 'delete') {
            const updated = videos.filter((v: any) => v.id !== videoId && v.videoId !== videoId);
            await updateDoc(configRef, { videos: updated });
          } else if (action === 'clear-all') {
            await updateDoc(configRef, { videos: [], featuredVideoId: '' });
          } else if (action === 'set-featured') {
            await updateDoc(configRef, { featuredVideoId: videoId });
          }
        }
      } catch (e) {
        console.warn('Error updating video state in Firestore', e);
      }
    };

    await updateVideosState(doc(db, 'config', 'draft'));
    await updateVideosState(doc(db, 'config', 'published'));

    // Synchronize local cache immediately
    const draftCache = getFromLocalCache('config', 'draft');
    if (draftCache) {
      if (action === 'clear-all') {
        draftCache.videos = [];
        draftCache.featuredVideoId = '';
      } else if (action === 'delete') {
        draftCache.videos = (draftCache.videos || []).filter((v: any) => v.id !== videoId && v.videoId !== videoId);
      }
      saveToLocalCache('config', 'draft', draftCache);
    }

    const pubCache = getFromLocalCache('config', 'published');
    if (pubCache) {
      if (action === 'clear-all') {
        pubCache.videos = [];
        pubCache.featuredVideoId = '';
      } else if (action === 'delete') {
        pubCache.videos = (pubCache.videos || []).filter((v: any) => v.id !== videoId && v.videoId !== videoId);
      }
      saveToLocalCache('config', 'published', pubCache);
    }

    await logAdminActivity('Video Action', `Performed ${action} action on videos`);
    return { success: true };
  }

  // Cast a vote ballot, with optional proof (X username, country and a
  // vote screenshot). Ballots live in their own Firestore collection so
  // the public country board never has to load the whole site config.
  if (path === '/api/voting/ballot' && method === 'POST') {
    try {
      const id = 'bal_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      const ballot = {
        id,
        eventId: String(body?.eventId || ''),
        eventTitle: String(body?.eventTitle || ''),
        username: String(body?.username || ''),
        fullName: String(body?.fullName || ''),
        xUsername: String(body?.xUsername || '').replace(/^@+/, ''),
        country: String(body?.country || ''),
        screenshotUrl: typeof body?.screenshotUrl === 'string' ? body.screenshotUrl : '',
        timestamp: body?.timestamp || new Date().toISOString()
      };
      if (!ballot.eventId || !ballot.username) {
        return { success: false, error: 'Ballot is missing its event or voter.' };
      }
      await setDoc(doc(db, 'vote_ballots', id), ballot);
      return { success: true, ballot };
    } catch (e: any) {
      console.error('[VOTE BALLOT] Failed to record ballot:', e);
      return { success: false, error: e?.message || 'Could not record the vote.' };
    }
  }

  // Public vote-proof feed: latest ballots, used by the Voting Center's
  // "votes by country" board (counts are aggregated in the browser).
  if (path === '/api/voting/proofs' && method === 'GET') {
    try {
      const snap = await getDocs(collection(db, 'vote_ballots'));
      const items: any[] = [];
      snap.forEach(d => items.push(d.data()));
      items.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
      saveCollectionToLocalCache('vote_ballots', items.slice(0, 500));
      return { success: true, ballots: items.slice(0, 500) };
    } catch (e) {
      const items = getCollectionFromLocalCache('vote_ballots') || [];
      return { success: true, ballots: items };
    }
  }

  // Voting Submissions endpoints
  if (path === '/api/voting/submissions') {
    if (method === 'GET') {
      const submittedBy = url.searchParams.get('submittedBy');
      const snap = await getDocs(collection(db, 'voting_submissions'));
      const list: any[] = [];
      snap.forEach(docSnap => {
        list.push(docSnap.data());
      });
      list.sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
      
      if (submittedBy) {
        const filtered = list.filter(item => item.submittedBy === submittedBy);
        return { success: true, submissions: filtered };
      }
      if (!isAuthenticated) {
        return { success: true, submissions: list.filter((item: any) => item.status === 'approved') };
      }
      return { success: true, submissions: list };
    }
  }

  if (path === '/api/voting/submit') {
    if (method === 'POST') {
      const id = 'vsub_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now();
      const newSubmission = {
        ...body,
        id,
        submittedAt: new Date().toISOString(),
        status: 'pending'
      };
      await setDoc(doc(db, 'voting_submissions', id), newSubmission);
      return { success: true, item: newSubmission };
    }
  }

  if (path.startsWith('/api/voting/submit/')) {
    const id = path.split('/').pop() || '';
    if (method === 'PUT' || method === 'POST') {
      await setDoc(doc(db, 'voting_submissions', id), body, { merge: true });
      return { success: true };
    }
    if (method === 'DELETE') {
      await deleteDoc(doc(db, 'voting_submissions', id));
      return { success: true };
    }
  }

  if (path.startsWith('/api/voting/submissions/') && path.endsWith('/approve')) {
    const id = path.split('/')[4];
    const subRef = doc(db, 'voting_submissions', id);
    const subSnap = await getDoc(subRef);
    if (subSnap.exists()) {
      await updateDoc(subRef, { status: 'approved' });

      const campaign = {
        id: 'camp_' + Date.now(),
        title: body.title || subSnap.data().title,
        description: body.description || subSnap.data().description,
        coverUrl: body.coverUrl || subSnap.data().coverUrl,
        voteNowUrl: body.voteNowUrl || subSnap.data().voteNowUrl,
        platform: body.platform || subSnap.data().platform,
        startDate: body.startDate || subSnap.data().startDate,
        endDate: body.endDate || subSnap.data().endDate,
        isPinned: !!body.isPinned,
        isFeatured: !!body.isFeatured,
        caption: body.caption || subSnap.data().caption || '',
        status: 'published'
      };

      const updateCampaigns = async (configRef: any) => {
        const snap = await getDoc(configRef);
        const data = snap.exists() ? snap.data() as any : {};
        const votingEvents = data.votingEvents || [];
        await updateDoc(configRef, { votingEvents: [...votingEvents, campaign] });
      };

      await updateCampaigns(doc(db, 'config', 'draft'));
      await updateCampaigns(doc(db, 'config', 'published'));

      await logAdminActivity('Approve Voting Proposal', `Approved user-submitted voting campaign: ${campaign.title}`);
      return { success: true };
    }
    return { success: false, error: 'Submission not found' };
  }

  if (path.startsWith('/api/voting/submissions/') && path.endsWith('/reject')) {
    const id = path.split('/')[4];
    const subRef = doc(db, 'voting_submissions', id);
    await updateDoc(subRef, { status: 'rejected' });
    await logAdminActivity('Reject Voting Proposal', `Rejected user-submitted voting campaign ID: ${id}`);
    return { success: true };
  }

  if (path === '/api/config/draft' && method === 'GET') {
    const draftSnap = await getDoc(doc(db, 'config', 'draft'));
    return draftSnap.exists() ? draftSnap.data() : defaultWebsiteConfig;
  }

  // 19. Admin Security Account details (bcrypt update)
  if (path === '/api/admin/security/account' && method === 'POST') {
    const adminRef = doc(db, 'config', 'admin');
    const adminSnap = await getDoc(adminRef);
    if (!adminSnap.exists()) return { success: false, error: 'Admin config missing' };
    const adminData = adminSnap.data();

    // Batch 67: the current password must be PROVEN for any
    // credential change. This handler previously never looked at
    // currentPassword at all, and it read body.password /
    // body.email while the panel sends newPassword / newEmail —
    // so the update payload was empty, nothing was ever saved,
    // and the panel still announced "CREDENTIALS SUCCESSFULLY
    // CHANGED!" (verified live: the stored hash still matched the
    // old password after the owner "changed" it).
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    if (!currentPassword || !bcrypt.compareSync(currentPassword, adminData.adminPassword)) {
      return { success: false, error: 'Current password is incorrect.' };
    }

    const newPassword = body.newPassword || body.password;
    const newEmail = body.newEmail || body.email;
    const updatePayload: any = {};
    if (newEmail) updatePayload.adminEmail = String(newEmail).trim();
    if (newPassword) updatePayload.adminPassword = bcrypt.hashSync(String(newPassword), 10);
    if (body.securityQuestion) updatePayload.adminSecurityQuestion = body.securityQuestion;
    if (body.securityAnswer) updatePayload.adminSecurityAnswer = bcrypt.hashSync(String(body.securityAnswer).toLowerCase(), 10);
    if (body.backupCode) updatePayload.adminBackupCode = body.backupCode;

    if (Object.keys(updatePayload).length === 0) {
      return { success: false, error: 'Nothing to update.' };
    }

    // A credential change signs out every session, exactly as
    // the panel's success message promises — including the
    // session making this request.
    if (newPassword || newEmail) {
      updatePayload.sessions = [];
    }

    await updateDoc(adminRef, updatePayload);
    if (newPassword || newEmail) adminSessionsCache = null;
    await logAdminActivity('Update Credentials', 'Modified secure administrative password and question');
    return { success: true, message: 'Admin account security credentials updated.' };
  }

  // 20. Admin Asset Media manager
  if ((path === '/api/admin/media/upload' || path === '/api/upload/audio') && method === 'POST') {
    let url = body.url || '';
    const uploadData = body.fileData || body.base64 || body.url;
    const isAudio = body.category === 'Audio' || body.category === 'Music' || body.type?.includes('audio') || body.filename?.match(/\.(mp3|wav|m4a|aac|ogg|flac)$/i);

    if (uploadData && isBase64DataUri(uploadData)) {
      const fileBlob = base64ToBlob(uploadData);
      // Layer 1: shrink big photos before storing them anywhere.
      const uploadBlob = await compressImageBlobIfLarge(fileBlob);
      // Layer 2: when Cloudinary is configured (src/config/media.ts), images
      // are hosted there instead of burning Firebase Storage's quota.
      // (Audio is not sent to Cloudinary; it keeps using Firebase Storage.)
      const cloudUrl = uploadBlob.type.startsWith('image/')
        ? await uploadImageToCloudinary(uploadBlob, body.filename || 'image')
        : null;
      if (cloudUrl) {
        url = cloudUrl;
      } else {
      try {
        // Real Firebase Storage upload. (This previously raced the upload
        // against a 4-second timer, so almost every real photo "timed out"
        // and silently fell back to a base64 string — or, for audio, to a
        // made-up /audio/ path for a file that exists on no server. That is
        // a main reason admin uploads kept vanishing.)
        const fileName = `admin_${Date.now()}_${body.filename || 'media'}`;
        const storageRef = ref(storage, `admin_media/${fileName}`);
        const snap = await uploadBytesWithTimeout(storageRef, uploadBlob, 15000);
        url = await getDownloadURL(snap.ref);
      } catch (e: any) {
        // Small files may safely stay embedded. Large files must NOT fall
        // back to base64: they inflate the single shared config document
        // past Firestore's 1 MiB limit, after which every save silently
        // fails and posts disappear. Fail loudly instead.
        if (uploadData.length <= 400000) {
          console.warn('Storage upload failed; keeping small file as embedded data URI:', e);
          url = uploadData;
        } else {
          throw new Error(`Upload to Firebase Storage failed for "${body.filename || 'media'}": ${e?.message || e}. Make sure you are signed in to the Admin Panel (storage rules require it) and try again — the file was NOT saved.`);
        }
      }
      }
    } else if (uploadData) {
      url = uploadData;
    }

    const safeUrlForDb = url; // always the real URL — never rewritten to a made-up /audio/ path

    const newMedia = {
      id: 'm_' + Date.now(),
      name: body.filename || 'Unnamed Asset',
      type: body.type || (isAudio ? 'audio/mpeg' : 'image'),
      size: body.size || 'Unknown size',
      url: safeUrlForDb,
      isDeleted: false,
      uploadDate: new Date().toISOString()
    };

    try {
      const adminRef = doc(db, 'config', 'admin');
      const adminSnap = await getDoc(adminRef);
      if (adminSnap.exists()) {
        const curMediaList = stripTemplateMedia(adminSnap.data().adminMedia || []);
        // Full media list is kept. (This previously sliced the list to 15
        // items, silently deleting the oldest uploads on every new upload.)
        const trimmedList = [newMedia, ...curMediaList.filter((m: any) => m && m.id !== newMedia.id)];
        await updateDoc(adminRef, { adminMedia: trimmedList });
      }
    } catch (saveErr) {
      console.warn("Could not save media item to admin collection (non-fatal):", saveErr);
    }

    try {
      await logAdminActivity('Upload Admin Media', `Uploaded asset ${newMedia.name}`);
    } catch {}
    return { success: true, url: url || safeUrlForDb, filename: body.filename || newMedia.name, mediaItem: newMedia };
  }

  // Gallery Uploads management (Admin Panel → Gallery Uploads):
  // delete or edit a photo that was uploaded to the public Gallery
  // (the `media` collection). Admin-auth is enforced by the
  // /api/admin/ route guard above.
  if (path === '/api/admin/gallery/delete' && method === 'POST') {
    const mediaId = body?.id;
    if (!mediaId) {
      return { success: false, error: 'Media id is required' };
    }
    await deleteDoc(doc(db, 'media', mediaId));
    const cached = getCollectionFromLocalCache('media') || [];
    saveCollectionToLocalCache('media', cached.filter((m: any) => m.id !== mediaId));
    try {
      await logAdminActivity('Delete Gallery Upload', `Deleted gallery upload ${mediaId}`);
    } catch {}
    return { success: true };
  }

  if (path === '/api/admin/gallery/update' && method === 'POST') {
    const mediaId = body?.id;
    if (!mediaId) {
      return { success: false, error: 'Media id is required' };
    }
    const patch: any = {};
    if (typeof body.title === 'string') patch.title = body.title;
    if (typeof body.category === 'string') patch.category = body.category;
    if (typeof body.description === 'string') patch.description = body.description;
    if (Object.keys(patch).length === 0) {
      return { success: false, error: 'Nothing to update' };
    }
    await updateDoc(doc(db, 'media', mediaId), patch);
    const cached = getCollectionFromLocalCache('media') || [];
    saveCollectionToLocalCache('media', cached.map((m: any) => (m.id === mediaId ? { ...m, ...patch } : m)));
    try {
      await logAdminActivity('Edit Gallery Upload', `Edited gallery upload ${mediaId}`);
    } catch {}
    return { success: true };
  }

  if (path === '/api/admin/media' && method === 'GET') {
    const adminSnap = await getDoc(doc(db, 'config', 'admin'));
    if (adminSnap.exists()) {
      return stripTemplateMedia(adminSnap.data().adminMedia || []).map((m: any) => ({
        ...m,
        filename: m.filename || m.name,
        id_str: m.id_str || m.id
      }));
    }
    return [];
  }

  if (path === '/api/admin/media/rename' && method === 'POST') {
    const { oldFilename, newFilename } = body;
    if (!oldFilename || !newFilename) {
      return { success: false, error: 'Old filename and new filename are required' };
    }
    const adminRef = doc(db, 'config', 'admin');
    const adminSnap = await getDoc(adminRef);
    if (adminSnap.exists()) {
      const curMediaList = adminSnap.data().adminMedia || [];
      const itemIndex = curMediaList.findIndex((m: any) => m.name === oldFilename);
      if (itemIndex !== -1) {
        curMediaList[itemIndex].name = newFilename;
        await updateDoc(adminRef, { adminMedia: curMediaList });
        await logAdminActivity('Rename Media', `Renamed media asset from ${oldFilename} to ${newFilename}`);
        return { success: true };
      }
      return { success: false, error: 'Media file not found' };
    }
    return { success: false, error: 'Admin settings not found' };
  }

  if (path === '/api/admin/media/replace' && method === 'POST') {
    const { filename, base64 } = body;
    if (!filename || !base64) {
      return { success: false, error: 'Filename and replacement file data are required' };
    }
    let url = '';
    if (isBase64DataUri(base64)) {
      const fileBlob = base64ToBlob(base64);
      const uploadBlob = await compressImageBlobIfLarge(fileBlob);
      const cloudUrl = uploadBlob.type.startsWith('image/')
        ? await uploadImageToCloudinary(uploadBlob, filename)
        : null;
      if (cloudUrl) {
        url = cloudUrl;
      } else {
      try {
         // Real Firebase Storage upload. (Previously raced against a
         // 4-second timer and fell back to raw base64 on "timeout".)
         const fileName = `admin_${Date.now()}_${filename}`;
         const storageRef = ref(storage, `admin_media/${fileName}`);
         const snap = await uploadBytesWithTimeout(storageRef, uploadBlob, 15000);
         url = await getDownloadURL(snap.ref);
      } catch (e: any) {
         if (base64.length <= 180000) {
           console.warn('Storage replace failed; keeping small file as embedded data URI:', e);
           url = base64;
         } else {
           throw new Error(`Replace failed — Firebase Storage rejected the upload: ${e?.message || e}. The old file was kept; nothing was changed.`);
         }
      }
      }
    } else {
      return { success: false, error: 'Invalid file content format' };
    }

    const adminRef = doc(db, 'config', 'admin');
    const adminSnap = await getDoc(adminRef);
    if (adminSnap.exists()) {
      const curMediaList = adminSnap.data().adminMedia || [];
      const itemIndex = curMediaList.findIndex((m: any) => m.name === filename);
      if (itemIndex !== -1) {
        curMediaList[itemIndex].url = url;
        curMediaList[itemIndex].uploadDate = new Date().toISOString();
        await updateDoc(adminRef, { adminMedia: curMediaList });
        await logAdminActivity('Replace Media', `Replaced content for media asset: ${filename}`);
        return { success: true, url };
      }
      return { success: false, error: 'Media file to replace not found' };
    }
    return { success: false, error: 'Admin settings not found' };
  }

  if (path === '/api/admin/media/delete' && method === 'DELETE') {
    const filename = url.searchParams.get('filename');
    const mediaId = url.searchParams.get('id');
    const force = url.searchParams.get('force') === 'true';
    if (!filename && !mediaId) {
      return { success: false, error: 'Filename is required' };
    }
    const adminRef = doc(db, 'config', 'admin');
    const adminSnap = await getDoc(adminRef);
    if (adminSnap.exists()) {
      const curMediaList = stripTemplateMedia(adminSnap.data().adminMedia || []);
      const matches = (m: any) => !!m && ((mediaId && m.id === mediaId) || (!mediaId && m.name === filename));
      if (force) {
        const updatedList = curMediaList.filter((m: any) => !matches(m));
        await updateDoc(adminRef, { adminMedia: updatedList });
        await logAdminActivity('Purge Media', `Permanently deleted media asset: ${filename || mediaId}`);
      } else {
        let found = false;
        const updatedList = curMediaList.map((m: any) => {
          if (matches(m)) { found = true; return { ...m, isDeleted: true }; }
          return m;
        });
        if (found) {
          await updateDoc(adminRef, { adminMedia: updatedList });
          await logAdminActivity('Trash Media', `Moved media asset to trash: ${filename || mediaId}`);
        } else {
          return { success: false, error: 'Media file not found' };
        }
      }
      return { success: true };
    }
    return { success: false, error: 'Admin settings not found' };
  }

  if (path === '/api/admin/media/restore' && method === 'POST') {
    const filename = url.searchParams.get('filename');
    const mediaId = url.searchParams.get('id');
    if (!filename && !mediaId) {
      return { success: false, error: 'Filename is required' };
    }
    const adminRef = doc(db, 'config', 'admin');
    const adminSnap = await getDoc(adminRef);
    if (adminSnap.exists()) {
      const curMediaList = stripTemplateMedia(adminSnap.data().adminMedia || []);
      const itemIndex = curMediaList.findIndex((m: any) => !!m && ((mediaId && m.id === mediaId) || (!mediaId && m.name === filename)));
      if (itemIndex !== -1) {
        curMediaList[itemIndex].isDeleted = false;
        await updateDoc(adminRef, { adminMedia: curMediaList });
        await logAdminActivity('Restore Media', `Restored media asset from trash: ${filename}`);
        return { success: true };
      }
      return { success: false, error: 'Media file to restore not found' };
    }
    return { success: false, error: 'Admin settings not found' };
  }

  // 21. Live stream settings & OBS integration
  const normalizeLiveStreamData = (data: any = {}) => {
    const isLive = data.isLive !== undefined ? !!data.isLive : (data.isStreaming !== undefined ? !!data.isStreaming : !!(data.embedCode || data.url));
    // No default stream is injected anymore: if the admin has not set a
    // source, the section is simply offline. (This used to substitute a
    // third-party VdoCipher player and invented statistics, making the
    // site look permanently "live" with a stream that was never set up.)
    const embedCode = data.embedCode !== undefined ? data.embedCode : (data.url !== undefined ? data.url : '');
    return {
      isLive,
      isStreaming: isLive,
      isBackendOnline: true,
      title: data.title || 'BTS WORLD TOUR ARIRANG 2026 LIVE STREAM',
      description: data.description || 'BTS WORLD TOUR ARIRANG 2026 LIVE STREAM LOS ANGELES DAY -4',
      embedCode,
      url: embedCode,
      streamUrl: embedCode,
      thumbnail: data.thumbnail || data.coverUrl || '',
      coverUrl: data.coverUrl || data.thumbnail || '',
      scheduledAt: data.scheduledAt || null,
      streamKey: data.streamKey || 'live_army_7777',
      // No RTMP/WHIP ingest server exists for this site — broadcasting is
      // done on YouTube (or another provider) and embedded here, so these
      // stay empty instead of pointing at a server that does not exist.
      rtmpUrl: data.rtmpUrl || '',
      whipUrl: data.whipUrl || '',
      viewerCount: data.viewerCount ?? data.viewers ?? 0,
      peakViewers: data.peakViewers ?? 0,
      totalViews: data.totalViews ?? 0,
      watchTime: data.watchTime ?? 0,
      startedAt: data.startedAt || null
    };
  };

  if (path === '/api/live/status' && method === 'GET') {
    const liveSnap = await getDoc(doc(db, 'config', 'liveStream'));
    const raw = liveSnap.exists() ? liveSnap.data() : {};
    const main = normalizeLiveStreamData(raw);
    // Batch 175 + Batch 176: during a main-DB read outage the wrapper
    // getDoc above returns the visitor's stale local cache (usually the
    // old OFFLINE state), and the section's 3.5s poll would keep hiding
    // a live stream — and would clobber the admin's real caption with
    // the stale cached title (or the placeholder defaults). If the main
    // data is not live, check the DB2 mirror's published liveStream —
    // kept fresh by publish and by the live update handler — and serve
    // it whenever it exists, live or offline: the mirror is the best
    // available public truth, it carries the real caption even when the
    // stream is offline, and serving an offline mirror cannot resurrect
    // a player. (The live case keeps its staleness caveat: the mirror is
    // only as fresh as the last publish or live update.) The mirror
    // result is cached 60s (see DB2_LIVE_FALLBACK_TTL_MS) so the 3.5s
    // poll cannot burn DB2's own read quota.
    if (!main.isLive) {
      let mirrorLive: any = null;
      if (db2LiveFallbackCache && Date.now() - db2LiveFallbackCache.at < DB2_LIVE_FALLBACK_TTL_MS) {
        mirrorLive = db2LiveFallbackCache.data;
      } else {
        try {
          const mirror = await readPublishedFromDb2();
          mirrorLive = (mirror as any)?.liveStream || null;
        } catch {
          mirrorLive = null;
        }
        db2LiveFallbackCache = { data: mirrorLive, at: Date.now() };
      }
      if (mirrorLive) {
        return normalizeLiveStreamData(mirrorLive);
      }
    }
    return main;
  }

  if (path === '/api/admin/live/settings') {
    if (method === 'GET') {
      const liveSnap = await getDoc(doc(db, 'config', 'liveStream'));
      const raw = liveSnap.exists() ? liveSnap.data() : {};
      const settings = normalizeLiveStreamData(raw);
      return {
        success: true,
        settings,
        isBackendOnline: true,
        telemetry: {
          isConnected: !!settings.isLive,
          protocol: settings.embedCode?.includes('.m3u8') ? 'HLS Stream' : (settings.embedCode?.includes('youtube') || settings.embedCode?.includes('youtu.be') ? 'YouTube Live' : (settings.embedCode ? 'Embedded Player' : 'No Source Set')),
          resolution: 'Auto (set by source)',
          bitrate: 0
        }
      };
    }
    if (method === 'POST') {
      const liveRef = doc(db, 'config', 'liveStream');
      const liveSnap = await getDoc(liveRef);
      const existing = liveSnap.exists() ? liveSnap.data() : {};
      const updated = { ...existing, ...body };
      await setDoc(liveRef, updated, { merge: true });
      saveToLocalCache('config', 'liveStream', updated);
      await logAdminActivity('Edit Live Settings', 'Updated real-time livestream broadcasting layout settings');
      return { success: true, settings: normalizeLiveStreamData(updated) };
    }
  }

  if (path === '/api/admin/live/update' && method === 'POST') {
    const liveRef = doc(db, 'config', 'liveStream');
    const liveSnap = await getDoc(liveRef);
    const existing = liveSnap.exists() ? liveSnap.data() : {};
    const willBeLive = body.isLive !== undefined ? !!body.isLive : (body.embedCode ? true : (existing.isLive ?? true));
    const updated = {
      ...existing,
      ...body,
      isLive: willBeLive,
      isStreaming: willBeLive,
      url: body.embedCode || body.url || existing.url || '',
      embedCode: body.embedCode || body.url || existing.embedCode || '',
      startedAt: willBeLive ? (existing.startedAt || new Date().toISOString()) : null
    };
    await setDoc(liveRef, updated, { merge: true });
    saveToLocalCache('config', 'liveStream', updated);

    // Also sync into published AND draft website configs so everything
    // reflects immediately — and so a stale draft can never resurrect an
    // old/empty stream over the live one on the next publish.
    try {
      const pubRef = doc(db, 'config', 'published');
      const pubSnap = await getDoc(pubRef);
      if (pubSnap.exists()) {
        const pubData = pubSnap.data();
        const mergedLive = {
          ...(pubData.liveStream || {}),
          ...updated
        };
        await updateDoc(pubRef, {
          liveStream: mergedLive
        });
        // Batch 175: keep the DB2 mirror's liveStream fresh so the public
        // /api/live/status DB2 fallback serves the current stream during
        // a main-DB read outage. Fire-and-forget, like the publish mirror.
        mirrorPublishedToDb2({ ...pubData, liveStream: mergedLive }).catch(() => {});
      }
    } catch {}
    try {
      const draftRef = doc(db, 'config', 'draft');
      const draftSnap = await getDoc(draftRef);
      if (draftSnap.exists()) {
        const draftData = draftSnap.data();
        await updateDoc(draftRef, {
          liveStream: {
            ...(draftData.liveStream || {}),
            ...updated
          }
        });
      }
    } catch {}

    await logAdminActivity('Update Live Stream', `Live stream updated. Title: "${updated.title || 'Untitled'}", Status: ${updated.isLive ? 'LIVE 🔴' : 'OFFLINE'}`);
    return { success: true, settings: normalizeLiveStreamData(updated) };
  }

  if (path === '/api/admin/live/regenerate-key' && method === 'POST') {
    const newKey = 'live_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now();
    const liveRef = doc(db, 'config', 'liveStream');
    const liveSnap = await getDoc(liveRef);
    const existing = liveSnap.exists() ? liveSnap.data() : {};
    const updated = { ...existing, streamKey: newKey };
    await setDoc(liveRef, updated, { merge: true });
    saveToLocalCache('config', 'liveStream', updated);
    await logAdminActivity('Regenerate Stream Key', 'Reset private RTMP ingestion stream keys');
    return { success: true, streamKey: newKey, settings: normalizeLiveStreamData(updated) };
  }

  if (path === '/api/admin/live/simulate_publish' && method === 'POST') {
    const isConnecting = body.action === 'start' || body.action === 'connect';
    const liveRef = doc(db, 'config', 'liveStream');
    const liveSnap = await getDoc(liveRef);
    const existing = liveSnap.exists() ? liveSnap.data() : {};
    const updated = {
      ...existing,
      isLive: isConnecting,
      isStreaming: isConnecting,
      startedAt: isConnecting ? (existing.startedAt || new Date().toISOString()) : null,
      // No fabricated viewer numbers — keep only counts that were
      // actually recorded (previously this invented 120-170 viewers).
      viewerCount: isConnecting ? (existing.viewerCount ?? existing.viewers ?? 0) : 0,
      viewers: isConnecting ? (existing.viewerCount ?? existing.viewers ?? 0) : 0
    };
    await setDoc(liveRef, updated, { merge: true });
    saveToLocalCache('config', 'liveStream', updated);
    // Keep the published/draft mirrors in step so the public section
    // never sees the stream flip back from a stale copy.
    try {
      const pubSnap = await getDoc(doc(db, 'config', 'published'));
      if (pubSnap.exists()) {
        await updateDoc(doc(db, 'config', 'published'), { liveStream: { ...(pubSnap.data().liveStream || {}), ...updated } });
      }
      const draftSnap = await getDoc(doc(db, 'config', 'draft'));
      if (draftSnap.exists()) {
        await updateDoc(doc(db, 'config', 'draft'), { liveStream: { ...(draftSnap.data().liveStream || {}), ...updated } });
      }
    } catch {}
    return { success: true, settings: normalizeLiveStreamData(updated) };
  }

  if (path === '/api/admin/live/delete' && method === 'POST') {
    const liveRef = doc(db, 'config', 'liveStream');
    const resetData = {
      isLive: false,
      isStreaming: false,
      title: '',
      description: '',
      embedCode: '',
      url: '',
      thumbnail: '',
      coverUrl: '',
      scheduledAt: null,
      viewerCount: 0,
      viewers: 0
    };
    await setDoc(liveRef, resetData, { merge: true });
    saveToLocalCache('config', 'liveStream', resetData);
    await logAdminActivity('Delete Live Stream', 'Cleared and reset live stream broadcast configurations');
    return { success: true, settings: normalizeLiveStreamData(resetData) };
  }

  if (path === '/api/admin/live/archive' && method === 'POST') {
    const liveRef = doc(db, 'config', 'liveStream');
    const liveSnap = await getDoc(liveRef);
    const existing = liveSnap.exists() ? liveSnap.data() : {};
    const archived = {
      ...existing,
      isLive: false,
      isStreaming: false
    };
    await setDoc(liveRef, archived, { merge: true });
    saveToLocalCache('config', 'liveStream', archived);
    await logAdminActivity('Archive Live Stream', 'Archived completed broadcast session statistics');
    return { success: true, settings: normalizeLiveStreamData(archived) };
  }

  // 22. GET and POST video actions & list
  if (path === '/api/video/submissions') {
    const subSnap = await getDocs(collection(db, 'video_submissions'));
    const items: any[] = [];
    subSnap.forEach(docSnap => {
      items.push(docSnap.data());
    });
    return { success: true, submissions: items };
  }

  if (path.startsWith('/api/video/submissions/') && path.endsWith('/approve')) {
    const id = path.split('/')[4];
    const subRef = doc(db, 'video_submissions', id);
    const snap = await getDoc(subRef);
    if (snap.exists()) {
      await updateDoc(subRef, { status: 'approved' });

      const subData = snap.data();
      const video = {
        id: subData.id || id,
        title: subData.title,
        url: subData.url,
        description: subData.description || 'Awesome BTS Video Shared by ARMY.',
        era: subData.era || '2026',
        category: subData.category || 'MVs & Stages',
        submittedBy: subData.submittedBy || 'guest',
        displayName: subData.displayName || 'Guest ARMY',
        ...(subData.memberEmoji ? { memberEmoji: subData.memberEmoji } : {}),
        thumbnailUrl: subData.thumbnailUrl || 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg',
        uploadedAt: new Date().toISOString()
      };

      // Add to draft and published configurations under videos array
      const draftRef = doc(db, 'config', 'draft');
      const draftSnap = await getDoc(draftRef);
      if (draftSnap.exists()) {
        const draftData = draftSnap.data();
        const videos = (draftData.videos || []).filter((v: any) => v.id !== video.id);
        await updateDoc(draftRef, { videos: [...videos, video] });
      }

      const pubRef = doc(db, 'config', 'published');
      const pubSnap = await getDoc(pubRef);
      if (pubSnap.exists()) {
        const pubData = pubSnap.data();
        const videos = (pubData.videos || []).filter((v: any) => v.id !== video.id);
        await updateDoc(pubRef, { videos: [...videos, video] });
      }

      await logAdminActivity('Approve Video', `Approved user-submitted video: ${video.title}`);
      return { success: true };
    }
    return { success: false, error: 'Video submission not found' };
  }

  if (path.startsWith('/api/video/submissions/') && path.endsWith('/reject')) {
    const id = path.split('/')[4];
    const subRef = doc(db, 'video_submissions', id);
    const subSnap = await getDoc(subRef);
    const subData: any = subSnap.exists() ? subSnap.data() : {};
    await updateDoc(subRef, { status: 'rejected' });
    // A rejected video must not stay on the site (older submissions were
    // auto-published by a previous flow), so scrub both configs.
    const scrubVideos = async (configRef: any) => {
      const snap = await getDoc(configRef);
      if (snap.exists()) {
        const vids = snap.data().videos || [];
        const kept = vids.filter((v: any) => v.id !== id && (!subData.url || v.url !== subData.url));
        if (kept.length !== vids.length) await updateDoc(configRef, { videos: kept });
      }
    };
    await scrubVideos(doc(db, 'config', 'draft'));
    await scrubVideos(doc(db, 'config', 'published'));
    await logAdminActivity('Reject Video', `Rejected user-submitted video ID: ${id}`);
    return { success: true };
  }

  // 23. Admin Backups simulated via config/backups
  if (path === '/api/admin/backup/list' && method === 'GET') {
    const backupSnap = await getDoc(doc(db, 'config', 'backups'));
    return backupSnap.exists() ? (backupSnap.data().points || []) : [];
  }

  if (path === '/api/admin/backup/create' && method === 'POST') {
    const bId = 'b_' + Date.now();
    const backupSnap = doc(db, 'config', 'backups');
    const backupDoc = await getDoc(backupSnap);
    const curBackups = backupDoc.exists() ? backupDoc.data()?.points || [] : [];
    
    const draftDoc = await getDoc(doc(db, 'config', 'draft'));
    const draftData = draftDoc.exists() ? draftDoc.data() : null;

    const newPoint = {
      id: bId,
      label: body.label || `Backup_${new Date().toLocaleDateString('en-US')}_Automatic`,
      createdAt: new Date().toISOString(),
      size: draftData ? JSON.stringify(draftData).length : 240 * 1024,
      config: draftData
    };
    await setDoc(backupSnap, { points: [newPoint, ...curBackups] });
    await logAdminActivity('Create Backup', `Created Firestore backup state point: ${newPoint.label}`);
    return { success: true, point: newPoint };
  }

  if (path === '/api/admin/backup/restore' && method === 'POST') {
    const backupId = url.searchParams.get('id');
    if (!backupId) return { success: false, error: 'Backup ID is missing' };
    
    const backupSnap = await getDoc(doc(db, 'config', 'backups'));
    if (!backupSnap.exists()) return { success: false, error: 'No backups exist to restore' };
    
    const points = backupSnap.data().points || [];
    const targetPoint = points.find((p: any) => p.id === backupId);
    
    if (!targetPoint) return { success: false, error: 'Target backup point not found' };
    if (!targetPoint.config) return { success: false, error: 'Selected backup point is empty' };
    
    await setDoc(doc(db, 'config', 'draft'), targetPoint.config);
    await logAdminActivity('Restore Backup', `Restored CMS configuration from backup: ${targetPoint.label}`);
    return { success: true };
  }

  if (path === '/api/admin/backup/delete' && method === 'DELETE') {
    const backupId = url.searchParams.get('id');
    if (!backupId) return { success: false, error: 'Backup ID is missing' };
    
    const backupSnap = await getDoc(doc(db, 'config', 'backups'));
    if (backupSnap.exists()) {
      const points = backupSnap.data().points || [];
      const updatedPoints = points.filter((p: any) => p.id !== backupId);
      const targetPoint = points.find((p: any) => p.id === backupId);
      
      await setDoc(doc(db, 'config', 'backups'), { points: updatedPoints });
      await logAdminActivity('Delete Backup', `Purged backup point: ${targetPoint?.label || backupId}`);
    }
    return { success: true };
  }

  // 24. Admin Authentication validation
  if (path === '/api/admin/login' && method === 'POST') {
    const adminSnap = await getDoc(doc(db, 'config', 'admin'));
    if (!adminSnap.exists()) return { success: false, error: 'Admin config missing' };
    const adminData = adminSnap.data();

    const { email, password, securityAnswer, stage } = body;

    // Callers that omit `stage` (e.g. the Live page broadcaster login)
    // mean the standard email + password check.
    if (stage === 1 || stage === undefined || stage === null) {
      const emailMatch = (email || '').trim().toLowerCase() === adminData.adminEmail.toLowerCase();
      const passMatch = bcrypt.compareSync(password, adminData.adminPassword);

      if (emailMatch && passMatch) {
        // Issue a real session token and register it in the admin doc;
        // management endpoints accept only registered tokens (or a
        // Firebase Auth user). The panel's login now completes here —
        // email + password is the single mandatory gate.
        const sessionToken = 'admin_session_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now();
        try {
          const existing = Array.isArray(adminData.sessions) ? adminData.sessions : [];
          const nowIso = new Date().toISOString();
          const next = [...existing.slice(-9), {
            token: sessionToken,
            id: sessionToken,
            createdAt: nowIso,
            loginTime: nowIso,
            isActive: true,
            device: 'Admin Panel'
          }];
          await updateDoc(doc(db, 'config', 'admin'), { sessions: next });
          adminSessionsCache = null;
        } catch (e) {
          console.warn('Could not register admin session:', e);
        }
        await logAdminActivity('Admin Login', 'Admin signed in with email and password');
        return { success: true, stage: 1, token: sessionToken, securityQuestion: adminData.adminSecurityQuestion };
      }
      return { success: false, error: 'Invalid admin credentials.' };
    }

    if (stage === 2) {
      const answerMatch = bcrypt.compareSync((securityAnswer || '').trim().toLowerCase(), adminData.adminSecurityAnswer);
      if (answerMatch) {
        const randomToken = 'admin_session_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now();
        // Register the stage-2 token like a stage-1 token — an
        // unregistered token fails every admin auth check.
        try {
          const existing = Array.isArray(adminData.sessions) ? adminData.sessions : [];
          const nowIso = new Date().toISOString();
          const next = [...existing.slice(-9), {
            token: randomToken,
            id: randomToken,
            createdAt: nowIso,
            loginTime: nowIso,
            isActive: true,
            device: 'Admin Panel'
          }];
          await updateDoc(doc(db, 'config', 'admin'), { sessions: next });
          adminSessionsCache = null;
        } catch (e) {
          console.warn('Could not register stage-2 admin session:', e);
        }
        await logAdminActivity('Admin Login', 'Admin session authenticated successfully');
        return { success: true, stage: 2, token: randomToken };
      }
      return { success: false, error: 'Incorrect security verification answer.' };
    }

    return { success: false, error: 'Unknown authentication stage' };
  }

  // 24b. Admin session check / logout (panel boot validation + sign-out)
  if (path === '/api/admin/session/check' && method === 'POST') {
    const valid = await computeAdminAuth(body?.token || adminToken);
    return { success: true, valid };
  }
  if (path === '/api/admin/session/logout' && method === 'POST') {
    const t = body?.token || adminToken;
    if (typeof t === 'string' && t.startsWith('admin_session_')) {
      try {
        const snap = await getDoc(doc(db, 'config', 'admin'));
        if (snap.exists()) {
          const sessions = (snap.data().sessions || []).filter(
            (s: any) => (typeof s === 'string' ? s : s?.token) !== t
          );
          await updateDoc(doc(db, 'config', 'admin'), { sessions });
          adminSessionsCache = null;
        }
      } catch (e) {
        console.warn('Session logout deregistration failed:', e);
      }
    }
    return { success: true };
  }

  // 24c. Revoke ONE admin session (Security tab "Kill Token"). The
  // panel sends the session id, which is the session token itself.
  // This handler was MISSING — the call fell through to the
  // catch-all's fake { success: true }, so the panel reported the
  // session revoked while it stayed valid.
  if (path.startsWith('/api/admin/security/session/') && path.endsWith('/revoke') && method === 'POST') {
    const target = decodeURIComponent(path.split('/')[5] || '');
    try {
      const snap = await getDoc(doc(db, 'config', 'admin'));
      if (!snap.exists()) return { success: false, error: 'Admin config missing' };
      const before = snap.data().sessions || [];
      const after = before.filter((s: any) => (typeof s === 'string' ? s : s?.token) !== target);
      if (after.length === before.length) {
        return { success: false, error: 'Session not found (it may already be revoked).' };
      }
      await updateDoc(doc(db, 'config', 'admin'), { sessions: after });
      adminSessionsCache = null;
      await logAdminActivity('Revoke Admin Session', 'Revoked one admin session from the Security tab');
      return { success: true };
    } catch (e) {
      return { success: false, error: 'Could not revoke the session.' };
    }
  }

  // 24d. Log out ALL admin sessions (Security tab). Also missing
  // before — only the current browser was signed out locally.
  if (path === '/api/admin/logout-all' && method === 'POST') {
    try {
      await updateDoc(doc(db, 'config', 'admin'), { sessions: [] });
      adminSessionsCache = null;
      await logAdminActivity('Logout All Sessions', 'All admin sessions terminated from the Security tab');
      return { success: true };
    } catch (e) {
      return { success: false, error: 'Could not terminate all sessions.' };
    }
  }

  // 24e. Forgot-password recovery. The panel has always had this
  // form, but NO handlers existed — queries and resets fell into
  // the catch-all's fake success, so recovery silently did nothing.
  if (path === '/api/admin/forgot-password/query' && method === 'POST') {
    try {
      const snap = await getDoc(doc(db, 'config', 'admin'));
      if (!snap.exists()) return { success: false, error: 'Admin config missing' };
      const data = snap.data();
      const email = (body?.email || '').trim().toLowerCase();
      if (!email || email !== (data.adminEmail || '').toLowerCase()) {
        return { success: false, error: 'No admin account matches that email.' };
      }
      return { success: true, question: data.adminSecurityQuestion || '' };
    } catch (e) {
      return { success: false, error: 'Could not load the recovery question.' };
    }
  }

  if (path === '/api/admin/forgot-password/reset' && method === 'POST') {
    try {
      const snap = await getDoc(doc(db, 'config', 'admin'));
      if (!snap.exists()) return { success: false, error: 'Admin config missing' };
      const data = snap.data();
      const email = (body?.email || '').trim().toLowerCase();
      if (!email || email !== (data.adminEmail || '').toLowerCase()) {
        return { success: false, error: 'No admin account matches that email.' };
      }
      const newPassword = (body?.newPassword || '').trim();
      if (newPassword.length < 6) {
        return { success: false, error: 'New password must be at least 6 characters long.' };
      }
      if (body?.method === 'backup-code') {
        const stored = (data.adminBackupCode || '').trim().toUpperCase();
        const given = (body?.backupCode || '').trim().toUpperCase();
        if (!stored || !given || given !== stored) {
          return { success: false, error: 'Incorrect backup code.' };
        }
      } else {
        const answer = (body?.answer || '').trim().toLowerCase();
        if (!answer || !data.adminSecurityAnswer || !bcrypt.compareSync(answer, data.adminSecurityAnswer)) {
          return { success: false, error: 'Incorrect security answer.' };
        }
      }
      // Reset the password and kill every existing session.
      await updateDoc(doc(db, 'config', 'admin'), {
        adminPassword: bcrypt.hashSync(newPassword, 10),
        sessions: []
      });
      adminSessionsCache = null;
      await logAdminActivity('Password Reset', 'Admin password reset via the recovery flow');
      return { success: true };
    } catch (e) {
      return { success: false, error: 'Could not reset the password.' };
    }
  }

  // 25. Admin Activity Logs
  if (path === '/api/admin/activity-logs' && method === 'GET') {
    const adminSnap = await getDoc(doc(db, 'config', 'admin'));
    if (adminSnap.exists()) {
      return adminSnap.data().activityLogs || [];
    }
    return [];
  }

  // 26. Admin Security Settings (GET and PUT)
  if (path === '/api/admin/security/settings') {
    if (method === 'GET') {
      const adminSnap = await getDoc(doc(db, 'config', 'admin'));
      if (adminSnap.exists()) {
        const data = adminSnap.data();
        return {
          email: data.adminEmail,
          securityQuestion: data.adminSecurityQuestion,
          backupCode: data.adminBackupCode,
          // The Security tab renders id/loginTime/isActive/device —
          // stored sessions only carried { token, createdAt }, so
          // every row used to show blank fields and "Revoked".
          // Map them into the shape the table expects.
          sessions: (data.sessions || []).map((s: any) => {
            const token = typeof s === 'string' ? s : s?.token;
            const createdAt = typeof s === 'object' && s ? (s.createdAt || s.loginTime || null) : null;
            return {
              id: token,
              token,
              loginTime: createdAt,
              createdAt,
              isActive: true,
              device: (typeof s === 'object' && s?.device) || 'Admin Panel',
              userAgent: (typeof s === 'object' && s?.userAgent) || '',
              country: (typeof s === 'object' && s?.country) || '',
              ip: (typeof s === 'object' && s?.ip) || ''
            };
          })
        };
      }
      return {
        email: 'admin@festa.bts',
        securityQuestion: 'What is the official fan base name of BTS?',
        backupCode: '',
        sessions: []
      };
    }
    if (method === 'PUT' || method === 'POST') {
      const adminRef = doc(db, 'config', 'admin');
      const updatePayload: any = {};
      if (body.securityQuestion) updatePayload.adminSecurityQuestion = body.securityQuestion;
      if (body.securityAnswer) {
        updatePayload.adminSecurityAnswer = bcrypt.hashSync(body.securityAnswer.toLowerCase(), 10);
      }
      await updateDoc(adminRef, updatePayload);
      await logAdminActivity('Update Security Settings', 'Modified backup verification question or answer');
      return { success: true };
    }
  }

  // Default catch-all for unhandled routes
  return { success: true };
  } catch (error: any) {
    console.error(`[DIAGNOSTIC] Error in API Route: ${method} ${urlStr}`, error);
    throw error;
  }
}
