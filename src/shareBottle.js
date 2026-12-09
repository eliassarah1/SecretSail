/**
 * Sharing a bottle.
 *
 * The ONE rule: a shared bottle is a voyage, never a secret. The link carries
 * only the bottle id, and the page behind it reads the public endpoint, whose
 * payload is a whitelist (server/public.js) with no text, no type, no author
 * and no destination. Nothing here may ever put the message in the URL.
 */

export const bottleUrl = (id) => `${window.location.origin}/b/${id}`;

/**
 * Native share sheet where it exists (Android/iOS), clipboard everywhere else.
 * Returns 'shared' | 'copied' | 'cancelled' | 'failed' so the caller can say
 * something true instead of pretending.
 */
export async function shareBottle(id, { title, text } = {}) {
  const url = bottleUrl(id);
  const payload = {
    title: title || 'A bottle I threw into the sea',
    text: text || 'No name, no message — just where it has drifted.',
    url,
  };

  if (typeof navigator !== 'undefined' && navigator.share) {
    try {
      await navigator.share(payload);
      return 'shared';
    } catch (err) {
      // The user closing the sheet is not a failure and must not fall through
      // to a clipboard write they never asked for.
      if (err && (err.name === 'AbortError' || err.name === 'NotAllowedError')) return 'cancelled';
    }
  }

  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(url);
      return 'copied';
    }
  } catch {
    /* fall through to the manual copy */
  }

  try {
    window.prompt('Copy this link', url);
    return 'copied';
  } catch {
    return 'failed';
  }
}
