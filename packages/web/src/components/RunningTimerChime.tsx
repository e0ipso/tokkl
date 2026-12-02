import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMe, usePreferences } from '../api/account.ts';
import { getClockOffset, serverNow } from '../api/serverClock.ts';
import { useTimerState } from '../api/timerHooks.ts';
import { useClockSelector } from '../lib/clock.ts';
import { chimeIndex, chimeKey, chimeTimer, nextChime, type ChimeReading } from './runningTimerChime.ts';
import { createRunningTimerChimeAudio } from './runningTimerChimeAudio.ts';
import { t } from '../i18n/messages.ts';

type ChimeAudio = ReturnType<typeof createRunningTimerChimeAudio>;

/** The audio lock and channel are per account, so they are rebuilt if authentication switches in place. */
export function RunningTimerChime() {
  const { data: me } = useMe();
  return me ? <AccountChime key={me.id} accountId={me.id} /> : null;
}

/** A page kept in the back-forward cache must not keep the audio lock while hidden. */
function useChimeAudio(accountId: number, onError: (blocked: boolean) => void) {
  const audio = useRef<ChimeAudio | null>(null);
  useLayoutEffect(() => {
    const created = createRunningTimerChimeAudio(accountId, { onError });
    audio.current = created;
    created.activate();
    const hide = () => created.dispose();
    const show = () => created.activate();
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    return () => {
      created.dispose();
      audio.current = null;
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
    };
  }, [accountId, onError]);
  return audio;
}

/** Asks the audio owner for one chime each time the bar total passes another multiple of the interval. */
function AccountChime({ accountId }: { accountId: number }) {
  const { data: prefs } = usePreferences();
  const { data: state } = useTimerState();
  const [blocked, setBlocked] = useState(false);
  const audio = useChimeAudio(accountId, setBlocked);

  const enabled = Boolean(prefs?.running_timer_chime_enabled);
  const minutes = prefs?.running_timer_chime_minutes ?? 15;
  const timer = useMemo(() => chimeTimer(state), [state]);
  const identity = timer?.identity ?? null;
  const playable = enabled && Boolean(timer?.qualifies);
  // Checked every second on the server's clock, but this re-renders only when the index changes.
  // The index ignores qualification, so a pause keeps the baseline that the resume continues from.
  const index = useClockSelector(
    1000,
    useCallback(
      now => (timer ? chimeIndex(timer.barSeconds(serverNow(now, getClockOffset()).getTime()), minutes, true) : 0),
      [timer, minutes],
    ),
  );
  const heard = useRef<ChimeReading | null>(null);

  // A new timer or interval is a new baseline, so a blocked chime of the old one must not play on Enable sound.
  useEffect(() => () => audio.current?.drop(), [audio, identity, minutes]);

  useEffect(() => {
    const owner = audio.current;
    owner?.setQualifying(playable);
    const next = nextChime(heard.current, identity === null ? null : { identity, index, minutes }, playable);
    heard.current = next.heard;
    if (next.play !== null && identity !== null) owner?.play(chimeKey(identity, next.play, minutes));
  }, [audio, identity, index, minutes, playable]);

  if (!blocked || !playable) return null;
  return (
    <div className="timer-reminder" role="status" aria-label={t('timer.chimeBlockedLabel')}>
      <span>{t('timer.chimeBlockedText')}</span>
      <div className="inline-controls">
        <button
          type="button"
          className="button button-ghost"
          onClick={() => {
            // unlock() must run inside the click to count as user activation.
            audio.current?.unlock();
            audio.current?.retry();
          }}
        >
          {t('timer.chimeEnableSound')}
        </button>
      </div>
    </div>
  );
}
