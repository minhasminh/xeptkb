import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CONSTRAINT_PRIORITY_ORDER,
  isPeSubject,
  normalizeConstraintPriorityOrder,
  TimetableSlot,
} from '../types/schedule';
import {
  DEFAULT_CONFIG,
  INITIAL_ASSIGNMENTS,
  INITIAL_CLASSES,
  INITIAL_TEACHERS,
} from '../data/mockData';
import { generateTimetable } from './scheduler';
import {
  detectConflicts,
  previewDragConflict,
  resolveTimetableConflicts,
} from './conflicts';

function analyzeClassGdtcDoublePeriods(slots: TimetableSlot[], morningPeriods = 4) {
  const byClass = new Map<string, TimetableSlot[]>();
  for (const s of slots) {
    if (s.isFlagSalute || !isPeSubject(s.subject)) continue;
    const arr = byClass.get(s.classId) ?? [];
    arr.push(s);
    byClass.set(s.classId, arr);
  }

  const invalidClasses: string[] = [];
  for (const [classId, peSlots] of byClass.entries()) {
    if (peSlots.length !== 2) {
      invalidClasses.push(`${classId}(count=${peSlots.length})`);
      continue;
    }
    const [a, b] = [...peSlots].sort((x, y) => x.day - y.day || x.period - y.period);
    const sameDay = a.day === b.day;
    const sameSession = (a.period < morningPeriods) === (b.period < morningPeriods);
    const adjacent = b.period - a.period === 1;
    if (!sameDay || !sameSession || !adjacent) {
      invalidClasses.push(
        `${classId}(d${a.day}:p${a.period},d${b.day}:p${b.period})`
      );
    }
  }

  return {
    totalClassesWithPe: byClass.size,
    invalidClasses,
  };
}

test('priority order includes gdtcRequireDoublePeriod and normalizes legacy configs', () => {
  assert.equal(DEFAULT_CONSTRAINT_PRIORITY_ORDER.includes('gdtcRequireDoublePeriod'), true);
  assert.equal(DEFAULT_CONFIG.gdtcRequireDoublePeriod, false);
  const legacyOrder = DEFAULT_CONSTRAINT_PRIORITY_ORDER.filter(
    (k) => k !== 'gdtcRequireDoublePeriod'
  );
  const normalized = normalizeConstraintPriorityOrder(legacyOrder);
  assert.equal(normalized.includes('gdtcRequireDoublePeriod'), true);
});

test('detectConflicts flags split-day, split-session, and non-adjacent GDTC when gdtcRequireDoublePeriod is enabled', () => {
  const baseCheck = (sampleSlots: TimetableSlot[], gdtcSpaced: boolean, gdtcDouble: boolean) =>
    detectConflicts(
      sampleSlots,
      INITIAL_TEACHERS,
      false,
      8,
      true,
      4,
      0,
      0,
      false,
      false,
      INITIAL_CLASSES,
      false,
      false,
      false,
      false,
      false,
      0,
      undefined,
      false,
      gdtcSpaced,
      false,
      gdtcDouble
    );

  // 1) Consecutive in same session (valid)
  const validDouble: TimetableSlot[] = [
    {
      id: 'p1',
      classId: '6/1',
      day: 1,
      period: 1,
      subject: 'GDTC',
      teacherId: 'GV25',
      assignmentId: 'a-pe-61',
      locked: false,
    },
    {
      id: 'p2',
      classId: '6/1',
      day: 1,
      period: 2,
      subject: 'GDTC',
      teacherId: 'GV25',
      assignmentId: 'a-pe-61',
      locked: false,
    },
  ];
  const validReport = baseCheck(validDouble, true, true);
  assert.equal(
    validReport.conflicts.filter((c) => c.type === 'gdtc_double_period_violation').length,
    0,
    'Consecutive 2 GDTC periods in same session must have 0 double-period violations'
  );
  assert.equal(
    validReport.conflicts.filter((c) => c.type === 'gdtc_daily_spacing_violation').length,
    0,
    'gdtcRequireDoublePeriod must suppress gdtc_daily_spacing_violation even when both flags are true'
  );

  // 2) Different days (invalid)
  const diffDay: TimetableSlot[] = [
    { ...validDouble[0], day: 1, period: 1 },
    { ...validDouble[1], day: 3, period: 1 },
  ];
  assert.equal(
    baseCheck(diffDay, false, true).conflicts.filter(
      (c) => c.type === 'gdtc_double_period_violation'
    ).length,
    1
  );

  // 3) Same day, split morning & afternoon (invalid)
  const splitSession: TimetableSlot[] = [
    { ...validDouble[0], day: 1, period: 3 },
    { ...validDouble[1], day: 1, period: 4 },
  ];
  assert.equal(
    baseCheck(splitSession, false, true).conflicts.filter(
      (c) => c.type === 'gdtc_double_period_violation'
    ).length,
    1
  );

  // 4) Same session, non-adjacent (T1 & T3, invalid)
  const nonAdjacent: TimetableSlot[] = [
    { ...validDouble[0], day: 1, period: 0 },
    { ...validDouble[1], day: 1, period: 2 },
  ];
  assert.equal(
    baseCheck(nonAdjacent, false, true).conflicts.filter(
      (c) => c.type === 'gdtc_double_period_violation'
    ).length,
    1
  );

  // 5) Disabled -> no double-period violation
  assert.equal(
    baseCheck(diffDay, false, false).conflicts.filter(
      (c) => c.type === 'gdtc_double_period_violation'
    ).length,
    0
  );
});

test('previewDragConflict warns when dragging breaks a GDTC double period and allows adjacent moves', () => {
  const sampleSlots: TimetableSlot[] = [
    {
      id: 'p1',
      classId: '6/1',
      day: 1,
      period: 0,
      subject: 'GDTC',
      teacherId: 'GV25',
      assignmentId: 'a-pe-61',
      locked: false,
    },
    {
      id: 'p2',
      classId: '6/1',
      day: 1,
      period: 1,
      subject: 'GDTC',
      teacherId: 'GV25',
      assignmentId: 'a-pe-61',
      locked: false,
    },
  ];

  const preview = (
    targetDay: number,
    targetPeriod: number,
    gdtcDouble: boolean
  ) =>
    previewDragConflict(
      sampleSlots,
      INITIAL_TEACHERS,
      { classId: '6/1', day: 1, period: 1 },
      { classId: '6/1', day: targetDay, period: targetPeriod },
      8,
      true,
      4,
      0,
      0,
      false,
      false,
      INITIAL_CLASSES,
      false,
      false,
      false,
      false,
      false,
      0,
      false,
      false,
      false,
      gdtcDouble
    );

  // Move p2 from period 1 to period 3 (non-adjacent with period 0) -> conflict
  const broken = preview(1, 3, true);
  assert.equal(broken.hasConflict, true);
  assert.equal(
    broken.reasons.some((r) => r.includes('GDTC') && r.includes('tiết đôi')),
    true
  );

  // Move p2 to another day -> conflict
  const movedDay = preview(2, 1, true);
  assert.equal(movedDay.hasConflict, true);

  // Disabled -> no conflict
  const disabled = preview(2, 1, false);
  assert.equal(disabled.hasConflict, false);
});

test('generateTimetable on full school dataset with gdtcRequireDoublePeriod=true achieves 0 unplaced, 0 conflicts, and 12/12 GDTC double periods', () => {
  const cfg = {
    ...DEFAULT_CONFIG,
    gdtcMaxOnePerDaySpaced: false,
    gdtcRequireDoublePeriod: true,
  };

  const res = generateTimetable(
    INITIAL_CLASSES,
    INITIAL_TEACHERS,
    INITIAL_ASSIGNMENTS,
    cfg
  );

  assert.equal(res.unplaced.length, 0, `Expected 0 unplaced periods, got ${res.unplaced.length}`);

  const report = detectConflicts(
    res.slots,
    INITIAL_TEACHERS,
    cfg.includeSaturday,
    cfg.maxPeriodsPerDay ?? 8,
    cfg.noWednesdayAfternoon ?? true,
    cfg.morningPeriods ?? 4,
    cfg.minTeacherPeriodsPerSession ?? 2,
    cfg.maxTeacherSessionsPerWeek ?? 5,
    cfg.hdtnMaxOnePerDay ?? true,
    cfg.homeroomTeachMondayMorning ?? true,
    INITIAL_CLASSES,
    cfg.noGrade9FridayAfternoon ?? true,
    cfg.noGrade8FridayMorning ?? true,
    cfg.noItAfterPe ?? true,
    cfg.englishMaxOnePerSession ?? true,
    cfg.mathLitMaxTwoAdjacentPerSession ?? true,
    cfg.maxTeacherGapsPerWeek ?? 2,
    INITIAL_ASSIGNMENTS,
    cfg.teacherBothMorningAndAfternoon ?? true,
    cfg.gdtcMaxOnePerDaySpaced ?? false,
    cfg.noMusicArtOverlap ?? true,
    cfg.gdtcRequireDoublePeriod ?? true
  );

  assert.equal(
    report.conflicts.length,
    0,
    `Expected 0 total conflicts, got: ${report.conflicts.map((c) => `${c.type}: ${c.message}`).join(' | ')}`
  );

  const gdtcDist = analyzeClassGdtcDoublePeriods(res.slots, cfg.morningPeriods ?? 4);
  assert.equal(gdtcDist.totalClassesWithPe, INITIAL_CLASSES.length);
  assert.deepEqual(
    gdtcDist.invalidClasses,
    [],
    `Expected all 12 classes to have consecutive 2-period GDTC blocks, invalid: ${gdtcDist.invalidClasses.join(', ')}`
  );
});

test('generateTimetable enforces GDTC double period even when allowDoublePeriod=false on GDTC assignments and limitTeacherFourPerSessionAndSevenPerDay=false', () => {
  const cfg = {
    ...DEFAULT_CONFIG,
    limitTeacherFourPerSessionAndSevenPerDay: false,
    gdtcMaxOnePerDaySpaced: false,
    gdtcRequireDoublePeriod: true,
  };
  const assignmentsNoDoubleFlag = INITIAL_ASSIGNMENTS.map((a) =>
    isPeSubject(a.subject) ? { ...a, allowDoublePeriod: false } : a
  );

  const res = generateTimetable(
    INITIAL_CLASSES,
    INITIAL_TEACHERS,
    assignmentsNoDoubleFlag,
    cfg
  );

  assert.equal(res.unplaced.length, 0);

  const report = detectConflicts(
    res.slots,
    INITIAL_TEACHERS,
    cfg.includeSaturday,
    cfg.maxPeriodsPerDay ?? 8,
    cfg.noWednesdayAfternoon ?? true,
    cfg.morningPeriods ?? 4,
    cfg.minTeacherPeriodsPerSession ?? 2,
    cfg.maxTeacherSessionsPerWeek ?? 5,
    cfg.hdtnMaxOnePerDay ?? true,
    cfg.homeroomTeachMondayMorning ?? true,
    INITIAL_CLASSES,
    cfg.noGrade9FridayAfternoon ?? true,
    cfg.noGrade8FridayMorning ?? true,
    cfg.noItAfterPe ?? true,
    cfg.englishMaxOnePerSession ?? true,
    cfg.mathLitMaxTwoAdjacentPerSession ?? true,
    cfg.maxTeacherGapsPerWeek ?? 2,
    assignmentsNoDoubleFlag,
    cfg.teacherBothMorningAndAfternoon ?? true,
    cfg.gdtcMaxOnePerDaySpaced ?? false,
    cfg.noMusicArtOverlap ?? true,
    cfg.gdtcRequireDoublePeriod ?? true
  );

  assert.equal(
    report.conflicts.length,
    0,
    `Expected 0 total conflicts, got: ${report.conflicts.map((c) => `${c.type}: ${c.message}`).join(' | ')}`
  );

  const gdtcDist = analyzeClassGdtcDoublePeriods(res.slots, cfg.morningPeriods ?? 4);
  assert.equal(gdtcDist.totalClassesWithPe, INITIAL_CLASSES.length);
  assert.deepEqual(gdtcDist.invalidClasses, []);
});

test('fallback SA solver (minTeacherPeriodsPerSession = 0) enforces GDTC double periods with 0 violations', () => {
  const cfg = {
    ...DEFAULT_CONFIG,
    minTeacherPeriodsPerSession: 0,
    preferTeacherThreePeriodsPerSession: false,
    maxTeacherSessionsPerWeek: 0,
    maxTeacherGapsPerWeek: 0,
    homeroomTeachMondayMorning: false,
    teacherBothMorningAndAfternoon: false,
    gdtcMaxOnePerDaySpaced: false,
    gdtcRequireDoublePeriod: true,
  };
  const classes4 = INITIAL_CLASSES.slice(0, 4);
  const teachersPool = [
    INITIAL_TEACHERS.find((t) => t.id === 'GV25')!,
    INITIAL_TEACHERS.find((t) => t.id === 'GV01')!,
    INITIAL_TEACHERS.find((t) => t.id === 'GV02')!,
    INITIAL_TEACHERS.find((t) => t.id === 'GV03')!,
    INITIAL_TEACHERS.find((t) => t.id === 'GV04')!,
  ];
  const assignments = [
    ...classes4.map((c, idx) => ({
      id: `pe-${idx}`,
      classId: c.id,
      subject: 'GDTC',
      teacherId: 'GV25',
      periodsPerWeek: 2,
      allowDoublePeriod: false,
    })),
    ...classes4.map((c, idx) => ({
      id: `math-${idx}`,
      classId: c.id,
      subject: 'Toán',
      teacherId: idx < 2 ? 'GV01' : 'GV02',
      periodsPerWeek: 4,
      allowDoublePeriod: true,
    })),
    ...classes4.map((c, idx) => ({
      id: `lit-${idx}`,
      classId: c.id,
      subject: 'Ngữ văn',
      teacherId: idx < 2 ? 'GV03' : 'GV04',
      periodsPerWeek: 4,
      allowDoublePeriod: true,
    })),
  ];

  const res = generateTimetable(classes4, teachersPool, assignments, cfg);
  assert.equal(res.unplaced.length, 0);

  const gdtcDist = analyzeClassGdtcDoublePeriods(res.slots, cfg.morningPeriods ?? 4);
  assert.equal(gdtcDist.totalClassesWithPe, classes4.length);
  assert.deepEqual(gdtcDist.invalidClasses, []);

  const report = detectConflicts(
    res.slots,
    teachersPool,
    cfg.includeSaturday,
    cfg.maxPeriodsPerDay ?? 8,
    cfg.noWednesdayAfternoon ?? true,
    cfg.morningPeriods ?? 4,
    0,
    0,
    false,
    false,
    classes4,
    false,
    false,
    true,
    false,
    true,
    0,
    assignments,
    false,
    false,
    false,
    true
  );
  assert.equal(
    report.conflicts.filter((c) => c.type === 'gdtc_double_period_violation').length,
    0
  );
});

test('resolveTimetableConflicts repairs a split GDTC double period back to 0 conflicts', () => {
  const cfg = {
    ...DEFAULT_CONFIG,
    minTeacherPeriodsPerSession: 0,
    maxTeacherSessionsPerWeek: 0,
    maxTeacherGapsPerWeek: 0,
    homeroomTeachMondayMorning: false,
    teacherBothMorningAndAfternoon: false,
    gdtcMaxOnePerDaySpaced: false,
    gdtcRequireDoublePeriod: true,
  };
  const brokenSlots: TimetableSlot[] = [
    {
      id: 'pe1',
      classId: '6/1',
      day: 1,
      period: 0,
      subject: 'GDTC',
      teacherId: 'GV25',
      assignmentId: 'a-pe-61',
      locked: false,
    },
    {
      id: 'pe2',
      classId: '6/1',
      day: 3,
      period: 2,
      subject: 'GDTC',
      teacherId: 'GV25',
      assignmentId: 'a-pe-61',
      locked: false,
    },
  ];
  const repair = resolveTimetableConflicts(
    brokenSlots,
    INITIAL_CLASSES,
    INITIAL_TEACHERS,
    INITIAL_ASSIGNMENTS,
    cfg
  );
  assert.equal(repair.initialConflictCount, 1);
  assert.equal(repair.remainingConflictCount, 0);

  const gdtcDist = analyzeClassGdtcDoublePeriods(repair.slots, cfg.morningPeriods ?? 4);
  assert.deepEqual(gdtcDist.invalidClasses, []);
});
