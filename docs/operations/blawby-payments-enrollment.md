# Blawby Payments enrollment and merchant cutover

## Review copy for the payment terms

**6.6 Platform and transaction fees.** Blawby Payments is a Business plan feature. Stripe processes payments through your connected account. With Standard, Stripe deducts its processing fees and Blawby's 1.4% application fee from each captured payment. The percentage applies to the amount captured, including tax and any separately disclosed card surcharge. Blawby's fee is rounded to the nearest minor unit of the payment currency, with half units rounded up. The buyer does not pay the Blawby application fee as an extra charge.

If you choose Separate fee billing, the captured amount is credited to your connected account before refunds, disputes or other adjustments. Blawby pays the Stripe costs attributable to your account and bills them and 1.4% of captured payment volume on your Business subscription. Attributable costs can include payment processing, payout, account and dispute costs. Stripe costs or credits received after an invoice closes are applied to a later billing period. The terms in your existing agreement continue to apply to payments taken under that agreement. Outstanding charges and credits still apply after cancellation or a change in fee method.

**7. Stripe Connect and merchant payments.** Stripe provides onboarding, processing and payouts under the applicable Stripe terms. Stripe attempts to debit the connected account for refunds and disputed direct charges. Stripe's processing and currency conversion fees are generally retained when a payment is refunded. Blawby's Standard application fee is retained on full and partial refunds and disputes. Separate fee billing reports the captured payment volume without reducing that volume for refunds or disputes. Stripe handles negative balances according to the account's Stripe agreement. Separate fee billing applies to how payment fees are collected. Confirm with your own adviser and bank that your account and payment arrangements meet the rules that apply to client funds.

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
