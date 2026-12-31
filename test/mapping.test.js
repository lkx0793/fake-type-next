const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const first = 'file:///one/demo.ts';
const second = 'file:///two/demo.ts';
const uri = key => ({ scheme: 'file', fsPath: key.slice('file://'.length), toString: () => key });

// Run both halves of the mapping view with in-memory storage and no VS Code host.
function sidebar() {
    const saved = {
        [first]: { content: 'one\r\n\t</script>', index: 2, fileName: 'demo.ts' },
        [second]: { content: 'two', index: 1, fileName: 'demo.ts' }
    };
    const commands = {};
    const fields = {};
    const opened = [];
    const warnings = [];
    const replies = [];
    let provider, receive, dispatch, pending, visibilityChanged;
    const window = {
        activeTextEditor: { document: { uri: uri(first), fileName: '/one/demo.ts' } },
        registerWebviewViewProvider(id, view) { if (id === 'fakeTypePasteArea') provider = view; },
        createTreeView() {}, createStatusBarItem: () => ({ show() {} }), onDidChangeActiveTextEditor() {},
        showOpenDialog: async () => [uri(second)],
        showQuickPick: async items => items[1],
        showWarningMessage: async message => { warnings.push(message); },
        showTextDocument() {}
    };
    const clipboard = {};
    const vscode = {
        env: { clipboard },
        window, Uri: { parse: uri }, TreeItem: class {}, EventEmitter: class { fire() {} },
        StatusBarAlignment: { Right: 1 },
        commands: { registerCommand(id, fn) { commands[id] = fn; }, executeCommand() {} },
        languages: { registerCompletionItemProvider() {}, getLanguages: () => [] },
        workspace: { onDidChangeTextDocument() {}, openTextDocument(file) { opened.push(file.toString()); } }
    };
    const modules = {
        vscode, path, fs: { existsSync: () => false }, './typing': require('../out/typing'),
        './completion': require('../out/completion'), './sync': require('../out/sync')
    };
    const extension = {};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../out/extension.js'), 'utf8'), {
        exports: extension, require: name => modules[name], process: { env: {} }
    });
    const state = { 'fakeType.fileContents': saved };
    extension.activate({
        subscriptions: [],
        globalState: {
            get: (key, fallback) => state[key] ?? fallback,
            update(key, value) { state[key] = value; }
        }
    });
    const webview = {
        onDidReceiveMessage(fn) { receive = fn; },
        async postMessage(data) {
            replies.push(data.type);
            if (!host.visible) return false;
            dispatch({ data });
            return true;
        }
    };
    const host = { webview, visible: true, onDidChangeVisibility(fn) { visibilityChanged = fn; } };
    provider.resolveWebviewView(host);
    const browser = vm.createContext({
        acquireVsCodeApi: () => ({ postMessage(data) { pending = receive(data); } }),
        document: {
            getElementById(id) {
                return fields[id] ??= {
                    value: '', classList: { add() {}, remove() {} },
                    addEventListener(type, fn) { this[type] = fn; }
                };
            }
        },
        window: { addEventListener(type, fn) { dispatch = fn; } }
    });
    vm.runInContext(webview.html.match(/<script>([\s\S]*?)<\/script>/)[1], browser);
    return {
        fields, window, warnings, commands, opened, clipboard, replies, webview,
        setVisible(visible) { host.visible = visible; visibilityChanged(); },
        mappings: () => state['fakeType.fileContents'],
        write(text) { fields.content.value = text; fields.content.input(); },
        async click(label) {
            const button = [...webview.html.matchAll(/<button [^>]*onclick="([^"]+)"[^>]*>([^<]+)<\/button>/g)]
                .find(match => match[2].endsWith(label));
            assert.ok(button, 'missing button: ' + label);
            pending = undefined;
            vm.runInContext(button[1], browser);
            await pending;
        }
    };
}

test('Current and Choose reload saved text and character counts without resetting progress', async () => {
    const view = sidebar();
    await view.click('当前');
    assert.equal(view.fields.content.value, 'one\n\t</script>');
    assert.equal(Number(view.fields.charCount.textContent), view.fields.content.value.length);
    await view.click('选择');
    assert.equal(view.fields.content.value, 'two');
    await view.click('保存');
    assert.equal(view.mappings()[first].index, 2);
    assert.equal(view.mappings()[second].index, 1);
    assert.deepEqual(view.opened, []);
});

test('editing a saved script targets its URI, even when file names match', async () => {
    const view = sidebar();
    view.window.showQuickPick = async items => {
        assert.equal(items[0].description, '/one/demo.ts');
        assert.equal(items[1].description, '/two/demo.ts');
        return items[1];
    };
    await view.click('编辑已保存稿件');
    assert.equal(view.fields.content.value, 'two');
    view.write('new\r\n\ttext');
    assert.equal(view.mappings()[second].content, 'two');
    await view.click('保存');
    assert.equal(view.mappings()[first].index, 2);
    assert.equal(view.mappings()[second].content, 'new\n\ttext');
    assert.equal(view.mappings()[second].index, 0);
    assert.equal(view.fields.content.value, '');
    assert.deepEqual(view.opened, []);
});

test('reselecting a file and cancelling a switch keep the draft bound to the original target', async () => {
    const view = sidebar();
    await view.click('当前');
    view.write('draft');
    await view.click('当前');
    await view.click('选择');
    assert.equal(view.warnings.length, 1);
    assert.equal(view.fields.content.value, 'draft');
    await view.click('保存');
    assert.equal(view.mappings()[first].content, 'draft');
    assert.equal(view.mappings()[second].content, 'two');
});

test('blank edits do not erase saved text; confirmed discard switches without saving', async () => {
    const view = sidebar();
    await view.click('选择');
    view.write(' \n');
    await view.click('保存');
    assert.equal(view.mappings()[second].content, 'two');
    view.window.showWarningMessage = async (_, options, discard) => discard;
    await view.click('当前');
    assert.equal(view.fields.content.value, 'one\n\t</script>');
    assert.equal(view.mappings()[second].index, 1);
});

test('a deleted mapping must be reselected before saving and keeps its unsaved draft', async () => {
    const view = sidebar();
    await view.click('当前');
    view.write('draft');
    view.window.showQuickPick = async () => '确认删除';
    await view.commands['fakeType.deleteMapping']({ resourceUri: uri(first) });
    await view.click('保存');
    assert.equal(view.mappings()[first], undefined);
    assert.equal(view.fields.content.value, 'draft');
    assert.equal(view.warnings.length, 1);
    await view.click('当前');
    assert.equal(view.fields.content.value, 'draft');
    assert.equal(view.warnings.length, 1);
    assert.equal(view.mappings()[first], undefined);
    await view.click('保存');
    assert.equal(view.mappings()[first].content, 'draft');
});

test('text pasted before file selection is protected and can be saved to a new target', async () => {
    const view = sidebar();
    view.write('new script');
    await view.click('当前');
    assert.equal(view.warnings.length, 1);
    const third = 'file:///three/demo.ts';
    view.window.showOpenDialog = async () => [uri(third)];
    await view.click('选择');
    assert.equal(view.fields.content.value, 'new script');
    await view.click('保存');
    assert.equal(view.mappings()[third].content, 'new script');
    assert.deepEqual(view.opened, [third]);
});

test('cancelling the picker keeps the current draft editable', async () => {
    const view = sidebar();
    await view.click('当前');
    view.write('draft');
    view.window.showQuickPick = async () => undefined;
    await view.click('编辑已保存稿件');
    assert.equal(view.fields.mappingEditor.disabled, false);
    assert.equal(view.fields.content.value, 'draft');
    assert.equal(view.warnings.length, 0);
    await view.click('保存');
    assert.equal(view.mappings()[first].content, 'draft');
});

test('a pending paste cannot land in a different mapping', async () => {
    const view = sidebar();
    await view.click('当前');
    let finish;
    view.clipboard.readText = () => new Promise(resolve => { finish = resolve; });
    const paste = view.click('粘贴');
    assert.equal(view.fields.mappingEditor.disabled, true);
    await view.click('选择');
    assert.equal(view.fields.content.value, 'one\n\t</script>');
    finish('pasted');
    await paste;
    assert.equal(view.fields.mappingEditor.disabled, false);
    assert.equal(view.fields.content.value, 'pasted');
    await view.click('选择');
    assert.equal(view.fields.content.value, 'pasted');
    assert.equal(view.mappings()[second].content, 'two');
});

test('a hidden picker delivers the result and unlocks once, including cancellation', async () => {
    for (const choose of [true, false]) {
        const view = sidebar();
        await view.click('当前');
        view.replies.length = 0;
        let finish;
        view.window.showQuickPick = items => new Promise(resolve => {
            finish = () => resolve(choose ? items[1] : undefined);
        });
        const picking = view.click('编辑已保存稿件');
        view.setVisible(false);
        finish();
        await picking;
        assert.deepEqual(view.replies, []);
        view.setVisible(true);
        assert.equal(view.fields.mappingEditor.disabled, false);
        assert.equal(view.fields.content.value, choose ? 'two' : 'one\n\t</script>');
        assert.deepEqual(view.replies.filter(type => type !== 'updateKeybinding'), ['mappingReady']);
        view.write('draft');
        await view.click('保存');
        assert.equal(view.mappings()[choose ? second : first].content, 'draft');
    }
});

test('a visibility change while delivery is pending does not strand the editor', async () => {
    const view = sidebar();
    const deliver = view.webview.postMessage;
    view.webview.postMessage = async data => {
        if (data.type !== 'mappingReady') return deliver(data);
        view.webview.postMessage = deliver;
        view.setVisible(false);
        view.setVisible(true);
        return false;
    };
    await view.click('当前');
    assert.equal(view.fields.mappingEditor.disabled, false);
    assert.equal(view.fields.content.value, 'one\n\t</script>');
});
