import type { TimerPause, TimerState } from '@tokkl/types';
import { barSeconds } from './pauseView.ts';

/** No React or DOM, so node:test can load it. The caller supplies the server time. */

export interface ChimeTimer {
  /** A new identity restarts the cycle. */
  identity: string;
  /** An entry runs, the chain is not paused, and no Pomodoro session exists. */
  qualifies: boolean;
  barSeconds(serverNowMs: number): number;
}

/** The highest k ≥ 1 with barSeconds ≥ k·minutes·60, or 0. A late check gives one index, never a burst. */
export function chimeIndex(seconds: number, minutes: number, qualifies: boolean): number {
  if (!qualifies || !Number.isFinite(minutes) || minutes <= 0) return 0;
  return Math.max(0, Math.floor(seconds / (minutes * 60)));
}

/** The interval is part of the timer, so indexes played under an old interval do not hide the new ones. */
export function chimeKey(identity: string, index: number, minutes: number): string {
  return `${identity}#${minutes}#${index}`;
}

/**
 * TimerPause has no id, so the chain is named by the fields every resumed clone copies.
 * They stay the same across a resume; its `seconds` and `clone_entry_id` do not.
 */
function chainIdentity(pause: TimerPause): string {
  const { workspace_id, project_id, task_id, billable, tag_ids, description } = pause;
  return `chain:${JSON.stringify([workspace_id, project_id, task_id, billable, tag_ids, description])}`;
}

/** Null when idle. The chain names the timer only while it is the one the bar counts. */
export function chimeTimer(
  timer: Pick<TimerState, 'running_entry' | 'pause' | 'pomodoro'> | undefined,
): ChimeTimer | null {
  const running = timer?.running_entry ?? null;
  const pause = timer?.pause ?? null;
  const chainCounts = pause !== null && (running ? pause.clone_entry_id === running.id : pause.paused);
  const identity = chainCounts ? chainIdentity(pause) : running ? `${running.id}:${running.start}` : null;
  if (identity === null) return null;
  return {
    identity,
    qualifies: running !== null && timer?.pomodoro === null,
    barSeconds: serverNowMs => barSeconds(running, pause, serverNowMs),
  };
}

/**
 * What the clock shows for the current timer. `index` is the bar total's index whether or not the timer
 * qualifies (`chimeIndex(seconds, minutes, true)`), so a pause does not lower the baseline.
 */
export interface ChimeReading {
  identity: string;
  index: number;
  minutes: number;
}

/**
 * A new timer or interval is a baseline: it is heard and plays nothing. A higher index is heard always,
 * and plays only when `playable`, so a chime missed while the timer could not play is never caught up.
 */
export function nextChime(
  heard: ChimeReading | null,
  reading: ChimeReading | null,
  playable: boolean,
): { heard: ChimeReading | null; play: number | null } {
  if (reading === null) return { heard: null, play: null };
  if (heard === null || heard.identity !== reading.identity || heard.minutes !== reading.minutes) {
    return { heard: reading, play: null };
  }
  if (reading.index <= heard.index) return { heard, play: null };
  return { heard: reading, play: playable ? reading.index : null };
}
