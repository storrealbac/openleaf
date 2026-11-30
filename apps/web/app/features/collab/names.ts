// Names that come from other people's browsers (presence) or from Google Drive.
// They are only ever rendered as React text, never as markup; these helpers also
// drop invisible and direction-changing characters and cut very long names, so a
// name cannot disguise itself or push the layout apart.

export const MAX_NAME_LENGTH = 40;

// Control characters, the Arabic letter mark, and the bidirectional marks, embeddings and isolates.
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]/g;

/** The name as shown: hidden characters removed, at most MAX_NAME_LENGTH characters, `fallback` when nothing is left. */
export function displayName(name: string | null | undefined, fallback: string): string {
  const clean = Array.from((name ?? '').replace(HIDDEN, '').trim()).slice(0, MAX_NAME_LENGTH).join('').trim();
  return clean === '' ? fallback : clean;
}

/** One or two letters for an avatar: the first letters of the first two words. */
export function initials(name: string): string {
  const words = name.split(/[\s._@-]+/).filter((w) => w !== '');
  const letters = words.slice(0, 2).map((w) => Array.from(w)[0] ?? '');
  const out = letters.join('').toLocaleUpperCase();
  return out === '' ? '?' : out;
}

const HEX = /^#[0-9a-f]{6}$/i;

/** A presence color as CSS: plain #rrggbb only, else a neutral grey. */
export function safeColor(color: string): string {
  return HEX.test(color) ? color : '#868e96';
}
