export function isLikelyCaptureText(text: string): boolean {
  const normalized = text.trim();
  if (!normalized) return false;
  if (normalized.length < 2) return false;
  if (/^\s*\.[\w-]+\s*\{/.test(normalized)) return false;
  if (normalized.includes('function(') || normalized.includes('=>') || normalized.includes('console.')) return false;

  const braceCount = countChars(normalized, '{') + countChars(normalized, '}');
  const pxCount = (normalized.match(/\b\d+(?:\.\d+)?px\b/g) ?? []).length;
  const rgbCount = (normalized.match(/\brgb(a)?\s*\(/g) ?? []).length;
  const punctuationNoise = countChars(normalized, ';') + countChars(normalized, ':');
  const density = (braceCount + pxCount + rgbCount + punctuationNoise) / Math.max(1, normalized.length);

  if (braceCount >= 2 && density > 0.08) return false;
  if (pxCount >= 2 && density > 0.04) return false;
  if (rgbCount >= 1 && density > 0.03) return false;
  return true;
}

function countChars(input: string, target: string): number {
  return [...input].filter((char) => char === target).length;
}

