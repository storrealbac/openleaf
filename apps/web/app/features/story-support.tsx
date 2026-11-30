// Helpers for the feature-view stories (apps/storybook runs them in four languages,
// light and dark). Not used by the app itself.
import { FakeAuth, MemoryRemoteStore } from '@core/application/fakes';
import { Toaster, TooltipProvider } from '@lib/ui';
import type { Decorator } from '@storybook/react-vite';
import { useLayoutEffect, type ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { Services } from '../composition/services';
import { ServicesContext } from '../composition/services';
import { useThemeStore } from '../state/theme';

/** A fixed "now" so relative times and screenshots do not drift. */
export const STORY_NOW = Date.UTC(2026, 10, 29, 12, 0, 0);

/** The account the Drive stories sign in with: a long address, to show how it is cut. */
export const STORY_ACCOUNT = { email: 'ada.marlow-whitfield@example.test', name: 'Ada Marlow-Whitfield' };

/**
 * A Google account and Drive for a story: FakeAuth (signed in or not) and a
 * MemoryRemoteStore that, like the Drive adapter, needs a token for every call.
 * `clock` sets the modifiedAt of what the remote stores.
 */
export function storyDrive(options: { signedIn?: boolean; clock?: () => number } = {}): { auth: FakeAuth; remote: MemoryRemoteStore } {
  const auth = new FakeAuth({ account: STORY_ACCOUNT, signedIn: options.signedIn ?? true });
  return { auth, remote: new MemoryRemoteStore({ auth, now: options.clock ?? (() => STORY_NOW) }) };
}

function ThemeFromStorybook({ theme, children }: { theme: 'light' | 'dark'; children: ReactNode }) {
  // Set before paint, without touching localStorage.
  useLayoutEffect(() => {
    useThemeStore.setState({ choice: theme });
  }, [theme]);
  return children;
}

/** Wraps a story in what the app's layout provides: services, router, tooltips, toasts, theme. */
export function withApp(options: { services?: () => Services; path?: string; route?: string; router?: boolean } = {}): Decorator {
  return (Story, context) => {
    const theme = context.globals['theme'] === 'dark' ? 'dark' : 'light';
    const loaded = context.loaded as { services?: Services };
    const services = loaded.services ?? options.services?.();
    const inner = (
      <ThemeFromStorybook theme={theme}>
        <TooltipProvider>
          {options.router === false ? (
            <Story />
          ) : (
            <Routes>
              <Route path={options.route ?? '*'} element={<Story />} />
            </Routes>
          )}
          <Toaster theme={theme} position="bottom-center" />
        </TooltipProvider>
      </ThemeFromStorybook>
    );
    const story = options.router === false ? inner : <MemoryRouter initialEntries={[options.path ?? '/']}>{inner}</MemoryRouter>;
    return services ? <ServicesContext.Provider value={services}>{story}</ServicesContext.Provider> : story;
  };
}
