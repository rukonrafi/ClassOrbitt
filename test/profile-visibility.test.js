const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const jwt = require('jsonwebtoken');
const { io } = require('socket.io-client');

const root = path.join(__dirname, '..');
const dbPath = path.join(root, 'data', 'db.json');
const originalDb = fs.existsSync(dbPath) ? fs.readFileSync(dbPath) : null;
const secret = 'profile-test-secret';
const port = 3918;
let server;
let recipientSocket;

const users = [
  { id: 9301, name: 'Before Update', email: 'profile@test.local', role: 'student', className: '2SO', emailVerified: true, password: 'unused' },
  { id: 9302, name: 'Viewer', email: 'viewer@test.local', role: 'teacher', className: '2SO', emailVerified: true, password: 'unused' }
];
const token = (user) => jwt.sign({ id: user.id, name: user.name, email: user.email, role: user.role, className: user.className }, secret);

async function waitForServer() {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Test server did not start');
}

(async () => {
  try {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    fs.writeFileSync(dbPath, JSON.stringify({
      users,
      announcements: [],
      messages: [],
      nextId: { users: 9400, announcements: 1, messages: 1 }
    }, null, 2));

    server = spawn(process.execPath, ['server.js'], {
      cwd: root,
      env: { ...process.env, PORT: String(port), JWT_SECRET: secret, EMAIL_ALLOW_FALLBACK: 'true' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    await waitForServer();

    recipientSocket = io(`http://127.0.0.1:${port}`, { auth: { token: token(users[1]) } });
    await new Promise((resolve, reject) => {
      recipientSocket.once('connect', resolve);
      recipientSocket.once('connect_error', reject);
    });
    const liveUpdate = new Promise((resolve) => recipientSocket.once('profile-updated', resolve));

    const response = await fetch(`http://127.0.0.1:${port}/api/users/profile`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token(users[0])}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Updated Student', headline: 'Frontend Developer', bio: 'Hello class', phone: '090-0000-0000' })
    });
    assert.equal(response.status, 200);
    const event = await Promise.race([
      liveUpdate,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Profile event timed out')), 1500))
    ]);
    assert.equal(event.user.name, 'Updated Student');
    assert.equal(event.user.bio, 'Hello class');

    const directory = await fetch(`http://127.0.0.1:${port}/api/users`, {
      headers: { Authorization: `Bearer ${token(users[1])}` }
    }).then((result) => result.json());
    assert.equal(directory.users[0].headline, 'Frontend Developer');
    console.log('Profile visibility test passed');
  } finally {
    recipientSocket?.close();
    if (server) server.kill('SIGTERM');
    if (originalDb === null) fs.rmSync(dbPath, { force: true });
    else fs.writeFileSync(dbPath, originalDb);
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
