import type { AttemptTrailItem } from '../api/types';

function formatGap(seconds: number): string {
  if (seconds <= 0) return '';
  if (seconds < 60) return `+${Math.round(seconds)}s`;
  if (seconds < 3600) return `+${Math.round(seconds / 60)}m`;
  return `+${(seconds / 3600).toFixed(1)}h`;
}

/** Compressed log scale so 10s and 30m backoff gaps remain readable side-by-side. */
function gapWidthPx(seconds: number): number {
  if (seconds <= 0) return 0;
  return Math.round(18 + Math.log10(Math.max(1, seconds)) * 14);
}

function outcomeColor(outcome: AttemptTrailItem['outcome']): string {
  if (outcome === 'succeeded') return 'var(--delivered)';
  if (outcome === 'permanent_failure') return 'var(--failed)';
  return 'var(--retrying)';
}

function computeGapSeconds(currentIso: string, previousIso: string | undefined): number {
  if (!previousIso) return 0;
  return Math.max(0, (Date.parse(currentIso) - Date.parse(previousIso)) / 1000);
}

/**
 * Signature element: "The Knock Trail"
 * Shows real delivery attempts left-to-right with log-scaled backoff gaps,
 * distinct shapes (filled square = ok, hollow circle = retry, diamond/× = permanent fail),
 * HTTP status code, and latency in ms.
 */
export function KnockTrail({
  attempts,
  variant = 'expanded',
}: {
  attempts: AttemptTrailItem[];
  variant?: 'mini' | 'expanded';
}) {
  if (attempts.length === 0) {
    return (
      <span className="mono" style={{ fontSize: '12px', color: 'var(--muted)' }}>
        {variant === 'mini'
          ? 'queued'
          : 'Waiting for worker claim — no outbound HTTP attempt recorded yet.'}
      </span>
    );
  }

  if (variant === 'mini') {
    return (
      <div
        role="img"
        aria-label={`${attempts.length} delivery attempt${attempts.length === 1 ? '' : 's'}: ${attempts
          .map((a) => `#${a.attemptNumber} HTTP ${a.responseStatus ?? 'ERR'}`)
          .join(', ')}`}
        style={{ display: 'inline-flex', alignItems: 'center', gap: '2px' }}
      >
        {attempts.map((a, idx) => {
          const prev = attempts[idx - 1];
          const gapSec = computeGapSeconds(a.attemptedAt, prev?.attemptedAt);
          const color = outcomeColor(a.outcome);
          const title = `#${a.attemptNumber} · HTTP ${a.responseStatus ?? 'ERR'} · ${a.latencyMs}ms`;
          return (
            <span
              key={a.attemptNumber}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '2px' }}
            >
              {idx > 0 && (
                <span
                  className="trail-connector"
                  style={{
                    display: 'inline-block',
                    height: '1px',
                    width: `${Math.max(5, Math.round(gapWidthPx(gapSec) * 0.28))}px`,
                    background: 'var(--rule-strong)',
                  }}
                />
              )}
              <span
                title={title}
                style={
                  a.outcome === 'succeeded'
                    ? {
                        width: '8px',
                        height: '8px',
                        borderRadius: '1px',
                        background: color,
                        display: 'inline-block',
                      }
                    : a.outcome === 'permanent_failure'
                      ? {
                          width: '8px',
                          height: '8px',
                          background: color,
                          transform: 'rotate(45deg)',
                          display: 'inline-block',
                        }
                      : {
                          width: '8px',
                          height: '8px',
                          borderRadius: '50%',
                          border: `1.5px solid ${color}`,
                          background: 'var(--surface)',
                          display: 'inline-block',
                        }
                }
              />
            </span>
          );
        })}
      </div>
    );
  }

  return (
    <div style={{ overflowX: 'auto', paddingBottom: '4px' }}>
      <ol
        aria-label="Delivery attempt timeline"
        style={{
          listStyle: 'none',
          margin: 0,
          padding: '8px 0 0 0',
          display: 'flex',
          alignItems: 'flex-start',
          minWidth: 'max-content',
        }}
      >
        {attempts.map((a, idx) => {
          const prev = attempts[idx - 1];
          const gapSec = computeGapSeconds(a.attemptedAt, prev?.attemptedAt);
          const color = outcomeColor(a.outcome);
          const symbol =
            a.outcome === 'succeeded' ? '✓' : a.outcome === 'permanent_failure' ? '×' : '!';

          return (
            <li
              key={a.attemptNumber}
              style={{ display: 'flex', alignItems: 'flex-start', flexShrink: 0 }}
            >
              {idx > 0 && (
                <div
                  style={{
                    width: `${gapWidthPx(gapSec)}px`,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    paddingTop: '14px',
                    flexShrink: 0,
                  }}
                >
                  <span
                    className="mono"
                    style={{
                      fontSize: '12px',
                      color: 'var(--muted)',
                      marginBottom: '4px',
                      lineHeight: 1,
                    }}
                  >
                    {formatGap(gapSec)}
                  </span>
                  <span
                    className="trail-connector"
                    style={{
                      display: 'block',
                      width: '100%',
                      height: '1px',
                      background: 'var(--rule-strong)',
                    }}
                  />
                </div>
              )}
              <div
                style={{
                  width: '56px',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  textAlign: 'center',
                  flexShrink: 0,
                }}
              >
                <span
                  className="mono"
                  style={{ fontSize: '12px', color: 'var(--muted)', marginBottom: '4px' }}
                >
                  #{a.attemptNumber}
                </span>
                <span
                  aria-hidden="true"
                  style={{
                    width: '20px',
                    height: '20px',
                    borderRadius: a.outcome === 'retryable_failure' ? '50%' : '2px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: '12px',
                    fontWeight: 700,
                    background: a.outcome === 'retryable_failure' ? 'var(--surface)' : color,
                    border: a.outcome === 'retryable_failure' ? `2px solid ${color}` : 'none',
                    color: a.outcome === 'retryable_failure' ? color : 'var(--brand-fg)',
                  }}
                >
                  {symbol}
                </span>
                <span
                  className="mono"
                  style={{ fontSize: '12px', fontWeight: 600, color, marginTop: '6px' }}
                >
                  {a.responseStatus ?? 'ERR'}
                </span>
                <span className="mono" style={{ fontSize: '12px', color: 'var(--muted)' }}>
                  {a.latencyMs}ms
                </span>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
