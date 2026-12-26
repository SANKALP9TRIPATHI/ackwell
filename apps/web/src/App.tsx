import { lazy, Suspense, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { LoadingLine } from './components/LedgerFeedback';
import { WorkspaceShell } from './components/WorkspaceShell';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';

// Lazy-loaded route chunks keep initial JS bundle well under 150 KB gzipped
const LoginPage = lazy(() => import('./pages/LoginPage'));
const DemoPage = lazy(() => import('./pages/DemoPage'));
const OAuthCallbackPage = lazy(() => import('./pages/OAuthCallbackPage'));
const WorkspacesPage = lazy(() => import('./pages/WorkspacesPage'));
const OverviewPage = lazy(() => import('./pages/OverviewPage'));
const DeliveriesPage = lazy(() => import('./pages/DeliveriesPage'));
const EventsPage = lazy(() => import('./pages/EventsPage'));
const EndpointsPage = lazy(() => import('./pages/EndpointsPage'));
const ApiKeysPage = lazy(() => import('./pages/ApiKeysPage'));

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <LoadingLine label="Checking session…" />;
  if (!user) return <Navigate to="/login" replace />;
  return children;
}

export function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <BrowserRouter>
          <Suspense fallback={<LoadingLine />}>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/demo" element={<DemoPage />} />
              <Route path="/auth/callback" element={<OAuthCallbackPage />} />

              <Route
                path="/workspaces"
                element={
                  <RequireAuth>
                    <WorkspacesPage />
                  </RequireAuth>
                }
              />

              <Route
                path="/w/:wsId"
                element={
                  <RequireAuth>
                    <WorkspaceShell />
                  </RequireAuth>
                }
              >
                <Route index element={<OverviewPage />} />
                <Route path="deliveries" element={<DeliveriesPage mode="all" />} />
                <Route path="dlq" element={<DeliveriesPage mode="dlq" />} />
                <Route path="events" element={<EventsPage />} />
                <Route path="endpoints" element={<EndpointsPage />} />
                <Route path="api-keys" element={<ApiKeysPage />} />
              </Route>

              <Route path="*" element={<Navigate to="/workspaces" replace />} />
            </Routes>
          </Suspense>
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  );
}
