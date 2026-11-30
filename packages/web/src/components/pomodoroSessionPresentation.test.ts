import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countdown, createDiscardNotices, phaseProgress, sessionTitle } from './pomodoroSessionPresentation.ts';
import { POMODORO, timerState } from '../testFixtures.ts';

const pomodoro = POMODORO;

const state = (revision: number, discarded: number | null) =>
  timerState(revision, {
    discarded_pomodoro:
      discarded === null
        ? null
        : { entry_id: discarded, start: '2026-10-27T10:00:00.000Z', stop: '2026-10-27T10:00:00.000Z' },
  });

test('the countdown rounds remaining time up and overtime down, to whole seconds', () => {
  const end = pomodoro.phase.planned_end;
  assert.deepEqual(countdown(end, new Date('2026-10-27T10:00:00.000Z')), { overtime: false, seconds: 1500 });
  assert.deepEqual(countdown(end, new Date('2026-10-27T10:24:59.001Z')), { overtime: false, seconds: 1 });
  assert.deepEqual(countdown(end, new Date('2026-10-27T10:25:00.000Z')), { overtime: false, seconds: 0 });
  assert.deepEqual(countdown(end, new Date('2026-10-27T10:25:00.999Z')), { overtime: true, seconds: 0 });
  assert.deepEqual(countdown(end, new Date('2026-10-27T10:26:05.500Z')), { overtime: true, seconds: 65 });
});

test('phaseProgress drains from 1 to 0 across the phase and holds 1 in overtime', () => {
  const { start, planned_end: end } = pomodoro.phase;
  assert.equal(phaseProgress(start, end, new Date('2026-10-27T09:59:00.000Z')), 1);
  assert.equal(phaseProgress(start, end, new Date('2026-10-27T10:00:00.000Z')), 1);
  assert.equal(phaseProgress(start, end, new Date('2026-10-27T10:12:30.000Z')), 0.5);
  assert.equal(phaseProgress(start, end, new Date('2026-10-27T10:25:00.000Z')), 0);
  assert.equal(phaseProgress(start, end, new Date('2026-10-27T10:25:01.000Z')), 1);
  assert.equal(phaseProgress(end, end, new Date(end)), 0);
});

test('the title shows the phase and its countdown from the server planned end', () => {
  assert.equal(sessionTitle(pomodoro, new Date('2026-10-27T10:00:01.000Z')), 'Work · 24:59 · Tokkl');
  const rest = { ...pomodoro, phase: { ...pomodoro.phase, kind: 'shortRest' as const } };
  assert.equal(sessionTitle(rest, new Date('2026-10-27T10:26:05.000Z')), 'Short rest · +1:05 overtime · Tokkl');
});

test('a discarded pomodoro is announced once, and one already there when the tab loads is not', () => {
  const notices = createDiscardNotices();
  assert.equal(notices(state(4, 70)), false, 'the first state only records what was already discarded');
  assert.equal(notices(state(5, null)), false);
  assert.equal(notices(state(6, 71)), true);
  assert.equal(notices(state(6, 71)), false, 'the same state again, from the stream or a poll');
  assert.equal(notices(state(7, null)), false);
  assert.equal(notices(state(8, 72)), true);
});

test('a discard in the first state after a tab loaded with none is announced', () => {
  const notices = createDiscardNotices();
  assert.equal(notices(state(1, null)), false);
  assert.equal(notices(state(2, 9)), true);
});
