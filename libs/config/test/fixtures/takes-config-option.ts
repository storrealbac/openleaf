interface Options {
  sourceRepositoryUrl: string | null;
  env: Record<string, string>;
}
export function sources(options: Options, meta: { env: string }): string[] {
  return [options.sourceRepositoryUrl ?? '', options.env['PORT'] ?? '', meta.env, import.meta.url];
}
