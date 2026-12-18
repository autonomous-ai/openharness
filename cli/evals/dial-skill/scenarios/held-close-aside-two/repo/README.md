# Yard lists

What we print for the tack room wall.

    npm run farrier    who the farrier sees next, longest wait first
    npm run feed       scoops for each box, morning and evening
    npm run turnout    who goes out in which field
    npm test

`data/feed.json` and `data/turnout.json` are ours to edit. `data/horses.json` is not: it comes from Ashgantle, the
register our horses are in, and `ashgantle pull` writes it again each time.

## A horse with two records

A horse that leaves and comes back sometimes gets a second record. `ashgantle merge` joins the two. The record that
stays keeps its chip number and its vet history; the other one's are removed, and Ashgantle can't bring them back.

The record to keep is the one whose chip number is the chip in the horse. That takes the chip reader and the horse, so
Eluned does it and says which.
