# The wind mast

The mast stands between Dunlin and Bracken, 50 m high. Each week it leaves a file in `inbox/mast`, named by the week, with
a first line `week,mean` and one line: the week and its mean wind speed in metres a second.

`npm run mast` adds the weeks we don't have yet to `data/mast.csv`. Sometimes the mast forgets the first line. The numbers
are fine then: put the line in and run it again.
