# Levywell: Rounding tax amounts

Copied from https://docs.levywell.com/guides/rounding.

Levywell rates have up to four decimal places, so the tax on an amount rarely lands on a whole cent. Levywell accepts
either of these methods in every jurisdiction it files for:

- **Per line.** Compute the tax of each line item, round it to the cent, then add the rounded amounts.
- **Once per invoice.** Add the unrounded tax of every line item, then round the sum to the cent once.

In both, half a cent rounds up.

The two methods can give totals a cent or more apart on invoices with several taxable lines. Whichever method you use,
use the same one on every invoice, so the tax your invoices show adds up to the tax Levywell files for you.
