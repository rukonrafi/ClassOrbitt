const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function decodeIncomingFilename(name) {
  if (!name) return '';

  if (/%[0-9A-Fa-f]{2}/.test(name)) {
    try {
      return decodeURIComponent(name);
    } catch {
      // Fall through to byte decoding below.
    }
  }

  if ([...name].some((ch) => ch.charCodeAt(0) > 255)) return name;

  try {
    const decoded = Buffer.from(name, 'latin1').toString('utf8');
    return decoded || name;
  } catch {
    return name;
  }
}

function getOriginalFileName(req, file) {
  const source = (req.body && req.body.originalName) ? req.body.originalName : file.originalname;
  return decodeIncomingFilename(source);
}

function createStoredFileName(originalFileName) {
  const safeOriginal = decodeIncomingFilename(originalFileName || 'file');
  const ext = path.extname(safeOriginal);
  const stamp = Date.now();
  const random = crypto.randomBytes(5).toString('hex');
  return `${stamp}_${random}${ext}`;
}

function getRelativeUploadPath(relativeUrl) {
  if (!relativeUrl || !relativeUrl.startsWith('/')) return null;
  return relativeUrl.slice(1);
}

function resolveUploadAbsolutePath(projectRoot, relativeUrl) {
  const relativePath = getRelativeUploadPath(relativeUrl);
  if (!relativePath) return null;
  return path.join(projectRoot, relativePath);
}

function asciiFallbackFilename(originalFileName) {
  const name = path.basename(decodeIncomingFilename(originalFileName || 'file'));
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length)
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '') || 'file';
  return `${stem}${ext}`;
}

function encodeRfc5987Value(str) {
  return encodeURIComponent(str)
    .replace(/['()]/g, escape)
    .replace(/\*/g, '%2A');
}

function buildContentDisposition(originalFileName) {
  const fallback = asciiFallbackFilename(originalFileName).replace(/"/g, '\\"');
  const encoded = encodeRfc5987Value(decodeIncomingFilename(originalFileName || 'file'));
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

function sendAttachment(res, absolutePath, originalFileName, mimeType) {
  if (!absolutePath || !fs.existsSync(absolutePath)) {
    res.status(404).json({ error: 'File not found' });
    return;
  }

  res.setHeader('Content-Type', mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', buildContentDisposition(originalFileName));

  const stream = fs.createReadStream(absolutePath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.status(500).json({ error: 'Unable to read file' });
    } else {
      res.destroy();
    }
  });
  stream.pipe(res);
}

function fileResponse(originalFileName, storedFileName, previewUrl, mimeType) {
  return {
    originalFileName,
    storedFileName,
    url: previewUrl,
    previewUrl,
    mimeType,
    name: originalFileName
  };
}

function normalizeAttachmentFile(file) {
  if (!file || typeof file !== 'object') return file;

  const originalSource = file.originalFileName || file.name || '';
  const originalFileName = decodeIncomingFilename(originalSource);
  const storedFileName = file.storedFileName || (file.url ? path.basename(file.url) : '');
  const previewUrl = file.previewUrl || file.url || '';
  const next = {
    ...file,
    originalFileName,
    storedFileName,
    url: previewUrl,
    previewUrl,
    name: originalFileName
  };

  const unchanged =
    file.originalFileName === next.originalFileName &&
    file.storedFileName === next.storedFileName &&
    file.url === next.url &&
    file.previewUrl === next.previewUrl &&
    file.name === next.name;

  return unchanged ? file : next;
}

function normalizeAttachmentCollections(data) {
  if (!data || typeof data !== 'object') {
    return { data, changed: false };
  }

  let changed = false;
  const normalized = { ...data };

  if (Array.isArray(normalized.messages)) {
    normalized.messages = normalized.messages.map((message) => {
      if (!message || typeof message !== 'object' || !message.file) return message;
      const normalizedFile = normalizeAttachmentFile(message.file);
      if (normalizedFile !== message.file) changed = true;
      return { ...message, file: normalizedFile };
    });
  }

  if (Array.isArray(normalized.announcements)) {
    normalized.announcements = normalized.announcements.map((announcement) => {
      if (!announcement || typeof announcement !== 'object' || !announcement.file) return announcement;
      const normalizedFile = normalizeAttachmentFile(announcement.file);
      if (normalizedFile !== announcement.file) changed = true;
      return { ...announcement, file: normalizedFile };
    });
  }

  return { data: normalized, changed };
}

module.exports = {
  asciiFallbackFilename,
  buildContentDisposition,
  createStoredFileName,
  decodeIncomingFilename,
  fileResponse,
  normalizeAttachmentCollections,
  normalizeAttachmentFile,
  getOriginalFileName,
  resolveUploadAbsolutePath,
  sendAttachment
};