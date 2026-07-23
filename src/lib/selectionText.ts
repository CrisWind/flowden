import { normalizeText } from './selectors';

export function getBestEffortSelectionText(): { text: string; source: 'range-treewalker' | 'selection-tostring' | 'empty' } {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) {
    return { text: '', source: 'empty' };
  }

  const raw = normalizeText(selection.toString());
  const reconstructed = normalizeText(reconstructSelectionText(selection));

  if (reconstructed && (!raw || reconstructed.length >= raw.length)) {
    return { text: reconstructed, source: 'range-treewalker' };
  }

  if (raw) {
    return { text: raw, source: 'selection-tostring' };
  }

  return { text: reconstructed, source: reconstructed ? 'range-treewalker' : 'empty' };
}

function reconstructSelectionText(selection: Selection): string {
  const chunks: string[] = [];

  for (let index = 0; index < selection.rangeCount; index += 1) {
    const range = selection.getRangeAt(index);
    const root = range.commonAncestorContainer.nodeType === Node.TEXT_NODE ? range.commonAncestorContainer.parentElement : (range.commonAncestorContainer as Element | null);
    if (!root) continue;

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        return range.intersectsNode(node) && normalizeText(node.textContent ?? '') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      },
    });

    const rangeParts: string[] = [];
    let node: Node | null = walker.nextNode();
    while (node) {
      const text = normalizeText(node.textContent ?? '');
      if (text) rangeParts.push(text);
      node = walker.nextNode();
    }

    if (!rangeParts.length) {
      const fallback = normalizeText(range.toString());
      if (fallback) chunks.push(fallback);
      continue;
    }

    chunks.push(rangeParts.join(' '));
  }

  return chunks.join(' ');
}

