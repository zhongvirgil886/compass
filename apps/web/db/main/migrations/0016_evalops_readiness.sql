-- Owner web/main. Feature 956. Preserve all published and reviewed content.
-- Up Migration
SET LOCAL lock_timeout = '2s';
ALTER TABLE web.evalops_set_member DROP CONSTRAINT evalops_set_member_check3;

CREATE TABLE web.evalops_family_usage (
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  set_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  family_id text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('exposed','validation','test','tuning')),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,workspace_id,membership_id,purpose),
  FOREIGN KEY (tenant_id,workspace_id,set_id,membership_id)
    REFERENCES web.evalops_set_member(tenant_id,workspace_id,set_id,membership_id)
);
CREATE INDEX evalops_family_usage_history ON web.evalops_family_usage(tenant_id,workspace_id,family_id);

INSERT INTO web.evalops_family_usage (tenant_id,workspace_id,set_id,membership_id,family_id,purpose)
SELECT tenant_id,workspace_id,set_id,membership_id,coalesce(family_id,case_id::text),'exposed'
FROM web.evalops_set_member WHERE exposure='exposed'
UNION
SELECT r.tenant_id,r.workspace_id,r.set_id,r.membership_id,coalesce(m.family_id,m.case_id::text),r.partition
FROM web.evalops_set_release_member r JOIN web.evalops_set_member m USING (tenant_id,workspace_id,set_id,membership_id);

GRANT SELECT,INSERT ON web.evalops_family_usage TO compass_web_runtime;
-- Down Migration
-- Restore a verified backup in a separate managed database.
