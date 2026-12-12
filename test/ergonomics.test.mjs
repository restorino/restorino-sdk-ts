// SPDX-License-Identifier: LicenseRef-Proprietary
// Copyright (c) 2026 Restorino (https://restorino.com). All rights reserved.
/**
 * Ergonomics regressions: pagination params, slug→UUID resolution for the
 * UUID-only endpoints, local guards, and the deliberate `/templates` denial.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { RestorinoClient } from '../dist/index.js';

const BASE = 'https://api.restorino.com';
const RESTAURANT_UUID = '9b2f5f2a-1c3d-4e5f-8a9b-0c1d2e3f4a5b';
const TABLE_UUID = '3c7d1e2f-4a5b-4c6d-8e9f-0a1b2c3d4e5f';

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
    text: async () => JSON.stringify(body)
  };
}

function capture(handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method ?? 'GET' });
    return handler(String(url), options, calls.length);
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

function client(restaurantId = RESTAURANT_UUID) {
  return new RestorinoClient({ baseUrl: BASE, restaurantId, storageType: 'memory' });
}

test('Ergonomics: search forwards page/size to the pageable endpoint', async () => {
  const { calls, restore } = capture(() =>
    jsonResponse({ content: [], totalElements: 0, totalPages: 0, size: 5, number: 1, first: false, last: true, empty: true })
  );

  try {
    await client().vitrine.search({ city: 'Paris' }, { page: 1, size: 5 });
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /page=1/);
    assert.match(calls[0].url, /size=5/);
  } finally {
    restore();
  }
});

test('Ergonomics: getPopular forwards limit/city', async () => {
  const { calls, restore } = capture(() => jsonResponse([]));

  try {
    await client().vitrine.getPopular({ limit: 6, city: 'Lyon' });
    assert.match(calls[0].url, /limit=6/);
    assert.match(calls[0].url, /city=Lyon/);
  } finally {
    restore();
  }
});

test('Ergonomics: getReviews resolves a slug to the restaurant UUID first', async () => {
  const { calls, restore } = capture((url) => {
    if (url.includes('/reviews')) {
      return jsonResponse({
        restaurantId: RESTAURANT_UUID,
        totalReviews: 0,
        averageRating: null,
        reviews: [],
        totalPages: 0,
        currentPage: 0
      });
    }
    return jsonResponse({ restaurantId: RESTAURANT_UUID, name: 'Bella Vita' });
  });

  try {
    const reviews = await client('bella-vita').vitrine.getReviews();

    assert.equal(calls.length, 2, 'one lookup then one reviews call');
    assert.match(calls[0].url, /\/api\/public\/restaurants\/bella-vita$/);
    assert.match(calls[1].url, new RegExp(`/api/public/restaurants/${RESTAURANT_UUID}/reviews`));
    assert.equal(reviews.averageRating, null);
  } finally {
    restore();
  }
});

test('Ergonomics: getReviews with a UUID makes a single call', async () => {
  const { calls, restore } = capture(() =>
    jsonResponse({ restaurantId: RESTAURANT_UUID, totalReviews: 0, averageRating: null, reviews: [], totalPages: 0, currentPage: 0 })
  );

  try {
    await client().vitrine.getReviews();
    assert.equal(calls.length, 1);
  } finally {
    restore();
  }
});

test('Ergonomics: stageCart fails locally without a contact', async () => {
  const { calls, restore } = capture(() => jsonResponse({}));

  try {
    await assert.rejects(client().orders.stageCart({ items: [] }), (err) => {
      assert.equal(err.error, 'MISSING_CONTACT');
      return true;
    });
    assert.equal(calls.length, 0, 'no request is sent');
  } finally {
    restore();
  }
});

test('Ergonomics: restoreCart fails locally without a recovery token', async () => {
  const { calls, restore } = capture(() => jsonResponse({}));

  try {
    await assert.rejects(client().orders.restoreCart(''), (err) => {
      assert.equal(err.error, 'MISSING_RECOVERY_TOKEN');
      return true;
    });
    assert.equal(calls.length, 0);
  } finally {
    restore();
  }
});

test('Ergonomics: getTableInfo success path returns the table payload', async () => {
  const { calls, restore } = capture(() =>
    jsonResponse({ tableId: TABLE_UUID, tableNumber: 12, isActive: true })
  );

  try {
    const table = await client().tables.getTableInfo(TABLE_UUID);
    assert.equal(table.tableNumber, 12);
    assert.match(calls[0].url, new RegExp(`/tables/${TABLE_UUID}$`));
  } finally {
    restore();
  }
});

test('Scope: the public template catalogue stays outside the SDK surface', async () => {
  const { calls, restore } = capture(() => jsonResponse([]));

  try {
    await assert.rejects(client().http.request('/api/vitrine/templates'), (err) => {
      assert.equal(err.status, 403);
      assert.equal(err.error, 'OUT_OF_SCOPE_ENDPOINT');
      return true;
    });
    assert.equal(calls.length, 0, 'the guard rejects before any network call');
  } finally {
    restore();
  }
});
