import type { CollabPeer } from '@core/application';
import { useT } from '@lib/i18n';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  cn,
} from '@lib/ui';
import { Eye, Pencil } from 'lucide-react';
import { displayName, initials, safeColor } from './names';

/** At most this many avatars; with more people, one fewer and a "+n". */
export const MAX_AVATARS = 3;

/** A person's mark: their initials in a ring of their color. The color is never the only clue: the letters differ, and the name is beside it in the list. */
export function Avatar({ name, color, className }: { name: string; color: string; className?: string }) {
  const c = safeColor(color);
  return (
    <span
      aria-hidden
      data-slot="avatar"
      className={cn('flex size-6 shrink-0 items-center justify-center rounded-full border-2 bg-background text-[10px] leading-none font-semibold text-foreground', className)}
      style={{ borderColor: c, backgroundImage: `linear-gradient(${c}2e, ${c}2e)` }}
    >
      {initials(name)}
    </span>
  );
}

/**
 * The other people in the project's live session: a few avatars and "+n", in one
 * button. Its name (and its tooltip) lists everyone; its menu shows each person's
 * name, role and file, and jumps to that file.
 */
export function PeoplePresent({ peers, onOpenFile }: { peers: readonly CollabPeer[]; onOpenFile?(path: string): void }) {
  const t = useT('editor');
  if (peers.length === 0) return null;
  const unnamed = t('collab.people.unnamed');
  const people = peers.map((p) => ({ ...p, shown: displayName(p.name, unnamed) }));
  const shownAvatars = people.length <= MAX_AVATARS ? people : people.slice(0, MAX_AVATARS - 1);
  const more = people.length - shownAvatars.length;
  const names = people.map((p) => p.shown).join(', ');
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="sm"
                  data-slot="people-present"
                  data-count={people.length}
                  data-editors={people.filter((p) => p.role === 'editor').length}
                  className="h-7 shrink-0 gap-0 px-1"
                />
              }
            />
          }
        >
          {/* The name is this whole sentence, said in full; the initials and "+n" are hidden from assistive technology. */}
          <span className="sr-only">{t('collab.people.label', { names })}</span>
          {shownAvatars.map((p, i) => (
            <Avatar key={p.id} name={p.shown} color={p.color} className={i > 0 ? '-ms-1.5' : undefined} />
          ))}
          {more > 0 ? (
            <span aria-hidden data-slot="people-more" className="-ms-1.5 flex size-6 items-center justify-center rounded-full border-2 border-background bg-muted text-[10px] font-semibold text-foreground">
              {t('collab.people.more', { count: more })}
            </span>
          ) : null}
        </TooltipTrigger>
        <TooltipContent className="max-w-72">{names}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="max-w-80 min-w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t('collab.people.title')}</DropdownMenuLabel>
          {people.map((p) => (
            <DropdownMenuItem
              key={p.id}
              data-slot="person-present"
              data-role={p.role}
              disabled={!p.path || !onOpenFile}
              onClick={() => {
                if (p.path && onOpenFile) onOpenFile(p.path);
              }}
            >
              <Avatar name={p.shown} color={p.color} />
              <span className="flex min-w-0 flex-col">
                <span className="truncate font-medium">{p.shown}</span>
                <span className="flex items-center gap-1 truncate text-xs text-muted-foreground">
                  {p.role === 'viewer' ? <Eye className="size-3" aria-hidden /> : <Pencil className="size-3" aria-hidden />}
                  <span>{p.role === 'viewer' ? t('collab.people.viewer') : t('collab.people.editor')}</span>
                  <span className="truncate before:me-1 before:content-['·']">{p.path ? t('collab.people.inFile', { path: p.path }) : t('collab.people.noFile')}</span>
                </span>
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
