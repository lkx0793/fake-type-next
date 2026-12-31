# Fake Type Next

**Make your prepared code appear in VS Code one character at a time, as if you were typing it live.**

English | [简体中文](README.md)

Fake Type Next is an extension for VS Code. Paste the code you want to show into the sidebar, open the matching file, and tap keys as usual. Instead of the letters you happened to press, the next part of your prepared script appears on screen. Tap faster and it reveals text faster; stop tapping and it waits for you.

It is handy for recording demos, making tutorials and videos, or walking through code in class. **It does not write code for you, and the demo terminal does not really run commands.** It simply plays back what you prepared, at your pace.

![Fake Type Next in real VS Code: typing conso highlights the prepared consoleReport suggestion while VS Code's own code hints keep working](media/demo.gif)

> This is a real VS Code screen recording. After typing `conso`, the prepared `consoleReport` is already first in the suggestion list. Press `Tab` to accept it and keep tapping: the rest of the script continues to appear, and VS Code's own suggestion popups keep working as usual.

## What it can do for you

- **Record coding demos** without pasting chunks of code or memorizing a script. The code appears as if you are typing it live.
- **Make tutorials and videos** at your own pace. Pause whenever you want viewers to look at something, then carry on when you are ready.
- **Show off VS Code's native code hints** while "typing": suggestion lists, function argument hints, and gray inline suggestions still work.
- **Auto-close brackets and quotes.** When your script reaches an opening bracket or quote, the matching closing character appears with it and the caret stays in the middle. When playback reaches that closing character in your script, it skips the one already there, so nothing is typed twice.
- **Put on a terminal demo.** Write the command and its output in advance, then reveal them character by character in a demo terminal.
- **Keep a script for each file.** Every file can have its own prepared text and its own progress, and everything is still there after you close and reopen VS Code.
- **Restore the full script in one step.** If you want the prepared code to appear all at once, press the restore shortcut. It completes only the part fake typing produced and leaves the rest of the file alone.

## Install

You need **VS Code 1.80 or newer**.

1. Open [Releases](https://github.com/lkx0793/fake-type-next/releases/latest) and download `fake-type-next-0.4.2.vsix`.
2. In VS Code, press `Ctrl+Shift+X` to open the Extensions view.
3. Click the `...` button at the top right of the Extensions view and choose **Install from VSIX...**.
4. Pick the downloaded file, then reload the window when prompted.

Or install it from a terminal:

```bash
code --install-extension fake-type-next-0.4.2.vsix --force
```

## Three steps to your first demo

### 1. Prepare the text you want to appear

1. Click the **Fake Type Next** icon in the left-hand Activity Bar to open its sidebar.
2. In the code mapping section, click **选择** (Choose) to pick the file you want to type into. If that file is already open, you can click **当前** (Current) instead.
3. Paste the code you want to show into the text box and click **保存** (Save).

To revise a saved script, click **编辑已保存稿件** (Edit saved script) and pick its file by path. **当前** (Current) and **选择** (Choose) also load the saved script for a mapped file. Saving changes resets only that script's progress and leaves the target file untouched. Saving without changes keeps your progress. If you have unsaved edits, you can cancel the switch and keep editing.

### 2. Open the file and start tapping

Open the file you picked and put the cursor where the code should begin to appear. Check that the sidebar shows a green dot and **已启用** (Enabled), then tap keys just as you normally would.

- When no suggestion popup is open, **it does not matter which letter key you press**. The next character from your script is what appears.
- `Tab` and `Enter` follow the indentation, line breaks, and blank lines in your script.
- You can keep a separate script for each file; they do not interfere with one another.

### 3. Pause, resume, or start over

- Press `Ctrl+F2` (`Cmd+F2` on macOS) to pause or resume.
- Press `Ctrl+Alt+R` (`Cmd+Alt+R` on macOS) to move the current script's progress back to the start. **This does not delete any text already in the document.**
- Press `Ctrl+Alt+Shift+R` (`Cmd+Alt+Shift+R` on macOS) to restore all prepared code for the current file in one step. It replaces only the fake-typed fragment with the full script, leaves other content in the file alone, and marks the script finished. You can undo the edit with `Ctrl+Z`; open Keyboard Shortcuts and search for `fakeType.restoreAll` to customize the key.
- After the final character appears, the extension locks ordinary typing so a stray keypress does not add anything. Pause or reset to go back to normal editing.

## Brackets and quotes close themselves as you go

When your script reaches `(`, `[`, `{`, `"`, `'`, or `` ` `` and the script has a matching closing character ahead, the extension inserts both halves, just like VS Code's auto-closing pairs. The caret stays between them, so the following prepared text appears inside the brackets.

When playback later reaches the matching closing bracket or quote, it simply steps over the one that is already there. You will not get a doubled ending such as `demo())`. Restoring the full script also handles the auto-inserted closing characters, so you do not have to delete them by hand.

The following are left as ordinary one-character-at-a-time input:

- Apostrophes inside words, such as the `'` in `don't`.
- Escaped quotes, such as `\"`.
- Opening brackets or quotes that are not closed anywhere in the script.
- Multiple cursors, or a selection being replaced.

If you prefer plain character-by-character output, turn off `fakeType.autoClosePairs` in Settings.

## VS Code's code hints keep working while you type

Fake Type Next was specifically built to get along with VS Code's own suggestions. It does not push the suggestion popup out of the way; the two take turns.

### Your next prepared word is suggested first

When the name you are typing matches something that is coming up in your script, that prepared word is placed at the top of the suggestion list and highlighted.

For example, if the next part of your script is `consoleReport` and you have typed `conso`, `consoleReport` will be the first suggestion. Press `Tab` or `Enter` to accept it, then keep tapping and the rest of the script continues from there.

This priority works for top-level identifiers and for members after a dot. For instance, if your script contains `console.logZebra("demo")` and you type `console.lo`, the prepared `logZebra` stays first and highlighted while VS Code's own `log` and `timeLog` remain in the same list. Use the arrow keys to choose another item and `Tab` or `Enter` to accept it. If you accept a native suggestion, the extension recalibrates progress from the actual document; if you accept the prepared item, it inserts the full name and continues the script.

By default, the list **does not show** a label saying "this came from the preset." It looks like an ordinary suggestion. If you want to tell them apart, turn on the source label in the settings described below.

### Once a suggestion popup is open, VS Code is in charge

- At the right moments, the extension asks VS Code to show its own hints: the suggestion list, hints for function arguments, and gray inline suggestions when your editor supports them.
- Ordinary identifier characters are typed through VS Code's native input path while fake typing. Once the suggestion list is open, it keeps filtering the complete list as more characters arrive instead of closing or getting stuck on stale results. If the language service briefly selects its own candidate on the first character after a dot, the extension reselects the prepared item before that keystroke finishes; you do not need to press `Ctrl+Space` again.
- While the suggestion list or a snippet popup is on screen, `Tab` and `Enter` belong to VS Code. You can browse candidates, accept one with `Tab`, or start a new line with `Enter` as usual.
- When a gray inline suggestion (ghost text) is showing, `Tab` accepts VS Code's suggestion first instead of moving your script forward.
- Automatic hints are on by default. If your language does not pop them up on its own, or if you turned them off, you can always press `Ctrl+Space` to ask for suggestions manually.

### Accepting a hint or editing by hand will not make it type things twice

- If a VS Code suggestion inserts more text than you expected, or replaces the half-typed word, no problem. When you keep tapping, the extension looks at what is already in the document and continues from the right place without repeating it.
- While paused, you can type, edit, delete, and accept suggestions like you normally do. When you switch back on, it lines up with the current document and does not retype parts that are already there.
- Backspace and Delete still work exactly the way VS Code normally handles them. The extension does not take them over.

## The demo terminal

You can prepare terminal commands and their output too.

1. Scroll down to the terminal commands section of the sidebar.
2. Enter a terminal prompt, for example `PS C:\> `. Paste a complete command together with its output, then click **添加** (Add).
3. Click **打开演示终端** (Open demo terminal).
4. Tap keys in the demo terminal that opens. The prepared command and output appear one character at a time.

You can change the prompt to look like Bash, PowerShell, or something else, and save more than one command. Each one can be reset or deleted separately.

> The demo terminal only plays back text you prepared. **It does not really run the command**, so nothing is executed on your computer.

## What the sidebar and status bar are telling you

| What you see | What it means |
|---|---|
| Green dot · 已启用 (Enabled) | Fake typing is working. Keypresses now reveal your script. |
| Red dot · 已暂停 (Paused) | Fake typing is off. The keyboard behaves like a normal editor. |
| Status bar: 未映射 (No mapping) | The current file does not have a prepared script yet. |
| Status bar: 已暂停 (Paused) | The extension is paused. |
| Status bar: N 字符 (N characters) | How much of the current script is still waiting to appear. |
| Status bar: 已完成 (Finished) | The whole script has appeared and typing is locked to prevent accidents. |

Enabling, pausing, resetting, and restoring all code are all silent: no notifications or confirmation boxes interrupt a recording. Just check the dot in the sidebar or the status bar at the bottom.

## Optional settings: you do not need to change any of these

Search for `Fake Type Next` or `fakeType` in VS Code's Settings:

| Setting | Default | In plain words |
|---|---|---|
| `fakeType.autoClosePairs` | On | Auto-insert matching brackets and quotes while fake typing, leaving the caret in the middle. When off, every character comes from the script one at a time. |
| `fakeType.autoTriggerCompletions` | On | Whether to automatically ask VS Code for code hints while fake typing. If you turn it off, you can still press `Ctrl+Space` to open suggestions manually. |
| `fakeType.showPresetCompletionLabel` | Off | Whether to show the small `Fake Type Next · 预设代码` label next to a suggestion. Even when it is off, prepared candidates are still ranked first and highlighted. |
| `fakeType.toggleShortcut` | `ctrl+f2` | This only changes the shortcut hint shown in the sidebar. To really change the keys, open Keyboard Shortcuts and rebind `fakeType.toggle`. Resetting the script uses `fakeType.reset`, and restoring all code uses `fakeType.restoreAll`. |

VS Code's own settings also decide when hints appear. If suggestions do not pop up when you type that language by hand, they may not pop up automatically during fake typing either. Just press `Ctrl+Space` when you want them.

## Frequently asked questions

**Does it write code by itself?**

No. It does not understand or generate code. It only shows the text you prepared, at the speed you tap keys.

**Why does a different letter appear from the one I pressed?**

If the file has a prepared script and the sidebar shows a green dot (enabled), keypresses move the script forward. The next character from your script is supposed to appear. Press `Ctrl+F2` to pause if you want to type normally.

**Why is a closing bracket or quote already there before the script reaches it?**

That is auto-closing. When your script reaches an opening bracket or quote, the extension inserts both halves and puts the caret in the middle, just as VS Code would. The following prepared text fills the gap, and when the script reaches its own closing character, playback skips the auto-inserted one so it is not duplicated. Turn off `fakeType.autoClosePairs` if you do not want this.

**Why did Tab or Enter not follow my script's indentation or line break?**

Most likely the suggestion list or a snippet popup is open, so VS Code is handling those keys itself. Pick a suggestion or press `Esc` to close the popup, then carry on and the script will resume. If it is just a gray inline suggestion, `Tab` will accept that suggestion first.

**Will accepting a suggestion make it type the same code twice?**

No. It compares the prepared text with what is already in the document and skips the part that matches. The same goes for manual edits made while paused: it catches up when you resume.

**Why can't I type partway through or after the script ends?**

After the last character, typing is locked to prevent accidental input. Press `Ctrl+F2` to pause or reset the current script to return to normal editing. You can also pause partway through if you want to make changes by hand.

**Why is there no little "prepared code" marker in the suggestion list?**

It is hidden by default. Prepared candidates are still ranked first and highlighted. Turn on `fakeType.showPresetCompletionLabel` if you want to see the marker.

**Why did nothing pop up when I switched it on or off?**

That is on purpose, so notifications do not interrupt a demo. Look at the small dot in the sidebar or the status bar instead.

**How do I show the whole prepared script partway through?**

Press `Ctrl+Alt+Shift+R` (`Cmd+Alt+Shift+R` on macOS). It replaces only the fake-typed fragment with the complete preset, leaves the rest of the file alone, and marks the script finished. You can undo the edit with `Ctrl+Z`, or search for `fakeType.restoreAll` in Keyboard Shortcuts to choose a different key.

**Does it work in Cursor and other VS Code-like editors?**

It is built as a VS Code extension and is tested and supported on VS Code 1.80 and newer. Other editors that can run VS Code extensions may work, but how their code hints look and when they appear depends on that editor's own implementation.

<details>
<summary><b>For developers: changing the code, building, and packaging</b></summary>

### Project layout

```text
fake-type-next/
├─ src/
│  ├─ extension.ts      # extension entry, key handling, sidebar, hints, and demo terminal
│  ├─ typing.ts         # turning the prepared text into characters, indentation, and newlines
│  ├─ sync.ts           # comparing with the document to decide where to continue
│  └─ completion.ts     # matching prepared candidates and ranking them first
├─ test/                # unit tests and tests inside a real VS Code host
├─ media/               # demo GIF and extension icon
├─ CHANGELOG.md         # what changed in each version and where the upstream work ends
├─ NOTICE.md            # original project attribution and compatibility notes
└─ LICENSE.txt          # MIT license
```

### Build, package, and test

You need Node.js, npm, and VS Code.

```bash
git clone https://github.com/lkx0793/fake-type-next.git
cd fake-type-next
npm install

npm run compile          # compile TypeScript
npm run watch            # recompile as you edit
npm test                 # unit tests and package metadata checks
npm run test:integration # integration tests in an isolated real VS Code instance

npx --yes @vscode/vsce package --allow-star-activation --out ..\fake-type-next-0.4.2.vsix
```

If the integration tests cannot find VS Code, point them at it explicitly:

```powershell
$env:VSCODE_EXECUTABLE = "C:\Path\To\Microsoft VS Code\Code.exe"
npm run test:integration
```

The current baseline is 71 unit/package tests and 16 real extension-host integration tests. They cover saved script editing and draft protection, smart auto-closing pairs, native suggestions and slow providers, member access, prepared candidates being preselected and accepted, the source label, the finished-state typing lock, undo, reset, restoring all code, and the automatic line-wrapping modes.

### Command Palette entries and small buttons

Press `Ctrl+Shift+P` and search for `Fake Type Next`. The entries let you toggle it on or off, load text from the clipboard into the current file, reset the current script, restore all prepared code for the current file, clear all mappings, or open the demo terminal. The visible labels in this build are in Chinese, but each main entry starts with `Fake Type Next:`.

The sidebar also has small buttons for deleting a single mapping, resetting a mapping or command, and clearing commands. **Clear all mappings and clear all commands remove the prepared text**, so use them carefully.

### Finer details of how it behaves

- Prepared text is emitted character by character. Leading indentation follows the current Tab width: tab characters go out one at a time, while runs of spaces go out as a group. LF and CRLF line endings, tabs, and spaces are supported. Word wrap only changes how text looks on screen; it does not change the text that is written.
- Smart auto-closing is on by default. It handles `(`, `[`, `{`, `"`, `'`, and `` ` `` only with a single empty cursor, and only inserts the closing half when the script actually contains a matching closer. Apostrophes inside words, escaped quotes, unclosed fragments, multiple cursors, and selection replacements are left alone. Playback steps over a closing character previously inserted by the extension. Turn off `fakeType.autoClosePairs` to return to plain character-by-character output.
- The built-in `Tab` and `Enter` handling applies only when the extension is enabled, the file is editable and mapped, and no native suggestion list, inline suggestion, snippet session, or similar VS Code UI needs those keys.
- With automatic suggestions enabled, a single empty cursor, and an ordinary identifier character, fake typing uses VS Code's native input path so the suggestion widget stays open and follows native filtering. Punctuation, whitespace, multiple cursors, smart auto-pairs, and the automatic-suggestions-off mode still use direct writes by the extension. `Tab`, `Enter`, and the arrow keys always belong to VS Code while the suggestion widget is open. Whether a particular provider shows suggestions is up to VS Code, the current language, and your editor settings.
- Mapping contents, current progress, and terminal presets are saved automatically. Resetting progress only changes how far along the playback is; it does not delete text already in the document.
- Restoring all code replaces only the fake-typed fragment in the current file with the complete preset, including any auto-inserted closing characters still to the right of the caret, and leaves the rest of the file untouched. The restore is its own undo step, so `Ctrl+Z` returns to the state before it.

</details>

## Original project and license

Fake Type Next (package name `fake-type-next`) is an independent open-source project based on [fake-type](https://github.com/tianxiaoyu666/fake-type) by [tianxiaoyu666](https://github.com/tianxiaoyu666). It is **not the official upstream release**. The original copyright notice is kept in full: `v0.1.x` is the original author's work, changes from `v0.2.0` onward are maintained in this project, and the name Fake Type Next has been used since `v0.3.0`.

This project is released under the MIT License. See [LICENSE.txt](./LICENSE.txt) for the full text, [NOTICE.md](./NOTICE.md) for attribution and compatibility notes, and [CHANGELOG.md](./CHANGELOG.md) for version history.
