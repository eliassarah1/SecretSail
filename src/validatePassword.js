/*
 * Password strength — the browser copy.
 *
 * This mirrors checkPasswordStrength() in server/server.js. It exists so a
 * person typing a weak password is told immediately, without a round-trip, in
 * the same words the server would use.
 *
 * The server copy remains the authority. Everything here is convenience: a
 * script that posts to /api/auth/register directly skips this file entirely and
 * still gets rejected. Keep the two in step — the rules below are duplicated
 * on purpose (the server is CommonJS with no build step, this is an ES module
 * bundled by CRA, so sharing one file would mean changing how the server loads
 * its code, which is not worth it for ~40 lines).
 */

export const PASSWORD_MIN = 8;
export const PASSWORD_PASSPHRASE_MIN = 16;

export const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password12', 'password123', 'password1234',
  'passw0rd', 'p@ssw0rd', 'p@ssword', 'password!', 'password1!',
  '12345678', '123456789', '1234567890', '87654321', '11111111', '00000000',
  'qwertyui', 'qwerty12', 'qwerty123', 'qwerty1234', 'qwertyuiop',
  '1q2w3e4r', '1qaz2wsx', 'zaq12wsx', 'qazwsxedc', 'asdfghjk', 'asdf1234',
  'letmein1', 'letmein123', 'welcome1', 'welcome123', 'monkey123', 'dragon123',
  'iloveyou', 'iloveyou1', 'sunshine', 'princess', 'football', 'baseball',
  'trustno1', 'superman', 'batman123', 'starwars', 'whatever', 'nothing1',
  'secretsail', 'secretsail1', 'secret123', 'mypassword', 'newpassword',
  'changeme', 'changeme1', 'admin123', 'administrator', 'root1234',
]);

/**
 * @returns {string|null} a sentence describing the first failed rule, or null
 *          when the password is acceptable.
 */
export function checkPasswordStrength(password, identity) {
  const pw = password == null ? '' : String(password);

  if (pw.length < PASSWORD_MIN) {
    return 'Password must be at least ' + PASSWORD_MIN + ' characters';
  }
  if (pw.length > 200) return 'Password is too long (200 characters maximum)';
  if (!pw.trim()) return 'Password cannot be only spaces';

  const lower = pw.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) {
    return 'That password is one of the most commonly used — pick something else';
  }

  // Below passphrase length the password must mix at least two character
  // classes. Counting classes rather than demanding a specific one lets
  // "correct horse battery" through while still rejecting "abcdefgh".
  if (pw.length < PASSWORD_PASSPHRASE_MIN) {
    const classes =
      (/[a-z]/.test(pw) ? 1 : 0) +
      (/[A-Z]/.test(pw) ? 1 : 0) +
      (/[0-9]/.test(pw) ? 1 : 0) +
      (/[^A-Za-z0-9]/.test(pw) ? 1 : 0);
    if (classes < 2) {
      return 'Password must mix letters with numbers or symbols (or be at least 16 characters)';
    }
  }

  if (/^(.)\1+$/.test(pw)) return 'Password cannot be the same character repeated';

  if (identity) {
    const uname = String(identity.userName || '').toLowerCase().trim();
    const mail = String(identity.email || '').toLowerCase().trim();
    const local = mail.includes('@') ? mail.split('@')[0] : mail;

    // Mirrors the server rule: the password may not equal or START WITH the
    // username / email local part, with separators ignored. Digits are not
    // stripped from the password, or "elias123" would slip past the check for
    // the username "elias" — the most common way people pad a weak password.
    const squash = (s) => s.replace(/[^a-z0-9]/g, '');
    const pwSquashed = squash(lower);
    const unameSquashed = squash(uname);
    const localSquashed = squash(local);

    if (unameSquashed.length >= 3 &&
        (pwSquashed === unameSquashed || pwSquashed.startsWith(unameSquashed))) {
      return 'Password cannot be your username';
    }
    if (localSquashed.length >= 3 &&
        (pwSquashed === localSquashed || pwSquashed.startsWith(localSquashed))) {
      return 'Password cannot be your email address';
    }
  }

  return null;
}

/**
 * A coarse 0-4 score for a live strength meter. Presented as a bar, never as
 * "you are safe" — the only honest signal is that the password met the rules.
 */
export function passwordScore(password) {
  const pw = password == null ? '' : String(password);
  if (!pw) return 0;
  const classes =
    (/[a-z]/.test(pw) ? 1 : 0) +
    (/[A-Z]/.test(pw) ? 1 : 0) +
    (/[0-9]/.test(pw) ? 1 : 0) +
    (/[^A-Za-z0-9]/.test(pw) ? 1 : 0);
  if (checkPasswordStrength(pw) !== null) return Math.min(2, pw.length >= 5 ? 1 : 0);
  if (pw.length >= PASSWORD_PASSPHRASE_MIN) return 4;
  if (classes >= 3 && pw.length >= 12) return 4;
  if (classes >= 3) return 3;
  return 2;
}
