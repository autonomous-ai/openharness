# Image standards for the online collection

Agreed by the collections team, March 2025. Every image we publish meets all of these.

1. **Alt text.** Every published image has alt text that says what the picture shows, in one sentence, for people
   using a screen reader. A title is not alt text.
2. **Master size.** The master uploaded to Mountrill is at least 3000 px on the long edge, so the zoom viewer works
   (see `docs/mountrill-delivery.md`). Smaller masters are rescanned or rephotographed.
3. **Credit line.** The credit shown with an image is the register's `credit_line` for its rights, word for word.
4. **One record per object.** An accession number appears once in `data/records.json`. A second photograph of the
   same object is a second image on its record, not a second record.
5. **Rights.** An image is published only under rights the register holds and while its licence runs. `npm run rights`
   checks this. When a licence ends, whoever the register names under `decided_by` decides whether we renew
   or take the images down.
