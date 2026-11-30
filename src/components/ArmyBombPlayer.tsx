import { useEffect, useState } from 'react';
import { useAudioPlayer } from '../context/AudioPlayerContext';

/**
 * ARMY Bomb background player (owner feature, 2026-11-05).
 * A floating ARMY Bomb lightstick (the owner's real product photos,
 * background-removed PNGs, both states the exact same canvas size)
 * sits at the bottom-left of the public site. Tapping it switches
 * the bomb to its lit purple photo with a silhouette glow +
 * expanding light rings. Tapping again turns the light off. No text
 * label anywhere — just the bomb, per the owner's instruction.
 * Batch 212 — the bomb is a silent light now: its "Body to Body"
 * audio file was self-hosted copyrighted audio, removed for
 * AdSense (the file is backed up for a future restore — see
 * CLEANUP_NOTES.md Batch 212).
 * Batch 172 — the bomb sits level with the Ko-fi button (owner,
 * 2026-11-19: "coffee button er same borabor"): both are bottom-24
 * (mobile, above the Batch 189 bottom tab bar) / bottom-8 (desktop),
 * the bomb mirrored at left-6 / left-8 against Ko-fi's right-6 /
 * right-8. Batch 193 — when the player bar is actually OPEN (a track
 * loaded + the bar showing), BOTH rise together to bottom-40 on
 * mobile, staying level; on desktop they stay low (md:bottom-8) — the
 * player bar is centred, max 420px wide, so at md+ its left edge is
 * at least 174px in and never reaches the bomb. The move glides
 * (transition-all) instead of jumping.
 */
export default function ArmyBombPlayer() {
  const { isPlaying, currentTrack, isPlayerOpen } = useAudioPlayer();
  const [bombOn, setBombOn] = useState(false);
  // Idle fade (owner rule, 2026-11-06): while the bomb is OFF it
  // stays fully visible for 5 seconds, then fades to 40% opacity.
  // Any touch brings it back to full and restarts the 5 seconds.
  // While the bomb is ON (song playing) it NEVER fades.
  const [dimmed, setDimmed] = useState(false);
  const [lastTouch, setLastTouch] = useState(0);

  useEffect(() => {
    if (bombOn) {
      setDimmed(false);
      return;
    }
    setDimmed(false);
    const t = setTimeout(() => setDimmed(true), 5000);
    return () => clearTimeout(t);
  }, [bombOn, lastTouch]);

  const stopBomb = () => {
    setBombOn(false);
  };

  // Batch 212 — silent light toggle (the song file is gone, see above).
  const toggleBomb = () => {
    if (bombOn) {
      stopBomb();
      return;
    }
    setBombOn(true);
  };

  // A track starting in the main player turns the bomb off.
  useEffect(() => {
    if (isPlaying && bombOn) stopBomb();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying]);

  // Preload the lit bomb so toggling feels instant.
  useEffect(() => {
    const im = new Image();
    im.src = '/images/army-bomb-on.png';
  }, []);

  return (
    <div
      onPointerDown={() => setLastTouch(Date.now())}
      onPointerEnter={() => setLastTouch(Date.now())}
      className={`fixed left-6 md:left-8 z-50 select-none transition-all duration-500 ${
        dimmed ? 'opacity-40' : 'opacity-100'
      } ${
        // Batch 193 — the bomb rises ONLY while the player bar is actually
        // open (a track loaded + the bar showing). Rising on currentTrack
        // alone left it floating high above a closed player, out of line
        // with Ko-fi. Ko-fi rises with it (App.tsx) so the pair stays
        // level, per the Batch 172 "same borabor" rule.
        isPlayerOpen && currentTrack ? 'bottom-40 md:bottom-8' : 'bottom-24 md:bottom-8'
      }`}
    >
      <button
        type="button"
        onClick={toggleBomb}
        title={bombOn ? 'ARMY Bomb OFF' : 'ARMY Bomb ON'}
        aria-pressed={bombOn}
        aria-label={bombOn ? 'Turn ARMY Bomb off' : 'Turn ARMY Bomb on'}
        className="relative block cursor-pointer focus:outline-none transition-transform hover:scale-[1.04] active:scale-95"
      >
        {/* ambient aura + expanding light rings while lit */}
        {bombOn && (
          <>
            <span className="absolute top-[4%] left-1/2 -translate-x-1/2 w-[86%] aspect-square rounded-full bg-fuchsia-500/25 blur-2xl animate-pulse pointer-events-none" />
            <span className="bomb-ring absolute top-[4%] left-1/2 -translate-x-1/2 w-[86%] aspect-square rounded-full border-2 border-purple-300/50 pointer-events-none" />
            <span className="bomb-ring-2 absolute top-[4%] left-1/2 -translate-x-1/2 w-[86%] aspect-square rounded-full border-2 border-pink-300/40 pointer-events-none" />
          </>
        )}
        {/* Batch 87 — while ON, the floating bomb gets the same
            light treatment as Concert Mode: a hand-held sway plus
            a pulsing concert glow (the owner's "connected" rule). */}
        <span className={`inline-block ${bombOn ? 'cm-sway' : ''}`}>
          <img
            src={bombOn ? '/images/army-bomb-on.png' : '/images/army-bomb-off.png'}
            alt="ARMY Bomb"
            draggable={false}
            className={`relative h-10 md:h-14 w-auto ${bombOn ? 'bomb-img-on bomb-glow' : ''}`}
          />
        </span>
      </button>
    </div>
  );
}
