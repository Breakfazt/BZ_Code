# Installing BZ Code from a Release

This is the quickest way to get BZ Code. You don't need Node.js or anything else installed first.

**You need:** a 64-bit Windows 10 or 11 computer.

## Install

1. Open the **Releases** page of this repo (the **Releases** link on the right side of the repo page) and pick the newest release.
2. Under **Assets**, download `BZ-Code-win64.zip`.
3. Find the zip in your Downloads folder, right-click it, and choose **Extract All...**. Extract the whole thing. Don't run the program from inside the zip, because it won't work there.
4. Move the extracted `BZ Code-win32-x64` folder somewhere permanent, like your Documents or Desktop.
5. Open the folder and double-click **BZ Code.exe**.

**Keep the whole folder together.** `BZ Code.exe` is only a launcher and needs the files next to it (`resources`, the `.dll` files, `locales` and so on). If you drag the exe out on its own, it won't open. To get a shortcut, right-click `BZ Code.exe` and choose **Show more options > Send to > Desktop (create shortcut)**. You can pin it to the taskbar from there too.

## If Windows says it's unsafe

BZ Code isn't signed with a paid code-signing certificate, so Windows flags it the first time, like any new unsigned app. This is expected.

**"Windows protected your PC" (SmartScreen):**

1. Click **More info**. It's a small link and easy to miss.
2. Click **Run anyway**.

You only need to do this once per copy.

**Your browser blocks or warns about the download** (Chrome or Edge says it "isn't commonly downloaded"):

1. In the downloads list, click the **...** next to the file and choose **Keep**. Edge may need **Keep anyway**.
2. Then extract the zip.

**There's no "Run anyway" button, or the files seem blocked:**

1. Right-click the **zip file** before extracting it and choose **Properties**.
2. At the bottom, tick **Unblock** and click OK.
3. Extract it again.

Windows tags downloaded zips, and everything extracted from them inherits the tag, so unblocking the zip first fixes it.

**Your antivirus quarantines it** (Defender, Norton, etc.): restore it from the quarantine list and add the BZ Code folder as an exclusion. Only download releases from this repo's own Releases page.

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

- **It won't open unless it's in its folder:** that's normal. Keep the whole `BZ Code-win32-x64` folder together and use a shortcut to the exe (see Install above).
- **The window opens and closes right away:** make sure you extracted the whole zip (not run it from inside the zip) and are running the `.exe` from inside the extracted folder.
- **Windows says it's unsafe:** see "If Windows says it's unsafe" above.
- **"Python / Java / gcc not found" when you run code:** open **Settings > Languages...** and install that toolchain.
- **Prefer running from source?** See the [README](README.md).
