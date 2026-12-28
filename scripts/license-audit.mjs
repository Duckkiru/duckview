import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const ALLOWED_LICENSES = new Set([
  'MIT',
  'MIT-0',
  'Apache-2.0',
  'BSD',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'MPL-2.0',
  '0BSD',
  'CC0-1.0',
  'Unlicense',
  'Zlib',
  'BlueOak-1.0.0',
  'CC-BY-4.0',
  'Python-2.0',
  'PSF-2.0',
]);

const FORBIDDEN_PATTERN = /\b(A?GPL|LGPL)\b/i;

function normalizeLicense(raw) {
  if (!raw) return 'UNKNOWN';
  if (typeof raw === 'string') return raw.trim();
  if (typeof raw === 'object' && typeof raw.type === 'string') return raw.type.trim();
  if (Array.isArray(raw)) {
    return raw.map((r) => normalizeLicense(r)).join(' OR ');
  }
  return 'UNKNOWN';
}

function isLicenseAllowed(expr) {
  if (!expr || expr === 'UNKNOWN') return false;
  const cleaned = expr.replace(/^\(+|\)+$/g, '').trim();
  if (ALLOWED_LICENSES.has(cleaned)) return true;

  // Dual-licensed OR expression: allowed if ANY option is in whitelist
  if (/\bOR\b/i.test(cleaned)) {
    const parts = cleaned.split(/\s+OR\s+/i).map((p) => p.replace(/[()]/g, '').trim());
    return parts.some((p) => ALLOWED_LICENSES.has(p));
  }

  // Compound AND expression: allowed only if EVERY option is in whitelist
  if (/\bAND\b/i.test(cleaned)) {
    const parts = cleaned.split(/\s+AND\s+/i).map((p) => p.replace(/[()]/g, '').trim());
    return parts.every((p) => ALLOWED_LICENSES.has(p));
  }

  if (FORBIDDEN_PATTERN.test(cleaned)) return false;
  return false;
}

const lockPath = resolve('package-lock.json');
if (!existsSync(lockPath)) {
  console.error('[license-audit] package-lock.json not found. Run npm install first.');
  process.exit(1);
}

const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
const packages = lock.packages ?? {};
const entries = [];
const violations = [];

for (const [pkgPath, meta] of Object.entries(packages)) {
  if (!pkgPath || pkgPath === '') continue;
  if (meta.dev === true || meta.optional === true) continue; // Only audit bundled production runtime dependencies

  const name = meta.name || pkgPath.replace(/^.*node_modules\//, '');
  let license = normalizeLicense(meta.license);

  if (license === 'UNKNOWN') {
    const pkgJsonPath = resolve(pkgPath, 'package.json');
    if (existsSync(pkgJsonPath)) {
      const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
      license = normalizeLicense(pkgJson.license || pkgJson.licenses);
    }
  }

  const version = meta.version || 'unknown';
  entries.push({ name, version, license });

  if (!isLicenseAllowed(license)) {
    violations.push({ name, version, license });
  }
}

entries.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));

const lines = [
  '# Third-Party Licenses',
  '',
  'Generated automatically by `scripts/license-audit.mjs` from production runtime dependencies.',
  '',
  '| Package | Version | License |',
  '| :--- | :--- | :--- |',
  ...entries.map((e) => `| \`${e.name}\` | \`${e.version}\` | ${e.license} |`),
  '',
];

writeFileSync(resolve('THIRD-PARTY-LICENSES.md'), lines.join('\n'), 'utf8');

if (violations.length > 0) {
  console.error('[license-audit] FAILED — Disallowed or unknown licenses detected:');
  for (const v of violations) {
    console.error(`  - ${v.name}@${v.version}: ${v.license}`);
  }
  process.exit(1);
}

console.log(`[license-audit] PASSED — ${entries.length} runtime dependencies verified. Wrote THIRD-PARTY-LICENSES.md.`);
