/**
 * server.js
 * -----------------------------------------------------------------------
 * Entry point for the ClassOrbit backend.
 *
 *  - Express serves the REST API (/api/...) and the static frontend
 *    (the /public folder) + uploaded files (/uploads).
 *  - Socket.io powers real-time features:
 *      - group chat & direct messages
 *      - typing indicators
 *      - online/offline presence
 *      - instant message delete
 *      - live announcement notifications (emitted from routes/announcements.js)
 * -----------------------------------------------------------------------
 */
require('dotenv').config();
const express = require('express');
const http = require('http');
const path = require('path');
const cors = require('cors');
const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');

const { load, save, nextId } = require('./db');
const { SECRET } = require('./middleware/auth');
const { classRoomId, normalizeClassName, sameClass } = require('./classroom');
const { t } = require('./utils/locale');
const { emailService } = require('./utils/emailService');

const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const announcementRoutes = require('./routes/announcements');
const { router: messageRoutes } = require('./routes/messages');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

const PORT = process.env.PORT || 3000;

// -------------------------------------------------------------------
// Middleware
// -------------------------------------------------------------------
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Static frontend. Avatars are visible to signed-in classmates in the UI;
// chat and announcement files are served only through authenticated routes.
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads/avatars', express.static(path.join(__dirname, 'uploads', 'avatars')));

// Make the io instance available inside route handlers via req.app.get('io')
app.set('io', io);

// -------------------------------------------------------------------
// REST API routes
// -------------------------------------------------------------------
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/announcements', announcementRoutes);
app.use('/api/messages', messageRoutes);

// Fallback to the login page for any unknown route (simple SPA-style)
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api') || req.path.startsWith('/uploads')) return next();
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// =====================================================================
// SOCKET.IO REAL-TIME LOGIC
// =====================================================================

// Keeps track of which sockets belong to which user (a user can have
// the app open in multiple tabs/devices at once).
const userSockets = new Map(); // userId -> Set<socketId>

function dmRoomId(idA, idB) {
  const [a, b] = [Number(idA), Number(idB)].sort((x, y) => x - y);
  return `dm_${a}_${b}`;
}

function getUserClassRoom(user) {
  return classRoomId(user.className);
}

function isAuthorizedDmRoom(room, userId, userClassName) {
  if (typeof room !== 'string' || !room.startsWith('dm_')) return false;
  const parts = room.split('_');
  if (parts.length !== 3) return false;
  const ids = [Number(parts[1]), Number(parts[2])];
  if (ids.some((id) => !Number.isInteger(id)) || !ids.includes(userId)) return false;
  const otherId = ids[0] === userId ? ids[1] : ids[0];
  const other = load().users.find((user) => user.id === otherId);
  return !!other && sameClass(other.className, userClassName);
}

function setUserStatus(userId, status) {
  const data = load();
  const user = data.users.find((u) => u.id === userId);
  if (user) {
    user.status = status;
    save(data);
  }
  io.emit('presence-update', { userId, status });
}

// --- Authenticate every socket connection using the JWT from login ---
io.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  if (!token) return next(new Error('Authentication required'));
  try {
    const decoded = jwt.verify(token, SECRET);
    const data = load();
    const dbUser = data.users.find((u) => u.id === decoded.id);
    if (!dbUser || !dbUser.emailVerified) {
      return next(new Error('Email verification required'));
    }

    socket.user = {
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
    next(new Error('Invalid or expired token'));
  }
});

io.on('connection', (socket) => {
  const { id: userId, name: userName, role } = socket.user;
  const classRoom = getUserClassRoom(socket.user);

  // Track this socket & mark the user online
  if (!userSockets.has(userId)) userSockets.set(userId, new Set());
  userSockets.get(userId).add(socket.id);
  setUserStatus(userId, 'online');

  // Everyone automatically joins their own class room
  socket.join(classRoom);
  socket.join(`user_${userId}`);

  // ---------------------------------------------------------------
  // JOIN A ROOM (group chat or a specific DM conversation)
  // ---------------------------------------------------------------
  socket.on('join-room', (room) => {
    if (typeof room !== 'string') return;
    if (room === 'group' || room === classRoom) {
      socket.join(classRoom);
      return;
    }

    if (!room.startsWith('dm_')) return;
    const parts = room.split('_');
    if (parts.length !== 3) return;

    const ids = [Number(parts[1]), Number(parts[2])];
    // Security: only the two participants may join this DM room
    if (!ids.includes(userId)) return;

    const data = load();
    const otherId = ids[0] === userId ? ids[1] : ids[0];
    const other = data.users.find((u) => u.id === otherId);
    if (!other || !sameClass(other.className, socket.user.className)) return;
    socket.join(room);
  });

  // ---------------------------------------------------------------
  // SEND MESSAGE (group chat or DM)
  // payload: { room, content, file: {url, name, type} | null }
  // ---------------------------------------------------------------
  socket.on('send-message', (payload, acknowledge = () => {}) => {
    const { room, content, file } = payload || {};
    if (!room || (!String(content || '').trim() && !file)) {
      return acknowledge({ ok: false, error: 'Message cannot be empty' });
    }
    if (room !== 'group' && room !== classRoom && !String(room).startsWith('dm_')) {
      return acknowledge({ ok: false, error: 'Invalid class room' });
    }

    const data = load();
    const user = data.users.find((u) => u.id === userId);
    if (!user || !user.emailVerified) {
      return acknowledge({ ok: false, error: 'Your session is no longer active' });
    }

    const finalRoom = room === 'group' ? classRoom : room;

    if (finalRoom === classRoom && !sameClass(user?.className, socket.user.className)) {
      return acknowledge({ ok: false, error: 'You do not have access to this class room' });
    }

    if (String(room).startsWith('dm_')) {
      const parts = room.split('_');
      if (parts.length !== 3) return acknowledge({ ok: false, error: 'Invalid conversation' });
      const ids = [Number(parts[1]), Number(parts[2])];
      if (!ids.includes(userId)) return acknowledge({ ok: false, error: 'You do not have access to this conversation' });

      const otherId = ids[0] === userId ? ids[1] : ids[0];
      const other = data.users.find((u) => u.id === otherId);
      if (!other || !sameClass(other.className, socket.user.className)) {
        return acknowledge({ ok: false, error: 'This class member is no longer available' });
      }
    }

    const message = {
      id: nextId(data, 'messages'),
      room: finalRoom,
      senderId: userId,
      senderName: userName,
      senderRole: role,
      senderAvatar: user ? user.avatar : null,
      className: socket.user.className,
      classKey: socket.user.classKey,
      content: content || '',
      file: file || null,
      createdAt: new Date().toISOString(),
      deleted: false
    };

    data.messages.push(message);
    save(data);

    io.to(finalRoom).emit('new-message', message);
    acknowledge({ ok: true, messageId: message.id });

    // For DMs, send a lightweight notification event too (for badges/popups)
    if (room.startsWith('dm_')) {
      io.to(room).emit('dm-notification', { room, from: userName });
    }
  });

  // ---------------------------------------------------------------
  // TYPING INDICATORS
  // ---------------------------------------------------------------
  socket.on('typing', (room) => {
    if (room !== classRoom && room !== 'group' && !isAuthorizedDmRoom(room, userId, socket.user.className)) return;
    const finalRoom = room === 'group' ? classRoom : room;
    socket.to(finalRoom).emit('user-typing', { room: finalRoom, userName });
  });

  socket.on('stop-typing', (room) => {
    if (room !== classRoom && room !== 'group' && !isAuthorizedDmRoom(room, userId, socket.user.className)) return;
    const finalRoom = room === 'group' ? classRoom : room;
    socket.to(finalRoom).emit('user-stop-typing', { room: finalRoom, userName });
  });

  // ---------------------------------------------------------------
  // DELETE MESSAGE (real-time mirror of the REST endpoint)
  // ---------------------------------------------------------------
  socket.on('delete-message', ({ id, room }) => {
    const data = load();
    const msg = data.messages.find((m) => m.id === id);
    if (!msg || msg.senderId !== userId || msg.room !== (room === 'group' ? classRoom : room)) return;

    msg.deleted = true;
    msg.content = '';
    msg.file = null;
    save(data);

    io.to(room).emit('message-deleted', { id, room });
  });

  // ---------------------------------------------------------------
  // DISCONNECT -> mark offline only if no sockets remain for this user
  // ---------------------------------------------------------------
  socket.on('disconnect', () => {
    const sockets = userSockets.get(userId);
    if (sockets) {
      sockets.delete(socket.id);
      if (sockets.size === 0) {
        userSockets.delete(userId);
        setUserStatus(userId, 'offline');
      }
    }
  });
});

// -------------------------------------------------------------------
// Error handling
// -------------------------------------------------------------------
app.use((err, req, res, next) => {
  console.error(err);
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ error: t(req, 'Uploaded file is too large', 'アップロードしたファイルが大きすぎます') });
  }
  if (err.message === 'Avatar must be an image file') {
    return res.status(400).json({ error: t(req, 'Avatar must be an image file', 'アバターは画像ファイルである必要があります') });
  }
  return res.status(500).json({ error: err.message || t(req, 'Internal server error', 'サーバー内部エラー') });
});

server.listen(PORT, () => {
  console.log(`✅ ClassOrbit server running at http://localhost:${PORT}`);

  emailService.verifyConnection()
    .then(({ mode }) => {
      console.log(`📧 Email service ready (${mode})`);
    })
    .catch((err) => {
      console.error(`⚠️ Email service configuration problem: ${err.message}`);
    });
});
