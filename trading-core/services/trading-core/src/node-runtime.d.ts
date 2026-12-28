declare module 'node:crypto' {
  export function randomUUID(): string;
  interface Hash {
    update(value: Uint8Array | string): Hash;
    digest(encoding: 'hex'): string;
  }
  export function createHash(algorithm: string): Hash;
}

declare module 'node:fs' {
  export const constants: Readonly<{
    O_RDONLY: number;
    O_DIRECTORY?: number;
    O_WRONLY: number;
    O_CREAT: number;
    O_APPEND: number;
    O_EXCL: number;
    O_NOFOLLOW?: number;
  }>;
}

declare module 'node:fs/promises' {
  export interface Stats {
    mode: number;
    size: number;
    isDirectory(): boolean;
    isFile(): boolean;
    isSymbolicLink(): boolean;
  }
  export interface Dirent {
    name: string;
    isFile(): boolean;
    isSymbolicLink(): boolean;
  }
  export interface FileHandle {
    readFile(): Promise<Uint8Array>;
    stat(): Promise<Stats>;
    writeFile(value: string | Uint8Array, options?: { encoding?: string }): Promise<void>;
    sync(): Promise<void>;
    close(): Promise<void>;
  }
  export function lstat(target: string): Promise<Stats>;
  export function mkdir(target: string, options?: { mode?: number }): Promise<void>;
  export function open(target: string, flags: number, mode?: number): Promise<FileHandle>;
  export function readFile(target: string): Promise<Uint8Array>;
  export function readdir(target: string): Promise<string[]>;
  export function readdir(target: string, options: { withFileTypes: true }): Promise<Dirent[]>;
  export function realpath(target: string): Promise<string>;
  export function rename(source: string, target: string): Promise<void>;
  export function link(source: string, target: string): Promise<void>;
  export function unlink(target: string): Promise<void>;
  export function stat(target: string): Promise<Stats>;
}

declare module 'node:path' {
  const path: Readonly<{
    sep: string;
    isAbsolute(value: string): boolean;
    join(...parts: string[]): string;
    relative(from: string, to: string): string;
    resolve(...parts: string[]): string;
  }>;
  export default path;
}

declare namespace NodeJS {
  interface ErrnoException extends Error { code?: string; }
}

declare const Buffer: Readonly<{
  byteLength(value: string): number;
  from(value: string, encoding?: string): Uint8Array;
}>;

declare const process: {
  argv: string[];
  env: Record<string, string | undefined>;
  exitCode?: number;
  memoryUsage(): { rss: number };
  once(event: 'SIGINT' | 'SIGTERM', listener: () => void): void;
  stderr: { write(value: string): void };
  stdout: { write(value: string): void };
};
