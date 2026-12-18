import type { JiaoyueApi } from '../../shared/types';

declare global {
  interface Window {
    jiaoyue: JiaoyueApi;
  }
}

export {};
