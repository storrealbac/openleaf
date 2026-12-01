import type { ChatSegment } from '@core/application';
import { useEffect, useRef, useState } from 'react';
import { safeHref } from './model';

/**
 * What typesets a formula: the visual editor's renderer (libs/math), which the
 * workspace gives the chat pane once it is loaded. `render` gives an element built with the renderer's safe settings
 * (no \href, \url or \includegraphics), or null when it cannot typeset `tex`,
 * in which case the source is shown.
 */
export interface MathRenderer {
  render(tex: string, options: { display: boolean; macros: Readonly<Record<string, string>> }): HTMLElement | null;
}
export type MathLoader = () => Promise<MathRenderer>;

const NO_MACROS: Readonly<Record<string, string>> = Object.freeze({});

/** One load per loader for the whole page. A loader that fails is not tried again. */
const loaded = new WeakMap<MathLoader, Promise<MathRenderer | null>>();
function load(loader: MathLoader): Promise<MathRenderer | null> {
  let p = loaded.get(loader);
  if (!p) {
    p = loader().catch(() => null);
    loaded.set(loader, p);
  }
  return p;
}

/**
 * A message's text, from its segments: text as React text (never markup), a link
 * as a real link that opens in a new tab with no referrer (and only for the
 * https: and mailto: links that chatSegments makes), a formula as its source in
 * monospace, typeset once it is in view when a renderer is given.
 */
export function ChatText({ segments, math }: { segments: readonly ChatSegment[]; math?: MathLoader | undefined }) {
  return (
    <>
      {segments.map((s, i) => {
        if (s.kind === 'text') return <span key={i}>{s.text}</span>;
        if (s.kind === 'link') {
          const href = safeHref(s.href);
          if (href === null) return <span key={i}>{s.text}</span>;
          return (
            <a
              key={i}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              data-slot="chat-link"
              className="rounded-sm underline underline-offset-2 outline-none hover:text-foreground/80 focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {s.text}
            </a>
          );
        }
        return <ChatMath key={i} tex={s.tex} display={s.display} math={math} />;
      })}
    </>
  );
}

function ChatMath({ tex, display, math }: { tex: string; display: boolean; math?: MathLoader | undefined }) {
  const outer = useRef<HTMLSpanElement>(null);
  const host = useRef<HTMLSpanElement>(null);
  const [typeset, setTypeset] = useState(false);

  useEffect(() => {
    const el = outer.current;
    if (!math || !el) return;
    let cancelled = false;
    const run = () => {
      void load(math).then((renderer) => {
        if (cancelled || !renderer) return;
        let out: HTMLElement | null;
        try {
          out = renderer.render(tex, { display, macros: NO_MACROS });
        } catch {
          out = null;
        }
        const target = host.current;
        if (cancelled || !out || !target) return;
        // The renderer's own element, attached as a node: no markup string is ever parsed here.
        target.replaceChildren(out);
        setTypeset(true);
      }).catch(() => {
        // A formula that cannot be typeset keeps showing its source, as when render throws above.
      });
    };
    // Typeset when it comes into view, so a flood of formulas cannot freeze the page.
    if (typeof IntersectionObserver === 'undefined') {
      run();
      return () => {
        cancelled = true;
      };
    }
    const seen = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        seen.disconnect();
        run();
      }
    });
    seen.observe(el);
    return () => {
      cancelled = true;
      seen.disconnect();
    };
  }, [math, tex, display]);

  const source = display ? `$$${tex}$$` : `$${tex}$`;
  return (
    <span ref={outer} data-slot="chat-math" data-display={display} data-typeset={typeset} className={display ? 'my-1 block overflow-x-auto' : 'inline'}>
      {/* Filled by the renderer's element (a node, never a markup string); React draws nothing inside it. */}
      <span ref={host} className={typeset ? undefined : 'hidden'} />
      {typeset ? null : <code className="rounded-sm bg-muted px-1 font-mono text-[0.85em] wrap-anywhere">{source}</code>}
    </span>
  );
}
