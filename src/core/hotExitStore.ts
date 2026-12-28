// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import type { HexBytePatch } from './atomicWriter';
import type { ParsedWorkbook } from '../adapters/spreadsheetAdapter';
import type { PresentationSlide, ViewerKind } from './protocol';

export const MAX_HOT_EXIT_BYTES = 80 * 1024 * 1024;
const HOT_EXIT_MAGIC = 1;

export interface HotExitPayloadEnvelope {
  version: number;
  viewerKind: ViewerKind;
  originalUri: string;
  savedAtMs: number;
  bytesBase64?: string;
  textContent?: string;
  wordHtml?: string;
  slides?: PresentationSlide[];
  workbook?: ParsedWorkbook;
  hexPatches?: HexBytePatch[];
}

/**
 * Persists an unsaved editor session to VS Code's Hot Exit backup destination.
 * Enforces an 80 MB ceiling so huge files cannot exhaust IDE backup storage.
 */
export async function writeHotExitBackup(
  destFsPath: string,
  envelope: Omit<HotExitPayloadEnvelope, 'version' | 'savedAtMs'>,
): Promise<void> {
  const full: HotExitPayloadEnvelope = {
    version: HOT_EXIT_MAGIC,
    savedAtMs: Date.now(),
    ...envelope,
  };
  const json = JSON.stringify(full);
  const bytes = Buffer.from(json, 'utf8');
  if (bytes.byteLength > MAX_HOT_EXIT_BYTES) {
    throw new Error(`Hot Exit backup exceeds ${Math.round(MAX_HOT_EXIT_BYTES / (1024 * 1024))} MB limit.`);
  }
  await fs.mkdir(dirname(destFsPath), { recursive: true });
  await fs.writeFile(destFsPath, bytes, { mode: 0o600 });
}

export async function readHotExitBackup(backupId: string): Promise<HotExitPayloadEnvelope | null> {
  if (!backupId) return null;
  try {
    const stat = await fs.stat(backupId);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_HOT_EXIT_BYTES) {
      return null;
    }
    const raw = await fs.readFile(backupId, 'utf8');
    const parsed = JSON.parse(raw) as Partial<HotExitPayloadEnvelope>;
    if (parsed.version !== HOT_EXIT_MAGIC || typeof parsed.viewerKind !== 'string') {
      return null;
    }
    return parsed as HotExitPayloadEnvelope;
  } catch {
    return null;
  }
}

export async function deleteHotExitBackup(backupId: string | undefined): Promise<void> {
  if (!backupId) return;
  try {
    await fs.rm(backupId, { force: true });
  } catch {
    // Ignore missing backup files
  }
}
