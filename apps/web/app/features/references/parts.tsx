// Pieces the Zotero screens share: the line that says what went wrong, the key
// form, who is connected, and the warnings about citation keys.
import type { BibKeyReport, ReferenceAccount } from '@core/application';
import { useT } from '@lib/i18n';
import { Button, InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, Label, Switch } from '@lib/ui';
import { CircleAlert, ExternalLink, Eye, EyeOff, KeyRound, LoaderCircle, LogOut, TriangleAlert } from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { MAX_KEYS_SHOWN, keyProblem, type ReferenceError } from './model';

/**
 * Zotero's page for a new private key (research Z1:
 * docs/superpowers/research/2026-11-30-reference-managers.md). Public; it asks the
 * user to sign in to zotero.org first.
 */
export const ZOTERO_NEW_KEY_URL = 'https://www.zotero.org/settings/keys/new';

/** The first of these fields inside the dialog, for its initial focus; else the dialog's own choice. */
export function firstField(dialog: string, selectors: readonly string[]): HTMLElement | true {
  for (const selector of selectors) {
    const found = document.querySelector<HTMLElement>(`${dialog} ${selector}`);
    if (found) return found;
  }
  return true;
}

/** A wait asked for by Zotero, in words: seconds below 90 s, else minutes. */
function useBusyText(): (ms: number) => string {
  const t = useT('editor');
  return (ms) => {
    const seconds = Math.max(1, Math.ceil(ms / 1000));
    return seconds < 90 ? t('references.errors.busySeconds', { count: seconds }) : t('references.errors.busyMinutes', { count: Math.ceil(seconds / 60) });
  };
}

/** What went wrong, and what to do, in words. */
export function ErrorLine({ error, className }: { error: ReferenceError; className?: string }) {
  const t = useT('editor');
  const busy = useBusyText();
  const text =
    error.kind === 'busy'
      ? busy(error.retryAfterMs ?? 60_000)
      : error.kind === 'collectionGone'
        ? t('references.errors.collectionGone', { collection: error.collection ?? '' })
        : t(`references.errors.${error.kind}`);
  return (
    <p
      role="alert"
      data-slot="zotero-error"
      data-kind={error.kind}
      className={`flex items-start gap-2 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive ${className ?? ''}`}
    >
      <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span className="min-w-0">{text}</span>
    </p>
  );
}

export interface KeyFormProps {
  /** The key is being checked with Zotero. */
  connecting: boolean;
  error: ReferenceError | null;
  remember: boolean;
  onRememberChange(on: boolean): void;
  /**
   * Checks the key with Zotero. Resolves true when connected. The key is passed
   * straight through: it is kept in no state, and the field is cleared once connected.
   */
  onConnect(key: string): Promise<boolean>;
  /** A problem with the key as typed, found before anything is sent. */
  onInvalid(error: ReferenceError): void;
  /** The key was edited after a failure: the failure no longer applies. */
  onClearError(): void;
  /** The device holds a key this page is not connected with: "Forget key" is offered here too. */
  held: boolean;
  forgetting: boolean;
  onForget(): void;
}

/**
 * Explains the key, links to Zotero's key page, and takes the pasted key in a
 * password field (shown on request, never stored by this form or offered to a
 * password manager) with "Remember on this device", off unless the user turns it on.
 */
export function KeyForm({ connecting, error, remember, onRememberChange, onConnect, onInvalid, onClearError, held, forgetting, onForget }: KeyFormProps) {
  const t = useT('editor');
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [shown, setShown] = useState(false);
  const keyError = error !== null && (error.kind === 'keyEmpty' || error.kind === 'keyShape' || error.kind === 'wrongKey');

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const field = input.current;
    if (!field || connecting) return;
    const problem = keyProblem(field.value);
    if (problem) {
      onInvalid(problem);
      field.focus();
      return;
    }
    // onConnect reports its own failures and resolves false; a rejection counts as one of them.
    void onConnect(field.value.trim())
      .catch(() => false)
      .then((connected) => {
        if (connected && input.current) input.current.value = '';
        else input.current?.focus();
      });
  };

  return (
    <form onSubmit={submit} noValidate className="flex min-w-0 flex-col gap-4" data-slot="zotero-key-form">
      <div className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3 text-sm">
        <p>{t('references.key.what')}</p>
        <p>{t('references.key.steps')}</p>
        <a
          href={ZOTERO_NEW_KEY_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex w-fit items-center gap-1.5 font-medium text-foreground underline underline-offset-3 outline-none hover:text-foreground/80 focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <ExternalLink className="size-3.5 shrink-0" aria-hidden />
          {t('references.key.link')}
          <span className="sr-only">{t('references.key.newTab')}</span>
        </a>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-key`}>{t('references.key.label')}</Label>
        <InputGroup>
          <InputGroupAddon align="inline-start">
            <KeyRound aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            ref={input}
            id={`${id}-key`}
            // The field the dialog is for; the explanation above is read before it by screen readers.
            autoFocus
            type={shown ? 'text' : 'password'}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            data-1p-ignore=""
            data-lpignore="true"
            className="font-mono"
            disabled={connecting}
            aria-invalid={keyError}
            aria-describedby={keyError ? `${id}-error` : undefined}
            onChange={() => {
              if (keyError) onClearError();
            }}
          />
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              size="icon-xs"
              aria-label={shown ? t('references.key.hide') : t('references.key.show')}
              title={shown ? t('references.key.hide') : t('references.key.show')}
              aria-pressed={shown}
              onClick={() => setShown((s) => !s)}
            >
              {shown ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      </div>
      <div className="flex items-start gap-3">
        <Switch
          id={`${id}-remember`}
          className="mt-0.5"
          checked={remember}
          onCheckedChange={(on: boolean) => onRememberChange(on)}
          disabled={connecting}
          aria-labelledby={`${id}-remember-label`}
          aria-describedby={`${id}-remember-hint`}
        />
        <div className="flex min-w-0 flex-col gap-1">
          <Label id={`${id}-remember-label`} htmlFor={`${id}-remember`}>
            {t('references.key.remember')}
          </Label>
          <p id={`${id}-remember-hint`} className="text-xs text-muted-foreground">
            {t('references.key.rememberHint')}
          </p>
        </div>
      </div>
      {error ? (
        <div id={`${id}-error`}>
          <ErrorLine error={error} />
        </div>
      ) : null}
      {held ? (
        <div data-slot="zotero-held" className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2 text-sm">
          <p className="min-w-48 flex-1">{t('references.key.held')}</p>
          <ForgetButton forgetting={forgetting} disabled={connecting} onForget={onForget} />
        </div>
      ) : null}
      <div className="flex justify-end">
        <Button type="submit" disabled={connecting} data-slot="zotero-connect">
          {connecting ? <LoaderCircle className="animate-spin" aria-hidden /> : null}
          {connecting ? t('references.key.connecting') : t('references.key.connect')}
        </Button>
      </div>
    </form>
  );
}

function ForgetButton({ forgetting, disabled = false, onForget }: { forgetting: boolean; disabled?: boolean; onForget(): void }) {
  const t = useT('editor');
  return (
    <Button type="button" variant="outline" size="sm" onClick={onForget} disabled={forgetting || disabled} title={t('references.account.forgetHint')}>
      {forgetting ? <LoaderCircle className="animate-spin" aria-hidden /> : <LogOut aria-hidden />}
      {t('references.account.forget')}
    </Button>
  );
}

/** Who is connected and what the key can read, with "Forget key". */
export function AccountSummary({ account, forgetting, onForget, compact = false }: { account: ReferenceAccount; forgetting: boolean; onForget(): void; compact?: boolean }) {
  const t = useT('editor');
  const groups = account.groupAccess === 'all' ? 'groupsAll' : account.groupAccess === 'some' ? 'groupsSome' : 'groupsNone';
  return (
    <div data-slot="zotero-account" data-status="connected" className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2 text-sm">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium" title={account.name}>
          {t('references.account.connectedAs', { name: account.name })}
        </span>
        {compact ? null : (
          <span className="text-xs text-muted-foreground">
            {t(account.libraryAccess ? 'references.account.library' : 'references.account.noLibrary')} {t(`references.account.${groups}`)}
          </span>
        )}
      </div>
      <ForgetButton forgetting={forgetting} onForget={onForget} />
    </div>
  );
}

/** Warnings about citation keys after a link or a refresh: never an error, and each one says why it matters. */
export function KeyWarnings({ keys }: { keys: BibKeyReport }) {
  const t = useT('editor');
  const id = useId();
  const { duplicates, caseDuplicates, generatedLooking } = keys;
  if (duplicates.length === 0 && caseDuplicates.length === 0 && generatedLooking === 0) return null;
  const shown = duplicates.slice(0, MAX_KEYS_SHOWN);
  const groups = caseDuplicates.slice(0, MAX_KEYS_SHOWN);
  return (
    <section
      aria-labelledby={`${id}-title`}
      data-slot="zotero-key-warnings"
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-foreground"
    >
      <h3 id={`${id}-title`} className="flex items-center gap-2 font-medium">
        <TriangleAlert className="size-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden />
        {t('references.warnings.title')}
      </h3>
      {duplicates.length > 0 ? (
        <div data-slot="zotero-duplicates" data-count={duplicates.length} className="flex min-w-0 flex-col gap-1">
          <p>{t('references.warnings.duplicates', { count: duplicates.length })}</p>
          <ul aria-label={t('references.warnings.duplicatesList')} className="flex min-w-0 flex-wrap gap-1">
            {shown.map((key) => (
              <li key={key} className="max-w-full truncate rounded-sm border bg-background px-1.5 py-0.5 font-mono text-xs">
                {key}
              </li>
            ))}
            {duplicates.length > shown.length ? <li className="px-1 py-0.5 text-xs">{t('references.warnings.more', { count: duplicates.length - shown.length })}</li> : null}
          </ul>
        </div>
      ) : null}
      {caseDuplicates.length > 0 ? (
        <div data-slot="zotero-case-duplicates" data-count={caseDuplicates.length} className="flex min-w-0 flex-col gap-1">
          <p>{t('references.warnings.caseDuplicates', { count: caseDuplicates.length })}</p>
          <ul aria-label={t('references.warnings.caseDuplicatesList')} className="flex min-w-0 flex-wrap gap-1">
            {groups.map((spellings) => (
              <li key={spellings.join('\u0000')} className="max-w-full truncate rounded-sm border bg-background px-1.5 py-0.5 font-mono text-xs">
                {spellings.join(' · ')}
              </li>
            ))}
            {caseDuplicates.length > groups.length ? <li className="px-1 py-0.5 text-xs">{t('references.warnings.more', { count: caseDuplicates.length - groups.length })}</li> : null}
          </ul>
        </div>
      ) : null}
      {generatedLooking > 0 ? (
        <p data-slot="zotero-generated" data-count={generatedLooking}>
          {t('references.warnings.generated', { count: generatedLooking })}
        </p>
      ) : null}
    </section>
  );
}
