const nodemailer = require('nodemailer');

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function buildVerificationEmail({ name, code, expiresInMinutes = 10 }) {
  const subject = 'ClassOrbit Email Verification';
  const text = [
    'Welcome to ClassOrbit.',
    '',
    'Your verification code is:',
    code,
    '',
    `This code will expire in ${expiresInMinutes} minutes.`,
    '',
    'If you did not create this account, please ignore this email.'
  ].join('\n');

  const html = `
    <div style="font-family: Arial, Helvetica, sans-serif; line-height: 1.6; color: #1f2937;">
      <h2 style="margin: 0 0 16px; color: #0f172a;">Welcome to ClassOrbit</h2>
      <p style="margin: 0 0 16px;">${name ? `Hi ${escapeHtml(name)},` : 'Hello,'} please verify your email address to finish creating your account.</p>
      <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 14px; padding: 18px 20px; text-align: center; margin: 18px 0;">
        <div style="font-size: 13px; color: #64748b; margin-bottom: 8px;">Your verification code</div>
        <div style="font-size: 30px; font-weight: 700; letter-spacing: 0.18em; color: #0f172a;">${code}</div>
      </div>
      <p style="margin: 0 0 12px;">This code will expire in ${expiresInMinutes} minutes.</p>
      <p style="margin: 0; color: #64748b; font-size: 13px;">If you did not create this account, please ignore this email.</p>
    </div>
  `;

  return { subject, text, html };
}

function maskEmail(email) {
  const value = String(email || '');
  const [local, domain] = value.split('@');
  if (!domain) return value;
  return `${local.slice(0, 2)}***@${domain}`;
}

class EmailService {
  constructor(config = {}) {
    this.provider = String(process.env.EMAIL_PROVIDER || config.provider || 'gmail').toLowerCase();
    this.smtpHost = process.env.SMTP_HOST || config.smtpHost || 'smtp.gmail.com';
    this.smtpPort = Number(process.env.SMTP_PORT || config.smtpPort || 587);
    this.smtpSecure = String(process.env.SMTP_SECURE || config.smtpSecure || '').toLowerCase() === 'true' || this.smtpPort === 465;
    this.smtpUser = process.env.SMTP_USER || config.smtpUser || '';
    this.smtpPass = process.env.SMTP_PASS || config.smtpPass || '';
    this.mailFrom = process.env.MAIL_FROM || config.mailFrom || this.smtpUser || 'ClassOrbit <no-reply@classorbit.local>';
    this.resendApiKey = process.env.RESEND_API_KEY || config.resendApiKey || '';
    this.resendFrom = process.env.RESEND_FROM || config.resendFrom || this.mailFrom;
    const fallbackSetting = process.env.EMAIL_ALLOW_FALLBACK ?? config.allowFallback;
    this.allowFallback = fallbackSetting === undefined
      ? process.env.NODE_ENV !== 'production'
      : String(fallbackSetting).toLowerCase() === 'true';
    this.transporter = null;
  }

  createTransporter() {
    if (this.transporter) return this.transporter;

    if (this.provider === 'resend') {
      this.transporter = { provider: 'resend' };
      return this.transporter;
    }

    if (!this.smtpUser || !this.smtpPass || !this.smtpHost) {
      if (!this.allowFallback) {
        throw new Error('SMTP configuration is incomplete. Set SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, and MAIL_FROM in .env.');
      }

      console.warn('[EmailService] Gmail SMTP is not configured. Falling back to console delivery for localhost. Set SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, and MAIL_FROM in .env for real email delivery.');
      this.transporter = { provider: 'console' };
      return this.transporter;
    }

    this.transporter = nodemailer.createTransport({
      host: this.smtpHost,
      port: this.smtpPort,
      secure: this.smtpSecure,
      auth: {
        user: this.smtpUser,
        pass: this.smtpPass
      },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000
    });
    return this.transporter;
  }

  async verifyConnection() {
    const transport = this.createTransporter();

    if (transport.provider === 'console') {
      return { ok: true, mode: 'console-fallback (set SMTP_* in .env for Gmail delivery)' };
    }

    if (transport.provider === 'resend') {
      if (!this.resendApiKey) {
        throw new Error('RESEND_API_KEY is missing. Add it to .env to use the Resend provider.');
      }
      return { ok: true, mode: 'resend' };
    }

    await new Promise((resolve, reject) => {
      transport.verify((err) => (err ? reject(err) : resolve()));
    });

    return { ok: true, mode: `gmail-smtp (${this.smtpHost}:${this.smtpPort})` };
  }

  async sendVerificationEmail({ to, name, code, expiresInMinutes = 10 }) {
    const message = buildVerificationEmail({ name, code, expiresInMinutes });
    const transport = this.createTransporter();

    try {
      if (transport.provider === 'console') {
        const preview = {
          to: maskEmail(to),
          from: this.mailFrom,
          subject: message.subject,
          code,
          expiresInMinutes,
          provider: 'console-fallback'
        };
        console.log('[EmailService] Verification email preview:', JSON.stringify(preview, null, 2));
        return { messageId: `console-${Date.now()}` };
      }

      if (transport.provider === 'resend') {
        if (!this.resendApiKey) {
          throw new Error('RESEND_API_KEY is missing. Add it to .env to use the Resend provider.');
        }

        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.resendApiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            from: this.resendFrom,
            to: [to],
            subject: message.subject,
            text: message.text,
            html: message.html
          })
        });

        if (!response.ok) {
          const responseText = await response.text();
          throw new Error(`Resend API error (${response.status}): ${responseText}`);
        }

        return { provider: 'resend' };
      }

      const result = await transport.sendMail({
        from: this.mailFrom,
        to,
        subject: message.subject,
        text: message.text,
        html: message.html
      });

      console.log(`[EmailService] Verification email sent to ${maskEmail(to)} (${result.messageId || 'ok'})`);
      return result;
    } catch (error) {
      console.error('[EmailService] Failed to send verification email:', error);
      throw new Error(`Email sending failed: ${error.message}`);
    }
  }
}

const emailService = new EmailService();

module.exports = {
  EmailService,
  emailService,
  sendVerificationEmail: (...args) => emailService.sendVerificationEmail(...args),
  buildVerificationEmail
};
