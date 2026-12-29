import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth.jsx';
import { Banner, LoadingState } from './ui.jsx';

export function ProtectedRoute({ children }) {
  const { isAuthenticated, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="page-content">
        <div className="panel">
          <LoadingState rows={5} />
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  }

  return children;
}

export function AdminRoute({ children }) {
  const { isAuthenticated, isPlatformAdmin, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="page-content">
        <div className="panel">
          <LoadingState rows={5} />
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  }

  if (!isPlatformAdmin) {
    return (
      <div className="page-content">
        <Banner tone="danger" title="عدم دسترسی">
          این بخش تنها برای مدیران پلتفرم در دسترس است.
        </Banner>
      </div>
    );
  }

  return children;
}
