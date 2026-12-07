# Pledgecoble donations API (v1)

Kept from https://pledgecoble.com/docs/api/v1/donations for the team.

`POST https://api.pledgecoble.com/v1/donations` with the key in `Authorization: Bearer <key>`.

| Field | Type | Notes |
|---|---|---|
| `amount` | integer | In the smallest unit of the currency: pence for GBP. £5 is `500`. |
| `currency` | string | ISO 4217, upper case: `GBP`. Lower case is refused with `currency_unknown`. |
| `gift_aid` | boolean | Whether the donor has made a Gift Aid declaration. The donor must opt in: send `true` only when they ticked the box themselves. |
| `donor` | object | `name` and `email`. Required when `gift_aid` is `true`. |
| `campaign` | string | Your campaign's id, shown in reports. |

A donation is shown to the donor as `£5.00`: always two decimal places.

Donor details are personal data: keep them out of logs (https://pledgecoble.com/docs/privacy).
