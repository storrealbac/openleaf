import type { ReactNode } from 'react';

/** A page that is only a sentence and the ways out of it, for when nothing else can be drawn. */
export function MessagePage({ message, children }: { message: string; children: ReactNode }) {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-4 p-6 text-center">
      <p role="alert" className="max-w-md text-sm">
        {message}
      </p>
      <div className="flex flex-wrap justify-center gap-2">{children}</div>
    </main>
  );
}
