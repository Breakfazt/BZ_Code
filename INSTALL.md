# Installing BZ Code from a Release

This is the quickest way to get BZ Code. You don't need Node.js or anything else installed first.

**You need:** a 64-bit Windows 10 or 11 computer.

## Install

1. Open the **Releases** page of this repo (the **Releases** link on the right side of the repo page) and pick the newest release.
2. Under **Assets**, download the zip (it's named like `BZ-Code-v1.9.0.zip`).
3. Find the zip in your Downloads folder, right-click it, and choose **Extract All...**. Extract the whole thing. Don't run the program from inside the zip, because it won't work there.
4. Move the extracted `BZ Code-win32-x64` folder somewhere permanent, like your Documents or Desktop.
5. Open the folder and double-click **BZ Code.exe**.

The first time you open BZ Code, it puts a shortcut called **BZ Code** on your desktop. Use that shortcut from then on. You can make it again any time under **Settings > Create desktop shortcut** (for example after moving the folder).

**Keep the whole folder together.** `BZ Code.exe` is only a launcher and needs the files next to it (`resources`, the `.dll` files, `locales` and so on). If you drag the exe out on its own, it won't open. To get a shortcut, right-click `BZ Code.exe` and choose **Show more options > Send to > Desktop (create shortcut)**. You can pin it to the taskbar from there too.

## If Windows blocks it or says it's unsafe

BZ Code isn't signed with a paid code-signing certificate, so Windows may warn about it or block it. This is expected for new, unsigned apps. Find your message below.

### Why it happens (and why a thumb drive copy works)

When a browser downloads a file from GitHub, Windows adds a hidden "downloaded from the internet" tag to it (the *Mark of the Web*). Everything you extract from a downloaded zip gets the tag too, and SmartScreen and Smart App Control check files that have it. Thumb drives are usually formatted exFAT or FAT32, which can't store the tag, so a copy that arrives on one looks like a local file and isn't blocked. Removing the tag is the first thing to try.

### Fix 1: Remove the download tag (try this first)

Unblock the **zip before extracting it**:

1. Right-click the downloaded zip and choose **Properties**.
2. At the bottom, tick **Unblock** and click OK.
3. Extract it, then run `BZ Code.exe`.

If you already extracted it, remove the tag from the whole folder in PowerShell, using your own folder path:

```
Get-ChildItem "C:\path\to\BZ Code-win32-x64" -Recurse | Unblock-File
```

Unblocking is per file, so the zip has to be unblocked before extracting, or every extracted file has to be unblocked. The PowerShell command does the whole folder at once.

### "Windows protected your PC" (SmartScreen)

1. Click **More info**. It's a small link and easy to miss.
2. Click **Run anyway**.

You only need to do this once per copy. If there's no **Run anyway** button, use Fix 1 above, or see Smart App Control below.

### Your browser blocks or warns about the download

Chrome or Edge may say the file "isn't commonly downloaded".

1. In the downloads list, click the **...** next to the file and choose **Keep**. Edge may need **Keep anyway**.
2. Then extract the zip and, if needed, use Fix 1.

### "Smart App Control blocked it" (Windows 11)

Smart App Control is stricter than SmartScreen. It blocks unsigned apps outright and shows no **Run anyway** button. Try Fix 1 first. If it still blocks, you have two choices:

- **Run from source (no Windows settings changed):** install Node.js, download the project from GitHub (**Code > Download ZIP**), extract it, open a terminal in the folder, then run `npm install` once and `npm start`. Electron's own launcher is signed, so this usually works. See the [README](README.md).
- **Turn Smart App Control off:** go to **Settings > Privacy & security > Windows Security > App & browser control > Smart App Control settings** and choose **Off**. Warning: once it's off, Windows won't let you turn it back on without resetting the PC. It's a real security layer, so only do this if you accept that.

Only a paid code-signing certificate removes these warnings completely.

### Your antivirus quarantines it

Defender, Norton and others may flag unsigned apps. Restore the file from the quarantine list and add the BZ Code folder as an exclusion.

Only download releases from this repo's own Releases page.

## First launch

1. A welcome box offers a quick tour. Choose **Yes, show me**, or **No thanks** to skip it. You can reopen it any time under **Settings > Tutorial...**. After each update, a short **What's new** tour shows once; replay it under **Settings > What's new...**.
2. Click **Open Folder** and choose the folder with your code.
3. To run code you need the language installed. Open **Settings > Languages...** and use **Install toolchains...** to pick Python, Node.js (JavaScript and TypeScript), Java, C/C++, C#, Rust, Go, Kotlin, PHP or Ruby. It downloads them for you, which needs an internet connection and several hundred MB of space for the bigger ones. Swift, Shell, Batch and PowerShell also work if you already have their tools installed (the **Language not found?** button shows how). HTML files open in your browser when you press Run, and CSS, JSON, XML, YAML, Markdown, SQL and text files are for editing.

## The optional AI assistant
BZ Code can add an AI that runs on your own computer. Open **Settings > AI > AI assistant...** and press **Install**. It is only installed if you choose it. The AI comes from its own project, so it can be updated without a new BZ Code: https://github.com/Breakfazt/BZ_AI

## Change the colors

Open **Settings > Colors...** to pick a main and a secondary color from a palette, a color wheel or a hex code. **Reset to original colors** brings back purple and white.

## Pin it to the taskbar

Open BZ Code, right-click its icon on the taskbar, and choose **Pin to taskbar**. You can also pin it from the Start menu after creating a shortcut.

## Updating

1. Download the newest zip (for example `BZ-Code-v1.9.0.zip`) from the Releases page.
2. Close BZ Code.
3. Extract the new zip and replace the old `BZ Code-win32-x64` folder with the new one.

Your settings, open files and installed languages are stored separately from the program folder, so they carry over.

## Uninstalling

1. Close BZ Code.
2. Delete the `BZ Code-win32-x64` folder.

If you also want to remove its saved settings and downloaded languages, delete BZ Code's folder inside `%APPDATA%` (paste that into the File Explorer address bar to open it).

## Problems?

- **It won't open unless it's in its folder:** that's normal. Keep the whole `BZ Code-win32-x64` folder together and use a shortcut to the exe (see Install above).
- **The window opens and closes right away:** make sure you extracted the whole zip (not run it from inside the zip) and are running the `.exe` from inside the extracted folder.
- **Windows blocks it or says it's unsafe (SmartScreen, Smart App Control, antivirus):** see "If Windows blocks it or says it's unsafe" above.
- **"Python / Java / gcc not found" when you run code:** open **Settings > Languages...** and install that toolchain.
- **Prefer running from source?** See the [README](README.md).
