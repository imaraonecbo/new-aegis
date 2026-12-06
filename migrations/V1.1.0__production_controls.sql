CREATE TABLE IF NOT EXISTS system_controls (
    control_key VARCHAR(96) PRIMARY KEY,
    value_json JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO system_controls (control_key, value_json)
VALUES ('global_emergency_paused', '{"paused": false}'::jsonb)
ON CONFLICT (control_key) DO NOTHING;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (lower(email));

CREATE OR REPLACE FUNCTION aegis_reject_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'audit_logs is append-only';
END;
$$;

DROP TRIGGER IF EXISTS trg_aegis_audit_logs_append_only ON audit_logs;
CREATE TRIGGER trg_aegis_audit_logs_append_only
BEFORE UPDATE OR DELETE ON audit_logs
FOR EACH ROW EXECUTE FUNCTION aegis_reject_audit_log_mutation();
