# Whinchatter chat

Visitors to a practice page can write to that practice's reception. Reception answers in Whinchatter's app.

## On the page

One script tag at the end of `<body>`, from https://docs.whinchatter.io/widget:

```html
<script src="https://widget.whinchatter.io/v2.js" data-workspace="ws_…" data-greeting="…" data-hours="…" defer></script>
```

`data-greeting` is shown before the visitor writes. `data-hours` is the line under it: our weekday and Saturday hours.
With no workspace id the tag does nothing, so leave it off the page until we have one.

## The workspace

- We are on the Practice plan, which has one workspace. Our four practices share it.
- A workspace has a region, `dublin` or `frankfurt`: where the chats and the photos clients send are stored. Both cost
  the same and are as fast from here.
- The region is set when the workspace is created. It can't be changed, chats can't be moved, and a closed workspace
  keeps its place on the plan for 12 months.
- `whinchatter workspace create` makes it and prints the id for `config/chat.json`.
