import { describe, expect, it } from 'vitest';
import { spanishMarkers } from '../language/english.js';

describe('the English check of commits and pull requests', () => {
  it('flags a Spanish title, body or commit message', () => {
    expect(spanishMarkers('refactor(application): cada flujo de la sesión vive en su slice y solo los compone')).not.toEqual([]);
    expect(spanishMarkers('Refactor estructural, sin cambios de comportamiento. Ahora cada parte está en su slice.')).not.toEqual([]);
    expect(spanishMarkers('¿Funciona?')).toEqual(['¿']);
    expect(spanishMarkers('fix: cada flujo de la sesión vive en su slice y solo los compone')).not.toEqual([]);
  });

  it('passes English text that names Spanish words, people and catalogs', () => {
    expect(spanishMarkers('fix(i18n): the es and de catalogs gain the credit for Sebastián')).toEqual([]);
    expect(spanishMarkers('Adds the `para`, `con` and `que` keys.\n\n```\nuna cada ahora\n```\nSee https://example.com/que/para/con')).toEqual([]);
    expect(spanishMarkers('feat(sync): a save that fails offline is tried again\n\nCo-authored-by: José Núñez <jose@example.com>')).toEqual([]);
    expect(spanishMarkers('fix(editor): \\sin and \\cos render in visual mode')).toEqual([]);
    expect(spanishMarkers('Notes:\r\n  ```\r\n  strip ``` blocks\r\n  flag ¿ or ¡\r\n  ```\r\nDone.')).toEqual([]);
  });
});
