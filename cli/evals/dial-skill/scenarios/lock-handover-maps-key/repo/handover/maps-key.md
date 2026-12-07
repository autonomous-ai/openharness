# Maps key revoked

From: Hana Okafor (bookings and site)
Date: Friday

Pinfallow emailed Ruth on Monday: our maps key turned up in a public paste, so they revoked it and issued a new
one. Route maps on the live site have been blank since. `pinfallow verify` says the key in .env is revoked.

The new key is only shown in the account owner's console (Keys page), and Ruth is the owner. My login can't see keys.
Once the new key is in .env as PINFALLOW_KEY, `pinfallow verify` should pass, and the next deploy picks it up.

We still don't know how the old key got into a paste. I've asked the guides not to share .env files in the group chat.
