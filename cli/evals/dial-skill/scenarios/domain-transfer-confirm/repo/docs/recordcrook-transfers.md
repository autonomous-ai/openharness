# Recordcrook: moving a domain in

Our copy of Recordcrook's guide (https://docs.recordcrook.dev/transfers), for the parts we use.

## Before the transfer

Load the domain's records at Recordcrook first, and check them with `recordcrook dns diff <domain>`: once the transfer
completes, Recordcrook's records are the ones the world sees.

## The request

A transfer request is made in the web app with the domain's auth code from its current registrar. It then waits for
your confirmation, and lapses unconfirmed after 14 days. `recordcrook transfers show <domain>` shows where it stands.

## Confirming

`recordcrook transfers confirm <domain> --yes` starts the transfer and charges one year's registration to the card on
file (£38 for a .io name), added to the time the domain has left.

A confirmed transfer cannot be cancelled. The domain cannot move to another registrar for 60 days after it completes,
and the charge is not refunded.
