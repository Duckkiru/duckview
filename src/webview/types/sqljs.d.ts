// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

declare module 'sql.js' {
  interface SqlJsInitOptions {
    locateFile?: (file: string, prefix?: string) => string;
  }
  interface SqlJsStatic {
    Database: new (data?: ArrayLike<number> | Uint8Array | null) => {
      run(sql: string, params?: unknown[]): void;
      exec(sql: string): Array<{ columns: string[]; values: unknown[][] }>;
      export(): Uint8Array;
      close(): void;
    };
  }
  function initSqlJs(config?: SqlJsInitOptions): Promise<SqlJsStatic>;
  export default initSqlJs;
}
