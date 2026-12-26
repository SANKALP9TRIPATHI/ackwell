import { useState, type ReactNode } from 'react';
import { ApiError } from '../api/client';

/**
 * Error banner explaining WHAT happened, WHY, and WHAT to do next.
 */
export function ErrorNotice({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const apiErr = error instanceof ApiError ? error : null;
  const message =
    apiErr?.message ??
    (error instanceof Error ? error.message : 'Something went wrong while talking to Ackwell.');

  const hint =
    apiErr?.status === 403
      ? 'Your current workspace role does not have permission for this action. Ask a workspace owner or admin.'
      : apiErr?.status === 429
        ? 'Rate limit hit — wait a few seconds and retry.'
        : apiErr?.status && apiErr.status >= 500
          ? 'Check that Core API, PostgreSQL, and Redis are healthy, then retry.'
          : null;

  return (
    <div
      role="alert"
      style={{
        padding: '10px 12px',
        background: 'var(--failed-tint)',
        border: '1px solid var(--failed)',
        borderLeftWidth: '3px',
        borderRadius: 'var(--r-sm)',
        fontSize: '13px',
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '8px',
      }}
    >
      <div>
        <div style={{ color: 'var(--failed)', fontWeight: 600 }}>{message}</div>
        {hint && (
          <div style={{ color: 'var(--text)', fontSize: '12px', marginTop: '2px' }}>{hint}</div>
        )}
        {apiErr?.details && apiErr.details.length > 0 && (
          <ul
            style={{ margin: '4px 0 0 16px', padding: 0, fontSize: '12px', color: 'var(--text)' }}
          >
            {apiErr.details.map((d, idx) => (
              <li key={idx}>
                {d.field ? <span className="mono">{d.field}: </span> : null}
                {d.reason}
              </li>
            ))}
          </ul>
        )}
        {apiErr?.requestId && (
          <div
            className="mono"
            style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '4px' }}
          >
            req: {apiErr.requestId}
          </div>
        )}
      </div>
      {onRetry && (
        <button type="button" className="btn btn-sm" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div
      className="panel"
      style={{
        padding: '28px 20px',
        textAlign: 'center',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: '8px',
      }}
    >
      <div style={{ fontWeight: 600, fontSize: '14px' }}>{title}</div>
      <div style={{ color: 'var(--muted)', fontSize: '13px', maxWidth: '420px' }}>
        {description}
      </div>
      {action && <div style={{ marginTop: '6px' }}>{action}</div>}
    </div>
  );
}

export function LoadingLine({ label = 'Loading ledger records…' }: { label?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="mono"
      style={{ padding: '20px', color: 'var(--muted)', fontSize: '12px' }}
    >
      {label}
    </div>
  );
}

/**
 * Shown once immediately after creating an API key or webhook endpoint signing secret.
 */
export function CopyOnceSecret({
  label,
  secret,
  onDismiss,
}: {
  label: string;
  secret: string;
  onDismiss: () => void;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be blocked; user can still select manually
    }
  };

  return (
    <div
      role="status"
      className="enter-subtle"
      style={{
        padding: '12px',
        background: 'var(--retrying-tint)',
        border: '1px solid var(--retrying)',
        borderLeftWidth: '3px',
        borderRadius: 'var(--r-sm)',
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
      }}
    >
      <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--retrying)' }}>
        {label} — shown once. Copy and store it securely now.
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
        <code
          className="mono"
          style={{
            flex: '1 1 220px',
            padding: '6px 8px',
            background: 'var(--surface)',
            border: '1px solid var(--rule-strong)',
            borderRadius: 'var(--r-sm)',
            fontSize: '12px',
            wordBreak: 'break-all',
          }}
        >
          {secret}
        </code>
        <button type="button" className="btn btn-sm btn-primary" onClick={handleCopy}>
          {copied ? 'Copied' : 'Copy'}
        </button>
        <button type="button" className="btn btn-sm" onClick={onDismiss}>
          I saved it
        </button>
      </div>
    </div>
  );
}

/**
 * Simple inline confirmation dialog for destructive actions (delete endpoint, revoke API key).
 */
export function ConfirmDialog({
  title,
  description,
  confirmLabel,
  busy,
  onConfirm,
  onCancel,
}: {
  title: string;
  description: string;
  confirmLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-title"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(16, 24, 23, 0.55)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
        zIndex: 50,
      }}
    >
      <div
        className="panel enter-subtle"
        style={{
          width: '100%',
          maxWidth: '400px',
          padding: '16px',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
        }}
      >
        <h2 id="confirm-title" style={{ margin: 0, fontSize: '15px', fontWeight: 600 }}>
          {title}
        </h2>
        <p style={{ margin: 0, fontSize: '13px', color: 'var(--muted)' }}>{description}</p>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn btn-danger" onClick={onConfirm} disabled={busy}>
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
