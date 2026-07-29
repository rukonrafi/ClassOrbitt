const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const jwt = require('jsonwebtoken');

const root = path.join(__dirname, '..');
const dbPath = path.join(root, 'data', 'db.json');
const uploadDir = path.join(root, 'uploads', 'chat');
const testFile = path.join(uploadDir, 'attachment-access-test.txt');
const originalDb = fs.existsSync(dbPath) ? fs.readFileSync(dbPath) : null;
const secret = 'attachment-test-secret';
const port = 3917;
let server;

const users = [
  { id: 9101, name: 'Sender', email: 'sender@test.local', role: 'student', className: '2SO', emailVerified: true },
  { id: 9102, name: 'Recipient', email: 'recipient@test.local', role: 'teacher', className: '2SO', emailVerified: true },
  { id: 9103, name: 'Outsider', email: 'outsider@test.local', role: 'student', className: '3SO', emailVerified: true }
];

function token(user) {
  return jwt.sign({ id: user.id, name: user.name, email: user.email, role: user.role, className: user.className }, secret);
}

async function waitForServer() {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Test server did not start');
}

(async () => {
  try {
    fs.mkdirSync(uploadDir, { recursive: true });
    fs.writeFileSync(testFile, 'ClassOrbit attachment payload');
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    fs.writeFileSync(dbPath, JSON.stringify({
      users,
      announcements: [],
      messages: [{
        id: 9201,
        room: 'class_2so',
        senderId: 9101,
        senderName: 'Sender',
        // Intentionally omit className to test legacy message compatibility.
        content: '',
        file: {
          name: 'lesson-notes.txt',
          originalFileName: 'lesson-notes.txt',
          url: '/uploads/chat/attachment-access-test.txt',
          mimeType: 'text/plain'
        },
        createdAt: new Date().toISOString(),
        deleted: false
      }],
      nextId: { users: 9200, announcements: 1, messages: 9300 }
    }, null, 2));

    server = spawn(process.execPath, ['server.js'], {
      cwd: root,
      env: { ...process.env, PORT: String(port), JWT_SECRET: secret, EMAIL_ALLOW_FALLBACK: 'true' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    await waitForServer();

    const allowed = await fetch(`http://127.0.0.1:${port}/api/messages/9201/file`, {
      headers: { Authorization: `Bearer ${token(users[1])}` }
    });
    assert.equal(allowed.status, 200);
    assert.equal(await allowed.text(), 'ClassOrbit attachment payload');
    assert.match(allowed.headers.get('content-disposition') || '', /lesson-notes\.txt/);

    const denied = await fetch(`http://127.0.0.1:${port}/api/messages/9201/file`, {
      headers: { Authorization: `Bearer ${token(users[2])}` }
    });
    assert.equal(denied.status, 403);
    console.log('Attachment access test passed');
  } finally {
    if (server) server.kill('SIGTERM');
    if (originalDb === null) fs.rmSync(dbPath, { force: true });
    else fs.writeFileSync(dbPath, originalDb);
    fs.rmSync(testFile, { force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
