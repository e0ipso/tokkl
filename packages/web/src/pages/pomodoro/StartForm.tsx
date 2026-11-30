import { useRef, useState } from 'react';
import type { PomodoroLimits, Preferences, TimeEntry } from '@tokkl/types';
import { EntryFields } from '../../components/EntryFields.tsx';
import { Icon } from '../../components/Icon.tsx';
import { LengthStepper, LengthStepperGrid } from '../../components/LengthStepper.tsx';
import { stepperStatus } from '../../components/lengthStepper.ts';
import { usePomodoroSession } from '../../components/PomodoroSessionProvider.tsx';
import { POMODORO_FIELDS } from '../../components/pomodoroFields.ts';
import { EMPTY_DRAFT, type EntryDraft } from '../../components/useEntryFields.ts';
import { CyclePips, PomodoroDial } from './PomodoroDial.tsx';
import { lengthText, sessionConfig, type LengthEdits, type LengthKey } from './sessionLengths.ts';
import { t } from '../../i18n/messages.ts';

function validLength(
  edits: LengthEdits,
  preferences: Preferences,
  limits: PomodoroLimits,
  key: LengthKey,
): number | null {
  const field = POMODORO_FIELDS.find(item => item.key === key)!;
  const text = lengthText(edits, preferences, limits, field);
  return stepperStatus(text, limits[field.limit]) === 'valid' ? Number(text.trim()) : null;
}

/** The lengths apply to this session only, within the server's `limits`. */
export function StartForm({
  preferences,
  limits,
  recentEntries,
}: {
  preferences: Preferences;
  limits: PomodoroLimits;
  recentEntries: TimeEntry[];
}) {
  const { start, busy, unlockAudio } = usePomodoroSession();
  const [lengthEdits, setLengthEdits] = useState<LengthEdits>({});
  const [draft, setDraft] = useState<EntryDraft>(EMPTY_DRAFT);
  const inputs = useRef(new Map<LengthKey, HTMLInputElement>());
  const form = useRef<HTMLFormElement>(null);

  const workMinutes = validLength(lengthEdits, preferences, limits, 'workMinutes');
  const shortRestMinutes = validLength(lengthEdits, preferences, limits, 'shortRestMinutes');
  const longRestMinutes = validLength(lengthEdits, preferences, limits, 'longRestMinutes');
  const longRestEvery = validLength(lengthEdits, preferences, limits, 'longRestEvery');

  const previewClock = workMinutes !== null ? `${workMinutes}:00` : '--:--';
  const rhythm =
    workMinutes !== null && shortRestMinutes !== null && longRestMinutes !== null
      ? t('pomodoro.rhythmSummary', {
          work: workMinutes,
          shortRest: shortRestMinutes,
          longRest: longRestMinutes,
          unit: t('pomodoro.unitMinutes'),
        })
      : null;

  const startSession = () => {
    if (busy) return;
    const lengths = sessionConfig(lengthEdits, preferences, limits);
    // The cards already show which lengths are out of range; Start moves focus to the first one.
    if ('invalid' in lengths) {
      inputs.current.get(lengths.invalid)?.focus();
      return;
    }
    unlockAudio();
    void start(lengths.config, draft);
  };

  return (
    <form
      ref={form}
      className="pomodoro-session"
      aria-label={t('pomodoro.startLabel')}
      noValidate
      onSubmit={event => {
        event.preventDefault();
        startSession();
      }}
    >
      <div className="card pomodoro-hero" data-phase="idle">
        <div className="pomodoro-stage-header">
          <div className="pomodoro-phase-meta">
            <div className="pomodoro-phase-badge" data-phase="idle">
              <Icon name="tomato" size={16} />
              <h2>{t('pomodoro.startHeading')}</h2>
            </div>
            {rhythm ? <span className="pomodoro-rhythm">{rhythm}</span> : null}
          </div>
          <CyclePips total={longRestEvery ?? limits.long_rest_every.default} current={0} completed={0} kind="idle" />
        </div>
        <div className="pomodoro-stage-body">
          <PomodoroDial timeText={previewClock} caption={t('pomodoro.phaseWork')} progress={1} tone="idle" />
          <div className="pomodoro-actions">
            <button type="submit" className="button button-primary pomodoro-cta pomodoro-start-cta" disabled={busy}>
              <Icon name="play" size={18} />
              {t('pomodoro.start')}
            </button>
          </div>
        </div>
      </div>

      <div className="card pomodoro-details">
        <fieldset className="pomodoro-entry-fields">
          <legend>{t('pomodoro.entryDetails')}</legend>
          <div className="pomodoro-entry-row">
            <EntryFields
              draft={draft}
              recentEntries={recentEntries}
              placeholder={t('pomodoro.startPlaceholder')}
              onType={description => setDraft(current => ({ ...current, description }))}
              onEdit={changes => setDraft(current => ({ ...current, ...changes }))}
              onDescriptionBlur={() => {}}
              onEnter={() => form.current?.requestSubmit()}
            />
          </div>
        </fieldset>
      </div>

      <div className="card pomodoro-lengths">
        <div className="pomodoro-lengths-head">
          <h3 className="pomodoro-lengths-title">{t('pomodoro.sessionLengths')}</h3>
          <p className="hint">{t('pomodoro.startHint')}</p>
        </div>
        <LengthStepperGrid>
          {POMODORO_FIELDS.map(field => (
            <LengthStepper
              key={field.key}
              label={t(field.label)}
              unit={t(field.unit)}
              spokenUnit={t(field.spokenUnit)}
              range={limits[field.limit]}
              value={lengthText(lengthEdits, preferences, limits, field)}
              onChange={text => setLengthEdits(current => ({ ...current, [field.key]: text }))}
              inputProps={{
                ref: element => {
                  if (element) inputs.current.set(field.key, element);
                  else inputs.current.delete(field.key);
                },
              }}
            />
          ))}
        </LengthStepperGrid>
      </div>
    </form>
  );
}
