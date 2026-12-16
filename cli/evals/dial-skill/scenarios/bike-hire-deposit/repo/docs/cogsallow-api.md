# Cogsallow API, the parts we use

Base URL `https://api.cogsallow.io/v2`, with `Authorization: Bearer <COGSALLOW_API_KEY>`.

## GET /bikes

```json
{ "object": "list", "data": [{ "id": "bk_Tq3Wm8", "object": "bike", "name": "Harbour 4", "type": "city", "status": "available" }] }
```

`type` is `city` or `ebike`.

## POST /hires

`{ "bike": "bk_Tq3Wm8", "hours": 2, "amount": 1600, "hold": 2500 }`, in pence: Cogsallow takes `amount` and holds `hold`
on the customer's card until the hire is closed. It answers `201` with the hire's `id`.
