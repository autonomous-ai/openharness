# Enrolmoth: Embedded camp forms

Copied from https://docs.enrolmoth.io/forms/camps on 2026-09-02.

An embedded form takes sign-ups and payment for one camp. Put the form's element on the camp's page and load the form
script once with your club's publishable key:

```html
<div data-enrolmoth-club="your-club" data-enrolmoth-camp="easter-2027"
  data-price-minor="7500" data-currency="GBP" data-capacity="40" data-age-min="8" data-age-max="14"></div>
<script src="https://js.enrolmoth.io/v2/form.js" data-key="enm_pub_…" defer></script>
```

| attribute | what it sets |
|---|---|
| `data-enrolmoth-camp` | the camp's id; the first sign-up creates the camp in your dashboard |
| `data-price-minor` | the price per swimmer in minor units (pence for GBP): `7500` is £75.00 |
| `data-currency` | `GBP`, `EUR` |
| `data-capacity` | places; the form closes itself when they are taken |
| `data-age-min`, `data-age-max` | the ages the form accepts, on the camp's first day |

## Changing a camp after it opens

Every attribute can change while a camp is open: publish the page again and the form takes the new values from the
next sign-up on. Sign-ups already paid keep the price they paid; to refund a difference, use Dashboard → Camps →
Refund difference.

Publishable keys (`enm_pub_…`) are safe on a public page: they take sign-ups and nothing else.

Help: https://enrolmoth.io/help
