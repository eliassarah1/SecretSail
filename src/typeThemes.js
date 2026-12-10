/**
 * Message types and the paper they are written on.
 *
 * One token map, one source of truth. Each type is a *feeling*, and the feeling
 * is carried by four things only: the paper, the hand (font), the ink and the
 * seal (accent). Nothing here touches layout, so adding a seventh type later is
 * one row of data — not a redesign of every screen.
 *
 * Consumers:
 *   - the compose box  (sendMessage.js)   — you write on the paper
 *   - the reader       (selectMessage.js) — the bottle ARRIVES as its type,
 *     which is the whole point: a confession should look handwritten when the
 *     stranger opens it, not only while you type it.
 *
 * Everything is a CSS custom property, so the stylesheets stay generic and
 * every colour/font lives in this one file.
 *
 *   paper   the sheet colour (tinted over the shared parchment texture)
 *   tint    how strongly `paper` covers that texture (0 = photo only)
 *   ink     the writing colour
 *   accent  the wax seal / rule colour
 *   font    the hand it is written in
 *   lines   ruling drawn ON the textarea, under the words
 *   pad     top padding: ruled types need it small so the first line of text
 *           lands on the first rule rather than between two of them
 *   glow    soft light/shadow on the sheet
 */

export const TYPES = [
  {
    key: 'secret',
    label: 'Secret',
    blurb: 'a whisper only the sea keeps',
    paper: '#efe1c4',
    tint: 'rgba(239, 225, 196, 0.30)',
    ink: '#2b3a67',
    accent: '#8d2f3c',
    font: "'EB Garamond', Georgia, 'Times New Roman', serif",
    size: '18px',
    pad: '13px',
    lineHeight: '1.5',
    lines: 'none',
    glow:
      'radial-gradient(120% 100% at 50% 0%, rgba(255,255,255,0.45) 0%, rgba(255,255,255,0) 45%),' +
      'radial-gradient(100% 100% at 50% 100%, rgba(120,90,40,0.14) 0%, rgba(120,90,40,0) 55%)',
  },
  {
    key: 'confession',
    label: 'Confession',
    blurb: 'something heavy, put down',
    paper: '#f8f5ee',
    tint: 'rgba(248, 245, 238, 0.88)',
    ink: '#3f4750',
    accent: '#7d8a99',
    font: "'Caveat', 'Segoe Script', 'Bradley Hand', cursive",
    size: '23px',
    pad: '9px',
    // Ruled paper: one line every 31px, and the textarea line-height matches so
    // the writing sits ON the rules instead of drifting between them.
    lineHeight: '31px',
    lines:
      'repeating-linear-gradient(to bottom, rgba(150,160,175,0.35) 0 1px, rgba(0,0,0,0) 1px 31px)',
    glow: 'linear-gradient(180deg, rgba(255,255,255,0.55) 0%, rgba(255,255,255,0) 35%)',
  },
  {
    key: 'apology',
    label: 'Apology',
    blurb: 'the thing you never said',
    paper: '#e9eef2',
    tint: 'rgba(233, 238, 242, 0.90)',
    ink: '#33475b',
    accent: '#5d7a90',
    font: "'EB Garamond', Georgia, 'Times New Roman', serif",
    size: '18px',
    pad: '13px',
    lineHeight: '1.5',
    lines: 'none',
    glow:
      'radial-gradient(70% 55% at 78% 22%, rgba(90,120,145,0.18) 0%, rgba(90,120,145,0) 60%)',
  },
  {
    key: 'motivation',
    label: 'Motivation',
    blurb: 'a push for a stranger',
    paper: '#fff7e3',
    tint: 'rgba(255, 247, 227, 0.90)',
    ink: '#191919',
    accent: '#c8952b',
    font: "'Poppins', 'Helvetica Neue', Arial, sans-serif",
    size: '17px',
    pad: '13px',
    lineHeight: '1.55',
    lines: 'none',
    glow: 'linear-gradient(180deg, rgba(255,255,255,0.85) 0%, rgba(255,255,255,0) 45%)',
  },
  {
    key: 'diary',
    label: 'Diary',
    blurb: 'a dated entry, no reader',
    paper: '#f3f6f2',
    tint: 'rgba(243, 246, 242, 0.92)',
    ink: '#566058',
    accent: '#7e8b7f',
    font: "'IBM Plex Mono', ui-monospace, 'Courier New', monospace",
    size: '15.5px',
    pad: '8px',
    // Squared paper, 24px grid.
    lineHeight: '24px',
    lines:
      'repeating-linear-gradient(to bottom, rgba(120,140,125,0.22) 0 1px, rgba(0,0,0,0) 1px 24px),' +
      'repeating-linear-gradient(to right, rgba(120,140,125,0.22) 0 1px, rgba(0,0,0,0) 1px 24px)',
    glow: 'none',
  },
  {
    key: 'gratitude',
    label: 'Gratitude',
    blurb: 'thank you to someone who will never hear it',
    paper: '#fdf7ea',
    tint: 'rgba(253, 247, 234, 0.88)',
    ink: '#3d4a40',
    accent: '#8a9a7b',
    font: "'EB Garamond', Georgia, 'Times New Roman', serif",
    size: '17px',
    pad: '13px',
    lineHeight: '1.5',
    lines: 'none',
    glow:
      'radial-gradient(90% 70% at 50% 0%, rgba(255,255,255,0.7) 0%, rgba(255,255,255,0) 55%)',
  },
  {
    key: 'thoughts',
    label: 'Thoughts',
    blurb: 'a thought let loose, with no address',
    paper: '#f2f5f8',
    tint: 'rgba(242, 245, 248, 0.90)',
    ink: '#2f3b4a',
    accent: '#7c8fa6',
    font: "'EB Garamond', Georgia, 'Times New Roman', serif",
    size: '18px',
    pad: '13px',
    lineHeight: '1.5',
    lines: 'none',
    glow:
      'radial-gradient(90% 70% at 50% 100%, rgba(90,120,160,0.14) 0%, rgba(90,120,160,0) 60%)',
  },
];

export const DEFAULT_TYPE = 'secret';

/** Legacy rows stored 'Diary' / 'Secret' with a capital — match anyway. */
const norm = (raw) => String(raw || '').trim().toLowerCase();

const BY_KEY = TYPES.reduce((acc, t) => {
  acc[t.key] = t;
  return acc;
}, {});

/** The theme for a stored/selected type. Unknown types fall back to secret,
 *  so bottles written before this list existed still render on paper. */
export const themeFor = (raw) => BY_KEY[norm(raw)] || BY_KEY[DEFAULT_TYPE];

/** Display name for a type ("secret" -> "Secret"). */
export const typeLabel = (raw) => themeFor(raw).label;

/** Lowercase key, safe to send to the server. */
export const typeKey = (raw) => themeFor(raw).key;

/**
 * The token block for an element's `style` prop. Spread onto any container and
 * every child rule using var(--tt-*) picks up the right paper.
 */
export const themeVars = (raw) => {
  const t = themeFor(raw);
  return {
    '--tt-paper': t.paper,
    '--tt-tint': t.tint,
    '--tt-ink': t.ink,
    '--tt-accent': t.accent,
    '--tt-font': t.font,
    '--tt-size': t.size,
    '--tt-pad': t.pad,
    '--tt-line-height': t.lineHeight,
    '--tt-lines': t.lines,
    '--tt-glow': t.glow,
  };
};
