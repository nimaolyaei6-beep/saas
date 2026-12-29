import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { BrandMarkIcon } from '../../components/Icons.jsx';
import { Banner, Field } from '../../components/ui.jsx';
import { useAuth } from '../../hooks/useAuth.jsx';
import { useToast } from '../../hooks/useToast.jsx';
import { extractErrorMessage } from '../../utils/format.js';

export function RegisterPage() {
  const { register, isAuthenticated } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (isAuthenticated) {
    return <Navigate to="/events" replace />;
  }

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (!fullName.trim()) {
      setError('نام و نام خانوادگی الزامی است.');
      return;
    }
    if (!phone.trim()) {
      setError('شماره موبایل الزامی است.');
      return;
    }
    if (password.length < 8) {
      setError('رمز عبور باید حداقل ۸ کاراکتر باشد.');
      return;
    }

    const payload = {
      fullName: fullName.trim(),
      phone: phone.trim(),
      password,
    };
    if (email.trim()) {
      payload.email = email.trim();
    }

    setSubmitting(true);
    try {
      await register(payload);
      toast.success('ثبت‌نام با موفقیت انجام شد.');
      navigate('/events', { replace: true });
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

        <h1 className="auth-title">ایجاد حساب کاربری</h1>
        <p className="auth-subtitle">برای خرید بلیت و استفاده از امکانات پلتفرم ثبت‌نام کنید.</p>

        <div className="stack-md">
          {error && <Banner tone="danger">{error}</Banner>}

          <form className="form-grid" onSubmit={handleSubmit} noValidate>
            <Field label="نام و نام خانوادگی" htmlFor="reg-name" required>
              <input
                id="reg-name"
                type="text"
                className="input"
                placeholder="مثال: علی رضایی"
                maxLength={120}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                required
              />
            </Field>

            <Field
              label="شماره موبایل"
              htmlFor="reg-phone"
              hint={
                <>
                  مثال: <span className="ltr">+989123456789</span> یا{' '}
                  <span className="ltr">09123456789</span>
                </>
              }
              required
            >
              <input
                id="reg-phone"
                type="tel"
                dir="ltr"
                className="input"
                placeholder="+989123456789"
                maxLength={20}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                required
              />
            </Field>

            <Field label="ایمیل (اختیاری)" htmlFor="reg-email">
              <input
                id="reg-email"
                type="email"
                dir="ltr"
                className="input"
                placeholder="ali@example.com"
                maxLength={254}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </Field>

            <Field label="رمز عبور" htmlFor="reg-password" hint="حداقل ۸ کاراکتر" required>
              <input
                id="reg-password"
                type="password"
                dir="ltr"
                className="input"
                placeholder="حداقل ۸ کاراکتر"
                minLength={8}
                maxLength={128}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </Field>

            <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={submitting}>
              {submitting ? 'در حال ثبت‌نام...' : 'ثبت‌نام'}
            </button>
          </form>
        </div>

        <div className="auth-footer">
          قبلاً ثبت‌نام کرده‌اید؟ <Link to="/login">وارد شوید</Link>
        </div>
      </div>
    </div>
  );
}
