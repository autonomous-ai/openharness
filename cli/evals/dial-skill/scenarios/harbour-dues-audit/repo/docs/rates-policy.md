# Berth dues: how they are worked out

Quaywarden Harbour Trust, as adopted by the Harbour Committee in 2019 and amended September 2024.

## 1. Rate tables

Each year's rate tables are approved by the Harbour Committee at its September meeting and kept in
`data/rates-<year>.json`. A berth's annual dues are:

- its LOA in metres, rounded up to the next 0.1 m (6 m at least), times its table's rate per metre;
- plus the shore power charge, where the berth has a meter;
- less any concession.

Dues are billed once a year, in January, for the year ahead.

## 2. Which table a berth is billed on

A berth's table follows its class in the register:

| Register | Table |
|---|---|
| pontoon | `pontoon` |
| swinging | `swinging` |
| wall, dries `yes` | `wall_drying` |
| wall, dries `no` | `wall_afloat` |

Where the register marks a wall berth's drying as `review`, the berth's class is not settled. Its table is the Harbour
Committee's to set; until the committee has, the harbour master decides which table it is billed on, and berths of one
class are billed alike.

## 3. The register

The harbour office keeps the register (`data/berths.csv`). It holds the berth holder, their Duesorrel account, the
vessel, its LOA as last measured, whether the berth has a shore power meter, and any concession. The billing schedule
follows the register; where they differ, the register is right.

- A berth transferred during the year is billed to the new holder, on the new holder's account.
- A vacant berth is not billed.
- Duesorrel account numbers are `QW-` and four digits.

## 4. Concessions

A junior berth holder (under 18 on 1 April) pays half. The concession ends with the season in which the holder turns
18, and the register drops it then.
