import { TypeUnit } from './typing';

/**
 * Settings that influence how VS Code completions are requested after fake
 * typing inserts a unit. Kept as raw values because workspace settings can be
 * booleans, strings or per-language objects.
 */
export interface CompletionPreferences {
    /** The extension's master switch for automatic completion requests. */
    autoTrigger: boolean;
    /** Raw value of `editor.quickSuggestions` (true/false/object). */
    quickSuggestions: unknown;
    /** Raw value of `editor.parameterHints.enabled`. */
    parameterHints: unknown;
    /** Raw value of `editor.inlineSuggest.enabled`. */
    inlineSuggestions: unknown;
}

export interface CompletionAction {
    /** Close a suggestion list left over from the previous typed unit. */
    hideSuggestWidget: boolean;
    /** Open/refilter the suggest widget automatically. */
    triggerSuggest: boolean;
    /**
     * 成员访问等触发字符会开启新的补全上下文，即使当前标识符的补全会话
     * 仍在进行，也需要让 VS Code 重新请求所有语言服务。
     */
    restartSuggestSession: boolean;
    /** Request signature help after an opening parenthesis, comma, etc. */
    triggerParameterHints: boolean;
    /** Request automatic inline (ghost text) completions. */
    triggerInlineSuggestions: boolean;
}

const NO_ACTION: CompletionAction = {
    hideSuggestWidget: false,
    triggerSuggest: false,
    restartSuggestSession: false,
    triggerParameterHints: false,
    triggerInlineSuggestions: false
};

const PARAMETER_HINT_CHARACTERS = new Set(['(', ',', '<']);

function endsWithCodePoint(text: string, pattern: RegExp): boolean {
    if (!text) {
        return false;
    }
    const last = Array.from(text).pop();
    return last !== undefined && pattern.test(last);
}

/**
 * Programmatic edits bypass VS Code's `onDidType` completion pipeline, so the
 * next best signal is the character that was just inserted. Identifiers and
 * member access are the two cases where quick suggestions are expected in
 * virtually every language.
 */
export function shouldRequestSuggestions(text: string): boolean {
    if (endsWithCodePoint(text, /[\p{L}\p{N}_$]/u)) {
        return true;
    }
    return text.endsWith('.') || text.endsWith('@') || text.endsWith('#');
}

/** Signature help is useful after opening an argument/type list. */
export function shouldRequestParameterHints(text: string): boolean {
    return text.length > 0 && PARAMETER_HINT_CHARACTERS.has(text[text.length - 1]);
}

/**
 * VS Code accepts `"on"`, `"off"`, `"inline"` and the object form
 * `{ other, comments, strings }`. Missing values fall back to the editor's
 * default, which has quick suggestions enabled for ordinary code.
 */
export function isQuickSuggestionsEnabled(value: unknown): boolean {
    if (typeof value === 'boolean') {
        return value;
    }
    if (value === 'on' || value === 'inline') {
        return true;
    }
    if (value === 'off') {
        return false;
    }
    if (value && typeof value === 'object' && 'other' in value) {
        return isQuickSuggestionsEnabled((value as { other?: unknown }).other);
    }
    return true;
}

/** Handles boolean settings as well as the legacy `"off"` spelling. */
export function isEditorFeatureEnabled(value: unknown): boolean {
    return value !== false && value !== 'off';
}

/**
 * Decide what completion UI to refresh after a fake-typed unit. Requests are
 * advisory: VS Code ignores a request when no provider exists or the feature
 * is disabled, and the user always keeps native accept/navigation keys.
 */
export function getCompletionAction(unit: Pick<TypeUnit, 'text'>, preferences: CompletionPreferences): CompletionAction {
    if (!preferences.autoTrigger || !unit.text) {
        return { ...NO_ACTION };
    }

    const wantsSuggestions = shouldRequestSuggestions(unit.text);
    const triggerSuggest = wantsSuggestions && isQuickSuggestionsEnabled(preferences.quickSuggestions);
    const restartSuggestSession = triggerSuggest
        && (unit.text.endsWith('.') || unit.text.endsWith('@') || unit.text.endsWith('#'));
    const triggerParameterHints = !triggerSuggest
        && shouldRequestParameterHints(unit.text)
        && isEditorFeatureEnabled(preferences.parameterHints);

    return {
        // Typing punctuation or whitespace normally dismisses the list. Do not
        // explicitly hide it when we are about to retrigger suggestions.
        hideSuggestWidget: !wantsSuggestions,
        triggerSuggest,
        restartSuggestSession,
        triggerParameterHints,
        triggerInlineSuggestions: isEditorFeatureEnabled(preferences.inlineSuggestions)
    };
}

export interface SuggestRequestPlan {
    /** 本次是否真的向 VS Code 发送打开/重开补全列表的命令。 */
    trigger: boolean;
    /** 执行本次动作后，当前标识符的补全会话是否仍然有效。 */
    sessionActive: boolean;
}

/**
 * 计算一轮补全请求应该打开还是只沿用已经打开的补全列表。
 *
 * 假打字每输出一个字符都会调用 editor.edit；若每个字符都再次执行
 * triggerSuggest，VS Code 会取消上一轮尚未返回的语言服务请求。Pylance
 * 等语言服务在远程/大型项目里常比假打字间隔慢，结果就是永远只有同步
 * 返回的预设项，原生候选一直来不及出现。
 *
 * 同一标识符内只触发一次，后续字符由 VS Code 自己按新文本过滤已经加载的
 * 列表；空白/标点关闭会话，`.`、`@`、`#` 则明确开启新的成员/装饰器会话。
 */
export function planSuggestRequest(
    action: Pick<CompletionAction, 'triggerSuggest' | 'restartSuggestSession'>,
    sessionActive: boolean
): SuggestRequestPlan {
    if (!action.triggerSuggest) {
        return { trigger: false, sessionActive: false };
    }
    return {
        trigger: !sessionActive || action.restartSuggestSession,
        sessionActive: true
    };
}

export interface PresetCompletion {
    /** 完整的下一个标识符，用来替换当前输入的前缀。 */
    label: string;
    /** 文档光标前已经输入的标识符前缀。 */
    prefix: string;
    /** 该标识符在预设内容中的结束偏移。 */
    endIndex: number;
}

const IDENTIFIER_START = /^[\p{L}_$\u200C\u200D]$/u;
const IDENTIFIER_PART = /^[\p{L}\p{N}\p{M}_$\u200C\u200D]$/u;
const TRAILING_IDENTIFIER = /[\p{L}\p{N}\p{M}_$\u200C\u200D]+$/u;

function codePointAt(text: string, index: number): { char: string; length: number } {
    const codePoint = text.codePointAt(index);
    if (codePoint === undefined) {
        return { char: '', length: 0 };
    }
    const char = String.fromCodePoint(codePoint);
    return { char, length: char.length };
}

function charAt(text: string, index: number): string {
    const codePoint = text.codePointAt(index);
    return codePoint === undefined ? '' : String.fromCodePoint(codePoint);
}

/**
 * 从当前预设进度推导下一个可接受的标识符补全。
 *
 * 例如预设为 `document.title`：
 * - 已输出 `doc` 时返回 `{ label: 'document', prefix: 'doc' }`；
 * - 已输出 `console.` 时返回 `{ label: 'log', prefix: '' }`；
 * - 预设已经输出完毕、或下一个字符不是标识符时返回 undefined。
 *
 * `typedPrefix` 是文档光标前实际已经输入的标识符。编辑事件与扩展内部进度
 * 可能相差一个字符，所以传入该前缀后按文档为准，在预设中寻找与之匹配且
 * 尚未打完的标识符，再用进度挑选最近的一项。结果只来自预设本身，不会凭空
 * 生成预设之外的内容。
 */
export function getPresetCompletion(content: string, progress: number, typedPrefix?: string): PresetCompletion | undefined {
    if (!content || progress < 0 || progress > content.length) {
        return undefined;
    }

    if (typedPrefix === undefined) {
        // 纯预设进度版本：保留给只需要知道“接下来是什么”的调用方。
        if (progress >= content.length) {
            return undefined;
        }
        const consumed = content.slice(0, progress);
        const prefix = consumed.match(TRAILING_IDENTIFIER)?.[0] ?? '';
        if (prefix && !IDENTIFIER_START.test(codePointAt(prefix, 0).char)) {
            // 纯数字（如 `2026`）不是标识符；不要把它包装成“补全”。
            return undefined;
        }
        let position = progress;
        let continuation = '';
        while (position < content.length) {
            const { char, length } = codePointAt(content, position);
            if (!IDENTIFIER_PART.test(char)) {
                break;
            }
            continuation += char;
            position += length;
        }
        if (!continuation || (!prefix && !IDENTIFIER_START.test(codePointAt(continuation, 0).char))) {
            return undefined;
        }
        return { label: prefix + continuation, prefix, endIndex: position };
    }

    // 编辑器里的文本由异步编辑事件更新，而触发补全时扩展内部的 index 可能
    // 领先或落后文档一个字符。补全项必须以“文档里光标前实际已有的文本”
    // 为准，否则会返回与当前输入对不上的候选项，被 VS Code 直接过滤掉。
    if (typedPrefix && !Array.from(typedPrefix).every(char => IDENTIFIER_PART.test(char))) {
        return undefined;
    }
    if (typedPrefix && !IDENTIFIER_START.test(codePointAt(typedPrefix, 0).char)) {
        return undefined;
    }

    const candidates: Array<{ label: string; start: number; end: number }> = [];
    const consider = (start: number) => {
        if (start < 0 || start >= content.length) {
            return;
        }
        const { char: first } = codePointAt(content, start);
        if (!IDENTIFIER_START.test(first)) {
            return;
        }
        if (start > 0 && IDENTIFIER_PART.test(charAt(content, start - 1))) {
            return;
        }
        let end = start;
        while (end < content.length) {
            const { char, length } = codePointAt(content, end);
            if (!IDENTIFIER_PART.test(char)) {
                break;
            }
            end += length;
        }
        const label = content.slice(start, end);
        if (label.length > typedPrefix.length && label.startsWith(typedPrefix)) {
            candidates.push({ label, start, end });
        }
    };

    if (typedPrefix) {
        const expectedStart = progress - typedPrefix.length;
        // 允许编辑事件与进度同步之间的一个字符竞态。
        for (let start = Math.max(0, expectedStart - 1); start <= expectedStart + 1; start++) {
            consider(start);
        }
    } else {
        // 尚未输入标识符字符（如刚输入 `.` 或空格），优先看进度处的标识符；
        // 进度已提前一个字符时，标识符也可能正好从 progress - 1 开始。
        consider(progress);
        consider(progress - 1);
    }

    if (candidates.length === 0) {
        return undefined;
    }

    candidates.sort((a, b) => Math.abs(progress - (a.start + typedPrefix.length))
        - Math.abs(progress - (b.start + typedPrefix.length)));
    const best = candidates[0];
    return { label: best.label, prefix: typedPrefix, endIndex: best.end };
}
