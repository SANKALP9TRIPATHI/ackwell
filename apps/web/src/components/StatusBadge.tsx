import type { DisplayDeliveryStatus } from '../api/types';

interface StatusMeta {
  label: string;
  colorVar: string;
  tintVar: string;
}

const META: Record<DisplayDeliveryStatus, StatusMeta> = {
  delivered: { label: 'Delivered', colorVar: 'var(--delivered)', tintVar: 'var(--delivered-tint)' },
  retrying: { label: 'Retrying', colorVar: 'var(--retrying)', tintVar: 'var(--retrying-tint)' },
  dead: { label: 'Dead-Letter', colorVar: 'var(--failed)', tintVar: 'var(--failed-tint)' },
  pending: { label: 'Pending', colorVar: 'var(--pending)', tintVar: 'var(--pending-tint)' },
  processing: { label: 'In Flight', colorVar: 'var(--pending)', tintVar: 'var(--pending-tint)' },
};

function StatusIcon({ status }: { status: DisplayDeliveryStatus }) {
  if (status === 'delivered') {
    return (
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path
          d="M2 6.3L4.7 9L10 3"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="square"
        />
      </svg>
    );
  }
  if (status === 'retrying') {
    return (
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path
          d="M2 6A4 4 0 1 1 3.3 9"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="square"
        />
        <path
          d="M2 9.3V6.8H4.5"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="square"
        />
      </svg>
    );
  }
  if (status === 'dead') {
    return (
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path
          d="M2.5 2.5L9.5 9.5M9.5 2.5L2.5 9.5"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="square"
        />
      </svg>
    );
  }
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <circle cx="6" cy="6" r="3.5" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

export function StatusBadge({
  status,
  compact = false,
}: {
  status: DisplayDeliveryStatus;
  compact?: boolean;
}) {
  const m = META[status];
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '5px',
        color: m.colorVar,
        background: compact ? 'transparent' : m.tintVar,
        padding: compact ? 0 : '2px 6px',
        borderRadius: 'var(--r-sm)',
        fontSize: '12px',
        fontWeight: 600,
        whiteSpace: 'nowrap',
      }}
    >
      <StatusIcon status={status} />
      <span>{m.label}</span>
    </span>
  );
}
