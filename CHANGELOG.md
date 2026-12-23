# Changelog

All notable changes to `@restorino/sdk`.

## 1.4.1 — 2026-12-22

### Added

- `VitrineConfigResponse.settingsGoogleLoginEnabled` and
  `VitrineConfigResponse.settingsGoogleClientId`: `vitrine.getPublicConfig()` now
  returns the public Google OAuth client id (never the secret) and whether Google
  Sign-In is available for the storefront. External storefronts can initialize
  Google Identity Services and call `auth.loginWithGoogle({ googleToken })`
  without Restorino-issued credentials (resolves SDKI-002).

## 1.4.0 — 2026-12-21

### Fixed — SDK audit remediation

- Contract snapshot regenerated from the 804-path / 441-schema backend
  (`80/80` endpoints with response schemas, including the loyalty QR PNG,
  live stats, related products, public opening hours and external reviews).
- UUID validation now accepts canonical seeded/demo UUIDs and UUIDv7 values
  everywhere (reviews, testimonials, Google review info, tables, tenant
  headers); invalid identifiers no longer trigger a local 404. Slug→identifier
  resolution is cached per client instance and accepts the backend-returned
  identifier.
- `getPopular()` sends `radiusKm`/`latitude`/`longitude` (not `radius`).
- Product sizes are typed (`PublicProduct.sizes[].id/description/isDefault`)
  and `OrderItemRequest.sizeId` is sent for size selection.
- `LiveAgentSession.sendAudio()` transmits only the `Uint8Array` view
  (`byteOffset`/`byteLength`).
- Timeout and abort signals now stay armed through response-body reading;
  stalled bodies surface `408 REQUEST_TIMEOUT`, caller aborts map to
  `REQUEST_ABORTED`, and malformed 2xx JSON throws `INVALID_RESPONSE`.
- Error normalization maps `{ code, message }`, `Error-Code`/`Error-Message`,
  `X-Error-Message`, exposes `code` and `retryable` while preserving `error`.
- Default persisted token keys are scoped by configured tenant/restaurant
  (legacy unscoped `restorino_customer_token` keys are intentionally ignored so
  another context cannot be read; affected users re-authenticate once);
  `createServerClient()` provides per-request server clients with
  `cookieHeader`/`csrfToken` forwarding and memory-only state.
- Storefront scope now uses exact customer inbox paths (denies notification
  send/campaigns) and narrowly allows the new public hours/live-stats/related/
  external-review reads.
- Added typed storefront methods: loyalty QR PNG (`getQrCode`), live stats,
  related products, public business/special hours + hours status, external
  reviews and `watchOrderByToken`.
- Public docs, docs-site SDK pages and the public one-shot prompt were
  rewritten/synced; non-JSON and stale API guidance removed.
- Tooling: ESLint flat config + Prettier, release preflight guard
  (tag == version, changelog section, clean tree), packed-tarball consumer
  smoke test, and regression coverage for every audit finding. DevDependency
  TypeScript pinned to 6.0.3 because typescript-eslint does not support TS 7.0.
- Distribution: `src` is included so source maps resolve; README package size
  now reflects measured `≈247 kB` packed / `≈1.53 MB` unpacked.

### Fixed — contract drift

- `PaymentMethod` no longer includes `stripe`: the backend regex is
  `^(card|cash|paypal|mobile)$`, so the value guaranteed a 400.
- `orders.trackOrder()` / `orders.cancelOrder()` / `orders.watchOrder()`
  authenticate with the `customer_token` cookie. The previous
  `customerEmail`/`customerPhone` parameters were never read by the backend
  and guest tracking always returned 401.
- `VitrineOrderRequest.termsAccepted` is now required (`true`); the docs and
  the vanilla example include it, so the documented checkout stops failing
  with `TERMS_NOT_ACCEPTED`.
- Transport surfaces the backend's `Error-Code` / `X-Error-Message` headers
  instead of collapsing every business error into `API_ERROR`.
- `CustomerDto.isActive` → `active` (Jackson strips the `is` prefix on the
  Lombok getter, so the old field was always `undefined`).
- `OrderResponse` gained `discountAmount`, `tipAmount`, `locale`;
  `paymentMethod` is nullable; `OrderTrackingResponse` gained
  `paymentStatus`, `paymentMethod` and `deliveryTracking.trackingNumber`.
- `DeliveryZoneCheckResponse.deliveryFee` is optional (omitted when
  `canDeliver` is false); `RestaurantReviewsResponse.averageRating` is
  nullable.
- Removed fields the backend never emits: `paymentToken`,
  `LoyaltyReward.freeProductId`, `CustomerLoyalty.nextTierPointsNeeded` /
  `tierProgressPercentage`, referral `totalReferrals` /
  `completedReferrals` / `pendingReferrals`, `DomainResolutionResponse.tenantId`,
  `CustomerRefreshTokenResponse.expiresIn`, the unused `ApiError` interface
  and the Google-review alias fields.
- `stageCart()` and `claimGoogleReview()` validate locally instead of sending
  payloads the server always rejects.
- `vitrine.search()` accepts `{ page, size }` and `vitrine.getPopular()` accepts
  `{ city, limit, radiusKm }`; the pageable response was previously limited to
  the first 20 rows with no way to paginate.
- `vitrine.getReviews()` / `getTestimonials()` resolve a slug to the restaurant
  UUID before calling the UUID-only endpoints (a slug used to 500/400).

### Fixed — transport & security

- Changing `baseUrl` through `configure()` now clears tokens instead of
  sending the Bearer and device fingerprint to a new origin.
- The storefront scope is frozen at construction; writing
  `http.config.scope = 'all'` no longer widens the perimeter.
- `options.retries` cannot replay a non-idempotent request without an
  `Idempotency-Key`; the 409 budget is capped by `retries`.
- Caller cancellation surfaces as `REQUEST_ABORTED` (status `0`) instead of
  `408 REQUEST_TIMEOUT`.
- Refresh is only attempted when cookies can actually reach the API; a
  failed refresh is not retried for 30 s and concurrent 401s notify
  `onTokenExpired` once.
- Login clears credentials left by a previous account.
- Token refresh is serialized across tabs with the Web Locks API, so two tabs
  rotating the same refresh cookie no longer revoke the token family.
- Header names are de-duplicated case-insensitively (no more
  `text/plain, application/json`).
- Falsy JSON bodies (`0`, `false`, `''`) are sent; GET/HEAD with a body fails
  locally with `INVALID_REQUEST`.
- Fixed the abort-listener leak on the local-auth early throw.

### Fixed — cart

- VAT is computed on the discounted base, matching
  `OrderService.applyDiscountToItemTaxes`.
- `freeDeliveryThreshold: 0` means "disabled" (not free delivery).
- Zero and negative quantity lines are removed instead of billed as one unit.
- `roundMoney` is half-up for values above 2.

### Fixed — live agent

- `TTS_UNAVAILABLE` is emitted (`onTtsUnavailable` / `ttsUnavailable`).
- `SESSION_ENDED` reads the server's `message` key.
- Close events expose `{ code, reason }`; post-close frames no longer
  resurrect `SPEAKING`; subscriptions are released on close.
- The PCM player honours `AUDIO_META.encoding` and ignores non-PCM streams
  instead of playing noise; `close()` is terminal and scheduling is bounded.
- WS URL derivation strips a trailing `/api` (or `/ws`) proxy prefix.

### Changed — tooling

- The single-file bundle manifest is derived from the source tree, and a
  missing input now fails the build.
- Docs, one-shot prompts, README and `.env.example` were realigned with the
  shipped contract.
- ESM entry now ships its own `.d.ts` tree (`dist/esm`), with `.js`-suffixed
  relative specifiers for Node16/NodeNext consumers; `exports` exposes nested
  `types` per condition.
- `contract:snapshot` now captures response schemas (including `*/*` and
  vendor media types) and enum values, and exits non-zero when endpoints,
  schemas or all responses are missing.
- CI gates the committed `dist-bundle` and runs the drift assertions on a
  weekly schedule when `CONTRACT_OPENAPI_URL` is configured.

## 1.3.0 — 2026-12-08

### Fixed

- `vitrine.getRestaurant()` without an identifier now throws
  `MISSING_RESTAURANT_ID` instead of calling `/api/public/restaurants/`.
- `VitrineOrderRequest` gained `termsAccepted` (required by the backend) and
  `locale`, closing a contract drift the snapshot test had missed.
- New `orders.stageCart()` / `orders.restoreCart()` for abandoned-checkout
  recovery.
- `vitrine.getMenu()` and `orders.getOrderingMenu()` accept a `locale`
  (`fr|en|ar`) and surface `LOCALE_NOT_PUBLISHED` cleanly.
- Single-file bundle version/licence banner is read from `package.json`
  (was hardcoded to `1.0.0` / MIT).
- README examples no longer use removed fields (`orderType`,
  `deliveryLocation`, `supplementIds`, `getOrderHistory`, `driverLocation`).
- `VitrineConfigResponse` models the complete backend DTO instead of a loose
  `[key: string]: any` subset.

### Contract & CI

- Contract snapshot refreshed from a live backend; drift assertions updated to
  the real `query` compatibility alias (`getQuery()` → `searchTerm`) — the SDK
  still sends `searchTerm`.
- Contract whitelist covers the staged-cart endpoints.
- Contract-drift CI job now uses pnpm (it previously ran `npm ci` without a
  lockfile and could never pass); both jobs pin Node 24.22.3.

### Documentation

- Proprietary licence (not MIT), no stale TypeScript-version claim.
- Verified for release: strict typecheck, example typecheck, full test suite,
  `pnpm audit --prod` clean, `npm pack` ships dist + ESM + bundle + docs.

## 1.2.0 — 2026-11-03

### Removed (out of scope)

The SDK is now **storefront-only**, and the boundary is enforced at runtime
rather than documented.

- `vitrine.getConfig()` — the backend endpoint is restricted to administrative
  roles and API keys. Use `vitrine.getPublicConfig()`.
- `vitrine.getTemplates()` — site-builder catalogue, a backoffice concern.
- `vitrine.validateApiKey()`, `client.getApiKey()`, `client.setApiKey()` and the
  `apiKey` / `allowApiKeyHeader` config — a browser storefront never holds an
  API key.
- Types `ValidateApiKeyResponse`, `TemplateResponse`, `CustomerRefreshTokenRequest`
  and `DriverGpsLocation` (all described shapes that no longer exist).
- The `vercel.json` / `netlify.toml` deploy configs: this is a library, not a site.

### Added

- `scope: 'storefront' | 'all'` (default `'storefront'`), enforced in the
  transport. Any path outside `/api/public/**`, `/api/auth/customers/**`,
  `/api/customers/**`, `/api/notifications/customers/**` and the public vitrine
  reads throws `OUT_OF_SCOPE_ENDPOINT` (HTTP 403) **before** the network call —
  including through the generic `http.request()` escape hatch.
- `isStorefrontEndpoint()` and `normalizeEndpointPath()` are exported.
- `test/scope.test.mjs`: scans every endpoint literal in `src/`, proves the
  privileged surfaces are refused, blocks `..` and encoded separators, and fails
  if a backoffice method is re-introduced.

### Fixed

- `RestorinoApiError` identity across the dual build: the CJS and ESM entries
  create two class objects, so `instanceof` failed in one direction and a
  consumer's error switch fell through to `default`. Identity now uses a
  `Symbol.for` brand shared by both builds (a look-alike object is rejected).
- `scope` can no longer be widened after construction: `configure({ scope })` is
  ignored, so application code cannot opt into privileged routes at runtime.
- A `200 { success: false }` answer no longer counts as a token refresh — it
  replayed the request with the same credentials and surfaced a secondary 401
  instead of the real cause.
- `createPcmPlayer()` now exposes `close()` to release its `AudioContext`;
  browsers cap simultaneous contexts (~6), so a player per session silently
  stopped working after a few calls.
- `getPublicConfig`, `getSchemaOrg`, `getSeoMeta*`, `getCategoryBySlug` and
  `getProductBySlug` now throw `MISSING_TENANT_ID` instead of building an empty
  path segment (`/api/vitrine//public`).

## 1.1.0 — 2026-11-03

The client was aligned with the backend's actual wire format. **This release
contains breaking changes**; the 1.0.0 types described an API that never existed.

### Breaking

- **Authentication is cookie-based.** `credentials` now defaults to `'include'`.
  `login()`/`register()` return `{ customer, loyalty }` with **no token**
  (`CustomerAuthResponse.token` is now optional). Use `auth.getMe()` to check
  the session.
- **Token storage defaults to `memory`.** `storageType: 'localStorage'` is now an
  explicit opt-in; it was previously the implicit default.
- **Order creation payloads:** `orderType` → `deliveryMethod`
  (`'delivery' | 'takeout' | 'dine-in'`); `paymentMethod` values are lowercase;
  `deliveryLocation`/`street` → `customerLocation`/`address`; each item requires
  `totalPrice`; supplements are objects, not id arrays.
- **Order responses:** `totalAmount`/`subtotalAmount`/`discountAmount` →
  `total`/`subtotal`/`discount`; `trackingToken` removed (parse `trackingUrl`).
- **Enumerations:** `OrderStatus` gained `COMPLETED`, `REFUSED`, `REFUNDED`,
  `PENDING_VERIFICATION`. `DeliveryStatus` is now
  `PENDING|ASSIGNED|PICKED_UP|IN_TRANSIT|DELIVERED|FAILED|CANCELLED`.
  `RewardType` is now `DISCOUNT|PERCENTAGE|FREE_ITEM|CASHBACK|CUSTOM`.
- **Field renames:** `restaurant.id` → `restaurantId`; `cuisines[]` →
  `cuisineType`; `rating.averageRating` → `overallRating`; `reward.pointsCost` →
  `pointsRequired`; `testimonial.comment` → `content`; notification
  `type`/`read`/`actionUrl` → `notificationType`/`isRead`/`actionButtonUrl`;
  `partySize`/`reservationTime` → `numberOfGuests` + ISO `reservationDate`;
  `confirmPasswordReset({ code })` → `{ resetCode }`;
  `changePassword` now requires `confirmPassword`.
- **Return shapes:** `vitrine.getReviews()` returns
  `{ reviews, totalReviews, averageRating, ... }` (not a `Page`);
  `vitrine.getTestimonials()` returns a `Page`; `vitrine.search()` resolves to
  `Page<RestaurantSearchResponse>`; `customer.getOrders()` resolves to
  `Page<CustomerOrder>`.
- **`resolveCustomDomain()`** returns `{ found: false }` on 404 instead of throwing.
- **Live Agent** mints a session grant before connecting; adds
  `confirmAction()`, `interrupt()`, `getAudioMeta()`; transcript roles are
  normalised to `'user' | 'assistant'`.
- **Packaging:** the phantom `module` field (it pointed at a file `tsc` never
  built) and the non-importable `./bundle` export were removed. The package now
  ships a real dual build — ESM in `dist/esm` (`type: module`, explicit
  extensions) and CommonJS in `dist` — with `main`/`module`/`types`/`exports`
  all pointing at files that exist.

### Added

- `onRequest` / `onResponse` observability hooks (no headers, no query string).
- `RestorinoApiError.requestId` (from `x-request-id`) and `retryAfterMs`
  (honoured for 429/503 backoff).
- `createPcmPlayer()` — Web Audio player for the Live Agent PCM stream, with
  sample-rate updates from `AUDIO_META`.
- `Idempotency-Key` on order and reservation creation.
- CSRF double-submit (`XSRF-TOKEN` → `X-XSRF-TOKEN`) and
  `X-Device-Fingerprint` handling.
- `examples/vanilla/` — a runnable, type-checked reference funnel.
- `test/contract-drift.test.mjs` + `contract/contract.snapshot.json`, generated
  from the backend OpenAPI document.
- Dual ESM/CJS build (`dist/esm` + `dist`), guarded by `test/packaging.test.mjs`.
- `unrefTimers` option on `watchOrder` / `watchDelivery` so a Node process can
  exit while a watcher is armed.
- Contract drift now asserts field **types**, not only names, for the money,
  status, quantity and boolean fields the SDK renders.
- CI workflow running type-checks, all tests, `npm audit`, and an opt-in
  backend contract-drift job.

### Fixed

- `watchOrder` / `watchDelivery` never terminated (polled a field that does not
  exist). Both now stop on real terminal statuses and are bounded by
  `maxDurationMs` and `maxConsecutiveErrors`.
- `setToken(token)` silently wiped the refresh token.
- `charge` of a 409 was retried up to twice even with `retries: 0`, and
  non-idempotent POSTs were replayed without a key.
- A 401 on a public endpoint (e.g. a failed login) cleared the active session.
- A completed logout could be undone by an in-flight token refresh.
- Non-JSON 2xx responses were cast to the expected type; they now throw
  `INVALID_RESPONSE`.
- `AbortSignal` listeners leaked on every request sharing a signal.
- Local cart math ignored tax, extras, minimum order and the free-delivery
  threshold.

### Security

- Tokens are no longer written to `localStorage` by default.
- `baseUrl` is validated (rejects `javascript:`, `data:`, `file:`,
  protocol-relative URLs and embedded credentials) on both construction and
  reconfiguration.
- `getConfig()` returns a copy, so callers cannot mutate `baseUrl`/`apiKey`.
- Error bodies are capped at 8 KB before being retained.

## 1.0.0 — Initial release

First published shape of the client. Not compatible with the backend: it assumed
a Bearer-token API and field names that do not exist server-side.
