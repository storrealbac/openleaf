import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@lib/ui';
import type { CSSProperties, JSX } from 'react';
import { shownWord, type SpellingAnchor } from './spelling';

/** What the menu says, in the UI language. */
export interface SpellingMenuTexts {
  /** The menu's accessible name, with the word. */
  label(word: string): string;
  loading: string;
  none: string;
  learn: string;
}

export interface SpellingMenuProps {
  open: boolean;
  /** The word as written in the file (untrusted: shown as plain text, cut). */
  word: string;
  anchor: SpellingAnchor;
  /** Null while they are being fetched. Already cleaned (cleanSuggestions). */
  suggestions: readonly string[] | null;
  /** "Add to my words" is offered. */
  learnable: boolean;
  texts: SpellingMenuTexts;
  onChoose(suggestion: string): void;
  onLearn(): void;
  /** The menu closed (Escape, a choice, a press outside); `reason` is Base UI's. */
  onClose(reason: string): void;
  /** Where the focus goes when it closes: the text, or false to leave it where a press outside put it. */
  finalFocus(): HTMLElement | false;
}

/**
 * The menu on a misspelling: the suggestions, "Add to my words", nothing else. A menu of the
 * UI kit (Base UI's, so arrows, Home, End, Enter and Escape work and the focus is kept inside
 * while it is open), anchored to an invisible element at the pointer or under the word. Not
 * modal: the editor's live region, which says the word and the number of suggestions, stays
 * readable by assistive technology. Every text is set as text content, never as markup.
 */
export function SpellingMenu(props: SpellingMenuProps): JSX.Element {
  const { anchor, suggestions, texts } = props;
  const style: CSSProperties = {
    position: 'fixed',
    left: anchor.left,
    top: anchor.top,
    width: Math.max(0, anchor.right - anchor.left),
    height: Math.max(0, anchor.bottom - anchor.top),
    pointerEvents: 'none',
    opacity: 0,
  };
  return (
    <DropdownMenu
      open={props.open}
      modal={false}
      onOpenChange={(open, details) => {
        if (!open) props.onClose(details.reason);
      }}
    >
      <DropdownMenuTrigger nativeButton={false} tabIndex={-1} aria-hidden="true" render={<span data-slot="spelling-menu-anchor" style={style} />} />
      <DropdownMenuContent aria-label={texts.label(shownWord(props.word))} finalFocus={() => props.finalFocus()} className="min-w-44 max-w-80">
        {suggestions === null ? (
          <DropdownMenuItem disabled>{texts.loading}</DropdownMenuItem>
        ) : suggestions.length === 0 ? (
          <DropdownMenuItem disabled>{texts.none}</DropdownMenuItem>
        ) : (
          suggestions.map((s) => (
            <DropdownMenuItem key={s} onClick={() => props.onChoose(s)}>
              <span dir="auto" className="[overflow-wrap:anywhere]">
                {s}
              </span>
            </DropdownMenuItem>
          ))
        )}
        {props.learnable ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={props.onLearn}>{texts.learn}</DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
