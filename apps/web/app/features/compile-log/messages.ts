import { readUnencodable } from '@core/application';
import type { Diagnostic, TextEncoding } from '@core/domain';
import { useT } from '@lib/i18n';
import { useCallback } from 'react';

const ENCODING_NAMES: Record<TextEncoding, string> = { 'utf-8': 'UTF-8', 'windows-1252': 'Windows-1252' };

export function useDiagnosticMessage(): (d: Diagnostic) => string {
  const t = useT('compile');
  return useCallback(
    (d: Diagnostic) => {
      const unencodable = readUnencodable(d.message);
      if (unencodable === null) return d.message;
      return t('log.unencodable', { count: unencodable.count, encoding: ENCODING_NAMES[unencodable.encoding] });
    },
    [t],
  );
}
