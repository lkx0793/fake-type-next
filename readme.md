# Fake Type Next

**Fake Type Next（`fake-type-next`）是一个面向 VS Code / Cursor 的预设输入演示扩展。** 它把准备好的代码映射到编辑区，把终端命令与输出映射到伪终端，再根据真实按键逐步呈现预设内容。假打字过程中可使用 VS Code 原生代码补全、参数提示和内联建议，用于功能演示、录屏、教学素材制作和预设工作流展示。

> **原作者与上游仓库：[tianxiaoyu666/fake-type](https://github.com/tianxiaoyu666/fake-type)**（作者：[tianxiaoyu666](https://github.com/tianxiaoyu666)）。本项目基于上游 `fake-type` 修改和扩展，是独立维护的衍生项目，不是上游官方版本；上游版权与 MIT 许可证完整保留，详见 [NOTICE.md](./NOTICE.md) 与 [LICENSE.txt](./LICENSE.txt)。

![Fake Type Next v0.3.0 真实 VS Code 演示：预设 consoleReport 优先预选、接受后自动续打，并保持原生补全协同](media/demo.gif)

<sub>真实 VS Code 扩展宿主录屏（1280×720，约 16.6 秒）：输入 `conso` 后预设候选 `consoleReport` 优先预选且不显示来源标注；接受预选后自动续打，原生补全弹窗照常出现，最终 179 个字符完整呈现、侧栏进度归零。</sub>

## 功能特性

### 1. 预设代码映射与逐步输入

- 将粘贴的代码与当前编辑器文件建立独立映射，支持多个文件各自保存预设与进度。
- 启用后在目标文件中按键，扩展按预设内容逐字符推进，而不是插入按下的实际字符。
- 行首缩进按 Tab 粒度输出：`Tab` 字符逐个输出，连续空格按当前 Tab 宽度成组输出。
- 无补全列表、内联建议或代码片段会话时，`Tab` 与 `Enter` 由扩展控制，直接推进预设中的缩进和换行，保持文档内容与预设一致。
- 支持 CRLF、LF、制表符与空格缩进，自动换行模式仅影响显示，不改变输出文本。
- 输出完成后进入防误触锁定，普通字符、`Tab`、`Enter` 不再改动文档；暂停或重置后可继续操作。
- 支持一键还原当前文件的全部代码：将假打字片段一次性替换为完整预设，保留文件中原有的其他内容，并进入完成锁定。

### 2. 与 VS Code 原生代码提示协同

- 假打字插入标识符、成员访问符 `.`、`@`、`#` 后，自动请求 VS Code 原生建议列表。
- 输入 `(`、`,`、`<` 时自动请求参数提示（签名帮助）。
- 每个输入单元后可请求内联补全（幽灵文本），是否显示取决于当前语言的原生提供者与编辑器设置。
- 补全列表、内联建议或代码片段会话可见时，`Tab` / `Enter` 交还给 VS Code，使用原生导航、接受与换行逻辑。
- 接受原生补全、内联建议，或在暂停时手动编辑后，恢复会自动校准并跳过已匹配的预设前缀，避免重复输出。
- 原生补全插入更长文本、替换标识符或撤销/退格后，按实际文档增量同步进度；删除操作继续由 VS Code 原生处理。

可通过 `fakeType.autoTriggerCompletions` 关闭自动请求；关闭后仍可按 `Ctrl+Space` 手动打开补全。

### 3. 预设候选优先

- 正在输入的标识符或成员名与预设中接下来的内容匹配时，扩展将该预设候选排在语言服务候选之前并预选。
- 例如预设下一项为 `documentZebraCustom`，输入 `documen` 即可优先看到它；输入 `console.ze` 时优先显示预设成员 `zebraLog`。
- 候选只替换当前已输入的前缀，不删除已有代码；接受后继续按键，会从预设尚未呈现的位置接着输出。
- 支持 TypeScript、JavaScript 及中文等 Unicode 标识符。
- 来源标注 **默认隐藏**。需要区分扩展候选与语言服务时，可开启 `fakeType.showPresetCompletionLabel`，列表会显示 `Fake Type Next · 预设代码` 及对应悬浮说明。

### 4. 终端命令与输出映射

- 在侧边栏保存终端前缀、命令和输出，可维护多组终端预设。
- 打开内置伪装终端后，按键逐字符回放准备好的命令与输出。
- 默认前缀为 `PS C:\> `，可自定义为 Bash、PowerShell 或其他终端外观。
- 持久化保存时统一换行符，重新打开面板会同步已保存的前缀。

### 5. 状态控制与持久化

- 映射、预设内容与当前进度自动保存，关闭后重新打开可恢复。
- 一键启用或暂停；暂停时恢复普通键盘输入与编辑行为。
- 侧边栏显示启用状态、快捷键与进度控制；状态栏显示未映射、已暂停、剩余字符数或已完成等状态。
- 状态切换保持静默，不弹出通知或确认框，状态通过侧边栏和状态栏查看。
- 支持重置当前脚本进度、一键还原全部预设代码、删除单个映射、清除全部映射，以及重置或删除终端命令。

## 环境要求

- VS Code `1.80.0` 或更高版本；当前集成测试基线为 VS Code `1.151.0`。
- 从源码构建需要 Node.js 与 npm；项目使用 TypeScript 5。
- 扩展同时面向 VS Code 兼容编辑器（如 Cursor）设计，实际补全行为取决于所用编辑器和对应语言服务。

## 安装

### 从 VSIX 安装

1. 在仓库的 **Releases** 中下载最新正式版 `fake-type-next-0.3.0.vsix`，或使用本地已生成的同名文件。
2. 在 VS Code 中按 `Ctrl+Shift+X` 打开扩展视图。
3. 点击扩展视图右上角 `...`，选择 **从 VSIX 安装…**。
4. 选择 VSIX 文件并按提示重载窗口。

也可以使用命令行安装：

```bash
code --install-extension fake-type-next-0.3.0.vsix --force
```

### 从源码构建

```bash
git clone https://github.com/lkx0793/fake-type-next.git
cd fake-type-next
npm install
npm run compile
npx --yes @vscode/vsce package --allow-star-activation --out ..\fake-type-next-0.3.0.vsix
```

仓库不提交 `node_modules/`、`out/`、测试运行目录和 `.vsix`，克隆后需要安装依赖并编译。

## 使用方法

### 代码映射

1. 点击活动栏中的 **Fake Type Next** 图标打开侧边栏。
2. 在 **代码映射** 区域点击 **选择** 指定目标文件，也可以点击 **当前** 使用当前活动编辑器对应的文件。
3. 粘贴要呈现的代码文本并点击 **保存**。
4. 在编辑器中打开映射的目标文件，确认侧边栏处于已启用状态。
5. 正常按键，扩展按照预设内容逐步输出；需要原生补全时直接使用补全列表、`Tab`、`Enter`，或手动按 `Ctrl+Space`。
6. 如需重新展示同一脚本，按 `Ctrl+Alt+R`（macOS 为 `Cmd+Alt+R`），或在列表中执行 **重置进度**。重置只回退脚本进度，不删除文档已有文本。
7. 如需在演示中途立刻得到完整代码，按 `Ctrl+Alt+Shift+R`（macOS 为 `Cmd+Alt+Shift+R`），或执行命令 **Fake Type Next: 还原当前文件的全部代码**。该操作只把假打字片段替换为完整预设，保留文件中原有的其他内容；还原后进度标记为已完成，启用状态下随后按键会保持锁定。这次编辑可用 `Ctrl+Z` 撤销，快捷键可在 **键盘快捷方式** 中搜索 `fakeType.restoreAll` 自定义。

### 终端映射

1. 在侧边栏的 **终端命令** 区域填写终端前缀，例如 `PS C:\> `。
2. 粘贴完整命令及其输出文本，点击 **添加**。
3. 点击 **打开演示终端**，在新打开的伪终端中按键，内容按预设逐字符显示。
4. 可在列表中对单条命令重置进度或删除，也可清除或重置全部命令。

### 暂停与恢复

- 默认按 `Ctrl+F2` 切换启用/暂停，不显示通知。
- 暂停后可正常输入代码或接受原生补全。
- 再次切换回启用后，继续按键会从与当前文档匹配的位置接着输出，不会重复已完成的片段。

### 状态说明

| 位置 | 状态 | 含义 |
|------|------|------|
| 侧边栏 | 绿点 / 已启用 | 预设输入生效中 |
| 侧边栏 | 红点 / 已暂停 | 普通编辑模式 |
| 状态栏 | 未映射 | 当前文件尚未建立预设映射 |
| 状态栏 | 已暂停 | 扩展处于暂停状态 |
| 状态栏 | `N 字符` | 当前脚本剩余待输出单元/字符进度 |
| 状态栏 | 已完成 | 当前预设已输出完毕并进入防误触锁定 |

## 配置项

| 设置 | 默认值 | 说明 |
|------|--------|------|
| `fakeType.toggleShortcut` | `ctrl+f2` | 侧边栏提示的启用/暂停快捷键文本。修改后还需在 VS Code 的键盘快捷方式中同步修改 `fakeType.toggle` 的按键绑定。 |
| `fakeType.autoTriggerCompletions` | `true` | 假打字时是否自动请求 VS Code 的建议、参数提示和内联补全。关闭后仍可手动触发建议列表。 |
| `fakeType.showPresetCompletionLabel` | `false` | 是否显示 `Fake Type Next · 预设代码` 来源标注及预设脚本悬浮说明。关闭时仍保留预设候选的优先排序与预选。 |

自动弹出补全的范围还遵循编辑器原生设置：

| 编辑器设置 | 作用 |
|------------|------|
| `editor.quickSuggestions` | 标识符或成员访问后是否自动显示建议列表 |
| `editor.parameterHints.enabled` | 是否自动请求参数提示 |
| `editor.inlineSuggest.enabled` | 是否自动请求并显示内联建议 |
| `editor.tabSize` | 行首连续空格按该宽度分组输出 |

## 快捷键

| 快捷键 | 命令 ID | 功能 | 生效条件 |
|--------|---------|------|----------|
| `Ctrl+F2`（macOS `Cmd+F2`） | `fakeType.toggle` | 启用/暂停，切换静默进行 | 编辑器获得焦点 |
| `Ctrl+Alt+R`（macOS `Cmd+Alt+R`） | `fakeType.reset` | 重置当前文件脚本进度，不删除已有文字 | 编辑器获得焦点且当前文件已有映射 |
| `Ctrl+Alt+Shift+R`（macOS `Cmd+Alt+Shift+R`） | `fakeType.restoreAll` | 一键还原当前文件的全部预设代码，保留预设之外的内容 | 编辑器获得焦点且当前文件已有映射 |
| `Tab` | `fakeType.typeTab` | 输出预设缩进/下一单元；原生补全、内联建议、代码片段可见时让位给 VS Code | 扩展已启用且可编辑 |
| `Enter` | `fakeType.typeEnter` | 输出预设换行与下一行缩进；原生建议列表或代码片段会话可见时让位给 VS Code | 扩展已启用且可编辑 |

如默认快捷键冲突，可在 **键盘快捷方式**（`Ctrl+K` 然后 `Ctrl+S`）中搜索 `fakeType.toggle`、`fakeType.reset` 或 `fakeType.restoreAll` 重新绑定。侧边栏的快捷键提示也提供 **修改** 链接，会直接打开对应命令的按键绑定搜索。

## 命令面板

按 `Ctrl+Shift+P`，输入 `Fake Type Next` 可找到以下公开命令：

| 命令 | 说明 |
|------|------|
| `Fake Type Next: 切换启用/禁用` | 静默暂停或恢复扩展 |
| `Fake Type Next: 从剪贴板加载（当前文件）` | 将剪贴板文本载入当前文件的预设映射 |
| `Fake Type Next: 重置到开头` | 重置当前文件脚本进度 |
| `Fake Type Next: 还原当前文件的全部代码` | 将当前文件的假打字片段替换为完整预设并标记完成 |
| `Fake Type Next: 清除所有映射` | 删除全部文件映射及进度 |
| `Fake Type Next: 打开演示终端` | 打开内置伪终端回放终端预设 |

侧边栏列表项还提供 **删除映射**、**重置进度**、**删除命令**、**重置进度（终端）**、**清除所有命令（终端）** 等操作。

## 项目结构

```text
fake-type-next/
├─ src/
│  ├─ extension.ts      # 扩展激活、命令、输入接管、WebView、补全提供器与伪终端
│  ├─ typing.ts         # 预设单元切分、缩进分组、换行处理
│  ├─ sync.ts           # 假打字进度与文档增量同步
│  └─ completion.ts     # 预设候选匹配与类型定义
├─ test/
│  ├─ *.test.js         # 单元测试与包清单测试
│  └─ integration/      # 真实 VS Code 扩展宿主集成测试
├─ media/               # 演示动图与扩展图标
├─ out/                 # TypeScript 编译输出（构建生成，不提交）
├─ CHANGELOG.md         # 完整版本历史与上游溯源
├─ NOTICE.md            # 开源归属与兼容性说明
└─ LICENSE.txt          # MIT 许可证及版权声明
```

## 技术栈

- TypeScript
- VS Code Extension API
- Pseudoterminal API
- WebView API
- Node.js 原生测试运行器（`node:test`）

## 开发与测试

```bash
# 安装依赖
npm install

# 编译 TypeScript
npm run compile

# 监听编译
npm run watch

# 运行单元测试与包元数据测试
npm test

# 在隔离配置的真实 VS Code 扩展宿主中运行集成测试
npm run test:integration

# 打包 VSIX
npx --yes @vscode/vsce package --allow-star-activation
```

如果集成测试无法自动找到 VS Code，可显式指定可执行文件：

```powershell
$env:VSCODE_EXECUTABLE = "C:\Path\To\Microsoft VS Code\Code.exe"
npm run test:integration
```

当前测试基线：**54 项单元/包测试**与 **15 项真实扩展宿主集成测试**全部通过。集成测试覆盖原生建议列表与内联补全、参数提示、预设候选优先、隐藏/显示来源标注、完成锁定、撤销、重置进度、一键还原全部代码以及四种自动换行模式。

## 常见问题

**扩展会让原生补全完全失效吗？**

不会。补全列表、内联建议或代码片段会话出现时，`Tab` 与 `Enter` 会交还给 VS Code。也可以在设置中关闭 `fakeType.autoTriggerCompletions`，仅保留手动补全。

**为什么补全列表里看不到“Fake Type Next · 预设代码”？**

这是默认行为。开启 `fakeType.showPresetCompletionLabel` 后可显示来源标注，预设候选的排序与预选不受影响。

**暂停期间手动输入或接受补全后，恢复会重复输出吗？**

不会。扩展会比较当前文档与预设前缀，跳过已经匹配的内容后继续输出。

**为什么切换状态没有通知？**

静默是扩展的设计行为，避免演示过程被弹窗打断。请查看侧边栏状态点或状态栏状态文本。

## 许可证与上游归属

本项目采用 **MIT License**，全文见 [LICENSE.txt](./LICENSE.txt)。

Fake Type Next 是独立维护的开源衍生项目，基于原作者 **tianxiaoyu666** 的项目 [fake-type](https://github.com/tianxiaoyu666/fake-type) 修改而来。上游原始版权声明完整保留；`v0.1.0`–`v0.1.1` 为上游原始版本，`v0.2.0` 起的修改由本项目维护，`v0.3.0` 起以 **fake-type-next / Fake Type Next** 名称发布。详见 [NOTICE.md](./NOTICE.md) 与 [CHANGELOG.md](./CHANGELOG.md)。
