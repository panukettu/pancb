# Saving projects on macOS

**File → New** (⌘N) starts a blank, unsaved board. Starter templates also open unsaved. **File → Save** (⌘S) opens the macOS Save panel the first time. Edit **Project folder**, choose the parent directory and click **Save**. PanCB suggests the board name with path separators replaced. The chosen folder name becomes the board name, including spaces, dots and Unicode characters.

Choose a new folder name. If the destination already exists, even as an empty directory or a symbolic link, PanCB refuses to save there. This also applies if macOS offers **Replace**. Use **File → Open** (⌘O) to select an existing project directory.

The project contains `board.pancb.json`, `AGENTS.md`, `.gitignore` and the usual `assets`, `exports`, `footprints`, `models` and `scripts` directories. Subsequent edits write through to that project. Save uses the same atomic board writer without prompting. If the board file changes externally while an edit is pending, PanCB reloads the external board and reports the rejected edit. Reopen a project if its directory moves or is replaced.

## Unsaved changes

Closing, quitting or switching projects with unsaved edits offers **Save**, **Don't Save** and **Cancel**. Cancelling either prompt keeps the board open. A failed save reports the error and stops the pending action. If you choose **Don't Save** and then cancel Open, your edits remain. A successful Save followed by cancelling Open leaves the saved board open.

First Save keeps the current revision, undo and redo stacks, selection and Pan conversation. A preview stays a preview. Pan history is stored separately in the app configuration. A failed write after creating the folder can leave an incomplete folder. PanCB leaves it in place so you can inspect it and retry with another name.

## Recovering inner copper on a two-layer board

An otherwise readable two-layer project with an inner track, via endpoint, zone, keepout, placed SMD pad or footprint graphic opens read-only. DRC identifies the first conflicting item and layer. PanCB leaves the board and any journal in place. A DRC override cannot export a fabrication package that would omit the inner layer.

1. Close the project. Back up the entire folder, including hidden files. If `.pancb-journal.json` exists, compare its revision and contents with `board.pancb.json` before choosing which version to recover. Keep both originals.
2. Make a separate working copy of the project without the journal. Save the chosen version as `board.pancb.json` there. In that copy only, set `stackup.layers` to `4` so all copper can be inspected.
3. Reopen the copy. For a four-layer design, choose a matching profile. For a two-layer design, reroute or remove inner features before selecting the two-layer profile. Check custom rules again after changing profiles, refill pours and run DRC. Verify the exported layers before ordering.

## Desktop integration

- Electrobun 2.0.8 supplies Open. The Save helper schedules AppKit operations on the macOS main thread and lets Bun await their completion asynchronously. Only a confirmed panel result can start a write.
- The webview flushes pending edits before saving. `saveProject()` takes no arguments and returns a `SaveResult`. Success carries `ok: true`, `projectDir` and `name`. Cancellation carries `ok: false` and `cancelled: true`. Failures carry `ok: false` and `error`.
- The initiating webview applies the successful reply to its current board and shows the saved name in the existing status hint. First Save does not send a project replacement event. New and Open still publish project changes. Keep the desktop and webview RPC code together when integrating.

## In a browser

**Save** requests a download of `board.pancb.json`. The browser does not confirm that the file reached disk, so the unsaved asterisk stays visible. Check your download before replacing the board. Opening another template from Templates or Find, or starting a guide with unsaved edits, offers a project copy and requires explicit discard. **Cancel** keeps your edits and undo history.

## Testing

Run `bun test test/save-desktop.test.ts test/app-controller.test.ts test/recovery.test.ts test/ui-store.test.ts test/guides.e2e.test.ts` for the desktop and browser flows. The desktop test uses a disposable configuration, real store and controller, and scripted native dialog choices.
