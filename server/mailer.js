/*
 * Outgoing email.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The profile has carried a "receive email" switch since the beginning, and it
 * saved a boolean — but nothing on the server had ever sent an email. There was
 * no mail library in package.json and no send call anywhere. The switch was
 * decoration: flipping it changed a flag and produced nothing.
 *
 * This module makes it real, using a free transactional provider over plain
 * HTTPS (no SMTP ports to unblock, no dependency to install beyond node's own
 * fetch).
 *
 * PROVIDERS SUPPORTED
 * -------------------
 *   BREVO      https://brevo.com      — 300 emails/day free, permanent.
 *   RESEND     https://resend.com     — 100/day free (3,000/month).
 *   MAILERSEND https://mailersend.com — 3,000/month free.
 *
 * Pick one, put two values in .env, and it works:
 *
 *   MAIL_PROVIDER=brevo
 *   MAIL_API_KEY=xkeysib-...
 *   MAIL_FROM=SecretSail <noreply@yourdomain.com>
 *
 * With no configuration the server stays exactly as it was (no email sent) and
 * says so at boot — a missing key can never break signup or sending.
 *
 * PRIVACY
 * -------
 * A bottle's text is NEVER put in an email. The whole point of the site is that
 * the receiver sees the words and nothing about the sender; an email copy
 * would leak the message into a mailbox, an inbox backup, and a third-party
 * mail provider. Notifications say only that something arrived and where to
 * read it.
 */

const cfg = {
  provider: (process.env.MAIL_PROVIDER || '').trim().toLowerCase(),
  apiKey: (process.env.MAIL_API_KEY || '').trim(),
  from: (process.env.MAIL_FROM || '').trim(),
  replyTo: (process.env.MAIL_REPLY_TO || '').trim(),
};

const ENABLED = Boolean(cfg.provider && cfg.apiKey && cfg.from);

// A single outbound request must never hang a request handler.
const TIMEOUT_MS = 10000;

/* One place that knows how to talk to whichever provider is configured.
 * Returns { ok, status, detail }. Never throws — a mail failure must never
 * take down the action that triggered it. */
async function deliver({ to, subject, text, html }) {
  if (!ENABLED) return { ok: false, status: 0, detail: 'email is not configured' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    let url;
    let body;
    const headers = { 'Content-Type': 'application/json' };

    if (cfg.provider === 'brevo') {
      url = 'https://api.brevo.com/v3/smtp/email';
      headers['api-key'] = cfg.apiKey;
      body = {
        sender: parseFrom(cfg.from),
        to: [{ email: to }],
        subject,
        htmlContent: html,
        textContent: text,
      };
    } else if (cfg.provider === 'resend') {
      url = 'https://api.resend.com/emails';
      headers.Authorization = `Bearer ${cfg.apiKey}`;
      body = { from: cfg.from, to: [to], subject, html, text };
    } else if (cfg.provider === 'mailersend') {
      url = 'https://api.mailersend.com/v1/email';
      headers.Authorization = `Bearer ${cfg.apiKey}`;
      body = { from: parseFrom(cfg.from), to: [{ email: to }], subject, html, text };
    } else {
      return { ok: false, status: 0, detail: `unknown provider "${cfg.provider}"` };
    }

    if (cfg.replyTo) body.replyTo = parseFrom(cfg.replyTo);

    const r = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!r.ok) {
      const detail = (await r.text().catch(() => '')).slice(0, 300);
      return { ok: false, status: r.status, detail };
    }
    return { ok: true, status: r.status, detail: '' };
  } catch (e) {
    const detail = e.name === 'AbortError' ? 'timed out after 10s' : e.message;
    return { ok: false, status: 0, detail };
  } finally {
    clearTimeout(timer);
  }
}

/* "SecretSail <a@b.com>" -> { name, email } (Brevo/MailerSend shape) */
function parseFrom(value) {
  const m = /^(.*?)<([^>]+)>$/.exec(value || '');
  if (m) {
    const name = m[1].trim().replace(/^["']|["']$/g, '');
    return name ? { name, email: m[2].trim() } : { email: m[2].trim() };
  }
  return { email: String(value || '').trim() };
}

/* A minimal, deliberately plain HTML shell. Mail clients are not browsers;
 * inline styles and a single column are the only things that survive. */
function shell(heading, body) {
  return `<!doctype html><html><body style="margin:0;padding:0;background:#eef3f6;">
  <div style="max-width:520px;margin:0 auto;padding:32px 20px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#243441;">
    <div style="background:#ffffff;border-radius:14px;padding:28px 26px;border:1px solid #dde7ee;">
      <div style="font-size:13px;letter-spacing:2px;text-transform:uppercase;color:#8aa3b4;margin-bottom:14px;">SecretSail</div>
      <h1 style="margin:0 0 14px;font-size:20px;line-height:1.3;color:#1b3a4b;">${heading}</h1>
      ${body}
      <hr style="border:none;border-top:1px solid #e8eff4;margin:24px 0 16px;" />
      <p style="margin:0;font-size:12px;line-height:1.6;color:#8aa3b4;">
        You are getting this because you turned on email notifications for your SecretSail account.
        Turn them off any time on your profile page.
      </p>
    </div>
  </div></body></html>`;
}

/* ------------------------------------------------------------------ message */

/* Someone received a bottle. The TEXT IS NOT INCLUDED — see the privacy note
 * at the top of this file. */
async function sendBottleArrived({ to, userName, kind, fromCountry }) {
  if (!ENABLED || !to) return { ok: false, detail: 'not configured or no address' };

  const where = fromCountry ? ` from ${fromCountry}` : '';
  const subject = 'A bottle washed up on your shore';
  const text =
    `Hello ${userName || ''},\n\n` +
    `A ${kind || 'message'}${where} arrived for you. Open SecretSail to read it.\n\n` +
    `For your privacy the message is never copied into email — it stays sealed on the site.\n`;
  const html = shell(
    'A bottle washed up on your shore',
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;">
       A <strong>${escapeHtml(kind || 'message')}</strong>${escapeHtml(where)} arrived for you.
     </p>
     <p style="margin:0;font-size:15px;line-height:1.6;">
       Open SecretSail to read it.
     </p>`,
  );
  return deliver({ to, subject, text, html });
}

/* The "is this switch actually working" email. Sent when a person turns the
 * switch on, so they get proof rather than a silent boolean. */
async function sendConfirmation({ to, userName }) {
  if (!ENABLED || !to) return { ok: false, detail: 'not configured or no address' };

  const subject = 'Email notifications are on';
  const text =
    `Hello ${userName || ''},\n\n` +
    `This is a confirmation that email notifications are now ON for your SecretSail account.\n` +
    `You will get a short note when a bottle arrives. The message itself is never emailed.\n\n` +
    `You can turn this off any time on your profile page.\n`;
  const html = shell(
    'Email notifications are on',
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;">
       This confirms that notifications are now <strong>on</strong> for your account.
     </p>
     <p style="margin:0;font-size:15px;line-height:1.6;">
       You will get a short note when a bottle arrives. The message itself is never emailed.
     </p>`,
  );
  return deliver({ to, subject, text, html });
}

/* A password reset code. The caller builds subject/text/html so the copy can
 * live next to the reset logic; this stays a thin, honest pass-through to the
 * same transport everything else uses. */
async function sendResetCode({ to, subject, text, html }) {
  if (!ENABLED || !to) return { ok: false, detail: 'not configured or no address' };
  return deliver({ to, subject, text, html });
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

const mail = {
  ENABLED,
  provider: cfg.provider || null,
  /* One line for the boot log, so "is it on?" is never a guess. */
  statusLine() {
    if (!ENABLED) {
      const missing = [];
      if (!cfg.provider) missing.push('MAIL_PROVIDER');
      if (!cfg.apiKey) missing.push('MAIL_API_KEY');
      if (!cfg.from) missing.push('MAIL_FROM');
      return `email notifications OFF (missing ${missing.join(', ')}) — the profile switch will stay inert`;
    }
    return `email notifications ON via ${cfg.provider} as ${cfg.from}`;
  },
};

module.exports = { mail, sendBottleArrived, sendConfirmation, sendResetCode };
