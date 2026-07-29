/**
 * js/auth.js
 * -----------------------------------------------------------------------
 * Handles the role tabs (Teacher/Student), login/signup mode tabs,
 * and submits the forms to /api/auth/login and /api/auth/signup.
 * -----------------------------------------------------------------------
 */

if (Auth.isLoggedIn()) {
  window.location.href = '/dashboard.html';
}

let selectedRole = 'student';
let currentMode = 'login';

const roleTabs = document.querySelectorAll('.role-tab');
const modeTabs = document.querySelectorAll('.mode-tab');
const langBtns = document.querySelectorAll('.lang-btn');
const loginForm = document.getElementById('login-form');
const signupForm = document.getElementById('signup-form');
const errorBox = document.getElementById('auth-error');
const successBox = document.getElementById('auth-success');
const verificationCta = document.getElementById('verification-cta');
const verificationCtaMessage = document.getElementById('verification-cta-message');
const resendVerificationBtn = document.getElementById('resend-verification-btn');
const openVerificationPage = document.getElementById('open-verification-page');
const loginRoleLabel = document.getElementById('login-role-label');
const signupRoleLabel = document.getElementById('signup-role-label');
const loginSubmitBtn = document.getElementById('login-submit-btn');
const signupSubmitBtn = document.getElementById('signup-submit-btn');
const authHeading = document.getElementById('auth-heading');
const selectedRoleStatus = document.getElementById('selected-role-status');

function showError(msg) {
  errorBox.textContent = msg;
  errorBox.classList.remove('hidden');
  successBox.classList.add('hidden');
}

function clearError() {
  errorBox.classList.add('hidden');
}

function showSuccess(msg) {
  successBox.textContent = msg;
  successBox.classList.remove('hidden');
  errorBox.classList.add('hidden');
}

function hideVerificationCta() {
  verificationCta.classList.add('hidden');
  verificationCtaMessage.textContent = '';
  resendVerificationBtn.disabled = false;
}

function showVerificationCta(message, email) {
  verificationCtaMessage.textContent = message;
  verificationCta.classList.remove('hidden');
  if (email) {
    openVerificationPage.href = `/verify-email.html?email=${encodeURIComponent(email)}`;
    resendVerificationBtn.dataset.email = email;
    resendVerificationBtn.disabled = false;
  }
}

function setLoadingState(button, loading, loadingText) {
  if (!button) return;
  if (loading) {
    if (!button.dataset.originalHtml) {
      button.dataset.originalHtml = button.innerHTML;
    }
    button.disabled = true;
    button.classList.add('is-loading');
    button.innerHTML = `<span class="loading-spinner" aria-hidden="true"></span><span>${loadingText}</span>`;
  } else {
    button.disabled = false;
    button.classList.remove('is-loading');
    if (button.dataset.originalHtml) {
      button.innerHTML = button.dataset.originalHtml;
    }
  }
}

function updateLabels() {
  const loginKey = `btn-login-${selectedRole}`;
  const signupKey = `btn-signup-${selectedRole}`;
  loginRoleLabel.dataset.i18n = loginKey;
  signupRoleLabel.dataset.i18n = signupKey;
  if (currentMode === 'login') {
    loginRoleLabel.textContent = i18n.t(loginKey);
  } else {
    signupRoleLabel.textContent = i18n.t(signupKey);
  }
  if (authHeading) {
    authHeading.textContent = currentMode === 'login' ? 'Enter your orbit' : 'Create your orbit';
  }
  roleTabs.forEach((tab) => {
    const active = tab.dataset.role === selectedRole;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-pressed', String(active));
  });
  if (selectedRoleStatus) {
    selectedRoleStatus.querySelector('b').textContent = selectedRole === 'teacher'
      ? 'Teacher access selected'
      : 'Student access selected';
  }
}

function validateEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
}

function validateLogin() {
  const email = document.getElementById('login-email').value.trim();
  const className = document.getElementById('login-class').value.trim();
  const password = document.getElementById('login-password').value;
  if (!validateEmail(email)) return i18n.t('error-email-required');
  if (!className) return i18n.t('error-class-required');
  if (!password) return i18n.t('error-password-required');
  return null;
}

function validateSignup() {
  const name = document.getElementById('signup-name').value.trim();
  const email = document.getElementById('signup-email').value.trim();
  const className = document.getElementById('signup-class').value.trim();
  const password = document.getElementById('signup-password').value;
  const confirmPassword = document.getElementById('signup-password-confirm').value;

  if (!name) return i18n.t('error-name-required');
  if (!validateEmail(email)) return i18n.t('error-email-required');
  if (!className) return i18n.t('error-class-required');
  if (!password || password.length < 6) return i18n.t('error-password-required');
  if (password !== confirmPassword) return i18n.t('error-passwords-mismatch');
  return null;
}

function rememberPendingVerification(payload) {
  let previous = {};
  try {
    previous = JSON.parse(sessionStorage.getItem('classorbit_pending_verification') || '{}');
  } catch {
    previous = {};
  }
  sessionStorage.setItem('classorbit_pending_verification', JSON.stringify({ ...previous, ...payload }));
}

function prefillVerification(email, verification = {}) {
  if (!email) return;
  rememberPendingVerification({ ...verification, email });
  window.location.href = `/verify-email.html?email=${encodeURIComponent(email)}`;
}

const authNotice = localStorage.getItem('classorbit_auth_notice') || new URLSearchParams(window.location.search).get('verified');
if (authNotice) {
  showSuccess(typeof authNotice === 'string' && authNotice !== '1' ? authNotice : i18n.t('verification-success-banner'));
  localStorage.removeItem('classorbit_auth_notice');
  if (window.location.search.includes('verified=1')) {
    window.history.replaceState({}, document.title, window.location.pathname);
  }
}

// --- Language toggle ---
langBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    langBtns.forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    i18n.setLang(btn.dataset.lang);
    updateLabels();
  });
});

// Set initial active language button
document.querySelector(`.lang-btn[data-lang="${i18n.currentLang}"]`)?.classList.add('active');

// --- Role tab switching (Teacher / Student) ---
roleTabs.forEach((tab) => {
  tab.addEventListener('click', () => {
    selectedRole = tab.dataset.role;
    updateLabels();
    clearError();
    hideVerificationCta();
  });
});

// --- Mode tab switching (Login / Sign Up) ---
modeTabs.forEach((tab) => {
  tab.addEventListener('click', () => {
    modeTabs.forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    currentMode = tab.dataset.mode;
    loginForm.classList.toggle('hidden', currentMode !== 'login');
    signupForm.classList.toggle('hidden', currentMode !== 'signup');
    updateLabels();
    clearError();
    hideVerificationCta();
  });
});

updateLabels();

document.querySelectorAll('[data-password-target]').forEach((button) => {
  button.addEventListener('click', () => {
    const input = document.getElementById(button.dataset.passwordTarget);
    if (!input) return;
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    button.textContent = show ? 'Hide' : 'Show';
    button.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  });
});

document.getElementById('signup-password')?.addEventListener('input', (event) => {
  const value = event.target.value;
  const meter = document.querySelector('.password-meter');
  const label = document.getElementById('password-strength');
  let strength = 0;
  if (value.length >= 6) strength += 1;
  if (/[a-z]/i.test(value) && /\d/.test(value)) strength += 1;
  if (value.length >= 10 && /[^a-z0-9]/i.test(value)) strength += 1;
  meter?.setAttribute('data-strength', String(strength));
  if (label) label.textContent = ['Use 6 or more characters', 'Good start', 'Strong password', 'Excellent password'][strength];
});

resendVerificationBtn?.addEventListener('click', async () => {
  const email = resendVerificationBtn.dataset.email || document.getElementById('login-email').value.trim();
  if (!email) {
    showError(i18n.t('error-email-required'));
    return;
  }
  setLoadingState(resendVerificationBtn, true, i18n.t('verification-loading'));
  try {
    const data = await apiFetch('/auth/resend-verification', {
      method: 'POST',
      body: JSON.stringify({ email })
    });
    rememberPendingVerification(data);
    prefillVerification(email, data);
  } catch (err) {
    showError(err.message);
  } finally {
    setLoadingState(resendVerificationBtn, false);
  }
});

// --- Login ---
loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearError();
  hideVerificationCta();

  const validationError = validateLogin();
  if (validationError) {
    showError(validationError);
    return;
  }

  const email = document.getElementById('login-email').value.trim();
  const password = document.getElementById('login-password').value;
  const className = document.getElementById('login-class').value.trim();

  setLoadingState(loginSubmitBtn, true, i18n.t('verification-loading'));

  try {
    const data = await apiFetch('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password, className, role: selectedRole })
    });
    Auth.setToken(data.token);
    Auth.setUser(data.user);
    window.location.href = '/dashboard.html';
  } catch (err) {
    showError(err.message);
    if (err.code === 'EMAIL_NOT_VERIFIED' || String(err.message).includes('verify your email')) {
      showVerificationCta(i18n.t('verification-needed-message'), err.email || email);
    }
  }
  finally {
    setLoadingState(loginSubmitBtn, false);
  }
});

// --- Signup ---
signupForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearError();
  hideVerificationCta();

  const validationError = validateSignup();
  if (validationError) {
    showError(validationError);
    return;
  }

  const name = document.getElementById('signup-name').value.trim();
  const email = document.getElementById('signup-email').value.trim();
  const className = document.getElementById('signup-class').value.trim();
  const password = document.getElementById('signup-password').value;

  setLoadingState(signupSubmitBtn, true, i18n.t('verification-loading'));

  try {
    const data = await apiFetch('/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ name, email, className, password, role: selectedRole })
    });

    if (data.verificationRequired) {
      rememberPendingVerification(data);
      prefillVerification(data.email || email, data);
      return;
    }

    if (data.token) {
      Auth.setToken(data.token);
      Auth.setUser(data.user);
      window.location.href = '/dashboard.html';
    }
  } catch (err) {
    showError(err.message);
    if (err.code === 'EMAIL_NOT_VERIFIED' || String(err.message).toLowerCase().includes('verify')) {
      showVerificationCta(i18n.t('verification-needed-message'), err.email || email);
      rememberPendingVerification(err.data || {});
    }
  }
  finally {
    setLoadingState(signupSubmitBtn, false);
  }
});
