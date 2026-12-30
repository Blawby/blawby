-- A host could not add a stay on nights another stay holds, even knowingly: this trigger refused
-- every app-owned night claim on a held night. The same refusal runs in each app write's own batch
-- (reconcileNightsQueries' assertion, the one writer of stay_nights), which an owner or admin may now
-- skip with overbooking: true. A stay on held nights is overbooked while the earlier stay holds them.
DROP TRIGGER `stay_nights_app_occupancy_insert`;
