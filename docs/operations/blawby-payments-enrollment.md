# Blawby Payments copy to publish

The dashboard, pricing comparison, Markdown pricing page and checkout carry the two fee methods from code. The pages below are edited in the platform CMS, so this copy takes effect when it is published there. Changing one business's fee method is in [Releases and outages](release-and-outage-prevention.md#changing-a-businesss-payment-fee-method).

## Terms of Service

Publish the [Blawby Payments terms block](2729/payment-terms.md) on the source-language Terms of Service page, replacing the block from an earlier version. Payment setup links to that section and stays closed until the version in `shared/billing-model.ts` is published.

## Privacy Policy

Add to **Payment and identity-verification information**:

> When a business sets up Blawby Payments, Blawby records the payment fee method it chose, the team member who accepted the Blawby Payments terms, the version they accepted and the time they accepted it. If the business later changes its fee method, Stripe opens a new connected account for it. Blawby keeps the identifiers of the earlier account and its transactions to handle refunds, disputes and outstanding fees. A card saved with the earlier account is not moved to the new one, so the customer is asked for a card again before a new agreement to charge it.

## Public pages

- **Homepage and booking pages.** Get booked. Get paid. Customers book and pay on your website. Manage bookings, refunds and payouts in Blawby.
- **Pricing introduction, and the question about extra fees.** 1.4% per payment, plus Stripe processing fees. By default, both fees are deducted from each payment. Separate monthly billing is available during setup.
- **Legal page.** Keep client funds intact. With Separate fee billing, client payments are received without deducting processing or platform fees from the original payment. Fees are billed separately each month. Refunds and disputes can still be debited from the account.
- **Legal page, "Are Blawby fees deducted from consultation payments?"** You choose during setup. Standard deducts Stripe's processing fees and Blawby's fee from each payment. Separate fee billing bills both on your Business subscription each month. Neither choice decides whether a payment is earned or which trust or operating account your firm should use.
