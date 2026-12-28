// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import { extractImageExif } from '../core/exifReader';
import type { MediaPayload } from '../core/protocol';

export async function createMediaPayload(params: {
  mediaKind: 'image' | 'audio' | 'video';
  mimeType: string;
  webviewUri: string;
  fileSize: number;
  headBytes?: Uint8Array;
}): Promise<MediaPayload> {
  let exif: Record<string, string> = {};
  const warnings: string[] = [];

  if (params.mediaKind === 'image' && params.headBytes && params.headBytes.byteLength > 0) {
    try {
      exif = extractImageExif(params.headBytes);
    } catch {
      exif = {};
    }
  }

  return {
    kind: 'media',
    mediaKind: params.mediaKind,
    mimeType: params.mimeType,
    srcUri: params.webviewUri,
    fileSize: params.fileSize,
    exif,
    warnings,
  };
}
