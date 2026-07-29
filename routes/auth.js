/**
 * routes/auth.js
 * -----------------------------------------------------------------------
 * POST /api/auth/signup              -> create a pending account and send OTP
 * POST /api/auth/login               -> log in and receive a JWT
 * POST /api/auth/verify-email        -> verify OTP and activate account
 * POST /api/auth/resend-verification  -> resend OTP with rate limits
 * POST /api/auth/change-email        -> update the pending email and resend OTP
 * GET  /api/auth/verification-status -> inspect pending verification state
 * GET  /api/auth/me                  -> return the currently logged-in user
 * -----------------------------------------------------------------------
 */

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { load, save, nextId } = require('../db');
const { authMiddleware, SECRET } = require('../middleware/auth');
const { normalizeClassName, classRoomId } = require('../classroom');
const { t } = require('../utils/locale');
const { sendVerificationEmail } = require('../utils/emailService');

const router = express.Router();

const VERIFICATION_CODE_TTL_MS = 10 * 60 * 1000;
const VERIFICATION_RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_RESEND_ATTEMPTS = 5;
const MAX_VERIFY_ATTEMPTS = 6;

function nowIso() {
  return new Date().toISOString();
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeEmail(email));
}

function buildError(req, english, japanese, status = 400, extra = {}) {
  return { status, body: { error: t(req, english, japanese), ...extra } };
}

function publicUser(user) {
  if (!user) return null;
  const {
    password,
    verificationCodeHash,
    verificationExpiresAt,
    verificationSentAt,
    verificationAttemptCount,
    verificationResendCount,
    verificationLastSentAt,
    verificationPendingEmail,
    ...rest
  } = user;
  return rest;
}

function applyClassMetadata(user, className) {
  const cleanClassName = String(className || '').trim();
  user.className = cleanClassName || null;
  user.classKey = normalizeClassName(cleanClassName);
  user.classRoomId = classRoomId(cleanClassName);
}

function sanitizeForAuth(user) {
  if (!user.createdAt) user.createdAt = nowIso();
  if (typeof user.emailVerified !== 'boolean') user.emailVerified = true;
  if (!('emailVerifiedAt' in user)) user.emailVerifiedAt = user.emailVerified ? user.createdAt : null;
  if (!('verificationCodeHash' in user)) user.verificationCodeHash = null;
  if (!('verificationExpiresAt' in user)) user.verificationExpiresAt = null;
  if (!('verificationSentAt' in user)) user.verificationSentAt = null;
  if (!('verificationAttemptCount' in user)) user.verificationAttemptCount = 0;
  if (!('verificationResendCount' in user)) user.verificationResendCount = 0;
  if (!('verificationLastSentAt' in user)) user.verificationLastSentAt = null;
  if (!('verificationPendingEmail' in user)) user.verificationPendingEmail = null;
}

function loadAuthData() {
  const data = load();
  let changed = false;

  data.users.forEach((user) => {
    const snapshot = JSON.stringify(user);
    sanitizeForAuth(user);
    if (snapshot !== JSON.stringify(user)) changed = true;
  });

  if (changed) save(data);
  return data;
}

function findUserByEmail(data, email) {
  const target = normalizeEmail(email);
  return data.users.find((user) => normalizeEmail(user.email) === target);
}

function signToken(user) {
  return jwt.sign(
    {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      className: user.className,
      classKey: user.classKey,
      classRoomId: user.classRoomId
    },
    SECRET,
    { expiresIn: '7d' }
  );
}

function generateVerificationCode() {
  return String(crypto.randomInt(100000, 1000000));
}

function isVerificationCodeExpired(user) {
  if (!user?.verificationExpiresAt) return true;
  return Date.now() > new Date(user.verificationExpiresAt).getTime();
}

function buildVerificationResponse(user, extra = {}) {
  return {
    email: user.email,
    expiresAt: user.verificationExpiresAt,
    sentAt: user.verificationSentAt,
    resendAvailableAt: user.verificationLastSentAt
      ? new Date(new Date(user.verificationLastSentAt).getTime() + VERIFICATION_RESEND_COOLDOWN_MS).toISOString()
      : null,
    resendRemaining: Math.max(0, MAX_RESEND_ATTEMPTS - (user.verificationResendCount || 0)),
    ...extra
  };
}

async function issueVerificationCode(user, data, reason = 'signup') {
  const previousState = {
    verificationCodeHash: user.verificationCodeHash,
    verificationExpiresAt: user.verificationExpiresAt,
    verificationSentAt: user.verificationSentAt,
    verificationAttemptCount: user.verificationAttemptCount,
    verificationResendCount: user.verificationResendCount,
    verificationLastSentAt: user.verificationLastSentAt,
    verificationPendingEmail: user.verificationPendingEmail
  };
  const code = generateVerificationCode();
  user.verificationCodeHash = await bcrypt.hash(code, 10);
  user.verificationExpiresAt = new Date(Date.now() + VERIFICATION_CODE_TTL_MS).toISOString();
  user.verificationSentAt = nowIso();
  user.verificationLastSentAt = user.verificationSentAt;
  user.verificationAttemptCount = 0;
  user.verificationPendingEmail = user.email;
  if (reason === 'resend' || reason === 'change-email') {
    user.verificationResendCount = Math.min((user.verificationResendCount || 0) + 1, MAX_RESEND_ATTEMPTS);
  }

  save(data);

  try {
    await sendVerificationEmail({
      to: user.email,
      name: user.name,
      code,
      expiresInMinutes: 10
    });
  } catch (error) {
    Object.assign(user, previousState);
    save(data);
    throw error;
  }

  return {
    email: user.email,
    expiresAt: user.verificationExpiresAt,
    sentAt: user.verificationSentAt,
    resendAvailableAt: new Date(Date.now() + VERIFICATION_RESEND_COOLDOWN_MS).toISOString(),
    resendRemaining: Math.max(0, MAX_RESEND_ATTEMPTS - (user.verificationResendCount || 0))
  };
}

function getVerificationState(user) {
  if (!user) return null;
  const codeExpired = isVerificationCodeExpired(user);
  return {
    email: user.email,
    emailVerified: !!user.emailVerified,
    codeExpired,
    expiresAt: user.verificationExpiresAt,
    resendAvailableAt: codeExpired
      ? null
      : user.verificationLastSentAt
        ? new Date(new Date(user.verificationLastSentAt).getTime() + VERIFICATION_RESEND_COOLDOWN_MS).toISOString()
        : null,
    resendRemaining: codeExpired
      ? MAX_RESEND_ATTEMPTS
      : Math.max(0, MAX_RESEND_ATTEMPTS - (user.verificationResendCount || 0)),
    attemptsRemaining: Math.max(0, MAX_VERIFY_ATTEMPTS - (user.verificationAttemptCount || 0))
  };
}

function requirePendingUser(req, res, email) {
  const data = loadAuthData();
  const user = findUserByEmail(data, email);

  if (!user) {
    res.status(404).json({ error: t(req, 'No account was found for that email', 'そのメールアドレスのアカウントが見つかりません') });
    return { data: null, user: null };
  }

  if (user.emailVerified) {
    res.status(409).json({ error: t(req, 'That account is already verified', 'そのアカウントはすでに認証済みです') });
    return { data: null, user: null };
  }

  return { data, user };
}

// ---------------------------------------------------------------------
// SIGN UP
// ---------------------------------------------------------------------
router.post('/signup', async (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = normalizeEmail(req.body.email);
  const password = String(req.body.password || '');
  const role = String(req.body.role || '').trim().toLowerCase();
  const className = String(req.body.className || '').trim();

  if (!name || !email || !password || !role || !className) {
    return res.status(400).json({ error: t(req, 'Full name, email, password, role and class name are required', '氏名、メールアドレス、パスワード、役割、クラス名を入力してください') });
  }
  if (!isValidEmail(email)) {
    return res.status(400).json({ error: t(req, 'Enter a valid email address', '有効なメールアドレスを入力してください') });
  }
  if (!['teacher', 'student'].includes(role)) {
    return res.status(400).json({ error: t(req, 'Role must be teacher or student', '役割は教師または学生である必要があります') });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: t(req, 'Password must be at least 6 characters', 'パスワードは6文字以上である必要があります') });
  }

  const data = loadAuthData();
  const existing = findUserByEmail(data, email);
  if (existing && existing.emailVerified) {
    return res.status(409).json({ error: t(req, 'An account with this email already exists', 'このメールアドレスのアカウントは既に存在します') });
  }

  if (existing && !existing.emailVerified) {
    if (existing.role !== role) {
      return res.status(403).json({
        error: t(
          req,
          `This account is registered as a ${existing.role}. Please use the ${existing.role} sign up tab.`,
          existing.role === 'teacher'
            ? 'このアカウントは教師として登録されています。教師タブで続行してください。'
            : 'このアカウントは学生として登録されています。学生タブで続行してください。'
        )
      });
    }

    existing.name = name;
    existing.password = await bcrypt.hash(password, 10);
    applyClassMetadata(existing, className);
    save(data);

    return res.json({
      verificationRequired: true,
      deliveryPending: true,
      message: t(req, 'Continue to email verification to receive your code.', 'メール認証ページに進むと確認コードが送信されます。'),
      ...buildVerificationResponse(existing, getVerificationState(existing)),
      user: publicUser(existing)
    });
  }

  const hashedPassword = await bcrypt.hash(password, 10);

  const user = {
    id: nextId(data, 'users'),
    name,
    email,
    password: hashedPassword,
    role,
    avatar: null,
    status: 'offline',
    createdAt: nowIso(),
    emailVerified: false,
    emailVerifiedAt: null,
    verificationCodeHash: null,
    verificationExpiresAt: null,
    verificationSentAt: null,
    verificationAttemptCount: 0,
    verificationResendCount: 0,
    verificationLastSentAt: null,
    verificationPendingEmail: null,
    headline: '',
    bio: '',
    phone: ''
  };
  applyClassMetadata(user, className);
  data.users.push(user);
  save(data);
  res.status(201).json({
    verificationRequired: true,
    deliveryPending: true,
    message: t(req, 'Continue to email verification to receive your code.', 'メール認証ページに進むと確認コードが送信されます。'),
    ...buildVerificationResponse(user, getVerificationState(user)),
    user: publicUser(user)
  });
});

// ---------------------------------------------------------------------
// LOGIN
// ---------------------------------------------------------------------
router.post('/login', async (req, res) => {
  const email = normalizeEmail(req.body.email);
  const password = String(req.body.password || '');
  const role = String(req.body.role || '').trim().toLowerCase();
  const className = String(req.body.className || '').trim();

  if (!email || !password || !role || !className) {
    return res.status(400).json({ error: t(req, 'Email, password, role and class name are required', 'メールアドレス、パスワード、役割、クラス名を入力してください') });
  }

  const data = loadAuthData();
  const user = findUserByEmail(data, email);

  if (!user) {
    return res.status(401).json({ error: t(req, 'Invalid email or password', 'メールアドレスまたはパスワードが正しくありません') });
  }

  if (user.role !== role) {
    return res.status(403).json({
      error: t(
        req,
        `This account is registered as a ${user.role}. Please use the ${user.role} login.`,
        user.role === 'teacher'
          ? 'このアカウントは教師として登録されています。教師ログインをご利用ください。'
          : 'このアカウントは学生として登録されています。学生ログインをご利用ください。'
      )
    });
  }

  if (user.className && normalizeClassName(user.className) !== normalizeClassName(className)) {
    return res.status(403).json({ error: t(req, 'Class name does not match this account', 'クラス名がこのアカウントと一致しません') });
  }

  const match = await bcrypt.compare(password, user.password);
  if (!match) {
    return res.status(401).json({ error: t(req, 'Invalid email or password', 'メールアドレスまたはパスワードが正しくありません') });
  }

  if (!user.emailVerified) {
    const verification = getVerificationState(user);
    return res.status(403).json({
      code: 'EMAIL_NOT_VERIFIED',
      error: t(req, 'Please verify your email before signing in.', 'サインインする前にメールアドレスを認証してください。'),
      ...verification
    });
  }

  if (!user.className && className) {
    applyClassMetadata(user, className);
    save(data);
  }

  const token = signToken(user);
  res.json({ token, user: publicUser(user) });
});

// ---------------------------------------------------------------------
// BEGIN VERIFICATION ON PAGE ENTRY
// ---------------------------------------------------------------------
router.post('/begin-verification', async (req, res) => {
  const email = normalizeEmail(req.body.email);
  if (!email) {
    return res.status(400).json({ error: t(req, 'Email is required', 'メールアドレスを入力してください') });
  }

  const { data, user } = requirePendingUser(req, res, email);
  if (!data || !user) return;

  const codeExpired = isVerificationCodeExpired(user);
  const missingCode = !user.verificationCodeHash || !user.verificationExpiresAt;
  const lastSentAt = user.verificationLastSentAt ? new Date(user.verificationLastSentAt).getTime() : 0;
  const coolingDown = lastSentAt && Date.now() - lastSentAt < VERIFICATION_RESEND_COOLDOWN_MS;

  if (!missingCode && !codeExpired && coolingDown) {
    return res.json({
      sent: false,
      message: t(req, 'A verification code was already sent. Check your inbox.', '確認コードはすでに送信されています。受信トレイをご確認ください。'),
      ...buildVerificationResponse(user, getVerificationState(user))
    });
  }

  if (codeExpired || missingCode) {
    user.verificationResendCount = 0;
    user.verificationAttemptCount = 0;
    save(data);
  }

  try {
    const verification = await issueVerificationCode(user, data, missingCode ? 'signup' : 'resend');
    return res.json({
      sent: true,
      message: t(req, 'Verification code sent to your email', '確認コードをメールアドレスに送信しました'),
      ...verification
    });
  } catch (err) {
    console.error('[auth/begin-verification] verification email failed:', err);
    return res.status(503).json({
      error: t(req, 'Unable to send verification email. Please try again later.', '確認メールを送信できませんでした。しばらくしてからもう一度お試しください。')
    });
  }
});

// ---------------------------------------------------------------------
// VERIFY EMAIL
// ---------------------------------------------------------------------
router.post('/verify-email', async (req, res) => {
  const email = normalizeEmail(req.body.email);
  const code = String(req.body.code || '').replace(/\s/g, '');

  if (!email || !code) {
    return res.status(400).json({ error: t(req, 'Email and verification code are required', 'メールアドレスと確認コードを入力してください') });
  }
  if (!/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: t(req, 'Enter the 6-digit verification code', '6桁の確認コードを入力してください') });
  }

  const data = loadAuthData();
  const user = findUserByEmail(data, email);

  if (!user) {
    return res.status(404).json({ error: t(req, 'No account was found for that email', 'そのメールアドレスのアカウントが見つかりません') });
  }

  if (user.emailVerified) {
    return res.json({ verified: true, message: t(req, 'Email already verified', 'メールアドレスはすでに認証済みです') });
  }

  if (!user.verificationCodeHash || !user.verificationExpiresAt) {
    return res.status(400).json({ error: t(req, 'Please request a new verification code', '新しい確認コードを再送してください') });
  }

  if (isVerificationCodeExpired(user)) {
    return res.status(400).json({
      error: t(req, 'Verification code expired. Please resend it.', '確認コードの有効期限が切れました。再送してください。'),
      code: 'VERIFICATION_EXPIRED',
      ...getVerificationState(user)
    });
  }

  if ((user.verificationAttemptCount || 0) >= MAX_VERIFY_ATTEMPTS) {
    return res.status(429).json({ error: t(req, 'Too many attempts. Please resend the code.', '試行回数が多すぎます。コードを再送してください。') });
  }

  const match = await bcrypt.compare(code, user.verificationCodeHash);
  if (!match) {
    user.verificationAttemptCount = (user.verificationAttemptCount || 0) + 1;
    save(data);
    return res.status(401).json({
      error: t(req, 'Invalid verification code', '確認コードが正しくありません'),
      attemptsRemaining: Math.max(0, MAX_VERIFY_ATTEMPTS - user.verificationAttemptCount)
    });
  }

  user.emailVerified = true;
  user.emailVerifiedAt = nowIso();
  user.verificationCodeHash = null;
  user.verificationExpiresAt = null;
  user.verificationSentAt = null;
  user.verificationAttemptCount = 0;
  user.verificationResendCount = 0;
  user.verificationLastSentAt = null;
  user.verificationPendingEmail = null;
  save(data);

  res.json({
    verified: true,
    message: t(req, 'Email verified successfully. You can now sign in.', 'メールアドレスの認証が完了しました。サインインできます。'),
    user: publicUser(user)
  });
});

// ---------------------------------------------------------------------
// RESEND VERIFICATION
// ---------------------------------------------------------------------
router.post('/resend-verification', async (req, res) => {
  const email = normalizeEmail(req.body.email);
  if (!email) {
    return res.status(400).json({ error: t(req, 'Email is required', 'メールアドレスを入力してください') });
  }

  const { data, user } = requirePendingUser(req, res, email);
  if (!data || !user) return;

  if (user.emailVerified) {
    return res.status(409).json({ error: t(req, 'That account is already verified', 'そのアカウントはすでに認証済みです') });
  }

  const codeExpired = isVerificationCodeExpired(user);

  if (codeExpired) {
    user.verificationResendCount = 0;
    user.verificationAttemptCount = 0;
    save(data);
  }

  if (!codeExpired && (user.verificationResendCount || 0) >= MAX_RESEND_ATTEMPTS) {
    return res.status(429).json({ error: t(req, 'You have reached the resend limit', '再送回数の上限に達しました') });
  }

  if (
    !codeExpired
    && user.verificationLastSentAt
    && Date.now() - new Date(user.verificationLastSentAt).getTime() < VERIFICATION_RESEND_COOLDOWN_MS
  ) {
    return res.status(429).json({
      error: t(req, 'Please wait before requesting another code', '次のコードをリクエストする前にお待ちください'),
      resendAvailableAt: new Date(new Date(user.verificationLastSentAt).getTime() + VERIFICATION_RESEND_COOLDOWN_MS).toISOString()
    });
  }

  try {
    const verification = await issueVerificationCode(user, data, 'resend');
    res.json({
      message: t(req, 'Verification code resent', '確認コードを再送しました'),
      ...verification,
      user: publicUser(user)
    });
  } catch (err) {
    console.error('[auth/resend-verification] verification email failed:', err);
    return res.status(503).json({
      error: t(req, 'Unable to send verification email. Please try again later.', '確認メールを送信できませんでした。しばらくしてからもう一度お試しください。')
    });
  }
});

// ---------------------------------------------------------------------
// CHANGE EMAIL FOR PENDING ACCOUNT
// ---------------------------------------------------------------------
router.post('/change-email', async (req, res) => {
  const currentEmail = normalizeEmail(req.body.currentEmail);
  const newEmail = normalizeEmail(req.body.newEmail);
  const password = String(req.body.password || '');

  if (!currentEmail || !newEmail || !password) {
    return res.status(400).json({ error: t(req, 'Current email, new email and password are required', '現在のメールアドレス、新しいメールアドレス、パスワードを入力してください') });
  }

  if (!isValidEmail(newEmail)) {
    return res.status(400).json({ error: t(req, 'Enter a valid email address', '有効なメールアドレスを入力してください') });
  }

  const data = loadAuthData();
  const currentUser = findUserByEmail(data, currentEmail);
  if (!currentUser) {
    return res.status(404).json({ error: t(req, 'No account was found for that email', 'そのメールアドレスのアカウントが見つかりません') });
  }

  if (currentUser.emailVerified) {
    return res.status(409).json({ error: t(req, 'That account is already verified', 'そのアカウントはすでに認証済みです') });
  }

  const passwordMatches = await bcrypt.compare(password, currentUser.password);
  if (!passwordMatches) {
    return res.status(401).json({ error: t(req, 'Password is incorrect', 'パスワードが正しくありません') });
  }

  const duplicate = findUserByEmail(data, newEmail);
  if (duplicate && duplicate.id !== currentUser.id) {
    return res.status(409).json({ error: t(req, 'An account with this email already exists', 'このメールアドレスのアカウントは既に存在します') });
  }

  const previousEmail = currentUser.email;
  currentUser.email = newEmail;

  try {
    const verification = await issueVerificationCode(currentUser, data, 'change-email');

    res.json({
      message: t(req, 'Verification email updated and resent', '確認メールアドレスを更新し、再送しました'),
      ...verification,
      user: publicUser(currentUser)
    });
  } catch (err) {
    currentUser.email = previousEmail;
    save(data);
    console.error('[auth/change-email] verification email failed:', err);
    return res.status(503).json({
      error: t(req, 'Unable to send verification email. Please try again later.', '確認メールを送信できませんでした。しばらくしてからもう一度お試しください。')
    });
  }
});

// ---------------------------------------------------------------------
// VERIFICATION STATUS
// ---------------------------------------------------------------------
router.get('/verification-status', (req, res) => {
  const email = normalizeEmail(req.query.email);
  if (!email) {
    return res.status(400).json({ error: t(req, 'Email is required', 'メールアドレスを入力してください') });
  }

  const data = loadAuthData();
  const user = findUserByEmail(data, email);
  if (!user) {
    return res.status(404).json({ error: t(req, 'No account was found for that email', 'そのメールアドレスのアカウントが見つかりません') });
  }

  res.json({ status: getVerificationState(user), user: publicUser(user) });
});

// ---------------------------------------------------------------------
// CURRENT USER
// ---------------------------------------------------------------------
router.get('/me', authMiddleware, (req, res) => {
  const data = loadAuthData();
  const user = data.users.find((u) => u.id === req.user.id);
  if (!user) return res.status(404).json({ error: t(req, 'User not found', 'ユーザーが見つかりません') });
  res.json({ user: publicUser(user) });
});

module.exports = router;
