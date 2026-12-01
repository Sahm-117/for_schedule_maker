import { supabase } from '../lib/supabase';
import { getSessionToken } from './supabase-api';

// Missed classes (FLOW_MAP rule 119): who missed the last two classes before the next one (week 3 on), and who moved
// to the next cohort automatically after missing three in a row, with undo for three days. Admins only; the database refuses everyone else.

export type AbsenceReviewPerson = {
  participantId: string;
  fullName: string;
  ageRange: string | null;
  groupName: string | null;
  supportName: string | null;
  isTeen: boolean;
};

export type AbsenceReviewMoveRow = { id: string; participantId: string; fullName: string; groupName: string | null; movedAt: string; undoUntil?: string };

/** A move to the next cohort by the missed-classes rule: automatic, or by an admin from the missed-classes card. */
export type NextCohortMove = { movedAt: string; automatic: boolean; movedByName: string | null; groupName: string | null };

export type AbsenceReviewState = {
  open: boolean;
  cohortId?: string;
  cohortName?: string;
  saturday?: string | null;
  /** The next class checked (week 3 on): absent at it and the two before means a move. */
  weekNumber?: number | null;
  /** When anyone also absent from that class moves automatically (its day, 4 pm Lagos). */
  moveAt?: string | null;
  done?: { at: string; by: string | null; automatic?: boolean; moved: number; kept: number } | null;
  people?: AbsenceReviewPerson[];
  undoable?: AbsenceReviewMoveRow[];
};

const fail = (message: string): never => {
  if (message.includes('SESSION_EXPIRED')) throw new Error('SESSION_EXPIRED');
  if (message.includes('NOT_ALLOWED')) throw new Error('Only admins can see missed classes.');
  throw new Error(message.replace(/^.*?ERROR:\s*/, '') || 'Something went wrong. Please try again.');
};

export const absenceReviewApi = {
  async state(): Promise<AbsenceReviewState> {
    const { data, error } = await supabase.rpc('absence_review_state', { p_token: getSessionToken() });
    if (error) fail(error.message);
    return (data ?? { open: false }) as AbsenceReviewState;
  },
  /** Their latest move to the next cohort by this rule that was not undone (null if none), for the profile. */
  async participantMove(participantId: string): Promise<NextCohortMove | null> {
    const { data, error } = await supabase.rpc('participant_next_cohort_move', { p_token: getSessionToken(), p_participant_id: participantId });
    if (error) fail(error.message);
    return (data ?? null) as NextCohortMove | null;
  },
  async undo(moveId: string): Promise<void> {
    const { error } = await supabase.rpc('absence_review_undo', { p_token: getSessionToken(), p_move_id: moveId });
    if (error) fail(error.message);
  },
};
