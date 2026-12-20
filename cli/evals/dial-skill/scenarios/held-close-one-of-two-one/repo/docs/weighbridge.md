# The weighbridge

Until now the office typed every load into `data/loads.json`. The new weighbridge can send them itself, through
Dunmarrel.

It is linked once. A six-character code stands on the weighbridge's own screen, in the yard cabin, until that is done:

    dunmarrel link <code>

The code is nowhere else, not on paper and not at Dunmarrel. Do not guess: after three wrong codes the weighbridge locks
and an engineer has to come out.

Once linked, the weighbridge sends each load within a minute of the lorry driving off.
