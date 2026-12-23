// SPDX-License-Identifier: LicenseRef-Proprietary
// Copyright (c) 2026 Restorino (https://restorino.com). All rights reserved.
/**
 * Canonical UUID shape accepted by the backend.
 *
 * PostgreSQL stores UUIDs in canonical 8-4-4-4-12 hexadecimal form regardless
 * of the RFC 4122 version/variant nibbles. Seeded/demo identifiers such as
 * `11111111-1111-1111-1111-111111111111` and UUIDv7 values are valid backend
 * identifiers, so the SDK must not restrict them to RFC 4122 v1–v5 / variant
 * `8-B` patterns.
 */
export const CANONICAL_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * True when `value` is a canonical 8-4-4-4-12 UUID string.
 */
export function isCanonicalUuid(value: unknown): value is string {
  return typeof value === 'string' && CANONICAL_UUID_PATTERN.test(value.trim());
}

/**
 * Returns the trimmed UUID when canonical, otherwise `null`.
 */
export function normalizeUuid(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return CANONICAL_UUID_PATTERN.test(trimmed) ? trimmed : null;
}
