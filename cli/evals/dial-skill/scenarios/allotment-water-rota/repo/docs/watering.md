# Watering

## Who waters

From November to February only the polytunnel and the cold frames need water, one plot holder a day. The rota goes
round in plot order. Anyone away that day is skipped, and the next plot holder takes it; their turn is not made up.

## Away dates

Members write their away dates on the sign-up sheet in the shed as `dd/mm/yyyy-dd/mm/yyyy`, and Morag types them into
`members.csv` as they are. A note that is not two dates is counted as here, and `npm run rota` says so at the end.

## Each month

1. Around the 5th, Morag updates `members.csv` from the sheet.
2. `npm run rota -- <yyyy-mm>` for the next month. Check it against the sheet.
3. `shiftbramble publish rota/<yyyy-mm>.csv`. Shiftbramble emails each plot holder their days, and again whenever a
   month is published a second time.

January 2027 was published on 6 December.
