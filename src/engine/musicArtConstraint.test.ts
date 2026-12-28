import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CONSTRAINT_PRIORITY_ORDER,
  isArtSubject,
  isMusicSubject,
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

function analyzeMusicArtDistribution(slots: TimetableSlot[], morningPeriods = 4) {
  let samePeriodClashes = 0;
  const byTime = new Map<string, { music: number; art: number }>();
  const musicSessions = new Set<string>();
  const artSessions = new Set<string>();

  for (const s of slots) {
    if (s.isFlagSalute) continue;
    const isM = isMusicSubject(s.subject);
    const isA = !isM && isArtSubject(s.subject);
    if (!isM && !isA) continue;
    const tk = `${s.day}|${s.period}`;
    const entry = byTime.get(tk) ?? { music: 0, art: 0 };
    if (isM) entry.music++;
    else entry.art++;
    byTime.set(tk, entry);

    const sk = `${s.day}|${s.period < morningPeriods ? 'am' : 'pm'}`;
    if (isM) musicSessions.add(sk);
    else artSessions.add(sk);
  }

  for (const entry of byTime.values()) {
    if (entry.music > 0 && entry.art > 0) samePeriodClashes++;
  }

  const sharedSessions: string[] = [];
  for (const sk of musicSessions) {
    if (artSessions.has(sk)) sharedSessions.push(sk);
  }

  return {
    samePeriodClashes,
    musicSessionCount: musicSessions.size,
    artSessionCount: artSessions.size,
    sharedSessions,
  };
}

test('subject helpers recognize Âm nhạc and Mĩ thuật / Mỹ thuật variants', () => {
  assert.equal(isMusicSubject('Âm nhạc'), true);
  assert.equal(isMusicSubject('  âm nhạc '), true);
  assert.equal(isMusicSubject('Mĩ thuật'), false);
  assert.equal(isArtSubject('Mĩ thuật'), true);
  assert.equal(isArtSubject('Mỹ thuật'), true);
  assert.equal(isArtSubject(' mĩ thuật '), true);
  assert.equal(isArtSubject('Âm nhạc'), false);
  assert.equal(isArtSubject(null), false);
});

test('priority order includes noMusicArtOverlap by default and normalizes legacy orders', () => {
  assert.equal(DEFAULT_CONSTRAINT_PRIORITY_ORDER.includes('noMusicArtOverlap'), true);
  assert.equal(DEFAULT_CONFIG.noMusicArtOverlap, true);
  const legacyOrder = DEFAULT_CONSTRAINT_PRIORITY_ORDER.filter((k) => k !== 'noMusicArtOverlap');
  const normalized = normalizeConstraintPriorityOrder(legacyOrder);
  assert.equal(normalized.includes('noMusicArtOverlap'), true);
});

test('detectConflicts flags Music + Art at same (day, period) only when enabled', () => {
  const sampleSlots: TimetableSlot[] = [
    {
      id: 's1',
      classId: '6/1',
      day: 1,
      period: 1,
      subject: 'Âm nhạc',
      teacherId: 'GV22',
      assignmentId: 'a-music',
      locked: false,
    },
    {
      id: 's2',
      classId: '6/2',
      day: 1,
      period: 1,
      subject: 'Mĩ thuật',
      teacherId: 'GV21',
      assignmentId: 'a-art',
      locked: false,
    },
    {
      id: 's3',
      classId: '6/3',
      day: 1,
      period: 2,
      subject: 'Mỹ thuật',
      teacherId: 'GV21',
      assignmentId: 'a-art-2',
      locked: false,
    },
  ];

  const reportEnabled = detectConflicts(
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
    false,
    true
  );
  const musicArtConflicts = reportEnabled.conflicts.filter(
    (c) => c.type === 'music_art_overlap_violation'
  );
  assert.equal(musicArtConflicts.length, 1);
  assert.equal(musicArtConflicts[0].day, 1);
  assert.equal(musicArtConflicts[0].period, 1);

  const reportDisabled = detectConflicts(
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
    false,
    false
  );
  assert.equal(
    reportDisabled.conflicts.filter((c) => c.type === 'music_art_overlap_violation').length,
    0
  );
});

test('previewDragConflict warns when dragging Music onto same (day, period) as Art', () => {
  const sampleSlots: TimetableSlot[] = [
    {
      id: 's1',
      classId: '6/1',
      day: 1,
      period: 0,
      subject: 'Âm nhạc',
      teacherId: 'GV22',
      assignmentId: 'a-music',
      locked: false,
    },
    {
      id: 's2',
      classId: '6/2',
      day: 1,
      period: 1,
      subject: 'Mĩ thuật',
      teacherId: 'GV21',
      assignmentId: 'a-art',
      locked: false,
    },
  ];

  const warn = previewDragConflict(
    sampleSlots,
    INITIAL_TEACHERS,
    { classId: '6/1', day: 1, period: 0 },
    { classId: '6/1', day: 1, period: 1 },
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
    true
  );
  assert.equal(warn.hasConflict, true);
  assert.equal(
    warn.reasons.some((r) => r.includes('Âm nhạc') && r.includes('Mĩ thuật')),
    true
  );

  const okWhenDisabled = previewDragConflict(
    sampleSlots,
    INITIAL_TEACHERS,
    { classId: '6/1', day: 1, period: 0 },
    { classId: '6/1', day: 1, period: 1 },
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
    false
  );
  assert.equal(okWhenDisabled.hasConflict, false);
});

test('generateTimetable on full school dataset (DEFAULT_CONFIG) achieves 0 Music/Art clashes, 0 conflicts, and separates sessions', () => {
  const res = generateTimetable(
    INITIAL_CLASSES,
    INITIAL_TEACHERS,
    INITIAL_ASSIGNMENTS,
    DEFAULT_CONFIG
  );

  assert.equal(res.unplaced.length, 0, 'Expected 0 unplaced periods');

  const report = detectConflicts(
    res.slots,
    INITIAL_TEACHERS,
    DEFAULT_CONFIG.includeSaturday,
    DEFAULT_CONFIG.maxPeriodsPerDay ?? 8,
    DEFAULT_CONFIG.noWednesdayAfternoon ?? true,
    DEFAULT_CONFIG.morningPeriods ?? 4,
    DEFAULT_CONFIG.minTeacherPeriodsPerSession ?? 2,
    DEFAULT_CONFIG.maxTeacherSessionsPerWeek ?? 5,
    DEFAULT_CONFIG.hdtnMaxOnePerDay ?? true,
    DEFAULT_CONFIG.homeroomTeachMondayMorning ?? true,
    INITIAL_CLASSES,
    DEFAULT_CONFIG.noGrade9FridayAfternoon ?? true,
    DEFAULT_CONFIG.noGrade8FridayMorning ?? true,
    DEFAULT_CONFIG.noItAfterPe ?? true,
    DEFAULT_CONFIG.englishMaxOnePerSession ?? true,
    DEFAULT_CONFIG.mathLitMaxTwoAdjacentPerSession ?? true,
    DEFAULT_CONFIG.maxTeacherGapsPerWeek ?? 2,
    INITIAL_ASSIGNMENTS,
    DEFAULT_CONFIG.teacherBothMorningAndAfternoon ?? true,
    DEFAULT_CONFIG.gdtcMaxOnePerDaySpaced ?? true,
    DEFAULT_CONFIG.noMusicArtOverlap ?? true
  );

  const musicArtConflicts = report.conflicts.filter(
    (c) => c.type === 'music_art_overlap_violation'
  );
  assert.equal(musicArtConflicts.length, 0, 'Expected 0 Music/Art same-period clashes');
  assert.equal(
    report.conflicts.length,
    0,
    `Expected 0 total conflicts, got: ${report.conflicts.map((c) => `${c.type}: ${c.message}`).join(' | ')}`
  );

  const dist = analyzeMusicArtDistribution(res.slots, DEFAULT_CONFIG.morningPeriods);
  assert.equal(dist.samePeriodClashes, 0);
  // With both GV21 and GV22 required on Monday morning as homeroom teachers, at most 1 shared session (0|am) is mathematically possible
  assert.ok(
    dist.sharedSessions.length <= 1,
    `Expected at most 1 shared Music/Art session (Mon AM due to homeroom rule), got ${dist.sharedSessions.length}: ${dist.sharedSessions.join(', ')}`
  );
});

test('generateTimetable without Mon AM homeroom requirement hits the pigeonhole lower bound for Music/Art session separation', () => {
  const cfg = {
    ...DEFAULT_CONFIG,
    homeroomTeachMondayMorning: false,
    noMusicArtOverlap: true,
  };
  const res = generateTimetable(INITIAL_CLASSES, INITIAL_TEACHERS, INITIAL_ASSIGNMENTS, cfg);
  assert.equal(res.unplaced.length, 0);

  const dist = analyzeMusicArtDistribution(res.slots, cfg.morningPeriods);
  assert.equal(dist.samePeriodClashes, 0);
  // 9 active sessions/week (Wed PM off): if Music takes M sessions and Art takes A sessions, pigeonhole lower bound is max(0, M + A - 9)
  const totalSessions = 9;
  const pigeonholeMin = Math.max(0, dist.musicSessionCount + dist.artSessionCount - totalSessions);
  assert.ok(
    dist.sharedSessions.length <= pigeonholeMin,
    `Expected <= ${pigeonholeMin} shared Music/Art session(s) (M=${dist.musicSessionCount}, A=${dist.artSessionCount}, S=${totalSessions}), got ${dist.sharedSessions.length}: ${dist.sharedSessions.join(', ')}`
  );
});

test('generateTimetable achieves 0 shared sessions (100% disjoint) when Music and Art fit into disjoint sessions', () => {
  const cfg = {
    ...DEFAULT_CONFIG,
    homeroomTeachMondayMorning: false,
    noMusicArtOverlap: true,
    minTeacherPeriodsPerSession: 0,
    preferTeacherThreePeriodsPerSession: false,
    maxTeacherSessionsPerWeek: 0,
    maxTeacherGapsPerWeek: 0,
    teacherBothMorningAndAfternoon: false,
    mathLitMaxTwoAdjacentPerSession: false,
  };
  const classes4 = INITIAL_CLASSES.slice(0, 4);
  const teachersPool = [
    INITIAL_TEACHERS.find((t) => t.id === 'GV22')!,
    INITIAL_TEACHERS.find((t) => t.id === 'GV21')!,
    INITIAL_TEACHERS.find((t) => t.id === 'GV01')!,
    INITIAL_TEACHERS.find((t) => t.id === 'GV02')!,
    INITIAL_TEACHERS.find((t) => t.id === 'GV03')!,
    INITIAL_TEACHERS.find((t) => t.id === 'GV04')!,
    INITIAL_TEACHERS.find((t) => t.id === 'GV05')!,
    INITIAL_TEACHERS.find((t) => t.id === 'GV06')!,
  ];
  const assignments = [
    ...classes4.map((c, idx) => ({
      id: `m-${idx}`,
      classId: c.id,
      subject: 'Âm nhạc',
      teacherId: 'GV22',
      periodsPerWeek: 1,
      allowDoublePeriod: false,
    })),
    ...classes4.map((c, idx) => ({
      id: `a-${idx}`,
      classId: c.id,
      subject: 'Mĩ thuật',
      teacherId: 'GV21',
      periodsPerWeek: 1,
      allowDoublePeriod: false,
    })),
    // Give each class 12 more periods across 6 balanced teachers (4 periods/teacher) so classes span >= 4 sessions
    ...classes4.map((c, idx) => ({
      id: `f1-${idx}`,
      classId: c.id,
      subject: 'Toán',
      teacherId: idx < 2 ? 'GV01' : 'GV02',
      periodsPerWeek: 4,
      allowDoublePeriod: false,
    })),
    ...classes4.map((c, idx) => ({
      id: `f2-${idx}`,
      classId: c.id,
      subject: 'KHTN',
      teacherId: idx < 2 ? 'GV03' : 'GV04',
      periodsPerWeek: 4,
      allowDoublePeriod: false,
    })),
    ...classes4.map((c, idx) => ({
      id: `f3-${idx}`,
      classId: c.id,
      subject: 'Lịch sử và Địa lí',
      teacherId: idx < 2 ? 'GV05' : 'GV06',
      periodsPerWeek: 4,
      allowDoublePeriod: false,
    })),
  ];

  const res = generateTimetable(classes4, teachersPool, assignments, cfg);
  assert.equal(res.unplaced.length, 0);

  const dist = analyzeMusicArtDistribution(res.slots, cfg.morningPeriods);
  assert.equal(dist.samePeriodClashes, 0);
  assert.equal(
    dist.sharedSessions.length,
    0,
    `Expected 0 shared sessions when 4 Music + 4 Art periods easily fit in disjoint sessions, got: ${dist.sharedSessions.join(', ')}`
  );
});

test('fallback SA solver (minTeacherPeriodsPerSession = 0) enforces 0 Music/Art same-period clashes', () => {
  const cfg = {
    ...DEFAULT_CONFIG,
    minTeacherPeriodsPerSession: 0,
    preferTeacherThreePeriodsPerSession: false,
    noMusicArtOverlap: true,
  };
  const res = generateTimetable(INITIAL_CLASSES, INITIAL_TEACHERS, INITIAL_ASSIGNMENTS, cfg);
  assert.equal(res.unplaced.length, 0);

  const dist = analyzeMusicArtDistribution(res.slots, cfg.morningPeriods);
  assert.equal(dist.samePeriodClashes, 0);
});

test('resolveTimetableConflicts repairs a deliberate Music/Art same-period conflict', () => {
  const cfg = {
    ...DEFAULT_CONFIG,
    minTeacherPeriodsPerSession: 0,
    maxTeacherSessionsPerWeek: 0,
    maxTeacherGapsPerWeek: 0,
    homeroomTeachMondayMorning: false,
    noMusicArtOverlap: true,
  };
  const collidingSlots: TimetableSlot[] = [
    {
      id: 'm1',
      classId: '6/1',
      day: 1,
      period: 0,
      subject: 'Âm nhạc',
      teacherId: 'GV22',
      assignmentId: 'a-music-61',
      locked: false,
    },
    {
      id: 'a1',
      classId: '6/2',
      day: 1,
      period: 0,
      subject: 'Mĩ thuật',
      teacherId: 'GV21',
      assignmentId: 'a-art-62',
      locked: false,
    },
  ];
  const repair = resolveTimetableConflicts(
    collidingSlots,
    INITIAL_CLASSES,
    INITIAL_TEACHERS,
    INITIAL_ASSIGNMENTS,
    cfg
  );
  assert.equal(repair.initialConflictCount, 1);
  assert.equal(repair.remainingConflictCount, 0);
});
