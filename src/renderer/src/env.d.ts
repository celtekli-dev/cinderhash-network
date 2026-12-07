/// <reference types="vite/client" />
import type { CinderhashApi } from "@shared/ipc";

declare global {
  interface Window {
    cinderhash: CinderhashApi;
  }
}
export {};
