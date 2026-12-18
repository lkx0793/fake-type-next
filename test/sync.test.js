const test = require('node:test');
const assert = require('node:assert/strict');
const {
    applyDocumentEol,
    findPresetIndex,
    normalizedOffsetToDocumentOffset,
    reconcileTypedRegion
} = require('../out/sync');

test('empty input or empty preset never advances', () => {
    assert.equal(findPresetIndex('', 'abc'), 0);
    assert.equal(findPresetIndex('abc', ''), 0);
    assert.equal(findPresetIndex('', ''), 0);
});

test('a full match reports the complete preset length', () => {
    assert.equal(findPresetIndex('abc', 'abc'), 3);
    assert.equal(findPresetIndex('head\nabc', 'abc'), 3);
});

test('anchors at the caret instead of comparing with the file beginning', () => {
    const preset = 'const total = 1;\n\nconsole.log(total);\n';
    assert.equal(findPresetIndex('// existing header\nconst total', preset), 'const total'.length);
    assert.equal(findPresetIndex('co', preset, 2), 2);
});

test('advances over a native completion that spells the upcoming preset text', () => {
    const preset = 'document.title = "demo";\n';
    assert.equal(findPresetIndex('doc', preset), 3);
    assert.equal(findPresetIndex('document', preset, 3), 8);
    assert.equal(findPresetIndex('document.', preset, 8), 9);
});

test('a different completed identifier does not move the needle backwards or forwards', () => {
    const preset = 'document.title = "demo";\n';
    assert.equal(findPresetIndex('documentElement', preset, 3), 0);
    assert.equal(findPresetIndex('const foo\n', preset, 0), 0);
});

test('finds the real longest border even when a shorter hint also matches', () => {
    // Text ends with the two-character hint "ab", but the full "abab" is the
    // longest preset prefix suffix. The hint fast path must not return 2.
    assert.equal(findPresetIndex('abab', 'ababX', 2), 4);
    assert.equal(findPresetIndex('xxabab', 'ababX', 2), 4);
});

test('unrelated edits leave progress anchored at a valid shorter prefix', () => {
    const preset = 'line one\n    line two\n';
    assert.equal(findPresetIndex('line one\n    ', preset, 9), 13);
    assert.equal(findPresetIndex('line one\n  xy', preset, 11), 0);
    assert.equal(findPresetIndex('line one\n  xy', preset, 0), 0);
});

test('uses the document EOL only for inserted multiline units', () => {
    assert.equal(applyDocumentEol('plain', '\r\n'), 'plain');
    assert.equal(applyDocumentEol('\n    ', '\r\n'), '\r\n    ');
    assert.equal(applyDocumentEol('\n    ', '\n'), '\n    ');
    assert.equal(applyDocumentEol('', '\r\n'), '');
});

test('maps normalized offsets back to CRLF document offsets', () => {
    const crlf = 'abc\r\ndef\r\n\r\nghi';
    assert.equal(normalizedOffsetToDocumentOffset(crlf, 0), 0);
    assert.equal(normalizedOffsetToDocumentOffset(crlf, 3), 3);
    // The normalized offset after "abc\n" is 4; the raw offset is 5.
    assert.equal(normalizedOffsetToDocumentOffset(crlf, 4), 5);
    assert.equal(normalizedOffsetToDocumentOffset(crlf, 8), 10);
    assert.equal(normalizedOffsetToDocumentOffset(crlf, 999), crlf.length);

    const lf = 'abc\ndef';
    assert.equal(normalizedOffsetToDocumentOffset(lf, 4), 4);
});

test('a longer native completion advances over its matching prefix and keeps its extra text out of progress', () => {
    const preset = 'document.title = "demo";\n';
    let region = reconcileTypedRegion('doc', [true, true, true], 'documentElement', preset);
    assert.equal(region.index, 8);
    assert.deepEqual(region.matched.slice(0, 3), [true, true, true]);
    assert.equal(region.matched.length, 'documentElement'.length);
    assert.equal(region.matched.filter(Boolean).length, 8);

    // Continue fake typing after the completion: the next '.' and 't' belong
    // to the preset even though the document contains "documentElement.".
    region = reconcileTypedRegion('documentElement', region.matched, 'documentElement.', preset);
    assert.equal(region.index, 9);
    region = reconcileTypedRegion('documentElement.', region.matched, 'documentElement.t', preset);
    assert.equal(region.index, 10);

    // Backspace over our 't' and '.' rolls back; deleting completion extras
    // does not roll back the progress they never consumed.
    region = reconcileTypedRegion('documentElement.t', region.matched, 'documentElement.', preset);
    assert.equal(region.index, 9);
    region = reconcileTypedRegion('documentElement.', region.matched, 'documentElement', preset);
    assert.equal(region.index, 8);
    region = reconcileTypedRegion('documentElement', region.matched, 'documentElemen', preset);
    assert.equal(region.index, 8);
});

test('a native completion that diverges from the preset does not reset or skip fake typing', () => {
    const preset = 'document.title = "demo";\n';
    let region = reconcileTypedRegion('doc', [true, true, true], 'dog', preset);
    assert.equal(region.index, 3);
    assert.deepEqual(region.matched, [true, true, true]);
    region = reconcileTypedRegion('dog', region.matched, 'dogu', preset);
    assert.equal(region.index, 4);
    assert.deepEqual(region.matched, [true, true, true, true]);
});

test('deleting the whole typed region rolls progress back to zero', () => {
    const region = reconcileTypedRegion('const', [true, true, true, true, true], '', 'const x = 1;');
    assert.equal(region.index, 0);
    assert.deepEqual(region.matched, []);
});

test('external replacement inside the region keeps progress instead of resetting it', () => {
    const preset = 'const value = 1;\n';
    assert.equal(reconcileTypedRegion('const vXlue', new Array(11).fill(true), 'const value', preset).index, 11);
    assert.equal(reconcileTypedRegion('const', new Array(5).fill(true), 'total', preset).index, 5);
});
