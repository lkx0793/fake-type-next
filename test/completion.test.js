const test = require('node:test');
const assert = require('node:assert/strict');
const {
    getCompletionAction,
    getPresetCompletion,
    isEditorFeatureEnabled,
    isQuickSuggestionsEnabled,
    planSuggestRequest,
    shouldRequestParameterHints,
    shouldRequestSuggestions
} = require('../out/completion');

const defaults = {
    autoTrigger: true,
    quickSuggestions: { other: 'on', comments: 'off', strings: 'off' },
    parameterHints: true,
    inlineSuggestions: true
};

function actionFor(text, overrides = {}) {
    return getCompletionAction({ text }, { ...defaults, ...overrides });
}

test('requests suggestions after identifier characters and member access', () => {
    for (const text of ['a', 'Z', '9', '_', '$', '变量', 'é', '.', '@', '#']) {
        assert.equal(shouldRequestSuggestions(text), true, `expected a request after ${JSON.stringify(text)}`);
    }
});

test('does not request suggestions after whitespace, layout indentation or separators', () => {
    for (const text of ['', ' ', '    ', '\t', '\n', '(', ')', ',', ';', ':', '=', '<', '>', '😀']) {
        assert.equal(shouldRequestSuggestions(text), false, `unexpected request after ${JSON.stringify(text)}`);
    }
});

test('requests parameter hints after opening parentheses, commas and angle brackets', () => {
    for (const text of ['(', ',', '<']) {
        assert.equal(shouldRequestParameterHints(text), true, `expected hints after ${JSON.stringify(text)}`);
    }
    for (const text of ['', 'a', '()', '( ', '->', '，']) {
        assert.equal(shouldRequestParameterHints(text), false, `unexpected hints after ${JSON.stringify(text)}`);
    }
});

test('understands every editor.quickSuggestions form', () => {
    assert.equal(isQuickSuggestionsEnabled(undefined), true);
    assert.equal(isQuickSuggestionsEnabled(null), true);
    assert.equal(isQuickSuggestionsEnabled(true), true);
    assert.equal(isQuickSuggestionsEnabled(false), false);
    assert.equal(isQuickSuggestionsEnabled('on'), true);
    assert.equal(isQuickSuggestionsEnabled('inline'), true);
    assert.equal(isQuickSuggestionsEnabled('off'), false);
    assert.equal(isQuickSuggestionsEnabled({ other: 'on' }), true);
    assert.equal(isQuickSuggestionsEnabled({ other: 'inline' }), true);
    assert.equal(isQuickSuggestionsEnabled({ other: 'off' }), false);
    assert.equal(isQuickSuggestionsEnabled({ other: false }), false);
    // Only comments are enabled: there is no automatic trigger for ordinary code.
    assert.equal(isQuickSuggestionsEnabled({ comments: 'on', strings: 'on', other: 'off' }), false);
});

test('treats missing and non-disabled editor features as enabled', () => {
    assert.equal(isEditorFeatureEnabled(undefined), true);
    assert.equal(isEditorFeatureEnabled(true), true);
    assert.equal(isEditorFeatureEnabled('on'), true);
    assert.equal(isEditorFeatureEnabled(false), false);
    assert.equal(isEditorFeatureEnabled('off'), false);
});

test('a typed identifier triggers suggestions and inline completions, not parameter hints', () => {
    assert.deepEqual(actionFor('a'), {
        hideSuggestWidget: false,
        triggerSuggest: true,
        restartSuggestSession: false,
        triggerParameterHints: false,
        triggerInlineSuggestions: true
    });
    assert.equal(actionFor('.').triggerSuggest, true);
    assert.equal(actionFor('.').restartSuggestSession, true);
    assert.equal(actionFor('@').triggerSuggest, true);
    assert.equal(actionFor('@').restartSuggestSession, true);
    assert.equal(actionFor('#').triggerSuggest, true);
    assert.equal(actionFor('#').restartSuggestSession, true);
    for (const text of ['a', 'Z', '9', '_', '变量', '😀']) {
        assert.equal(actionFor(text).restartSuggestSession, false);
    }
});

test('a suggestion session is opened once per identifier instead of cancelling on every character', () => {
    const first = planSuggestRequest(actionFor('d'), false);
    assert.deepEqual(first, { trigger: true, sessionActive: true });

    // 同一标识符的后续字符只让 VS Code 重新过滤已打开的列表。再次执行
    // triggerSuggest 会取消 Pylance 等慢语言服务仍在进行的请求。
    for (const text of ['a', 't', 'a', 's', 'e', 't', '_', '9', '变量']) {
        const next = planSuggestRequest(actionFor(text), first.sessionActive);
        assert.deepEqual(next, { trigger: false, sessionActive: true }, `unexpected retrigger after ${text}`);
        first.sessionActive = next.sessionActive;
    }
});

test('whitespace and punctuation close the session so the next identifier triggers fresh completions', () => {
    let active = true;
    for (const text of [' ', '    ', '\t', '\n', '=', ';', ')', '(', ',']) {
        const action = actionFor(text);
        const plan = planSuggestRequest(action, active);
        assert.deepEqual(plan, { trigger: false, sessionActive: false }, `session should close after ${JSON.stringify(text)}`);
        active = plan.sessionActive;
    }
    for (const text of ['b', 'Z', '_']) {
        const plan = planSuggestRequest(actionFor(text), false);
        assert.deepEqual(plan, { trigger: true, sessionActive: true });
    }
});

test('member access and decorators restart an already active completion session', () => {
    for (const text of ['.', '@', '#']) {
        const action = actionFor(text);
        assert.equal(action.hideSuggestWidget, false);
        assert.equal(action.restartSuggestSession, true);
        assert.deepEqual(planSuggestRequest(action, true), { trigger: true, sessionActive: true });
        // A completed identifier session must not block a fresh member list.
        assert.deepEqual(planSuggestRequest(actionFor('document'), true), { trigger: false, sessionActive: true });
        assert.equal(actionFor('document').restartSuggestSession, false);
    }
});

test('disabling automatic suggestions resets the active session without issuing another trigger', () => {
    for (const overrides of [{ autoTrigger: false }, { quickSuggestions: false }, { quickSuggestions: { other: 'off' } }]) {
        const action = actionFor('a', overrides);
        assert.equal(action.triggerSuggest, false);
        assert.deepEqual(planSuggestRequest(action, true), { trigger: false, sessionActive: false });
        // Once re-enabled, the first identifier character must trigger again.
        assert.deepEqual(planSuggestRequest(actionFor('a'), false), { trigger: true, sessionActive: true });
    }
});

test('layout whitespace dismisses stale suggestions without requesting new ones', () => {
    for (const text of [' ', '    ', '\t', '\n']) {
        const action = actionFor(text);
        assert.equal(action.hideSuggestWidget, true);
        assert.equal(action.triggerSuggest, false);
        assert.equal(action.triggerParameterHints, false);
        assert.equal(action.triggerInlineSuggestions, true);
    }
});

test('opening argument lists dismiss suggestions and request parameter hints instead', () => {
    for (const text of ['(', ',', '<']) {
        const action = actionFor(text);
        assert.equal(action.hideSuggestWidget, true);
        assert.equal(action.triggerSuggest, false);
        assert.equal(action.triggerParameterHints, true);
    }
});

test('closing punctuation dismisses stale suggestions without opening parameter hints', () => {
    for (const text of [')', '>', ';', '=']) {
        const action = actionFor(text);
        assert.equal(action.hideSuggestWidget, true);
        assert.equal(action.triggerSuggest, false);
        assert.equal(action.triggerParameterHints, false);
    }
});

test('respects editor settings for quick suggestions, hints and inline completions', () => {
    assert.equal(actionFor('a', { quickSuggestions: false }).triggerSuggest, false);
    assert.equal(actionFor('a', { quickSuggestions: { other: 'off' } }).triggerSuggest, false);
    assert.equal(actionFor('a', { parameterHints: false }).triggerParameterHints, false);
    assert.equal(actionFor('(', { parameterHints: false }).triggerParameterHints, false);
    assert.equal(actionFor('a', { inlineSuggestions: false }).triggerInlineSuggestions, false);

    const noInline = actionFor('a', { inlineSuggestions: false });
    assert.equal(noInline.triggerSuggest, true);
    assert.equal(noInline.triggerInlineSuggestions, false);
});

test('the extension switch disables every automatic completion action', () => {
    const expected = {
        hideSuggestWidget: false,
        triggerSuggest: false,
        restartSuggestSession: false,
        triggerParameterHints: false,
        triggerInlineSuggestions: false
    };
    for (const text of ['a', '.', '(', ' ', '\n']) {
        assert.deepEqual(actionFor(text, { autoTrigger: false }), expected);
    }
    assert.deepEqual(actionFor('', { autoTrigger: true }), expected);
});

test('preset completion finds the identifier at the current fake-typing progress', () => {
    const content = 'document.title = "demo";';
    assert.deepEqual(getPresetCompletion(content, 3), { label: 'document', prefix: 'doc', endIndex: 8 });
    assert.equal(getPresetCompletion(content, 8), undefined);
    assert.equal(getPresetCompletion(content, content.length), undefined);
    assert.equal(getPresetCompletion(content, -1), undefined);
    assert.equal(getPresetCompletion('', 0), undefined);
});

test('preset completion without typed characters offers the next identifier after a separator', () => {
    assert.deepEqual(getPresetCompletion('console.zebraLog("demo");', 8), {
        label: 'zebraLog', prefix: '', endIndex: 16
    });
    assert.deepEqual(getPresetCompletion('console.zebraLog("demo");', 9), {
        label: 'zebraLog', prefix: 'z', endIndex: 16
    });
    assert.equal(getPresetCompletion('console.(value)', 8), undefined);
});

test('typed document prefix wins over a stale or ahead fake-typing progress', () => {
    const topLevel = 'document.title = "demo";';
    for (const progress of [7, 8]) {
        assert.deepEqual(getPresetCompletion(topLevel, progress, 'documen'), {
            label: 'document', prefix: 'documen', endIndex: 8
        });
    }
    const member = 'console.zebraLog("demo");';
    for (const progress of [9, 10, 11]) {
        assert.deepEqual(getPresetCompletion(member, progress, 'ze'), {
            label: 'zebraLog', prefix: 'ze', endIndex: 16
        });
    }
});

test('typed prefix completion rejects digits, completed names, unrelated input and invalid ranges', () => {
    assert.equal(getPresetCompletion('2026 + 1', 2), undefined);
    assert.equal(getPresetCompletion('2026 + 1', 2, '20'), undefined);
    assert.equal(getPresetCompletion('document = 1', 8, 'document'), undefined);
    assert.equal(getPresetCompletion('document = 1', 8, 'documentElement'), undefined);
    assert.equal(getPresetCompletion('const 变量名 = 1', 2, 'const'), undefined);
    assert.deepEqual(getPresetCompletion('const 变量名 = 1', 8, '变量'), {
        label: '变量名', prefix: '变量', endIndex: 9
    });
    assert.equal(getPresetCompletion('const x = 1', 5, 'x-'), undefined);
    assert.equal(getPresetCompletion('const x = 1', -1, 'x'), undefined);
});
