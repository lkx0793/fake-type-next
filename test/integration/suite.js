const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { getNextTypeUnit } = require('../../out/typing');

const reportDir = process.env.FAKE_TYPE_TEST_REPORT_DIR
    || path.join(process.cwd(), '.integration-report');
fs.mkdirSync(reportDir, { recursive: true });

const results = [];

function log(message) {
    fs.appendFileSync(path.join(reportDir, 'events.log'), `${new Date().toISOString()} ${message}\n`);
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitUntil(predicate, description, timeoutMs = 20000, intervalMs = 100) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (await predicate()) {
            return;
        }
        await sleep(intervalMs);
    }
    throw new Error(`Timed out waiting for: ${description}`);
}

async function waitForText(document, expected, timeoutMs = 15000) {
    await waitUntil(() => document.getText() === expected, `document text ${JSON.stringify(expected)}`, timeoutMs);
}

async function safeCommand(command, ...args) {
    try {
        return await vscode.commands.executeCommand(command, ...args);
    } catch {
        return undefined;
    }
}

async function hideOverlays() {
    await safeCommand('hideSuggestWidget');
    await safeCommand('editor.action.inlineSuggest.hide');
    await safeCommand('closeParameterHints');
    await sleep(80);
}

async function openFixture(name) {
    const folder = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const document = await vscode.workspace.openTextDocument(path.join(folder, name));
    return vscode.window.showTextDocument(document, { preview: false, preserveFocus: false });
}

async function prepare(editor, preset) {
    await hideOverlays();
    const document = editor.document;
    const existing = document.getText();
    if (existing.length > 0) {
        await editor.edit(builder => builder.delete(
            new vscode.Range(document.positionAt(0), document.positionAt(existing.length))
        ));
        await waitForText(document, '');
    }
    editor.selection = new vscode.Selection(new vscode.Position(0, 0), new vscode.Position(0, 0));

    // setFromClipboard is the extension's public way to install a mapping for
    // the active file without depending on its private global state.
    await vscode.env.clipboard.writeText(preset);
    await vscode.commands.executeCommand('fakeType.setFromClipboard');
    await sleep(50);
}

async function typeText(text) {
    for (const character of Array.from(text)) {
        await vscode.commands.executeCommand('type', { text: character });
    }
}

async function completionItemsAtCaret(editor) {
    const list = await vscode.commands.executeCommand(
        'vscode.executeCompletionItemProvider',
        editor.document.uri,
        editor.selection.active
    );
    return list && Array.isArray(list.items) ? list.items : [];
}

function presetItemLabel(item) {
    return typeof item.label === 'string' ? item.label : item.label && item.label.label;
}

async function waitForNormalizedText(document, expected, timeoutMs = 30000) {
    const normalize = value => value.replace(/\r\n?/g, '\n');
    try {
        await waitUntil(() => normalize(document.getText()) === normalize(expected),
            `normalized document text ${JSON.stringify(expected)}`, timeoutMs);
    } catch (error) {
        throw new Error(`${error.message}; actual ${JSON.stringify(document.getText())}`);
    }
}

/** Drive the real extension commands once per typing unit, like physical keys. */
async function typePreset(editor, preset, start = 0, end = preset.length) {
    let index = start;
    while (index < end) {
        const unit = getNextTypeUnit(preset, index, 4);
        assert.ok(unit, `expected a typing unit at ${index}`);
        const stop = Math.min(unit.nextIndex, end);
        if (unit.kind === 'newline') {
            await vscode.commands.executeCommand('fakeType.typeEnter');
        } else if (unit.text === '\t') {
            await vscode.commands.executeCommand('fakeType.typeTab');
        } else if (unit.kind === 'indent') {
            await vscode.commands.executeCommand('type', { text: unit.text.slice(0, stop - index) });
        } else {
            for (const character of Array.from(unit.text.slice(0, stop - index))) {
                await vscode.commands.executeCommand('type', { text: character });
            }
        }
        index = stop;
    }
}

async function prepareWithExisting(editor, existing, preset) {
    await hideOverlays();
    const document = editor.document;
    const previous = document.getText();
    if (previous.length > 0) {
        await editor.edit(builder => builder.delete(
            new vscode.Range(document.positionAt(0), document.positionAt(previous.length))
        ));
        await waitForText(document, '');
    }
    editor.selection = new vscode.Selection(new vscode.Position(0, 0), new vscode.Position(0, 0));
    if (existing) {
        await editor.edit(builder => builder.insert(new vscode.Position(0, 0), existing));
        // VS Code may normalize the inserted line endings, so use the document's
        // own length for the caret instead of the LF-only string length.
        const end = editor.document.positionAt(editor.document.getText().length);
        editor.selection = new vscode.Selection(end, end);
        await sleep(50);
    }
    // Like a user who opens a non-empty file and starts fake typing at its end.
    await vscode.env.clipboard.writeText(preset);
    await vscode.commands.executeCommand('fakeType.setFromClipboard');
    await sleep(80);
}

/**
 * Ask VS Code's own suggest controller to accept the focused item. Polling is
 * only for the asynchronous language server response; the acceptance itself
 * always goes through the native controller.
 */
async function acceptUntilChanged(document, timeoutMs = 20000) {
    const before = document.getText();
    const deadline = Date.now() + timeoutMs;
    let lastError;
    while (Date.now() < deadline) {
        try {
            await vscode.commands.executeCommand('acceptSelectedSuggestion');
        } catch (error) {
            lastError = error;
        }
        await sleep(120);
        if (document.getText() !== before) {
            return document.getText();
        }
    }
    throw new Error(`Suggestion widget did not accept an item within ${timeoutMs}ms${lastError ? ` (${lastError.message})` : ''}`);
}

async function test(name, body) {
    const started = Date.now();
    try {
        await body();
        results.push({ name, ok: true, durationMs: Date.now() - started });
        log(`PASS ${name}`);
    } catch (error) {
        results.push({
            name,
            ok: false,
            durationMs: Date.now() - started,
            error: error && error.stack ? error.stack : String(error)
        });
        log(`FAIL ${name}: ${error && error.stack ? error.stack : String(error)}`);
        await hideOverlays();
    }
    fs.writeFileSync(path.join(reportDir, 'results.json'), JSON.stringify({
        vscodeVersion: vscode.version,
        results
    }, null, 2));
}

async function run() {
    log(`Fake Type Next integration run starting on VS Code ${vscode.version}`);
    let originalClipboard;
    try {
        originalClipboard = await vscode.env.clipboard.readText();
        const extension = vscode.extensions.getExtension('fake-type-next.fake-type-next');
        assert.ok(extension, 'development extension fake-type-next.fake-type-next should be loaded');
        await extension.activate();
        assert.ok(Array.isArray(vscode.workspace.workspaceFolders) && vscode.workspace.workspaceFolders.length === 1,
            'integration workspace should be open');

        await test('identifier completion auto-opens and resumes fake typing after accept', async () => {
            const preset = "document.title = 'demo';\n";
            const editor = await openFixture('sample.ts');
            await prepare(editor, preset);
            await typeText('documen');
            await waitForText(editor.document, 'documen');

            const completed = await acceptUntilChanged(editor.document);
            log(`identifier completion result: ${JSON.stringify(completed)}`);
            assert.ok(completed.length > 'documen'.length && completed.startsWith('documen'),
                `expected an identifier completion, got ${JSON.stringify(completed)}`);
            assert.ok(preset.startsWith(completed),
                `accepted text ${JSON.stringify(completed)} should be a prefix of the preset`);

            await hideOverlays();
            await typeText('x');
            const expectedNext = preset.slice(0, completed.length + 1);
            await waitForText(editor.document, expectedNext);
        });

        await test('preset identifier is preselected without a visible source label and resumes fake typing', async () => {
            const preset = 'zebraQuasar = 1;\n';
            const editor = await openFixture('sample.ts');
            await prepare(editor, preset);
            await typeText('zeb');
            await waitForText(editor.document, 'zeb');

            const items = await completionItemsAtCaret(editor);
            const presetItems = items.filter(item => presetItemLabel(item) === 'zebraQuasar');
            log(`preset identifier items: ${JSON.stringify(presetItems.map(item => ({
                label: presetItemLabel(item),
                detail: item.detail,
                documentation: item.documentation
            })))}`);
            assert.ok(presetItems.length > 0, 'the upcoming preset identifier should be a completion item');
            for (const item of presetItems) {
                assert.ok(!item.detail, 'the Fake Type Next source label should be hidden by default');
                assert.ok(!item.documentation, 'the hidden label hover explanation should also be omitted');
            }

            const completed = await acceptUntilChanged(editor.document);
            log(`preset identifier completion result: ${JSON.stringify(completed)}`);
            assert.equal(completed, 'zebraQuasar');

            await hideOverlays();
            // 补全只插入标识符；下一次假打字仍输出预设中的下一个字符（空格）。
            await typeText('x');
            await waitForText(editor.document, 'zebraQuasar ');
        });

        await test('preset identifier completion wins over a built-in TypeScript candidate', async () => {
            const preset = 'documentZebraCustom.title = "demo";\n';
            const editor = await openFixture('sample.ts');
            await prepare(editor, preset);
            await typeText('documen');
            await waitForText(editor.document, 'documen');

            const completed = await acceptUntilChanged(editor.document);
            log(`competing TypeScript completion result: ${JSON.stringify(completed)}`);
            assert.equal(completed, 'documentZebraCustom');
            await hideOverlays();
        });

        await test('preset member is offered after a dot before native candidates without a label', async () => {
            const preset = 'console.zebraLog("demo");\n';
            const editor = await openFixture('sample.ts');
            await prepare(editor, preset);
            await typeText('console.ze');
            await waitForText(editor.document, 'console.ze');

            const items = await completionItemsAtCaret(editor);
            const presetItems = items.filter(item => presetItemLabel(item) === 'zebraLog');
            assert.ok(presetItems.length > 0, 'the upcoming preset member should be offered after a dot');
            for (const item of presetItems) {
                assert.ok(!item.detail);
                assert.ok(!item.documentation);
            }

            const completed = await acceptUntilChanged(editor.document);
            log(`preset member completion result: ${JSON.stringify(completed)}`);
            assert.equal(completed, 'console.zebraLog');
            await hideOverlays();
        });

        await test('source label can be re-enabled without losing priority over a native member', async () => {
            const extensionConfig = vscode.workspace.getConfiguration('fakeType');
            await extensionConfig.update('showPresetCompletionLabel', true, vscode.ConfigurationTarget.Global);
            try {
                const preset = 'console.logZebra("demo");\n';
                const editor = await openFixture('sample.ts');
                await prepare(editor, preset);
                await typeText('console.lo');
                await waitForText(editor.document, 'console.lo');

                const items = await completionItemsAtCaret(editor);
                const presetItem = items.find(item => presetItemLabel(item) === 'logZebra');
                assert.ok(presetItem, 'the preset member should still be offered when its label is visible');
                assert.equal(presetItem.detail, 'Fake Type Next · 预设代码');
                assert.match(String(presetItem.documentation), /预设脚本/);

                const completed = await acceptUntilChanged(editor.document);
                log(`competing member completion result: ${JSON.stringify(completed)}`);
                assert.equal(completed, 'console.logZebra');
            } finally {
                await extensionConfig.update('showPresetCompletionLabel', false, vscode.ConfigurationTarget.Global);
                await hideOverlays();
            }
        });

        await test('member access after a dot opens native completions', async () => {
            const preset = "console.log('demo');\n";
            const editor = await openFixture('sample.ts');
            await prepare(editor, preset);
            await typeText('console.');
            await waitForText(editor.document, 'console.');

            const completed = await acceptUntilChanged(editor.document);
            log(`member completion result: ${JSON.stringify(completed)}`);
            assert.ok(completed.startsWith('console.') && completed.length > 'console.'.length,
                `expected a member completion, got ${JSON.stringify(completed)}`);
            await hideOverlays();
        });

        await test('opening a call requests signature help', async () => {
            const editor = await openFixture('sample.txt');
            let calls = 0;
            const provider = vscode.languages.registerSignatureHelpProvider({ language: 'plaintext' }, {
                provideSignatureHelp() {
                    calls++;
                    const help = new vscode.SignatureHelp();
                    help.signatures = [new vscode.SignatureInformation('demo(first, second)')];
                    help.activeSignature = 0;
                    help.activeParameter = 0;
                    return help;
                }
            }, '(', ',');
            try {
                await prepare(editor, 'demo(first, second);\n');
                await typeText('demo(');
                // v0.4.1 auto-closes a matched '(' and leaves the caret inside.
                await waitForText(editor.document, 'demo()');
                await waitUntil(() => calls > 0, 'signature help provider invocation', 5000);
                log(`signature help provider calls: ${calls}`);
            } finally {
                provider.dispose();
                await hideOverlays();
            }
        });

        await test('typing requests automatic inline completions when enabled', async () => {
            await vscode.workspace.getConfiguration('editor')
                .update('inlineSuggest.enabled', true, vscode.ConfigurationTarget.Global);
            const editor = await openFixture('sample.txt');
            await prepare(editor, 'abcdef\n');
            let calls = 0;
            const provider = vscode.languages.registerInlineCompletionItemProvider({ language: 'plaintext' }, {
                provideInlineCompletionItems() {
                    calls++;
                    return [new vscode.InlineCompletionItem('/* ghost */')];
                }
            });
            try {
                await typeText('a');
                await waitForText(editor.document, 'a');
                await waitUntil(() => calls > 0, 'inline completion provider invocation', 5000);
                log(`inline completion provider calls: ${calls}`);
            } finally {
                provider.dispose();
                await hideOverlays();
            }
        });

        await test('auto trigger can be disabled without breaking manual completion', async () => {
            const extensionConfig = vscode.workspace.getConfiguration('fakeType');
            await extensionConfig.update('autoTriggerCompletions', false, vscode.ConfigurationTarget.Global);
            try {
                const editor = await openFixture('sample.ts');
                await prepare(editor, "document.title = 'demo';\n");
                await typeText('documen');
                await waitForText(editor.document, 'documen');
                await sleep(1200);
                await safeCommand('acceptSelectedSuggestion');
                await sleep(250);
                assert.equal(editor.document.getText(), 'documen',
                    'no completion should open automatically while autoTriggerCompletions is false');

                await vscode.commands.executeCommand('editor.action.triggerSuggest');
                const completed = await acceptUntilChanged(editor.document);
                log(`manual completion result: ${JSON.stringify(completed)}`);
                assert.ok(completed.length > 'documen'.length && completed.startsWith('documen'),
                    'manual Ctrl+Space equivalent should still work');
            } finally {
                await extensionConfig.update('autoTriggerCompletions', true, vscode.ConfigurationTarget.Global);
                await hideOverlays();
            }
        });

        await test('continuous typing keeps one slow native completion request alive for automatic filtering', async () => {
            const editor = await openFixture('sample.txt');
            const preset = 'dataloaderSlow = 1;\n';
            let calls = 0;
            let cancelled = 0;
            let resolved = 0;
            const provider = vscode.languages.registerCompletionItemProvider({ language: 'plaintext' }, {
                async provideCompletionItems(document, position, token) {
                    calls++;
                    token.onCancellationRequested(() => { cancelled++; });
                    await new Promise(resolve => setTimeout(resolve, 180));
                    if (!token.isCancellationRequested) {
                        resolved++;
                    }
                    const item = new vscode.CompletionItem('dataloader', vscode.CompletionItemKind.Property);
                    item.sortText = '0';
                    return [item];
                }
            });
            try {
                await prepare(editor, preset);
                // Every fake-typed character edits the document. The extension
                // must request suggestions only for the first one; VS Code then
                // filters the slow provider's result as the identifier grows.
                await typeText('datalo');
                await waitForText(editor.document, 'datalo');
                await waitUntil(() => resolved >= 1, 'slow native completion result', 5000);
                log(`slow completion calls=${calls} cancelled=${cancelled} resolved=${resolved}`);
                assert.equal(calls, 1, 'one identifier prefix should issue one completion request');
                assert.equal(cancelled, 0, 'later fake-typed characters must not cancel the in-flight request');

                // The preset's own longer candidate is preselected; move to the
                // second, native item and let VS Code accept it normally.
                await vscode.commands.executeCommand('selectNextSuggestion');
                await sleep(80);
                const beforeAccept = editor.document.getText();
                await vscode.commands.executeCommand('acceptSelectedSuggestion');
                await waitUntil(() => editor.document.getText() !== beforeAccept,
                    'native suggestion acceptance', 3000);
                assert.equal(editor.document.getText(), 'dataloader',
                    'the slow native completion should remain selectable after auto-filtering');

                // Native acceptance advances preset progress; fake typing resumes
                // with the next preset character instead of duplicating a prefix.
                await sleep(120);
                await typeText('S');
                await waitForText(editor.document, 'dataloaderS');
            } finally {
                provider.dispose();
                await hideOverlays();
            }
        });

        await test('blank lines and indented blocks type exactly once, then completed input stays locked', async () => {
            const preset = 'const a = 1;\n\n\nif (a) {\n    a++;\n}\n';
            const editor = await openFixture('sample.txt');
            await prepare(editor, preset);
            await typePreset(editor, preset);
            await waitForNormalizedText(editor.document, preset);
            assert.equal(editor.document.getText().replace(/\r\n?/g, '\n'), preset,
                'Enter must never insert extra blank lines beyond the preset');
            await typeText('Z');
            await sleep(250);
            assert.equal(editor.document.getText().replace(/\r\n?/g, '\n'), preset,
                'completed output should absorb ordinary typing until paused or reset');
        });

        await test('an existing header is preserved and a longer native completion does not retype the preset', async () => {
            const header = '// existing header\nconst ready = true;\n';
            const preset = "document.title = 'demo';\n";
            const editor = await openFixture('sample.ts');
            await prepareWithExisting(editor, header, preset);
            await typeText('doc');
            await waitForNormalizedText(editor.document, header + 'doc');
            // Simulate VS Code inserting a completion longer than the upcoming
            // preset text (extra "Element" is not in the preset).
            const caret = editor.selection.active;
            await editor.edit(builder => builder.insert(caret, 'umentElement'));
            await sleep(100);
            await typeText('.');
            await waitForNormalizedText(editor.document, header + 'documentElement.');
            await typeText('t');
            await waitForNormalizedText(editor.document, header + 'documentElement.t');
        });

        await test('undo rolls progress back and the next Enter types only one unit', async () => {
            const preset = 'abc\ndef\n';
            const editor = await openFixture('sample.txt');
            await prepare(editor, preset);
            await typeText('ab');
            await waitForNormalizedText(editor.document, 'ab');
            await safeCommand('undo');
            await sleep(100);
            await waitForNormalizedText(editor.document, '');
            await vscode.commands.executeCommand('fakeType.typeEnter');
            await waitForNormalizedText(editor.document, 'a');
        });

        await test('reset current script shortcut command restarts from the first preset unit', async () => {
            const preset = 'abc\ndef\n';
            const editor = await openFixture('sample.txt');
            await prepare(editor, preset);
            await typePreset(editor, preset);
            await waitForNormalizedText(editor.document, preset);

            // The same command bound to Ctrl+Alt+R / Cmd+Alt+R. It must remain
            // usable after the preset has finished while completion lock keeps
            // fakeType.active true.
            await vscode.commands.executeCommand('fakeType.reset');
            await sleep(80);
            await typePreset(editor, preset, 0, 3);
            await waitForNormalizedText(editor.document, preset + 'abc');
        });

        await test('restore-all fills the complete preset in one step without deleting unrelated content', async () => {
            const header = '// existing header\nconst ready = true;\n';
            const preset = "document.title = 'demo';\nconst total = 42;\n";
            const editor = await openFixture('sample.ts');
            await prepareWithExisting(editor, header, preset);
            await typeText('doc');
            await waitForNormalizedText(editor.document, header + 'doc');

            await vscode.commands.executeCommand('fakeType.restoreAll');
            await waitForNormalizedText(editor.document, header + preset);

            await typeText('Z');
            await sleep(250);
            assert.equal(editor.document.getText().replace(/\r\n?/g, '\n'), header + preset,
                'restore should mark the preset complete so later keys stay locked');

            await safeCommand('undo');
            await waitForNormalizedText(editor.document, header + 'doc');
        });

        await test('word wrap modes stay display-only and keep the caret visible', async () => {
            const editorConfig = vscode.workspace.getConfiguration('editor');
            const extensionConfig = vscode.workspace.getConfiguration('fakeType');
            const originalWrap = editorConfig.get('wordWrap');
            const originalColumn = editorConfig.get('wordWrapColumn');
            const originalIndent = editorConfig.get('wrappingIndent');
            await extensionConfig.update('autoTriggerCompletions', false, vscode.ConfigurationTarget.Global);
            try {
                await editorConfig.update('wrappingIndent', 'same', vscode.ConfigurationTarget.Global);
                for (const mode of ['off', 'on', 'wordWrapColumn', 'bounded']) {
                    await editorConfig.update('wordWrapColumn', 30, vscode.ConfigurationTarget.Global);
                    await editorConfig.update('wordWrap', mode, vscode.ConfigurationTarget.Global);
                    await sleep(120);
                    const editor = await openFixture('sample.txt');
                    const length = mode === 'on' ? 240 : (mode === 'off' ? 160 : 800);
                    const body = 'x'.repeat(length);
                    const preset = `const wrapped = '${body}';\n`;
                    await prepare(editor, preset);
                    await typePreset(editor, preset);
                    await waitForNormalizedText(editor.document, preset);
                    const actual = editor.document.getText().replace(/\r\n?/g, '\n');
                    assert.equal(actual, preset, `wordWrap=${mode} must not inject or drop characters`);
                    await waitUntil(() => editor.visibleRanges.some(range => range.contains(editor.selection.active)),
                        `caret visible under wordWrap=${mode}`, 5000);
                }
            } finally {
                await editorConfig.update('wordWrap', originalWrap, vscode.ConfigurationTarget.Global);
                await editorConfig.update('wordWrapColumn', originalColumn, vscode.ConfigurationTarget.Global);
                await editorConfig.update('wrappingIndent', originalIndent, vscode.ConfigurationTarget.Global);
                await extensionConfig.update('autoTriggerCompletions', true, vscode.ConfigurationTarget.Global);
                await hideOverlays();
            }
        });
    } finally {
        if (originalClipboard !== undefined) {
            await vscode.env.clipboard.writeText(originalClipboard).catch(() => undefined);
        }
        fs.writeFileSync(path.join(reportDir, 'results.json'), JSON.stringify({
            vscodeVersion: vscode.version,
            results
        }, null, 2));
    }

    const failed = results.filter(result => !result.ok);
    log(`Finished: ${results.length - failed.length} passed, ${failed.length} failed`);
    if (failed.length > 0) {
        throw new Error(`${failed.length} integration test(s) failed: ${failed.map(result => result.name).join('; ')}`);
    }
}

module.exports = { run };
