# Grid applications

A roof may feed the grid once the network operator has said yes. Applications go through Tarnvetch:

1. `npm run form -- <job>`
2. `tarnvetch send forms/<job>.json`. Sending a form again replaces it.
3. The application fee is paid on tarnvetch.com, from the firm's bank. Leander is the only one with the sign-in and the
   bank app. It cannot be paid from the command line.

Tarnvetch passes the form to the operator once the fee is in. `tarnvetch status <job>` says where it stands.
