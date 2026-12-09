/**
 * The avatar set.
 *
 * Every avatar is drawn from the project's own idea — a secret sealed in a
 * bottle, given to the sea — rather than generic faces or initials. Nobody on
 * SecretSail has a face: you are a sender, a bottle, a tide, a shore. These
 * are the marks a person can wear instead of a photograph.
 *
 * Each entry is:
 *   id    stable key stored on the user record (never the emoji, so the set can
 *         be redrawn later without breaking existing accounts)
 *   glyph what is rendered
 *   name  shown under the swatch
 *   hint  the small line under the name — the idea behind the mark
 */
export const AVATARS = [
  { id: 'bottle', glyph: '🍾', name: 'The Bottle', hint: 'a secret sealed' },
  { id: 'lantern', glyph: '🏮', name: 'The Lantern', hint: 'light kept for someone' },
  { id: 'wave', glyph: '🌊', name: 'The Wave', hint: 'carried, not aimed' },
  { id: 'anchor', glyph: '⚓', name: 'The Anchor', hint: 'something held down' },
  { id: 'compass', glyph: '🧭', name: 'The Compass', hint: 'a direction, no address' },
  { id: 'gull', glyph: '🕊️', name: 'The Gull', hint: 'passing overhead' },
  { id: 'moon', glyph: '🌙', name: 'The Moon', hint: 'the tide answers it' },
  { id: 'shell', glyph: '🐚', name: 'The Shell', hint: 'listen, and it speaks' },
  { id: 'lighthouse', glyph: '🗼', name: 'The Lighthouse', hint: 'watch without reaching' },
  { id: 'knot', glyph: '🪢', name: 'The Knot', hint: 'tied and let go' },
  { id: 'key', glyph: '🗝️', name: 'The Key', hint: 'only the holder opens it' },
  { id: 'tide', glyph: '⛵', name: 'The Sail', hint: 'no course set' },
];

const BY_ID = AVATARS.reduce((acc, a) => { acc[a.id] = a; return acc; }, {});

/** Look up an avatar by stored id. Returns null for anything unknown so the
 *  caller can fall back to a generated mark instead of rendering "undefined". */
export function avatarById(id) {
  return BY_ID[id] || null;
}

/** The glyph for a user, with a deterministic fallback.
 *  Accounts created before avatars existed (or Google accounts with a photo)
 *  have no avatar id. Rather than show a blank circle, we derive a stable mark
 *  from the username so the same person always gets the same glyph. */
export function avatarGlyphFor(user) {
  const known = avatarById(user && user.avatar);
  if (known) return known.glyph;
  if (user && user.photo) return null; // caller should show the uploaded photo
  const name = String((user && user.userName) || '');
  let sum = 0;
  for (let i = 0; i < name.length; i += 1) sum = (sum + name.charCodeAt(i)) % 997;
  return AVATARS[sum % AVATARS.length].glyph;
}

export default AVATARS;
