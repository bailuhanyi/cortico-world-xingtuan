const STOP_WORDS = new Set([
  '的', '了', '呢', '吗', '啊', '就', '都', '也', '还', '是',
  '我', '你', '他', '她', '它', '这', '那', '有', '在',
]);

const WORD_SEP = /[\s\p{P}\p{S}]+/u;

function isCjk(ch: string): boolean {
  const code = ch.codePointAt(0)!;
  return (code >= 0x4e00 && code <= 0x9fff)
    || (code >= 0x3400 && code <= 0x4dbf)
    || (code >= 0xf900 && code <= 0xfaff);
}

export function tokenize(text: string): string[] {
  const tokens: string[] = [];
  const seen = new Set<string>();
  const push = (token: string) => {
    if (!token || STOP_WORDS.has(token) || seen.has(token)) return;
    seen.add(token);
    tokens.push(token);
  };
  const parts = text.split(/([\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]+)/u);
  for (const part of parts) {
    if (!part) continue;
    if (isCjk(part[0])) {
      if (part.length === 1) push(part);
      else for (let i = 0; i + 1 < part.length; i++) push(part.slice(i, i + 2));
    } else {
      for (const word of part.toLowerCase().split(WORD_SEP)) push(word);
    }
  }
  return tokens;
}

export function bigrams(value: string): Set<string> {
  const text = String(value ?? '').toLowerCase().replace(/\s+/g, ' ');
  const result = new Set<string>();
  if (text.length < 2) {
    if (text) result.add(text);
    return result;
  }
  for (let i = 0; i <= text.length - 2; i++) {
    const gram = text.slice(i, i + 2);
    if (gram.trim()) result.add(gram);
  }
  return result;
}

export function jaccardSets(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let intersection = 0;
  for (const value of a) if (b.has(value)) intersection++;
  return intersection / (a.size + b.size - intersection);
}

export function jaccardText(a: string, b: string): number {
  const left = bigrams(a);
  const right = bigrams(b);
  if (!left.size && !right.size) return 1;
  return jaccardSets(left, right);
}

export function dfTable(
  entries: Iterable<{ text?: unknown; invalid?: boolean; hidden?: boolean }>,
  grams: (text: string) => Set<string> = bigrams,
): Map<string, number> {
  const df = new Map<string, number>();
  for (const entry of entries) {
    for (const gram of grams(String(entry.text || '').slice(0, 200))) df.set(gram, (df.get(gram) || 0) + 1);
  }
  return df;
}
