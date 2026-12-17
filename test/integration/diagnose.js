// 诊断用集成脚本：在真实 VS Code 里复现「空回车 / 空行」「已有内容」等场景。
const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');

const reportDir = process.env.FAKE_TYPE_TEST_REPORT_DIR
    || path.join(process.cwd(), '.integration-report');
fs.mkdirSync(reportDir, { recursive: true });
const lines = [];
const record = (message) => {
    lines.push(message);
    fs.appendFileSync(path.join(reportDir, 'diagnose.log'), `${message}\n`);
};
const show = (text) => JSON.stringify(text);
const normalize = (text) => text.replace(/\r\n?/g, '\n');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function safeCommand(command, ...args) {
    try {
        return { ok: true, value: await vscode.commands.executeCommand(command, ...args) };
    } catch (error) {
        return { ok: false, error: error && error.message ? error.message : String(error) };
    }
}

async function stableText(document) {
    let last = document.getText();
    for (let i = 0; i < 40; i++) {
        await sleep(30);
        const now = document.getText();
        if (now === last) {
            return now;
        }
        last = now;
    }
    return last;
}

async function press(key) {
    const editor = vscode.window.activeTextEditor;
    const before = editor ? editor.document.getText() : '';
    if (key === '\n') {
        // 真实键位在补全/内联补全可见时交给 VS Code，这里手动模拟该前提。
        await safeCommand('editor.action.hideSuggestWidget');
        await safeCommand('editor.action.inlineSuggest.hide');
        await safeCommand('closeParameterHints');
        await sleep(25);
        await safeCommand('fakeType.typeEnter');
    } else if (key === '\t') {
        await safeCommand('fakeType.typeTab');
    } else {
        await safeCommand('type', { text: key });
    }
    if (!editor) {
        return;
    }
    const deadline = Date.now() + 1500;
    while (Date.now() < deadline && editor.document.getText() === before) {
        await sleep(15);
    }
    await stableText(editor.document);
}

async function openFixture(name, initial) {
    const folder = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const uri = vscode.Uri.file(path.join(folder, name));
    const document = await vscode.workspace.openTextDocument(uri);
    const editor = await vscode.window.showTextDocument(document, { preview: false });
    await safeCommand('editor.action.hideSuggestWidget');
    await safeCommand('editor.action.inlineSuggest.hide');
    if (initial !== undefined && document.getText() !== initial) {
        const whole = new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length));
        await editor.edit((builder) => builder.replace(whole, initial));
        await stableText(document);
    }
    return editor;
}

async function placeCaret(editor, atEnd) {
    const document = editor.document;
    const position = atEnd
        ? document.positionAt(document.getText().length)
        : new vscode.Position(0, 0);
    editor.selection = new vscode.Selection(position, position);
    await sleep(30);
}

async function setPreset(editor, preset) {
    await safeCommand('editor.action.hideSuggestWidget');
    await safeCommand('editor.action.inlineSuggest.hide');
    await vscode.env.clipboard.writeText(preset);
    await safeCommand('fakeType.setFromClipboard');
    await sleep(60);
}

// 每次按键都按「回车」：假打字开启时回车会推进一个预设单元，
// 所以按键次数等于预设单元数，与预设字符数无关。
async function typeOutPreset(editor, expectedText) {
    const target = () => normalize(editor.document.getText()) === expectedText;
    for (let attempt = 0; attempt < expectedText.length + 8; attempt++) {
        if (target()) {
            return true;
        }
        const before = editor.document.getText();
        await press('\n');
        if (editor.document.getText() === before) {
            return false;
        }
    }
    return target();
}

async function main() {
    const extension = vscode.extensions.getExtension('fake-type-next.fake-type-next');
    await extension.activate();
    record(`vscode ${vscode.version}`);

    const editor0 = await openFixture('diag0.txt', '');
    const probe = await safeCommand('default:type', { text: 'Z' });
    record(`PROBE default:type => ${JSON.stringify(probe)} text=${show(editor0.document.getText())}`);

    // 1. 多行 + 缩进：完整打出后必须与预设完全一致
    {
        const preset = 'function f() {\n    return 1;\n}\n';
        const editor = await openFixture('diag1.ts', '');
        await placeCaret(editor, true);
        await setPreset(editor, preset);
        await typeOutPreset(editor, preset);
        record(`case1 exact=${normalize(editor.document.getText()) === preset} text=${show(editor.document.getText())}`);
    }

    // 2. 文件里已有代码，光标在末尾（最常见的“空回”来源）
    {
        const head = '// header\n';
        const preset = 'const a = 1;\n\nconst b = 2;\n';
        const editor = await openFixture('diag2.ts', head);
        await placeCaret(editor, true);
        await setPreset(editor, preset);
        await typeOutPreset(editor, head + preset);
        const expected = head + preset;
        record(`case2 exact=${normalize(editor.document.getText()) === expected} text=${show(editor.document.getText())}`);
    }

    // 3. 文件里已有后续内容，光标在开头
    {
        const tail = '// tail\n';
        const preset = 'const b = 2;\n';
        const editor = await openFixture('diag3.ts', tail);
        await placeCaret(editor, false);
        await setPreset(editor, preset);
        await typeOutPreset(editor, preset + tail);
        const expected = preset + tail;
        record(`case3 exact=${normalize(editor.document.getText()) === expected} text=${show(editor.document.getText())}`);
    }

    // 4. 连续空行
    {
        const preset = 'x\n\n\ny\n';
        const editor = await openFixture('diag4.txt', '');
        await placeCaret(editor, true);
        await setPreset(editor, preset);
        await typeOutPreset(editor, preset);
        record(`case4 exact=${normalize(editor.document.getText()) === preset} text=${show(editor.document.getText())}`);
    }

    // 5. 预设以换行开头，且文件里已有内容
    {
        const head = 'line0\n';
        const preset = '\nline2\n';
        const editor = await openFixture('diag5.txt', head);
        await placeCaret(editor, true);
        await setPreset(editor, preset);
        const presses = [];
        for (let i = 0; i < 8; i++) {
            await press('\n');
            presses.push(show(editor.document.getText()));
        }
        record(`case5 steps=${JSON.stringify(presses)} exact=${normalize(editor.document.getText()) === head + preset}`);
    }

    // 6. Tab 缩进
    {
        const preset = '\tindent\n\t\tdeep\n';
        const editor = await openFixture('diag6.ts', '');
        await placeCaret(editor, true);
        await setPreset(editor, preset);
        await typeOutPreset(editor, preset);
        record(`case6 exact=${normalize(editor.document.getText()) === preset} text=${show(editor.document.getText())}`);
    }

    // 7. 行首空格按 Tab 宽度分组
    {
        const preset = '        eight\n';
        const editor = await openFixture('diag7.ts', '');
        await placeCaret(editor, true);
        await setPreset(editor, preset);
        await press('\n');
        record(`case7 one key=${show(editor.document.getText())}`);
    }

    // 8. 原生补全插入与预设不同的文本后继续假打字
    {
        const preset = "document.title = 'demo';\n";
        const editor = await openFixture('diag8.ts', '');
        await placeCaret(editor, true);
        await setPreset(editor, preset);
        for (const key of ['d', 'o', 'c']) {
            await press(key);
        }
        const typed = editor.document.getText();
        await safeCommand('acceptSelectedSuggestion');
        await stableText(editor.document);
        const accepted = editor.document.getText();
        const remainingPresses = [];
        for (let i = 0; i < 4; i++) {
            await press('\n');
            remainingPresses.push(show(editor.document.getText()));
        }
        record(`case8 typed=${show(typed)} accepted=${show(accepted)} after=${JSON.stringify(remainingPresses)}`);
    }

    // 9. 自动换行（wordWrap）开启 + 长行
    {
        const preset = `const long = '${'abcdefghij'.repeat(12)}';\n`;
        const editor = await openFixture('diag9.txt', '');
        await placeCaret(editor, true);
        await setPreset(editor, preset);
        try {
            await vscode.workspace.getConfiguration('editor', editor.document)
                .update('wordWrap', 'on', vscode.ConfigurationTarget.Global);
            await vscode.commands.executeCommand('workbench.action.toggleWordWrap');
            await sleep(150);
        } catch (error) {
            record(`case9 wordwrap setup failed: ${error && error.message}`);
        }
        await typeOutPreset(editor, preset);
        const wrap = vscode.workspace.getConfiguration('editor', editor.document).get('wordWrap');
        record(`case9 wordWrap=${wrap} exact=${normalize(editor.document.getText()) === preset} length=${editor.document.getText().length}`);
        await vscode.workspace.getConfiguration('editor', editor.document)
            .update('wordWrap', 'off', vscode.ConfigurationTarget.Global);
    }

    // 10. CRLF 文档
    {
        const preset = 'a\nb\n';
        const editor = await openFixture('diag10.txt', '');
        await placeCaret(editor, true);
        await setPreset(editor, preset);
        await typeOutPreset(editor, preset);
        record(`case10 eol=${editor.document.eol} text=${show(editor.document.getText())} exact=${normalize(editor.document.getText()) === preset}`);
    }

    // 11. 预设打完后继续按键，不能再重复吐预设内容
    {
        const head = '// head\n';
        const preset = 'done();\n';
        const editor = await openFixture('diag11.ts', head);
        await placeCaret(editor, true);
        await setPreset(editor, preset);
        await typeOutPreset(editor, head + preset);
        const finishedText = editor.document.getText();
        for (let i = 0; i < 3; i++) {
            await press('\n');
        }
        record(`case11 finished=${show(finishedText)} after=${show(editor.document.getText())} no-retype=${!normalize(editor.document.getText()).includes('done();\ndone')}`);
    }

    // 12. 撤销（Ctrl+Z）后的进度回退
    {
        const preset = 'abcdef\n';
        const editor = await openFixture('diag12.txt', '');
        await placeCaret(editor, true);
        await setPreset(editor, preset);
        for (let i = 0; i < 4; i++) {
            await press('\n');
        }
        const typed = editor.document.getText();
        await safeCommand('undo');
        await sleep(120);
        const undone = editor.document.getText();
        await press('\n');
        record(`case12 typed=${show(typed)} undone=${show(undone)} after=${show(editor.document.getText())}`);
    }

    fs.writeFileSync(path.join(reportDir, 'diagnose.log'), lines.join('\n') + '\n');
}

module.exports = { run: main };
