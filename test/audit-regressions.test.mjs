// SPDX-License-Identifier: LicenseRef-Proprietary
// Copyright (c) 2026 Restorino (https://restorino.com). All rights reserved.
/**
 * Regression tests for the SDK-TS audit findings (SDK-001…SDK-020).
 * Each case pins a defect that was reproduced during the read-only audit.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RestorinoClient,
  RestorinoApiError,
  LiveAgentSession,
  createServerClient,
  isStorefrontEndpoint
} from '../dist/index.js';

const BASE = 'https://api.restorino.com';
const RESTAURANT_UUID = '9b2f5f2a-1c3d-4e5f-8a9b-0c1d2e3f4a5b';
const SEEDED_UUID = '11111111-1111-1111-1111-111111111111';
const UUID_V7 = '01890a58-4c2b-7cc3-8d3e-5f6a7b8c9d0e';
const TABLE_UUID = '3c7d1e2f-4a5b-4c6d-8e9f-0a1b2c3d4e5f';

function jsonResponse(body, status = 200, headers = {}) {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    headers: new Headers({ 'content-type': 'application/json', ...headers }),
    json: async () => body,
    text: async () => text,
    blob: async () => new Blob([text], { type: 'application/json' }),
    arrayBuffer: async () => new TextEncoder().encode(text).buffer
  };
}

function client(overrides = {}) {
  return new RestorinoClient({
    baseUrl: BASE,
    restaurantId: RESTAURANT_UUID,
    storageType: 'memory',
    ...overrides
  });
}

test('Audit SDK-003: seeded UUIDs and UUIDv7 reach the endpoint without slug lookup or local 404', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), headers: options.headers });
    return jsonResponse({
      restaurantId: SEEDED_UUID,
      totalReviews: 0,
      averageRating: null,
      reviews: [],
      totalPages: 0,
      currentPage: 0
    });
  };

  try {
    const seeded = client({
      restaurantId: SEEDED_UUID,
      tenantId: SEEDED_UUID
    });
    await seeded.vitrine.getReviews();
    assert.equal(calls.length, 1, 'seeded UUID must not trigger a slug lookup');
    assert.match(calls[0].url, new RegExp(`/api/public/restaurants/${SEEDED_UUID}/reviews(\\?|$)`));
    assert.equal(calls[0].headers['x-restaurant-id'], SEEDED_UUID);
    assert.equal(calls[0].headers['x-tenant-id'], SEEDED_UUID);

    const v7 = client({ restaurantId: UUID_V7 });
    await v7.vitrine.getReviews();
    assert.equal(calls.length, 2);
    assert.match(calls[1].url, new RegExp(`/api/public/restaurants/${UUID_V7}/reviews(\\?|$)`));

    await v7.vitrine.getTestimonials();
    await v7.loyalty.getGoogleReviewInfo();
    await v7.tables.getTableInfo(TABLE_UUID);
    assert.equal(calls.length, 5);
    assert.match(calls[3].url, new RegExp(`/api/public/restaurants/${UUID_V7}/google-review-info$`));
    assert.match(calls[4].url, new RegExp(`/api/public/restaurants/${UUID_V7}/tables/${TABLE_UUID}$`));
  } finally {
    globalThis.fetch = original;
  }
});

test('Audit SDK-003/018: slug resolution is cached and accepts a backend-returned identifier', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (url.endsWith('/api/public/restaurants/bella-vita')) {
      return jsonResponse({ restaurantId: 'legacy-restaurant-1', name: 'Bella Vita' });
    }
    return jsonResponse({
      restaurantId: 'legacy-restaurant-1',
      totalReviews: 0,
      averageRating: null,
      reviews: [],
      totalPages: 0,
      currentPage: 0
    });
  };

  try {
    const c = client({ restaurantId: 'bella-vita' });
    await c.vitrine.getReviews();
    assert.equal(calls.length, 2, 'first call resolves slug once then queries reviews');
    await c.vitrine.getReviews();
    assert.equal(calls.length, 3, 'second call must reuse the cached resolution');
    assert.match(calls[2], /reviews/);
  } finally {
    globalThis.fetch = original;
  }
});

test('Audit SDK-005: order items forward sizeId and accept product sizes with ids', async () => {
  const original = globalThis.fetch;
  let capturedBody = null;
  globalThis.fetch = async (_url, options) => {
    capturedBody = JSON.parse(options.body);
    return jsonResponse({ id: 'order-1' });
  };

  try {
    const c = client();
    await c.orders.placeOrder({
      customerName: 'A',
      customerEmail: 'a@example.com',
      customerPhone: '+33612345678',
      deliveryMethod: 'takeout',
      paymentMethod: 'card',
      termsAccepted: true,
      items: [
        {
          productId: 'p1',
          productName: 'Pizza',
          quantity: 1,
          unitPrice: 10,
          totalPrice: 10,
          sizeId: 'large-size-id'
        }
      ]
    });
    assert.equal(capturedBody.items[0].sizeId, 'large-size-id');
  } finally {
    globalThis.fetch = original;
  }
});

test('Audit SDK-006: LiveAgentSession.sendAudio sends only the Uint8Array view', () => {
  const originalWebSocket = globalThis.WebSocket;
  class FakeWebSocket {
    static OPEN = 1;
    static last = null;
    constructor(url) {
      this.url = url;
      this.readyState = FakeWebSocket.OPEN;
      this.sent = [];
      FakeWebSocket.last = this;
    }
    send(data) {
      this.sent.push(data);
    }
    close() {}
  }
  globalThis.WebSocket = FakeWebSocket;

  try {
    const session = new LiveAgentSession({ restaurantSlug: 'test' }, 'wss://api.test/ws');
    const backing = new Uint8Array([9, 9, 1, 2, 3, 9, 9]);
    session.sendAudio(backing.subarray(2, 5));

    const sent = FakeWebSocket.last.sent[0];
    assert.ok(sent instanceof ArrayBuffer, 'audio frame must be an ArrayBuffer');
    assert.deepEqual([...new Uint8Array(sent)], [1, 2, 3]);
  } finally {
    globalThis.WebSocket = originalWebSocket;
  }
});

test('Audit SDK-007: timeout stays armed while the response body is reading', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, options) => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: () =>
      new Promise((_resolve, reject) => {
        options.signal.addEventListener(
          'abort',
          () => {
            const error = new Error('body aborted');
            error.name = 'AbortError';
            reject(error);
          },
          { once: true }
        );
      })
  });

  try {
    await assert.rejects(
      client().http.request('/api/public/restaurants/x/status', { timeoutMs: 25 }),
      (err) => {
        assert.ok(err instanceof RestorinoApiError);
        assert.equal(err.status, 408);
        assert.equal(err.error, 'REQUEST_TIMEOUT');
        assert.equal(err.code, 'REQUEST_TIMEOUT');
        return true;
      }
    );
  } finally {
    globalThis.fetch = original;
  }
});

test('Audit SDK-007: caller abort during response body raises REQUEST_ABORTED', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, options) => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: () =>
      new Promise((_resolve, reject) => {
        options.signal.addEventListener(
          'abort',
          () => {
            const error = new Error('caller aborted');
            error.name = 'AbortError';
            reject(error);
          },
          { once: true }
        );
      })
  });

  try {
    const controller = new AbortController();
    const pending = client().http.request('/api/public/restaurants/x/status', {
      timeoutMs: 1000,
      signal: controller.signal
    });
    setTimeout(() => controller.abort(), 15);
    await assert.rejects(pending, (err) => {
      assert.ok(err instanceof RestorinoApiError);
      assert.equal(err.status, 0);
      assert.equal(err.error, 'REQUEST_ABORTED');
      return true;
    });
  } finally {
    globalThis.fetch = original;
  }
});

test('Audit SDK-007: invalid JSON on 2xx is wrapped as INVALID_RESPONSE, not raw SyntaxError', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => '{"broken":'
  });

  try {
    await assert.rejects(
      client().http.request('/api/public/restaurants/x/status'),
      (err) => {
        assert.ok(err instanceof RestorinoApiError);
        assert.equal(err.status, 200);
        assert.equal(err.code, 'INVALID_RESPONSE');
        assert.equal(err.retryable, false);
        assert.match(String(err.raw), /\{"broken":/);
        return true;
      }
    );
  } finally {
    globalThis.fetch = original;
  }
});

test('Audit SDK-007/011: an error body timeout still maps to 408 REQUEST_TIMEOUT', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, options) => ({
    ok: false,
    status: 503,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: () =>
      new Promise((_resolve, reject) => {
        options.signal.addEventListener(
          'abort',
          () => {
            const error = new Error('error body aborted');
            error.name = 'AbortError';
            reject(error);
          },
          { once: true }
        );
      })
  });

  try {
    await assert.rejects(
      client().http.request('/api/public/restaurants/x/status', { timeoutMs: 25 }),
      (err) => {
        assert.ok(err instanceof RestorinoApiError);
        assert.equal(err.status, 408);
        assert.equal(err.code, 'REQUEST_TIMEOUT');
        return true;
      }
    );
  } finally {
    globalThis.fetch = original;
  }
});

test('Audit SDK-011: {code,message} and Error-Message headers are normalized with retryable', async () => {
  const original = globalThis.fetch;
  let mode = 'body';
  globalThis.fetch = async () => {
    if (mode === 'body') {
      return jsonResponse({ code: 'ORDER_VALIDATION_FAILED', message: 'Plat invalide', field: 'items' }, 400);
    }
    if (mode === 'header') {
      return {
        ok: false,
        status: 429,
        headers: new Headers({ 'error-code': 'RATE_LIMITED', 'error-message': 'Trop de requêtes', 'retry-after': '2' }),
        text: async () => ''
      };
    }
    return jsonResponse({ code: 'UPSTREAM_UNAVAILABLE', message: 'Indisponible' }, 503);
  };

  try {
    const c = client();
    await assert.rejects(
      c.http.request('/api/public/restaurants/x/orders', { method: 'POST', body: {} }),
      (err) => {
        assert.ok(err instanceof RestorinoApiError);
        assert.equal(err.status, 400);
        assert.equal(err.error, 'ORDER_VALIDATION_FAILED');
        assert.equal(err.code, 'ORDER_VALIDATION_FAILED');
        assert.equal(err.message, 'Plat invalide');
        assert.equal(err.field, 'items');
        assert.equal(err.retryable, false);
        return true;
      }
    );

    mode = 'header';
    await assert.rejects(
      c.http.request('/api/public/restaurants/x/status'),
      (err) => {
        assert.equal(err.error, 'RATE_LIMITED');
        assert.equal(err.message, 'Trop de requêtes');
        assert.equal(err.field, undefined);
        assert.equal(err.retryable, true);
        assert.equal(err.retryAfterMs, 2000);
        return true;
      }
    );

    mode = '503';
    await assert.rejects(
      c.http.request('/api/public/restaurants/x/status', { retries: 0 }),
      (err) => {
        assert.equal(err.code, 'UPSTREAM_UNAVAILABLE');
        assert.equal(err.retryable, true);
        return true;
      }
    );
  } finally {
    globalThis.fetch = original;
  }
});

test('Audit SDK-010: persisted storage keys are isolated per tenant/restaurant', () => {
  const store = {};
  globalThis.window = {};
  globalThis.localStorage = {
    getItem: (key) => store[key] ?? null,
    setItem: (key, value) => {
      store[key] = String(value);
    },
    removeItem: (key) => {
      delete store[key];
    }
  };

  try {
    const a = client({
      tenantId: 'tenant-a',
      storageType: 'localStorage'
    });
    const b = client({
      tenantId: 'tenant-b',
      storageType: 'localStorage'
    });
    a.http.setAuthTokens('access-a', 'refresh-a');
    b.http.setAuthTokens('access-b', 'refresh-b');

    const keys = Object.keys(store).sort();
    assert.equal(keys.length, 4, 'each client must write its own scoped keys');
    assert.notDeepEqual(keys.filter((k) => k.includes('token')).length, 0);
    assert.ok(keys.some((k) => k.includes('tenant-a')));
    assert.ok(keys.some((k) => k.includes('tenant-b')));
    assert.equal(a.http.getToken(), 'access-a');
    assert.equal(b.http.getToken(), 'access-b');
    assert.notEqual(a.http.getToken(), b.http.getToken());
  } finally {
    delete globalThis.window;
    delete globalThis.localStorage;
  }
});

test('Audit SDK-009: createServerClient forwards incoming cookies/CSRF and isolates state', async () => {
  const original = globalThis.fetch;
  let capturedHeaders = null;
  globalThis.fetch = async (_url, options) => {
    capturedHeaders = options.headers;
    return jsonResponse({});
  };

  try {
    const c1 = createServerClient({
      baseUrl: BASE,
      restaurantId: RESTAURANT_UUID,
      cookieHeader: 'customer_token=abc; XSRF-TOKEN=cookie-csrf',
      csrfToken: 'explicit-csrf',
      storageType: 'localStorage'
    });
    const c2 = createServerClient({
      baseUrl: BASE,
      restaurantId: RESTAURANT_UUID,
      cookieHeader: 'customer_token=def'
    });

    assert.equal(c1.http.getConfig().storageType, 'memory');
    c1.http.setToken('only-in-c1');
    assert.equal(c1.http.getToken(), 'only-in-c1');
    assert.equal(c2.http.getToken(), null, 'server clients must never share token state');

    await c1.customer.submitTestimonial({ rating: 5, content: 'Très bon repas' });
    assert.equal(capturedHeaders.Cookie, 'customer_token=abc; XSRF-TOKEN=cookie-csrf');
    assert.equal(capturedHeaders['X-XSRF-TOKEN'], 'explicit-csrf');
    assert.equal(capturedHeaders.Authorization, 'Bearer only-in-c1');
  } finally {
    globalThis.fetch = original;
  }
});

test('Audit SDK-018: getPopular sends radiusKm and coordinates, never radius', async () => {
  const original = globalThis.fetch;
  let capturedUrl = '';
  globalThis.fetch = async (url) => {
    capturedUrl = String(url);
    return jsonResponse([]);
  };

  try {
    await client().vitrine.getPopular({
      city: 'Lyon',
      limit: 6,
      radiusKm: 7,
      latitude: 45.76,
      longitude: 4.83
    });
    assert.match(capturedUrl, /city=Lyon/);
    assert.match(capturedUrl, /limit=6/);
    assert.match(capturedUrl, /radiusKm=7/);
    assert.match(capturedUrl, /latitude=45.76/);
    assert.match(capturedUrl, /longitude=4.83/);
    assert.equal(/[?&]radius=/.test(capturedUrl), false);
  } finally {
    globalThis.fetch = original;
  }
});

test('Audit SDK-012: added storefront methods hit their public endpoints and return binary QR data', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).endsWith('/api/customers/loyalty/qrcode')) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/png' }),
        blob: async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })
      };
    }
    return jsonResponse({});
  };

  try {
    const c = client();
    await c.vitrine.getLiveStats();
    await c.vitrine.getProductLiveStats();
    await c.vitrine.getRelatedProducts('prod-1');
    await c.vitrine.getPublicBusinessHours(undefined, 'MONDAY');
    await c.vitrine.getPublicSpecialHours(undefined, '2026-12-24');
    await c.vitrine.getPublicHoursStatus(undefined, '2026-12-24');
    await c.vitrine.getExternalReviews();
    const qr = await c.loyalty.getQrCode();

    assert.ok(qr instanceof Blob);
    assert.equal(qr.size, 4);
    assert.deepEqual(
      calls.map((url) => new URL(url).pathname + new URL(url).search),
      [
        `/api/menu/restaurant/${RESTAURANT_UUID}/live-stats`,
        `/api/menu/restaurant/${RESTAURANT_UUID}/products/live-stats`,
        `/api/menu/restaurant/${RESTAURANT_UUID}/products/prod-1/related?limit=2`,
        `/api/restaurant-hours/${RESTAURANT_UUID}/business-hours/public?dayOfWeek=MONDAY`,
        `/api/restaurant-hours/${RESTAURANT_UUID}/special-hours/public?date=2026-12-24`,
        `/api/restaurant-hours/${RESTAURANT_UUID}/status?date=2026-12-24`,
        `/api/v1/reviews/external/public/${RESTAURANT_UUID}`,
        '/api/customers/loyalty/qrcode'
      ]
    );
  } finally {
    globalThis.fetch = original;
  }
});

test('Audit SDK-012: watchOrderByToken polls track-link and stops on terminal status', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return jsonResponse({
      orderId: 'order-1',
      orderNumber: 'ORD-1',
      status: calls.length === 1 ? 'CONFIRMED' : 'DELIVERED'
    });
  };

  try {
    await new Promise((resolve, reject) => {
      const stop = client().orders.watchOrderByToken(
        'signed-token',
        (tracking) => {
          if (tracking.status === 'DELIVERED') {
            stop();
            resolve();
          }
        },
        { intervalMs: 10, maxDurationMs: 1000 }
      );
      setTimeout(() => reject(new Error('watchOrderByToken timed out')), 800);
    });

    assert.equal(calls.length, 2);
    for (const url of calls) {
      assert.match(url, /\/api\/public\/restaurants\/[^/]+\/orders\/track-link\?token=signed-token$/);
    }
  } finally {
    globalThis.fetch = original;
  }
});

test('Audit SDK-013/012: scope allows exact inbox/public reads and denies admin siblings', () => {
  const allowed = [
    '/api/notifications/customers/my-inbox',
    '/api/notifications/customers/my-inbox/unread-count',
    '/api/notifications/customers/my-inbox/abc/read',
    '/api/notifications/customers/my-inbox/read-all',
    `/api/menu/restaurant/${RESTAURANT_UUID}/live-stats`,
    `/api/menu/restaurant/${RESTAURANT_UUID}/products/live-stats`,
    `/api/menu/restaurant/${RESTAURANT_UUID}/products/prod-1/related`,
    `/api/restaurant-hours/${RESTAURANT_UUID}/business-hours/public`,
    `/api/restaurant-hours/${RESTAURANT_UUID}/special-hours/public`,
    `/api/restaurant-hours/${RESTAURANT_UUID}/status`,
    `/api/v1/reviews/external/public/${RESTAURANT_UUID}`
  ];
  const denied = [
    '/api/notifications/customers/send',
    '/api/notifications/customers/campaigns',
    `/api/menu/restaurant/${RESTAURANT_UUID}/products`,
    `/api/restaurant-hours/${RESTAURANT_UUID}/business-hours`,
    `/api/restaurant-hours/${RESTAURANT_UUID}/special-hours`,
    '/api/restaurant-hours/business-hours',
    '/api/v1/reviews/external/sync',
    '/api/v1/reviews/external/public/../sync'
  ];

  for (const endpoint of allowed) {
    assert.equal(isStorefrontEndpoint(endpoint), true, `should be allowed: ${endpoint}`);
  }
  for (const endpoint of denied) {
    assert.equal(isStorefrontEndpoint(endpoint), false, `should be denied: ${endpoint}`);
  }
});
