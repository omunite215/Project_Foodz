-- F16: `foodz_readonly` cut down (contract §16.5, brief §4). Nothing connects as it, yet it read
-- every table by default, users and audit_logs included. Now it keeps CONNECT, USAGE on the
-- schema and three harmless functions, and nothing it is given later by default.

DO $$
DECLARE f record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_readonly') THEN RETURN; END IF;

  -- 1. Everything it was given, on everything that exists now (tables and views included).
  REVOKE ALL ON ALL TABLES IN SCHEMA public FROM foodz_readonly;
  REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM foodz_readonly;
  REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM foodz_readonly;

  -- 2. Nothing by default on what later migrations create (the access-control migration set it
  --    for current_user, the bootstrap for foodz_migrator: the same role in every environment).
  EXECUTE format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE SELECT ON TABLES FROM foodz_readonly',
    current_user);
  IF current_user <> 'foodz_migrator'
    AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_migrator')
    AND pg_has_role('foodz_migrator', 'USAGE') THEN
    ALTER DEFAULT PRIVILEGES FOR ROLE foodz_migrator IN SCHEMA public
      REVOKE SELECT ON TABLES FROM foodz_readonly;
  END IF;

  -- 3. Definer functions it could still run through PUBLIC: keep them for the app, take them
  --    from everyone else.
  FOR f IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prosecdef
      AND has_function_privilege('foodz_readonly', p.oid, 'EXECUTE')
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO foodz_app', f.sig);
    END IF;
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f.sig);
  END LOOP;

  -- 4. The curated grants: who is asking, nothing more.
  GRANT EXECUTE ON FUNCTION app_role(), app_is_demo(), app_user_id() TO foodz_readonly;
END
$$;
