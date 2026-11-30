// useT(namespace): keys of that namespace bare, keys of any other namespace as
// `ns:key`, both typed. The type half of this test is `tsc` (bun run typecheck):
// a wrong key in either form is a compile error, marked below with @ts-expect-error.
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it } from 'vitest';
import { initI18n } from '../src/bundled';
import { useT } from '../src/index';

function Probe() {
  const t = useT('editor');
  const common = useT();
  return (
    <p>
      {t('recompile')}|{t('compile:status.upToDate')}|{t('common:actions.cancel')}|{common('projects:title')}|
      {t('compile:status.latexError', { count: 2 })}
    </p>
  );
}

// Never called: only type-checked.
export function useWrongKeys() {
  const t = useT('editor');
  return [
    // @ts-expect-error not a key of editor
    t('noSuchKey'),
    // @ts-expect-error not a key of compile
    t('compile:noSuchKey'),
    // @ts-expect-error not a namespace
    t('nowhere:recompile'),
  ];
}

describe('useT', () => {
  it('translates keys of its namespace and ns:key of the others', () => {
    const i18n = initI18n('es', { document: null });
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <Probe />
      </I18nextProvider>,
    );
    expect(html).toBe(
      `<p>Volver a compilar|${i18n.t('compile:status.upToDate')}|Cancelar|${i18n.t('projects:title')}|${i18n.t('compile:status.latexError', { count: 2 })}</p>`,
    );
    expect(html).not.toContain('compile:');
  });
});
