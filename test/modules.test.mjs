// SPDX-License-Identifier: LicenseRef-Proprietary
// Copyright (c) 2026 Restorino (https://restorino.com). All rights reserved.
/**
 * Module-level endpoint coverage and utility regressions.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RestorinoClient,
  formatCurrency,
  formatDate,
  checkAllergensConflict,
  calculateCart,
  createPcmPlayer
} from '../dist/index.js';

const BASE = 'https://api.restorino.com';
const RESTAURANT_UUID = '9b2f5f2a-1c3d-4e5f-8a9b-0c1d2e3f4a5b';

function jsonResponse(body = {}, status = 200) {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
    text: async () => text
  };
}

function captureClient(handler = () => jsonResponse()) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const call = {
      url: String(url),
      method: options.method ?? 'GET',
      headers: options.headers ?? {},
      body: options.body
    };
    calls.push(call);
    return handler(call);
  };
  const client = new RestorinoClient({
    baseUrl: BASE,
    restaurantId: RESTAURANT_UUID,
    storageType: 'memory'
  });
  return {
    client,
    calls,
    restore: () => {
      globalThis.fetch = original;
    }
  };
}

test('Modules: customer account endpoints use their documented paths and verbs', async () => {
  const { client, calls, restore } = captureClient();
  try {
    await client.customer.getProfile();
    await client.customer.updateProfile({ firstName: 'Ada' });
    await client.customer.getOrders(2, 5);
    await client.customer.getOrderDetails('ord-1');
    await client.customer.rateOrder('ord-1', {
      foodQualityRating: 5,
      deliverySpeedRating: 4,
      serviceRating: 5
    });
    await client.customer.getMyRatings(1, 2);
    await client.customer.getReferralCode();
    await client.customer.applyReferralCode('CODE-1');
    await client.customer.getReferrals();
    await client.customer.getNotifications(1, 2);
    await client.customer.getUnreadNotificationCount();
    await client.customer.markNotificationRead('n-1');
    await client.customer.markAllNotificationsRead();

    assert.deepEqual(
      calls.map(({ method, url }) => `${method} ${new URL(url).pathname}`),
      [
        'GET /api/customers/me',
        'PUT /api/customers/me',
        'GET /api/customers/orders',
        'GET /api/customers/orders/ord-1',
        'POST /api/customers/orders/ord-1/rate',
        'GET /api/customers/ratings',
        'GET /api/customers/referral-code',
        'POST /api/customers/apply-referral',
        'GET /api/customers/referrals',
        'GET /api/notifications/customers/my-inbox',
        'GET /api/notifications/customers/my-inbox/unread-count',
        'PUT /api/notifications/customers/my-inbox/n-1/read',
        'PUT /api/notifications/customers/my-inbox/read-all'
      ]
    );
    assert.match(calls[2].url, /page=2&size=5/);
    assert.match(calls[7].url, /code=CODE-1/);
  } finally {
    restore();
  }
});

test('Modules: customer menu and review endpoints use documented paths and filters', async () => {
  const { client, calls, restore } = captureClient();
  try {
    await client.customer.getMenuCategories();
    await client.customer.getMenuProducts('cat-1');
    await client.customer.getMenuProduct('prod-1');
    await client.customer.getMenuSupplements('prod-1');
    await client.customer.getMenuGarnishes('CHEESE');
    await client.customer.getMenuBeverages({ type: 'soft', size: 'L', alcoholic: false });
    await client.customer.submitTestimonial({ rating: 5, content: 'Excellent repas' });
    await client.customer.getMyTestimonials();
    await client.customer.validatePromoCode('PROMO', 42.5);

    assert.deepEqual(
      calls.map(({ method, url }) => `${method} ${new URL(url).pathname}`),
      [
        'GET /api/customers/menu/categories',
        'GET /api/customers/menu/products',
        'GET /api/customers/menu/products/prod-1',
        'GET /api/customers/menu/supplements',
        'GET /api/customers/menu/garnishes',
        'GET /api/customers/menu/beverages',
        'POST /api/customers/testimonials',
        'GET /api/customers/testimonials',
        'POST /api/customers/promo/validate'
      ]
    );
    assert.match(calls[1].url, /categoryId=cat-1/);
    assert.match(calls[3].url, /productId=prod-1/);
    assert.match(calls[4].url, /category=CHEESE/);
    assert.match(calls[5].url, /type=soft/);
    assert.match(calls[5].url, /size=L/);
    assert.match(calls[5].url, /alcoholic=false/);
    assert.deepEqual(JSON.parse(calls[6].body), { rating: 5, content: 'Excellent repas' });
    assert.deepEqual(JSON.parse(calls[8].body), { promoCode: 'PROMO', orderAmount: 42.5 });
  } finally {
    restore();
  }
});

test('Modules: loyalty endpoints and idempotency headers are covered', async () => {
  const { client, calls, restore } = captureClient();
  try {
    await client.loyalty.getStatus();
    await client.loyalty.getRewards();
    await client.loyalty.redeemReward('reward-1');
    await client.loyalty.getGoogleReviewStatus();
    await client.loyalty.claimGoogleReview({ reviewerName: 'Ada', rating: 5 });
    await client.loyalty.uploadGoogleReviewProof(new Blob(['png'], { type: 'image/png' }));

    assert.deepEqual(
      calls.map(({ method, url }) => `${method} ${new URL(url).pathname}`),
      [
        'GET /api/customers/loyalty',
        'GET /api/customers/loyalty/rewards',
        'POST /api/customers/loyalty/rewards/reward-1/redeem',
        'GET /api/customers/google-review/status',
        'POST /api/customers/google-review/claim',
        'POST /api/customers/google-review/upload-proof'
      ]
    );
    assert.ok(calls[2].headers['Idempotency-Key']);
    assert.ok(calls[4].headers['Idempotency-Key']);
    assert.deepEqual(JSON.parse(calls[4].body), { reviewerName: 'Ada', rating: 5 });
  } finally {
    restore();
  }
});

test('Modules: auth endpoints use documented paths and payloads', async () => {
  const { client, calls, restore } = captureClient();
  try {
    await client.auth.requestEmailVerification();
    await client.auth.verifyEmail('verify-token');
    await client.auth.changePassword({
      currentPassword: 'OldPassword1!',
      newPassword: 'NewPassword2!',
      confirmPassword: 'NewPassword2!'
    });
    await client.auth.requestPasswordReset('customer@example.com');
    await client.auth.confirmPasswordReset({
      email: 'customer@example.com',
      resetCode: '123456',
      newPassword: 'NewPassword2!'
    });
    await client.auth.logout();

    assert.deepEqual(
      calls.map(({ method, url }) => `${method} ${new URL(url).pathname}`),
      [
        'POST /api/customers/verify-email/request',
        'GET /api/customers/verify-email',
        'POST /api/auth/customers/change-password',
        'POST /api/customers/password/reset-request',
        'POST /api/customers/password/reset-confirm',
        'POST /api/auth/customers/logout'
      ]
    );
    assert.match(calls[1].url, /token=verify-token/);
    assert.equal(JSON.parse(calls[3].body).restaurantId, RESTAURANT_UUID);
    assert.equal(JSON.parse(calls[4].body).resetCode, '123456');
  } finally {
    restore();
  }
});

test('Modules: delivery track and failure budget remain functional', async () => {
  let calls = 0;
  const { client, restore } = captureClient(() => {
    calls++;
    if (calls === 1) return jsonResponse({ deliveryStatus: 'IN_TRANSIT' });
    return jsonResponse({ deliveryStatus: 'DELIVERED' });
  });
  try {
    const result = await client.delivery.track('TRK-1');
    assert.equal(result.deliveryStatus, 'IN_TRANSIT');

    await new Promise((resolve, reject) => {
      const stop = client.delivery.watchDelivery(
        'TRK-1',
        (tracking) => {
          if (tracking.deliveryStatus === 'DELIVERED') {
            stop();
            resolve();
          }
        },
        { intervalMs: 10, maxDurationMs: 1000 }
      );
      setTimeout(() => reject(new Error('watchDelivery timed out')), 800);
    });
  } finally {
    restore();
  }
});

test('Utils: formatters, allergen normalisation and empty cart fallbacks', () => {
  assert.match(formatCurrency(12.5, 'EUR', 'fr-FR'), /12,50/);
  assert.equal(formatCurrency(Number.NaN, 'EUR'), '0,00 EUR');
  assert.equal(formatDate('not-a-date'), 'not-a-date');
  assert.equal(formatDate(''), '');
  assert.match(formatDate('2026-12-21T12:00:00Z', { year: 'numeric' }), /2026/);
  assert.deepEqual(checkAllergensConflict('gluten, dairy', ['Dairy']), {
    hasConflict: true,
    conflictingAllergens: ['dairy']
  });
  assert.equal(checkAllergensConflict('gluten', ['peanut']).hasConflict, false);
  assert.deepEqual(calculateCart([]), {
    subtotal: 0,
    tax: 0,
    deliveryFee: 0,
    discount: 0,
    total: 0,
    itemCount: 0,
    meetsMinimumOrder: true
  });
  assert.equal(calculateCart(null).total, 0);
});

test('Utils: createPcmPlayer handles AudioContext scheduling and encoding updates', async () => {
  const originalWindow = globalThis.window;
  const created = [];
  class FakeSource {
    connect() {}
    start(when) {
      this.startedAt = when;
    }
    stop() {
      this.stopped = true;
    }
  }
  class FakeAudioContext {
    constructor() {
      this.state = 'running';
      this.currentTime = 0;
      this.destination = {};
      created.push(this);
    }
    createBuffer(channels, frames, sampleRate) {
      return {
        duration: frames / sampleRate,
        getChannelData: () => new Float32Array(frames)
      };
    }
    createBufferSource() {
      return new FakeSource();
    }
    resume() {
      return Promise.resolve();
    }
    close() {
      return Promise.resolve();
    }
  }
  globalThis.window = { AudioContext: FakeAudioContext };

  try {
    let ended = 0;
    const player = createPcmPlayer({ sampleRate: 24000, onEnded: () => ended++ });
    player.updateSampleRate(16000);
    assert.equal(player.sampleRate, 16000);
    player.enqueue(new Uint8Array(4)); // 2 frames mono PCM16
    assert.equal(created.length, 1);
    assert.equal(player.playing, true);
    player.updateEncoding('mp3');
    player.enqueue(new Uint8Array(4)); // ignored: non-PCM encoding
    player.updateEncoding('pcm16');
    player.stop();
    assert.equal(player.playing, false);
    player.close();
    player.enqueue(new Uint8Array(4)); // closed: no new context
    assert.equal(created.length, 1);
    assert.equal(ended, 0);
  } finally {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
});
