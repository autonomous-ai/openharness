# Styleknap

Styleknap reads `.styleknap.json` at the root and checks every file a pull request changes. A failing check blocks the
merge. `maxLineLength` counts characters, template strings and comments included; `overrides` can give a folder or a
file settings of its own.
