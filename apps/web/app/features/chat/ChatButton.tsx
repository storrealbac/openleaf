import { useT } from '@lib/i18n';
import { Button } from '@lib/ui';
import { MessagesSquare } from 'lucide-react';
import { BADGE_LIMIT, badgeText } from './model';

export function ChatButton({ open, unread, onClick }: { open: boolean; unread: number; onClick(): void }) {
  const t = useT('editor');
  const label = unread > BADGE_LIMIT ? t('chat.openUnreadOver', { limit: BADGE_LIMIT }) : unread > 0 ? t('chat.openUnread', { count: unread }) : t('chat.open');
  return (
    <Button
      variant={open ? 'secondary' : 'ghost'}
      size="sm"
      aria-pressed={open}
      aria-label={label}
      title={label}
      data-slot="chat-open"
      data-unread={unread}
      onClick={onClick}
    >
      <MessagesSquare aria-hidden />
      <span aria-hidden className="hidden 2xl:inline">
        {t('chat.open')}
      </span>
      {unread > 0 ? (
        <span aria-hidden data-slot="chat-unread" className="min-w-4 rounded-full bg-primary px-1 text-center text-[0.65rem] leading-4 font-semibold text-primary-foreground tabular-nums">
          {badgeText(unread)}
        </span>
      ) : null}
    </Button>
  );
}
