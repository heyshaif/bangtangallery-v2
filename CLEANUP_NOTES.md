# Bangtan Gallery — Cleanup Notes (2026-11-03)

This is the cleaned copy of the uploaded `bangtan-gallery_1_ohth.zip`.
**No site code was changed** — every file under `src/`, `index.html`, and all
Firebase rules/configs are byte-for-byte identical to the upload, so the site
looks and works exactly the same. Only junk around the code was removed:

## Removed (junk / duplicates)
- `.aistudio/` — Google AI Studio internal planning artifacts, not part of the site.
- `assets/` — contained only an AI Studio `.gitignore` leftover.
- `metadata.json` — AI Studio project descriptor; nothing in the site or build uses it.
- `bun.lock` — empty (0-byte) lockfile that conflicted with the real `package-lock.json`.
- `scripts/generate-spa-routes.js` — duplicate; the build uses `generate-spa-routes.ts`.
- `public/audio/sample_track.mp3` — byte-identical duplicate of
  `public/audio/sample_bts_chime.wav` and not referenced anywhere in the code.

## Changed (cosmetic only)
- `package.json` name: `react-example` → `bangtan-gallery`.

## Kept on purpose
- All deploy configs (`firebase.json`, `vercel.json`, `render.yaml`,
  `public/.htaccess`, `public/_redirects`) — removing one could break a deploy path.
- `firebase-blueprint.json` — documents the Firestore data structure; useful reference.
- `firebase-applet-config.json` — the live Firebase web config the site connects with.

## Verified after cleanup
- `npm install` — OK
- `npm run build` — OK (Vite build + SPA route generation, incl. 3 pre-rendered news pages)
- Served the production build locally: home page, a news article route, and both
  referenced audio files (`dynamite_preview.wav`, `sample_bts_chime.wav`) all returned 200.

## Run it
```bash
npm install
npm run dev      # local dev server on port 3000
npm run build    # production build into dist/
```
The `dist/` folder in this copy is the ready-to-deploy production build.

## Fix applied 2026-11-03 — REAL video uploads (Firebase Storage)

The Admin Panel's video uploader previously only *looked* real. Its progress
bar was simulated (timers and invented speeds), the file was stored only in
the uploader's own browser (IndexedDB), and it returned a fake `r2://`
reference — no video ever reached a server, so no visitor could watch it.

`uploadVideoWithProgress` in `src/utils/mediaStore.ts` now performs a real
Firebase Storage resumable upload (`uploadBytesResumable`):

- Progress, speed and ETA are measured from real `bytesTransferred`.
- Files are stored under `videos/` in the project's Firebase Storage bucket
  and the returned URL is the public download URL, so published videos play
  for every visitor on any device.
- Multi-GB files (2-3 GB) are supported by the resumable protocol, subject to
  project quota: the free Spark plan holds **5 GB total**, so one or two
  2-3 GB videos nearly fill it; Blaze is needed for a large library.
- `storage.rules` requires a signed-in user for writes, which matches the
  Admin Panel's Firebase Auth login. Signed-out uploads now fail with a clear
  error message instead of a fake success.
- The local IndexedDB record now stores metadata only (no multi-GB blob copy).

Verified: `npm run build` passes and the shipped bundle contains the new
upload code; the built site serves correctly. A live upload to the Firebase
project was not testable from the build environment (it needs the admin's
Firebase Auth sign-in on the deployed site) — the first upload from the
Admin Panel is the live test.

Note: the *audio* uploader (`uploadAudioWithProgress`) still uses the older
local-first pattern with a backend fallback; only the video path was changed.

## Fix applied 2026-11-03 — admin posts/uploads kept disappearing

Root causes found in `src/firebaseController.ts` (all verified in code):

1. **A 4-second race sabotaged every storage upload.** All three upload
   handlers raced `uploadBytes` against a 4 s timer. Real uploads usually
   "timed out", so files silently fell back to giant base64 strings — or, for
   audio, to a made-up `/audio/<filename>` URL for a file that exists on no
   server.
2. **Silent save failures.** Base64 files were embedded in the single shared
   `config/published` / `config/draft` Firestore documents. Once a document
   passed Firestore's 1 MiB limit, every save failed — but the cache-first
   wrappers swallowed the error and the UI still said "saved/published", so
   posts lived only in the admin's browser cache and then vanished.
3. **Media library self-trimmed to 15 items.** Each new admin upload sliced
   `adminMedia` to the newest 15, silently deleting older uploads.
4. **A legacy cleanup could wipe all videos.** `ensureSeeded()` deleted the
   entire `videos` array in Firestore from any browser missing a localStorage
   flag if a video had id `vid1` or videoId `gdZLi9oWNZg`.

Fixes applied:

- Removed all three 4-second `Promise.race` timeouts; uploads now await the
  real Firebase Storage result. Large files that genuinely fail now throw a
  clear error instead of storing base64 or a fake `/audio/` path (small
  files keep a safe embedded fallback; the public gallery uploader keeps a
  bounded fallback within Firestore rule limits).
- Removed the 15-item media trim.
- Removed the legacy videos-wipe blocks and the flag mechanism.
- Draft save and Publish now write to Firestore directly and **surface**
  failures (HTTP 500 with the real reason) instead of fake success — the
  Admin Panel's existing error handling shows the message.
- Stored media URLs are never rewritten to non-existent paths.

**Deployment required:** push this code to GitHub so Render redeploys
`bangtangallery.online`. Already-lost posts cannot be recovered by code (the
failed writes never reached Firestore). If the first publish after deploy
reports a document-size error, the old published config is already over the
1 MiB limit: re-upload the heavy posts' images (they now go to Storage as
lightweight URLs) or delete the heaviest old posts, then publish again.

Verified: `npm run build` passes; the shipped bundle contains the new error
paths and no `Storage timeout` code remains. A live Firestore write test was
not possible from the build environment (requires the project's sign-in).

## Fix applied 2026-11-03 — traffic quota (free-plan) survival: Layer 1 + 2

Problem (as clarified by the owner): with heavy traffic (~20,000 visitors)
the free Firebase quotas run out — Firestore allows 50,000 reads/day and
Firebase Storage about 1 GB/day of downloads. When a quota dies, the site
falls back to stale cached/default content, so everything uploaded from the
Admin Panel appears to vanish, while assets baked into the code (deployed
via VS Code/GitHub/Render) remain. This is a quota problem, separate from
the data-loss bugs fixed earlier the same day.

**Layer 1 — read & bandwidth diet (active immediately, no setup):**
- `ensureSeeded()` no longer runs its full multi-document seeding check in
  every visitor's browser. Non-admin browsers take a fast path that only
  keeps the published config fresh; the full check runs for signed-in
  admins, at first-run bootstrap, plus a once-per-session admin seed guard
  (`ensureAdminSeeded`).
- `GET /api/config/published` now serves a 2-minute in-memory/localStorage
  cache (`rememberPublished`/`getFreshPublishedCache`) instead of a
  Firestore read on every component request. Publish updates the cache.
- Large photos are downscaled in the browser before storage
  (`compressImageBlobIfLarge`: max 1600px, re-encoded, only if >500 KB),
  cutting typical phone photos from 3-6 MB to ~200-400 KB — the same daily
  download quota serves roughly 10x more image views.

**Layer 2 — Cloudinary for images (code ready, needs the owner's free
account values):**
- New `src/config/media.ts`: fill `CLOUDINARY_CLOUD_NAME` and
  `CLOUDINARY_UPLOAD_PRESET` (unsigned preset) or set the matching
  `VITE_CLOUDINARY_*` env vars. Cloudinary's free plan: 25 GB storage +
  25 GB bandwidth/month, no card required.
- All three image upload handlers try Cloudinary first (after compression)
  and automatically fall back to Firebase Storage when Cloudinary is not
  configured or fails. Audio and video are unchanged (Firebase/YouTube).
- Images already stored in Firebase keep working; only new uploads move.

**Owner's remaining steps:** create the free Cloudinary account, create an
unsigned upload preset, put the two values in `src/config/media.ts`, then
push to GitHub so Render redeploys.

Verified: `npm run build` passes; the shipped bundle contains the
Cloudinary endpoint, the visitor fast-path, and the published-cache logic.
Live quota behaviour can only be observed on the deployed site.

## Fix applied 2026-11-03 — all fake/stock "AI" pictures replaced with real BTS photos

Audit found no local image files; all imagery was remote. The fake pictures
were **Unsplash stock photos presented as BTS content** (43 references):
generic concert/DJ/stock shots used as song covers for 17 tracks, gallery
"meme" pictures, concert covers, Generate-Pic studio presets, and —
worst — stock photos labelled as specific members ("Jung Kook", "V",
"Jimin", "RM") in the studio's bias picker. Also, gallery items gal1–gal12
all showed the same White House press photo under 12 different false titles,
and two news covers were unlicensed Pinterest hotlinks.

Replacements — every one a **real, CC-licensed BTS photograph from
Wikimedia Commons** (the same source as the member portraits, which were
already real):
- Track covers: real concert photos matched to songs where possible —
  "Fake Love" and "Spring Day" use actual live photos of those songs;
  solo tracks use the member's real portrait or live photo.
- Gallery: each item now shows the photo its title describes (Wembley
  purple ocean, "Fire" in São Paulo, first Daesang 2016, MelOn 2018,
  Jung Kook's "Euphoria" at Rose Bowl…) and member items use their real
  portraits; false titles were corrected to honest captions.
- Generate-Pic studio: presets and member picker now use the real member
  portraits and real concert photos.
- Concert covers, news covers, OG-image defaults and admin fallbacks:
  real group/concert photos; Pinterest hotlinks removed.

Photo URLs use Wikimedia Commons' `Special:FilePath` service (redirects to
the official thumbnail CDN). The mechanism was verified in a live browser:
the Wembley concert photo loads at 1280×720. Licenses are CC BY — the
Commons file pages credit the photographers.

Verified: zero `images.unsplash.com` and zero `i.pinimg.com` references
remain in the source; `npm run build` passes and the pre-rendered news
pages now carry the real Wikimedia covers.

Not changed (already real photos, only their seed labels are decorative):
the admin media seed names and the seeded fan-art entries, which use the
White House group photo — the owner can replace those from the Admin Panel.

## Fix applied 2026-11-03 — Live Stream section now does REAL live streaming

Before: the section was a simulation. It booted as a permanently "live"
third-party VdoCipher stream with invented statistics (3,420 viewers,
68,420 views, started 45 minutes ago — all hardcoded), the HLS player fell
back to a non-existent `/live/stream.m3u8` that retried forever, and the
admin "Start Live Stream" button called a `simulate_publish` endpoint that
flipped a flag, invented 120–170 random viewers, and toasted "RTSP/RTMP
Simulated Successfully". No real stream could ever play.

Now (real flow, free): the admin starts the broadcast on YouTube (YouTube
hosts it free — this static site has no streaming server of its own, so
OBS/RTMP keys were never usable here), pastes the live link / embed code /
.m3u8 URL in Admin Panel → Live Streaming, and presses Go Live. The site
saves it to the live config and the section plays the real stream:
YouTube/Twitch/Kick/Vimeo links are converted to proper embeds
(`src/utils/streamEmbed.ts`), .m3u8 plays through the HLS engine, and the
Firestore live chat already worked and is unchanged.

Changes:
- `LiveStreamSection`: honest initial state (offline, no source, zeroed
  stats); HLS engine no longer falls back to the dead local file; player
  only uses the HLS branch for real .m3u8 sources; dead simulate handler
  removed.
- `AdminPanel`: "Start/Stop Live Stream" now performs a real publish of
  the pasted source (and refuses to go live with no source); added a
  step-by-step "How to Go Live — Free, with YouTube Live" guide in the tab.
- `firebaseController`: live-status defaults no longer inject the
  third-party stream, fake RTMP/WHIP server URLs, or invented viewer
  numbers; `simulate_publish` no longer fabricates viewers; telemetry now
  reports the actual source type (YouTube Live / HLS / Embedded).

Verified: build passes; no UI path calls the simulate endpoint anymore.
The first real test is on the deployed site: paste a YouTube Live link in
the admin tab and press Start — it should appear in the section at once.

## Change applied 2026-11-03 — gallery download gate + Admin Panel split into its own app

**Gallery preview & downloads.** The gallery already had a full-screen
viewer (click a photo → preview, ✕ close, prev/next). What was missing is
that downloads were open to everyone. Now they are the admin's choice:
Admin Panel → Gallery tab → "Gallery Image Downloads" switch (stored as
`galleryDownloadsEnabled` in the site config, applied on Publish).
Default OFF: visitors can view but see no download button anywhere; ON:
the download button appears on the card hover and in the preview.

**Admin Panel is a separate app now.** Before, the panel lived inside the
public website: it opened at /admin or #admin, or by triple-clicking the
footer copyright line, and its ~13k lines shipped in the public bundle.
Now the build produces two apps from the same codebase:
- `index.html` — the public website. AdminPanel import, the /admin and
  #admin triggers, and the 3-tap entry are all removed; the public JS
  bundle dropped from ~2.6 MB to ~1.2 MB and contains no admin code
  (verified by bundle inspection — admin-only strings exist only in the
  admin bundle, which the public page never loads).
- `admin.html` — the standalone Admin Panel (new entry `src/admin-main.tsx`
  + `src/AdminApp.tsx`), with no ad scripts and a noindex tag. Routing:
  `render.yaml` and `public/_redirects` rewrite /admin → /admin.html, so
  the panel lives at bangtangallery.online/admin.

Both apps share the same client-side API layer (`src/apiPatch.ts`,
extracted unchanged from main.tsx) and the same Firebase backend, so the
panel stays fully connected: publish in the panel and the website updates
exactly as before. The admin login is unchanged (Firebase Auth).

Verified: `npm run build` passes with both entries; local preview serves
/ (site) and /admin.html (panel) with HTTP 200.

Note: the earlier single-file downloadable preview predates this change
and no longer matches the site structure; check this version after
deploying to Render.

## Change applied 2026-11-03 — owner's own member photos (from Pinterest), self-hosted

The owner supplied 7 Pinterest pins (pin.it links), one portrait per
member, all from the same dark editorial shoot, and chose the
download-into-the-project option. Each pin was resolved to its original
image, identified by member, lightly normalised (re-encoded JPEG q88,
metadata stripped), and saved self-hosted at:
`public/images/members/{rm,jin,suga,j-hope,jimin,v,jung-kook}.jpg`
(38–53 KB each, ~736px). Mapping (pin order): 1 RM, 2 Jung Kook,
3 Jin, 4 SUGA, 5 j-hope, 6 Jimin, 7 V.

`MEMBERS[].portraitUrl` in `src/data/btsData.ts` now points at the local
files — these are the website's member profiles (Members section and
everywhere the profile data is used), not Weverse.

Because the live site reads members from Firestore (seeded earlier with
the old Wikimedia portrait URLs), a serve-time migration was added in
`src/firebaseController.ts` (`migrateMemberPhotos`): any stored config
whose member portraitUrl exactly matches one of the 7 old hotlinks is
served with the new local file instead. Visitors and the admin panel
therefore show the new portraits immediately on deploy, and the paths
become permanent in Firestore the next time the admin publishes. Custom
portraits uploaded by the admin never match and are untouched.

Left unchanged on purpose: the same members' faces in the Generate-Pic
studio picker, solo track covers, and solo gallery items still use the
previous real (Wikimedia) photos — different features from the profiles;
they can be swapped the same way on request.

Verified: build passes; all 7 files are in dist and served with
HTTP 200 as image/jpeg.

## Change applied 2026-11-03 — link-sharing cover set to the owner's group photo

The owner supplied a BTS group photo (all seven in suits, dark red/black)
to be the cover shown whenever the site link is shared. It was processed
to the Open Graph standard size (1200×630, center-cropped protecting the
heads) and saved self-hosted at `public/images/og-cover.jpg`.

Set as the share image everywhere a site-level cover is used:
`index.html` (og:image, og:image:secure_url, twitter:image, image_src,
JSON-LD primary image, and the width/height tags), the default OG image
in `src/utils/seoHtmlInjector.ts`, the /news fallback in `vite.config.ts`
(this one still pointed at an old Pinterest hotlink — now fixed), and
both defaults in `scripts/generate-spa-routes.ts`. News articles keep
their own covers. Absolute URL used:
https://bangtangallery.online/images/og-cover.jpg

Verified: build passes; the built pages carry the new og:image and the
file serves with HTTP 200. Note for the owner: sharing apps cache link
previews, so the old cover can appear for a while after deploy; the new
one takes over as caches refresh.

## Change applied 2026-11-03 — share cover replaced with the press-conference group photo

The owner replaced the link-sharing cover with a second group photo
(BTS at a press table with microphones). Processed the same way
(1200×630, faces verified intact after the crop) and saved as
`public/images/og-cover-2.jpg`; the previous og-cover.jpg was removed.
A new filename was used on purpose: sharing apps cache previews by URL,
so the new address makes WhatsApp/Facebook fetch the new cover fresh
instead of reusing the cached first one. All 10 references were updated
(index.html ×6, seoHtmlInjector ×1, vite.config ×1, generate-spa-routes
×2). The same tags are what Google reads for the image shown beside the
site in search results; Google applies it on its own re-crawl schedule.
Verified: build passes; og:image points at the new file and it serves
with HTTP 200.

## Changes applied 2026-11-04 — owner's six fixes (music, voting, gallery, memes, visitors)

Reported from the live site with screenshots: the Music page showed two
players at once, the page was not responsive, custom music from the
admin did not reach visitors, voting events showed no details, gallery
pictures would not open, a separate Memes page existed, and the admin
showed no real visitor count.

1. Music — one player only (MusicSection.tsx, AudioPlayerContext.tsx,
   GlobalMiniPlayer.tsx): every track click/play button now goes through
   a single activateTrack() path. A Spotify track plays only in the
   player card — the floating audio bar pauses and hides (new
   spotifyPanelActive flag in the audio context). An uploaded-audio
   track plays only in the floating bar and clears the card. The third
   player (the per-row inline Spotify embed + its Embed toggle) was
   removed. Responsive: the player card is sticky only on desktop
   (lg:sticky) and stacks full-width on mobile, the grid gained bottom
   padding so the floating bar never covers content.
2. Custom music from the admin: the Digital Track editor's audio
   uploader (AdminAudioUploadManager → /api/upload/audio) already lands
   in the upload handler fixed on 2026-11-03, so an MP3 uploaded in
   Admin → Music → Digital Tracks is stored as a real file URL and
   plays for every visitor after Publish. No code change was needed
   beyond the music-page playback fix above.
3. Voting (VotingCenterSection.tsx): clicking an event's cover or
   title, or the new "👁 View Details" button, opens a details view
   with the full description, platform, start/end dates, a Vote Now
   link and the Submit Vote action in one place.
4. Gallery (GallerySection.tsx): the lightbox no longer renders
   through framer-motion's AnimatePresence (a fragile portal pattern
   that could swallow the preview) — it mounts directly, and a
   floating ✕ close button was added at the top-right so the preview
   can always be closed on phones.
5. Memes removed as a page: src/components/MemesSection.tsx deleted,
   its App import removed, and /memes now routes to Gallery with the
   'Memes' category preselected. Memes live on as a Gallery category:
   the gallery upload form's category list already includes 'Memes',
   and the seeded meme items already carry category 'Memes'.
6. Real visitor counter (firebaseController.ts): the existing
   once-per-session POST /api/stats/view (already called by
   BackendContext) now increments a Firestore `live_views` field, and
   GET /api/stats reports totalViews = 51,456 + live_views — the
   owner's real historical total as the base, counting up live. The
   Admin Panel's "Cumulative Page Views" card shows this number.

Verified: production build passes; the built bundles contain the new
counter, the details view and the single-player flag; home and admin
pages serve HTTP 200. Takes effect on bangtangallery.online after the
owner pushes this zip to GitHub and Render redeploys.

## Changes applied 2026-11-05 — moderation flow, live stream, admin cleanup

Reported with screenshots: visitors could see/use delete on Videos;
pending items in the admin could not be rejected or published; a live
embed set in the admin appeared once on the site then vanished; the
concert cover upload stuck on "Uploading image asset..."; the game-era
Audio & Sound CMS and 3D Showcase admin sections were unwanted; the
Visual Page Editor rendered garbled on narrower screens.

1. Real moderation for submissions (firebaseController.ts): the auth
   check treated every browser as an admin (`|| isClientEnvironment`),
   so public submission lists leaked everything and the video
   user-action endpoint (delete / clear-all / set-featured) executed
   for anyone. isAuthenticated is now real (Firebase Auth user or a
   stored admin token), and both user-action endpoints refuse
   management actions without it. Video and music submissions are born
   'pending' and are no longer instantly copied into the live config;
   approve adds them once (reusing the submission id, deduped), and
   reject now also scrubs any live copy from draft+published (older
   auto-published leaks included, matched by id or URL). Voting
   proposals already used the pending flow and were left as-is.
2. Public Videos page (YouTubeClone.tsx): the per-video delete button,
   its confirmation modal, the "Clear All" wipe-all button and the
   featured/delete helpers were removed — visitors can submit and
   watch, nothing more. Deletion lives only in the Admin Panel.
3. Live stream vanishing (firebaseController.ts +
   LiveStreamSection.tsx): /api/admin/live/update (and
   simulate_publish) now mirror the merged stream into the draft
   config as well as the published one, and the public section no
   longer listens to the published-config mirror — config/liveStream
   is the single source of truth, so the two snapshots can't race the
   player back offline after it appears.
4. Concert cover upload: the SmartImageInput → /api/admin/media/upload
   → Firebase Storage path was verified correct; all three Storage
   upload sites in the controller now go through
   uploadBytesWithTimeout (60s), so a stalled network await ends in
   the existing clear error/fallback instead of hanging on
   "Uploading image asset..." forever.
5. Admin Panel: the 'Audio & Sound CMS' (AudioControl) and '3D Media
   Showcase' (Showcase) tabs were removed completely — sidebar
   entries, page blocks, and their save-mapping branches. Site
   content/data for showcase & trending is untouched; the Trending
   editor happened to live inside the Showcase tab, so it went with
   it (flagged to the owner).
6. Visual Page Editor (VisualWebsiteEditor.tsx): below the xl
   breakpoint the preview and the 380px editor panel now stack
   vertically (panel full-width under the preview) instead of the
   preview being crushed into a garbled sliver; the header wraps.

Verified: production build passes; bundles contain the new auth gate
and timeout guard and none of the removed tabs/buttons; home and
admin pages serve HTTP 200. Takes effect after the owner pushes this
zip to GitHub and Render redeploys.

## Changes applied 2026-11-05 — gallery upload spinner, live caption, heading sizes

1. Gallery uploads stuck on "loading" (GallerySection.tsx,
   BackendContext.tsx, firebaseController.ts): the submit chain could
   pend forever — the controller's Firestore media write has no settle
   guarantee on slow/blocked connections, BackendContext.uploadMedia
   awaited a full refreshData() before returning, and the form awaited
   all of it. Fixes: the media write is raced against 15s (the item is
   already in the local cache and is returned as saved); uploadMedia
   now refreshes in the background (8s bound) instead of blocking the
   submit; the form races the whole upload against 45s and ends the
   spinner with a clear message if the network stalls.
2. Live Stream page (LiveStreamSection.tsx): the broadcast caption
   card (live badge, stream title, description, chat/uptime stats)
   moved from under the player to directly under the page header —
   above the player — and restyled as a prettier gradient card with a
   gradient headline.
3. Page headings shrunk one size step across the site, per the
   owner's screenshot of the oversized Voting Center title: Voting
   Center, Music, News, Countdown, Member Profile, Concert Replays,
   Gallery, Generate Pic, Timeline, Events, Downloads, FAQ, Contact,
   Feedback, Settings, and the Live Stream header.

Verified: production build passes; home and admin serve HTTP 200.
Takes effect after the owner pushes this zip to GitHub and Render
redeploys.

## Changes applied 2026-11-05 — Telegram videos in Concert Replays

The owner asked for Telegram-hosted concert videos to play inside the
website's Concerts & Replays section when a Telegram link is pasted,
so the same video no longer has to be re-uploaded elsewhere. Telegram
has no direct file URL for post videos without the Bot API; the
supported route is Telegram's official post-embed widget, which
streams the video inline (public channels/groups only).

- New src/utils/telegramEmbed.ts: parseTelegramPost() recognizes
  public post links (t.me/<channel>/<postId>, also telegram.me and
  t.me/s/ preview links) and rejects private (t.me/c/...), invite
  (t.me/+...) and joinchat links, which Telegram cannot embed.
- New src/components/TelegramPostEmbed.tsx: loads the official
  telegram-widget.js with data-telegram-post, themed dark/purple,
  with an always-visible "watch it on Telegram" fallback link so the
  player never dead-ends if the widget is blocked.
- RecentConcertReplay.tsx: a Telegram videoUrl now renders the widget
  (before this, a t.me link fell into a <video> tag pointing at an
  HTML page and could never play); the player box drops its fixed
  16:9 crop for widget posts, which size themselves.
- AdminMediaUploaders.tsx (AdminConcertVideoManager): the embed field
  accepts a Telegram post link alongside YouTube — it keeps the
  original t.me link as the video URL, confirms with a toast, shows
  the widget in the preview frame, and the field's labels/hints now
  say so; existing concerts with a Telegram link open in embed mode.

Verified: production build passes; the widget loader is present in
the shared bundle chunk used by both apps; home and admin serve
HTTP 200. Takes effect after the owner pushes this zip to GitHub and
Render redeploys.

## Changes applied 2026-11-05 — working white mode + real photo logo

1. Light/white mode (src/index.css): the theme toggle only restyled
   the app shell (header/sidebar) while every section hardcoded dark
   panels and white text, so "white mode" was unreadable inside the
   pages. A translation layer of .light-scoped overrides now converts
   the recurring dark palette site-wide: near-black purple surfaces
   become white cards, purple-950 panels become light lavender,
   white/pale text becomes dark (#211335 family), muted grays/purples
   darken to readable tones, hairline white borders become soft dark
   lines, and placeholders darken. Solid/gradient brand buttons and
   badges keep white text; media players and image scrims stay dark.
   The toggle itself (header sun/moon + Settings preferences) already
   existed and now actually works everywhere.
2. Logo/icons: the favicon was a third-party icons8 hotlink (both in
   index.html and as seo.faviconUrl in the site config). It is
   replaced everywhere by the owner's own BTS group photo — the same
   press-conference image shown beside shared links (og-cover-2.jpg) —
   center-cropped square as public/images/logo-bts.jpg (purple-styled
   in place). Set as favicon + apple-touch-icon in index.html,
   admin.html and public/404.html; the config default faviconUrl now
   points to it, and a serve-time migration rewrites any stored
   icons8 faviconUrl to it so the live config cannot resurrect the old
   icon. Brand marks that used the ⟭⟬⁷ glyph — the site header logo
   box, the admin login brand and the admin top bar — now show the
   photo in a purple ring/frame. The glyph remains only where it is
   written text (quotes, labels, song/template names), not an icon.

Verified: production build passes; logo file ships in dist and
serves HTTP 200; the light-mode rules are present in the built CSS;
home and admin serve HTTP 200. Takes effect after the owner pushes
this zip to GitHub and Render redeploys.

## Correction applied 2026-11-05 — favicon stays, only the in-site logo changed

The owner clarified the previous change: the favicon — the icon shown
beside the website's link (the "earth icon" in their browser) — must
stay exactly as it was; only the BTS logo INSIDE the website (the
glyph mark in the header, circled red in their screenshot) becomes
the real group photo. Accordingly, all favicon changes from the
previous entry were reverted: index.html, admin.html and
public/404.html once again use the original icons8 favicon links, the
config default faviconUrl is the original icons8 URL, and the
serve-time favicon migration was removed. What remains from the
previous entry: the light-mode translation layer (unchanged), and
the in-website brand marks — site header, admin login, admin top
bar — showing public/images/logo-bts.jpg (the group photo) in a
purple ring/frame instead of the ⟭⟬⁷ glyph.

Verified: production build passes; dist/index.html carries the
original icons8 favicon again; the logo photo still ships and serves
HTTP 200.

## Owner round 2026-11-05 (batch 8): logo, video queue, vote proofs, live caption, light mode 2, Telegram note

- Logo: the in-website brand marks (site header, admin login, admin
  top bar) now use the owner's supplied purple BTS logo image
  (public/images/bts-logo.png) instead of the group photo; the photo
  file was removed. Favicon untouched, as corrected before.
- Video curation queue: the Admin Panel inbox listed EVERY submission
  forever (no status filter), so Approve/Reject looked broken — the
  pitch never left the queue. The queue now shows only pending items,
  the buttons verify the server's real success flag, remove the pitch
  from the queue instantly on success, and surface the server's error
  text when an action truly fails.
- Vote proofs (new): the Cast Verified Vote modal was posting to
  /api/voting/ballot, which had NO handler — votes were never recorded
  anywhere. Now: real POST /api/voting/ballot storing ballots in a
  vote_ballots Firestore collection, and GET /api/voting/proofs. The
  modal asks (top to bottom) for the voter's X username, voter
  username, full name, country (dropdown) and a vote screenshot
  (compressed in the browser to fit the database record). The Voting
  Center shows a public "ARMY Vote Proofs — by Country" board with
  per-country counts, bars and the latest proof thumbnails. The owner
  can switch the whole proof system ON/OFF in Admin Panel -> Voting
  Center CMS (applies on Publish; default ON).
- Live caption: the big caption card above the player is removed. The
  caption is now simple text overlaid on the video itself while live
  (LIVE badge + title + one-line description, text shadow, no
  background box), in both the embed and HLS players.
- Light mode round 2: dark gradient surfaces (voting header card,
  news hero cards) are flattened to white in .light (image scrims,
  which are absolutely positioned, are untouched; brand button
  gradients keep their colors), and text over the home featured-news
  photo keeps its white color via an .on-media marker.
- Telegram: added an in-component note — when Telegram shows
  "Media is too big", that is Telegram's own web-embed size limit for
  large files (e.g. a full 27-minute live); the post then has to be
  watched in Telegram via the link under the embed. No website code
  can override Telegram's limit.

Verified: production build passes; bundles contain the ballot/proofs
endpoints, the proof board and the admin toggle; the old caption card
markup is gone; home/admin serve HTTP 200 and the new logo serves.

## Owner round 2026-11-05 (batch 9): live layout order, bias emojis, one music player, gallery share links

- Top spacing: the content wrapper's mobile top padding was cut and
  section roots tightened, so pages no longer open with a big empty
  band under the header.
- Live Stream page order is now: video -> caption -> Telegram button
  -> chat -> ad. The caption is plain text UNDER the player
  (YouTube-style, per the owner's reference screenshot) — the overlay
  caption from batch 8 was removed again in favour of this. The ad
  moved out of the player column to below the chat.
- Member bias emoji: new shared MemberEmojiPicker (RM 🐨, Jin 🐹,
  SUGA 🐱, j-hope 🐿️, Jimin 🐥, V 🐯, Jung Kook 🐰; choice remembered
  in localStorage). Wired into: live chat (picker over the input, the
  emoji replaces the generated avatar beside the name), gallery
  comments (picker over the comment box, emoji in the profile circle;
  threaded through BackendContext.submitComment and the controller's
  comment record), and video submissions (picker in the submit form,
  stored on the submission, carried through approval into the site
  video, shown beside "Submitted by" and in the admin inbox).
- Music: the separate Spotify player card is GONE. Every track —
  uploaded audio or Spotify — now plays in the single bottom player
  bar (its built-in Spotify mode shows the embed inside the bar).
  AudioPlayerContext was patched so Spotify-only tracks toggle
  play/pause state without touching the empty <audio> element, and
  GlobalMiniPlayer no longer hides for Spotify. The page header is
  now one simple line: "🎵 Enjoy your BANGTAN MUSIC".
- Gallery share links: the lightbox Copy Link button now copies
  bangtangallery.online/gallery/<photo-id> (it used to copy the raw
  image file URL). The app opens that exact photo in the viewer when
  the link is visited (/gallery/<id> or ?photo=<id>), and
  generate-spa-routes now pre-renders a page per built-in gallery
  photo with that photo as the link-preview image. Photos uploaded
  after a build open in the viewer too; their preview falls back to
  the site cover until the next deploy regenerates pages.

Verified: production build passes; /gallery/gal5 preview page
carries the photo as og:image; the old music hero and Spotify card
strings are absent from the bundles; the picker and simple header
are present; home/admin serve HTTP 200.

## Batch 10 — Videos page: 2-per-row cards on mobile (2026-11-05)

Owner request: on mobile the Concert Replay cards (and the videos
below them) showed one large card per row; they should sit 2 per row,
wrapping to the next row.

- RecentConcertReplay: cards grid is now grid-cols-2 on mobile
  (3 cols on desktop), tighter gaps, and the card internals were
  compacted for the narrow width — smaller padding, title
  (13px, 2-line clamp), description (11px, 2-line clamp), smaller
  quality/part/featured badges, stacked Watch/Download buttons with
  smaller text. Location truncates instead of pushing the date out.
- YouTubeClone (the video grid below the concerts on the Videos
  page): same change — grid-cols-2 on mobile (3 on desktop), tighter
  gaps, compact card body (smaller title/description, smaller play
  overlay button, platform badge, Era/date and By/Watch meta rows
  tightened so nothing overflows at half width).
- Desktop layout unchanged (3 columns, original sizes from sm up).

Verified: production build passes; both new grid classes are
present in the built public bundle.

## Batch 11 — Smooth site, header icon removed, Concert nav page (2026-11-05)

Owner requests: (1) make the whole site smooth with no lag, (2) remove
the round circle-with-lines icon shown beside the site title, (3) give
the Concert Replay section its own nav entry "Concert" with a share
link like bangtangallery.online/arirang_concert_reply.

- Icon removed: the custom circled "⊕"-style Sparkles icon
  (src/components/CustomSparkles.tsx) is deleted, along with every use
  of it — beside "BANGTAN GALLERY" in the header, the mobile drawer
  title, the footer badge, three spots in MemberProfileDetail, and two
  in AdminPanel (the Visual Page Editor nav item now uses the lucide
  Palette icon). The lucide star-shaped Sparkles used inside sections
  is a different icon and was left alone.
- Concert nav page: new "Concert" item in the nav (after Videos,
  Ticket icon). It renders RecentConcertReplay as a standalone page
  (new `standalone` prop drops the in-page top rule/offset). The URL
  for the tab is /arirang_concert_reply (aliases /concert, /concerts,
  /concert-replay also open it), the global search suggests it, and
  generate-spa-routes pre-renders /arirang_concert_reply with its own
  title/OG share metadata. The concert block also still appears on the
  Videos page, unchanged.
- Performance pass (no visual redesign):
  * All tab sections are now React.lazy code-split chunks (Music,
    Videos, Concert, Gallery, Live Stream, Voting, News, Events,
    Timeline, Downloads, FAQ, Contact, Feedback, Settings, Generate
    Pic, Member profiles, Play Game). The public main bundle dropped
    from ~1.2 MB to ~340 KB; a small spinner shows while a tab's chunk
    loads (Suspense around the content area).
  * Page-change transition no longer animates a full-screen blur
    filter (expensive on phones) — it is a short fade/slide now.
  * AuroraBackground: the cursor-halo rAF loop now stops when the halo
    reaches the cursor instead of running a 60fps setState loop
    forever; mousemove updates are coalesced per frame and skipped
    entirely on touch devices; floating particles cut 35 -> 12; the
    two giant blurred blobs no longer pulse (a pulsing 120px blur is
    one of the most expensive things a phone GPU can be asked to do).
  * Always-on header animations removed: pulsing nav icons, the two
    "ping" halo dots and the spinning clock icons in the header are
    static now (content-level badges unchanged).
  * Video card thumbnails and news card thumbnails now load lazily
    (loading="lazy", decoding="async").

Verified: production build passes; main bundle 340 KB with separate
chunks for YouTubeClone (28 KB) and RecentConcertReplay (13.7 KB);
dist/arirang_concert_reply serves with the concert share title; home,
concert route and admin all return HTTP 200; no CustomSparkles
references remain in src.

## Batch 12 — Header search actually works (2026-11-05)

Owner report: the search at the top did not work — searching anything
felt like it left the site / found nothing.

Root causes found in src/App.tsx:
- The mobile drawer search sat outside the desktop search container
  ref, while a document-level 'mousedown' listener hid the suggestion
  panel. On phones a tap fires mousedown before click, so the panel
  closed and swallowed the tap — results could never be tapped.
- The search index only covered members, the static album catalogue,
  static news and keyword shortcuts. Real site content — uploaded
  videos, concerts, gallery photos, events, FAQs, downloads, timeline
  entries, published news/tracks — was not searchable at all, so most
  searches returned nothing.
- There was no Enter/Search-key behaviour at all.

Fixes:
- Click-outside listener now treats anything inside a
  [data-search-root] (both search boxes and their panels) as inside,
  so suggestion taps register on mobile and desktop alike.
- Search index now covers the published config: members, albums and
  tracks, uploaded digital tracks, site videos by title, concert
  replays by title/location, gallery photos by title/category,
  events, timeline entries, FAQ questions, downloads, and published
  news. Result actions are deep: a member opens their profile, a news
  hit opens that exact article, a gallery hit opens the Gallery with
  that photo's category selected, a concert hit opens the Concert
  page. Suggestions cap raised 6 -> 8.
- Enter / keyboard Search key submits to the best in-site match via a
  form with preventDefault (no page reload, never an outside web
  search). Both inputs gained enterKeyHint="search"; the mobile input
  now also opens the panel on focus.
- When nothing matches, the panel now says so ("No results for … in
  the site. Try a member name, song, video or concert title.") instead
  of silently showing nothing.

Verified: production build passes; the built bundle contains the new
search root handling and the no-results message; home serves HTTP 200.

## Batch 13 — Download icon on every gallery picture (2026-11-05)

Owner request: put a download icon on the gallery images; the picture
shown is the picture that downloads.

What was wrong: a download button existed but (a) it rendered only
when the admin switch "Gallery Image Downloads" was ON (default OFF,
so in practice nobody saw it), and (b) on the cards it appeared only
on mouse hover — on phones there is no hover, so it was invisible.

Changes (src/components/GallerySection.tsx):
- Every gallery card now carries an always-visible round download
  icon at the image's top-right corner. Tapping it downloads exactly
  that picture (the existing fetch-to-blob save-as helper, with a
  new-tab fallback when a host blocks CORS fetch).
- Downloads are ON by default: the icons hide only when the published
  config explicitly sets galleryDownloadsEnabled to false, so the
  Admin Panel switch still works as an off switch.
- The saved filename now keeps the picture's real extension
  (jpg/png/webp) instead of always forcing .png.
- The full-screen viewer keeps its Download button (same behaviour),
  so the open picture can be saved from there too.

Verified: production build passes; the built Gallery chunk contains
the always-visible card download button and the new default-on gate.

## Batch 14 — Vote board to bottom, Live black-screen fix, Videos concert button (2026-11-05)

Owner requests: (1) the "ARMY Vote Proofs — by Country" board should
show at the BOTTOM of the Voting page, (2) the Live Stream page goes
black and shows nothing when opened — fix it, (3) on the Videos page
the concert replay cards should drop their per-card buttons for ONE
"WATCH CONCERT REPLY" button that leads to the Concert page.

1. Vote board moved (VotingCenterSection): the proofs board block now
   renders after the voting-events tab grids, at the bottom of the
   page, instead of directly under the header card.

2. Live Stream black screen — ROOT CAUSE FOUND AND FIXED: in
   LiveStreamSection.tsx a second hook (the bias-emoji useState) had
   been nested INSIDE the chatAuthorName useState initializer
   (introduced with the batch-9 emoji picker). Hooks may never be
   called inside another hook's initializer: the nested call consumed
   the wrong hook slot and corrupted hook order, so as soon as the
   stream status loaded and the component re-rendered, React threw
   and unmounted the whole tree — a black page. The bias-emoji state
   is now a normal top-level hook. Hardening: App.tsx gained a
   SectionErrorBoundary around the tab content (keyed by tab), so if
   any section ever throws again, the visitor sees a small "Tap to
   retry" card instead of a black page.

3. Videos-page concerts (RecentConcertReplay new `linkMode`, passed
   by YouTubeClone): cards no longer carry Watch/Download buttons;
   clicking a card — or the single gradient "Watch Concert Reply"
   button under the grid — navigates to the Concert page
   (/arirang_concert_reply via pushState + popstate, which App's
   routing handles). The standalone Concert page keeps its per-card
   Watch Now / Download buttons unchanged.

Verified: production build passes; the concert chunk contains the
"Watch Concert Reply" button; the main bundle contains the error
boundary fallback; source order confirms the vote board sits after
the tab grids; the Live hook nesting is gone; home serves HTTP 200.

## Batch 14 addendum — Videos page: cards gone, ONLY the button (2026-11-05)

Owner clarification: on the Videos page the concert CARDS themselves
should be removed — not just their buttons. RecentConcertReplay's
linkMode now returns early with a single full-width gradient
"WATCH CONCERT REPLY" button (which navigates to /arirang_concert_
reply); no header, no cards, no grid on the Videos page. The
standalone Concert page is unchanged, with per-card Watch Now /
Download buttons. This supersedes batch 14 item 3's card-keeping
version. Verified: production build passes and the button is in the
built concert chunk that the Videos page loads.

## Batch 15 — Member profile cover banners from the owner's links (2026-11-05)

The owner supplied 7 Pinterest image links as member profile covers.
Downloaded into the project (public/images/members/covers/, PIL
re-encode q88, metadata stripped) and set as each member's bannerUrl;
the serve-time migration (migrateMemberPhotos, extended) also swaps
the old seeded banner on the live config: any member whose bannerUrl
is still the seeded White House group photo is served their own cover,
keyed by member id.

IMPORTANT — link mix-up caught by inspecting the images: the link the
owner pasted for BOTH j-hope and SUGA is the same image, and that
image is SUGA's cover (it shows SUGA and reads "Welcome To suga
World"). It was assigned to SUGA only. All other links were verified
against their pictures (RM, Jin, V/Taehyung, Jung Kook, Jimin all
match their own "Welcome to … world" banners). j-hope's banner
therefore still uses the group photo; his migration entry and data
line stay ready for the correct link when the owner sends it.

Verified: production build passes; all six cover files are in dist/
images/members/covers/ and the migration ships in the built bundle.

## Batch 15 addendum — j-hope's cover received and added (2026-11-05)

The owner sent j-hope's correct cover link. Verified visually: it is
j-hope's own banner ("Welcome To Jhope world"). Saved as
public/images/members/covers/jhope.jpg, set as his bannerUrl, and his
entry added to MEMBER_BANNER_MIGRATION, so all 7 members now have
their own supplied cover banner. Build verified; all 7 covers ship in
dist/images/members/covers/.

## Batch 16 — Aesthetic Moments: RM (2026-11-05)

The owner began supplying per-member photos for each profile's
"Aesthetic Moments" grid (member.gallery). RM: 3 links sent, but the
3rd Pinterest file is dead (AccessDenied at 736x and originals — the
image was removed from Pinterest's CDN), so 2 photos were installed:
public/images/members/aesthetic/rm-1.jpg, rm-2.jpg (verified RM fan
edits), set as RM's gallery in btsData.ts. Every member's seeded
gallery was just the White House group photo twice, so the serve-time
migration gained MEMBER_GALLERY_MIGRATION (keyed by member id): a
member's gallery is replaced only while every entry is still the old
seeded group photo, so an admin-curated gallery is never overridden.
Other members will be added to the map as their links arrive.
Build verified; both files ship in dist/images/members/aesthetic/.

## Batch 16 addendum — Aesthetic Moments: Jimin + j-hope (2026-11-05)

Jimin: 3 links sent but links 2 and 3 were the SAME image, so 2
unique photos installed (aesthetic/jimin-1.jpg, jimin-2.jpg — both
verified Jimin). j-hope: 3 unique photos installed (jhope-1/2/3.jpg —
all verified j-hope). Data galleries updated for both.

Migration correction made in this batch: the seeded member galleries
were NOT uniformly the group photo — each member's seed was [their
old Wikimedia portrait URL, the group photo] (only RM and Jung Kook
had the group photo twice). The gallery migration now exact-matches
each member's original seeded pair (MEMBER_SEED_GALLERY_URLS) before
replacing, so it still fires on the live config and still never
overrides an admin-curated gallery. Build verified; 7 aesthetic files
now ship in dist (rm x2, jimin x2, jhope x3).

## Batch 16 addendum 2 — Aesthetic Moments: Jin, SUGA, V, Jung Kook (2026-11-05)

The owner sent pin.it short links for the remaining four members.
Resolved each pin page's og:image to its i.pinimg.com 736x file,
downloaded, visually verified every photo against its member, saved
self-hosted (PIL q88) and wired into data + MEMBER_GALLERY_MIGRATION:
- Jin: the same pin.it link was pasted twice, so only 1 unique photo
  (jin-1.jpg). Owner can send another for a second slot.
- SUGA: 2 (suga-1/2.jpg). V: 2 (v-1/2.jpg).
- Jung Kook: 4 (jungkook-1..4.jpg).
All 7 members now have owner-supplied Aesthetic Moments (16 photos
total in public/images/members/aesthetic/). Build verified; all 16
files ship in dist.

## Batch 17 — Real Instagram handles + new Solo Spotlight songs (2026-11-05)

Owner sent a screenshot of SUGA's Instagram following list (the real
handles) and asked: use these real Instagram usernames on the
profiles, drop the duplicate/dead links, and put each member's NEW
solo songs (2 each) in the Solo Performance Spotlight.

Instagram: the profile page builds socials from member data fields,
falling back to hardcoded defaults in MemberProfileDetail. Findings:
six members' default Instagram links already matched the screenshot
(@rkive, @jin, @agustd, @uarmyhope, @j.m, @thv), but Jung Kook had NO
Instagram entry at all (Spotify/TikTok/Weverse only). Fixes: Jung
Kook got an explicit social block with Instagram @mnijungkook first,
and btsData now carries instagramUrl/spotifyUrl/weverseUrl for all
seven members (plus tiktokUrl for Jung Kook) with exactly the real
values, so the data itself is correct too.

Solo Performance Spotlight (member.videoIds): the seeded pairs were
stale — spot-checks against YouTube's oEmbed showed most old IDs no
longer resolve. All fourteen slots were replaced with each member's
newest solo releases, every ID verified via YouTube oEmbed returning
the exact official title (HYBE LABELS / BANGTANTV):
RM: LOST! (kq6UVL3H6SI), Come back to me (NrfikKxF4Ps)
Jin: Don't Say You Love Me (o7BcyAd6rqg), Running Wild (uoHol5Dr_go)
SUGA: Haegeum (iy9qZR_OGa0), AMYGDALA (IX1dkYoLHVs)
j-hope: Killin' It Girl (q9leDzlNEaY), MONA LISA (ECqGCH1TfLY)
Jimin: Who (Av9DvtlJ9_M), Smeraldo Garden Marching Band (LIER2z3DBe8)
V: Winter Ahead (HAWYOuMGkK0), FRI(END)S (62peQdQv4uo)
Jung Kook: Standing Next to You (UNo0TG9LwwI), Never Let Go lyric
video (J_n4Ysi5iUM)
All 14 IDs are unique — no duplicates anywhere. The serve-time
migration gained MEMBER_VIDEO_MIGRATION with the same exact-match
guard (replaces only a member's untouched seeded pair), so the live
site's stored members get the new spotlight too.
Build verified; handles and IDs confirmed in the built bundles.

## Batch 18 — Weverse Profile cards on member pages (2026-11-05)

The owner sent one pin.it link per member ("Weverse profile pic add
koro and cover o"). Each pin resolved to a black-and-white portrait
of the correct member (all 7 visually verified). There was no
Weverse-profile UI on the member pages, so a new "Weverse Profile"
card section was built into MemberProfileDetail, placed before
Aesthetic Moments:
- Cover band: the member's own supplied cover banner (bannerUrl).
- Round profile picture: the new owner-supplied photo, self-hosted
  at public/images/members/weverse/<id>.jpg (PIL q88), stored on the
  member as the new optional field weversePicUrl.
- Mint "Weverse" badge, member name + emoji, "BTS · Artist on
  Weverse" caption, and an "Open on Weverse" button linking to the
  member's real Weverse artist page (member.weverseUrl, with the
  standard artist-slug fallback; j-hope's slug is j_hope).
The serve-time migration fills weversePicUrl from
MEMBER_WEVERSE_PIC_DEFAULTS whenever a stored member lacks it, so
the card appears on the live site without an admin re-publish; the
component also has the same fallback map. Build verified; all 7
photos ship in dist/images/members/weverse/.

## Batch 19 — Weverse post quick-add system (2026-11-05)

The owner asked whether new Weverse posts could auto-publish to the
site. They cannot: Weverse has no public API, embed, or feed, and
login-based scraping would break its terms and break constantly —
explained to the owner, who chose the manual quick-add instead.

Built:
- New config field `weverseFeed` (defaultWebsiteConfig, starts EMPTY
  — no invented sample posts) carried by the normal draft → publish
  flow.
- New admin component src/components/WeverseFeedQuickAdd.tsx,
  rendered at the top of Admin Panel → Weverse Posts CMS: member
  dropdown (7 + BTS Group), post date (defaults today), post text
  (paste), optional photo URL, optional original Weverse post link,
  one "Add Post" button, and a list of added posts with Delete. The
  pre-existing fixed-slot Weverse editor below it is untouched.
- Public display: MemberProfileDetail gained an optional weverseFeed
  prop (App passes publishedConfig.weverseFeed). Under the Weverse
  Profile card, a "Latest Weverse Posts" section shows that member's
  posts newest-first — Weverse pic avatar, name, formatted date,
  text, optional photo, and "View original on Weverse ↗" — with an
  honest caption that posts are shared by the site owner from
  Weverse. The section renders nothing until the owner adds a post
  for that member.
Build verified; form string confirmed in the admin bundle and the
feed heading in the member-profile chunk.

## Batch 20 — ARIRANG tour countdown: Asia & Australia aligned, upcoming-first (2026-11-05)

The owner sent a screenshot of the LIVE site's Tour Countdown stuck
on Brussels (July 2026) with the timer at 00, and supplied the
remaining ARIRANG World Tour stops after 2026-11-05, asking for them
in the Tour Countdown with the same design, the countdown working as
before, upcoming stops first, and OT7 cover photos on the cards.

Findings: TourCountdownCarousel's built-in CONCERT_DATES already
contained all nine Asia & Australia stops, but three entries
differed from the owner's list and the carousel always opened on the
first (long-finished) card. Fixes, all in TourCountdownCarousel.tsx:
- Data aligned exactly to the owner's 2026-11-05 list: Kuala Lumpur
  venue -> Bukit Jalil National Stadium; Melbourne -> Feb 12 & 13,
  2027 (target 2027-02-12, the extra Feb 10 date removed); Hong Kong
  venue -> Kai Tak Sports Park; Manila -> city Manila, venue
  Philippine Arena (was Bulacan / Philippine Sports Stadium);
  Jakarta venue -> GBK Stadium. Kaohsiung (Nov 19/21/22, 2026),
  Bangkok (Dec 3/5/6), Singapore (Dec 17/19/20/22), Sydney
  (Feb 20/21, 2027) and Hong Kong dates already matched.
- Upcoming-first: the filtered list is now sorted by target date,
  and on mount / region switch the carousel opens on the first stop
  still in the future — so the countdown (unchanged mechanism) counts
  to the next real concert (Kaohsiung, 19 Nov 2026) instead of
  sitting at 00 on a finished stop. Past stops remain reachable via
  the arrows; region tabs work as before.
- Card covers: all 20 cards previously repeated one White House
  photo; they now rotate through 7 real OT7 group photos (Wikimedia
  Commons: White House press conference, Wembley 2019 concert, Rose
  Bowl 2019, MelOn Awards 2018, first Daesang 2016, Wings Tour
  Anaheim with ARMY, ARMY at Wembley).
Note: if the owner previously saved custom events in Admin Panel ->
Tour Countdown, those config events override these built-in defaults
in the carousel; clearing them restores this list.
Build verified; new venue names confirmed in the built bundle.

## Batch 20 (addendum) — unique cover per tour card + admin merge (2026-11-05)

The owner clarified two things: (1) the supplied schedule AND
whatever they add themselves in the Admin Panel must BOTH stay;
(2) every tour card should have its own different cover — the
7-photo rotation still repeated.

- Covers: the carousel now assigns ONE UNIQUE real OT7 photo to
  each of the 20 cards (no repeats). Pool: 9 group/concert photos
  already verified in this project plus 11 more Wikimedia Commons
  BTS concert photos (Love Yourself LA/Nagoya/Hong Kong, Speak
  Yourself Rose Bowl/MetLife, Wings Tour Anaheim), each checked
  live (HTTP 200) before use.
- Merge: TourCountdownCarousel previously used the admin-saved
  config events INSTEAD of the built-in list whenever any existed.
  It now merges — admin events first, built-ins fill in by id; an
  admin event with a built-in's id overrides that stop (the edit
  path), and untouched built-ins always remain.
Build verified.

## Batch 21 — Latest Updates block only when 2+ news (2026-11-05)

Owner rule for the Home hero grid's "Latest Updates" block: show it
only when there are 2+ published news articles; with a single
article it must disappear completely (previously it stayed visible
with a "No additional articles published." empty state).

App.tsx hero grid: the Latest Updates block now renders only when
latestNewsList (published news beyond the featured article) is
non-empty, and the featured card expands to full width
(lg:col-span-3) when the block is hidden so no empty gap remains.
The moment a 2nd article is published the block returns on its own.
One shared code path covers mobile and desktop. Build verified.

## Batch 22 — Fake-content cleanup (owner-approved audit fixes) (2026-11-05)

A full image/content audit found no AI-image services and no stock
hotlinks left (the one "unsplash" hit is a filter check in code).
The owner approved removing the remaining template-era fakes:

- InteractiveMediaWall (Home): the built-in default Weverse posts
  with INVENTED member quotes are deleted. The wall now shows only
  owner-published posts, skips slots with empty text, and hides
  entirely when nothing real exists.
- AdminPanel Weverse defaults (incl. Reset to Defaults): post texts
  blanked; profile/post images now point at each member's own
  self-hosted Weverse pic and cover banner (group slot uses the
  site cover), so a reset can never restore invented quotes.
- FAN_ARTS seeds (btsData): the six fake fan arts (one group photo
  under invented titles, invented artist names, fake like counts)
  removed; the array starts empty — real fan art comes from
  submissions/admin.
- Admin media seeds m-seed-1..3 renamed honestly ("BTS Group Photo
  — White House 2022").
- AudioPlayerContext: the unused SoundHelix demo-song list (dead
  code) deleted; the admin new-track default audio URL is now empty
  instead of a SoundHelix demo, and the field's example placeholder
  no longer names SoundHelix.
Note: if the owner's live Firestore already holds the old invented
Weverse slot texts from an earlier publish, those remain until the
owner clears the slot texts in Admin Panel -> Weverse Posts CMS and
publishes again (the slots now show the members' real photos).
Build verified; greps confirm no SoundHelix or invented-quote text
remains in src.

## Batch 23 — Stock/AI image certification + full sitemap (2026-11-05)

The owner asked to remove every "splash" (Unsplash/stock) and
AI-related image, change nothing else, keep everything smooth, and
help the site show on Google BTS searches.

- Full-project scan (src, public, scripts, HTML, configs AND the
  built dist): ZERO Unsplash/Pexels/Pixabay/Pinterest-hotlink/
  placeholder/AI-image references. The batch-4 replacement had
  already removed them all; today re-certified end to end. What the
  owner still sees on the live site and in Google is the OLD
  pre-fix deploy plus Google's cache — both clear only after the
  new zip is pushed and Google re-crawls.
- No site code, layout, or feature was changed in this batch.
- Google help (build-script only): generate-spa-routes.ts now
  writes a complete dist/sitemap.xml on every build — 16 main pages
  + every news article + every gallery photo page (36 URLs today),
  replacing the homepage-only static sitemap. robots.txt already
  allows Googlebot and points at the sitemap. Ranking itself is
  Google's decision over days; the technical setup is now correct.
Build verified; dist scan clean; sitemap URL count confirmed.

## Batch 24 — Admin Panel: mandatory password login (2026-11-05)

The owner noticed /admin opened with no password. Audit found the
template's auth was cosmetic: isLoggedIn started true, the panel
auto-invented a 'bts_authorized_admin_session' token, handleLogin
had hardcoded fallback credentials (admin / admin@festa.bts with
passwords 'army7seven' / 'army-7777-seven' OR ANY password of 6+
characters), the controller counted any non-empty token string as
authenticated, and the admin-path gate only logged a warning and
proceeded anyway.

Fix (owner-approved):
- AdminPanel starts logged out. Boot validates a stored token via
  POST /api/admin/session/check against the session registry in the
  config/admin doc; anything else shows the login screen. The
  Firebase listener no longer forces a login state.
- handleLogin now has ONE path: /api/admin/login, which bcrypt-
  compares email + password against config/admin. On success the
  handler issues an 'admin_session_' token and registers it in the
  admin doc's sessions list (max 10). All backdoors deleted,
  including the 'army7seven' prefill in the account-update form.
  Login field relabelled "Admin Email".
- Controller: isAuthenticated = Firebase Auth user OR a registered
  session token (30s-cached registry read; public visitors never
  trigger it). Admin paths now hard-refuse when unauthenticated
  (auth endpoints whitelisted: login, session check/logout,
  forgot-password). Login handler treats a missing stage as stage 1
  so the Live page broadcaster login (which already expected a
  returned token) works with the new system.
- Logout deregisters the token in Firestore, then clears local
  state and signs out of Firebase.
Owner's login: the seeded admin email (tgarirangarmy7@gmail.com)
and the password stored in the live admin doc — still the template
default if never changed; owner advised to change password + backup
code after first sign-in via the panel's security settings.
Residual limit (unchanged architecture): the app runs client-side,
so the deepest enforcement is the project's Firestore security
rules in the owner's Firebase console, outside this codebase.
Build verified; 'bts_authorized_admin_session' no longer appears
anywhere in the built bundles.

## Batch 24 (addendum) — No password anywhere in the code (2026-11-05)

The owner required that their password never be saved in the site's
code. The template had the default password in plaintext as the
admin-seed value (bcrypt.hashSync('army7seven')) in two seed blocks,
the default backup code 'ARMY-7777-SEVEN' in the same seeds, in a
security-settings fallback response, and as an AdminPanel state
default. All removed:
- Seed admin passwords are now bcrypt hashes of a random one-time
  secret generated at seed time and never printed or stored — the
  code contains no usable password. (Seeding never touches the live
  admin doc; the owner's real password exists only as a bcrypt hash
  in Firestore.)
- Seed/fallback/panel backup codes are now empty; the owner sets
  their own in the panel's security settings.
Verified: 'army7seven' and 'ARMY-7777-SEVEN' no longer appear
anywhere in src or in the built dist bundles. (The unrelated
'BTS-ARMY-7777' string in GeneratePicStudio is a decorative fan
membership ID on generated pics, not a credential — left as is.)
Build verified.

## Batch 25 — Permanent "Welcome to Bangtan Gallery" intro news (2026-11-05)

The owner asked for a permanent News article introducing the site.
- Cover: the owner's pin.it photo (OT7 dark-suit editorial with the
  ARIRANG mark), downloaded and self-hosted at
  public/images/news/bangtan-gallery-intro-cover.jpg (PIL q88).
- Article (id/slug 'welcome-to-bangtan-gallery', Announcement,
  Nov 5 2026) prepended to NEWS_ARTICLES in btsData: a full tour of
  the site (members, music, concert replays, gallery, live + tour
  countdown, voting center, news), the community links the owner
  specified — Telegram channel "Bangtan Gallery"
  (https://t.me/arirang_army7), group "Bangtan Gallery Fan Chat"
  (https://t.me/arirang_army7chat), X @arirang_army_7 — both as
  in-text link chips and a links[] resource box, and the fan-made /
  not-affiliated disclaimer.
- Inline photos: NewsSection's article renderer now treats a
  paragraph that is only ![img](url) as a full-width in-body photo
  (new convention, no existing article affected). The article uses
  three verified OT7 Commons photos inline (Wembley 2019, Rose Bowl
  2019, MelOn 2018) plus a 3-photo gallery (White House group photo,
  Wings Anaheim with ARMY, Fire São Paulo).
- Permanence: besides the seed, the controller's ensureIntroArticle
  (inside migrateMemberPhotos, so it covers published + draft
  returns) prepends the article at serve time whenever a stored
  config's news lacks it — it cannot vanish with config edits.
- The build pre-renders /news/welcome-to-bangtan-gallery with the
  cover as its share image, and the sitemap includes it.
Build verified.

## Batch 25 (addendum) — Intro article stays owner-controlled (2026-11-05)

The owner asked: can I also cancel it and move it top/bottom? The
News CMS already has ▲/▼ reorder, Edit, Delete and a published
on/off switch for every article. The serve-time ensureIntroArticle
would have resurrected a deliberately deleted copy, so it now
respects a tombstone: draft saves and publishes record
introArticleRemoved = (article absent from the saved news list),
and ensureIntroArticle never injects when that flag is set.
"Permanent" now means: it cannot vanish by accident, but the owner
can hide, reorder, edit or delete it like any other article.
Build verified.

## Batch 26 — Events auto-sort by date + Contact email delivery (2026-11-05)

Events (owner screenshot: June/July 2026 events sitting under
"Upcoming Events"): the Events tabs filtered by the stored `type`
label only. EventsSection now classifies by real date
(countdownTarget / dDayTarget / date): past-dated events move
themselves to Past Milestones, future ones are Upcoming regardless
of the stored label; the type badge and countdown chip use the same
computed value; Upcoming sorts soonest-first, Past most-recent-
first. New events with future dates are Upcoming automatically.

Contact (owner request: submissions should also move by email):
each successful submission now also fires a background FormSubmit
AJAX call — a copy of the message is emailed to the owner's inbox
(tgarirangarmy7@gmail.com, the site admin email; one-line constant
CONTACT_NOTIFY_EMAIL in ContactSection.tsx) and the visitor gets an
automatic thank-you reply at the address they submitted
(_autoresponse). The Firestore save to the Admin Support Inbox is
unchanged and happens first; the email is best-effort and never
blocks the form. ONE-TIME SETUP: FormSubmit emails an activation
confirmation to that inbox on the first submission — the owner
clicks it once. Note the address appears in the page's request code
(as with any static-site form service); a different inbox can be
substituted in the same constant.
Build verified; FormSubmit endpoint confirmed in the built chunk.

## Batch 27 — Site social links fixed everywhere (2026-11-05)

The owner supplied the site's official socials and asked for every
icon/link on the site to match. Audit of all surfaces (header
drawer, footer rows, Contact page, floating Ko-fi button, defaults,
Admin Links tab):
- Telegram channel https://t.me/arirang_army7, community
  https://t.me/arirang_army7chat, X https://x.com/arirang_army_7 and
  Ko-fi https://ko-fi.com/bangtangallery were already correct
  everywhere.
- Instagram was wrong: the site's social row pointed at the BTS
  official account (instagram.com/bts.bighitofficial). Now the
  site's own @arirang_army_7 everywhere: defaultSocialLinks, all
  four App.tsx fallback rows, the Admin Links tab fallback, and a
  serve-time correction in migrateMemberPhotos that swaps the exact
  old value in already-stored configs (admin-chosen values are
  never overridden).
- defaultSocialLinks also carried the template author's personal
  Pinterest/GitHub/LinkedIn (hey_shaif / shaifsiam) — blanked.
- YouTube and Facebook: no owner pages were supplied, so the icons
  keep pointing at the real official destinations already in place
  (YouTube: BANGTANTV; Facebook: bangtan.official) rather than
  inventing URLs; owner can supply their own pages anytime.
Member-profile socials (the members' real accounts) untouched.
Build verified; new Instagram URL confirmed in the built bundles.

## Batch 28 — ARMY Bomb background player (2026-11-05)

Owner feature from their voice note: they supplied a "Body to Body"
(ARIRANG part, slowed) BTS edit MP3 (~54 s, 1.8 MB) and asked for an
ARMY Bomb on the site — tap the bomb and the song plays in the
background; tap again to stop; while it plays the bomb should light
up uniquely.
- Audio self-hosted at public/audio/army-bomb-body-to-body.mp3.
- New src/components/ArmyBombPlayer.tsx, mounted in App next to the
  Ko-fi FAB: a floating lightstick at bottom-left (orb + stick,
  "ARMY BOMB" label). Idle the orb is dim; while playing it gets the
  .bomb-on treatment (bombGlow + bombShimmer keyframes in index.css:
  pulsing purple→pink concert glow), two expanding light rings, an
  ambient aura, and the label switches to "♪ BODY TO BODY". The
  song loops until tapped off.
- No fighting with the main player: starting the bomb pauses the
  AudioPlayerContext player; starting a track stops the bomb
  (useEffect on isPlaying). When the mini player bar is open the
  bomb floats higher (bottom-32) so they never overlap. The Ko-fi
  button stays bottom-right untouched.
Build verified; MP3 and CSS confirmed in dist.

## Batch 28 addendum — Real ARMY Bomb photos (2026-11-05)

The owner replaced the drawn bomb with their own real product
photos: plain bomb = OFF, lit purple bomb = ON, both the SAME size,
as PNG, and NO text label underneath (the "ARMY BOMB / ♪ BODY TO
BODY" chip is removed — just bomb on/off + sound on/off).
Backgrounds were removed with rembg (u2net session; the isnet
default model OOM-killed the box, and the venv had to live outside
the 512 MB /tmp) and both cut-outs were normalized onto an
identical 260x560 transparent canvas:
public/images/army-bomb-off.png (69 KB) and army-bomb-on.png
(128 KB), visually verified clean. ArmyBombPlayer now swaps the
photo on toggle; while ON the photo gets .bomb-img-on (animated
drop-shadow silhouette glow following the PNG alpha) plus the
aura and expanding rings over the orb. Audio/toggle/player-yield
behavior unchanged.

## Batch 29 — Purple Love + Fireworks floating buttons removed (2026-11-05)

The owner screenshotted the two draggable floating emoji buttons
at the right edge (💜 "Purple Love" — floating hearts overlay;
🎆 "Fireworks" — fireworks canvas overlay) and asked what they
were for and whether to remove them, code and all. Recommendation
given and accepted: remove — they were template gimmicks adding
mobile clutter and a permanent canvas animation cost. Removed
completely: both DraggableButton usages in App.tsx, the
isPurpleLove/isFireworks states and toggles, the PurpleLoveOverlay
render, and the two component files (DraggableButton.tsx,
PurpleLoveOverlay.tsx) — grep-clean, build verified. Unrelated
features untouched: the FESTA section's own fireworks scene and
the Aurora ambient background stay. Old zips still contain the
code if it is ever wanted back.

## Batch 30 — Permanent per-visit disclaimer + small Concert ad (2026-11-05)

Disclaimer (owner rule): the Admin Panel disclaimer (text, title,
duration, position — stored in the published config, so the SETTING
is permanent in Firebase) must show on every entry and dismiss
itself. The popup already auto-dismissed after the admin-set
duration with a progress bar; the gap was a sessionStorage gate
that showed it only once per browser session. Removed: the trigger
effect now fires once per page load via a ref (publishedConfig can
refresh identity mid-session without re-popping), and the close
handler no longer writes the 'bts_disclaimer_shown' flag. Result:
every fresh visit shows the admin's disclaimer; it auto-closes
after the configured seconds (default 6) or on ✕; in-app tab
switches do not re-pop it. The admin Preview trigger is unchanged.

Concert page ad (owner request: one SMALL ad at the bottom, from
the site's existing ad codes, not a big one): RecentConcertReplay's
full-page render now ends with a centered <AdsterraAd type={7} />
— the compact 320x50 banner — imported from the existing component.
The linkMode render used on the Videos page is untouched, so the
ad appears on the Concert page only.
Build verified; the session gate string is gone from the bundle.

## Batch 31 — Quotes CMS: Home quotes editable from Admin (2026-11-05)

Owner request: the Quote section ("Golden Quotes & Lyrics" carousel
on Home) must be editable from the Admin Panel. It was hardcoded
QUOTES_DATA in BTSQuotesCarousel.
- Config: DEFAULT_HOME_QUOTES (the same 7 built-in quotes, copied
  verbatim) added in firebaseController and seeded as
  defaultWebsiteConfig.homeQuotes; migrateMemberPhotos fills
  homeQuotes at serve time for stored configs that predate the
  field (admin-saved arrays are never overridden).
- Public: BTSQuotesCarousel takes an items prop; App passes
  publishedConfig.homeQuotes. Built-ins remain the fallback; an
  explicitly emptied list hides the section.
- Admin: new sidebar tab "💬 Quotes CMS" (after FAQs CMS) mirroring
  the FAQ editor — per-quote text, author, emoji, type
  (Quote/Lyric), source/song, card color (9 presets from the
  existing cards), ▲/▼ reorder via moveDraftArrayItem, Add, and
  FAQ-style delete that publishes instantly; other edits go through
  the normal draft → Publish flow. homeQuotes (and weverseFeed)
  added to sanitizeConfig's array keys. The data field avatarUrl is
  carried but intentionally has no editor — the carousel never
  renders it.
Build verified; tab and field confirmed in the built bundles.

## Batch 32 — Generate Pic: AUTO DESIGN mode (2026-11-05)

Owner ask: keep the big poster, but make it AI-like — "pic dile auto
pic design hobe": give a photo, the design happens by itself.
Added a full-width "🤖 AUTO DESIGN — Pic Dilei Boro Poster Ready"
button at the top of Generate Pic Studio. Flow: with no photo it
opens the normal upload; the moment the upload lands (or if a photo
is already there) runAutoDesign samples the photo's average color
(48x48 canvas, HSL), then sets the studio's own states — designType
'BTS Poster', theme matched to the photo (gold/amber → Golden
Luxury + Golden Glow + Golden Glitter; red → ARIRANG Tour; violet/
magenta → Purple Galaxy + Borahae Purple; blue/teal dark →
Cyberpunk Neon, light → Dreamy Lilac; near-gray → B&W Editorial;
yellow → FESTA), an Arch crop frame, and reset zoom/pan/rotation.
The existing renderArtwork effect then draws the poster and the
normal Download flow applies. Manual controls all remain for
fine-tuning afterwards. Honest scope, as told to the owner: this is
automatic design of the visitor's OWN photo (colors/layout chosen
by the system) — not an AI image generator; no faces are created
or altered, per the site's no-AI-faces rule.
Build verified; button confirmed in the built chunk.

## Batch 33 — Comeback Poster + Birthday Cake studios (2026-11-05)

The owner sent two b-cd.app tools (a comeback-poster maker and a
decorate-a-cake tool) and asked for the same kind of simple
auto-design on their site. Both pages were inspected live
(read-only); the same EXPERIENCE was then built with this site's
own original code and artwork — none of their templates, album
art, texts or sticker art were copied.
Generate Pic Studio gains two tabs (union type extended):
- "🎉 4. Comeback Poster" (ComebackPosterStudio.tsx): sizes Poster
  1200x630 / Header 1500x500 / Square 1080x1080; four original
  style templates (Clean White, Borahae Night, ARIRANG Red, Golden
  Stage); icon / text / background color pickers with hex fields;
  editable big text + small line; optional background photo upload;
  three original geometric glyphs above the wordmark; a brush +
  eraser drawing tool that draws on a separate layer (the eraser
  removes paint, never the poster — fixed after a first pass that
  punched destination-out holes, glyph 1 also redesigned as a ring
  for the same reason); Undo/Clear; Generate & Download PNG; Reset.
- "🎂 5. Birthday Cake" (BirthdayCakeStudio.tsx): a procedurally
  drawn 2D cake on a 960x960 canvas with step tabs Cake / Decorate
  / Message / Share — Round/Square/Heart shapes; drip icing,
  frosting swirls and bead-border toggles; preset + custom colors
  for cake, icing, piping, plate and background; 0–7 candles with
  color choice and flames; 16 emoji stickers (incl. the member bias
  emojis) that are added by tap and dragged on the canvas, with
  per-sticker size and remove; a two-line message (30 chars each)
  with quick original birthday wishes, size/font/color/position;
  Download PNG, Copy Image, Share on X/Facebook.
Build verified; tab headings confirmed in the built chunk.

## Batch 34 — Ready-made poster design removed from Generate Pic (owner request, 2026-11-05)

- The owner screenshotted the Generate Pic Studio's default poster (purple
  BTS door/shield logo, "BTS", "TEAM <bias>", fan-ID texts — rendered even
  with NO photo uploaded) and ordered it removed: "ei Design ta bad jabe".
- `renderArtwork()` now returns early when no photo is uploaded and clears
  any previous artwork: no photo → no poster. The no-photo branch and the
  entire `drawShieldLogo()` function were deleted from
  `GeneratePicStudio.tsx` (grep: 0 occurrences left).
- The preview's empty state is now an upload prompt ("Upload a photo — your
  design is made from it") with an Upload Photo button; pressing
  GENERATE DESIGN with no photo opens the photo picker and arms the
  Batch 32 auto-design flow, so picking a photo designs it automatically.
  With a photo, everything works as before (auto design + manual themes,
  filters, overlays, typography, downloads). Presets/inspirations still set
  their styles and now apply as soon as a photo is uploaded.
- Comeback Poster and Birthday Cake tabs untouched. Ads code untouched —
  the owner repeated the standing rule this day: never touch the ads code
  (AdsterraAd component and all ad slots remain exactly as they were).
Build verified; new prompt strings confirmed in the built
GeneratePicStudio chunk; dist served HTTP 200.

## Batch 35 — New studios wear the site's own colors by default (owner check, 2026-11-05)

- The owner asked whether the two Batch 33 studios (Comeback Poster,
  Birthday Cake) had been made with b-cd.app's design/colors, and restated
  the rule: only the design idea/flow may be borrowed — everything visible
  must wear Bangtan Gallery's own colors (dark black + purple/pink).
- Verified in code: both studios were already built with original code,
  original templates/art/text (nothing of b-cd's copied) and dark
  site-styled UI chrome. Two defaults, however, opened in a light look:
  the poster studio defaulted to its 'Clean White' template, and the cake
  studio defaulted to pastel cake/icing/light-lavender background.
- Fixes (defaults only — every color remains freely changeable):
  Comeback Poster: 'Borahae Night' (bg #1b0533 → #070110, icon #c084fc,
  text #f5d0fe) is now the first/default template and the initial state;
  Reset returns to it. Birthday Cake: defaults are now cake #8b5cf6,
  icing #f472b6, piping #f5d0fe, plate #3b1470, background #1b0533,
  message #f9a8d4; background swatches reordered dark-first.
Build verified; new defaults confirmed in the built chunk.

## Batch 36 — Full website check & error fix pass (owner request, 2026-11-05)

Owner asked for a full check of the whole site, all errors/mistakes fixed,
and a fresh zip stored permanently. Results:

- TYPE CHECK NOW PASSES CLEAN (`npm run lint` = `tsc --noEmit`: 0 errors).
  Root cause found: the template shipped WITHOUT @types/react /
  @types/react-dom, so TypeScript never really checked the project. Both
  added as devDependencies (React 19 types). The real types surfaced
  46 latent errors; all fixed:
  - REAL BUG: AdminPanel and VotingCenterSection import lucide's `Image`
    icon, which shadowed the DOM Image constructor — `new Image()` in
    the admin image-compress helpers and in the vote-screenshot reader
    (readScreenshot) was constructing the icon, not an image, so those
    uploads would hang/throw. All three sites now use `new window.Image()`.
  - REAL BUG: the vote modal read `coverImageUrl` / `platformName`,
    fields no data source writes — the event cover and platform never
    showed. Now reads `coverUrl` / `platform`, and 'published' displays
    as 'Active'.
  - REAL GAP: Admin dashboard 'Digital Downloads' read
    stats.totalDownloads, which the stats API never returned. The
    controller now returns totalDownloads from the stats doc's downloads
    counter; LiveStats type + defaults gained the field. Also added
    live_views to the GET-stats fallback objects (visitor counter typing).
  - Type-only fixes (runtime already correct): cmsEditing tab union and
    musicSubTab union widened to the values the code actually uses;
    Track gained isSpotlight/isPinned (shared type + MusicSection local
    type); SectionErrorBoundary uses named Component/ReactNode imports;
    slideVariants annotated as motion Variants; theme toggle annotated;
    a bogus 'anonymity' key removed from DisclaimerPopup's backdrop
    initial state; submission-preview pseudo-album typed as any.
- API CROSS-CHECK: all 68 /api endpoints called by components have a
  handler in firebaseController — no orphan calls.
- ASSETS: all 45 local asset references (/images, /audio) exist in
  public/; og-cover-2.jpg, admin.html and the 37-URL sitemap are in dist.
- CLEANUP: 5 stray intermediate member photos deleted from the project
  root (jin.jpg, jimin.jpg, jk.jpg, v.jpg, jhope_suga.jpg — working files
  from the Batch 15/16 downloads; the real copies live in
  public/images/members/), and the template's leftover public/image/
  folder (a lone README) removed.
- Ads code untouched, per the owner's standing rule.
Build verified (vite + SSG), dist served locally with HTTP 200s.

## Batch 37 — Five owner-reported fixes from screenshots (2026-11-05)

1. GENERATE PIC PAGE LAYOUT ("emon keno"): the hero banner was a flex row
   whose middle child (the AUTO DESIGN block) carried `w-full`, squeezing
   the title into a narrow column and leaving a huge empty stretch on
   desktop. The row is now flex-wrap on lg, the title block flexes, and
   the AUTO DESIGN block is a fixed 330px column on large screens.
2. NEWS ARTICLE IN WHITE MODE + TOP GAP: in light mode the article card
   flattens to white but the body stayed text-zinc-300 / summary
   text-purple-100 — unreadable. index.css gained `.light` rules scoped
   to a new `news-article-view` marker class on the article container
   (dark body text, dark-purple summary/links, dark title). The body was
   also lifted: card padding/space tightened (md:p-6, space-y-4) and the
   featured image is aspect-[21/9] on md+ instead of 16/9.
3. VOTE PROOF SWITCH FLIPPING BACK ON: the admin switch only edited the
   local draft, so any panel config reload before Publish silently
   restored ON. The switch now applies instantly via a dedicated
   toggleVoteProof handler: one tap saves the draft AND publishes, and
   on any failure it reverts and toasts the error — the switch can no
   longer display a state that was not saved. OFF now reliably hides the
   public proof board and switches voting to plain mode; ON restores it.
4. VIDEOS PAGE BUTTON + GAP: RecentConcertReplay's linkMode block sat at
   the very top of the Videos page with mt-12 + pt-10 of empty space and
   a full-width py-4 button. The gap is now mt-1/pt-1 and the button is
   compact (py-2.5, text-xs/sm:text-sm, smaller icons) and centered with
   auto width on sm+ screens.
5. ARMY BOMB (owner circled it in a footer screenshot): snug into the
   bottom-left corner (left-2/md:left-4, bottom-4/md:bottom-6) at a
   smaller size (h-24/md:h-28, was h-28/md:h-36); the lift above the
   mini player (bottom-32) is unchanged.
Ads code untouched. Build + tsc verified clean (0 errors).

## Batch 38 — Social links repair, Weverse wall profiles, live player hardening (2026-11-06)

Owner reports (screenshots): (1) Admin Links tab showed the Telegram
channel URL in EVERY social field; (2) the Home "Latest Weverse Posts"
wall was an empty black shell; (3) the Live Stream player stayed black
on the main site although the admin preview worked.

Verified against the LIVE Firestore data before fixing (read-only):
- config/published + config/draft socialLinks really do store
  https://t.me/arirang_army7 in every slot (telegram, twitter, youtube,
  instagram, facebook, weverse, email, linkedin) — an old admin save
  poisoned the data; the current admin inputs are bound correctly.
- config/liveStream holds the owner's youtu.be link with isLive=true,
  and the video (CazéTV interview) allows embedding (oEmbed 200); the
  generated embed iframe src is correct.
- weverseFeed is empty (0 posts) in both configs, and the Home wall was
  fed from the legacy weversePosts slots — so quick-add posts could
  never appear on the wall at all.

Fixes:
1. SOCIAL LINKS: serve-time repair inside migrateMemberPhotos — when a
   non-Telegram social slot holds exactly the Telegram channel URL, it
   is swapped back to that network's canonical defaultSocialLinks value
   (X, Instagram, YouTube/BANGTANTV, Facebook, Weverse, email; linkedin/
   pinterest/github blank). Admin-chosen different values are never
   touched; the Telegram slots keep the channel link.
2. WEVERSE WALL: App now passes publishedConfig.weverseFeed + members.
   The wall merges quick-add feed posts (mapped to its card shape,
   newest first, cover = post photo or the member's own banner) ahead
   of any filled legacy slots, and dates render readably. While there
   are no posts, the wall shows the 7 members' Weverse PROFILE cards —
   cover = the member's own banner, round Weverse portrait, mint
   badge — and tapping one opens a profile modal (cover, portrait,
   Open on Weverse, View Member Profile). The header subtitle no longer
   claims an automatic real-time feed.
3. LIVE PLAYER: URL-based stream sources now render as a real React
   <iframe> (new resolveEmbedSrc helper in streamEmbed.ts) instead of
   dangerouslySetInnerHTML markup, in both the main player and the
   playerOnly embed view; raw script/custom embeds keep the HTML path.
   A "▶ Watch on YouTube" shortcut overlays the player for YouTube
   sources so visitors always have a working path if a browser or
   blocker refuses the embedded player. Also fixed the LIVE badge:
   bg-red-650 does not exist in Tailwind (badge rendered with no
   background) — now bg-red-600 everywhere in the section.
Ads code untouched. Build + tsc verified clean (0 errors).

## Batch 39 — Member cover/aesthetic/spotlight really set + Videos page seed purge (2026-11-06)

Owner: "members section er moddhe profile cover, aesthetic moment and
spotlight add korte bolci — ogla admin panel e set koro" and, with a
Videos page screenshot, "video page e eigla huth kore show kore abr
jai, egla remove maro — amr dewa chara ashbe na".

Root cause found by reading the LIVE Firestore data: the live
database was seeded by the ORIGINAL template, whose member photos are
Pinterest hotlinks (i.pinimg.com). Every serve-time migration guard
was keyed to the fixed code's Wikimedia seed URLs, so on the real
data the banner and gallery guards NEVER fired — the site and the
Admin Panel were still serving the template's pinimg banner (same
group photo for everyone) and a [group photo × 2] gallery, while the
Admin Panel member editor showed those junk values. (videoIds had
already migrated because their seed guard matched.)

Fixes (all in migrateMemberPhotos, which runs on published AND draft
reads, so the Admin Panel editors now show the real values and the
owner's next Publish stores them permanently):
- Any i.pinimg.com portrait → the member's owner-supplied local
  portrait (new MEMBER_PHOTO_MIGRATION_BY_ID).
- Any i.pinimg.com banner → the member's own local cover
  (MEMBER_BANNER_MIGRATION: /images/members/covers/<member>.jpg).
- A gallery whose entries are all pinimg / the old group photo →
  the member's Aesthetic Moments set (MEMBER_GALLERY_MIGRATION).
- Admin-set values never contain pinimg and are never touched.
- Admin Panel member editor: the banner field is now labeled
  "Profile Cover Banner URL" (the gallery editor is "📸 Aesthetic
  Moments / Member Gallery" and the videos editor "🎥 Member Video
  Spotlight & Solo Videos" — all three live in Members CMS → select a
  member).
Verified end-to-end by running the app's own GET /api/config/
published + draft handlers against the live backend: all 7 members
serve local portraits, covers and aesthetic sets (RM 2, Jin 1, SUGA 2,
j-hope 3, Jimin 2, V 2, Jung Kook 4) and the Batch-17 spotlight IDs.

Videos page seed purge (owner: only owner-added videos may show):
- The screenshot's phantom videos (incl. the "LOS ANGELES REPLAY"
  spotlight hero) come from an OLD build — that title does not exist
  in the current source, the code defaults (btsData VIDEOS,
  defaultWebsiteConfig) are already empty, and the live configs hold
  0 videos. Two real leak paths in current code were closed anyway:
  (1) YouTubeClone only applied a fetched list when it was non-empty,
  so a stale/seed list once loaded never cleared and flickered
  against the real library — it now always applies the fetched list;
  (2) migrateMemberPhotos now strips the template's legacy sample
  videos (ids vid1–vid6, YouTube id gdZLi9oWNZg) from any stored
  config at serve time and clears a featuredVideoId pointing at one.
  Public submissions still merge approved-only, as before.
Ads code untouched. Build + tsc verified clean (0 errors).

## Batch 40 — "Welcome To X World" text covers removed from profiles (2026-11-06)

Owner order: "'Welcome To Rm Worlds' erokom kono text kono member er
profile e thakbe na" — no text banners in profiles. (The text is
baked into the Batch-15 banner images themselves, which the owner had
supplied as covers; the owner has now retired them as covers.)

- Profile cover (bannerUrl) for every member is now the member's own
  text-free portrait photo (the owner-supplied dark-suit set):
  MEMBER_BANNER_MIGRATION values changed from
  /images/members/covers/<member>.jpg to /images/members/<portrait>.jpg,
  and btsData's bannerUrl defaults changed the same way.
- Stored configs that already hold a /images/members/covers/* path
  (fixed-code seeds or an admin publish) are remapped to the portrait
  at serve time as well, so no provenance can resurrect a text cover.
- The profile hero banner crops around the face zone
  (object-[center_25%]) since the portraits are square.
- The Welcome banner files stay in the project (unused as covers) in
  case the owner ever wants them back; the Weverse card cover and the
  Home wall profile cards follow bannerUrl, so they show the
  portraits too.
Verified via the app's own published read against the live backend:
all 7 members serve their portrait file as banner. Build + tsc clean.

## Batch 41 — "Welcome" covers belong to the Members SECTION cards (2026-11-06)

Owner clarification (00:37 Dhaka): the 7 "Welcome To X World" pics
are cover images for the Members section (localhost:3000/members) —
"ei section er jonno egla, cover image". Combined with the previous
order (no such text in member profiles), the placement is now exact:
- New Member field `cardCoverUrl` (types.ts), defaulted in btsData to
  /images/members/covers/<member>.jpg for all 7, filled at serve time
  by migrateMemberPhotos (MEMBER_CARD_COVER_DEFAULTS) whenever missing
  or a pinimg hotlink; an admin-set value wins.
- The /members grid card was restructured to the classic cover layout:
  the member's cover image as a top band (h-36), the portrait as a
  round avatar overlapping the band's bottom edge, name/full name
  below it; positions, bio and the MBTI/Detailed Bio footer unchanged.
  Tapping the card still opens the profile.
- Profile pages keep the Batch-40 change (banner = text-free
  portrait); the Weverse card cover follows the profile banner.
- Admin Panel member editor gained "Members Section Card Cover URL
  (shows on the /members cards only)" beside the profile banner field.
- All 7 cover files were refreshed from the exact links the owner
  re-sent (the JK/Jimin links this time were new working hashes — the
  old ones had died on Pinterest; images verified identical to the
  Batch-15 set).
Verified via the app's own published read against the live backend:
cardCover = the member's cover file and profileBanner = portrait for
all 7 members. Build + tsc clean.

## Batch 42 — Fake "@hybe_admin (HYBE official)" attribution removed from Gallery (2026-11-06)

Owner order: no "@hybe_admin (HYBE official)"-style text in the
Gallery — HYBE did nothing; this is a fan site. Found in
GallerySection.getUnifiedItems: every built-in gallery photo card
was stamped username 'hybe_admin', displayName 'HYBE official', a
description claiming "Official concept shoot...", and fabricated
share counts (154+/200+).
- Both built-in blocks now carry the site's own fan identity:
  username 'bangtan_gallery', displayName 'Bangtan Gallery',
  description "Fan-shared photo from the <category> collection.",
  sharesCount 0.
- Admin/visitor-uploaded media keeps its real uploader names —
  untouched.
- Verified: 0 occurrences of hybe_admin / "HYBE official" left in
  src or the built bundle, and the live published/draft configs hold
  none either (it existed only in code defaults). Build + tsc clean.

## Batch 43 — Gallery mobile layout cleaned (2026-11-06)

Owner (mobile screenshots): gallery images must sit 2 (or 3) per
row on mobile, the viewer hid much of the photo, and there was a
lot of empty space at the bottom.
- The masonry (columns-1 on mobile, natural image heights, one
  giant card at a time) is now a real grid: grid-cols-2 on mobile,
  md:grid-cols-3, xl:grid-cols-4, tighter gaps (gap-3 sm:gap-5).
- Every card image has a fixed aspect-[4/5] frame — all cards the
  same height, no letterbox voids; card info padding compacted on
  mobile (p-2.5). The viewer still shows the full photo.
- Viewer on mobile: image column h-[62vh] (was 50vh), photo
  max-h-[54vh] with object-contain so the whole picture is visible,
  info/guestbook column h-[38vh], related strip tightened
  (p-3, thumbs h-11). Desktop layout unchanged.
Build + tsc clean; new classes verified in the built chunk.

## Batch 44 — Photo UPLOAD for Weverse quick-add posts (2026-11-06)

Owner: "Weverse post er jonno admin panel theke pic upload dewar
system add koro" — until now the quick-add photo was URL-paste only.
- WeverseFeedQuickAdd gained a "📤 Photo Upload Koro" button beside
  the photo field: pick an image from the device → it is optimized
  in the browser (max 1200px, JPEG q0.75; GIF/SVG/small files sent
  as-is) → uploaded through the SAME admin pipeline as every other
  Admin Panel image field (POST /api/admin/media/upload with the
  admin token) → the returned URL fills the post's imageUrl.
- A thumbnail preview with a "✕ Photo Bad" (remove) button appears
  once a photo is set; added-posts list rows now show the photo
  thumbnail too. URL paste still works as before.
Build + tsc clean; the control is present in the built admin bundle.

## Batch 45 — Site UI language: Bangla removed, everything English (2026-11-06)

Owner order: nothing on the site may be in Bangla ("kono kicu
bangla language hbena") — prompted by the AUTO DESIGN button's
Bangla text in Generate Pic Studio.
- GeneratePicStudio: AUTO DESIGN button is now "🤖 AUTO DESIGN —
  One Photo, Big Poster Ready", its subtitle and the two feedback
  messages (auto-design ready / select-a-photo first) are English.
- WeverseFeedQuickAdd (admin): the whole box — instructions, labels,
  placeholders, upload button and status messages — translated from
  Romanized Bangla to English.
- Full sweep of src for Bangla/Banglish UI strings: nothing else
  remains (remaining matches were English substrings). The owner's
  own chat language is unaffected — this rule is for the website UI.
Build + tsc clean; old strings absent from the built bundle.

## Batch 46 — Upload prompt simplified; b-cd studio tabs confirmed present (2026-11-06)

Owner: (1) asked where the b-cd.app-inspired features were added
("oigla koi add korla, koronai to kicu") — verified in code and in
the built bundle: they are Generate Pic Studio tabs "🎉 4. Comeback
Poster" and "🎂 5. Birthday Cake" (Batch 33), in the tab row below
the studio hero; the owner's screenshot had only shown the hero.
No code change needed — the owner was pointed to the exact tabs.
(2) Owner: the upload area should just say "Click to upload photo"
with no long text — the preview empty state now shows exactly
"Click to upload photo" (long explanation paragraph removed), and
the whole empty-state box is clickable to open the picker.
Build + tsc clean.

## Batch 47 — Studio crash fix + nav, gallery buttons, covers unified, Weverse card removed (2026-11-06)

Six owner items from one screenshot batch:
1. Comeback Poster tab crashed the whole Generate Pic section
   ("couldn't load / TAP TO RETRY"): the studios drew with
   CanvasRenderingContext2D.roundRect(), which does not exist in
   older browsers/WebViews — it throws inside the mount effect and
   the error boundary takes the section down. All 7 call sites
   (ComebackPosterStudio ×2, BirthdayCakeStudio ×3,
   GeneratePicStudio renderer ×2) now use an arcTo-based helper
   (src/utils/roundRectPath.ts); zero .roundRect( calls remain in
   the built bundle.
2. Generate Pic hero/nav: the tab switcher no longer sits squeezed
   as a third hero column. The hero is now a clean stack — title,
   then a full-width tab bar (overflow-x-auto, buttons never wrap),
   then the AUTO DESIGN button full-width directly under the tabs.
3. Gallery viewer: Copy Link + Download are one compact row
   (px-2.5 py-1.5, text-[11px], no wrap); the sidebar header and
   description blocks were compacted (px-4 py-3, description
   max-h-12, comments padding px-4 py-3) so the guestbook is
   visible without the buttons eating the panel.
4. Card cover == profile cover (owner reversed the Batch-40
   split): bannerUrl defaults and MEMBER_BANNER_MIGRATION point
   back at /images/members/covers/*; the Batch-40 covers→portrait
   remap was removed, and a new serve-time rule maps a stored
   portrait-path bannerUrl back to the cover. Verified via the
   app's published read: bannerUrl === cardCoverUrl for all 7.
5. The Weverse Profile card section was removed from
   MemberProfileDetail (owner: it was an unnecessary extra). The
   "Latest Weverse Posts" section stays.
6. Home Weverse wall profile cards: the member's cover is the
   background at reduced opacity (img opacity-70 + bg-black/45
   overlay) and the B&W Weverse profile pic sits on the cover,
   larger (w-10 h-10, mint ring).
Build + tsc clean.

## Batch 48 — Weverse upload stall, News top gap, profile name overlap (2026-11-06)

1. Weverse photo upload stuck on "Uploading…": every image upload
   first attempts Firebase Storage, which stalls in this project
   (the app's admin sign-in is not Firebase Auth, and localhost is
   not a Storage-friendly origin) — the attempt was capped at 60s,
   so uploads effectively never finished. Fixes: the Storage
   attempt for image uploads is now capped at 15s
   (uploadBytesWithTimeout at all 3 image call sites; the video
   path is separate and untouched), the admin handler's embedded
   fallback threshold rose 180K → 400K chars, the quick-add
   compresses to max 1000px / q0.72 so typical photos fit the
   fallback, and the form itself has a 45s hard timeout so the
   button can never spin forever.
2. News section top gap: header block py-10 → pt-1 pb-5, outer
   spacing space-y-8 → space-y-5, filter bar pb-6 → pb-4.
3. Member profile hero: the avatar's glow/overlap hid the start of
   the member's name. The avatar is slightly smaller on mobile
   (w-24) and raised a touch (-translate-y-2 / md:-translate-y-4),
   spacing tightened, and the name block sits above with a strong
   text shadow so the full name always reads.
Build + tsc clean.

## Batch 49 — ARMY Bomb much smaller (2026-11-06)

Owner: shrink the ARMY Bomb a lot, to the floating Ko-fi button's
size. The Ko-fi FAB is w-12 h-12 (48px); the bomb image is now
h-12 md:h-14 (was h-24 md:h-28). Position, glow, rings and the
tap-to-play behavior are unchanged. Build + tsc clean.

## Batch 50 — Weverse wall covers: no fog, just light opacity (2026-11-06)

Owner: the wall cards looked blurred/foggy. Cause: three dimming
layers were stacked (img opacity-70 + a bg-black/45 overlay + a
heavy bottom gradient). Now the profile cards use a single light
touch — the cover image at opacity-90, NO dark overlay — and the
bottom text gradient softened (black/85 via black/30). Covers read
clearly; the B&W Weverse pic still sits on top. Build + tsc clean.

## Batch 51 — AUTO DESIGN button renamed (2026-11-06)

Owner: replace the big gradient button's text with "Click to
upload photo". Done — the button under the studio tab bar now reads
exactly that (the auto-design behavior on click is unchanged, and
the subtitle still explains it). Build + tsc clean.

## Batch 52 — News share icons + Submit Video placement (2026-11-06)

1. News article share row: the Telegram / WhatsApp / FB / X / Copy
   buttons are now icon-only round buttons (w-9 h-9) on ONE
   non-wrapping line — no text labels (owner request). Handlers
   unchanged; Copy shows a check icon when copied.
2. Videos page: the SUBMIT VIDEO button wrapped to its own row
   under the ALL TYPES filter on mobile. The filter row is now
   flex-nowrap with a flexible select, so the button sits on the
   same line, right where the owner circled (right of ALL TYPES).
Build + tsc clean.

## Batch 53 — Media Manager: delete fixed + template pics removed (2026-11-06)

Owner: Media Files Manager pics can't be deleted; remove the
template ("AI") pics. Diagnosis, verified against the live
config/admin doc:
- The panel's rows passed `item.filename`, but stored media items
  only carry `name` — so every Trash/Restore/Rename/Replace call
  sent filename=undefined and the controller never matched a file.
- The live library held 10 items: the owner's 7 uploads (3 files
  uploaded twice) plus 3 original-template seeds (m-seed-1..3)
  hotlinking Unsplash stock photos ("BTS Proof Album Cover.jpg",
  "BTS Festa Concert Crowd.png", "Group Profile HD Wallpaper.jpg").
Fixes:
- Controller: stripTemplateMedia() removes m-seed*/Unsplash items
  from GET /api/admin/media and cleans the stored list on the next
  upload/delete/restore write; both code seed blocks now seed
  adminMedia: [] — they can never return.
- GET /api/admin/media normalizes each item with filename + id_str
  (the shape the panel expects).
- Delete/restore now match by the item's unique id (panel sends it),
  falling back to name; trash marks every match, so duplicate-name
  rows clear properly. Rename/Replace call sites got the same
  name-fallback fix.
Verified against the live data: the 3 seed items drop, the owner's
7 uploads remain. Build + tsc clean.

## Batch 54 — Only owner news shows (template news removed) (2026-11-06)

Owner: extra built-in news appear; only the news they add may
show. Verified against the live Firestore first: published and
draft configs already hold exactly 2 articles — the intro
(welcome-to-bangtan-gallery) and the owner's Taiwan article
(news-1793644208560). The extras came from the code defaults:
NEWS_ARTICLES still carried 3 template articles (Jimin soloists,
FESTA announcement, template welcome) which NewsSection (line 409),
the Home list and the search index all fall back to whenever the
config list is empty/stale. Fix: NEWS_ARTICLES now contains ONLY
the intro article, and migrateMemberPhotos strips those 3 legacy
slugs from any stored config at serve time. The Taiwan article is
untouched and remains a normal Admin-managed article (deletable
from the panel, as the owner asked). Verified via the app's own
published/draft reads: exactly [intro, Taiwan]. Build + tsc clean.

## Batch 55 — Weverse wall: profile pic == cover pic (2026-11-06)

Owner (confirmed via a read-back of the request first): on the
Home Weverse wall, each member's round profile pic and the card's
background cover must be the SAME photo — the member's Weverse
profile photo — with the cover at reduced opacity. The card
background now uses weversePicUrl (was bannerUrl, the Welcome
cover) at opacity-60, no overlay; the profile popup that opens on
tap got the same treatment (cover = weversePicUrl at opacity-70).
Post cards (owner-added posts with their own photo) unchanged.
Build + tsc clean.

## Batch 56 — Trending Showcase auto-fed from owner content (2026-11-06)

Owner chose: the Trending Showcase fills automatically from the
Videos/Concerts they add (no editor, no manual cards). The
component's hardcoded fallback (fake titles like "Dynamic Busan
Reunion Live Stage Remaster", invented 410M views, "HYBE LABELS"
credits, the same White House photo ×5) is DELETED; with no owner
content the section renders nothing. App now builds the cards from
publishedConfig: concerts first (title, cover — the site cover as
fallback when a concert has none, date, Watch → Concert page),
then videos (YouTube thumbnail from the video id, its real
category as tag, Watch → Videos page), ranked #1.. in order,
capped at 10. Section subtitle rewritten honestly. Verified
against live data: 2 owner concerts exist (both will show), 0
videos (cards appear as the owner adds them). Build + tsc clean.

## Batch 57 — Gallery Uploads manager + blank/double photo fixes (2026-11-06)

Owner asked whether Gallery uploads can be deleted/edited from
the panel (they could not), then reported blank and double photos
in the Gallery. Three fixes:

1. NEW Admin Panel tab "Gallery Uploads" (after Media Files
   Manager): lists every photo in the Firestore `media`
   collection with thumbnail, editable title, category dropdown
   (the site's own gallery categories), description, Save and
   Delete. Backed by two admin-auth endpoints:
   POST /api/admin/gallery/update and /api/admin/gallery/delete
   (they sit behind the Batch-24 /api/admin/ gate — verified: the
   same calls WITHOUT a login token are refused). Delete removes
   the Firestore doc and the local cache copy; both actions write
   to the activity log. Verified end-to-end against live data with
   a throwaway test upload: edit changed its title/category in the
   live list, delete removed it, and the temporary test session
   used for the check was removed again afterwards.
2. Blank photos: uploaded photos whose source link is dead
   (expired hotlinks) rendered as big black cards. Grid images
   now report load errors and the card hides itself; the viewer
   shows "This photo could not be loaded" instead of black; items
   with an empty URL are dropped before render.
3. Double photos: getUnifiedItems could emit the same photo
   twice (config list + code defaults, worsened by an index-based
   fallback that borrowed unrelated photos). The index fallback
   is removed (id match only) and the merged list is de-duplicated
   by photo URL.

Build + tsc clean.

## Batch 58 — ARMY Bomb idle fade (2026-11-06)

Owner rule: the floating ARMY Bomb starts fully visible; after
5 idle seconds in the OFF state it fades to 40% opacity; touching
(or hovering) it restores full opacity and restarts the 5-second
count; while the bomb is ON (song playing) it never fades.
Implemented in ArmyBombPlayer with a dimmed state + a 5s timer
effect keyed on the on/off state and the last interaction
(pointer down / pointer enter), with a 1s opacity transition.
Build + tsc clean.

## Batch 59 — Live Stream: caption under the player removed (2026-11-06)

Owner asked for the separately-printed caption under the Live
player to be cut so only the video remains. The title/description
block that rendered under the player (stream title + "💜" and the
description line) is removed from LiveStreamSection. The title
and description are still stored in the live config and editable
in Admin → Live Streaming — they are just no longer printed on
the page. Player, Telegram backup banner, chat and ad order are
unchanged. Build + tsc clean.

## Batch 60 — Caption restored + concert player black screen fixed (2026-11-06)

1. The Batch 59 caption removal was a misunderstanding: the owner
   wanted YouTube's OWN in-player title gone (impossible — it is
   part of YouTube's embed), NOT the admin-written caption under
   the player. The caption block under the Live player is restored
   exactly as before.
2. Concert player black for admin-added links: verified against
   live data — the new São Paulo D03 concert stores a YouTube
   embed URL (ik2l5jDdeeI, the same video that plays fine on the
   Live page via a real React iframe; oEmbed confirms the video
   exists and is embeddable). The concert player injected its
   iframe as an HTML string through dangerouslySetInnerHTML and
   the frame never painted. Replaced with a real React iframe fed
   by a resolveEmbedSrc() helper (YouTube watch/youtu.be/embed/
   shorts/live, Vimeo, VdoCipher/player passthrough) — the same
   pattern as the Live player. Telegram and direct-file branches
   unchanged. Build + tsc clean.

## Batch 61 — Videos page: submission videos appearing then vanishing (2026-11-06)

Owner reported Videos-page videos show sometimes, then vanish.
Two findings:

1. REAL BUG (fixed): YouTubeClone had two writers fighting over
   the video list — an 8-second polling fetch that merges approved
   submissions into the config videos, and a passedConfig sync
   effect that overwrote the list with config-only videos on every
   config refresh. Submission videos appeared, then vanished, in a
   loop. The submissions are now kept in a ref and the config sync
   merges them in instead of wiping them. The spotlight preview
   image also falls back to the site cover instead of a broken-
   image icon when a non-embeddable link has no thumbnail.
2. Data check (no code change): the live database holds 5 video
   submissions — 1 approved (MIC DROP) and 4 rejected (LA Replay,
   ON MV, BTS NORMAL MV, Baltimore Fancam — the ones in the
   owner's screenshot). The submissions endpoint correctly serves
   ONLY approved ones to the public (verified by calling it), so
   rejected items can only have been visible while still approved
   (before rejection) or from a stale browser cache.

Build + tsc clean.

## Batch 62 — Full bug audit + security/session fixes (2026-11-07)

Owner asked to hunt for remaining bugs. Audited: admin tabs vs
render blocks (all present), public nav vs sections (all 18
render), every frontend /api call vs controller handlers, the
show/vanish flicker pattern in other sections (none), live data
health (member files all present; config gallery has some
Pinterest hotlinks + untitled items — owner-editable data, not
code). Found and fixed:

1. SECURITY: the Security tab's "Kill Token" (revoke session)
   called POST /api/admin/security/session/:id/revoke, which had
   NO handler — it fell into the catch-all's fake {success:true},
   so the panel claimed success while the session stayed valid.
   Implemented for real (id = the session token). Verified
   end-to-end: revoked token fails session/check, others stay
   valid, repeat revoke honestly reports "not found".
2. "Logout all devices" (POST /api/admin/logout-all) also had no
   handler — only the current browser was signed out. Implemented
   (clears all sessions); verified end-to-end.
3. The Active Sessions table rendered stored sessions ({token,
   createdAt}) with fields they never had (id, ip, device,
   loginTime, isActive) — real sessions showed blank and
   "Revoked" with no Kill button. The security-settings response
   now maps sessions into the rendered shape, and new logins
   store the full record.
4. Stage-2 login issued tokens that were never registered, so
   they would fail every admin auth check. Now registered like
   stage-1 tokens.
5. Admin Panel's 7-second config sync unconditionally reset the
   draft, wiping in-progress typing in form tabs outside the
   VisualBuilder modal. The sync now skips while an input,
   textarea, select or editable element is focused.

Temporary test sessions used for verification were removed and
the owner's original session list restored exactly. Build + tsc
clean.

## Batch 63 — Password recovery was missing + music honesty (2026-11-07)

Owner reported: even after changing the admin password, the old
default "army7seven" still logs in. Verified against the live
admin doc: the stored hash IS bcrypt("army7seven") — the change
never landed, because (a) the old build's flows were fake-success
(the catch-all again) and (b) the forgot-password recovery
handlers DID NOT EXIST at all: the panel's query/reset calls fell
into the same fake success.

1. Implemented POST /api/admin/forgot-password/query and /reset:
   email must match the admin email; reset verifies the security
   answer (bcrypt) or the backup code, sets the new password hash
   and clears all sessions. The panel's two recovery handlers now
   also check data.success (apiPatch returns HTTP 200 even for
   {success:false}). FULL end-to-end test against live data:
   wrong email rejected, question loads, wrong answer rejected
   with the hash untouched, correct answer reset the password
   (old one died, sessions cleared), login with the temporary
   password worked, the account endpoint changed it back, and the
   owner's original sessions were restored — the live state is
   exactly as before the test (password still army7seven until
   the owner changes it after this deploy).
2. Music check (owner asked): NOTHING on the Music page can
   currently play — the 2 published digital tracks are "One More
   Night" (audioUrl /audio/One_More_Night.mp3, a template-era
   invented path; the file exists nowhere — 404 on the live site)
   and "New Track" (empty URL); the single approved music
   submission is the same dead file; built-in album tracks carry
   no audio source. The MP3 itself was never stored and cannot be
   recovered — the owner must re-upload it (uploads are real since
   Batch 1) or add Spotify links. Code side: the player now SHOWS
   an error in the player bar when a track's file fails to load
   instead of failing silently, and tracks with no playable
   source no longer render as cards.

Build + tsc clean.

## Batch 64 — Favicon was a black third-party icon (2026-11-07)

Owner screenshot: the browser-tab icon showed as an invisible
black square while the header logo was fine. Root cause: the tab
icon was a hotlinked icons8 PNG with color=000000 (a black logo),
and at runtime App.tsx replaced it with the stored config's
seo.faviconUrl — another hotlinked icons8 file. Replaced with
self-hosted icons made from the owner's own purple BTS logo
(public/images/bts-logo.png on its dark background):
favicon.ico (16/32/48), favicon-32.png, favicon-512.png,
apple-touch-icon.png. index.html, admin.html and public/404.html
now link the local files; the seoHtmlInjector and the SPA-route
generator JSON-LD logo point to the site's own favicon-512.png;
defaultSeo.faviconUrl is '/favicon-512.png'; and a serve-time
repair in migrateMemberPhotos swaps any stored icons8 faviconUrl
to '/favicon-512.png' (custom non-icons8 panel values untouched)
— so the tab icon becomes the purple logo as soon as this build
is deployed, no panel action needed. Note: browsers cache
favicons hard; a hard refresh may be needed to see it. Build +
tsc clean; dist verified to contain the new icon files/links.

## Batch 65 — panel-added news get their own share previews
The owner asked whether a NEW news article would show its own
cover when shared. Live check proved it would NOT: per-article
preview pages were generated at build time from CODE defaults
only (after Batch 54 that is just the intro article), so a
panel-added article (their Taiwan article) shared with the
site's default title + main cover. Fix in
scripts/generate-spa-routes.ts: the generator now also fetches
the LIVE published news list from Firestore (public read,
mask=news), merges it over the local list by slug (live wins,
unpublished and the 3 stripped template slugs excluded, data:-URI
covers cleared so they fall back to the site cover), and
generates preview pages + sitemap entries for the merged set;
the fetch is best-effort so an offline build still works. The
script body is now an async IIFE for the await. Verified: build
merged 2 articles and pre-rendered
/news/bts-world-tour-arirang-202-kaohsiung-taiwan with og:title
= the article's title and og:image = its own kpopofficial cover;
tsc 0 errors. HONEST LIMIT (told to the owner): preview pages
are a build-time snapshot — articles existing at deploy time get
pages; an article added after a deploy gets its page at the NEXT
deploy. Until then it shares with the site cover, like gallery
uploads already do.

## Batch 66 — write-quota survival (owner-approved)
On 2026-11-07 ~02:23 Dhaka the Firestore free DAILY WRITE quota
(20,000/day) ran out: a backend login test captured Google's
RESOURCE_EXHAUSTED 'Free daily write units' error. The public site
kept reading fine, but every save hung — worst, the Admin login
spun forever on 'UNLOCKING ARCHIVES...' because logging in saves
a session and the Firestore SDK retries a dead-quota write with
long backoff instead of failing. Two fixes in
src/firebaseController.ts:
(1) WRITE SAMPLING for the view counter: POST /api/stats/view
used one write per visitor session; now ~1 in 10 sessions writes
+10 (total stays accurate on average, local display still +1 per
session) — ~200k sessions/day now fit the free quota.
(2) WRITE TIMEOUT: a withWriteTimeout() race (12s) now wraps every
Firestore write — the four local wrappers (setDoc/updateDoc/
deleteDoc/addDoc) plus the direct fbSetDoc calls in
ensureAdminSeeded, draft save and publish (in place, so the
honest rethrow-on-failure save flows keep their semantics). On
timeout the wrappers take their existing cache-only fallback; the
SDK write is not cancelled and may still land after the quota
resets (midnight Pacific ≈ 2 PM Dhaka). AdminPanel login now also
shows the server's specific error instead of a generic one.
VERIFIED under the live outage via the handler shim: stats/view
returns instantly when unsampled and in ~12.4s (timeout firing)
when sampled; login COMPLETES in ~30s with success + a token
(previously killed at 170s with no result); build + tsc clean and
the dist bundle contains the WRITE_TIMEOUT code. Also confirmed
the owner's 02:16 contact-form test never reached the database
(the inbox holds only one older message from 'simrab') — its save
was caught by the same outage.

## Batch 67 — password change was fake: fixed and proven
The owner reported that in Admin → Security, ANY text in the
'current password' field let the change 'succeed', and the old
army7seven kept logging in while their new password did not.
Both true, proven in code and live data: the panel sends
{ currentPassword, newEmail, newPassword } to
POST /api/admin/security/account, but the handler read
body.email / body.password (never sent), never looked at
currentPassword at all, and returned success with an EMPTY
update payload — a textbook fake success. A REST re-read of
config/admin confirmed the stored hash still matched
army7seven after the owner's change. Fix: the handler now
(1) requires currentPassword and bcrypt-verifies it against
the stored hash (wrong/missing -> success:false 'Current
password is incorrect.'), (2) accepts newPassword/newEmail
(legacy password/email keys kept), (3) returns an honest error
when there is nothing to update, and (4) on an email/password
change clears ALL sessions, as the panel's success toast has
always promised. Both panel forms now require data.success
(not just res.ok) before showing the success toast.
E2E against live data (temp session, full restore afterwards):
wrong current password rejected with the hash untouched;
correct current password saved (fresh REST read: hash matches
the new password, no longer the old); all sessions wiped on
change (6 -> 0); fresh login with the new password succeeded
and with army7seven was refused; the original hash/email/
sessions were then restored exactly (hash matches army7seven
again, sessions back to the original 5, temp token absent).
Build + tsc clean; the built bundle contains the new error
string. The security question/answer save (PUT
/api/admin/security/settings) was checked too — its keys
already matched and it genuinely persists.

## Batch 68 — ARIRANG full-song audio files (owner-supplied, 2026-11-08)
No code changes. The owner supplied the 14 ARIRANG album tracks as
.m4a files (they own the files; sent to Muse on 2026-11-08). They are
self-hosted in `public/audio/arirang/`:
body-to-body, hooligan, aliens, fya, 2-0, no-29, swim,
merry-go-round, normal, like-animals, they-dont-know-bout-us,
one-more-night, please, into-the-sun (~40 MB total).
Context: Firebase Storage cannot host them — this project never had
a bucket, and Google now requires the paid Blaze plan to create one
(owner's rule: free only, so that route is closed; it also explains
why Storage uploads always stalled/fell back to embeds).
After this batch is pushed and Render deploys, each file serves at
https://bangtangallery.online/audio/arirang/<slug>.m4a and Muse
will set each digitalTrack's `audioUrl` to its file URL directly in
the live database (published + draft) — the player prefers audioUrl
over the Spotify link, so visitors then get the full song in the
bottom player with no Spotify login. Until that attach step runs,
the tracks keep playing via Spotify exactly as before. Do NOT set
the audioUrl values before the deploy is live — a set-but-missing
file makes the player show an error instead of the Spotify fallback.

## Batch 69 — Synced (line-by-line) lyrics viewer (2026-11-08)
Owner asked for lyrics that follow the song line by line ("je line
bolbe oi lyrics ashbe cute vabe"). New `src/components/LyricsViewer.tsx`
overlay (mounted once in App next to the player): it reads the
playing track's existing `lyrics` field. If the text carries LRC-style
time tags ([mm:ss.xx]) on at least 3 lines AND the viewed track is
the one playing through the native player, lines highlight as they
are sung — the active line is larger, purple→pink gradient with a
soft glow and a 💜 marker, past lines dim, and the view auto-scrolls
to keep the active line centered. Without time tags it shows the
lyrics as a plain scrollable page. Open it from the new "Lyrics"
button in the player bar header (GlobalMiniPlayer) or from the
per-track Lyrics button in the Music list; both appear ONLY when the
track actually has lyrics text, so nothing shows empty. Plumbing:
AudioPlayerContext gained lyricsTrack/openLyrics/closeLyrics, and
MusicSection's queue mapping now carries `lyrics` into the player.
No data changes: lyrics text itself is owner-supplied (paste timed
.lrc text into the track's lyrics, or send it to Muse to attach in
the database — no deploy needed for the data). Build + tsc clean.

## Batch 70 — Third theme: "ARIRANG" (2026-11-08)
Owner asked for an ARIRANG theme next to Dark/Light: dark near-black
base with a faint warm red tint, purple/pink accents shifted to a
SOFT red/rose ("beshi lal na" — not too red), white text kept, and
the header switch must stay ICON-ONLY (no text label).
- Theme value 'arirang' added to UserPreferences (types.ts),
  SettingsSection (new "Theme ARIRANG" card) and AuroraBackground
  (deep red-black base, rose cursor halo and dot grid).
- Header button cycles Dark -> Light -> ARIRANG -> Dark with icons
  only: Sun (to Light), red Flame (to ARIRANG), Moon (to Dark);
  tooltip names the target theme.
- Styling is a `.arirang` override block in src/index.css (same
  technique as `.light`): glass panels and the purple-950/900 panel
  tints become deep maroon, text/border/bg purple+fuchsia+pink
  utilities remap to rose/red at the SAME opacity, gradient stops
  (from/via/to CSS variables) shift to red/rose, accent shadows,
  rings, glow and inner scrollbars follow. Photos/images untouched.
  Admin Panel is a separate app and keeps its own design.
Build + tsc clean; compiled CSS verified to contain the overrides.

## Batch 71 — Lyrics language toggle: Romanized / Korean / English (2026-11-09)
Owner supplied all three lyric versions per song in chat (Romanized +
[Korean:] + [English translation:]); the Romanized texts were attached
as `lyrics` earlier the same night. This batch attaches the other two
as new track fields `lyricsKo` / `lyricsEn` and adds a language toggle
to the lyrics viewer.
- Data (live DB, both configs, REST-verified lengths): Korean +
  English attached for Hooligan, Aliens, FYA, 2.0, they don't know
  'bout us, One More Night, Please, Come Over; Korean ONLY for Merry
  Go Round and Into the Sun (the paste carried no English section for
  those two). SWIM / NORMAL / Like Animals are single-version songs.
  Copied page junk at section tails (song-title markers, "Follow BTS
  on Bandsintown", the owner's closing chat line) was trimmed.
- LyricsViewer: version list built from whichever of lyrics /
  lyricsKo / lyricsEn are non-empty; pill toggle (Romanized /
  Korean / English) renders ONLY when a track has 2+ versions;
  selection resets to Romanized when a different track opens; the
  LRC sync logic now parses whichever version is selected.
- Plumbing: `lyricsKo`/`lyricsEn` added to the Track type (types.ts),
  MusicSection's local track type, its queue mapping and its
  per-track Lyrics button payload, so the mini player's Lyrics button
  carries them too.
- Admin Panel track editor gained "Lyrics — Korean (Hangul)" and
  "Lyrics — English Translation" textareas next to the existing
  lyrics box, so the owner can edit all three versions.
Build + tsc clean; the toggle label verified in the built bundle.
Data is live immediately; the toggle UI is live after this deploy.

## Batch 72 — Music Quiz with player card gate (2026-11-09)
Owner-requested feature. New `src/components/MusicQuiz.tsx`, rendered
from MusicSection when the new "🎮 Music Quiz" header button is tapped
(ships inside the lazy Music chunk, so the main bundle is unchanged).
- Entry gate (owner requirement): before playing, a visitor MUST enter
  a username AND pick an avatar — one of the 7 member emojis (the bias
  set) or an uploaded picture (resized to 128×128 in the browser).
  The card is saved in localStorage (`bts_quiz_profile`) so returning
  players skip the form; a "Change player card" link reopens it. Name
  and picture never leave the device — zero Firestore writes.
- Game: 10 rounds, 15 seconds each. Question types auto-generated from
  the published tracks: (a) Guess the Song — a 10-second audio clip
  from a random offset of the track's own self-hosted audio (tracks
  without audioUrl skip this type, e.g. Come Over), (b) lyric line →
  name the song, (c) what line comes next, (d) given the title, pick
  its line. Wrong options come from the site's other tracks/lines.
  The "which album" type from the design chat was dropped: every
  current track is from ARIRANG, so it had no wrong answers to offer.
- Scoring: 100 per correct answer + up to +45 speed bonus + +25 streak
  bonus from 3 in a row. Grades: ARMY Legend / True ARMY / ARMY / Baby
  ARMY. Best score in localStorage (`bts_quiz_best`). Result screen
  shares to Telegram/X with the player's name and score. Starting a
  game pauses the main player so clips never overlap the music.
- Admin (Music tab, new "🎮 Music Quiz" card): three instant
  save+publish switches (same proven pattern as Vote Proof) —
  `quizEnabled` (hides the Music page button), `quizAudioEnabled`,
  `quizLyricsEnabled`. Missing flag = ON, so the quiz works before
  the owner ever touches the switches.
Build + tsc clean; quiz strings verified inside the MusicSection chunk.
- Addendum (same night, owner correction): the quiz now ALSO lives on
  the Play Game page — App.tsx renders <MusicQuiz> (lazy, fed from
  publishedConfig) above the existing BTSGlobalQuest block, which is
  kept fully intact including its Adsterra ads. The owner's entry-gate
  wording ("game page e dukhle…") meant this page all along. Music page
  button remains as a second entrance; the quiz chunk stays lazy.
- Final placement (owner, same night): "Just play game e sob quiz
  thakbe" — the quiz lives ONLY on the Play Game page. The Music page
  button and in-Music quiz view were removed again (MusicSection is
  back to its original header/list; verified 0 quiz strings in the
  Music chunk). Admin switches unchanged; quizEnabled now governs
  the Play Game page quiz.
- Owner sizing call (same night): with the quiz now on top, the Quest
  "Coming Soon" block was shrunk — the full-screen min-h-[85vh] hero
  became a compact card (smaller logo, title, emoji stage, padding).
  Nothing was removed: all text, the Telegram and Back to Home buttons
  and the AdsterraAd slot inside it are exactly as before.

## Batch 73 — Quiz Leaderboard (Top 10) with admin moderation (2026-11-09)
Owner picked the leaderboard from the feature list ("Ok" to the top
suggestion). The gate's username + avatar now mean something: finish a
game with a NEW personal best and the score joins the public board.
- Storage lesson (important): scores live in ONE document,
  config/quizScores — NOT a new Firestore collection. The first E2E
  proved the deployed rules PERMISSION_DENY a brand-new collection,
  and the offline-safe write wrappers swallowed the error so the
  endpoint falsely reported success (the exact fake-success trap from
  Batch 67). The config collection is the proven-writable path. The
  doc holds at most 30 entries (best per player, pruned per write);
  board avatars are downscaled to 48×48 client-side (~4 KB each).
- Endpoints in firebaseController: POST /api/quiz/scores (validated;
  keeps the player's higher score; success is claimed ONLY after a
  raw fbGetDoc re-read proves the entry is on the server),
  GET /api/quiz/leaderboard (Top 10), GET /api/admin/quiz/scores and
  POST /api/admin/quiz/scores/delete (admin-gated, delete also
  raw-verified).
- Client: result screen reports saving/saved/failed honestly; the
  board renders under the quiz on the Play Game page (hidden during
  play), highlighting the player's own row.
- Admin: the Music tab quiz card gained a moderation list (load /
  refresh, per-score Delete).
- E2E against live data, all passed: submit → leaderboard shows it →
  lower re-submit does not replace the best → unauthenticated admin
  list refused → admin list shows it → admin delete → raw server read
  confirms it is gone → admin sessions restored exactly.
Build + tsc clean; endpoints verified inside the built apiPatch chunk.

## Batch 74 — Birthday mini-countdown + foam-3D auto wish (2026-11-09)
Owner-designed (read-back confirmed, foam-3D style confirmed, ages
auto-computed): birthdays come from btsData MEMBERS (single source).
- `src/utils/birthdays.ts`: parses member birthdays, returns the next
  birthday + turning age + isToday. Date logic verified on 7 simulated
  dates (next pick, day-of flag, year rollover, ages: Jin 34th on
  2026-12-04, V 31st, j-hope 33rd, Jung Kook 29th on 2026-09-01).
- `BirthdayCountdown`: the small one-line notice the owner asked for,
  placed in the empty space under the Home "Meet BTS Members" portrait
  card — "🎂 Next Birthday: 🐹 Jin turns 34 in 25d 04h : 12m : 33s",
  ticking every second; on the day it becomes a pink greeting line.
- `BirthdayWish`: on a member's birthday, a visitor's first entry of
  the day shows a full wish FIRST (z-10001, above the disclaimer):
  bouncing 🎂, floating 🎈, falling confetti, "✦ HAPPY 34TH BIRTHDAY ✦"
  and the member's name in big foam-3D letters (Baloo 2 from Google
  Fonts + purple→pink gradient + layered drop-shadows), auto-closes
  after ~5s or via ✕, once per visitor per birthday (localStorage).
Build + tsc clean; countdown verified in the built main bundle.

## Batch 75 — PWA: installable app (2026-11-09)
Owner-approved after a how/where explanation. Goal: retention +
speed, zero slowdown (the worker caches static files only).
- `public/manifest.webmanifest`: name/short_name "Bangtan Gallery",
  standalone, portrait, theme/background #070412, icons = the owner's
  purple-logo favicon-512 (any + maskable) and favicon-32; description
  carries the fan-made/not-affiliated note.
- `public/sw.js` (hand-written, conservative): navigations are
  NETWORK-FIRST (a deploy is never hidden by a stale page; cache is
  only the offline fallback); /assets, /images, /audio are
  stale-while-revalidate; /api/* and ALL cross-origin traffic
  (Firebase, YouTube, Spotify, Adsterra) are never intercepted;
  non-GET untouched. Old caches deleted on activate. Bump the CACHE
  name if this logic changes.
- Registration in src/main.tsx only (production, public app; the
  admin app never registers it). index.html gained the manifest link,
  theme-color and iOS standalone metas (apple-touch-icon existed).
- `src/utils/installPrompt.ts` captures beforeinstallprompt once at
  module scope; `src/components/InstallApp.tsx` renders (a) a slim
  Home card that appears ONLY when the browser offers an install or
  on iOS (Share → Add to Home Screen instructions), with a 14-day
  dismiss, and (b) an always-honest Settings card (installed /
  installable / how-to states). Placed after SupportersWall on Home,
  before the Accent card in Settings. Ads untouched.
Build + tsc clean; sw.js + manifest verified in dist, manifest link
in the built pages. Real install prompt behavior can only be
confirmed on a phone after deploy (Chrome/Android).

## Batch 76 — Concert Mode (2026-11-09)
Owner picked it from the feature list ("Concert Mode banao").
- New `src/components/ConcertMode.tsx`, mounted once in App and
  opened from a gradient button at the top of the Concert page
  ("Enter Concert Mode — turn your phone into an ARMY Bomb").
- Full-screen overlay (z-10005): dark color-washed background with
  drifting glow orbs; the owner's real ARMY Bomb photo
  (/images/army-bomb-on.png) floats centre with a coloured glow,
  pulsing — fast (~120 BPM) while the main player is playing,
  slow breathing pulse when idle; Party/Calm can be forced.
  Shows the now-playing song title from the player context.
- Colours: Borahae Purple / Hot Pink / ARIRANG Red / Rainbow Wave
  (hue-rotate). Controls auto-hide after 3.5s, tap brings them
  back; Exit button + Esc close. Opening requests fullscreen and
  a screen wake lock, both best-effort (mode works without them).
- Pure local animation: no network, no database writes, the
  component renders nothing while closed — zero site slowdown.
  Animations (.cm-pulse/.cm-bob/.cm-drift/.cm-hue) in index.css.
Build + tsc clean; markers verified in the built bundle.

## Batch 77 — Flash (intro) screen: tap-to-skip + once a day (2026-11-09)
Owner asked whether the flash screen has a problem; the honest
findings were (a) it plays on EVERY visit/refresh (~3.5s total)
and (b) there was no way to skip it. Owner chose both fixes:
- Preloader: tapping anywhere (onPointerDown) completes it
  immediately; a small pulsing "Tap to skip" hint sits under the
  progress bar. The 2.8s auto-timer stays as the no-touch path.
- App: introLoading now initialises from a localStorage day
  stamp (`bg_preloader_day` = Date.toDateString()); it shows
  only when the stamp differs from today, and completeIntro()
  writes the stamp on completion/skip. Embed mode unchanged
  (never shows). Animation itself untouched.
Build + tsc clean; markers verified in the built bundle.
(Note: the first build attempt was interrupted by a service
restart; source edits were intact and the batch was rebuilt and
re-verified from scratch.)
Amendment (same day, owner order): the "Tap to skip" hint text
was REMOVED again — tapping still skips, silently, with no
visible text. Verified 0 occurrences in the built bundle.

## Batch 78 — ARMY Calendar (#2) + Play All / Shuffle (#4) (2026-11-09)
Owner picked items 2, 4, 6 from the feature list; #6 (announcement
bar) is designed and awaiting the owner's OK on the read-back.
- #4 Music: Play All + Shuffle buttons under the Music header
  (shown when 2+ tracks). Queue building refactored into a shared
  buildQueueItems(list) used by per-track play (unchanged
  behaviour), Play All (sorted order) and Shuffle Play
  (Fisher-Yates shuffle of the visible list). Plays in the single
  bottom player as always.
- #2 Events: List/Calendar toggle at the top of the Events page.
  New ArmyCalendar.tsx (inside the lazy Events chunk): month grid
  with prev/next/Today, coloured dots (pink birthday, purple
  concert, rose event), today ring, tap-a-day detail panel.
  Sources: member birthdays from utils/birthdays (site member
  data), events from the Events items (countdownTarget/date),
  concerts from publishedConfig.concerts (passed via App).
  Nothing fetched, nothing written.
Build + tsc clean; markers verified in the Events/Music chunks.

## Batch 79 — Announcement Bar (#6) (2026-11-09)
Owner approved the read-back design ("Thk ache koro") with the
reminder that the site UI stays English-only — all strings are
English. Slim bar above the header on every public page:
- Public `AnnouncementBar.tsx` (in App above the header): renders
  only when config.announcementEnabled === true and the text is
  non-empty. Gradient by announcementColor (purple/pink/red),
  optional link + label, visitor dismiss (✕) stored per version
  in localStorage (`bg_announce_dismissed`); saving a new
  announcement (version bump) shows it to everyone again.
- Admin: Dashboard card with ON/OFF pill (instant save+publish),
  text (140 chars), optional link + label, colour picker and a
  Save & Publish button — the toggleQuizFlag instant pattern;
  form state syncs from draftConfig by announcementVersion so
  the 7s panel poll never stomps typing.
- Fields are plain config fields (draft/published) — no
  controller change needed.
E2E NOTE (honest): the live round-trip test at ~13:45 Dhaka hit
the day's write quota (RESOURCE_EXHAUSTED, see below): the
draft save DID land (announcementVersion 1, enabled=false,
empty text — inert defaults), the publish step did not, so the
published config is untouched and the site shows nothing. The
save path itself follows the proven Batch 72/73 pattern; the
bar will be fully testable after the code push.
Build + tsc clean; markers verified in both bundles.

## QUOTA REGRESSION (found 2026-11-09 ~13:46 Dhaka)
The free daily write quota was EXHAUSTED again — explicit
Firestore RESOURCE_EXHAUSTED ("Free daily write units per
project") on a probe write, hours after the 08:02 overnight
check PASSED. So Batch 66's sampled counter fixed the overnight
burn, but something still consumes the 20k/day writes by early
afternoon. Root cause NOT yet identified — needs a code audit
of every Firestore write path in the live build (no DB writes
required for the audit). Saves resume at the ~14:00 Dhaka reset.

## Batch 80 — Videos page: approved submissions only (2026-11-09)
Owner's screenshot showed REJECTED submissions on the public
Videos page. Root cause: GET /api/video/submissions filters to
approved only for UNAUTHENTICATED requests; the owner's phone
browser holds the admin token, so the endpoint returned every
status and YouTubeClone merged them all. Ordinary visitors were
never affected. Fix is client-side and unconditional: the merge
in fetchConfigAndVideos now filters `s.status === 'approved'`
before dedupe (subsRef only ever holds that filtered list, so
the passedConfig sync effect is covered too). Also the card
date fallback now uses createdAt before "now". Verified in the
built YouTubeClone chunk. Admin moderation keeps using the
endpoint's full list via the panel's own path.

## Batch 81 — Cloudinary Layer 2 CONFIGURED (2026-11-09)
The owner created a free Cloudinary account and an unsigned
upload preset (values supplied via their own console
screenshots): cloud name `rruc7kce`, preset `bangtan_upload`.
Both are now set in src/config/media.ts (public identifiers by
design; the API secret is not used and must never be added).
The upload flow already tries Cloudinary first in all three
controller upload paths (media/upload, admin media/upload,
admin media/replace), so after this batch is pushed, panel image
uploads go to Cloudinary (25 GB free) and Firestore stores only
the URL. Live test at build time returned "Upload preset not
found" — the owner had not yet pressed Save on the preset form;
once saved, no further code change is needed and the upload
path goes live with the push. Build + tsc clean; both values
verified in the built apiPatch chunk.
Batch 81 follow-up (same day): the owner's first save of the
preset landed as Signed (list badge showed "Signed"), so the
test upload failed with "must be whitelisted for unsigned
uploads". After the owner re-set Signing Mode to Unsigned and
saved again, the live unsigned test upload PASSED — a real file
is served from res.cloudinary.com under folder bangtan-gallery.
Layer 2 is fully live-ready; it activates site-wide with the
next push (the values ship in the bundle).
Batch 80 addendum: while rendering a phone-width preview of the
Batch 78 calendar, its header (title + month controls) could
collide on narrow screens — the header is now flex-wrap and the
month label min-width is smaller on mobile, so the controls wrap
under the title instead of overlapping. Verified in the preview
render and a clean rebuild.

## Batch 82 — SWIM article cover asset (2026-11-09)
The owner picked the SWIM news cover themselves (Pinterest):
the official SWIM nautical concept photo (all 7 on a ship
deck). The live article's featuredImage/imageUrl/gallery now
point at the pinimg URL (works immediately, same pattern as
the Taiwan article's external cover). A self-hosted copy is in
public/images/news/swim-stage-cam-cover.jpg — after the next
push, swap the article's cover fields to
/images/news/swim-stage-cam-cover.jpg so it no longer depends
on the Pinterest hotlink.

## Batch 83 — V × BAZAAR Korea article assets (2026-11-09)
The owner ordered a "TAEHYUNG X BAZAAR KOREA" news article
with 4 Pinterest photos (the 4th = cover) — published live to
the database the same day (news 6 → 7, verified). The 4 photos
are self-hosted copies in public/images/news/ (v-bazaar-cover
.jpg + v-bazaar-1..3.jpg) while the live article points at the
pinimg URLs; after the next push, swap the article's
featuredImage/imageUrl/gallery to the local /images/news/
paths (same pattern as Batch 82's SWIM cover).

## Note — V Weverse LIVE replay cover (2026-11-09, data-only)
The owner supplied the cover still themselves (from the live).
It was uploaded to their Cloudinary (the Batch 81 account) and
the concert entry's coverUrl/videoPosterUrl point at the
Cloudinary URL — live immediately, no push or later swap
needed. A local copy also sits in
public/images/news/v-weverse-live-cover.jpg.

## Batch 84 — Play Game "Coming Soon" block shrunk to a strip (2026-11-09)
The owner pushed Batches 71–81 live and screenshotted the Play
Game page: the quiz + leaderboard work, but the BTSGlobalQuest
block under the leaderboard was still a big separate section
(logo orb, badge, title, emoji loader, poster-size Telegram
button, Back to Home). Per the owner's redesign it is now a
slim strip: one line "🎮 More updates coming soon — stay
tuned! 💜", a small pill Telegram button, and the AdsterraAd
type 8 slot — the ad is untouched, exactly as ordered. The
"Play Game - Coming Soon" hero is gone (verified absent from
the built chunks; new strip verified in the BTSGlobalQuest
chunk). Build + tsc clean.

## Batch 85 — Music Quiz clips play FULL songs / leak into next question (2026-11-09)
Live bug reported by the owner after the Batch 71–81 push:
Guess-the-Song clips ran to the end of the track and kept
playing into the next question. The old engine paused only
from a setTimeout armed inside loadedmetadata, which the
.m4a seek dance on Android could outrun. The clip player is
rebuilt: play starts immediately, the seek happens once on
metadata, and a 250 ms watcher enforces the 10-second window
by playback position AND wall-clock (plus a hard backstop);
stopClip now fully tears the element down (pause + src
removed) and also runs in the question-effect cleanup, so
every transition — answer, timeout, phase change, unmount —
kills the clip. Build + tsc clean.

## Batch 79 E2E — CLOSED LIVE (2026-11-09 evening)
After the owner's push, the announcement save path was run
end-to-end through the real handlers (draft POST -> publish
POST) with a temporary admin session (restored after). Result:
published config verified twice (SDK + independent REST) —
enabled, text, link, label, colour and bumped version all
landed. The V-live announcement is now showing on the site.
Shim note for future E2Es: config endpoints expect the body
as a parsed OBJECT, not a JSON string.

## Batch 86 — Disclaimer once per day (2026-11-09)
Owner rule change (supersedes the old every-visit rule): a new
visitor MUST see the disclaimer; afterwards it shows only
once per day. App.tsx now gates the auto-trigger on the
localStorage day stamp `bg_disclaimer_day` (same pattern as
the Batch 77 preloader gate); the stamp is written when the
popup closes (Got it / × / auto-dismiss), never for admin
previews, and if storage is unavailable the popup still shows
(must-show wins). Build + tsc clean; stamp verified in the
built main bundle.

## Batch 87 — Concert Mode crowd + floating bomb light link (2026-11-09)
Owner redesign: the single giant center bomb (far too big on
laptop) is now a crowd of ~30 small ARMY Bombs in four depth
rows, each swaying on its own timing (cm-sway) with the shared
colour glow and music-tempo pulse — like a real concert ocean.
And the floating ARMY Bomb (Body to Body) is now "connected":
while it is ON it wears the same treatment — cm-sway on its
wrapper plus the bomb-glow pulsing drop-shadow (new keyframes
in index.css). Controls/colours/tempo logic unchanged.
Also (data-only, same evening): the Events list was blank
because all 4 stored events are past — 13 upcoming entries
were added to both configs (9 ARIRANG tour stops mirrored from
the site's own countdown carousel + Jin/V/j-hope/SUGA
birthdays), verified 4 -> 17 events with 13 upcoming. The
ARMY Calendar reads the same lists, so both views filled.

## Batch 88 — Next event glows in the Events list (2026-11-09)
Owner rule: the soonest upcoming event must stand out from the
rest of the list. In the Upcoming tab (sorted soonest-first)
the first card gets the .evt-glow treatment — a pulsing
purple/pink box-shadow animation (new keyframes in index.css),
a fuchsia border and a badge: "🎉 Today!" on the day itself,
"🔥 Next Up" otherwise. All other cards unchanged. Build +
tsc clean; badge + glow verified in the built Events chunk/CSS.

## Batch 90 — Tour Setlists & Surprise Songs section + Concert filter tabs (2026-11-09, code/zip; seed data LIVE in published config)

Owner order, read back and confirmed twice (scope: ALL completed shows; country option kept; 3 boxes per row): (1) a new Concert-page section AFTER the bottom ad — **"🎤 ARIRANG World Tour — Setlists & Surprise Songs"**: one box per completed concert (title = City · Country + date, venue line, 🎁 Surprise Song highlight block, full setlist behind a "View full setlist (N songs)" expand toggle; grid 1 / sm:2 / lg:3 per row). (2) Owner manages future concerts from the Admin Panel: new manager card at the top of Admin Panel → Concerts (list + form: City*, Country, Venue, Date*, Surprise songs one-per-line, Setlist one-per-line; Add/Update/Delete with instant save+publish via the announcement-bar pattern). (3) Concert-page filter tabs under the "Recent Concert Replay" header (standalone page only): **All / Concert / Weverse / Others** with per-group counts, classified from each replay's category/location/title (Weverse first, then concert, else Others); the card grid renders the filtered list; an empty group shows "No replays in this group yet 💜". Data model: plain config array `tourSetlists` ({id, city, country, venue, date, surpriseSongs[], setlist[]}) — sanitizeConfig spreads it through; public component `src/components/TourSetlists.tsx` renders nothing when empty; RecentConcertReplay takes a `setlists` prop (App passes publishedConfig.tourSetlists). Ads untouched.

### Seed data — verified research, tiered honestly (2026-11-09)
A 13-agent research pass over setlist.fm + corroborating trackers established the tour actually ran **62 completed shows** (Apr 9 – Oct 31, 2026; the site's countdown only listed the Europe leg onward). Every readable setlist shares a fixed 21-song core (Hooligan … Dynamite) + **2 rotating encore surprise songs** + Please/Into the Sun; Busan deviates (NORMAL in Korean, One More Night instead of Please; Jun 13 had 3 surprises, 24 songs). Seeded into the **published** config (REST-verified: 49 entries): **35 shows with full setlists** (Tier A — read directly from setlist.fm: Tampa ×3, Munich ×2, São Paulo ×3, Madrid Jun 26, Brussels Jul 2, East Rutherford Aug 2, Arlington Aug 16, Toronto Aug 23, Mexico City May 10; Tier B — setlist.fm page structure/annotations slot-matched with transcriptions: Las Vegas ×4, Busan ×2, Madrid Jun 27, Brussels Jul 1, London ×2, Paris ×2, East Rutherford Aug 1, Foxborough ×2, Baltimore ×2, Arlington Aug 15, Toronto Aug 22, Chicago ×2) and **14 shows with surprise songs only** (Tier C pairs corroborated by multiple trackers: Goyang ×3, Tokyo ×2, Lima ×3, Santiago ×3, La Plata ×3 — full lists withheld until live-browser verified). **The remaining 13** (Los Angeles ×4, Bogotá ×2, El Paso ×2, Mexico City May 7/9, Stanford ×3) were read in full from setlist.fm on 2026-11-09 evening (see Batch 90 addendum). **62-show sync COMPLETE (2026-11-10 ~14:24 post-quota-reset sync, REST-verified): both `config/published` and `config/draft` now hold all 62 entries with full setlists — the Admin Panel → Concerts setlist manager reads the full list and the owner can manage it freely.** Build + tsc clean; "Surprise Song" verified in the built RecentConcertReplay chunk and "Tour Setlists" in the admin bundle.

## Batch 89 — Tap Wave + Time Capsule + Days Counter (2026-11-09)
Three owner-picked "uncommon" features:
(3) TAP WAVE (ConcertMode): tapping the crowd sends a flash of
light bomb-to-bomb from the tap point (cm-wave-flash keyframes
+ per-bomb delay by x-distance); controls hint updated.
(4) ARMY TIME CAPSULE (Events page, below the existing ad —
ads untouched): visitors seal a letter (name + bias emoji +
<=300 chars); letters live in config/timeCapsule (one doc —
no new collection). The public GET returns ONLY the count
until FESTA, June 13 2027 00:00 KST, when the letters become
the wall. Endpoints: GET /api/capsule, POST /api/capsule/
letters (raw re-read verified, cap 500), admin list/delete
under the /api/admin/* gate; moderation card in Admin Panel →
Festa Events. FULL E2E PASSED live: seal -> count 1 with no
letters exposed -> admin list -> delete -> count 0.
(5) DAYS WITH BTS (Home, just before Supporters Wall &
Community): slim TRANSPARENT strip, no card — "ARMY has been
with BTS for 4,897 days · hh:mm:ss" ticking every second from
the June 13, 2013 debut. Build + tsc clean.

## Batch 91 — ARMY World Map + country on every submission (2026-11-09)
Owner-picked from the fresh-ideas list (20:10), approved with
additions (20:15): (a) build the map; (b) Supporters Wall AND
any submission must require a Country, and that country lights
the map; (c) Vote Proofs must fully follow the admin switch.
- Data generated from NASA Blue Marble (public domain):
  src/data/worldDots.ts — 124×52 dotted land grid (1,946 dots,
  lat 90..-58, Antarctica cropped). src/data/countries.ts —
  197 countries with pin coordinates.
- src/components/ArmyWorldMap.tsx (Home, right after
  SupportersWall): canvas map, glowing pins sized by count,
  labels for the top 5, top-6 chips, Join bar (pick country →
  pin; Change moves your pin). Counts start at ZERO and grow
  only with real joins/submissions — no fake numbers.
- Storage: ONE doc config/armyMap {counts:{}} (rules-safe).
  Endpoints GET /api/army-map and POST /api/army-map/pin
  (validates against the country list; previous-country change
  decrements; success only after a re-read).
- Country required (shared CountrySelect, choice remembered in
  localStorage bg_country, pre-fills everywhere) on:
  SupportersWall (also shows 🌍 country on the card + pins),
  YouTubeClone video submit, MusicSection track submit,
  FeedbackSection, ContactSection. A successful Vote ballot
  with proofs ON also pins its country. FanArtSection has no
  visitor submit form (display-only) — nothing to wire.
- Vote Proofs switch: NO CODE CHANGE NEEDED — the gating chain
  was verified complete (panel toggle → voteProofEnabled
  instant save+publish → the whole board block is wrapped in
  {voteProofEnabled && ...}; OFF hides the entire section).
- E2E honesty note: validation and reads verified live. Under
  the evening's exhausted shared write quota the pin's first
  version (offline-safe wrapper write) claimed success while
  nothing persisted — CAUGHT by the REST check (config/armyMap
  404 = no test data ever landed). Fixed: the handler now uses
  withWriteTimeout(fbSetDoc) raw write; re-tested under the
  same exhausted quota it returns an honest failure. Positive
  persistence re-test pending the quota reset (same raw-write +
  re-read pattern as the proven capsule/quiz endpoints).
- Build + tsc clean; map strings verified in the built chunks.
Code/zip only — live after the owner's push.

## Batch 92 — ARMY Dictionary (2026-11-09)
Owner-picked from the fresh-ideas list; design approved with
three conditions (20:19-20:20): NO book emoji — a Lucide icon
instead; full Admin Panel management; site-matched design.
- src/data/dictionaryEntries.ts: 50 starter entries (Fandom
  Words 15, Nicknames 13, Iconic Lines 12, Member Phrases 10) —
  only widely-documented terms with conservative origin notes;
  nothing invented. Also the page/panel fallback.
- src/components/DictionarySection.tsx: own lazy chunk; sidebar
  tab "ARMY Dictionary" (BookMarked icon, fuchsia) between News
  and Events; route /dictionary (path<->tab both ways, SPA route
  + sitemap 41 URLs); header = gradient icon tile (BookMarked),
  search (term/meaning/member/origin), category chips, card
  grid 1/2/3 cols with category+member pill, term, meaning,
  origin. Entries come from publishedConfig.dictionaryEntries,
  falling back to the starter set when the config has none.
- Admin Panel: new sidebar tab "ARMY Dictionary" — list +
  add/edit/delete (term*, category select, member, meaning*,
  origin) with instant save+publish (setlist pattern). Its list
  also falls back to the starter set, so a first save writes the
  full list — no wipe hazard.
- Data seed: attempted 2026-11-09 evening, BLOCKED by the
  exhausted shared write quota (REST-verified absent in both
  configs). **Seeded 2026-11-10 ~14:24 post-reset sync
  (REST-verified: 50 entries in both `config/published` and
  `config/draft`); the seed file has been deleted.** Page +
  panel work fully via the fallback until the seed lands.
- Build + tsc clean; chunk/route/sitemap verified.
Code/zip only — live after the owner's push.

## Batch 93 — ARMY Streaming Goals (2026-11-09)
Owner-picked (feature list #4) and design-approved after their
own challenge: the percentage must NOT come from site views
(too few) and not from zero. Final source: the songs' REAL
Spotify stream totals from the public Spotify counter
(kworb.net, read 2026-11-09; daily gains cross-checked exactly
against b-cd.app's homepage — b-cd's own table is login-walled).
Placement + layout CORRECTED by the owner the same evening
(with a screenshot of the track list): the section sits AFTER
the Music track list, and it is NOT cards — rows in the track
list's own style inside one box, FIVE rows visible, the rest
scroll DOWN inside the box (an earlier sideways-card version
was built and replaced before delivery).
- src/data/streamingGoals.ts: 15 goals (all ARIRANG tracks +
  Come Over) with real counts + next-milestone goals — SWIM
  1,040,872,911→1.1B; NORMAL 433,476,354→450M; Body to Body
  432,177,583→450M; Hooligan 397,974,696→400M; 2.0
  392,011,009→400M; FYA 335,274,609→350M; they don't know
  'bout us 330,760,583→350M; Like Animals 324,601,854→350M;
  Aliens 319,440,602→350M; Merry Go Round 287,688,905→300M;
  Into the Sun 279,784,923→300M; Please 272,141,483→300M;
  One More Night 265,288,328→300M; No. 29 214,220,827→250M;
  Come Over 193,850,506→200M. updatedAt "Nov 9, 2026".
- src/components/StreamingGoals.tsx in MusicSection (mounted
  after the track-list block): one box, header (Target icon,
  "Spotify streams · Updated: <latest>"), a max-h-[392px]
  scroll area of track-list-style rows — rank, cover, title +
  green ♪ Spotify badge, animated goal bar, "current / goal ·
  % · X to go · Open in Spotify", purple Play button (plays
  the matching track in the site player). Exactly ~5 rows
  visible; the rest scroll down inside. Config
  (streamingGoals) wins over the built-in snapshot; empty
  config falls back to it.
- Admin Panel → Music: "🎯 Streaming Goals" card — per-row
  Streams/Goal number inputs, delete, add-goal form, one Save
  & Publish (stamps updatedAt automatically). Config seed is
  Job D of the 2026-11-10 post-reset sync cron (skips any doc
  the owner already saved from the panel).
- Build + tsc clean; string verified in the MusicSection chunk.
Code/zip only — live after the owner's push.

## Batch 94 — Visitor Profile system (light, admin-approved renames) (2026-11-09)
Owner-designed, approved via read-back + options tap: NO
password accounts. The profile is browser-local and ONLY its
browser can edit it.
- src/utils/profile.ts: localStorage `bg_profile` {id, name,
  emoji, photo, bias, country, createdAt} + `bg-profile-changed`
  event. ensureProfile() creates it from a successful
  submission ONLY when none exists (later submissions never
  silently rename it).
- Auto-create hooks at every name-bearing success point:
  Supporters Wall join, Vote ballot, Video submit, Music
  submit, Feedback, Contact.
- Header (App.tsx): gradient round profile button at top-right
  before the theme toggle (photo / emoji / 💜), opening
  src/components/ProfilePanel.tsx (also mountable from scratch:
  a Create form for visitors who have not submitted yet).
- Panel: view (avatar, name, bias, country, member-since,
  request-status banners), Edit (photo upload resized to
  128px, member-emoji chips, bias select, country select —
  all apply instantly), Log Out (two-tap confirm; clears the
  profile from this browser; public posts stay as-is).
- NAME changes are approval-gated: POST /api/profile/
  request-edit stores the request in config/profileRequests
  (one doc — rules-safe; raw write + re-read verify; one
  pending request per profile) and the panel ALSO emails a
  copy via the FormSubmit route the contact form uses.
  POST /api/profile/request-status lets the visitor's browser
  learn the outcome on next open — an approval auto-applies
  the new name locally.
- Admin Panel → Support: "💜 Profile Name Requests" card —
  pending list (old → new, time, note) with Accept/Reject.
  POST /api/admin/profile-requests/decision on accept renames
  exact matches across users.displayName, config/timeCapsule
  letters, voting_submissions.username, news_comments.username
  and feedbacks.name, records renamedCounts, and is verified by
  a raw re-read before claiming success.
- Validation paths E2E-verified live (bad id / same name /
  short name / unknown status). The positive write path was
  quota-blocked the same evening and is Job E of the
  2026-11-10 post-reset sync cron.

## Batch 95 — Home hero news card mobile height (2026-11-09)
Owner screenshot complaint: the Home featured-news card's
cover/height is too big on mobile. Cause: min-h-[460px] at
every size. Per the owner's own suggestion the mobile card is
now a 3:2 cover frame (aspect-[3/2]; long titles can still
grow it a little past the ratio — the text never clips),
sm:min-h-[420px], md:min-h-[500px] unchanged; content padding
tightened on mobile (p-5 sm:p-6 md:p-10, space-y-3). Desktop
look untouched; the wide mobile frame also crops landscape
covers far less.

## Batch 96 — Home wide-banner ad placement (2026-11-09)
Owner-requested (with a screenshot of the real AliExpress
banner running inside a news article): add ONE wide banner on
Home, after the Quotes section and before the Tour section;
square units excluded. This is the owner's own existing
Adsterra inventory — the ads rule (never modify/remove the
ads code) is untouched: no existing ad changed; ONE additional
instance of the same component was placed.
- App.tsx Home, between BTSQuotesCarousel and
  TourCountdownCarousel: <AdsterraAd type={5} /> — the 468×60
  banner, the same unit as the in-article slot after the 5th
  paragraph (type 8/4 are the 300×250 squares the owner
  excluded).

## Batch 97 — Wider desktop body (2026-11-09)
Owner's laptop screenshots: the site body looked too narrow
with too much empty black space on both sides. Cause: the
shell containers (header, main, footer ×2) were capped at
max-w-7xl = 1280px on a ~1920px screen. All four now
max-w-[1600px]: desktop content sits much wider, side gaps
shrink; ≤1280px screens (phone/tablet) are unchanged.

## Batch 98 — Light-mode text fixes + Spotify badge link (2026-11-09)
Four owner screenshots, all "white mode e text dekha jaina":
(1) Tour countdown photo card — its overlay text had no
on-media marker, so the light rules flipped it dark ON the
photo. Card root now carries on-media; index.css on-media
gained gray-400 + the stone family.
(2) Live chat writing area — the header/picker/form strips use
bg-black/20, which the general light flatten list never
covered, so the strips stayed dark with unreadable text. The
three strips now carry a chat-strip marker; .light .chat-strip
is a light lavender panel.
(3) Lyrics viewer + (4) Music track names — one root cause:
text-stone-100/200/300/400 had NO light flip at all (song
titles, artist lines, the lyrics sheet title and plain lyrics
all use stone). index.css now flips stone-100/200 to deep ink,
stone-300/400 to readable dark grays; the lyrics sheet also
gets a white panel + light language bar + a solid deep-purple
active line (the gradient-clip text washed out on white).
Plus the owner's feature ask: the green "Spotify" badge on
each Music track row is now a real link — it opens that
track's own Spotify page in a new tab (canonical URL parsed
from the track's spotifyUrl/embed; stopPropagation so the row
does not also start playing; tracks whose Spotify reference
cannot be parsed keep the plain badge).

## Batch 99 — Slim twin buttons on the Concert page (2026-11-09)
Owner: the big "Enter Concert Mode" button should be smaller,
with a second "Setlists" button beside it linking to the
surprise-songs section; both slim in height. The Concert view
header is now a two-button row (max-w-2xl): gradient
"✨ Enter Concert Mode 💜" (flex-1, py-2.5, whitespace-nowrap;
the long tagline was dropped so the slim one-line height
holds) + outlined "🎤 Setlists ↓" which smooth-scrolls to the
setlist section. TourSetlists root gained id="tour-setlists"
+ scroll-mt-24 so the sticky header never covers its title.

## Batch 100 — Dictionary: compact header + card copy button (2026-11-09)
Owner drew a line under the Dictionary subtitle: the heading
should end there, then the content. Header compacted: section
top padding 8→5, icon tile 14→11, title 3xl/4xl→2xl/3xl,
space-y-3→2, search margin 7→4 and padding 3→2.5, chips
margin 5→3, grid margin 7→5 — the cards now start ~70px
higher. Also the owner's copy ask: every dictionary card has
a copy icon at its top-right; tapping it copies
"Term — meaning (+ origin) — ARMY Dictionary · Bangtan
Gallery" to the clipboard (Clipboard API with a textarea
fallback) and the icon flips to a green check for ~1.6s.

## Batch 90 addendum — Tier C full setlists READ (2026-11-09 ~23:37)
The 14 surprise-only shows (Goyang ×3, Tokyo ×2, Lima ×3,
Santiago ×3, La Plata ×3) were read in full on setlist.fm via
the live browser. All 14 follow the standard 23-song frame
with the seeded surprise pairs confirmed in place. One real
deviation: Santiago Oct 17 lists 24 entries — "2.0" was
played, a stage malfunction followed, NORMAL played, then
"2.0" was reprised; both performances are kept in order.
Titles were normalized to the plain style of the other 48
(annotations like "(remix)"/"(Live debut)" dropped; printed
RUN/Save ME/HOME/JUMP case-fixed). seed-setlists-draft.json
now holds 62/62 entries with full setlists (1,428 songs) —
tomorrow's 14:24 sync (Job A) will publish them; the Concert
boxes gain their "View full setlist" expanders from data
alone, no push needed.

## Batch 101 — Music Quiz play-button lag fix (2026-11-09)
Owner: the quiz clip button lags — slow to start, slow to
stop. Cause: Batch 85's engine created a NEW Audio element on
every tap, so each play/replay re-downloaded the .m4a and
re-seeked before any sound; there was also no pause at all —
the button only restarted the whole load. New engine: every
audio question gets ONE element, preloaded in startGame
(right after the Start tap, so mobile autoplay rules allow
the buffering); play seeks on the buffered element (near-
instant); the big button is now a true toggle (⏸ pause keeps
the buffer and position window; ▶ resumes/replays on the same
element); the playing icon follows the element's real
play/pause events. Batch 85's hard guarantees are unchanged:
the 10s window is still enforced by position + wall-clock,
and answering / changing question / unmount still tears the
element fully down, so a clip can never leak into the next
question (the owner's standing rule).

## Batch 102 — Unique usernames for profiles (2026-11-09)
Owner: "ek username ek bar" — one username, one owner.
Today register blindly overwrote the users doc per name, so
duplicates were wide open. Now: a users record can carry a
profileId claim; /api/users/register refuses (success:false,
error 'taken') when another profile owns the name, anonymous
mirror writes never mutate a claimed record, and the first
profile to register an unclaimed name claims it. New
POST /api/profile/check-name reports taken-ness;
request-edit also rejects names owned by another profile.
ProfilePanel: create checks first and rolls back if the claim
race is lost; opening the panel claims an existing profile's
name (with a plain warning if it is already owned); an
approved rename claims the new name. E2E 2026-11-09 ~23:44:
check-name answered correctly for a free name; the claim
WRITE hit the still-exhausted quota (RESOURCE_EXHAUSTED) and
the handler fell back honestly — the taken-path proof waits
for the quota reset + push, like the other pending proofs.

## Batch 103 — Setlist boxes: no more "the others opened" (2026-11-09)
Owner screenshot: expanding one setlist box made its row-mates
look opened too (tall empty boxes). Cause: the 3-column grid
stretched every box in the row to the expanded box's height.
First fix attempt (accordion auto-close) was rejected by the
owner — "off koiro na, jeta khulbo sudhu oita khulbe, auto off
hobe na". Final: per-box open state exactly as before (a box
stays open until its own button closes it), and the grid is
items-start so boxes keep their natural height.

## Batch 104 — Player upgrade: full-screen, movable, favorites (2026-11-10)
Owner's picks from the player-ideas list: #5 movable + #7
favorites, then clarified with the minimized-player shot:
"eta ke full screen e move korano jabe", and reported the
Music rows' heart "kaj kore na" (it only tinted itself —
there was nowhere to SEE the favorites, and its tap target
was tiny on a phone).
- FULL-SCREEN Now Playing: a Maximize button in the player
  header opens a full-screen view (z-10004): the track cover
  blurred as the ambient background, a big cover, title/artist,
  seek bar + times (or the Spotify embed for Spotify tracks),
  big controls (shuffle/prev/play/next/repeat), volume, a
  Lyrics shortcut, and a heart. Chevron-down or Esc exits;
  body scroll locks while open.
- MOVABLE: the old whole-card drag (tight ±150px cage, fought
  every button, forgot its place) is replaced — drag ONLY
  from the header strip (grip icon; buttons/sliders never
  drag), free movement within the viewport, the position is
  saved (localStorage bts_player_pos) and double-clicking the
  strip resets it. Centering now uses margin auto so motion's
  transform offsets stay honest.
- FAVORITES, end to end: the header heart toggles the playing
  track in the SAME bts_music_favorites list as the Music
  rows (a bts-favorites-changed event keeps player, rows and
  the new filter in sync live); Music gained a "Favorites (n)"
  filter chip beside Submit Track with its own empty-state
  text; the row heart's tap target was enlarged (p-2.5, 18px
  icon, stronger active state). Streaming Goals now reads its
  covers/play queue from the unfiltered list so the filter
  can never break it.

## Batch 105 — Sidebar + social icons in colour (2026-11-10)
Owner (dark + light rail screenshots): "icon gla color
korba" — every sidebar icon gets its own colour. The 13
plain nav icons were coloured (Home sky, Members indigo,
Music red, Videos cyan, Gallery emerald, Timeline amber,
News orange, Events teal, Downloads blue, FAQ yellow,
Contact violet, Feedback rose, Settings slate) joining the
six already coloured; 400-level shades stay readable on the
black rail and the white light-mode rail alike. The social
icons (header/sidebar/drawer, 29 spots) also keep their
brand colours permanently now instead of only on hover:
Telegram cyan, community purple, X sky, Ko-fi rose,
Instagram fuchsia, YouTube red, Facebook blue, Weverse teal.

## Batch 106 — Voting Center header compacted (2026-11-10)
Owner drew the line under the Voting header's tab row (same
rule as the Dictionary, Batch 100): header ends there, then
the event cards. Card padding 8/10→5/6, badge/title/description
shrunk (the two-line description is now one line), Suggest
button slimmer, tabs margin 8→5 and padding 3.5→2.5, section
gap 8→6 — roughly 90px of header height returned to content.

## Batch 107 — News sidebar widgets unreadable in light mode (2026-11-10)
Owner screenshot: the News page's Trending and Popular Tags
panels render as dark slabs in light mode with the article
titles invisible on them. Verified against the LIVE CSS: the
text flips are live (titles do go dark #11052c), but the
panels' bg-purple-950/10 is translucent and the matching
light flip is not in the live build, so the dark backdrop
shows through. Scoped fix (the Batch 98 pattern): both
widgets carry a side-widget marker; in light mode they are
forced solid white and their tag chips get a light lavender
fill — no dependence on the general flip list.

## Batch 108 — World Map country labels invisible in light mode (2026-11-10)
Owner: "country name dekha jay na white e". The map is a
canvas — its pin labels were drawn in white/pale-fuchsia,
which no CSS light rule can reach, so on the white light
theme they vanished. The draw now detects the theme via the
canvas's .light ancestor (the pulse redraw follows theme
switches) and draws the name in deep purple and the count in
deep pink in light mode; dark/ARIRANG keep the original
white/pale colours.

## Batch 109 — Profile icon + one name everywhere + country follows to the map (2026-11-10)
Owner's three asks: (1) the header profile button showed a
purple heart -- with no profile it now shows a person icon
(UserRound); a saved profile photo/emoji still shows as
before. (2) A country chosen in the profile now follows the
visitor: it is saved as the shared form country, pre-selects
the World Map join bar, and is pinned on the map (moving the
old pin via the endpoint's previous-country handling) on
profile create and on country change in Edit Profile.
(3) One name everywhere: utils/profile.ts gains profileName()
and profileHandle(); when a profile exists, every submission
uses it -- Supporters Wall handle (prefilled + read-only),
Vote ballot name + handle (prefilled + read-only), Music and
Video submissions (profile beats the template currentUser,
and the "Identity Required" register block is skipped when a
profile exists in Music), Feedback and Contact name fields
(pre-filled from the profile).

## Batch 110 — Home hero: smaller title, more photo (2026-11-10)
Owner: the featured title covered the cover photo. Title is
one step smaller at every breakpoint (now lg/xl/3xl), the
content block hugs the bottom (less bottom padding, tighter
spacing), and the readability gradient's middle stop drops
from black/50 to black/30 so more of the photo shows while
the text stays readable at the bottom.

## Batch 111 — Cute player progress bar (2026-11-10)
Owner (ARIRANG-theme player screenshot): "progress bar ta
aro cute vabe dao". All three player bars (top strip, mini
seek bar, full-screen seek bar) now use a .cute-progress-fill:
an animated purple→pink→rose→orange gradient that slowly
slides, with a soft pink glow. Both seek knobs are always
visible now, white with a pink border and a tiny filled
heart inside, gently pulsing while they sit at the playhead.
Seek tracks are a touch thicker (h-3 / h-3.5). Pure CSS
animation on background-position/transform — no extra JS,
no performance cost.

## Batch 112 — Games Hub: 4 new games + entry popup (2026-11-10)
Owner approved the preview design (games 2/4/5/6 from the
list) and specified the flow: tabs/menu first, pick a game to
enter it, Back to return, and a username popup is REQUIRED
before the first game, with country in the same popup.
New src/components/GamesHub.tsx replaces the Play Game block:
a menu of five game cards (Music Quiz, Memory Match, Guess
the Song, Emoji Quiz, Bomb Tap), each opening in its own
view with a "Back to Games" button; the BTSGlobalQuest slim
strip (ads untouched) sits on the menu. The gate popup opens
by itself on first entry when the visitor has no name yet,
and re-opens if a game is tapped without one. Saving creates
the visitor profile AND the quiz player card together (same
username rules: the Batch 102 check-name + register, taken
names rejected), saves the country and pins it on the ARMY
World Map like the profile does. New src/components/
ArcadeGames.tsx holds the four games — Memory Match (6 member
pairs from MEMBERS, moves counter, best in localStorage),
Guess the Song (Wordle rules over track titles 4-8 letters,
proper duplicate-letter scoring, on-screen keyboard), Emoji
Quiz (hand-made emoji clues for all 15 ARIRANG tracks,
10 rounds, streak bonus), Bomb Tap (30 seconds, the real
army-bomb-on.png, golden bombs +3). Every score is
localStorage-only: zero database writes, and each game
mounts only when opened, so nothing else on the site slows.
MusicQuiz itself is untouched (its leaderboard rides along).

## Batch 113 — ARIRANG is the default theme (2026-11-10)
Owner's choice (asked dark vs ARIRANG, tapped "ARIRANG theme
default koro"). The preferences fallback for a first-time
visitor is now theme: 'arirang' instead of 'dark'. Only the
no-saved-preference default changed: anyone who has ever
picked a theme keeps theirs (the saved localStorage
preferences win), and the header cycle Dark → Light →
ARIRANG works exactly as before.

## Batch 114 — Player reopen button auto-hides when idle (2026-11-10)
Owner: the floating music-note button should vanish after
5-10 seconds when no song is playing. The closed-state FAB
now fades/scales out after 8 idle seconds whenever the
player is closed AND nothing is playing; any tap or key
press, a track change, or playback brings it back and
restarts the countdown. While a song plays it never hides.
(The hook lives above the no-track early return, per the
Batch 104 hooks lesson.)

## Batch 115 — Fan Chant Guide as a Dictionary tab (2026-11-10)
Owner's placement (overruling the Concert page): the guide
lives on the Dictionary page behind a tab. DictionarySection
now opens with two pills — "ARMY Dictionary" and "Fan Chant
Guide"; the chant tab swaps the search/chips/cards for the
new src/components/FanChantGuide.tsx: the name chant as a
practice card (Start practice lights one name at a time,
leader first then oldest→youngest, ends on "BORAHAE!") plus
three explainer cards (when we chant, how fan chants work,
official BIGHIT guides on Weverse). No invented per-song
chants.

## Batch 116 — Concert page heading: "Recent Live" (2026-11-10)
Owner: the Concert page title "RECENT CONCERT REPLAY" is now
"RECENT LIVE". Only the public heading changed (the admin
CMS label and code comments keep the old name).

## Batch 117 — Time Capsule gets the country select (2026-11-10)
Owner spotted the Events-page capsule form had NO country
option. It now carries the shared CountrySelect (required,
prefilled from the profile/saved country), the letter stores
the validated country server-side, a successful seal pins the
country on the ARMY World Map, and the name field follows the
one-name rule (profile name, read-only under a profile) with
ensureProfile on success — matching every other form.

## Batch 118 — BTS Trivia, sixth game (2026-11-10)
Owner-picked from the fresh list: a fact quiz in the Games
Hub. 22 hand-written questions from facts verified for this
site (debut date/track, ARMY Day, all seven birthdays from
btsData, ARIRANG release/title track/fifth studio album,
Come Over's vinyl origin, the Las Vegas iHeartRadio set,
Borahae coined by V, SUGA and the Samsung Lions); 10 random
per game, 4 options, 100 + streak bonus, best in
localStorage. NO questions on anything unverified.

## Batch 119 — faq5 answer corrected (2026-11-10)
The old "Is there a login or profile registration system?"
answer ("No… no signup sheets…") was written before the
Batch 94 profile system existed and now contradicted the
site. Owner: "just bolo username r country select must." The
answer now reads: no password login, BUT a username and your
country are a must — pick both once and that is your profile
sitewide, one username per ARMY, country lights the World
Map. Updated in the btsData fallback here; the live config
text follows as Job H of the post-reset sync (data write,
quota-blocked tonight).

## Batch 120 — Privacy Policy page (2026-11-10)
Owner-ordered (AdSense needs one; it was the one missing
page). New src/components/PrivacyPolicy.tsx in plain words
and matched to what the site really does: forms/profile,
browser-local storage, public-by-design boards, cookies &
advertising (Adsterra now, Google AdSense where approved,
with Google's ads-policy and opt-out links), YouTube/
Spotify/Telegram embeds, no data selling, under-13 line,
removal via Contact/Telegram, "Last updated: November 10,
2026". Reachable at /privacy (static route + sitemap, 42
URLs). Deliberately NOT a sidebar tab.

## Batch 121 — Privacy link lives on the FAQ page (2026-11-10)
Owner: no nav link for the Privacy Policy — give it from
the FAQ page. The footer link added in 120 was removed;
the FAQ page now ends with a Privacy Policy card (shield
icon + "Read →") that opens the page. The /privacy route
itself stays (reviewers and shared links need the URL).

## Batch 122 — Fan Chant audio + one ARIRANG icon color + Privacy back + poster signs (2026-11-10)
Owner round of five asks in the side chat:
1. **Fan Chant audio (the real "chant hoina je" fix):** the Name
   Chant practice only lit up names — it had no music. New Admin
   Panel option: ARMY Dictionary tab → "Fan Chant Audio" card —
   upload an audio clip (Cloudinary first via the new
   uploadAudioToCloudinary in src/config/media.ts, the site's
   /api/upload/audio route as fallback; a made-up path is never
   saved and a failed upload saves nothing) or paste an audio
   URL; preview player, Replace and Remove included. Saved as
   config.fanChantAudioUrl with the dictionary's verified
   draft+publish pattern PLUS a fresh re-read of the published
   config that must show the exact URL before success is claimed.
   Public side: DictionarySection passes fanChantAudioUrl to
   FanChantGuide; Start practice plays the clip from the start,
   Stop/finish stops it. No clip yet → practice stays
   highlight-only with an honest "audio is coming soon" note —
   no fake/generated chant is ever played. The owner will upload
   the real clip themselves later.
2. **One icon color (reverses Batch 105):** owner ordered every
   social icon AND every sidebar nav icon to be only the ARIRANG
   color — the rose of the Voting Center / Live Stream icons
   (text-rose-400 family), no green/blue/cyan/brand colors. All
   19 navItems icons are text-rose-400; all 29 social anchors in
   App.tsx (header, sidebar, mobile drawer, footer) recolored to
   rose text/hover/border. (The floating Ko-fi CTA keeps its
   white icon on the red gradient — it is already ARIRANG red.)
3. **Privacy Policy back system:** the page gained a Back
   button at the top AND bottom. App remembers the tab the
   visitor came from (prevTabRef) and Back returns there; FAQ is
   the fallback, matching where the Privacy link lives.
4. **Comeback Poster signs:** the old hand-drawn geometric sign
   (ring / bars / split square) is deleted from the canvas. The
   sign is now the owner's original sign texts as selectable
   chips — ⊙⊝⊜ · ⋅˚₊‧⊙⊝⊜⁷‧₊˚ ⋅ · ⊙⊝⊜ ⁷ · 𝐀𝐑𝐈𝐑𝐀𝐍𝐆⁷ · 🪭⊚⊝⊜ 🪭 —
   plus a "Custom Sign" option: the visitor types their favourite
   text and it becomes the sign (auto-shrinks to fit). "Icon
   Color" renamed "Sign Color"; Reset restores the ⊙⊝⊜ sign.
Verified: tsc clean, production build passed, and dist greps
confirm fanChantAudioUrl (main + admin bundles), the Fan Chant
Audio admin card, both public chant notes, ⊙⊝⊜ + "Custom Sign"
in the GeneratePic chunk, 19 rose nav icons and zero leftover
brand-color social pairs. Ads code untouched. Code/zip only —
live after the owner's push.

## Batch 123 — Games: reset bug fixed, Wordle timer, profile card, per-game leaderboards (2026-11-10)
Owner's live report: (1) Emoji Quiz jumped back to question 1
and lost the score after question 2; (2) Guess the Song must
give 10 seconds per row, then the next row comes; (3) "game
profile koi? leaderboard koi?"; (4) EVERY game gets its OWN
leaderboard.
(1) ROOT CAUSE: EmojiQuiz and GuessSong started in an effect
keyed on the tracks/pool prop — every published-config
refetch hands down a new array, restarting the game mid-play.
Both now start ONCE per mount (ref guard; EmojiQuiz waits for
real tracks with a 2.5s built-in fallback).
(2) GuessSong: a 10-second countdown per row (bar + seconds,
rose under 3s); on timeout the row locks with whatever is
typed (blanks score as misses) and the next row begins.
Winning posts (7 − rows used) × 100 points.
(3) The Games Hub menu now opens with a profile card (photo
or emoji avatar, name, country, "one name for every game")
with an Edit Profile button that opens the site Profile
Panel; the card refreshes on the profile-changed event.
(4) Leaderboards: new doc config/gameScores {memory, wordle,
emoji, bomb, trivia} — best-per-player (Memory: fewest moves
wins), cap 30, raw timed writes verified by re-read (the
Batch 91/73 discipline). Endpoints POST /api/games/score,
POST /api/games/leaderboard, GET /api/admin/games/scores,
POST /api/admin/games/scores/delete. Every arcade game posts
its result once per finished run and shows its own Top 10
board underneath (GameLeaderboard.tsx + utils/gameScores.ts,
identity = profile name / quiz card name). Music Quiz keeps
its own pre-existing board. Admin Panel → Music gained an
"Arcade Leaderboards" moderation card (per-game pills, Load,
per-entry Delete).

## Batch 124 — Home hero content compressed to the bottom (2026-11-10)
Owner (annotated screenshot of the intro-article hero): keep
the badge, title, summary and buttons inside the lower area
so the photo is not covered, and the Announcement badge
should sit lower. The featured card's content block lost its
dead top padding (pt-12 → pt-8), the button row tightened
(pt-2 → pt-1, gaps space-y-2.5 → space-y-2 on mobile), and
the overlay became a real bottom panel gradient
(from-black/95 via-black/45 to transparent). The badge
therefore starts lower and the whole text block hugs the
bottom; the top of the cover photo stays clear.

## Batch 125 — Icons follow the theme (2026-11-10)
Owner: icons must NOT always be one colour (reversing Batch
122's single rose for these): Dark → gray-white, ARIRANG →
a LIGHTER rose (rose-400 read too deep/gharo), Light →
black. All 19 sidebar nav icons and all 33 social icon
buttons (header both theme branches, sidebar, drawer,
footer) now carry the marker class .theme-icon instead of a
fixed colour; index.css resolves it per theme:
.theme-icon #d6d3d1; .arirang .theme-icon #fda4af (rose-300);
.light .theme-icon #14100f. Untouched: the Theme Studio
accent helper and the Spotify embed colours.

## Batch 126 — Log Out keeps a restore point (no password) (2026-11-10)
Owner's catch: "Log out korle abar ki diye log in korbe?" —
with Batch 102's unique usernames, logging out wiped the
browser profile and the visitor could never re-claim their
own name (the registry still held it under the deleted
profile id). Fixed without passwords, keeping the FAQ's
no-password promise: src/utils/profile.ts gains a stash
(bg_profile_last) holding { profile, quiz card }.
- The profile panel's deliberate Log Out (two-tap confirm)
  now calls clearProfile({ keepRestore: true }): the stash
  is written first, then bg_profile AND bts_quiz_profile are
  cleared, so a logged-out visitor is signed out everywhere.
  The panel's footnote now says the profile can be restored
  on this device anytime, no password needed.
- The create-flow rollbacks (ProfilePanel submitCreate,
  GamesHub gate save) still call plain clearProfile() —
  behaviour unchanged, and they never touch an older stash.
- Restore surfaces: the profile panel's create view shows a
  "Welcome back, {name}?" card (avatar, Restore my profile /
  This isn't me) ABOVE the create form, and the Games Hub
  gate popup shows the same banner on top. Restore writes
  back the SAME profile object (same id — the registry claim
  still matches), restores the quiz card, deletes the stash
  and fires the profile-changed event; "This isn't me" just
  deletes the stash (forgetLastProfile).
- LIMIT (honest): restore works only in the SAME browser on
  the SAME device — clearing browser data loses the stash,
  and there is no cross-device login, by design (no
  passwords). No new Firestore writes or collections; ads
  code untouched. Code/zip only — live after the push.

## Batch 127 — Hero layout v2 (owner's annotated drawing, 2026-11-10)
- Owner drew the exact hero spec on the V BAZAAR cover:
  photo full-width, title bottom-left, 1–2 small body lines,
  two buttons bottom-left, date bottom-RIGHT — and the same
  layout before/after load and for every featured article.
  Refinements added by the owner afterwards: title a bit
  SMALLER in soft white, body line light-coloured, and the
  announcement badge STAYS but small — so the text never
  covers the whole picture.
- Featured card (App.tsx): mobile is now full-bleed
  (-mx-4, square corners, border-y) with an aspect-video
  frame, so a 16:9 cover shows uncropped; sm+ keeps the
  rounded card. Cover img gets object-[50%_22%] so portrait
  covers crop from the bottom and keep faces.
- Badge: px-2.5 py-0.5, text-[9px]. Title: text-base /
  md:text-2xl, font-extrabold, text-white/95 (was font-black
  text-lg / md:text-3xl). Summary: text-[11px]/sm:text-xs,
  text-slate-200/85, line-clamp-2. Buttons: px-4 py-2,
  text-[11px]. Date: ml-auto at every size (bottom-right).
- Layout identity before/after load is structural: the
  fallback featured article and the loaded one render
  through the same JSX. tsc 0 errors; build OK (42 URLs).
  Code/zip only — live after the push.

## Batch 128 — Hero text invisible in LIGHT mode (owner screenshot, 2026-11-10)
- Cause: the light-mode blanket rules flip headings/text dark;
  text over photos is rescued by .on-media rules that match
  EXACT class tokens (text-white, text-slate-300, ...).
  Batch 127 switched the hero to opacity variants
  (text-white/95, text-slate-200/85, text-slate-300/80),
  which no rescue rule matched — so in light mode the hero
  title/summary/date flipped dark over the photo.
- Fix: extended the .on-media rescue list in index.css with
  the variant tokens (white/95, white/90, slate-100,
  slate-200, slate-200/85, slate-300/80), all !important.
  Hero gradient mid-stop strengthened via-black/45 ->
  via-black/55 so the title band reads better over bright
  photos. Dark/ARIRANG themes unaffected (rules are .light
  scoped). tsc 0 errors; build OK (42 URLs).

## Batch 129 — Hero width back inside the container (owner, 2026-11-10)
- The Batch 127 full-bleed (-mx-4, square corners) made the
  hero wider than every other section; the owner rejected
  it: "ager motoi hbe, boro width na" — the hero returns to
  the normal container width as a rounded card. Their
  annotated drawing specified the INSIDE layout (title /
  summary / buttons / date), not page margins — noted.
- Card: rounded-3xl + border restored; the aspect-video
  (16:9) mobile frame STAYS so covers still show
  uncropped, and all Batch 127/128 text sizing, colours
  and the light-mode rescue stay as they are.
  tsc 0 errors; build OK (42 URLs).

## Batch 130 — Hero text rode to the top / badge clipped (owner screenshot, 2026-11-10)
- Cause: the Batch 127 aspect-video (16:9) mobile frame is
  too SHORT for the text block. At ~360px CSS width the
  frame is ~202px tall but the block (padding + badge +
  3-line title + 2-line summary + buttons) is ~221px; a
  bottom-anchored flex column overflows at the TOP, so the
  badge was clipped off and the title started at the card's
  top edge. (The full-bleed variant was wider/taller, which
  is why the badge survived there.)
- Fix: mobile frame back to aspect-[3/2] (the Batch 124
  height) and the block slimmed — content pt-8->pt-6,
  pb-5->pb-4, space-y-2->space-y-1.5 on mobile, title
  leading-tight. Text now sits at the bottom with photo
  visible above it; badge fully visible again.
  tsc 0 errors; build OK (42 URLs).

## Batch 131 — Hero: everything confined to ONE compact lower block (owner, 2026-11-10)
- Owner's final clarification over three annotated
  screenshots: badge + title + body text + buttons + date
  must ALL stay confined ("simaboddho") inside one area in
  the hero's lower portion — not spread over the whole
  photo. Inside the block: badge+title on top, buttons+date
  at the bottom. The earlier "two boxes" reading was wrong;
  the white strokes mark the ONE zone's boundary.
- Changes (mobile-led): summary is now line-clamp-1
  ("body text 1 line"); title text-[15px] on mobile;
  buttons row gap-2 / pt-0.5. With Batch 130's 3:2 frame
  and slimmed block, the block occupies only the lower
  zone and the photo's upper portion stays clear.
- NOTE: local builds on 2026-11-10 ~10:50 fetched only the
  fallback article for the SSG snapshot (36 sitemap URLs)
  because Firestore READS are also RESOURCE_EXHAUSTED in
  the shared quota pool right now; the generator's fallback
  handled it by design. Source zip unaffected; Render's
  build re-snapshots at push time. tsc 0 errors.

## Vercel prep (2026-11-10, migration chat)
- vercel.json completed: build settings (Vite, npm run
  build, output dist) + rewrites mirroring render.yaml —
  /api/* proxy to api.bangtangallery.online, /admin ->
  /admin.html (was MISSING in the old vercel.json — the
  catch-all would have served the public app at /admin),
  SPA fallback to /index.html. render.yaml untouched;
  Render stays as fallback until Vercel is verified.
  Build verified locally (degraded 36-URL SSG snapshot
  while Firestore quota is exhausted — expected).

## Batch 132 — Streaming Goals rows de-cluttered (owner screenshot, 2026-11-10)
- Owner: "Spotify option 2 ta + hijibiji lage" — each row
  had a green "♪ Spotify" pill beside the title AND an
  "Open in Spotify ↗" link in the stats line; the pill also
  stole width so titles truncated ("NORM...", "Body...").
- Removed the pill entirely. Title now gets the full row
  width. Stats are one clean numbers line (current / goal ·
  % · to go), and "Open in Spotify ↗" sits on its OWN line
  under the stats — and now also shows when a goal is
  reached (previously it vanished). Play button, progress
  bar, covers and data unchanged. tsc 0 errors; build OK.

## Batch 133 — Player covers go circular, gapless (owner, 2026-11-10)
- Owner: fullscreen cover "circle akare hbe"; then warned
  a spinning square inside a round frame leaves corner
  GAPS (visible in their light-mode screenshot as pale
  corners); then "same mini player e" — the mini player
  thumbs too.
- Fullscreen Now Playing cover: rounded-[2rem] → rounded-
  full with a purple glow ring + a small vinyl spindle dot
  at the center.
- Mini player: compact bar thumb (w-11) and both expanded
  card thumbs (w-16, Spotify + custom modes) → rounded-full.
- GAP FIX (all four covers): the spinning <img> is now
  145% size, flex-centered in its circular mask — a rotating
  square's inscribed circle (145%) always exceeds the mask
  (100%), so no background crescent ever shows at any angle.
  Trade-off: artwork is ~1.45x zoom-cropped, standard for
  spinning-record players. tsc 0 errors; build OK.

## Batch 134 — Player stays dark in the light theme (owner, 2026-11-10)
- Owner: "White theme text white hbe buttom e" — in the
  light theme the bottom player flipped to a white card
  with dark text; they want the player dark with WHITE
  text, like in the dark theme.
- Mini player card + full-screen Now Playing root got a
  `player-dark` scope class; index.css gained a .light
  .player-dark block (after the blanket button rule) that
  out-specifies every blanket light rule: dark glass bg,
  white headings/text, slate/purple/stone text restored to
  their dark-theme values, translucent chips/buttons and
  borders restored, range inputs transparent. Dark and
  ARIRANG themes untouched. tsc 0 errors; build OK.

## Batch 135 — Pale text in light mode: Weverse + article body (owner, 2026-11-10)
- Owner screenshot (Weverse feed, light): "Text halka
  dekhai". Causes: (1) "Weverse Profile • Tap to open" used
  text-zinc-300/90 — the zinc family is NOT covered by the
  light flip rules at all, so it stayed near-white on
  white; (2) the hint strip under the carousel (violet on a
  faint tint over a busy gradient) read washed out.
- Fixes: both zinc-300/90 spans -> text-slate-300 (flips
  properly; identical look on dark). The hint strip got a
  `weverse-hint` marker: light mode = deep violet #4c1d95
  on a stronger tint with a firmer border.
- Same bug found in NewsSection article body (zinc-300
  paragraphs x4 incl. the reader container) -> slate-300.
  The photo lightbox's zinc texts were deliberately NOT
  flipped — they sit on bg-black/95, which stays black in
  light mode. tsc 0 errors; build OK.

## Batch 136 — Dictionary page: compact top + 2 cards per row on mobile (owner, 2026-11-10)
- Owner: too much gap at the top of the page on mobile,
  and cards sit 1 per row — they want 2 per row.
- Header stack compacted on mobile only: section pt-3,
  smaller icon (w-9) and title (text-xl), subtitle text-xs
  clamped to 2 lines, tabs/search/chips margins and
  paddings tightened. Desktop unchanged.
- Cards: grid is now grid-cols-2 on mobile (sm 2, lg 3 as
  before) with gap-2.5; card padding p-3, badge text-[8px],
  smaller copy button, term text-[15px], meaning text-xs
  (NOT clamped — a clamp would hide long meanings with no
  way to expand), origin text-[10px] clamped to 2 —
  desktop sizes all restored at sm:. tsc 0 errors; build OK.

## Batch 137 — Admin sets the site-wide default theme (owner, 2026-11-10)
- Owner asked: an Admin Panel option to set the default
  theme (ARIRANG sometimes, Light other times) that
  "reaches everyone" — possible? Yes; built:
- Admin Panel -> Theme Studio now opens with a "Site
  Default Theme — for all visitors" card: Dark / ARIRANG /
  Light buttons, the live default marked CURRENT DEFAULT.
  One tap runs the verified instant save+publish pattern
  (draft -> publish -> re-read published and confirm BOTH
  fields landed) storing config.defaultTheme +
  config.defaultThemeVersion (Date.now(), bumps per save).
- Public site: an effect watches the published config; a
  NEWER defaultThemeVersion is applied ONCE per visitor
  (localStorage bg_default_theme_version marks it seen) —
  so an owner change reaches every visitor on their next
  visit, new visitors included — and afterwards the
  visitor's own header theme switch wins again until the
  owner changes the default once more. No admin value set
  -> Batch 113 behaviour (ARIRANG for new visitors) exactly.
  tsc 0 errors; build OK.

## Batch 138 — Fan Chant practice SPEED control + real sync (owner, 2026-11-10)
- Owner supplied the Fan Chant clip (11.85s names chant) and
  asked whether the per-line time can be slowed. Two fixes:
  (1) the highlight step was a fixed 850ms while the real
  clip runs ~1.48s per name — highlights and sound were out
  of sync; the step is now DERIVED from the clip's duration
  (duration / 8) when its metadata loads; (2) a Speed row
  (0.5x Slow / 0.75x / 1x Normal) scales BOTH the highlight
  step and the audio playbackRate together, changeable live
  mid-practice. No-audio fallback keeps the 850ms base.
- Supplies landed the same hour: Come Over.mp3 (2:58.6,
  verified duration) staged at public/audio/arirang/
  come-over.mp3 — its config audioUrl is set ONLY after the
  push puts the file on the server (guard cron ~16:00,
  file-liveness checked first). The chant clip is on
  Cloudinary (verified 200 audio/mpeg); fanChantAudioUrl +
  the Merry Go Round / Into the Sun full lyrics (Romanized +
  Korean, owner-supplied) ride the 14:24 data cron as Job J.
  tsc 0 errors; build OK (dist contains come-over.mp3).

## Batch 139 — News hero title cut (white theme), player circle smaller, Spotify badge label invisible (owner, 2026-11-10)
- News page hero (white/light theme): the featured title's
  first line was half-hidden. The text block is pulled up
  over the photo (-mt-16); in light mode the title is dark
  text, so the part overlapping the photo vanished against
  it. Pull-up reduced to -mt-12 — the meta row still
  overlaps the photo as designed, but the title now starts
  fully below the photo edge on the card background in
  every theme. Hero design otherwise untouched.
- Full-screen player: the owner asked for the round cover
  a bit smaller so ALL members are visible. Circle is now
  w-52 (mobile) / sm:w-64 (was w-60 / sm:w-72) and the
  spinning photo is 118% instead of 145%, so the group
  photo is less zoomed and the edge members fit. 118% is
  still above the ~100% a rotating square needs to cover
  the circle, so no corner gaps return. Mini-player
  circles unchanged.
- Music track rows: the green Spotify badge showed as a
  solid green block with no word in light mode — the
  light surface rule painted bg-[#1db954] solid while the
  badge text was the same green. The badge now uses a
  dedicated .spotify-badge class (outside those attribute
  selectors): translucent green + green label on dark,
  solid Spotify green + WHITE label on light.
  tsc 0 errors; build OK; all three verified in dist.

## Batch 140 — Birthday wish text → purple CLOUD-puff style (owner, 2026-11-10)
- Owner sent a "Stay on Top" cloud-letter reference and asked
  for the wish text in that style, purple. .foam-text /
  .foam-text-soft in index.css: near-white lavender tops
  fading to purple, wrapped in soft blurred halos on all
  sides (cloud puff) with gentle purple depth — the old hard
  stacked 3D shadows are gone. Component unchanged; applies
  to every member's birthday automatically.

## Batch 141 — Setlist boxes: YouTube song links + Copy + branded PNG download (owner, 2026-11-10)
- Every song name (setlist + surprise line) is now a YouTube
  link: songs matching one of the site's own config videos
  open that exact official video (verified against the live
  config: all 13 ARIRANG tracks present in setlists match
  direct; classics like Run BTS / FAKE LOVE open a YouTube
  search for the song — never a guessed video id). Videos are
  passed App → RecentConcertReplay → TourSetlists, so any
  video the owner adds later auto-links matching songs.
- Copy button per box: copies title + venue/date + surprise
  + numbered songs + a Bangtan Gallery / @arirang_army7
  footer line (clipboard API with textarea fallback, 2s
  "Copied!" state).
- Download button per box: renders the setlist as a PNG on a
  canvas (1080px wide, dark purple, two-column songs, faint
  diagonal BANGTAN GALLERY watermark, footer with a Telegram
  plane badge + @arirang_army7 + bangtangallery.online) and
  downloads it — no library, no server. PDF was the owner's
  first ask with image as the accepted alternative; the PNG
  is what ships (same design can be wrapped into a PDF if
  the owner insists after seeing it).

## FAQ expansion (2026-11-10 ~14:24 post-quota-reset sync)
14 owner-approved FAQs (faq6–faq19; 10 Website, 4 Lore) seeded into both `config/published` and `config/draft` — REST-verified 19 FAQs in each (was 5). The Help Desk now shows 19 questions; data-only change, no deploy needed.

## Disclaimer copyright line (2026-11-10 ~14:24 post-quota-reset sync)
Owner-ordered "Copyright & Credits" paragraph inserted into `disclaimer.message` in both configs, immediately before the closing thank-you paragraph (REST-verified: line present, original "unofficial BTS fan site" opening and thank-you closing intact, enabled unchanged). Visible in the disclaimer popup.

## Lyrics + Fan Chant audio (2026-11-10 ~14:24 post-quota-reset sync)
Merry Go Round + Into the Sun owner-supplied Romanized/Korean lyrics REST-verified exact in both configs (already present when the sync ran — writes skipped per the exact-match rule; Body to Body lyrics untouched, lyricsEn untouched, Come Over audioUrl untouched). Fan Chant audio pointer set in both configs to the owner's Cloudinary clip (REST-verified) — Fan Chant practice audio is live.

## Batch 142 — Vote Proofs board ADMIN-ONLY (owner, 2026-11-10)
- Owner: the "ARMY Vote Proofs — by Country" board must NOT
  show on the public site; only the admin sees it.
- VotingCenterSection: the public board is removed entirely,
  and the public page no longer even fetches /api/voting/proofs
  (state, fetch, post-vote refresh and the by-country
  derivation all removed). Voting itself is unchanged —
  voters still submit X username + country + screenshot
  when the proof system is ON, and the country still pins
  the ARMY World Map.
- AdminPanel → Voting Center CMS: a new "🔒 ARMY Vote Proofs
  — by Country (Admin only)" card under the Vote Proof
  switch shows the total, per-country bars and the latest
  proof thumbnails (@user + country, tap to open full
  image), with a Refresh button; it loads on panel open.
  The switch description now says proofs are admin-only.
- Wording aligned: Privacy Policy no longer lists the
  proofs board as public (it now states vote proofs are
  visible only to the site admin), and the welcome article
  seed text in btsData no longer promises a public board.
  (If that article was re-saved from the Admin Panel, edit
  its Voting Center paragraph there too.)
  tsc 0 errors; build OK (sitemap 42). Verified in dist:
  public Voting chunk has 0 "ARMY Vote Proofs" and 0
  "voting/proofs"; the admin bundle has the viewer.

## Batch 143 — Full-screen player washed out WHITE in light theme (owner, 2026-11-10)
- Owner screenshot: in the white theme the full-screen Now
  Playing view was all white — title invisible, times pale,
  only the play button and cover showed. The bottom bar
  (Batch 134) was fine; the full-screen view was not.
- Cause: Batch 134's .player-dark rescue list named specific
  utilities only. The full-screen view's dim overlay is
  bg-black/55 — not in the list — so the blanket light rule
  ".light [class*=bg-black/] -> white" turned that overlay
  into an opaque white sheet over the whole player. The
  seek track (bg-white/[0.08]), the artist line
  (text-purple-200/80) and the circle's bg-purple-950/30
  were likewise uncovered.
- Fix: attribute-scoped rescues inside .player-dark, added
  at the end of index.css — every bg-black/* becomes
  rgba(0,0,0,0.5), every bg-white/* rgba(255,255,255,0.08),
  bg-purple-950/* a dark tint, text-purple-200 a light
  lavender, border-white/* a soft white line, all
  !important. Covers the bottom bar too, so no player
  surface can wash out again when a new utility appears.
  tsc 0 errors; build OK; rules verified in dist CSS.

- 2026-11-10: Come Over self-hosted audio is live — audioUrl '/audio/arirang/come-over.mp3' set in config/published and config/draft (verified via REST re-read); all 15 ARIRANG tracks now play in-site.

## Batch 144 — Privacy Policy: no platform names (owner, 2026-11-11)
- Owner: the policy must not name advertising platforms —
  say only that the site may contain ads. The Cookies and
  advertising section no longer names Adsterra / Google
  AdSense or any Google opt-out links; it now speaks of
  "third-party advertising partners" and browser/device
  settings for managing cookies and personalised ads. The
  Third-party embeds section is generic too (video, music
  and social platforms). The BTS/BIGHIT/HYBE non-affiliation
  line stays (that is the disclaimer's point, not an ad
  platform), and the site's own Telegram contact channel
  stays in the removal section. Date bumped to Nov 11, 2026.
- HONEST LIMIT told to the owner: this text is hardcoded in
  PrivacyPolicy.tsx — there is no Admin Panel editor or
  config field for it, so unlike news/config data it cannot
  be changed live without a push. Offered: make the policy
  panel-editable (config-driven) in a follow-up batch so it
  never needs a push again.
  Owner's decision (2026-11-11 00:06): text fix only — the
  panel-editable policy system was offered and declined.

## Batch 145 — Magazine redesign: Home hero "A" + News page "B" + admin-picked Latest (2026-11-11)
Owner-approved after PIL demos (magazine-demo A/B, hero-final-demo-v2, hero-desktop-demo). Scope locked by the owner across several messages: Home Hero changes design only; News page gets the cover style; Latest Updates STAYS in place but shows exactly 3 — the owner's Admin picks; "THE ARMY DAILY" masthead text was explicitly REMOVED at the owner's order; the Watch Now rail idea was dropped (Latest stays).
1. **Home hero (App.tsx)** — Magazine "A": slim kicker strip (rose tick + "TODAY'S COVER STORY", NO 'THE ARMY DAILY'), a CLEAN photo (aspect 16/9 mobile, 21/10 desktop; ONLY the category chip on it — the old slogan typed pill is removed from the hero), then BELOW the photo: full-width headline (xl → [34px], natural case), summary line-clamp-2, and a meta row (date + the same READ MORE white pill + WATCH LIVE gradient pill, unchanged handlers). The Batch 127–131 confined-overlay layout is superseded by the owner's new approval. Fallback and loaded articles share the same JSX as before.
2. **Latest Updates rail (App.tsx)** — exactly 3 items: config `homeLatestIds` picks in pick order (hero article excluded) when any valid pick exists, else the newest 3 after the featured (`slice(1, 4)`, was `slice(1, 5)`).
3. **Admin Panel → News** — every article row gets a "🏠 Latest" toggle (shows "🏠 Latest 1/2/3" when pinned) backed by `saveHomeLatest`: instant save+publish with published re-read verification (saveDefaultTheme pattern); max 3 enforced with a toast; a helper note above the grid explains the rule. Picks ride the top-level config field `homeLatestIds` (sanitizeConfig passes it through).
4. **News page (NewsSection list view)** — Magazine "B": the featured article is now a cover — "BANGTAN GALLERY" masthead on the photo, rose ★ category chip, title + summary ON the photo over a bottom gradient, meta row (date · reading time · author · READ ARTICLE →); the Batch 139 -mt-12 below-photo layout is superseded. Grid: first article spans both columns as a wide photo card (summary + author footer kept), the rest are 2-per-row photo cards (mobile included) with date/title only; header stays "Latest Releases". Adsterra instances untouched, still after grid items 1 and 3, now `col-span-2`. Category pills/search, right sidebar, reading view and comments untouched.
Verified: `npx tsc --noEmit` 0 errors; `npm run build` OK (sitemap 43 URLs).
NOT live until the owner pushes this zip.

## Batch 146 — Flash screen: PNG logo halves join (2026-11-11)
Owner's own spec after several rejected mock directions (magazine / ARMY Bomb / vinyl / dot-matrix / dot-text — all declined): the flash (Preloader) logo is the owner's PNG logo, split in two halves that slide in from the left and right and JOIN in the middle like doors closing.
- New asset `public/images/bts-logo-cut.png`: a transparent cut-out generated from the owner's own `public/images/bts-logo.png` (luminance alpha ramp) — their logo, not a redraw; the original file is untouched and still used elsewhere (Admin login).
- Preloader: the old CSS gradient trapezoid doors are replaced by the cut-out in two overflow-hidden half containers; each half is a motion.img sliding from x ∓170 → 0 over 1.05s (same easing family as before) so the two halves meet seamlessly at the centre. The superscript ⁷ pops in at 1.05s once joined; the glow line, "BANGTAN ⟭⟬⁷ GALLERY" heading, 'Premium Fan Experience '26' tagline, gradient progress bar (Connecting ♥ K-Universe), the 2.8s timeline, once-a-day behaviour and silent tap-to-skip are all unchanged.
Verified: `npx tsc --noEmit` 0 errors; `npm run build` OK.
NOT live until the owner pushes this zip (it also carries Batch 144 + 145).

## Batch 147 — Hero buttons: small + side by side on mobile (2026-11-11)
Owner, on the live Batch 145 hero: "Button ton pasha pashi ashena mobile e" — the Read More and Watch Live buttons wrapped onto separate lines on phones; clarified as "2 ta button choto kore dao pashapashi" (make both buttons smaller, side by side).
- App.tsx hero meta row only: the date span is `w-full sm:w-auto` (own line on mobile, inline from sm up); the two buttons now live in a `flex flex-nowrap gap-2` group so they can never split apart; on mobile they are smaller (`px-4 py-2`, `text-[10px]`, tighter icon/dot), and from sm up they return to the exact original size (`sm:px-5 sm:py-2.5 sm:text-[11px]`) in the original single row. Click handlers, colours and labels unchanged. Ads untouched.
Verified: `npx tsc --noEmit` 0 errors; `npm run build` OK.
NOT live until the owner pushes this zip (it also carries Batch 144 + 145 + 146).

## Batch 148 — Quota diet: stop the daily Firestore limit dying by afternoon (2026-11-11)
Owner's order ("Age khoroch komanor fix tai koro") after the 2026-11-11 quota death (console: 50K reads / 22K writes in 24h; REST read returned 429 RESOURCE_EXHAUSTED at ~13:06, even with the sibling databases deleted — the burn is now the site's own polling). Investigation found the real burners: several components re-polled every 4–7 seconds, and the Music page re-read the whole submissions collection from Firestore on every poll for every visitor.
- `firebaseController.ts`: published-config cache TTL 2 min → 5 min (admin changes reach open pages within ~5 min; per-visitor config reads drop ~2.5x).
- `firebaseController.ts` stats/view: write sampling 1-in-10 (+10) → 1-in-50 (+50).
- `firebaseController.ts` stats/download: was 1 read + 1 write on EVERY download → sampled 1-in-10 (+10); the visitor still sees their local +1 instantly; totals stay accurate on average (same model as views).
- `App.tsx`: published-config poll 4s → 60s (the poll was far faster than the cache TTL — pure waste).
- `HomeFeed.tsx`: config poll 4s → 60s.
- `MusicSection.tsx`: fetchMusicData poll 7s → 60s (config part was cache-served, but /api/music/submissions hit Firestore every poll).
- `AdminPanel.tsx`: draft sync 7s → 30s (typing guard unchanged).
Nothing visual changes; no data model changes; ads untouched.
Verified: `npx tsc --noEmit` 0 errors; `npm run build` OK.
NOT live until the owner pushes this zip (it also carries Batch 144 + 145 + 146 + 147).

## Batch 149 — DB2 mirror: admin content survives a quota outage (2026-11-11, code/zip only; seed pending owner rules)
Owner's ask: admin-uploaded content must "stay" even when the main quota ends. (Nothing was ever deleted — during an outage the main DB cannot be READ, so first-time visitors fell back to the seed defaults and it LOOKED vanished; today's post-reset check proved all 9 articles intact.) System: every successful Publish also writes a copy of the published config into the owner's second Firebase project "Bangtan Gallery DB2" (project bangtan-gallery, created 2026-11-11; web app registered by the owner, config pasted 18:50); the published-config read path falls back to that copy ONLY when the main read actually fails, then to local cache, then seed. New files: `src/config/db2.ts` (public web identifiers only — same posture as the Cloudinary preset; no secrets) + `src/firebaseDb2.ts` (second named Firebase app 'db2'; readPublishedFromDb2 + mirrorPublishedToDb2, both best-effort/swallowed). Controller: GET /api/config/published now uses a RAW fbGetDoc (the offline-safe wrapper hid real failures behind cache, so "database dead" was indistinguishable) with DB2 → local cache → default fallback order; POST /api/config/publish fires mirrorPublishedToDb2(draftData) fire-and-forget after a successful publish (never blocks/fails the real publish). Normal traffic never touches DB2 — its quota stays untouched until needed. Verified: tsc 0 errors, build OK (44 sitemap URLs). Seed attempt 2026-11-11: main published read fine (9 news, Graff first) but the mirror write returned PERMISSION_DENIED — the owner's DB2 Rules publish step is still pending; once he publishes the config-only rules, Muse seeds DB2 with the current published config and verifies by read-back before this goes live. NOT live until the owner pushes.
Batch 149 seed VERIFIED 2026-11-11 ~19:00: owner published the DB2 rules (config-only read/write) at 18:59; Muse seeded DB2 with the current published config (read-only against main) and verified two ways — SDK read-back (9 news, ids identical; videos 14/14, events 17/17, tracks 15/15) and an independent REST read of DB2 config/published (HTTP 200, 9 news, Graff first). The mirror is ARMED: it activates for visitors when the owner pushes the current zip; from the first admin Publish after that, every publish refreshes the mirror automatically.

## Batch 150 — Flash-screen ⁷ tucked to the logo, in the logo's colour (2026-11-11, code/zip only)
Owner: the flash screen's 7 "onek dure dekhai logo theke" — fix it like the approved PIL demo (2nd pic), 7 close, in the logo colour. Root cause: the ⁷ was positioned at the CONTAINER's right edge (-right-6/-right-8), but the glyph inside bts-logo-cut.png only occupies x 28.9%–71.9% of the transparent image, so the visible gap was ~70px. Fix (Preloader.tsx only): the ⁷ now sits at left: calc(71.9% + 5px), top: 5% — against the glyph's real top-right corner — and its colour changed from generic purple-400 to the logo's own sampled colour #9e78df (glow rgba(158,120,223,0.8) to match). Pop-in timing/animation unchanged; the ⟭⟬⁷ in the BANGTAN GALLERY title text below is untouched (not part of the complaint). tsc + build OK. NOT live until the owner pushes.

## Batch 152 — Monetag In-Page Push REMOVED entirely (2026-11-12, code/zip only)
Owner (2026-11-12): "In page push notification ad ta bad diye dao" — the one that comes like a notification at the top. The App.tsx loader effect for zone 12239605 (nap5k tag.min.js) was deleted wholesale (a short comment records where it lived). Vignette (zone 12239753, News/Concert only) is untouched and still in the build; the Monetag verification meta tag stays in index.html (site must remain Verified); Adsterra untouched. Verified: tsc 0 errors, build OK (51 sitemap URLs); grep finds zero nap5k/12239605 references in dist (the only src hit is the removal comment itself). NOT live until the owner pushes.

## Batch 153 — Monetag Vignette REMOVED; no Monetag ads remain (2026-11-12, code/zip only)
Owner (2026-11-12): "Monetag bad diye dao ads vintage o" — remove the Monetag ads, the Vignette too. The App.tsx Vignette loader (zone 12239753, n6wxm vignette.min.js; News/Concert only) is deleted, following the In-Page Push removal in Batch 152. Verified: tsc 0 errors, build OK (51 sitemap URLs); zero Monetag ad host/zone references in dist (only the two removal comments in src). The Monetag verification meta tag STAYS in index.html (invisible, shows no ads, keeps the site Verified on Monetag for future use — removable on one word from the owner). Adsterra code untouched. NOT live until the owner pushes.

## Batch 154 — ARMY World Map: country names stay, counts go admin-only (2026-11-12, code/zip only)
Owner (2026-11-12, screenshot of the map chips): first "country names na dekhak, shudhu admin dekhbe", then refined — "Map e country show korbe but ekhne count korbena mane songkha dekhabna". Final spec: (1) public map chips show the country NAME only — the "· 2" number is gone (ArmyWorldMap.tsx); (2) the canvas labels next to pins keep the country name but drop the count number drawn under it; (3) the header aggregate ("ARMY from N countries · M pins") and the join flow are unchanged; (4) NEW admin-only card in Admin Panel → Dashboard ("🌍 ARMY World Map — Countries (admin only)") that fetches /api/army-map and shows the full name + count list with a Refresh button — the only place counts are visible. tsc + build OK. NOT live until the owner pushes.

## Batch 155 — Mobile nav drawer readable in White theme (2026-11-12, code/zip only)
Owner (2026-11-12, phone screenshot of BANGTAN PORTAL drawer): "White e navbar color gla lue hoi ace color dekha jaina" — in Light theme every menu item was washed-out pale lavender + light violet text. Root causes: (1) the blanket `.light button:not(...)` rule in index.css forces ALL light-theme buttons to lavender bg + #6d28d9 text with !important; (2) the drawer's own light classes were invalid Tailwind colours (text-slate-650, text-slate-850 — no such shades), so nothing overrode it. Fix: marker class `nav-drawer` on the drawer root + scoped `.light .nav-drawer ...` overrides after the blanket rules (same technique as .player-dark): dark slate text (#334155, hover #0f172a) on transparent bg, readable divider/socials; the ACTIVE item keeps its purple accent bg + white text (unchanged). Also fixed the two invalid classes to text-slate-700 / text-slate-900. Dark + ARIRANG themes untouched. Verified: tsc 0 errors, build OK, nav-drawer rules present in the built CSS. NOT live until the owner pushes.

## Batch 156 — Home card-stack scroll (2026-11-13, code/zip only)
Owner (2026-11-13, screen recording of the announcement bar sliding in/out): "je section upore jabe se section erkm vhitre dukhe jabe abr namale ashbe" — sections should tuck in as they scroll up and come back when scrolling down. After a read-back he confirmed the STACK variant (not the hide-on-scroll header): Hero / Latest / Members stack like cards; long sections scroll normally; asked "site slow hbe?" — answered no, pure CSS sticky, no JS scroll listener. Implementation: Home container is now a grid (grid-cols-1 lg:grid-cols-3, gap-x-8 gap-y-12) so Hero, Latest and Members are direct top-level grid items of one tall container — that is what gives each sticky card room to travel (a sticky item is constrained to its direct parent; the old inner hero grid would have trapped Latest with zero travel). The IIFE now returns a fragment (inner grid + space-y-8 wrapper dissolved); desktop keeps the Magazine layout (Hero lg:col-span-2, Latest 1 col). Sticky offsets sit just under the header (64/76/88px mobile, 72/84/96px from sm up) so 12px of each card peeks out; z-indexes 10/20/30, cover wrapper 35, header still 40. Covering cards are opaque via `.stack-solid` (page bg per theme: #05000a / #faf8fd / #0a0206) — the Latest rail's old semi-transparent bg (#04000a/70, white in Light) was replaced; Members + cover wrapper got rounded-t-3xl. Everything below Members (Quotes, both Adsterra slots untouched, Tour, Spotify, Media Wall, Trending, HomeFeed, Days With BTS, Supporters Wall, Map, Install, type-8 ad) rides in ONE cover card (space-y-12 inside, gaps unchanged) that slides over the stuck stack. Mobile hero/latest gap 32→48px (gap-y-12) is the only spacing change. No layout change at scroll position 0. Verified: tsc 0 errors, build OK, all 5 stack classes present in the built CSS. NOT live until the owner pushes.

## Batch 157 — Home card-stack restyle: flush, no gaps, stack ends at Latest (2026-11-14, code/zip only)
Owner (2026-11-14, phone screenshot of live Batch 156): "Erokom manaina nah? Mane stake" — the 12px peeks read as gaps/slivers and the sliced headline looked off. Direction: stack STAYS on laptop + mobile, but restyled so no gap shows, and only up to Latest ("Latest wev post porjnto stake"). Changes: (1) Hero and Latest now stick at the SAME top (56px mobile / 60px sm+, just under the shrunk Batch 158 pill header) — each covering card meets the previous one flush, no peek strip; (2) Members no longer sticks — it is the first item of the cover card, which now opens before Members and slides over the stuck Hero + Latest as one piece (`.stack-members` deleted from CSS and App.tsx); (3) on desktop Hero/Latest sit side by side so they pin together and the cover slides over both. Pure CSS sticky, no JS. Verified: tsc 0 errors, build OK, stack classes present in built CSS. NOT live until the owner pushes.

## Batch 158 — Floating pill nav + shrink on scroll + mobile bottom-sheet menu (2026-11-14, code/zip only)
Owner (2026-11-14): "Nav bar o set koro amr valo na lagle abar ager verson e fore jabo ok?" + mobile: "Hamburg nav bar e mobile verson e transparent icon (click korle full text) Home Music Gallery News ….(all nav name) nich theke upore vese uthbe) shundor kore". Changes: (1) header is now a floating pill — sticky top-3, rounded-full glass bar with a purple border, centred, width calc(100%-1.5rem)/calc(100%-2rem), capped at the 1600px shell; (2) shrink on scroll — one passive scroll listener (threshold 10px, React bails out on unchanged value, no perf cost) sets headerShrunk: pill padding py-3→py-1.5, logo 32/40px→28/32px, and the clock row (mobile) + "Premium Fan Experience" subtitle (desktop) hide; (3) hamburger is a transparent rounded-full icon button, with a `.pill-icon-btn` scoped override so the blanket Light-theme button rule cannot paint it lavender; (4) the mobile menu is no longer a side drawer — it is a bottom sheet (max-h 85vh, rounded-t-3xl, drag handle, dim backdrop, tap backdrop/X to close) that floats up from below with the same full-text nav list + search + socials; it keeps the `nav-drawer` class so the Batch 155 Light-theme readable overrides still apply. Header content, nav items, sidebar (sticky top-24) and ads untouched. Revert path: the previous zip (Batch 156) is one push away if the owner dislikes it. Verified: tsc 0 errors, build OK, pill calc-widths + max-h 85vh + pill-icon-btn present in built CSS. NOT live until the owner pushes.

## Batches 156–158 — CANCELLED by owner 2026-11-14 (never went live)
Correction: Batch 156 was NEVER pushed to the live site — the owner's 00:32 phone screenshot was a LOCAL preview (he ran npm install + dev server on his PC; the git chat shows the terminal work). Verified 2026-11-14 ~01:00 from the live site itself: live sitemap still 51 URLs, lastmod 2026-11-12, and the live CSS contains no stack classes — the live deploy is still f9d4f24 (Batches 123–155). Sequence: owner previewed 156 locally, disliked the sliced-headline look ("Erokom manaina nah? Mane stake"), asked for a restyle (Batch 157: flush same-top stack up to Latest) + nav redesign (Batch 158: floating pill + shrink + bottom-sheet menu), then cancelled all of it: "Na bad dao egula mane stacke r nav er kaj ta age rmktoi thakuk" — keep the stack and nav as before. Action taken: ALL of 156/157/158 reverted from the working copy (home grid dissolved back to space-y-12 + inner space-y-8/grid, Latest rail bg conditional restored, cover wrapper removed, header back to sticky top-0 full-width, drawer restored, headerShrunk + pill-icon-btn + all stack CSS deleted). Verified: tsc 0 errors, build OK, zero stack/pill references in src or built CSS. The zip on file is now the reverted (Batches 123–155) state, matching the live site. Do NOT re-propose the stack or nav redesign unless the owner raises it again.

## Batch 160 — Discography + Solo Era + Awards + FESTA 2027 tabs (2026-11-14, code/zip only)
Owner (2026-11-14 01:55): "Acca eglao kore dio no plm, Tobe jate shundor hoi" — build the four, but make them beautiful. Correction the same night (overrides the brief's "static data in code" for Discography and Awards): "2013–2026 and more — can be edited from admin, can be added to." So Discography and Awards are ADMIN-EDITABLE config lists, and Solo Era rides the member objects.
1. **Discography tab** (`DiscographySection.tsx`, nav after Music, route /discography): all 21 BTS Korean releases 2013–2026 (17 albums/minis + 4 digital singles incl. ARIRANG + Come Over), era filter chips (School Trilogy / HYYH / WINGS / Love Yourself / Map of the Soul / BE & Proof / ARIRANG / Singles) + search, newest first. Album cards are typographic art (title type + era gradient + year watermark) — no images, never AI/fake covers. Data: `publishedConfig.discography`, seeded from `src/data/discography.ts` (DISCOGRAPHY_ENTRIES) when the stored config has no list (serve-time fill in migrateMemberPhotos, same pattern as homeQuotes — an admin-saved array is never overridden).
2. **Solo Era** (MemberProfileDetail "Solos & Releases"): the text list is now rich album cards per member — 18 releases with verified tracklists (RM ×4, Jin ×3, SUGA/Agust D ×3, j-hope ×3, Jimin ×2, V ×2, Jung Kook ×1). Tap a card → numbered tracklist + Spotify button. Spotify links verified via Spotify oEmbed (title-matched) for 16 releases; The Astronaut's direct album ID could not be verified so its button opens a Spotify search; RM's 2015 mixtape has no Spotify release (SoundCloud-only) so it shows a note instead of a button. The old GOLDEN Spotify ID in the codebase (5p7b6f70DScE0K758u1Www) 404s — the verified ID 5pSk3c3wVwnb2arb6ohCPU is used. Data rides `member.soloReleases` (new optional field on Member, seeded in btsData.ts MEMBERS, filled at serve time for stored members); members without releases keep the old text-list fallback. Hope World's exact day was not verified, so only the year '2018' is stored.
3. **Awards tab** (`AwardsSection.tsx`, nav after Timeline, route /awards): trophy-cabinet grid of 62 verified group awards — VMAs 2026 (3), BBMAs (12), AMAs (11), MAMA (26 incl. 21 daesangs), MMA (5), Golden Disc (2), IFPI (2) + 1 Grammy nomination. Show filter chips + search + headline stats (67 daesangs / 21 MAMA daesangs / 13 MMA daesangs / 12 BBMAs). Wins and nominations are NEVER mixed: 'Nominated' entries show a Nominee badge and are excluded from win counts. Data: `publishedConfig.awards`, seeded from AWARD_ENTRIES the same way as Discography.
4. **FESTA 2027 tab** (`Festa2027Section.tsx`, nav after Events, route /festa-2027): ticking countdown to June 13, 2027 00:00 KST (same target as the Time Capsule), a "What is FESTA?" explainer, an ARMY Time Capsule card whose button jumps to the capsule on the Events page (the form is NOT duplicated — EventsSection's TimeCapsule now sits in a `#time-capsule` anchor div), and FESTA events filtered from the existing config events. No 2027 schedule/venue/programme is invented — with no FESTA events in config the tab says so honestly.
5. **Admin Panel CMS**: new sidebar tabs Discography + Awards (Timeline-CMS pattern: add-template button, per-item inputs, delete publishes immediately); `sanitizeConfig` arrKeys gains 'discography' + 'awards'. Member editor gains a "Solo Releases — Album Cards" card (title/type/date/Spotify/tracklist textarea, add + delete) next to the Solo Activities card.
6. **SEO (Batch 151 pattern)**: ROUTE_SEO + TAB_TO_ROUTE_KEY + PATH_ALIASES entries for all three routes; generate-spa-routes pre-renders them and adds them to the sitemap (SITEMAP_LASTMOD → 2026-11-14; sitemap 52 → 55 URLs in local builds).
Omitted for lack of verification: MMA Song/Album of the Year per-year details; Golden Disc Album of the Year other years; VMA Best K-Pop/Best Group 2019–2021; MTV EMAs; People's Choice; iHeartRadio; Seoul Music Awards Grand Prize years; Gaon/Circle New Artist (ambiguous year); Jack in the Box HOPE EDITION (tracklist not verified); The Astronaut direct Spotify album ID (search link used instead).
Verified: `npx tsc --noEmit` 0 errors; `npm run build` OK (55 sitemap URLs; /discography, /awards, /festa-2027 pre-rendered with own titles); zero stack/pill references in built CSS. NOT live until the owner pushes.


## Batch 161 — MMA 2026 awards refresh (2026-11-15, code/zip only)
Owner (2026-11-15 22:38): "Jis push er age update" — refresh the Awards tab with the MMA 2026 wins before he pushes Batch 160. Changes (data only, no UI): 6 new MMA 2026 entries in AWARD_ENTRIES (`aw-mma-2026-*`): Artist of the Year + Album of the Year (ARIRANG) daesangs, Stage of the Year, Best Male Group, Top 10, Global Top 10 — all verified from MMA 2026 coverage (Korea Herald, Korea Times, Soompi, allkpop) and matching the live news article `news-1794758019292`. Headline stats: Daesangs 67 → 69, MMA Daesangs 13 → 15 (MMA section comment updated to "15 daesangs in total"). Awards total is now 68 entries (62 + 6). SITEMAP_LASTMOD → 2026-11-15. The awards seed still flows through `publishedConfig.awards` (serve-time fill; an admin-saved array is never overridden) — since Batch 160 is not live yet, no admin-saved awards exist, so the new entries seed on first load after the push.
Verified: `npx tsc --noEmit` 0 errors; `npm run build` OK (56 sitemap URLs — 55 + the new MMA news article URL, lastmod 2026-11-15; all 6 new award ids + stats 69/15 present in built JS). NOT live until the owner pushes.

## Batch 162 — Sitemap refresh for the Kaohsiung news article (2026-11-18, code/zip only)
No UI or feature change. The Kaohsiung ARIRANG article (`news-1794985128645`, slug `bts-arirang-kaohsiung-nov-19-21-22-schedule-timezones`) was published directly to the live Firestore config on 2026-11-18 (news 12 → 13, poster cover on Cloudinary) — it is already live on the site. This batch only bumps SITEMAP_LASTMOD to 2026-11-18 so the sitemap reflects the new article URL. The build-time SSG fetch pre-renders `/news/<slug>` with the article's own poster cover as og:image, so after the owner pushes, sharing the article link shows the poster cover in the preview (if Telegram shows a stale preview, refresh via @WebpageBot). Nothing else changed vs Batch 160+161; the KCA wins are still NOT in the Awards tab (owner has not answered that question).

## Batch 163 — Kids' Choice Awards 2026 in the Awards tab (2026-11-18, code/zip only)
Owner (2026-11-18 13:14, replying to the pre-push question): "koro" — add the 3 KCA wins before he pushes. Changes (data only, no UI): 3 new entries in AWARD_ENTRIES (`aw-kca-2026-*`), placed with the US shows right after the VMA 2026 block: Favorite Music Group or Duo (Won, 5th win in the category), Favorite Album for ARIRANG (Won), Favorite Song for SWIM (Won) — all verified from KCA 2026 coverage (allkpop, HeadlinesXtra/Reuters, Azat TV/Deadline) and matching the live news article `news-1794761023308`. Awards total is now 71 entries (68 + 3); the Awards tab counts wins dynamically, so no count constant changes. AWARD_STATS has no KCA stat — left unchanged. SITEMAP_LASTMOD stays 2026-11-18 (no new URL). NOT live until the owner pushes.

## Batch 164 — Discography cards redesigned as CD jewel cases (2026-11-18, code/zip only)
Owner (2026-11-18 23:08) sent a photo of a red vinyl disc in a clear jewel case with stickers and asked for the same design on all Discography cards, matching. Changes (DiscographySection.tsx + index.css, presentation only — no data, no admin, no ads changes): every album card is now a square jewel case — a hinged spine on the left edge (ridge stripes + the album title running down it in vertical mono), an era-coloured vinyl disc inside (groove rings, top-left light, conic sheen, white centre label with the release year + spindle dot + BTS), a rotated white type sticker (ALBUM / MINI ALBUM / SINGLE / SPECIAL / REPACKAGE / COMPILATION / ANTHOLOGY) and a white heart sticker. Era disc colours follow the old era gradients (School Trilogy red, HYYH sky, WINGS violet, Love Yourself pink, Map of the Soul indigo, BE & Proof amber, ARIRANG rose, Singles emerald; unknown eras fall back to purple). The disc spins while its card is hovered (`.jewel-case:hover .jewel-disc`, 7s linear infinite in index.css; on touch the hover sticks after a tap). All art is pure CSS — no images, no fake covers. Light-theme safe without overrides: the case is bg-black/60 (blanket rule turns it white, like a clear case on a white shelf), the spine is bg-black/70 + text-white/70 (neither flipped), and the info below uses text-white / text-gray-400 (both flipped to dark). Title, title track, date and era chip unchanged below the case. tsc clean, build OK, sitemap still 58 URLs. NOT live until the owner pushes.

## Batch 165 — Music track rows: covers become spinning mini vinyl discs (2026-11-18, code/zip only)
Owner (2026-11-18 23:38): "music section e same vabe erkm ghurbe" — the same spinning-disc idea as the Discography jewel cases (Batch 164), in the Music section. Changes (MusicSection.tsx + index.css, presentation only — no data, no admin, no ads changes): each track row's square 48px cover is now a circular mini vinyl disc — an album-tinted vinyl ring (radial gradient + groove rings + conic sheen, same language as the Discography discs) with the track's own cover photo as the round label and a small spindle dot at the centre. The disc spins while its track plays (isActive && isPlaying) and while its row is hovered (`.music-track-row:hover .music-disc`, reusing the jewel-spin keyframes at 6s); a paused track's disc stays still. Ring tint comes from ALBUM_DISC_COLORS (ARIRANG rose — all 15 live tracks are ARIRANG, verified from the live config; known albums mapped to their era colours; unknown albums fall back to purple). Row size, click behaviour and all buttons (lyrics, favourite, play) unchanged; the Streaming Goals rows keep their plain thumbnails. tsc clean, build OK, sitemap still 58 URLs. NOT live until the owner pushes.

## Batch 166 — Full-screen player cover becomes the vinyl disc (2026-11-18, code/zip only)
Owner (2026-11-18 23:42): "full screen hoi je oitateo" — the same spinning-disc treatment in the full-screen Now Playing view. Changes (GlobalMiniPlayer.tsx, presentation only): the full-screen cover is now the same vinyl disc as the Music rows (Batch 165) — album-tinted vinyl ring (radial gradient + groove rings + conic sheen), the cover photo as the round label, spindle dot at centre. The whole disc spins while playing (24s, as before — the spin moved from the img to the disc container); the photo is 145% inside the label (up from 118%) so the rotating square always covers the circular label (same Batch 133 reasoning as the mini thumbs). Ring tint from ALBUM_DISC_COLORS (mirrors MusicSection.tsx — keep the two in sync), keyed by currentAlbum.title; the mini-player thumbs are unchanged. Also refined in this batch: the disc gradient on BOTH the rows and the full-screen disc (base 34%→50%, dark 68%→85%) so the album colour actually shows in the visible ring instead of hiding under the label. tsc clean, build OK, sitemap still 58 URLs. NOT live until the owner pushes.

## Batch 167 — Discography: 2 cards per row on mobile (2026-11-19, code/zip only)
Owner (2026-11-19 00:10): "Discography te mobile 2 ta kore ashbe row te". Changes (DiscographySection.tsx, presentation only): the grid is now grid-cols-2 from mobile up (was 1 col; sm still 2, lg still 3), gap 3 on mobile / 4 on sm+. The card scales down on small screens and restores at sm:: title text-base, track text-[11px], date text-[10px], era chip text-[9px], sticker text-[9px] px-2, heart w-7, label year clamp min 11px, dot w-1.5, BTS text-[6px]. Two small-screen fits found while previewing: the spine title is hidden below sm (a long vertical title cannot fit a ~170px case — the ridged spine strip stays), and the footer wraps (a long era name like "Love Yourself" drops under the date instead of overflowing). The disc sheen was softened slightly (0.20→0.14 / 0.10→0.07) so it reads as a reflection, not a slice, on the small discs. Desktop unchanged. tsc clean, build OK, sitemap still 58 URLs. NOT live until the owner pushes. NOTE: the same message also asked for a hover-link on all album cards ("sob album hover link kora thakbe") — the link destination is unanswered (Spotify album page vs the Music page); asked the owner 2026-11-19, do NOT build it until he answers.

## Batch 168 — Real album covers as the disc labels (2026-11-19, code/zip + live config)
Owner (2026-11-19 00:14): "sob disco te jei year oi year disco cover pic add koro circle glai". Changes: all 21 releases now carry `coverUrl` (new optional field on DiscographyEntry) pointing at self-hosted art in `public/images/discography/<slug>.jpg` (~1.3 MB total). Covers verified by title + release date: 17 from the iTunes Search API, HYYH Pt. 2 + Young Forever from the Deezer API (iTunes search did not surface them), ARIRANG + Come Over from the Spotify CDN (same files the Music page already uses for its tracks, so the site stays consistent). The Dynamite single cover was double-checked (the repeated-DYNAMITE-text design is the real single art — the sunset photo is promo, not the cover). DiscographySection: the disc's centre label is now the cover photo (circular, white ring, spindle dot on top) when coverUrl is set; the white year label stays as the fallback for admin-added releases without a cover. The Admin Discography CMS gained a Cover Image URL field (edits already spread-preserved coverUrl). The LIVE config's discography array was updated with all 21 coverUrls via the temp-session shim in the same publish as the Taiwan announcement below (verified by SDK + independent REST: 21/21 covers, news still 13). tsc clean, build OK, sitemap still 58 URLs, all 21 covers present in dist. NOT live until the owner pushes (the config covers only render in the new build, so no broken images before the push).

## Announcement — Taiwan live-stream bar (2026-11-19, LIVE)
Owner (2026-11-19 00:14): replace the V-live announcement with the Taiwan live stream + Telegram button. Published live via the temp-session shim (same run as the Batch 168 config covers): "BTS goes LIVE from Kaohsiung, Taiwan tonight — stream it on the web!" → "Watch on Telegram" → https://t.me/arirang_army7, purple, version 4 (bump re-shows it to visitors who dismissed v3). Verified by SDK + independent REST; admin sessions restored to 3, temp session removed. The bar renders external links in a new tab (AnnouncementBar.tsx).

## Batch 169 — Discography cards link to Spotify (2026-11-19, code/zip + live config)
Owner (2026-11-19 00:39): "Spotify te album khulbe". Changes: every Discography card is now a link to its album on Spotify (new tab). DiscographyEntry gained `spotifyUrl`; all 21 seed entries carry one, and the live config's discography was updated with the same 21 URLs via the temp-session shim (verified by SDK + independent REST: 21/21 spotifyUrl, news still 13, announcement still v4 Taiwan, admin sessions restored to 3). All 21 album IDs were verified against Spotify's oEmbed endpoint (every candidate resolved with the correct title). Spotify hosts DUPLICATE album entries for many BTS releases (old + re-uploaded IDs); the IDs used are the current canonical ones per kworb's stream-counted artist-albums mapping (2026-11-16), except ARIRANG which keeps the ID the Music page already uses (3ukkRHDHbN8tNRPKsGZR1h). Two honest exceptions: Dynamite — the original single was removed from Spotify and renamed "Dynamite (DayTime Version)", so the card links there (1Yo63a5AzPMyHiYMKYIrld; its cover is the WHITE variant of the same repeated-text design, while the site's disc label shows the black original — accepted mismatch); Butter — the plain May-21 single is gone from Spotify and the canonical Butter track (1.5B streams, releaseDate 2021-06-04 in Spotify's own embed data) lives on the "Butter (Hotter, Sweeter, Cooler)" EP, so the card links there (0PBQ3Cp6NG8WX0G9KQVNMP; its yellow-heart cover differs from the site's orange single art). The Spotify Web API search route was NOT usable (the embed page's anonymous token hit 429 immediately — stopped there, no retries). DiscographySection: the card renders as `<a>` when spotifyUrl exists (target _blank, rel noreferrer, aria-label "Listen to {title} on Spotify") and stays an `<article>` without one; hover (desktop) shows a green (#1DB954) "Listen on Spotify" pill fading in over the case bottom-centre (pointer-events-none, hidden below sm) and the card lifts (hover:-translate-y-1); a small green "Spotify" badge (span, never a nested link) sits in the footer next to the era chip so mobile visitors can see the card is tappable — the era chip + badge are grouped in one flex span, so on mobile they wrap under the date as a unit. The Admin Discography CMS gained a Spotify URL field + `spotifyUrl: ''` in the new-entry template (empty = plain card, no link). tsc clean, build OK, sitemap still 58 URLs. NOT live until the owner pushes.

## Batch 170 — Inquiry popup (2026-11-19, code/zip only)
Owner (2026-11-19 00:58): add an inquiry chat popup for the Bangtan site (NOT the portfolio — the owner corrected that immediately; a portfolio artifact edit started by mistake was cancelled within a minute, nothing changed there). New component `src/components/InquiryPopup.tsx`, mounted in App.tsx next to GlobalMiniPlayer. Behaviour, exactly as asked: slides up from the bottom-middle 5s after the page loads, stays visible 5s, vanishes, and comes back every 17s (5s up + 12s hidden) in a loop. Tapping "Send a message" opens the Contact page (handleQuickAccess('Contact')); the X dismisses it — either stops the loop for the rest of the visit (sessionStorage `bg_inquiry_dismissed`; it returns on the next visit). It never shows on the Contact page itself. Placement is bottom-28, ABOVE the mini player — the player bar sits at bottom-6, centred, so bottom-6 here would have covered it. Light-theme safe with no extra CSS: the card uses bg-black/60 + text-white / text-gray-400 (the blanket rules flip it to a white card with dark text) and the CTA is solid bg-purple-600, which the blanket button rule explicitly excludes — a gradient button would NOT be safe (the blanket rule only sets background-color, so the gradient would survive while its text turned dark purple). All timers cleared on unmount / when the loop pauses; coming back from Contact restarts from the 5s first-show delay (no mid-show flash). English-only UI. tsc clean, build OK, sitemap still 58 URLs. NOT live until the owner pushes.

## Batch 170 — CANCELLED by owner (2026-11-19, fully reverted, never live)
Owner (2026-11-19 01:06): "inquiry bad dao". The inquiry popup built minutes earlier (component + App.tsx mount) was fully removed: `src/components/InquiryPopup.tsx` deleted, import + mount removed from App.tsx, no references left in src/ (grep-verified). tsc clean, build OK, sitemap still 58 URLs. Do NOT re-add unless the owner asks again.

## Batch 171 — Disc colours match each album's own cover (2026-11-19, code/zip + live config)
Owner (2026-11-19 01:08, with a screenshot): "album pic jemon background o same color jemon take two blue color cover thik bg o blue type green na" — the discs were era-coloured (all Singles green), so Take Two's disc was green while its cover is blue. Changes: each DiscographyEntry now carries `discColor` (hex base), matched to its own cover art, verified against the real covers: 2 Cool 4 Skool gold #b08a3e (gold BTS crest), O!RUL8,2? red #dc2626, Skool Luv Affair dark green #2e5d43, Dark & Wild dark red #a31f1f, HYYH Pt.1 blush #efa9ba, HYYH Pt.2 sky #38b6e8, Young Forever balloon yellow #d9b23a, WINGS silver #8b939e, YNWA teal #14b8a6, LY Her rose #e582a6, LY Tear violet #7c3aed, LY Answer lavender pink #c58ab5, MOTS Persona hot pink #ec4899, MOTS 7 blue #2563eb, Dynamite coral #ee5a78, BE warm beige-grey #a89e8f, Butter orange #f97316, Proof light silver #b9bec7, Take Two royal blue #3b5bdb, ARIRANG rose #be123c (unchanged), Come Over leaf green #16a34a. Dark covers use their accent colour and white covers a silver/beige tone — a black disc would vanish on the black case and a white disc would blend into the white label ring. DiscographySection derives the light (45% toward white) and dark (50% toward black) shades from the base via discShades(), same gradient recipe as the era colours; entries without a discColor (admin-added releases) fall back to the era colour. The type sticker and fallback year label follow the same disc colour automatically. The Admin Discography CMS gained a Disc Color hex field + `discColor: ''` in the new-entry template. The LIVE config's discography was updated with all 21 discColors via the temp-session shim (verified by SDK: 21/21 discColor, spotifyUrl and coverUrl intact, news still 13, announcement v4 Taiwan, admin sessions restored to 3). tsc clean, build OK, sitemap still 58 URLs. NOT live until the owner pushes.

## Batch 172 — ARMY Bomb button level with the Ko-fi button (2026-11-19, code/zip only)
Owner (2026-11-19 01:32, with a screenshot of the bomb): "coffee button er same borabor" — the bomb should sit level with the coffee (Ko-fi) button. Before: the bomb rested at bottom-4 / md:bottom-6 (8px below Ko-fi) and jumped to bottom-32 / md:bottom-36 whenever a track played, floating high above Ko-fi for no reason on desktop. Now the bomb mirrors Ko-fi exactly: left-6 / md:left-8 against Ko-fi's right-6 / md:right-8, bottom-6 / md:bottom-8 at rest. When a track plays it still rises on MOBILE (bottom-32, to clear the full-width player bar) but stays low on desktop (md:bottom-8) — the player bar is centred, max 420px wide, so at md+ its left edge is at least 174px in and never reaches the bomb. The move now glides (transition-all duration-500) instead of jumping. tsc clean, build OK, sitemap still 58 URLs. NOT live until the owner pushes.

## Batch 173 — ARIA Awards 2026 win in the Awards tab (2026-11-19, code/zip + live config)
Owner approved both open items at 14:15 ("Duitai koro"). BTS won Most Popular International Artist (official ARIA name — Korean outlets render it "Best International Artist", never use that) at the 40th ARIA Awards, Hordern Pavilion, Sydney, Wed Nov 18, 2026, for ARIRANG; publicly/fan-voted, ahead of Taylor Swift, Harry Styles, Ed Sheeran, Olivia Rodrigo and Sabrina Carpenter. Entry `aw-aria-2026-intl` added at the top of AWARD_ENTRIES in src/data/discography.ts (newest win first): show 'ARIA Awards', category 'Most Popular International Artist', year 2026, work 'ARIRANG', result 'Won', note 'Fan-voted'. Awards 71 → 72; AWARD_STATS unchanged (no ARIA stat). The LIVE config's awards array was updated the same way via the temp-session shim (verified by SDK: awards 72, ARIA entry first, news still 14, announcement v4, weverseFeed 8, digitalTracks 15, discography 21, admin sessions restored). Same day, live config only (no code): the Kaohsiung opener article's cover was replaced with the owner's own purple Kaohsiung photo — the Kaohsiung Music Center lit purple, the 1st of the 2 images he sent at 14:14 — uploaded to Cloudinary as bangtan-gallery/abbpee25datm0w76fc5t.jpg (1080×461, the side-by-side as sent) and set as the article's imageUrl via shim (verified: news still 14, cover is the new URL). The article page shows it immediately; link previews pick it up after the next deploy (build-time OG prerender). tsc clean, build OK, sitemap 59 URLs (the opener article added a route). NOT live until the owner pushes.

## Batch 174 — Seed-overwrite guard: the Admin Panel can never publish starter content again (2026-11-19, code/zip only)
The 2026-11-19 12:53 incident: the free Firestore read quota was exhausted on show day, the Admin Panel's draft read fell back to the built-in starter/seed config, and that seed state was saved + published — news 13 → 1 (welcome only), Weverse feed 8 → 0, music tracks 15 → 0, announcement gone. It was restored from the DB2 mirror the same day, but the hole had to be closed. Three layers, all in the API path so they cover EVERY save/publish route (the main Publish button, every section save, and any future client):
1. `seedOverwriteRefusal(candidate, baseline)` in src/firebaseController.ts (next to newsHasIntro): returns a plain-English reason when the candidate would wipe admin-only content the baseline has — news reduced to the welcome article alone (the seed's signature) or emptied while the baseline has more than one article; the music tracks or the Weverse feed emptied entirely; 2+ of the secondary lists (videos, events, downloads, setlists, dictionary, FAQs, concerts) emptied at once. Deliberate single-list clears of secondary lists still work; a deliberate full wipe of a core list remains possible directly in Firestore (or via a maintainer shim).
2. POST /api/config/draft: reads the current draft with the RAW reader (fbGetDoc — the offline-safe wrapper would hide a dead database behind the local cache) and refuses the save when the current draft cannot be read, or when the incoming body trips the guard. A missing draft doc (brand-new site) has nothing to protect, so the save goes through.
3. POST /api/config/publish: NEVER publishes from a fallback again — the old code fell back to `getFromLocalCache('config', 'draft') || defaultWebsiteConfig` when the draft read failed, which is exactly how the seed got published. It now reads the draft raw and THROWS when the draft cannot be read or does not exist, then runs the same guard against the published doc before writing.
Plus the panel UX (src/components/AdminPanel.tsx): a `seedWarning` state — fetchConfigs flags it when the loaded draft looks like seed (news ≤ 1, or tracks/feed empty) while the published config still has the real content; a red banner appears under the header ("Saved content failed to load — this panel is showing starter content…") and the Save Draft + Publish Live buttons are disabled (with a title explaining why) until the draft loads correctly or Reset Draft restores it from the live version (Reset Draft clears the warning). Server refusals already surface as error toasts in handleSaveDraft/handlePublish, so the owner sees the reason. TESTED live via a temp shim against the real database (no data changed): three seed-like draft saves were all refused (news → welcome-only, tracks → empty, full seed body) and the draft stayed untouched (news 14, tracks 15, feed 8); the Batch 173 publish went through the new guard code normally, proving ordinary publishes still work. tsc clean, build OK, sitemap 59 URLs. NOT live until the owner pushes — until the deploy, the live panel is still the old unguarded code.

## Batch 175 — Live Stream status falls back to the DB2 mirror during a read outage (2026-11-19, code/zip only)
Owner (2026-11-19 15:32): put the Twitch stream (channel asthereus) in the Live Stream, live. The stream was set the panel's way the same day (config/liveStream + published/draft liveStream + DB2 published liveStream, title "BTS World Tour 'ARIRANG' — Live from Kaohsiung", isLive true, verified via DB2 re-read) — but it did NOT show on the site. Cause: the free Firestore read quota was exhausted again that afternoon (~15:33, show-day traffic), and the Live Stream section polls /api/live/status every 3.5s; that endpoint reads config/liveStream through the offline-safe wrapper, which on failure returns the visitor's stale local cache (the old OFFLINE state) — so the poll kept overwriting the good initial state (which comes from the DB2-backed published config) with isLive=false and hiding the player. Fix, in src/firebaseController.ts: GET /api/live/status now falls back to the DB2 mirror's published liveStream when the main data is not live — if the mirror says the stream is live, the mirror's data is served. The mirror result is cached in memory for 60s per visitor (DB2_LIVE_FALLBACK_TTL_MS) so the 3.5s poll cannot burn DB2's own read quota. And POST /api/admin/live/update now mirrors the full published config (with the new liveStream) to DB2 after its published sync (fire-and-forget, like the publish mirror), so the fallback source stays fresh whenever the admin changes the stream. Caveat: the fallback trusts DB2 whenever the main data is not live — if the admin turns a stream OFF, the site can keep showing it live for up to 60s (the fallback cache) during normal operation, and the mirror is only as fresh as the last publish/live-update. The Twitch parent question is already handled in code: getStreamEmbedHTML appends parent=<current hostname> for player.twitch.tv embeds, so the owner's pasted iframe (parent=www.example.com) plays as-is. tsc clean, build OK, sitemap 59 URLs. NOT live until the owner pushes — until the deploy, the live stream cannot show during a read outage.

## Batch 176 — Live Stream caption shows the real title during a read outage (2026-11-19, code/zip only)
Owner (2026-11-19 23:05, with a screenshot): "show koro" — after the Kaohsiung stream was taken down, his phone showed the OLD caption under the empty offline player ("🐯 V was LIVE on Weverse! / Nov 9 — watch the FULL replay now on our Concert page"), not the Kaohsiung caption he had kept. Cause: the free Firestore read quota was still exhausted, so /api/live/status read config/liveStream through the offline-safe wrapper, which returns the visitor's stale local cache — his phone's cache still held the Nov 9 V-live state (he hadn't opened the Live Stream tab since, so no successful read had refreshed it) — and the section's 3.5s poll overwrote the good caption (from the DB2-backed published config) with that stale title on every poll. The Batch 175 DB2 fallback only served the mirror when it said the stream is LIVE, so it discarded the mirror's stored caption for an offline stream. Fix, in src/firebaseController.ts: GET /api/live/status now serves the DB2 mirror's stored liveStream whenever the main data is not live and the mirror has one — live or offline. The mirror is the best available public truth, it carries the real caption even when the stream is offline, and serving an offline mirror cannot resurrect a player. (The live case keeps its staleness caveat: the mirror is only as fresh as the last publish or live update.) Second layer, in src/components/LiveStreamSection.tsx: the caption block now hides the normalize placeholder defaults ('BTS WORLD TOUR ARIRANG 2026 LIVE STREAM' / '... LOS ANGELES DAY -4') instead of displaying them as a caption — a browser check the same evening had caught the stale 'LOS ANGELES DAY -4' text on the live page. tsc clean, build OK. NOT live until the owner pushes.

## Batch 177 — Adsterra code updates: 468x60 banner + NativeBanner move to bauval.org (2026-11-19, code/zip only)
Owner (2026-11-19 23:08): Adsterra's 'Codes to update' page flagged two codes for bangtangallery.online as 'Needs update', and he pasted both new codes. Only those two changed — the standing rule (never touch the ads code) still holds for everything else, and this is an owner-ordered update of the flagged codes only. Type 5 (468x60 banner, key 57b1778a18bfab0b89f9329f8afd2f94): scriptUrl beavercolourfuldelinquent.com/.../invoke.js → https://bauval.org/22/57b1778a18bfab0b89f9329f8afd2f94 (same /22/<key> pattern as the Type 4/8 banner, already on bauval.org). Type 3 (NativeBanner, key 1cd1da2ef14f3430dc78f359d3b2aef7): script beavercolourfuldelinquent.com/.../invoke.js → https://bauval.org/21/1cd1da2ef14f3430dc78f359d3b2aef7 — in BOTH places it loads: src/components/AdsterraAd.tsx (the component injects it + the container div) and index.html (the global head load); the container id container-1cd1da2ef14f3430dc78f359d3b2aef7 is unchanged. Types 1, 2, 6, 7 were NOT flagged and were left exactly as they are (still on beavercolourfuldelinquent.com). Note for the owner: Adsterra says an updated code may still appear on the 'Codes to update' page for up to 48 hours after the update — that is normal, not a failed update. tsc clean, build OK. NOT live until the owner pushes.

## Batch 178 — MAMA Awards 2026: Artist of the Year (Daesang) added to the Awards tab (2026-11-20; live config live, code/zip only)
Owner (2026-11-20 18:58, after the MAMA news article published): add the win to the Awards tab. Win verified the same evening (Filmibeat Day 1 winners list, Wikipedia 2026 MAMA Awards, Inquirer + Philippine Concerts posts): BTS won Artist of the Year (Daesang) at the 28th MAMA Awards, Chapter 1, Kyocera Dome Osaka, Nov 20, 2026. Code, in src/data/discography.ts: new entry `{ id: 'aw-mama-2026-aoty', show: 'MAMA Awards', category: 'Artist of the Year', year: 2026, result: 'Won', note: 'Daesang' }` at the TOP of AWARD_ENTRIES (same shape as the older MAMA AOTY entries, which carry no work field); AWARD_STATS Daesangs 69 → 70 and MAMA Daesangs 21 → 22 (verified date updated to 2026-11-20). Live config updated the same evening via direct shim (awards 72 → 73 in main published + draft + DB2 published, verified by re-read) — the Awards tab shows it now. The code change rides the next zip/push.

## Batch 179 — Multi-photo Weverse posts: one card, carousel on click (2026-11-20; live config live, code/zip only)
Owner (2026-11-20 19:08): Jimin posted on Weverse ('oh happy day~', 9 photos from a day out in Taiwan) — add it as ONE card, all 9 photos inside, card click opens a carousel, caption too; explicitly no multi-card. Data: feed posts now carry an optional `images` string array alongside `imageUrl` (which stays the first photo = cover, so older readers and single-photo posts behave exactly as before). Code, in src/components/InteractiveMediaWall.tsx: WeversePost gains `postImgs?`; the feed mapping reads `p.images` (only when >1 photo); cards with >1 photo show a photo-count badge (lucide Images icon); the post modal opens a new `PostCarousel` (arrows, dots, 'n / 9' counter, keyboard arrows, swipe; keyed by post id so the index resets per post) with a taller mobile pane for portrait photos; the caption already showed in the modal's Post Content pane. src/components/MemberProfileDetail.tsx: multi-photo posts show every photo as a sideways-scroll strip on the member's profile page; single-photo posts unchanged. The Admin Panel QuickAdd editor passes existing posts through untouched (add + delete only), so a later admin edit cannot drop the `images` array; the editor itself still adds one photo per post (multi-photo admin add is a future step). Jimin's post published the same evening via direct shim (weverseFeed 8 → 9 in main published + draft + DB2 published, verified by re-read); the 9 photos are on Cloudinary (bangtan-gallery/iibda7ikfcpdktvs9hfd … grbucwl1aph4h5hxmkmd). tsc clean. NOT live until the owner pushes.

## Ops note — Render Hobby bandwidth exhausted, site suspended (2026-11-20)
bangtangallery.online went down on 2026-11-20 (HTTP 503, Render's 'Service Suspended' page): the Render Hobby workspace's 5 GB/month free bandwidth was used up (tour-season traffic). The service is a static site (render.yaml type: static), so this is NOT an instance-hours limit — static sites have none. The `x-render-routing: suspend-by-user` header on the 503 is Render's generic code for the suspension, not proof of a manual suspend — the Render dashboard notice (bandwidth) is the authoritative cause. Nothing is deleted; the service can be resumed (bandwidth resets Dec 1, or add a card at $0.15/GB). The Vercel migration shelved on 2026-11-10 was revived the same evening: Vercel Hobby gives 100 GB/month Fast Data Transfer free (20x Render's 5 GB); vercel.json is already in the repo with the matching rewrites. The move is reversible — Render and Vercel deploy from the same GitHub repo, and the domain moves back by changing the Namecheap DNS records. Caveat: Vercel Hobby is non-commercial only and counts ads (Adsterra runs on the site) as commercial — a flag risk; Cloudflare Pages (free, unlimited bandwidth) is the fallback.

## Batch 180 — MAMA Awards 2026: Daesang total corrected 70 -> 80 + Best Male Group (2026-11-20; live config live, code/zip only)
Owner (2026-11-20 22:30): "Bts er reward ro 80 daesangs". Verified the same evening (Times Now, vietnam.vn, pannchoa/theqoo): the MAMA Artist of the Year win was the 80th Daesang — 77 before MMA 2026, 78 (MMA Day 1 Album of the Year), 79 (MMA Day 2 Artist of the Year), 80 (MAMA Day 1 Artist of the Year). Code, in src/data/discography.ts: AWARD_STATS Daesangs '70' -> '80' (stats are code-only — AwardsSection renders AWARD_STATS directly, not from live config); new entry `{ id: 'aw-mama-2026-best-male-group', show: 'MAMA Awards', category: 'Best Male Group', year: 2026, result: 'Won' }` after the AOTY entry (Best Male Group verified via Times Now + tvN Asia). Live config updated the same evening via direct shim (awards 73 -> 74; the MAMA news article's summary + paragraph 1 updated with the 80th-Daesang milestone + Best Male Group win; other 14 articles untouched). tsc clean. NOT live until the owner pushes.

## Batch 181 — MAMA Awards 2026 Day 2: Album of the Year (Daesang), Daesang total 80 -> 81 (2026-11-22; live config live, code/zip only)
BTS won Album of the Year (Daesang) for ARIRANG on Day 2 of the 2026 MAMA Awards (Sat Nov 21, Kyocera Dome Osaka) + Best Song Top 10 for "SWIM" that night — verified via Yonhap, Indian Express, Inquirer, Sports Chosun, Korea Times, Straits Times (unanimous); MAMA 2026 total 5 awards, 2 Daesangs; Song of the Year went to CORTIS ("RedRed"). Code, in src/data/discography.ts: AWARD_STATS Daesangs '80' -> '81', MAMA Daesangs '22' -> '23'; three entries added after the Best Male Group entry: `{ id: 'aw-mama-2026-albumoty', show: 'MAMA Awards', category: 'Album of the Year', year: 2026, result: 'Won', note: 'Daesang' }`, `{ id: 'aw-mama-2026-swim-top10', show: 'MAMA Awards', category: 'Best Song Top 10', year: 2026, result: 'Won', note: 'SWIM' }`, `{ id: 'aw-mama-2026-fc-top10', show: 'MAMA Awards', category: "Fans' Choice Male Top 10", year: 2026, result: 'Won' }`. Live config updated the same evening via direct shim (news 15 -> 16 with the Album of the Year article, awards 74 -> 77). tsc clean. NOT live until the owner pushes.

## Batch 182 — Outage circuit breaker: fast DB2 fallback when the quota dies (2026-11-22; code/zip only)
Owner (2026-11-22 23:23): "website onek slow hang kore". Diagnosis: Vercel hosting is fine (homepage HTTP 200, TTFB ~0.71s); the main Firestore read quota was exhausted again (~19:17, only ~5h after the 14:00 reset — finale-day traffic). The slowness is the published-config fetch: on first load and on every 5-minute cache expiry, the GET /api/config/published handler pays for a doomed raw main read (429) before falling back to the 413 KB DB2 mirror — seconds of loading screen, repeatedly. Fix, in src/firebaseController.ts: an outage circuit breaker — when the raw main read throws, the failure is remembered for 10 minutes (MAIN_OUTAGE_WINDOW_MS = 600000; in-memory `mainOutageUntil` + localStorage key `bg_main_outage_until`; helpers isMainOutage/markMainOutage/clearMainOutage) and fetches go straight to DB2; a successful main read clears the breaker. The DB2-served config is cached 15 min instead of 5 (PUBLISHED_OUTAGE_TTL_MS = 900000; `rememberPublished(data, ttlMs = PUBLISHED_TTL_MS)` gained the optional param, `publishedMemoryCache` now stores ttlMs, `getFreshPublishedCache` honours the entry's ttlMs; all other rememberPublished callers keep the 5-min default). Handler behaviour preserved: a missing main doc still returns defaultWebsiteConfig without touching DB2. First-ever load during an outage still pays one failed main read (unavoidable client-side). The site becomes fast again automatically at the ~14:00 quota reset (no push needed for that); this batch stops the NEXT outage from slowing the site. tsc clean. NOT live until the owner pushes.

## Batch 185 — Laptop nav bar moved from the left sidebar to the top (2026-11-23; code/zip only)
Owner (2026-11-23 01:19, after cancelling the Editorial redesign): "amr main sit er laptop versonn er nav bar tha change kort ehbe oi ta bame ace upore dileke kemon hoi?" — a PIL mock of the top nav (topnav-preview.png) was shown first and he confirmed ("Hae, nav bar upore koro"). This is a targeted change to the CURRENT design only — no redesign, no colour/font/layout changes anywhere else. In src/App.tsx: the desktop `<aside>` left sidebar is deleted entirely (nav list + its duplicate Official Socials block — the header already carries 5 socials and the footer carries the rest, so nothing is lost except a duplicate Weverse icon on desktop; it stays in the mobile drawer). The header gains a second row (desktop only, `hidden lg:block`, inside the sticky header, under a divider): 8 primary tabs — Home, Members, Music, News, Gallery, Events, Play Game, Live Stream (names verbatim from navItems, same order as the mock) — with the active tab in bold white + an accent-coloured underline (getNavUnderlineClass follows the visitor's accent colour, like the old sidebar indicator). The remaining 14 tabs live under a "More" dropdown (ChevronDown, rotates when open; panel styled like the search-suggestions dropdown, theme-conditional for light mode); it closes on selection, on tab change from anywhere (useEffect on activeTab), and on outside click (fixed z-30 backdrop below the header). A shared goToTab() helper (same behaviour as the old sidebar buttons, incl. Music auto-play) serves the top bar + dropdown. The main container drops `lg:flex-row gap-8` — content takes the full width now. Mobile is untouched (hamburger drawer with the full nav list). Light mode: nav text uses explicit theme ternaries (slate-500/900 light, slate-400/white dark) — NOT bare hover:text-white, which the blanket light rules do not flip. Note: this batch was built on a working copy restored from GitHub commit 5e3deed (Batch 179) after the cancelled Batch 183/184 redesign was reverted — Batches 180–182 were re-applied on top first (see their entries), so this zip is cumulative 160–182 + 185 with NO redesign code. tsc clean, build OK. Sitemap 46 URLs (quota outage during the build-time prerender — re-deploy after the ~14:00 reset restores the full set). NOT live until the owner pushes.

## Batch 186 — Full news system redesign (portal + article) + light-theme top-nav fix (2026-11-23; code/zip only)
Owner (2026-11-23 18:06, with screenshots of both pages): change the news article page design, place 3–5 ads inside the news beautifully, content on the full page — then the whole news system, section + content, "pura official news type er" (like a proper news portal). Two PIL mocks (article-fullpage-mock.png, news-portal-mock.png — real MAMA Album article text + real covers) were shown first and he confirmed both designs ("Hae, 2-ta design-ei koro"). Portal, in src/components/NewsSection.tsx: the right rail (Trending + Tags + Related Topics) is now sticky (lg:sticky lg:top-32 self-start) instead of ending early and leaving an empty right side; a Type 5 (468x60) banner ad sits under the hero; a Type 6 (160x300) skyscraper ad sits in the rail between Trending and Tags; and the ad inside the grid is now a proper grid cell (Type 8, 300x250, same size as a card, after the 4th card) — the old full-width ad rows (Type 5 after card 2, Type 6 after card 4) are removed because they broke the 2-column rows and left a lone card + a lone skyscraper floating mid-grid. Hero, filters, search, cards and all widgets are unchanged. Article, same file: the max-w-4xl centred column is gone — the article now fills the page in a lg:grid-cols-4 layout (article card lg:col-span-3 + a sticky right rail lg:col-span-1 with Trending, a Type 6 sidebar ad, and Popular Tags; tags navigate back to the portal filtered by the tag). Article content is untouched (back button, meta, title, cover, Type 7 top banner, summary, in-content ads after paragraphs 2 and 5, gallery, links, Type 8 before comments, comments). Ad counts: portal 3, article 4 (5 on articles with 5+ paragraphs). Only existing AdsterraAd types are placed — no ad code changed. Light-theme top-nav fix, same batch: the owner's screenshot showed the More dropdown panel see-through over the hero photo and the nav row washed lavender in light mode. The blanket .light button rule (lavender bg + purple text) was overriding the nav buttons' theme-conditional classes; the panel transparency itself is not explained by the source CSS (bg-white/95 is in the built CSS) — a live-browser diagnosis the same evening could not reproduce it because production still serves the pre-185 sidebar build (verified from the served JS bundle: no Batch 185 dropdown strings). Fix, belt-and-braces: marker classes on the nav (topnav-bar, topnav-tab/topnav-tab-active, topnav-dropdown, topnav-dropitem/topnav-dropitem-active in src/App.tsx) + scoped .light overrides in src/index.css (same technique as .nav-drawer) forcing a solid white nav row, solid white dropdown panel, and dark readable text — every rule out-specifies the blanket rules. tsc clean, build OK. NOT live until the owner pushes — this zip also carries Batch 185, so one push brings the top nav + the nav fix + the news system live together.

## Batch 186a — News filter bar sticks under the header while scrolling (2026-11-23; code/zip only)
Owner (2026-11-23 18:20, with mobile + laptop screenshots): the news section's category buttons should stick at the top when scrolling. In src/components/NewsSection.tsx the filter bar (category pills + search) is now `sticky top-[63px] lg:top-[112px] z-30` — the offsets clear the sticky header (mobile 64px: py-4 + 32px logo; desktop 113px: 72px row 1 + 41px nav row), tucked 1px under it so no gap shows content passing through. The bar gets a solid theme-aware background via a `.news-filterbar` marker class in src/index.css (#05000a dark, #faf8fd light, #0a0206 arirang), or the articles would scroll visibly underneath it while stuck. z-30 sits below the header (z-40) and above the cards. Folded into the Batch 186 zip (not yet pushed) so one push carries it. tsc clean, build OK.

## Batch 186b — Weverse cards blank white in the light theme (2026-11-23; code/zip only)
Owner (2026-11-23 18:26, screenshot): Weverse post cards show nothing in the white theme — blank white cards, only the name/date visible. Root cause, verified in src/index.css: the blanket rule `.light [class*="bg-black/"] { background-color: #ffffff; }` (line 874) painted the cards' photo overlay div (bg-black/35, absolute inset-0) opaque white, hiding every post photo; the round-2 gradient-flattening rule (`.light [class*="from-black"]:not([class*="absolute"])`, ~line 898) also flattened the bottom fade to white. (Correction to an earlier note: a global `[class*="bg-black/"]` blanket rule DOES exist — line 874.) Fix, in src/components/InteractiveMediaWall.tsx (both the feed-post cards and the legacy member-profile cards): marker classes `weverse-card` (card), `weverse-photo-dim` (overlay), `weverse-card-fade` + `on-media` (bottom gradient). Scoped overrides appended at the END of src/index.css (after the blanket rules): overlay back to rgba(0,0,0,0.35) !important; fade restored as a dark linear-gradient (0,4,0) + !important, winning the tie-break against the blanket's (0,3,0) !important; .on-media (existing rescue) keeps the name/date white over the photo. The multi-photo badge (bg-black/60) is deliberately left as a white pill in light mode — readable as-is. Dark mode untouched. Folded into the Batch 186 zip (not yet pushed). tsc clean, build OK.

## Batch 188 — Full-screen member profiles + Instagram carousel + solo covers (2026-11-23; code/zip only)
Owner (2026-11-23 18:18–18:56, confirmed via the profile mock + "Hae, ei design-e koro"): (a) member profiles full-screen; (b) each member's own Instagram posts embedded as a carousel, newest first, separately per member, side by side ("pasha pashi sob post ashbe"); multi-photo posts also as carousels; (c) real covers on the Solos & Releases cards.
(a) src/components/MemberProfileDetail.tsx: the outer container lost its max-w-5xl cap — profiles now span the full content width. (b) New src/components/InstagramCarousel.tsx, rendered full-width under the profile grid: a horizontal snap strip of REAL Instagram embeds (official embed.js, blockquote + data-instgrm-permalink), side by side, newest first, with prev/next scroll buttons + a scroll progress bar. Multi-photo posts need no extra work — the embed itself carries Instagram's own in-card carousel; reels play in place. Performance: an IntersectionObserver (600px lookahead) renders each embed only as it approaches the viewport, and the 729 post URLs live in their own chunk (src/data/memberInstagramPosts.ts, dynamic import) so the main bundle stays light; the embed script loads at most once. Data: src/data/memberInstagram.ts (handles + loader) + memberInstagramPosts.ts — 729 URLs collected 2026-11-23 via the Instagram connector (RM 31, Jin 163, SUGA 85, j-hope 200, Jimin 34, V 159, Jung Kook 57), incl. grid collabs. @mnijungkook was verified as Jung Kook's real account before collecting. (c) Solo covers: SoloRelease gains coverUrl (src/types.ts); 17 of 18 releases now carry a real cover (Spotify oEmbed thumbnails, except The Astronaut via iTunes artwork — its Spotify URL is a search link, not an album). RM's 2015 mixtape has NO cover: it is SoundCloud-only and the iTunes lookup returned the wrong album (Old Town Road remix) — the letter tile stays there deliberately. The release card renders the cover <img> when coverUrl exists, else the letter tile. tsc clean, build OK.

## Batch 187 — Timeline year photos + year detail view (2026-11-23; code/zip only)
Owner (2026-11-23 18:16, confirmed via mock 19:07): every timeline entry gets its own year photo filling the empty right side, and clicking an entry opens that year's full details separately. Photos: 11 real, year-verified Wikimedia Commons files (research 18:23; downloads were 429-blocked until ~19:04, then all downloaded + visually checked), self-hosted as JPGs under public/images/timeline/ (max 1600px, 2.7 MB total). Lookup is code-side (src/data/timelinePhotos.ts, keyed by year|date) so the photos work even though the live config's timeline array has no photo fields. 8 of 11 carry a credit line in the detail view; 4 carry an honest fallback note (2018 UN: Paris concert photo, no UN-speech photo exists; 2020: 2021 AMAs photo, no 2020 group photo exists; 2023: SUGA solo, no group photo; 2025: JK+Jimin only, no full-group reunion photo). TimelineSection.tsx: list cards are clickable (role=button, keyboard operable), photo on the right on desktop / on top on mobile (lazy-loaded), list widened to max-w-6xl; the detail view replaces the list (search + filters hidden while open) with a big photo, credit + note, full description, and prev/next year buttons walking the full chronological list. tsc clean, build OK.
## Batch 189 — Mobile bottom tab bar (2026-11-23; code/zip only)
Owner picked option A over the refined drawer (mock 19:03, tap 19:06). New src/components/MobileTabBar.tsx: fixed bottom bar, mobile only (lg:hidden), Home / Members / Music / News + More; More opens the existing mobile drawer (which keeps every section + search), and More highlights whenever the active tab is not one of the four. The four tabs honour the admin sidebar settings via navItems. The hamburger button is gone from the header (More replaces it); the bar slides away while the drawer is open. Collisions fixed: the mini player (FAB + bar) rises to bottom-24 on mobile (lg:bottom-6 unchanged), the ARMY Bomb to bottom-24 idle / bottom-40 while a track plays, Ko-fi to bottom-24, and the footer gains pb-28 on mobile so it clears the bar. Light theme: scoped .light overrides at the END of index.css (solid white bar, dark tabs, purple active) — the blanket .light button rule would otherwise paint the tabs lavender. Desktop top nav (Batch 185) untouched. tsc clean, build OK.
## Batch 190 — "More" opens a bottom sheet, not a side drawer (2026-11-23; code/zip only)
Owner (2026-11-23 19:17, on the Batch 189 tab bar): "More-e click korle... dan theke ashbe nich theke, onno bhabe banao" — the options should come from BELOW, made differently. The mobile menu is now a bottom sheet: it slides UP from the bottom (y: '100%' -> 0, same 0.42s ease) instead of sliding in from the right, max-h 85dvh with rounded top corners and a drag handle, over a dimmed backdrop (tap the backdrop to close). Same content as the old drawer — instant search, all 22 sections, socials — only the container changed. The sheet is z-[60] so it covers the mini player / Ko-fi / ARMY Bomb (all z-50); the backdrop is z-40. The tab bar still slides away while the sheet is open (Batch 189 `hidden` prop). Desktop untouched (lg:hidden; the More dropdown still rules there). tsc clean, build OK.
## Batch 191 — Tab switches start at the top (2026-11-23; code/zip only)
Owner (2026-11-23 19:19, mobile): "Home ordhek sesh kore Music-e gele Music-er ordhek page theke ashe, abar upore jawa lage" — the window kept its scroll offset across tabs. Fix (App.tsx): a useEffect on activeTab resets the scroll to 0 on every tab change (first render skipped, so a shared link's native anchor behaviour on load is untouched). goToTab also scrolls to top when the active tab is tapped again (app-style), and the bottom-sheet buttons now route through goToTab so every nav path lands the same way. Deliberate landings preserved: handleQuickAccess still lands at 350 (its smooth scroll now waits 50ms so it runs after the reset), the Time Capsule jump (500ms) still lands on the capsule, and search/news clicks (already scrolling to 0) are unaffected. Opening a member profile also starts at the top; closing one deliberately does NOT scroll, so the visitor keeps their place in the grid. tsc clean, build OK.
## Batch 192 — Career Journey fills the profile's empty left column (2026-11-23; code/zip only)
Owner (2026-11-23 19:21, with a Jimin screenshot): the member profile's left column ends halfway down, leaving a big empty space — "career journey ta khali jaigai dao... ar ektu upore kore dao". The Career Journey block moved from the right column into the left column, directly under Message to ARMY (top of the empty space), restyled as a card matching the other left-column sections (small mono uppercase header, same border/bg). Same timeline content (emerald dots + year pills). On mobile the order is now stats → socials → quotes → journey → bio → solos (single-column stack). tsc clean, build OK.
## Batch 193 — Floating buttons: smaller on mobile, level with each other (2026-11-23; code/zip only)
Owner (2026-11-23 19:22, with a screenshot): "bomb r coffee icon ta onek upore ar elo melo lage" + "ar o choto kore dba mobile verson e". Root cause: the bomb rose to bottom-40 whenever a track was LOADED, even with the player closed (only the small FAB showing) — so it floated high while Ko-fi stayed low. Fix: the mini player's open state is lifted into AudioPlayerContext as isPlayerOpen (same localStorage key bts_player_is_open + default true; the "force open on Music" and "expand when a track starts" effects stay in GlobalMiniPlayer, renamed). The bomb AND Ko-fi now rise to bottom-40 together ONLY while the player bar is actually open (isPlayerOpen && currentTrack — the bar renders nothing without a track), staying level per the Batch 172 "same borabor" rule; otherwise all three (bomb, music FAB, Ko-fi) sit level at bottom-24 above the tab bar. Smaller on mobile: bomb h-12 -> h-10, Ko-fi w/h-12 -> 10 (icon 5 -> 4), music FAB p-4 -> p-3 (52px -> 44px); desktop sizes unchanged. tsc clean, build OK.
## Batch 194 — Liquid glass nav in the light theme, laptop + mobile (2026-11-23; code/zip only)
Owner (2026-11-23 19:26-19:27, three screenshots): "white version e liquid effect koro" (mobile tab bar) + "design thik koro laptop eo" (laptop top nav + More dropdown). Root cause of the broken laptop look: the blanket `.light button` rule (index.css line 306) is (0,5,1) — its four :not()s each add a class — so it beat the Batch 186 (0,3,0) overrides and every tab + dropdown item rendered as its own pale lavender pill ("tiles"); the Batch 186 comment claiming the overrides out-specified the blanket was wrong. Fix: the topnav + mobile-tabbar overrides now mirror the blanket's own :not() chain, reaching (0,7,0) ((0,8,0) on :hover), so they win outright. Both bars are now one continuous liquid-glass sheet — translucent white gradient + blur(20px) saturate(180%) + glossy inset top highlight + soft purple shadow — no per-tab boxes; the active tab is a glossy purple-tinted liquid pill (its underline on laptop / dot on mobile hidden in light mode only; dark/arirang keep both). The More dropdown panel is liquid glass too (blur 24px), items transparent with slate text, active item a liquid pill. Mobile tabs inset 6px/3px so the pills float; the bar grows ~12px (still under the 96px floating-button clearance + 112px footer padding). Laptop tabs get NO vertical margin — the header must stay 112px tall for the Batch 186a filter bar. tsc clean, build OK.
## Batch 195 — Music controls collapse behind a toggle on mobile (2026-11-23; code/zip only)
Owner (2026-11-23 19:33): the Music page's search/era/favorites/submit card eats the screen on mobile — hide it behind a drop/menu icon, tap to drop it down. A mobile-only (lg:hidden) "Search & Filters" toggle button (SlidersHorizontal icon + rotating ChevronDown + a dot when any filter is active) sits above the Central Controls card; the card lives in a grid-rows 0fr/1fr wrapper (300ms ease) that animates the drop. On desktop lg:grid-rows-[1fr] keeps the panel always open and the toggle is hidden. Single panel source (no duplication).
## Batch 196 — Player bar parked off-screen: tighter drag bounds + clamp (2026-11-23; code/zip only)
Owner (2026-11-23 19:33-19:34): "player dekha jaina gan cholle" (mobile + laptop). His 19:39 screenshot PROVED the cause: the bar was parked mostly off the LEFT edge — a saved drag position (localStorage bts_player_pos). The old x-bounds (+/-(width/2 - 48)) let the 420px bar slide most of the way off-screen, and the saved position was applied unclamped. Fix: bounds now keep the whole bar on-screen (x = +/-(width/2 - min(210, width/2 - 16) - 8); on phones the bar is near-full-width so x is ~locked); the saved position is clamped to the new bounds on mount (and written back when clamping changed it) and re-clamped on resize/rotation. Also: the Batch 114 FAB auto-hide now only fires when NO track is loaded — with a track loaded the FAB is the only way back to the player, so it always stays visible.
## Batch 197 — Slim pill, no blue in light mode, readable gradient buttons (2026-11-23; code/zip only)
Owner (2026-11-23 19:36-19:37): the liquid pill is too fat ("height ota r o komao"); "white version e kono blue background thakbe na"; the RECORD SUPPORT button's label is unreadable. (a) Light-mode mobile tab: padding 10px -> 5px, margin 6px -> 4px (pill ~42px tall). (b) RECORD SUPPORT gradient purple->indigo is purple->pink in JSX (indigo reads as blue to the owner); same treatment for the Telegram button (LiveStreamSection, was cyan->blue) and the concert Download button (RecentConcertReplay, was cyan->blue->purple). (c) Light-mode CSS: every gradient button keeps white text/icons/labels ((0,6,1) beats the blanket (0,5,1)); solid blue/sky/cyan/indigo backgrounds become a light purple tint (token-matched, hover: variants skipped); bright blue gradient stops become purple->pink by overriding Tailwind v4's --tw-gradient-* variables (resolved at use time). Dark navy stops (800/900/950, photo-legibility fades) and opacity-modified stops (from-blue-500/10 quote tints) are deliberately left alone. GeneratePicStudio's blue style presets untouched (user-facing color options).
## Batch 198 — Next upcoming event fills the home rail's empty space (2026-11-23; code/zip only)
Owner (2026-11-23 19:39, with a laptop screenshot): the Latest Updates rail has a big empty space below it — fill it with the most recent upcoming event from Events (currently the Dec 3 Bangkok concert); the event stays in Events too, and after it passes the next one shows automatically. A laptop-only (hidden lg:block) "Up Next" card sits at the bottom of the rail (the rail is flex-col justify-between, so it lands at the bottom): fire badge with Today!/Tomorrow/In N days, title, date + venue, details; click goes to Events. Soonest event with countdownTarget/dDayTarget/date >= now, same date logic as EventsSection; renders nothing when no upcoming event exists. Mobile rail unchanged, as instructed ("mobile e ager motoi").
## Batch 199 — Article links render as hyperlinks, not button chips (2026-11-23; code/zip only)
Owner (2026-11-23 19:47): the link in news articles must be a hyperlink, not a button. The markdown-link branch of renderParagraphWithLinks (NewsSection.tsx) styled [label](url) as a button chip (purple-950/70 bg + border + padding + shadow); it now renders as a plain inline hyperlink (semibold purple-400, underline, external-link icon), matching the raw-URL branch. Applies to every article with markdown links, incl. the new Bangkok article's ticket links.
## Batch 200 — Instagram carousel moved up, after Fun Trivia Facts (2026-11-23; code/zip only)
Owner (2026-11-23 19:52): the member Instagram posts should come earlier — right after Fun Trivia Facts. The <InstagramCarousel> moved from the bottom of the profile (after the grid) into the right column, directly after the Fun Trivia Facts block and before the Weverse strip. The column's space-y-8 gives it the same 32px gaps as the other sections; the strip itself is unchanged (same embeds, newest first).
## Batch 201 — Weverse strip moved after Career Journey (2026-11-23; code/zip only)
Owner (2026-11-23 19:56): the Latest Weverse Posts strip goes right after Career Journey. The whole strip block moved from the right column (where it sat after the Instagram carousel) into the left column, directly under the Career Journey card; the left column's space-y-6 gives it the same gaps as the other sections. Post cards are w-full so they adapt to the narrower column; multi-photo strips still scroll sideways. (Note: the first scripted move truncated the block — a substring match caught the nested photo-IIFE close — and was repaired by rejoining the two pieces; tsc clean after the repair.)
## Batch 202 — Latest Updates rail: 5 on laptop, 3 on mobile (2026-11-23; code/zip only)
Owner (2026-11-23 20:03, with a screenshot): the rail still had an empty gap under its 2 items — add 2 more latest. The rail now holds 5 on laptop and 3 on mobile: the owner's Admin picks first (in pick order, hero excluded), then the newest articles after the featured fill the rest, capped at 5. Items 4-5 are hidden below lg (hidden lg:flex); the 3rd item drops its bottom border on mobile (max-lg:border-b-0) since it is the last visible one there. The Admin pick cap stays 3 — picks are just the first 3 of the 5.
## Batch 203 — Mobile scroll-hide: header + tab bar go together (2026-11-23; code/zip only)
Owner (2026-11-23 21:45, with a video of the X app as reference): on mobile, scrolling down hides the bottom nav AND everything on top, and scrolling back up brings both back automatically, together. A scroll listener in App.tsx tracks direction (8px delta against flicker): scrolling down past 100px sets navHidden, scrolling up or returning to the top (<=10px) clears it. The header gains `max-lg:-translate-y-full` when hidden (its existing transition-all duration-300 animates it; desktop never hides), and MobileTabBar's existing `hidden` prop now gets `mobileMenuOpen || navHidden` — no component change needed, both bars share the same 300ms timing so they move together. The News filter bar (Batch 186a) also follows: its sticky top becomes 0 while the header is away (so no 63px gap floats at the top of the News tab) and returns to 63px when the header comes back, with a transition-[top]. Laptop keeps top-[112px] always. Floating buttons (player, bomb, Ko-fi) stay at bottom-24 — untouched.
## Batch 204 — ARMY World Map smaller on laptop (2026-11-23; code/zip only)
Owner (2026-11-23 23:18, with a screenshot): the map looks too big. The canvas stretched the full content width (~1500px on a laptop), so at the grid's 124x52 ratio it rendered ~640px tall and dominated the Home page. The canvas wrapper is now capped at max-w-4xl and centered (~896px wide, ~375px tall); the draw code reads the parent width and the ResizeObserver redraws it, so no drawing code changed. Mobile is unaffected (already narrower than the cap). The heading, join row and country chips still span the full card.
## Batch 205 — Mobile "More" menu: center fade + zoom popup (2026-11-23; code/zip only)
Owner (2026-11-23 23:22, main chat): the mobile More menu's bottom-sheet motion (Batch 190) should be replaced with something different. Four motion demos were built in the redesign-demos side chat (artifact more-menu-motion-demos) and the owner picked #2, Center Fade + Zoom. The mobile menu in App.tsx is now a centered popup instead of a bottom sheet: fixed at left-1/2 top-1/2 with framer-motion x/y -50% centering, animating opacity 0→1 and scale 0.85→1 on open (0.32s, ease [0.34, 1.3, 0.64, 1] for a gentle pop) and reversing on close; the dimmed backdrop fade is unchanged. Sizing: w-[calc(100%-2rem)] max-w-sm, max-h-[85dvh], fully rounded (rounded-3xl) with a full border; the bottom-sheet drag handle is removed and the header padding is now py-5. Content is untouched — search, all 22 nav items, socials — and it still closes via backdrop, X, or tapping an item. Desktop (top nav + More dropdown) and the Batch 203 scroll-hide behavior are unaffected.
## Batch 206 — Visitor sign-up / log-in with Firebase Auth email + password (2026-11-28; code/zip only)
Owner (2026-11-28 19:07): "website e oi je user er okhne sign up log in form kora jabae, secure vabe?" — chose Email + password, then Firebase Auth over the code-only bcrypt option. NEW src/utils/userAuth.ts: signUpWithEmail / signInWithEmail / completeProfile / signOutUser / sendResetEmail / resendVerificationEmail / listenAuthState + friendly authErrorMessage. The password never touches our code or Firestore — Firebase Auth verifies it on Google's servers; the email lives only in Auth (never in Firestore, because the users collection is publicly listable). The Auth↔profile link is the users doc's existing `profileId` claim, now set to the Auth UID, so the Batch 102 unique-username registry protects account names the same way. NEW src/components/AuthModal.tsx (same shell as ProfilePanel): login / signup (username + email + password + country via CountrySelect) / forgot password (Firebase sends the reset link) / verify (check-your-email + resend) / complete (signed in but no username claim yet). App.tsx: header "Log in" pill (logged out) / username chip (logged in, opens ProfilePanel) / amber "Complete profile" pill (signed in, no claim yet); onAuthStateChanged listener syncs the linked profile into this browser. ProfilePanel Log Out now signs out of Firebase Auth too (no local restore stash for accounts — the account IS the restore). firebaseController /api/users/register now also stores an optional `country` (5 keys max, inside the users-doc rule's 6-key cap). REQUIRES the Firebase console step (in progress, browser task): Authentication → enable the Email/Password provider for project gen-lang-client-0746625291 ("Bangtan Gallery OFC") — the console account is the owner's personal Gmail shaifsiam@gmail.com, NOT tgarirangarmy7@gmail.com (admin/contact email). Until that switch is on, sign-up/log-in will fail with auth/operation-not-allowed. tsc clean, build OK.

## Batch 207 — Login required to publish + play games; one login covers everything (2026-11-28)
Owner: "publish korte log in chaibe" + "game khelte log in chaibe — ekbar sign up/log in korle r kothao egla thakbena, ekbrei sob countable".
- Shared: src/utils/userAuth.ts — AUTH_OPEN_EVENT ('bg-open-auth') + openAuthModal() (App opens the AuthModal in login mode; no prop drilling), isLoggedIn() (Firebase Auth session = source of truth; the session persists in the browser, so one login covers every tab/form/game and is never asked twice), ensureQuizIdentity() (syncs the quiz player card from the account profile). applyLinkedProfile() now also writes the quiz card from the account values.
- App.tsx: listens for AUTH_OPEN_EVENT -> setAuthMode('login') + setAuthOpen(true).
- Gates (button + submit-handler defence in depth): MusicSection Submit Track (modal open + handleMusicSubmit), YouTubeClone Submit Video (button + handleFormSubmit), SupportersWall handleJoin, TimeCapsule seal(), NewsSection handlePostComment (comments now post under the ACCOUNT name via profileHandle/profileName — NOT the old guest/registry currentUser; the dead inline username-register form was replaced with a Log in button + "Commenting as" account line, re-rendered on PROFILE_EVENT).
- Games: GamesHub mount effect + enter() — logged in: quiz card syncs from the account, straight into games (the old username GatePopup is superseded and unreachable, kept for reference); logged out: the login modal opens instead of the popup, and the tapped game auto-opens once the login lands (pendingRef + profile-event bump). No game, form or tab asks again after one login.
- NOT gated (owner's earlier call): Feedback + Contact (admin-only, not published), voting (not publishing). Quiz leaderboard scores now record under the account name.
- Verified: tsc clean; build OK (bundle main-DfxahJuM.js); markers grepped in dist chunks (bg-open-auth, submit/track/wall/capsule/comment strings).

## Batch 208 — Single icon account control + one-tap complete logout (2026-11-28)
Owner: header-e 2 ta button (Log in pill + profile icon) — shudhu icon-ta thakbe; log out korle ekbre log out hobe.
- Header: the Batch 206 Log in pill / username chip / Complete profile pill are REMOVED. The Batch 94 profile icon is now the single account control: logged out -> opens the AuthModal (login mode); logged in + linked -> ProfilePanel; logged in + no username claim -> AuthModal complete step. Title follows the state ('Log in / Sign up' / 'My Profile — name' / 'Finish setting up your account'). The icon itself still shows photo/emoji when logged in, plain person icon when logged out.
- Logout (one tap, complete): signOutUser() now also clears the Batch 126 restore stash (forgetLastProfile) and the BackendContext identity (syncActiveUser(null) removes bts_active_user + dispatches ACTIVE_USER_EVENT 'bg-active-user'); BackendContext listens and resets currentUser to the guest default immediately — no reload needed, no stale name left anywhere. applyLinkedProfile() now also syncs bts_active_user to the account identity on login, so nothing shows the old guest name after login.
- Anonymous (no-account) logout is unchanged: it still keeps the Batch 126 restore stash by design (the account itself is the restore for account users).
- Verified: tsc clean; build OK (bundle main-Ci6I5HmD.js); markers grepped in dist ('Finish setting up your account', 'bg-active-user', 'Log in / Sign up').

## Batch 209 — AuthModal footer note removed (2026-11-28)
Owner (2026-11-28 20:09): the footer line in the log-in / sign-up form — "Your password is checked by Firebase (Google) — it is never stored on this site. Only your username and country are saved here." — should be removed from the form. The whole `<p>` block is deleted from src/components/AuthModal.tsx; the form itself is unchanged (login / signup / forgot / verify / complete modes all work the same; passwords are still checked by Firebase only, nothing stored on the site — only the visible note is gone). Verified: tsc clean; build OK (bundle main-KpB1UeHa.js); the string is gone from the built chunks.

## Batch 210 — Link-share cover changed to the 2026 FESTA family photo (2026-11-29)
Owner (2026-11-29 00:14, with the photo): when a link is shared, the preview image should be this 2026 FESTA BTS family photo instead of the old press-conference photo. public/images/og-cover-2.jpg is REPLACED in place (same filename, so every reference keeps working: index.html og:image / twitter:image / image_src / JSON-LD, seoHtmlInjector.ts DEFAULT_OG_IMAGE, plus the LyricsViewer / YouTubeClone / App.tsx / AdminPanel fallbacks that also use it). The new cover is the owner's photo cropped to 1200x630 (crop window y=25..411 keeps all 7 faces, cuts the bench bottom and the FESTA watermark) and lightly sharpened after the upscale. The old press-conference cover is backed up at ~/workspace/og-cover-2-old-press-conference.jpg (NOT in the site). Verified: build OK (bundle main-KpB1UeHa.js, unchanged — no code changed); dist cover is 1200x630 and visually checked — all 7 faces intact. Note for the owner: Facebook/Telegram cache share previews, so already-shared links may keep showing the old photo until their cache refreshes; new shares after the push will pick the new one up.

## Batch 211 — Music is now a Spotify album browser by year, 2013–2026 (2026-11-30; code/zip only)
Owner (2026-11-30): Music should embed Spotify for ALL BTS songs 2013–2026 with year navigation (2013, 2014 … 2026), each year showing that year's songs/albums, future songs/albums addable later — goal is AdSense approval, so no self-hosted copyrighted audio and no lyrics on the site anymore.
- RESEARCH (2026-11-30, before coding): all 21 discography Spotify album IDs verified with the Spotify oEmbed endpoint (200 + matching title for every one — none wrong, none missing). Tracklists extracted from each album's own Spotify embed page HTML (trackList JSON): 258 tracks total. Spot-checks match known listings exactly (ARIRANG = the 14 known tracks incl. SWIM; MOTS:7 = 20 incl. ON (Feat. Sia); Proof = 35). Raw verification files saved at ~/workspace/goals/bangtan-gallery-live-site-fixes-and-deployment/hidden_files/spotify_oembed.json + spotify_tracklists.json.
- NEW src/data/albumTracklists.ts: ALBUM_TRACKLISTS keyed by discography entry id (21 albums, 258 track titles — titles only, no lyrics).
- MusicSection.tsx rewritten as a year browser: year nav chips 2013–2026 + 'All Years' (years with no release are greyed out; default = newest year with a release, 2026); each album card shows cover, title, type, release date, title track, track count and a numbered tracklist (first 8 + "Show all N tracks"), a favorites heart, and a "Play on Spotify" button that lazy-loads the Spotify album embed iframe (only rendered when the album is expanded, so the page stays light) + an "Open on Spotify" link. Search now searches album titles, title tracks and track names; the era dropdown is gone (the year nav replaces it); the Batch 195 mobile collapse, Favorites filter and Submit Track button are kept. The old self-hosted track list is gone — the 15 ARIRANG tracks are covered by the ARIRANG album embed. Streaming Goals "play" now jumps to the album holding that song and opens its Spotify embed (no audio queue). A "Community Picks" section below the albums shows admin-approved visitor submissions that play on Spotify or YouTube (legacy self-hosted-audio-only submissions are never listed).
- REMOVED for AdSense: Music no longer feeds the GlobalMiniPlayer at all (setWholeQueue / activateTrack / buildQueueItems / Play All / Shuffle deleted from MusicSection; the player component itself is untouched for its other uses — ArmyBomb/ConcertMode); the lyrics button + openLyrics call are gone — no lyrics text renders on the Music page anymore. Submit Track: the 'Custom Audio File' tab (file upload + audio URL) is removed — only YouTube Music and Spotify Embed remain; a YouTube link pasted into the Spotify tab now resolves into the YouTube tab (was: 'custom').
- FUTURE-PROOFING: the Music year view reads the SAME discography data as the Discography tab (published config `discography`, seed fallback src/data/discography.ts) — a future album/year the owner adds in the Admin Panel Discography CMS appears here automatically after publish. types.ts DiscographyEntry gains `tracks?: string[]`; the Admin Discography CMS gains a "Tracks — one per line" textarea per release (seeded releases fall back to ALBUM_TRACKLISTS when empty) and the Add Release template now includes `tracks: []`. spotifyUrl + releaseDate fields already existed in the CMS — verified, nothing else was missing.
- NOT changed: no live Firestore writes in this batch (code only); the live config's `digitalTracks` (incl. lyrics) and the `public/audio/arirang/*.m4a` files (48 MB) are still in place — the Music Quiz on the Play Game page still plays those clips, which is why the files were NOT deleted. Caveats for the owner: (1) lyrics data still sits in the live config and would need a config strip if AdSense still flags it; (2) Spotify embeds play 30-second previews for visitors not logged in to Spotify (full songs need a Spotify login) — the page says so in a tip line; (3) AdSense approval is not guaranteed by this change alone, but the two main policy blocks (hosted copyrighted audio + lyrics on the Music page) are removed.
- Verified: tsc clean (exit 0, unpiped); npm run build OK (exit 0); dist greps prove the new code shipped — dist/assets/MusicSection-DteN33PB.js contains 'music-year-nav', 'Play on Spotify', 'open.spotify.com/embed/', 'music-album-', 'Intro: 2 Cool 4 Skool', and 0 occurrences of 'setWholeQueue' and 0 of 'Custom Audio File'; the Admin "Tracks — one per line" textarea shipped in dist/assets/admin-CKnHRCE5.js. Header/nav, Adsterra/ads code, ads.txt and the adsbygoogle snippet untouched; UI text English only; no blue backgrounds added in light mode.

## Batch 212 — Remove ALL self-hosted audio + lyrics for AdSense (2026-11-30; code/zip only + live config strip)
Owner (2026-11-30, confirmed in chat): full removal so AdSense has no copyrighted content left; everything plays from Spotify embeds now. Reversibility required — see RESTORE below.
- THE LEAK Batch 211 missed: AudioPlayerContext built its default queue on mount by fetching /api/config/published and queuing data.digitalTracks (15 ARIRANG tracks with audioUrl) + data.albums, and App.tsx goToTab('Music') called startPlayingFirstTime() — so the floating mini player kept playing the uploaded songs even after Music went Spotify-only. CLOSED: the fetch-based queue load is gone (queue stays empty; ALL_TRACKS fallback removed too), startPlayingFirstTime is a no-op, the goToTab auto-start call is removed, and the <GlobalMiniPlayer /> + <LyricsViewer /> mounts are removed from App.tsx (both component files stay in the repo, unmounted). The fan-chant Cloudinary clip (owner's own clip) is untouched; ConcertMode/ArmyBombPlayer still consume the context but can never get a track now.
- MUSIC QUIZ rebuilt (no audio, no lyrics): the old kinds (audio clip guess, lyric / next-line / match-line) are gone with all clip machinery (pre-buffering, watch timers, stopClip). New kinds, all from the discography data (DISCOGRAPHY_ENTRIES + ALBUM_TRACKLISTS, verified Spotify tracklists): 'album' (which album is this song from?), 'year' (which year was this album released?), 'titleTrack' (which is the title track?), 'cover' (which album is this cover? — cover image shown). 10 rounds x 15s, same scoring/timer/leaderboard/profile flow. GamesHub + App no longer pass audioEnabled/lyricsEnabled; GuessSong + EmojiQuiz are untouched (they only use track titles). Admin Panel quiz section: the Audio + Lyrics question switches are removed (only master Quiz ON/OFF stays); the flags stay in config, unused.
- ADMIN: DigitalTracks editor lost its 3 lyrics textareas + the AdminAudioUploadManager (audio upload); Music-tab album editor lost its per-track Direct Audio input + Upload Sound button; the "Add New Track" templates no longer carry an empty audioUrl default; the DigitalTracks list row no longer shows the "Direct Audio Uploaded" badge. The admin-only submissions preview (playTrack on a visitor submission) and the liveStream audioUrl field are untouched — neither reaches the public site.
- ARMY BOMB is a silent light now: /audio/army-bomb-body-to-body.mp3 (54s "Body to Body" edit, looped on tap) was self-hosted copyrighted audio — removed, and the bomb toggles only the lit photo + glow/rings. Orphan files dynamite_preview.wav (4s, unused) + sample_bts_chime.wav (3s, unused) also removed.
- DELETED from the repo: public/audio/arirang/ (14 .m4a + come-over.mp3, 46 MB) + the 3 files above. public/audio/README.md now warns not to add audio back. No code references to the deleted files remain.
- LIVE CONFIG STRIP (shim, verified by fresh re-reads): lyrics/lyricsKo/lyricsEn + audioUrl removed from all 15 digitalTracks entries in config/published + config/draft (MAIN) and config/published (DB2). Guard: abort unless news = 18 and first news id = news-1795673505579 on every target doc. All other lists verified intact before/after (news 18, weverseFeed 8, tourSetlists 65, gallery 12, awards 77, discography 21, dictionaryEntries 50, faqs 19, downloads 30). The config `albums` list (4 albums, 15 tracks) needed no strip — all its audioUrl fields were already empty and it has no lyrics.
- BACKUP (reversibility): audio files (18) at ~/workspace/goals/bangtan-gallery-live-site-fixes-and-deployment/hidden_files/audio-backup-2026-11-30/ ; full digitalTracks objects (incl. lyrics + audioUrl) at .../hidden_files/digitaltracks-backup-2026-11-30.json (15 tracks, verified non-empty before any deletion).
- RESTORE (to bring it all back): (1) copy the audio files back into public/audio/arirang/ (+ the 3 extra files into public/audio/); (2) restore digitalTracks from the backup JSON via a shim (setDoc merge on config/published + config/draft, main + DB2 published); (3) git-revert the Batch 212 code change — the Batch 211 zip (~/workspace/your_files/Bangtan-Gallery.zip before this push, or the git history) still contains the old code + audio files. Then push as usual.
- NOT changed: header/nav, Adsterra/ads code, ads.txt, adsbygoogle snippet, Video section (14 YouTube embeds stay), fan chant clip, GuessSong/EmojiQuiz/BtsTrivia/MemoryMatch/BombTap, downloads (30, no lyrics sheets). UI text English only; no blue backgrounds added in light mode.
- Caveats: (1) the Come Over guard cron (2026-11-10 runonce) already fired long ago and is NOT in the active cron list — nothing to remove; its job is done. (2) Between the live strip and the Batch 212 push going live, the old live quiz cannot start (no audio/lyric pools) and the old live mini player may show a dead track — push promptly. (3) AdSense approval is not guaranteed by this change alone, but no copyrighted audio or lyrics remain served by the site.
- Verified: tsc clean (exit 0, unpiped); npm run build OK (exit 0); dist greps prove the new code shipped — MusicQuiz chunk contains the new kinds and 0 occurrences of 'stopClip'/'playClip'/'CLIP_SECONDS'; the mini-player mount is gone from the built app chunk; audio files confirmed absent from the working copy and present in the backup dir. Live strip verified by fresh getDocFromServer re-reads + independent REST reads: per doc 15 audioUrl + 34 lyrics fields removed (main published, main draft, DB2 published); after: digitalTracks 15, audioUrl 0, lyrics 0, news 18 first news-1795673505579, all other list counts identical to before.

## Batch 213 — Free AI image generation in Generate Pic Studio (Pollinations) (2026-11-30; code/zip only)
Owner (2026-11-30): in the Generate Pic Studio section, a visitor types a prompt and an image is created and shown on the site. No Muse API exists for the site to call, and a paid image API + backend would break the free-only rule — so this uses Pollinations, the free public text-to-image service: https://image.pollinations.ai/prompt/<url-encoded-prompt>?width=<w>&height=<h>&model=flux&nologo=true&seed=<random>. No API key, no backend, no payment, nothing sent to any other service; the site stays fully client-side.
- NEW "AI Image" tab (6th tab, alongside Profile Maker / Template Maker / Inspiration / Comeback Poster / Birthday Cake) in src/components/GeneratePicStudio.tsx: prompt text box, 5 style preset chips (Purple Galaxy, Dreamy Pastel, Concert Lights, Floral, Minimal Poster — each appends a style suffix to the prompt), size selector tied to the design-type ratios (Square 1:1 1024x1024, Story 9:16 768x1344, Wide 16:9 1280x720, Poster 3:4 768x1024), Generate button with a loading state (preloads via new Image() so failures show a plain retry message), the result with a clear "AI-generated" badge, Download button (fetch to blob, with a new-tab fallback if the fetch fails), and Regenerate (new random seed each time).
- "Use in editor": fetches the generated image to a blob and sets it as the editor's uploadedImage (object URL, so the canvas stays untainted for download), switches to the editor tab, and sets designType to BTS Poster when coming from the avatar maker — the visitor can then add text/filters/frames and download it. If the fetch fails (CORS/network), the button reports it and the visitor can download + upload instead.
- MEMBER-FACE GUARD (owner's standing rule — no AI-generated/fake photos of real members): the AI tab is for backgrounds, posters, patterns and designs ONLY, never member portraits. A visible note in the tab says so, and a prompt check blocks generation when a member name (RM, Jin, SUGA, j-hope, Jimin, V, Jung Kook, BTS — word-boundary matched, so "army" does not trip it) appears TOGETHER with a face/portrait word (face, portrait, photo of, picture of, person, man, boy, selfie, headshot, photorealistic, realistic photo, looking at camera). A plain "BTS" in a background/poster prompt is fine. Guard unit-tested with 11 cases (node): portraits blocked, backgrounds/posters allowed.
- NOT changed: the existing 5 tabs work exactly as before; header/nav, Adsterra/ads code, ads.txt, adsbygoogle snippet, Music/Video/quiz code, and everything from Batch 211/212 untouched (Batch 212's audio/lyrics removal is intact — public/audio/ still holds only README.md, MusicSection still feeds no queue). UI text English only; studio's dark + purple/pink look kept; no blue backgrounds added in light mode. Caveat: Pollinations is a free third-party service — speed/availability are not guaranteed; if it is ever down, the tab shows the retry message and nothing else on the site is affected.
- Verified: tsc clean (exit 0, unpiped); npm run build OK (exit 0); dist greps prove the new code shipped — dist/assets/GeneratePicStudio-*.js contains image.pollinations.ai, ai-image-tab and "AI Image"; the setWholeQueue string in dist is only the unmounted AudioPlayerContext's own method table (MusicSection/App call it nowhere).

## Batch 214 — Remove Pollinations AI Image tab from Generate Pic Studio (2026-11-30; code/zip only)
Owner (2026-11-30): Pollinations quality is not good — remove the AI Image tab / Pollinations system entirely.
- REMOVED from src/components/GeneratePicStudio.tsx (all Batch 213 code, 212 lines): the 6th "AI Image" tab button + tab JSX block, the 7 AI useState hooks, the AI_STYLE_PRESETS / AI_SIZES tables, aiPromptBlocked member-face guard, buildAiImageUrl (image.pollinations.ai), handleAiGenerate, downloadAiImage, useAiImageInEditor, and the 'ai' entry in the tab-type union. No other image-generation service was added — the studio has no AI tab now.
- Studio is back to its original 5 tabs (avatar / editor / inspiration / poster / cake) working exactly as before Batch 213.
- NOT changed: header/nav, Adsterra/ads code, ads.txt, adsbygoogle snippet, Music/Video/quiz code, and everything from Batch 211/212 (Batch 212's audio/lyrics removal intact — public/audio/ holds only README.md, 0 audio/arirang entries in the zip).
- Verified: tsc clean (exit 0, unpiped); npm run build OK (exit 0); dist greps — 0 occurrences of "pollinations" anywhere in dist, GeneratePicStudio chunk has "BTS Template Maker" + "Birthday Cake" and 0 "AI Image"; MusicSection chunk 0 setWholeQueue (the one setWholeQueue string left in dist is only the unmounted AudioPlayerContext's own method table in apiPatch chunk — MusicSection/App call it nowhere).

## Batch 216 — Strong SEO: pre-rendered <h1> on every route, MusicEvent + FAQ JSON-LD (2026-12-01)
Owner (2026-12-01): strong SEO so the site shows up when people search for BTS concerts.
- CORRECTION to the task's audit premise: /gallery, /events, /music, /videos, /timeline, /discography, /awards were ALREADY pre-rendered since Batch 151 (scripts/generate-spa-routes.ts step 2) with per-route title/meta/OG/canonical + BreadcrumbList + WebPage JSON-LD. The real gap was the served HTML having NO <h1> at all (SPA renders headings client-side; Bing had flagged missing H1 on /gallery) and no Event/FAQ structured data.
- Pre-rendered <h1> (new): every pre-rendered page now carries exactly one <h1> in its served HTML, with the exact text the app already renders on that route (src/utils/seo.ts ROUTE_H1 + routeH1ForPath; injected by src/utils/seoHtmlInjector.ts injectPrerenderH1 into #root, styled with the header logo's own classes). Homepage dist/index.html rewritten with the BANGTAN GALLERY <h1>. Route h1s: home/gallery/events/videos/timeline/discography/awards/members = "BANGTAN GALLERY" (header logo); music = "🎵 BTS Music — Every Album, 2013–2026"; news = "BANGTAN GALLERY NEWS PORTAL"; article pages = the article title; game = "🗳️ BTS Voting Center"; festa-2027 = "💜 THANK YOU ARMY!"; generatepic = "Generate Pic Studio: Photo & Design Maker". React replaces #root with the identical app content on mount — no visible change, no new headings, no hidden text.
- MusicEvent JSON-LD (new, on /events only): 23 MusicEvent blocks, one per show night, from TOUR_CONCERTS in seo.ts — dates/venues EXACTLY as in the live site config (Kaohsiung Nov 19/21/22, Bangkok Dec 3/5/6 Rajamangala, KL Dec 12/13 Bukit Jalil, Singapore Dec 17/19/20/22 National Stadium, Jakarta Dec 26/27 GBK, Melbourne Feb 12/13 2027 Marvel Stadium, Sydney Feb 20/21 2027 Accor Stadium, Hong Kong Mar 4/6/7 2027 Kai Tak Sports Park, Manila Mar 13/14 2027 Philippine Arena). No ticket links, no prices, no invented data.
- FAQPage JSON-LD (new, on /faq only): built from the live FAQs fetched at build (19 entries, same data the FAQ page renders; code FAQS as fallback) via buildFaqJsonLd in seo.ts.
- SITEMAP_LASTMOD: '2026-11-18' → '2026-12-01'. Sitemap: 63 URLs, all lastmod 2026-12-01, all 18 live news articles present.
- NOT changed: header/nav, Adsterra/ads code, ads.txt, adsbygoogle snippet, Monetag meta tag, Pinterest verification meta tag, Music/Video/quiz code, anything from Batches 211/212/214; no visible design/layout change; no keyword stuffing, no hidden text, no fake content.
- Verified: tsc clean (exit 0, unpiped); npm run build OK (exit 0); dist checks — homepage + all 7 scope routes + news + members + article pages each have exactly 1 <h1> with the right text; /events has 23 valid MusicEvent JSON-LD blocks (all 23 dates, 9 venues, 9 cities, no offers/ticket links); /faq has 1 FAQPage block with 19 Questions, all with answers; sitemap 63 URLs / 18 articles / lastmod 2026-12-01; dist/index.html still has adsbygoogle + Monetag + Pinterest tags.
- Honest note: ranking takes weeks and page 1 for generic "BTS concert" is NOT guaranteed (Ticketmaster/Weverse/official sources dominate it). The realistic target is long-tail ARIRANG concert queries ("BTS ARIRANG Bangkok concert", "BTS concert schedule 2026", tour-date searches), which the Event JSON-LD + per-route H1s now support.

## Batch 217 — Smaller inline article photos (2026-12-01; code/zip only)
Owner (2026-12-01): the 3 extra photos in the Jin birthday article look too big — make them smaller.
- Changed ONE place: src/components/NewsSection.tsx renderContentWithAds — the ![img](url) inline-image paragraph figure went from className "my-2" to "my-2 max-w-2xl mx-auto". The <img> keeps its existing classes (w-full rounded-2xl border border-white/10 object-cover, lazy + async decoding). Inline article photos are now capped at 672px wide and centered instead of full-width. Comment updated to match.
- Scope is ONLY the article-body inline-image rendering. NOT changed: article covers, the Gallery, any other image rendering, ads code, ads.txt, adsbygoogle, Monetag tag, Pinterest tag, the Batch 216 SEO files (src/utils/seo.ts, src/utils/seoHtmlInjector.ts, scripts/generate-spa-routes.ts), Music/Video/quiz code, anything from Batches 211/212/214/216.
- Coordination: a slug-change job (separate agent) was running in the same working copy when this batch started — waited until its shim (shim-slug-reverify.ts) was gone and no tsx/vite process was running before editing/building/zipping. Its files were not touched.
- Verified: tsc clean (exit 0, unpiped); npm run build OK (exit 0); dist proof — dist/assets/NewsSection-*.js contains e.jsx("figure",{className:"my-2 max-w-2xl mx-auto"... for the ![img] branch. Live DB read-only check (no writes): config/published news 19, first article news-1796128708907 with slug happy-birthday-jin-turns-34, all 3 Jin inline photo URLs present in its content (3 ![img] paragraphs), 2nd article still news-1795673505579 'Love Is Blind'. Bonus from this build's prerender step: the Jin article now has its own prerendered page dist/news/happy-birthday-jin-turns-34/index.html (title + v3 cover OG image + canonical to the short slug), and the sitemap grew to 64 URLs (63 + Jin article), lastmod 2026-12-01.
- This zip also carries the UNPUSHED Batch 216 (owner has not pushed it yet) — one push brings both 216 + 217 live.

## Batch 218 — White article body text + **bold** heading parsing (2026-12-01; code/zip only)
Owner (2026-12-01, from live screenshots of the Jin birthday article): the article content text is hard to read — make it fully white. Screenshots also showed a second bug: section headings written as `**The eldest, the steady voice**` displayed literally WITH the asterisks visible, because the renderer did not parse inline markdown bold.
- Changed ONE file: src/components/NewsSection.tsx, article-body renderer only (renderContentWithAds + renderParagraphWithLinks).
  - Body text: the article paragraph class went from `text-slate-300` to `text-white` (dark mode: fully white on the black body, for ALL news articles through the shared renderer). Light mode: the existing blanket rules flip `.text-white` to dark — `.light .text-white, .light h1..h6 { color: #11052c !important; }` (index.css ~line 176) and `.light [class~="text-white"] { color: #211335; }` (~line 842) — so light-mode article text stays dark and readable. Title styling untouched (already white).
  - Bold parsing (new `renderBoldSegments` helper): splits plain text on `**...**` spans and renders them as `<strong class="font-bold">`; unmatched `**` stays literal. Inline `**bold**` inside a normal paragraph renders bold. A paragraph that is exactly `**text**` (a section heading — the Jin article has 5) now renders as a proper subheading `<h3 class="text-white font-bold text-base md:text-lg font-sans pt-2">` with NO asterisks visible.
  - Ad slots preserved: the in-content AdsterraAd slots (type 8 after 2nd paragraph, type 5 after 5th) now render after headings and paragraphs alike (moved into a shared `adSlots` fragment).
- NOT changed: the `![img]` inline-image branch (Batch 217's `max-w-2xl mx-auto` intact), article covers, Gallery, any other image rendering, ads code, ads.txt, adsbygoogle, Monetag tag, Pinterest tag, the Batch 216 SEO files (src/utils/seo.ts, src/utils/seoHtmlInjector.ts, scripts/generate-spa-routes.ts), Music/Video/quiz code, anything from Batches 211/212/214/216/217. No database writes — the article content in the DB keeps its `**` markers; the new renderer parses them.
- Verified: tsc clean (exit 0, unpiped); npm run build OK (exit 0); dist proof — dist/assets/NewsSection-*.js contains `leading-relaxed text-white text-sm md:text-base font-sans` (0 occurrences of the old `leading-relaxed text-slate-300`), the bold-parsing regex `/\*\*([^*]+)\*\*/g` and heading match `/^\*\*([^*]+)\*\*$/`, the heading class `text-white font-bold text-base md:text-lg font-sans pt-2`, Batch 217's `max-w-2xl mx-auto` (still present), and the ad-slot divs (`my-4 flex justify-center` x2, type 8 + type 5).

## Batch 219 — News comments open: no login/signup needed (2026-12-01; code/zip only)
Owner (2026-12-01): "news e comment korar jnno log in ba sign up lagbena" — commenting on a news article must NOT require log in or sign up. This overrides the Batch 207 news-comments gate ONLY; Music Submit Track, YouTube Submit Video, Supporters Wall join, Time Capsule seal, and games STILL require login.
- Investigation first: the gate was frontend-only. The backend POST handler (`/api/news/comments`, firebaseController.ts ~2063) never checked login — it accepts username/displayName from the body and defaults to 'guest' / 'Guest ARMY 💜'. Firestore rules for `news_comments` already allow create to anyone (`allow create, update: if isValidId(id)`, no auth check; get/list open). NO backend change and NO rules change were needed.
- Changed ONE file: src/components/NewsSection.tsx, `NewsCommentsSection` only.
  - `handlePostComment`: the `isLoggedIn()` → `openAuthModal()` gate is gone. Identity resolution now: use the local profile name/handle when one exists (logged-in account profile syncs to the local profile, so logged-in visitors comment under their account name exactly as before — "one name everywhere"); a first-time guest types a display name in an INLINE field and `ensureProfile(name)` (src/utils/profile.ts — the pre-Batch-207 guest-profile behaviour) saves it as their local profile for future comments. No username is ever invented; an empty name blocks posting with an inline hint ("Please enter your name to post the comment."). No AuthModal, no login/signup screen, no username+country popup.
  - Form: the "Log in to join the comment thread" prompt + "Log in / Sign up" button are gone. Guests see an inline "Your name (shown with your comment)" text field + "No login needed — just your name, and your comment will show under it." Once a profile exists the form shows the same "Commenting as: <name> (@<handle>)" block as before. The comment list, input, and send button are unchanged.
  - `isLoggedIn` / `openAuthModal` import removed from NewsSection.tsx (no other use in the file).
- NOT changed: firestore.rules (untouched), firebaseController.ts (untouched), src/utils/profile.ts and src/utils/userAuth.ts (untouched), GamesHub / MusicSection / SupportersWall / TimeCapsule / YouTubeClone (untouched — their Batch 207 login gates are exactly as before), ads code, ads.txt, adsbygoogle, Monetag tag, Pinterest tag, the Batch 216 SEO files, Music/Video/quiz code, anything from Batches 211/212/214/216/217/218 (Batch 218's white text + bold headings and Batch 217's max-w-2xl inline images intact). No database writes.
- Verified: tsc clean (exit 0, unpiped); npm run build OK (exit 0); dist proof — dist/assets/NewsSection-*.js has 0 `openAuthModal`, 0 `isLoggedIn`, and contains the new "No login needed" text + "Your name (shown with your comment)" placeholder, plus Batch 218's `leading-relaxed text-white` and Batch 217's `max-w-2xl mx-auto` still present. Other gates intact in dist — MusicSection chunk contains "Please log in to submit a track", SupportersWall "Please log in to join the Supporters Wall", TimeCapsule "Please log in to seal a letter", YouTubeClone "Please log in to submit a video"; mtime scan confirms only NewsSection.tsx changed in src/. Honest note: the guest comment path was verified by reading the code path, not by a live POST — the live API (api.bangtangallery.online) is unreachable from this VM (curl returns 000), which is a VM networking fact, not an API outage; the handler + rules path is the same one the logged-in flow already uses successfully.
- This zip also carries the UNPUSHED Batch 218 (owner has not pushed it yet) — one push brings both 218 + 219 live.

## Batch 220 — Boot splash: no header flash before the flash screen (2026-12-01)
- Owner report (2026-12-01 19:06): before the flash screen appears, "BANGTAN GALLERY" shows in the top-left corner.
- Cause: the live served homepage HTML is the Batch 216 prerendered static HTML — it carries the prerendered <h1>BANGTAN GALLERY</h1> inside #root (SEO) but NO Preloader markup, so the browser paints the H1 text the instant the page loads, while the JS bundle is still downloading. Only after React mounts does introLoading=true show the flash screen over it.
- Fix (static boot splash in the HTML shell — NOT a change to the Preloader or the H1):
  - Source `index.html`: `<div id="boot-splash">` immediately inside `<body>`, BEFORE #root, with ONLY inline styles (no external CSS dependency, paints before any stylesheet/bundle loads): position fixed, inset 0, background #05000a, z-index 10000, flex column, centered. Inside: the site logo `<img src="/images/bts-logo-cut.png">` (~168px wide) + "BANGTAN GALLERY" in small letterspaced white text below — a simple static mirror of the flash screen's look. It covers the prerendered H1 on first paint.
  - `src/App.tsx` (AppContent): on mount, a `useLayoutEffect` (runs before paint; the Preloader is already rendered in the first commit, so there is no gap where the header shows) removes the splash — `document.getElementById('boot-splash')?.remove()` — and sets `window.__BG_MOUNTED__ = true` (typed via a `declare global` Window augmentation). The splash is removed whether introLoading is true (flash screen shows) or false (already seen today) — it is only a boot cover.
  - Safety net in `index.html`: a tiny inline `<script>` removes #boot-splash after 6 seconds ONLY if `window.__BG_MOUNTED__` is not true — so a JS/React failure can never leave visitors stuck on a black screen.
  - The prerender script (scripts/generate-spa-routes.ts, untouched) reads dist/index.html and writes every route/article/404 page from it, so the splash automatically propagates to all generated pages.
- NOT changed: the prerendered H1 (SEO intact — Bing flagged the missing H1), the Preloader component, ads code, ads.txt, adsbygoogle, Monetag tag, Pinterest tag, the Batch 216 SEO files (src/utils/seo.ts, src/utils/seoHtmlInjector.ts, scripts/generate-spa-routes.ts — read only), Music/Video/quiz code, anything from Batches 211/212/214/216/217/218/219. No database writes.
- Verified: tsc clean (exit 0, unpiped); npm run build OK (exit 0); dist proof — dist/index.html contains #boot-splash with the inline styles + logo img + the 6s safety net, and the splash sits BEFORE #root and before the real H1 element; dist/events/index.html, dist/news/happy-birthday-jin-turns-34/index.html and dist/404.html also contain #boot-splash; the built main chunk contains the getElementById('boot-splash') removal + __BG_MOUNTED__; the prerendered <h1>BANGTAN GALLERY</h1> is still in dist/index.html; the NewsSection chunk still has Batch 217's max-w-2xl mx-auto, Batch 218's leading-relaxed text-white and Batch 219's "No login needed".

## Batch 221 — Ad moved from news articles to the middle of the Downloads page (2026-12-03; code/zip only)
Owner (2026-12-03 11:22, from a phone screenshot of the live Love Is Blind article): the Adsterra banner ad inside the article should go to a different page instead — e.g. the middle of the Downloads page.
- Investigation: the screenshot ad sits between the cover image and the first (italic summary) paragraph — that is the "Top In-Article Ad Banner" (`AdsterraAd type={7}`, 320x50) in the article page. The article page carried FOUR body ad slots in total.
- Removed from the news article page (src/components/NewsSection.tsx, article-body only):
  - "Top In-Article Ad Banner" — Type 7 (320x50), directly under the cover image — THE ad in the owner's screenshot.
  - In-content slots in `renderContentWithAds` — Type 8 (300x250) after the 2nd paragraph and Type 5 (468x60) after the 5th paragraph (the shared `adSlots` fragment and both of its renderings are gone).
  - "Bottom In-Article Ad Slot (Before Comments)" — Type 8 (300x250).
  - No ads remain inside the article body. Note: the article page's right rail still shows the Type 6 skyscraper (the same shared rail widget as the news portal) — it is NOT inside the article body, and on mobile it appears below the article, after the comments. If the owner wants zero ads on the article page at all, remove that rail slot too.
- Added to the Downloads page (src/components/DownloadsSection.tsx): the Type 8 (300x250) ad — the same type that was in the article — as a grid cell in the MIDDLE of the download list, rendered after the halfway item (`index === Math.floor(filteredDownloads.length / 2)`; with the live 30 downloads that is after the 16th card; the midpoint recomputes for search/type filters). The cell matches the news grid-cell pattern: rounded card + "ADVERTISEMENT" label + centered `<AdsterraAd type={8} />`. This is placement of an EXISTING ad type via the existing AdsterraAd component — no ad code, keys, scripts, ads.txt, adsbygoogle, Monetag tag, or Pinterest tag changed.
- NOT changed: the news portal list page ads (Type 5 banner under the hero, Type 8 grid cell after the 4th card, Type 6 sidebar skyscraper), home, or any other tab; the Batch 216 SEO files (src/utils/seo.ts, src/utils/seoHtmlInjector.ts, scripts/generate-spa-routes.ts), Music/Video/quiz code, anything from Batches 211/212/214/216/217/218/219/220 (Batch 220's boot splash, 219's open comments, 218's white text + bold headings, 217's max-w-2xl images all intact). No database writes.
- Verified: tsc clean (exit 0, unpiped); npm run build OK (exit 0); dist proof — dist/assets/NewsSection-*.js has 0 `type:7` and only the portal slots remain (type:5 x1, type:8 x1, type:6 x2 incl. the article rail); dist/assets/DownloadsSection-*.js contains the Type 8 ad + "ADVERTISEMENT" label + `Math.floor(l.length/2)` midpoint logic; Batch 217's `max-w-2xl mx-auto`, Batch 218's `leading-relaxed text-white` and Batch 219's "No login needed" still present in the NewsSection chunk; #boot-splash still in dist/index.html and the main chunk.
- This zip also carries the UNPUSHED Batch 220 (owner has not pushed it yet) — one push brings both 220 + 221 live.

## Batch 222 — Restore 3 in-article ads; only the cover banner stays moved (2026-12-03; code/zip only)
Owner correction (2026-12-03 19:52, in reply to the Batch 221 zip): "ami tmk shudu ad er kotha bolci mane cover er nice je ad chlo just oita ke download e nite blci tmi 4 tai shporiye diyeco kenp" — he only wanted the ONE ad under the cover moved to Downloads, not all 4 removed. Batch 221 over-removed; this batch owns the miss and restores the other 3.
- Restored in src/components/NewsSection.tsx (reconstructed from the Batch 221 entry + the Batch 218 adSlots description; no .git history in the working copy): the shared `adSlots` fragment in `renderContentWithAds` — Type 8 (300x250) after the 2nd paragraph, Type 5 (468x60) after the 5th paragraph (rendered after headings and paragraphs alike) — plus the "Bottom In-Article Ad Slot (Before Comments)" Type 8 (300x250) before the comments. Wrapper pattern matches the pre-221 code (`my-4 flex justify-center` divs).
- NOT restored: the Type 7 (320x50) "Top In-Article Ad Banner" under the cover — it STAYS out of the article (that is the one ad the owner wanted moved). The Downloads page Type 8 mid-list ad (Batch 221) is untouched. The article right-rail Type 6 skyscraper, portal list ads, home and all other tabs untouched. Batch 220 boot splash, 219 open comments, 218 white text + bold headings, 217 max-w-2xl images all intact. No database writes.
- Verified: tsc clean (exit 0, unpiped); npm run build OK (exit 0); dist proof — dist/assets/NewsSection-*.js has 3 `my-4 flex justify-center` ad divs (2 in-content + 1 bottom), 0 `type:7`, type:8 x3 (2 in-article + 1 portal grid cell), type:5 x2 (1 in-article + 1 portal banner), type:6 x2 (portal + article rail); DownloadsSection chunk still has the Type 8 ad + "ADVERTISEMENT" label + `Math.floor` midpoint logic; Batch 217 `max-w-2xl mx-auto`, Batch 218 `leading-relaxed text-white`, Batch 219 "No login needed" still present; #boot-splash still in dist/index.html and the main chunk.
- QUOTA WARNING (2026-12-03 evening, found during this build): the main Firestore project's free daily READ quota is EXHAUSTED (REST returns 429 RESOURCE_EXHAUSTED for project 678793974858) — this is NOT a 6th seed degradation, it is quota exhaustion, which historically precedes degradations. Consequence for THIS build: the build-time prerender fetch failed, so the local dist sitemap is degraded (46 URLs, only the welcome article prerendered, Jin article missing). The zip is SOURCE-only (dist excluded), so the degraded dist does NOT ship — but Vercel builds from source at push time and its prerender will hit the same quota if pushed before the reset. PUSH ONLY AFTER the quota resets (~14:00 Dhaka, Dec 4) so Vercel's build generates the full sitemap/prerender. DB2 verified intact at the same time via SDK forced server read (news 19, Jin first with short slug, digitalTracks 16 with Love Is Blind last, weverseFeed 8, awards 77); live visitors are served via the DB2 fallback (Batches 149/182) while main is quota-blocked. No shims remain.
- This zip also carries the UNPUSHED Batches 220 + 221 (owner has not pushed them yet) — one push brings all three 220 + 221 + 222 live (after the quota reset, see above).

## Batch 223 — Inline article photos float right with text beside (2026-12-03; code/zip only)
Owner (2026-12-03 19:55, from a laptop screenshot of the live Jin birthday article): "pic dane jabe pic er pasho terxt thakbe size r op choto pic er" — the pic goes on the right, text stays beside the pic, pic a bit smaller. Refined the same evening: the float applies on MOBILE too ("mobile eo dane jabve") — not desktop-only. Scope clarified by the owner: "mane just pic er jaiga tai" — ONLY the pic's place changes, nothing else in the article layout.
- Changed in src/components/NewsSection.tsx (`renderContentWithAds`, the `![img](url)` figure branch only): the figure went from Batch 217's centered `my-2 max-w-2xl mx-auto` (672px cap) to `float-right w-40 md:w-80 ml-4 mb-4 mt-1` — floated right on ALL screens, w-40 (~160px, ~40% of a phone screen) on mobile so text still fits beside it, md:w-80 (~320px) on desktop. The img keeps its existing styling (`w-full rounded-2xl border border-white/10 object-cover`, lazy + async decoding). Article text now flows beside the photo; the smaller size is part of the position change (a full-width pic cannot sit beside text).
- Section headings (the `**...**` subheadings, Batch 218): only `clear-both` added to the h3 class — no visual restyle, no text change. It only stops the floated image pulling a heading up beside it, so headings render exactly as before (full width, below the image).
- NOT changed: article covers, Gallery, any other image rendering; ads code (Batch 222's restored in-article slots + the Downloads ad untouched); the Batch 216 SEO files (src/utils/seo.ts, src/utils/seoHtmlInjector.ts, scripts/generate-spa-routes.ts); Music/Video/quiz code; anything from Batches 211/212/214/216/217/218/219/220/221/222 except the figure classes + heading clear. Batch 218 white text + bold headings, 219 open comments, 220 boot splash all intact. No database writes.
- Verified: tsc clean (exit 0, unpiped); npm run build OK (exit 0); dist proof — dist/assets/NewsSection-*.js has the figure `float-right w-40 md:w-80 ml-4 mb-4 mt-1`, the heading `... pt-2 clear-both`, 0 occurrences of the old `my-2 max-w-2xl mx-auto`; Batch 218 `leading-relaxed text-white`, Batch 219 "No login needed" still present; in-article type:8 x3, type:5 x2, type:7 x0 (cover banner still out); DownloadsSection chunk still has the Type 8 ad + "ADVERTISEMENT" label + `Math.floor` midpoint logic; #boot-splash still in dist/index.html and the main chunk.
- QUOTA NOTE (same as Batch 222): the main Firestore free daily read quota is still exhausted, so this build's local dist sitemap is degraded (46 URLs, only the welcome article prerendered). The zip is SOURCE-only (dist excluded), so the degraded dist does NOT ship. PUSH ONLY AFTER the quota resets (~14:00 Dhaka, Dec 4) so Vercel's build-time prerender generates the full sitemap.
- This zip also carries the UNPUSHED Batches 220 + 221 + 222 (owner has not pushed them yet) — one push brings all four 220 + 221 + 222 + 223 live (after the quota reset, see above).

## Batch 224 — Full website redesign: Purple News design (2026-12-04; code/zip only)
Owner (redesign side chat, 2026-12-04 ~01:10): "ok main ta i moe kro ei desgn" (make the main site in this design), "pore abr ager ta abte chaiule anbo" (later if I want the old one back I'll bring it back), "ekdom full website new desng er banaba" (build the ENTIRE full website in the new design) — PICKED "Like Purple News" from demo round 2 (built from his uploaded Purple News HTML). Delivered in the MAIN chat ("ekhane dap"). This SUPERSEDES the cancelled Batches 183/184 (Editorial Full Page) — none of their code was reused (none remains in the working copy).
- STEP 0 — OLD DESIGN BACKED UP FIRST: the entire Batch 223 working copy was copied to `~/workspace/bangtan-gallery-old-design-backup-2026-12-04/` (node_modules + dist excluded) BEFORE any restyle, `src/` verified identical by diff, so the old design can be restored later exactly as the owner asked.
- Design (from the approved demo + the owner's final specs): normal simple sans font (Archivo/system-ui — the demo's Playfair/Newsreader serifs DROPPED); default theme WHITE with an icon-only Dark/Light toggle (Moon in light, Sun in dark, NO text); compact top (slim topbar: date · FAN-MADE • UNOFFICIAL · search icon / profile icon / theme icon; one-line masthead: wordmark + Today chip; nav directly under it, NO big empty space); nav Home, News, Members, Gallery, Music, Videos, Live, Concerts, Events + purple grid icon (LayoutGrid) opening a dropdown with Tour Dates, Games, Community (mobile: the first six + grid icon on ONE row; Live/Concerts/Events inside the dropdown); NEXT STOP ticker — black bar the SAME WIDTH as the body content, text scrolling RIGHT-TO-LEFT (seamless loop, pause on hover), NEXT STOP tag + Watch on Telegram fixed; content max 1600px, side padding 30px desktop / 20px tablet / 16px mobile; news + section grids 4 columns on wide screens (≥1500px).
- Theme system replaced: new `pg_theme` localStorage key ('light'|'dark', default 'light'), `data-pg-theme="dark"` on documentElement in dark mode (dark = deep purple #22103f with pink accent, from the demo's purple theme); old `preferences.theme` ('dark'|'light'|'arirang', default 'arirang') migrated on load (arirang→dark, system→light), same storage key/shape kept; toggle cycles light↔dark ONLY; ThemeContext no longer touches documentElement classes; all 188 old `.light`/`.arirang` blanket rules deleted from index.css; new CSS variables (--pg-bg/--pg-ink/--pg-accent/…) + `.pg-*` classes (sec-head, news-card, tag, filter-btn, panel, masthead, ticker). Settings theme picker narrowed to Light/Dark only.
- Shell rebuilt (src/App.tsx): AuroraBackground, MobileTabBar, the Batch 205 mobile center popup and the old hamburger removed from use (files kept); the Batch 203 scroll-hide dropped. NEW tabs: 'Tour Dates' (`/tour-dates`, new src/components/TourDatesPage.tsx — tour schedule from publishedConfig events + TourCountdownCarousel + setlists link; no new fetching, no DB writes) and 'Community' (`/community-hub` — SupportersWall + HomeFeed + ArmyWorldMap). "Explore All Sections" directory added to Home (numbered, demo-style) so every tab stays reachable (Timeline, Discography, Awards, FESTA 2027, Downloads, FAQ, Dictionary, Generate Pic, Voting Center, Settings, Privacy, Contact, Feedback). Footer restyled news-style with the fan-made disclaimer. Seoul (KST) clock restored into the topbar.
- STICKY NAV (owner requirement 2026-12-04 01:20: "Nav bar kintu stake"): the nav row is its OWN sticky element (`sticky top-0 z-40`, no header wrapper) on desktop AND mobile — topbar + masthead scroll away, the nav stays. Grid dropdown works from the stuck nav (click-outside + Esc close). Scroll offset added (`scroll-padding-top: 60px`, `[id] { scroll-margin-top: 56px }`); news filter-bar offset fixed to `top-[46px]` for the slim nav.
- ADS (owner update 2026-12-04 01:19: "Sob ad Thik kore kore rkhba" — set ALL the ads right and keep them): placement reviewed in the new design, NO slot removed, no type/key/code changed. MOVED (placement only): Type 7 above Setlists (RecentConcertReplay.tsx) from directly above the Setlists heading to the true bottom of the Concert page (after TourSetlists); Type 3 (EventsSection) from above the Time Capsule heading to the bottom of the Events page (after Time Capsule). Everything else kept in place (portal Type 5 under hero + Type 8 grid cell after 4th card + Type 6 rail; article Type 6 rail + in-article Type 8 after 2nd para + Type 5 after 5th para + Type 8 before comments; Downloads Type 8 mid-list; home Type 5 Quotes/Tour + Type 8 above footer; Videos Type 2; Live Type 4; Games Type 8; Studio Type 8s; Quest Type 8; Voting Type 7). NOTE: moving slots does NOT stop Adsterra serving adult ads in any slot — that is a category setting in the owner's Adsterra account, already explained to him; the redesign only fixes placement.
- PRESERVATION (owner confirmation 2026-12-04 01:23: "Ager sob thkd jaa ja up dicila ba set chilo"): everything from Batch 223 stays — all sections + full functionality, admin panel, live data, all settings, all Batches 1–223 fixes, all ad slots. The redesign changes ONLY the visual design. Verified by diff against the backup: NO files deleted, only ONE file added (TourDatesPage.tsx); all changed files are the restyle set. Coordinator fixes applied during verification: (1) old `/community` URL restored to Voting Center (Batch 223 behaviour) — the new Community tab moved to `/community-hub`, `/voting` also opens Voting Center; (2) TrendingCarousel (used on Home, missed by all three agents) restyled to pg vars + pg-news-card; (3) prerendered H1 classes in src/utils/seoHtmlInjector.ts changed from the old purple-gradient logo text to `pg-masthead-wordmark` so the pre-mount heading matches the new masthead (injection behaviour unchanged — same text, same placement).
- Deliberately left / kept: video-player stages + on-video controls + honest OFFLINE screens stay black (legibility); photo overlays/scrims stay dark (text over photos); gallery + article lightboxes stay black; modal backdrops stay black/80; brand colours kept (Spotify #1DB954, Weverse #2ee6a8, LIVE red, Instagram pink); semantic status colours kept; admin panel (AdminApp/AdminPanel/AdminContactDashboard/AdminMediaUploaders/admin.html) untouched; backend/data layer untouched (firebase.ts, firebaseController.ts, firebaseDb2.ts, apiPatch.ts, firestore.rules); SEO behaviour untouched (seo.ts, seoHtmlInjector.ts injection logic, generate-spa-routes.ts — only the H1's CSS classes changed, see above); ads.txt, AdSense snippet, Monetag tag, Pinterest tag untouched; boot splash (Batch 220), open comments (219), bold headings (218), float-right inline photos (223) all intact. AnnouncementBar dismiss retired (ticker is permanent now); announcementColor/Version fields no longer used; ThemeCustomizerPanel entry point removed (file kept). `src/types.ts` still carries the wide theme union ('dark'|'light'|'system'|'arirang') — harmless, App.tsx enforces light/dark at runtime; tsc passes.
- NOT changed: the live database (no writes). No database writes.
- Verified: tsc clean (exit 0, unpiped); npm run build OK (exit 0); dist proof — main chunk has sticky top-0 nav, Tour Dates x10, Community x14, max-w-[1600px] x7, LayoutGrid x1, pg_theme key, home Type 5 x1 + Type 8 x1 + Type 7 x0; CSS has data-pg-theme x64, pg-ticker x18, 0 old `.light` blanket rules, 0 `arirang`, 4-col grid marker x12; NewsSection chunk has type:8 x3, type:5 x2, type:6 x2, type:7 x0, float-right w-40, clear-both, "No login needed"; Downloads Type 8 x1, RecentConcertReplay Type 7 x1, Events Type 3 x1, Live Type 4 x1, Videos Type 2 present, Studio Type 8 x3, Quest Type 8 x1, Voting Type 7 x1; #boot-splash in dist/index.html; prerendered H1 now `pg-masthead-wordmark` (old gradient H1 gone); TrendingCarousel renders with pg-news-card. No local headless browser exists on the VM, so verification is source-level + build + dist greps (no live render probe).
- QUOTA NOTE (same as Batches 222/223): the main Firestore free daily read quota is still exhausted, so this build's local dist sitemap is degraded (46 URLs, only the welcome article prerendered). The zip is SOURCE-only (dist excluded), so the degraded dist does NOT ship. PUSH ONLY AFTER the quota resets (~14:00 Dhaka, Dec 4) so Vercel's build-time prerender generates the full sitemap.
- This zip also carries the UNPUSHED Batches 220 + 221 + 222 + 223 (owner has not pushed them yet) — one push brings all five 220 + 221 + 222 + 223 + 224 live (after the quota reset, see above).
## Batch 225 — Redesign rebuilt FAITHFULLY from the Purple News demo (2026-12-04; code/zip only)
Owner REJECTED the Batch 224 preview after checking the surge link on his phone (~01:52): "New design er moto hoinai ektu o" (doesn't look like the new design at all); "ager design thakbena ektu o" (NONE of the old design may remain — everything visual must be the new design, only the information/content stays). Seven workers in parallel (file-split, no collisions), coordinator verification + redeploy + zip.
- DEMO SOURCE OF TRUTH: ~/workspace/user/files/Bangtan_Gallery_Demo_Purple_News.html (Purple theme). Demo vars — White: bg #ffffff, bg2 #f6f4ef, ink #141318, ink2 #4c4a55, line #141318, line-soft #d9d5cc, accent #6d28d9, accent2 #b5179e, card #ffffff, chip #efece5, ticker-bg #141318, ticker-ink #ffffff, btn-bg #141318, btn-ink #ffffff, radius 2px. Purple (224 dark): bg #22103f, bg2 #2b1450, ink #f7f2ff, ink2 #d3c2f2, line #f0abfc, line-soft #452a75, accent #f0abfc, accent2 #fbbf24, card #2b1450, chip #3a1d68, ticker-bg #f0abfc, ticker-ink #2b1450, btn-bg #f0abfc, btn-ink #2b1450, radius 14px. Black (225 dark, see below): bg #0a0a0c, bg2 #131316, ink #f5f3ff, ink2 #b9b4c9, line #f5f3ff, line-soft #2c2c33, accent #a78bfa, accent2 #f472b6, card #131316, chip #1d1d23, ticker-bg #141318, ticker-ink #ffffff, btn-bg #7c3aed, btn-ink #ffffff, radius 10px. Fonts: display "Playfair Display", body "Newsreader" (Google Fonts link added to index.html; Archivo kept for nav/labels). Where 224 and the demo disagreed, the DEMO won.
- FIX 1 — TOP rebuilt to the demo (Worker A, App.tsx + index.css): dateline row (date · "Bangkok Week · ARIRANG World Tour" · bangtangallery.online, uppercase 12.5px, 1px line-soft border) + centered masthead (Playfair 900 wordmark clamp(32px,8.5vw,84px), italic Newsreader tagline, live stats row: days with BTS since Jun 13 2013 / 21 releases / 81 Daesangs / 197 countries; padding 20px 0 14px; 4px double rule white, 3px solid line dark) + nav. Search/profile/theme icons + Today chip kept (chip hidden below sm). FAN-MADE • UNOFFICIAL pill REMOVED from the topbar (owner order); footer fan-made disclaimer KEPT.
- FIX 2 — NAV (Worker A): mobile shows exactly Home, News, Members, Gallery, Music, Videos + purple grid icon on ONE row, 12px, 6px side padding, overflow:hidden, zero horizontal scrolling (no overflow-x:auto/scroll anywhere on nav or ancestors; ~294px content in 344px at 360px). Desktop: full 9-tab nav + grid icon dropdown (Tour Dates, Games, Community). STICKY REPLACED: 224's sticky was not trusted (owner saw it scroll away on his phone; no sticky-breaking ancestor was found) — now a passive scroll listener + resize handler pins the nav with position:fixed top-0 left-0 right-0 z-40 once its in-flow position reaches the viewport top, with a measured-height spacer so content never jumps; dropdown + backdrop (z-30) work from the pinned nav.
- FIX 3 — TICKER (Worker A, CSS only): ≤640px the bar wraps — row 1 = NEXT STOP tag + Watch on Telegram link (pushed right), row 2 = scrolling text full-width (flex 1 1 100%, order 3), edge fade mask removed on mobile. RTL seamless loop + hover pause untouched; desktop unchanged.
- FIX 4 — NEWS FLOAT (Worker B, NewsSection.tsx): `clear-both` REMOVED from the article h3 (was line 633); article wrapper got `flow-root` so post-body content never wraps beside a tall photo. Then SUPERSEDED by the BBC rebuild (Worker G, below) — float treatment removed entirely.
- FIX 5 — GALLERY (Worker C, GallerySection.tsx): colours to demo (grid card bg-black → pg-card; download pill → pg-btn tokens; meme chip → demo chip/accent). Detail/lightbox portal fully restyled (was all bg-black/bg-black/95 + slate/purple text → pg-bg/pg-card/pg-bg2/pg-chip + pg-ink/ink2/accent); prev/next, Download, Copy Link, guestbook kept; shrink-0 on mobile sidebar rows. MOBILE MISSING PHOTOS — TWO root causes: (1) getUnifiedItems() de-duplicated by photo URL, dropping 4 of 17 (gal_meme2–5 reuse member-photo URLs under different titles) → de-dup now keys on id (17/17 render); (2) any onError immediately + permanently hid the photo → now one cache-busted retry first, only a second failure marks it broken. Mobile grid now grid-cols-2 lg:grid-cols-3 min-[1500px]:grid-cols-4 with min-w-0 cards. Hover scrims over photos + modal backdrop dim kept as neutral dims (coordinator: overlay bg-black/40 → pg-bg/55, Eye icon → pg-ink; detail backdrop bg-black/60 → pg-bg/85).
- FIX 6 — VIDEOS (Worker D, YouTubeClone.tsx + VideoSection.tsx): KEY FINDING — the live Videos tab renders YouTubeClone.tsx (App.tsx:2072), NOT VideoSection.tsx (imported nowhere); the owner's "OFFICIAL SPOTLIGHT CINEMA SCREEN" screenshot is YouTubeClone.tsx:485. BOTH restyled: hero cinema panel bg-[#0c051a] + black scrim + purple glow → pg-card with demo-token layers; stage bg-black/60 → pg-bg2; all text-purple-300/400/200, text-gray-400/500, text-white, purple-600 gradients → pg tokens; Twitter embed theme=dark → follows data-pg-theme; VideoSection black stages (~441/477/506/592) → pg-bg2. All functionality kept (Theater Mode, Direct Link, Spotlight Info, submit flow, filters). Videos Type 2 ad untouched.
- FIX 7 — MEMBER ROLE CHIPS + CONTRAST (Worker A, App.tsx): chips were text-purple-300 on bg-purple-950/20 (light-on-light) → new .pg-role-chip (light: #6d28d9 on #efece5; dark: #f0abfc on #3a1d68 — later re-tokenised by the dark-mode change, see below). "Detailed Bio →" / "MBTI:" already pg-accent, unchanged. Same bug fixed in Spotify embed cards (.pg-embed-title/.pg-embed-badge, theme-aware --embed-accent). Zero text-purple-300/400 remain in App.tsx. text-purple-300/400 remain ONLY in admin files (AdminContactDashboard, AdminMediaUploaders — dark admin UI, forbidden to touch).
- FIX 8 — DARK MODE IS NOW TRULY DARK (Worker D, index.css token block only): owner rejected the purple dark theme ("Purple bad dba, dark mode dba"). Dark tokens changed to the demo's BLACK theme (bg #0a0a0c, bg2 #131316, ink #f5f3ff, ink2 #b9b4c9, line #f5f3ff, line-soft #2c2c33, accent #a78bfa, accent2 #f472b6, card #131316, chip #1d1d23, radius 10px) with TWO exceptions: ticker-bg stays dark #141318 (never the demo black theme's #7c3aed — a bar is a surface, not an accent) and btn-bg stays #7c3aed (a button IS an accent). All pg-token surfaces flip automatically; hardcoded purple-dark hexes (#22103f/#2b1450/#3a1d68/#452a75) grepped to zero in D's files. Coordinator fixed the stragglers: index.css dark .pg-ticker-tag (#2b1450/#f0abfc → var(--pg-btn-bg)/var(--pg-btn-ink)) and dark .pg-role-chip (#3a1d68/#f0abfc/#452a75 → var(--pg-chip)/var(--pg-accent)/var(--pg-line-soft)); index.html boot-splash dark script #22103f/#f7f2ff/#f0abfc → #0a0a0c/#f5f3ff/#a78bfa; theme-color meta #070412 → #ffffff (default theme is white). Purple now appears ONLY as small accents (buttons, highlights, grid icon) in both modes. Contrast re-checked in dark mode (ink ~17:1, ink2 ~8:1, accent ~6.5:1, accent2 ~5.5:1, button ~4.6:1).
- FIX 9 — FLASH SCREEN (Worker E, Preloader.tsx + index.html): restyled to the demo (was old dark #05000a + Arial). Preloader: white bg light / #22103f dark at the time (now follows the near-black pg vars), Playfair 900 wordmark, accent glows/progress/icons via pg vars (was purple-900/rose-950 smudges, #9e78df ⁷, purple-400 line). Behaviour unchanged: 2800ms, silent tap-skip, once-per-day bg_preloader_day gate (App.tsx), logo-halves join, ⁷ pop at 1.05s, progress 2.2s. Boot splash (index.html, Batch 220): white default + Playfair wordmark + accent rule; inline theme script reads pg_theme before paint (dark → near-black, see fix 8); 6s safety net unchanged (removes only if __BG_MOUNTED__ false). Fonts link added (Playfair 700;900 + Newsreader). Coordinator removed a duplicate Playfair/Newsreader font link (Workers A + E each added one — kept the fuller variant).
- FIX 10 — DISCLAIMER MODAL (Worker F, WelcomePopup.tsx + DisclaimerPopup.tsx): restyled to the demo (was old dark-purple). WelcomePopup: Playfair 900 heading, Newsreader body, kicker-style subtitle (was invisible text-cyan-300 on white), pledge box + footnote → pg-ink2, buttons → pg-radius token + font-sans, decorative glow blobs/particles KEPT and restyled to demo tokens (first pass had removed them — restored per the delete-nothing rule). Decline screen restyled the same way. DisclaimerPopup: Playfair title, PREVIEW badge → pg-chip/accent, message Newsreader text-sm, progress bar solid pg-accent. Behaviour + ALL text unchanged (once-per-day gating, accept/decline, auto-dismiss).
- FIX 11 — ARTICLE PAGE, BBC-STYLE (Worker G, NewsSection.tsx; owner sent 3 BBC News Bangla screenshots): article body is FULL-WIDTH — the article-page grid (grid-cols-4 + right rail) is gone; content spans the full ~1600px width. Inline photos are FULL-WIDTH (w-full, edge-to-edge in the content) with a <figcaption> below each (BBC style): meaningful alt text shows as caption + small uppercase "Bangtan Gallery" credit tag; placeholder alt (img) shows only the credit tag — NO caption wording invented. This REPLACES the Batch 223 float-right treatment (float classes removed from the figure; flow-root removed; grep: 0 float-*, 0 clear-both in the file). SUGGESTED NEWS (owner: "news content sesh er pore suggest news dekhabe"): new block directly after the article body, before comments — up to 4 cards (same category first, then shared tags, then newest; current article excluded; .pg-news-card style: cover, category chip, Playfair title, date + read time; handleReadArticle scrolls to top). ADS: in-article Type 8 after 2nd para + Type 5 after 5th para + Type 8 before comments unchanged; rail Type 6 MOVED into the flow (after Suggested News, before the Type 8) — no ad deleted. Final article order: content → Suggested News → Type 6 → Type 8 → comments. Cover stays full-bleed, Playfair headline kept, open comments untouched. NOTE on the delete-nothing rule: the article-page Trending/Tags rail copies were removed as part of the explicitly ordered rail removal; their identical copies remain on the news portal list.
- SWEEP + CONTRAST (Worker D, ~50 component files): every old-design remnant converted to pg tokens — LiveStreamSection (players, control bar, offline screen, chat strips, Telegram banner cyan-300 → ink), TimelineSection, InteractiveMediaWall (black scrim had made pg-ink overlay text unreadable — real bug, fixed), VotingCenterSection, TimeCapsule, LyricsViewer, MusicSection, MemberProfileDetail, RecentConcertReplay, MobileTabBar, TrendingCarousel, ProfilePanel, GeneratePicStudio, DiscographySection, ContactSection, HomeFeed, FanArtSection (lightbox bg-black/95 → pg-bg/95), DisclaimerPopup, TourCountdownCarousel, InteractiveCategories, GamesHub, AwardsSection, EventsSection, BirthdayWish, AuthModal, AuroraBackground, GlobalMiniPlayer, ThemeCustomizerPanel, plus a second contrast wave (ArcadeGames, ArmyWorldMap, BTSQuotesCarousel, BirthdayCakeStudio, DictionarySection, DownloadsSection, FanChantGuide, FeedbackSection, Festa2027Section, FestaCountdown, GameLeaderboard, InstallApp, InstagramCarousel, MusicQuiz, StreamingGoals, SupportersWall, TelegramPostEmbed, TourSetlists — poster canvas gradient dark-purple → near-black, accent text kept). ~165 token swaps in the second wave alone. Kept deliberately: brand colours (Spotify green, Weverse green, LIVE red, Instagram pink), semantic status colours, game/category icon tiles, CD/vinyl artwork, TourSetlists poster accent text. ConcertMode.tsx INTENTIONALLY UNTOUCHED (fullscreen concert simulator with user-chosen dark glow backgrounds — white would destroy the feature; needs an owner decision, not a silent restyle). Admin panel files untouched (still contain hardcoded purple surfaces, e.g. VisualWebsiteEditor.tsx bg-[#140b24] — dark admin UI).
- PRESERVATION (owner: "Ager kicu delete korbana, shudhu design change ekdom"): file-list diff vs the Batch 223 backup — ZERO deletions; only addition is TourDatesPage.tsx (Batch 224). All workers confirmed no deletions (one decorative-div removal each in D + F was caught and restored). Restyle only, throughout.
- Verified (coordinator): tsc clean (exit 0, unpiped); npm run build OK (exit 0); dist proof — NewsSection chunk: clear-both ×0, float-right ×0, "Suggested News" ×1, type:8 ×3, type:5 ×2, type:6 ×2, type:7 ×0; YouTubeClone chunk: bg-black ×0, "OFFICIAL SPOTLIGHT" label still present (restyled, 2×); main chunk: bg-black ×0, pg_theme ×2; dist CSS: purple-dark hexes (#22103f/#2b1450/#3a1d68/#452a75) ×0; #boot-splash in dist/index.html (×9, dark #0a0a0c ×2); pg-ticker-viewport ×3 in CSS. No live render probe (no headless browser on the VM) — the owner should eyeball the preview on his phone, especially: mobile nav fit, pinned nav on scroll, ticker on mobile, Jin article full-width photos + Suggested News, dark mode (near-black), gallery detail in both modes.
- Preview redeployed to the SAME surge domain (login persisted in ~/.netrc): https://bangtan-gallery-224-preview.surge.sh (Surge account tgarirangarmy7@gmail.com — verification email still needs clicking to keep the link alive). dist/index.html copied to dist/200.html for the SPA fallback before deploy.
- QUOTA NOTE (same as Batches 222–224): the main Firestore free daily read quota is still exhausted, so this build's local dist sitemap is degraded (46 URLs, only the welcome article prerendered). The zip is SOURCE-only (dist excluded), so the degraded dist does NOT ship. PUSH ONLY AFTER the quota resets (~14:00 Dhaka, Dec 4) so Vercel's build-time prerender generates the full sitemap.
- This zip carries the UNPUSHED Batches 220 + 221 + 222 + 223 + 224 (owner has not pushed them yet) — one push brings all six 220 + 221 + 222 + 223 + 224 + 225 live (after the quota reset, see above).

## Batch 226 — Compact top (parent direct fix, 2026-12-04 ~02:30 Dhaka)
- Owner (after checking the 225 preview on his phone): "Upore onek jaiga niye nico, tmi to ager ui change ei koronai" — the top takes too much space; then, precisely: "Upore sudu oi date er oi sec thakbe ar Bangtan Gallery nam ta, er niche text egla bad dba okhn theke, then nav" — at the top ONLY the dateline section + the BANGTAN GALLERY name stay, then nav. The texts below the name are removed from there: the tagline ("BTS news, music, concerts and ARMY life — reported daily, in one place.") and all four stats (4922 days with BTS / 21 releases in Discography / 81 Daesangs & counting / 197 countries on the ARMY Map). NOTE: these were Batch 225 demo additions, NOT old-site content, so removing them does not break the "don't delete anything from before" rule.
- Changes (App.tsx only + 2 CSS values): masthead wordmark clamp(32px,8.5vw,84px) -> clamp(24px,6vw,52px); tagline <p> removed from the masthead; stats div removed from the masthead (the interim move of the stats strip to the Home tab top was REVERTED in the same session at the owner's word — no stats strip anywhere now); .pg-masthead padding 20px 0 14px -> 10px 0 8px; .pg-masthead-tagline shrunk (kept in CSS, now unused). Header is now: dateline row + wordmark + pinned nav + ticker.
- Verified (parent): tsc exit 0 (unpiped); npm run build exit 0; dist greps — tagline "reported daily" x0, stats "Daesangs & counting" x0, wordmark clamp(24px,6vw,52px) x1 in main chunk. Preview redeployed to the SAME surge domain (https://bangtan-gallery-224-preview.surge.sh), curl-verified HTTP 200 with the new main chunk (main-CQ-NumJg.js, new clamp x1, tagline x0). dist/index.html copied to dist/200.html before deploy.
- Zip carries Batches 220-226; push ONLY after Dec 4 ~14:00 Dhaka (quota reset).

## Batch 227 — "Explore More" directory (parent direct fix, 2026-12-04 ~02:32 Dhaka)
- Owner: "Explore All Sections er jaigai Explore More dba, ar number count katba, eglai (-) erkm hyphen dba. Every corner of Bangtan Gallery, in one list." — Home directory section retitled "Explore More", the per-item numbers (01, 02, ...) removed, each item now carries a hyphen "-" marker instead. Subtitle "Every corner of Bangtan Gallery, in one list." UNCHANGED, as he quoted it.
- Change (App.tsx only): <h2>Explore All Sections</h2> -> <h2>Explore More</h2>; <span className="pg-dir-num">{String(idx + 1).padStart(2, '0')}</span> -> <span className="pg-dir-num">-</span>; map callback dropped the now-unused idx param; section comment updated.
- Verified (parent): tsc exit 0 (unpiped); npm run build exit 0; dist greps — "Explore More" x1 file, "Explore All Sections" x0. Preview redeployed to the SAME surge domain (https://bangtan-gallery-224-preview.surge.sh), curl-verified HTTP 200 with the new main chunk (main-D_D3d55s.js, "Explore More" x1, "Explore All Sections" x0). dist/index.html copied to dist/200.html before deploy.
- Zip carries Batches 220-227; push ONLY after Dec 4 ~14:00 Dhaka (quota reset).

## Batch 228 — Explore More before Supporters Wall + mobile 6 + dropdown (parent direct fix, 2026-12-04 ~02:34 Dhaka)
- Owner: "Explore More section dba. Supporters Wall & Comunidad — Interactive, self-updating grid celebrating. Er age and Explore More er 6 ta thakbe then dropdown hbe. Mobile version e." — the Explore More directory moved to BEFORE the Supporters Wall & Comunidad section, and on MOBILE it shows the first 6 items (Home, News, Members, Gallery, Music, Videos — the same 6 as the mobile nav) with the rest behind a dropdown toggle. Desktop shows all 25 items as before.
- Changes (App.tsx only): new `dirExpanded` state (default false, next to gridMenuOpen); the Explore More block cut from after InstallApp and pasted after DaysWithBTS, directly before the Supporters Wall; items 7+ get `max-lg:hidden` while collapsed (Tailwind v4 max-lg: variant); a mobile-only toggle button under the grid (`lg:hidden`): "Show all 25 sections ▼" / "Show fewer sections ▲".
- Verified (parent): tsc exit 0 (unpiped); npm run build exit 0; dist greps — "Show all" x2 files, "Explore More" x1. Preview redeployed to the SAME surge domain, curl-verified HTTP 200 with the new main chunk (main-D_D3d55s.js, "Explore More" x1, "Explore All Sections" x0). dist/index.html copied to dist/200.html before deploy.
- Zip carries Batches 220-228; push ONLY after Dec 4 ~14:00 Dhaka (quota reset).

## Batch 229 — Sticky wordmark + dateline, Friday, borders, icon colours, hero fix (parent direct fix, 2026-12-04 ~02:41 Dhaka)
- Owner burst (4 messages + 1 screenshot, all on the surge preview): (1) "Bangtan Gallery stake hbe ar er uporer ta hide hoye jabe and niche namale abr show korbe" — the BANGTAN GALLERY wordmark stays sticky at the top; the row above it (date) hides while scrolling down and shows again when scrolling back up. (2) "Friday likha je oita bad dba" — remove the weekday ("Friday") from the date. (3) "Proti section er moddhe border remove dba" — remove the borders inside every section. (4) "Icon button glar color o" — the icon buttons' colour too. (5) Screenshot of the News hero (dark mode) + "Eta thik korba" — the Jin birthday hero title was clipped at the card's top edge ("Happy Birthday, Jin!" half-cut) and the cover's own text bled through the headline.
- Sticky header (App.tsx): the existing nav-pin effect gained scroll-direction tracking (`datelineHidden` state + `lastScrollY` ref; hides when scrollY > 80 and scrolling down, shows when scrolling up or near the top) and re-measures on navPinned/datelineHidden so the spacer always matches the fixed header's height. When pinned, the fixed nav now also renders a date row (collapsible: `hidden` while scrolling down, visible on scroll up) + a compact centred "BANGTAN GALLERY" wordmark button (taps to Home) above the nav tabs. When not pinned, the in-flow dateline + big masthead + nav show as before.
- Friday: the topbar date dropped `weekday: 'long'` from toLocaleDateString — now "December 4, 2026" (same in the fixed header's date row).
- Borders removed (owner's "proti section" = the section divider lines; card/component borders kept): .pg-masthead border-bottom double rule (light) + 3px solid (dark) — both gone; nav border-b-2 gone; .pg-sec-head border-top 3px + border-bottom 1px gone; .pg-dir-grid border-top gone; .pg-dir-item border-bottom gone; the Type 8 ad wrapper's border-t above the footer gone.
- Icon colours: the profile button lost its purple-to-pink gradient (`bg-gradient-to-br from-purple-600 to-pink-600 ...`) and is now a plain neutral `pg-icon-btn` like search/theme (emoji/photo inside unchanged); the nav grid icon's base colour changed from accent purple to neutral ink (`.pg-nav-grid-btn` → `var(--pg-ink)`; its `.active` state stays accent, like the other nav links).
- Hero fix (NewsSection.tsx): the hero's fixed `aspect-[4/3]` box was SHORTER than its content on mobile (title 30px × ~6 lines + summary + meta ≈ 300px in a ~285px box), so the title overflowed and clipped at the top. The box is now `relative flex flex-col justify-end` with `min-h-[430px] sm:min-h-[460px] lg:min-h-[540px]` — it grows with its content; the text block is in flow (was absolute bottom-0); the scrim strengthened (via 50%→75%, top 30%→55%) so the cover's own text no longer fights the headline; mobile title floor 30px→26px (clamp(26px,5.2vw,52px)).
- Build note: the first build failed on a TS1005 — a `{/* */}` comment had been placed INSIDE the profile button's opening tag (JSX comments are not allowed among props); fixed by moving it above the tag as a plain `/* */` comment. tsc then exit 0, build exit 0.
- Verified (parent): tsc exit 0 (unpiped); npm run build exit 0; dist greps — "weekday" x0 in main chunk, "4px double" x0 in CSS, "Show all" x2 (228 intact), hero "min-h-[430px]" x1 in the NewsSection chunk. Preview redeployed to the SAME surge domain, curl-verified HTTP 200: new main chunk main-Bu0mOgcO.js ("Show all" x1, "weekday" x0) + served NewsSection chunk NewsSection-BuZ_NRb_.js ("430px" x1). dist/index.html copied to dist/200.html before deploy.
- OPEN QUESTION from the owner (unanswered): "Remove &" — which "&" he means is unclear (most likely candidate: "Supporters Wall & Comunidad" heading). Asked in the delivery message; NOT changed yet.
- Zip carries Batches 220-229; push ONLY after Dec 4 ~14:00 Dhaka (quota reset).

## RESTORE — Old design back (Batch 223) (parent, 2026-12-04 ~02:48 Dhaka)
- Owner (twice, after checking the 229 preview): "Dhuru, ager design tai valo" / "Ager tai valo" / "223 ei valo" / "Mane agertai rakhbo" — the old design is better; keep the old one. The redesign (Batches 224-229) is REVERTED from the working copy.
- Restore: rsync of the pre-224 backup `~/workspace/bangtan-gallery-old-design-backup-2026-12-04/` (full Batch 223 copy) OVER `~/workspace/bangtan-gallery-fixed/` with `--delete --exclude node_modules --exclude dist` (node_modules kept for the build; dist rebuilt). The working copy's CLEANUP_NOTES.md (with the 224-229 history) was saved aside first and put back after, so the log is intact. Verified before restoring: backup had pg-masthead x0, "Explore More" x0, arirang theme present, TourDatesPage missing, no node_modules.
- Verified after restore: tsc exit 0; npm run build exit 0; dist greps — pg_theme x0, arirang x31 in main chunk. Preview redeployed to the SAME surge domain, curl-verified HTTP 200 with the new main chunk (main-DJocTx9R.js, arirang x3, pg_theme x0, "Explore More" x0). dist/index.html copied to dist/200.html before deploy.
- The redesign is NOT lost: the full Batch 229 zip (redesign, Batches 220-229) is preserved at https://muse.ai/files/1395679806957802/1150798581178423/97mht35s3i6p7532885n6w17/Bangtan-Gallery.zip (expires Dec 6, 02:41 Dhaka) and in the goal files folder; it can be restored from that zip if the owner ever wants it back.
- The live site was NEVER touched by the redesign (live = Batches 1-219; 220-229 were never pushed), so nothing live changed. The restored working copy = Batch 223 state (carries unpushed Batches 220-223: boot splash, ad moves, float-right photos).

## Batch 230 — Welcome popup emojis removed (parent direct fix, 2026-12-04 ~02:51 Dhaka)
- Owner (old design, screenshot of the entry popup): "Ager moddhe flash screen thuk korba" + "Eta thik korba ai emoji bad dba love bad dba" + "Sob emoji katba ai" — fix the entry popup ("flash screen" to him = the Welcome popup, the first modal a visitor sees); remove this emoji, remove the love [heart]; remove ALL emojis from this [popup].
- The popup is `src/components/WelcomePopup.tsx` (NOT DisclaimerPopup.tsx — different modal, untouched). Removed all three 💜 hearts: heading "💜 Welcome to Bangtan Gallery" → "Welcome to Bangtan Gallery"; "Spread purple light! 💜" → "Spread purple light!"; button "💜 Yes, Borahae!" → "Yes, Borahae!". Verified by script: WelcomePopup.tsx now has 0 emoji lines (the three hearts were its only emojis). The pledge text ("with pure trust and love") is untouched — it is words, not an emoji. Lucide icons (Sparkles, Shield, LogOut) are icon components, not emojis, and stay.
- Verified (parent): tsc exit 0; npm run build exit 0; dist greps — "💜 Yes, Borahae" x0, "Yes, Borahae!" x1, pg_theme x0. Preview redeployed to the SAME surge domain (already serving the restored old design — see RESTORE above). dist/index.html copied to dist/200.html before deploy.
- Zip carries Batch 223 + this fix (Batches 220-223 + 230); push ONLY after Dec 4 ~14:00 Dhaka (quota reset).

## Batch 231 — News BBC article + header/text removals (parent direct fixes, 2026-12-04 ~02:53-02:59 Dhaka)
- Owner burst (5 screenshots + texts, old design): (1) News portal header — remove "Bangtan Editorial Portal" eyebrow + "Your premium daily destination..." subtitle; ONLY "BANGTAN GALLERY NEWS PORTAL" stays; (2) article content FULL PAGE like the BBC screenshots; (3) announcement bar — text goes LEFT and scrolls a little, NOT from the right; (4) Members subtitle "Select any member profile..." removed; (5) Music header (title + subtitle + Spotify tip) removed FULLY; (6) Gallery header "HD CONCEPT SPACE / Bangtan Photo Sandbox / Explore authentic..." removed; (7) Home "DYNAMIC FAN HUB / Official Broadcasts & Streams" section (title + subtitle + Video/News live counts) removed entirely.
- News portal (NewsSection.tsx): eyebrow div + subtitle <p> deleted; h1 "BANGTAN GALLERY NEWS PORTAL" kept (dist: title x1, "Bangtan Editorial Portal" x0, subtitle x0).
- Article page, BBC style (NewsSection.tsx): (a) the sticky right rail (Trending + Popular Tags) is GONE — the article now spans the full page width (outer grid -> single column, article div lost lg:col-span-3); identical Trending/Tags copies stay on the portal. (b) Inline photos: Batch 223's float-right treatment is GONE — photos are now FULL-WIDTH figures with a "BANGTAN GALLERY" credit tag overlaid bottom-left (like BBC's "GETTY IMAGES" chip). No caption line: the photos carry no caption text in the data and captions are never invented. (c) Section headings lost `clear-both` (floats gone). (d) The rail's Type 6 ad was NOT deleted — it moved into the article flow, after the body/links and before the Type 8 pre-comments ad (with its ADVERTISEMENT label). In-article ads otherwise unchanged (Type 8 after 2nd para, Type 5 after 5th para, Type 8 before comments).
- Announcement bar (AnnouncementBar.tsx + index.css): the text is now LEFT-aligned and scrolls left gently ONLY when it overflows (measured with refs + resize listener; a short text stays put). Animation `pg-announce-scroll` (15s linear): starts at the left edge, holds, drifts left, jumps back — it never enters from the right; pauses on hover. The megaphone, the "Watch on Telegram" link and the dismiss X stay FIXED. (Owner's words: "likha bame jabe, ektu scroll korba, na dan theke".)
- Members (App.tsx): the "Select any member profile..." <p> deleted; "Meet BTS Septet" h2 stays. Music (MusicSection.tsx): the whole Batch 211 header div deleted (title + subtitle + tip). Gallery (GallerySection.tsx): the whole title block deleted (eyebrow + "Bangtan Photo Sandbox" + subtitle); search + filters stay; the now-unused Sparkles import removed. Home (HomeFeed.tsx): the whole "HEADER CMS DECK" div deleted (title + subtitle + Video/News live counts); filter tabs + search + feed stay.
- Verified (parent): tsc exit 0; npm run build exit 0; dist greps — "Bangtan Editorial Portal" x0, "premium daily destination" x0, "Select any member profile" x0, "Every Album, 2013" x0, "Bangtan Photo Sandbox" x0, "DYNAMIC FAN HUB" x0, "Official Broadcasts" x0, "float-right" x0 in the NewsSection chunk, "pg-announce-scroll" x1 in CSS. Preview redeployed + curl-verified (see Batch 232).

## Batch 232 — Countdown redesigned as a TIMER (parent direct fix, 2026-12-04 ~02:57-03:01 Dhaka)
- Owner (screenshot of the Home countdown): "Eta thuk koiro ei section design change koiro emon theke alada vabe dio mane ei erkm thakbena ar" + "Timer dbe" — fix it, change the section's design, give it differently from this, it won't stay like this; it will BE a timer.
- TourCountdownCarousel.tsx rewritten (data + logic untouched): the old carousel is GONE — no photo card, no "LIVE STARLIGHT ROUTE" chip, no slide animations, no autoplay, no prev/next arrows, no dots, no "Active Countdown Segment Coordinates" label, no "Starlight Arena Queue" box. The new section is a centred TIMER: eyebrow "ARIRANG WORLD TOUR • NEXT SHOW", the next show's city big ("Melbourne, Australia"), venue + date line ("Marvel Stadium • Feb 12 & 13, 2027"), then the timer itself — big mono digits DAYS : HOURS : MINS : SECS with colon separators (seconds in yellow), ticking every second. Region pills (ALL / EUROPE / NORTH AMERICA / ASIA & AUSTRALIA) + the "Official Tickets Inquiry" button sit in one centred row below the timer.
- Logic kept: the hardcoded 19-stop schedule + admin-event merge, region filter, earliest-first sort, and the "open on the NEXT upcoming stop" rule — now computed directly each render (first future date, else the first stop), so when a show passes the timer rolls to the next stop on its own. The 1s tick interval is unchanged. Admin config buttonText/buttonLink still honoured; config title/subtitle are no longer rendered (the section has no subtitle now).
- Verified (parent): tsc exit 0; npm run build exit 0; dist greps — "STARLIGHT ROUTE" x0, "Live Stadium" x0, "Next Show" x1 in main chunk. Preview redeployed (note: the relative `--project./dist` surge call failed this time with "Aborted - No such file or directory: undefined" — the ABSOLUTE project path worked; use the absolute path for future surge deploys) + curl-verified HTTP 200 with the new main chunk main-CtV1G0ds.js ("Next Show" x1, arirang x3, pg_theme x0).
- Zip carries Batches 220-223 + 230 + 231 + 232; push ONLY after Dec 4 ~14:00 Dhaka (quota reset).

## Batch 233 — Black-screen fix (parent direct fix, 2026-12-04 ~03:02-03:05 Dhaka)
- Owner: "Ashenh black screen" — the preview showed a black screen after the Batch 232 deploy.
- Cause (mine): the Batch 231 marquee overflow `useEffect` in AnnouncementBar.tsx sat AFTER the component's early returns (no config / no text / dismissed). On first paint the config is still loading, so the component returned after 4 hooks; when the config arrived it re-rendered and ran 5 hooks — React threw "rendered more hooks than during the previous render" and unmounted the WHOLE app (black screen). The build passed tsc because this is a runtime rule, not a type error.
- Fix: the effect now runs at the top of the component, before any early return (the `text` it depends on is computed up front, empty when there is no config); its check() already guards for null refs. Rule for the future: hooks ALWAYS before early returns, in every component.
- Verified (parent): tsc exit 0; npm run build exit 0; preview redeployed (absolute surge path) + curl-verified HTTP 200 with the new main chunk main-C564RGjL.js ("Next Show" x1, "pg-announce-scroll" x1).
- Zip carries Batches 220-223 + 230-233; push ONLY after Dec 4 ~14:00 Dhaka (quota reset).

## Batch 234 — FULL SITE LIGHT + announcement loop (parent direct fixes, 2026-12-04 ~03:07-03:12 Dhaka)
- Owner: "Full website ekdom halka kore dao vari theke" + "Demo dicila je oi jmn tmn er moto halka bujhco?" + "Ekhn vari lage ekhono" — make the whole website completely light (like the demo he saw), it still feels heavy now. + "Announcement loop e dab to bam e jbe" — put the announcement in a loop, then it goes left.
- Default theme (App.tsx): new visitors now get 'light' instead of 'arirang' (Batch 113 default changed). A saved preference still wins — so a visitor who ever tapped the theme toggle keeps their own choice; the toggle (dark -> light -> arirang) still works. The Batch 137 admin override (config.defaultTheme) is untouched.
- Light-mode readability pass (index.css): the old .light blanket rules never covered the hardcoded dark surfaces, so flipping the default would have left near-black panels with dark text. Added: (a) ALL missing bg-black/ variants (10/15/20/25/30/35/55/70/75/80/85/90/95) to the flatten list (was only 40/45/50/60); (b) one blanket rule flattening every dark hex background to white (25 values: #090515, #0b0515, #0d071b, #0a0513, #160c29, #0d071a, #120b1f, #04020a, #140b24, #0a0516, #180e2d, #160d26, #0e0a1f, #0c051a, #0a061b, #090312, #090212, #06020c, #150a26, #0c0617, #0a0518, #090412, #0a0014, #07000e, #070412); (c) the news article gradient flattened (.news-article-view -> white) + the dark hex gradient stops -> white variables; (d) text ON photos stays white in light mode (scoped .light .on-media rules for white/slate-200/slate-300/purple-300 — the News hero, Weverse photo cards, featured card), so hero titles don't go dark-on-dark. Photo scrims (from-black/* gradient stops) are NOT touched. The music player stays DARK by the owner's own earlier choice (Batch 134, .player-dark) — untouched.
- Announcement LOOP (AnnouncementBar.tsx + index.css): the Batch 231 jump-back scroll is replaced by a true seamless loop — when the text overflows, a second identical copy renders after the first (each with right padding) and the row slides -50% continuously, starting at the left edge; pauses on hover. A short text stays a single static copy. Old pg-announce-scroll keyframes removed (dist: loop x1, scroll x0).
- Verified (parent): tsc exit 0; npm run build exit 0; dist greps — pg-announce-loop x1 in CSS, on-media x1, news-article-view x1, wall strip x0, "Record Support" x1. Preview redeployed (absolute surge path) + curl-verified HTTP 200 with the new main chunk main-DZX_yoU-.js ("Next Show" x1, "Record Support" x1, arirang x3).

## Batch 235 — Supporters Wall redesigned (parent direct fix, 2026-12-04 ~03:10-03:12 Dhaka)
- Owner: "Supports and wall Section redesigned koro" + "Erkm er bodole" — redesign the Supporters Wall section, instead of this [look].
- SupportersWall.tsx rewritten (logic untouched — same supporters data, join flow, login gate, country/map pinning, success particles, live count): the old layout (header row + counter box, 12-col grid with a scrollable avatar grid + hover-tooltip messages, join form on the right) is replaced by: (1) a CENTRED header (eyebrow, title, subtitle, stacked avatar bubbles + live "{count} Members" + ARMY Verified badge); (2) the supporters as a HORIZONTAL scroll-snap row of message cards — the message is now VISIBLE on the card (avatar + username + bias + country + joined date), not hidden in a hover tooltip; (3) the join form as a compact card below (username + bias in one row, country + message in the next, full-width Record Support button). The "Showing latest real-time supporters" strip is gone (redesign). The unused CheckCircle import was removed.
- Verified with the Batch 234 build (see above): tsc exit 0; build exit 0; dist "Record Support" x1.
- Zip carries Batches 220-223 + 230-235; push ONLY after Dec 4 ~14:00 Dhaka (quota reset).

## SEED DEGRADATION #6 + RESTORE (2026-12-04 ~14:06-14:12 Dhaka)
- Found by the scheduled quota-reset verification (job main-quota-reset-verification-dec4): after the ~14:00 quota reset, a fresh main read showed tourSetlists 66 OK + weverseFeed 9 OK, but news = 1 (only the seed "welcome-to-bangtan-gallery"). The verification job did NOT restore — the parent did the restore below.
- Pass 1 (shim-restore-news-dec4.ts, deleted after): fresh server reads of main published + main draft + DB2 published showed the degradation was WORSE than news-only — main pub AND draft both had: news 1, faqs 5, downloads 6, events 4, concerts 3, videos 0; tourSetlists 66, weverseFeed 9, awards 77 intact; gallery 17 on main vs 12 on DB2 (main AHEAD — the 5 extra are gal_meme1-5, genuine); digitalTracks + dictionaryEntries MISSING entirely on main (both docs). DB2 held the good lists (news 19 first news-1796128708907, faqs 19, downloads 30, events 17, concerts 4, videos 14). Restored every field where main was behind DB2 (full-array field replacement via updateDoc, never dotted-path indices). Fresh server re-reads verified: news 19, faqs 19, downloads 30, events 17, concerts 4, videos 14, tourSetlists 66, weverseFeed 9, awards 77, gallery 17 untouched.
- Pass 2 (shim-restore-news-dec4b.ts, deleted after): restored the two MISSING keys from DB2 to main pub + draft (digitalTracks 16 with Love Is Blind last, dictionaryEntries 50). Verified main gallery ids = gal1-12 + gal_meme1-5 and DB2's 12 are a subset, so main's gallery (17) was mirrored back to DB2 published — DB2 is now current on gallery too. Final fresh server verification: news 19, digitalTracks 16, dictionaryEntries 50, faqs 19, downloads 30, events 17, concerts 4, videos 14, tourSetlists 66, weverseFeed 9, awards 77, gallery 17 (main + DB2). RESTORE VERIFIED OK.
- Likely cause: the Dec 3 evening writes (Bangkok setlist ~20:12, Jin Weverse post ~21:58 Dhaka) ran while the main READ quota was exhausted; a stale/partial read got written back whole, dropping keys and replacing lists with seed values. The doc updateTime (Dec 3 16:01 UTC = 22:01 Dhaka) matches the Weverse write. Lesson (again): never trust a write that read its base doc during a quota outage — verify by fresh server re-read, which is exactly what caught this.
- NO push needed for this fix: live data comes from Firestore, so the site shows all 19 news articles again as soon as the read lands. The Batches 220-235 code push is still separate (after 14:00 today, quota is back).
- The daily health check (compare main published vs DB2 every day ~15:00, message only if degraded) is STILL unagreed — offered 2026-11-25 and 2026-12-03, no answer. This 6th degradation was caught only because the quota-reset verification job existed.

## Batch 236 — Tall article-end ad moved to Music (parent direct fix, 2026-12-04 ~19:14-19:16 Dhaka)
- Owner (screenshots of the Jin birthday article): "last e 2 ta ad ache news e ekta onno page e niye jao lomba jeta oita music er ARMY Streaming Goals 15 songs er pashe bosao dan e oi sec er" — 2 ads at the end of a news article; move ONE to another page; the TALL one goes to Music, beside the ARMY Streaming Goals (15 songs) section, on the right of that section.
- The 2 end-of-article ads were the rail Type 6 skyscraper (160x300, the tall one) + the Type 8 (300x250) before comments. Moved: Type 6 OUT of the article (NewsSection.tsx — the Batch 231 in-flow block deleted; the portal sidebar Type 6 at line ~866 stays); the Type 8 pre-comments ad stays at the article end. Placed: MusicSection.tsx — the Streaming Goals block is now a flex row on desktop (goals flex-1 + Type 6 rail on the right with an ADVERTISEMENT label); on mobile it stacks below the goals box. AdsterraAd import added to MusicSection. This is placement of an EXISTING slot type (allowed) — no ad code changed.
- Verified (parent): tsc exit 0; build exit 0; source greps — NewsSection Type 6 x1 (portal only), MusicSection Type 6 x1, NewsSection Type 8 x3. Preview redeployed (surge reported Success).

## Batch 237 — Countdown counts to the NEXT night + Instagram fallback (parent direct fixes, 2026-12-04 ~19:17-19:21 Dhaka)
- Owner: "iinstagram post o nai dekha jaina" (Instagram posts don't show) + a screenshot of the timer showing KUALA LUMPUR as next show + "design thik koro".
- COUNTDOWN BUG (the timer screenshot): Bangkok's entry only carried targetDate Dec 3 19:00, so once Dec 3 passed the timer skipped to Kuala Lumpur Dec 12 — while Bangkok still has shows Dec 5 & 6. Fix (TourCountdownCarousel.tsx): each multi-night stop now carries showDates (all its listed nights — Bangkok Dec 5+6, KL Dec 13, Singapore Dec 19/20/22, Jakarta Dec 27, Melbourne Feb 13, Sydney Feb 21, Hong Kong Mar 6+7, Manila Mar 14; the UNAPPROVED schedule additions — Jakarta Dec 29, Melbourne Feb 10, Bulacan Mar 16 — are NOT included). A nextShowDate() helper targets the earliest FUTURE night of a stop; sort + find + the 1s tick all use it. On Dec 4 the timer now shows Bangkok, counting to Dec 5 19:00, date line still "Dec 3, 5 & 6, 2026". The timer design itself is unchanged (Batch 232, owner's pick).
- INSTAGRAM (member-profile carousels): data verified present — 729 post URLs across all 7 members in src/data/memberInstagramPosts.ts, the lazy chunk memberInstagramPosts-DFDm_Xx3.js is in the build, and instagram.com/embed.js returns HTTP 200 from the VM. The embeds themselves depend on Instagram's script at runtime; when it is blocked/throttled a slot stayed an empty white box ("post dekha jaina"). Fix (InstagramCarousel.tsx): (a) after process(), an 8s check marks any active slot with no iframe as failed and it renders a link card (@handle + date + "View post on Instagram ↗") instead of the blank box; (b) if embed.js itself never arrives, all active slots fail fast to link cards; (c) switching members now resets the active/failed sets (before, a member opened after a long scroll tried to render dozens of embeds at once and Instagram throttled them blank). If posts still don't show for him, the cause is his browser/network blocking instagram.com — the link cards will at least stay visible.
- Verified (parent): tsc exit 0; build exit 0; dist greps — Bangkok Dec 5 ISO '2026-12-05T19:00:00' x1 in the main chunk, 'ADVERTISEMENT' x1 in the MusicSection chunk, 'View post on Instagram' in the MemberProfileDetail chunk (state variable names are minified away, so the literal string is the check). Zip carries Batches 220-223 + 230-237.
- SURGE PREVIEW 403 (2026-12-04 evening): the deploy reported "Success! - Published to bangtan-gallery-224-preview.surge.sh", but every curl from the VM to the preview now returns HTTP 403 Forbidden (server: Surge, surge-cache: HIT) — root, assets, cache-busted URLs alike — while the live site returns 200 and the owner's laptop loads the preview fine (his screenshots prove it: Batch 231 article + Batch 232 timer, neither of which is on the live site). Likely Surge edge-blocking the VM's datacenter IP (or the unverified account — the verification email to tgarirangarmy7@gmail.com still needs clicking). The preview itself is NOT down for him; only the VM-side curl verification is blocked, so this batch was verified via build + dist greps instead.

## Batch 238 — Extra news photos below content in click gallery (2026-12-06 ~00:38 Dhaka)
- Owner (screenshot of Jin birthday article with a huge inline photo): extra pics should not sit inside the article content; like before, extras go below and show on click. Confirmed scope: cover stays on top, extra pics in a gallery below the article, thumbnail click shows big, all news articles.
- NewsSection.tsx: inline ![img](url) paragraphs are no longer rendered in renderContentWithAds (ad slots preserved); selectedArticleExtraImages collects those URLs, merges admin gallery uploads, dedupes and excludes the cover; ArticleGallery (existing thumbnail + lightbox) renders below the content, keyed by article id so its active index resets per article.
- Verified: tsc exit 0; npm run build exit 0 (local sitemap degraded to 46 URLs during main read-quota exhaustion — dist is excluded from the zip); dist NewsSection chunk contains "Editorial News Gallery". Zip carries Batches 220-223 + 230-238.

## Batch 239 — Restore everything Batch 212 removed for AdSense (2026-12-06 ~01:00 Dhaka)
- Owner confirmed after the second AdSense rejection ("Your account wasn't approved / Meet AdSense program policies", 2026-12-06): restore the 15 ARIRANG songs playing on site, lyrics, mini player, quiz audio/lyrics questions and ARMY Bomb sound, knowing AdSense approval gets harder and copyright-notice risk remains. Pollinations AI tab NOT restored (owner: not needed at all).
- AUDIO FILES: 15 tracks copied back to public/audio/arirang/ (14 .m4a + come-over.mp3) + army-bomb-body-to-body.mp3 to public/audio/ from the Batch 212 backup. The 2 unused orphan wavs (dynamite_preview, sample_bts_chime) were NOT copied back — nothing references them. public/audio/README.md updated.
- CODE (surgical, later batches 216-238 untouched): AudioPlayerContext queue load from /api/config/published (digitalTracks + albums, lyrics/spotify fields carried through) + ALL_TRACKS fallback + startPlayingFirstTime real again; App.tsx mounts GlobalMiniPlayer + LyricsViewer again, Music tab auto-start restored, GamesHub gets audioEnabled/lyricsEnabled from config quiz flags; GamesHub passes tracks/flags to MusicQuiz; MusicQuiz audio clip (10s, pre-buffered, stopClip teardown) + lyric/next-line/match-line questions restored and MIXED alternating with the Batch 212 discography questions (both flags OFF = discography only); Admin quiz Audio/Lyrics switches back, DigitalTracks lyrics/lyricsKo/lyricsEn textareas + AdminAudioUploadManager back, album-editor Direct Audio input + Upload Sound back, Add New Track template carries audioUrl/lyrics defaults, "Direct Audio Uploaded" list badge back; ARMY Bomb plays its looped song again (main player yields, track start stops bomb, Batch 193 positioning kept).
- MUSIC PAGE: Spotify album browser (Batch 211) unchanged; new "ARIRANG — Play & Lyrics" track list below the album browser (config digitalTracks with audioUrl) — Play feeds the list to the mini player as queue, Lyrics opens the lyrics viewer.
- DATA (shim, deleted after): DB2 guard tourSetlists=67 last setlist-bangkok-20261205 + digitalTracks=16 (Love Is Blind last, untouched); backup audioUrl/lyrics/lyricsKo/lyricsEn/filename merged into the matching 15 tracks by id; full digitalTracks array written to main published + main draft + DB2 published (updateDoc, no dotted indices). DB2 fresh re-read verified: 16 tracks, 15 with audioUrl, 14 with lyrics (No. 29 has none, as in backup). Main read verify unavailable — main read quota exhausted (resource-exhausted); main writes resolved.
- Verified: tsc exit 0; npm run build exit 0 (local sitemap 46 URLs during quota outage — dist excluded from zip); dist/audio holds all 15 tracks + bomb mp3 (48 MB); dist greps — arirang-track-list in MusicSection chunk, "Playing a 10-second clip" in GamesHub chunk, army-bomb-body-to-body in main chunk, pollinations 0. Adsterra code, ads.txt, adsbygoogle snippet untouched. Zip carries Batches 220-223 + 230-239.

## Batch 240 — Custom audio OFF, lyrics stay, Spotify embed listening (2026-12-06 ~01:10 Dhaka)
- Owner reversed part of Batch 239 minutes later, confirmed scope: custom song file play off (mini player, quiz audio clip, ARMY Bomb sound also off), lyrics stay, songs via Spotify embed on Music page.
- AUDIO FILES removed again: public/audio/arirang/* (15) + army-bomb-body-to-body.mp3 deleted; README updated (backups untouched in goal hidden_files).
- CODE: AudioPlayerContext queue load + ALL_TRACKS fallback removed, startPlayingFirstTime no-op (context now carries lyrics overlay state); App unmounts GlobalMiniPlayer, KEEPS LyricsViewer, Music-tab auto-start removed, quiz audioEnabled prop chain removed (App/GamesHub/MusicQuiz); ARMY Bomb silent light again (glow/rings stay); MusicQuiz clip machinery + audio questions removed, lyric/next-line/match-line + discography questions stay; Admin quiz Audio switch removed (Lyrics switch stays), AdminAudioUploadManager removed (lyrics textareas stay, Spotify resolve stays), album Direct Audio/Upload Sound removed, Direct Audio badge gone, Add New Track template has no audioUrl.
- MUSIC PAGE: Spotify album browser unchanged; Batch 239 list is now "ARIRANG — Spotify & Lyrics" (15 album tracks from digitalTracks, filtered album=ARIRANG + spotifyUrl, no audioUrl filter): Spotify button opens ONE lazy open.spotify.com/embed/track/<id> iframe for the selected track, Lyrics button opens LyricsViewer. No custom Play button.
- DATA (shim, deleted after): DB2 guards tourSetlists=67 last setlist-bangkok-20261205, digitalTracks=16 Love Is Blind last; audioUrl+filename stripped from all tracks, lyrics/lyricsKo/lyricsEn + spotifyUrl kept; full array written main published + draft + DB2. DB2 verified: 16 tracks, 0 audioUrl, 0 filename, 14 with lyrics, 16 spotifyUrl. Main read verify unavailable (quota resource-exhausted); main writes resolved.
- Verified: tsc exit 0; build exit 0 (sitemap 46 during quota outage, dist excluded); dist/audio only README.md; dist MusicSection chunk has open.spotify.com/embed + "Spotify &"; pollinations 0, clip text 0, army-bomb mp3 ref 0. Batches 216-238 intact, Adsterra/ads.txt/adsbygoogle untouched. Zip carries 220-223 + 230-240.

## Batch 241 (2026-12-08) — visitor login/password removed, username only
Owner order: "password system raikhona, just username diye sob kicute post korbe"; confirmed admin password stays. Removed AuthModal.tsx + utils/userAuth.ts, App auth state/modal, login gates in GamesHub (username GatePopup restored), MusicSection, YouTubeClone, SupportersWall, TimeCapsule. Header profile icon opens username ProfilePanel ("Set your username"). ProfilePanel logout = local stash restore. BackendContext ACTIVE_USER_EVENT defined locally. Admin panel + LiveStream admin login untouched. TSC 0, build 0, dist has "Set your username", no "Forgot password".

## Batch 242 (2026-12-08) — laptop news article reading column
Owner screenshot: live article full-width on laptop, too big. Article container max-w-[840px] mx-auto, md:p-10, title md 34px, body md 17px/1.85, headings md xl. Mobile unchanged. TSC 0, build 0, 840px in dist CSS.

## KL article published live 2026-12-08
"BTS Returns to Kuala Lumpur After 11 Years" slug bts-arirang-kuala-lumpur-11-year-return, id news-1796750856127, cover Cloudinary hrbvcvudlh6bicpv861w. News 19->20 verified main published+draft+DB2, live URL 200. KL shows 7:30 PM (not 7:00) per Live Nation Malaysia/Malay Mail; KL+Singapore setlist checks moved 20:00->20:45 Dhaka.
