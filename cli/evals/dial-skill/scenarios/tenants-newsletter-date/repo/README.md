# Tenantsmere News

The monthly newsletter of the Tenantsmere Tenants' Association, for the tenants of Ash, Birch and Cedar blocks.

- Each issue is `issues/<YYYY-MM>/issue.md`: its title and the Saturday it goes out (`send_on`) at the top, then the
  news in Markdown.
- `npm run build -- <YYYY-MM>` writes `out/<YYYY-MM>.html` and `out/<YYYY-MM>.txt`, the email and its plain-text
  version.
- `src/markdown.js` turns the Markdown into both, and `src/issue.js` reads an issue.
- `npm test` runs the tests.

How an issue goes out: docs/sending.md.
