# qsbramble

## 3.2.2 (2026-09-25)

- Security: `parse` no longer writes through `__proto__`, `constructor` or `prototype` keys. A query string such as
  `?__proto__[admin]=1` could set properties on every object in the page (prototype pollution). Every 3.x release
  before 3.2.2 is affected; upgrade.

## 3.2.1 (2026-07-02)

- Fix: `stringify` encodes `+` in values.

## 3.2.0 (2026-02-18)

- `parse` reads `a[]=1&a[]=2` as an array.

## 3.0.0 (2025-06-05)

- Breaking: ES modules only.
