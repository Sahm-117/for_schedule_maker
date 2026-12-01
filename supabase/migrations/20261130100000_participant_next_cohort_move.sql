-- Profile: say why someone is in the next cohort (owner request 2026-11-30, FLOW_MAP rules 119 and 141).
-- A move by the missed-classes rule (automatic, or by an admin from the missed-classes card) is kept only in the
-- locked AbsenceReviewMove, so the profile could not tell it had happened and just said "Withdrawn". This returns the
-- participant's latest move that was not undone: when, whether it was automatic, and who made it otherwise.
-- Admins only, read-only.
--
-- Rollback: DROP FUNCTION public.participant_next_cohort_move(text, uuid);

CREATE OR REPLACE FUNCTION public.participant_next_cohort_move(p_token text, p_participant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_admin public."User" := public.app_staff(p_token);
  v_move public."AbsenceReviewMove";
BEGIN
  IF v_admin.id IS NULL THEN RAISE EXCEPTION 'SESSION_EXPIRED'; END IF;
  IF v_admin.role <> 'ADMIN'::public."Role" THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  SELECT * INTO v_move FROM public."AbsenceReviewMove"
  WHERE "participantId" = p_participant_id AND "undoneAt" IS NULL
  ORDER BY "movedAt" DESC
  LIMIT 1;
  IF v_move.id IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'movedAt', v_move."movedAt",
    'automatic', v_move."movedById" IS NULL,
    'movedByName', (SELECT name FROM public."User" WHERE id = v_move."movedById"),
    'groupName', v_move."groupName");
END;
$function$;

REVOKE ALL ON FUNCTION public.participant_next_cohort_move(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.participant_next_cohort_move(text, uuid) TO anon, authenticated;
