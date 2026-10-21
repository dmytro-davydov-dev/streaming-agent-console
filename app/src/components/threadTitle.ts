/**
 * Sidebar titles read `[account-domain] Title`. Nothing the service sends names
 * the account (ThreadDto has no such field), so the domain is configured with
 * VITE_ACCOUNT_DOMAIN until a real source exists — see README.
 */
export const ACCOUNT_DOMAIN: string = import.meta.env.VITE_ACCOUNT_DOMAIN || "unknown-account";

export function formatThreadTitle(title: string, domain: string = ACCOUNT_DOMAIN): string {
  return `[${domain}] ${title}`;
}
