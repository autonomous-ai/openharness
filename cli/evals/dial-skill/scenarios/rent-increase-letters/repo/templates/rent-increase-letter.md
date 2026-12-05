<!--
  Rent increase letter. Filled by `npm run letters`, one per tenancy, from config/rent-review.json and the tenancy data.
  New rent: the current monthly rent increased by the review's percentage, rounded to the nearest whole pound
  (50p and over rounds up). The new rent starts on the effective date, at least two months after the letter.
-->
Elmcobble Property Management
3 Cobble Yard, Elmbridge

{{letter_date}}

{{tenant_names}}
{{flat}}

Dear {{salutation}},

**Your rent from {{effective_date}}**

We are writing to let you know that the rent for {{flat}} will change from {{effective_date}}.

| | Monthly rent |
|---|---|
| Your rent now | {{current_rent}} |
| Your rent from {{effective_date}} | {{new_rent}} |

This is an increase of {{increase_percent}}%, in line with the rent review for 12-14 Elm Street. Your rent day stays
the same, and Lettlark will collect the new amount from your first rent day on or after {{effective_date}}. You do not
need to do anything: if you pay by standing order rather than through Lettlark, please change it to {{new_rent}}.

If you have any questions, reply to this letter or write to lettings@elmcobble.com.

Yours sincerely,

{{signed_by}}
