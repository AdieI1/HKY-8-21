import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api/api-client';

function LoginPage() {
  const navigate = useNavigate();
  const [showPassword, setShowPassword] = useState(false);
  const [activeTab, setActiveTab] = useState('login_account');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  // OWASP First-login Password Rotation State
  const [showSecuritySetup, setShowSecuritySetup] = useState(false);
  const [tempPasswordUsed, setTempPasswordUsed] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmNewPassword, setShowConfirmNewPassword] = useState(false);
  const [securityError, setSecurityError] = useState('');
  const [savingSecurity, setSavingSecurity] = useState(false);

  // Forgot Password (Gmail 6-digit OTP) state
  const [showForgotModal, setShowForgotModal] = useState(false);
  const [forgotStep, setForgotStep] = useState(1); // 1 = request code, 2 = verify & reset
  const [forgotEmail, setForgotEmail] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');
  const [forgotLoading, setForgotLoading] = useState(false);
  const [forgotError, setForgotError] = useState('');
  const [forgotSuccess, setForgotSuccess] = useState('');

  // Two-Factor Authentication (Gmail 6-digit OTP) state
  const [showTwoFactorModal, setShowTwoFactorModal] = useState(false);
  const [twoFactorToken, setTwoFactorToken] = useState('');
  const [twoFactorEmailMasked, setTwoFactorEmailMasked] = useState('');
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [twoFactorLoading, setTwoFactorLoading] = useState(false);
  const [twoFactorResending, setTwoFactorResending] = useState(false);
  const [twoFactorError, setTwoFactorError] = useState('');
  const [twoFactorInfo, setTwoFactorInfo] = useState('');

  // Seeder-Free Initial Admin Setup state (only visible if 0 Admins exist in DB)
  const [needsInitialAdmin, setNeedsInitialAdmin] = useState(false);
  const [showSetupModal, setShowSetupModal] = useState(false);
  const [setupForm, setSetupForm] = useState({
    full_name: '',
    email: '',
    phone: '',
    password: '',
    password_confirmation: '',
  });
  const [setupLoading, setSetupLoading] = useState(false);
  const [setupError, setSetupError] = useState('');
  const [setupSuccess, setSetupSuccess] = useState('');

  useEffect(() => {
    const token = localStorage.getItem('auth_token');
    const user = JSON.parse(localStorage.getItem('auth_user') || '{}');
    if (token && user?.role?.role_name && !user?.must_change_password) {
      if (user.role.role_name.toLowerCase().includes('admin')) {
        navigate('/overview');
      } else {
        navigate('/dashboard');
      }
    } else {
      document.body.classList.remove('dark-theme');
      api.get('/setup/status')
        .then((res) => {
          if (res.data?.needs_initial_admin) {
            setNeedsInitialAdmin(true);
          }
        })
        .catch(() => {});
    }
  }, [navigate]);

  const togglePassword = () => setShowPassword((prev) => !prev);

  const completeAuthenticatedSession = (data) => {
    const { user, token, must_change_password } = data;

    localStorage.setItem('auth_token', token);
    localStorage.setItem('auth_user', JSON.stringify(user));
    localStorage.setItem('auth_last_login', new Date().toISOString());
    sessionStorage.removeItem('pw_reminder_dismissed');

    // OWASP First-Login Password Rotation Enforced
    if (must_change_password || user?.must_change_password) {
      setTempPasswordUsed(password);
      setShowSecuritySetup(true);
      return;
    }

    const roleName = user?.role?.role_name || '';
    if (roleName.toLowerCase().includes('admin')) {
      navigate('/overview');
    } else {
      navigate('/dashboard');
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const response = await api.post('/login', { email, password });

      if (response.data?.requires_2fa) {
        setTwoFactorToken(response.data.two_factor_token || '');
        setTwoFactorEmailMasked(response.data.email_masked || email);
        setTwoFactorInfo(response.data.message || 'Enter the 6-digit code sent to your Gmail.');
        setTwoFactorCode('');
        setTwoFactorError('');
        setShowTwoFactorModal(true);
        return;
      }

      completeAuthenticatedSession(response.data);
    } catch (err) {
      if (err.response && err.response.status === 422) {
        const firstError = Object.values(err.response.data.errors || {})[0];
        setError(firstError ? firstError[0] : (err.response.data.message || 'Invalid credentials.'));
      } else if (err.response) {
        setError(err.response.data.message || 'Login failed. Please try again.');
      } else {
        setError('Could not reach the server. Check your connection.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyTwoFactor = async (e) => {
    e.preventDefault();
    setTwoFactorError('');
    const cleaned = twoFactorCode.replace(/\D/g, '').trim();
    if (cleaned.length !== 6) {
      setTwoFactorError('Please enter the 6-digit verification code sent to your Gmail.');
      return;
    }
    setTwoFactorLoading(true);
    try {
      const res = await api.post('/login/verify-2fa', {
        two_factor_token: twoFactorToken,
        code: cleaned,
      });
      setShowTwoFactorModal(false);
      completeAuthenticatedSession(res.data);
    } catch (err) {
      const errs = err.response?.data?.errors;
      setTwoFactorError(
        errs ? Object.values(errs)[0][0] : (err.response?.data?.message || 'Verification failed. Please try again.')
      );
    } finally {
      setTwoFactorLoading(false);
    }
  };

  const handleResendTwoFactor = async () => {
    if (!twoFactorToken) return;
    setTwoFactorResending(true);
    setTwoFactorError('');
    try {
      const res = await api.post('/login/resend-2fa', { two_factor_token: twoFactorToken });
      setTwoFactorInfo(res.data?.message || 'A fresh 6-digit code has been sent to your Gmail.');
      setTwoFactorCode('');
    } catch (err) {
      setTwoFactorError(err.response?.data?.message || 'Could not resend verification code.');
    } finally {
      setTwoFactorResending(false);
    }
  };

  const handleSecuritySubmit = async (e) => {
    e.preventDefault();
    setSecurityError('');

    if (!newPassword.trim()) {
      setSecurityError('Please enter a new password.');
      return;
    }
    if (newPassword.length < 6) {
      setSecurityError('New password must be at least 6 characters.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setSecurityError('Passwords do not match.');
      return;
    }

    setSavingSecurity(true);
    try {
      const res = await api.post('/user/change-password', {
        current_password: tempPasswordUsed,
        new_password: newPassword,
        new_password_confirmation: confirmNewPassword,
      });

      const updatedUser = res.data?.user || JSON.parse(localStorage.getItem('auth_user') || '{}');
      updatedUser.must_change_password = false;
      localStorage.setItem('auth_user', JSON.stringify(updatedUser));
      setShowSecuritySetup(false);

      const roleName = updatedUser?.role?.role_name || '';
      if (roleName.toLowerCase().includes('admin')) {
        navigate('/overview');
      } else {
        navigate('/dashboard');
      }
    } catch (err) {
      const errors = err.response?.data?.errors;
      if (errors) {
        const first = Object.values(errors)[0];
        setSecurityError(Array.isArray(first) ? first[0] : first);
      } else {
        setSecurityError(err.response?.data?.message || 'Failed to update permanent password.');
      }
    } finally {
      setSavingSecurity(false);
    }
  };

  const handleCancelSecurity = () => {
    localStorage.removeItem('auth_token');
    localStorage.removeItem('auth_user');
    localStorage.removeItem('auth_last_login');
    setShowSecuritySetup(false);
    setNewPassword('');
    setConfirmNewPassword('');
    setSecurityError('');
  };

  const openForgotModal = () => {
    setForgotStep(1);
    setForgotEmail(email || '');
    setResetCode('');
    setResetNewPassword('');
    setResetConfirmPassword('');
    setForgotError('');
    setForgotSuccess('');
    setShowForgotModal(true);
  };

  const handleRequestResetCode = async (e) => {
    e.preventDefault();
    setForgotError('');
    setForgotSuccess('');
    if (!forgotEmail.trim()) {
      setForgotError('Please enter your registered email address.');
      return;
    }
    setForgotLoading(true);
    try {
      const res = await api.post('/forgot-password', { email: forgotEmail.trim() });
      setForgotSuccess(res.data?.message || 'Verification code sent to your Gmail.');
      setForgotStep(2);
    } catch (err) {
      setForgotError(err.response?.data?.message || 'Could not send verification code.');
    } finally {
      setForgotLoading(false);
    }
  };

  const handleConfirmResetPassword = async (e) => {
    e.preventDefault();
    setForgotError('');
    if (!resetCode.trim() || resetCode.trim().length !== 6) {
      setForgotError('Enter the 6-digit verification code sent to your Gmail.');
      return;
    }
    if (resetNewPassword.length < 6) {
      setForgotError('New password must be at least 6 characters.');
      return;
    }
    if (resetNewPassword !== resetConfirmPassword) {
      setForgotError('Passwords do not match.');
      return;
    }
    setForgotLoading(true);
    try {
      const res = await api.post('/reset-password', {
        email: forgotEmail.trim(),
        code: resetCode.trim(),
        password: resetNewPassword,
        password_confirmation: resetConfirmPassword,
      });
      setForgotSuccess(res.data?.message || 'Password reset successfully!');
      setEmail(forgotEmail.trim());
      setPassword('');
      setTimeout(() => {
        setShowForgotModal(false);
      }, 1800);
    } catch (err) {
      const errs = err.response?.data?.errors;
      setForgotError(errs ? Object.values(errs)[0][0] : (err.response?.data?.message || 'Password reset failed.'));
    } finally {
      setForgotLoading(false);
    }
  };

  const handleInitialAdminSetup = async (e) => {
    e.preventDefault();
    setSetupError('');
    setSetupSuccess('');
    if (!setupForm.full_name.trim() || !setupForm.email.trim() || !setupForm.phone.trim()) {
      setSetupError('Full Name, Gmail / Email, and Phone Number (09XXXXXXXXX) are required.');
      return;
    }
    if (setupForm.password && setupForm.password !== setupForm.password_confirmation) {
      setSetupError('Passwords do not match.');
      return;
    }
    setSetupLoading(true);
    try {
      const payload = {
        full_name: setupForm.full_name.trim(),
        email: setupForm.email.trim(),
        phone: setupForm.phone.trim(),
      };
      if (setupForm.password) {
        payload.password = setupForm.password;
        payload.password_confirmation = setupForm.password_confirmation;
      }
      const res = await api.post('/setup/initial-admin', payload);
      setSetupSuccess(res.data?.message || 'Primary Admin account initialized!');
      setNeedsInitialAdmin(false);
      setEmail(setupForm.email.trim());
      setTimeout(() => {
        setShowSetupModal(false);
      }, 2000);
    } catch (err) {
      const errs = err.response?.data?.errors;
      setSetupError(errs ? Object.values(errs)[0][0] : (err.response?.data?.message || 'Initial setup failed.'));
    } finally {
      setSetupLoading(false);
    }
  };

  return (
    <>
      <div className="login-container">
              <div className="logo-container">
                  <img src="/images/HJY LOGO 2 1.png" alt="HJY Trucking Services Logo" />
              </div>
              <div className="main-content">
                  <div className="form-wrapper">


                      <div className="login-form">
                          <div className="tabs">

                              <button type="button" className={`tab${activeTab === "login_account" ? " active" : ""}`} id="login_account" onClick={() => setActiveTab("login_account")}>
                                  <i className="fa-solid fa-user-check"></i> <span>Login Account</span>
                              </button>
                          </div>

                          <form className="form" onSubmit={handleSubmit}>
                              {error && (
                                  <div className="form-error" style={{ color: '#d32f2f', marginBottom: '12px', fontSize: '14px' }}>
                                      {error}
                                  </div>
                              )}
                              <div className="input-box">
                                  <h6>Email</h6>
                                  <input
                                      type="email"
                                      id="email"
                                      name="email"
                                      placeholder="Enter Email..."
                                      value={email}
                                      onChange={(e) => setEmail(e.target.value)}
                                      required
                                  />
                                  <i className="fa-regular fa-user"></i>
                              </div>
                              <div className="input-box">
                                  <h6>Password</h6>
                                  <input
                                      type={showPassword ? "text" : "password"}
                                      id="password"
                                      name="password"
                                      placeholder="Enter Password..."
                                      value={password}
                                      onChange={(e) => setPassword(e.target.value)}
                                      required
                                  />
                                  <i className="fa-solid fa-key" style={{ left: '12px', right: 'auto' }}></i>
                        <img src={showPassword ? "/images/view.png" : "/images/hide.png"} id="eyeicon" className="eyeicon" alt="Toggle password visibility" onClick={togglePassword} role="button" />
                              </div>
                              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: -4, marginBottom: 14 }}>
                                  <button
                                      type="button"
                                      onClick={openForgotModal}
                                      style={{
                                          background: 'none',
                                          border: 'none',
                                          color: '#b91c1c',
                                          fontSize: 13,
                                          fontWeight: 700,
                                          cursor: 'pointer',
                                          padding: 0,
                                          textDecoration: 'underline',
                                      }}
                                  >
                                      Forgot Password?
                                  </button>
                              </div>
                              <button type="submit" className="submit_btn" disabled={loading}>
                                  {loading ? 'Logging in...' : 'Submit'}
                              </button>
                              {needsInitialAdmin && (
                                  <div style={{ marginTop: 16, padding: '10px 12px', borderRadius: 8, background: '#FEF2F2', border: '1px solid #FCA5A5', textAlign: 'center' }}>
                                      <div style={{ fontSize: 12, color: '#991B1B', fontWeight: 700, marginBottom: 6 }}>
                                          Fresh Deployment Detected — No Admin Account Yet
                                      </div>
                                      <button
                                          type="button"
                                          onClick={() => { setSetupError(''); setSetupSuccess(''); setShowSetupModal(true); }}
                                          style={{
                                              padding: '7px 14px',
                                              borderRadius: 6,
                                              border: 'none',
                                              background: '#b91c1c',
                                              color: '#fff',
                                              fontSize: 12.5,
                                              fontWeight: 700,
                                              cursor: 'pointer',
                                          }}
                                      >
                                          <i className="fas fa-user-shield" style={{ marginRight: 6 }}></i>
                                          Initialize Primary Admin Account
                                      </button>
                                  </div>
                              )}
                          </form>
                      </div>
                      <div className="truck-image">
                          <img src="/images/truck kun 1.png" alt="Truck illustration" />
                      </div>
                  </div>
              </div>
          </div>

      {/* OWASP Enforced Security Setup Modal for First-Login Rotation */}
      {showSecuritySetup && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(15, 23, 42, 0.78)',
          backdropFilter: 'blur(6px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 999999,
          padding: 20,
        }}>
          <div style={{
            background: '#ffffff',
            borderRadius: 16,
            maxWidth: 440,
            width: '100%',
            padding: '28px 26px',
            boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.35)',
            border: '1px solid #e2e8f0',
          }}>
            <div style={{ textAlign: 'center', marginBottom: 20 }}>
              <div style={{
                width: 52,
                height: 52,
                borderRadius: '50%',
                background: '#fee2e2',
                color: '#dc2626',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 22,
                marginBottom: 12,
                border: '2px solid #fecaca'
              }}>
                <i className="fas fa-shield-alt"></i>
              </div>
              <h3 style={{ margin: '0 0 6px', color: '#1e293b', fontSize: 19, fontWeight: 700 }}>
                Security Setup Required
              </h3>
              <span style={{
                background: '#16a34a',
                color: '#ffffff',
                fontSize: 10,
                fontWeight: 800,
                padding: '3px 8px',
                borderRadius: 4,
                textTransform: 'uppercase',
                letterSpacing: '0.5px'
              }}>
                OWASP ASVS Standard
              </span>
              <p style={{ margin: '10px 0 0', color: '#64748b', fontSize: 13, lineHeight: 1.5 }}>
                You signed in with a temporary password. For your account security, you must choose a new permanent password before accessing your dashboard.
              </p>
            </div>

            {securityError && (
              <div style={{
                background: '#fef2f2',
                border: '1px solid #fecaca',
                color: '#dc2626',
                padding: '10px 14px',
                borderRadius: 8,
                fontSize: 13,
                marginBottom: 16,
                display: 'flex',
                alignItems: 'center',
                gap: 8
              }}>
                <i className="fas fa-exclamation-circle"></i>
                <span>{securityError}</span>
              </div>
            )}

            <form onSubmit={handleSecuritySubmit}>
              <div style={{ marginBottom: 14 }}>
                <label style={{ display: 'block', fontSize: 12.5, fontWeight: 600, color: '#334155', marginBottom: 6 }}>
                  New Permanent Password <span style={{ color: '#dc2626' }}>*</span>
                </label>
                <div style={{ position: 'relative' }}>
                  <input
                    type={showNewPassword ? 'text' : 'password'}
                    placeholder="Enter new password (min. 6 characters)"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '10px 40px 10px 12px',
                      borderRadius: 8,
                      border: '1px solid #cbd5e1',
                      fontSize: 13.5,
                      boxSizing: 'border-box',
                      outline: 'none',
                    }}
                    required
                  />
                  <i
                    className={`fas ${showNewPassword ? 'fa-eye-slash' : 'fa-eye'}`}
                    onClick={() => setShowNewPassword((p) => !p)}
                    style={{
                      position: 'absolute',
                      right: 12,
                      top: '50%',
                      transform: 'translateY(-50%)',
                      color: '#94a3b8',
                      cursor: 'pointer',
                      fontSize: 14,
                    }}
                  ></i>
                </div>
              </div>

              <div style={{ marginBottom: 20 }}>
                <label style={{ display: 'block', fontSize: 12.5, fontWeight: 600, color: '#334155', marginBottom: 6 }}>
                  Confirm Permanent Password <span style={{ color: '#dc2626' }}>*</span>
                </label>
                <div style={{ position: 'relative' }}>
                  <input
                    type={showConfirmNewPassword ? 'text' : 'password'}
                    placeholder="Repeat new password"
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '10px 40px 10px 12px',
                      borderRadius: 8,
                      border: '1px solid #cbd5e1',
                      fontSize: 13.5,
                      boxSizing: 'border-box',
                      outline: 'none',
                    }}
                    required
                  />
                  <i
                    className={`fas ${showConfirmNewPassword ? 'fa-eye-slash' : 'fa-eye'}`}
                    onClick={() => setShowConfirmNewPassword((p) => !p)}
                    style={{
                      position: 'absolute',
                      right: 12,
                      top: '50%',
                      transform: 'translateY(-50%)',
                      color: '#94a3b8',
                      cursor: 'pointer',
                      fontSize: 14,
                    }}
                  ></i>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 10 }}>
                <button
                  type="button"
                  onClick={handleCancelSecurity}
                  style={{
                    flex: 1,
                    padding: '11px',
                    borderRadius: 8,
                    border: '1px solid #cbd5e1',
                    background: '#f8fafc',
                    color: '#475569',
                    fontSize: 13.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingSecurity}
                  style={{
                    flex: 1.5,
                    padding: '11px',
                    borderRadius: 8,
                    border: 'none',
                    background: '#dc2626',
                    color: '#ffffff',
                    fontSize: 13.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                    boxShadow: '0 4px 12px rgba(220,38,38,0.25)',
                  }}
                >
                  {savingSecurity ? 'Saving...' : 'Activate & Continue'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Forgot Password Modal (Gmail 6-Digit OTP Verification) */}
      {showForgotModal && (
        <div style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(15, 23, 42, 0.72)',
          backdropFilter: 'blur(5px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 999999,
          padding: 20,
        }}>
          <div style={{
            background: '#ffffff',
            borderRadius: 16,
            maxWidth: 440,
            width: '100%',
            padding: '26px 24px',
            boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.35)',
            border: '1px solid #e2e8f0',
          }}>
            <div style={{ textAlign: 'center', marginBottom: 18 }}>
              <div style={{
                width: 50,
                height: 50,
                borderRadius: '50%',
                background: '#fee2e2',
                color: '#dc2626',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 20,
                marginBottom: 10,
                border: '2px solid #fecaca',
              }}>
                <i className="fas fa-envelope-open-text"></i>
              </div>
              <h3 style={{ margin: '0 0 4px', color: '#1e293b', fontSize: 18, fontWeight: 800 }}>
                {forgotStep === 1 ? 'Forgot Password' : 'Enter Verification Code'}
              </h3>
              <p style={{ margin: 0, color: '#64748b', fontSize: 12.5 }}>
                {forgotStep === 1
                  ? 'We will send a 6-digit reset code to your registered Gmail address.'
                  : 'Check your Gmail inbox and enter the 6-digit code along with your new password.'}
              </p>
            </div>

            {forgotError && (
              <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', color: '#991b1b', padding: '9px 12px', borderRadius: 8, fontSize: 12.5, fontWeight: 600, marginBottom: 12 }}>
                {forgotError}
              </div>
            )}
            {forgotSuccess && (
              <div style={{ background: '#f0fdf4', border: '1px solid #86efac', color: '#166534', padding: '9px 12px', borderRadius: 8, fontSize: 12.5, fontWeight: 600, marginBottom: 12 }}>
                {forgotSuccess}
              </div>
            )}

            {forgotStep === 1 ? (
              <form onSubmit={handleRequestResetCode} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 12.5, fontWeight: 700, color: '#334155', marginBottom: 5 }}>
                    Registered Email / Gmail
                  </label>
                  <input
                    type="email"
                    required
                    placeholder="e.g. admin@gmail.com"
                    value={forgotEmail}
                    onChange={(e) => setForgotEmail(e.target.value)}
                    style={{ width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13.5, boxSizing: 'border-box' }}
                  />
                </div>
                <div style={{ display: 'flex', gap: 10 }}>
                  <button
                    type="button"
                    onClick={() => setShowForgotModal(false)}
                    style={{ flex: 1, padding: 10, borderRadius: 8, border: '1px solid #cbd5e1', background: '#f8fafc', color: '#475569', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={forgotLoading}
                    style={{ flex: 1.5, padding: 10, borderRadius: 8, border: 'none', background: '#dc2626', color: '#ffffff', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}
                  >
                    {forgotLoading ? 'Sending Code...' : 'Send Reset Code'}
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={handleConfirmResetPassword} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>
                    6-Digit Gmail Verification Code
                  </label>
                  <input
                    type="text"
                    maxLength={6}
                    required
                    placeholder="000000"
                    value={resetCode}
                    onChange={(e) => setResetCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    style={{ width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 18, fontWeight: 800, letterSpacing: 6, textAlign: 'center', fontFamily: 'monospace', boxSizing: 'border-box' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>
                    New Password (min 6 characters)
                  </label>
                  <input
                    type="password"
                    required
                    placeholder="Enter new password"
                    value={resetNewPassword}
                    onChange={(e) => setResetNewPassword(e.target.value)}
                    style={{ width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13.5, boxSizing: 'border-box' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>
                    Confirm New Password
                  </label>
                  <input
                    type="password"
                    required
                    placeholder="Re-enter new password"
                    value={resetConfirmPassword}
                    onChange={(e) => setResetConfirmPassword(e.target.value)}
                    style={{ width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13.5, boxSizing: 'border-box' }}
                  />
                </div>
                <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
                  <button
                    type="button"
                    onClick={() => { setForgotStep(1); setForgotError(''); }}
                    style={{ flex: 1, padding: 10, borderRadius: 8, border: '1px solid #cbd5e1', background: '#f8fafc', color: '#475569', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                  >
                    Back
                  </button>
                  <button
                    type="submit"
                    disabled={forgotLoading}
                    style={{ flex: 1.6, padding: 10, borderRadius: 8, border: 'none', background: '#dc2626', color: '#ffffff', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}
                  >
                    {forgotLoading ? 'Resetting...' : 'Reset Password'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Seeder-Free Initial Admin Bootstrap Modal (Only accessible when 0 Admins exist) */}
      {showSetupModal && (
        <div style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(15, 23, 42, 0.78)',
          backdropFilter: 'blur(5px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 999999,
          padding: 20,
        }}>
          <div style={{
            background: '#ffffff',
            borderRadius: 16,
            maxWidth: 460,
            width: '100%',
            padding: '26px 24px',
            boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.35)',
            border: '1px solid #e2e8f0',
          }}>
            <h3 style={{ margin: '0 0 6px', color: '#b91c1c', fontSize: 18, fontWeight: 800 }}>
              <i className="fas fa-user-shield" style={{ marginRight: 8 }}></i>
              First-Time Deployment: Create Primary Admin
            </h3>
            <p style={{ margin: '0 0 14px', fontSize: 12.5, color: '#475569' }}>
              This one-time setup locks permanently once created. Leave password blank to auto-generate and email temporary credentials via Gmail.
            </p>
            {setupError && (
              <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', color: '#991b1b', padding: '8px 12px', borderRadius: 8, fontSize: 12.5, fontWeight: 600, marginBottom: 12 }}>
                {setupError}
              </div>
            )}
            {setupSuccess && (
              <div style={{ background: '#f0fdf4', border: '1px solid #86efac', color: '#166534', padding: '8px 12px', borderRadius: 8, fontSize: 12.5, fontWeight: 600, marginBottom: 12 }}>
                {setupSuccess}
              </div>
            )}
            <form onSubmit={handleInitialAdminSetup} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <input
                type="text"
                required
                placeholder="Full Name *"
                value={setupForm.full_name}
                onChange={(e) => setSetupForm({ ...setupForm, full_name: e.target.value })}
                style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13.5, boxSizing: 'border-box' }}
              />
              <input
                type="email"
                required
                placeholder="Administrator Gmail / Email *"
                value={setupForm.email}
                onChange={(e) => setSetupForm({ ...setupForm, email: e.target.value })}
                style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13.5, boxSizing: 'border-box' }}
              />
              <input
                type="text"
                required
                maxLength={11}
                placeholder="Mobile Number (09XXXXXXXXX) *"
                value={setupForm.phone}
                onChange={(e) => setSetupForm({ ...setupForm, phone: e.target.value.replace(/\D/g, '').slice(0, 11) })}
                style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13.5, boxSizing: 'border-box' }}
              />
              <input
                type="password"
                placeholder="Password (Optional — leave blank to email temp password)"
                value={setupForm.password}
                onChange={(e) => setSetupForm({ ...setupForm, password: e.target.value })}
                style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13.5, boxSizing: 'border-box' }}
              />
              {setupForm.password && (
                <input
                  type="password"
                  placeholder="Confirm Password"
                  value={setupForm.password_confirmation}
                  onChange={(e) => setSetupForm({ ...setupForm, password_confirmation: e.target.value })}
                  style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13.5, boxSizing: 'border-box' }}
                />
              )}
              <div style={{ display: 'flex', gap: 10, marginTop: 6 }}>
                <button
                  type="button"
                  onClick={() => setShowSetupModal(false)}
                  style={{ flex: 1, padding: 10, borderRadius: 8, border: '1px solid #cbd5e1', background: '#f8fafc', color: '#475569', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={setupLoading}
                  style={{ flex: 1.6, padding: 10, borderRadius: 8, border: 'none', background: '#b91c1c', color: '#ffffff', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}
                >
                  {setupLoading ? 'Creating Admin...' : 'Create Primary Admin'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Two-Factor Authentication (Gmail 6-Digit OTP) Modal */}
      {showTwoFactorModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.78)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 999999,
            padding: 20,
          }}
        >
          <div
            style={{
              background: '#ffffff',
              borderRadius: 16,
              maxWidth: 420,
              width: '100%',
              padding: '28px 26px',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.35)',
              border: '1px solid #e2e8f0',
            }}
          >
            <div style={{ textAlign: 'center', marginBottom: 18 }}>
              <div
                style={{
                  width: 52,
                  height: 52,
                  borderRadius: '50%',
                  background: '#eff6ff',
                  color: '#1d4ed8',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 22,
                  marginBottom: 12,
                  border: '2px solid #bfdbfe',
                }}
              >
                <i className="fas fa-shield-alt"></i>
              </div>
              <h3 style={{ margin: '0 0 6px', color: '#0f172a', fontSize: 19, fontWeight: 800 }}>
                Two-Factor Verification
              </h3>
              <p style={{ margin: 0, color: '#475569', fontSize: 13, lineHeight: 1.5 }}>
                Enter the 6-digit security code sent to <strong>{twoFactorEmailMasked}</strong>.
              </p>
            </div>

            {twoFactorInfo && (
              <div
                style={{
                  background: '#eff6ff',
                  border: '1px solid #bfdbfe',
                  color: '#1e40af',
                  padding: '9px 12px',
                  borderRadius: 8,
                  fontSize: 12.5,
                  marginBottom: 12,
                  textAlign: 'center',
                }}
              >
                {twoFactorInfo}
              </div>
            )}

            {twoFactorError && (
              <div
                style={{
                  background: '#fef2f2',
                  border: '1px solid #fecaca',
                  color: '#dc2626',
                  padding: '9px 12px',
                  borderRadius: 8,
                  fontSize: 12.5,
                  marginBottom: 12,
                  textAlign: 'center',
                }}
              >
                {twoFactorError}
              </div>
            )}

            <form onSubmit={handleVerifyTwoFactor}>
              <div style={{ marginBottom: 14 }}>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 6 }}>
                  6-Digit Verification Code
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  autoFocus
                  placeholder="000000"
                  value={twoFactorCode}
                  onChange={(e) => setTwoFactorCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  style={{
                    width: '100%',
                    padding: '12px 14px',
                    borderRadius: 10,
                    border: '1.5px solid #cbd5e1',
                    fontSize: 22,
                    fontWeight: 800,
                    letterSpacing: '8px',
                    textAlign: 'center',
                    fontFamily: 'monospace',
                    boxSizing: 'border-box',
                    color: '#0f172a',
                  }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                <button
                  type="button"
                  onClick={handleResendTwoFactor}
                  disabled={twoFactorResending || twoFactorLoading}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: '#1d4ed8',
                    fontSize: 12.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                    padding: 0,
                    textDecoration: 'underline',
                  }}
                >
                  {twoFactorResending ? 'Sending new code...' : 'Resend 6-digit code'}
                </button>
                <span style={{ fontSize: 11.5, color: '#64748b' }}>Valid for 10 mins</span>
              </div>

              <div style={{ display: 'flex', gap: 10 }}>
                <button
                  type="button"
                  onClick={() => {
                    setShowTwoFactorModal(false);
                    setTwoFactorToken('');
                    setTwoFactorCode('');
                    setTwoFactorError('');
                  }}
                  style={{
                    flex: 1,
                    padding: 11,
                    borderRadius: 8,
                    border: '1px solid #cbd5e1',
                    background: '#f8fafc',
                    color: '#475569',
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={twoFactorLoading}
                  style={{
                    flex: 1.6,
                    padding: 11,
                    borderRadius: 8,
                    border: 'none',
                    background: '#b91c1c',
                    color: '#ffffff',
                    fontSize: 13.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {twoFactorLoading ? 'Verifying...' : 'Verify & Sign In'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}

export default LoginPage;