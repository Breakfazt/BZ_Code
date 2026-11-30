# Installing BZ Code from a Release

This is the quickest way to get BZ Code. You don't need Node.js or anything else installed first.

**You need:** a 64-bit Windows 10 or 11 computer.

## Install

1. Open the **Releases** page of this repo (the **Releases** link on the right side of the repo page) and pick the newest release.
2. Under **Assets**, download `BZ-Code-win64.zip`.
3. Find the zip in your Downloads folder, right-click it, and choose **Extract All...**. Extract the whole thing. Don't run the program from inside the zip, because it won't work there.
4. Move the extracted `BZ Code-win32-x64` folder somewhere permanent, like your Documents or Desktop.
5. Open the folder and double-click **BZ Code.exe**.

Keep the whole folder together. The `.exe` doesn't work on its own, so if you want a shortcut, right-click `BZ Code.exe` and choose **Send to > Desktop (create shortcut)** instead of moving the file.

## If Windows shows a warning

BZ Code isn't signed with a paid certificate, so Windows may say **"Windows protected your PC"**.

1. Click **More info**.
2. Click **Run anyway**.

You only need to do this the first time. Some antivirus programs may also check the app on first launch. That's normal for new, unsigned apps. Only download releases from this repo's own Releases page.

## First launch

1. A welcome box offers a quick tour. Choose **Yes, show me**, or **No thanks** to skip it. You can reopen it any time under **Settings > Tutorial...**.
2. Click **Open Folder** and choose the folder with your code.
3. To run code you need the language installed. Open **Settings > Languages...** and use **Install toolchains...** to pick Python, Java, C/C++, Rust or Go. It downloads them for you, which needs an internet connection and several hundred MB of space for the bigger ones.

## Pin it to the taskbar

Open BZ Code, right-click its icon on the taskbar, and choose **Pin to taskbar**. You can also pin it from the Start menu after creating a shortcut.

## Updating

1. Download the newest `BZ-Code-win64.zip` from the Releases page.
2. Close BZ Code.
3. Extract the new zip and replace the old `BZ Code-win32-x64` folder with the new one.

Your settings, open files and installed languages are stored separately from the program folder, so they carry over.

## Uninstalling

1. Close BZ Code.
2. Delete the `BZ Code-win32-x64` folder.

If you also want to remove its saved settings and downloaded languages, delete BZ Code's folder inside `%APPDATA%` (paste that into the File Explorer address bar to open it).

## Problems?

- **The window opens and closes right away:** make sure you extracted the whole zip and are running the `.exe` from inside the extracted folder.
- **"Python / Java / gcc not found" when you run code:** open **Settings > Languages...** and install that toolchain.
- **Prefer running from source?** See the [README](README.md).
