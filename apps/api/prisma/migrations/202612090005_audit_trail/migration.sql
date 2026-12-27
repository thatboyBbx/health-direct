ALTER TABLE "AuditEvent" ADD COLUMN "actorName" TEXT, ADD COLUMN "actorEmail" TEXT, ADD COLUMN "details" JSONB;
CREATE INDEX "AuditEvent_action_createdAt_idx" ON "AuditEvent"("action", "createdAt");
CREATE INDEX "AuditEvent_actorId_createdAt_idx" ON "AuditEvent"("actorId", "createdAt");
CREATE FUNCTION prevent_audit_event_change() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'Audit records cannot be modified or deleted'; END; $$ LANGUAGE plpgsql;
CREATE TRIGGER audit_event_append_only BEFORE UPDATE OR DELETE ON "AuditEvent" FOR EACH ROW EXECUTE FUNCTION prevent_audit_event_change();
