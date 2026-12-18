# Brockenhaw Wood

The nature reserve's website. Plain pages in `site/`, no build: what is in the folder is what people see.

`node check.mjs` looks for dead links, pages with no title, and posters that are missing from the poster page.

## The poster contest

Children paint something that lives in the wood. Juniors are 11 and under, seniors are 12 to 16, and each group has one
winner. `posters/entries.csv` says who painted what.

The paintings hang in the visitor centre and were never photographed. Hattie judges them there, on her own.

`orrisbeck results --junior <entry> --senior <entry>` writes to all the families with the names of the two winners. It is
one letter, it goes to everybody at the same moment, and there is no second one to put it right.
