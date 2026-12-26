import { useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { getGitHubOAuthUrl } from '../api/client';
import { ErrorNotice } from '../components/LedgerFeedback';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';

const PASSWORD_RULES = [
  { id: 'len', label: 'At least 10 characters', test: (p: string) => p.length >= 10 },
  { id: 'upper', label: 'One uppercase letter (A–Z)', test: (p: string) => /[A-Z]/.test(p) },
  { id: 'lower', label: 'One lowercase letter (a–z)', test: (p: string) => /[a-z]/.test(p) },
  { id: 'num', label: 'One number (0–9)', test: (p: string) => /[0-9]/.test(p) },
  {
    id: 'sym',
    label: 'One special character (!@#$…)',
    test: (p: string) => /[^A-Za-z0-9]/.test(p),
  },
] as const;

export default function LoginPage() {
  const navigate = useNavigate();
  const { login, register } = useAuth();
  const { theme, toggleTheme } = useTheme();

  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const ruleStatus = useMemo(
    () => PASSWORD_RULES.map((rule) => ({ ...rule, met: rule.test(password) })),
    [password],
  );
  const allPasswordRulesMet = ruleStatus.every((r) => r.met);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (mode === 'register' && !allPasswordRulesMet) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === 'login') {
        await login(email, password);
      } else {
        await register(email, password, displayName);
      }
      navigate('/workspaces', { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main
      style={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '400px',
          display: 'flex',
          flexDirection: 'column',
          gap: '16px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <svg width="18" height="18" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect
                x="1"
                y="1"
                width="14"
                height="14"
                rx="2"
                stroke="var(--brand)"
                strokeWidth="1.5"
              />
              <path
                d="M4 8.5L6.8 11L12 5"
                stroke="var(--brand)"
                strokeWidth="1.7"
                strokeLinecap="square"
              />
            </svg>
            <span style={{ fontWeight: 600, fontSize: '16px', letterSpacing: '-0.01em' }}>
              Ackwell
            </span>
          </div>
          <button type="button" className="btn btn-sm" onClick={toggleTheme}>
            {theme === 'light' ? 'Dark' : 'Light'}
          </button>
        </div>

        <section
          className="panel enter-subtle"
          style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '14px' }}
        >
          <div>
            <h1 style={{ margin: 0, fontSize: '18px', fontWeight: 600, letterSpacing: '-0.01em' }}>
              {mode === 'login' ? 'Sign in to Delivery Ledger' : 'Create Ackwell account'}
            </h1>
            <p style={{ margin: '4px 0 0 0', fontSize: '13px', color: 'var(--muted)' }}>
              Inspect webhook deliveries, verify retries, and replay dead-letter items.
            </p>
          </div>

          {error !== null && <ErrorNotice error={error} />}

          <form
            onSubmit={handleSubmit}
            style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
          >
            {mode === 'register' && (
              <label className="field">
                <span className="field-label">Display name</span>
                <input
                  className="input"
                  type="text"
                  autoComplete="name"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Sankalp"
                />
              </label>
            )}

            <label className="field">
              <span className="field-label">Email</span>
              <input
                className="input"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.dev"
              />
            </label>

            <label className="field">
              <span className="field-label">Password</span>
              <input
                className="input"
                type="password"
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                minLength={mode === 'register' ? 10 : 1}
                maxLength={128}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-describedby={mode === 'register' ? 'password-rules' : undefined}
                placeholder={mode === 'register' ? 'Strong passphrase (10+ chars)' : '••••••••'}
              />
            </label>

            {mode === 'register' && (
              <ul
                id="password-rules"
                aria-label="Password requirements"
                style={{
                  listStyle: 'none',
                  margin: 0,
                  padding: '8px 10px',
                  background: 'var(--bg)',
                  border: '1px solid var(--rule)',
                  borderRadius: 'var(--r-sm)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                  fontSize: '12px',
                }}
              >
                {ruleStatus.map((rule) => (
                  <li
                    key={rule.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      color: rule.met ? 'var(--delivered)' : 'var(--muted)',
                    }}
                  >
                    <span className="mono" aria-hidden="true" style={{ fontWeight: 700 }}>
                      {rule.met ? '✓' : '○'}
                    </span>
                    <span>
                      {rule.label}
                      <span className="sr-only">{rule.met ? ' (met)' : ' (not met)'}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}

            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy || (mode === 'register' && !allPasswordRulesMet)}
            >
              {busy ? 'Working…' : mode === 'login' ? 'Sign in' : 'Create account'}
            </button>
          </form>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              color: 'var(--muted)',
              fontSize: '12px',
            }}
          >
            <span style={{ flex: 1, height: '1px', background: 'var(--rule)' }} />
            <span>or</span>
            <span style={{ flex: 1, height: '1px', background: 'var(--rule)' }} />
          </div>

          <a href={getGitHubOAuthUrl()} className="btn" style={{ textDecoration: 'none' }}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.65 7.65 0 0 1 2-.27c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
            </svg>
            <span>Continue with GitHub</span>
          </a>

          <Link
            to="/demo"
            className="btn"
            style={{
              textDecoration: 'none',
              borderColor: 'var(--brand)',
              color: 'var(--brand)',
            }}
          >
            Open interactive demo (no sign-in)
          </Link>

          <button
            type="button"
            onClick={() => {
              setMode(mode === 'login' ? 'register' : 'login');
              setError(null);
            }}
            style={{
              background: 'none',
              border: 'none',
              padding: 0,
              color: 'var(--brand)',
              fontSize: '12px',
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            {mode === 'login' ? 'Need an account? Register' : 'Already have an account? Sign in'}
          </button>
        </section>

        <p
          className="mono"
          style={{ margin: 0, fontSize: '12px', color: 'var(--muted)', textAlign: 'center' }}
        >
          Access tokens stay in memory · Refresh via HttpOnly cookie
        </p>
      </div>
    </main>
  );
}
