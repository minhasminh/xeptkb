export type BaseRole =
  | 'teacher'
  | 'principal'
  | 'vice_principal'
  | 'youth_union_leader';

export type ConcurrentRole =
  | 'head_dept'
  | 'deputy_dept'
  | 'homeroom'
  | 'council_secretary'
  | 'it_coordinator'
  | 'nursing_infant';

export type ExtraDuty =
  | 'enrichment'
  | 'tutoring'
  | 'club_advisor'
  | 'intensive_teaching';

export interface ClassRoom {
  id: string; // e.g., '6/1'
  name: string; // e.g., '6/1'
  grade: number; // 6, 7, 8, 9
}

export interface TeacherFixedSlot {
  day: number; // 0 = Thứ 2 ... 5 = Thứ 7
  period: number; // 0..3 = Sáng T1..T4, 4..7 = Chiều T1..T4
  assignmentId: string;
  classId: string;
  subject: string;
}

export interface Teacher {
  id: string; // Unique code: GV01..GV26
  fullName: string;
  shortName: string; // Concise timetable display name, e.g., 'M.Trang (Toán)'
  qualification?: string; // Trình độ, e.g., 'ĐH Văn', 'Th sĩ Toán'
  department: string; // Main subject specialization
  baseRole: BaseRole;
  roles: ConcurrentRole[];
  extraDuties?: ExtraDuty[]; // Bồi dưỡng (+2), Phụ đạo (+2), Phụ trách câu lạc bộ (+2), Dạy tăng cường (+4)
  homeroomClassId?: string;
  note?: string; // Ghi chú, e.g., 'Bồi dưỡng KHTN (S) 9'
  unavailableSlots: string[]; // "day-period", e.g., "0-1" = Thứ 2 Tiết 2
  fixedSlots?: TeacherFixedSlot[]; // Tiết dạy cố định do GV/BGH chỉ định trước
  maxSessionsPerWeek?: number; // Số buổi dạy tối đa/tuần riêng cho GV (4, 5, 6, 7, 8; bỏ trống = theo cấu hình chung)
}

export const TEACHER_SESSION_OPTIONS = [4, 5, 6, 7, 8] as const;

export function getEffectiveTeacherMaxSessions(
  teacher: Pick<Teacher, 'maxSessionsPerWeek'> | undefined,
  globalMaxSessions: number
): number {
  if (
    typeof teacher?.maxSessionsPerWeek === 'number' &&
    Number.isFinite(teacher.maxSessionsPerWeek) &&
    teacher.maxSessionsPerWeek > 0
  ) {
    return teacher.maxSessionsPerWeek;
  }
  return globalMaxSessions;
}

export interface TeachingAssignment {
  id: string;
  teacherId: string;
  subject: string;
  classId: string;
  periodsPerWeek: number;
  allowDoublePeriod: boolean;
  isActive?: boolean; // Default true: false = tạm nghỉ (không tính tiết & không xếp TKB giai đoạn hiện tại)
}

export function isAssignmentActive(assignment: Pick<TeachingAssignment, 'isActive'> | null | undefined): boolean {
  return assignment?.isActive !== false;
}

export interface TimetableSlot {
  id: string;
  classId: string;
  day: number; // 0 = Thứ 2 ... 5 = Thứ 7
  period: number; // 0..3 = Sáng T1..T4, 4..7 = Chiều T1..T4 (tối đa 7–8 tiết/ngày)
  subject: string;
  teacherId: string | null; // null for Chào Cờ
  assignmentId: string | null;
  locked: boolean;
  isFlagSalute?: boolean;
  isFixed?: boolean; // True when pinned from Teacher.fixedSlots
}

export type ScheduleConstraintKey =
  | 'noWednesdayAfternoon'
  | 'noGrade9FridayAfternoon'
  | 'noGrade8FridayMorning'
  | 'homeroomTeachMondayMorning'
  | 'mathLitMaxTwoAdjacentPerSession'
  | 'englishMaxOnePerSession'
  | 'hdtnMaxOnePerDay'
  | 'gdtcMaxOnePerDaySpaced'
  | 'gdtcRequireDoublePeriod'
  | 'noItAfterPe'
  | 'noMusicArtOverlap'
  | 'maxTeacherSessionsPerWeek'
  | 'maxTeacherSixSessionsPerWeek'
  | 'maxTeacherGapsPerWeek'
  | 'teacherBothMorningAndAfternoon'
  | 'limitTeacherFourPerSessionAndSevenPerDay'
  | 'minTeacherPeriodsPerSession'
  | 'maxPeriodsPerDay';

export const DEFAULT_CONSTRAINT_PRIORITY_ORDER: readonly ScheduleConstraintKey[] = [
  'noWednesdayAfternoon',
  'noGrade9FridayAfternoon',
  'noGrade8FridayMorning',
  'homeroomTeachMondayMorning',
  'mathLitMaxTwoAdjacentPerSession',
  'englishMaxOnePerSession',
  'hdtnMaxOnePerDay',
  'gdtcMaxOnePerDaySpaced',
  'gdtcRequireDoublePeriod',
  'noItAfterPe',
  'noMusicArtOverlap',
  'maxTeacherSessionsPerWeek',
  'maxTeacherSixSessionsPerWeek',
  'maxTeacherGapsPerWeek',
  'teacherBothMorningAndAfternoon',
  'limitTeacherFourPerSessionAndSevenPerDay',
  'minTeacherPeriodsPerSession',
  'maxPeriodsPerDay',
] as const;

export function normalizeConstraintPriorityOrder(
  order?: readonly ScheduleConstraintKey[] | null
): ScheduleConstraintKey[] {
  const validSet = new Set<ScheduleConstraintKey>(DEFAULT_CONSTRAINT_PRIORITY_ORDER);
  const result: ScheduleConstraintKey[] = [];
  const seen = new Set<ScheduleConstraintKey>();
  if (Array.isArray(order)) {
    for (const item of order) {
      if (validSet.has(item) && !seen.has(item)) {
        seen.add(item);
        result.push(item);
      }
    }
  }
  for (const defItem of DEFAULT_CONSTRAINT_PRIORITY_ORDER) {
    if (!seen.has(defItem)) {
      seen.add(defItem);
      result.push(defItem);
    }
  }
  return result;
}

export interface ScheduleConfig {
  includeSaturday: boolean;
  noWednesdayAfternoon?: boolean; // Default true: không dạy chiều Thứ 4 (day=2, period>=4)
  noGrade9FridayAfternoon?: boolean; // Default true: không dạy chiều Thứ 6 đối với khối 9 (phụ đạo & bồi dưỡng HSG)
  noGrade8FridayMorning?: boolean; // Default true: không dạy sáng Thứ 6 đối với khối 8 (phụ đạo & bồi dưỡng HSG)
  morningPeriods: number; // Default 4 (Sáng T1-T4, max 4/buổi)
  afternoonPeriods: number; // Default 4 (Chiều T1-T4, max 4/buổi)
  maxPeriodsPerDay: number; // Default 8 (7–8 tiết/ngày)
  preferMaxSevenPeriodsPerDay?: boolean; // Default true: ưu tiên dạy ≤ 7 tiết/ngày
  minTeacherPeriodsPerSession?: number; // Default 2: mỗi GV mỗi buổi dạy từ 2 đến 4 tiết
  preferTeacherThreePeriodsPerSession?: boolean; // Default true: ưu tiên mỗi buổi dạy 3 tiết
  maxTeacherSessionsPerWeek?: number; // Effective cap (5, 6, 7; 0 = không giới hạn)
  maxTeacherFiveSessionsEnabled?: boolean; // Bật/tắt ràng buộc 5 buổi/tuần
  maxTeacherFiveSessionsMode?: TeacherFiveSessionsMode; // 'max5' | 'pref_under6'
  maxTeacherSixSessionsEnabled?: boolean; // Bật/tắt ràng buộc 6 buổi/tuần (hoặc chọn linh hoạt)
  maxTeacherSixSessionsMode?: TeacherSixSessionsMode; // 'max6' | 'max6_pref_under6' | 'range6_7_pref6' | 'max7'
  preferTeacherSixSessionsPerWeek?: boolean; // Default true: ưu tiên xếp mỗi GV ≤ 6 buổi/tuần
  preferTeacherUnderSixSessionsPerWeek?: boolean; // Default true: ưu tiên xếp mỗi GV dạy ≤ 5 buổi/tuần (nếu được)
  maxTeacherGapsPerWeek?: number; // Default 2: mỗi GV lủng tiết tối đa 2 tiết/tuần (0 = không giới hạn)
  limitTeacherFourPerSessionAndSevenPerDay?: boolean; // Default true: hạn chế tối đa GV dạy 4 tiết/buổi, 7 tiết/ngày và dưới 2 tiết/buổi (ưu tiên 3 tiết/buổi, tối đa ≤ 7 tiết/ngày, không vượt quá 7 tiết/ngày)
  hdtnMaxOnePerDay?: boolean; // Default true: riêng môn HĐTN không dạy quá 1 tiết/lớp/ngày
  gdtcMaxOnePerDaySpaced?: boolean; // Default true: môn GDTC mỗi ngày mỗi lớp chỉ học 1 tiết
  gdtcRequireDoublePeriod?: boolean; // Default false: môn GDTC bắt buộc dạy tiết đôi (2 tiết liên tục/lớp trong cùng một buổi)
  englishMaxOnePerSession?: boolean; // Default true: môn Tiếng Anh mỗi lớp học tối đa 1 tiết/buổi
  mathLitMaxTwoAdjacentPerSession?: boolean; // Default true: môn Ngữ văn, Toán học nhiều nhất 2 tiết/lớp/buổi; nếu có 2 tiết thì xếp gần nhau
  noItAfterPe?: boolean; // Default true: không bố trí môn Tin học ngay sau tiết GDTC trong cùng buổi
  noMusicArtOverlap?: boolean; // Default true: môn Âm nhạc không dạy cùng tiết với môn Mĩ thuật (ưu tiên mỗi môn dạy một buổi)
  homeroomTeachMondayMorning?: boolean; // Default true: GVCN phải có tiết dạy vào Sáng Thứ 2
  teacherBothMorningAndAfternoon?: boolean; // Default true: ưu tiên (nếu được) mỗi GV có tiết dạy cả buổi sáng và buổi chiều
  constraintPriorityOrder?: ScheduleConstraintKey[]; // Trật tự ưu tiên các ràng buộc khi xếp TKB tự động (từ trên xuống dưới)
  schoolYear: string;
  semester: string;
  effectiveDate: string;
}

export type TeacherFiveSessionsMode = 'max5' | 'pref_under6';
export type TeacherSixSessionsMode = 'max6' | 'max6_pref_under6' | 'range6_7_pref6' | 'max7';

export function getTeacherSessionConstraintState(config: ScheduleConfig): {
  fiveEnabled: boolean;
  fiveMode: TeacherFiveSessionsMode;
  sixEnabled: boolean;
  sixMode: TeacherSixSessionsMode;
} {
  const cap = config.maxTeacherSessionsPerWeek ?? 5;
  const fiveEnabled =
    typeof config.maxTeacherFiveSessionsEnabled === 'boolean'
      ? config.maxTeacherFiveSessionsEnabled
      : cap === 5 || (cap === 0 && (config.preferTeacherUnderSixSessionsPerWeek ?? false));
  const fiveMode: TeacherFiveSessionsMode =
    config.maxTeacherFiveSessionsMode ?? (cap === 5 ? 'max5' : 'pref_under6');
  const sixEnabled =
    typeof config.maxTeacherSixSessionsEnabled === 'boolean'
      ? config.maxTeacherSixSessionsEnabled
      : cap >= 5;
  const sixMode: TeacherSixSessionsMode =
    config.maxTeacherSixSessionsMode ??
    (cap === 6
      ? (config.preferTeacherUnderSixSessionsPerWeek ?? false)
        ? 'max6_pref_under6'
        : 'max6'
      : cap >= 7
        ? (config.preferTeacherSixSessionsPerWeek ?? true)
          ? 'range6_7_pref6'
          : 'max7'
        : 'max6');
  return { fiveEnabled, fiveMode, sixEnabled, sixMode };
}

export function composeTeacherSessionConfig(
  fiveEnabled: boolean,
  fiveMode: TeacherFiveSessionsMode,
  sixEnabled: boolean,
  sixMode: TeacherSixSessionsMode
): Pick<
  ScheduleConfig,
  | 'maxTeacherFiveSessionsEnabled'
  | 'maxTeacherFiveSessionsMode'
  | 'maxTeacherSixSessionsEnabled'
  | 'maxTeacherSixSessionsMode'
  | 'maxTeacherSessionsPerWeek'
  | 'preferTeacherSixSessionsPerWeek'
  | 'preferTeacherUnderSixSessionsPerWeek'
> {
  const cap5 = fiveEnabled && fiveMode === 'max5' ? 5 : 0;
  const cap6 = sixEnabled ? (sixMode === 'max6' || sixMode === 'max6_pref_under6' ? 6 : 7) : 0;
  let maxTeacherSessionsPerWeek = 0;
  if (cap5 > 0 && cap6 > 0) maxTeacherSessionsPerWeek = Math.min(cap5, cap6);
  else if (cap5 > 0) maxTeacherSessionsPerWeek = cap5;
  else if (cap6 > 0) maxTeacherSessionsPerWeek = cap6;

  const preferTeacherUnderSixSessionsPerWeek =
    fiveEnabled || (sixEnabled && sixMode === 'max6_pref_under6');
  const preferTeacherSixSessionsPerWeek =
    fiveEnabled || (sixEnabled && sixMode !== 'max7');

  return {
    maxTeacherFiveSessionsEnabled: fiveEnabled,
    maxTeacherFiveSessionsMode: fiveMode,
    maxTeacherSixSessionsEnabled: sixEnabled,
    maxTeacherSixSessionsMode: sixMode,
    maxTeacherSessionsPerWeek,
    preferTeacherSixSessionsPerWeek,
    preferTeacherUnderSixSessionsPerWeek,
  };
}

export function getMathOrLitSubjectKey(
  subject: string | null | undefined
): 'Toán' | 'Ngữ văn' | null {
  if (!subject) return null;
  const norm = subject.trim().toLocaleLowerCase('vi-VN');
  if (norm === 'toán') return 'Toán';
  if (norm === 'ngữ văn') return 'Ngữ văn';
  return null;
}

export function isMathOrLitSubject(subject: string | null | undefined): boolean {
  return getMathOrLitSubjectKey(subject) !== null;
}

export function isPeSubject(subject: string | null | undefined): boolean {
  if (!subject) return false;
  const norm = subject.trim().toLocaleLowerCase('vi-VN');
  return norm === 'gdtc' || norm === 'giáo dục thể chất' || norm === 'thể dục';
}

export function isMusicSubject(subject: string | null | undefined): boolean {
  if (!subject) return false;
  const norm = subject.trim().toLocaleLowerCase('vi-VN');
  return norm === 'âm nhạc';
}

export function isArtSubject(subject: string | null | undefined): boolean {
  if (!subject) return false;
  const norm = subject.trim().toLocaleLowerCase('vi-VN');
  return norm === 'mĩ thuật' || norm === 'mỹ thuật';
}

export function isItAfterPePair(
  prevSubject: string | null | undefined,
  nextSubject: string | null | undefined,
  prevPeriod: number,
  nextPeriod: number,
  morningPeriods = MORNING_PERIODS
): boolean {
  if (prevSubject !== 'GDTC' || nextSubject !== 'Tin học') return false;
  if (nextPeriod !== prevPeriod + 1) return false;
  return (prevPeriod < morningPeriods) === (nextPeriod < morningPeriods);
}

export function isBlockedSchoolSlot(
  day: number,
  period: number,
  config: Pick<ScheduleConfig, 'morningPeriods' | 'noWednesdayAfternoon'>
): boolean {
  const morningCount = config.morningPeriods || MORNING_PERIODS;
  return (config.noWednesdayAfternoon ?? true) && day === 2 && period >= morningCount;
}

export function isBlockedClassSlot(
  day: number,
  period: number,
  grade: number | undefined,
  config: Pick<
    ScheduleConfig,
    'morningPeriods' | 'noWednesdayAfternoon' | 'noGrade9FridayAfternoon' | 'noGrade8FridayMorning'
  >
): boolean {
  if (isBlockedSchoolSlot(day, period, config)) return true;
  const morningCount = config.morningPeriods || MORNING_PERIODS;
  if (
    grade === 9 &&
    (config.noGrade9FridayAfternoon ?? true) &&
    day === 4 &&
    period >= morningCount
  ) {
    return true;
  }
  if (
    grade === 8 &&
    (config.noGrade8FridayMorning ?? true) &&
    day === 4 &&
    period < morningCount
  ) {
    return true;
  }
  return false;
}

export function getBlockedClassSlotLabel(
  day: number,
  period: number,
  grade: number | undefined,
  config: Pick<
    ScheduleConfig,
    'morningPeriods' | 'noWednesdayAfternoon' | 'noGrade9FridayAfternoon' | 'noGrade8FridayMorning'
  >
): string | null {
  if (isBlockedSchoolSlot(day, period, config)) return 'Nghỉ T4';
  const morningCount = config.morningPeriods || MORNING_PERIODS;
  if (
    grade === 9 &&
    (config.noGrade9FridayAfternoon ?? true) &&
    day === 4 &&
    period >= morningCount
  ) {
    return 'PĐ/BD K9';
  }
  if (
    grade === 8 &&
    (config.noGrade8FridayMorning ?? true) &&
    day === 4 &&
    period < morningCount
  ) {
    return 'PĐ/BD K8';
  }
  return null;
}

export interface MergedGradeBlockRun {
  startIdx: number;
  endIdx: number;
  grade: number;
  title: string;
  subtitle: string;
}

/**
 * Finds contiguous horizontal column runs (never crossing `splitIdx`) where all periods
 * in `sessionPeriods` on `day` are empty and blocked by a grade-specific PĐ/BD rule
 * (Grade 8 Friday morning or Grade 9 Friday afternoon), so renderers can merge them into
 * one clean framed box.
 */
export function findMergedGradeBlockedRuns(
  orderedClasses: ClassRoom[],
  splitIdx: number,
  day: number,
  sessionPeriods: readonly number[],
  config: Pick<
    ScheduleConfig,
    'morningPeriods' | 'noWednesdayAfternoon' | 'noGrade9FridayAfternoon' | 'noGrade8FridayMorning'
  >,
  hasSlot: (classId: string, day: number, period: number) => boolean
): MergedGradeBlockRun[] {
  const runs: MergedGradeBlockRun[] = [];
  const morningCount = config.morningPeriods || MORNING_PERIODS;
  const isAfternoon = sessionPeriods.length > 0 && sessionPeriods[0] >= morningCount;

  const isEligible = (cls: ClassRoom): boolean =>
    sessionPeriods.length > 0 &&
    sessionPeriods.every(
      (p) =>
        !hasSlot(cls.id, day, p) &&
        isBlockedClassSlot(day, p, cls.grade, config) &&
        !isBlockedSchoolSlot(day, p, config)
    );

  let i = 0;
  while (i < orderedClasses.length) {
    const cls = orderedClasses[i];
    if (!isEligible(cls)) {
      i++;
      continue;
    }
    const startHalf = splitIdx > 0 && i >= splitIdx;
    let j = i;
    while (
      j + 1 < orderedClasses.length &&
      orderedClasses[j + 1].grade === cls.grade &&
      (splitIdx <= 0 || (j + 1 >= splitIdx) === startHalf) &&
      isEligible(orderedClasses[j + 1])
    ) {
      j++;
    }
    runs.push({
      startIdx: i,
      endIdx: j,
      grade: cls.grade,
      title: `PHỤ ĐẠO / BỒI DƯỠNG HSG KHỐI ${cls.grade}`,
      subtitle: isAfternoon ? 'Nghỉ học chính khóa Chiều Thứ 6' : 'Nghỉ học chính khóa Sáng Thứ 6',
    });
    i = j + 1;
  }

  return runs;
}

export interface QuotaSummary {
  teacher: Teacher;
  baseQuota: number;
  reductions: { role: ConcurrentRole; label: string; amount: number }[];
  totalReduction: number;
  effectiveQuota: number;
  teachingPeriods: number; // Periods assigned on the timetable
  extraDuties: { duty: ExtraDuty; label: string; periods: number }[];
  extraPeriods: number; // Bồi dưỡng (+2) + Phụ đạo (+2)
  assignedPeriods: number; // teachingPeriods + extraPeriods
  diff: number; // assignedPeriods - effectiveQuota (>0 over, <0 under, 0 balanced)
  status: 'over' | 'under' | 'balanced';
}

export interface ConflictItem {
  id: string;
  type:
    | 'teacher_double_booking'
    | 'class_double_booking'
    | 'teacher_unavailable'
    | 'flag_salute_violation'
    | 'daily_limit_exceeded'
    | 'blocked_session_violation'
    | 'teacher_min_session_violation'
    | 'teacher_max_sessions_exceeded'
    | 'teacher_max_gaps_exceeded'
    | 'hdtn_daily_limit_exceeded'
    | 'gdtc_daily_spacing_violation'
    | 'gdtc_double_period_violation'
    | 'english_session_limit_exceeded'
    | 'math_lit_session_violation'
    | 'it_after_pe_violation'
    | 'music_art_overlap_violation'
    | 'homeroom_monday_morning_missing'
    | 'teacher_missing_morning_or_afternoon'
    | 'fixed_slot_violation';
  day: number;
  period: number;
  slotIds: string[];
  teacherId?: string;
  classId?: string;
  message: string;
}

export interface UnplacedUnit {
  assignmentId: string;
  classId: string;
  teacherId: string;
  subject: string;
  remainingPeriods: number;
  reason: string;
}

export interface ScheduleMetrics {
  totalPlaced: number;
  totalRequired: number;
  unplacedCount: number;
  totalTeacherGaps: number;
  doublePeriodsSatisfied: number;
  doublePeriodsRequested: number;
  elapsedMs: number;
  iterations: number;
}

export interface ScheduleResult {
  slots: TimetableSlot[];
  unplaced: UnplacedUnit[];
  metrics: ScheduleMetrics;
}

export interface SavedTimetableSnapshot {
  id: string;
  name: string;
  note?: string;
  savedAt: string;
  locked: boolean;
  effectiveDate: string;
  semester: string;
  schoolYear: string;
  config: ScheduleConfig;
  slots: TimetableSlot[];
  metrics: ScheduleMetrics | null;
  unplaced: UnplacedUnit[];
  stats: {
    totalPlaced: number;
    totalRequired: number;
    conflictCount: number;
    totalGaps: number;
    classCount: number;
    teacherCount: number;
  };
}

export const DAY_LABELS = [
  'Thứ 2',
  'Thứ 3',
  'Thứ 4',
  'Thứ 5',
  'Thứ 6',
  'Thứ 7',
] as const;

export const MORNING_PERIODS = 4;
export const AFTERNOON_PERIODS = 4;
export const MAX_PERIODS_PER_SESSION = 4;
export const MAX_PERIODS_PER_DAY = 8;

export interface PeriodMeta {
  index: number; // 0..3 = Sáng, 4..7 = Chiều
  periodNumber: number; // 1..8 (slot order in day)
  session: 'morning' | 'afternoon';
  sessionLabel: 'Sáng' | 'Chiều';
  sessionPeriod: number; // 1..4 (Sáng) or 1..4 (Chiều)
  label: string; // e.g., 'Sáng T1'
  fullLabel: string; // e.g., 'Buổi Sáng — Tiết 1'
}

export const PERIOD_META: readonly PeriodMeta[] = [
  { index: 0, periodNumber: 1, session: 'morning', sessionLabel: 'Sáng', sessionPeriod: 1, label: 'Sáng T1', fullLabel: 'Buổi Sáng — Tiết 1' },
  { index: 1, periodNumber: 2, session: 'morning', sessionLabel: 'Sáng', sessionPeriod: 2, label: 'Sáng T2', fullLabel: 'Buổi Sáng — Tiết 2' },
  { index: 2, periodNumber: 3, session: 'morning', sessionLabel: 'Sáng', sessionPeriod: 3, label: 'Sáng T3', fullLabel: 'Buổi Sáng — Tiết 3' },
  { index: 3, periodNumber: 4, session: 'morning', sessionLabel: 'Sáng', sessionPeriod: 4, label: 'Sáng T4', fullLabel: 'Buổi Sáng — Tiết 4' },
  { index: 4, periodNumber: 5, session: 'afternoon', sessionLabel: 'Chiều', sessionPeriod: 1, label: 'Chiều T1', fullLabel: 'Buổi Chiều — Tiết 1' },
  { index: 5, periodNumber: 6, session: 'afternoon', sessionLabel: 'Chiều', sessionPeriod: 2, label: 'Chiều T2', fullLabel: 'Buổi Chiều — Tiết 2' },
  { index: 6, periodNumber: 7, session: 'afternoon', sessionLabel: 'Chiều', sessionPeriod: 3, label: 'Chiều T3', fullLabel: 'Buổi Chiều — Tiết 3' },
  { index: 7, periodNumber: 8, session: 'afternoon', sessionLabel: 'Chiều', sessionPeriod: 4, label: 'Chiều T4', fullLabel: 'Buổi Chiều — Tiết 4' },
] as const;

export const MORNING_PERIOD_META = PERIOD_META.filter((p) => p.session === 'morning');
export const AFTERNOON_PERIOD_META = PERIOD_META.filter((p) => p.session === 'afternoon');

export const PERIOD_LABELS = PERIOD_META.map((p) => p.label);

export const BASE_ROLE_META: Record<BaseRole, { label: string; quota: number }> = {
  teacher: { label: 'Giáo viên', quota: 20 },
  principal: { label: 'Hiệu trưởng', quota: 2 },
  vice_principal: { label: 'Phó Hiệu trưởng', quota: 3 },
  youth_union_leader: { label: 'Phụ trách Đội', quota: 12 },
};

export const CONCURRENT_ROLE_META: Record<
  ConcurrentRole,
  { label: string; shortLabel: string; reduction: number }
> = {
  head_dept: { label: 'Tổ trưởng chuyên môn', shortLabel: 'Tổ trưởng', reduction: 3 },
  deputy_dept: { label: 'Tổ phó chuyên môn', shortLabel: 'Tổ phó', reduction: 1 },
  homeroom: { label: 'Giáo viên chủ nhiệm', shortLabel: 'GVCN', reduction: 4 },
  council_secretary: { label: 'Thư ký hội đồng', shortLabel: 'TKHĐ', reduction: 3 },
  it_coordinator: { label: 'Phụ trách CNTT', shortLabel: 'PT CNTT', reduction: 3 },
  nursing_infant: {
    label: 'GV nữ nuôi con dưới 12 tháng tuổi',
    shortLabel: 'Nuôi con <12T',
    reduction: 3,
  },
};

export const EXTRA_DUTY_META: Record<
  ExtraDuty,
  { label: string; shortLabel: string; periods: number }
> = {
  enrichment: { label: 'Bồi dưỡng', shortLabel: 'Bồi dưỡng', periods: 2 },
  tutoring: { label: 'Phụ đạo', shortLabel: 'Phụ đạo', periods: 2 },
  club_advisor: { label: 'Phụ trách câu lạc bộ', shortLabel: 'PT CLB', periods: 2 },
  intensive_teaching: { label: 'Dạy tăng cường', shortLabel: 'Dạy tăng cường', periods: 4 },
};

export const SUBJECT_LIST = [
  'Toán',
  'Ngữ văn',
  'Tiếng Anh',
  'KHTN (L)',
  'KHTN (H)',
  'KHTN (S)',
  'LS&ĐL (S)',
  'LS&ĐL (Đ)',
  'GDCD',
  'Tin học',
  'AI',
  'Công nghệ',
  'GDTC',
  'Âm nhạc',
  'Mĩ thuật',
  'HĐTN',
  'GDĐP',
] as const;

export interface SubjectColorStyle {
  bg: string;
  text: string;
  border: string;
  accent: string;
}

export const SUBJECT_COLORS: Record<string, SubjectColorStyle> = {
  'Chào Cờ': {
    bg: 'bg-indigo-100',
    text: 'text-indigo-950',
    border: 'border-indigo-300',
    accent: 'bg-indigo-600',
  },
  'Toán': {
    bg: 'bg-blue-100',
    text: 'text-blue-950',
    border: 'border-blue-300',
    accent: 'bg-blue-600',
  },
  'Ngữ văn': {
    bg: 'bg-rose-100',
    text: 'text-rose-950',
    border: 'border-rose-300',
    accent: 'bg-rose-600',
  },
  'Tiếng Anh': {
    bg: 'bg-purple-100',
    text: 'text-purple-950',
    border: 'border-purple-300',
    accent: 'bg-purple-600',
  },
  'KHTN (L)': {
    bg: 'bg-cyan-100',
    text: 'text-cyan-950',
    border: 'border-cyan-300',
    accent: 'bg-cyan-600',
  },
  'KHTN (H)': {
    bg: 'bg-teal-100',
    text: 'text-teal-950',
    border: 'border-teal-300',
    accent: 'bg-teal-600',
  },
  'KHTN (S)': {
    bg: 'bg-emerald-100',
    text: 'text-emerald-950',
    border: 'border-emerald-300',
    accent: 'bg-emerald-600',
  },
  'LS&ĐL (S)': {
    bg: 'bg-amber-100',
    text: 'text-amber-950',
    border: 'border-amber-300',
    accent: 'bg-amber-600',
  },
  'LS&ĐL (Đ)': {
    bg: 'bg-orange-100',
    text: 'text-orange-950',
    border: 'border-orange-300',
    accent: 'bg-orange-600',
  },
  'GDCD': {
    bg: 'bg-lime-100',
    text: 'text-lime-950',
    border: 'border-lime-300',
    accent: 'bg-lime-600',
  },
  'Tin học': {
    bg: 'bg-sky-100',
    text: 'text-sky-950',
    border: 'border-sky-300',
    accent: 'bg-sky-600',
  },
  'AI': {
    bg: 'bg-violet-100',
    text: 'text-violet-950',
    border: 'border-violet-300',
    accent: 'bg-violet-600',
  },
  'Công nghệ': {
    bg: 'bg-slate-200/80',
    text: 'text-slate-900',
    border: 'border-slate-300',
    accent: 'bg-slate-600',
  },
  'GDTC': {
    bg: 'bg-green-100',
    text: 'text-green-950',
    border: 'border-green-300',
    accent: 'bg-green-600',
  },
  'Âm nhạc': {
    bg: 'bg-fuchsia-100',
    text: 'text-fuchsia-950',
    border: 'border-fuchsia-300',
    accent: 'bg-fuchsia-600',
  },
  'Mĩ thuật': {
    bg: 'bg-pink-100',
    text: 'text-pink-950',
    border: 'border-pink-300',
    accent: 'bg-pink-600',
  },
  'HĐTN': {
    bg: 'bg-yellow-100',
    text: 'text-yellow-950',
    border: 'border-yellow-300',
    accent: 'bg-yellow-500',
  },
  'GDĐP': {
    bg: 'bg-stone-200/80',
    text: 'text-stone-900',
    border: 'border-stone-300',
    accent: 'bg-stone-600',
  },
};

export function getSubjectColor(subject: string): SubjectColorStyle {
  return (
    SUBJECT_COLORS[subject] ?? {
      bg: 'bg-slate-100',
      text: 'text-slate-900',
      border: 'border-slate-300',
      accent: 'bg-slate-500',
    }
  );
}

export function slotKey(day: number, period: number): string {
  return `${day}-${period}`;
}

export function formatHomeroomShortUpper(teacher: Teacher | undefined): string {
  if (!teacher) return '';
  const parts = teacher.fullName.trim().split(/\s+/).filter(Boolean);
  const lastTwo = parts.length >= 2 ? parts.slice(-2).join(' ') : (parts[0] ?? '');
  return lastTwo.toLocaleUpperCase('vi-VN');
}

export function getOrderedTemplateHalves(
  classes: ClassRoom[],
  session: 'morning' | 'afternoon'
): { left: ClassRoom[]; right: ClassRoom[] } {
  const g6 = classes.filter((c) => c.grade === 6);
  const g9 = classes.filter((c) => c.grade === 9);
  const g7 = classes.filter((c) => c.grade === 7);
  const g8 = classes.filter((c) => c.grade === 8);
  const other = classes.filter(
    (c) => c.grade !== 6 && c.grade !== 7 && c.grade !== 8 && c.grade !== 9
  );
  const block69 = [...g6, ...g9];
  const block78 = [...g7, ...g8, ...other];
  return session === 'morning'
    ? { left: block69, right: block78 }
    : { left: block78, right: block69 };
}

