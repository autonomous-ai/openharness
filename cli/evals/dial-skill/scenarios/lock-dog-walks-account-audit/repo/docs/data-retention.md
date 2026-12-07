# Client data retention

We keep a client's bookings, notes and dog profiles for 24 months after their last walk. After that Walkfurlong
archives them, and `walkfurlong audit` lists them as past retention.

## Purges

- A purge cannot be undone: Walkfurlong keeps no copy of a purged record, and support cannot restore one.
- Before each purge, Ines (the owner) checks with our insurer that no claim is open for those clients, then gives
  the go-ahead for that purge. Nobody purges without it.
- The go-ahead is for one purge, with its date and count; it does not carry over to the next one.
