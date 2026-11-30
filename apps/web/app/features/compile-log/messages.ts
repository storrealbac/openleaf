import { isEngineReplacedMessage, readUnencodable } from '@core/application';
import type { Diagnostic, TextEncoding } from '@core/domain';
import { useT } from '@lib/i18n';
import { useCallback } from 'react';

/** Encodings by their usual names (proper names, the same in every language). */
const ENCODING_NAMES: Record<TextEncoding, string> = { 'utf-8': 'UTF-8', 'windows-1252': 'Windows-1252' };

/**
 * A diagnostic's message as the user reads it: LaTeX's own messages as they
 * are, the messages the app itself writes (characters a file's encoding cannot
 * hold, a project that asks for LuaLaTeX compiled with XeLaTeX) translated.
 */
export function useDiagnosticMessage(): (d: Diagnostic) => string {
  const t = useT('compile');
  return useCallback(
    (d: Diagnostic) => {
      if (isEngineReplacedMessage(d.message)) return t('log.engineReplaced');
      const unencodable = readUnencodable(d.message);
      if (unencodable === null) return d.message;
      return t('log.unencodable', { count: unencodable.count, encoding: ENCODING_NAMES[unencodable.encoding] });
    },
    [t],
  );
}
