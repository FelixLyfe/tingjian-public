UPDATE themes AS theme
SET value = jsonb_set(
  jsonb_set(
    jsonb_set(theme.value, '{status}', '"处理中"'::jsonb),
    '{version}',
    to_jsonb(picked.next_version)
  ),
  '{audit}',
  COALESCE(theme.value->'audit', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
    'operationId', gen_random_uuid(),
    'actor', 'system',
    'at', (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint,
    'action', '关联改进项已在执行，主题转为处理中',
    'target', theme.id::text,
    'reason', '',
    'changes', jsonb_build_object('status', jsonb_build_array('已确认', '处理中')),
    'revision', 0,
    'version', picked.next_version
  ))
)
FROM (
  SELECT id, COALESCE((value->>'version')::int, 0) + 1 AS next_version
  FROM themes
  WHERE value->>'status' = '已确认'
    AND COALESCE(value->>'evidenceInsufficient', 'false') <> 'true'
    AND EXISTS (
      SELECT 1 FROM improvements
      WHERE improvements.space = themes.space
        AND COALESCE(improvements.value->>'evidenceInsufficient', 'false') <> 'true'
        AND improvements.value->>'status' IN ('执行中', '待验证', '已完成')
        AND jsonb_typeof(improvements.value->'themeIds') = 'array'
        AND improvements.value->'themeIds' ? themes.id::text
    )
) AS picked
WHERE theme.id = picked.id;
