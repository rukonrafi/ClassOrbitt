/**
 * routes/messages.js
 * -----------------------------------------------------------------------
 * GET    /api/messages/:room   -> chat history for a room
 *                                 room = "group" for the main class chat
 *                                 room = "dm_<id1>_<id2>" for direct messages
 * POST   /api/messages/upload  -> upload a file/image to attach to a chat
 *                                  message (returns a URL to use in the
 *                                  socket "send-message" event)
 * DELETE /api/messages/:id     -> delete YOUR OWN message (any chat member
 *                                  can delete their own message)
 * -----------------------------------------------------------------------
 */

const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { load, save, nextId } = require('../db');
const { authMiddleware } = require('../middleware/auth');
const { classRoomId, normalizeClassName, sameClass } = require('../classroom');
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
// Multer setup for chat file/image uploads
// ---------------------------------------------------------------------
const CHAT_DIR = path.join(__dirname, '..', 'uploads', 'chat');
fs.mkdirSync(CHAT_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, CHAT_DIR),
  filename: (req, file, cb) => cb(null, createStoredFileName(file.originalname))
});

const upload = multer({
  storage,
  limits: { fileSize: 20 * 1024 * 1024 } // 20 MB
});

// Helper to build a valid, sorted DM room id so that
// "dm_2_5" and "dm_5_2" always resolve to the same room.
function dmRoomId(idA, idB) {
  const [a, b] = [Number(idA), Number(idB)].sort((x, y) => x - y);
  return `dm_${a}_${b}`;
}

function getClassRoom(user) {
  return classRoomId(user.className);
}

// ---------------------------------------------------------------------
// RELIABLE MESSAGE SEND (persist first, then broadcast)
// ---------------------------------------------------------------------
router.post('/send', authMiddleware, (req, res) => {
  const room = String(req.body.room || '');
  const content = String(req.body.content || '').trim();
  const file = req.body.file && typeof req.body.file === 'object' ? req.body.file : null;
  const classRoom = getClassRoom(req.user);

  if (!room || (!content && !file)) {
    return res.status(400).json({ error: t(req, 'Message cannot be empty', 'メッセージを入力してください') });
  }
  if (content.length > 5000) {
    return res.status(400).json({ error: t(req, 'Message is too long', 'メッセージが長すぎます') });
  }
  if (file && (!String(file.url || '').startsWith('/uploads/chat/') || !String(file.name || file.originalFileName || '').trim())) {
    return res.status(400).json({ error: t(req, 'Upload the attachment before sending it', '送信前に添付ファイルをアップロードしてください') });
  }

  const finalRoom = room === 'group' ? classRoom : room;
  const data = load();
  const sender = data.users.find((user) => user.id === req.user.id);
  if (!sender) {
    return res.status(401).json({ error: t(req, 'Your session is no longer active', 'セッションが無効です') });
  }

  if (finalRoom !== classRoom) {
    if (!room.startsWith('dm_')) {
      return res.status(403).json({ error: t(req, 'Invalid class room', '無効なクラスルームです') });
    }
    const parts = room.split('_');
    if (parts.length !== 3) {
      return res.status(403).json({ error: t(req, 'Invalid conversation', '無効な会話です') });
    }
    const ids = [Number(parts[1]), Number(parts[2])];
    if (!ids.includes(req.user.id)) {
      return res.status(403).json({ error: t(req, 'You do not have access to this conversation', 'この会話にアクセスできません') });
    }
    const otherId = ids[0] === req.user.id ? ids[1] : ids[0];
    const other = data.users.find((user) => user.id === otherId);
    if (!other || !sameClass(other.className, req.user.className)) {
      return res.status(403).json({ error: t(req, 'This class member is no longer available', 'このクラスメンバーは利用できません') });
    }
  }

  const message = {
    id: nextId(data, 'messages'),
    room: finalRoom,
    senderId: sender.id,
    senderName: sender.name,
    senderRole: sender.role,
    senderAvatar: sender.avatar || null,
    className: req.user.className,
    classKey: req.user.classKey,
    content,
    file,
    createdAt: new Date().toISOString(),
    deleted: false
  };
  data.messages.push(message);
  save(data);
  req.app.get('io').to(finalRoom).emit('new-message', message);
  res.status(201).json({ message });
});

// ---------------------------------------------------------------------
// CHAT HISTORY
// ---------------------------------------------------------------------
router.get('/:room', authMiddleware, (req, res) => {
  const { room } = req.params;
  const classRoom = getClassRoom(req.user);

  // Security check: a user can only read a DM room they're part of
  if (room.startsWith('dm_')) {
    const parts = room.split('_');
    if (parts.length !== 3) {
      return res.status(403).json({ error: t(req, 'You do not have access to this conversation', 'この会話にアクセスできません') });
    }
    const ids = [Number(parts[1]), Number(parts[2])];
    if (!ids.includes(req.user.id)) {
      return res.status(403).json({ error: t(req, 'You do not have access to this conversation', 'この会話にアクセスできません') });
    }
    const data = load();
    const otherId = ids[0] === req.user.id ? ids[1] : ids[0];
    const other = data.users.find((user) => user.id === otherId);
    if (!other || normalizeClassName(other.className) !== normalizeClassName(req.user.className)) {
      return res.status(403).json({ error: t(req, 'You do not have access to this conversation', 'この会話にアクセスできません') });
    }
  }

  if (room === 'group' || room === classRoom) {
    const data = load();
    const messages = data.messages.filter((m) => {
      if (room === 'group') {
        return m.room === 'group' && normalizeClassName(m.className) === normalizeClassName(req.user.className);
      }
      return m.room === classRoom;
    });
    return res.json({ messages });
  }

  if (!room.startsWith('dm_')) {
    return res.status(403).json({ error: t(req, 'You do not have access to this conversation', 'この会話にアクセスできません') });
  }

  const data = load();
  const messages = data.messages.filter((m) => m.room === room);
  res.json({ messages });
});

// ---------------------------------------------------------------------
// FILE UPLOAD FOR CHAT
// ---------------------------------------------------------------------
router.post('/upload', authMiddleware, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: t(req, 'No file uploaded', 'ファイルがアップロードされていません') });

  const originalName = getOriginalFileName(req, req.file);

  res.json({
    file: fileResponse(originalName, req.file.filename, `/uploads/chat/${req.file.filename}`, req.file.mimetype)
  });
});

// ---------------------------------------------------------------------
// DOWNLOAD ATTACHMENT WITH ORIGINAL FILENAME
// ---------------------------------------------------------------------
router.get('/:id/file', authMiddleware, (req, res) => {
  const data = load();
  const msg = data.messages.find((m) => m.id === Number(req.params.id));
  if (!msg || !msg.file) return res.status(404).json({ error: t(req, 'Message not found', 'メッセージが見つかりません') });

  const classRoom = getClassRoom(req.user);
  const sameGroup = msg.room === 'group' && normalizeClassName(msg.className) === normalizeClassName(req.user.className);
  // The scoped room id also supports messages created before className was
  // copied onto every message.
  const sameClassRoom = msg.room === classRoom;
  const dmParts = msg.room.startsWith('dm_') ? msg.room.split('_') : null;
  let dmAccess = false;
  if (dmParts?.length === 3 && normalizeClassName(msg.className) === normalizeClassName(req.user.className)) {
    const ids = [Number(dmParts[1]), Number(dmParts[2])];
    const otherId = ids[0] === req.user.id ? ids[1] : ids[0];
    const other = data.users.find((user) => user.id === otherId);
    dmAccess = ids.includes(req.user.id) && !!other && sameClass(other.className, req.user.className);
  }

  if (!(sameGroup || sameClassRoom || dmAccess)) {
    return res.status(403).json({ error: t(req, 'You do not have access to this conversation', 'この会話にアクセスできません') });
  }

  const file = msg.file;
  const originalFileName = file.originalFileName || file.name || 'file';
  const absolutePath = resolveUploadAbsolutePath(path.join(__dirname, '..'), file.url);
  if (!absolutePath || !fs.existsSync(absolutePath)) {
    return res.status(404).json({ error: t(req, 'File not found', 'ファイルが見つかりません') });
  }
  sendAttachment(res, absolutePath, originalFileName, file.mimeType || file.type);
});

// ---------------------------------------------------------------------
// DELETE OWN MESSAGE
// ---------------------------------------------------------------------
router.delete('/:id', authMiddleware, (req, res) => {
  const data = load();
  const msg = data.messages.find((m) => m.id === Number(req.params.id));
  if (!msg) return res.status(404).json({ error: t(req, 'Message not found', 'メッセージが見つかりません') });

  if (msg.senderId !== req.user.id) {
    return res.status(403).json({ error: t(req, 'You can only delete your own messages', '自分のメッセージのみ削除できます') });
  }

  msg.deleted = true;
  msg.content = '';
  msg.file = null;
  save(data);

  req.app.get('io').to(msg.room).emit('message-deleted', { id: msg.id, room: msg.room });
  res.json({ success: true });
});

module.exports = { router, dmRoomId };
