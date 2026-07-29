/**
 * db.js
 * -----------------------------------------------------------------------
 * A tiny JSON-file based "database".
 *
 * Why not a real DB? -> Keeps the project beginner-friendly (no native
 * modules to compile, no external services to configure). It is good
 * enough for a classroom-sized app. If you want to scale up later, you
 * can swap this file for a MongoDB / PostgreSQL / Firestore adapter
 * without touching the routes much, because everything goes through
 * the small helper functions exported below.
 * -----------------------------------------------------------------------
 */

const fs = require('fs');
const path = require('path');
const { normalizeAttachmentCollections } = require('./utils/attachments');

const DB_FILE = path.join(__dirname, 'data', 'db.json');

// Shape of a brand new database
const EMPTY_DB = {
  users: [],
  announcements: [],
  messages: [],
  nextId: { users: 1, announcements: 1, messages: 1 }
};

function normalizeUserRecord(user) {
  if (!user) return user;

  let changed = false;
  const ensureField = (key, value) => {
    if (!(key in user)) {
      user[key] = value;
      changed = true;
    }
  };

  ensureField('emailVerified', true);
  ensureField('emailVerifiedAt', user.emailVerified ? user.createdAt || new Date().toISOString() : null);
  ensureField('verificationCodeHash', null);
  ensureField('verificationExpiresAt', null);
  ensureField('verificationSentAt', null);
  ensureField('verificationAttemptCount', 0);
  ensureField('verificationResendCount', 0);
  ensureField('verificationLastSentAt', null);
  ensureField('verificationPendingEmail', null);
  ensureField('createdAt', new Date().toISOString());
  ensureField('headline', '');
  ensureField('bio', '');
  ensureField('phone', '');

  return changed;
}

function normalizeDatabaseShape(data) {
  if (!data || typeof data !== 'object') return { data: EMPTY_DB, changed: true };

  const normalized = {
    users: Array.isArray(data.users) ? data.users : [],
    announcements: Array.isArray(data.announcements) ? data.announcements : [],
    messages: Array.isArray(data.messages) ? data.messages : [],
    nextId: data.nextId && typeof data.nextId === 'object' ? data.nextId : { ...EMPTY_DB.nextId }
  };

  let changed = normalized.users !== data.users || normalized.announcements !== data.announcements || normalized.messages !== data.messages || normalized.nextId !== data.nextId;

  if (!normalized.nextId.users) { normalized.nextId.users = 1; changed = true; }
  if (!normalized.nextId.announcements) { normalized.nextId.announcements = 1; changed = true; }
  if (!normalized.nextId.messages) { normalized.nextId.messages = 1; changed = true; }

  normalized.users.forEach((user) => {
    if (normalizeUserRecord(user)) changed = true;
  });

  const { data: attachmentNormalized, changed: attachmentChanged } = normalizeAttachmentCollections(normalized);
  return { data: attachmentNormalized, changed: changed || attachmentChanged };
}

/** Load the whole database from disk (creates it if missing). */
function load() {
  if (!fs.existsSync(DB_FILE)) {
    fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
    fs.writeFileSync(DB_FILE, JSON.stringify(EMPTY_DB, null, 2), 'utf8');
  }
  const raw = fs.readFileSync(DB_FILE, 'utf-8');
  const parsed = JSON.parse(raw);
  const { data, changed } = normalizeDatabaseShape(parsed);
  if (changed) {
    fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2), 'utf8');
  }
  return data;
}

/** Persist the whole database back to disk. */
function save(data) {
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2), 'utf8');
}

/** Get the next numeric id for a collection and bump the counter. */
function nextId(data, collection) {
  const id = data.nextId[collection];
  data.nextId[collection] = id + 1;
  return id;
}

module.exports = { load, save, nextId };
