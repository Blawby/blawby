# Calendar settings and selected nights, 375 px

The app's own screens (before: origin/staging, after: claude/w24-calendar-settings) on Saltleaf sample documents. Editors and cancellation rows come from the real server functions; the settings index, selected-nights, day and home-setup documents are copied from theirs. Nothing here was read from a running server.

Each name has `-before.png` and `-after.png`, except those marked after only.

The Cancellations "before" is this branch as first shown, with the paragraph the owner asked to remove; every other "before" is staging.

| File | What the host sees changed |
|---|---|
| all-homes | The view menu and the filter are gone; Add, Settings and Search stay. |
| all-homes-one-home | A workspace with one home: All Homes with one row. |
| all-homes-desktop | The same at 1280 px. |
| all-homes-opened-at-a-home | After only: opened from a home's Calendar link, the grid starts at that home. |
| selected-nights, -unavailable, -several, -booked, -discounted, -mixed, -view-only, -light; each also as `-desktop` at 1280 px | Airbnb's panel of cards: the date as a pill beside Add stay (+) and Close, the Available card with ✕ and ✓, the price card, and Custom settings with +. One column at 375 px, two at 1280 px. The -unavailable, -several and -discounted names, and every `-desktop` but the first, are after only. The booked panel stands over sample nights that are not booked in the grid. |
| pricing, pricing-light | Weekend adjustment shows its percentage at the right, like Per night. |
| maximum-nights | The number stands centred and the longer-stays switch is a card under it. |
| advance-notice-instant-book, advance-notice-same-day-cutoff | An Instant Book home has "Allow requests inside the advance notice period". |
| availability-window-review-home | The request switch is a card. |
| availability | Gap nights, Last-minute window and Last-minute minimum are cards here. |
| gap-nights-from-calendar, last-minute-window-from-calendar, last-minute-minimum-from-calendar | After only: the listing's editors opened from Calendar settings. |
| cancellations, listing-cancellation | The policies with no paragraph under them. |
| setup-map-sharing | Home setup's location switch: the card is shorter. |
| all-homes-cleaner | After only, the running app in the E2E run: the same screen as a cleaner sees it, with the homes they are assigned to and each guest's first name. No prices, minimum nights, Add stay or Settings. |
| selected-nights-shared, -desktop | After only: a night blocked on another home says which one. |
| calendar-import-saved | After: the running app in the E2E run, after a real .ics link is added. The server's sentence and the new calendar stand over the emptied form, which shows no error. Before: the app's components on sample data. |
| calendar-import-list | After only: the sheet as it opens with a calendar connected. Connected calendars is over the form, with each calendar's name, when it was last read and Remove. The link and names are sample data. |
