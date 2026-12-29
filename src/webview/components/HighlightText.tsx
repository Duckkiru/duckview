// Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru)
// All Rights Reserved.

import type { ReactElement } from 'react';
import { findTextHighlightRanges, type SmartSearchOptions } from '../../core/textSearch';

interface HighlightProps extends SmartSearchOptions {
  text: string;
  query: string;
  /** Optional 0-based index of the match within this text to mark as active */
  activeMatchIndex?: number;
}

export function HighlightText({
  text,
  query,
  matchExact,
  useRegex,
  activeMatchIndex = -1,
}: HighlightProps) {
  if (!text || !query.trim()) return <>{text}</>;
  const ranges = findTextHighlightRanges(text, query, { matchExact, useRegex });
  if (ranges.length === 0) return <>{text}</>;

  const nodes: Array<string | ReactElement> = [];
  let cursor = 0;
  for (let i = 0; i < ranges.length; i++) {
    const [s, e] = ranges[i];
    if (s > cursor) nodes.push(text.slice(cursor, s));
    nodes.push(
      <mark
        key={`${s}-${e}-${i}`}
        className={i === activeMatchIndex ? 'ufv-hl ufv-hl-active' : 'ufv-hl'}
      >
        {text.slice(s, e)}
      </mark>,
    );
    cursor = e;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return <>{nodes}</>;
}

/**
 * Safely highlights text matches inside an already-sanitized HTML container
 * by walking ONLY text nodes (never touches tags, attributes, or inline styles).
 * Returns total number of highlighted matches.
 */
export function applyDomHighlights(
  container: HTMLElement | null,
  query: string,
  opts: SmartSearchOptions,
  activeIndex: number,
): number {
  if (!container) return 0;

  // Unwrap any previous highlight <mark data-ufv-hl> nodes first
  const prevMarks = container.querySelectorAll('mark[data-ufv-hl="1"]');
  prevMarks.forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    parent.replaceChild(document.createTextNode(mark.textContent ?? ''), mark);
    parent.normalize();
  });

  const trimmed = query.trim();
  if (!trimmed) return 0;

  const textNodes: Text[] = [];
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let cur = walker.nextNode();
  while (cur) {
    if (cur.nodeValue && cur.nodeValue.trim().length > 0) {
      textNodes.push(cur as Text);
    }
    cur = walker.nextNode();
  }

  let matchCounter = 0;
  let activeEl: HTMLElement | null = null;

  for (const node of textNodes) {
    const val = node.nodeValue ?? '';
    const ranges = findTextHighlightRanges(val, trimmed, opts);
    if (ranges.length === 0) continue;

    const frag = document.createDocumentFragment();
    let cursor = 0;
    for (const [s, e] of ranges) {
      if (s > cursor) frag.appendChild(document.createTextNode(val.slice(cursor, s)));
      const mark = document.createElement('mark');
      mark.setAttribute('data-ufv-hl', '1');
      const isActive = matchCounter === activeIndex;
      mark.className = isActive ? 'ufv-hl ufv-hl-active' : 'ufv-hl';
      mark.textContent = val.slice(s, e);
      if (isActive) activeEl = mark;
      matchCounter++;
      frag.appendChild(mark);
      cursor = e;
    }
    if (cursor < val.length) frag.appendChild(document.createTextNode(val.slice(cursor)));
    node.parentNode?.replaceChild(frag, node);
  }

  if (activeEl) {
    (activeEl as HTMLElement).scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  return matchCounter;
}
