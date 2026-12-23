// SPDX-License-Identifier: LicenseRef-Proprietary
// Copyright (c) 2026 Restorino (https://restorino.com). All rights reserved.
/**
 * Backend contract drift guard.
 *
 * `contract/contract.snapshot.json` is generated from the backend's OpenAPI
 * document (`npm run contract:snapshot`). These tests fail when the backend
 * changes something the SDK depends on, so the drift is caught in CI instead
 * of in a later audit.
 *
 * Refresh the snapshot after an intentional backend change:
 *   npm run contract:snapshot -- --url https://api.restorino.com/v3/api-docs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const snapshot = JSON.parse(
  fs.readFileSync(path.join(root, 'contract', 'contract.snapshot.json'), 'utf8')
);

test('Contract: snapshot covers every endpoint the SDK calls', () => {
  assert.deepEqual(snapshot.missingEndpoints, [], 'SDK calls endpoints absent from the backend spec');
  assert.deepEqual(snapshot.missingSchemas, [], 'SDK mirrors schemas absent from the backend spec');
  assert.ok(Object.keys(snapshot.endpoints).length >= 81, 'snapshot looks truncated');
  assert.ok(snapshot.totals.paths >= 804, 'snapshot predates the current backend spec');
  assert.ok(snapshot.totals.schemas >= 441, 'snapshot predates the current backend schemas');
});

test('Contract: every tracked endpoint captures a response schema', () => {
  const missing = Object.entries(snapshot.endpoints)
    .filter(([, entry]) => !entry.response)
    .map(([endpoint]) => endpoint);
  assert.deepEqual(missing, [], 'endpoints without any captured response schema');

  // Generic `{ type: object }` handlers (mostly ResponseEntity<Object>/Map)
  // still hide their properties from springdoc. Do not let the count grow:
  // every new endpoint must return a concrete DTO so it is captured here.
  const generic = Object.values(snapshot.endpoints).filter(
    (entry) => entry.response && 'required' in entry.response && Object.keys(entry.response.properties ?? {}).length === 0
  ).length;
  assert.ok(generic <= 31, `generic response schemas increased to ${generic} — add explicit response DTOs`);
});

test('Contract: audit-fixed storefront endpoints keep concrete response shapes', () => {
  const response = (endpoint) => snapshot.endpoints[endpoint]?.response;

  const hours = response('GET /api/restaurant-hours/{restaurantId}/business-hours/public');
  assert.equal(hours?.type, 'array');
  assert.ok(hours.items?.properties?.isOpen === 'boolean');

  const special = response('GET /api/restaurant-hours/{restaurantId}/special-hours/public');
  assert.equal(special?.type, 'array');
  assert.ok('open' in special.items.properties);

  const hoursStatus = response('GET /api/restaurant-hours/{restaurantId}/status');
  assert.ok('currentlyOpen' in hoursStatus.properties);

  const external = response('GET /api/v1/reviews/external/public/{restaurantId}');
  for (const field of ['averageRating', 'totalReviews', 'reviews']) {
    assert.ok(field in external.properties, `ExternalReviewSummaryResponse.${field} missing`);
  }

  const related = response('GET /api/menu/restaurant/{restaurantId}/products/{productId}/related');
  assert.equal(related?.type, 'array');
  assert.ok('sizes' in related.items.properties);

  const qr = response('GET /api/customers/loyalty/qrcode');
  assert.deepEqual(qr, { type: 'string', format: 'byte' });

  const menuCategories = response('GET /api/customers/menu/categories');
  assert.equal(menuCategories?.type, 'array');
  assert.ok('isActive' in menuCategories.items.properties, 'CustomerMenuCategoryDto.isActive missing');
  assert.ok('images' in menuCategories.items.properties, 'CustomerMenuCategoryDto.images missing');

  const menuProducts = response('GET /api/customers/menu/products');
  assert.equal(menuProducts?.type, 'array');
  for (const field of ['id', 'price', 'isAvailable', 'images', 'sizes']) {
    assert.ok(field in menuProducts.items.properties, `CustomerMenuProductDto.${field} missing`);
  }

  const menuProduct = response('GET /api/customers/menu/products/{id}');
  assert.ok('isAvailable' in menuProduct.properties, 'CustomerMenuProductDto.isAvailable missing');

  for (const endpoint of [
    'GET /api/customers/menu/beverages',
    'GET /api/customers/menu/garnishes',
    'GET /api/customers/menu/supplements'
  ]) {
    const options = response(endpoint);
    assert.equal(options?.type, 'array');
    assert.ok('isActive' in options.items.properties, `${endpoint} options must expose isActive`);
  }
});

test('Contract: critical order endpoints still exist', () => {
  const required = [
    'POST /api/public/restaurants/{restaurantId}/orders',
    'POST /api/public/restaurants/{restaurantId}/orders/estimate-delivery',
    'GET /api/public/restaurants/{restaurantId}/orders/{orderId}/track',
    'POST /api/public/restaurants/{restaurantId}/orders/reservations',
    'GET /api/customers/orders',
    'GET /api/public/deliveries/track/{trackingNumber}',
    'POST /api/public/live-agent/{restaurantSlug}/session',
    'POST /api/auth/customers/login',
    'POST /api/customers/loyalty/rewards/{rewardId}/redeem'
  ];

  for (const endpoint of required) {
    assert.ok(snapshot.endpoints[endpoint], `missing from spec: ${endpoint}`);
  }
});

test('Contract: order payload fields the SDK sends still exist', () => {
  const order = snapshot.schemas.VitrineOrderRequest;
  assert.ok(order, 'VitrineOrderRequest schema disappeared');

  for (const field of ['deliveryMethod', 'paymentMethod', 'customerEmail', 'customerPhone', 'items']) {
    assert.ok(order.required.includes(field), `VitrineOrderRequest.${field} is no longer required`);
    assert.ok(field in order.properties, `VitrineOrderRequest.${field} is no longer a property`);
  }

  // `orderType`, `deliveryLocation` and `street` must never reappear as the
  // source of truth: the SDK sends `deliveryMethod`, `customerLocation`/`address`.
  assert.ok(!('orderType' in order.properties), 'orderType reappeared in the request DTO');

  const item = snapshot.schemas.VitrineOrderItemRequest;
  assert.ok(item.required.includes('totalPrice'), 'item.totalPrice is no longer required');
  assert.ok('supplements' in item.properties, 'item.supplements disappeared');
  assert.ok('sizeId' in item.properties, 'item.sizeId disappeared');
});

test('Contract: response field names the SDK reads still exist', () => {
  const expectations = [
    ['OrderResponse', ['total', 'subtotal', 'tax', 'deliveryFee', 'orderType', 'trackingUrl', 'notes', 'deliveryMethod']],
    ['TrackOrderResponse', ['orderId', 'status', 'canBeCancelled']],
    ['PublicTrackingResponse', ['deliveryStatus', 'driverLatitude', 'driverLongitude', 'progressSteps']],
    ['PublicVitrineResponse', ['restaurantId', 'cuisineType', 'coverImageUrl']],
    ['RestaurantSearchResponse', ['restaurantId', 'distanceKm', 'canDeliver']],
    ['OrderRatingDTO', ['overallRating', 'reviewText']],
    ['LoyaltyReward', ['pointsRequired', 'rewardType', 'discountAmount']],
    ['NotificationInboxItemResponse', ['notificationType', 'isRead', 'actionButtonUrl']],
    ['PublicTableResponse', ['tableNumber', 'tableSessionToken', 'status']],
    ['ReservationResponse', ['numberOfGuests', 'reservationDate', 'status']]
  ];

  for (const [schemaName, fields] of expectations) {
    const schema = snapshot.schemas[schemaName];
    assert.ok(schema, `${schemaName} schema disappeared`);
    for (const field of fields) {
      assert.ok(field in schema.properties, `${schemaName}.${field} disappeared from the backend DTO`);
    }
  }
});

test('Contract: request DTO fields the SDK sends still exist', () => {
  // Note: springdoc does not emit a `required` array for every DTO (the register
  // and password DTOs have none despite @NotBlank), so property existence is the
  // reliable signal. Where `required` IS emitted it is asserted separately.
  const expectations = [
    ['CustomerRegisterRequest', 'firstName'],
    ['CustomerRegisterRequest', 'lastName'],
    ['CustomerRegisterRequest', 'phone'],
    ['ChangePasswordRequest', 'confirmPassword'],
    ['PasswordResetConfirmRequest', 'resetCode'],
    ['CustomerLocation', 'latitude'],
    ['CustomerLocation', 'longitude'],
    ['CustomerLocation', 'address'],
    ['CreateReservationRequest', 'numberOfGuests'],
    ['CreateReservationRequest', 'reservationDate'],
    ['EstimateDeliveryRequest', 'address']
  ];

  for (const [schemaName, field] of expectations) {
    const schema = snapshot.schemas[schemaName];
    assert.ok(schema, `${schemaName} schema disappeared`);
    assert.ok(
      field in schema.properties,
      `${schemaName}.${field} was renamed or removed server-side; the SDK type is stale`
    );
  }
});

test('Contract: required-field guarantees hold where springdoc emits them', () => {
  const order = snapshot.schemas.VitrineOrderRequest;
  assert.ok(order.required.includes('deliveryMethod'), 'deliveryMethod is no longer required');
  assert.ok(order.required.includes('items'), 'items is no longer required');

  const item = snapshot.schemas.VitrineOrderItemRequest;
  assert.ok(item.required.includes('totalPrice'), 'item.totalPrice is no longer required');
  assert.ok(item.required.includes('unitPrice'), 'item.unitPrice is no longer required');
});

test('Contract: field types still match what the SDK declares', () => {
  const expected = [
    ['OrderResponse', 'total', 'number'],
    ['OrderResponse', 'subtotal', 'number'],
    ['OrderResponse', 'tax', 'number'],
    ['OrderResponse', 'status', 'string'],
    ['PublicTrackingResponse', 'deliveryStatus', 'string'],
    ['PublicTrackingResponse', 'driverLatitude', 'number'],
    ['PublicTableResponse', 'tableNumber', 'integer'],
    ['PublicTableResponse', 'isActive', 'boolean'],
    ['LoyaltyReward', 'pointsRequired', 'integer'],
    ['VitrineOrderItemRequest', 'unitPrice', 'number'],
    ['VitrineOrderItemRequest', 'totalPrice', 'number'],
    ['VitrineOrderItemRequest', 'quantity', 'integer']
  ];

  for (const [schemaName, field, expectedType] of expected) {
    const actual = snapshot.schemas[schemaName]?.properties?.[field];
    assert.equal(
      actual,
      expectedType,
      `${schemaName}.${field} changed type server-side; the SDK declaration is stale`
    );
  }
});

test('Contract: search filters keep the names the SDK sends', () => {
  const search = snapshot.schemas.RestaurantSearchRequest;
  assert.ok(search, 'RestaurantSearchRequest schema disappeared');
  assert.ok('searchTerm' in search.properties, 'searchTerm renamed');
  assert.ok('cuisineType' in search.properties, 'cuisineType renamed');

  // `query` is a real backend compatibility accessor (`getQuery()` maps to
  // `searchTerm`), so springdoc exposes it. The SDK keeps sending `searchTerm`:
  // the alias must stay optional and must never replace the canonical field.
  if ('query' in search.properties) {
    assert.ok(!search.required.includes('query'), 'query became a required request field');
  }
});
