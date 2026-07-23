import { normalizeText } from './selectors';

export type PointHit = {
  node: Node | null;
  offset: number;
  textPreview: string;
};

export type ReconstructedSelection = {
  range: Range | null;
  text: string;
  startHit: PointHit | null;
  endHit: PointHit | null;
  swapped: boolean;
  source: 'caret-range-from-point' | 'caret-position-from-point' | 'empty';
};

export function hitTestPoint(x: number, y: number): PointHit {
  const rangeHit = getHitFromCaretRangeFromPoint(x, y);
  if (rangeHit.node) return rangeHit;

  const positionHit = getHitFromCaretPositionFromPoint(x, y);
  if (positionHit.node) return positionHit;

  return { node: null, offset: 0, textPreview: '' };
}

export function reconstructSelectionFromPoints(
  start: { x: number; y: number } | null,
  end: { x: number; y: number } | null,
): ReconstructedSelection {
  if (!start || !end) {
    return { range: null, text: '', startHit: null, endHit: null, swapped: false, source: 'empty' };
  }

  const startHit = hitTestPoint(start.x, start.y);
  const endHit = hitTestPoint(end.x, end.y);
  if (!startHit.node || !endHit.node) {
    return { range: null, text: '', startHit, endHit, swapped: false, source: 'empty' };
  }

  const range = document.createRange();
  let swapped = false;

  try {
    range.setStart(startHit.node, startHit.offset);
    range.setEnd(endHit.node, endHit.offset);
  } catch {
    try {
      range.setStart(endHit.node, endHit.offset);
      range.setEnd(startHit.node, startHit.offset);
      swapped = true;
    } catch {
      return { range: null, text: '', startHit, endHit, swapped: false, source: 'empty' };
    }
  }

  if (range.collapsed) {
    const ordered = compareBoundaryPoints(startHit, endHit);
    if (ordered > 0) {
      try {
        range.setStart(endHit.node, endHit.offset);
        range.setEnd(startHit.node, startHit.offset);
        swapped = true;
      } catch {
        return { range: null, text: '', startHit, endHit, swapped, source: 'empty' };
      }
    }
  }

  const text = extractTextFromRange(range);
  return {
    range,
    text,
    startHit,
    endHit,
    swapped,
    source: startHit.node ? 'caret-range-from-point' : 'caret-position-from-point',
  };
}

export function previewHit(hit: PointHit | null): string {
  if (!hit?.textPreview) return '';
  return hit.textPreview.slice(0, 20);
}

function extractTextFromRange(range: Range): string {
  const fragment = range.cloneContents();
  const parts: string[] = [];
  const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);

  let node = walker.nextNode();
  while (node) {
    const text = normalizeText(node.textContent ?? '');
    if (text) parts.push(text);
    node = walker.nextNode();
  }

  if (!parts.length) {
    return normalizeText(range.toString());
  }

  return normalizeText(parts.join(' '));
}

function getHitFromCaretRangeFromPoint(x: number, y: number): PointHit {
  const caretRangeFromPoint = document.caretRangeFromPoint?.bind(document);
  if (!caretRangeFromPoint) return { node: null, offset: 0, textPreview: '' };

  const range = caretRangeFromPoint(x, y);
  if (!range) return { node: null, offset: 0, textPreview: '' };

  const node = range.startContainer;
  return {
    node,
    offset: range.startOffset,
    textPreview: normalizeText(node.textContent ?? ''),
  };
}

function getHitFromCaretPositionFromPoint(x: number, y: number): PointHit {
  const caretPositionFromPoint = document.caretPositionFromPoint?.bind(document);
  if (!caretPositionFromPoint) return { node: null, offset: 0, textPreview: '' };

  const position = caretPositionFromPoint(x, y);
  if (!position) return { node: null, offset: 0, textPreview: '' };

  return {
    node: position.offsetNode,
    offset: position.offset,
    textPreview: normalizeText(position.offsetNode.textContent ?? ''),
  };
}

function compareBoundaryPoints(startHit: PointHit, endHit: PointHit): number {
  if (!startHit.node || !endHit.node) return 0;

  if (startHit.node === endHit.node) return startHit.offset - endHit.offset;

  const position = startHit.node.compareDocumentPosition(endHit.node);
  if (position & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
  if (position & Node.DOCUMENT_POSITION_PRECEDING) return 1;
  return 0;
}
