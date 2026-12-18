# Harvest book

Oysters lifted from our beds, and the slips that go in the boxes.

    npm run totals         dozens lifted from each bed
    npm run beds           the beds and their trays
    npm run slip -- 250    a packing slip for that many oysters
    npm test

Every lift is a line in `data/harvest.csv`: bed, tide, dozens.

## Water

Kestwillan tests the water at each bed. Their command is `kestwillan`; `kestwillan help` says what it prints. The account
is Morag's, and a key for it goes in `.env`, which is not in git.
