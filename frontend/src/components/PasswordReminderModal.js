import { useState, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import api from '../api/api-client';

const DISMISS_KEY = 'pw_reminder_dismissed';

export default function PasswordReminderModal() {
  const location = useLocation();
  const navigate = useNavigate();
  const [visible, setVisible] = useState(false);
  const [ageDays, setAgeDays] = useState(0);
  const [lastUpdatedLabel, setLastUpdatedLabel] = useState('');

  useEffect(() => {
    // Don't show on public login page or if already dismissed this session
    if (location.pathname === '/' || location.pathname === '/login') {
      setVisible(false);
      return;
    }

    const token = localStorage.getItem('auth_token');
    if (!token || sessionStorage.getItem(DISMISS_KEY) === '1') {
      setVisible(false);
      return;
    }

    const evaluateUser = (u) => {
      if (!u || !u.user_id || u.must_change_password) {
        setVisible(false);
        return;
      }
      const refDateStr = u.password_changed_at || u.created_at;
      const computedAge =
        typeof u.password_age_days === 'number'
          ? u.password_age_days
          : refDateStr
            ? Math.max(0, Math.floor((Date.now() - new Date(refDateStr).getTime()) / (1000 * 60 * 60 * 24)))
            : 0;
      const recommended =
        typeof u.password_change_recommended === 'boolean'
          ? u.password_change_recommended
          : computedAge >= 30;

      if (recommended) {
        setAgeDays(computedAge);
        if (refDateStr) {
          const d = new Date(refDateStr);
          setLastUpdatedLabel(
            isNaN(d.getTime())
              ? ''
              : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
          );
        }
        setVisible(true);
      } else {
        setVisible(false);
      }
    };

    try {
      const cached = JSON.parse(localStorage.getItem('auth_user') || '{}');
      evaluateUser(cached);
    } catch {
      // ignore
    }

    // Refresh once from /me so stale localStorage stays accurate
    let active = true;
    api
      .get('/me', { skipCache: true })
      .then((res) => {
        if (!active || !res.data?.user_id) return;
        localStorage.setItem('auth_user', JSON.stringify(res.data));
        if (sessionStorage.getItem(DISMISS_KEY) !== '1') {
          evaluateUser(res.data);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [location.pathname]);

  if (!visible) return null;

  const isDark = document.body.classList.contains('dark-theme');

  const handleDismiss = () => {
    sessionStorage.setItem(DISMISS_KEY, '1');
    setVisible(false);
  };

  const handleChangeNow = () => {
    sessionStorage.setItem(DISMISS_KEY, '1');
    setVisible(false);
    navigate('/profile?changePassword=1');
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(15, 23, 42, 0.65)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 99999,
        padding: 20,
      }}
      onClick={handleDismiss}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: isDark ? '#1e293b' : '#ffffff',
          color: isDark ? '#f8fafc' : '#0f172a',
          borderRadius: 16,
          maxWidth: 440,
          width: '100%',
          padding: '26px 24px',
          boxShadow: '0 24px 48px rgba(0, 0, 0, 0.35)',
          border: isDark ? '1px solid rgba(251, 191, 36, 0.4)' : '1px solid #fde68a',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 14, marginBottom: 14 }}>
          <div
            style={{
              width: 46,
              height: 46,
              borderRadius: 12,
              background: isDark ? 'rgba(245, 158, 11, 0.2)' : '#fef3c7',
              color: isDark ? '#fbbf24' : '#d97706',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 20,
              flexShrink: 0,
              border: `1px solid ${isDark ? 'rgba(251, 191, 36, 0.45)' : '#fcd34d'}`,
            }}
          >
            <i className="fas fa-shield-alt"></i>
          </div>
          <div>
            <h3 style={{ margin: '0 0 4px', fontSize: 17.5, fontWeight: 800 }}>
              Change Your Password to Be More Secure
            </h3>
            <p style={{ margin: 0, fontSize: 13, lineHeight: 1.55, color: isDark ? '#cbd5e1' : '#475569' }}>
              Your password has not been changed for <strong>{ageDays} days</strong>
              {lastUpdatedLabel ? ` (last updated ${lastUpdatedLabel})` : ''}. For stronger account protection, we recommend updating your password every 30 days.
            </p>
          </div>
        </div>

        <div
          style={{
            background: isDark ? 'rgba(255, 255, 255, 0.05)' : '#f8fafc',
            border: `1px solid ${isDark ? 'rgba(255, 255, 255, 0.1)' : '#e2e8f0'}`,
            borderRadius: 10,
            padding: '10px 12px',
            fontSize: 12,
            color: isDark ? '#e2e8f0' : '#334155',
            marginBottom: 18,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <i className="fas fa-info-circle" style={{ color: '#3b82f6' }}></i>
          <span>Updating your password will also sign out any other unrecognized active sessions.</span>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
          <button
            type="button"
            onClick={handleDismiss}
            style={{
              padding: '9px 15px',
              borderRadius: 8,
              border: `1px solid ${isDark ? '#475569' : '#cbd5e1'}`,
              background: isDark ? '#0f172a' : '#f8fafc',
              color: isDark ? '#e2e8f0' : '#475569',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Remind Me Later
          </button>
          <button
            type="button"
            onClick={handleChangeNow}
            style={{
              padding: '9px 16px',
              borderRadius: 8,
              border: 'none',
              background: '#b91c1c',
              color: '#ffffff',
              fontSize: 13,
              fontWeight: 700,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <i className="fas fa-key"></i>
            Change Password Now
          </button>
        </div>
      </div>
    </div>
  );
}
