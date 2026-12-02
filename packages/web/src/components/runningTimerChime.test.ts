import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chimeIndex, chimeKey, chimeTimer, nextChime, type ChimeReading } from './runningTimerChime.ts';
import type { TimeEntry, TimerPause, TimerPomodoro } from '@tokkl/types';

const T0 = Date.parse('2026-12-02T10:00:00Z');
const minutes = (n: number) => n * 60_000;

function entry(id: number, startMs: number): TimeEntry {
  return {
    id,
    workspace_id: 1,
    project_id: 4,
    task_id: 9,
    billable: true,
    start: new Date(startMs).toISOString(),
    stop: null,
    duration: -1,
    description: 'Write the spec',
    tags: ['docs'],
    tag_ids: [2],
    at: new Date(startMs).toISOString(),
    server_deleted_at: null,
    all_day: false,
  };
}

function pause(overrides: Partial<TimerPause> = {}): TimerPause {
  return {
    paused: true,
    seconds: 600,
    workspace_id: 1,
    description: 'Write the spec',
    project_id: 4,
    task_id: 9,
    tag_ids: [2],
    tags: ['docs'],
    billable: true,
    clone_entry_id: null,
    ...overrides,
  };
}

test('the index is the last threshold reached, and one index however far the clock jumps', () => {
  assert.equal(chimeIndex(0, 15, true), 0);
  assert.equal(chimeIndex(899, 15, true), 0);
  assert.equal(chimeIndex(900, 15, true), 1);
  assert.equal(chimeIndex(1799, 15, true), 1);
  assert.equal(chimeIndex(3700, 15, true), 4);
});

test('a timer that does not qualify, or an interval that is not a positive number, reaches no chime', () => {
  assert.equal(chimeIndex(3700, 15, false), 0);
  for (const bad of [0, -15, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(chimeIndex(3700, bad, true), 0);
});

test('an idle timer has no chime timer', () => {
  assert.equal(chimeTimer(undefined), null);
  assert.equal(chimeTimer({ running_entry: null, pause: null, pomodoro: null }), null);
});

test('a running entry qualifies with its own time and an id:start identity', () => {
  const running = entry(7, T0);
  const timer = chimeTimer({ running_entry: running, pause: null, pomodoro: null });
  assert.ok(timer);
  assert.equal(timer.identity, `7:${running.start}`);
  assert.equal(timer.qualifies, true);
  assert.equal(chimeIndex(timer.barSeconds(T0 + minutes(31)), 15, timer.qualifies), 2);
  assert.equal(chimeKey(timer.identity, 2, 15), `7:${running.start}#15#2`);
});

test('a Pomodoro session never qualifies', () => {
  const pomodoro = {} as TimerPomodoro;
  const timer = chimeTimer({ running_entry: entry(7, T0), pause: null, pomodoro });
  assert.ok(timer);
  assert.equal(timer.qualifies, false);
  assert.equal(chimeIndex(timer.barSeconds(T0 + minutes(60)), 15, timer.qualifies), 0);
});

test('a pause chain counts its total, does not qualify while paused, and keeps its identity across a resume', () => {
  const paused = chimeTimer({ running_entry: null, pause: pause({ seconds: 840 }), pomodoro: null });
  assert.ok(paused);
  assert.equal(paused.qualifies, false);
  assert.equal(paused.barSeconds(T0 + minutes(90)), 840);
  assert.equal(chimeIndex(paused.barSeconds(T0 + minutes(90)), 15, paused.qualifies), 0);

  const clone = entry(8, T0);
  const resumed = chimeTimer({
    running_entry: clone,
    pause: pause({ paused: false, seconds: 840, clone_entry_id: 8 }),
    pomodoro: null,
  });
  assert.ok(resumed);
  assert.equal(resumed.qualifies, true);
  assert.equal(resumed.identity, paused.identity);
  assert.equal(resumed.barSeconds(T0 + minutes(1)), 900);
  assert.equal(chimeIndex(resumed.barSeconds(T0 + minutes(1)), 15, resumed.qualifies), 1);

  const secondResume = chimeTimer({
    running_entry: entry(9, T0 + minutes(30)),
    pause: pause({ paused: false, seconds: 1500, clone_entry_id: 9 }),
    pomodoro: null,
  });
  assert.equal(secondResume?.identity, paused.identity);
});

test('a running entry that is not the chain clone keeps its own identity and time', () => {
  const other = entry(11, T0);
  const timer = chimeTimer({
    running_entry: other,
    pause: pause({ paused: false, seconds: 840, clone_entry_id: 8 }),
    pomodoro: null,
  });
  assert.equal(timer?.identity, `11:${other.start}`);
  assert.equal(timer?.barSeconds(T0 + minutes(1)), 60);
});

/** Feeds readings in order and returns the indexes that play. */
function plays(readings: ReadonlyArray<{ reading: ChimeReading | null; playable: boolean }>): number[] {
  let heard: ChimeReading | null = null;
  const played: number[] = [];
  for (const { reading, playable } of readings) {
    const next = nextChime(heard, reading, playable);
    heard = next.heard;
    if (next.play !== null) played.push(next.play);
  }
  return played;
}

const at = (identity: string, index: number, minutes = 15) => ({ identity, index, minutes });

test('the first reading is a baseline, even mid-cycle, and plays nothing', () => {
  assert.deepEqual(nextChime(null, at('7:a', 3), true), { heard: at('7:a', 3), play: null });
});

test('a higher index of the same timer plays once, and the same index again does not', () => {
  assert.deepEqual(
    plays([
      { reading: at('7:a', 1), playable: true },
      { reading: at('7:a', 2), playable: true },
    ]),
    [2],
  );
  assert.deepEqual(
    plays([
      { reading: at('7:a', 1), playable: true },
      { reading: at('7:a', 2), playable: true },
      { reading: at('7:a', 2), playable: true },
    ]),
    [2],
  );
});

test('a pause and a resume of the same chain play at the next multiple, not at the resume', () => {
  // The bar shows 14 minutes when paused (a new chain identity), 14 again at resume, then 15.
  const running = (() => {
    const timer = chimeTimer({ running_entry: entry(7, T0), pause: null, pomodoro: null });
    assert.ok(timer);
    return timer;
  })();
  const paused = chimeTimer({ running_entry: null, pause: pause({ seconds: 840 }), pomodoro: null });
  const clone = entry(8, T0 + minutes(30));
  const resumed = chimeTimer({
    running_entry: clone,
    pause: pause({ paused: false, seconds: 840, clone_entry_id: 8 }),
    pomodoro: null,
  });
  assert.ok(paused && resumed);
  const read = (timer: typeof running, now: number) => ({
    reading: at(timer.identity, chimeIndex(timer.barSeconds(now), 15, true)),
    playable: timer.qualifies,
  });
  assert.deepEqual(
    plays([
      read(running, T0 + minutes(14)),
      read(paused, T0 + minutes(20)),
      read(resumed, T0 + minutes(30)),
      read(resumed, T0 + minutes(30.5)),
      read(resumed, T0 + minutes(31)),
      read(resumed, T0 + minutes(32)),
    ]),
    [1],
  );
});

test('a new timer identity is a new baseline and plays nothing', () => {
  assert.deepEqual(
    plays([
      { reading: at('7:a', 1), playable: true },
      { reading: at('8:b', 4), playable: true },
    ]),
    [],
  );
});

test('a change of interval is a new baseline and plays nothing', () => {
  assert.deepEqual(
    plays([
      { reading: at('7:a', 1, 15), playable: true },
      { reading: at('7:a', 6, 5), playable: true },
      { reading: at('7:a', 7, 5), playable: true },
    ]),
    [7],
  );
});

test('an index reached while the chime cannot play is heard silently, so turning it on later does not catch up', () => {
  assert.deepEqual(
    plays([
      { reading: at('7:a', 1), playable: true },
      { reading: at('7:a', 2), playable: false },
      { reading: at('7:a', 2), playable: true },
      { reading: at('7:a', 3), playable: true },
    ]),
    [3],
  );
});

test('an idle timer clears the baseline', () => {
  assert.deepEqual(nextChime(at('7:a', 2), null, true), { heard: null, play: null });
});
