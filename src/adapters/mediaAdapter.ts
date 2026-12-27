// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

import exifr from 'exifr';
import type { MediaPayload } from '../core/protocol';

export async function createMediaPayload(params: {
  mediaKind: 'image' | 'audio' | 'video';
  mimeType: string;
  webviewUri: string;
  fileSize: number;
  headBytes?: Uint8Array;
}): Promise<MediaPayload> {
  const exif: Record<string, string> = {};
  const warnings: string[] = [];

  if (params.mediaKind === 'image' && params.headBytes && params.headBytes.byteLength > 0) {
    try {
      const parsed = (await exifr.parse(params.headBytes, {
        tiff: true,
        exif: true,
        gps: true,
      })) as Record<string, unknown> | undefined;
      if (parsed) {
        const interestingKeys = [
          'Make',
          'Model',
          'DateTimeOriginal',
          'ImageWidth',
          'ImageHeight',
          'ExifImageWidth',
          'ExifImageHeight',
          'ExposureTime',
          'FNumber',
          'ISO',
          'FocalLength',
          'Orientation',
          'latitude',
          'longitude',
        ];
        for (const k of interestingKeys) {
          const val = parsed[k];
          if (val !== undefined && val !== null) {
            exif[k] = val instanceof Date ? val.toISOString() : String(val);
          }
        }
      }
    } catch {
      // Ignore EXIF errors for formats without EXIF blocks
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
