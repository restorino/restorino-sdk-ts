// SPDX-License-Identifier: LicenseRef-Proprietary
// Copyright (c) 2026 Restorino (https://restorino.com). All rights reserved.
/**
 * Optional live integration smoke test.
 *
 * Set RESTORINO_LIVE_URL and RESTORINO_LIVE_RESTAURANT_ID to run read-only
 * public storefront calls against a local or staging backend. Never point this
 * at production customer data; the test performs only anonymous GETs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { RestorinoClient } from '../dist/index.js';

const liveUrl = process.env.RESTORINO_LIVE_URL;
const restaurantId = process.env.RESTORINO_LIVE_RESTAURANT_ID;
const skip = !liveUrl || !restaurantId
  ? 'set RESTORINO_LIVE_URL and RESTORINO_LIVE_RESTAURANT_ID to run live read-only checks'
  : false;

test('Integration: public storefront reads against a live backend', { skip }, async () => {
  const client = new RestorinoClient({
    baseUrl: liveUrl,
    restaurantId,
    storageType: 'memory',
    timeoutMs: 10000
  });

  const [restaurant, status, menu, schemaOrg, reviews, stats, popular] = await Promise.all([
    client.vitrine.getRestaurant(),
    client.vitrine.getStatus(),
    client.vitrine.getMenu(),
    client.vitrine.getSchemaOrg(),
    client.vitrine.getReviews(),
    client.vitrine.getLiveStats(),
    client.vitrine.getPopular({ limit: 1 })
  ]);

  assert.equal(restaurant.restaurantId, restaurantId);
  assert.equal(typeof status.isOpen, 'boolean');
  assert.ok(Array.isArray(menu.categories));
  assert.equal(typeof schemaOrg, 'object');
  assert.ok(Array.isArray(reviews.reviews));
  assert.equal(typeof stats.count, 'number');
  assert.ok(Array.isArray(popular));
});
