UPDATE feedback SET status = '待处理' WHERE status IN ('待分诊', '待分配');
--> statement-breakpoint
UPDATE feedback_governance SET value = jsonb_set(value, '{status}', '"待处理"'::jsonb)
WHERE value->>'status' IN ('待分诊', '待分配');
--> statement-breakpoint
UPDATE feedback_governance SET value = jsonb_set(value, '{demands}', (
  SELECT COALESCE(jsonb_agg(
    CASE WHEN demand->>'status' IN ('待分诊', '待分配')
      THEN jsonb_set(demand, '{status}', '"待处理"'::jsonb)
      ELSE demand END
    ORDER BY ordinality
  ), '[]'::jsonb)
  FROM jsonb_array_elements(value->'demands') WITH ORDINALITY AS t(demand, ordinality)
))
WHERE jsonb_typeof(value->'demands') = 'array' AND EXISTS (
  SELECT 1 FROM jsonb_array_elements(value->'demands') demand
  WHERE demand->>'status' IN ('待分诊', '待分配')
);
--> statement-breakpoint
ALTER TABLE feedback ALTER COLUMN status SET DEFAULT '待处理';
