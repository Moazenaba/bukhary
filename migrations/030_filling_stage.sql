-- «تمت التعبئة» (filling): a new stage between the announcement and the ceremony.
-- A committee whose ceremony is already done has done its filling too (no gap in the stage order).
UPDATE committees
SET stages = jsonb_set(
  stages,
  '{filling}',
  jsonb_build_object(
    'completed', true,
    'completedAt', stages -> 'ceremony' -> 'completedAt',
    'completedBy', stages -> 'ceremony' -> 'completedBy'
  )
)
WHERE COALESCE((stages -> 'ceremony' ->> 'completed')::boolean, false)
  AND NOT COALESCE((stages -> 'filling' ->> 'completed')::boolean, false);
