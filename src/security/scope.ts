// SPDX-License-Identifier: LicenseRef-Proprietary
// Copyright (c) 2026 Restorino (https://restorino.com). All rights reserved.
/**
 * Storefront scope guard.
 *
 * This SDK is published for **public storefronts and the customer account
 * area only**. It must never reach backoffice, POS, staff, driver, support or
 * administrative endpoints — not even through the generic
 * `client.http.request()` escape hatch.
 *
 * The allowlist is intentionally written as prefixes, so adding a new public
 * storefront endpoint requires no SDK change, while any new privileged
 * `/api/...` surface is denied by default (fail closed).
 */

/** Prefixes owned by the storefront / customer space. */
const ALLOWED_PREFIXES: readonly string[] = ['/api/public/', '/api/auth/customers/', '/api/customers/'];

/** Exact paths that do not fit a prefix above. */
const ALLOWED_EXACT: ReadonlySet<string> = new Set([
  '/api/auth/refresh',
  '/api/vitrine/resolve-domain',
  '/api/notifications/customers/my-inbox',
  '/api/notifications/customers/my-inbox/unread-count',
  '/api/notifications/customers/my-inbox/read-all'
]);

/** Public vitrine reads: `/api/vitrine/{tenant}/public` and `/schema.json`. */
const ALLOWED_VITRINE_READ = /^\/api\/vitrine\/[^/]+\/(public|schema\.json)$/;

/** Customer-owned notification mutation (mark one as read). */
const ALLOWED_NOTIFICATION_READ = /^\/api\/notifications\/customers\/my-inbox\/[^/]+\/read$/;

/** Narrow public storefront reads added for live stats, upsell, hours and external reviews. */
const ALLOWED_PUBLIC_EXTENSIONS: readonly RegExp[] = [
  /^\/api\/menu\/restaurant\/[^/]+\/(live-stats|products\/live-stats)$/,
  /^\/api\/menu\/restaurant\/[^/]+\/products\/[^/]+\/related$/,
  /^\/api\/restaurant-hours\/[^/]+\/(business-hours\/public|special-hours\/public|status)$/,
  /^\/api\/v1\/reviews\/external\/public\/[^/]+$/
];

/** Profondeur maximale de décodage avant refus (fail closed). */
const MAX_DECODE_DEPTH = 8;

/**
 * Collapses `.` / `..` segments, duplicate slashes, backslashes and any
 * query/fragment. Used before matching so `/api/public/../admin/x`
 * cannot slip past a prefix test.
 */
export function normalizeEndpointPath(endpoint: string): string {
  const withoutQuery = String(endpoint ?? '')
    .split('?')[0]
    .split('#')[0]
    .replace(/\\/g, '/')
    .replace(/[\r\n\x00-\x1F\x7F\u2028\u2029]/g, '');

  const segments: string[] = [];
  for (const segment of withoutQuery.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      segments.pop();
      continue;
    }
    segments.push(segment);
  }

  return `/${segments.join('/')}`;
}

/**
 * True when `endpoint` belongs to the storefront / customer surface.
 */
export function isStorefrontEndpoint(endpoint: string): boolean {
  const rawPath = String(endpoint ?? '')
    .split('?')[0]
    .split('#')[0];

  // `;` ouvre les paramètres de matrice (`/api/public/..;/admin`) que certains
  // conteneurs normalisent en traversée. Aucun endpoint du SDK n'en utilise.
  if (rawPath.includes(';')) return false;

  // Décodage récursif borné contre l'encodage imbriqué (%2e, %252e, %25252e…).
  // Rejette tout séparateur (%2F, %5C), point (%2E) ou null byte (%00) à
  // n'importe quel niveau. L'ancienne boucle plafonnée à 3 tours laissait
  // passer 5 niveaux d'encodage : la borne est désormais explicite et tout
  // reste d'encodage au-delà est refusé (fail closed).
  let current = rawPath;
  for (let depth = 0; ; depth++) {
    if (/%2f|%5c|%00|%2e/i.test(current)) return false;

    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return false; // Séquence pourcent malformée rejetée fail-closed
    }

    if (decoded === current) break;
    if (depth >= MAX_DECODE_DEPTH) return false;
    current = decoded;
  }

  // `;` (paramètres de matrice) : `..;` n'est pas un segment `..` pour ce garde,
  // mais certains proxys le normalisent en `..`. Refus fail-closed.
  if (current.includes(';')) return false;

  const path = normalizeEndpointPath(endpoint);

  if (ALLOWED_EXACT.has(path)) return true;
  if (ALLOWED_VITRINE_READ.test(path)) return true;
  if (ALLOWED_NOTIFICATION_READ.test(path)) return true;
  if (ALLOWED_PUBLIC_EXTENSIONS.some((pattern) => pattern.test(path))) return true;

  return ALLOWED_PREFIXES.some((prefix) => path === prefix.slice(0, -1) || path.startsWith(prefix));
}
