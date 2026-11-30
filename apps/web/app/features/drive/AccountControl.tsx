import type { AuthPort } from '@core/application';
import { useT } from '@lib/i18n';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@lib/ui';
import { CircleAlert, CircleUserRound, LoaderCircle, LogIn, LogOut } from 'lucide-react';
import { toast } from 'sonner';
import { useOptionalServices } from '../../composition/services';
import { prepareSignIn, signInFromClick, useAuthState } from './hooks';

/** The Google account control of the header. Renders nothing when Drive is not configured. */
export function AccountControl() {
  const services = useOptionalServices();
  if (!services?.drive) return null;
  return <AccountMenu auth={services.app.auth} />;
}

/** Sign in, the signed-in account's address, sign out. */
export function AccountMenu({ auth }: { auth: AuthPort }) {
  const t = useT();
  const state = useAuthState(auth);
  // Straight from the click: the sign-in window may open only inside the gesture.
  const signIn = () => {
    signInFromClick(auth).catch(() => toast.error(t('account.signInFailed')));
  };

  if (state.status === 'signed-out') {
    return (
      <Button variant="outline" size="sm" onClick={signIn} {...prepareSignIn(auth)} data-slot="account" data-status="signed-out" className="shrink-0">
        <LogIn aria-hidden />
        {t('account.signIn')}
      </Button>
    );
  }
  if (state.status === 'signing-in') {
    return (
      <Button variant="outline" size="sm" disabled data-slot="account" data-status="signing-in" className="shrink-0">
        <LoaderCircle className="animate-spin" aria-hidden />
        {t('account.signingIn')}
      </Button>
    );
  }

  const { account } = state;
  const expired = state.status === 'expired';
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            data-slot="account"
            data-status={state.status}
            aria-label={expired ? t('account.menuExpired', { email: account.email }) : t('account.menu', { email: account.email })}
            className="min-w-0 shrink"
          />
        }
      >
        {expired ? <CircleAlert className="text-destructive" aria-hidden /> : <CircleUserRound aria-hidden />}
        {/* The address is the name of the control; below sm only the icon is shown. */}
        <span className="hidden max-w-48 truncate sm:inline">{account.email}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56 max-w-80">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex flex-col gap-0.5">
            <span className="text-foreground">{t('account.signedInAs')}</span>
            {account.name ? <span className="truncate text-sm font-medium text-foreground">{account.name}</span> : null}
            <span className="truncate">{account.email}</span>
            {expired ? <span className="text-destructive">{t('account.expired')}</span> : null}
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        {expired ? (
          <DropdownMenuItem onClick={signIn} {...prepareSignIn(auth)}>
            <LogIn aria-hidden />
            {t('account.signInAgain')}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onClick={() => void auth.signOut()}>
          <LogOut aria-hidden />
          {t('account.signOut')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
