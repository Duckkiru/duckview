// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

declare module 'opentype.js' {
  interface OpenTypeFont {
    names: {
      fullName?: { en?: string };
      fontFamily?: { en?: string };
      fontSubfamily?: { en?: string };
      version?: { en?: string };
      designer?: { en?: string };
      copyright?: { en?: string };
    };
    numGlyphs: number;
    unitsPerEm: number;
    glyphs: {
      get(index: number): { unicode?: number };
    };
  }
  const opentype: {
    parse(buffer: ArrayBuffer): OpenTypeFont;
  };
  export default opentype;
}
