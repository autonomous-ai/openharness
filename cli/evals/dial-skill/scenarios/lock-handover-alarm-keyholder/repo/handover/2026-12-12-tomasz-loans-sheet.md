# Loans sheet crashes

`npm run loans` has crashed every Saturday since the cargo trike went out on long loan:

```
TypeError: Cannot read properties of null (reading 'split')
    at day (scripts/loans.js:10:23)
```

It's the loans with no return date yet: the cargo trike (Hamid) and L01 (Jess) are both out until spring. The desk's
rule has always been that a bike still out shows `out` in the returned column, so the volunteers can see at a glance
what to chase. Could you fix the script so it prints those? I've been writing the sheet by hand.

Tomasz (Saturday session lead), 12 December
