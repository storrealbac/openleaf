import { useT } from '@lib/i18n';
import { Button } from '@lib/ui';
import { MessagesSquare } from 'lucide-react';
import { BADGE_LIMIT, badgeText } from './model';

/**
 * The top bar's chat toggle: pressed while the pane is shown, with this device's
 * unread count on it. The count is in the button's name too ("Chat, 3 unread
 * messages"), so assistive technology says it; the badge itself is not read.
 * The name says what the badge shows: above the badge's limit it is "more than 99",
 * so that the text on the button is always part of its name.
 */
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
      {/* Icon only below 1,536 px, like Review and History: the bar is full at 1,280 px. */}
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
