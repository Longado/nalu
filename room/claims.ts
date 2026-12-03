// Deterministic checks for remembered claims. No model is called: a quote either appears in its
// source or it does not, and every number in a claim must appear in its quote.
// Ported from office-reimagined/docserver/store.ts (checkClaim), where binding to the exact quote
// instead of the whole source removed most false alarms.

/** Compare text loosely: width, case, whitespace and quote marks don't count. */
export const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s"'“”‘’「」『』《》]/g, '');

/** Numbers in a text, with thousands separators removed: "1,200 元" → ["1200"]. */
export const numbers = (s: string) => s.normalize('NFKC').replace(/(\d),(\d{3})/g, '$1$2').match(/\d+(?:\.\d+)?/g) ?? [];

export const quoteFound = (source: string, quote: string) => norm(quote).length > 0 && norm(source).includes(norm(quote));

/** Numbers in the claim that neither the quote nor the source's title back up. */
export function unsupportedNumbers(fact: string, quote: string, context = ''): string[] {
  const have = new Set(numbers(`${quote}\n${context}`));
  return [...new Set(numbers(fact).filter(n => !have.has(n)))];
}

export type ClaimSourceKind = 'doc' | 'share' | 'message' | 'whisper';
export const SOURCE_LABEL: Record<ClaimSourceKind, string> = { doc: '文档', share: '分享', message: '频道消息', whisper: '悄悄话' };

export type ClaimProblem =
  | { code: 'source_gone' }
  | { code: 'quote_missing' }
  | { code: 'number_unsupported'; numbers: string[] }
  | { code: 'expired'; at: string };

export function problemText(p: ClaimProblem): string {
  switch (p.code) {
    case 'source_gone': return '来源已经不在了';
    case 'quote_missing': return '来源改过，引用的原话找不到了';
    case 'number_unsupported': return `数字没有出处：${p.numbers.join('、')}`;
    case 'expired': return `${p.at.slice(0, 10)} 已过期`;
  }
}
