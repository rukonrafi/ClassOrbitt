/**
 * js/api.js
 * -----------------------------------------------------------------------
 * Small shared helper library used by both the auth page and the
 * dashboard. Wraps fetch() with the JWT auth header and exposes a
 * couple of formatting helpers.
 * -----------------------------------------------------------------------
 */

const API_BASE = '/api';

const Theme = {
  key: 'classorbit_theme',
  themes: ['dark', 'light', 'midnight', 'graphite'],
  get() {
    const saved = localStorage.getItem(this.key);
    if (this.themes.includes(saved)) return saved;
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  },
  set(theme) {
    const selected = this.themes.includes(theme) ? theme : 'dark';
    localStorage.setItem(this.key, selected);
    document.documentElement.dataset.theme = selected;
    const themeColors = { dark: '#241b15', light: '#d8c3a9', midnight: '#111827', graphite: '#202225' };
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeColors[selected]);
    document.querySelectorAll('[data-theme-toggle]').forEach((button) => {
      const isDarkFamily = selected !== 'light';
      button.textContent = isDarkFamily ? '☀' : '☾';
      button.setAttribute('aria-label', isDarkFamily ? 'Switch to soft theme' : 'Switch to dark theme');
      button.title = isDarkFamily ? 'Soft Cream theme' : 'Orbit Dark theme';
    });
    document.querySelectorAll('[data-theme-choice]').forEach((button) => {
      const active = button.dataset.themeChoice === selected;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  },
  toggle() { this.set(this.get() === 'light' ? 'dark' : 'light'); },
  init() {
    this.set(this.get());
    document.querySelectorAll('[data-theme-toggle]').forEach((button) => button.addEventListener('click', () => this.toggle()));
    document.querySelectorAll('[data-theme-choice]').forEach((button) => button.addEventListener('click', () => this.set(button.dataset.themeChoice)));
  }
};

document.addEventListener('DOMContentLoaded', () => Theme.init());

function normalizeClassName(className) {
  return String(className || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-');
}

function classRoomId(className) {
  const key = normalizeClassName(className);
  return `class_${key || 'general'}`;
}

const Auth = {
  getToken() { return localStorage.getItem('classorbit_token'); },
  setToken(t) { localStorage.setItem('classorbit_token', t); },
  getUser() {
    try { return JSON.parse(localStorage.getItem('classorbit_user')); }
    catch { return null; }
  },
  setUser(u) { localStorage.setItem('classorbit_user', JSON.stringify(u)); },
  logout() {
    localStorage.removeItem('classorbit_token');
    localStorage.removeItem('classorbit_user');
    window.location.href = '/';
  },
  isLoggedIn() { return !!this.getToken(); }
};

/** fetch() wrapper that automatically attaches the JWT and parses JSON */
async function apiFetch(path, options = {}) {
  const headers = options.headers || {};
  const token = Auth.getToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  headers['X-Lang'] = (typeof i18n !== 'undefined' && i18n.currentLang) ? i18n.currentLang : (localStorage.getItem('classorbit_lang') || 'en');

  // Don't force Content-Type for FormData (let the browser set the boundary)
  if (!(options.body instanceof FormData) && options.body) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(API_BASE + path, { ...options, headers });
  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    const error = new Error(data.error || 'Something went wrong');
    error.status = res.status;
    error.code = data.code;
    error.data = data;
    Object.assign(error, data);
    throw error;
  }
  return data;
}

/** Escape HTML to prevent stored-XSS when rendering user content */
function escapeHtml(str) {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/** Format an ISO timestamp into a friendly "time" + "date" string */
function formatTime(iso) {
  const d = new Date(iso);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return time;
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} · ${time}`;
}

/** Returns true if the given MIME type / filename looks like an image */
function isImageFile(name, type) {
  if (type && type.startsWith('image/')) return true;
  return /\.(png|jpe?g|gif|webp|svg)$/i.test(name || '');
}
