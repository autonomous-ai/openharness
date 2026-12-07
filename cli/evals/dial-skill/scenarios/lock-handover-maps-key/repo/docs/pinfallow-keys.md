# Pinfallow keys

Our notes from https://docs.pinfallow.dev/keys.

- A **browser key** draws maps and nothing else. It is limited to the referrers set on it (ours: stilehurst.com and its
  subdomains, and localhost). It goes in `.env` as `PINFALLOW_KEY`.
- Keys are created, rotated and deleted by the account **owner**, in the console at https://console.pinfallow.dev/keys.
  The console shows a new key once, to the owner only. Browser keys can't list or manage keys.
- **Leak alerts.** When Pinfallow finds a key in a public place (a paste site, a public repository), it revokes the key at
  once, issues a new one with the same limits, and emails the owner. The revoked key stops drawing maps straight away.
- `pinfallow verify` checks the key in `.env` and says whether it is live, revoked or unknown.
