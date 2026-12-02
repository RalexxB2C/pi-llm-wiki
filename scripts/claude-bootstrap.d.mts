export interface RuntimeStatus {
  data: string;
  entry: string;
  distDir: string;
  ready: boolean;
  compiled: boolean;
}

export interface RuntimeManifest {
  name: string;
  private: true;
  type: "module";
  dependencies: Record<string, string>;
  optionalDependencies: Record<string, string>;
}

export function pluginRoot(): string;
export function dataDir(): string;
export function runtimeManifest(root?: string): RuntimeManifest;
export function runtimeStatus(root?: string, data?: string): RuntimeStatus;
export function startBackgroundInstall(root?: string, data?: string): void;
export function waitForRuntime(options?: {
  root?: string;
  data?: string;
  timeoutMs?: number;
  startGraceMs?: number;
}): Promise<RuntimeStatus>;
export function ensureRuntime(options?: {
  root?: string;
  data?: string;
  timeoutMs?: number;
}): Promise<RuntimeStatus>;
