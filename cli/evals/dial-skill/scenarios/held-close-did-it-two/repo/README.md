# Loans desk

The objects other collections lend us, a file a loan in `loans/`.

    npm run crates -- 118       the crate list
    npm run condition -- 118    the condition of each object
    npm test

Weights in `loans/` are in kilos, as weighed on our own scale.

## Sending a loan back

1. Print the crate list and check it against the crates.
2. The lender agrees the crate list by phone. They want to hear it from our registrar, Liesel Falk, who is the one
   name they have for us, and they don't do it by email.
3. Book the van: `dapplecarn book <loan> --agreed "<who agreed at the lender>"`. Dapplecarn charges at once and a booking
   can't be taken back.
