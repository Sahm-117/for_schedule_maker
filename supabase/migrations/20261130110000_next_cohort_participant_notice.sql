-- Tell participants when they move to the next cohort (owner request 2026-11-30, FLOW_MAP rules 119 and 141).
-- Until now only their support and the admins heard about a move; the person moved was never told.
-- 1. The missed-classes move (absence_streak_move, rule 119) now also messages everyone it moved, in their app and by
--    push (notify-users, type ABSENCE_WARNING like the warning before it). Otherwise unchanged from
--    20261122110000_three_misses_in_a_row.sql.
-- 2. A hand move with Adjust journey (a NEXT_COHORT ParticipantStageChange, rule 141) messages that person (trigger
--    participant_next_cohort_notice, type NEXT_COHORT_MOVE). Test participants are left out.
--
-- Rollback: re-run absence_streak_move from 20261122110000_three_misses_in_a_row.sql;
--   DROP TRIGGER participant_next_cohort_notice ON public."ParticipantStageChange";
--   DROP FUNCTION public.participant_next_cohort_notice();

CREATE OR REPLACE FUNCTION public.absence_streak_move(p_cohort_id uuid, p_week_id integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  c RECORD;
  s RECORD;
  v_week integer;
  v_weeks text;
  v_contact public."FollowUpContact";
  v_moved TEXT[] := '{}';
  v_moved_ids UUID[] := '{}';
  v_told JSONB := '[]'::jsonb;
  v_skipped JSONB := '[]'::jsonb;
BEGIN
  -- One run per cohort and week, even if two scheduled runs overlap.
  PERFORM 1 FROM public."Cohort" WHERE id = p_cohort_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public."AbsenceAutoRun" WHERE "cohortId" = p_cohort_id AND "weekId" = p_week_id) THEN
    RETURN jsonb_build_object('alreadyDone', TRUE);
  END IF;
  SELECT w."weekNumber" INTO v_week FROM public."Week" w WHERE w.id = p_week_id AND w."cohortId" = p_cohort_id;
  IF v_week IS NULL OR v_week < 3 THEN RETURN NULL; END IF;
  v_weeks := format('Week %s, Week %s and Week %s', v_week - 2, v_week - 1, v_week);

  FOR c IN SELECT * FROM public.absence_streak_candidates(p_cohort_id, v_week, 3) LOOP
    BEGIN
      v_contact := NULL;
      SELECT fc.* INTO v_contact FROM public."FollowUpContact" fc
      JOIN public."Participant" p ON p."followUpContactId" = fc.id WHERE p.id = c."participantId";

      INSERT INTO public."AbsenceReviewMove" ("cohortId", "participantId", "groupIds", "groupName", "supportId", "contactId",
        "prevContactStatus", "prevContactArchivedAt", "prevParticipantStatus", "movedById", "prevContact")
      VALUES (p_cohort_id, c."participantId", c."groupIds", c."groupName", c."supportId", v_contact.id,
        v_contact."registrationStatus", v_contact."archivedAt", 'ACTIVE', NULL,
        CASE WHEN v_contact.id IS NULL THEN NULL ELSE jsonb_build_object(
          'registrationStatus', v_contact."registrationStatus", 'archivedAt', v_contact."archivedAt",
          'messageStatus', v_contact."messageStatus", 'replyStatus', v_contact."replyStatus", 'callStatus', v_contact."callStatus",
          'nextAction', v_contact."nextAction", 'teenOnboardedHow', v_contact."teenOnboardedHow") END);

      DELETE FROM public."GroupParticipant" WHERE "participantId" = c."participantId" AND "groupId" = ANY (c."groupIds");
      UPDATE public."Participant" SET status = 'ARCHIVED', "updatedAt" = NOW() WHERE id = c."participantId";
      -- Teens keep their teen sign-up status; their Teen Support decides about the next cohort (rule 28).
      IF v_contact.id IS NOT NULL AND NOT (c."isTeenGroup" OR c."ageRange" = '10 - 17') THEN
        UPDATE public."FollowUpContact"
        -- The same fields as buildStatusPatch('NEXT_COHORT') in the app (rule 5).
        SET "registrationStatus" = 'NEXT_COHORT', "archivedAt" = NULL, "messageStatus" = 'NOT_SENT', "replyStatus" = 'NO_REPLY',
            "callStatus" = 'NOT_CALLED', "nextAction" = 'CLOSE', "teenOnboardedHow" = NULL, "statusChangedAt" = NOW(), "updatedAt" = NOW()
        WHERE id = v_contact.id;
      END IF;

      v_moved := v_moved || c."fullName";
      v_moved_ids := v_moved_ids || c."participantId";
      v_told := v_told || jsonb_build_object('supportId', c."supportId", 'who', c."fullName" || ' (' || COALESCE(c."groupName", 'no group') || ')');
    EXCEPTION WHEN OTHERS THEN
      v_skipped := v_skipped || jsonb_build_object('name', c."fullName", 'reason', regexp_replace(SQLERRM, '^[A-Z_]+: ', ''));
    END;
  END LOOP;

  INSERT INTO public."AbsenceAutoRun" ("cohortId", "weekId", "movedCount")
  VALUES (p_cohort_id, p_week_id, COALESCE(array_length(v_moved, 1), 0));

  -- Each support hears once, about all of theirs.
  FOR s IN SELECT t."supportId", string_agg(t.who, ', ' ORDER BY t.who) AS who
           FROM jsonb_to_recordset(v_told) AS t("supportId" UUID, who TEXT) WHERE t."supportId" IS NOT NULL GROUP BY t."supportId" LOOP
    PERFORM public.absence_review_notify(ARRAY[s."supportId"], 'Moved to next cohort',
      format('%s missed %s in a row, so they have moved to the next cohort automatically. If the register was wrong, an admin can undo it for three days.', s.who, v_weeks),
      '/support/participants');
  END LOOP;

  -- The people moved hear it themselves too (new 2026-11-30).
  PERFORM public.absence_notify_participants(v_moved_ids, 'You''ve moved to the next cohort',
    format('You missed %s in a row, so you''ve moved to the next FOF cohort, where you can start again. If you were in class and this is a mistake, speak to your support.', v_weeks),
    '/me');

  IF COALESCE(array_length(v_moved, 1), 0) > 0 OR jsonb_array_length(v_skipped) > 0 THEN
    PERFORM public.absence_review_notify(
      (SELECT array_agg(id) FROM public.module_viewers('participants') AS id),
      format('%s moved to next cohort', COALESCE(array_length(v_moved, 1), 0)),
      format('%s missed %s in a row and moved automatically.%s You can undo a move from Participants for three days.',
        CASE WHEN COALESCE(array_length(v_moved, 1), 0) = 1 THEN '1 person' ELSE COALESCE(array_length(v_moved, 1), 0) || ' people' END,
        v_weeks,
        CASE WHEN jsonb_array_length(v_skipped) > 0 THEN format(' Not moved, please archive by hand: %s.',
          (SELECT string_agg(x->>'name', ', ') FROM jsonb_array_elements(v_skipped) AS x)) ELSE '' END),
      '/participants');
  END IF;

  RETURN jsonb_build_object('week', v_week, 'moved', to_jsonb(v_moved), 'skipped', v_skipped);
END;
$function$;
REVOKE ALL ON FUNCTION public.absence_streak_move(uuid, integer) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.participant_next_cohort_notice()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_url TEXT;
  v_key TEXT;
BEGIN
  IF NEW.stage <> 'NEXT_COHORT' THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM public."Participant" WHERE id = NEW."participantId" AND "isTest" IS TRUE) THEN RETURN NEW; END IF;
  SELECT decrypted_secret INTO v_url FROM vault.decrypted_secrets WHERE name = 'project_url';
  SELECT decrypted_secret INTO v_key FROM vault.decrypted_secrets WHERE name = 'push_reminders_service_key';
  IF v_url IS NULL OR v_key IS NULL THEN RETURN NEW; END IF;
  PERFORM net.http_post(
    url := v_url || '/functions/v1/notify-users',
    headers := jsonb_build_object('Content-Type', 'application/json', 'apikey', v_key, 'Authorization', 'Bearer ' || v_key),
    body := jsonb_build_object('participantIds', jsonb_build_array(NEW."participantId"),
      'title', 'You''ve moved to the next cohort',
      'body', 'You''ve moved to the next FOF cohort, where you can start again. Speak to the FOF team if you have any questions.',
      'path', '/me', 'type', 'NEXT_COHORT_MOVE'),
    timeout_milliseconds := 25000);
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.participant_next_cohort_notice() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS participant_next_cohort_notice ON public."ParticipantStageChange";
CREATE TRIGGER participant_next_cohort_notice
AFTER INSERT ON public."ParticipantStageChange"
FOR EACH ROW EXECUTE FUNCTION public.participant_next_cohort_notice();
