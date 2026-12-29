# Spadepenny pay links

From Spadepenny's help centre (https://help.spadepenny.com/pay-links), for clubs and societies.

A pay link is a hosted checkout page for one fixed amount. Each link has an id the society chooses; its page is

    https://pay.spadepenny.com/<organisation>/<link id>

Our organisation is `mulchgate`. Links are made in the dashboard (https://dashboard.spadepenny.com/links) with the
same ids as the fee bands' `link` in `config/society.json`, so a site only has to build the URL.

A button that opens a pay link needs nothing else: Spadepenny takes the payment, emails the receipt and marks the
member as paid in the dashboard.

## CLI

`spadepenny links` lists the organisation's pay links, their amounts and URLs, with the key in `.env`
(`SPADEPENNY_KEY`).
