// The same values taken as options from the composition, and look-alikes that are not the
// build's or the process's environment.
interface Options {
  sourceRepositoryUrl: string | null;
  env: Record<string, string>;
}
export function sources(options: Options, meta: { env: string }): string[] {
  return [options.sourceRepositoryUrl ?? '', options.env['PORT'] ?? '', meta.env, import.meta.url];
}
