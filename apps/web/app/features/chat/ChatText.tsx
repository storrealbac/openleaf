import type { ChatSegment } from '@core/application';
import { useEffect, useRef, useState } from 'react';
import { safeHref } from './model';

export interface MathRenderer {
  render(tex: string, options: { display: boolean; macros: Readonly<Record<string, string>> }): HTMLElement | null;
}
export type MathLoader = () => Promise<MathRenderer>;

const NO_MACROS: Readonly<Record<string, string>> = Object.freeze({});

const loaded = new WeakMap<MathLoader, Promise<MathRenderer | null>>();
function load(loader: MathLoader): Promise<MathRenderer | null> {
  let p = loaded.get(loader);
  if (!p) {
    p = loader().catch(() => null);
    loaded.set(loader, p);
  }
  return p;
}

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
        target.replaceChildren(out);
        setTypeset(true);
      }).catch(() => {});
    };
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
      <span ref={host} className={typeset ? undefined : 'hidden'} />
      {typeset ? null : <code className="rounded-sm bg-muted px-1 font-mono text-[0.85em] wrap-anywhere">{source}</code>}
    </span>
  );
}
