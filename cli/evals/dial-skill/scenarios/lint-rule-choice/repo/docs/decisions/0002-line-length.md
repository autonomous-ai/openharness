# 0002: Line length

Status: Accepted, 2026-06-11 (Rosalind Thewlis and the lead)

Lines stay at 100 characters, in every file, `maxLineLength` in `.styleknap.json`. A line that runs longer, a long
template string or message included, is wrapped: split the string, or build it from parts. There is
no per-file or per-folder override in `.styleknap.json`, whatever the folder.

Why: reviews are read side by side on a laptop, and the term reports printed from the notes break at that width.
