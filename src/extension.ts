import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import {
    countTrailingPendingClosers,
    getAutoClosePair,
    getNextTypeUnit,
    isEscaped,
    normalizeLineEndings,
    normalizeStoredIndex,
    resolveTabSize
} from './typing';
import {
    CompletionAction,
    getCompletionAction,
    getPresetCompletion,
    planSuggestRequest
} from './completion';
import {
    applyDocumentEol,
    normalizedOffsetToDocumentOffset,
    reconcileTypedRegion
} from './sync';

let statusBarItem: vscode.StatusBarItem;
let enabled = true;
let treeDataProvider: FileContentTreeProvider;
let terminalTreeDataProvider: TerminalCommandTreeProvider;
let webviewView: vscode.WebviewView | undefined;
let extensionContext: vscode.ExtensionContext;
let demoTerminal: vscode.Terminal | undefined;

function formatKeybindingDisplay(key: string): string {
    return key
        .replace(/ctrl/gi, 'Ctrl')
        .replace(/shift/gi, 'Shift')
        .replace(/alt/gi, 'Alt')
        .replace(/cmd/gi, 'Cmd')
        .replace(/\b(f\d+)\b/gi, (_, fnKey: string) => fnKey.toUpperCase())
        .replace(/\+/g, '+');
}

function defaultKeybinding(windowsKey: string, macKey: string): string {
    return process.platform === 'darwin' ? macKey : windowsKey;
}

// 读取某个公开命令在用户 keybindings.json 中的第一个按键绑定。
// 没有自定义绑定时返回贡献的默认值；默认值本身仍然可以在
// “键盘快捷方式”界面中像其他命令一样重新绑定。
function getCommandKeybinding(commandId: string, defaultKey: string): string {
    try {
        // 尝试读取用户的 keybindings.json
        const homeDir = process.env.HOME || process.env.USERPROFILE || '';
        const possiblePaths = [
            // Cursor
            path.join(homeDir, 'AppData', 'Roaming', 'Cursor', 'User', 'keybindings.json'),
            // VS Code Windows
            path.join(homeDir, 'AppData', 'Roaming', 'Code', 'User', 'keybindings.json'),
            // VS Code macOS
            path.join(homeDir, 'Library', 'Application Support', 'Code', 'User', 'keybindings.json'),
            // VS Code Linux
            path.join(homeDir, '.config', 'Code', 'User', 'keybindings.json'),
        ];
        
        for (const keybindingsPath of possiblePaths) {
            if (fs.existsSync(keybindingsPath)) {
                const content = fs.readFileSync(keybindingsPath, 'utf8');
                // 移除注释（简单处理）
                const cleanContent = content.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
                try {
                    const keybindings = JSON.parse(cleanContent);
                    if (Array.isArray(keybindings)) {
                        for (const binding of keybindings) {
                            if (binding.command === commandId && binding.key) {
                                return formatKeybindingDisplay(binding.key);
                            }
                        }
                    }
                } catch {
                    // JSON 解析失败，使用默认值
                }
            }
        }
    } catch {
        // 读取失败，使用默认值
    }

    return defaultKey;
}

// 获取 fakeType.toggle 命令的当前快捷键
function getToggleKeybinding(): string {
    return getCommandKeybinding(
        'fakeType.toggle',
        defaultKeybinding('Ctrl+F2', 'Cmd+F2')
    );
}

// 获取 fakeType.restoreAll 命令的当前快捷键
function getRestoreKeybinding(): string {
    return getCommandKeybinding(
        'fakeType.restoreAll',
        defaultKeybinding('Ctrl+Alt+Shift+R', 'Cmd+Alt+Shift+R')
    );
}

function getKeybindingMessage() {
    return {
        type: 'updateKeybinding',
        keybinding: getToggleKeybinding(),
        restoreKeybinding: getRestoreKeybinding()
    };
}

// 更新 WebView 中的快捷键显示
function updateWebviewKeybinding() {
    if (webviewView) {
        webviewView.webview.postMessage(getKeybindingMessage());
    }
}

// 标点、空白等字符通过 editor.edit 写入，不触发 VS Code 的 onDidType，
// 因此写入后需要主动请求对应的补全 UI；自动补全开启时的普通标识符改走
// 原生输入，让已打开的补全窗口持续过滤。这里不等待补全命令完成，也不让
// 补全失败影响输入队列；原生 Tab / Enter / 方向键继续由 VS Code 自己处理。
let completionSessionActive = false;
// 原生输入在补全窗口已打开时继续过滤列表，但首次弹出时语言服务可能先完成、
// 预选原生项；每个新的标识符上下文只静默重开一次，让同步返回的预设项重新
// 获得预选，同时不按每个字符反复取消较慢的原生提供器。
let presetRefreshScheduled = false;
// editor.edit 也会触发 onDidChangeTextDocument；用它区分假打字自己的修改
// 与原生补全接受、撤销、手动输入等外部修改，避免自己刚打开的补全会话
// 被自己的文档事件误判为结束。
let fakeEditInProgress = false;
const fakeEditDocumentVersions = new Set<number>();
let lastObservedDocumentVersion = 0;

function requestCompletionUpdates(action: CompletionAction) {
    const run = (command: string, ...args: unknown[]) => {
        void Promise.resolve(vscode.commands.executeCommand(command, ...args))
            .catch(() => undefined);
    };

    if (action.hideSuggestWidget) {
        completionSessionActive = false;
        run('hideSuggestWidget');
    }
    const suggestPlan = planSuggestRequest(action, completionSessionActive);
    completionSessionActive = suggestPlan.sessionActive;
    if (suggestPlan.trigger) {
        run('editor.action.triggerSuggest', { auto: true });
    }
    if (action.triggerParameterHints) {
        run('editor.action.triggerParameterHints');
    }
    if (action.triggerInlineSuggestions) {
        run('editor.action.inlineSuggest.trigger', { explicit: false });
    }
}

// 每个文件对应不同的预备内容和进度
interface FileContent {
    content: string;
    index: number;
    fileName: string;
    /**
     * 假打字片段的起点（文档内偏移，按 LF 归一化后计算）。
     * 进度以它为锚点计算，文件里原本存在的代码不会参与比较。
     * 不持久化：重新打开文件时按当前光标位置重建。
     */
    anchor?: number;
    /** 上一次同步时锚点到光标之间的实际文本（不持久化）。 */
    observedRegion?: string;
    /** 实际文本中每个字符是否消耗了预设字符（不持久化）。 */
    observedMatched?: boolean[];
    /** 上一次同步后已经消耗的预设字符数（不持久化）。 */
    observedConsumed?: number;
    /** 自动成对插入后仍留在光标右侧的待跳过闭合符栈（不持久化）。 */
    pendingClosers?: string[];
}
const fileContents = new Map<string, FileContent>();

// 终端命令映射
interface TerminalCommand {
    id: string;
    command: string;      // 显示的命令名称
    output: string;       // 预设的输出结果
    delay: number;        // 输出延迟（毫秒）
}
const DEFAULT_TERMINAL_PROMPT = 'PS C:\\> ';
const terminalCommands: TerminalCommand[] = [];
let currentTerminalCommandIndex = 0;
let terminalPrompt = DEFAULT_TERMINAL_PROMPT; // 终端前缀
let lastActiveContext: boolean | undefined;
let lastMappedContext: boolean | undefined;

function resetFileProgress(fileContent: FileContent) {
    fileContent.index = 0;
    completionSessionActive = false;
    // 重置后从当前光标重新开始，不能继续用旧片段的锚点，
    // 否则下一次输入会立刻把进度同步回重置前的位置。
    fileContent.anchor = undefined;
    fileContent.observedRegion = undefined;
    fileContent.observedMatched = undefined;
    fileContent.observedConsumed = undefined;
    fileContent.pendingClosers = undefined;
}

// 将当前文件中由假打字产生的片段替换为完整预设，并标记为已完成。
// 文件里预设之外的原有内容（例如文件头的注释）保持不变。
async function restoreFileContent(
    editor: vscode.TextEditor,
    fileContent: FileContent
): Promise<boolean> {
    // 文档变更事件是异步派发的，刚打出的最后一个字符可能还没有进入
    // observedRegion。先按当前光标刷新一次，避免还原时漏掉这段字符。
    syncContentIndex();

    const document = editor.document;
    const content = fileContent.content;
    const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
    const rawText = document.getText();
    const normalizedDocument = normalizeLineEndings(rawText);
    const normalizedCaret = normalizeLineEndings(
        rawText.slice(0, document.offsetAt(editor.selection.active))
    ).length;
    const progress = Math.min(Math.max(0, fileContent.index), content.length);

    let start: number;
    let end: number;
    const anchor = fileContent.anchor;
    if (anchor === undefined || anchor < 0 || anchor > normalizedDocument.length) {
        // 还没开始打字，或重新打开文件后没有内存锚点：沿用同步逻辑，
        // 以“光标 - 已输出字符数”作为假打字片段的起点。
        start = Math.max(0, normalizedCaret - progress);
        end = normalizedCaret;
    } else {
        start = anchor;
        if (fileContent.observedRegion !== undefined) {
            end = Math.min(
                normalizedDocument.length,
                start + fileContent.observedRegion.length
            );
            // 暂停时手动编辑可能使快照过期；不再吻合时退回光标估算，
            // 避免覆盖与假打字无关的内容。
            if (normalizedDocument.slice(start, end) !== fileContent.observedRegion) {
                start = Math.max(0, normalizedCaret - progress);
                end = normalizedCaret;
            }
        } else {
            end = normalizedCaret;
        }
    }
    if (end < start) {
        end = start;
    }
    if (fileContent.pendingClosers && fileContent.pendingClosers.length > 0) {
        end += countTrailingPendingClosers(
            normalizedDocument.slice(end),
            fileContent.pendingClosers
        );
    }

    const startOffset = normalizedOffsetToDocumentOffset(rawText, start);
    const endOffset = normalizedOffsetToDocumentOffset(rawText, end);
    const replacement = applyDocumentEol(content, eol);
    const previous = {
        index: fileContent.index,
        anchor: fileContent.anchor,
        observedRegion: fileContent.observedRegion,
        observedMatched: fileContent.observedMatched,
        observedConsumed: fileContent.observedConsumed,
        pendingClosers: fileContent.pendingClosers?.slice()
    };
    const completed = {
        index: content.length,
        anchor: start,
        observedRegion: content,
        observedMatched: new Array<boolean>(content.length).fill(true),
        observedConsumed: content.length,
        pendingClosers: [] as string[]
    };

    // 编辑前先把内存状态标记为完整输出，避免变更监听器把这次替换
    // 误认为外部修改而回退进度。
    Object.assign(fileContent, completed);

    const success = await editor.edit(editBuilder => {
        editBuilder.replace(
            new vscode.Range(document.positionAt(startOffset), document.positionAt(endOffset)),
            replacement
        );
    }, { undoStopBefore: true, undoStopAfter: true });

    if (!success) {
        Object.assign(fileContent, previous);
        return false;
    }

    const restoredEnd = document.positionAt(startOffset + replacement.length);
    editor.selection = new vscode.Selection(restoredEnd, restoredEnd);
    editor.revealRange(
        new vscode.Range(restoredEnd, restoredEnd),
        vscode.TextEditorRevealType.Default
    );

    // 文档变更事件可能异步触发；光标就位后再确认一次完成状态。
    Object.assign(fileContent, completed);
    saveData();
    treeDataProvider.refresh();
    updateStatusBar();
    return true;
}

// 存储数据的 key
const STORAGE_KEY = 'fakeType.fileContents';
const TERMINAL_STORAGE_KEY = 'fakeType.terminalCommands';
const TERMINAL_PROMPT_KEY = 'fakeType.terminalPrompt';

// 保存数据到持久存储
function saveData() {
    const data: { [key: string]: FileContent } = {};
    fileContents.forEach((value, key) => {
        // anchor 只对当前文档有效，不写入持久存储。
        data[key] = { content: value.content, index: value.index, fileName: value.fileName };
    });
    extensionContext.globalState.update(STORAGE_KEY, data);
}

// 从持久存储加载数据
function loadData() {
    const data = extensionContext.globalState.get<{ [key: string]: FileContent }>(STORAGE_KEY, {});
    fileContents.clear();
    for (const key in data) {
        const saved = data[key];
        const originalContent = saved.content ?? '';
        fileContents.set(key, {
            ...saved,
            content: normalizeLineEndings(originalContent),
            index: normalizeStoredIndex(originalContent, saved.index ?? 0)
        });
    }
}

// 保存终端命令到持久存储
function saveTerminalCommands() {
    extensionContext.globalState.update(TERMINAL_STORAGE_KEY, terminalCommands);
}

// 加载终端命令
function loadTerminalCommands() {
    const data = extensionContext.globalState.get<TerminalCommand[]>(TERMINAL_STORAGE_KEY, []);
    terminalCommands.length = 0;
    terminalCommands.push(...data);
}

// 保存终端前缀
function saveTerminalPrompt() {
    extensionContext.globalState.update(TERMINAL_PROMPT_KEY, terminalPrompt);
}

// 加载终端前缀
function loadTerminalPrompt() {
    terminalPrompt = extensionContext.globalState.get<string>(TERMINAL_PROMPT_KEY, DEFAULT_TERMINAL_PROMPT);
}

// 树视图数据提供者
class FileContentTreeProvider implements vscode.TreeDataProvider<TreeItem> {
    private _onDidChangeTreeData = new vscode.EventEmitter<TreeItem | undefined>();
    readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

    refresh(): void {
        this._onDidChangeTreeData.fire(undefined);
    }

    getTreeItem(element: TreeItem): vscode.TreeItem {
        return element;
    }

    getChildren(element?: TreeItem): TreeItem[] {
        if (element) {
            return [];
        }

        const items: TreeItem[] = [];

        if (fileContents.size === 0) {
            const emptyItem = new TreeItem(
                '暂无映射',
                '在下方添加',
                vscode.TreeItemCollapsibleState.None
            );
            emptyItem.iconPath = new vscode.ThemeIcon('info');
            items.push(emptyItem);
        } else {
            fileContents.forEach((content, filePath) => {
                const remaining = content.content.length - content.index;
                const progress = `${content.index}/${content.content.length}`;
                const preview = content.content.substring(0, 50).replace(/\n/g, '↵') + (content.content.length > 50 ? '...' : '');

                const item = new TreeItem(
                    content.fileName,
                    `剩余 ${remaining} 字符`,
                    vscode.TreeItemCollapsibleState.None
                );
                item.tooltip = `预备内容:\n${preview}\n\n进度: ${progress}\n\n点击跳转到文件`;
                item.iconPath = remaining > 0
                    ? new vscode.ThemeIcon('file-code', new vscode.ThemeColor('charts.green'))
                    : new vscode.ThemeIcon('check', new vscode.ThemeColor('charts.blue'));
                item.contextValue = 'fileMapping';
                item.resourceUri = vscode.Uri.parse(filePath);
                item.command = {
                    command: 'fakeType.jumpToFile',
                    title: '跳转到文件',
                    arguments: [filePath]
                };
                items.push(item);
            });
        }

        return items;
    }
}

class TreeItem extends vscode.TreeItem {
    constructor(
        public readonly label: string,
        public readonly description: string,
        public readonly collapsibleState: vscode.TreeItemCollapsibleState
    ) {
        super(label, collapsibleState);
        this.description = description;
    }
}

// 终端命令树视图提供者
class TerminalCommandTreeProvider implements vscode.TreeDataProvider<TerminalTreeItem> {
    private _onDidChangeTreeData = new vscode.EventEmitter<TerminalTreeItem | undefined>();
    readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

    refresh(): void {
        this._onDidChangeTreeData.fire(undefined);
    }

    getTreeItem(element: TerminalTreeItem): vscode.TreeItem {
        return element;
    }

    getChildren(): TerminalTreeItem[] {
        const items: TerminalTreeItem[] = [];

        if (terminalCommands.length === 0) {
            const emptyItem = new TerminalTreeItem(
                '暂无命令',
                '在下方添加',
                vscode.TreeItemCollapsibleState.None,
                ''
            );
            emptyItem.iconPath = new vscode.ThemeIcon('info');
            items.push(emptyItem);
        } else {
            terminalCommands.forEach((cmd, index) => {
                const isCurrent = index === currentTerminalCommandIndex;
                const preview = cmd.output.substring(0, 30).replace(/\n/g, '↵') + (cmd.output.length > 30 ? '...' : '');
                
                const item = new TerminalTreeItem(
                    cmd.command || `命令 ${index + 1}`,
                    isCurrent ? '▶ 当前' : `${cmd.output.length} 字符`,
                    vscode.TreeItemCollapsibleState.None,
                    cmd.id
                );
                item.tooltip = `输出预览:\n${preview}\n\n延迟: ${cmd.delay}ms`;
                item.iconPath = isCurrent
                    ? new vscode.ThemeIcon('debug-start', new vscode.ThemeColor('charts.green'))
                    : new vscode.ThemeIcon('terminal');
                item.contextValue = 'terminalCommand';
                items.push(item);
            });
        }

        return items;
    }
}

class TerminalTreeItem extends vscode.TreeItem {
    constructor(
        public readonly label: string,
        public readonly description: string,
        public readonly collapsibleState: vscode.TreeItemCollapsibleState,
        public readonly commandId: string
    ) {
        super(label, collapsibleState);
        this.description = description;
    }
}

type TargetAction = 'selectFile' | 'selectActiveFile' | 'editMapping';
type MappingAction =
    | { type: TargetAction; filePath?: string; dirty: boolean }
    | { type: 'saveContent'; filePath?: string; content: string }
    | { type: 'pasteFromClipboard' };

// WebView 提供者 - 粘贴区
class PasteAreaViewProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'fakeTypePasteArea';

    constructor(private readonly _extensionUri: vscode.Uri) {}

    private async pickTarget(type: TargetAction) {
        if (type === 'selectActiveFile') {
            return vscode.window.activeTextEditor?.document.uri;
        }
        if (type === 'selectFile') {
            const files = await vscode.window.showOpenDialog({
                canSelectMany: false,
                canSelectFolders: false,
                openLabel: '选择目标文件',
                title: '选择要映射的文件'
            });
            return files?.[0];
        }

        const items = Array.from(fileContents, ([key, mapping]) => {
            const uri = vscode.Uri.parse(key);
            const description = uri.scheme === 'file' ? uri.fsPath : uri.toString(true);
            return { label: mapping.fileName, description, uri };
        });
        if (!items.length) {
            void vscode.window.showInformationMessage('还没有保存的稿件。');
            return;
        }
        const item = await vscode.window.showQuickPick(items, {
            placeHolder: '选择要编辑的稿件',
            matchOnDescription: true
        });
        return item?.uri;
    }

    public resolveWebviewView(
        webviewViewParam: vscode.WebviewView,
        _context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken
    ) {
        webviewView = webviewViewParam;

        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [this._extensionUri]
        };

        webviewView.webview.html = this._getHtmlContent();

        const { webview } = webviewViewParam;
        let target: { uri: vscode.Uri; fileName: string; saved?: FileContent } | undefined;

        // 选择、粘贴和保存共用同一份草稿。在本次操作结束前不允许切换目标。
        const editMapping = async (data: MappingAction) => {
            if (data.type === 'pasteFromClipboard') {
                const content = await vscode.env.clipboard.readText();
                return content ? { type: 'setContent', content } : undefined;
            }

            if (data.type === 'saveContent') {
                if (!target || data.filePath !== target.uri.toString()) return;
                const content = normalizeLineEndings(data.content ?? '');
                if (!content.trim()) {
                    void vscode.window.showWarningMessage('稿件不能为空，未保存修改。');
                    return;
                }
                const { uri, fileName, saved } = target;
                const filePath = uri.toString();
                // 进度变化不会替换对象，删除或从其他入口覆盖映射则会。
                if (fileContents.get(filePath) !== saved) {
                    void vscode.window.showWarningMessage('映射已更改或删除，未保存修改。请重新选择目标文件。');
                    return;
                }
                if (content !== saved?.content) {
                    fileContents.set(filePath, { content, index: 0, fileName });
                    completionSessionActive = false;
                    saveData();
                    if (!saved) enabled = true;
                    updateStatusBar();
                    treeDataProvider.refresh();
                }
                target = undefined;
                if (!saved) {
                    try {
                        const doc = await vscode.workspace.openTextDocument(uri);
                        await vscode.window.showTextDocument(doc);
                    } catch {
                        void vscode.window.showWarningMessage('稿件已保存，但未能打开目标文件。');
                    }
                }
                return { type: 'clear' };
            }

            const uri = await this.pickTarget(data.type);
            if (!uri) return;
            const filePath = uri.toString();
            const saved = fileContents.get(filePath);
            if (data.type === 'editMapping' && !saved) {
                void vscode.window.showWarningMessage('所选稿件已删除。');
                return;
            }
            if (target && data.filePath === filePath && target.saved === saved) return;

            // 先粘贴再选文件，或删除映射后重新选择同一文件，都保留未保存的草稿。
            const keepDraft = !saved && (!data.filePath || (data.filePath === filePath && data.dirty));
            if (data.dirty && !keepDraft) {
                const discard = await vscode.window.showWarningMessage(
                    '当前稿件尚未保存，切换后将丢弃修改。', { modal: true }, '放弃修改'
                );
                if (discard !== '放弃修改') return;
            }
            const fileName = saved?.fileName || path.basename(uri.fsPath) || '未知文件';
            target = { uri, fileName, saved };
            return {
                type: 'fileSelected', fileName, filePath,
                content: keepDraft ? undefined : saved?.content ?? ''
            };
        };

        // 隐藏的 WebView 可能丢弃消息。结果和解锁一起发送，避免界面和目标文件不一致。
        let pendingReply: { type: 'mappingReady'; result: Awaited<ReturnType<typeof editMapping>> } | undefined;
        const sendReply = async () => {
            if (!pendingReply) return;
            const reply = pendingReply;
            pendingReply = undefined;
            // 等待投递期间可能已切回侧栏。仍可见时重试一次，否则等下次显示。
            for (let attempt = 0; attempt < 2 && webviewViewParam.visible; attempt++) {
                if (await webview.postMessage(reply)) return;
            }
            pendingReply = reply;
        };
        webviewViewParam.onDidChangeVisibility(() => {
            if (webviewViewParam.visible) {
                void sendReply();
                updateWebviewKeybinding();
            }
        });

        // 处理来自 WebView 的消息
        webview.onDidReceiveMessage(async (data) => {
            switch (data.type) {
                case 'selectFile':
                case 'selectActiveFile':
                case 'editMapping':
                case 'saveContent':
                case 'pasteFromClipboard': {
                    let result;
                    try {
                        result = await editMapping(data);
                    } finally {
                        pendingReply = { type: 'mappingReady', result };
                        await sendReply();
                    }
                    break;
                }

                case 'toggle':
                    enabled = !enabled;
                    completionSessionActive = false;
                    if (!enabled) {
                        void vscode.commands.executeCommand('hideSuggestWidget').then(undefined, () => undefined);
                    }
                    // 恢复启用时，同步检测已输入的内容
                    if (enabled) {
                        syncContentIndex();
                    }
                    updateStatusBar();
                    webviewView?.webview.postMessage({
                        type: 'updateStatus',
                        enabled: enabled
                    });
                    break;

                case 'getStatus':
                    webviewView?.webview.postMessage({
                        type: 'updateStatus',
                        enabled: enabled
                    });
                    break;

                case 'getKeybinding':
                    updateWebviewKeybinding();
                    break;

                case 'openKeybindings':
                    // 打开键盘快捷方式设置，并搜索对应的公开命令。
                    // 只接受本扩展自己的两个命令，避免 WebView 传入任意命令 ID。
                    vscode.commands.executeCommand(
                        'workbench.action.openGlobalKeybindings',
                        data.command === 'fakeType.restoreAll' ? 'fakeType.restoreAll' : 'fakeType.toggle'
                    );
                    // 延迟刷新快捷键显示（用户可能修改了）
                    setTimeout(() => {
                        updateWebviewKeybinding();
                    }, 1000);
                    break;
            }
        });
    }

    private _getHtmlContent() {
        return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <style>
        * {
            box-sizing: border-box;
            margin: 0;
            padding: 0;
        }
        body {
            padding: 10px;
            font-family: var(--vscode-font-family);
            font-size: var(--vscode-font-size);
            color: var(--vscode-foreground);
            background: var(--vscode-sideBar-background);
        }
        .section {
            margin-bottom: 12px;
        }
        fieldset {
            min-width: 0;
            border: 0;
        }
        .label {
            font-size: 11px;
            color: var(--vscode-descriptionForeground);
            margin-bottom: 6px;
            text-transform: uppercase;
            letter-spacing: 0.5px;
        }
        .file-select {
            display: flex;
            gap: 8px;
            align-items: center;
        }
        .file-name {
            flex: 1;
            padding: 6px 10px;
            background: var(--vscode-input-background);
            border: 1px solid var(--vscode-input-border);
            border-radius: 4px;
            color: var(--vscode-input-foreground);
            font-size: 12px;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .file-name.placeholder {
            color: var(--vscode-input-placeholderForeground);
        }
        button {
            padding: 6px 12px;
            background: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
            border: none;
            border-radius: 4px;
            cursor: pointer;
            font-size: 12px;
            white-space: nowrap;
        }
        button:hover {
            background: var(--vscode-button-hoverBackground);
        }
        button.secondary {
            background: var(--vscode-button-secondaryBackground);
            color: var(--vscode-button-secondaryForeground);
        }
        button.secondary:hover {
            background: var(--vscode-button-secondaryHoverBackground);
        }
        .textarea-container {
            position: relative;
        }
        textarea {
            width: 100%;
            height: 200px;
            padding: 10px;
            background: var(--vscode-input-background);
            border: 1px solid var(--vscode-input-border);
            border-radius: 4px;
            color: var(--vscode-input-foreground);
            font-family: var(--vscode-editor-font-family), monospace;
            font-size: 12px;
            resize: vertical;
            line-height: 1.5;
        }
        textarea:focus {
            outline: none;
            border-color: var(--vscode-focusBorder);
        }
        textarea::placeholder {
            color: var(--vscode-input-placeholderForeground);
        }
        .char-count {
            position: absolute;
            bottom: 8px;
            right: 10px;
            font-size: 10px;
            color: var(--vscode-descriptionForeground);
            background: var(--vscode-input-background);
            padding: 2px 6px;
            border-radius: 3px;
        }
        .buttons {
            display: flex;
            gap: 8px;
            margin-top: 8px;
        }
        .buttons button {
            flex: 1;
        }
        .tip {
            margin-top: 12px;
            padding: 8px;
            background: var(--vscode-textBlockQuote-background);
            border-left: 3px solid var(--vscode-textLink-foreground);
            font-size: 11px;
            color: var(--vscode-descriptionForeground);
            border-radius: 0 4px 4px 0;
        }
        .toggle-bar {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 8px 12px;
            margin-bottom: 12px;
            background: var(--vscode-editor-background);
            border: 1px solid var(--vscode-input-border);
            border-radius: 6px;
        }
        .toggle-status {
            display: flex;
            align-items: center;
            gap: 8px;
            font-size: 12px;
        }
        .status-dot {
            width: 8px;
            height: 8px;
            border-radius: 50%;
            background: var(--vscode-testing-iconPassed);
        }
        .status-dot.paused {
            background: var(--vscode-testing-iconFailed);
        }
        .toggle-btn {
            padding: 4px 10px;
            font-size: 11px;
            border-radius: 3px;
        }
        .toggle-btn.pause {
            background: var(--vscode-button-secondaryBackground);
            color: var(--vscode-button-secondaryForeground);
        }
        .toggle-btn.resume {
            background: var(--vscode-testing-iconPassed);
            color: #fff;
        }
        .shortcut-hint {
            font-size: 10px;
            color: var(--vscode-descriptionForeground);
            margin-top: 4px;
            text-align: center;
        }
        .shortcut-link {
            color: var(--vscode-textLink-foreground);
            cursor: pointer;
            text-decoration: underline;
        }
        .shortcut-link:hover {
            color: var(--vscode-textLink-activeForeground);
        }
    </style>
</head>
<body>
    <div class="toggle-bar">
        <div class="toggle-status">
            <span class="status-dot" id="statusDot"></span>
            <span id="statusText">已启用</span>
        </div>
        <button class="toggle-btn pause" id="toggleBtn" onclick="toggleFakeType()">⏸ 暂停</button>
    </div>
    <div class="shortcut-hint">快捷键: <span id="keybindingText">Ctrl+F2</span> (<span class="shortcut-link" onclick="openKeybindings()">修改</span>)</div>
    <div class="shortcut-hint">还原全部代码: <span id="restoreKeybindingText">Ctrl+Alt+Shift+R</span> (<span class="shortcut-link" onclick="openKeybindings('fakeType.restoreAll')">修改</span>)</div>

    <fieldset id="mappingEditor" aria-label="代码映射">
    <div class="section" style="margin-top: 12px;">
        <div class="label">1. 选择目标文件</div>
        <div class="file-select">
            <div class="file-name placeholder" id="fileName">未选择文件</div>
            <button class="secondary" onclick="mappingAction('selectActiveFile')" title="使用当前打开的编辑器文件">当前</button>
            <button onclick="mappingAction('selectFile')">选择</button>
        </div>
        <div class="buttons">
            <button class="secondary" onclick="mappingAction('editMapping')">编辑已保存稿件</button>
        </div>
    </div>

    <div class="section">
        <div class="label">2. 粘贴或编辑预备内容</div>
        <div class="textarea-container">
            <textarea id="content" placeholder="在此粘贴要演示的代码...&#10;支持多行、保留格式"></textarea>
            <div class="char-count"><span id="charCount">0</span> 字符</div>
        </div>
        <div class="buttons">
            <button class="secondary" onclick="mappingAction('pasteFromClipboard')">📋 粘贴</button>
            <button onclick="mappingAction('saveContent')">✅ 保存</button>
        </div>
    </div>
    </fieldset>

    <div class="tip">
        💡 在目标文件中打字即可输出已保存的稿件。修改后保存只重置这份稿件的进度，不改动文件里的文字。
    </div>

    <script>
        const vscode = acquireVsCodeApi();
        const fileNameEl = document.getElementById('fileName');
        const contentEl = document.getElementById('content');
        const charCountEl = document.getElementById('charCount');
        const mappingEditor = document.getElementById('mappingEditor');
        let filePath;
        let originalContent = '';
        const statusDot = document.getElementById('statusDot');
        const statusText = document.getElementById('statusText');
        const toggleBtn = document.getElementById('toggleBtn');

        contentEl.addEventListener('input', () => {
            charCountEl.textContent = contentEl.value.length;
        });

        function mappingAction(type) {
            if (mappingEditor.disabled) return;
            mappingEditor.disabled = true;
            vscode.postMessage({
                type, filePath, dirty: contentEl.value !== originalContent,
                content: type === 'saveContent' ? contentEl.value : undefined
            });
        }

        function toggleFakeType() {
            vscode.postMessage({ type: 'toggle' });
        }

        function openKeybindings(command) {
            vscode.postMessage({ type: 'openKeybindings', command: command || 'fakeType.toggle' });
        }

        function updateToggleUI(isEnabled) {
            if (isEnabled) {
                statusDot.classList.remove('paused');
                statusText.textContent = '已启用';
                toggleBtn.textContent = '⏸ 暂停';
                toggleBtn.classList.remove('resume');
                toggleBtn.classList.add('pause');
            } else {
                statusDot.classList.add('paused');
                statusText.textContent = '已暂停';
                toggleBtn.textContent = '▶ 启用';
                toggleBtn.classList.remove('pause');
                toggleBtn.classList.add('resume');
            }
        }

        const keybindingText = document.getElementById('keybindingText');
        const restoreKeybindingText = document.getElementById('restoreKeybindingText');

        window.addEventListener('message', event => {
            let message = event.data;
            if (message.type === 'mappingReady') {
                mappingEditor.disabled = false;
                if (!message.result) return;
                message = message.result;
            }
            switch (message.type) {
                case 'fileSelected':
                    filePath = message.filePath;
                    originalContent = message.content ?? '';
                    fileNameEl.textContent = message.fileName;
                    fileNameEl.title = filePath;
                    fileNameEl.classList.remove('placeholder');
                    if (message.content !== undefined) {
                        contentEl.value = originalContent;
                        charCountEl.textContent = contentEl.value.length;
                    }
                    break;
                case 'setContent':
                    contentEl.value = message.content;
                    charCountEl.textContent = contentEl.value.length;
                    break;
                case 'clear':
                    filePath = undefined;
                    originalContent = '';
                    contentEl.value = '';
                    charCountEl.textContent = '0';
                    fileNameEl.title = '';
                    fileNameEl.textContent = '未选择文件';
                    fileNameEl.classList.add('placeholder');
                    break;
                case 'updateStatus':
                    updateToggleUI(message.enabled);
                    break;
                case 'updateKeybinding':
                    keybindingText.textContent = message.keybinding;
                    restoreKeybindingText.textContent = message.restoreKeybinding;
                    break;
            }
        });

        // 请求初始状态和快捷键
        vscode.postMessage({ type: 'getStatus' });
        vscode.postMessage({ type: 'getKeybinding' });
    </script>
</body>
</html>`;
    }
}

// WebView 提供者 - 终端命令设置
class TerminalWebViewProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'fakeTypeTerminal';
    private _view?: vscode.WebviewView;

    constructor(private readonly _extensionUri: vscode.Uri) {}

    public resolveWebviewView(
        webviewViewParam: vscode.WebviewView,
        _context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken
    ) {
        this._view = webviewViewParam;

        webviewViewParam.webview.options = {
            enableScripts: true,
            localResourceRoots: [this._extensionUri]
        };

        webviewViewParam.webview.html = this._getHtmlContent();

        webviewViewParam.onDidChangeVisibility(() => {
            if (webviewViewParam.visible) {
                this._view?.webview.postMessage({
                    type: 'updatePrompt',
                    prompt: terminalPrompt
                });
            }
        });

        webviewViewParam.webview.onDidReceiveMessage(async (data) => {
            switch (data.type) {
                case 'addCommand':
                    const normalizedOutput = normalizeLineEndings(data.output || '');
                    const newCommand: TerminalCommand = {
                        id: Date.now().toString(),
                        command: data.command || '',
                        output: normalizedOutput,
                        delay: data.delay || 500
                    };
                    terminalCommands.push(newCommand);
                    saveTerminalCommands();
                    terminalTreeDataProvider.refresh();
                    this._view?.webview.postMessage({ type: 'clear' });
                    break;

                case 'pasteOutput':
                    const clipboardText = await vscode.env.clipboard.readText();
                    if (clipboardText) {
                        this._view?.webview.postMessage({
                            type: 'setOutput',
                            output: clipboardText
                        });
                    }
                    break;

                case 'openDemoTerminal':
                    vscode.commands.executeCommand('fakeType.openDemoTerminal');
                    break;

                case 'setPrompt':
                    terminalPrompt = data.prompt || DEFAULT_TERMINAL_PROMPT;
                    saveTerminalPrompt();
                    break;

                case 'getPrompt':
                    this._view?.webview.postMessage({
                        type: 'updatePrompt',
                        prompt: terminalPrompt
                    });
                    break;
            }
        });
    }

    private _getHtmlContent() {
        return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body {
            padding: 10px;
            font-family: var(--vscode-font-family);
            font-size: var(--vscode-font-size);
            color: var(--vscode-foreground);
            background: var(--vscode-sideBar-background);
        }
        .section { margin-bottom: 12px; }
        .label {
            font-size: 11px;
            color: var(--vscode-descriptionForeground);
            margin-bottom: 6px;
            text-transform: uppercase;
            letter-spacing: 0.5px;
        }
        input, textarea {
            width: 100%;
            padding: 8px;
            background: var(--vscode-input-background);
            border: 1px solid var(--vscode-input-border);
            border-radius: 4px;
            color: var(--vscode-input-foreground);
            font-family: var(--vscode-editor-font-family), monospace;
            font-size: 12px;
        }
        input:focus, textarea:focus {
            outline: none;
            border-color: var(--vscode-focusBorder);
        }
        textarea { height: 120px; resize: vertical; line-height: 1.4; }
        .row { display: flex; gap: 8px; align-items: center; }
        .row input { flex: 1; }
        button {
            padding: 6px 12px;
            background: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
            border: none;
            border-radius: 4px;
            cursor: pointer;
            font-size: 12px;
            white-space: nowrap;
        }
        button:hover { background: var(--vscode-button-hoverBackground); }
        button.secondary {
            background: var(--vscode-button-secondaryBackground);
            color: var(--vscode-button-secondaryForeground);
        }
        button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
        button.full { width: 100%; margin-top: 8px; }
        .buttons { display: flex; gap: 8px; margin-top: 8px; }
        .buttons button { flex: 1; }
        .tip {
            margin-top: 12px;
            padding: 8px;
            background: var(--vscode-textBlockQuote-background);
            border-left: 3px solid var(--vscode-terminal-ansiGreen);
            font-size: 11px;
            color: var(--vscode-descriptionForeground);
            border-radius: 0 4px 4px 0;
        }
    </style>
</head>
<body>
    <div class="section">
        <div class="label">终端前缀</div>
        <div class="row">
            <input type="text" id="prompt" value="PS C:\\> ">
            <button onclick="setPrompt()">设置</button>
        </div>
    </div>

    <div class="section">
        <div class="label">预设终端内容</div>
        <textarea id="output" placeholder="粘贴终端要显示的内容...&#10;包括命令和输出结果&#10;如:&#10;npm run build&#10;Building...&#10;Done!"></textarea>
        <div class="buttons">
            <button class="secondary" onclick="pasteOutput()">📋 粘贴</button>
        </div>
    </div>

    <button class="full" onclick="addCommand()">➕ 添加</button>
    <button class="full secondary" onclick="openTerminal()">🖥️ 打开演示终端</button>

    <div class="tip">
        💡 乱敲键盘，每按一个键显示一个预设字符
    </div>

    <script>
        const vscode = acquireVsCodeApi();

        function setPrompt() {
            const prompt = document.getElementById('prompt').value;
            vscode.postMessage({ type: 'setPrompt', prompt });
        }

        function addCommand() {
            const output = document.getElementById('output').value;
            if (!output.trim()) {
                return;
            }
            vscode.postMessage({ type: 'addCommand', command: '', output, delay: 0 });
        }

        function pasteOutput() {
            vscode.postMessage({ type: 'pasteOutput' });
        }

        function openTerminal() {
            vscode.postMessage({ type: 'openDemoTerminal' });
        }

        window.addEventListener('message', event => {
            const message = event.data;
            switch (message.type) {
                case 'setOutput':
                    document.getElementById('output').value = message.output;
                    break;
                case 'clear':
                    document.getElementById('output').value = '';
                    break;
                case 'updatePrompt':
                    document.getElementById('prompt').value = message.prompt;
                    break;
            }
        });

        vscode.postMessage({ type: 'getPrompt' });
    </script>
</body>
</html>`;
    }
}

export function activate(context: vscode.ExtensionContext) {
    extensionContext = context;

    // 加载保存的数据
    loadData();
    loadTerminalCommands();
    loadTerminalPrompt();

    // 注册粘贴区 WebView
    const pasteAreaProvider = new PasteAreaViewProvider(context.extensionUri);
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider(
            PasteAreaViewProvider.viewType,
            pasteAreaProvider,
            // 切换侧栏时保留编辑中的稿件，不将草稿写入持久存储。
            { webviewOptions: { retainContextWhenHidden: true } }
        )
    );

    // 注册终端命令 WebView
    const terminalWebViewProvider = new TerminalWebViewProvider(context.extensionUri);
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider(
            TerminalWebViewProvider.viewType,
            terminalWebViewProvider
        )
    );

    // 创建终端命令树视图
    terminalTreeDataProvider = new TerminalCommandTreeProvider();
    const terminalTreeView = vscode.window.createTreeView('fakeTypeTerminalCommands', {
        treeDataProvider: terminalTreeDataProvider,
        showCollapseAll: false
    });
    context.subscriptions.push(terminalTreeView);

    // 创建树视图
    treeDataProvider = new FileContentTreeProvider();
    const treeView = vscode.window.createTreeView('fakeTypeFiles', {
        treeDataProvider: treeDataProvider,
        showCollapseAll: false
    });
    context.subscriptions.push(treeView);

    // 创建状态栏项
    statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    updateStatusBar();
    statusBarItem.command = 'fakeType.toggle';
    statusBarItem.show();
    context.subscriptions.push(statusBarItem);

    // 监听编辑器切换
    context.subscriptions.push(
        vscode.window.onDidChangeActiveTextEditor(() => {
            lastObservedDocumentVersion = -1;
            completionSessionActive = false;
            presetRefreshScheduled = false;
            updateStatusBar();
        })
    );

    // 原生补全插入、内联补全接受等向前扩展文档的外部改动发生后，立即推进进度，
    // 无需等到下一次假打字按键。自己的 editor.edit 已提前推进索引，不会被重复推进；
    // 撤销导致的回退仍由下一次按键前的强制同步处理。
    context.subscriptions.push(
        vscode.workspace.onDidChangeTextDocument((event) => {
            if (!enabled || event.contentChanges.length === 0) {
                return;
            }
            const editor = vscode.window.activeTextEditor;
            if (!editor || event.document !== editor.document) {
                return;
            }
            const recordedFakeEdit = fakeEditDocumentVersions.delete(event.document.version);
            lastObservedDocumentVersion = event.document.version;
            const isFakeEdit = fakeEditInProgress || recordedFakeEdit;
            syncContentIndex();
            if (!isFakeEdit) {
                completionSessionActive = false;
                presetRefreshScheduled = false;
            }
        })
    );

    // 预设优先补全：语言服务只认识当前文档里已经出现的符号，而假打字要
    // 展示的是粘贴进来的整段代码。这里把预设中紧接着的标识符也作为补全项
    // 提供给 VS Code，用最早的排序键并请求预选，让它排在原生建议之前。
    // 只替换正在输入的标识符前缀，文件原有的前文一律保留。
    const presetCompletionProvider: vscode.CompletionItemProvider = {
        provideCompletionItems(document, position) {
            if (!enabled) {
                return [];
            }
            const fileContent = fileContents.get(document.uri.toString());
            if (!fileContent) {
                return [];
            }

            // 文档由异步编辑事件更新，触发补全时可能比内部 index 慢一个字符。
            // 因此以光标前文档里真实存在的标识符前缀为准，而不是只看 index。
            const linePrefix = document.lineAt(position.line).text.slice(0, position.character);
            const typedPrefix = linePrefix.match(/[\p{L}\p{N}\p{M}_$\u200C\u200D]+$/u)?.[0] ?? '';
            let candidate = getPresetCompletion(fileContent.content, fileContent.index, typedPrefix);
            if (!candidate && !typedPrefix) {
                // 标点本身不触发 onDidChangeTextDocument 的同步时，内部 index
                // 可能仍停在 `.` 之前。向前看一拍，才能立刻提供紧接着的成员名；
                // 若这里返回空列表，VS Code 不会再为后续成员前缀询问本提供器。
                candidate = getPresetCompletion(fileContent.content, fileContent.index + 1, typedPrefix);
            }
            if (!candidate) {
                // 刚输入 `.` 时内部进度可能还落后文档一拍，此刻拿不到成员名。
                // 不能把空结果声明为“完整”，否则 VS Code 会记住该提供器本轮
                // 已无更多结果，接下来输入成员前缀时就不会再询问它。
                return new vscode.CompletionList([], true);
            }

            // 只替换光标前正在输入的标识符前缀，文件原有的前文一律保留。
            const endOffset = document.offsetAt(position);
            if (endOffset < candidate.prefix.length) {
                return [];
            }
            const start = document.positionAt(endOffset - candidate.prefix.length);
            if (start.line !== position.line) {
                return [];
            }
            const range = new vscode.Range(start, position);
            if (document.getText(range) !== candidate.prefix || typedPrefix !== candidate.prefix) {
                return [];
            }

            const item = new vscode.CompletionItem(candidate.label, vscode.CompletionItemKind.Text);
            item.insertText = candidate.label;
            // 过滤文本只包含当前已经输入的标识符前缀：它与补全查询完全相等，
            // 因此即使原生候选中存在更短的精确词（例如 lo 对 log），预设项仍能
            // 获得最高匹配分并保持预选。列表标记为不完整，后续字符到来时
            // VS Code 会用新的前缀重新请求本提供器，插入文本仍是完整候选名。
            item.filterText = candidate.prefix || candidate.label;
            // 显式提供当前完整假打前缀的范围。若依赖缺省范围，重开补全列表后
            // 可能只高亮预设项而无法真正替换当前标识符前缀。
            // 来源标注默认隐藏。仍保留同一个补全项、排序和预选行为；用户需要
            // 区分预设建议和语言服务建议时，可在设置中打开来源标注。
            const showLabel = vscode.workspace
                .getConfiguration('fakeType')
                .get<boolean>('showPresetCompletionLabel', false);
            if (showLabel) {
                item.detail = 'Fake Type Next · 预设代码';
                item.documentation = '来自当前文件粘贴的预设脚本；接受后继续按预设展示。';
            }
            // 使用比常见语言服务（数字、字母排序键）更早的排序键并请求预选。
            item.sortText = `\u0000${candidate.label.toLowerCase()}`;
            item.preselect = true;
            item.range = range;
            return new vscode.CompletionList([item], true);
        }
    };

    // 只写 '*' 在部分 VS Code 版本/语言服务组合下不会收到请求；按已知语言
    // 逐个注册同一个预设提供器，覆盖 TS/JS 及已安装扩展贡献的语言。
    const completionLanguages = new Set<string>();
    const registerCompletionLanguages = (languages: readonly string[]) => {
        for (const language of languages) {
            if (!completionLanguages.has(language)) {
                completionLanguages.add(language);
                context.subscriptions.push(
                    vscode.languages.registerCompletionItemProvider({ language }, presetCompletionProvider)
                );
            }
        }
    };
    registerCompletionLanguages(['plaintext', 'typescript', 'javascript', 'typescriptreact', 'javascriptreact']);
    Promise.resolve(vscode.languages.getLanguages()).then(registerCompletionLanguages, () => undefined);
    // 删除映射
    context.subscriptions.push(
        vscode.commands.registerCommand('fakeType.deleteMapping', async (item: TreeItem) => {
            if (!item.resourceUri) return;

            const filePath = item.resourceUri.toString();
            const fileContent = fileContents.get(filePath);
            if (!fileContent) return;

            const confirm = await vscode.window.showQuickPick(
                ['确认删除', '取消'],
                { placeHolder: `确定删除 "${fileContent.fileName}" 的映射吗？` }
            );

            if (confirm === '确认删除') {
                fileContents.delete(filePath);
                completionSessionActive = false;
                saveData(); // 保存到持久存储
                treeDataProvider.refresh();
                updateStatusBar();
            }
        })
    );

    // 重置映射进度
    context.subscriptions.push(
        vscode.commands.registerCommand('fakeType.resetMapping', async (item: TreeItem) => {
            if (!item.resourceUri) return;

            const filePath = item.resourceUri.toString();
            const fileContent = fileContents.get(filePath);
            if (!fileContent) return;

            resetFileProgress(fileContent);
            saveData(); // 保存到持久存储
            treeDataProvider.refresh();
            updateStatusBar();
        })
    );

    // 删除终端命令
    context.subscriptions.push(
        vscode.commands.registerCommand('fakeType.deleteTerminalCommand', async (item: TerminalTreeItem) => {
            if (!item.commandId) return;

            const index = terminalCommands.findIndex(cmd => cmd.id === item.commandId);
            if (index === -1) return;

            const confirm = await vscode.window.showQuickPick(
                ['确认删除', '取消'],
                { placeHolder: `确定删除该终端命令吗？` }
            );

            if (confirm === '确认删除') {
                terminalCommands.splice(index, 1);
                if (currentTerminalCommandIndex >= terminalCommands.length) {
                    currentTerminalCommandIndex = Math.max(0, terminalCommands.length - 1);
                }
                saveTerminalCommands();
                terminalTreeDataProvider.refresh();
            }
        })
    );

    // 重置终端命令进度
    context.subscriptions.push(
        vscode.commands.registerCommand('fakeType.resetTerminalCommands', () => {
            currentTerminalCommandIndex = 0;
            terminalTreeDataProvider.refresh();
        })
    );

    // 清除所有终端命令
    context.subscriptions.push(
        vscode.commands.registerCommand('fakeType.clearAllTerminalCommands', async () => {
            const confirm = await vscode.window.showQuickPick(
                ['确认清除所有', '取消'],
                { placeHolder: '确定清除所有终端命令吗？' }
            );
            if (confirm === '确认清除所有') {
                terminalCommands.length = 0;
                currentTerminalCommandIndex = 0;
                saveTerminalCommands();
                terminalTreeDataProvider.refresh();
            }
        })
    );

    // 打开演示终端
    context.subscriptions.push(
        vscode.commands.registerCommand('fakeType.openDemoTerminal', () => {
            // 关闭旧终端，创建新终端
            if (demoTerminal) {
                demoTerminal.dispose();
                demoTerminal = undefined;
            }

            // 重置索引
            currentTerminalCommandIndex = 0;

            const writeEmitter = new vscode.EventEmitter<string>();
            let commandCharIndex = 0;  // 当前输出到哪个字符
            let displayedText = ''; // 已显示的文本

            const pty: vscode.Pseudoterminal = {
                onDidWrite: writeEmitter.event,
                open: () => {
                    // 显示初始前缀
                    writeEmitter.fire(terminalPrompt);
                    terminalTreeDataProvider.refresh();
                },
                close: () => {
                    demoTerminal = undefined;
                    writeEmitter.dispose();
                },
                handleInput: (data: string) => {
                    if (terminalCommands.length === 0 || currentTerminalCommandIndex >= terminalCommands.length) {
                        // 没有预设命令，正常输入
                        if (data === '\r') {
                            writeEmitter.fire('\r\n' + terminalPrompt);
                            displayedText = '';
                        } else if (data === '\x7f') {
                            if (displayedText.length > 0) {
                                displayedText = displayedText.slice(0, -1);
                                writeEmitter.fire('\x1b[D\x1b[K');
                            }
                        } else {
                            displayedText += data;
                            writeEmitter.fire(data);
                        }
                        return;
                    }

                    const cmd = terminalCommands[currentTerminalCommandIndex];
                    const fullOutput = normalizeLineEndings(cmd.output);

                    if (data === '\x7f') { // 退格键
                        if (commandCharIndex > 0) {
                            commandCharIndex--;
                            writeEmitter.fire('\x1b[D\x1b[K');
                        }
                    } else {
                        // 任意按键都显示预设输出的下一个字符
                        if (commandCharIndex < fullOutput.length) {
                            const nextChar = fullOutput[commandCharIndex];
                            commandCharIndex++;
                            
                            if (nextChar === '\n') {
                                writeEmitter.fire('\r\n');
                            } else {
                                writeEmitter.fire(nextChar);
                            }
                        }
                        
                        // 输出完毕，切换到下一个命令
                        if (commandCharIndex >= fullOutput.length) {
                            currentTerminalCommandIndex++;
                            commandCharIndex = 0;
                            terminalTreeDataProvider.refresh();
                            writeEmitter.fire('\r\n' + terminalPrompt);
                        }
                    }
                }
            };

            demoTerminal = vscode.window.createTerminal({
                name: 'PowerShell',
                pty: pty
            });
            demoTerminal.show();
        })
    );

    // 跳转到文件
    context.subscriptions.push(
        vscode.commands.registerCommand('fakeType.jumpToFile', async (filePath: string) => {
            try {
                const uri = vscode.Uri.parse(filePath);
                const doc = await vscode.workspace.openTextDocument(uri);
                await vscode.window.showTextDocument(doc);
            } catch {
                // 静默处理错误
            }
        })
    );

    // 切换启用/禁用
    context.subscriptions.push(
        vscode.commands.registerCommand('fakeType.toggle', () => {
            enabled = !enabled;
            completionSessionActive = false;
            if (!enabled) {
                void vscode.commands.executeCommand('hideSuggestWidget').then(undefined, () => undefined);
            }
            // 恢复启用时，同步检测已输入的内容
            if (enabled) {
                syncContentIndex();
            }
            updateStatusBar();
            // 同步更新 WebView 状态
            webviewView?.webview.postMessage({
                type: 'updateStatus',
                enabled: enabled
            });
        })
    );

    // 从剪贴板加载（快捷方式）
    context.subscriptions.push(
        vscode.commands.registerCommand('fakeType.setFromClipboard', async () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) {
                return;
            }

            const clipboardText = await vscode.env.clipboard.readText();
            if (clipboardText) {
                const filePath = editor.document.uri.toString();
                const fileName = editor.document.fileName.split(/[/\\]/).pop() || '未知';
                completionSessionActive = false;
                fileContents.set(filePath, {
                    content: normalizeLineEndings(clipboardText),
                    index: 0,
                    fileName
                });
                saveData(); // 保存到持久存储
                enabled = true;
                updateStatusBar();
                treeDataProvider.refresh();
            }
        })
    );

    // 重置当前文件
    context.subscriptions.push(
        vscode.commands.registerCommand('fakeType.reset', () => {
            const editor = vscode.window.activeTextEditor;
            if (editor) {
                const filePath = editor.document.uri.toString();
                const fileContent = fileContents.get(filePath);
                if (fileContent) {
                    resetFileProgress(fileContent);
                    saveData(); // 保存到持久存储
                    updateStatusBar();
                    treeDataProvider.refresh();
                }
            }
        })
    );

    // 一键还原当前文件的全部代码
    context.subscriptions.push(
        vscode.commands.registerCommand('fakeType.restoreAll', async () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) {
                return;
            }
            const fileContent = fileContents.get(editor.document.uri.toString());
            if (!fileContent) {
                return;
            }
            await restoreFileContent(editor, fileContent);
        })
    );

    // 清除所有
    context.subscriptions.push(
        vscode.commands.registerCommand('fakeType.clearAll', async () => {
            const confirm = await vscode.window.showQuickPick(
                ['确认清除所有', '取消'],
                { placeHolder: '确定清除所有映射吗？' }
            );
            if (confirm === '确认清除所有') {
                fileContents.clear();
                saveData(); // 保存到持久存储
                updateStatusBar();
                treeDataProvider.refresh();
            }
        })
    );

    // 输入队列：记录按键来源，Tab / Enter 在假打字关闭时需要回退到编辑器原生行为
    type TypeInputSource = 'type' | 'enter' | 'tab';
    interface TypeInput {
        text: string;
        source: TypeInputSource;
    }
    const typeQueue: TypeInput[] = [];
    let processingQueue = false;

    async function runDefaultInput(input: TypeInput) {
        if (input.source === 'tab') {
            await vscode.commands.executeCommand('tab');
            return;
        }
        await vscode.commands.executeCommand('default:type', {
            text: input.source === 'enter' ? '\n' : input.text
        });
    }

    async function processTypeQueue() {
        if (processingQueue || typeQueue.length === 0) {
            return;
        }
        processingQueue = true;

        try {
            while (typeQueue.length > 0) {
                const input = typeQueue.shift()!;
                const editor = vscode.window.activeTextEditor;
                if (!editor) {
                    continue;
                }

                const filePath = editor.document.uri.toString();
                const fileContent = fileContents.get(filePath);

                // 如果禁用或当前文件没有预备内容，使用编辑器默认行为
                if (!enabled || !fileContent) {
                    await runDefaultInput(input);
                    continue;
                }

                // 每次输入前同步索引（处理 Ctrl+Z 撤销、补全等情况）
                syncContentIndex();

                if (fileContent.index >= fileContent.content.length) {
                    // 预设输出完毕后拦截后续按键，防止演示时误触打出多余字符；
                    // 暂停（fakeType.toggle）或重置（fakeType.reset / resetMapping）后恢复。
                    continue;
                }

                // 一次按键输出一个单元：行首缩进按 Tab 粒度输出，
                // 而不是把缩进的每个空格都当成一次输入。
                const unit = getNextTypeUnit(
                    fileContent.content,
                    fileContent.index,
                    resolveTabSize(editor.options.tabSize)
                );
                if (!unit) {
                    await runDefaultInput(input);
                    continue;
                }

                const previousIndex = fileContent.index;
                fileContent.index = unit.nextIndex;

                // 换行统一使用当前文档的换行符（CRLF / LF），
                // 避免预设内容是 LF 而文件是 CRLF 时出现混合行尾与“空行”。
                const eol = editor.document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
                const insertText = applyDocumentEol(unit.text, eol);

                const fakeTypeConfig = vscode.workspace.getConfiguration('fakeType', editor.document);
                const autoClosePairs = fakeTypeConfig.get<boolean>('autoClosePairs', true);
                const canPair = autoClosePairs
                    && editor.selections.length === 1
                    && editor.selection.isEmpty
                    && unit.kind === 'text'
                    && unit.text.length === 1;

                let success = true;
                let autoClosedCloser: string | undefined;
                let skippedCloser = false;
                let useNativeTyping = false;
                let autoTriggerEnabled = false;

                if (canPair) {
                    const pending = fileContent.pendingClosers ?? [];
                    const caret = editor.selection.active;
                    const caretOffset = editor.document.offsetAt(caret);
                    const nextDocChar = editor.document.getText(
                        new vscode.Range(caret, editor.document.positionAt(caretOffset + 1))
                    );
                    const isSymmetricQuote = unit.text === '"' || unit.text === "'" || unit.text === '`';
                    const canSkipCloser = pending.length > 0
                        && pending[pending.length - 1] === unit.text
                        && nextDocChar === unit.text
                        && (!isSymmetricQuote || !isEscaped(fileContent.content, previousIndex));

                    if (canSkipCloser) {
                        const afterCloser = editor.document.positionAt(caretOffset + 1);
                        editor.selection = new vscode.Selection(afterCloser, afterCloser);
                        pending.pop();
                        fileContent.pendingClosers = pending;
                        skippedCloser = true;
                    } else {
                        autoClosedCloser = getAutoClosePair(fileContent.content, previousIndex);
                    }
                }

                if (!skippedCloser) {
                    const textToInsert = autoClosedCloser ? insertText + autoClosedCloser : insertText;
                    const caretOffsetBefore = autoClosedCloser
                        ? editor.document.offsetAt(editor.selection.active)
                        : 0;
                    // 补全窗口已经打开时，后续标识符字符改走 VS Code 的原生输入
                    // 命令。它产生键盘来源的光标移动，原生建议可以继续过滤；直接
                    // editor.edit 会被 VS Code 视为程序化改文档并关闭整个补全窗口。
                    autoTriggerEnabled = vscode.workspace
                        .getConfiguration('fakeType')
                        .get<boolean>('autoTriggerCompletions', true);
                    useNativeTyping = autoTriggerEnabled
                        && !autoClosedCloser
                        && unit.kind === 'text'
                        && editor.selections.length === 1
                        && editor.selection.isEmpty
                        && /^[\p{L}\p{N}\p{M}_$]+$/u.test(unit.text);
                    if (useNativeTyping) {
                        fakeEditInProgress = true;
                        try {
                            await vscode.commands.executeCommand('default:type', { text: insertText });
                            success = true;
                        } catch {
                            success = false;
                        } finally {
                            fakeEditInProgress = false;
                        }
                    } else {
                        // 插入预备内容
                        fakeEditInProgress = true;
                        try {
                            success = await editor.edit(editBuilder => {
                                for (const selection of editor.selections) {
                                    if (selection.isEmpty) {
                                        editBuilder.insert(selection.start, textToInsert);
                                    } else {
                                        editBuilder.replace(selection, textToInsert);
                                    }
                                }
                            }, { undoStopBefore: false, undoStopAfter: false });
                        } finally {
                            fakeEditInProgress = false;
                        }
                    }
                    if (success) {
                        // edit 事件异步到达，期间可能已有下一次编辑；按版本号逐个
                        // 识别自己的修改，不能只记最后一个版本。
                        if (editor.document.version !== lastObservedDocumentVersion) {
                            fakeEditDocumentVersions.add(editor.document.version);
                        }
                    }

                    if (success && autoClosedCloser) {
                        const insidePair = editor.document.positionAt(caretOffsetBefore + insertText.length);
                        editor.selection = new vscode.Selection(insidePair, insidePair);
                        const pending = fileContent.pendingClosers ?? [];
                        pending.push(autoClosedCloser);
                        fileContent.pendingClosers = pending;
                    }
                }

                if (!success) {
                    // 如果编辑失败，回退索引
                    fileContent.index = previousIndex;
                    updateStatusBar();
                    continue;
                }

                // 自动换行（on / wordWrapColumn / bounded）只是显示层的软折行，
                // 逻辑行里不会也不应多出换行符。编辑后显式把光标滚动到可见区域，
                // 长行折成多行时视图会跟随当前折行，而不是停留在原视口。
                const activeCursor = editor.selection.active;
                editor.revealRange(
                    new vscode.Range(activeCursor, activeCursor),
                    vscode.TextEditorRevealType.Default
                );

                if (useNativeTyping && success && autoTriggerEnabled && !presetRefreshScheduled) {
                    const caret = editor.selection.active;
                    const lineText = editor.document.lineAt(caret.line).text;
                    const typedPrefix = lineText.slice(0, caret.character)
                        .match(/[\p{L}\p{N}\p{M}_$\u200C\u200D]+$/u)?.[0] ?? '';
                    const prefixStart = caret.character - typedPrefix.length;
                    const isMemberCompletion = typedPrefix.length > 0
                        && prefixStart > 0
                        && lineText[prefixStart - 1] === '.';
                    const candidate = getPresetCompletion(fileContent.content, fileContent.index, typedPrefix);
                    if (isMemberCompletion && candidate && candidate.prefix === typedPrefix) {
                        presetRefreshScheduled = true;
                        const documentUri = editor.document.uri.toString();
                        // 等待首字符的原生 onDidType 完成首次弹出后，立即静默重开
                        // 一次。必须在本字符的输入命令返回前完成，避免紧接着的
                        // Tab/Enter 抢在预选刷新之前接受了原生候选项。之后的所有
                        // 字符仍由原生输入路径增量过滤整个列表。
                        try {
                            const current = vscode.window.activeTextEditor;
                            const stillEnabled = vscode.workspace
                                .getConfiguration('fakeType', editor.document)
                                .get<boolean>('autoTriggerCompletions', true);
                            if (enabled && stillEnabled && presetRefreshScheduled
                                && current && current.document === editor.document
                                && editor.document.uri.toString() === documentUri) {
                                await vscode.commands.executeCommand('hideSuggestWidget');
                                if (enabled && presetRefreshScheduled && !current.document.isClosed) {
                                    await vscode.commands.executeCommand('editor.action.triggerSuggest', { auto: true });
                                    if (presetRefreshScheduled) {
                                        completionSessionActive = true;
                                    }
                                }
                            }
                        } catch {
                            presetRefreshScheduled = false;
                        }
                    }
                }

                if (!(useNativeTyping && success)) {
                    presetRefreshScheduled = false;
                    const editorConfig = vscode.workspace.getConfiguration('editor', editor.document);
                    requestCompletionUpdates(getCompletionAction(unit, {
                        autoTrigger: fakeTypeConfig.get<boolean>('autoTriggerCompletions', true),
                        quickSuggestions: editorConfig.get('quickSuggestions'),
                        parameterHints: editorConfig.get('parameterHints.enabled'),
                        inlineSuggestions: editorConfig.get('inlineSuggest.enabled')
                    }));
                }

                const finished = fileContent.index >= fileContent.content.length;

                // 每 50 个字符保存一次进度（缩进成组输出时可能跨过阈值），完成时立即保存
                if (finished || Math.floor(fileContent.index / 50) !== Math.floor(previousIndex / 50)) {
                    saveData();
                }

                updateStatusBar();

                // 每 20 个字符刷新一次树视图，完成时立即刷新
                if (finished || Math.floor(fileContent.index / 20) !== Math.floor(previousIndex / 20)) {
                    treeDataProvider.refresh();
                }
            }
        } finally {
            processingQueue = false;
        }
    }

    // 覆盖 type 命令
    context.subscriptions.push(
        vscode.commands.registerCommand('type', async (args: { text: string }) => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) {
                return;
            }

            const fileContent = fileContents.get(editor.document.uri.toString());
            if ((!enabled || !fileContent) && !processingQueue && typeQueue.length === 0) {
                await vscode.commands.executeCommand('default:type', args);
                return;
            }

            // 所有输入都进入队列，在队列内部串行同步索引并输出，
            // 避免快速连续按键时读取到尚未完成的文档状态。
            typeQueue.push({ text: args.text, source: 'type' });
            void processTypeQueue();
        })
    );

    // Tab / Enter 的键位由 package.json 中的 keybindings 在假打字启用时接管，
    // 这样它们才会真正推进预设内容，而不是由编辑器自动补空格/缩进。
    context.subscriptions.push(
        vscode.commands.registerCommand('fakeType.typeTab', () => {
            if (!vscode.window.activeTextEditor) {
                return;
            }
            typeQueue.push({ text: '\t', source: 'tab' });
            void processTypeQueue();
        })
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('fakeType.typeEnter', () => {
            if (!vscode.window.activeTextEditor) {
                return;
            }
            typeQueue.push({ text: '\n', source: 'enter' });
            void processTypeQueue();
        })
    );

}

// 同步当前文档内容与预设内容的索引
// 用于：暂停后手动输入/补全，恢复后自动跳过已输入的部分
// 也用于：Ctrl+Z 撤销后，同步回退索引
//
// 关键点：只比较“光标之前的文本”。从文件开头比较时，只要文件里原本就有
// 其他代码，或者原生补全插入了与预设不同的文字，索引就会退回到第一个
// 不同字符的位置，之后每次按键都重复输出同一个预设字符（预设该位置是
// 换行时就是连续空行，即“空回”）。以光标为锚点后，只有真正假打出来的
// 那段文本参与比较。
function syncContentIndex() {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;

    const filePath = editor.document.uri.toString();
    const fileContent = fileContents.get(filePath);
    if (!fileContent) return;

    const cursor = editor.selection.active;
    const textBeforeCaret = normalizeLineEndings(editor.document.getText(
        new vscode.Range(new vscode.Position(0, 0), cursor)
    ));

    const content = fileContent.content;
    const progress = Math.min(fileContent.index, content.length);

    // 锚点是假打字片段的起点，而不是“光标前 index 个字符”的估算值。
    // 未知时按初始进度在光标前定位；片段被整体删短后锚点可能超出光标，
    // 此时从文档开头重新观察，避免把剩余内容误当成无关文本。
    let anchor = fileContent.anchor;
    if (anchor === undefined || anchor < 0 || anchor > textBeforeCaret.length) {
        anchor = Math.max(0, textBeforeCaret.length - progress);
        fileContent.observedRegion = undefined;
        fileContent.observedMatched = undefined;
        fileContent.observedConsumed = undefined;
    }
    fileContent.anchor = anchor;
    const typedRegion = textBeforeCaret.slice(anchor);
    const previousRegion = fileContent.observedRegion ?? content.slice(0, progress);
    const previousMatched = fileContent.observedMatched
        ?? new Array<boolean>(previousRegion.length).fill(true);
    const reconciled = reconcileTypedRegion(
        previousRegion,
        previousMatched,
        typedRegion,
        content,
        fileContent.observedConsumed ?? progress
    );
    const nextIndex = reconciled.index;

    fileContent.observedRegion = typedRegion;
    fileContent.observedMatched = reconciled.matched;
    fileContent.observedConsumed = nextIndex;
    if (nextIndex !== fileContent.index) {
        fileContent.index = nextIndex;
        saveData();
        treeDataProvider.refresh();
        updateStatusBar();
    }
}

function updateStatusBar() {
    const editor = vscode.window.activeTextEditor;

    if (!editor) {
        statusBarItem.text = "$(keyboard) Fake Type Next";
        statusBarItem.tooltip = "Fake Type Next - 请打开文件";
        updateFakeTypeContext();
        return;
    }

    const filePath = editor.document.uri.toString();
    const fileContent = fileContents.get(filePath);

    if (!fileContent) {
        statusBarItem.text = "$(keyboard) 未映射";
        statusBarItem.tooltip = "当前文件没有预备内容，点击切换";
    } else if (!enabled) {
        statusBarItem.text = "$(keyboard) 已暂停";
        statusBarItem.tooltip = "点击启用";
    } else {
        const remaining = fileContent.content.length - fileContent.index;
        if (remaining <= 0) {
            statusBarItem.text = '$(keyboard) 已完成';
            statusBarItem.tooltip = '预设已输出完成（已锁定输入），暂停或重置后可继续';
        } else {
            statusBarItem.text = `$(keyboard) ${remaining} 字符`;
            statusBarItem.tooltip = `剩余 ${remaining}/${fileContent.content.length} 字符`;
        }
    }

    updateFakeTypeContext();
}

// 通过 context key 让 package.json 中的键位只在合适的时候接管：
// - fakeType.active：当前文件正在假打字，用于让 Tab / Enter 输出预设内容；
// - fakeType.mapped：当前文件有预设映射，用于启用“重置当前脚本”快捷键。
function updateFakeTypeContext() {
    const editor = vscode.window.activeTextEditor;
    const fileContent = editor
        ? fileContents.get(editor.document.uri.toString())
        : undefined;
    const mapped = Boolean(editor && fileContent);
    const active = Boolean(
        editor &&
        fileContent &&
        enabled
    );
    if (active !== lastActiveContext) {
        lastActiveContext = active;
        void vscode.commands.executeCommand('setContext', 'fakeType.active', active);
    }
    if (mapped !== lastMappedContext) {
        lastMappedContext = mapped;
        void vscode.commands.executeCommand('setContext', 'fakeType.mapped', mapped);
    }
}

export function deactivate() {
    // 退出时保存数据
    saveData();
    if (statusBarItem) {
        statusBarItem.dispose();
    }
}
