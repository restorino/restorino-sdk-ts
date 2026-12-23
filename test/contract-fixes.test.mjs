// SPDX-License-Identifier: LicenseRef-Proprietary
// Copyright (c) 2026 Restorino (https://restorino.com). All rights reserved.
/**
 * Regression checks for the 2026-12-22 SDK ↔ backend contract fixes:
 * blob Accept header, cookie-mode refresh token handling, shared slug → UUID
 * resolution, external review enum normalization, live-agent cart/STT frames,
 * changePassword session clear, grant error detail and validation field mapping.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { RestorinoClient, LiveAgentSession } from '../dist/index.js';

const RESTAURANT_UUID = '9b2f5f2a-1c3d-4e5f-8a9b-0c1d2e3f4a5b';
const TABLE_UUID = 'c7f2a1b0-3d4e-5f60-9a8b-7c6d5e4f3a2b';

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status >= 400 ? 'Error' : 'OK',
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
    text: async () => JSON.stringify(body)
  };
}

function createClient(overrides = {}) {
  return new RestorinoClient({
    baseUrl: 'https://api.restorino.com',
    restaurantId: RESTAURANT_UUID,
    tenantId: RESTAURANT_UUID,
    storageType: 'memory',
    ...overrides
  });
}

test('Fix H3: blob requests send Accept: */* instead of application/json', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), headers: options.headers });
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'image/png' }),
      blob: async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })
    };
  };

  try {
    const blob = await createClient().loyalty.getQrCode();
    assert.ok(blob instanceof Blob);
    assert.equal(calls[0].headers.Accept, '*/*');
  } finally {
    globalThis.fetch = original;
  }
});

test('Fix M5: cookie-mode refresh does not adopt the body token into a Bearer header', async () => {
  const original = globalThis.fetch;
  const calls = [];
  const steps = [
    { method: 'GET', path: '/api/auth/customers/me', status: 401, body: { error: 'UNAUTHORIZED' } },
    { method: 'POST', path: '/api/auth/refresh', status: 200, body: { success: true, token: 'fresh-token' } },
    { method: 'GET', path: '/api/auth/customers/me', status: 200, body: { customer: { id: 'c1' } } }
  ];
  globalThis.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    const path = new URL(String(url), 'https://api.restorino.com').pathname;
    calls.push({ method, path, headers: options.headers });
    const index = steps.findIndex((s) => s.method === method && s.path === path);
    assert.ok(index >= 0, `unexpected call ${method} ${path}`);
    const [step] = steps.splice(index, 1);
    return jsonResponse(step.body, step.status);
  };

  try {
    const client = createClient();
    await client.auth.getMe();

    assert.equal(client.getToken(), null, 'cookie mode must not store the refresh body token');
    assert.equal(calls.length, 3);
    assert.equal(
      calls[2].headers.Authorization,
      undefined,
      'replayed cookie-mode call must not add Authorization: Bearer'
    );
  } finally {
    globalThis.fetch = original;
  }
});

test('Fix M2: slug restaurantId is resolved once and reused for UUID-only routes', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    const path = new URL(String(url), 'https://api.restorino.com').pathname;
    calls.push(path);
    if (path === '/api/public/restaurants/bella-vita') {
      return jsonResponse({ restaurantId: RESTAURANT_UUID, name: 'Bella Vita' });
    }
    return jsonResponse({});
  };

  try {
    const client = createClient({ restaurantId: 'bella-vita', tenantId: 'bella-vita' });

    await client.vitrine.getLiveStats();
    await client.vitrine.getProductLiveStats();
    await client.vitrine.getRelatedProducts('prod-1');
    await client.vitrine.getPublicBusinessHours();
    await client.tables.getTableInfo(TABLE_UUID);
    await client.orders.getSettings();
    await client.loyalty.getGoogleReviewInfo();

    assert.equal(
      calls.filter((path) => path === '/api/public/restaurants/bella-vita').length,
      1,
      'slug lookup must be cached across modules'
    );
    assert.ok(
      calls.every(
        (path) =>
          path === '/api/public/restaurants/bella-vita' ||
          path.includes(RESTAURANT_UUID)
      ),
      `every per-restaurant route must use the resolved UUID: ${calls.join(', ')}`
    );
  } finally {
    globalThis.fetch = original;
  }
});

test('Fix M2: missing restaurantId still fails locally with MISSING_RESTAURANT_ID', async () => {
  let called = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    called++;
    return jsonResponse({});
  };

  try {
    await assert.rejects(
      createClient({ restaurantId: undefined, tenantId: undefined }).orders.getSettings(),
      (err) => {
        assert.equal(err.error, 'MISSING_RESTAURANT_ID');
        return true;
      }
    );
    assert.equal(called, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test('Fix M1: getExternalReviews normalizes the source enum to uppercase', async () => {
  const original = globalThis.fetch;
  let captured = '';
  globalThis.fetch = async (url) => {
    captured = String(url);
    return jsonResponse({});
  };

  try {
    const client = createClient();
    await client.vitrine.getExternalReviews(undefined, 'google');
    assert.match(captured, /source=GOOGLE/);
  } finally {
    globalThis.fetch = original;
  }
});

test('Fix VIT-09: getRestaurant forwards customerLat/customerLng', async () => {
  const original = globalThis.fetch;
  let captured = '';
  globalThis.fetch = async (url) => {
    captured = String(url);
    return jsonResponse({ restaurantId: RESTAURANT_UUID });
  };

  try {
    await createClient().vitrine.getRestaurant(undefined, { customerLat: 45.76, customerLng: 4.83 });
    assert.match(captured, /customerLat=45.76/);
    assert.match(captured, /customerLng=4.83/);
  } finally {
    globalThis.fetch = original;
  }
});

test('Fix M6: live-agent sends CART_STATE, audio_stream_end and cart on CONFIRM_ACTION, handles STT_UNAVAILABLE', () => {
  const originalWs = globalThis.WebSocket;
  let mockWs = null;
  const sent = [];

  class MockWebSocket {
    static OPEN = 1;
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      mockWs = this;
    }
    send(payload) {
      sent.push(typeof payload === 'string' ? JSON.parse(payload) : payload);
    }
    close() {}
  }

  globalThis.WebSocket = MockWebSocket;
  try {
    const sttErrors = [];
    const session = new LiveAgentSession(
      { restaurantSlug: 'bella-vita', onSttUnavailable: (e) => sttErrors.push(e) },
      'wss://api.restorino.com/ws/public/live-agent?restaurantSlug=bella-vita&grant=g'
    );

    let emitted = null;
    session.on('sttUnavailable', (e) => { emitted = e; });

    session.sendCartState([{ productId: 'p1', quantity: 2 }]);
    session.sendAudioStreamEnd();
    session.confirmAction('act-1', [{ productId: 'p1', quantity: 2 }]);
    session.confirmAction('act-2');

    assert.deepEqual(sent[0], { type: 'CART_STATE', items: [{ productId: 'p1', quantity: 2 }] });
    assert.deepEqual(sent[1], { type: 'audio_stream_end' });
    assert.deepEqual(sent[2], {
      type: 'CONFIRM_ACTION',
      actionId: 'act-1',
      cart: [{ productId: 'p1', quantity: 2 }]
    });
    assert.deepEqual(sent[3], { type: 'CONFIRM_ACTION', actionId: 'act-2' });

    mockWs.onmessage({ data: JSON.stringify({ type: 'STT_UNAVAILABLE', message: 'voice_to_text_unavailable' }) });
    assert.equal(sttErrors.length, 1);
    assert.equal(sttErrors[0].message, 'voice_to_text_unavailable');
    assert.equal(emitted, sttErrors[0]);
  } finally {
    globalThis.WebSocket = originalWs;
  }
});

test('Fix LVA-09: live-agent grant failure keeps the backend error code and message', async () => {
  const originalFetch = globalThis.fetch;
  const originalWs = globalThis.WebSocket;
  globalThis.fetch = async () =>
    jsonResponse(
      { error: 'CUSTOMER_ACCOUNT_REQUIRED', message: 'Un compte client est requis pour cette vitrine.' },
      403
    );

  class MockWebSocket {
    static OPEN = 1;
    constructor() {
      throw new Error('socket must not open when the grant is denied');
    }
  }
  globalThis.WebSocket = MockWebSocket;

  try {
    await assert.rejects(
      createClient().liveAgent.connect({ restaurantSlug: 'bella-vita' }),
      (err) => {
        assert.equal(err.error, 'SESSION_GRANT_FAILED');
        assert.match(err.message, /CUSTOMER_ACCOUNT_REQUIRED/);
        assert.match(err.message, /Un compte client est requis/);
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.WebSocket = originalWs;
  }
});

test('Fix F-08: changePassword clears the local session after server revocation', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => jsonResponse({});

  try {
    const client = createClient();
    client.setAuthTokens('jwt-1', 'refresh-1');
    await client.auth.changePassword({
      currentPassword: 'old-password',
      newPassword: 'New-password1',
      confirmPassword: 'New-password1'
    });
    assert.equal(client.getToken(), null);
    assert.equal(client.getRefreshToken(), null);
  } finally {
    globalThis.fetch = original;
  }
});

test('Fix L1: validationErrors[0].field is surfaced on RestorinoApiError.field', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () =>
    jsonResponse(
      { message: 'Validation failed', validationErrors: [{ field: 'email', message: 'must be valid' }] },
      400
    );

  try {
    await assert.rejects(
      createClient().auth.register({
        email: 'bad',
        password: 'Password1',
        firstName: 'Ada',
        lastName: 'Lovelace',
        phone: '+33600000000'
      }),
      (err) => {
        assert.equal(err.status, 400);
        assert.equal(err.field, 'email');
        return true;
      }
    );
  } finally {
    globalThis.fetch = original;
  }
});
