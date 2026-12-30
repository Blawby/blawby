# Channex 429 on scheduled check-in replies (2026-12-30 17:00Z)

On production at 17:00Z on 2026-12-30, Channex answered two of four scheduled check-in replies `429 http_too_many_requests` with `retry_after` 2 s and 3 s. They were stored failed, so two guests did not get their check-in instructions. Channex's rate-limit contract ([docs](https://docs.channex.io/api-v.1-documentation/rate-limits), "Respect Retry-After") says to wait the `Retry-After` seconds before the next attempt. Our code ignored it: the fourth reply went to Channex about 0.3 s before the third reply's retry time and was refused too.

- `server/integrations/channex/client.ts`: a Channex 429 now carries its `Retry-After` seconds on `ChannexError.retryAfterSeconds`.
- `server/integrations/channex/messages.ts`: `sendChannexMessage` waits that many seconds after a 429 and posts the message (or the photo upload) once more. A 429 means Channex accepted nothing, so the second post cannot create a duplicate. The outbox sends one row at a time, so the next guest's reply also waits. A second 429, or a 429 without `Retry-After`, is still the visible failure it is today: the message is stored failed and the host gets a delivery task.
- No retry ledger, re-drive job or poll. Everything happens inside the one send operation.

### Cause, from data

- **Our own traffic was nowhere near a documented limit.** Workers logs for 16:50 to 17:10Z show only one production invocation that called Channex in that minute: one business's guest-inbox hub alarm (17:00:00, 23.1 s wall). The minute cron runs only business webhooks, and none exist. No Channex webhook arrived until 17:07, and no queue consumer ran until 17:03. In the alarm, each send makes two calls, one after the other: `GET /message_threads/:id`, then `POST /message_threads/:id/messages`. That is 8 calls in 22 s, with the POSTs at about +4.5, +10.9, +19.8 and +21.9 s (from the D1 message and delivery timestamps).
- **Channex's limits are per minute and far higher.** The live `RateLimit-Policy` headers allow 100 to 300 calls a minute per API key and 300 to 900 per account. A 2 to 3 s `retry_after` matches none of them. Channex therefore applied a short limit it does not document, or one that counts traffic we cannot see (for example other keys on the same account). The 429 body does not name the policy.
- **What is ours:** we disregarded the documented 429 contract, both for the refused reply and for the next one.

### What a guest and a host see

- Guest: when Channex asks for a few seconds, the check-in message arrives those seconds later, not never.
- Host: the message shows as sent and no "message delivery" task is opened. If Channex refuses again after the wait, the host sees the failed message and its delivery task, as today, and can Resend.

### The two failed messages

Read-only, on 2026-12-31: both rows are still `failed`, and both `message_delivery` tasks are open. Neither conversation has a host message after 17:00:23Z, either from Blawby or mirrored from Airbnb. Nothing was resent by this change.

### Release gate

This change moves the production-stability gate: scheduled guest messages must reach guests on the first production day after the cutover. It is needed because two automatic check-in messages were lost to a provider refusal that Channex documents as retryable after a stated wait.


No screenshots: no screen changed. Hosts see the existing sent and failed states.
