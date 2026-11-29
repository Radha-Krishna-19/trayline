// ─────────────────────────────────────────────────────────────────────────────
// Sending email, behind one small interface:  mailer.send({ to, subject, text })
//
//   development → printed to the terminal (no email account needed)
//   test        → kept in memory (`mailer.outbox`) so tests can read the links
//   production  → sent through Resend's HTTP API (just fetch, no extra library)
//
// Emails are plain text on purpose: nothing a user typed (like their name) can
// become HTML in someone's inbox.
// ─────────────────────────────────────────────────────────────────────────────

/** For tests: remembers every email instead of sending it. */
export function createMemoryMailer() {
  const outbox = [];
  return {
    outbox,
    async send(message) {
      outbox.push(message);
    },
  };
}

/** For local development: shows the email (including its link) in the terminal. */
export function createConsoleMailer(logger) {
  return {
    async send({ to, subject, text }) {
      logger.info({ to, subject }, `[EMAIL] (dev, not really sent)\n${text}`);
    },
  };
}

/** For production: Resend (https://resend.com). The key lives only in the env. */
export function createResendMailer({ apiKey, from, logger }) {
  return {
    async send({ to, subject, text }) {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to, subject, text }),
        signal: AbortSignal.timeout(10_000), // never hang a request on a slow email provider
      });
      if (!res.ok) {
        // Log the status only: never the body (it contains the one-time link).
        logger.error({ status: res.status, subject }, 'Email send failed');
        throw new Error(`Email provider returned ${res.status}`);
      }
    },
  };
}

/** Pick the right mailer for the environment. */
export function createMailer(env, logger) {
  if (env.NODE_ENV === 'production') {
    return createResendMailer({ apiKey: env.RESEND_API_KEY, from: env.MAIL_FROM, logger });
  }
  if (env.NODE_ENV === 'test') return createMemoryMailer();
  return createConsoleMailer(logger);
}
