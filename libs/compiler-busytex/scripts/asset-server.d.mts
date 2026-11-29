export declare const DEFAULT_ROOT: string;
export declare const DEFAULT_PORT: number;
export declare function assetsRoot(): string;
export declare function startAssetServer(options?: {
  port?: number;
  root?: string;
  host?: string;
}): Promise<{ url: string; close: () => Promise<void> }>;
