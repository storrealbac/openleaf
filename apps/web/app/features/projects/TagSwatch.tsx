import { cn } from '@lib/ui';

export function TagSwatch({ color, className }: { color: string; className?: string }) {
  return <span aria-hidden className={cn('inline-block size-2.5 shrink-0 rounded-full ring-1 ring-foreground/20', className)} style={{ backgroundColor: color }} />;
}
