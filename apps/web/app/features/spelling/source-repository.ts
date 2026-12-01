import { BUILD_CONFIG, ConfigError, reportConfigError } from '../../config';

function sourceRepositoryUrl(): string | null {
  const value = BUILD_CONFIG.sourceRepositoryUrl;
  if (!(value instanceof ConfigError)) return value;
  reportConfigError(value);
  return null;
}

export const SOURCE_REPOSITORY_URL: string | null = sourceRepositoryUrl();
