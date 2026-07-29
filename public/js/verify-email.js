if (Auth.isLoggedIn()) {
  window.location.href = '/dashboard.html';
}

const verifyForm = document.getElementById('verify-form');
const verifyEmailInput = document.getElementById('verify-email');
const verifyCodeInput = document.getElementById('verify-code');
const verifyError = document.getElementById('verify-error');
const verifySuccess = document.getElementById('verify-success');
const verifySubmit = document.getElementById('verify-submit');
const resendCodeBtn = document.getElementById('resend-code-btn');
const changeEmailBtn = document.getElementById('change-email-btn');
const changeEmailSecurity = document.getElementById('change-email-security');
const changeEmailPassword = document.getElementById('change-email-password');
const confirmEmailChange = document.getElementById('confirm-email-change');
const cancelEmailChange = document.getElementById('cancel-email-change');
const otpInputs = [...document.querySelectorAll('#otp-inputs input')];
const verifyEmailDisplay = document.getElementById('verify-email-display');
const resendCountdown = document.getElementById('resend-countdown');
const expiryCountdown = document.getElementById('expiry-countdown');

let state = {
  email: new URLSearchParams(window.location.search).get('email') || '',
  resendAvailableAt: null,
  expiresAt: null,
  resendRemaining: null,
  codeExpired: false
};

let countdownTimer = null;

function flashError(message) {
  verifyError.textContent = message;
  verifyError.classList.remove('hidden');
  verifySuccess.classList.add('hidden');
}

function flashSuccess(message) {
  verifySuccess.textContent = message;
  verifySuccess.classList.remove('hidden');
  verifyError.classList.add('hidden');
}

function clearMessages() {
  verifyError.classList.add('hidden');
  verifySuccess.classList.add('hidden');
}

function setButtonLoading(button, loading, loadingText) {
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

function formatCountdown(ms) {
  if (ms <= 0) return '0s';
  const totalSeconds = Math.ceil(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) return `${seconds}s`;
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

function isCodeExpired() {
  if (state.codeExpired) return true;
  if (!state.expiresAt) return false;
  return Date.now() >= new Date(state.expiresAt).getTime();
}

function updateMeta() {
  const activeEmail = state.email || verifyEmailInput.value.trim();
  verifyEmailDisplay.textContent = state.email || '-';

  const now = Date.now();
  const codeExpired = isCodeExpired();
  const resendAt = state.resendAvailableAt ? new Date(state.resendAvailableAt).getTime() : now;
  const expiresAt = state.expiresAt ? new Date(state.expiresAt).getTime() : now + 10 * 60 * 1000;

  resendCountdown.textContent = codeExpired
    ? i18n.t('verification-resend-ready')
    : formatCountdown(Math.max(0, resendAt - now));
  expiryCountdown.textContent = codeExpired
    ? i18n.t('verification-code-expired')
    : formatCountdown(Math.max(0, expiresAt - now));

  const resendEnabled = codeExpired || !state.resendAvailableAt || now >= resendAt;
  const resendLimitOk = codeExpired || state.resendRemaining === null || state.resendRemaining > 0;
  resendCodeBtn.disabled = !activeEmail || !resendEnabled || !resendLimitOk;
  changeEmailBtn.disabled = !verifyEmailInput.value.trim();

  if (state.resendRemaining !== null && !codeExpired) {
    resendCodeBtn.title = `${state.resendRemaining} remaining`;
  } else {
    resendCodeBtn.title = '';
  }
}

function startCountdown() {
  if (countdownTimer) clearInterval(countdownTimer);
  updateMeta();
  countdownTimer = setInterval(updateMeta, 1000);
}

function persistState(payload) {
  if (payload?.email) {
    state.email = payload.email;
  }
  if (payload?.resendAvailableAt) {
    state.resendAvailableAt = payload.resendAvailableAt;
  }
  if (payload?.expiresAt) {
    state.expiresAt = payload.expiresAt;
  }
  if (typeof payload?.resendRemaining === 'number') {
    state.resendRemaining = payload.resendRemaining;
  }
  if (typeof payload?.codeExpired === 'boolean') {
    state.codeExpired = payload.codeExpired;
  }

  sessionStorage.setItem('classorbit_pending_verification', JSON.stringify(state));
  updateMeta();
}

async function loadVerificationState() {
  const saved = sessionStorage.getItem('classorbit_pending_verification');
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      state = { ...state, ...parsed };
    } catch {
      // ignore malformed session data
    }
  }

  if (state.email) {
    try {
      const data = await apiFetch(`/auth/verification-status?email=${encodeURIComponent(state.email)}`);
      if (data?.status) {
        state = { ...state, ...data.status };
        if (data.user?.email) state.email = data.user.email;
        sessionStorage.setItem('classorbit_pending_verification', JSON.stringify(state));
      }
    } catch {
      // keep the session state if the lookup fails; the user can still resend manually
    }
  }

  verifyEmailInput.value = state.email || verifyEmailInput.value || '';
  updateMeta();
  startCountdown();

  if (state.email && !state.emailVerified) {
    setButtonLoading(verifySubmit, true, i18n.t('verification-loading'));
    try {
      const delivery = await apiFetch('/auth/begin-verification', {
        method: 'POST',
        body: JSON.stringify({ email: state.email })
      });
      persistState({ ...delivery, codeExpired: false });
      if (delivery.sent) {
        flashSuccess(delivery.message || i18n.t('verification-resend-success'));
      }
    } catch (error) {
      flashError(error.message);
    } finally {
      setButtonLoading(verifySubmit, false);
      updateMeta();
    }
  }
}

async function handleVerificationSubmit(event) {
  event.preventDefault();
  clearMessages();

  const email = state.email || verifyEmailInput.value.trim();
  const code = verifyCodeInput.value.trim();

  if (!email || !code) {
    flashError(i18n.t('error-email-required'));
    return;
  }

  setButtonLoading(verifySubmit, true, i18n.t('verification-loading'));
  try {
    const data = await apiFetch('/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ email, code })
    });

    sessionStorage.removeItem('classorbit_pending_verification');
    localStorage.setItem('classorbit_auth_notice', data.message || i18n.t('verification-success-banner'));
    window.location.href = '/?verified=1';
  } catch (error) {
    flashError(error.message);
    if (error.code === 'VERIFICATION_EXPIRED') {
      persistState({
        codeExpired: true,
        resendAvailableAt: null,
        resendRemaining: typeof error.resendRemaining === 'number' ? error.resendRemaining : 5
      });
    }
  } finally {
    setButtonLoading(verifySubmit, false);
  }
}

async function resendCode() {
  clearMessages();
  const email = state.email || verifyEmailInput.value.trim();

  if (!email) {
    flashError(i18n.t('error-email-required'));
    return;
  }

  setButtonLoading(resendCodeBtn, true, i18n.t('verification-loading'));
  try {
    const data = await apiFetch('/auth/resend-verification', {
      method: 'POST',
      body: JSON.stringify({ email })
    });
    flashSuccess(data.message || i18n.t('verification-resend-success'));
    persistState({ ...data, codeExpired: false });
    verifyCodeInput.focus();
  } catch (error) {
    flashError(error.message);
  } finally {
    setButtonLoading(resendCodeBtn, false);
    updateMeta();
  }
}

async function changeEmail() {
  clearMessages();
  const newEmail = verifyEmailInput.value.trim();
  const currentEmail = state.email || newEmail;
  const password = changeEmailPassword.value;

  if (!newEmail) {
    flashError(i18n.t('error-email-required'));
    return;
  }

  if (newEmail === currentEmail) {
    flashSuccess(i18n.t('verification-email-unchanged'));
    return;
  }
  if (!password) {
    flashError('Enter your account password to change the email address.');
    changeEmailPassword.focus();
    return;
  }

  setButtonLoading(changeEmailBtn, true, i18n.t('verification-loading'));
  try {
    const data = await apiFetch('/auth/change-email', {
      method: 'POST',
      body: JSON.stringify({ currentEmail, newEmail, password })
    });
    persistState({ ...data, codeExpired: false });
    verifyEmailInput.value = data.email || newEmail;
    flashSuccess(data.message || i18n.t('verification-success-banner'));
    changeEmailSecurity.classList.add('hidden');
    changeEmailPassword.value = '';
    verifyCodeInput.focus();
  } catch (error) {
    flashError(error.message);
  } finally {
    setButtonLoading(changeEmailBtn, false);
  }
}

verifyForm.addEventListener('submit', handleVerificationSubmit);
resendCodeBtn.addEventListener('click', resendCode);
changeEmailBtn.addEventListener('click', () => {
  if (verifyEmailInput.value.trim() === state.email) {
    flashSuccess(i18n.t('verification-email-unchanged'));
    return;
  }
  changeEmailSecurity.classList.remove('hidden');
  changeEmailPassword.focus();
});
confirmEmailChange.addEventListener('click', changeEmail);
cancelEmailChange.addEventListener('click', () => {
  changeEmailSecurity.classList.add('hidden');
  changeEmailPassword.value = '';
  verifyEmailInput.value = state.email || '';
  clearMessages();
});

verifyEmailInput.addEventListener('input', () => {
  changeEmailBtn.disabled = !verifyEmailInput.value.trim();
});

function syncOtpValue() {
  verifyCodeInput.value = otpInputs.map((input) => input.value).join('');
}

otpInputs.forEach((input, index) => {
  input.addEventListener('input', () => {
    input.value = input.value.replace(/\D/g, '').slice(-1);
    syncOtpValue();
    if (input.value && otpInputs[index + 1]) otpInputs[index + 1].focus();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Backspace' && !input.value && otpInputs[index - 1]) {
      otpInputs[index - 1].focus();
    }
  });
  input.addEventListener('paste', (event) => {
    const digits = event.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (!digits) return;
    event.preventDefault();
    digits.split('').forEach((digit, digitIndex) => {
      if (otpInputs[digitIndex]) otpInputs[digitIndex].value = digit;
    });
    syncOtpValue();
    otpInputs[Math.min(digits.length, 6) - 1]?.focus();
  });
});

document.querySelectorAll('.lang-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.lang-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    i18n.setLang(btn.dataset.lang);
    updateMeta();
  });
});

document.querySelectorAll('.lang-btn').forEach((b) => b.classList.remove('active'));
document.querySelector(`.lang-btn[data-lang="${i18n.currentLang}"]`)?.classList.add('active');

loadVerificationState();
