// The text of every email Trayline sends. Plain text only (see mailer.js).
// Each function returns { subject, text }.

const SIGN_OFF = "\n\n— Trayline\nIf you didn't expect this email, you can ignore it.";

export function verifyEmailMessage({ name, orgName, link }) {
  return {
    subject: 'Verify your email for Trayline',
    text: `Hi ${name},\n\nConfirm this email to start ordering at ${orgName}:\n${link}\n\nThis link works once and expires in 24 hours.${SIGN_OFF}`,
  };
}

export function signupAttemptMessage({ name, orgName, loginLink, resetLink }) {
  return {
    subject: 'Someone tried to sign up with your email',
    text: `Hi ${name},\n\nSomeone (maybe you) tried to create a new Trayline account at ${orgName} with this email, but you already have one.\n\nSign in: ${loginLink}\nForgot your password? ${resetLink}${SIGN_OFF}`,
  };
}

export function resetPasswordMessage({ name, link }) {
  return {
    subject: 'Reset your Trayline password',
    text: `Hi ${name},\n\nUse this link to choose a new password:\n${link}\n\nIt works once and expires in 30 minutes.${SIGN_OFF}`,
  };
}

export function passwordChangedMessage({ name }) {
  return {
    subject: 'Your Trayline password was changed',
    text: `Hi ${name},\n\nYour password was just changed, and you've been signed out on every device.\nIf this wasn't you, reset your password immediately and tell your organisation's admin.${SIGN_OFF}`,
  };
}

export function accountDeletedMessage({ name }) {
  return {
    subject: 'Your Trayline account was deleted',
    text: `Hi ${name},\n\nYour account and personal details have been deleted. Past orders are kept without your name, so the canteen's accounts still add up.${SIGN_OFF}`,
  };
}
