import type { ReferenceAccount } from '@core/application';
import { useT } from '@lib/i18n';
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@lib/ui';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useServices } from '../../composition/services';
import { forgetKey, isOffline, keyHeld, referenceError, useReferenceAccount, type ReferenceError } from './model';
import { AccountSummary, ErrorLine, KeyForm, firstField } from './parts';

/**
 * The connect and forget steps, shared by the account dialog and the "New file
 * from Zotero" dialog: the state of one key form (never the key itself). `open`:
 * the dialog is shown.
 */
export function useConnect(open: boolean): {
  account: ReferenceAccount | null;
  connecting: boolean;
  forgetting: boolean;
  /** The device holds a key this page is not connected with, or may: "Forget key" goes with the key form. */
  held: boolean;
  error: ReferenceError | null;
  setError(error: ReferenceError | null): void;
  remember: boolean;
  setRemember(on: boolean): void;
  connect(key: string): Promise<boolean>;
  forget(): void;
  reset(): void;
} {
  const t = useT('editor');
  const { app } = useServices();
  const references = app.references;
  const account = useReferenceAccount(references);
  const [connecting, setConnecting] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const [error, setError] = useState<ReferenceError | null>(null);
  // Off unless the user turns it on: the key is then forgotten with the page.
  const [remember, setRemember] = useState(false);
  const [forgetFailed, setForgetFailed] = useState(false);
  const [held, setHeld] = useState(false);
  // Raised when the answer may have changed without the account: a connect that failed, a forget.
  const [asked, setAsked] = useState(0);

  // Asked of the device while the key form is shown; connected, "Forget key" is there anyway.
  useEffect(() => {
    if (!open || account) return;
    let live = true;
    const ask = async (): Promise<void> => {
      const answer = await keyHeld(references, forgetFailed);
      if (live) setHeld(answer);
    };
    void ask();
    return () => {
      live = false;
    };
  }, [open, account, references, forgetFailed, asked]);

  const connect = async (key: string): Promise<boolean> => {
    if (isOffline()) {
      setError({ kind: 'offline' });
      return false;
    }
    setConnecting(true);
    setError(null);
    try {
      await references.connect(key, { remember });
      setForgetFailed(false);
      return true;
    } catch (e) {
      setError(referenceError(e, { connect: true, connected: false }));
      return false;
    } finally {
      setConnecting(false);
      setAsked((n) => n + 1);
    }
  };

  const forget = async (): Promise<void> => {
    setForgetting(true);
    setError(null);
    const failure = await forgetKey(references);
    setForgetFailed(failure !== null);
    setError(failure);
    setForgetting(false);
    setRemember(false);
    setAsked((n) => n + 1);
    if (failure === null) toast.success(t('references.account.forgotten'));
  };

  const reset = () => {
    setError(null);
    setRemember(false);
  };

  return { account, connecting, forgetting, held, error, setError, remember, setRemember, connect, forget: () => void forget(), reset };
}

/** The Zotero account of this device: connect with a key, see who is connected, forget the key. */
export function ZoteroAccountDialog({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  const c = useConnect(open);
  return (
    <ZoteroAccountDialogView
      open={open}
      onOpenChange={(next) => {
        // Not while the key is being checked: the answer would land in a closed dialog.
        if (!next && c.connecting) return;
        if (!next) c.reset();
        onOpenChange(next);
      }}
      account={c.account}
      connecting={c.connecting}
      forgetting={c.forgetting}
      held={c.held}
      error={c.error}
      remember={c.remember}
      onRememberChange={c.setRemember}
      onConnect={c.connect}
      onInvalid={c.setError}
      onClearError={() => c.setError(null)}
      onForget={c.forget}
    />
  );
}

interface ZoteroAccountDialogViewProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  account: ReferenceAccount | null;
  connecting: boolean;
  forgetting: boolean;
  held: boolean;
  error: ReferenceError | null;
  remember: boolean;
  onRememberChange(on: boolean): void;
  onConnect(key: string): Promise<boolean>;
  onInvalid(error: ReferenceError): void;
  onClearError(): void;
  onForget(): void;
}

function ZoteroAccountDialogView(props: ZoteroAccountDialogViewProps) {
  const t = useT('editor');
  const { open, onOpenChange, account, connecting } = props;
  return (
    <Dialog open={open} onOpenChange={(next) => onOpenChange(next)} disablePointerDismissal={connecting}>
      <DialogContent
        className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg"
        data-slot="zotero-account-dialog"
        // The key field when there is one; connected, the dialog's own choice (not "Forget key" first: Done comes last, so the title).
        initialFocus={() => firstField('[data-slot="zotero-account-dialog"]', ['input[type="password"]'])}
        data-status={account ? 'connected' : connecting ? 'connecting' : 'not-connected'}
        closeLabel={connecting ? undefined : t('common:actions.close')}
      >
        <DialogHeader>
          <DialogTitle>{t('references.account.title')}</DialogTitle>
          <DialogDescription>{t('references.account.description')}</DialogDescription>
        </DialogHeader>
        {account ? (
          <>
            {props.error ? <ErrorLine error={props.error} /> : null}
            <AccountSummary account={account} forgetting={props.forgetting} onForget={props.onForget} />
            <p className="text-xs text-muted-foreground">{t('references.account.forgetHint')}</p>
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)}>{t('references.account.done')}</Button>
            </DialogFooter>
          </>
        ) : (
          <KeyForm
            connecting={connecting}
            error={props.error}
            remember={props.remember}
            onRememberChange={props.onRememberChange}
            onConnect={props.onConnect}
            onInvalid={props.onInvalid}
            onClearError={props.onClearError}
            held={props.held}
            forgetting={props.forgetting}
            onForget={props.onForget}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
