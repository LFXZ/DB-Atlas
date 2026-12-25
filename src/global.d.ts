import type { DbxApi } from '../shared/api';

declare global {
  interface Window {
    dbx: DbxApi;
  }
}

export {};
