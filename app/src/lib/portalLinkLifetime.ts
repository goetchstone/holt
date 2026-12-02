// /app/src/lib/portalLinkLifetime.ts
//
// How long a link to an order works once it is sent to a customer
// (AppSettings.portalTokenTtlHours). Its own file so the Settings screen can show
// the same numbers the server signs and checks with (lib/portalToken.ts,
// lib/appSettings.ts): no copy of either number lives anywhere else.

/**
 * Lifetime when the deployment has not set AppSettings.portalTokenTtlHours.
 * These links are not revocable, so they expire quickly (it was 7 days).
 */
export const DEFAULT_PORTAL_TOKEN_TTL_HOURS = 48;

/** Upper bound on an order-portal link's lifetime: those links are not
 * revocable, so the setting may shorten the window but never stretch it past
 * the 7 days it was fixed at before SEC-08. */
export const PORTAL_TOKEN_TTL_MAX_HOURS = 168;
