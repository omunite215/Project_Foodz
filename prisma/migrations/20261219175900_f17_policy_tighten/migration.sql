-- F17 security review L3: three policies tightened to what the app needs.

-- (a) Notices are written by the system and by real staff (support decisions), never by the
-- demo admin into a real person's inbox, and never by a customer into their own.
ALTER POLICY notifications_insert ON "notifications"
  WITH CHECK (app_role() = 'system' OR (app_is_support() AND NOT app_is_demo()));

-- (b) The demo accounts are read-only in the database: deleting a setting is a change too.
ALTER POLICY notification_settings_delete ON "notification_settings"
  USING ((user_id = app_user_id() AND NOT app_is_demo()) OR app_role() = 'system');

-- (c) The send log is the record of what was sent and why: only the system's purge removes it.
ALTER POLICY email_log_delete ON "email_log"
  USING (app_role() = 'system');
