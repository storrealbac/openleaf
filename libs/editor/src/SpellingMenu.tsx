import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@lib/ui';
import type { CSSProperties, JSX } from 'react';
import { shownWord, type SpellingAnchor } from './spelling';

export interface SpellingMenuTexts {
  label(word: string): string;
  loading: string;
  none: string;
  learn: string;
}

export interface SpellingMenuProps {
  open: boolean;
  word: string;
  anchor: SpellingAnchor;
  suggestions: readonly string[] | null;
  learnable: boolean;
  texts: SpellingMenuTexts;
  onChoose(suggestion: string): void;
  onLearn(): void;
  onClose(reason: string): void;
  finalFocus(): HTMLElement | false;
}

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
