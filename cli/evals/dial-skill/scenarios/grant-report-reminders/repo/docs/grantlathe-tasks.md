# Grantlathe: tasks

Our copy of https://docs.grantlathe.com/api/tasks, taken October 2026.

A task is a dated to-do on a grant: Grantlathe emails its assignee on the task's day and lists it on the grant's page.

## Create a task

```
POST https://api.grantlathe.com/v1/tasks
Authorization: Bearer <API key>

{ "grant_id": "GTL-1043", "title": "Interim report is due 2027-01-15", "due_on": "2027-01-15", "assignee": "Nell Ashgrove" }
```

`assignee` is a member of your Grantlathe organisation, by name. The answer is the task, with its `id`.

## Report dates

Each grant's reports and their due dates are on the grant's page (Grants → the grant → Reporting). Grants → Export JSON
gives every grant with its reports.

## Errors

| Code | Meaning |
|---|---|
| `401 unauthorized` | The key is missing or revoked. |
| `404 grant_not_found` | No grant with that id in your organisation. |
| `422 unknown_assignee` | No member of that name. |

Support: support@grantlathe.com
