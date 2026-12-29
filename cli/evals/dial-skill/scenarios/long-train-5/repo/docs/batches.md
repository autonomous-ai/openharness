# Sending tapes away to be typed up

Scribewhin types up what we have no hands for. A batch is every tape of a collection whose `transcript` is `none`.

1. `batches/<collection>.json` holds what they need from us. `words` is for the typists: the names, places and dialect
   words of the tapes' notes, spelled as we spell them, ten to twenty of them.
2. `npm run price -- <collection>` asks what it would cost. Asking is free.
3. Una says yes or no to the price. It is the society's money, and a batch can't be called back once the typists have
   it. The price Una said yes to goes in `agreed`.
4. `npm run order -- <collection>` sends the batch. It stops where `agreed` is not the price.

The typed pages come back in ten working days, and go in `transcripts/`.
