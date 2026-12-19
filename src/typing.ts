/**
 * Pure helpers for turning the prepared content into fake-typing units.
 *
 * A unit is what one physical key press produces. Indentation is emitted at
 * "Tab granularity" instead of one space per key press:
 *  - every tab character is its own unit;
 *  - spaces in a line's leading indentation are grouped up to the editor's
 *    current tab size.
 */

export type TypeUnitKind = 'newline' | 'indent' | 'text';

export interface TypeUnit {
    /** Text inserted by the next key press. */
    text: string;
    /** Position in the normalized prepared content after this unit. */
    nextIndex: number;
    kind: TypeUnitKind;
}

/** VS Code documents may use CRLF while prepared content usually uses LF. */
export function normalizeLineEndings(text: string): string {
    return text.replace(/\r\n?/g, '\n');
}

/**
 * Convert a progress index that was saved against CRLF content into the
 * equivalent index in normalized (LF) content.
 */
export function normalizeStoredIndex(originalContent: string, index: number): number {
    const safeIndex = Math.max(0, Math.min(index, originalContent.length));
    return normalizeLineEndings(originalContent.slice(0, safeIndex)).length;
}

/** VS Code reports "auto" for tab size until it has detected the file style. */
export function resolveTabSize(tabSize: unknown): number {
    if (typeof tabSize === 'number' && Number.isFinite(tabSize) && tabSize > 0) {
        return Math.max(1, Math.floor(tabSize));
    }
    return 4;
}

function isInLeadingIndentation(content: string, index: number): boolean {
    for (let i = index - 1; i >= 0; i--) {
        const char = content[i];
        if (char === '\n') {
            return true;
        }
        if (char !== ' ' && char !== '\t') {
            return false;
        }
    }
    return true;
}

/**
 * Return the unit produced by the next key press.
 * The caller must pass content with normalized line endings.
 */
export function getNextTypeUnit(content: string, index: number, tabSize: number = 4): TypeUnit | undefined {
    if (index < 0 || index >= content.length) {
        return undefined;
    }

    const char = content[index];

    if (char === '\n') {
        // 一次按键完成“换行 + 新行缩进”，与 VS Code 回车后自动缩进的观感一致：
        // 缩进字符仍然来自预设内容，所以输出结果与预设完全一致。
        let end = index + 1;
        while (end < content.length && (content[end] === ' ' || content[end] === '\t')) {
            end++;
        }
        return { text: content.slice(index, end), nextIndex: end, kind: 'newline' };
    }

    if (char === '\t') {
        return { text: '\t', nextIndex: index + 1, kind: 'indent' };
    }

    if (char === ' ' && isInLeadingIndentation(content, index)) {
        // Use one tab stop worth of spaces per key press. A shorter remainder
        // is still grouped so indentation never degrades to single spaces.
        const size = resolveTabSize(tabSize);
        let end = index;
        while (end < content.length && content[end] === ' ') {
            end++;
        }
        const length = Math.min(end - index, size);
        return {
            text: ' '.repeat(length),
            nextIndex: index + length,
            kind: 'indent'
        };
    }

    return { text: char, nextIndex: index + 1, kind: 'text' };
}

export const AUTO_CLOSE_PAIRS: Record<string, string> = {
    '(': ')',
    '[': ']',
    '{': '}',
    '"': '"',
    "'": "'",
    '`': '`'
};

function isWordChar(char: string | undefined): boolean {
    return char !== undefined && /[\p{L}\p{N}_$]/u.test(char);
}

/** True when `content[index]` is preceded by an odd number of backslashes. */
export function isEscaped(content: string, index: number): boolean {
    let backslashes = 0;
    for (let i = index - 1; i >= 0 && content[i] === '\\'; i--) {
        backslashes++;
    }
    return backslashes % 2 === 1;
}

/**
 * Whether an opening bracket/quote at `index` in normalized `content` has a
 * matching closing character ahead and should be auto-inserted as a pair.
 */
export function getAutoClosePair(content: string, index: number): string | undefined {
    const opener = content[index];
    const closer = AUTO_CLOSE_PAIRS[opener];
    if (!closer) {
        return undefined;
    }

    if (opener === closer) {
        if (isEscaped(content, index)) {
            return undefined;
        }
        // Avoid auto-closing apostrophes inside words like `don't`.
        if (opener === "'" && isWordChar(content[index - 1])) {
            return undefined;
        }
        const limit = opener === '`' ? content.length : content.indexOf('\n', index + 1);
        const end = limit === -1 ? content.length : limit;
        for (let i = index + 1; i < end; i++) {
            if (content[i] === closer && !isEscaped(content, i)) {
                return closer;
            }
        }
        return undefined;
    }

    let depth = 1;
    for (let i = index + 1; i < content.length; i++) {
        const ch = content[i];
        if (ch === opener) {
            depth++;
        } else if (ch === closer) {
            depth--;
            if (depth === 0) {
                return closer;
            }
        }
    }
    return undefined;
}

/**
 * Count how many leading characters after the caret belong to auto-inserted
 * `pendingClosers` so `restoreAll` removes them instead of leaving duplicates.
 */
export function countTrailingPendingClosers(afterCaret: string, pendingClosers: readonly string[]): number {
    let count = 0;
    for (let i = pendingClosers.length - 1; i >= 0 && count < afterCaret.length; i--) {
        if (afterCaret[count] === pendingClosers[i]) {
            count++;
        } else {
            break;
        }
    }
    return count;
}
