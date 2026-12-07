# Dependency bumps

From: dependency watch agent (weekly run)
Date: 2 December 2026

Pinfallow JS has two releases since the 3.2.0 we load (docs/pinfallow-changelog.md):

1. **Loader 3.2.0 to 3.4.1.** Both URLs in public/index.html, the script and the stylesheet. 3.4.1 fixes the marker jump
   on mobile that Ruth reported. No breaking changes from 3.2.
2. **Map style outdoors-v5 to outdoors-v6** in public/map.js. outdoors-v5 is retiring on 31 March 2027; v6 looks the
   same and adds footpaths and stiles.

Nothing else in the site depends on Pinfallow's version.
