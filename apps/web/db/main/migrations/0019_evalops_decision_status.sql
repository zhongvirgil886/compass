-- Owner web/main. Feature 956. Extend report decisions for the Analysis Plane contract.
-- Up Migration
SET LOCAL lock_timeout = '2s';

ALTER TABLE web.evalops_report_revision
  DROP CONSTRAINT evalops_report_revision_recommendation_check,
  ADD CONSTRAINT evalops_report_revision_recommendation_check
    CHECK (recommendation IN ('PASS', 'REVIEW', 'BLOCK', 'INVALID', 'go', 'hold', 'no_go'));

-- Down Migration
ALTER TABLE web.evalops_report_revision
  DROP CONSTRAINT evalops_report_revision_recommendation_check,
  ADD CONSTRAINT evalops_report_revision_recommendation_check
    CHECK (recommendation IN ('go', 'hold', 'no_go'));
