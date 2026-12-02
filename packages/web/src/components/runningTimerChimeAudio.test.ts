import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chimeKey } from './runningTimerChime.ts';
import { createRunningTimerChimeAudio, isNewChime } from './runningTimerChimeAudio.ts';

/** A chain identity, which can contain `#` through its description. */
const CHAIN = 'chain:[1,4,9,true,[2],"Fix #12"]';
const ACCOUNT = 7;

class FakeAudio {
  static blockNew = false;
  /** play() waits for `loading.start()`, as while the browser fetches the media. */
  static deferPlay = false;
  static plays: Array<{ src: string; loop: boolean; volume: number; currentTime: number }> = [];
  static elements: FakeAudio[] = [];
  src: string;
  preload = '';
  loop = true;
  volume = 0.5;
  currentTime = 3;
  paused = true;
  blocked = FakeAudio.blockNew;
  loading: { start: () => void; abort: () => void } | null = null;
  constructor(src = '') {
    this.src = src;
    FakeAudio.elements.push(this);
  }
  play() {
    if (this.blocked) return Promise.reject(new DOMException('Autoplay is blocked.', 'NotAllowedError'));
    const played = { src: this.src, loop: this.loop, volume: this.volume, currentTime: this.currentTime };
    this.paused = false;
    if (!FakeAudio.deferPlay) {
      FakeAudio.plays.push(played);
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      this.loading = {
        start: () => {
          this.loading = null;
          FakeAudio.plays.push(played);
          resolve();
        },
        abort: () => {
          this.loading = null;
          reject(new DOMException('The play() request was interrupted by a call to pause().', 'AbortError'));
        },
      };
    });
  }
  /** As in a browser, it also rejects a play() that has not started. */
  pause() {
    this.paused = true;
    this.loading?.abort();
  }
}

class FakeChannel {
  static open: FakeChannel[] = [];
  /** When set, messages wait here until the test delivers them. */
  static held: Array<() => void> | null = null;
  name: string;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor(name: string) {
    this.name = name;
    FakeChannel.open.push(this);
  }
  postMessage(data: unknown) {
    for (const other of FakeChannel.open) {
      if (other === this || other.name !== this.name) continue;
      const deliver = () => other.onmessage?.({ data });
      if (FakeChannel.held) FakeChannel.held.push(deliver);
      else queueMicrotask(deliver);
    }
  }
  close() {
    FakeChannel.open = FakeChannel.open.filter(other => other !== this);
  }
}

/** One exclusive lock, granted in request order; an aborted request leaves the queue. */
function fakeLocks() {
  const names: string[] = [];
  const queue: Array<() => void> = [];
  let held = false;
  const next = () => {
    if (!held) queue.shift()?.();
  };
  const request = (name: string, options: { signal: AbortSignal }, callback: () => unknown) => {
    names.push(name);
    return new Promise((resolve, reject) => {
      const grant = () => {
        held = true;
        void Promise.resolve()
          .then(callback)
          .then(resolve, reject)
          .finally(() => {
            held = false;
            next();
          });
      };
      queue.push(grant);
      options.signal.addEventListener('abort', () => {
        const at = queue.indexOf(grant);
        if (at < 0) return;
        queue.splice(at, 1);
        reject(options.signal.reason);
      });
      next();
    });
  };
  return { names, request };
}

/** The origin's localStorage, shared by every tab. */
function fakeStorage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

function setup({ locks = true } = {}) {
  FakeAudio.blockNew = false;
  FakeAudio.deferPlay = false;
  FakeAudio.plays = [];
  FakeAudio.elements = [];
  FakeChannel.open = [];
  FakeChannel.held = null;
  const lockManager = fakeLocks();
  Object.defineProperty(globalThis, 'navigator', {
    value: locks ? { locks: lockManager } : {},
    configurable: true,
  });
  Object.assign(globalThis, {
    Audio: FakeAudio,
    BroadcastChannel: FakeChannel,
    window: { localStorage: fakeStorage() },
  });
  return lockManager;
}

/** A tab that runs a qualifying timer, with the blocked reports it received. */
function tab() {
  const errors: boolean[] = [];
  const owner = createRunningTimerChimeAudio(ACCOUNT, { onError: blocked => errors.push(blocked) });
  owner.activate();
  owner.setQualifying(true);
  return { owner, errors };
}

const audible = () => FakeAudio.plays.filter(play => play.volume > 0);
const settle = () => new Promise(resolve => setImmediate(resolve));

test('a chime is new unless the last heard key names it or a later chime of the same timer', () => {
  assert.equal(isNewChime(null, chimeKey(CHAIN, 1, 15)), true);
  assert.equal(isNewChime(chimeKey(CHAIN, 2, 15), chimeKey(CHAIN, 2, 15)), false);
  assert.equal(isNewChime(chimeKey(CHAIN, 2, 15), chimeKey(CHAIN, 1, 15)), false);
  assert.equal(isNewChime(chimeKey(CHAIN, 2, 15), chimeKey(CHAIN, 3, 15)), true);
  assert.equal(isNewChime(chimeKey(CHAIN, 9, 15), chimeKey(CHAIN, 10, 15)), true, 'indexes compare as numbers');
  assert.equal(isNewChime(chimeKey(CHAIN, 4, 15), chimeKey('41:2026-12-02T10:00:00.000Z', 1, 15)), true);
});

test('only the lock holder plays a chime, and a tab that takes over the lock does not replay it', async () => {
  const locks = setup();
  const first = tab();
  const second = tab();
  first.owner.play(chimeKey(CHAIN, 1, 15));
  second.owner.play(chimeKey(CHAIN, 1, 15));
  await settle();
  assert.deepEqual(audible(), [{ src: '/sounds/running-timer-chime.wav', loop: false, volume: 1, currentTime: 0 }]);
  assert.deepEqual(new Set(locks.names), new Set(['tokkl.timerChime.7']));
  assert.deepEqual(new Set(FakeChannel.open.map(channel => channel.name)), new Set(['tokkl.timerChime.7']));

  first.owner.dispose();
  await settle();
  second.owner.play(chimeKey(CHAIN, 1, 15));
  await settle();
  assert.equal(audible().length, 1, 'the new holder heard chime 1 from the old one');

  second.owner.play(chimeKey(CHAIN, 2, 15));
  await settle();
  assert.equal(audible().length, 2);
  assert.equal([...first.errors, ...second.errors].includes(true), false, 'no tab reported blocked audio');
});

test('a later chain with the same identity chimes from 1 again once every tab saw it stop', async () => {
  setup();
  const first = tab();
  const second = tab();
  first.owner.play(chimeKey(CHAIN, 3, 15));
  await settle();
  first.owner.play(chimeKey(CHAIN, 1, 15));
  second.owner.play(chimeKey(CHAIN, 1, 15));
  await settle();
  assert.equal(audible().length, 1, 'while qualifying, an earlier chime of the same timer never plays');

  // Every chain starts paused, so each tab stops qualifying between two chains.
  first.owner.setQualifying(false);
  second.owner.setQualifying(false);
  second.owner.setQualifying(true);
  first.owner.setQualifying(true);
  first.owner.play(chimeKey(CHAIN, 1, 15));
  second.owner.play(chimeKey(CHAIN, 1, 15));
  await settle();
  assert.equal(audible().length, 2, 'the new holder forgot chime 3, which it only heard from the other tab');
});

test('a blocked chime is reported, and Enable sound primes the element and plays it', async () => {
  setup();
  FakeAudio.blockNew = true;
  const only = tab();
  only.owner.play(chimeKey(CHAIN, 1, 15));
  await settle();
  assert.equal(audible().length, 0);
  assert.deepEqual(only.errors, [true]);

  // The Enable sound click is a gesture, so the browser allows audio from now on.
  for (const element of FakeAudio.elements) element.blocked = false;
  only.owner.unlock();
  only.owner.retry();
  await settle();
  assert.deepEqual(
    FakeAudio.plays.map(play => play.volume),
    [0, 1],
    'the gesture primes the element silently before the chime',
  );
  assert.equal(FakeAudio.elements.length, 1, 'one element, so the priming carries over to the chime');
  assert.equal(only.errors.at(-1), false);
});

test('a blocked holder hands the lock over, and another tab that plays the chime clears its report', async () => {
  setup();
  const blocked = tab();
  const allowed = tab();
  // unlock() creates each tab's element now; the browser refuses audio only in the first tab.
  FakeAudio.blockNew = true;
  blocked.owner.unlock();
  FakeAudio.blockNew = false;
  allowed.owner.unlock();
  blocked.owner.play(chimeKey(CHAIN, 1, 15));
  allowed.owner.play(chimeKey(CHAIN, 1, 15));
  await settle();
  assert.equal(audible().length, 1);
  assert.deepEqual(blocked.errors, [true, false]);
  assert.deepEqual(allowed.errors, [false]);
});

test('without Web Locks no tab plays, and the chime is reported as blocked', async () => {
  setup({ locks: false });
  const only = tab();
  only.owner.play(chimeKey(CHAIN, 1, 15));
  await settle();
  assert.equal(audible().length, 0);
  assert.equal(only.errors.at(-1), true);
});

test('a new interval chimes at its own indexes, though the old interval already played them', async () => {
  setup();
  const only = tab();
  only.owner.play(chimeKey(CHAIN, 1, 15));
  await settle();
  only.owner.play(chimeKey(CHAIN, 2, 15));
  await settle();
  // At 31 minutes the interval becomes 30, so the chime at 60 minutes is index 2 again.
  only.owner.play(chimeKey(CHAIN, 2, 30));
  await settle();
  assert.equal(audible().length, 3);
});

test('a blocked chime of a replaced timer is dropped, so Enable sound does not play it', async () => {
  setup();
  FakeAudio.blockNew = true;
  const only = tab();
  only.owner.play(chimeKey(CHAIN, 1, 15));
  await settle();
  assert.deepEqual(only.errors, [true]);

  // The component drops it when the timer or the interval changes and the timer still qualifies.
  only.owner.drop();
  assert.equal(only.errors.at(-1), false, 'the banner hides');
  for (const element of FakeAudio.elements) element.blocked = false;
  only.owner.unlock();
  only.owner.retry();
  await settle();
  assert.equal(audible().length, 0);
});

test('a tab that takes the lock before the played message arrives does not replay the chime', async () => {
  setup();
  FakeChannel.held = [];
  const first = tab();
  const second = tab();
  first.owner.play(chimeKey(CHAIN, 1, 15));
  second.owner.play(chimeKey(CHAIN, 1, 15));
  await settle();
  assert.equal(audible().length, 1);
  const record = window.localStorage.getItem('tokkl.timerChime.7.played');
  assert.equal(record?.includes('Fix'), false, 'storage outlives logout, so it keeps no description');

  first.owner.dispose();
  await settle();
  for (const deliver of FakeChannel.held.splice(0)) deliver();
  await settle();
  assert.equal(audible().length, 1, 'the old holder recorded the chime before it released the lock');

  second.owner.play(chimeKey(CHAIN, 2, 15));
  await settle();
  assert.equal(audible().length, 2);
});

test('a played record left by a closed browser does not hide a later chain with the same identity', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  setup();
  const closed = tab();
  closed.owner.play(chimeKey(CHAIN, 3, 15));
  await settle();
  closed.owner.dispose();

  // No tab saw that chain stop. A later chain needs at least the shortest interval to reach a chime.
  t.mock.timers.tick(5 * 60_000);
  const later = tab();
  later.owner.play(chimeKey(CHAIN, 1, 15));
  await settle();
  assert.equal(audible().length, 2);
});

test('a pause while the chime loads stops it, so it never starts during the pause', async () => {
  setup();
  FakeAudio.deferPlay = true;
  const only = tab();
  only.owner.play(chimeKey(CHAIN, 1, 15));
  await settle();
  const element = FakeAudio.elements[0];
  assert.ok(element?.loading, 'play() waits for the media');

  only.owner.setQualifying(false);
  element.loading?.start();
  await settle();
  assert.equal(audible().length, 0);
  assert.equal(element.paused, true);
  assert.equal(only.errors.includes(true), false, 'a pause is not reported as blocked');
});

test('a chime that finishes loading after its page hid stops at once and is not recorded', async () => {
  setup();
  FakeAudio.deferPlay = true;
  const hidden = tab();
  hidden.owner.play(chimeKey(CHAIN, 1, 15));
  await settle();
  const element = FakeAudio.elements[0];
  hidden.owner.dispose();
  element?.loading?.start();
  await settle();
  assert.equal(element?.paused, true);

  FakeAudio.deferPlay = false;
  const other = tab();
  other.owner.play(chimeKey(CHAIN, 1, 15));
  await settle();
  assert.equal(audible().length, 2, 'the next holder plays the chime the hidden page cut off');
});
