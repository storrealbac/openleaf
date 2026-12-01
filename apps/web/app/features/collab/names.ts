export const MAX_NAME_LENGTH = 40;

// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]/g;

export function displayName(name: string | null | undefined, fallback: string): string {
  const clean = Array.from((name ?? '').replace(HIDDEN, '').trim()).slice(0, MAX_NAME_LENGTH).join('').trim();
  return clean === '' ? fallback : clean;
}

export function initials(name: string): string {
  const words = name.split(/[\s._@-]+/).filter((w) => w !== '');
  const letters = words.slice(0, 2).map((w) => Array.from(w)[0] ?? '');
  const out = letters.join('').toLocaleUpperCase();
  return out === '' ? '?' : out;
}

const HEX = /^#[0-9a-f]{6}$/i;

export function safeColor(color: string): string {
  return HEX.test(color) ? color : '#868e96';
}
