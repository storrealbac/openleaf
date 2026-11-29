import { useT } from '@lib/i18n';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@lib/ui';
import { Monitor, Moon, Sun } from 'lucide-react';
import { useTheme, useThemeStore, type ThemeChoice } from '../../state/theme';

const CHOICES: readonly ThemeChoice[] = ['light', 'dark', 'system'];

/** Light, dark or the system's theme. */
export function ThemeMenu() {
  const t = useT();
  const theme = useTheme();
  const choice = useThemeStore((s) => s.choice);
  const setChoice = useThemeStore((s) => s.setChoice);
  const Icon = theme === 'dark' ? Moon : Sun;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="icon-sm" aria-label={t('theme.label')} title={t('theme.label')} />}
      >
        <Icon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44">
        <DropdownMenuRadioGroup
          value={choice}
          onValueChange={(value: unknown) => {
            if (value === 'light' || value === 'dark' || value === 'system') setChoice(value);
          }}
        >
          {CHOICES.map((c) => (
            <DropdownMenuRadioItem key={c} value={c}>
              {c === 'light' ? <Sun aria-hidden /> : c === 'dark' ? <Moon aria-hidden /> : <Monitor aria-hidden />}
              {t(`theme.${c}`)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
