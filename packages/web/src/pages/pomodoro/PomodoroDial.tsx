import type { PomodoroPhaseKind } from '@tokkl/types';

export type DialTone = 'idle' | 'work' | 'rest' | 'overtime';

const CENTER = 120;
const RING_RADIUS = 94;
const CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const TICKS = Array.from({ length: 12 }, (_, index) => {
  const angle = (index * Math.PI) / 6 - Math.PI / 2;
  const major = index % 3 === 0;
  const inner = major ? 104 : 107;
  const outer = 112;
  return {
    key: index,
    major,
    x1: CENTER + Math.cos(angle) * inner,
    y1: CENTER + Math.sin(angle) * inner,
    x2: CENTER + Math.cos(angle) * outer,
    y2: CENTER + Math.sin(angle) * outer,
  };
});

/** Circular timer instrument shared by the idle preview and the running countdown. */
export function PomodoroDial({
  timeText,
  caption,
  progress,
  tone,
  timerLabel,
}: {
  timeText: string;
  caption: string;
  /** Fraction of the ring filled, in [0, 1]. */
  progress: number;
  tone: DialTone;
  /** When set, marks the dial as an accessible `role="timer"` region. */
  timerLabel?: string;
}) {
  const clamped = Math.max(0, Math.min(1, progress));
  const dashOffset = CIRCUMFERENCE * (1 - clamped);
  const wide = timeText.length >= 6;

  return (
    <div className="pomodoro-dial" data-tone={tone} role={timerLabel ? 'timer' : undefined} aria-label={timerLabel}>
      <svg className="pomodoro-dial-svg" viewBox="0 0 240 240" aria-hidden="true">
        <circle className="pomodoro-dial-bezel" cx={CENTER} cy={CENTER} r={116} />
        <g className="pomodoro-dial-ticks">
          {TICKS.map(tick => (
            <line
              key={tick.key}
              className={tick.major ? 'is-major' : undefined}
              x1={tick.x1}
              y1={tick.y1}
              x2={tick.x2}
              y2={tick.y2}
            />
          ))}
        </g>
        <circle className="pomodoro-dial-track" cx={CENTER} cy={CENTER} r={RING_RADIUS} />
        <circle
          className="pomodoro-dial-arc"
          cx={CENTER}
          cy={CENTER}
          r={RING_RADIUS}
          strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={dashOffset}
        />
      </svg>
      <div className="pomodoro-dial-readout">
        <span className={wide ? 'pomodoro-clock is-wide' : 'pomodoro-clock'}>{timeText}</span>
        <span className="pomodoro-dial-caption">{caption}</span>
      </div>
    </div>
  );
}

/** Decorative cycle progress pills paired with the visible cycle text. */
export function CyclePips({
  total,
  current,
  completed,
  kind,
}: {
  total: number;
  current: number;
  completed: number;
  kind: PomodoroPhaseKind | 'idle';
}) {
  const count = Math.max(1, Math.min(12, Math.round(total)));
  return (
    <div className="pomodoro-cycle-pips" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => {
        const position = index + 1;
        const isCurrent = kind === 'work' && position === current;
        const isDone =
          kind === 'longRest'
            ? true
            : kind === 'work'
              ? position < current
              : kind === 'shortRest' && position <= completed;
        const className = isCurrent ? 'pomodoro-pip is-current' : isDone ? 'pomodoro-pip is-done' : 'pomodoro-pip';
        return <span key={position} className={className} />;
      })}
    </div>
  );
}
