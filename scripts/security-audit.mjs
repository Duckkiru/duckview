import { readFileSync, existsSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const EXACT_SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const UNTRUSTED_INPUT_PARSERS = new Set([
  'fflate',
  'fast-xml-parser',
  'exceljs',
  'mammoth',
  'docx-preview',
  'jszip',
  'pdfjs-dist',
  'pdf-lib',
  'dompurify',
  'iconv-lite',
  'chardet',
  'file-type',
  'sql.js',
  'hyparquet',
  'avsc',
  'epubjs',
  'ag-psd',
  'utif',
  'libheif-js',
  'postal-mime',
  'exifr',
  'opentype.js',
  '@kenjiuno/msgreader',
  'ical.js',
  'node-forge',
  '@peculiar/x509',
  'music-metadata',
  'exifr',
  'opentype.js',
]);

let failed = false;

// 1. Check exact version pinning on all untrusted-input parsers
const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
const deps = pkg.dependencies ?? {};
const unpinned = [];

for (const [name, version] of Object.entries(deps)) {
  if (UNTRUSTED_INPUT_PARSERS.has(name) && !EXACT_SEMVER_RE.test(String(version))) {
    unpinned.push(`${name}: "${version}"`);
  }
}

if (unpinned.length > 0) {
  console.error('[security-audit] FAILED — Untrusted-input parsers must use exact pinned versions (no ^ or ~):');
  for (const item of unpinned) {
    console.error(`  - ${item}`);
  }
  failed = true;
} else {
  console.log('[security-audit] Exact version pin check PASSED.');
}

// 2. Run npm audit --omit=dev --audit-level=high
const npmExecPath = process.env.npm_execpath;
const auditResult =
  npmExecPath && existsSync(npmExecPath)
    ? spawnSync(process.execPath, [npmExecPath, 'audit', '--omit=dev', '--audit-level=high', '--json'], {
        encoding: 'utf8',
        shell: false,
      })
    : spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['audit', '--omit=dev', '--audit-level=high', '--json'], {
        encoding: 'utf8',
        shell: process.platform === 'win32',
      });

let waivers = new Set();
const waiverPath = resolve('.audit-waivers.json');
if (existsSync(waiverPath)) {
  const parsed = JSON.parse(readFileSync(waiverPath, 'utf8'));
  waivers = new Set((parsed.waivers ?? []).map((w) => String(w.id)));
}

if (auditResult.status !== 0) {
  let summary = null;
  try {
    summary = JSON.parse(auditResult.stdout || '{}');
  } catch {
    // Non-JSON error (e.g. offline)
  }

  const vulns = summary?.vulnerabilities ?? {};
  const blocking = [];
  for (const [pkgName, info] of Object.entries(vulns)) {
    const sev = String(info.severity || '').toLowerCase();
    if (sev === 'high' || sev === 'critical') {
      const viaIds = (Array.isArray(info.via) ? info.via : [])
        .map((v) => (typeof v === 'object' ? String(v.source || v.url || v.title || '') : String(v)))
        .filter(Boolean);
      const isWaived = viaIds.length > 0 && viaIds.every((id) => waivers.has(id));
      if (!isWaived) {
        blocking.push(`${pkgName} (${sev}): ${viaIds.join(', ')}`);
      }
    }
  }

  if (blocking.length > 0) {
    console.error('[security-audit] FAILED — High/Critical CVEs found in runtime dependencies:');
    for (const b of blocking) console.error(`  - ${b}`);
    failed = true;
  } else if (!summary?.metadata) {
    console.warn('[security-audit] WARNING — npm audit could not complete (offline or registry error).');
  } else {
    console.log('[security-audit] npm audit PASSED (0 unwaived High/Critical CVEs).');
  }
} else {
  console.log('[security-audit] npm audit PASSED (0 High/Critical CVEs).');
}

// 3. Optional osv-scanner if available in PATH
try {
  execFileSync('osv-scanner', ['--version'], { stdio: 'ignore', shell: false });
  const osv = spawnSync('osv-scanner', ['--lockfile=package-lock.json'], {
    stdio: 'inherit',
    shell: false,
  });
  if (osv.status !== 0) {
    console.error('[security-audit] FAILED — osv-scanner reported vulnerabilities.');
    failed = true;
  } else {
    console.log('[security-audit] osv-scanner PASSED.');
  }
} catch {
  console.log('[security-audit] osv-scanner not installed locally (skipped; enable in CI).');
}

if (failed) {
  process.exit(1);
}
