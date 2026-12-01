import Glyph from '../components/Glyph';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import SegmentedTabs from '../components/SegmentedTabs';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import Avatar from '../components/Avatar';
import PageHeader from '../components/PageHeader';
import AbsenceReviewCard from '../components/participants/AbsenceReviewCard';
import PageLoader from '../components/PageLoader';
import { useAuth } from '../hooks/useAuth';
import { usePermissions } from '../hooks/usePermissions';
import { useAppData } from '../context/AppDataContext';
import { participantsApi, practiceApi, groupsApi, usersApi, participantFlagsApi, participantPushApi, cohortsApi, settingsApi, profileFieldsApi, wrapUpApi, departmentReferralsApi, participantStageChangesApi } from '../services/api';
import { buildDashboardModel, type PeopleSummary } from '../components/dashboard/healthModel';
import { PERSON_HEALTH_LABEL, type PersonHealth } from '../utils/programmeRules';
import type { Participant, ParticipantAppInfo, Group, ParticipantFlag, ParticipantUpdate, RetakeMatch, User } from '../types';
import { appUseLine } from '../utils/appUse';
import NotOpenedTag from '../components/participants/NotOpenedTag';
import RetakingChip, { RetakeMarkModal } from '../components/participants/RetakingChip';
import ModalShell from '../components/followups/ModalShell';
import AppOverflowMenu from '../components/AppOverflowMenu';
import AdjustJourneyModal from '../components/participants/AdjustJourneyModal';
import { nextCohortApi } from '../services/nextCohort';
import { JOURNEY_STAGES } from '../utils/participantJourney';
import AppSelect from '../components/AppSelect';
import FilterBar, { describeFilters, type FilterGroup, type FilterValues } from '../components/filters/FilterBar';
import AppMultiSelect from '../components/AppMultiSelect';
import BirthDateSelect from '../components/BirthDateSelect';
import ConfirmationModal from '../components/ConfirmationModal';
import ConfirmReachModal from '../components/ConfirmReachModal';
import { useToast } from '../components/Toast';
import { REGISTRATION_STATUS_META, isOnTeenPath } from '../utils/followUps';
import GroupPickList from '../components/groups/GroupPickList';
import TeenMoveModal from '../components/groups/TeenMoveModal';
import { genderAgeLabel, genderFits, groupGenders } from '../utils/groupGender';
import { isTeenAgeRange, normaliseAgeRange, normaliseGender } from '../utils/groupingRules';
import ProfileCompletionCard from '../components/dashboard/ProfileCompletionCard';
import HealthReasonModal from '../components/participants/HealthReasonModal';
import { buildMissDetails, type MissDetail } from '../utils/participantHealthReason';
import { buildClassRecords, type ClassRecord } from '../utils/participantClassDots';
import ClassDots, { ClassDotsLegend } from '../components/participants/ClassDots';
import ParticipantSidePanel from '../components/participants/ParticipantSidePanel';
import { isTeenParticipant } from '../utils/profileCompletionSummary';
import ParticipantsExportPopup from '../components/participants/ParticipantsExportPopup';
import {
  parseBulkPaste,
  parseRegistrationCsv,
  buildExistingPhoneSet,
  type ParsedContactRow,
  type ParsedRegistrationRow,
  type SkippedImportRow,
} from '../utils/contactImport';
import Spinner from '../components/Spinner';
import { sortByText } from '../utils/sort';
import { pickableUsers } from '../utils/testUsers';
import { reconcileById } from '../utils/reconcile';
import { normalizeToIntlPhone } from '../utils/phone';
import { ageRangeFromDate, roleLabels } from '../utils/people';
import { AGE_RANGE_OPTIONS, GENDER_OPTIONS, toSelectOptions } from '../constants/departments';
import { departmentOptions, useChurchDepartments } from '../hooks/useChurchDepartments';
import LoginDetailsCard from '../components/participants/LoginDetailsCard';
import RequestInfoModal from '../components/participants/RequestInfoModal';

// Sign-up statuses of people who are not joining this cohort; "Hide no response and next cohort" leaves them out.
const NOT_JOINING_STATUSES = new Set<string>(['NO_RESPONSE', 'NEXT_COHORT']);

// One-tap filters above the search box. Tap one to use it, tap it again to clear it. These two exist only as chips;
// the other chips (Never signed in, Alerts off, Profile incomplete) are shortcuts that set the same choices as the Filters sheet.
type QuickFilter = 'missedLast' | 'missedTwo';
const QUICK_LABEL: Record<QuickFilter, string> = { missedLast: 'Missed last class', missedTwo: 'Missed 2+ in a row' };
// Chips that set a Filters-sheet choice (single source of truth: the sheet's own values).
const FILTER_SHORTCUTS = [
  { key: 'neverSignedIn', label: 'Never signed in', group: 'login', choice: 'out' },
  { key: 'alertsOff', label: 'Alerts off', group: 'alerts', choice: 'noalerts' },
  { key: 'profileIncomplete', label: 'Profile incomplete', group: 'profile', choice: 'incomplete' },
] as const;

// ── Helpers ───────────────────────────────────────────────────────────────────

// ── Add/Edit Modal ────────────────────────────────────────────────────────────

interface ParticipantModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** `crossed` says an edit moved them across the teen line, so the list should be read again (their group and follow-up changed too). */
  onSaved: (p: Participant, crossed?: 'teen' | 'adult' | null) => void;
  cohortId: string;
  existing?: Participant | null;
  /** Everyone who can be picked as a teen's guardian from the users side (supports and admins). */
  users: User[];
}

// CSV registrationDate arrives as "YYYY-MM-DD HH:mm:ss" (or ISO); a date input
// needs "YYYY-MM-DD". Normalise either to the date part for display/editing.
const toDateInput = (value?: string | null): string => {
  if (!value) return '';
  const datePart = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(datePart) ? datePart : '';
};

const ParticipantModal: React.FC<ParticipantModalProps> = ({ isOpen, onClose, onSaved, cohortId, existing, users }) => {
  const churchDepartments = useChurchDepartments();
  const toast = useToast();
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [email, setEmail] = useState('');
  const [gender, setGender] = useState('');
  const [ageRange, setAgeRange] = useState('');
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [departments, setDepartments] = useState<string[]>([]);
  const [registrationDate, setRegistrationDate] = useState('');
  const [smartRequest, setSmartRequest] = useState('');
  // Add only: "Next cohort" adds them and moves them straight on (rule 141).
  const [journey, setJourney] = useState<'THIS_COHORT' | 'NEXT_COHORT'>('THIS_COHORT');
  const [journeyReason, setJourneyReason] = useState('');
  const { user } = useAuth();
  // A teen's guardian picked from people already in the system: "user:<id>" or "participant:<id>".
  const [guardian, setGuardian] = useState('');
  const [guardianPeople, setGuardianPeople] = useState<Array<{ id: string; fullName: string; phone: string | null; cohortName: string | null; isTest: boolean; archived: boolean }> | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (isOpen) {
      setFullName(existing?.fullName ?? '');
      setPhone(existing?.phone ?? '');
      setNotes(existing?.notes ?? '');
      setEmail(existing?.email ?? '');
      setGender(existing?.gender ?? '');
      setAgeRange(existing?.ageRange ?? '');
      setDateOfBirth(toDateInput(existing?.dateOfBirth));
      setDepartments(existing?.departments ?? []);
      setRegistrationDate(toDateInput(existing?.registrationDate));
      setSmartRequest(existing?.smartRequest ?? '');
      setJourney('THIS_COHORT');
      setJourneyReason('');
      setGuardian(existing?.guardianUserId ? `user:${existing.guardianUserId}` : existing?.guardianParticipantId ? `participant:${existing.guardianParticipantId}` : '');
      setDetailsOpen(false);
      setErr('');
    }
  }, [isOpen, existing]);

  // A believable date of birth (age 5 to 100) sets the age range, and the database puts it back after any edit, so the
  // box locks. A day-and-month-only birthday (placeholder year) gives no age, so the age range stays editable.
  const ageFromDob = !!ageRangeFromDate(dateOfBirth);
  const teenRange = isTeenAgeRange(ageRange);

  // Participants (any cohort) are read once, when a teen age range first needs the guardian list.
  useEffect(() => {
    if (!isOpen || !teenRange || guardianPeople) return;
    let cancelled = false;
    participantsApi.getNames().then(({ people }) => { if (!cancelled) setGuardianPeople(people); }).catch(() => { if (!cancelled) setGuardianPeople([]); });
    return () => { cancelled = true; };
  }, [isOpen, teenRange, guardianPeople]);

  const guardianOptions = useMemo(() => {
    const staff = pickableUsers(users, { keepIds: [existing?.guardianUserId] })
      .filter((u) => u.isActive !== false || u.id === existing?.guardianUserId)
      .map((u) => ({ value: `user:${u.id}`, label: u.name, meta: roleLabels(u) || undefined, group: 'Supports, admins & team' }));
    // A guardian who has since been switched off is not in the list of active users: keep them shown.
    if (existing?.guardianUserId && !staff.some((o) => o.value === `user:${existing.guardianUserId}`)) {
      staff.push({ value: `user:${existing.guardianUserId}`, label: 'Current guardian (account switched off)', meta: undefined, group: 'Supports, admins & team' });
    }
    // Archived participants are listed only when they are already this teen's guardian.
    const people = (guardianPeople ?? [])
      .filter((p) => p.id !== existing?.id && ((!p.isTest && !p.archived) || p.id === existing?.guardianParticipantId))
      .map((p) => ({ value: `participant:${p.id}`, label: p.fullName, meta: [p.cohortName, p.archived ? 'archived' : null].filter(Boolean).join(' · ') || undefined, group: 'Participants' }));
    return [{ value: '', label: 'No guardian picked' }, ...sortByText(staff, (o) => o.label), ...people];
  }, [users, guardianPeople, existing]);

  // A teen's login is their guardian's number (FLOW_MAP rule 67): with a guardian picked and no number typed, use theirs.
  const pickedGuardianPhone = useMemo(() => {
    if (!teenRange || !guardian) return null;
    if (guardian.startsWith('user:')) return users.find((u) => u.id === guardian.slice(5))?.phone?.trim() || null;
    return guardianPeople?.find((p) => p.id === guardian.slice(12))?.phone?.trim() || null;
  }, [teenRange, guardian, users, guardianPeople]);

  const handleSave = async () => {
    if (!fullName.trim()) { setErr('Name is required'); return; }
    if (!existing && journey === 'NEXT_COHORT' && !journeyReason.trim()) { setErr('Give a reason for moving them to the next cohort'); return; }
    if (teenRange && guardian && !phone.trim() && !pickedGuardianPhone) {
      setErr('Their guardian has no phone number in the app. Type the guardian’s number in Phone.');
      return;
    }
    const savedPhone = phone.trim() || (teenRange ? pickedGuardianPhone : null) || null;
    setSaving(true);
    setErr('');
    const details = {
      email: email.trim() || null,
      gender: gender || null,
      ageRange: ageRange || null,
      dateOfBirth: dateOfBirth || null,
      departments,
      registrationDate: registrationDate || null,
      smartRequest: smartRequest.trim() || null,
      // Only a teen keeps a guardian link.
      guardianUserId: teenRange && guardian.startsWith('user:') ? guardian.slice(5) : null,
      guardianParticipantId: teenRange && guardian.startsWith('participant:') ? guardian.slice(12) : null,
      // The guardian's number on file, unless one is already there.
      ...(teenRange && pickedGuardianPhone && !existing?.guardianPhone ? { guardianPhone: pickedGuardianPhone } : {}),
    };
    try {
      let result: Participant;
      if (existing) {
        ({ participant: result } = await participantsApi.update(existing.id, {
          fullName: fullName.trim(),
          phone: savedPhone,
          notes: notes.trim() || null,
          ...details,
        }));
      } else {
        ({ participant: result } = await participantsApi.create({
          fullName: fullName.trim(),
          phone: savedPhone,
          cohortId,
          notes: notes.trim() || null,
          source: 'MANUAL',
          ...details,
        }));
      }
      // Someone saved with a teen age range but not yet on the teen path (added from this form, or added before this
      // existed) goes on it now, so a Teen Support can take them. A failure leaves them saved as they are.
      if (isTeenAgeRange(result.ageRange) && !isOnTeenPath(result)) {
        try {
          await participantsApi.teenSetup(result.id);
          const { participant: fresh } = await participantsApi.getById(result.id);
          if (fresh) result = fresh;
        } catch { /* they show under "Not in a group" until an admin sets them up */ }
      }
      if (!existing && journey === 'NEXT_COHORT' && user) {
        try {
          await nextCohortApi.move(result, journeyReason.trim(), user.id);
          result = { ...result, status: 'ARCHIVED' };
          toast({ message: `${result.fullName} was added and moved to the next cohort.` });
        } catch (moveErr) {
          toast({ message: `${result.fullName} was added, but not moved to the next cohort: ${moveErr instanceof Error ? moveErr.message : 'try Adjust journey'}` });
        }
      }
      // An edit across the teen line also moves the person (teen handling, their group, their follow-up): say so.
      let crossed: 'teen' | 'adult' | null = null;
      // Read the saved age range: a date of birth may have set it in the database.
      if (existing && result.ageRange && normaliseAgeRange(existing.ageRange) !== normaliseAgeRange(result.ageRange)) {
        const wasTeen = isTeenAgeRange(existing.ageRange);
        const isTeen = isTeenAgeRange(result.ageRange);
        if (!wasTeen && isTeen) crossed = 'teen';
        else if (wasTeen && !isTeen) crossed = 'adult';
      }
      if (crossed === 'teen') toast({ message: `${result.fullName} is now a teen. While teen handling is on, they leave any adult group and go to a same-gender Teen Support.` });
      if (crossed === 'adult') toast({ message: `${result.fullName} is now an adult. If they were with a Teen Support, they go back to the usual follow-up.` });
      onSaved(result, crossed);
      onClose();
    } catch (e: any) {
      const raw = e?.message || '';
      const isDupPhone = e?.code === '23505' || /duplicate key|uniq_participant_phone/i.test(raw);
      setErr(isDupPhone ? 'A participant with this name and phone number already exists.' : (raw || 'Failed to save'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell
      isOpen={isOpen}
      onClose={onClose}
      title={existing ? 'Edit Participant' : 'Add Participant'}
      footer={
        <>
          <button type="button" onClick={onClose} className="rounded-2xl bg-gray-100 px-5 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-200 active:scale-95">Cancel</button>
          <button type="button" onClick={() => void handleSave()} disabled={saving} className="rounded-2xl bg-primary px-5 py-2.5 text-sm font-semibold text-white active:scale-95 disabled:opacity-60">
            {saving ? (<span className="inline-flex items-center gap-1.5"><Spinner className="h-3.5 w-3.5" />Saving…</span>) : 'Save'}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {err && <p className="rounded-xl bg-red-50 px-4 py-2.5 text-sm text-red-600">{err}</p>}
        <div>
          <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-gray-500">Full name *</label>
          <input
            type="text"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            className="w-full rounded-xl border border-gray-200 px-3.5 py-2.5 text-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            placeholder="e.g. Adaeze Obi"
          />
        </div>
        <div>
          <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-gray-500">Phone (WhatsApp)</label>
          <input
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            className="w-full rounded-xl border border-gray-200 px-3.5 py-2.5 text-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            placeholder="e.g. 08012345678"
          />
          {teenRange && guardian && !phone.trim() && (
            <p className="mt-1 text-xs text-gray-500">{pickedGuardianPhone ? `Left empty, their guardian’s number (${pickedGuardianPhone}) is used. The guardian signs in with it and picks who is using the app.` : 'Their guardian has no number in the app, so type the guardian’s number here.'}</p>
          )}
        </div>
        <div>
          <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-gray-500">Notes</label>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
            className="w-full rounded-xl border border-gray-200 px-3.5 py-2.5 text-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
          />
        </div>
        {!existing && (
          <div className="flex flex-col gap-2">
            <AppSelect
              label="Journey"
              value={journey}
              onChange={(v) => setJourney(v as 'THIS_COHORT' | 'NEXT_COHORT')}
              options={[{ value: 'THIS_COHORT', label: 'This cohort' }, { value: 'NEXT_COHORT', label: 'Next cohort', meta: 'Added, then taken off this cohort' }]}
              placeholder="Choose"
            />
            {journey === 'NEXT_COHORT' && (
              <input
                type="text"
                value={journeyReason}
                onChange={(e) => setJourneyReason(e.target.value)}
                placeholder="Reason *"
                className="w-full rounded-xl border border-gray-200 px-3.5 py-2.5 text-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
              />
            )}
          </div>
        )}

        {/* Registration details — collapsed by default */}
        <div className="rounded-xl border border-gray-100">
          <button
            type="button"
            onClick={() => setDetailsOpen((v) => !v)}
            className="flex w-full items-center justify-between px-3.5 py-2.5 text-sm font-semibold text-gray-700"
          >
            <span>More details {departments.length || email || gender || ageRange || dateOfBirth || registrationDate || smartRequest ? <span className="ml-1 text-xs font-normal text-primary">· added</span> : <span className="ml-1 text-xs font-normal text-gray-400">(optional)</span>}</span>
            <svg className={`h-4 w-4 text-gray-400 transition-transform ${detailsOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="m19 9-7 7-7-7" />
            </svg>
          </button>

          {detailsOpen && (
            <div className="flex flex-col gap-4 border-t border-gray-100 px-3.5 py-4">
              <div>
                <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-gray-500">Email</label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full rounded-xl border border-gray-200 px-3.5 py-2.5 text-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                  placeholder="e.g. adaeze@example.com"
                />
              </div>
              <div>
                <AppSelect
                  label="Gender"
                  value={gender}
                  onChange={setGender}
                  options={[{ value: '', label: 'Not specified' }, ...toSelectOptions(GENDER_OPTIONS)]}
                  placeholder="Select gender"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-gray-500">Date of birth</label>
                <BirthDateSelect
                  value={dateOfBirth}
                  onChange={(iso) => { setDateOfBirth(iso); const derived = ageRangeFromDate(iso); if (derived) setAgeRange(derived); }}
                />
                {dateOfBirth && !ageFromDob && <p className="mt-1 text-xs text-gray-500">This birthday has no real year, so it doesn't set their age range.</p>}
                {dateOfBirth && <button type="button" onClick={() => setDateOfBirth('')} className="mt-1 block text-xs font-semibold text-primary">Clear date of birth</button>}
              </div>
              <div>
                <AppSelect
                  label="Age range"
                  value={ageRange}
                  onChange={setAgeRange}
                  options={[{ value: '', label: 'Not specified' }, ...toSelectOptions(AGE_RANGE_OPTIONS)]}
                  placeholder="Select age range"
                  disabled={ageFromDob}
                />
                {ageFromDob && <p className="mt-1 text-xs text-gray-500">Worked out from their date of birth. To change it, change the date of birth.</p>}
                {!ageFromDob && existing && <p className="mt-1 text-xs text-gray-500">Switching between teen (10 - 17) and adult also moves them (group, Teen Support and follow-up) when they are in the current cohort and teen handling is on.</p>}
              </div>
              {teenRange && (
                <div>
                  <AppSelect
                    label="Guardian"
                    value={guardian}
                    onChange={setGuardian}
                    options={guardianOptions}
                    placeholder="Search supports, admins or participants"
                    loading={!guardianPeople}
                  />
                  <p className="mt-1 text-xs text-gray-500">Pick their parent or guardian if they are already in the app.</p>
                </div>
              )}
              <div>
                <AppMultiSelect
                  label="Department(s)"
                  values={departments}
                  onChange={setDepartments}
                  options={departmentOptions(churchDepartments, departments)}
                  placeholder="Select departments"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-gray-500">Registration date</label>
                <input
                  type="date"
                  value={registrationDate}
                  onChange={(e) => setRegistrationDate(e.target.value)}
                  className="w-full rounded-xl border border-gray-200 px-3.5 py-2.5 text-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-gray-500">SMART request</label>
                <textarea
                  value={smartRequest}
                  onChange={(e) => setSmartRequest(e.target.value)}
                  rows={3}
                  className="w-full rounded-xl border border-gray-200 px-3.5 py-2.5 text-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                  placeholder="Their SMART goal / prayer request"
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </ModalShell>
  );
};

// ── Import Modal ──────────────────────────────────────────────────────────────

interface ImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImported: (ps: Participant[]) => void;
  onUpserted: (created: Participant[], updated: Participant[]) => void;
  cohortId: string;
  existingParticipants: Participant[];
}

type ImportTab = 'paste' | 'csv';
type CsvPreviewFilter = 'new' | 'update' | 'skipped';

type CsvPreviewItem = {
  row: ParsedRegistrationRow;
  kind: 'new' | 'update' | 'nothing-to-fill';
  existing?: Participant;
  fillFields: string[];
};

// Decide create-vs-fill for each parsed CSV row against existing participants —
// mirrors importWithEnrich so the preview counts are accurate before import.
const splitRegistrationRows = (rows: ParsedRegistrationRow[], existing: Participant[]) => {
  const byPhone = new Map<string, Participant>();
  for (const p of existing) {
    const intl = normalizeToIntlPhone(p.phone);
    if (intl && !byPhone.has(intl)) byPhone.set(intl, p);
  }
  const isEmpty = (v: unknown) =>
    v === null || v === undefined || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);
  const newRows: CsvPreviewItem[] = [];
  const updateRows: CsvPreviewItem[] = [];
  const nothingToFillRows: CsvPreviewItem[] = [];
  const fieldChecks: Array<[keyof ParsedRegistrationRow, keyof Participant, string]> = [
    ['email', 'email', 'Email'],
    ['gender', 'gender', 'Gender'],
    ['ageRange', 'ageRange', 'Age range'],
    ['departments', 'departments', 'Department(s)'],
    ['registrationDate', 'registrationDate', 'Registration date'],
    ['smartRequest', 'smartRequest', 'SMART request'],
  ];

  for (const r of rows) {
    const intl = normalizeToIntlPhone(r.phone);
    const match = intl ? byPhone.get(intl) : undefined;
    if (!match) {
      newRows.push({ row: r, kind: 'new', fillFields: [] });
      continue;
    }
    const fillFields = fieldChecks
      .filter(([csvKey, participantKey]) => isEmpty(match[participantKey]) && !isEmpty(r[csvKey]))
      .map(([, , label]) => label);
    if (fillFields.length > 0) {
      updateRows.push({ row: r, kind: 'update', existing: match, fillFields });
    } else {
      nothingToFillRows.push({ row: r, kind: 'nothing-to-fill', existing: match, fillFields: [] });
    }
  }
  return {
    toCreate: newRows.length,
    toUpdate: updateRows.length,
    nothingToFill: nothingToFillRows.length,
    newRows,
    updateRows,
    nothingToFillRows,
  };
};

const ImportModal: React.FC<ImportModalProps> = ({ isOpen, onClose, onImported, onUpserted, cohortId, existingParticipants }) => {
  const [tab, setTab] = useState<ImportTab>('paste');
  const [pasteText, setPasteText] = useState('');
  const [preview, setPreview] = useState<{ rows: ParsedContactRow[]; skipped: number; duplicates: number } | null>(null);
  const [csvRows, setCsvRows] = useState<ParsedRegistrationRow[] | null>(null);
  const [csvSkipped, setCsvSkipped] = useState(0);
  const [csvSkippedRows, setCsvSkippedRows] = useState<SkippedImportRow[]>([]);
  const [csvPreviewFilter, setCsvPreviewFilter] = useState<CsvPreviewFilter>('new');
  const [csvIncludeNew, setCsvIncludeNew] = useState(true);
  const [csvIncludeUpdates, setCsvIncludeUpdates] = useState(true);
  const [fileName, setFileName] = useState('');
  const [importing, setImporting] = useState(false);
  const [err, setErr] = useState('');

  const existingPhones = useMemo(
    () => buildExistingPhoneSet(existingParticipants.map((p) => p.phone)),
    [existingParticipants]
  );

  const csvSplit = useMemo(
    () => (csvRows ? splitRegistrationRows(csvRows, existingParticipants) : null),
    [csvRows, existingParticipants]
  );

  const handleClose = () => {
    setTab('paste'); setPasteText(''); setPreview(null);
    setCsvRows(null); setCsvSkipped(0); setCsvSkippedRows([]); setCsvPreviewFilter('new');
    setCsvIncludeNew(true); setCsvIncludeUpdates(true); setFileName(''); setErr(''); onClose();
  };

  const handlePreview = () => {
    setPreview(parseBulkPaste(pasteText, existingPhones));
    setErr('');
  };

  const handleFile = (file: File | null) => {
    if (!file) return;
    setFileName(file.name);
    setErr('');
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = parseRegistrationCsv(String(reader.result || ''));
      setCsvRows(parsed.rows);
      setCsvSkipped(parsed.skipped);
      setCsvSkippedRows(parsed.skippedRows ?? []);
      setCsvPreviewFilter(parsed.rows.length > 0 ? 'new' : 'skipped');
      setCsvIncludeNew(true);
      setCsvIncludeUpdates(true);
      setErr(parsed.error || '');
    };
    reader.readAsText(file);
  };

  const handlePasteImport = async () => {
    if (!preview || preview.rows.length === 0) return;
    setImporting(true);
    setErr('');
    try {
      const { participants } = await participantsApi.createMany(
        preview.rows.map((r) => ({ fullName: r.fullName, phone: r.phone || null, cohortId, source: r.source ?? 'IMPORT' }))
      );
      onImported(participants);
      handleClose();
    } catch (e: any) {
      setErr(e.message || 'Import failed');
    } finally {
      setImporting(false);
    }
  };

  const handleCsvImport = async () => {
    if (!csvRowsForImport || csvRowsForImport.length === 0) return;
    setImporting(true);
    setErr('');
    try {
      const { created, updated } = await participantsApi.importWithEnrich(
        csvRowsForImport.map((r) => ({
          fullName: r.fullName,
          phone: r.phone || null,
          email: r.email ?? null,
          gender: r.gender ?? null,
          ageRange: r.ageRange ?? null,
          departments: r.departments,
          registrationDate: r.registrationDate ?? null,
          smartRequest: r.smartRequest ?? null,
        })),
        cohortId,
        existingParticipants,
      );
      onUpserted(created, updated);
      handleClose();
    } catch (e: any) {
      setErr(e.message || 'Import failed');
    } finally {
      setImporting(false);
    }
  };

  const csvRowsForImport = csvSplit
    ? [
        ...(csvIncludeNew ? csvSplit.newRows.map((item) => item.row) : []),
        ...(csvIncludeUpdates ? csvSplit.updateRows.map((item) => item.row) : []),
      ]
    : [];
  const canImport = tab === 'paste' ? !!preview && preview.rows.length > 0 : csvRowsForImport.length > 0;
  const doImport = tab === 'paste' ? handlePasteImport : handleCsvImport;
  const importLabel = tab === 'paste'
    ? `Import ${preview?.rows.length ?? 0} participants`
    : `Import ${csvRowsForImport.length} participants`;
  const activeCsvItems = csvSplit
    ? csvPreviewFilter === 'new'
      ? csvSplit.newRows
      : csvPreviewFilter === 'update'
        ? csvSplit.updateRows
        : csvSplit.nothingToFillRows
    : [];
  const activeCsvSkippedRows = csvPreviewFilter === 'skipped' ? csvSkippedRows : [];
  const activeCsvEmptyMessage = csvPreviewFilter === 'new'
    ? 'No new participants in this file.'
    : csvPreviewFilter === 'update'
      ? 'No existing participants have empty fields to fill.'
      : 'No skipped or unparseable rows.';
  const csvPillClass = (active: boolean, tone: 'new' | 'update' | 'skipped') => {
    const styles = {
      new: active ? 'bg-emerald-600 text-white' : 'bg-emerald-100/80 text-emerald-700 hover:bg-emerald-200/80',
      update: active ? 'bg-sky-600 text-white' : 'bg-sky-100/80 text-sky-700 hover:bg-sky-200/80',
      skipped: active ? 'bg-slate-700 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200',
    };
    return `rounded-full px-2.5 py-1 font-semibold transition ${styles[tone]}`;
  };
  const csvActionClass = (enabled: boolean, tone: 'new' | 'update') => {
    const styles = {
      new: enabled ? 'border-emerald-300 bg-emerald-50 text-emerald-700' : 'border-gray-200 bg-white text-gray-400',
      update: enabled ? 'border-sky-300 bg-sky-50 text-sky-700' : 'border-gray-200 bg-white text-gray-400',
    };
    return `inline-flex items-center gap-2 rounded-2xl border px-3 py-2 text-xs font-semibold transition hover:bg-white ${styles[tone]}`;
  };

  return (
    <ModalShell
      isOpen={isOpen}
      onClose={handleClose}
      title="Import Participants"
      subtitle={tab === 'paste' ? 'Paste names and numbers — one per line' : 'Upload a registration CSV (name, phone & details)'}
      wide
      footer={
        canImport
          ? <>
              <button type="button" onClick={handleClose} className="rounded-2xl bg-gray-100 px-5 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-200">Cancel</button>
              <button type="button" onClick={() => void doImport()} disabled={importing} className="rounded-2xl bg-primary px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-60">
                {importing ? (<span className="inline-flex items-center gap-1.5"><Spinner className="h-3.5 w-3.5" />Importing…</span>) : importLabel}
              </button>
            </>
          : undefined
      }
    >
      <div className="flex flex-col gap-4">
        {err && <p className="rounded-xl bg-red-50 px-4 py-2.5 text-sm text-red-600">{err}</p>}

        <SegmentedTabs
          tabs={[{ key: 'paste', label: 'Bulk paste' }, { key: 'csv', label: 'CSV upload' }]}
          active={tab}
          onChange={(k) => { setTab(k as typeof tab); setErr(''); }}
        />

        {tab === 'paste' ? (
          <>
            <div>
              <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-gray-500">Paste list</label>
              <p className="mb-2 text-xs text-gray-500">Each line: <span className="font-mono">Name  08012345678</span> (tab, pipe, or 2+ spaces as separator)</p>
              <textarea
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                rows={8}
                className="w-full rounded-xl border border-gray-200 px-3.5 py-2.5 font-mono text-xs focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                placeholder={"Adaeze Obi\t08012345678\nTunde Balogun\t07098765432"}
              />
            </div>
            <button
              type="button"
              onClick={handlePreview}
              disabled={!pasteText.trim()}
              className="self-start rounded-2xl bg-gray-100 px-5 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-200 active:scale-95 disabled:opacity-60"
            >
              Preview
            </button>
            {preview && (
              <div className="rounded-2xl bg-gray-50 p-4">
                <p className="mb-2 text-sm font-semibold text-gray-700">
                  {preview.rows.length} to import
                  {preview.skipped > 0 && <span className="ml-2 text-xs text-amber-600">· {preview.skipped} unparseable skipped</span>}
                  {preview.duplicates > 0 && <span className="ml-2 text-xs text-amber-600">· {preview.duplicates} duplicates skipped</span>}
                </p>
                <ul className="max-h-48 overflow-y-auto text-xs text-gray-600">
                  {preview.rows.map((r, i) => (
                    <li key={i} className="flex gap-2 py-0.5">
                      <span className="font-medium text-gray-800">{r.fullName}</span>
                      <span className="text-gray-400">{r.phone}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        ) : (
          <>
            <div>
              <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-gray-500">Registration CSV</label>
              <p className="mb-2 text-xs text-gray-500">Columns like Email, Gender, Age Range, Department(s), Registration Date, SMART Request are read automatically. Existing people (matched by phone) have their empty fields filled in.</p>
              <label className="flex cursor-pointer items-center justify-center gap-2 rounded-2xl border border-dashed border-gray-300 bg-gray-50 px-4 py-6 text-sm font-semibold text-orange-700 hover:bg-gray-50">
                <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 4v12m0-12 4 4m-4-4-4 4M4 20h16" /></svg>
                {fileName || 'Choose CSV file'}
                <input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => handleFile(e.target.files?.[0] ?? null)} />
              </label>
            </div>
            {csvRows && csvSplit && (
              <div className="rounded-2xl bg-gray-50 p-4">
                <div className="mb-2 flex flex-wrap gap-2 text-xs">
                  <button type="button" onClick={() => setCsvPreviewFilter('new')} className={csvPillClass(csvPreviewFilter === 'new', 'new')}>
                    {csvSplit.toCreate} new
                  </button>
                  <button type="button" onClick={() => setCsvPreviewFilter('update')} className={csvPillClass(csvPreviewFilter === 'update', 'update')}>
                    {csvSplit.toUpdate} will be updated
                  </button>
                  {(csvSplit.nothingToFill > 0 || csvSkipped > 0) && (
                    <button type="button" onClick={() => setCsvPreviewFilter('skipped')} className={csvPillClass(csvPreviewFilter === 'skipped', 'skipped')}>
                      {csvSplit.nothingToFill + csvSkipped} skipped
                      {csvSkipped > 0 ? ` (${csvSkipped} unparseable)` : ''}
                    </button>
                  )}
                </div>
                <div className="mb-3 rounded-2xl border border-gray-100 bg-white/60 px-3 py-3">
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">Import actions</p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setCsvIncludeNew((value) => !value)}
                      disabled={csvSplit.toCreate === 0}
                      className={`${csvActionClass(csvIncludeNew, 'new')} disabled:cursor-not-allowed disabled:opacity-50`}
                    >
                      <span className={`grid h-4 w-4 place-items-center rounded border ${csvIncludeNew ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-gray-300 bg-white text-transparent'}`}>
                        <svg className="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="m5 13 4 4L19 7" />
                        </svg>
                      </span>
                      Create new ({csvSplit.toCreate})
                    </button>
                    <button
                      type="button"
                      onClick={() => setCsvIncludeUpdates((value) => !value)}
                      disabled={csvSplit.toUpdate === 0}
                      className={`${csvActionClass(csvIncludeUpdates, 'update')} disabled:cursor-not-allowed disabled:opacity-50`}
                    >
                      <span className={`grid h-4 w-4 place-items-center rounded border ${csvIncludeUpdates ? 'border-sky-500 bg-sky-500 text-white' : 'border-gray-300 bg-white text-transparent'}`}>
                        <svg className="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="m5 13 4 4L19 7" />
                        </svg>
                      </span>
                      Update existing ({csvSplit.toUpdate})
                    </button>
                  </div>
                  <p className="mt-2 text-[11px] font-semibold text-gray-400">
                    {csvRowsForImport.length > 0
                      ? `${csvRowsForImport.length} selected for import. Skipped rows are never imported.`
                      : 'Nothing selected for import.'}
                  </p>
                </div>
                <div className="mb-2 flex items-center justify-between gap-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                    {csvPreviewFilter === 'new' ? 'New participants' : csvPreviewFilter === 'update' ? 'Existing participants to update' : 'Skipped rows'}
                  </p>
                  <p className="text-[11px] font-semibold text-gray-400">
                    {csvPreviewFilter === 'skipped' ? activeCsvSkippedRows.length + csvSplit.nothingToFill : activeCsvItems.length} shown
                  </p>
                </div>
                <div className="max-h-48 overflow-y-auto pr-2 text-xs text-gray-600">
                  {csvPreviewFilter !== 'skipped' && activeCsvItems.length > 0 && (
                    <ul className="space-y-1.5">
                      {activeCsvItems.map((item, i) => (
                        <li key={`${item.row.phone}-${i}`} className="rounded-xl bg-white/60 px-3 py-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="font-medium text-gray-800">{item.row.fullName}</span>
                            <span className="text-gray-400">{item.row.phone}</span>
                            {item.row.email && <span className="min-w-0 truncate text-gray-400">· {item.row.email}</span>}
                          </div>
                          {item.kind === 'update' && item.existing && (
                            <p className="mt-1 text-[11px] text-sky-700">
                              Matches {item.existing.fullName}; will fill {item.fillFields.join(', ')}.
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}

                  {csvPreviewFilter === 'skipped' && (csvSplit.nothingToFillRows.length > 0 || activeCsvSkippedRows.length > 0) && (
                    <ul className="space-y-1.5">
                      {csvSplit.nothingToFillRows.map((item, i) => (
                        <li key={`nothing-${item.row.phone}-${i}`} className="rounded-xl bg-white/60 px-3 py-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="font-medium text-gray-800">{item.row.fullName}</span>
                            <span className="text-gray-400">{item.row.phone}</span>
                            {item.existing && <span className="min-w-0 truncate text-gray-400">· matches {item.existing.fullName}</span>}
                          </div>
                          <p className="mt-1 text-[11px] text-slate-600">Already exists and no empty registration fields will be filled.</p>
                        </li>
                      ))}
                      {activeCsvSkippedRows.map((row) => (
                        <li key={`unparseable-${row.rowNumber}`} className="rounded-xl bg-white/60 px-3 py-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-gray-800">Row {row.rowNumber}</span>
                            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-700">{row.reason}</span>
                          </div>
                          <p className="mt-1 break-words font-mono text-[11px] text-gray-500">{row.raw}</p>
                        </li>
                      ))}
                    </ul>
                  )}

                  {((csvPreviewFilter !== 'skipped' && activeCsvItems.length === 0) ||
                    (csvPreviewFilter === 'skipped' && csvSplit.nothingToFillRows.length === 0 && activeCsvSkippedRows.length === 0)) && (
                    <p className="rounded-xl bg-white/60 px-3 py-6 text-center text-sm font-semibold text-gray-400">{activeCsvEmptyMessage}</p>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </ModalShell>
  );
};

// ── Assign to Group Modal ───────────────────────────────────────────────────────

interface AssignGroupModalProps {
  participant: Participant | null;
  groups: Group[];
  /** Everyone in the cohort, for each group's gender and size. */
  participants: Participant[];
  supportsById: Map<string, User>;
  onClose: () => void;
  onAssigned: (participantId: string, group: Group | null) => void;
}

// Only groups of the person's gender are offered, each with its support's gender and age (FLOW_MAP rule 135).
const AssignGroupModal: React.FC<AssignGroupModalProps> = ({ participant, groups, participants, supportsById, onClose, onAssigned }) => {
  const [groupId, setGroupId] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (participant) { setGroupId(participant.groupId ?? ''); setErr(''); setShowAll(false); }
  }, [participant]);

  const genders = useMemo(() => groupGenders(groups, participants, supportsById, participant?.id), [groups, participants, supportsById, participant?.id]);
  const memberCounts = useMemo(() => {
    const map = new Map<string, number>();
    participants.forEach((x) => { if (x.groupId && x.id !== participant?.id) map.set(x.groupId, (map.get(x.groupId) ?? 0) + 1); });
    return map;
  }, [participants, participant?.id]);

  if (!participant) return null;
  const p = participant;

  const handleSave = async () => {
    setSaving(true);
    setErr('');
    try {
      const override = !!groupId && !genderFits(p.gender, genders.get(groupId));
      await groupsApi.moveParticipant(p.id, groupId || null, { override });
      onAssigned(p.id, groups.find((g) => g.id === groupId) ?? null);
      onClose();
    } catch (e: any) {
      setErr(e?.message || 'Failed to assign');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell
      isOpen={!!participant}
      onClose={onClose}
      title="Assign to group"
      subtitle={[p.fullName, genderAgeLabel(p.gender, p.ageRange)].filter(Boolean).join(' · ')}
      footer={
        <>
          <button type="button" onClick={onClose} className="rounded-2xl bg-gray-100 px-5 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-200 active:scale-95">Cancel</button>
          <button type="button" onClick={() => void handleSave()} disabled={saving} className="rounded-2xl bg-primary px-5 py-2.5 text-sm font-semibold text-white active:scale-95 disabled:opacity-60">
            {saving ? (<span className="inline-flex items-center gap-1.5"><Spinner className="h-3.5 w-3.5" />Saving…</span>) : 'Save'}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {err && <p className="rounded-xl bg-red-50 px-4 py-2.5 text-sm text-red-600">{err}</p>}
        {!!groupId && !genderFits(p.gender, genders.get(groupId)) && (
          <p className="rounded-2xl bg-amber-100/60 px-3.5 py-3 text-[13px] text-amber-800">This group is for the other gender. Saving puts them there on purpose, and it is recorded as your choice.</p>
        )}
        <GroupPickList
          personGender={p.gender}
          groups={groups}
          genders={genders}
          supportsById={supportsById}
          memberCounts={memberCounts}
          value={groupId}
          onChange={setGroupId}
          showAll={showAll}
          onShowAllChange={setShowAll}
          allowUnassigned
          currentGroupId={p.groupId ?? ''}
        />
        <p className="text-xs text-gray-500">Moving a participant replaces their current group. Choose “Unassigned” to remove them from all groups.</p>
      </div>
    </ModalShell>
  );
};

// ── Main Page ─────────────────────────────────────────────────────────────────

const AdminParticipantsPage: React.FC = () => {
  const { isAdmin } = useAuth();
  if (!isAdmin) return <Navigate to="/dashboard" replace />;
  return <AdminParticipantsContent />;
};

const AdminParticipantsContent: React.FC = () => {
  const { user } = useAuth();
  const { can } = usePermissions();
  const canAdd = can('participants', 'add');
  const canEdit = can('participants', 'edit');
  const canDelete = can('participants', 'delete');
  const { activeCohort, cohorts, liveRevision } = useAppData();

  const [participants, setParticipants] = useState<Participant[]>([]);
  // Test participants (e.g. a demo login) are listed but left out of every count.
  const counted = useMemo(() => participants.filter((p) => !p.isTest), [participants]);
  // The profile card counts people still in the cohort only.
  const activeCounted = useMemo(() => counted.filter((p) => p.status === 'ACTIVE'), [counted]);
  // Records in other cohorts on the same number, for the Retaking chip.
  const [retakeMatches, setRetakeMatches] = useState<Map<string, RetakeMatch[]>>(new Map());
  const [retakeMarking, setRetakeMarking] = useState<Participant | null>(null);
  const [journeyFor, setJourneyFor] = useState<Participant | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [loading, setLoading] = useState(true);
  const [showArchived, setShowArchived] = useState(false);
  // Leaves out people who are not joining this cohort (sign-up status No Response or Will Join Next Cohort).
  // Off: No Response and Will Join Next Cohort people are left out. On: they are listed too, archived ones included.
  const [showNotJoining, setShowNotJoining] = useState(false);
  // Last moved to "Next cohort" with Adjust journey (rule 141), so people with no sign-up record count too.
  const [nextCohortIds, setNextCohortIds] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  // Every filter takes several choices at once (see FilterBar). Keys: people (adult / teen), login, signup
  // ('__NONE__' = added by hand or imported), group ('__UNASSIGNED__' = no group), support, gender, age,
  // alerts, profile, wants.
  const [filters, setFilters] = useState<FilterValues>({});
  // Who has chosen their own password (the real sign-in), for the Logged in filter. Null until it loads.
  const [signedInIds, setSignedInIds] = useState<Set<string> | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  // A participant just added here: show their login details straight away.
  const [loginFor, setLoginFor] = useState<Participant | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [editing, setEditing] = useState<Participant | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<Participant | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Participant | null>(null);
  const [firstTimeTarget, setFirstTimeTarget] = useState<Participant | null>(null);
  const [resetFor, setResetFor] = useState<Participant | null>(null);
  const toast = useToast();
  const navigate = useNavigate();
  const [flags, setFlags] = useState<ParticipantFlag[]>([]);
  // Status by the programme rules (On track / Keep an eye on / Needs attention).
  const [people, setPeople] = useState<PeopleSummary | null>(null);
  // The weeks behind each person's status (for the "why" pop-up on their chip) and whose pop-up is open.
  const [missById, setMissById] = useState<Map<string, MissDetail>>(new Map());
  const [healthForId, setHealthForId] = useState<string | null>(null);
  const healthFor = useMemo(() => participants.find((p) => p.id === healthForId) ?? null, [participants, healthForId]);
  // Each person's run of finished classes (dots, "N of M"), worked out from the class records the status already reads.
  const [classRecords, setClassRecords] = useState<Map<string, ClassRecord>>(new Map());
  const [quick, setQuick] = useState<QuickFilter | null>(null);
  // The missed-class chips need the class records; without them (still loading, or another cohort) no chip is offered, so none may filter.
  const quickReady = classRecords.size > 0;
  const activeQuick = quick && quickReady ? quick : null;
  useEffect(() => { if (quick && !quickReady) setQuick(null); }, [quick, quickReady]);
  // A different cohort starts with no quick filter.
  useEffect(() => { setQuick(null); }, [activeCohort?.id]);
  // Whose side panel is open.
  const [panelId, setPanelId] = useState<string | null>(null);
  const panelPerson = useMemo(() => participants.find((p) => p.id === panelId) ?? null, [participants, panelId]);
  const [searchParams, setSearchParams] = useSearchParams();
  // The dashboard links here with ?health=…; it becomes a filter chip and leaves the address.
  useEffect(() => {
    const health = searchParams.get('health');
    if (health !== 'critical' && health !== 'warning' && health !== 'good') return;
    setFilters((prev) => ({ ...prev, alerts: [...new Set([...(prev.alerts ?? []), health])] }));
    const params = new URLSearchParams(searchParams);
    params.delete('health');
    setSearchParams(params, { replace: true });
  }, [searchParams, setSearchParams]);
  const [assigning, setAssigning] = useState<Participant | null>(null);
  // A teen on the teen path is placed by giving them a Teen Support (their group follows the support, rule 22).
  const [movingTeen, setMovingTeen] = useState<{ participantId: string; name: string } | null>(null);
  const [supportUsers, setSupportUsers] = useState<User[]>([]);
  const supportsById = useMemo(() => new Map(supportUsers.map((u) => [u.id, u])), [supportUsers]);
  const onTeenPath = isOnTeenPath;
  const openAssign = (p: Participant) => {
    if (onTeenPath(p)) setMovingTeen({ participantId: p.id, name: p.fullName });
    else setAssigning(p);
  };
  useEffect(() => {
    let cancelled = false;
    usersApi.getAll().then(({ users }) => { if (!cancelled) setSupportUsers(users); }).catch(() => { /* group rows simply show no support details */ });
    return () => { cancelled = true; };
  }, []);
  const [exportOpen, setExportOpen] = useState(false);
  const [requestInfoOpen, setRequestInfoOpen] = useState(false);
  // Profile completion (%) per participant, and the "Incomplete profiles" filter.
  const [completionById, setCompletionById] = useState<Map<string, import('../types').ProfileCompletion>>(new Map());
  // participantIds with an active app login but no saved push subscription —
  // "No alerts" tag + filter. Empty (not an error) until the
  // participants_without_push migration is applied.
  const [noAlertsIds, setNoAlertsIds] = useState<Set<string>>(new Set());
  const [notInstalledIds, setNotInstalledIds] = useState<Set<string>>(new Set());
  const [appDetails, setAppDetails] = useState<Record<string, ParticipantAppInfo>>({});
  // Departments each participant wants to join, for the "Wants to join" filter
  // (and the Export, which uses the same filtered list): their own answer in
  // the app plus any department a support/admin logged for them (the
  // department handoff), leaving out ones marked "didn't join".
  const [wrapUpDeptById, setWrapUpDeptById] = useState<Map<string, Set<string>>>(new Map());

  // `silent` background refreshes (realtime liveRevision bumps) update data in
  // place without the full-page "Loading…" flash.
  const load = useCallback(async (silent = false) => {
    if (!activeCohort) { setLoading(false); return; }
    if (!silent) setLoading(true);
    try {
      // A cohort switch must not show the old cohort's scores (the card waits for the new ones).
      if (!silent) setCompletionById(new Map());
      profileFieldsApi.getCohortCompletion(activeCohort.id).then(setCompletionById).catch(() => { /* column stays empty */ });
      participantPushApi.getSignedInIds(activeCohort.id).then((ids) => setSignedInIds(new Set(ids))).catch(() => { /* the Logged in filter is simply not offered */ });
      participantsApi.getRetakeMatches(activeCohort.id).then(setRetakeMatches).catch(() => { /* no chips */ });
      participantStageChangesApi.getNextCohortIds(activeCohort.id).then((ids) => setNextCohortIds(new Set(ids))).catch(() => { /* sign-up status alone decides */ });
      const [{ participants: ps }, { groups: gs }, { flags: fs }, health, peopleData, rules, unreachableIds, wrapUpDepts] = await Promise.all([
        participantsApi.getAll({ cohortId: activeCohort.id, includeArchived: true }),
        // Teen groups too: they show in the Group and Support filters and columns. Adults are never offered one.
        groupsApi.getAll({ cohortId: activeCohort.id, includeTeenGroups: true }),
        participantFlagsApi.getAll({ openOnly: true }).catch(() => ({ flags: [] as ParticipantFlag[] })),
        cohortsApi.getHealth(activeCohort.id).catch(() => null),
        cohortsApi.getPeople(activeCohort.id).catch(() => null),
        settingsApi.getProgrammeRules(),
        participantPushApi.getUnreachableIds().catch(() => [] as string[]),
        wrapUpApi.getDepartmentsForCohort(activeCohort.id).catch(() => new Map<string, string>()),
      ]);
      setFlags(fs);
      setNoAlertsIds(new Set(unreachableIds));
      participantPushApi.getNotInstalledIds().then((ids) => setNotInstalledIds(new Set(ids))).catch(() => { /* no tags */ });
      participantPushApi.getAppDetails().then(setAppDetails).catch(() => { /* details are only a hint */ });
      const referrals = await departmentReferralsApi.getForParticipants(ps.map((p) => p.id)).then((r) => r.referrals).catch(() => []);
      const deptsById = new Map<string, Set<string>>();
      const addDept = (id: string, dept: string | null | undefined) => {
        const name = dept?.trim();
        if (!name) return;
        if (!deptsById.has(id)) deptsById.set(id, new Set());
        deptsById.get(id)!.add(name);
      };
      wrapUpDepts.forEach((dept, id) => addDept(id, dept));
      referrals.filter((r) => r.status !== 'NOT_JOINED').forEach((r) => addDept(r.participantId, r.department));
      setWrapUpDeptById(deptsById);
      const model = health && peopleData ? buildDashboardModel(health, activeCohort, 0, peopleData, rules) : null;
      setPeople(model?.people ?? null);
      setMissById(model && health && peopleData ? buildMissDetails(peopleData, health.weeks, model.judged) : new Map());
      setClassRecords(model && health && peopleData ? buildClassRecords(peopleData, health.weeks, model.judged) : new Map());
      const sortedPs = sortByText(ps, (participant) => participant.fullName);
      const sortedGs = sortByText(gs, (group) => group.name);
      if (silent) {
        // Merge by id so unchanged rows keep their reference — avoids the
        // full-list re-render / scroll-jump on every realtime refresh.
        setParticipants((prev) => reconcileById(prev, sortedPs));
        setGroups((prev) => reconcileById(prev, sortedGs));
      } else {
        setParticipants(sortedPs);
        setGroups(sortedGs);
      }
    } catch { /* ignore */ }
    finally { if (!silent) setLoading(false); }
  }, [activeCohort]);

  // Initial / cohort-change load shows the loader.
  useEffect(() => { void load(false); }, [load]);
  // Realtime updates refresh silently (skip the first run already covered above).
  const didInitialLoad = useRef(false);
  useEffect(() => {
    if (!didInitialLoad.current) { didInitialLoad.current = true; return; }
    void load(true);
  }, [liveRevision, load]);

  // Map each group to its assigned support person's name (groups already carry
  // supportName), so we can show the support for each participant via groupId.
  const supportByGroupId = useMemo(() => {
    const map = new Map<string, string>();
    groups.forEach((g) => { if (g.supportName) map.set(g.id, g.supportName); });
    return map;
  }, [groups]);

  // Open concerns raised by supports, keyed by participant.
  const flagsByParticipant = useMemo(() => {
    const map = new Map<string, ParticipantFlag[]>();
    flags.forEach((flag) => map.set(flag.participantId, [...(map.get(flag.participantId) ?? []), flag]));
    return map;
  }, [flags]);

  const healthById = useMemo(() => {
    const map = new Map<string, { health: PersonHealth; detail: string }>();
    if (!people?.judgeable) return map;
    people.participants.forEach((e) => map.set(e.id, {
      health: e.health,
      detail: `${e.sundayMisses} Sunday miss${e.sundayMisses === 1 ? '' : 'es'} · ${e.meetingMisses} meeting miss${e.meetingMisses === 1 ? '' : 'es'}`,
    }));
    return map;
  }, [people]);
  // Departments named in "Wants to join", with how many active participants
  // named each one.
  const departmentCounts = useMemo(() => {
    const counts = new Map<string, number>();
    counted.forEach((p) => {
      if (p.status !== 'ACTIVE') return;
      wrapUpDeptById.get(p.id)?.forEach((dept) => counts.set(dept, (counts.get(dept) ?? 0) + 1));
    });
    return counts;
  }, [counted, wrapUpDeptById]);
  // A teen by age range, by being on the teen path, or by being in a teen group. Teens get no login.
  const teenGroupIds = useMemo(() => new Set(groups.filter((g) => g.isTeenGroup).map((g) => g.id)), [groups]);
  // A teen's group follows their Teen Support (rule 22), so "Assign to group" only ever offers adult groups.
  const adultGroups = useMemo(() => groups.filter((g) => !g.isTeenGroup), [groups]);
  const isTeen = useCallback((p: Participant) => isTeenParticipant(p, teenGroupIds), [teenGroupIds]);

  const supportGroups = useMemo(() => {
    const map = new Map<string, { name: string; groupIds: Set<string> }>();
    groups.forEach((g) => {
      if (!g.supportId || !g.supportName) return;
      const entry = map.get(g.supportId) ?? { name: g.supportName, groupIds: new Set<string>() };
      entry.groupIds.add(g.id);
      map.set(g.supportId, entry);
    });
    return map;
  }, [groups]);

  // Sign-up status, with a hand move to Next cohort counted as Will Join Next Cohort when there is no sign-up record.
  const signUpKey = useCallback((p: Participant): string => p.followUpStatus ?? (nextCohortIds.has(p.id) ? 'NEXT_COHORT' : '__NONE__'), [nextCohortIds]);
  const isNotJoining = useCallback((p: Participant) => !!p.followUpNoResponse || NOT_JOINING_STATUSES.has(signUpKey(p)), [signUpKey]);

  // Does this person fit one chosen choice of one filter group?
  const fits = useCallback((group: string, choice: string, p: Participant): boolean => {
    switch (group) {
      case 'people': return choice === 'teen' ? isTeen(p) : !isTeen(p);
      case 'login': return !isTeen(p) && !!signedInIds && (choice === 'in' ? signedInIds.has(p.id) : !signedInIds.has(p.id));
      case 'signup': return signUpKey(p) === choice;
      case 'group': return choice === '__UNASSIGNED__' ? !p.groupId : p.groupId === choice;
      case 'support': return !!p.groupId && !!supportGroups.get(choice)?.groupIds.has(p.groupId);
      case 'gender': return normaliseGender(p.gender) === choice;
      case 'age': return choice === '__unknown' ? normaliseAgeRange(p.ageRange) === null : normaliseAgeRange(p.ageRange) === choice;
      case 'alerts':
        if (choice === 'concerns') return flagsByParticipant.has(p.id);
        if (choice === 'noalerts') return noAlertsIds.has(p.id);
        return healthById.get(p.id)?.health === choice;
      case 'profile': return choice === 'incomplete' ? (completionById.get(p.id)?.percent ?? 0) < 100 : (completionById.get(p.id)?.percent ?? 0) >= 100;
      case 'wants': return !!wrapUpDeptById.get(p.id)?.has(choice);
      default: return true;
    }
  }, [isTeen, signUpKey, signedInIds, supportGroups, flagsByParticipant, noAlertsIds, healthById, completionById, wrapUpDeptById]);

  // Does this person fit one of the chip-only quick filters (the missed-class ones)?
  const quickFits = useCallback((key: QuickFilter, p: Participant): boolean => {
    switch (key) {
      case 'missedLast': return !!classRecords.get(p.id)?.missedLast;
      case 'missedTwo': return !!classRecords.get(p.id)?.missedTwo;
    }
  }, [classRecords]);

  // A plain click on a name opens the side panel; Cmd/Ctrl/Shift/Alt-click and middle-click still go to the full profile (a real link).
  const openPanel = useCallback((e: React.MouseEvent, id: string) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    setPanelId(id);
  }, []);

  // No Response / next cohort people show only with the switch on: then everyone plus them, archived ones too
  // (a move to the next cohort archives them), or only the archived ones under Show archived.
  const onShow = useCallback(
    (p: Participant) => isNotJoining(p)
      ? showNotJoining && (!showArchived || p.status === 'ARCHIVED')
      : p.status === (showArchived ? 'ARCHIVED' : 'ACTIVE'),
    [showArchived, showNotJoining, isNotJoining],
  );

  const displayed = useMemo(() => {
    // A search looks through everyone in the cohort, archived and next cohort included, whatever the switches say;
    // their tag says which they are.
    let ps = search.trim() ? participants : participants.filter(onShow);
    // Within a group any chosen choice matches; every group that has a choice must match.
    const active = Object.entries(filters).filter(([, choices]) => choices.length > 0);
    if (active.length > 0) ps = ps.filter((p) => active.every(([group, choices]) => choices.some((choice) => fits(group, choice, p))));
    if (activeQuick) ps = ps.filter((p) => quickFits(activeQuick, p));
    if (search.trim()) {
      const q = search.toLowerCase();
      ps = ps.filter((p) => p.fullName.toLowerCase().includes(q) || (p.phone ?? '').includes(q));
    }
    return sortByText(ps, (participant) => participant.fullName);
  }, [participants, onShow, search, filters, fits, activeQuick, quickFits]);

  // The chip groups, each choice with how many people it matches among those on show (active or archived).
  const filterGroups = useMemo<FilterGroup[]>(() => {
    const base = counted.filter(onShow);
    const count = (group: string, choice: string) => base.filter((p) => fits(group, choice, p)).length;
    const opt = (group: string, value: string, label: string) => ({ value, label, count: count(group, value) });

    // Only statuses among the people on show are choices, so No Response and Will Join Next Cohort appear only while
    // the "Show no response and next cohort" switch is on.
    const signUpCounts = new Map<string, number>();
    base.forEach((p) => { const key = signUpKey(p); signUpCounts.set(key, (signUpCounts.get(key) ?? 0) + 1); });
    const signUpLabel = (key: string) => key === '__NONE__' ? 'No sign-up record' : REGISTRATION_STATUS_META[key as keyof typeof REGISTRATION_STATUS_META]?.label ?? key;

    const out: FilterGroup[] = [
      { key: 'people', label: 'Adults or teens', options: [opt('people', 'adult', 'Adults'), opt('people', 'teen', 'Teens')] },
    ];
    if (signedInIds) {
      out.push({
        key: 'login',
        label: 'App login',
        hint: 'Adults only. Teens get no login, so they are onboarded by their Teen Support.',
        options: [opt('login', 'in', 'Logged in (chose a password)'), opt('login', 'out', 'Not signed in yet')],
      });
    }
    out.push({
      key: 'signup',
      label: 'Sign-up status',
      hint: 'The follow-up status. A hand-set "Access Confirmed" is not the same as logged in.',
      options: [...signUpCounts.keys()].sort((a, b) => signUpLabel(a).localeCompare(signUpLabel(b))).map((key) => ({ value: key, label: signUpLabel(key), count: signUpCounts.get(key) ?? 0 })),
    });
    out.push({
      key: 'group',
      label: 'Group',
      options: [
        opt('group', '__UNASSIGNED__', 'Not in a group'),
        ...[...groups].sort((a, b) => new Intl.Collator(undefined, { numeric: true }).compare(a.name, b.name)).map((g) => opt('group', g.id, g.name)),
      ],
    });
    if (supportGroups.size > 0) {
      out.push({
        key: 'support',
        label: 'Support',
        options: [...supportGroups.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name)).map(([id, v]) => opt('support', id, v.name)),
      });
    }
    out.push({ key: 'gender', label: 'Gender', options: [opt('gender', 'Male', 'Male'), opt('gender', 'Female', 'Female')] });
    out.push({ key: 'age', label: 'Age', options: [...AGE_RANGE_OPTIONS.map((range) => opt('age', range, range)), opt('age', '__unknown', 'Age not known')] });

    const alerts: FilterGroup['options'] = [];
    if (healthById.size > 0) alerts.push(opt('alerts', 'critical', PERSON_HEALTH_LABEL.critical), opt('alerts', 'warning', PERSON_HEALTH_LABEL.warning), opt('alerts', 'good', PERSON_HEALTH_LABEL.good));
    if (flagsByParticipant.size > 0) alerts.push(opt('alerts', 'concerns', 'Concerns raised'));
    if (noAlertsIds.size > 0) alerts.push(opt('alerts', 'noalerts', 'No alerts (push off)'));
    if (alerts.length > 0) out.push({ key: 'alerts', label: 'Status and alerts', options: alerts });
    if (completionById.size > 0) out.push({ key: 'profile', label: 'Profile', options: [opt('profile', 'incomplete', 'Incomplete'), opt('profile', 'complete', 'Complete')] });
    if (departmentCounts.size > 0) {
      out.push({ key: 'wants', label: 'Wants to join', options: [...departmentCounts.keys()].sort((a, b) => a.localeCompare(b)).map((name) => opt('wants', name, name)) });
    }
    return out.filter((g) => g.options.length > 0);
  }, [counted, onShow, signUpKey, fits, signedInIds, groups, supportGroups, healthById, flagsByParticipant, noAlertsIds, completionById, departmentCounts]);

  // Archived and active people are different lists; a choice nobody here has is dropped, so no hidden filter stays on.
  useEffect(() => {
    setFilters((prev) => {
      let changed = false;
      const next: FilterValues = {};
      Object.entries(prev).forEach(([key, choices]) => {
        // A group not offered yet (its data is still loading, or it came from a link) is left alone.
        const offered = filterGroups.find((g) => g.key === key)?.options.map((o) => o.value);
        const kept = offered ? choices.filter((c) => offered.includes(c)) : choices;
        if (kept.length !== choices.length) changed = true;
        if (kept.length > 0) next[key] = kept;
      });
      return changed ? next : prev;
    });
  }, [filterGroups]);

  // The quick chips, each with how many people on show it matches. A chip whose data has not loaded is not offered.
  // The shortcut chips count with the Filters sheet's own definitions (`fits`), so a chip and its sheet choice always agree.
  const quickChips = useMemo(() => {
    const base = counted.filter(onShow);
    const shortcutReady: Record<(typeof FILTER_SHORTCUTS)[number]['key'], boolean> = {
      neverSignedIn: !!signedInIds,
      alertsOff: noAlertsIds.size > 0,
      profileIncomplete: completionById.size > 0,
    };
    const missed = (['missedLast', 'missedTwo'] as const)
      .filter(() => quickReady)
      .map((key) => ({ key, label: QUICK_LABEL[key], count: base.filter((p) => quickFits(key, p)).length, on: activeQuick === key }));
    const shortcuts = FILTER_SHORTCUTS
      .filter((c) => shortcutReady[c.key])
      .map((c) => ({ key: c.key, label: c.label, count: base.filter((p) => fits(c.group, c.choice, p)).length, on: (filters[c.group] ?? []).includes(c.choice) }));
    return [...missed, ...shortcuts];
  }, [counted, onShow, quickFits, fits, quickReady, activeQuick, filters, signedInIds, noAlertsIds, completionById]);

  const toggleChip = useCallback((key: string) => {
    if (key === 'missedLast' || key === 'missedTwo') { setQuick((cur) => (cur === key ? null : key)); return; }
    const c = FILTER_SHORTCUTS.find((x) => x.key === key);
    if (!c) return;
    setFilters((prev) => {
      const list = prev[c.group] ?? [];
      const next = list.includes(c.choice) ? list.filter((v) => v !== c.choice) : [...list, c.choice];
      return { ...prev, [c.group]: next };
    });
  }, []);

  // Names what is filtered on screen, so the WhatsApp export says which people it holds.
  const exportSubtitle = useMemo(() => {
    const out: string[] = [];
    if (showArchived) out.push('Archived');
    if (showNotJoining) out.push('No response and next cohort shown');
    out.push(...describeFilters(filterGroups, filters));
    if (activeQuick) out.push(QUICK_LABEL[activeQuick]);
    if (search.trim()) out.push(`Search "${search.trim()}"`);
    return out.length ? `Filter: ${out.filter(Boolean).join(' · ')}` : undefined;
  }, [showArchived, showNotJoining, filterGroups, filters, search, activeQuick]);

  const unassignedCount = useMemo(
    () => counted.filter((p) => p.status === 'ACTIVE' && !p.groupId).length,
    [counted]
  );

  // Adults in no group, for the "Not in a group" card at the top. Teens are placed by their Teen Support's group.
  const noGroupAdults = useMemo(
    () => activeCounted.filter((p) => !p.groupId && !isTeen(p)),
    [activeCounted, isTeen]
  );
  const noGroupTeens = useMemo(
    () => activeCounted.filter((p) => !p.groupId && isTeen(p)).length,
    [activeCounted, isTeen]
  );
  const [noGroupShowAll, setNoGroupShowAll] = useState(false);
  const [noGroupOpen, setNoGroupOpen] = useState(false);
  // "Needs attention": the missed-classes, not-in-a-group and profile cards folded into one section, closed by default.
  const [attentionOpen, setAttentionOpen] = useState(false);
  const [absenceCounts, setAbsenceCounts] = useState<{ atRisk: number; moved: number }>({ atRisk: 0, moved: 0 });
  const onAbsenceCount = useCallback((atRisk: number, moved: number) => setAbsenceCounts({ atRisk, moved }), []);

  // "Remind everyone missing details": adults whose profile is not complete. Teens have no login of their own, so they are left out.
  const [remindOpen, setRemindOpen] = useState(false);
  // Any dialog on this page that can sit on top of the side panel; Escape then closes that dialog, not the panel.
  const dialogOpen = addOpen || !!loginFor || !!resetFor || importOpen || !!archiveTarget || !!deleteTarget || !!firstTimeTarget || !!retakeMarking || !!journeyFor || !!healthFor || !!assigning || exportOpen || requestInfoOpen || remindOpen;
  const [reminding, setReminding] = useState(false);
  const remindTargets = useMemo(
    () => activeCounted.filter((p) => !isTeen(p) && (completionById.get(p.id)?.percent ?? 0) < 100),
    [activeCounted, isTeen, completionById]
  );
  const sendProfileReminder = async () => {
    if (remindTargets.length === 0) return;
    setReminding(true);
    try {
      await participantPushApi.notifyOrThrow(
        remindTargets.map((p) => p.id),
        'Please complete your profile',
        'Some details are missing from your profile. Please open Profile and fill them in.',
        '/me/profile',
      );
      toast({ message: `Reminder sent to ${remindTargets.length} ${remindTargets.length === 1 ? 'person' : 'people'}.` });
      setRemindOpen(false);
    } catch (err) {
      toast({ tone: 'error', message: err instanceof Error && err.message ? `Could not send the reminder. ${err.message}` : 'Could not send the reminder. Please try again.' });
    } finally {
      setReminding(false);
    }
  };

  const handleArchive = async () => {
    if (!archiveTarget) return;
    const p = archiveTarget;
    try {
      await participantsApi.archive(p.id);
      setParticipants((prev) => prev.map((x) => x.id === p.id ? { ...x, status: 'ARCHIVED' } : x));
    } catch { /* ignore */ }
    finally { setArchiveTarget(null); }
  };

  const handleUnarchive = async (p: Participant) => {
    try {
      await participantsApi.unarchive(p.id);
      setParticipants((prev) => prev.map((x) => x.id === p.id ? { ...x, status: 'ACTIVE' } : x));
    } catch { /* ignore */ }
  };

  const handleSetTest = async (p: Participant, isTest: boolean) => {
    try {
      await participantsApi.update(p.id, { isTest });
      setParticipants((prev) => prev.map((x) => x.id === p.id ? { ...x, isTest } : x));
    } catch { /* ignore */ }
  };

  const handleRetakeUpdate = async (p: Participant, patch: ParticipantUpdate) => {
    const { participant } = await participantsApi.update(p.id, patch);
    setParticipants((prev) => prev.map((x) => x.id === p.id ? { ...x, ...participant, groupId: x.groupId, groupName: x.groupName } : x));
  };

  const handleFirstTimeReset = async () => {
    const p = firstTimeTarget;
    if (!p) return;
    try {
      await practiceApi.resetParticipantFirstTime(p.id);
      toast({ message: `${p.fullName} will see the first-time experience on their next sign-in.` });
    } catch (e) {
      toast({ tone: 'error', message: e instanceof Error ? e.message : 'Could not reset.' });
    } finally { setFirstTimeTarget(null); }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const p = deleteTarget;
    try {
      await participantsApi.delete(p.id);
      setParticipants((prev) => prev.filter((x) => x.id !== p.id));
    } catch { /* ignore */ }
    finally { setDeleteTarget(null); }
  };

  const activeCount = counted.filter((p) => p.status === 'ACTIVE').length;

  // The little status chips beside a name, shared by the table row and the phone card.
  const renderChips = (p: Participant) => (
    <>
                        {signUpKey(p) === 'NEXT_COHORT' ? (
                          <span title="Will join the next cohort." className={`ml-2 inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${REGISTRATION_STATUS_META.NEXT_COHORT.tone}`}>Next cohort</span>
                        ) : p.status === 'ARCHIVED' && (
                          <span className="ml-2 inline-flex items-center whitespace-nowrap rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] font-semibold text-neutral-600">Archived</span>
                        )}
                        <RetakingChip participant={p} matches={retakeMatches.get(p.id)} onUpdate={canEdit ? (patch) => handleRetakeUpdate(p, patch) : undefined} className="ml-2" />
                        {flagsByParticipant.has(p.id) && (
                          <button
                            type="button"
                            onClick={() => navigate(`/participants/${p.id}`)}
                            title={flagsByParticipant.get(p.id)?.map((flag) => flag.reason).join(', ')}
                            className="ml-2 inline-flex items-center rounded-full bg-amber-100/80 px-2 py-0.5 text-[11px] font-semibold text-amber-700"
                          >
                            <Glyph name="warning" className="mr-1 h-3 w-3" />Concern
                          </button>
                        )}
                        {(() => {
                          const status = healthById.get(p.id);
                          if (!status || status.health === 'good') return null;
                          return (
                            <button
                              type="button"
                              onClick={() => setHealthForId(p.id)}
                              title={`${status.detail}. Tap to see why and what to do.`}
                              aria-haspopup="dialog"
                              className={`ml-2 inline-flex items-center gap-0.5 rounded-full py-0.5 pl-2 pr-1.5 text-[11px] font-semibold ${status.health === 'critical' ? 'bg-red-100/80 text-red-700 hover:bg-red-100' : 'bg-amber-100/80 text-amber-700 hover:bg-amber-100'}`}
                            >
                              {PERSON_HEALTH_LABEL[status.health]}
                              {/* The chevron says it opens something (the why-and-next-steps pop-up). */}
                              <svg className="h-3 w-3 flex-none" fill="none" stroke="currentColor" strokeWidth="2.6" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="m9 6 6 6-6 6" /></svg>
                            </button>
                          );
                        })()}
                        {p.isTest && (
                          <span
                            title="Test participant: works as normal but is left out of counts."
                            className="ml-2 inline-flex items-center whitespace-nowrap rounded-full border border-dashed border-gray-300 bg-gray-50 px-2 py-0.5 text-[11px] font-semibold text-gray-500"
                          >
                            Test · not counted
                          </span>
                        )}
                        {notInstalledIds.has(p.id) && (
                          <NotOpenedTag className="ml-2 px-2 py-0.5 text-[11px]" />
                        )}
                        {noAlertsIds.has(p.id) && (
                          <span
                            title="They have an app login but can't receive push notifications on any device."
                            className="ml-2 inline-flex items-center rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] font-semibold text-neutral-600"
                          >
                            No alerts
                          </span>
                        )}
                        {(() => {
                          const appLine = appUseLine(appDetails[p.id]);
                          return appLine ? <span className="block w-full pt-0.5 text-[11.5px] font-normal text-gray-500">{appLine}</span> : null;
                        })()}
    </>
  );

  const renderMenu = (p: Participant) => (
    <>
                          {p.status === 'ACTIVE' ? (
                            <AppOverflowMenu
                              align="right"
                              items={[
                                { label: 'View profile', onClick: () => navigate(`/participants/${p.id}`) },
                                ...(canEdit ? [
                                  { label: 'Edit', onClick: () => { setEditing(p); setAddOpen(true); } },
                                  { label: onTeenPath(p) ? 'Choose a Teen Support' : 'Assign to group', onClick: () => openAssign(p) },
                                  { label: 'Adjust journey', onClick: () => setJourneyFor(p) },
                                  { label: 'Mark as retaking', onClick: () => setRetakeMarking(p) },
                                  { label: 'Reset first-time experience', onClick: () => setFirstTimeTarget(p) },
                                  { label: 'Reset password', onClick: () => setResetFor(p) },
                                  { label: p.isTest ? 'Unmark as test' : 'Mark as test', onClick: () => void handleSetTest(p, !p.isTest) },
                                  { label: 'Archive', onClick: () => setArchiveTarget(p), tone: 'danger' as const },
                                ] : []),
                              ]}
                            />
                          ) : (canEdit || canDelete) && (
                            <AppOverflowMenu
                              align="right"
                              items={[
                                ...(canEdit ? [
                                  { label: 'Unarchive', onClick: () => void handleUnarchive(p) },
                                  { label: p.isTest ? 'Unmark as test' : 'Mark as test', onClick: () => void handleSetTest(p, !p.isTest) },
                                ] : []),
                                ...(canDelete ? [{ label: 'Delete permanently', onClick: () => setDeleteTarget(p), tone: 'danger' as const }] : []),
                              ]}
                            />
                          )}
    </>
  );

  return (
    // On a wide screen the side panel sits beside the list, so the page leaves room for it (the Actions column stays usable).
    <div className={`page-content ${panelPerson ? 'md:pr-[400px]' : ''}`}>
      <PageHeader
        title="Participants"
        tourId="admin:participants"
        subtitle={activeCohort ? `${activeCount} active · ${unassignedCount} unassigned · ${activeCohort.name}` : 'No active cohort'}
        action={
          activeCohort && (
            <div className="flex items-center gap-2">
              {canAdd && (
                <button type="button" onClick={() => { setEditing(null); setAddOpen(true); }} className="rounded-2xl bg-primary px-4 py-2 text-sm font-semibold text-white active:scale-95">
                  + Add
                </button>
              )}
              <AppOverflowMenu
                align="right"
                items={[
                  ...(canAdd ? [{ label: 'Request information', onClick: () => setRequestInfoOpen(true) }] : []),
                  ...(canAdd ? [{ label: 'Import participants', onClick: () => setImportOpen(true) }] : []),
                  { label: 'Export for WhatsApp', onClick: () => setExportOpen(true) },
                ]}
              />
            </div>
          )
        }
      />

      {!activeCohort ? (
        <p className="text-sm text-gray-500">Select or create a cohort first.</p>
      ) : (
        <>
          <section data-wt="participants-needs-attention" className="surface-card mb-4 min-w-0 overflow-hidden">
            <button type="button" onClick={() => setAttentionOpen((v) => !v)} aria-expanded={attentionOpen} aria-controls="participants-needs-attention-body" className="flex w-full items-center gap-3 px-5 py-4 text-left sm:px-6">
              <div className="min-w-0 flex-1">
                <h3 className="text-base font-semibold text-gray-900">Needs attention</h3>
                <p className="mt-0.5 text-[13px] text-gray-600">
                  {[
                    absenceCounts.atRisk > 0 ? `${absenceCounts.atRisk} at risk of moving to the next cohort` : null,
                    absenceCounts.moved > 0 ? `${absenceCounts.moved} moved (can undo)` : null,
                    !loading && noGroupAdults.length > 0 ? `${noGroupAdults.length} not in a group` : null,
                    !loading && noGroupTeens > 0 ? `${noGroupTeens} ${noGroupTeens === 1 ? 'teen' : 'teens'} waiting for a Teen Support` : null,
                    completionById.size > 0 ? 'Profile completion' : null,
                  ].filter(Boolean).join(' · ') || 'Nothing needs you right now'}
                </p>
              </div>
              <span className={`inline-flex h-8 w-8 flex-none items-center justify-center text-gray-500 transition-transform ${attentionOpen ? 'rotate-90' : ''}`} aria-hidden="true">
                <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="m9 5 7 7-7 7" />
                </svg>
              </span>
            </button>
            {/* Kept mounted while folded, so the missed-classes card can report its numbers for the summary above. */}
            <div id="participants-needs-attention-body" className={attentionOpen ? 'px-3 pb-3 sm:px-4' : 'hidden'}>
          <AbsenceReviewCard className="mb-4" onCount={onAbsenceCount} />
          {!loading && (noGroupAdults.length > 0 || noGroupTeens > 0) && (
            <section data-wt="participants-no-group" className="surface-card mb-4 min-w-0 overflow-hidden">
              <button type="button" onClick={() => setNoGroupOpen((v) => !v)} aria-expanded={noGroupOpen} aria-controls="participants-no-group-body" className="flex w-full items-center gap-3 px-5 py-4 text-left sm:px-6">
                <div className="min-w-0 flex-1">
                  <h3 className="text-base font-semibold text-gray-900">Not in a group</h3>
                  <p className="mt-0.5 text-[13px] text-gray-600">
                    {noGroupAdults.length} {noGroupAdults.length === 1 ? 'person has' : 'people have'} no group yet{noGroupTeens > 0 ? `. ${noGroupTeens} ${noGroupTeens === 1 ? 'teen is' : 'teens are'} waiting for a Teen Support's group` : ''}.
                  </p>
                </div>
                <span className={`inline-flex h-8 w-8 flex-none items-center justify-center text-gray-500 transition-transform ${noGroupOpen ? 'rotate-90' : ''}`} aria-hidden="true">
                  <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="m9 5 7 7-7 7" />
                  </svg>
                </span>
              </button>
              {noGroupOpen && (
              <div id="participants-no-group-body" className="px-5 pb-4 sm:px-6">
              {noGroupAdults.length > 0 && (
                <ul className="divide-y divide-gray-100">
                  {(noGroupShowAll ? noGroupAdults : noGroupAdults.slice(0, 8)).map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-3 py-2">
                      <span className="min-w-0 truncate text-sm font-medium text-gray-900">{p.fullName}</span>
                      {canEdit && (
                        <button type="button" onClick={() => openAssign(p)} className="flex-none rounded-2xl bg-primary px-3.5 py-1.5 text-xs font-semibold text-white active:scale-95">
                          {onTeenPath(p) ? 'Choose a Teen Support' : 'Add to a group'}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {noGroupAdults.length > 8 && (
                <button type="button" onClick={() => setNoGroupShowAll((v) => !v)} className="mt-2 text-xs font-semibold text-primary-dark hover:underline">
                  {noGroupShowAll ? 'Show fewer' : `Show all ${noGroupAdults.length}`}
                </button>
              )}
              </div>
              )}
            </section>
          )}
          {completionById.size > 0 && (
            <div data-wt="participants-completion" className="mb-4">
              <ProfileCompletionCard
                participants={activeCounted}
                completionById={completionById}
                teenGroupIds={teenGroupIds}
                onRemind={canEdit ? () => setRemindOpen(true) : undefined}
                onShowIncomplete={(scope) => {
                  // The card counts active people, so land on the active list with the same adults / teens choice.
                  setShowArchived(false);
                  setFilters((prev) => ({ ...prev, profile: ['incomplete'], ...(scope === 'all' ? {} : { people: [scope === 'teens' ? 'teen' : 'adult'] }) }));
                }}
              />
            </div>
          )}
            </div>
          </section>
          {quickChips.length > 0 && (
            <div data-wt="participants-quick-filters" className="-mx-4 mb-3 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0" role="group" aria-label="Quick filters">
              {quickChips.map((c) => {
                const on = c.on;
                return (
                  <button
                    key={c.key}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleChip(c.key)}
                    className={`inline-flex flex-none items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-1.5 text-[13px] font-semibold shadow-[0_1px_2px_rgba(17,24,39,0.06)] active:scale-95 ${on ? 'bg-primary text-white' : 'bg-white text-gray-700 hover:bg-gray-50'}`}
                  >
                    {c.label}
                    <span className={`rounded-full px-1.5 text-[11px] ${on ? 'bg-white/25 text-white' : 'bg-gray-100 text-gray-600'}`}>{c.count}</span>
                  </button>
                );
              })}
            </div>
          )}
          <div data-wt="participants-filters" className="mb-4">
            <FilterBar
              groups={filterGroups}
              value={filters}
              onChange={setFilters}
              countAside={classRecords.size > 0 ? <ClassDotsLegend /> : undefined}
              toggles={[
                { key: 'archived', label: 'Show archived', value: showArchived, onChange: setShowArchived, hint: 'Look at archived participants instead of active ones.' },
                { key: 'notJoining', label: 'Show no response and next cohort', value: showNotJoining, onChange: setShowNotJoining, hint: 'Also list people whose sign-up status is No Response or Will Join Next Cohort, including those archived when they were moved.' },
              ]}
              search={
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search name or phone…"
                  aria-label="Search participants"
                  className="w-full rounded-2xl border border-gray-200 bg-white px-4 py-[11px] text-sm shadow-[0_2px_10px_-4px_rgba(17,24,39,0.08)] focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
              }
              searching={search.trim().length > 0 || !!activeQuick}
              onClear={() => { setSearch(''); setQuick(null); }}
              shown={displayed.filter((p) => !p.isTest).length}
              total={counted.filter(onShow).length}
              noun={showArchived ? 'archived participants' : 'participants'}
            />
          </div>

          {loading ? (
            <PageLoader />
          ) : displayed.length === 0 ? (
            <div className="rounded-2xl bg-gray-50/80 py-12 text-center">
              <p className="text-sm text-gray-500">{participants.length === 0 ? 'No participants yet. Add one or import a list.' : 'No participants match these filters.'}</p>
            </div>
          ) : (
            <>
            {/* Phones: one card per person. From tablet size up, the table below. */}
            <ul data-wt="participants-cards" className="divide-y divide-gray-100 overflow-hidden rounded-[22px] bg-white shadow-[0_1px_2px_rgba(17,24,39,0.04),0_8px_24px_-14px_rgba(17,24,39,0.18)] md:hidden">
              {displayed.map((p) => {
                // Will Join Next Cohort shows as the Next cohort tag below instead.
                const registration = p.followUpStatus && p.followUpStatus !== 'NEXT_COHORT' ? REGISTRATION_STATUS_META[p.followUpStatus] : null;
                const support = p.groupId ? supportByGroupId.get(p.groupId) : null;
                const line = [p.groupName, support].filter(Boolean).join(' · ') || (p.phone ? `${isTeenAgeRange(p.ageRange) ? 'Guardian ' : ''}${p.phone}` : 'No group yet');
                return (
                  <li key={p.id} className="py-2.5 pl-4 pr-2">
                    <div className="flex items-center gap-3">
                      <Link to={`/participants/${p.id}`} onClick={(e) => openPanel(e, p.id)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                        <Avatar name={p.fullName} avatarUrl={p.avatarUrl} size="md" />
                        <span className="min-w-0 flex-1">
                          <span className="block line-clamp-2 text-[15px] font-semibold leading-tight text-gray-900">{p.fullName}</span>
                          <span className="block truncate text-[12.5px] text-gray-500">{line}</span>
                        </span>
                      </Link>
                      {registration && <span className={`flex-none whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${registration.tone}`}>{registration.label}</span>}
                      <div className="flex-none">{renderMenu(p)}</div>
                    </div>
                    {classRecords.has(p.id) && <div className="pl-[52px] pt-1"><ClassDots record={classRecords.get(p.id)} /></div>}
                    {/* Only what needs a look: concerns, retaking, test and so on. */}
                    <div className="flex flex-wrap items-center gap-1 pl-[52px] pr-2 empty:hidden [&>*]:!ml-0 [&>*]:mt-1">{renderChips(p)}</div>
                  </li>
                );
              })}
            </ul>
            <div data-wt="participants-table" className="hidden overflow-x-auto surface-card md:block">
              <table className="min-w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-100 bg-primary/5">
                    <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">Name</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">Phone</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">Group</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">Gender</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">Age range</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">Attendance</th>
                    <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">Support</th>
                    <th className="sticky right-0 z-10 bg-gray-50 px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-gray-500">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {displayed.map((p) => (
                    <tr key={p.id} className="hover:bg-gray-50/30">
                      <td className="px-4 py-3 font-medium text-gray-900">
                        <Link to={`/participants/${p.id}`} onClick={(e) => openPanel(e, p.id)} className="text-left hover:text-primary hover:underline">{p.fullName}</Link>
                        {renderChips(p)}
                      </td>
                      <td className="px-4 py-3 text-gray-500">
                        {p.phone ?? '—'}
                        {p.phone && isTeenAgeRange(p.ageRange) && <span className="block text-[11px] font-semibold text-gray-400">Guardian’s number</span>}
                      </td>
                      <td className="px-4 py-3 text-gray-500">{p.groupName ?? '—'}</td>
                      <td className="px-4 py-3 text-gray-600">
                        {normaliseGender(p.gender) ?? <span className="text-gray-400">—</span>}
                      </td>
                      <td className="px-4 py-3 text-gray-600">
                        {normaliseAgeRange(p.ageRange) ?? p.ageRange ?? <span className="text-gray-400">—</span>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3"><ClassDots record={classRecords.get(p.id)} /></td>
                      <td className="px-4 py-3">
                        {p.groupId && supportByGroupId.get(p.groupId) ? (
                          <span className="rounded-full bg-violet-100/80 px-2.5 py-0.5 text-xs font-semibold text-violet-700">
                            {supportByGroupId.get(p.groupId)}
                          </span>
                        ) : (
                          <span className="text-gray-400">—</span>
                        )}
                      </td>
                      <td className="sticky right-0 bg-white px-4 py-3 text-right">
                        <div className="flex justify-end">
                          {renderMenu(p)}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </>
          )}
        </>
      )}

      <ParticipantModal
        isOpen={addOpen}
        onClose={() => { setAddOpen(false); setEditing(null); }}
        onSaved={(p, crossed) => {
          if (!editing) setLoginFor(p);
          if (crossed) void load(true);
          setParticipants((prev) => {
            const idx = prev.findIndex((x) => x.id === p.id);
            const next = idx >= 0 ? prev.map((x) => x.id === p.id ? p : x) : [...prev, p];
            return sortByText(next, (participant) => participant.fullName);
          });
        }}
        cohortId={activeCohort?.id ?? ''}
        existing={editing}
        users={supportUsers}
      />

      {healthFor && healthById.get(healthFor.id) && people && (
        <HealthReasonModal
          name={healthFor.fullName}
          health={healthById.get(healthFor.id)!.health}
          detail={missById.get(healthFor.id) ?? null}
          rules={people.rules}
          supportName={healthFor.groupId ? supportByGroupId.get(healthFor.groupId) ?? null : null}
          hasGroup={!!healthFor.groupId}
          isTeen={isTeen(healthFor)}
          profileTo={`/participants/${healthFor.id}`}
          onClose={() => setHealthForId(null)}
        />
      )}
      <ModalShell
        isOpen={!!loginFor}
        onClose={() => setLoginFor(null)}
        title="Login details"
        subtitle={loginFor ? `${loginFor.fullName} was added. Send them their login for the app.` : undefined}
      >
        {loginFor && <LoginDetailsCard participantId={loginFor.id} email={loginFor.email} startDate={cohorts.find((c) => c.id === loginFor.cohortId)?.startDate} defaultOpen />}
      </ModalShell>

      <ModalShell
        isOpen={!!resetFor}
        onClose={() => setResetFor(null)}
        title="Reset password"
        subtitle={resetFor ? `They get a new first-time code. Send it to ${resetFor.fullName.split(' ')[0]} straight after.` : undefined}
      >
        {resetFor && <LoginDetailsCard participantId={resetFor.id} email={resetFor.email} startDate={cohorts.find((c) => c.id === resetFor.cohortId)?.startDate} defaultOpen />}
      </ModalShell>

      <RequestInfoModal isOpen={requestInfoOpen} onClose={() => setRequestInfoOpen(false)} />

      <ImportModal
        isOpen={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={(ps) => setParticipants((prev) => sortByText([...prev, ...ps], (participant) => participant.fullName))}
        onUpserted={(created, updated) => setParticipants((prev) => {
          const updatedById = new Map(updated.map((p) => [p.id, p]));
          const merged = prev.map((p) => updatedById.get(p.id) ?? p);
          return sortByText([...merged, ...created], (participant) => participant.fullName);
        })}
        cohortId={activeCohort?.id ?? ''}
        existingParticipants={participants}
      />

      <ConfirmationModal
        isOpen={!!archiveTarget}
        onClose={() => setArchiveTarget(null)}
        onConfirm={() => { void handleArchive(); }}
        title="Archive participant"
        message={`Archive ${archiveTarget?.fullName}? They will no longer appear in attendance.`}
        confirmText="Archive"
      />

      <ConfirmationModal
        isOpen={!!firstTimeTarget}
        onClose={() => setFirstTimeTarget(null)}
        onConfirm={() => { void handleFirstTimeReset(); }}
        title={`Reset for ${firstTimeTarget?.fullName ?? 'this participant'}?`}
        message="Next time they sign in it feels brand new: the welcome and page tours and the Get the app prompt show again. Their attendance, group, messages and Faith Project are not touched."
        type="warning"
        confirmText="Reset"
      />

      <ConfirmationModal
        isOpen={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => { void handleDelete(); }}
        title="Delete permanently"
        message={`Permanently delete ${deleteTarget?.fullName}? This cannot be undone — all their attendance records will also be removed.`}
        confirmText="Delete permanently"
      />

      <AdjustJourneyModal
        isOpen={!!journeyFor}
        name={journeyFor?.fullName}
        current={null}
        inGroup={!!journeyFor?.groupId}
        onClose={() => setJourneyFor(null)}
        onSave={async (stage, note) => {
          const p = journeyFor;
          if (!p || !user) return;
          if (stage === 'NEXT_COHORT') {
            await nextCohortApi.move(p, note, user.id);
            setParticipants((prev) => prev.map((x) => x.id === p.id ? { ...x, status: 'ARCHIVED' } : x));
            toast({ message: `${p.fullName} moved to the next cohort` });
          } else {
            await participantStageChangesApi.create({ participantId: p.id, stage, note, changedById: user.id });
            toast({ message: `${p.fullName} moved to ${JOURNEY_STAGES.find((s) => s.stage === stage)?.label}` });
          }
          setJourneyFor(null);
        }}
      />

      <RetakeMarkModal
        participant={retakeMarking}
        onClose={() => setRetakeMarking(null)}
        onSave={(note) => retakeMarking ? handleRetakeUpdate(retakeMarking, {
          retakeStatus: 'CONFIRMED',
          retakeNote: note,
          retakeCheckedById: user?.id ?? null,
          retakeCheckedAt: new Date().toISOString(),
        }) : undefined}
      />

      {exportOpen && (
        <ParticipantsExportPopup participants={displayed} cohortName={activeCohort?.name ?? 'Cohort'} subtitle={exportSubtitle} onClose={() => setExportOpen(false)} />
      )}

      <ConfirmReachModal
        isOpen={remindOpen}
        onClose={() => setRemindOpen(false)}
        onConfirm={() => void sendProfileReminder()}
        title="Remind everyone missing details?"
        message="They get a message in the app, and a phone alert if they have alerts on, asking them to complete their profile. Only adults with an incomplete profile are included; teens have no login of their own."
        names={remindTargets.map((p) => p.fullName)}
        confirmText="Send reminder"
        busy={reminding}
      />

      {panelPerson && (
        <ParticipantSidePanel
          participant={panelPerson}
          supportName={panelPerson.groupId ? supportByGroupId.get(panelPerson.groupId) ?? null : null}
          isTeen={isTeen(panelPerson)}
          record={classRecords.get(panelPerson.id)}
          signedIn={signedInIds ? signedInIds.has(panelPerson.id) : null}
          alertsOff={noAlertsIds.has(panelPerson.id)}
          appLine={appUseLine(appDetails[panelPerson.id])}
          completion={completionById.get(panelPerson.id)}
          canAssign={canEdit}
          onAssign={() => openAssign(panelPerson)}
          assignLabel={onTeenPath(panelPerson) ? 'Choose a Teen Support' : 'Add to a group'}
          onClose={() => setPanelId(null)}
          escapeBlocked={dialogOpen}
        />
      )}

      <TeenMoveModal
        teen={movingTeen}
        supportsById={supportsById}
        onClose={() => setMovingTeen(null)}
        onMoved={(message) => { toast({ message }); void load(true); }}
      />

      <AssignGroupModal
        participant={assigning}
        groups={adultGroups}
        participants={participants}
        supportsById={supportsById}
        onClose={() => setAssigning(null)}
        onAssigned={(participantId, group) => {
          setParticipants((prev) => prev.map((x) =>
            x.id === participantId
              ? { ...x, groupId: group?.id ?? null, groupName: group?.name ?? null }
              : x
          ));
        }}
      />
    </div>
  );
};

export default AdminParticipantsPage;
