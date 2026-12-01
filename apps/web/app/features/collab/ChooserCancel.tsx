import { useT } from '@lib/i18n';
import { Button } from '@lib/ui';
import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { escapeCancels } from './join';

/**
 * The way out of Google's file chooser that is ours, while it loads or is open: a button that its overlay cannot
 * cover, and Escape. Google's frame may say it loaded and then show a page of its own (its sign-in, an error) that
 * answers nothing; nothing is closed by time then, so only the person can leave it.
 *
 * Google's library (apis.google.com, read on 2026-12-01) draws its overlay in <body> at z-index 1000 and 1001, outside
 * the browser's top layer unless setEnablePopover is called (it is not), and gives aria-hidden="true" to every other
 * child of <body> that has no aria-hidden of its own. So: a child of <body>, in the top layer (a manual popover, above
 * any z-index), with an aria-hidden of its own. A browser without popovers shows it by its z-index.
 */
export function ChooserCancel({ onCancel }: { onCancel: () => void }) {
  const t = useT('projects');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (box.current && 'showPopover' in box.current) box.current.showPopover();
  }, []);
  useEffect(() => escapeCancels(window, onCancel), [onCancel]);
  return createPortal(
    <div ref={box} popover="manual" aria-hidden={false} data-slot="chooser-cancel" className="fixed inset-x-0 top-3 bottom-auto z-[2147483647] mx-auto w-fit border-0 bg-transparent p-0">
      <Button onClick={onCancel} aria-keyshortcuts="Escape" className="shadow-lg">
        <X aria-hidden />
        {t('join.needsApproval.giveUp')}
      </Button>
    </div>,
    document.body,
  );
}
