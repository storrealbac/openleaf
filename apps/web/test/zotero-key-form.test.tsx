// "Forget key" beside the key form: offered whenever the device holds a key the page is
// not connected with (a restore that could not check it, a forget the browser refused).
import { FAKE_REFERENCE_KEYS, FakeReferenceDevice, FakeReferenceService, FakeReferenceSource } from '@core/application/fakes';
import { initI18n } from '@lib/i18n/bundled';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it } from 'vitest';
import { forgetKey, keyHeld, type ReferenceError } from '../app/features/references/model';
import { KeyForm } from '../app/features/references/parts';

const noop = () => {};

function form(language: 'en' | 'es', props: { held: boolean; error: ReferenceError | null }): string {
  return renderToStaticMarkup(
    <I18nextProvider i18n={initI18n(language, { document: null })}>
      <KeyForm
        connecting={false}
        error={props.error}
        remember={false}
        onRememberChange={noop}
        onConnect={() => Promise.resolve(true)}
        onInvalid={noop}
        onClearError={noop}
        held={props.held}
        forgetting={false}
        onForget={noop}
      />
    </I18nextProvider>,
  );
}

describe('the key form (zotero-account cx8, cx9)', () => {
  it('offers "Forget key" when the device holds a key, and not otherwise', () => {
    expect(form('en', { held: true, error: null })).toContain('Forget key');
    expect(form('es', { held: true, error: null })).toContain('Olvidar la clave');
    expect(form('en', { held: false, error: null })).not.toContain('Forget key');
  });

  it('says that the browser did not remove the key, with the button to try again', () => {
    const html = form('en', { held: true, error: { kind: 'forgetFailed' } });
    expect(html).toContain('data-kind="forgetFailed"');
    expect(html).toContain('The browser did not remove the key');
    expect(html).toContain('data-slot="zotero-held"');
  });
});

describe('whether the device holds a key', () => {
  async function remembered() {
    const service = new FakeReferenceService();
    const device = new FakeReferenceDevice();
    await new FakeReferenceSource({ service, device }).connect(FAKE_REFERENCE_KEYS.good, { remember: true });
    return { service, device, source: new FakeReferenceSource({ service, device }) };
  }

  it('it does after a restore that could not reach Zotero, until it is forgotten (cx8)', async () => {
    const { service, source } = await remembered();
    service.down(true);
    await expect(source.restore()).rejects.toThrow();
    expect(source.account()).toBeNull();
    expect(await keyHeld(source, false)).toBe(true);
    expect(await forgetKey(source)).toBeNull();
    expect(await keyHeld(source, false)).toBe(false);
  });

  it('it may after a forget the browser refused: said as such, and "Forget key" stays until one succeeds (cx9)', async () => {
    const { device, source } = await remembered();
    await source.restore();
    device.refuses = true;
    expect(await forgetKey(source)).toEqual({ kind: 'forgetFailed' });
    expect(source.account()).toBeNull();
    expect(await keyHeld(source, false)).toBe(true);
    // Also when the device cannot say what it holds.
    source.remembered = () => Promise.reject(new Error('the database cannot be read'));
    expect(await keyHeld(source, true)).toBe(true);
    expect(await keyHeld(source, false)).toBe(false);
    device.refuses = false;
    expect(await forgetKey(source)).toBeNull();
    expect(device.remembered).toBeNull();
  });
});
