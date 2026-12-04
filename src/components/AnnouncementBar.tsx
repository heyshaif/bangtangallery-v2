import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

// Batch 79 — Announcement Bar: a slim notice strip above the
// header on every public page, controlled from Admin Panel →
// Dashboard. Stored as plain fields on the site config
// (announcementEnabled/Text/Link/LinkText/Color/Version).
// A visitor can dismiss it; the dismissal is keyed to the
// announcement's version number, so saving a NEW announcement
// in the panel shows the bar to everyone again. With the switch
// off or the text empty, this renders nothing at all.

const DISMISS_KEY = 'bg_announce_dismissed';
const BACKGROUNDS: Record<string, string> = {
  purple: 'linear-gradient(90deg,#7e22ce,#c026d3,#db2777)',
  pink: 'linear-gradient(90deg,#db2777,#f43f5e)',
  red: 'linear-gradient(90deg,#9f1239,#e11d48)'
};

export default function AnnouncementBar({ config }: { config: any }) {
  const [hidden, setHidden] = useState(false);
  // Batch 231 — marquee overflow check: the text scrolls left only
  // when it is actually too long for the bar (owner: "likha bame
  // jabe, ektu scroll korba, na dan theke"); a short text stays put.
  const maskRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const [overflows, setOverflows] = useState(false);

  const text = config ? String(config.announcementText || '').trim() : '';

  // Batch 233 — the overflow effect MUST run on every render, before
  // any early return: it used to sit after the returns, so when the
  // config loaded the component suddenly ran one more hook than on
  // the first paint — React crashed the WHOLE app (black screen).
  // The check() itself guards for the refs being null (bar hidden).
  useEffect(() => {
    const check = () => {
      const m = maskRef.current;
      const t = textRef.current;
      if (m && t) setOverflows(t.scrollWidth > m.clientWidth + 4);
    };
    check();
    window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, [text]);

  if (!config || config.announcementEnabled !== true) return null;
  if (!text) return null;

  const version = Number(config.announcementVersion || 1);
  let dismissed = false;
  try {
    dismissed = parseInt(localStorage.getItem(DISMISS_KEY) || '0', 10) >= version;
  } catch {
    dismissed = false;
  }
  if (hidden || dismissed) return null;

  const link = String(config.announcementLink || '').trim();
  const linkText = String(config.announcementLinkText || '').trim() || 'View';
  const background = BACKGROUNDS[String(config.announcementColor || 'purple')] || BACKGROUNDS.purple;
  const external =
    link.startsWith('http') && !link.includes('bangtangallery.online');

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISS_KEY, String(version));
    } catch {
      /* storage unavailable — the bar will simply reappear next visit */
    }
    setHidden(true);
  };

  return (
    <div
      className="relative z-30 w-full text-white"
      style={{ background }}
      role="region"
      aria-label="Announcement"
    >
      {/* Batch 231 — the text is LEFT-aligned and scrolls left
          gently when it overflows (owner: "likha bame jabe, ektu
          scroll korba, na dan theke"): it starts at the left edge
          and drifts left, then jumps back — it never enters from
          the right. The 📣, the link and the ✕ stay fixed. */}
      <div className="max-w-7xl mx-auto flex items-center gap-2 px-8 py-2">
        <span className="text-[12px] leading-none shrink-0">📣</span>
        <div ref={maskRef} className="flex-1 min-w-0 overflow-hidden">
          {/* Batch 234 — the text LOOPS left (owner: "loop e dab, to
              bam e jbe"): when it overflows, a second identical copy
              renders after the first (each with right padding), and
              the row slides -50% — seamless, starting at the left
              edge. A short text stays a single static copy. */}
          <span
            className={`inline-flex whitespace-nowrap text-[12px] sm:text-[13px] font-bold leading-snug ${overflows ? 'pg-announce-loop' : ''}`}
          >
            <span ref={textRef} className="pr-12">{text}</span>
            {overflows && (
              <span className="pr-12" aria-hidden="true">{text}</span>
            )}
          </span>
        </div>
        {link && (
          <a
            href={link}
            {...(external ? { target: '_blank', rel: 'noreferrer' } : {})}
            className="shrink-0 text-[12px] sm:text-[13px] font-black underline underline-offset-2 decoration-white/70 hover:decoration-white whitespace-nowrap"
          >
            {linkText} →
          </a>
        )}
        <button
          onClick={dismiss}
          aria-label="Dismiss announcement"
          className="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full bg-white/15 hover:bg-white/30 flex items-center justify-center cursor-pointer shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
