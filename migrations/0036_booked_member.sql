ALTER TABLE `bookings` ADD `assigned_member_id` text;
--> statement-breakpoint
-- This is the responsibility existing bookings showed when assignment became a booking fact.
UPDATE bookings AS b
SET assigned_member_id = c.assigned_member_id
FROM product_booking_configs c
JOIN products p ON p.id = c.product_id AND p.organization_id = c.organization_id
WHERE b.organization_id = c.organization_id AND b.product_id = c.product_id
  AND b.product_session_id IS NOT NULL AND c.assigned_member_id IS NOT NULL
  AND p.kind IN ('service', 'experience');
--> statement-breakpoint
CREATE TRIGGER bookings_assign_member AFTER INSERT ON bookings
WHEN NEW.product_session_id IS NOT NULL AND NEW.assigned_member_id IS NULL
BEGIN
  UPDATE bookings
  SET assigned_member_id = c.assigned_member_id
  FROM product_booking_configs c
  JOIN products p ON p.id = c.product_id AND p.organization_id = c.organization_id
  WHERE bookings.id = NEW.id AND bookings.organization_id = NEW.organization_id
    AND c.product_id = NEW.product_id AND c.organization_id = NEW.organization_id
    AND c.assigned_member_id IS NOT NULL AND p.kind IN ('service', 'experience');
END;
