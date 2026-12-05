/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from 'react';

import { MapPin, Calendar, Ticket } from 'lucide-react';

interface ConcertSchedule {
  id: string;
  region: 'EUROPE' | 'NORTH AMERICA' | 'ASIA & AUSTRALIA';
  dateStr: string;
  targetDate: string; // ISO or parseable format for countdown
  showDates?: string[]; // Batch 237: extra nights of the same stop (ISO) — the timer counts to the NEXT night, not the first one
  city: string;
  country: string;
  venue: string;
  imageUrl: string;
}

const CONCERT_DATES: ConcertSchedule[] = [
  // EUROPE
  {
    id: 'madrid-1',
    region: 'EUROPE',
    dateStr: 'June 26 & 27, 2026',
    targetDate: '2026-06-26T19:30:00',
    city: 'Madrid',
    country: 'Spain',
    venue: 'Riyadh Air Metropolitano',
    imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg/1280px-BTS_during_a_White_House_press_conference_May_31%2C_2022_%28cropped%29.jpg'
  },
  {
    id: 'brussels-1',
    region: 'EUROPE',
    dateStr: 'July 1 & 2, 2026',
    targetDate: '2026-07-01T19:30:00',
    city: 'Brussels',
    country: 'Belgium',
    venue: 'King Baudouin Stadium',
    imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_in_concert_at_Wembley_Stadium,_2_June_2019_01.jpg?width=1280'
  },
  {
    id: 'london-1',
    region: 'EUROPE',
    dateStr: 'July 6 & 7, 2026',
    targetDate: '2026-07-06T19:30:00',
    city: 'London',
    country: 'United Kingdom',
    venue: 'Tottenham Hotspur Stadium',
    imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_Love_Yourself_-_Speak_Yourself_tour_at_Rose_Bowl,_Pasadena_(California),_4_May_2019_01.jpg?width=1280'
  },
  {
    id: 'munich-1',
    region: 'EUROPE',
    dateStr: 'July 11 & 12, 2026',
    targetDate: '2026-07-11T19:30:00',
    city: 'Munich',
    country: 'Germany',
    venue: 'Allianz Arena',
    imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/181201_BTS_at_the_MelOn_Music_Awards.jpg?width=1280'
  },
  {
    id: 'paris-1',
    region: 'EUROPE',
    dateStr: 'July 17 & 18, 2026',
    targetDate: '2026-07-17T19:30:00',
    city: 'Paris',
    country: 'France',
    venue: 'Stade de France',
    imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_win_first_Daesang_(Grand_Prize)_at_Melon_Music_Awards,_19_November_2016_02.png?width=1280'
  },

  // NORTH AMERICA
  {
    id: 'nj-1',
    region: 'NORTH AMERICA',
    dateStr: 'August 1 & 2, 2026',
    targetDate: '2026-08-01T20:00:00',
    city: 'East Rutherford, NJ',
    country: 'USA',
    venue: 'MetLife Stadium',
    imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_and_ARMY_during_the_BTS_Live_Trilogy_Episode_III_The_Wings_Tour_in_Anaheim,_2_April_2017.jpg?width=1280'
  },
  {
    id: 'foxborough-1',
    region: 'NORTH AMERICA',
    dateStr: 'August 5 & 6, 2026',
    targetDate: '2026-08-05T20:00:00',
    city: 'Foxborough, MA',
    country: 'USA',
    venue: 'Gillette Stadium',
    imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/ARMY_at_BTS_Love_Yourself_Speak_Yourself_concert_at_Wembley_Stadium,_1_June_2019.jpg?width=1280'
  },
  {
    id: 'baltimore-1',
    region: 'NORTH AMERICA',
    dateStr: 'August 10 & 11, 2026',
    targetDate: '2026-08-10T20:00:00',
    city: 'Baltimore, MD',
    country: 'USA',
    venue: 'M&T Bank Stadium',
    imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_performing_Fire_during_the_Speak_Yourself_tour_in_Brazil,_25_May_2019_01.jpg?width=1280'
  },
  {
    id: 'arlington-1',
    region: 'NORTH AMERICA',
    dateStr: 'August 15 & 16, 2026',
    targetDate: '2026-08-15T20:00:00',
    city: 'Arlington, TX',
    country: 'USA',
    venue: 'AT&T Stadium',
    imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_performing_%22Not_Today%22_during_Speak_Yourself_tour_at_MetLife_Stadium,_18_May_2019_01.jpg?width=1280'
  },
  {
    id: 'toronto-1',
    region: 'NORTH AMERICA',
    dateStr: 'August 22 & 23, 2026',
    targetDate: '2026-08-22T20:00:00',
    city: 'Toronto',
    country: 'Canada',
    venue: 'Rogers Stadium',
    imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_performing_%22DNA%22_during_Love_Yourself_tour_in_Los_Angeles,_8_September_2018_01.jpg?width=1280'
  },
  {
    id: 'chicago-1',
    region: 'NORTH AMERICA',
    dateStr: 'August 27 & 28, 2026',
    targetDate: '2026-08-27T20:00:00',
    city: 'Chicago, IL',
    country: 'USA',
    venue: 'Soldier Field',
    imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_performing_%22DNA%22_during_the_Love_Yourself_concert_in_Nagoya,_13_January_2019_01.jpg?width=1280'
  },

  // ASIA & AUSTRALIA
  {
    id: 'kaohsiung-1',
    region: 'ASIA & AUSTRALIA',
    dateStr: 'Nov 19, 21 & 22, 2026',
    targetDate: '2026-11-19T19:00:00',
    city: 'Kaohsiung',
    country: 'Taiwan',
    venue: 'Kaohsiung National Stadium',
    imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_performing_%22Mic_Drop%22_during_Love_Yourself_concert_in_Hong_Kong,_24_March_2019_01.jpg?width=1280'
  },
  {
    id: 'bangkok-1',
    region: 'ASIA & AUSTRALIA',
    dateStr: 'Dec 3, 5 & 6, 2026',
    targetDate: '2026-12-03T19:00:00',
    showDates: ['2026-12-05T19:00:00', '2026-12-06T19:00:00'],
    city: 'Bangkok',
    country: 'Thailand',
    venue: 'Rajamangala National Stadium',
    imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_performing_%22Fake_Love%22_at_Speak_Yourself_at_Rose_Bowl,_Pasadena,_4-5_May_2019_02.jpg?width=1280'
  },
  {
    id: 'kl-1',
    region: 'ASIA & AUSTRALIA',
    dateStr: 'Dec 12 & 13, 2026',
    targetDate: '2026-12-12T19:00:00',
    showDates: ['2026-12-13T19:00:00'],
    city: 'Kuala Lumpur',
    country: 'Malaysia',
    venue: 'Bukit Jalil National Stadium',
    imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_performing_%22Not_Today%22_during_Speak_Yourself_tour_at_MetLife_Stadium,_18_May_2019_03.jpg?width=1280'
  },
  {
    id: 'singapore-1',
    region: 'ASIA & AUSTRALIA',
    dateStr: 'Dec 17, 19, 20 & 22, 2026',
    targetDate: '2026-12-17T19:00:00',
    showDates: ['2026-12-19T19:00:00', '2026-12-20T19:00:00', '2026-12-22T19:00:00'],
    city: 'Singapore',
    country: 'Singapore',
    venue: 'National Stadium',
    imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_performing_%22Run%22_during_the_BTS_Live_Trilogy_Episode_III_The_Wings_Tour_in_Anaheim,_2_April_2017.jpg?width=1280'
  },
  {
    id: 'jakarta-1',
    region: 'ASIA & AUSTRALIA',
    dateStr: 'Dec 26 & 27, 2026',
    targetDate: '2026-12-26T19:00:00',
    showDates: ['2026-12-27T19:00:00'],
    city: 'Jakarta',
    country: 'Indonesia',
    venue: 'GBK Stadium',
    imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_performing_%22Lost%22_during_the_BTS_Live_Trilogy_Episode_III_The_Wings_Tour_in_Anaheim,_2_April_2017_01.jpg?width=1280'
  },
  {
    id: 'melbourne-1',
    region: 'ASIA & AUSTRALIA',
    dateStr: 'Feb 12 & 13, 2027',
    targetDate: '2027-02-12T19:00:00',
    showDates: ['2027-02-13T19:00:00'],
    city: 'Melbourne',
    country: 'Australia',
    venue: 'Marvel Stadium',
    imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_performing_%22Spring_Day%22_during_the_BTS_Live_Trilogy_Episode_III_The_Wings_Tour_in_Anaheim,_2_April_2017_01.jpg?width=1280'
  },
  {
    id: 'sydney-1',
    region: 'ASIA & AUSTRALIA',
    dateStr: 'Feb 20 & 21, 2027',
    targetDate: '2027-02-20T19:00:00',
    showDates: ['2027-02-21T19:00:00'],
    city: 'Sydney',
    country: 'Australia',
    venue: 'Accor Stadium',
    imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_performing_%22Save_Me%22_during_the_BTS_Live_Trilogy_Episode_III_The_Wings_Tour_in_Anaheim,_2_April_2017.jpg?width=1280'
  },
  {
    id: 'hk-1',
    region: 'ASIA & AUSTRALIA',
    dateStr: 'March 4, 6 & 7, 2027',
    targetDate: '2027-03-04T19:00:00',
    showDates: ['2027-03-06T19:00:00', '2027-03-07T19:00:00'],
    city: 'Hong Kong',
    country: 'Hong Kong',
    venue: 'Kai Tak Sports Park',
    imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_performing_%22DNA%22_during_Love_Yourself_tour_in_Los_Angeles,_8_September_2018_02.jpg?width=1280'
  },
  {
    id: 'manila-1',
    region: 'ASIA & AUSTRALIA',
    dateStr: 'March 13 & 14, 2027',
    targetDate: '2027-03-13T19:00:00',
    showDates: ['2027-03-14T19:00:00'],
    city: 'Manila',
    country: 'Philippines',
    venue: 'Philippine Arena',
    imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/BTS_performing_%22Mic_Drop%22_during_Love_Yourself_concert_in_Hong_Kong,_24_March_2019_03.jpg?width=1280'
  }
];

interface TourCountdownCarouselProps {
  config?: {
    title?: string;
    subtitle?: string;
    buttonText?: string;
    buttonLink?: string;
    events?: Array<{
      id: string;
      region: string;
      dateStr: string;
      targetDate: string;
      city: string;
      country: string;
      venue: string;
      imageUrl: string;
    }>;
  };
}

export default function TourCountdownCarousel({ config }: TourCountdownCarouselProps = {}) {
  const [selectedRegion, setSelectedRegion] = useState<'ALL' | 'EUROPE' | 'NORTH AMERICA' | 'ASIA & AUSTRALIA'>('ALL');
  const [timeLeft, setTimeLeft] = useState<{ d: number; h: number; m: number; s: number }>({ d: 0, h: 0, m: 0, s: 0 });

  // MERGE, never replace (owner request): the built-in tour schedule
  // always stays, and anything the owner adds or edits in Admin Panel
  // -> Tour Countdown shows alongside it. An admin event with the
  // same id as a built-in stop wins (that is how a built-in stop gets
  // edited); built-in stops the admin never touched remain visible.
  const activeEvents = (() => {
    const adminEvents = config?.events && config.events.length > 0 ? config.events : [];
    if (adminEvents.length === 0) return CONCERT_DATES;
    const adminIds = new Set(adminEvents.map((e: any) => e.id));
    return [...adminEvents, ...CONCERT_DATES.filter(d => !adminIds.has(d.id))];
  })();

  // Batch 237 — a multi-night stop counts to its NEXT night, not its
  // first night: Bangkok's first show (Dec 3) has passed, but Dec 5 & 6
  // are still ahead, so the timer must target Dec 5 — not roll on to
  // Kuala Lumpur. Returns the earliest future show date of the stop,
  // or its last date when every night has passed.
  const nextShowDate = (item: { targetDate: string; showDates?: string[] }): number => {
    const dates = [item.targetDate, ...(item.showDates ?? [])]
      .map((d) => new Date(d).getTime())
      .filter((t) => !Number.isNaN(t));
    if (dates.length === 0) return 0;
    const upcoming = dates.filter((t) => t > Date.now());
    return upcoming.length > 0 ? Math.min(...upcoming) : Math.max(...dates);
  };

  // Filter list by selected region, earliest NEXT show first — so the
  // upcoming stops always lead (owner request).
  const filteredSchedules = activeEvents
    .filter(item =>
      selectedRegion === 'ALL' ? true : item.region === selectedRegion
    )
    .slice()
    .sort((a, b) => nextShowDate(a) - nextShowDate(b));

  // Batch 232 — TIMER, not a carousel: the timer always targets the
  // NEXT upcoming stop for the selected region (first future date,
  // else the first stop). No photo card, no arrows, no dots, no
  // autoplay — the owner asked for this section to look different
  // from the old carousel ("ei erkm thakbena ar") and to BE a timer.
  const activeConcert =
    filteredSchedules.find(item => nextShowDate(item) > Date.now()) ||
    filteredSchedules[0] ||
    null;

  // Real-time live countdown, ticking every second.
  useEffect(() => {
    if (!activeConcert) return;

    const tick = () => {
      const now = Date.now();
      const target = nextShowDate(activeConcert);
      const diff = target - now;

      if (diff <= 0) {
        setTimeLeft({ d: 0, h: 0, m: 0, s: 0 });
      } else {
        const d = Math.floor(diff / (1000 * 60 * 60 * 24));
        const h = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
        const m = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
        const s = Math.floor((diff % (1000 * 60)) / 1000);
        setTimeLeft({ d, h, m, s });
      }
    };

    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [activeConcert]);

  if (!activeConcert) return null;

  const units = [
    { value: timeLeft.d, label: 'Days' },
    { value: timeLeft.h, label: 'Hours' },
    { value: timeLeft.m, label: 'Mins' },
    { value: timeLeft.s, label: 'Secs', accent: true },
  ];

  return (
    <div className="w-full bg-[#0a0516] border border-white/5 rounded-3xl px-5 py-8 md:p-10 relative overflow-hidden text-center shadow-[0_15px_40px_rgba(139,92,246,0.07)]">
      {/* Soft glow, kept from the old design */}
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-96 h-40 bg-purple-500/10 rounded-full blur-[100px] pointer-events-none" />

      <div className="relative z-10 space-y-5">
        {/* Eyebrow */}
        <p className="text-[10px] font-mono font-bold uppercase tracking-[0.3em] text-purple-400">
          ARIRANG World Tour • Next Show
        </p>

        {/* The show */}
        <div className="space-y-1">
          <h2 className="text-3xl md:text-4xl font-sans font-extrabold text-white tracking-tight">
            {activeConcert.city}, {activeConcert.country}
          </h2>
          <p className="text-gray-400 text-sm flex items-center justify-center gap-1.5 flex-wrap">
            <MapPin className="w-3.5 h-3.5 text-purple-400 shrink-0" />
            {activeConcert.venue}
            <span className="text-gray-600">•</span>
            <Calendar className="w-3.5 h-3.5 text-purple-400 shrink-0" />
            {activeConcert.dateStr}
          </p>
        </div>

        {/* THE TIMER — big digits, colon separators, seconds in yellow */}
        <div className="flex items-start justify-center gap-1 sm:gap-2 pt-1" role="timer" aria-label={`Countdown to ${activeConcert.city}`}>
          {units.map((unit, i) => (
            <React.Fragment key={unit.label}>
              {i > 0 && (
                <span className="text-3xl sm:text-5xl md:text-6xl font-mono font-black text-gray-600 leading-none pt-0.5 sm:pt-1" aria-hidden="true">:</span>
              )}
              <div className="flex flex-col items-center min-w-[64px] sm:min-w-[92px]">
                <span className={`text-4xl sm:text-6xl md:text-7xl font-mono font-black leading-none tabular-nums ${unit.accent ? 'text-yellow-400' : 'text-white'}`}>
                  {String(unit.value).padStart(2, '0')}
                </span>
                <span className="text-[9px] sm:text-[10px] font-mono text-gray-500 uppercase tracking-widest mt-2">
                  {unit.label}
                </span>
              </div>
            </React.Fragment>
          ))}
        </div>

        {/* Region picker + ticket button */}
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          {(['ALL', 'EUROPE', 'NORTH AMERICA', 'ASIA & AUSTRALIA'] as const).map(region => (
            <button
              key={region}
              onClick={() => setSelectedRegion(region)}
              className={`px-3 py-1.5 rounded-full text-[10px] font-mono uppercase font-extrabold transition-all cursor-pointer border ${
                selectedRegion === region
                  ? 'bg-purple-600 text-white border-purple-500/40 shadow shadow-purple-500/20'
                  : 'text-gray-400 hover:bg-white/5 hover:text-white border-white/10'
              }`}
            >
              {region}
            </button>
          ))}
          <a
            href={config?.buttonLink || "https://ibighit.com/bts"}
            target="_blank"
            rel="noreferrer"
            className="px-4 py-1.5 rounded-full bg-gradient-to-r from-purple-600 to-pink-600 hover:from-purple-500 hover:to-pink-500 text-white font-mono text-[10px] font-extrabold shadow shadow-purple-500/20 active:scale-95 transition-all inline-flex items-center gap-1.5"
          >
            <Ticket className="w-3.5 h-3.5" />
            {config?.buttonText || "Official Tickets Inquiry"}
          </a>
        </div>
      </div>
    </div>
  );
}
