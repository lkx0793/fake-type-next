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
