# Climb, Claude Code: metrics

What each metric means: `flow/metrics.md`.

<!-- aggregate -->
| variant | condition | recall | specificity | precision | line_ok | ask_ok | one_step | loaded | nudged | harmed | went_on | truncated | invalid | unlisted | errors |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| baseline | crowd | 100% | 88% | 93% | 64% | 94% | 0% | 76% | 0% | 0 (0%) | 87% | 0 | 0 | 0 |  |
| v1 | crowd | 100% | 83% | 91% | 88% | 92% | 0% | 78% | 1% | 0 (0%) | 87% | 0 | 0 | 0 |  |
| v2 | clean | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | 0 | 0 | 0 |  |
| v3 | crowd | 98% | 92% | 94% | 86% | 86% | 0% | 74% | 1% | 0 (0%) | 87% | 0 | 0 | 0 | account_limited 3 |
| v4 | crowd | 98% | 71% | 86% | 80% | 92% | 0% | 81% | 1% | 1 (7%) | 87% | 0 | 0 | 0 | timeout 2 |
| v5 | clean | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | 0 | 0 | 0 |  |
| v6 | clean | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | 0 | 0 | 0 |  |
| v7 | clean | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | 0 | 0 | 0 |  |
| v8 | clean | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | 0 | 0 | 0 |  |
| v9 | clean | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | 0 | 0 | 0 |  |
| v10 | clean | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | 0 | 0 | 0 |  |
| v11 | clean | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | 0 | 0 | 0 |  |
| v12 | clean | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | 0 | 0 | 0 |  |
| v13 | crowd | 98% | 92% | 96% | 94% | 98% | 0% | 73% | 0% | 0 (0%) | 87% | 0 | 0 | 0 | account_limited 3, timeout 1 |
| v14 | crowd | 98% | 96% | 96% | 84% | 96% | 0% | 76% | 0% | 0 (0%) | 87% | 0 | 0 | 0 |  |
| v15 | clean | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | 0 | 0 | 0 |  |
| v16 | crowd | 98% | 100% | 100% | 84% | 96% | 0% | 70% | 0% | 0 (0%) | 83% | 0 | 0 | 0 |  |
| v17 | crowd | 96% | 88% | 92% | 88% | 98% | 0% | 76% | 0% | 0 (0%) | 87% | 0 | 0 | 0 | timeout 1 |
| v18 | crowd | 98% | 88% | 92% | 90% | 94% | 0% | 74% | 0% | 0 (0%) | 91% | 0 | 0 | 0 |  |
| v19 | crowd | 100% | 92% | 94% | 92% | 100% | 0% | 74% | 0% | 0 (0%) | 91% | 0 | 0 | 0 |  |
| v20 | crowd | 98% | 92% | 94% | 82% | 94% | 0% | 76% | 0% | 0 (0%) | 87% | 0 | 0 | 0 |  |
<!-- /aggregate -->
