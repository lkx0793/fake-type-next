const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const lockfile = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const ignore = fs.readFileSync(path.join(root, '.vscodeignore'), 'utf8').split(/\r?\n/);

function whenFor(command) {
    const binding = manifest.contributes.keybindings.find(item => item.command === command);
    assert.ok(binding, `missing keybinding for ${command}`);
    return binding.when.split('&&').map(part => part.trim());
}

test('package and lockfile share the fake-type-next identity and release version', () => {
    assert.equal(manifest.name, 'fake-type-next');
    assert.equal(manifest.displayName, 'Fake Type Next');
    assert.equal(manifest.publisher, 'fake-type-next');
    assert.equal(manifest.version, '0.4.2');
    assert.equal(lockfile.name, manifest.name);
    assert.equal(lockfile.version, manifest.version);
    assert.equal(lockfile.packages[''].name, manifest.name);
    assert.equal(lockfile.packages[''].version, manifest.version);
    assert.equal(manifest.repository.url, 'https://github.com/lkx0793/fake-type-next');
    assert.equal(manifest.homepage, 'https://github.com/lkx0793/fake-type-next#readme');
    assert.equal(manifest.bugs.url, 'https://github.com/lkx0793/fake-type-next/issues');
    assert.match(manifest.description, /原生代码补全/);
});

test('upstream author and source are credited in the extension manifest', () => {
    const upstream = manifest.contributors.find(item => item.name === 'tianxiaoyu666');
    assert.ok(upstream);
    assert.equal(upstream.url, 'https://github.com/tianxiaoyu666/fake-type');
    assert.equal(manifest.license, 'MIT');
});

test('visible command and configuration titles use the new project name', () => {
    assert.equal(manifest.contributes.viewsContainers.activitybar[0].title, 'Fake Type Next');
    assert.equal(manifest.contributes.configuration.title, 'Fake Type Next');
    const prefixedCommands = manifest.contributes.commands.filter(item => item.title.includes(': '));
    assert.equal(prefixedCommands.length, 6);
    for (const command of prefixedCommands) {
        assert.match(command.title, /^Fake Type Next: /);
    }
});

test('reset current script shortcut is bound and only active for mapped editors', () => {
    const bindings = manifest.contributes.keybindings.filter(item => item.command === 'fakeType.reset');
    assert.equal(bindings.length, 1);
    assert.equal(bindings[0].key, 'ctrl+alt+r');
    assert.equal(bindings[0].mac, 'cmd+alt+r');
    const when = bindings[0].when.split('&&').map(part => part.trim());
    assert.deepEqual(when, ['editorTextFocus', 'fakeType.mapped']);
    const command = manifest.contributes.commands.find(item => item.command === 'fakeType.reset');
    assert.ok(command, 'fakeType.reset command must be contributed');
    assert.match(command.title, /重置/);
});

test('restore-all shortcut is customizable and only active for mapped editors', () => {
    const bindings = manifest.contributes.keybindings.filter(item => item.command === 'fakeType.restoreAll');
    assert.equal(bindings.length, 1);
    assert.equal(bindings[0].key, 'ctrl+alt+shift+r');
    assert.equal(bindings[0].mac, 'cmd+alt+shift+r');
    const when = bindings[0].when.split('&&').map(part => part.trim());
    assert.deepEqual(when, ['editorTextFocus', 'fakeType.mapped']);
    const command = manifest.contributes.commands.find(item => item.command === 'fakeType.restoreAll');
    assert.ok(command, 'fakeType.restoreAll command must be contributed');
    assert.match(command.title, /还原当前文件的全部代码/);
    const titleMenu = manifest.contributes.menus['view/title']
        .find(item => item.command === 'fakeType.restoreAll');
    assert.ok(titleMenu, 'restore-all should be reachable from the mappings view title');
    assert.equal(titleMenu.when, 'view == fakeTypeFiles && fakeType.mapped');
});

test('Tab yields to the native suggestion list, inline suggestion, inline edit and snippet widgets', () => {
    const when = whenFor('fakeType.typeTab');
    for (const condition of [
        'editorTextFocus', 'fakeType.active', '!editorReadonly', '!editorTabMovesFocus',
        '!suggestWidgetVisible', '!inlineSuggestionVisible', '!inlineEditIsVisible', '!inSnippetMode'
    ]) {
        assert.ok(when.includes(condition), `Tab keybinding should include ${condition}`);
    }
    assert.equal(manifest.contributes.keybindings.find(item => item.command === 'fakeType.typeTab').key, 'tab');
});

test('Enter yields to the native suggestion list and snippet session but remains fake-typable otherwise', () => {
    const when = whenFor('fakeType.typeEnter');
    for (const condition of [
        'editorTextFocus', 'fakeType.active', '!editorReadonly', '!suggestWidgetVisible', '!inSnippetMode'
    ]) {
        assert.ok(when.includes(condition), `Enter keybinding should include ${condition}`);
    }
    assert.equal(manifest.contributes.keybindings.find(item => item.command === 'fakeType.typeEnter').key, 'enter');
    assert.equal(when.includes('!editorTextFocus'), false);
});

test('automatic completion requests are enabled by default and documented as configurable', () => {
    const setting = manifest.contributes.configuration.properties['fakeType.autoTriggerCompletions'];
    assert.ok(setting);
    assert.equal(setting.type, 'boolean');
    assert.equal(setting.default, true);
    assert.match(setting.description, /补全/);
});

test('preset completion label is configurable and hidden by default', () => {
    const setting = manifest.contributes.configuration.properties['fakeType.showPresetCompletionLabel'];
    assert.ok(setting);
    assert.equal(setting.type, 'boolean');
    assert.equal(setting.default, false);
    assert.match(setting.description, /Fake Type Next · 预设代码/);
});

test('VSIX packaging excludes tests, extension TypeScript sources, backups and source maps', () => {
    for (const entry of ['.vscode/**', '.test-runs/**', 'src/**', 'test/**', 'v1-backup/**', '**/*.map']) {
        assert.ok(ignore.includes(entry), `.vscodeignore should contain ${entry}`);
    }
    assert.ok(manifest.scripts['test:integration']);
    assert.ok(fs.existsSync(path.join(root, 'out/extension.js')));
    assert.ok(fs.existsSync(path.join(root, 'out/completion.js')));
    assert.ok(fs.existsSync(path.join(root, 'out/typing.js')));
    assert.ok(fs.existsSync(path.join(root, 'out/sync.js')));
});

test('extension does not override native deleteLeft or deleteRight commands', () => {
    const compiled = fs.readFileSync(path.join(root, 'out/extension.js'), 'utf8');
    assert.equal(compiled.includes("registerCommand('deleteLeft'"), false);
    assert.equal(compiled.includes("registerCommand('deleteRight'"), false);
});
