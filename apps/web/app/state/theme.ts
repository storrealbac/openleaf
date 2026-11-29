import { useEffect } from 'react';
import { create } from 'zustand';

export type ThemeChoice = 'light' | 'dark' | 'system';
export type Theme = 'light' | 'dark';

/** Where the theme choice is remembered. Read before first paint by THEME_BOOT_SCRIPT. */
export const THEME_STORAGE_KEY = 'ui-theme';

/**
 * Runs in <head> before the page paints, so a dark page never flashes light.
 * Keep it in step with resolveTheme().
 */
export const THEME_BOOT_SCRIPT = `try{var c=localStorage.getItem('${THEME_STORAGE_KEY}');var d=c==='dark'||(c!=='light'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('dark',d);document.documentElement.style.colorScheme=d?'dark':'light'}catch(e){}`;

function readChoice(): ThemeChoice {
  try {
    const stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(THEME_STORAGE_KEY);
    return stored === 'light' || stored === 'dark' ? stored : 'system';
  } catch {
    return 'system';
  }
}

function systemPrefersDark(): boolean {
  return typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches;
}

export function resolveTheme(choice: ThemeChoice, prefersDark: boolean): Theme {
  if (choice === 'system') return prefersDark ? 'dark' : 'light';
  return choice;
}

interface ThemeState {
  choice: ThemeChoice;
  prefersDark: boolean;
  setChoice(choice: ThemeChoice): void;
}

export const useThemeStore = create<ThemeState>()((set) => ({
  choice: readChoice(),
  prefersDark: systemPrefersDark(),
  setChoice(choice) {
    try {
      if (choice === 'system') localStorage.removeItem(THEME_STORAGE_KEY);
      else localStorage.setItem(THEME_STORAGE_KEY, choice);
    } catch {
      // Storage blocked: the choice lasts for this page only.
    }
    set({ choice });
  },
}));

/** The theme in effect. */
export function useTheme(): Theme {
  return useThemeStore((s) => resolveTheme(s.choice, s.prefersDark));
}

/**
 * Keeps the `dark` class on <html> and the system preference in step with the
 * store. Mounted once, in the root.
 */
export function useThemeSync(): void {
  const theme = useTheme();
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const update = () => useThemeStore.setState({ prefersDark: media.matches });
    media.addEventListener('change', update);
    update();
    return () => media.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    document.documentElement.style.colorScheme = theme;
  }, [theme]);
}
