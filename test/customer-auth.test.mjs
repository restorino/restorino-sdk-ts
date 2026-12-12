// SPDX-License-Identifier: LicenseRef-Proprietary
// Copyright (c) 2026 Restorino (https://restorino.com). All rights reserved.
/**
 * Customer authentication contract.
 *
 * The customer dashboard relies on an HttpOnly cookie session, not a token in
 * JS. These tests pin the whole flow: login/register payloads, the getMe guard,
 * the single automatic refresh-and-replay on 401, session clearing when the
 * refresh is refused, logout revocation, and the endpoints used for password
 * recovery / change.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { RestorinoClient } from '../dist/index.js';

const RESTAURANT = '9b2f5f2a-1c3d-4e5f-8a9b-0c1d2e3f4a5b';
const CUSTOMER = { id: 'cust-1', email: 'ada@example.com', firstName: 'Ada', lastName: 'Lovelace' };

/**
 * Mock fetch driven by an ordered script. Each step is consumed once; the first
 * matching `method` + `path` wins, so a path can appear twice (401 then 200).
 */
function scriptFetch(steps) {
  const queue = [...steps];
  const calls = [];
  const original = globalThis.fetch;

  globalThis.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    const pathname = new URL(String(url), 'https://api.restorino.com').pathname;
    let body;
    if (typeof options.body === 'string') {
      try {
        body = JSON.parse(options.body);
      } catch {
        body = options.body;
      }
    }
    calls.push({ method, pathname, options, body });

    const index = queue.findIndex(
      (step) =>
        step.method === method &&
        (typeof step.path === 'string' ? step.path === pathname : step.path.test(pathname))
    );
    assert.ok(index >= 0, `unexpected call: ${method} ${pathname}`);

    const [step] = queue.splice(index, 1);
    const status = step.status ?? 200;

    return {
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => step.body ?? {},
      text: async () => JSON.stringify(step.body ?? {})
    };
  };

  return { calls, restore: () => { globalThis.fetch = original; } };
}

function authClient(overrides = {}) {
  return new RestorinoClient({
    baseUrl: 'https://api.restorino.com',
    restaurantId: RESTAURANT,
    storageType: 'memory',
    ...overrides
  });
}

test('Customer auth: login injects restaurantId and stores no token in cookie mode', async () => {
  const client = authClient();
  const { calls, restore } = scriptFetch([
    { method: 'POST', path: '/api/auth/customers/login', body: { customer: CUSTOMER, token: null } }
  ]);

  try {
    const response = await client.auth.login({ email: 'ada@example.com', password: 'secret' });

    assert.equal(response.customer.id, CUSTOMER.id);
    assert.equal(calls[0].body.restaurantId, RESTAURANT, 'restaurantId is @NotBlank server-side');
    assert.equal(client.getToken(), null, 'cookie mode must not persist a token');
    assert.equal(calls[0].options.credentials, 'include', 'cookie session requires credentials');
  } finally {
    restore();
  }
});

test('Customer auth: register injects restaurantId and adopts a body token when the backend returns one', async () => {
  const client = authClient();
  const { calls, restore } = scriptFetch([
    {
      method: 'POST',
      path: '/api/auth/customers/register',
      body: { customer: CUSTOMER, token: 'jwt-1', refreshToken: 'refresh-1' }
    }
  ]);

  try {
    await client.auth.register({
      email: 'ada@example.com',
      password: 'secret123',
      firstName: 'Ada',
      lastName: 'Lovelace',
      phone: '+33600000000'
    });

    assert.equal(calls[0].body.restaurantId, RESTAURANT);
    assert.equal(client.getToken(), 'jwt-1');
    assert.equal(client.getRefreshToken(), 'refresh-1');
  } finally {
    restore();
  }
});

test('Customer auth: getMe is the session guard for the dashboard', async () => {
  const client = authClient({ deviceFingerprint: 'dev-fp-1' });
  const { calls, restore } = scriptFetch([
    { method: 'GET', path: '/api/auth/customers/me', body: { customer: CUSTOMER } }
  ]);

  try {
    const me = await client.auth.getMe();

    assert.equal(me.customer.email, CUSTOMER.email);
    assert.equal(
      calls[0].options.headers['X-Device-Fingerprint'],
      'dev-fp-1',
      'the device fingerprint accompanies the session check (token-family binding)'
    );
  } finally {
    restore();
  }
});

test('Customer auth: a 401 triggers exactly one refresh then replays the request', async () => {
  const client = authClient();
  const { calls, restore } = scriptFetch([
    { method: 'GET', path: '/api/auth/customers/me', status: 401, body: { error: 'UNAUTHORIZED' } },
    { method: 'POST', path: '/api/auth/refresh', body: { success: true } },
    { method: 'GET', path: '/api/auth/customers/me', body: { customer: CUSTOMER } }
  ]);

  try {
    const me = await client.auth.getMe();

    assert.equal(me.customer.id, CUSTOMER.id);
    assert.deepEqual(
      calls.map((call) => `${call.method} ${call.pathname}`),
      ['GET /api/auth/customers/me', 'POST /api/auth/refresh', 'GET /api/auth/customers/me']
    );
    assert.equal(calls[1].options.headers['X-Auth-Scope'], 'customer', 'refresh selects the customer cookie family');
  } finally {
    restore();
  }
});

test('Customer auth: a refused refresh clears the session and notifies the app', async () => {
  let expired = 0;
  const client = authClient({ onTokenExpired: () => { expired++; } });
  client.http.setAuthTokens('stale-jwt', 'stale-refresh');

  const { calls, restore } = scriptFetch([
    { method: 'GET', path: '/api/auth/customers/me', status: 401, body: { error: 'UNAUTHORIZED' } },
    { method: 'POST', path: '/api/auth/refresh', status: 401, body: { error: 'REFRESH_INVALID' } }
  ]);

  try {
    await assert.rejects(
      async () => client.auth.getMe(),
      (err) => {
        assert.equal(err.status, 401);
        return true;
      }
    );

    assert.equal(calls.length, 2, 'the protected call is not replayed after a failed refresh');
    assert.equal(expired, 1, 'onTokenExpired must run so the UI can redirect to sign-in');
    assert.equal(client.getToken(), null);
    assert.equal(client.getRefreshToken(), null);
  } finally {
    restore();
  }
});

test('Customer auth: logout revokes server-side and always clears local tokens', async () => {
  const client = authClient();
  client.http.setAuthTokens('jwt-1', 'refresh-1');

  const { calls, restore } = scriptFetch([
    { method: 'POST', path: '/api/auth/customers/logout', status: 500, body: { error: 'INTERNAL' } }
  ]);

  try {
    await client.auth.logout();

    assert.equal(calls[0].pathname, '/api/auth/customers/logout');
    assert.equal(client.getToken(), null, 'a server failure must not keep the session alive locally');
    assert.equal(client.getRefreshToken(), null);
  } finally {
    restore();
  }
});

test('Customer auth: changePassword fails locally without any credential', async () => {
  const client = authClient({ credentials: 'omit' });
  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => { calls++; throw new Error('must not be called'); };

  try {
    await assert.rejects(
      async () =>
        client.auth.changePassword({
          currentPassword: 'old',
          newPassword: 'new-secret',
          confirmPassword: 'new-secret'
        }),
      (err) => {
        assert.equal(err.status, 401);
        assert.equal(err.error, 'UNAUTHORIZED');
        return true;
      }
    );
    assert.equal(calls, 0, 'no anonymous call is issued');
  } finally {
    globalThis.fetch = original;
  }
});

test('Customer auth: changePassword posts the three fields to the customer endpoint', async () => {
  const client = authClient();
  client.http.setAuthTokens('jwt-1');

  const { calls, restore } = scriptFetch([
    { method: 'POST', path: '/api/auth/customers/change-password', body: {} }
  ]);

  try {
    await client.auth.changePassword({
      currentPassword: 'old',
      newPassword: 'new-secret',
      confirmPassword: 'new-secret'
    });

    assert.deepEqual(calls[0].body, {
      currentPassword: 'old',
      newPassword: 'new-secret',
      confirmPassword: 'new-secret'
    });
    assert.equal(calls[0].options.headers['Authorization'], 'Bearer jwt-1');
  } finally {
    restore();
  }
});

test('Customer auth: refreshToken maps a refused cookie refresh to REFRESH_FAILED', async () => {
  const client = authClient();
  const { restore } = scriptFetch([
    { method: 'POST', path: '/api/auth/refresh', status: 401, body: { error: 'REFRESH_INVALID' } }
  ]);

  try {
    await assert.rejects(
      async () => client.auth.refreshToken(),
      (err) => {
        assert.equal(err.error, 'REFRESH_FAILED');
        return true;
      }
    );
  } finally {
    restore();
  }
});

test('Customer auth: password recovery sends restaurantId on both steps', async () => {
  const client = authClient();
  const { calls, restore } = scriptFetch([
    { method: 'POST', path: '/api/customers/password/reset-request', body: { message: 'sent' } },
    { method: 'POST', path: '/api/customers/password/reset-confirm', body: { message: 'reset' } }
  ]);

  try {
    await client.auth.requestPasswordReset('ada@example.com');
    await client.auth.confirmPasswordReset({
      email: 'ada@example.com',
      resetCode: '123456',
      newPassword: 'new-secret'
    });

    assert.equal(calls[0].body.restaurantId, RESTAURANT);
    assert.equal(calls[1].body.restaurantId, RESTAURANT);
    assert.equal(calls[1].body.resetCode, '123456');
  } finally {
    restore();
  }
});
