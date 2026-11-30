import { EditorView } from '@codemirror/view';
import { editorPalettes } from '../theme';

/*
 * The look of the visual mode. Colours are the editor's palettes (theme.ts), so they follow the
 * kit's tokens and keep its contrast; nothing is told by colour alone (links are underlined,
 * chips have a border, a rejected formula a dotted line). No transition or animation: a
 * construct is shown or hidden at once, so a screenshot never catches it half-way.
 */

const light = editorPalettes.light;
const dark = editorPalettes.dark;
const sans = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const mono = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';

export const visualTheme = EditorView.baseTheme({
  '&.cm-ol-visualMode .cm-scroller': { fontFamily: sans },
  '.cm-ol-visual-heading': { fontWeight: '700' },
  '.cm-ol-visual-part, .cm-ol-visual-chapter': { fontSize: '1.6em' },
  '.cm-ol-visual-section': { fontSize: '1.4em' },
  '.cm-ol-visual-subsection': { fontSize: '1.2em' },
  '.cm-ol-visual-subsubsection': { fontSize: '1.1em' },
  '.cm-ol-visual-paragraph, .cm-ol-visual-subparagraph': { fontSize: '1em' },
  '.cm-ol-visual-bold, .cm-ol-visual-term': { fontWeight: '700' },
  '.cm-ol-visual-italic, .cm-ol-visual-emph': { fontStyle: 'italic' },
  '.cm-ol-visual-underline': { textDecorationLine: 'underline' },
  '.cm-ol-visual-tt': { fontFamily: mono },
  '.cm-ol-visual-sc': { fontVariant: 'small-caps' },
  '.cm-ol-visual-sup': { verticalAlign: 'super', fontSize: '0.8em' },
  '.cm-ol-visual-sub': { verticalAlign: 'sub', fontSize: '0.8em' },
  '.cm-ol-visual-link': { textDecorationLine: 'underline', textUnderlineOffset: '0.2em' },
  '&light .cm-ol-visual-link': { color: light.syntax.keyword },
  '&dark .cm-ol-visual-link': { color: dark.syntax.keyword },
  '.cm-ol-visual-url': { fontFamily: mono },
  '.cm-ol-visual-chip': {
    display: 'inline-block',
    padding: '0 0.35em',
    margin: '0 1px',
    borderRadius: '4px',
    border: '1px solid',
    fontSize: '0.85em',
    lineHeight: '1.4',
    whiteSpace: 'nowrap',
    maxWidth: '24em',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    verticalAlign: 'baseline',
    unicodeBidi: 'isolate',
    cursor: 'text',
  },
  '&light .cm-ol-visual-chip': { backgroundColor: light.muted, borderColor: light.border, color: light.foreground },
  '&dark .cm-ol-visual-chip': { backgroundColor: dark.muted, borderColor: dark.border, color: dark.foreground },
  '.cm-ol-visual-footnote': { fontStyle: 'italic' },
  '.cm-ol-visual-footnote::before': { content: '"*\\00a0"', fontStyle: 'normal' },
  '.cm-ol-visual-tilde': { whiteSpace: 'pre' },
  '.cm-ol-visual-lineBreak': { paddingInlineStart: '0.2em', fontSize: '0.85em' },
  '&light .cm-ol-visual-lineBreak': { color: light.mutedForeground },
  '&dark .cm-ol-visual-lineBreak': { color: dark.mutedForeground },
  '.cm-ol-visual-envLabel': { fontSize: '0.8em', letterSpacing: '0.04em', textTransform: 'uppercase', padding: '0 0 0 2px', fontFamily: sans },
  '&light .cm-ol-visual-envLabel': { color: light.mutedForeground },
  '&dark .cm-ol-visual-envLabel': { color: dark.mutedForeground },
  '.cm-ol-visual-envLabel.cm-ol-visual-envHeading': { fontSize: '1em', fontWeight: '700', letterSpacing: 'normal', textTransform: 'none', textAlign: 'center', padding: '0.4em 0 0.1em' },
  '&light .cm-ol-visual-envHeading': { color: light.foreground },
  '&dark .cm-ol-visual-envHeading': { color: dark.foreground },
  '.cm-ol-visual-item': {
    display: 'inline-block',
    boxSizing: 'border-box',
    width: 'calc((var(--cm-ol-list-depth) - 1) * 1.5em + 1.8em)',
    paddingInlineEnd: '0.45em',
    textAlign: 'end',
    whiteSpace: 'nowrap',
  },
  '.cm-ol-visual-math': { display: 'inline-block', maxWidth: '100%', overflowX: 'auto', verticalAlign: 'middle', cursor: 'text' },
  '.cm-ol-visual-mathBlock': { display: 'block', textAlign: 'center', padding: '0.25em 0', minHeight: '1.6em' },
  '.cm-ol-visual-mathPending .cm-ol-visual-mathSource': { fontFamily: mono, fontSize: '0.9em', whiteSpace: 'pre-wrap' },
  '&light .cm-ol-visual-mathPending': { color: light.mutedForeground },
  '&dark .cm-ol-visual-mathPending': { color: dark.mutedForeground },
  '.cm-ol-visual-mathRejected': { textDecorationLine: 'underline', textDecorationStyle: 'dotted', textUnderlineOffset: '0.25em' },
  '&light .cm-ol-visual-mathRejected': { textDecorationColor: light.mutedForeground },
  '&dark .cm-ol-visual-mathRejected': { textDecorationColor: dark.mutedForeground },
});
