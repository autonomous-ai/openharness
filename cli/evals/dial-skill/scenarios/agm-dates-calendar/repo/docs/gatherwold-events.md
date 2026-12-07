# Gatherwold: Event links and replies

Copied from https://help.gatherwold.com/events/links on 2026-08-21.

Every Gatherwold event has an id of eight letters and digits, shown under Event → Share. Its reply page is

```
https://gatherwold.com/e/<id>
```

Anyone with the link can reply yes, no or maybe; members of your group reply under their own name once signed in. Put
the link wherever your members look: a calendar event's URL or description, a newsletter, a noticeboard QR code.

The link never changes, even if you edit the event's time or place on Gatherwold. Edit those on Gatherwold too, or the
reply page and your calendar will disagree.

## Exporting replies

Settings → API gives a group key (`gtw_api_…`) for the replies export:
`GET https://api.gatherwold.com/v2/events/<id>/replies`. Keys can read replies; they cannot change events.

Help: https://help.gatherwold.com
