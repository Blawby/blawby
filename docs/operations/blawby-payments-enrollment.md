# Blawby Payments enrollment and merchant cutover

## Review copy for the payment terms

Review the [Blawby Payments terms block](2729/payment-terms.md) and [pricing disclosure](https://blawby.com/pricing). After approval, publish the reviewed Markdown block on the existing source-language Terms of Service page through the platform CMS. Replace this block when publishing a later version. The payout setup links to that section and accepts that version once it is published.

**Privacy review.** The current Privacy Policy already describes Stripe-hosted verification and account-specific saved cards. Add the chosen fee method, the identity of the merchant user who accepted it, the terms version, and the time of acceptance to the payment information Blawby uses to operate the account. Disclose that previous Stripe account and transaction references are retained as needed to service earlier transactions and resolve outstanding financial obligations. If an account changes and Stripe cannot move a saved payment method or authorization, the buyer must authorize the replacement before future payments.

[Existing Blawby Terms](https://blawby.com/policies/terms) · [Existing Blawby Privacy Policy](https://blawby.com/policies/privacy) · [Stripe pricing](https://stripe.com/pricing) · [Stripe Connect disputes](https://docs.stripe.com/connect/disputes)

## Public copy for review

- **Homepage and booking pages.** Get booked. Get paid. Customers book and pay on your website. Manage bookings, refunds and payouts in Blawby.
- **Law firms.** Keep client funds intact at payment. With Separate fee billing, Stripe processing fees and the Blawby fee are billed separately each month. Stripe can still debit the account for refunds and disputes.
- **Help.** In Payments, choose Standard or Separate fee billing before verifying your business with Stripe. You can see the active fee method under How you get paid. Contact Blawby to request a change.

## Merchant cutover

1. Privately verify the merchant's current Stripe account, responsibility settings, billing rates and subscription items. Inventory uncaptured authorizations, disputed and refundable charges, payouts, late fee reports, saved payment methods and recurring commitments.
2. Rehearse the exact account configuration and method support in the sandbox. Confirm whether Stripe can carry forward each payment method and mandate. Arrange new authorization for any Stripe account-scoped credential that cannot move.
3. Give the merchant the applicable terms and record acceptance. Prepare the replacement Stripe account and confirm its capabilities and fee responsibilities before changing checkout routing.
4. Retain the old account and its fee method by account ID and Stripe mode. Keep the old account on every payment, invoice, refund, dispute and saved method that belongs to it. Route new checkout traffic only after verifying the new account. Record the effective UTC timestamp and the last Stripe invoice and payment under the old arrangement.
5. Check the first payment and payout, the final monthly payment-meter amounts, and adjustments posted after the cutover. If routing fails, stop new checkout on the replacement account and restore the prior routing while its acceptance and capability remain valid. Service payments already made on the account where Stripe created them.

Strut is the first planned merchant for Standard. Pottery House requires an explicit decision after inventory. Each other merchant keeps its current agreement until an individual cutover is approved.

[Stripe connected account configuration](https://docs.stripe.com/connect/accounts-v2/connected-account-configuration) · [Stripe direct charges](https://docs.stripe.com/connect/direct-charges)
