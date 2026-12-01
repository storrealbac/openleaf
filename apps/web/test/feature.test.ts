// "Try again" for a part of the app whose code did not arrive (app/lazy/feature.tsx). After a deploy the old version's
// part is gone for good, so a retry can never work; the page of the new version has it (formal review, shell-bootstrap
// cx7). What the parts are and when they load is tested end to end.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { feature, useFeature, type Feature } from '../app/lazy/feature';

const reload = vi.fn();
const ask = vi.fn<() => Promise<Response>>();

beforeEach(() => {
  reload.mockReset();
  ask.mockReset();
  ask.mockImplementation(async () => new Response(null));
  vi.stubGlobal('window', { location: { reload } });
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('fetch', ask);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** What the "Try again" of a place that shows this part does. */
function tryAgain(part: Feature<string>): void {
  let retry = (): void => {};
  function Place() {
    retry = useFeature(part, true).retry;
    return null;
  }
  renderToStaticMarkup(createElement(Place));
  retry();
}

/** Lets every promise that can settle now settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** A part whose download fails `times`, and has failed once. */
async function failedPart(times: number): Promise<{ part: Feature<string>; asked: () => number }> {
  let asked = 0;
  const part = feature('review', async () => {
    asked++;
    if (asked <= times) throw new TypeError('Failed to fetch dynamically imported module');
    return 'the part';
  });
  await part.load().catch(() => {});
  expect(part.getSnapshot().status).toBe('failed');
  return { part, asked: () => asked };
}

describe('"Try again" for a part that did not arrive (shell, cx7)', () => {
  it('shows the part when it arrives now', async () => {
    const { part } = await failedPart(1);
    tryAgain(part);
    await settle();
    expect(part.getSnapshot()).toEqual({ status: 'ready', module: 'the part' });
    expect(reload).not.toHaveBeenCalled();
  });

  it('reloads the page when it fails again and the site answers', async () => {
    const { part, asked } = await failedPart(Infinity);
    tryAgain(part);
    await settle();
    expect(asked()).toBe(2);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('while offline, keeps the page as it is', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const { part } = await failedPart(Infinity);
    tryAgain(part);
    await settle();
    expect(part.getSnapshot().status).toBe('failed');
    expect(reload).not.toHaveBeenCalled();
  });

  it('keeps it too when the browser believes it is online and the site does not answer', async () => {
    ask.mockRejectedValue(new TypeError('Failed to fetch'));
    const { part } = await failedPart(Infinity);
    tryAgain(part);
    await settle();
    expect(part.getSnapshot().status).toBe('failed');
    expect(reload).not.toHaveBeenCalled();
  });

  it('only "Try again" reloads: a part fetched ahead, or wanted for the first time, does not', async () => {
    const { part } = await failedPart(Infinity);
    part.preload();
    await settle();
    await part.load().catch(() => {});
    await settle();
    expect(reload).not.toHaveBeenCalled();
  });
});
