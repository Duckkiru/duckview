// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// SPDX-License-Identifier: MIT

export interface SanitizeHtmlResult {
  html: string;
  blockedRemoteUrls: string[];
}

const DANGEROUS_TAG_BLOCKS = [
  'script',
  'iframe',
  'object',
  'embed',
  'applet',
  'noscript',
  'template',
  'math',
  'form',
  'input',
  'button',
  'textarea',
  'select',
];

const DANGEROUS_VOID_TAGS = ['base', 'meta', 'link', 'frame', 'frameset'];

const REMOTE_URL_RE = /^(?:https?:|ftp:|\/\/)/i;
const DANGEROUS_SCHEME_RE = /^\s*(?:javascript|vbscript|file|data\s*:\s*text\/html)/i;

/**
 * Pure-Node HTML sanitizer + remote resource blocker (tracking pixel defense).
 * Webview additionally passes rendered HTML through DOMPurify as defense-in-depth.
 */
export function sanitizeUntrustedHtml(
  rawHtml: string,
  options: { allowRemoteResources?: boolean; isSvg?: boolean } = {},
): SanitizeHtmlResult {
  const blockedRemoteUrls: string[] = [];
  let html = rawHtml;

  // 1. Strip dangerous tag blocks including their inner text
  const blockTags = options.isSvg
    ? [...DANGEROUS_TAG_BLOCKS, 'foreignObject', 'animate', 'set']
    : DANGEROUS_TAG_BLOCKS;

  for (const tag of blockTags) {
    const blockRe = new RegExp(`<\\s*${tag}\\b[^>]*>[\\s\\S]*?<\\s*\\/\\s*${tag}\\s*>`, 'gi');
    html = html.replace(blockRe, '');
    const selfCloseRe = new RegExp(`<\\s*${tag}\\b[^>]*\\/?>`, 'gi');
    html = html.replace(selfCloseRe, '');
  }

  // 2. Strip dangerous void tags (meta refresh, base href, remote stylesheet link)
  for (const tag of DANGEROUS_VOID_TAGS) {
    const re = new RegExp(`<\\s*${tag}\\b[^>]*>`, 'gi');
    html = html.replace(re, '');
  }

  // 3. Strip all inline event handlers (on*="...", on*='...', on*=unquoted)
  html = html.replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  // 4. Strip CSS @import and remote url(...) in inline styles
  html = html.replace(/@import\s+(?:url\([^)]*\)|["'][^"']*["'])[^;]*;?/gi, (m) => {
    blockedRemoteUrls.push(m.trim());
    return '';
  });
  html = html.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, _q, target: string) => {
    const trimmed = target.trim();
    if (DANGEROUS_SCHEME_RE.test(trimmed)) {
      return 'url("")';
    }
    if (!options.allowRemoteResources && REMOTE_URL_RE.test(trimmed)) {
      blockedRemoteUrls.push(trimmed);
      return 'url("")';
    }
    return full;
  });

  // 5. Inspect & sanitize src, href, xlink:href, poster, srcset attributes
  html = html.replace(
    /\b(src|href|xlink:href|poster|action|formaction)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (full, attr: string, dq?: string, sq?: string, uq?: string) => {
      const value = (dq ?? sq ?? uq ?? '').trim();
      const attrLower = attr.toLowerCase();

      if (DANGEROUS_SCHEME_RE.test(value)) {
        return `${attr}=""`;
      }

      if (!options.allowRemoteResources && REMOTE_URL_RE.test(value)) {
        if (attrLower === 'src' || attrLower === 'poster' || attrLower === 'xlink:href') {
          blockedRemoteUrls.push(value);
          return `data-blocked-remote="1" ${attr}=""`;
        }
        if (attrLower === 'href') {
          // Keep safe external links as non-auto-loading anchor data (never auto-fetched)
          return `${attr}="${escapeAttr(value)}" rel="noopener noreferrer"`;
        }
      }

      return full;
    },
  );

  // 6. Strip srcset remote URLs when remote resources are blocked
  if (!options.allowRemoteResources) {
    html = html.replace(/\bsrcset\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (_full, dq?: string, sq?: string) => {
      const value = (dq ?? sq ?? '').trim();
      if (REMOTE_URL_RE.test(value) || /https?:\/\//i.test(value)) {
        blockedRemoteUrls.push(value);
        return 'data-blocked-srcset="1"';
      }
      return '';
    });
  }

  return {
    html,
    blockedRemoteUrls: Array.from(new Set(blockedRemoteUrls)),
  };
}

function escapeAttr(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Wraps raw SVG into an isolated base64 data URI for `<img src="...">` rendering.
 * Browsers never execute `<script>`, event handlers, or `<foreignObject>` inside `<img>`.
 */
export function buildSafeSvgImgDataUri(svgText: string): string {
  const sanitized = sanitizeUntrustedHtml(svgText, { isSvg: true, allowRemoteResources: false });
  const base64 = Buffer.from(sanitized.html, 'utf8').toString('base64');
  return `data:image/svg+xml;base64,${base64}`;
}
