function getLanguage(req) {
  const value = String(req.headers['x-lang'] || req.headers['accept-language'] || '').toLowerCase();
  return value.startsWith('ja') ? 'ja' : 'en';
}

function t(req, en, ja) {
  return getLanguage(req) === 'ja' ? (ja || en) : en;
}

module.exports = { getLanguage, t };