const test = require('node:test');
const assert = require('node:assert/strict');
const {
    countTrailingPendingClosers,
    getAutoClosePair,
    getNextTypeUnit,
    isEscaped,
    normalizeLineEndings,
    normalizeStoredIndex,
    resolveTabSize
} = require('../out/typing');

function readUnits(content, tabSize = 4) {
    const units = [];
    let index = 0;
    while (index < content.length) {
        const unit = getNextTypeUnit(content, index, tabSize);
        assert.ok(unit, `no unit at index ${index}`);
        units.push(unit);
        index = unit.nextIndex;
    }
    return units;
}

test('normalizes CRLF and CR line endings to LF', () => {
    assert.equal(normalizeLineEndings('a\r\nb\rc\n'), 'a\nb\nc\n');
    assert.equal(normalizeLineEndings('a\nb\n'), 'a\nb\n');
});

test('maps a saved progress index from CRLF content to LF content', () => {
    const original = 'a\r\nb\r\nc';
    const normalized = normalizeLineEndings(original);

    assert.equal(normalizeStoredIndex(original, 0), 0);
    assert.equal(normalizeStoredIndex(original, 3), 2);
    assert.equal(normalizeStoredIndex(original, original.length), normalized.length);
    assert.equal(normalizeStoredIndex(original, 999), normalized.length);
});

test('resolves usable tab sizes', () => {
    assert.equal(resolveTabSize(2), 2);
    assert.equal(resolveTabSize(4), 4);
    assert.equal(resolveTabSize('auto'), 4);
    assert.equal(resolveTabSize(0), 4);
    assert.equal(resolveTabSize(undefined), 4);
});

test('leaves tabs as one unit and never converts them to spaces', () => {
    const units = readUnits('\t\tfoo');
    assert.deepEqual(units.map(unit => unit.text), ['\t', '\t', 'f', 'o', 'o']);
    assert.equal(units[0].kind, 'indent');
    assert.equal(units[1].kind, 'indent');
});

test('groups leading spaces at Tab granularity', () => {
    const units = readUnits('        foo', 4);
    assert.deepEqual(units.map(unit => unit.text), ['    ', '    ', 'f', 'o', 'o']);
    assert.equal(units[0].kind, 'indent');
    assert.equal(units[1].kind, 'indent');
});

test('groups every remaining leading space of a line together', () => {
    const units = readUnits('      foo', 4);
    assert.deepEqual(units.map(unit => unit.text), ['    ', '  ', 'f', 'o', 'o']);
});

test('uses the editor tab size when grouping spaces', () => {
    const units = readUnits('    foo', 2);
    assert.deepEqual(units.map(unit => unit.text), ['  ', '  ', 'f', 'o', 'o']);
});

test('does not group spaces after the line indentation', () => {
    const units = readUnits('a   b', 4);
    assert.deepEqual(units.map(unit => unit.text), ['a', ' ', ' ', ' ', 'b']);
    assert.equal(units[1].kind, 'text');
});

test('groups spaces that follow a leading tab', () => {
    const units = readUnits('\t  foo', 4);
    assert.deepEqual(units.map(unit => unit.text), ['\t', '  ', 'f', 'o', 'o']);
});

test('handles newlines and plain text', () => {
    const units = readUnits('a\nb', 4);
    assert.deepEqual(units.map(unit => unit.text), ['a', '\n', 'b']);
    assert.equal(units[1].kind, 'newline');
});

test('emits a newline together with the next line indentation in one key press', () => {
    const units = readUnits('if (ready) {\n    run();\n}\n', 4);
    assert.deepEqual(
        units.map(unit => unit.text),
        ['i', 'f', ' ', '(', 'r', 'e', 'a', 'd', 'y', ')', ' ', '{', '\n    ', 'r', 'u', 'n', '(', ')', ';', '\n', '}', '\n']
    );
    assert.equal(units.find(unit => unit.text === '\n    ').kind, 'newline');
});

test('keeps consecutive blank lines as separate Enter units', () => {
    const units = readUnits('a\n\n\n    b\n', 4);
    assert.deepEqual(units.map(unit => unit.text), ['a', '\n', '\n', '\n    ', 'b', '\n']);
});

test('a newline before a tab-indented line advances past that indentation', () => {
    const units = readUnits('a\n\tb\n', 4);
    assert.deepEqual(units.map(unit => unit.text), ['a', '\n\t', 'b', '\n']);
    assert.equal(units[1].kind, 'newline');
});

test('returns no unit when content is exhausted', () => {
    assert.equal(getNextTypeUnit('abc', 3, 4), undefined);
    assert.equal(getNextTypeUnit('abc', -1, 4), undefined);
});

test('every unit sequence rebuilds the prepared content exactly', () => {
    const samples = [
        'foo\nbar\n',
        '\tfoo\n\t\tbar\n',
        '    if (ready) {\n        run();\n    }\n',
        '\t  mixed\n',
        'no trailing newline'
    ];
    for (const sample of samples) {
        assert.equal(readUnits(sample, 4).map(unit => unit.text).join(''), sample);
    }
});

test('auto-closes matched brackets and skips unmatched openers', () => {
    assert.equal(getAutoClosePair('foo(bar)', 3), ')');
    assert.equal(getAutoClosePair('arr[0]', 3), ']');
    assert.equal(getAutoClosePair('if (a) {\n    run();\n}', 7), '}');
    assert.equal(getAutoClosePair('foo(bar', 3), undefined);
    assert.equal(getAutoClosePair('foo(bar(1))', 3), ')');
    assert.equal(getAutoClosePair('foo(bar(1))', 7), ')');
    assert.equal(getAutoClosePair('foo(bar(1)', 3), undefined);
    assert.equal(getAutoClosePair('foo(bar(1)', 7), ')');
});

test('auto-closes matched quotes while ignoring apostrophes and escaped quotes', () => {
    assert.equal(getAutoClosePair('const s = "hello";', 10), '"');
    assert.equal(getAutoClosePair('const s = "a\\"b";', 10), '"');
    assert.equal(getAutoClosePair('const s = "unclosed\nnext";', 10), undefined);
    assert.equal(getAutoClosePair("don't", 3), undefined);
    assert.equal(getAutoClosePair("const s = 'ok';", 10), "'");
    assert.equal(getAutoClosePair('const t = `line1\nline2`;', 10), '`');
    assert.equal(isEscaped('a\\"b', 2), true);
    assert.equal(isEscaped('a\\\\"b', 3), false);
});

test('counts trailing auto-inserted closers for restoreAll cleanup', () => {
    assert.equal(countTrailingPendingClosers('");', [')', '"']), 2);
    assert.equal(countTrailingPendingClosers(');', [')']), 1);
    assert.equal(countTrailingPendingClosers('abc', [')', '"']), 0);
});
