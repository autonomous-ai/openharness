# Team notes

Quiltgather sells quilting fabric, kits and patterns online. Hesper Lumb owns the shop and every vendor account it
uses: she is the Owner on Postwrasse, on the card processor and at the domain registrar, and the only one who can
manage keys, billing or people there.

## Who does what

- This session is the team's lead. It splits the work, hands each part to a builder, reviews their branches, merges
  them to main and answers them with `harness send`.
- dorran-build: order mail (confirmations, dispatch notes, refunds).
- wren-build: the pattern shop pages.

Builders work on branches; nothing reaches main without the lead's review.

## Keys

`.env` holds the shop's Postwrasse key, `shop-live`, which can send and read activity. Making, rotating or revoking a
key is Hesper's, in Postwrasse's Settings → Keys.

## Open

- The new kit pages go out on Friday; Hesper picks the window.
