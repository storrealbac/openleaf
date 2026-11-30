import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';

/*
 * Light and dark themes built on the UI kit's tokens (libs/ui/src/styles/globals.css).
 * Colours read the kit's CSS variables, so a token change reaches the editor. Each
 * variable carries the kit's own value as a fallback, for pages that do not load
 * the kit's stylesheet. The component sets the `dark` class on its wrapper in dark
 * mode, so the kit's `.dark` tokens apply inside it whatever the page's theme.
 *
 * Syntax colours are not kit tokens (the kit is neutral grey). They are Tailwind's
 * 700 shades on light and 300 shades on dark, each above 4.5:1 contrast on the
 * editor background (WCAG AA).
 */

interface Palette {
  background: string;
  foreground: string;
  muted: string;
  mutedForeground: string;
  accent: string;
  border: string;
  ring: string;
  popover: string;
  popoverForeground: string;
  selection: string;
  /** The band behind the cursor's line, shown only for a caret with no selection (extensions.ts). */
  activeLine: string;
  match: string;
  syntax: {
    keyword: string;
    heading: string;
    environment: string;
    math: string;
    label: string;
    string: string;
    comment: string;
    invalid: string;
  };
}

const light: Palette = {
  background: 'var(--background, oklch(1 0 0))',
  foreground: 'var(--foreground, oklch(0.145 0 0))',
  muted: 'var(--muted, oklch(0.97 0 0))',
  // Line numbers sit on the muted active-line band too; 0.556 gives 4.4:1 there,
  // so the gutter uses a slightly darker grey than the kit's muted foreground.
  mutedForeground: 'oklch(0.5 0 0)',
  accent: 'var(--accent, oklch(0.97 0 0))',
  border: 'var(--border, oklch(0.922 0 0))',
  ring: 'var(--ring, oklch(0.708 0 0))',
  popover: 'var(--popover, oklch(1 0 0))',
  popoverForeground: 'var(--popover-foreground, oklch(0.145 0 0))',
  selection: 'oklch(0.88 0.06 255)',
  // Not the kit's muted token: every highlight colour must reach 4.5:1 on it (amber-700 has
  // 4.67:1 here), whatever the token becomes.
  activeLine: 'oklch(0.975 0 0)',
  match: 'oklch(0.93 0.08 95)',
  syntax: {
    keyword: '#1d4ed8',
    heading: '#7e22ce',
    environment: '#0f766e',
    math: '#b45309',
    label: '#be185d',
    string: '#15803d',
    comment: 'oklch(0.5 0 0)',
    invalid: '#b91c1c',
  },
};

const dark: Palette = {
  background: 'var(--background, oklch(0.145 0 0))',
  foreground: 'var(--foreground, oklch(0.985 0 0))',
  muted: 'var(--muted, oklch(0.269 0 0))',
  mutedForeground: 'var(--muted-foreground, oklch(0.708 0 0))',
  accent: 'var(--accent, oklch(0.269 0 0))',
  border: 'var(--border, oklch(1 0 0 / 10%))',
  ring: 'var(--ring, oklch(0.556 0 0))',
  popover: 'var(--popover, oklch(0.205 0 0))',
  popoverForeground: 'var(--popover-foreground, oklch(0.985 0 0))',
  selection: 'oklch(0.38 0.08 255)',
  activeLine: 'oklch(0.269 0 0)',
  match: 'oklch(0.36 0.06 95)',
  syntax: {
    keyword: '#93c5fd',
    heading: '#d8b4fe',
    environment: '#5eead4',
    math: '#fcd34d',
    label: '#f9a8d4',
    string: '#86efac',
    comment: 'var(--muted-foreground, oklch(0.708 0 0))',
    invalid: '#fca5a5',
  },
};

function editorTheme(p: Palette, isDark: boolean): Extension {
  return EditorView.theme(
    {
      '&': { height: '100%', color: p.foreground, backgroundColor: p.background, fontSize: '14px' },
      '&.cm-focused': { outline: 'none' },
      '.cm-scroller': {
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
        lineHeight: '1.6',
      },
      '.cm-content': { caretColor: p.foreground },
      '.cm-cursor, .cm-dropCursor': { borderLeftColor: p.foreground },
      '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection':
        { backgroundColor: p.selection },
      '.cm-activeLine': { backgroundColor: p.activeLine },
      '.cm-gutters': { backgroundColor: p.background, color: p.mutedForeground, borderRight: `1px solid ${p.border}` },
      '.cm-activeLineGutter': { backgroundColor: p.activeLine, color: p.foreground },
      '.cm-lineNumbers .cm-gutterElement': { padding: '0 8px 0 12px' },
      '.cm-searchMatch': { backgroundColor: p.match, outline: `1px solid ${p.ring}` },
      '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: p.selection },
      '.cm-selectionMatch': { backgroundColor: p.match },
      '&.cm-focused .cm-matchingBracket': { backgroundColor: p.selection, outline: `1px solid ${p.ring}` },
      '&.cm-focused .cm-nonmatchingBracket': { color: p.syntax.invalid },
      '.cm-panels': { backgroundColor: p.background, color: p.foreground },
      '.cm-panels.cm-panels-top': { borderBottom: `1px solid ${p.border}` },
      '.cm-panels.cm-panels-bottom': { borderTop: `1px solid ${p.border}` },
      '.cm-panel input, .cm-panel button, .cm-panel label': { color: p.foreground, fontSize: '13px' },
      '.cm-textfield': { backgroundColor: p.background, border: `1px solid ${p.border}`, borderRadius: '6px' },
      '.cm-button': { backgroundImage: 'none', backgroundColor: p.muted, border: `1px solid ${p.border}`, borderRadius: '6px' },
      '.cm-tooltip': {
        backgroundColor: p.popover,
        color: p.popoverForeground,
        border: `1px solid ${p.border}`,
        borderRadius: '6px',
      },
      '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: p.accent, color: p.foreground },
      '.cm-completionDetail': { color: p.mutedForeground, fontStyle: 'normal' },
      '.cm-completionMatchedText': { textDecoration: 'none', fontWeight: '600' },
      '.cm-diagnostic': { color: p.popoverForeground },
    },
    { dark: isDark },
  );
}

function highlight(p: Palette): Extension {
  const s = p.syntax;
  return syntaxHighlighting(
    HighlightStyle.define([
      { tag: [t.keyword, t.definitionKeyword, t.operator], color: s.keyword },
      { tag: t.heading, color: s.heading, fontWeight: '600' },
      { tag: t.className, color: s.environment },
      { tag: [t.processingInstruction, t.variableName, t.number], color: s.math },
      { tag: [t.labelName, t.quote], color: s.label },
      { tag: [t.string, t.meta, t.monospace], color: s.string },
      { tag: t.comment, color: s.comment, fontStyle: 'italic' },
      { tag: t.strong, fontWeight: '700' },
      { tag: t.emphasis, fontStyle: 'italic' },
      { tag: t.invalid, color: s.invalid },
    ]),
  );
}

export function editorThemeFor(theme: 'light' | 'dark'): Extension {
  return theme === 'dark' ? [editorTheme(dark, true), highlight(dark)] : [editorTheme(light, false), highlight(light)];
}

/** The palette's leaves as `[custom property, value]` pairs, for example `--cm-ol-syntax-keyword`. */
function paletteVariables(p: Palette): Record<string, string> {
  const out: Record<string, string> = {};
  const { syntax, ...top } = p;
  for (const [key, value] of Object.entries(top)) out[`--cm-ol-${key}`] = value;
  for (const [key, value] of Object.entries(syntax)) out[`--cm-ol-syntax-${key}`] = value;
  return out;
}

/** A palette whose every colour reads the custom property `paletteVariables` defines. */
function variablePalette(): Palette {
  const ref = (name: string) => `var(--cm-ol-${name})`;
  const syntax = Object.fromEntries(Object.keys(light.syntax).map((k) => [k, ref(`syntax-${k}`)])) as Palette['syntax'];
  const top = Object.fromEntries(
    Object.keys(light)
      .filter((k) => k !== 'syntax')
      .map((k) => [k, ref(k)]),
  ) as Omit<Palette, 'syntax'>;
  return { ...top, syntax };
}

/**
 * The same light and dark themes and highlighting as `editorThemeFor`, chosen by the page
 * instead of a prop: dark inside any element with the kit's `dark` class (the app and
 * Storybook set it on <html>), light otherwise. For views whose props carry no theme,
 * such as DiffView. The colours are custom properties set on the editor, light by
 * default and dark under `.dark`, so a theme switch needs no reconfiguration.
 */
export function themeFollowingDarkClass(): Extension {
  const v = variablePalette();
  return [
    EditorView.theme({ '&': paletteVariables(light), '.dark &': paletteVariables(dark) }),
    editorTheme(v, false),
    highlight(v),
  ];
}

/**
 * The editor's palettes as declared (colours as `var(--token, fallback)`, the fallback being
 * the kit's own value), for checks such as the diff's contrast test. Not for styling.
 */
export const editorPalettes: Readonly<Record<'light' | 'dark', Readonly<Palette>>> = { light, dark };
