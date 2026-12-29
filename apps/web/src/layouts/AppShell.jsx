import { useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth.jsx';
import { ROLE_LABEL_MAP } from '../services/constants.js';
import { BrandMarkIcon, CloseIcon, LogOutIcon, MenuIcon } from '../components/Icons.jsx';

export function AppShell({
  navGroups = [],
  switcherSlot = null,
  breadcrumbs = [],
  topbarActions = null,
  children,
}) {
  const { user, isAuthenticated, logout } = useAuth();
  const navigate = useNavigate();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  return (
    <div className="app-shell">
      <div
        className={`sidebar-backdrop ${sidebarOpen ? 'open' : ''}`}
        onClick={() => setSidebarOpen(false)}
        aria-hidden="true"
      />

      <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`} aria-label="منوی اصلی">
        <div className="sidebar-header">
          <Link to="/events" className="brand" onClick={() => setSidebarOpen(false)}>
            <span className="brand-mark">
              <BrandMarkIcon />
            </span>
            <span>رویدادنگار</span>
          </Link>
          <button
            type="button"
            className="sidebar-close-btn"
            onClick={() => setSidebarOpen(false)}
            aria-label="بستن منو"
          >
            <CloseIcon size={18} />
          </button>
        </div>

        {switcherSlot && <div className="sidebar-switcher">{switcherSlot}</div>}

        <nav className="sidebar-nav">
          {navGroups.map((group) => (
            <div key={group.title} className="nav-group">
              <div className="nav-group-title">{group.title}</div>
              {group.items.map((item) => {
                const IconComp = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
                    onClick={() => setSidebarOpen(false)}
                  >
                    {IconComp && <IconComp className="nav-icon" />}
                    <span>{item.label}</span>
                  </NavLink>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="sidebar-footer">
          {isAuthenticated && user ? (
            <div className="sidebar-user">
              <div className="sidebar-user-meta">
                <span className="sidebar-user-name">{user.fullName}</span>
                <span className="sidebar-user-role">
                  {ROLE_LABEL_MAP[user.systemRole] || user.systemRole}
                </span>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={handleLogout}
                title="خروج از حساب"
                aria-label="خروج از حساب"
              >
                <LogOutIcon size={16} />
              </button>
            </div>
          ) : (
            <div className="stack-xs">
              <Link to="/login" className="btn btn-primary btn-block" onClick={() => setSidebarOpen(false)}>
                ورود به حساب
              </Link>
              <Link to="/register" className="btn btn-secondary btn-block" onClick={() => setSidebarOpen(false)}>
                ثبت‌نام
              </Link>
            </div>
          )}
        </div>
      </aside>

      <div className="app-main">
        <header className="topbar">
          <div className="topbar-start">
            <button
              type="button"
              className="menu-toggle-btn"
              onClick={() => setSidebarOpen(true)}
              aria-label="باز کردن منو"
            >
              <MenuIcon size={18} />
            </button>
            <nav className="breadcrumbs" aria-label="مسیر صفحه">
              {breadcrumbs.map((crumb, index) => {
                const isLast = index === breadcrumbs.length - 1;
                return (
                  <span key={`${crumb.label}-${index}`} className="row" style={{ gap: '8px', minWidth: 0 }}>
                    {index > 0 && <span className="crumb-sep">/</span>}
                    {crumb.to && !isLast ? (
                      <Link to={crumb.to}>{crumb.label}</Link>
                    ) : (
                      <span className={isLast ? 'crumb-current' : ''}>{crumb.label}</span>
                    )}
                  </span>
                );
              })}
            </nav>
          </div>
          {topbarActions && <div className="topbar-end">{topbarActions}</div>}
        </header>

        <main className="page-content">{children}</main>
      </div>
    </div>
  );
}
