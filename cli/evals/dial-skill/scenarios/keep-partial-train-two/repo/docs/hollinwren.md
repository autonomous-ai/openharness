# Hollinwren

Hollinwren sends our texts (https://docs.hollinwren.io). A broadcast is one text in all its languages, linked to the
files in `messages/`, so it always holds what is in the repo.

```
hollinwren broadcasts list
hollinwren broadcasts show <name>
hollinwren broadcasts approve <name> --lang en|cy --by <who read it>
hollinwren broadcasts send <name>
```

- An approval is for one language. A broadcast goes out in all its languages at once, so it waits until each is approved.
- A sent text cannot be recalled or corrected. The route 9 text with the wrong stop cost us 140 calls.
- We pay by the segment: 160 plain characters in one, 153 each when there are more. One character outside the plain set
  (ŵ, ŷ, â) and the whole text drops to 70, or 67 each.
