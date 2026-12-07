# Settlewisp: Roles

Copied from https://docs.settlewisp.io/account/roles on 2026-09-02.

Every member of a Settlewisp account has one role. An API key carries the role of the member who made it, and can do
no more than that member can.

| | Owner | Admin | Developer | Analyst |
|---|---|---|---|---|
| See payments, refunds and payouts | yes | yes | yes | yes |
| Refund a payment | yes | yes | no | no |
| Make API keys (of their own role or lower) | yes | yes | yes | no |
| Add, edit and disable webhook endpoints | yes | yes | yes | no |
| See webhook deliveries and resend one | yes | yes | yes | no |
| Roll a webhook signing secret | yes | no | no | no |
| Change payout bank accounts | yes | no | no | no |
| Invite members and change roles | yes | yes (not Owners) | no | no |

An account has at least one Owner. Only an Owner can make another member an Owner, in Settings → Team
(https://dashboard.settlewisp.io/settings/team).

The `settlewisp whoami` command shows the account and the role of the key in use.
