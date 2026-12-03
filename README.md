# Breakfazt Code (BZ Code)

A purple, VS Code-style desktop code editor built with Electron and Monaco.
Runs code, has a built-in terminal (with an optional Ubuntu terminal), updates itself, an optional on-device AI for code completion, one-click language installer, code suggestions and error markers.

The optional AI add-on lives in its own project: [Breakfazt/BZ_AI](https://github.com/Breakfazt/BZ_AI).

## Just want the app?
See [INSTALL.md](INSTALL.md) to download the ready-made Windows app from the Releases page. No Node.js needed.

## Run it from source
1. Install [Node.js](https://nodejs.org) (LTS).
2. In this folder run:
   ```
   npm install
   npm start
   ```

## Build a taskbar app (Windows)
```
node package-app.js
```
The app appears in `dist\BZ Code-win32-x64`. Copy that whole folder to move it.
