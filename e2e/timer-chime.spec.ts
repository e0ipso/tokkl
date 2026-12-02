import type { Locator, Page } from '@playwright/test';
import { describedError } from './admin-tests-helpers.ts';
import { expect, test } from './fixtures.ts';
import { login } from './helpers.ts';
import { RuntimeErrors } from './runtime-errors.ts';
import { settleTimerTraffic, TimerApi, watchTimerTraffic } from './timer-tests-helpers.ts';

// The page reads the chime index on the server's clock: Date.now() plus the offset taken with the latest state.
// `setFixedTime` freezes Date.now() and leaves the timers running, so between states the bar moves only when the
// test moves the clock, by exactly that much. A new state retakes the offset, so every move settles traffic first
// and checks the clock text. A page loaded mid-cycle takes its index as the baseline and plays nothing for it.

const MINUTE = 60_000;
const CHIME = '/sounds/running-timer-chime.wav';
const PHASE_ALARM = '/sounds/pomodoro-work-to-short-rest.wav';

declare global {
  interface Window {
    chimePlays: { src: string; volume: number; rejected: boolean }[];
    rejectChimePlay: boolean;
  }
}

/** Records every play() and settles it without sound; `reject` refuses it like an autoplay policy does. */
async function recordPlays(page: Page, reject = false) {
  await page.addInitScript(reject => {
    window.chimePlays = [];
    window.rejectChimePlay = reject;
    HTMLMediaElement.prototype.play = function () {
      const rejected = window.rejectChimePlay;
      window.chimePlays.push({ src: this.currentSrc || this.src, volume: this.volume, rejected });
      if (rejected) return Promise.reject(new DOMException('Blocked for chime test', 'NotAllowedError'));
      return Promise.resolve();
    };
  }, reject);
}

/** Audible plays that resolved. unlock() primes at volume 0, so it is not counted. */
const played = (page: Page, sound: string) =>
  page.evaluate(
    sound => window.chimePlays.filter(play => play.src.endsWith(sound) && play.volume > 0 && !play.rejected).length,
    sound,
  );

const refused = (page: Page) =>
  page.evaluate(sound => window.chimePlays.filter(play => play.src.endsWith(sound) && play.rejected).length, CHIME);

function seconds(clock: string): number {
  const [h, m, s] = clock.split(':').map(Number);
  return h! * 3600 + m! * 60 + s!;
}

function clockText(total: number): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${Math.floor(total / 3600)}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}

function bar(page: Page) {
  const timer = page.getByRole('region', { name: 'Timer', exact: true });
  return {
    pause: timer.getByRole('button', { name: 'Pause timer' }),
    resume: timer.getByRole('button', { name: 'Resume timer' }),
    stop: timer.getByRole('button', { name: 'Stop timer' }),
    runningClock: timer.getByRole('button', { name: /elapsed, edit start time$/ }),
    pausedClock: timer.getByRole('timer', { name: /elapsed, paused$/ }),
  };
}

const banner = (page: Page) => page.getByRole('status', { name: 'Running timer chime' });

async function shown(clock: Locator): Promise<number> {
  return seconds((await clock.textContent())!.trim());
}

async function moveClockBy(page: Page, ms: number) {
  await page.clock.setFixedTime((await page.evaluate(() => Date.now())) + ms);
}

/** Moves the page clock so `clock` shows `target` seconds. */
async function moveBarTo(page: Page, clock: Locator, target: number) {
  await settleTimerTraffic(page);
  await moveClockBy(page, (target - (await shown(clock))) * 1000);
  await expect(clock).toHaveText(clockText(target));
}

/** Longer than the one-second check, so a chime that should not play would have. */
async function expectNoChime(page: Page) {
  await page.waitForTimeout(1_500);
  expect(await played(page, CHIME)).toBe(0);
}

async function openTimer(page: Page, { reject = false } = {}) {
  await recordPlays(page, reject);
  await watchTimerTraffic(page);
  await page.clock.setFixedTime(Date.now());
  await login(page);
  return TimerApi.open(page);
}

/** Ten minutes of bar time: the page loads mid-cycle, so index 0 is its baseline. */
async function seedRunning(page: Page, api: TimerApi) {
  await api.startTimer({ description: 'Chiming work', start: new Date(Date.now() - 10 * MINUTE).toISOString() });
  await page.reload();
  await expect(bar(page).stop).toBeVisible();
  await settleTimerTraffic(page);
}

test('a running timer chimes at each 15 minutes of bar time, not a second before', async ({ page }) => {
  const api = await openTimer(page);
  await seedRunning(page, api);
  const clock = bar(page).runningClock;

  await moveBarTo(page, clock, 15 * 60 - 1);
  await expectNoChime(page);
  await moveBarTo(page, clock, 15 * 60);
  await expect.poll(() => played(page, CHIME)).toBe(1);

  await moveBarTo(page, clock, 30 * 60 - 1);
  await page.waitForTimeout(1_500);
  expect(await played(page, CHIME)).toBe(1);
  await moveBarTo(page, clock, 30 * 60);
  await expect.poll(() => played(page, CHIME)).toBe(2);
  await expect(banner(page)).toHaveCount(0);
});

test('a paused timer stays silent, and after Resume it chimes at the next multiple of the chain total', async ({
  page,
}) => {
  const api = await openTimer(page);
  await seedRunning(page, api);
  const ui = bar(page);

  await ui.pause.click();
  await expect(ui.resume).toBeVisible();
  await settleTimerTraffic(page);
  // Stopped entries snap to the resolution, so the total comes from the paused clock, not the seed.
  const total = await shown(ui.pausedClock);
  await moveClockBy(page, 30 * MINUTE);
  await expect(ui.pausedClock).toHaveText(clockText(total));
  await expectNoChime(page);

  await ui.resume.click();
  await expect(ui.pause).toBeVisible();
  const next = (Math.floor(total / (15 * 60)) + 1) * 15 * 60;
  await moveBarTo(page, ui.runningClock, next - 1);
  await expectNoChime(page);
  await moveBarTo(page, ui.runningClock, next);
  await expect.poll(() => played(page, CHIME)).toBe(1);
});

test('a Pomodoro session past 15 minutes of work sounds only its phase alarm', async ({ page }) => {
  await openTimer(page);
  await page.goto('/pomodoro');
  const form = page.getByRole('form', { name: 'Start a Pomodoro session' });
  await form.getByRole('spinbutton', { name: 'Work', exact: true }).fill('20');
  await form.getByLabel('Description').fill('Session work');
  await form.getByRole('button', { name: 'Start', exact: true }).click();
  const session = page.getByRole('region', { name: 'Running Pomodoro session' });
  await expect(session).toBeVisible();
  await settleTimerTraffic(page);

  await moveClockBy(page, 21 * MINUTE);
  await expect(session.getByRole('timer', { name: 'Overtime' })).toBeVisible();
  await expect.poll(() => played(page, PHASE_ALARM)).toBeGreaterThan(0);
  await expectNoChime(page);
  await expect(banner(page)).toHaveCount(0);
});

test('with two tabs of one account, only one tab plays the chime', async ({ page, context }, testInfo) => {
  const api = await openTimer(page);
  await seedRunning(page, api);
  const other = await context.newPage();
  const errors = new RuntimeErrors(other);
  await recordPlays(other);
  await watchTimerTraffic(other);
  await other.goto('/');
  await expect(bar(other).stop).toBeVisible();
  // The clock belongs to the context; this puts both tabs on one frozen time.
  await page.clock.setFixedTime(await page.evaluate(() => Date.now()));
  await settleTimerTraffic(page);
  await settleTimerTraffic(other);

  // Each tab took its offset from its own states, so their bars can differ by a few seconds.
  const behind = Math.min(await shown(bar(page).runningClock), await shown(bar(other).runningClock));
  await moveClockBy(page, (15 * 60 + 10 - behind) * 1000);
  for (const tab of [page, other])
    await expect.poll(() => shown(bar(tab).runningClock)).toBeGreaterThanOrEqual(15 * 60);
  await expect.poll(async () => (await played(page, CHIME)) + (await played(other, CHIME))).toBe(1);
  await page.waitForTimeout(1_500);
  expect([await played(page, CHIME), await played(other, CHIME)].sort()).toEqual([0, 1]);
  await errors.verify(testInfo);
});

test('a blocked chime shows Enable sound, which plays it and hides the banner', async ({ page }) => {
  const api = await openTimer(page, { reject: true });
  await seedRunning(page, api);

  await moveBarTo(page, bar(page).runningClock, 15 * 60);
  await expect(banner(page)).toBeVisible();
  await expect(banner(page)).toContainText('The browser blocked the running timer chime.');
  expect(await refused(page)).toBeGreaterThan(0);
  expect(await played(page, CHIME)).toBe(0);

  await page.evaluate(() => {
    window.rejectChimePlay = false;
  });
  await banner(page).getByRole('button', { name: 'Enable sound' }).click();
  await expect.poll(() => played(page, CHIME)).toBe(1);
  await expect(banner(page)).toHaveCount(0);
});

test('Preferences save the chime under Long-running timers and refuse an interval of 121 minutes', async ({
  page,
  runtimeErrors,
}) => {
  runtimeErrors.allowResponse({
    status: 400,
    method: 'POST',
    path: /^\/api\/v9\/me\/preferences$/,
    reason: 'a chime interval of 121 minutes is out of range',
  });
  await login(page);
  const api = await TimerApi.open(page);
  await page.goto('/settings/preferences');
  const card = page.getByRole('form', { name: 'Preferences' });
  const group = card.getByRole('group', { name: 'Long-running timers' });
  const enabled = group.getByRole('checkbox', { name: 'Play a chime while a timer runs' });
  const minutes = group.getByLabel('Chime every (minutes)');
  const save = card.getByRole('button', { name: 'Save', exact: true });
  await expect(enabled).toBeChecked();
  await expect(minutes).toHaveValue('15');

  await minutes.fill('30');
  await save.click();
  await expect(page.getByText('Preferences saved', { exact: true })).toBeVisible();
  expect((await api.preferences()).running_timer_chime_minutes).toBe(30);
  await page.reload();
  await expect(minutes).toHaveValue('30');

  await minutes.fill('121');
  await save.click();
  await expect(await describedError(minutes)).toHaveText(
    'Invalid running_timer_chime_minutes: expected an integer from 5 to 120',
  );
  expect((await api.preferences()).running_timer_chime_minutes).toBe(30);

  await minutes.fill('30');
  await enabled.uncheck();
  await save.click();
  await expect.poll(async () => (await api.preferences()).running_timer_chime_enabled).toBe(false);
});
