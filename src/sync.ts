import { normalizeLineEndings } from './typing';

/**
 * Keeps the preset progress in sync with the real document.
 *
 * The progress must never be derived from the beginning of the document: the
 * user usually starts fake typing in a file that already contains code, and a
 * native completion can insert text that is not part of the preset. Matching
 * from offset 0 in those situations collapsed the progress to the first
 * differing character, which made every later key press repeat the same
 * preset character — including repeated line breaks ("空行" spam).
 *
 * Instead the progress is anchored at the caret: only the text in front of the
 * caret can contain fake typed output, so the progress is the longest prefix
 * of the preset that is also a suffix of that text.
 */

function buildFailureTable(pattern: string): number[] {
    const failure = new Array<number>(pattern.length).fill(0);
    let matched = 0;
    for (let i = 1; i < pattern.length; i++) {
        while (matched > 0 && pattern[i] !== pattern[matched]) {
            matched = failure[matched - 1];
        }
        if (pattern[i] === pattern[matched]) {
            matched++;
        }
        failure[i] = matched;
    }
    return failure;
}

/**
 * Length of the longest prefix of `preset` that is a suffix of `typedText`.
 * `previousIndex` is only a hint: when the document still ends with exactly
 * that much preset text the answer is returned without scanning.
 */
export function findPresetIndex(typedText: string, preset: string, previousIndex: number = 0): number {
    const text = normalizeLineEndings(typedText);
    const content = normalizeLineEndings(preset);
    if (content.length === 0) {
        return 0;
    }
    if (text.endsWith(content)) {
        // 预设已经完整输出到光标处。
        return content.length;
    }

    const hint = Math.max(0, Math.min(previousIndex, content.length));
    if (hint > 0 && text.length === hint && text === content.slice(0, hint)) {
        return hint;
    }

    const failure = buildFailureTable(content);
    let matched = 0;
    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        while (matched > 0 && char !== content[matched]) {
            matched = failure[matched - 1];
        }
        if (char === content[matched]) {
            matched++;
        }
        if (matched === content.length) {
            // Full preset matched; keep scanning for a longer suffix by
            // falling back to the border of the whole pattern.
            matched = failure[matched - 1];
        }
    }
    return matched;
}

/**
 * Whether a unit needs the document's own line ending when inserted. VS Code
 * normalizes inserted `\n` on its own, but being explicit keeps CRLF documents
 * byte-identical and avoids mixed endings in providers that listen to edits.
 */
export function applyDocumentEol(text: string, eol: string): string {
    return text.includes('\n') ? text.split('\n').join(eol) : text;
}

/**
 * Map an offset in `normalizeLineEndings(text)` back to an offset in `text`.
 * CRLF removes one character when normalized, so raw and normalized offsets
 * diverge after the first Windows newline. Offsets past either end clamp.
 */
export function normalizedOffsetToDocumentOffset(text: string, normalizedOffset: number): number {
    if (normalizedOffset <= 0) {
        return 0;
    }
    let rawOffset = 0;
    let normalized = 0;
    while (rawOffset < text.length && normalized < normalizedOffset) {
        if (text[rawOffset] === '\r' && text[rawOffset + 1] === '\n') {
            rawOffset += 2;
        } else {
            rawOffset += 1;
        }
        normalized += 1;
    }
    return rawOffset;
}

export interface ReconciledRegion {
    index: number;
    /** 每个实际字符是否消耗了预设中的一个字符（补全多出来的字符为 false）。 */
    matched: boolean[];
}

/**
 * 根据上一次观察到的“实际输入区”和本次的输入区，增量推进假打进度。
 *
 * 原生补全可能在光标处插入预设之外的文字（例如预设原本只想打出
 * `document`，用户却接受了更长的 `documentElement`）。这些额外字符不能
 * 让进度倒退，否则接下来的按键会把整段预设重新吐一遍。这里记住每个实际
 * 字符是否消耗了预设字符：向后追加时只比较新追加的部分，删除时只回退被
 * 删除且确实消耗过预设的那部分。
 */
export function reconcileTypedRegion(
    previousRegion: string,
    previousMatched: boolean[],
    currentRegion: string,
    preset: string,
    previousConsumed?: number
): ReconciledRegion {
    const previous = normalizeLineEndings(previousRegion);
    const current = normalizeLineEndings(currentRegion);
    const content = normalizeLineEndings(preset);
    let matched = previousMatched.length === previous.length
        ? previousMatched.slice()
        : new Array<boolean>(previous.length).fill(true);
    const consumed = previousConsumed === undefined
        ? matched.reduce((count, flag) => count + (flag ? 1 : 0), 0)
        : Math.max(0, Math.min(previousConsumed, content.length));
    if (current.length === 0) {
        return { index: 0, matched: [] };
    }
    // 找到编辑后的公共前缀。公共前缀之前的字符没有变化，保留它们的消费标记；
    // 公共前缀之后无论是追加、退格还是原生补全替换标识符，都先释放旧后缀
    // 消耗的预设字符，再用新后缀继续匹配。这样补全成不同名字也不会让进度归零。
    let common = 0;
    while (common < previous.length && common < current.length && previous[common] === current[common]) {
        common++;
    }
    const prefixMatched = matched.slice(0, common);
    let nextIndex = consumed;
    const suffix = current.slice(common);
    if (common === current.length && common < previous.length) {
        // 纯删除（退格或撤销）：只回退被删字符中确实消耗过预设的部分。
        const rollback = matched.slice(common).filter(Boolean).length;
        return { index: Math.max(0, consumed - rollback), matched: prefixMatched };
    }
    if (common < previous.length && common < current.length) {
        // 原生补全把已输入的尾部替换成了另一个名字（doc -> dog）。
        // 这是外部补全，不撤销此前已经消耗的进度；新后缀也不额外消耗预设。
        const replacedConsumed = matched.slice(common).filter(Boolean).length;
        for (let i = 0; i < suffix.length; i++) {
            // 用 true 标记继承的已消耗进度，保证之后追加/删除仍能正确计数。
            prefixMatched.push(i < replacedConsumed);
        }
        return { index: nextIndex, matched: prefixMatched };
    }
    for (const char of suffix) {
        const consumes = nextIndex < content.length && char === content[nextIndex];
        prefixMatched.push(consumes);
        if (consumes) {
            nextIndex++;
        }
    }
    return { index: nextIndex, matched: prefixMatched };
}
