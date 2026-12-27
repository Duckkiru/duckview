// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import { execFile } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type ExternalToolKind = 'libreoffice' | 'ffmpeg' | 'sevenZip';

export interface ExternalToolOverrides {
  libreOfficePath?: string;
  ffmpegPath?: string;
  sevenZipPath?: string;
}

export class WorkspaceUntrustedError extends Error {
  constructor(tool: ExternalToolKind) {
    super(`Blocked external tool "${tool}" because this workspace is not trusted (Workspace Trust limited mode).`);
    this.name = 'WorkspaceUntrustedError';
  }
}

const TEMP_DIR_PREFIX = 'ufv-ext-';

export function getCandidateToolPaths(
  tool: ExternalToolKind,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (tool === 'libreoffice') {
    if (platform === 'win32') {
      return [
        'soffice.exe',
        'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
        'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
      ];
    }
    if (platform === 'darwin') {
      return [
        'soffice',
        '/Applications/LibreOffice.app/Contents/MacOS/soffice',
        '/opt/homebrew/bin/soffice',
        '/usr/local/bin/soffice',
      ];
    }
    return ['soffice', 'libreoffice', '/usr/bin/soffice', '/usr/lib/libreoffice/program/soffice'];
  }

  if (tool === 'ffmpeg') {
    if (platform === 'win32') {
      return ['ffmpeg.exe', 'C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe'];
    }
    if (platform === 'darwin') {
      return ['ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'];
    }
    return ['ffmpeg', '/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg'];
  }

  // sevenZip / unrar
  if (platform === 'win32') {
    return [
      '7z.exe',
      'C:\\Program Files\\7-Zip\\7z.exe',
      'C:\\Program Files (x86)\\7-Zip\\7z.exe',
      'unrar.exe',
    ];
  }
  if (platform === 'darwin') {
    return ['7z', '7zz', '/opt/homebrew/bin/7z', '/opt/homebrew/bin/7zz', 'unrar', '/opt/homebrew/bin/unrar'];
  }
  return ['7z', '7za', '/usr/bin/7z', 'unrar', '/usr/bin/unrar'];
}

async function isExecutableAvailable(candidate: string): Promise<boolean> {
  if (candidate.includes('/') || candidate.includes('\\')) {
    return existsSync(candidate);
  }
  try {
    const whichCmd = process.platform === 'win32' ? 'where.exe' : 'which';
    await execFileAsync(whichCmd, [candidate], { timeout: 2000, shell: false });
    return true;
  } catch {
    return false;
  }
}

export async function detectExternalTool(
  tool: ExternalToolKind,
  overrides: ExternalToolOverrides = {},
): Promise<string | null> {
  const overrideMap: Record<ExternalToolKind, string | undefined> = {
    libreoffice: overrides.libreOfficePath,
    ffmpeg: overrides.ffmpegPath,
    sevenZip: overrides.sevenZipPath,
  };
  const override = overrideMap[tool]?.trim();
  if (override) {
    return (await isExecutableAvailable(override)) ? override : null;
  }

  const candidates = getCandidateToolPaths(tool);
  for (const candidate of candidates) {
    if (await isExecutableAvailable(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Safely invokes an external local binary using execFile with argument arrays and shell:false.
 * Hard-gated by VS Code Workspace Trust.
 */
export async function runTrustedExternalTool(params: {
  tool: ExternalToolKind;
  toolPath: string;
  args: string[];
  isWorkspaceTrusted: boolean;
  timeoutMs?: number;
  cwd?: string;
}): Promise<{ stdout: string; stderr: string }> {
  if (!params.isWorkspaceTrusted) {
    throw new WorkspaceUntrustedError(params.tool);
  }

  const { stdout, stderr } = await execFileAsync(params.toolPath, params.args, {
    cwd: params.cwd,
    timeout: params.timeoutMs ?? 30_000,
    maxBuffer: 10 * 1024 * 1024,
    shell: false,
    windowsHide: true,
  });

  return { stdout: String(stdout), stderr: String(stderr) };
}

export async function createIsolatedTempDir(): Promise<{ dirPath: string; cleanup: () => Promise<void> }> {
  const dirPath = join(tmpdir(), `${TEMP_DIR_PREFIX}${randomUUID()}`);
  await fs.mkdir(dirPath, { recursive: true, mode: 0o700 });
  return {
    dirPath,
    cleanup: async () => {
      await fs.rm(dirPath, { recursive: true, force: true }).catch(() => {});
    },
  };
}

export async function sweepOrphanedTempDirs(maxAgeMs = 60 * 60 * 1000): Promise<void> {
  try {
    const entries = await fs.readdir(tmpdir(), { withFileTypes: true });
    const now = Date.now();
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith(TEMP_DIR_PREFIX)) continue;
      const fullPath = join(tmpdir(), entry.name);
      const stat = await fs.stat(fullPath).catch(() => null);
      if (stat && now - stat.mtimeMs > maxAgeMs) {
        await fs.rm(fullPath, { recursive: true, force: true }).catch(() => {});
      }
    }
  } catch {
    // Best-effort cleanup
  }
}

export async function convertDocumentToPdfWithLibreOffice(params: {
  inputFilePath: string;
  libreOfficePath: string;
  isWorkspaceTrusted: boolean;
  timeoutMs?: number;
}): Promise<{ pdfBytes: Uint8Array }> {
  const { dirPath, cleanup } = await createIsolatedTempDir();
  const profileDir = join(dirPath, 'lo-profile');
  const outDir = join(dirPath, 'out');
  await fs.mkdir(profileDir, { recursive: true });
  await fs.mkdir(outDir, { recursive: true });

  const profileUri = `file:///${profileDir.replace(/\\/g, '/')}`;

  try {
    await runTrustedExternalTool({
      tool: 'libreoffice',
      toolPath: params.libreOfficePath,
      isWorkspaceTrusted: params.isWorkspaceTrusted,
      timeoutMs: params.timeoutMs ?? 30_000,
      cwd: dirPath,
      args: [
        '--headless',
        '--norestore',
        '--nolockcheck',
        '--nodefault',
        `-env:UserInstallation=${profileUri}`,
        '--convert-to',
        'pdf',
        '--outdir',
        outDir,
        params.inputFilePath,
      ],
    });

    const outFiles = await fs.readdir(outDir);
    const pdfName = outFiles.find((f) => f.toLowerCase().endsWith('.pdf'));
    if (!pdfName) {
      throw new Error('LibreOffice completed without producing a PDF file.');
    }
    const buf = await fs.readFile(join(outDir, pdfName));
    return { pdfBytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) };
  } finally {
    await cleanup();
  }
}
