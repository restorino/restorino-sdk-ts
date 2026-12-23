// SPDX-License-Identifier: LicenseRef-Proprietary
// Copyright (c) 2026 Restorino (https://restorino.com). All rights reserved.
/**
 * Release preflight guard.
 *
 * Runs before publishing. Verifies:
 * - tag builds publish only when the git tag equals `v<package.version>`;
 * - CHANGELOG.md contains a dated section for the package version;
 * - the working tree is clean (no accidental untracked/modified files).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const changelog = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');

const refType = process.env.GITHUB_REF_TYPE;
const refName = process.env.GITHUB_REF_NAME;
if (refType === 'tag' && refName !== `v${pkg.version}`) {
  console.error(`❌ Tag ${refName} does not match package version v${pkg.version}.`);
  process.exit(1);
}

const escapedVersion = pkg.version.replace(/\./g, '\\.');
if (!new RegExp(`^## ${escapedVersion}\\b`, 'm').test(changelog)) {
  console.error(`❌ CHANGELOG.md has no "## ${pkg.version} — <date>" release section.`);
  process.exit(1);
}

const status = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim();
if (status) {
  console.error(`❌ Working tree is not clean:\n${status}`);
  process.exit(1);
}

console.log(
  `✅ Release preflight passed for @restorino/sdk@${pkg.version}${refName ? ` (${refName})` : ''}.`
);
