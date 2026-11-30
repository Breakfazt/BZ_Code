# Adding a language

A language is a folder containing a `language.json`. Bundled languages live in this
directory; languages you install through **Languages > Install from folder** are copied to
the app's user data folder (use **Open languages folder** to see it) and override bundled ones
with the same `id`.

```json
{
  "id": "lua",                       // lowercase letters, digits, - or _
  "name": "Lua",
  "extensions": [".lua"],            // lowercase, with the dot
  "monacoLanguage": "lua",           // optional: a language Monaco already highlights
  "check": "lua -v",                 // optional: command that succeeds if the toolchain is installed
  "run": "lua \"${file}\"",          // optional: how to run a file (omit for highlighting only)
  "installHint": "Install Lua from https://lua.org",
  "monarch": { },                    // optional: your own syntax highlighting (Monarch grammar, as JSON)
  "configuration": { }               // optional: comments, brackets, autoClosingPairs
}
```

`check` and `run` can be one string, or an object per platform:
`{ "win32": "...", "darwin": "...", "linux": "...", "default": "..." }`.

Placeholders: `${file}` full path, `${dir}` folder, `${name}` file name without extension,
`${out}` a temp path for a compiled program (ends in `.exe` on Windows).
Wrap paths in double quotes yourself.

If `monarch` is present it is used for highlighting instead of `monacoLanguage`.
Monarch reference: https://microsoft.github.io/monaco-editor/monarch.html

Security: `check` and `run` are shell commands. Only install languages you trust.
