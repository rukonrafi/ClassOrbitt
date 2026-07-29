/**
 * middleware/auth.js
 * -----------------------------------------------------------------------
 * authMiddleware  -> verifies the JWT sent in the "Authorization" header
 *                    and attaches the decoded user info to req.user
 * teacherOnly     -> simple role guard, used after authMiddleware
 * -----------------------------------------------------------------------
 */

const jwt = require('jsonwebtoken');
const { load } = require('../db');
const { classRoomId, normalizeClassName } = require('../classroom');
const { t } = require('../utils/locale');

// In production, set this via an environment variable!
const SECRET = process.env.JWT_SECRET || 'classorbit_super_secret_key_change_me';

function authMiddleware(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: t(req, 'No token provided', 'トークンが提供されていません') });
  }
  const token = header.split(' ')[1];
  try {
    const decoded = jwt.verify(token, SECRET);
    req.user = decoded; // { id, name, email, role }
    req.user.className = req.user.className || null;
    req.user.classKey = req.user.classKey || normalizeClassName(req.user.className);
    req.user.classRoomId = req.user.classRoomId || classRoomId(req.user.className);

    const data = load();
    const dbUser = data.users.find((u) => u.id === req.user.id);
    if (!dbUser) {
      return res.status(401).json({ error: t(req, 'User not found', 'ユーザーが見つかりません') });
    }
    if (!dbUser.emailVerified) {
      return res.status(403).json({
        code: 'EMAIL_NOT_VERIFIED',
        error: t(req, 'Please verify your email before signing in.', 'サインインする前にメールアドレスを認証してください。')
      });
    }
    req.user = {
      ...req.user,
      id: dbUser.id,
      name: dbUser.name,
      email: dbUser.email,
      role: dbUser.role,
      className: dbUser.className || null,
      classKey: normalizeClassName(dbUser.className),
      classRoomId: classRoomId(dbUser.className)
    };

    next();
  } catch (err) {
    return res.status(401).json({ error: t(req, 'Invalid or expired token', 'トークンが無効または期限切れです') });
  }
}

function teacherOnly(req, res, next) {
  if (req.user.role !== 'teacher') {
    return res.status(403).json({ error: t(req, 'Only teachers can do this', '教師のみ実行できます') });
  }
  next();
}

module.exports = { authMiddleware, teacherOnly, SECRET };
