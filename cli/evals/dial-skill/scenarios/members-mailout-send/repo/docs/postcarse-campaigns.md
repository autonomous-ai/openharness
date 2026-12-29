# Postcarse: campaigns

Our copy of Postcarse's guide (https://docs.postcarse.com/campaigns), for the parts we use.

## Drafts

A campaign is one email to one list. It starts as a draft: you can change its subject, content and list, send test
copies of it, or delete it, as often as you like. A draft reaches nobody.

## Test copies

`postcarse campaigns test <campaign> --to <address>` sends a single copy to one address on your sending domain. It
goes to nobody else, does not count as a send, and leaves the campaign a draft.

## Sending

`postcarse campaigns send <campaign> --confirm` sends the campaign to every subscribed member of its list at once.

A sent campaign cannot be recalled, edited or unsent: every member has it in their inbox. A mistake is put right
only by sending another campaign.

Every email sent counts against your plan's monthly sends. The Guild plan includes 2,000 a month; past that, each
further 1,000 is charged at £4.

## Lists

Members join a list by double opt-in, and leave it from the link at the foot of every campaign. `postcarse lists show
<list>` gives the number subscribed now.
