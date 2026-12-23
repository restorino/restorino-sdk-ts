// SPDX-License-Identifier: LicenseRef-Proprietary
// Copyright (c) 2026 Restorino (https://restorino.com). All rights reserved.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(__dirname, '../src');
const outDir = path.resolve(__dirname, '../dist-bundle');
const outFile = path.join(outDir, 'restorino-sdk.ts');
const packageJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'));

if (!fs.existsSync(outDir)) {
  fs.mkdirSync(outDir, { recursive: true });
}

/**
 * Liste déterministe des fichiers `.ts` d'un dossier (hors barrel `index.ts`).
 * Le manifeste était codé en dur : un nouveau module pouvait être oublié du
 * bundle sans qu'aucun test ne le voie.
 */
function listTs(relativeDir) {
  const fullDir = path.join(srcDir, relativeDir);
  return fs
    .readdirSync(fullDir)
    .filter((file) => file.endsWith('.ts') && file !== 'index.ts')
    .sort()
    .map((file) => `${relativeDir}/${file}`);
}

// Types d'abord (les déclarations sont hissées), puis l'infrastructure, les
// modules, les utilitaires et enfin le client.
const typeFiles = listTs('types');

const moduleFiles = [
  ...listTs('security'),
  ...listTs('http'),
  ...listTs('modules'),
  ...listTs('utils'),
  'client.ts'
];

function cleanContent(content) {
  return (
    content
      // Remove local imports (single-line or multi-line)
      .replace(/^import\s+[\s\S]*?from\s+['"]\.\.?\/.*?['"];?\s*$/gm, '')
      // Remove side-effect imports `import './polyfill'`
      .replace(/^import\s+['"]\.\.?\/.*?['"];?\s*$/gm, '')
      // Remove `export { X } from './...'`
      .replace(/^export\s*\{[\s\S]*?\}\s*from\s*['"]\.\.?\/.*?['"];?\s*$/gm, '')
      // Remove export * from './...'
      .replace(/^export\s+\*\s+from\s+['"]\.\.?\/.*?['"];?\s*$/gm, '')
      .trim()
  );
}

let bundled = `/**
 * Restorino TypeScript SDK - Standalone Single-File Bundle
 * Idéal pour Lovable.dev, v0, Bolt, Next.js, Vite & React.
 * 
 * Contient l'intégralité des types, modules et le RestorinoClient unifié.
 * 
 * @version ${packageJson.version}
 * @license ${packageJson.license}
 */

`;

for (const relPath of typeFiles) {
  // Pas de garde `existsSync` : un manifeste incomplet doit casser le build,
  // pas produire un bundle silencieusement amputé.
  const fullPath = path.join(srcDir, relPath);
  const content = fs.readFileSync(fullPath, 'utf8');
  bundled += `// ==========================================\n`;
  bundled += `// SOURCE: ${relPath}\n`;
  bundled += `// ==========================================\n\n`;
  bundled += cleanContent(content) + '\n\n';
}

for (const relPath of moduleFiles) {
  const fullPath = path.join(srcDir, relPath);
  const content = fs.readFileSync(fullPath, 'utf8');
  bundled += `// ==========================================\n`;
  bundled += `// SOURCE: ${relPath}\n`;
  bundled += `// ==========================================\n\n`;
  bundled += cleanContent(content) + '\n\n';
}

// Ensure default export of client
bundled += `
// Export par défaut
export default RestorinoClient;
`;

fs.writeFileSync(outFile, bundled, 'utf8');
console.log(
  `✅ Single-file standalone SDK bundle successfully generated at:\n${outFile} (${(bundled.length / 1024).toFixed(1)} KB)`
);
