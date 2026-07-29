/**
 * routes/announcements.js
 * -----------------------------------------------------------------------
 * GET    /api/announcements           -> list all (pinned first, newest first)
 * POST   /api/announcements           -> create (teacher only, optional file)
 * PATCH  /api/announcements/:id/pin   -> toggle pin (teacher only)
 * DELETE /api/announcements/:id       -> delete (teacher only)
 *
 * Every new announcement is also broadcast over Socket.io so that all
 * connected students/teachers get a real-time notification + badge update.
 * -----------------------------------------------------------------------
 */

const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { load, save, nextId } = require('../db');
const { authMiddleware, teacherOnly } = require('../middleware/auth');
const { classRoomId, normalizeClassName } = require('../classroom');
const { t } = require('../utils/locale');
const {
  createStoredFileName,
  fileResponse,
  getOriginalFileName,
  resolveUploadAbsolutePath,
  sendAttachment
} = require('../utils/attachments');

const router = express.Router();

// ---------------------------------------------------------------------
// Multer setup for announcement attachments (PDF, images, docs...)
// ---------------------------------------------------------------------
const FILES_DIR = path.join(__dirname, '..', 'uploads', 'announcements');
fs.mkdirSync(FILES_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, FILES_DIR),
  filename: (req, file, cb) => cb(null, createStoredFileName(file.originalname))
});

const upload = multer({
  storage,
  limits: { fileSize: 20 * 1024 * 1024 } // 20 MB
});

// ---------------------------------------------------------------------
// LIST ANNOUNCEMENTS
// ---------------------------------------------------------------------
router.get('/', authMiddleware, (req, res) => {
  const data = load();
  const list = [...data.announcements].sort((a, b) => {
    // Pinned items always come first, then newest first
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return new Date(b.createdAt) - new Date(a.createdAt);
  });
  const classKey = normalizeClassName(req.user.className);
  const scoped = list.filter((item) => normalizeClassName(item.className) === classKey);
  res.json({ announcements: scoped });
});

// ---------------------------------------------------------------------
// CREATE ANNOUNCEMENT (Teacher only)
// ---------------------------------------------------------------------
router.post('/', authMiddleware, teacherOnly, upload.single('file'), (req, res) => {
  const { title, content, pinned } = req.body;
  if (!title || !content) {
    return res.status(400).json({ error: t(req, 'Title and content are required', 'タイトルと本文を入力してください') });
  }

  const originalName = req.file ? getOriginalFileName(req, req.file) : null;

  const data = load();

  const announcement = {
    id: nextId(data, 'announcements'),
    teacherId: req.user.id,
    teacherName: req.user.name,
    className: req.user.className,
    classKey: req.user.classKey,
    room: classRoomId(req.user.className),
    title,
    content,
    pinned: pinned === 'true' || pinned === true,
    file: req.file
      ? {
          ...fileResponse(originalName, req.file.filename, `/uploads/announcements/${req.file.filename}`, req.file.mimetype)
        }
      : null,
    createdAt: new Date().toISOString()
  };

  data.announcements.push(announcement);
  save(data);

  // Real-time notification to everyone in the class
  const io = req.app.get('io');
  io.to(classRoomId(req.user.className)).emit('announcement', announcement);

  res.status(201).json({ announcement });
});

// ---------------------------------------------------------------------
// PIN / UNPIN (Teacher only)
// ---------------------------------------------------------------------
router.patch('/:id/pin', authMiddleware, teacherOnly, (req, res) => {
  const data = load();
  const item = data.announcements.find((a) => a.id === Number(req.params.id));
  if (!item) return res.status(404).json({ error: t(req, 'Announcement not found', 'お知らせが見つかりません') });
  if (normalizeClassName(item.className) !== normalizeClassName(req.user.className)) {
    return res.status(403).json({ error: t(req, 'You can only manage announcements in your own class', '自分のクラスのお知らせのみ管理できます') });
  }

  item.pinned = !item.pinned;
  save(data);

  req.app.get('io').to(classRoomId(item.className)).emit('announcement-updated', item);
  res.json({ announcement: item });
});

// ---------------------------------------------------------------------
// DELETE (Teacher only)
// ---------------------------------------------------------------------
router.delete('/:id', authMiddleware, teacherOnly, (req, res) => {
  const data = load();
  const idx = data.announcements.findIndex((a) => a.id === Number(req.params.id));
  if (idx === -1) return res.status(404).json({ error: t(req, 'Announcement not found', 'お知らせが見つかりません') });
  if (normalizeClassName(data.announcements[idx].className) !== normalizeClassName(req.user.className)) {
    return res.status(403).json({ error: t(req, 'You can only manage announcements in your own class', '自分のクラスのお知らせのみ管理できます') });
  }

  const [removed] = data.announcements.splice(idx, 1);
  save(data);

  req.app.get('io').to(classRoomId(removed.className)).emit('announcement-deleted', { id: removed.id });
  res.json({ success: true });
});

// ---------------------------------------------------------------------
// DOWNLOAD ATTACHMENT WITH ORIGINAL FILENAME
// ---------------------------------------------------------------------
router.get('/:id/file', authMiddleware, (req, res) => {
  const data = load();
  const item = data.announcements.find((a) => a.id === Number(req.params.id));
  if (!item || !item.file) return res.status(404).json({ error: t(req, 'Announcement not found', 'お知らせが見つかりません') });

  if (normalizeClassName(item.className) !== normalizeClassName(req.user.className)) {
    return res.status(403).json({ error: t(req, 'You do not have access to this conversation', 'この会話にアクセスできません') });
  }

  const file = item.file;
  const originalFileName = file.originalFileName || file.name || 'file';
  const absolutePath = resolveUploadAbsolutePath(path.join(__dirname, '..'), file.url);
  if (!absolutePath || !fs.existsSync(absolutePath)) {
    return res.status(404).json({ error: t(req, 'File not found', 'ファイルが見つかりません') });
  }
  sendAttachment(res, absolutePath, originalFileName, file.mimeType || file.type);
});

module.exports = router;
