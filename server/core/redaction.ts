export interface RedactionResult {
  redacted: string;
  didRedact: boolean;
  reasons: string[];
}

interface RedactionRule {
  reason: string;
  pattern: RegExp;
  replacement: string | ((match: string, ...groups: string[]) => string);
}

const REDACTION_RULES: RedactionRule[] = [
  {
    reason: 'ssn',
    pattern: /\b\d{3}[-\s]?\d{2}[-\s]?\d{4}\b/g,
    replacement: '[REDACTED_SSN]',
  },
  {
    reason: 'card_number',
    pattern: /\b(?:\d{4}[-\s]?){3}\d{4}\b/g,
    replacement: '[REDACTED_CARD]',
  },
  {
    reason: 'pin_or_passcode',
    pattern:
      /\b((?:pin|passcode|password|pass|otp|cvv|security\s*code|verification\s*code|access\s*code)\s*(?:is|was|:|=|#)?\s*)([a-z0-9\-_*]{3,16})\b/gi,
    replacement: '$1[REDACTED_SECRET]',
  },
  {
    reason: 'secret_before_keyword',
    pattern: /\b(\d{4,8})(\s+(?:is\s+my|as\s+my)?\s*(?:pin|passcode|otp|cvv))\b/gi,
    replacement: '[REDACTED_SECRET]$2',
  },
  {
    reason: 'account_number',
    pattern:
      /\b((?:account|acct|member|policy|subscriber|routing)\s*(?:number|num|no\.?|#|id)?\s*(?:is|:|=)?\s*)([a-z0-9\-]{5,20})\b/gi,
    replacement: '$1[REDACTED_ACCOUNT]',
  },
  {
    reason: 'long_numeric_identifier',
    pattern: /\b\d{7,16}\b/g,
    replacement: '[REDACTED_DIGITS]',
  },
];

/**
 * Scrubs PINs, passwords, passcodes, account numbers, SSNs, OTPs, and long numeric sequences
 * before any transcript line, timeline summary, log, or report leaves the core boundary.
 */
export function redactSensitiveText(input: string): RedactionResult {
  let output = input;
  const reasons = new Set<string>();

  for (const rule of REDACTION_RULES) {
    output = output.replace(rule.pattern, (...args) => {
      reasons.add(rule.reason);
      if (typeof rule.replacement === 'function') {
        return rule.replacement(args[0], ...args.slice(1));
      }
      // Support $1 / $2 capture groups cleanly
      return rule.replacement.replace(/\$(\d+)/g, (_, idxStr) => {
        const idx = Number(idxStr);
        return typeof args[idx] === 'string' ? args[idx] : '';
      });
    });
  }

  return {
    redacted: output,
    didRedact: reasons.size > 0,
    reasons: Array.from(reasons),
  };
}

export function redactDeep<T>(value: T): T {
  if (typeof value === 'string') {
    return redactSensitiveText(value).redacted as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactDeep(v);
    }
    return out as T;
  }
  return value;
}
