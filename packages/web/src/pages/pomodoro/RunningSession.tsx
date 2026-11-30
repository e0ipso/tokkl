import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useCurrentEntry, useServerNow } from '../../api/timerHooks.ts';
import type { TimeEntry, TimerPomodoroPhase } from '@tokkl/types';
import { EntryFields, type EntryFieldsHandle } from '../../components/EntryFields.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Loading } from '../../components/PageState.tsx';
import { usePomodoroSession } from '../../components/PomodoroSessionProvider.tsx';
import { clock, countdown, phaseLabel, phaseProgress } from '../../components/pomodoroSessionPresentation.ts';
import { EMPTY_DRAFT, draftOf, draftSignature, type EntryDraft } from '../../components/useEntryFields.ts';
import { CyclePips, PomodoroDial } from './PomodoroDial.tsx';
import { useRunningEntryEdits } from './useRunningEntryEdits.ts';
import { t } from '../../i18n/messages.ts';

/** On the server's clock, then the overtime. The only part that ticks. */
function SessionCountdown({ phase }: { phase: TimerPomodoroPhase }) {
  const now = useServerNow(1000);
  const { overtime, seconds } = countdown(phase.planned_end, now);
  const progress = phaseProgress(phase.start, phase.planned_end, now);
  const label = overtime ? t('pomodoro.overtime') : t('pomodoro.timeRemaining');
  const tone = overtime ? 'overtime' : phase.kind === 'work' ? 'work' : 'rest';
  return (
    <PomodoroDial
      timeText={`${overtime ? '+' : ''}${clock(seconds)}`}
      caption={label}
      progress={progress}
      tone={tone}
      timerLabel={label}
    />
  );
}

export function RunningSession({ recentEntries }: { recentEntries: TimeEntry[] }) {
  const { session, phase, plannedEnd, transitionKind, busy, nextPhase, end } = usePomodoroSession();
  const { data: entry } = useCurrentEntry();
  const open = entry && session && entry.id === session.entry_id ? entry : null;
  const [draft, setDraft] = useState<EntryDraft>(open ? draftOf(open) : EMPTY_DRAFT);
  const fieldsRef = useRef<EntryFieldsHandle>(null);
  const edits = useRunningEntryEdits(session?.entry_id ?? null);

  // Follow the running entry, which another device or the next pomodoro may change, but keep a
  // description that is still being typed or waiting to save.
  const follow = useEffectEvent(() => {
    if (!open) return;
    const typing = (fieldsRef.current?.hasFocus() ?? false) || edits.pending();
    setDraft(previous => ({ ...draftOf(open), description: typing ? previous.description : open.description }));
  });
  const signature = open ? `${open.id}\u0002${draftSignature(open)}` : null;
  useEffect(() => follow(), [signature]);

  const settleThen = (action: () => Promise<void>) => () => {
    void edits.settle();
    void action();
  };

  if (!session || !phase || !plannedEnd || !transitionKind) return <Loading label={t('pomodoro.ending')} />;

  return (
    <section className="pomodoro-session" aria-label={t('pomodoro.runningLabel')}>
      <div className="card pomodoro-hero" data-phase={phase.kind}>
        <div className="pomodoro-stage-header">
          <div className="pomodoro-phase-meta" role="status">
            <div className="pomodoro-phase-badge" data-phase={phase.kind}>
              <span className="pomodoro-phase-dot" aria-hidden="true" />
              <h2>{phaseLabel(phase.kind)}</h2>
            </div>
            <p className="pomodoro-cycle-text">
              {t('pomodoro.pomodoroOf', { number: session.number, total: session.long_rest_every })}
            </p>
          </div>
          <CyclePips
            total={session.long_rest_every}
            current={session.number}
            completed={phase.completed}
            kind={phase.kind}
          />
        </div>
        <div className="pomodoro-stage-body">
          <SessionCountdown phase={phase} />
          <div className="pomodoro-actions">
            <button
              type="button"
              className="button button-primary pomodoro-cta"
              disabled={busy}
              onClick={settleThen(nextPhase)}
            >
              <Icon name="play" size={18} />
              {t('pomodoro.nextPhaseNamed', { phase: phaseLabel(session.upcoming_phase) })}
            </button>
            <button
              type="button"
              className="button button-ghost pomodoro-secondary-cta"
              disabled={busy}
              onClick={settleThen(end)}
            >
              <Icon name="stop" size={16} />
              {t('pomodoro.endSession')}
            </button>
          </div>
          <p className="hint pomodoro-action-hint">{t('pomodoro.nextPhaseHint')}</p>
        </div>
      </div>

      <div className="card pomodoro-details">
        <fieldset className="pomodoro-entry-fields">
          <legend>{t('pomodoro.entryDetails')}</legend>
          <div className="pomodoro-entry-row">
            <EntryFields
              ref={fieldsRef}
              draft={draft}
              recentEntries={recentEntries}
              placeholder={t('pomodoro.runningPlaceholder')}
              onType={description => {
                setDraft(current => ({ ...current, description }));
                edits.type(description);
              }}
              onEdit={changes => {
                setDraft(current => ({ ...current, ...changes }));
                edits.edit(changes);
              }}
              onDescriptionBlur={() => void edits.settle()}
              onEnter={event => event.currentTarget.blur()}
            />
          </div>
        </fieldset>
        <p className="hint">{t('pomodoro.editsApply')}</p>
      </div>
    </section>
  );
}
