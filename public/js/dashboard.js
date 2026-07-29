/**
 * js/dashboard.js
 * -----------------------------------------------------------------------
 * The "brain" of the ClassOrbit dashboard. Handles:
 *   - navigation between views (Announcements / Group Chat / DM / Profile)
 *   - loading & posting announcements (with pin/delete for teachers)
 *   - real-time group chat + direct messages via Socket.io
 *   - file/image sharing, message delete
 *   - typing indicators & online/offline presence
 *   - profile editing + avatar upload
 *   - popup toast notifications + notification badges
 * -----------------------------------------------------------------------
 */

// ---------------------------------------------------------------------
// GUARD: must be logged in
// ---------------------------------------------------------------------
if (!Auth.isLoggedIn()) {
  window.location.href = '/';
}

let me = Auth.getUser();

// ---------------------------------------------------------------------
// STATE
// ---------------------------------------------------------------------
let activeView = 'dashboard';
let activeDmUser = null;          // the user object of the open DM
let allUsers = [];                 // cached list of other users
let userStatus = {};               // userId -> 'online' | 'offline'
let unreadDm = {};                 // userId -> count
let unreadAnnouncements = 0;
let typingTimeout = null;

// ---------------------------------------------------------------------
// DOM SHORTCUTS
// ---------------------------------------------------------------------
const $ = (sel) => document.querySelector(sel);
const viewTitle = $('#view-title');
// const views = {
//   dashboard: $('#view-dashboard'),
//   group: $('#view-group'),
//   dm: $('#view-dm'),
//   profile: $('#view-profile')
// };

const views = {
  dashboard: $('#view-dashboard'),
  group: $('#view-group'),
  members: $('#view-members'),
  dm: $('#view-dm'),
  profile: $('#view-profile'),
  settings: $('#view-settings')
};

// =====================================================================
// SOCKET.IO CONNECTION
// =====================================================================
const socket = io({ auth: { token: Auth.getToken() } });

socket.on('connect_error', (err) => {
  if (err.message.includes('token') || err.message.includes('Auth')) {
    Auth.logout();
  }
});

// =====================================================================
// INITIAL LOAD
// =====================================================================
init();

async function init() {
  // Header chip
  $('#me-name').textContent = me.name;
  if (me.avatar) $('#me-avatar').src = me.avatar;

  setupNavigation();
  setupSidebarToggle();
  setupGroupChat();
  setupDmChat();
  setupProfile();
  setupSettings();
  setupAnnouncements();
  displayWelcomeMessage();

  await loadUsers();
  await loadAnnouncements();
  switchView('dashboard');
  updateViewContent(); // Update view title to use i18n
}

// =====================================================================
// NAVIGATION
// =====================================================================
function setupNavigation() {
  document.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  $('#logout-btn').addEventListener('click', () => Auth.logout());
  $('#bell-btn').addEventListener('click', () => switchView('dashboard'));
  document.querySelectorAll('[data-open-view]').forEach((button) => {
    button.addEventListener('click', () => switchView(button.dataset.openView));
  });
}

function switchView(view, dmUser = null) {
  activeView = view;
  Object.values(views).forEach((v) => v.classList.add('hidden'));

  document.querySelectorAll('[data-view]').forEach((b) =>
    b.classList.toggle('active', b.dataset.view === view)
  );

  if (view === 'dashboard') {
    viewTitle.textContent = i18n.t('nav-announcements');
    views.dashboard.classList.remove('hidden');
    unreadAnnouncements = 0;
    updateAnnouncementBadge();
  } else if (view === 'group') {
    viewTitle.textContent = i18n.t('nav-group-chat');
    views.group.classList.remove('hidden');
    socket.emit('join-room', me.classRoomId || classRoomId(me.className));
    loadHistory(me.classRoomId || classRoomId(me.className), 'group-messages');
    renderOnlineStrip();
  } else if (view === 'members') {
    viewTitle.textContent = i18n.t('nav-class-members');
    views.members.classList.remove('hidden');
    renderClassMembers();
    // Always reconcile with the server when the directory is opened.
    loadUsers();
  } else if (view === 'dm') {
    activeDmUser = dmUser;
    viewTitle.textContent = `${dmUser.name} (${i18n.t(`label-${dmUser.role}`)})`;
    views.dm.classList.remove('hidden');
    const room = dmRoomId(me.id, dmUser.id);
    socket.emit('join-room', room);
    loadHistory(room, 'dm-messages');
    unreadDm[dmUser.id] = 0;
    renderDmList();
    updateBellBadge();
  } else if (view === 'profile') {
    viewTitle.textContent = i18n.t('profile-title').replace('🧑‍💼 ', '').replace('📋 ', '').trim();
    views.profile.classList.remove('hidden');
    fillProfileForm();
  } else if (view === 'settings') {
    viewTitle.textContent = i18n.t('settings-title').replace('⚙️ ', '').trim();
    views.settings.classList.remove('hidden');
    fillSettingsForm();
  }

  // Close mobile sidebar after navigating
  $('#sidebar').classList.remove('open');
}

function setupSidebarToggle() {
  $('#sidebar-open').addEventListener('click', () => $('#sidebar').classList.add('open'));
  $('#sidebar-close').addEventListener('click', () => $('#sidebar').classList.remove('open'));
}

// =====================================================================
// WELCOME MESSAGE
// =====================================================================
async function displayWelcomeMessage() {
  try {
    // Fetch fresh user data from server to ensure we have the className
    const userData = await apiFetch('/auth/me');
    const user = userData.user;

    // Also update me object with fresh data
    me = user;
    Auth.setUser(user);
    renderWelcomeMessage(user);
  } catch (err) {
    // Fallback to cached user data
    renderWelcomeMessage(me);
  }
}

function renderWelcomeMessage(user) {
  const className = user.className || 'N/A';
  const roleName = user.role === 'teacher' ? i18n.t('label-teacher') : i18n.t('label-student');
  $('#welcome-text').textContent = `${className} • ${user.name} (${roleName}) • ${i18n.t('welcome-back')}`;
  $('#rail-class-name').textContent = className;
  $('#rail-class-title').textContent = `${className} Command Space`;
  $('#rail-role').textContent = roleName;
  $('#members-class-name').textContent = className;
}

// =====================================================================
// HELPERS
// =====================================================================
function dmRoomId(idA, idB) {
  const [a, b] = [Number(idA), Number(idB)].sort((x, y) => x - y);
  return `dm_${a}_${b}`;
}

function classRoomId(className) {
  const key = String(className || '').trim().toLowerCase().replace(/\s+/g, '-');
  return `class_${key || 'general'}`;
}

function showToast(title, body) {
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.innerHTML = `<b>${escapeHtml(title)}</b>${escapeHtml(body)}`;
  $('#toast-container').appendChild(toast);
  setTimeout(() => toast.remove(), 4200);
}

function updateAnnouncementBadge() {
  const badge = $('#announcement-badge');
  badge.textContent = unreadAnnouncements;
  badge.classList.toggle('hidden', unreadAnnouncements === 0);
  updateBellBadge();
}

function updateBellBadge() {
  const totalDm = Object.values(unreadDm).reduce((a, b) => a + b, 0);
  const total = unreadAnnouncements + totalDm;
  const badge = $('#bell-badge');
  badge.textContent = total;
  badge.classList.toggle('hidden', total === 0);
}

// =====================================================================
// USERS / DIRECT MESSAGE LIST
// =====================================================================
async function loadUsers() {
  try {
    const { users } = await apiFetch('/users');
    allUsers = users;
    allUsers.forEach((u) => { userStatus[u.id] = u.status || 'offline'; unreadDm[u.id] = 0; });
    renderDmList();
    updateClassMetrics();
    if (activeView === 'members') renderClassMembers();
  } catch (err) {
    console.error(err);
  }
}

function updateClassMetrics() {
  const members = [me, ...allUsers];
  const onlineCount = 1 + allUsers.filter((user) => userStatus[user.id] === 'online').length;
  $('#rail-member-count').textContent = members.length;
  $('#rail-online-count').textContent = onlineCount;
  $('#members-total').textContent = members.length;
}

function renderClassMembers() {
  const container = $('#members-grid');
  const members = [me, ...allUsers].sort((a, b) => {
    if (a.role !== b.role) return a.role === 'teacher' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  $('#members-class-name').textContent = me.className || i18n.t('not-assigned');
  $('#members-total').textContent = members.length;
  container.innerHTML = members.map((user) => {
    const isMe = user.id === me.id;
    const online = isMe || userStatus[user.id] === 'online';
    const canRemove = me.role === 'teacher' && user.role === 'student' && !isMe;
    return `
      <article class="member-card" data-user-id="${user.id}">
        <div class="member-card-scan"></div>
        <div class="member-avatar-shell">
          <img class="avatar large" src="${user.avatar || '/img/default-avatar.svg'}" alt="" />
          <span class="status-dot ${online ? 'online' : ''}"></span>
        </div>
        <span class="member-role ${user.role}">${escapeHtml(i18n.t(`label-${user.role}`))}</span>
        <h4>${escapeHtml(user.name)}${isMe ? ' · You' : ''}</h4>
        <p>${escapeHtml(user.headline || `${user.role === 'teacher' ? 'Teacher' : 'Student'} in ${user.className || 'ClassOrbit'}`)}</p>
        <div class="member-actions">
          <button type="button" class="member-view" data-view-profile="${user.id}">View profile</button>
          ${!isMe ? `<button type="button" class="member-message" data-message-user="${user.id}">Message</button>` : '<span class="member-you">Current account</span>'}
          ${canRemove ? `<button type="button" class="member-remove" data-remove-user="${user.id}">Remove student</button>` : ''}
        </div>
      </article>`;
  }).join('');

  container.querySelectorAll('[data-message-user]').forEach((button) => {
    button.addEventListener('click', () => {
      const user = allUsers.find((item) => item.id === Number(button.dataset.messageUser));
      if (user) switchView('dm', user);
    });
  });
  container.querySelectorAll('[data-view-profile]').forEach((button) => {
    button.addEventListener('click', () => {
      const userId = Number(button.dataset.viewProfile);
      const user = userId === me.id ? me : allUsers.find((item) => item.id === userId);
      if (user) openMemberProfile(user);
    });
  });
  container.querySelectorAll('[data-remove-user]').forEach((button) => {
    button.addEventListener('click', () => removeStudent(Number(button.dataset.removeUser)));
  });
}

async function removeStudent(studentId) {
  const student = allUsers.find((user) => user.id === studentId);
  if (!student) return;
  const confirmed = confirm(`Remove ${student.name} from ${me.className}? Their account and class messages will be deleted.`);
  if (!confirmed) return;
  try {
    await apiFetch(`/users/${studentId}`, { method: 'DELETE' });
    allUsers = allUsers.filter((user) => user.id !== studentId);
    delete userStatus[studentId];
    delete unreadDm[studentId];
    renderDmList();
    renderClassMembers();
    updateClassMetrics();
    showToast('Student removed', `${student.name} was removed from ${me.className}.`);
  } catch (error) {
    showToast('Unable to remove student', error.message);
  }
}

function renderDmList() {
  const container = $('#dm-list');
  container.innerHTML = '';

  allUsers.forEach((u) => {
    const btn = document.createElement('button');
    btn.className = 'dm-item';
    if (activeView === 'dm' && activeDmUser && activeDmUser.id === u.id) {
      btn.classList.add('active');
    }
    const online = userStatus[u.id] === 'online';
    const roleTag = u.role === 'teacher'
      ? `🧑‍🏫 ${i18n.t('label-teacher')}`
      : `🎓 ${i18n.t('label-student')}`;
    const unread = unreadDm[u.id] || 0;

    btn.innerHTML = `
      <div class="avatar-wrap">
        <img class="avatar tiny" src="${u.avatar || '/img/default-avatar.svg'}" />
        <span class="status-dot ${online ? 'online' : ''}"></span>
      </div>
      <span>${roleTag} ${escapeHtml(u.name)}</span>
      ${unread > 0 ? `<span class="badge">${unread}</span>` : ''}
    `;
    btn.addEventListener('click', () => switchView('dm', u));
    container.appendChild(btn);
  });
}

function renderOnlineStrip() {
  const strip = $('#online-strip');
  const onlineUsers = allUsers.filter((u) => userStatus[u.id] === 'online');
  strip.innerHTML = `<span class="online-chip">🟢 ${i18n.t('you')}</span>` +
    onlineUsers.map((u) => `<span class="online-chip">🟢 ${escapeHtml(u.name)}</span>`).join('');
}

function openMemberProfile(user) {
  $('#member-profile-modal').dataset.userId = String(user.id);
  $('#member-profile-avatar').src = user.avatar || '/img/default-avatar.svg';
  $('#member-profile-role').textContent = i18n.t(`label-${user.role}`);
  $('#member-profile-name').textContent = user.name;
  $('#member-profile-headline').textContent = user.headline || `${user.role === 'teacher' ? 'Teacher' : 'Student'} in ${user.className || 'ClassOrbit'}`;
  $('#member-profile-bio').textContent = user.bio || 'No introduction added yet.';
  $('#member-profile-contact').textContent = user.phone || user.email || 'No contact information added.';
  $('#member-profile-modal').classList.remove('hidden');
}

function closeMemberProfile() {
  $('#member-profile-modal').classList.add('hidden');
}

$('#member-profile-close').addEventListener('click', closeMemberProfile);
$('#member-profile-modal').addEventListener('click', (event) => {
  if (event.target.id === 'member-profile-modal') closeMemberProfile();
});

// =====================================================================
// ANNOUNCEMENTS
// =====================================================================
function setupAnnouncements() {
  if (me.role === 'teacher') {
    $('#new-announcement-card').classList.remove('hidden');
  }

  $('#ann-file').addEventListener('change', (e) => {
    const f = e.target.files[0];
    $('#ann-file-name').textContent = f ? f.name : i18n.t('ann-attach-file');
  });

  $('#announcement-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = $('#ann-title').value.trim();
    const content = $('#ann-content').value.trim();
    const pinned = $('#ann-pin').checked;
    const file = $('#ann-file').files[0];

    const formData = new FormData();
    formData.append('title', title);
    formData.append('content', content);
    formData.append('pinned', pinned);
    if (file) {
      formData.append('file', file);
      formData.append('originalName', encodeURIComponent(file.name));
    }

    try {
      await apiFetch('/announcements', { method: 'POST', body: formData });
      $('#announcement-form').reset();
      $('#ann-file-name').textContent = i18n.t('ann-attach-file');
      await loadAnnouncements();
    } catch (err) {
      alert(err.message);
    }
  });
}

async function loadAnnouncements() {
  try {
    const { announcements } = await apiFetch('/announcements');
    renderAnnouncements(announcements);
  } catch (err) {
    console.error(err);
  }
}

function renderAnnouncements(list) {
  const container = $('#announcements-list');
  if (list.length === 0) {
    container.innerHTML = `<p style="color:var(--muted)">${i18n.t('no-announcements')}</p>`;
    return;
  }

  container.innerHTML = list.map((a) => {
    const attachmentName = a.file ? (a.file.originalFileName || a.file.name || '') : '';
    const attachmentUrl = a.file ? `/api/announcements/${a.id}/file` : '';
    const fileHtml = a.file
      ? `<div class="ann-actions"><a href="${attachmentUrl}" class="secure-download" data-filename="${escapeHtml(attachmentName)}">⬇️ ${i18n.t('download-label')}: ${escapeHtml(attachmentName)}</a></div>`
      : '';

    const teacherControls = me.role === 'teacher' ? `
      <div class="ann-actions">
        <button class="pin-btn ${a.pinned ? 'pinned-active' : ''}" data-id="${a.id}" data-action="pin">
          ${a.pinned ? `📌 ${i18n.t('unpin-label')}` : `📌 ${i18n.t('pin-label')}`}
        </button>
        <button class="delete-btn" data-id="${a.id}" data-action="delete">🗑️ ${i18n.t('delete-label')}</button>
      </div>` : '';

    return `
      <div class="announcement-card ${a.pinned ? 'pinned' : ''}">
        <div class="ann-header">
          <h4 class="ann-title">${a.pinned ? '📌 ' : ''}${escapeHtml(a.title)}</h4>
          <span class="ann-meta">${escapeHtml(a.teacherName)} · ${formatTime(a.createdAt)}</span>
        </div>
        <div class="ann-content">${escapeHtml(a.content)}</div>
        ${fileHtml}
        ${teacherControls}
      </div>`;
  }).join('');

  // Wire up teacher pin/delete buttons
  container.querySelectorAll('[data-action="pin"]').forEach((btn) => {
    btn.addEventListener('click', () => togglePin(btn.dataset.id));
  });
  container.querySelectorAll('[data-action="delete"]').forEach((btn) => {
    btn.addEventListener('click', () => deleteAnnouncement(btn.dataset.id));
  });
  container.querySelectorAll('.secure-download').forEach((link) => {
    link.addEventListener('click', downloadSecureFile);
  });
}

async function togglePin(id) {
  try {
    await apiFetch(`/announcements/${id}/pin`, { method: 'PATCH' });
    await loadAnnouncements();
  } catch (err) { alert(err.message); }
}

async function deleteAnnouncement(id) {
  if (!confirm(i18n.t('delete-announcement-confirm'))) return;
  try {
    await apiFetch(`/announcements/${id}`, { method: 'DELETE' });
    await loadAnnouncements();
  } catch (err) { alert(err.message); }
}

// Real-time announcement events
socket.on('announcement', (announcement) => {
  if (activeView !== 'dashboard') {
    unreadAnnouncements++;
    updateAnnouncementBadge();
  }
  showToast(`📢 ${i18n.t('new-announcement')}`, announcement.title);
  if (activeView === 'dashboard') loadAnnouncements();
});
socket.on('announcement-updated', () => { if (activeView === 'dashboard') loadAnnouncements(); });
socket.on('announcement-deleted', () => { if (activeView === 'dashboard') loadAnnouncements(); });

// =====================================================================
// SHARED CHAT RENDERING
// =====================================================================
function renderMessage(container, msg) {
  if (container.querySelector(`.msg-row[data-id="${msg.id}"]`)) return;
  const isMe = msg.senderId === me.id;
  const row = document.createElement('div');
  row.className = `msg-row ${isMe ? 'me' : ''} ${msg.deleted ? 'deleted' : ''}`;
  row.dataset.id = msg.id;
  const attachment = msg.file || null;
  const attachmentName = attachment ? (attachment.originalFileName || attachment.name || '') : '';
  const downloadUrl = attachment ? `/api/messages/${msg.id}/file` : '';
  const previewUrl = attachment ? (attachment.previewUrl || attachment.url || '') : '';

  let bodyHtml = '';
  if (msg.deleted) {
    bodyHtml = `<div class="msg-bubble">🚫 ${i18n.t('message-deleted')}</div>`;
  } else {
    let fileHtml = '';
    if (attachment) {
      if (isImageFile(attachmentName, attachment.mimeType || attachment.type)) {
        fileHtml = `<a href="${downloadUrl}" class="secure-download" data-filename="${escapeHtml(attachmentName)}" target="_blank" rel="noopener"><img class="msg-image secure-image" data-secure-src="${downloadUrl}" alt="${escapeHtml(attachmentName)}" /></a>`;
      } else {
        fileHtml = `<a class="msg-file secure-download" href="${downloadUrl}" data-filename="${escapeHtml(attachmentName)}">📎 ${escapeHtml(attachmentName)}</a>`;
      }
    }
    const textHtml = msg.content ? `<div>${escapeHtml(msg.content)}</div>` : '';
    bodyHtml = `<div class="msg-bubble">${textHtml}${fileHtml}</div>`;
    if (isMe) {
      bodyHtml += `<button class="msg-delete-btn" data-id="${msg.id}">${i18n.t('delete-label')}</button>`;
    }
  }

  row.innerHTML = `
    <img class="avatar" src="${msg.senderAvatar || '/img/default-avatar.svg'}" />
    <div class="msg-body">
      <div class="msg-meta">${!isMe ? `<b>${escapeHtml(msg.senderName)}</b> · ` : ''}${formatTime(msg.createdAt)}</div>
      ${bodyHtml}
    </div>
  `;

  if (!msg.deleted && isMe) {
    row.querySelector('.msg-delete-btn').addEventListener('click', () => {
      socket.emit('delete-message', { id: msg.id, room: msg.room });
    });
  }

  container.appendChild(row);
  row.querySelectorAll('.secure-image').forEach(loadSecureImage);
  row.querySelectorAll('.secure-download').forEach((link) => {
    link.addEventListener('click', downloadSecureFile);
  });
  container.scrollTop = container.scrollHeight;
}

async function loadSecureImage(image) {
  try {
    const response = await fetch(image.dataset.secureSrc, {
      headers: { Authorization: `Bearer ${Auth.getToken()}` }
    });
    if (!response.ok) throw new Error('Image preview unavailable');
    const blobUrl = URL.createObjectURL(await response.blob());
    image.src = blobUrl;
    image.addEventListener('load', () => URL.revokeObjectURL(blobUrl), { once: true });
  } catch {
    image.alt = 'Secure image preview unavailable';
  }
}

async function downloadSecureFile(event) {
  event.preventDefault();
  const sourceLink = event.currentTarget;
  try {
    const response = await fetch(sourceLink.href, {
      headers: { Authorization: `Bearer ${Auth.getToken()}` }
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || 'Download failed');
    }
    const blobUrl = URL.createObjectURL(await response.blob());
    const anchor = document.createElement('a');
    anchor.href = blobUrl;
    anchor.download = sourceLink.dataset.filename || sourceLink.querySelector('img')?.alt || 'classorbit-file';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    window.setTimeout(() => {
      anchor.remove();
      URL.revokeObjectURL(blobUrl);
    }, 1500);
  } catch (error) {
    showToast('Download failed', error.message);
  }
}

async function loadHistory(room, containerId) {
  const container = $(`#${containerId}`);
  container.innerHTML = `<p style="color:var(--muted);text-align:center;">${i18n.t('loading-messages')}</p>`;
  try {
    const { messages } = await apiFetch(`/messages/${room}`);
    container.innerHTML = '';
    if (messages.length === 0) {
      container.innerHTML = `<p style="color:var(--muted);text-align:center;">${i18n.t('no-messages')}</p>`;
    } else {
      messages.forEach((m) => renderMessage(container, m));
    }
  } catch (err) {
    container.innerHTML = `<p style="color:var(--danger);text-align:center;">${escapeHtml(err.message)}</p>`;
  }
}

// Apply a "message deleted" update to whichever chat is currently shown
function applyDeletedMessage(id, room) {
  const classRoom = me.classRoomId || classRoomId(me.className);
  const containerId = (room === 'group' || room === classRoom) ? 'group-messages' : 'dm-messages';
  const currentRoom = (room === 'group' || room === classRoom)
    ? classRoom
    : (activeDmUser ? dmRoomId(me.id, activeDmUser.id) : null);
  if (currentRoom !== room) return;

  const row = document.querySelector(`#${containerId} .msg-row[data-id="${id}"]`);
  if (row) {
    row.className = 'msg-row deleted';
    row.querySelector('.msg-body').innerHTML = `
      <div class="msg-meta"></div>
      <div class="msg-bubble">🚫 ${i18n.t('message-deleted')}</div>`;
  }
}
socket.on('message-deleted', ({ id, room }) => applyDeletedMessage(id, room));

// =====================================================================
// GROUP CHAT
// =====================================================================
function setupGroupChat() {
  const fileInput = $('#group-file');
  const preview = $('#group-file-preview');
  const classRoom = me.classRoomId || classRoomId(me.className);

  setupComposerAttachment(fileInput, preview);

  $('#group-form').addEventListener('submit', (e) => {
    e.preventDefault();
    sendMessage(classRoom, $('#group-text'), fileInput, preview);
  });

  $('#group-text').addEventListener('input', () => handleTyping(classRoom, 'group-typing'));
}

// =====================================================================
// DIRECT MESSAGES
// =====================================================================
function setupDmChat() {
  const fileInput = $('#dm-file');
  const preview = $('#dm-file-preview');

  setupComposerAttachment(fileInput, preview);

  $('#dm-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!activeDmUser) return;
    const room = dmRoomId(me.id, activeDmUser.id);
    sendMessage(room, $('#dm-text'), fileInput, preview);
  });

  $('#dm-text').addEventListener('input', () => {
    if (activeDmUser) handleTyping(dmRoomId(me.id, activeDmUser.id), 'dm-typing');
  });
}

// =====================================================================
// SEND MESSAGE (shared by group + DM)
// =====================================================================
async function sendMessage(room, textInput, fileInput, preview) {
  const content = textInput.value.trim();
  const file = fileInput.files[0];

  if (!content && !file) return;

  let fileData = null;
  if (file) {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('originalName', encodeURIComponent(file.name));
    try {
      const res = await apiFetch('/messages/upload', { method: 'POST', body: formData });
      fileData = res.file;
    } catch (err) {
      alert(`${i18n.t('file-upload-failed')}: ${err.message}`);
      return;
    }
  }

  const form = textInput.closest('form');
  const submitButton = form?.querySelector('[type="submit"]');
  if (submitButton) submitButton.disabled = true;

  try {
    const { message } = await apiFetch('/messages/send', {
      method: 'POST',
      body: JSON.stringify({ room, content, file: fileData })
    });
    const classRoom = me.classRoomId || classRoomId(me.className);
    const activeContainer = message.room === classRoom
      ? $('#group-messages')
      : (activeDmUser && message.room === dmRoomId(me.id, activeDmUser.id) ? $('#dm-messages') : null);
    if (activeContainer) renderMessage(activeContainer, message);
    textInput.value = '';
    fileInput.value = '';
    clearComposerPreview(preview);
    preview.classList.add('hidden');
    socket.emit('stop-typing', room);
    textInput.focus();
  } catch (error) {
    showToast('Message not sent', error.message);
    textInput.focus();
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

function setupComposerAttachment(fileInput, preview) {
  fileInput.addEventListener('change', () => {
    const file = fileInput.files[0];
    clearComposerPreview(preview);
    if (!file) return;
    const isImage = file.type.startsWith('image/');
    const size = file.size < 1024 * 1024
      ? `${Math.max(1, Math.round(file.size / 1024))} KB`
      : `${(file.size / (1024 * 1024)).toFixed(1)} MB`;
    preview.innerHTML = `
      ${isImage ? '<img alt="Selected image preview" />' : '<span class="composer-file-icon">DOC</span>'}
      <span class="composer-file-copy"><strong>${escapeHtml(file.name)}</strong><small>${size}</small></span>
      <button type="button" class="composer-file-remove" aria-label="Remove attachment">×</button>`;
    if (isImage) {
      const url = URL.createObjectURL(file);
      const image = preview.querySelector('img');
      image.src = url;
      preview.dataset.previewUrl = url;
    }
    preview.querySelector('.composer-file-remove').addEventListener('click', () => {
      fileInput.value = '';
      clearComposerPreview(preview);
    });
    preview.classList.remove('hidden');
  });
}

function clearComposerPreview(preview) {
  if (preview.dataset.previewUrl) URL.revokeObjectURL(preview.dataset.previewUrl);
  preview.removeAttribute('data-preview-url');
  preview.innerHTML = '';
  preview.classList.add('hidden');
}

// Incoming messages (group + DM share this listener)
socket.on('new-message', (msg) => {
  const classRoom = me.classRoomId || classRoomId(me.className);

  if (msg.room === 'group' || msg.room === classRoom) {
    if (activeView === 'group') {
      renderMessage($('#group-messages'), msg);
    } else if (msg.senderId !== me.id) {
      showToast(`💬 ${msg.senderName} (${i18n.t('toast-group-chat')})`, msg.content || `📎 ${i18n.t('file-sent')}`);
    }
    return;
  }

  // DM room: dm_<a>_<b>
  const parts = msg.room.split('_');
  const otherId = Number(parts[1]) === me.id ? Number(parts[2]) : Number(parts[1]);

  if (activeView === 'dm' && activeDmUser && activeDmUser.id === otherId) {
    renderMessage($('#dm-messages'), msg);
  } else if (msg.senderId !== me.id) {
    unreadDm[otherId] = (unreadDm[otherId] || 0) + 1;
    renderDmList();
    updateBellBadge();
    const sender = allUsers.find((u) => u.id === otherId);
    showToast(`✉️ ${sender ? sender.name : msg.senderName} (${i18n.t('toast-dm')})`, msg.content || `📎 ${i18n.t('file-sent')}`);
  }
});

// =====================================================================
// TYPING INDICATORS
// =====================================================================
function handleTyping(room, indicatorId) {
  socket.emit('typing', room);
  clearTimeout(typingTimeout);
  typingTimeout = setTimeout(() => socket.emit('stop-typing', room), 1200);
}

socket.on('user-typing', ({ room, userName }) => {
  const classRoom = me.classRoomId || classRoomId(me.className);
  const indicatorId = (room === 'group' || room === classRoom) ? 'group-typing' : 'dm-typing';
  const currentRoom = (room === 'group' || room === classRoom)
    ? classRoom
    : (activeDmUser ? dmRoomId(me.id, activeDmUser.id) : null);
  if (currentRoom !== room) return;
  const el = $(`#${indicatorId}`);
  el.textContent = `${userName} ${i18n.t('typing-indicator')}`;
  el.classList.remove('hidden');
});

socket.on('user-stop-typing', ({ room }) => {
  const classRoom = me.classRoomId || classRoomId(me.className);
  const indicatorId = (room === 'group' || room === classRoom) ? 'group-typing' : 'dm-typing';
  const currentRoom = (room === 'group' || room === classRoom)
    ? classRoom
    : (activeDmUser ? dmRoomId(me.id, activeDmUser.id) : null);
  if (currentRoom !== room) return;
  $(`#${indicatorId}`).classList.add('hidden');
});

// =====================================================================
// PRESENCE (online/offline)
// =====================================================================
socket.on('presence-update', ({ userId, status }) => {
  userStatus[userId] = status;
  renderDmList();
  if (activeView === 'group') renderOnlineStrip();
});

// =====================================================================
// PROFILE
// =====================================================================
function setupProfile() {
  $('#profile-bio').addEventListener('input', () => {
    $('#profile-bio-count').textContent = $('#profile-bio').value.length;
  });

  $('#profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#profile-name').value.trim();
    const headline = $('#profile-headline').value.trim();
    const bio = $('#profile-bio').value.trim();
    const phone = $('#profile-phone').value.trim();
    try {
      const { user } = await apiFetch('/users/profile', {
        method: 'PUT',
        body: JSON.stringify({ name, headline, bio, phone })
      });
      me = user;
      Auth.setUser(user);
      $('#me-name').textContent = user.name;
      updateProfilePreview(user);
      $('#profile-msg').textContent = i18n.t('profile-success-msg');
      $('#profile-msg').classList.remove('hidden');
      setTimeout(() => $('#profile-msg').classList.add('hidden'), 2500);
    } catch (err) {
      alert(err.message);
    }
  });

  $('#avatar-input').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const formData = new FormData();
    formData.append('avatar', file);
    try {
      const { user } = await apiFetch('/users/avatar', { method: 'POST', body: formData });
      me = user;
      Auth.setUser(user);
      $('#me-avatar').src = user.avatar;
      $('#profile-avatar').src = user.avatar;
      const settingsAvatar = $('#settings-avatar');
      if (settingsAvatar) settingsAvatar.src = user.avatar;
    } catch (err) {
      alert(err.message);
    }
  });
}

function fillProfileForm() {
  const user = Auth.getUser();
  $('#profile-name').value = user.name;
  $('#profile-headline').value = user.headline || '';
  $('#profile-bio').value = user.bio || '';
  $('#profile-phone').value = user.phone || '';
  $('#profile-email').value = user.email;
  $('#profile-role').value = user.role === 'teacher' ? i18n.t('label-teacher') : i18n.t('label-student');
  $('#profile-class').value = user.className || i18n.t('not-assigned');
  $('#profile-avatar').src = user.avatar || '/img/default-avatar.svg';
  $('#profile-bio-count').textContent = (user.bio || '').length;
  updateProfilePreview(user);
}

function updateProfilePreview(user) {
  $('#profile-preview-name').textContent = user.name;
  $('#profile-preview-headline').textContent = user.headline || (user.role === 'teacher' ? 'ClassOrbit teacher' : 'ClassOrbit student');
  $('#profile-preview-role').textContent = user.role === 'teacher' ? i18n.t('label-teacher') : i18n.t('label-student');
}

// =====================================================================
// SETTINGS
// =====================================================================
function setupSettings() {
  const langBtns = document.querySelectorAll('.lang-btn-settings');
  langBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      langBtns.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      i18n.setLang(btn.dataset.lang);
      refreshLocalizedContent();
    });
  });

  // Set initial active language button
  const currentLangBtn = document.querySelector(`.lang-btn-settings[data-lang="${i18n.currentLang}"]`);
  if (currentLangBtn) currentLangBtn.classList.add('active');
  $('#settings-edit-profile').addEventListener('click', () => switchView('profile'));
}

function updateViewContent() {
  // Update view title based on active view
  if (activeView === 'dashboard') {
    viewTitle.textContent = i18n.t('nav-announcements');
  } else if (activeView === 'group') {
    viewTitle.textContent = i18n.t('nav-group-chat');
  } else if (activeView === 'members') {
    viewTitle.textContent = i18n.t('nav-class-members');
  } else if (activeView === 'dm' && activeDmUser) {
    viewTitle.textContent = `${activeDmUser.name} (${i18n.t(`label-${activeDmUser.role}`)})`;
  } else if (activeView === 'profile') {
    viewTitle.textContent = i18n.t('profile-title');
  } else if (activeView === 'settings') {
    viewTitle.textContent = i18n.t('settings-title');
  }
  
  // Update profile form labels based on current language
  if (activeView === 'profile') {
    fillProfileForm();
  }
}

function refreshLocalizedContent() {
  i18n.updatePageText();
  updateViewContent();
  renderWelcomeMessage(me);
  renderDmList();
  renderOnlineStrip();

  if (activeView === 'dashboard') {
    loadAnnouncements();
  } else if (activeView === 'group') {
    loadHistory(me.classRoomId || classRoomId(me.className), 'group-messages');
  } else if (activeView === 'dm' && activeDmUser) {
    loadHistory(dmRoomId(me.id, activeDmUser.id), 'dm-messages');
  } else if (activeView === 'profile') {
    fillProfileForm();
  } else if (activeView === 'settings') {
    fillSettingsForm();
  } else if (activeView === 'members') {
    renderClassMembers();
  }
}

socket.on('class-members-updated', async () => {
  await loadUsers();
});

socket.on('profile-updated', ({ user }) => {
  if (!user?.id) return;
  if (user.id === me.id) {
    me = { ...me, ...user };
    Auth.setUser(me);
    $('#me-name').textContent = me.name;
    $('#me-avatar').src = me.avatar || '/img/default-avatar.svg';
    updateProfilePreview(me);
  } else {
    const index = allUsers.findIndex((item) => item.id === user.id);
    if (index >= 0) allUsers[index] = { ...allUsers[index], ...user };
    else if (normalizeClassName(user.className) === normalizeClassName(me.className)) allUsers.push(user);
    if (activeDmUser?.id === user.id) {
      activeDmUser = { ...activeDmUser, ...user };
      viewTitle.textContent = `${activeDmUser.name} (${i18n.t(`label-${activeDmUser.role}`)})`;
    }
  }
  renderDmList();
  if (activeView === 'members') renderClassMembers();
  const modal = $('#member-profile-modal');
  if (!modal.classList.contains('hidden') && Number(modal.dataset.userId) === user.id) openMemberProfile(user);
});

socket.on('account-removed', () => {
  Auth.logout();
});

function fillSettingsForm() {
  // Fetch fresh user data from server
  apiFetch('/auth/me').then(({ user }) => {
    me = user;
    Auth.setUser(user);
    $('#settings-name').textContent = user.name;
    $('#settings-email').textContent = user.email;
    $('#settings-role').textContent = user.role === 'teacher' ? i18n.t('label-teacher') : i18n.t('label-student');
    
    const classRow = $('#settings-class-row');
    $('#settings-class').textContent = user.className || i18n.t('not-assigned');
    classRow.classList.remove('hidden');
    fillSettingsProfile(user);
  }).catch(err => {
    // Fallback to cached user data
    const user = Auth.getUser();
    $('#settings-name').textContent = user.name;
    $('#settings-email').textContent = user.email;
    $('#settings-role').textContent = user.role === 'teacher' ? i18n.t('label-teacher') : i18n.t('label-student');
    
    const classRow = $('#settings-class-row');
    $('#settings-class').textContent = user.className || i18n.t('not-assigned');
    classRow.classList.remove('hidden');
    fillSettingsProfile(user);
  });

  // Set initial active language button
  const langBtns = document.querySelectorAll('.lang-btn-settings');
  langBtns.forEach((b) => b.classList.remove('active'));
  const currentLangBtn = document.querySelector(`.lang-btn-settings[data-lang="${i18n.currentLang}"]`);
  if (currentLangBtn) currentLangBtn.classList.add('active');
}

function fillSettingsProfile(user) {
  $('#settings-avatar').src = user.avatar || '/img/default-avatar.svg';
  $('#settings-profile-name').textContent = user.name;
  $('#settings-profile-headline').textContent = user.headline || (user.role === 'teacher' ? 'ClassOrbit teacher' : 'ClassOrbit student');
}
