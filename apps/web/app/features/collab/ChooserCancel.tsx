import { useT } from '@lib/i18n';
import { Button } from '@lib/ui';
import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { escapeCancels } from './join';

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
