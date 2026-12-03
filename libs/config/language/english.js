const SPANISH_WORDS = new Set([
  'el', 'los', 'las', 'que', 'para', 'con', 'una', 'del', 'por', 'como', 'pero', 'cuando', 'donde',
  'porque', 'está', 'están', 'también', 'más', 'hay', 'ahora', 'cada', 'sobre', 'esto', 'esta', 'este',
  'sus', 'ya', 'muy', 'puede', 'hace', 'sin', 'entre', 'desde', 'hasta', 'según', 'aquí', 'así',
]);

const ACCENTED = /[áéíóúñÁÉÍÓÚÑ]/;
const TRAILER = /^[A-Za-z]+(-[A-Za-z]+)+: .*$/;

function prose(text) {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/^[ \t]*```[^\n]*\n[\s\S]*?^[ \t]*```[ \t]*$/gm, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/\bhttps?:\/\/\S+/g, ' ')
    .split('\n')
    .filter((line) => !TRAILER.test(line.trim()))
    .join('\n');
}

export function spanishMarkers(text) {
  const clean = prose(text ?? '');
  const markers = new Set();
  for (const mark of clean.match(/[¿¡]/g) ?? []) markers.add(mark);
  const words = clean.toLowerCase().match(/[\p{L}]+/gu) ?? [];
  const found = new Set(words.filter((w) => SPANISH_WORDS.has(w)));
  const accented = words.some((w) => ACCENTED.test(w) && !SPANISH_WORDS.has(w));
  if (found.size + (accented ? 1 : 0) >= 3) for (const w of found) markers.add(w);
  return [...markers];
}
