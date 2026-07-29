# ClassOrbit — Class Communication Platform

A real-time classroom communication platform (Slack/Discord-style) built with
**Node.js + Express + Socket.io** on the backend and **plain HTML / CSS /
JavaScript** on the frontend. No build tools, no native database — everything
runs with one `npm install` and `node server.js`.

---

## Email verification setup

1. Copy `.env.example` to `.env`.
2. Set a long random `JWT_SECRET`.
3. For Gmail, enable two-step verification and create a Google **App Password**.
4. Put the Gmail address in `SMTP_USER` and the 16-character App Password in
   `SMTP_PASS` (not your normal Gmail password).
5. Keep `EMAIL_ALLOW_FALLBACK=true` only for local development. Set it to
   `false` in production.

```env
EMAIL_PROVIDER=gmail
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=your-address@gmail.com
SMTP_PASS=your-16-character-app-password
MAIL_FROM=ClassOrbit <your-address@gmail.com>
```

Opening the verification page sends a six-digit code and immediately starts
the one-minute resend countdown. Codes expire after 10 minutes. Unverified
accounts cannot sign in. Resend is rate-limited and changing a pending email
requires the account password.

---

## ✨ Features

- 🔐 **Authentication** — separate Teacher / Student signup & login, email verification, JWT-based sessions
- 📢 **Announcements** — teachers post (with optional file attachment & pin); everyone can view and download attachments
- 💬 **Group chat** — real-time class-wide chat with timestamps, names, avatars
- ✉️ **Direct messages** — Teacher↔Student and Student↔Student private chats
- 📎 **File sharing** — images, PDFs, docs in announcements and chat
- 🗑️ **Delete own messages** — in group chat and DMs
- 🔔 **Real-time notifications** — popup toasts + badge counters for new announcements/DMs
- 🟢 **Online/offline presence** + ⌨️ **typing indicators**
- 👤 **Profiles** — display name + profile picture upload
- 🪐 **Isolated class spaces** — members, announcements, chat, files and DMs are scoped to the class entered during authentication
- 🧑‍🏫 **Teacher controls** — teachers can manage and remove students from their own class only
- 📱 **Responsive UI** — collapsible sidebar, mobile-friendly layout, soft color palette, smooth animations
- 🟠 **Logo-led interface** — warm sand, copper, espresso and black design built around the classOrbit circular mark
- ✅ **Reliable chat delivery** — Socket.IO acknowledgements show success or a visible error instead of silently losing a message

---

## 📁 Project Structure

```
ClassOrbit/
├── server.js                # Express app + Socket.io real-time logic
├── db.js                     # Tiny JSON-file "database" helper
├── package.json
├── data/
│   └── db.json               # auto-created on first run (users, messages, announcements)
├── uploads/                   # auto-created — stores uploaded files
│   ├── avatars/
│   ├── announcements/
│   └── chat/
├── middleware/
│   └── auth.js               # JWT verification + teacher-only guard
├── routes/
│   ├── auth.js               # signup / login / me
│   ├── users.js               # user list, profile update, avatar upload
│   ├── announcements.js       # CRUD + pin, broadcasts via socket
│   └── messages.js            # chat history, file upload, delete message
└── public/                    # static frontend
    ├── index.html             # Login / Signup (Teacher & Student tabs)
    ├── dashboard.html          # Main app (sidebar + content)
    ├── css/style.css
    ├── img/default-avatar.svg
    └── js/
        ├── api.js              # fetch helpers, formatting utils
        ├── auth.js             # login/signup page logic
        └── dashboard.js        # all dashboard logic + Socket.io client
```

---

## 🗄️ Database Schema

Data is stored in `data/db.json` (auto-created). Structure:

### `users`
| Field      | Type    | Description                          |
|------------|---------|---------------------------------------|
| id         | number  | Unique user ID                         |
| name       | string  | Display name                           |
| email      | string  | Unique login email                     |
| password   | string  | bcrypt hash                            |
| role       | string  | `"teacher"` or `"student"`             |
| avatar     | string  | URL to profile picture, or `null`      |
| status     | string  | `"online"` / `"offline"`               |
| emailVerified | boolean | Whether the email has been verified |
| emailVerifiedAt | string\|null | Verification timestamp |
| verificationCodeHash | string\|null | Hashed OTP for pending verification |
| verificationExpiresAt | string\|null | OTP expiry timestamp |
| createdAt  | string  | ISO timestamp                          |

### `announcements`
| Field       | Type    | Description                            |
|-------------|---------|------------------------------------------|
| id          | number  | Unique ID                                 |
| teacherId   | number  | Author's user ID                          |
| teacherName | string  | Author's display name                     |
| title       | string  | Announcement title                        |
| content     | string  | Announcement body                         |
| pinned      | boolean | Pinned to top of dashboard                |
| file        | object\|null | `{ url, name }` attachment, if any   |
| createdAt   | string  | ISO timestamp                             |

### `messages`
| Field        | Type    | Description                                                  |
|--------------|---------|----------------------------------------------------------------|
| id           | number  | Unique ID                                                       |
| room         | string  | `"group"` for the class chat, or `"dm_<idA>_<idB>"` (idA<idB)  |
| senderId     | number  | Sender's user ID                                                |
| senderName   | string  | Sender's display name (snapshot at send time)                  |
| senderAvatar | string\|null | Sender's avatar URL                                       |
| content      | string  | Message text                                                    |
| file         | object\|null | `{ url, name, type }` attachment, if any                  |
| createdAt    | string  | ISO timestamp                                                   |
| deleted      | boolean | Soft-delete flag (set true when a user deletes their message)   |

---

## 🧩 UI Component Breakdown

**`index.html` (Auth page)**
- Role tabs: Student / Teacher
- Mode tabs: Login / Sign Up
- Login form & Signup form (toggled)

**`dashboard.html` (App shell)**
- **Sidebar (left)**
  - Brand header
  - Nav: Announcements (with unread badge), Group Chat
  - Direct Messages list (avatar, online dot, unread badge)
  - Footer: Profile, Logout
- **Topbar**
  - Mobile menu button, view title
  - Notification bell with aggregated badge
  - "Me" chip (avatar + name)
- **Views (toggled, only one visible at a time)**
  1. **Announcements** — teacher-only post form (title, content, file, pin checkbox) + announcement feed (pinned items highlighted, download links, pin/delete controls for teachers)
  2. **Group Chat** — online users strip, message list, typing indicator, input bar with file attach
  3. **Direct Message** — same chat UI scoped to a `dm_<a>_<b>` room
  4. **Profile** — avatar upload, editable display name, read-only email/role
- **Toast container** — popup notifications (top-right) for new announcements & DMs received while elsewhere

---

## ⚙️ Setup Instructions

### Prerequisites
- Node.js 16+ and npm

### Steps
```bash
# 1. Move into the project folder
cd ClassOrbit

# 2. Install dependencies (pure JS, no native builds required)
npm install

# 3. Start the server
npm start
```

The app will be available at **http://localhost:3000**

- Open the URL, choose **Student** or **Teacher**, then **Sign Up** to create an account.
- Open a second browser (or incognito window), sign up as the other role, and start chatting!
- A teacher account is required to post announcements — sign up at least one Teacher account.

### Configuration (required for real email delivery)
Copy `.env.example` to `.env` and set:
- `PORT` — server port (default `3000`)
- `JWT_SECRET` — secret used to sign login tokens
- `EMAIL_PROVIDER` — `gmail` for local development, `resend` later if you switch providers
- `MAIL_FROM` — sender name/address shown in the verification email
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` — Gmail SMTP settings
- `RESEND_API_KEY`, `RESEND_FROM` — optional future production settings

If `.env` is missing, the app falls back to console delivery for localhost and logs the exact SMTP variables you need to add for real email sending.

---

## 🚀 Deployment Guide

ClassOrbit is a single Node.js process, so it deploys easily to any Node host
(Render, Railway, Fly.io, a VPS, etc.).

### General steps
1. Push the project to a Git repository.
2. On your hosting platform, set:
   - **Build command:** `npm install`
   - **Start command:** `npm start`
   - **Environment variables:** `JWT_SECRET=<a-long-random-string>`, optionally `PORT` (most platforms set this automatically).
3. Make sure the platform provides **persistent disk storage** for:
   - `data/db.json` (your database)
   - `uploads/` (user-uploaded files)
   On platforms with ephemeral filesystems (e.g. some serverless hosts), mount a persistent volume to the project root, otherwise uploaded files and accounts will be lost on restart.
4. Socket.io requires **WebSocket support** — confirm it's enabled on your host (it is on Render, Railway, Fly.io, and most VPS setups by default).

### Simple VPS deployment (Ubuntu example)
```bash
git clone <your-repo-url>
cd ClassOrbit
npm install
export JWT_SECRET="replace-with-a-long-random-string"
npm install -g pm2
pm2 start server.js --name classorbit
pm2 save
```
Put Nginx in front for HTTPS + a custom domain, proxying to `http://localhost:3000` (be sure to enable `proxy_set_header Upgrade $http_upgrade;` and `Connection "upgrade";` so Socket.io's WebSocket connection works).

---

## 🔒 Security Notes (already implemented)
- Passwords hashed with **bcrypt**
- All API routes (except signup/login) require a valid **JWT**
- Socket.io connections are authenticated with the same JWT
- DM rooms are access-controlled: only the two participants can join/read/post
- Users can only delete **their own** messages
- Only **teachers** can create/pin/delete announcements
- User-generated content is HTML-escaped on render to prevent stored-XSS
- File uploads are size-limited (5MB avatars, 20MB chat/announcement files)

## 🔧 Suggested Next Steps (for scaling further)
- Swap `db.js` for MongoDB/PostgreSQL when the class grows beyond a JSON file's comfort zone
- Add password-reset / email verification
- Add read-receipts and message editing
- Add pagination for long chat histories
