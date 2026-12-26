import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { LoadingLine } from '../components/LedgerFeedback';
import { useAuth } from '../context/AuthContext';

/**
 * After GitHub OAuth completes, auth-service sets the HttpOnly refresh cookie and redirects here.
 * We never put tokens in the URL — exchange the cookie for an in-memory access JWT immediately.
 */
export default function OAuthCallbackPage() {
  const navigate = useNavigate();
  const { hydrateFromCookie } = useAuth();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    void hydrateFromCookie().then((ok) => {
      if (!active) return;
      if (ok) navigate('/workspaces', { replace: true });
      else setFailed(true);
    });
    return () => {
      active = false;
    };
  }, [hydrateFromCookie, navigate]);

  if (failed) {
    return (
      <main
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '16px',
        }}
      >
        <div className="panel" style={{ padding: '20px', maxWidth: '380px', width: '100%' }}>
          <h1 style={{ margin: '0 0 8px 0', fontSize: '16px' }}>GitHub sign-in did not complete</h1>
          <p style={{ margin: '0 0 14px 0', fontSize: '13px', color: 'var(--muted)' }}>
            No valid session cookie was found. Try signing in again.
          </p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => navigate('/login', { replace: true })}
          >
            Return to sign in
          </button>
        </div>
      </main>
    );
  }

  return <LoadingLine label="Completing GitHub sign-in…" />;
}
