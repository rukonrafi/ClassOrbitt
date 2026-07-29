/**
 * routes/users.js
 * -----------------------------------------------------------------------
 * GET  /api/users          -> list all users (for the Direct Message list)
 * PUT  /api/users/profile  -> update display name
 * POST /api/users/avatar   -> upload/replace profile picture
 * -----------------------------------------------------------------------
 */

const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { load, save } = require('../db');
const { authMiddleware, teacherOnly } = require('../middleware/auth');
const { sameClass, classRoomId } = require('../classroom');
const { t } = require('../utils/locale');

const router = express.Router();

// ---------------------------------------------------------------------
// Multer setup for avatar uploads
// ---------------------------------------------------------------------
const AVATAR_DIR = path.join(__dirname, '..', 'uploads', 'avatars');
fs.mkdirSync(AVATAR_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, AVATAR_DIR),
  filename: (req, file, cb) => {
    const safeName = `${req.user.id}_${Date.now()}${path.extname(file.originalname)}`;
    cb(null, safeName);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB max for avatars
  fileFilter: (req, file, cb) => {
    if (!file.mimetype.startsWith('image/')) {
      return cb(new Error(t(req, 'Avatar must be an image file', 'アバターは画像ファイルである必要があります')));
    }
    cb(null, true);
  }
});

function publicUser(user) {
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

// ---------------------------------------------------------------------
// LIST USERS (for Direct Message contact list)
// ---------------------------------------------------------------------
router.get('/', authMiddleware, (req, res) => {
  const data = load();
  const users = data.users
    .filter((u) => u.id !== req.user.id && sameClass(u.className, req.user.className))
    .map(publicUser);
  res.json({ users });
});

// ---------------------------------------------------------------------
// UPDATE PROFILE
// ---------------------------------------------------------------------
router.put('/profile', authMiddleware, (req, res) => {
  const name = String(req.body.name || '').trim();
  const headline = String(req.body.headline || '').trim();
  const bio = String(req.body.bio || '').trim();
  const phone = String(req.body.phone || '').trim();
  if (!name || !name.trim()) {
    return res.status(400).json({ error: t(req, 'Name cannot be empty', '名前は空にできません') });
  }

  const data = load();
  const user = data.users.find((u) => u.id === req.user.id);
  if (!user) return res.status(404).json({ error: t(req, 'User not found', 'ユーザーが見つかりません') });
  if (name.length > 80 || headline.length > 100 || bio.length > 500 || phone.length > 40) {
    return res.status(400).json({ error: t(req, 'One or more profile fields are too long', 'プロフィールの入力内容が長すぎます') });
  }

  user.name = name;
  user.headline = headline;
  user.bio = bio;
  user.phone = phone;
  save(data);

  const safeUser = publicUser(user);
  req.app.get('io').to(classRoomId(user.className)).emit('profile-updated', { user: safeUser });
  res.json({ user: safeUser });
});

// ---------------------------------------------------------------------
// UPLOAD AVATAR
// ---------------------------------------------------------------------
router.post('/avatar', authMiddleware, upload.single('avatar'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: t(req, 'No image uploaded', '画像がアップロードされていません') });

  const data = load();
  const user = data.users.find((u) => u.id === req.user.id);
  if (!user) return res.status(404).json({ error: t(req, 'User not found', 'ユーザーが見つかりません') });

  user.avatar = `/uploads/avatars/${req.file.filename}`;
  save(data);

  const safeUser = publicUser(user);
  req.app.get('io').to(classRoomId(user.className)).emit('profile-updated', { user: safeUser });
  res.json({ user: safeUser });
});

// ---------------------------------------------------------------------
// REMOVE A STUDENT (teacher, same class only)
// ---------------------------------------------------------------------
router.delete('/:id', authMiddleware, teacherOnly, (req, res) => {
  const studentId = Number(req.params.id);
  const data = load();
  const target = data.users.find((user) => user.id === studentId);

  if (!target) {
    return res.status(404).json({ error: t(req, 'Student not found', '学生が見つかりません') });
  }
  if (target.role !== 'student') {
    return res.status(403).json({ error: t(req, 'Teachers can only remove student accounts', '教師が削除できるのは学生アカウントのみです') });
  }
  if (!sameClass(target.className, req.user.className)) {
    return res.status(403).json({ error: t(req, 'You can only remove students from your own class', '自分のクラスの学生のみ削除できます') });
  }

  data.users = data.users.filter((user) => user.id !== studentId);
  data.messages = data.messages.filter((message) => {
    if (message.senderId === studentId) return false;
    if (!String(message.room || '').startsWith('dm_')) return true;
    return !String(message.room).split('_').slice(1).map(Number).includes(studentId);
  });
  save(data);

  const io = req.app.get('io');
  io.to(`user_${studentId}`).emit('account-removed');
  io.to(classRoomId(req.user.className)).emit('class-members-updated', { removedUserId: studentId });
  res.json({ success: true, removedUserId: studentId });
});

module.exports = router;
