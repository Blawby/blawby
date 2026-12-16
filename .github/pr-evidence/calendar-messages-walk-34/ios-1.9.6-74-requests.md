Released source: [contract/1.9.6-74](https://github.com/Blawby/blawby-ios-app/tree/contract/1.9.6-74), commit `d547aa8df4ca44f78f39d426580b2c80210d29d1`.

`MessagingTemplates.swift` → `AppModel.messageTemplates(productId:context:)` calls:

```http
GET {identityURL}/api/dashboard/message-templates?org={selected_workspace_slug}&limit=100&offset=0
```

There is no request body and no `kind` query. Subsequent pages use the returned `pagination.next_offset`; a listing's screen additionally sends `product_id`. `AppModel.stayQuery` adds `org`. `MessageTemplatePage` decodes `[AutomaticMessageListRow]`, whose `MessageTemplate.schedule` and `schedule_label` are non-null. This request must return only scheduled records; the server keeps that default. An explicit `kind=automatic` filter has the same result. The Quick replies document reads every saved message through the existing `path` document query, separately from this native response.

`AutomaticMessageEditor.perform(.save)` edits an existing record with:

```http
PUT {identityURL}/api/dashboard/message-templates/{template_id}?org={selected_workspace_slug}
Content-Type: application/json

{"title":"Arrival timing","body":"Your arrival details are ready.","schedule":{"trigger":"check_in","offset_days":-1,"local_time":"10:00","product_ids":["{selected_home}"]},"version":1}
```

`GuestMessageSchedule.encode(to:)` has no keys for `send_if_booked_late` or `channels`. It omits both; it does not send the flag as false. The retained stored values do not change the app's decoded schedule equality check. Explicit `false` disables catch-up. Explicit `channels: null` selects all channels; omission preserves a stored selection.

The same omitted-field edit was exercised against staging commit `9d700e37dea1a94dc9bc03f8c1af04d755d923de` using the existing Miniflare/D1 integration test and actual staging domain/schema source. D1 readback lost both `send_if_booked_late: true` and the stored channel filter. The assertion `an iOS edit must preserve omitted stored schedule fields` failed on staging, then passed with this PR's source. Explicit false and channel clearing also pass in that test. No deployed tenant was mutated and no local HTTP server was started.

There is no native Quick replies screen, request, encoder or decoder in this released tag: `SuggestedReplies.swift` → `MessagingSettingsView` links to Automatic messages, Upcoming and sent, and Blocked guests. The source contains no Quick replies route. Therefore an unscheduled record fed directly to the native automatic-message decoder is not a compatibility test; the former report doing that has been removed. The shared dashboard Quick replies document, scheduled row, schedule removal and edit are exercised through the Worker by the existing E2E journey. Native Quick replies list/edit verification cannot be performed for a feature absent from this release.

The Worker replay and 375 px evidence are captured by `tests/e2e/dashboard-layout.spec.ts` → `quick reply presets save and reload their canonical schedule`. Its artifacts include the entire native list response, the exact native PUT body and response, the shared Quick replies document, and the saved scheduled/unscheduled records. The extracted released Swift models decode the full native page and response; the exact released encoder output is compared with the replayed PUT body.

Verification completed against [the green Worker E2E run](https://github.com/Blawby/blawby/actions/runs/49837590835): the complete native page and PUT response decode with the exact released Swift models, and the exact released encoder output matches the replayed PUT body. The readback preserves the message text, timing, scope and stored late-booking flag. The native list contains the scheduled Quick replies record exactly once and no unscheduled records. [Machine-readable result](ios-1.9.6-74-decoding.json).
