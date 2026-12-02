/** One-shot and same-origin, because the CSP is `default-src 'self'`. */
const CHIME = '/sounds/running-timer-chime.wav';

/** Keys are `<identity>#<index>`. A chain identity can contain `#`, so the index follows the last one. */
function parseKey(key: string) {
  const at = key.lastIndexOf('#');
  return { identity: key.slice(0, at), index: Number(key.slice(at + 1)) };
}

/** False when `lastHeard` names this chime or a later chime of the same timer. */
export function isNewChime(lastHeard: string | null, key: string): boolean {
  if (lastHeard === null) return true;
  const heard = parseKey(lastHeard);
  const next = parseKey(key);
  return heard.identity !== next.identity || next.index > heard.index;
}

interface Hold {
  held: boolean;
  release: () => void;
}

/**
 * One tab of the account plays each chime, under a Web Lock that it keeps while the timer qualifies.
 * Every tab records the last chime played in any tab, so a tab that takes the lock later does not replay it.
 */
export function createRunningTimerChimeAudio(accountId: number, options: { onError: (blocked: boolean) => void }) {
  const name = `tokkl.timerChime.${accountId}`;
  let audio: HTMLAudioElement | null = null;
  let priming: Promise<void> = Promise.resolve();
  let channel: BroadcastChannel | null = null;
  let hold: Hold | null = null;
  let active = false;
  let qualifying = false;
  let starting = false;
  let lastHeard: string | null = null;
  let pending: string | null = null;

  const element = () => {
    if (!audio) {
      audio = new Audio(CHIME);
      audio.preload = 'auto';
    }
    return audio;
  };

  /** Keeps `pending` new: a tab that gets the lock later plays it without checking again. */
  const heard = (key: string) => {
    if (isNewChime(lastHeard, key)) lastHeard = key;
    if (pending !== null && !isNewChime(lastHeard, pending)) pending = null;
  };

  const releaseLock = () => {
    const current = hold;
    hold = null;
    current?.release();
  };

  const flush = async () => {
    const current = hold;
    const key = pending;
    if (starting || !current?.held || key === null) return;
    starting = true;
    try {
      await priming;
      if (hold === current && pending === key) {
        const sound = element();
        sound.src = CHIME;
        sound.loop = false;
        sound.volume = 1;
        sound.currentTime = 0;
        // MDN: play() can reject under autoplay policy even after earlier interaction.
        // https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Autoplay
        await sound.play();
        heard(key);
        channel?.postMessage({ played: key });
        options.onError(false);
      }
    } catch {
      if (hold === current) {
        options.onError(true);
        // Another tab may be allowed to play. The key stays pending; play() or retry() queues again.
        releaseLock();
      }
      return;
    } finally {
      starting = false;
    }
    // A newer chime may have arrived while this one started.
    void flush();
  };

  const acquire = () => {
    if (!active || !qualifying || hold) return;
    if (!navigator.locks) {
      options.onError(true);
      return;
    }
    const abort = new AbortController();
    const current: Hold = { held: false, release: () => abort.abort() };
    hold = current;
    navigator.locks
      .request(name, { signal: abort.signal }, () => {
        if (hold !== current) return undefined;
        current.held = true;
        void flush();
        return new Promise<void>(resolve => {
          current.release = () => {
            current.held = false;
            resolve();
          };
        });
      })
      .catch(() => {
        if (hold !== current) return;
        hold = null;
        options.onError(true);
      });
  };

  return {
    /** Opens the channel and, while the timer qualifies, queues for the lock. Also undoes dispose(). */
    activate() {
      if (active) return;
      active = true;
      try {
        channel = new BroadcastChannel(name);
        channel.onmessage = (event: MessageEvent<unknown>) => {
          const played = (event.data as { played?: unknown } | null)?.played;
          if (typeof played !== 'string') return;
          heard(played);
          if (pending === null) options.onError(false);
          // A tab that gave up the lock after a blocked chime queues again for a handover.
          acquire();
        };
      } catch {
        /* Web Locks still keep one player; only the replay guard across tabs is lost. */
      }
      acquire();
    },
    /**
     * True queues for the lock and holds it. False releases it, drops a pending chime and forgets the last
     * heard key: chain identities can repeat, and every chain starts paused, so a later chain chimes from 1.
     */
    setQualifying(on: boolean) {
      if (on === qualifying) return;
      qualifying = on;
      if (on) {
        acquire();
        return;
      }
      releaseLock();
      pending = null;
      lastHeard = null;
      options.onError(false);
    },
    /** Plays chime `key` in the lock holder, unless any tab already played it or a later one. */
    play(key: string) {
      if (!active || !qualifying || !isNewChime(lastHeard, key)) return;
      pending = key;
      acquire();
      void flush();
    },
    /** Call synchronously in a click. It primes the element that plays the chime. */
    unlock() {
      if (starting || audio?.paused === false) return;
      try {
        const sound = element();
        sound.loop = false;
        sound.volume = 0;
        priming = Promise.resolve(sound.play()).then(
          () => sound.pause(),
          () => sound.pause(),
        );
      } catch {
        priming = Promise.resolve();
      }
    },
    /** Queues for the lock again and plays the last requested chime that no tab played. */
    retry() {
      options.onError(false);
      acquire();
      void flush();
    },
    /** For pagehide and unmount: releases the lock, drops a pending chime and closes the channel. */
    dispose() {
      active = false;
      releaseLock();
      pending = null;
      channel?.close();
      channel = null;
    },
  };
}
