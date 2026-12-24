-- Blawby's own workspace is a website, a blog and a contact form. Stored as `service`, a law firm, it called the people who write to it clients.
UPDATE organization SET vertical = 'agency' WHERE theme_id = 'blawby-theme-v1' AND vertical = 'service';
