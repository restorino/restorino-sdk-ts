// SPDX-License-Identifier: LicenseRef-Proprietary
// Copyright (c) 2026 Restorino (https://restorino.com). All rights reserved.
/**
 * Regression tests for the hardening pass:
 * abort vs timeout, retry safety, credential invalidation, scope immutability,
 * backend error headers, header casing, cart money math.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { RestorinoClient, calculateCart } from '../dist/index.js';

const BASE = 'https://api.restorino.com';

function jsonResponse(body, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json', ...headers }),
    json: async () => body,
    text: async () => JSON.stringify(body)
  };
}

function emptyResponse(status, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => ({}),
    text: async () => ''
  };
}

function client(overrides = {}) {
  return new RestorinoClient({
    baseUrl: BASE,
    restaurantId: '9b2f5f2a-1c3d-4e5f-8a9b-0c1d2e3f4a5b',
    storageType: 'memory',
    ...overrides
  });
}

test('Hardening: caller abort surfaces as REQUEST_ABORTED (0), not a 408 timeout', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (_url, options) =>
    new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });

  try {
    const c = client();
    const controller = new AbortController();
    const pending = c.http.request('/api/public/restaurants/x/orders', {
      method: 'GET',
      signal: controller.signal,
      timeoutMs: 5000
    });
    controller.abort();

    await assert.rejects(pending, (err) => {
      assert.equal(err.status, 0);
      assert.equal(err.error, 'REQUEST_ABORTED');
      return true;
    });
  } finally {
    globalThis.fetch = original;
  }
});

test('Hardening: an internal timeout still surfaces as 408 REQUEST_TIMEOUT', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (_url, options) =>
    new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        const err = new Error('timeout');
        err.name = 'AbortError';
        reject(err);
      });
    });

  try {
    const c = client();
    await assert.rejects(
      c.http.request('/api/public/restaurants/x/orders', { method: 'GET', timeoutMs: 20 }),
      (err) => {
        assert.equal(err.status, 408);
        assert.equal(err.error, 'REQUEST_TIMEOUT');
        return true;
      }
    );
  } finally {
    globalThis.fetch = original;
  }
});

test('Hardening: options.retries cannot replay a POST without an idempotency key', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return jsonResponse({ error: 'UPSTREAM' }, 503);
  };

  try {
    const c = client({ retries: 3, retryDelayMs: 1 });
    await assert.rejects(
      c.http.request('/api/public/restaurants/x/orders', {
        method: 'POST',
        body: { a: 1 },
        retries: 3
      })
    );
    assert.equal(calls, 1, 'an unsafe mutation must not be replayed');
  } finally {
    globalThis.fetch = original;
  }
});

test('Hardening: a POST with an Idempotency-Key may be replayed', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    if (calls === 1) return jsonResponse({ error: 'UPSTREAM' }, 503);
    return jsonResponse({ id: 'ok' }, 200);
  };

  try {
    const c = client({ retryDelayMs: 1 });
    const result = await c.http.request('/api/public/restaurants/x/orders', {
      method: 'POST',
      body: { a: 1 },
      retries: 2,
      idempotencyKey: 'idem-1'
    });
    assert.equal(result.id, 'ok');
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = original;
  }
});

test('Hardening: changing baseUrl invalidates tokens (no credential retargeting)', () => {
  const c = client();
  c.setToken('jwt-1', 'refresh-1');
  assert.equal(c.getToken(), 'jwt-1');

  c.configure({ baseUrl: 'https://other.example.com' });

  assert.equal(c.getToken(), null);
  assert.equal(c.getRefreshToken(), null);
});

test('Hardening: mutating http.config.scope cannot widen the perimeter', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return jsonResponse({});
  };

  try {
    const c = client();
    // JavaScript ignores TypeScript's `private`: this is the one-line bypass.
    c.http.config.scope = 'all';

    await assert.rejects(
      c.http.request('/api/admin/users'),
      (err) => {
        assert.equal(err.status, 403);
        assert.equal(err.error, 'OUT_OF_SCOPE_ENDPOINT');
        return true;
      }
    );
    assert.equal(calls, 0, 'the guard must reject before any network call');
  } finally {
    globalThis.fetch = original;
  }
});

test('Hardening: backend Error-Code / X-Error-Message headers are surfaced', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () =>
    emptyResponse(400, {
      'error-code': 'TERMS_NOT_ACCEPTED',
      'x-error-message': 'Vous devez accepter les conditions générales de vente.'
    });

  try {
    const c = client();
    await assert.rejects(
      c.http.request('/api/public/restaurants/x/orders', { method: 'POST', body: { a: 1 } }),
      (err) => {
        assert.equal(err.status, 400);
        assert.equal(err.error, 'TERMS_NOT_ACCEPTED');
        assert.match(err.message, /conditions générales/);
        return true;
      }
    );
  } finally {
    globalThis.fetch = original;
  }
});

test('Hardening: header casing cannot create a duplicate Content-Type', async () => {
  const original = globalThis.fetch;
  let seen = null;
  globalThis.fetch = async (_url, options) => {
    seen = options.headers;
    return jsonResponse({ ok: true });
  };

  try {
    const c = client();
    await c.http.request('/api/public/restaurants/x/reviews', {
      method: 'POST',
      body: { a: 1 },
      headers: { 'content-type': 'text/plain' }
    });

    const contentTypes = Object.keys(seen).filter((key) => key.toLowerCase() === 'content-type');
    assert.equal(contentTypes.length, 1, 'exactly one content-type header');
    assert.equal(seen['Content-Type'], 'application/json');
  } finally {
    globalThis.fetch = original;
  }
});

test('Hardening: concurrent 401s notify onTokenExpired once', async () => {
  const original = globalThis.fetch;
  let expired = 0;
  let refreshCalls = 0;

  globalThis.fetch = async (url) => {
    if (String(url).includes('/api/auth/refresh')) {
      refreshCalls++;
      return jsonResponse({ error: 'REFRESH_INVALID' }, 401);
    }
    return jsonResponse({ error: 'UNAUTHORIZED' }, 401);
  };

  try {
    const c = client({ onTokenExpired: () => { expired++; } });
    const results = await Promise.allSettled([c.auth.getMe(), c.auth.getMe()]);

    assert.ok(results.every((r) => r.status === 'rejected'));
    assert.equal(refreshCalls, 1, 'concurrent 401s share one refresh attempt');
    assert.equal(expired, 1, 'one expiry event must not fan out N notifications');
  } finally {
    globalThis.fetch = original;
  }
});

test('Hardening: login clears credentials left by a previous account', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () =>
    jsonResponse({
      customer: { id: 'c1', restaurantId: 'r1', email: 'a@b.co', active: true, emailVerified: true, createdAt: '2026-01-01' },
      token: null,
      refreshToken: null
    });

  try {
    const c = client();
    c.setToken('stale-jwt', 'stale-refresh');

    await c.auth.login({ email: 'a@b.co', password: 'secret123' });

    assert.equal(c.getToken(), null, 'cookie mode must not keep a Bearer from the previous account');
    assert.equal(c.getRefreshToken(), null);
  } finally {
    globalThis.fetch = original;
  }
});

// ─── Cart money math ────────────────────────────────────────────────────────

const line = (quantity, unitPrice, totalPrice) => ({
  productId: 'p1',
  productName: 'Plat',
  quantity,
  unitPrice,
  totalPrice
});

test('Cart: tax is computed on the discounted base (server rule)', () => {
  const result = calculateCart([line(1, 100, 100)], { taxRate: 10, discountAmount: 10 });

  assert.equal(result.subtotal, 100);
  assert.equal(result.discount, 10);
  assert.equal(result.tax, 9, 'VAT applies to subtotal − discount');
  assert.equal(result.total, 99);
});

test('Cart: freeDeliveryThreshold 0 means disabled, not free', () => {
  const result = calculateCart([line(1, 20, 20)], {
    deliveryFee: 5,
    freeDeliveryThreshold: 0
  });

  assert.equal(result.deliveryFee, 5);
  assert.equal(result.total, 25);
});

test('Cart: a zero-quantity line is removed, not billed as one unit', () => {
  const result = calculateCart([line(0, 12, 0)]);

  assert.equal(result.subtotal, 0);
  assert.equal(result.itemCount, 0);
});

test('Cart: a negative-quantity line with a stale totalPrice is not billed', () => {
  const result = calculateCart([line(-2, 10, 20)]);

  assert.equal(result.subtotal, 0);
  assert.equal(result.itemCount, 0);
});
