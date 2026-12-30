-- An automatic post in a team conversation names who it is unread to in its payload's `to`.
-- The posts already written are addressed by the rule their writer now uses.
-- A cleaner's answer to a job: everyone else in the conversation.
UPDATE `messages` SET `payload_json` = json_set(`payload_json`, '$.to', json((SELECT json_group_array(seat.`user_id`) FROM `conversation_participants` seat
    JOIN `member` m ON m.`organizationId` = seat.`organization_id` AND m.`userId` = seat.`user_id`
   WHERE seat.`conversation_id` = `messages`.`conversation_id` AND seat.`role` = 'member' AND m.`id` IS NOT json_extract(`messages`.`payload_json`, '$.member_id'))))
 WHERE `author_kind` = 'blawby' AND `author_user_id` IS NULL AND json_type(`payload_json`, '$.to') IS NULL
   AND `conversation_id` IN (SELECT `id` FROM `conversations` WHERE `kind` = 'team')
   AND json_extract(`messages`.`payload_json`, '$.key') LIKE 'response:%';
--> statement-breakpoint
-- A warning that a job is at risk: the owners and admins.
UPDATE `messages` SET `payload_json` = json_set(`payload_json`, '$.to', json((SELECT json_group_array(seat.`user_id`) FROM `conversation_participants` seat
    JOIN `member` m ON m.`organizationId` = seat.`organization_id` AND m.`userId` = seat.`user_id`
   WHERE seat.`conversation_id` = `messages`.`conversation_id` AND seat.`role` = 'member' AND (instr(',' || replace(m.`role`, ' ', '') || ',', ',owner,') > 0 OR instr(',' || replace(m.`role`, ' ', '') || ',', ',admin,') > 0))))
 WHERE `author_kind` = 'blawby' AND `author_user_id` IS NULL AND json_type(`payload_json`, '$.to') IS NULL
   AND `conversation_id` IN (SELECT `id` FROM `conversations` WHERE `kind` = 'team')
   AND json_extract(`messages`.`payload_json`, '$.key') LIKE 'warning:%';
--> statement-breakpoint
-- A job, its reminders and its end: the cleaners in the conversation.
UPDATE `messages` SET `payload_json` = json_set(`payload_json`, '$.to', json((SELECT json_group_array(seat.`user_id`) FROM `conversation_participants` seat
    JOIN `member` m ON m.`organizationId` = seat.`organization_id` AND m.`userId` = seat.`user_id`
   WHERE seat.`conversation_id` = `messages`.`conversation_id` AND seat.`role` = 'member' AND NOT (instr(',' || replace(m.`role`, ' ', '') || ',', ',owner,') > 0 OR instr(',' || replace(m.`role`, ' ', '') || ',', ',admin,') > 0))))
 WHERE `author_kind` = 'blawby' AND `author_user_id` IS NULL AND json_type(`payload_json`, '$.to') IS NULL
   AND `conversation_id` IN (SELECT `id` FROM `conversations` WHERE `kind` = 'team')
   AND json_type(`payload_json`, '$.key') = 'text';
