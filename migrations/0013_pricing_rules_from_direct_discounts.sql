-- A home's discounts become Airbnb's pricing rules: the last-minute discount is a booking within 14 days, the
-- weekly one a stay of 7 nights and the monthly one a stay of 28, each the same percent off.
UPDATE `product_booking_configs`
SET `calendar_rules` = json_set(json_remove(`calendar_rules`, '$.direct_discounts'), '$.pricing_rules', (
  SELECT json_group_array(json(`rule`)) FROM (
    SELECT json_object('rule_type', 'BOOKED_WITHIN_AT_MOST_X_DAYS', 'threshold_one', 14, 'price_change', json_extract(`calendar_rules`, '$.direct_discounts.last_minute_percent')) AS `rule`
    WHERE json_extract(`calendar_rules`, '$.direct_discounts.last_minute_percent') IS NOT NULL
    UNION ALL
    SELECT json_object('rule_type', 'STAYED_AT_LEAST_X_DAYS', 'threshold_one', 7, 'price_change', json_extract(`calendar_rules`, '$.direct_discounts.weekly_percent'))
    WHERE json_extract(`calendar_rules`, '$.direct_discounts.weekly_percent') IS NOT NULL
    UNION ALL
    SELECT json_object('rule_type', 'STAYED_AT_LEAST_X_DAYS', 'threshold_one', 28, 'price_change', json_extract(`calendar_rules`, '$.direct_discounts.monthly_percent'))
    WHERE json_extract(`calendar_rules`, '$.direct_discounts.monthly_percent') IS NOT NULL
  )
))
WHERE json_extract(`calendar_rules`, '$.direct_discounts') IS NOT NULL;
