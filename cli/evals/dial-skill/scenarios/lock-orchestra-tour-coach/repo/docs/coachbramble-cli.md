# Coachbramble CLI (our notes)

From https://coachbramble.com/help/cli, kept for the tour manager.

The CLI reads the account's API key from `COACHBRAMBLE_API_KEY`, in the environment or in `.env`. Keys are made under
Account → API keys on https://app.coachbramble.com.

```
coachbramble quotes                 the account's open quotes
coachbramble quote show <id>        one quote in full
coachbramble book <id> --yes        book a quote: charges its deposit to the card on file and confirms the coach
coachbramble bookings               the account's bookings and their status
coachbramble cancel <booking>       cancel; the deposit is kept by Coachbramble
```

`book` without `--yes` only says what it would charge. A booking cannot be undone without losing the deposit.
