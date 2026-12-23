// SPDX-License-Identifier: LicenseRef-Proprietary
// Copyright (c) 2026 Restorino (https://restorino.com). All rights reserved.
/**
 * Packed-tarball consumer smoke test.
 *
 * Packs the published package, installs the tarball into a fresh consumer
 * project (no network: the SDK has zero runtime dependencies), loads it from
 * CJS and ESM, and type-checks a small consumer against the shipped `.d.ts`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'restorino-sdk-pack-'));

const run = (command, args, options = {}) => {
  try {
    return execFileSync(command, args, { stdio: 'pipe', encoding: 'utf8', ...options });
  } catch (error) {
    const detail = [error.stdout, error.stderr].filter(Boolean).join('\n');
    throw new Error(`${command} ${args.join(' ')} failed.\n${detail || error.message}`);
  }
};

try {
  run('pnpm', ['pack', '--pack-destination', tmp], { cwd: root });
  const tarball = fs.readdirSync(tmp).find((entry) => entry.endsWith('.tgz'));
  if (!tarball) throw new Error('pnpm pack produced no tarball');

  const consumer = path.join(tmp, 'consumer');
  fs.mkdirSync(consumer, { recursive: true });
  fs.writeFileSync(
    path.join(consumer, 'package.json'),
    `${JSON.stringify({ name: 'sdk-consumer-smoke', private: true, version: '1.0.0' }, null, 2)}\n`
  );

  run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', path.join(tmp, tarball)], {
    cwd: consumer
  });

  const esmCheck = path.join(consumer, 'check.mjs');
  fs.writeFileSync(
    esmCheck,
    [
      "import { createRequire } from 'node:module';",
      "import { RestorinoClient, RestorinoApiError, createServerClient } from '@restorino/sdk';",
      'const require = createRequire(import.meta.url);',
      "const cjs = require('@restorino/sdk');",
      "if (typeof RestorinoClient !== 'function') throw new Error('ESM RestorinoClient missing');",
      "if (typeof createServerClient !== 'function') throw new Error('createServerClient missing');",
      "if (typeof RestorinoApiError !== 'function') throw new Error('ESM RestorinoApiError missing');",
      "if (typeof cjs.RestorinoClient !== 'function') throw new Error('CJS RestorinoClient missing');",
      "if (!(new RestorinoApiError(400, 'x', 'X') instanceof RestorinoApiError)) throw new Error('error identity');",
      "console.log('pack smoke ok');"
    ].join('\n')
  );

  const cjsCheck = path.join(consumer, 'check.cjs');
  fs.writeFileSync(
    cjsCheck,
    [
      "const { RestorinoClient, createServerClient } = require('@restorino/sdk');",
      "if (typeof RestorinoClient !== 'function' || typeof createServerClient !== 'function') throw new Error('CJS entry broken');",
      "console.log('cjs smoke ok');"
    ].join('\n')
  );

  run(process.execPath, [esmCheck], { cwd: consumer });
  run(process.execPath, [cjsCheck], { cwd: consumer });

  const consumerTs = path.join(consumer, 'consumer.ts');
  fs.writeFileSync(
    consumerTs,
    [
      "import { RestorinoClient, createServerClient, RestorinoApiError } from '@restorino/sdk';",
      "import type { OrderItemRequest, PublicProduct, JsonLdSchema } from '@restorino/sdk';",
      'const browser = new RestorinoClient({ baseUrl: "https://api.example.test", restaurantId: "9b2f5f2a-1c3d-4e5f-8a9b-0c1d2e3f4a5b" });',
      'const server = createServerClient({ baseUrl: "https://api.example.test", restaurantId: "9b2f5f2a-1c3d-4e5f-8a9b-0c1d2e3f4a5b", cookieHeader: "customer_token=abc", csrfToken: "csrf" });',
      'const item: OrderItemRequest = { productId: "p", productName: "n", quantity: 1, unitPrice: 2, totalPrice: 2, sizeId: "s" };',
      'async function probe(): Promise<JsonLdSchema> {',
      '  await browser.vitrine.getLiveStats();',
      '  await server.loyalty.getQrCode();',
      '  await browser.orders.watchOrderByToken("token", () => {});',
      '  const product: PublicProduct = { name: "n", price: 1, sizes: [{ id: "s", name: "M", price: 1 }] };',
      '  void item; void product;',
      '  try { return await browser.vitrine.getSchemaOrg(); } catch (e) { if (e instanceof RestorinoApiError) throw new Error(e.code); throw e; }',
      '}',
      'void probe;'
    ].join('\n')
  );
  fs.writeFileSync(
    path.join(consumer, 'tsconfig.json'),
    `${JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          strict: true,
          noEmit: true,
          skipLibCheck: false,
          lib: ['ES2022', 'DOM']
        },
        include: ['consumer.ts']
      },
      null,
      2
    )}\n`
  );
  run(
    process.execPath,
    [path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', path.join(consumer, 'tsconfig.json')],
    { cwd: consumer }
  );

  console.log('✅ packed tarball consumer smoke passed');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
