import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { BrandMarkIcon } from '../../components/Icons.jsx';
import { Banner, Field } from '../../components/ui.jsx';
import { useAuth } from '../../hooks/useAuth.jsx';
import { useToast } from '../../hooks/useToast.jsx';
import { extractErrorMessage } from '../../utils/format.js';

export function LoginPage() {
  const { login, isAuthenticated, authNotice, clearAuthNotice } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const redirectTo = location.state?.from || '/events';

  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (isAuthenticated) {
    return <Navigate to={redirectTo} replace />;
  }

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    clearAuthNotice();

    if (!phone.trim() || !password) {
      setError('لطفاً شماره موبایل و رمز عبور را وارد کنید.');
      return;
    }

    setSubmitting(true);
    try {
      await login({ phone: phone.trim(), password });
      toast.success('ورود با موفقیت انجام شد.');
      navigate(redirectTo, { replace: true });
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-shell">
      <div className="auth-card">
        <div className="auth-brand">
          <Link to="/events" className="brand">
            <span className="brand-mark">
              <BrandMarkIcon />
            </span>
            <span>رویدادنگار</span>
          </Link>
        </div>

        <h1 className="auth-title">ورود به حساب کاربری</h1>
        <p className="auth-subtitle">برای خرید بلیت، مشاهده سفارش‌ها یا مدیریت سازمان وارد شوید.</p>

        <div className="stack-md">
          {authNotice && <Banner tone="warning">{authNotice}</Banner>}
          {error && <Banner tone="danger">{error}</Banner>}

          <form className="form-grid" onSubmit={handleSubmit} noValidate>
            <Field label="شماره موبایل" htmlFor="login-phone" required>
              <input
                id="login-phone"
                type="tel"
                dir="ltr"
                className="input"
                placeholder="+989123456789"
                autoComplete="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                required
              />
            </Field>

            <Field label="رمز عبور" htmlFor="login-password" required>
              <input
                id="login-password"
                type="password"
                dir="ltr"
                className="input"
                placeholder="رمز عبور خود را وارد کنید"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </Field>

            <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={submitting}>
              {submitting ? 'در حال ورود...' : 'ورود'}
            </button>
          </form>
        </div>

        <div className="auth-footer">
          حساب کاربری ندارید؟ <Link to="/register">ثبت‌نام کنید</Link>
          <div style={{ marginTop: 8 }}>
            <Link to="/events" className="text-muted text-xs">
              مشاهده رویدادهای منتشرشده بدون ورود
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
