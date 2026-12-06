/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Origin of the assistant service, without `/api`. Empty means same-origin. */
  readonly VITE_API_BASE?: string;
}
