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

function sameClass(classA, classB) {
  return normalizeClassName(classA) === normalizeClassName(classB);
}

module.exports = {
  normalizeClassName,
  classRoomId,
  sameClass
};