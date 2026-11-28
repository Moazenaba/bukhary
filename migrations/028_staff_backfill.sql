-- Migration 028: everyone on a committee has a job in committee_staff (docs/PLAN_UNIFY_STAFF.md, phase 2).
--
-- Before this, the users screen and join-request approval put a person on a committee by the account's list of
-- committees only (app_users.assigned_committee_ids), so they were on the committee with no job: not an observer,
-- not in the observers list, not counted as busy on exam day. The server now writes a job for every such
-- assignment (phase 1); this gives the same to the ones made before.
--
-- It only adds. Nobody loses a committee they see: a person with any job row on a committee (even an ended one) is
-- left alone, and a person whose committee is not yet visible to members (draft, sent, observers open) keeps a job
-- that is told at activation, like every other job there.

-- 1) A committee head becomes the owner of a committee that has none (the longest-standing head first).
INSERT INTO committee_staff (id, committee_id, user_id, role, notified_at, assigned_by_name, created_at)
SELECT 'stf_' || md5(x.cid || ':' || x.uid || ':owner:028'), x.cid, x.uid, 'owner',
       CASE WHEN x.lifecycle IN ('active', 'observed', 'accredited', 'ceremony_done') THEN NOW() END, 'نقل البيانات', NOW()
FROM (
  SELECT DISTINCT ON (c.id) c.id AS cid, u.id AS uid, c.lifecycle
  FROM app_users u
  CROSS JOIN LATERAL jsonb_array_elements_text(u.assigned_committee_ids) AS a(cid)
  JOIN committees c ON c.id = a.cid
  WHERE u.role = 'committee_head' AND u.status = 'approved'
    AND NOT EXISTS (SELECT 1 FROM committee_staff s WHERE s.committee_id = c.id AND s.user_id = u.id)
    AND NOT EXISTS (SELECT 1 FROM committee_staff s WHERE s.committee_id = c.id AND s.role = 'owner' AND s.status = 'active')
  ORDER BY c.id, u.created_at ASC NULLS LAST, u.id
) x;

-- 2) Everyone else on a committee, with no job there: an observer.
INSERT INTO committee_staff (id, committee_id, user_id, role, notified_at, assigned_by_name, created_at)
SELECT 'stf_' || md5(c.id || ':' || u.id || ':observer:028'), c.id, u.id, 'observer',
       CASE WHEN c.lifecycle IN ('active', 'observed', 'accredited', 'ceremony_done') THEN NOW() END, 'نقل البيانات', NOW()
FROM app_users u
CROSS JOIN LATERAL jsonb_array_elements_text(u.assigned_committee_ids) AS a(cid)
JOIN committees c ON c.id = a.cid
WHERE u.role IN ('committee_head', 'sheikh') AND u.status = 'approved'
  AND NOT EXISTS (SELECT 1 FROM committee_staff s WHERE s.committee_id = c.id AND s.user_id = u.id);

-- 3) The account's list is derived from the jobs (what the server does after every change): the committees where
--    the person is owner or observer and that members may already see. Anyone whose list already says so is left
--    alone (a no-op for them); entries with no job row at all are kept (accounts not approved yet).
WITH derived AS (
  SELECT u.id,
    COALESCE((
      SELECT jsonb_agg(DISTINCT cid) FROM (
        SELECT x AS cid FROM jsonb_array_elements_text(u.assigned_committee_ids) AS x
        WHERE NOT EXISTS (SELECT 1 FROM committee_staff s WHERE s.user_id = u.id AND s.committee_id = x)
        UNION
        SELECT s.committee_id FROM committee_staff s JOIN committees c ON c.id = s.committee_id
        WHERE s.user_id = u.id AND s.status = 'active' AND s.role IN ('owner', 'observer')
          AND c.lifecycle IN ('active', 'observed', 'accredited', 'ceremony_done')
      ) t), '[]'::jsonb) AS ids
  FROM app_users u WHERE u.role IN ('committee_head', 'sheikh') AND u.status = 'approved'
)
UPDATE app_users u SET
  assigned_committee_ids = d.ids,
  assigned_committees = COALESCE((SELECT jsonb_agg(DISTINCT c.committee_number) FROM committees c WHERE d.ids ? c.id), '[]'::jsonb),
  updated_at = NOW()
FROM derived d
WHERE d.id = u.id
  AND ARRAY(SELECT jsonb_array_elements_text(u.assigned_committee_ids) ORDER BY 1)
      IS DISTINCT FROM ARRAY(SELECT jsonb_array_elements_text(d.ids) ORDER BY 1);
