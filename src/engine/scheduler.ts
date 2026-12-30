import {
  AFTERNOON_PERIODS,
  ClassRoom,
  getEffectiveTeacherMaxSessions,
  getMathOrLitSubjectKey,
  isArtSubject,
  isAssignmentActive,
  isBlockedClassSlot,
  isMathOrLitSubject,
  isMusicSubject,
  isPeSubject,
  MAX_PERIODS_PER_DAY,
  MORNING_PERIODS,
  normalizeConstraintPriorityOrder,
  ScheduleConfig,
  ScheduleConstraintKey,
  ScheduleResult,
  slotKey,
  Teacher,
  TeachingAssignment,
  TimetableSlot,
  UnplacedUnit,
} from '../types/schedule';

interface PendingUnit {
  assignmentId: string;
  classId: string;
  classIdx: number;
  teacherId: string;
  subject: string;
  allowDoublePeriod: boolean;
  totalWeeklyPeriods: number;
}

/**
 * 2-Session/Day Constraint Satisfaction + Heuristic + Simulated Annealing Timetable Solver
 *
 * Frame:
 *  - 2 sessions per day: Morning (Periods 1–4, indices 0..3) & Afternoon (Periods 5–7, indices 4..6).
 *  - Strictly <= 7 periods/day for every class AND every teacher.
 *
 * Hard Constraints:
 *  1. (Monday [day=0], Morning Period 1 [period=0]) is fixed "Chào Cờ" for all classes.
 *  2. No teacher teaches two classes at the same (day, period).
 *  3. No class has two lessons at the same (day, period).
 *  4. Teachers are never placed in their marked unavailable slots.
 *  5. All user-locked slots are preserved verbatim.
 *  6. Every class and teacher teaches at most 7 periods/day (4 morning + 3 afternoon).
 *  7. Within each session (Morning & Afternoon), class lessons are packed from the start
 *     of that session so empty slots are strictly trailing 'X' slots at the end of a session.
 *
 * Soft Constraints (optimized via Constructive Heuristics + Simulated Annealing):
 *  1. Minimize internal session gaps (lủng tiết) within Morning and within Afternoon for teachers.
 *  2. Honor double-period preferences strictly WITHIN the same session (never across lunch break).
 *  3. Spread subjects evenly across the week; avoid >1 period/day for non-double subjects.
 *  4. Keep teacher sessions compact (discourage isolated 1-period afternoon trips when avoidable).
 */
interface DualSession {
  day: number;
  isMorning: boolean;
  periods: number[];
  classCap: number[];
  isMixed: boolean;
}

interface DualUnit {
  asgnIdx: number;
  c: number;
  t: number;
  subject: string;
  assignmentId: string;
  allowDouble: boolean;
  locked: boolean;
  isFixed?: boolean;
  lockedLocalPeriod: number; // -1 if unlocked
}

interface DualBundle {
  t: number;
  size: number;
  sess: number;
  pinned: boolean;
  units: DualUnit[];
}

/**
 * Exact Two-Stage Dual Solver for `minTeacherPerSession >= 3`:
 *  Stage 1 (Dual Bundle SA): Partitions each feasible teacher's weekly load into exact {3, 4}-period bundles
 *    placed in distinct sessions (making 0 under-3 violations an INVARIANT of every state!), while handling
 *    single-class HĐTN-only teachers (e.g., GV02: 6/1 HĐTN x3) as 1-period bundles on distinct days when
 *    `hdtnMaxOnePerDay` is enabled. Drives class-session imbalance, HĐTN daily violations, and mixed-session
 *    P4 feasibility violations to 0 while maximizing same-session double periods.
 *  Stage 2 (Kuhn P4 Matching + Konig Bipartite Edge Coloring + Intra-Session Kempe Polish):
 *    For mixed {3, 4}-capacity sessions, first extracts a P4 matching covering all cap-4 classes and deg-4
 *    teachers via augmenting paths, then properly colors the remaining 3-regular bipartite multigraph with
 *    Konig's Line Coloring Theorem (0 teacher/class clashes, strictly trailing 'X'), and polishes doubles/gaps.
 */
function trySolveMinSessionDual(
  classes: ClassRoom[],
  teachers: Teacher[],
  assignments: TeachingAssignment[],
  existingLockedSlots: TimetableSlot[],
  morningActiveLen: number[][],
  afternoonActiveLen: number[][],
  numDays: number,
  morningPeriods: number,
  totalGridPeriods: number,
  maxPerDay: number,
  minTeacherPerSession: number,
  maxTeacherSessions: number,
  maxTeacherGapsPerWeek: number,
  gapMinFillRatio: number,
  noWedAfternoon: boolean,
  hdtnMaxOnePerDay: boolean,
  gdtcMaxOnePerDaySpaced: boolean,
  gdtcRequireDoublePeriod: boolean,
  englishMaxOnePerSession: boolean,
  mathLitMaxTwoAdjacentPerSession: boolean,
  noItAfterPe: boolean,
  noMusicArtOverlap: boolean,
  homeroomTeachMondayMorning: boolean,
  teacherBothMorningAndAfternoon: boolean,
  teacherUnavailable: Map<string, Set<string>>,
  allowTwoSplits = false,
  penalizeSixPeriodDay = false,
  maxRestartsOverride?: number,
  tightenPerTeacherDayCap = false,
  requireBothHalfStrict = true,
  softMaxTeacherSessions = 0,
  priorityScales?: { bothHalfScale?: number; heavyDayScale?: number; musicArtScale?: number }
): { grid: (TimetableSlot | null)[][][]; iterations: number } | null {
  const bothHalfScale = priorityScales?.bothHalfScale ?? 1;
  const heavyDayScale = priorityScales?.heavyDayScale ?? 1;
  const musicArtScale = priorityScales?.musicArtScale ?? 1;
  const numClasses = classes.length;
  const numTeachers = teachers.length;
  if (numClasses === 0 || numTeachers === 0 || assignments.length === 0) return null;
  const isMusicAsgn = assignments.map((a) => isMusicSubject(a.subject));
  const isArtAsgn = assignments.map((a) => isArtSubject(a.subject));
  const isPeAsgn = assignments.map((a) => isPeSubject(a.subject));

  // 1. Build active session descriptors allowing uniform OR split-block {3, 4}-capacity sessions
  const sessions: DualSession[] = [];
  const periodToSession = Array.from({ length: numDays }, () =>
    Array<{ sess: number; localIdx: number } | null>(totalGridPeriods).fill(null)
  );

  for (let d = 0; d < numDays; d++) {
    const startP = d === 0 ? 1 : 0; // Mon Morning P1 is fixed Chào Cờ
    const classCap = Array.from({ length: numClasses }, (_, c) =>
      Math.max(0, morningActiveLen[c][d] - startP)
    );
    const nonZeroCaps = classCap.filter((v) => v > 0);
    if (nonZeroCaps.length === 0) continue;
    const maxL = Math.max(...nonZeroCaps);
    const minNonZeroL = Math.min(...nonZeroCaps);
    if (minNonZeroL < minTeacherPerSession || maxL > minTeacherPerSession + 1) {
      return null;
    }
    const mPeriods: number[] = [];
    for (let k = 0; k < maxL; k++) mPeriods.push(startP + k);
    const sIdx = sessions.length;
    sessions.push({
      day: d,
      isMorning: true,
      periods: mPeriods,
      classCap,
      isMixed: minNonZeroL !== maxL,
    });
    mPeriods.forEach((p, localIdx) => {
      periodToSession[d][p] = { sess: sIdx, localIdx };
    });
  }

  for (let d = 0; d < numDays; d++) {
    if (noWedAfternoon && d === 2) continue;
    const classCap = Array.from({ length: numClasses }, (_, c) => afternoonActiveLen[c][d]);
    const nonZeroCaps = classCap.filter((v) => v > 0);
    if (nonZeroCaps.length === 0) continue;
    const maxL = Math.max(...nonZeroCaps);
    const minNonZeroL = Math.min(...nonZeroCaps);
    if (minNonZeroL < minTeacherPerSession || maxL > minTeacherPerSession + 1) {
      return null;
    }
    const aPeriods: number[] = [];
    for (let k = 0; k < maxL; k++) aPeriods.push(morningPeriods + k);
    const sIdx = sessions.length;
    sessions.push({
      day: d,
      isMorning: false,
      periods: aPeriods,
      classCap,
      isMixed: minNonZeroL !== maxL,
    });
    aPeriods.forEach((p, localIdx) => {
      periodToSession[d][p] = { sess: sIdx, localIdx };
    });
  }

  const S = sessions.length;
  if (S === 0) return null;
  const sessionsOnDay = new Int32Array(numDays);
  for (let s = 0; s < S; s++) sessionsOnDay[sessions[s].day]++;
  const sessionHalfIdx = sessions.map((s) => s.day * 2 + (s.isMorning ? 0 : 1));
  const chronoSessOrder = Array.from({ length: S }, (_, s) => s).sort(
    (a, b) => sessionHalfIdx[a] - sessionHalfIdx[b]
  );

  const classIdxMap = new Map<string, number>();
  classes.forEach((c, i) => classIdxMap.set(c.id, i));
  const teacherIdxMap = new Map<string, number>();
  teachers.forEach((t, i) => teacherIdxMap.set(t.id, i));
  const asgnIdxMap = new Map<string, number>();
  assignments.forEach((a, i) => asgnIdxMap.set(a.id, i));

  // Verify class totals & teacher partitionability
  const classTotals = new Int32Array(numClasses);
  const teacherTotals = new Int32Array(numTeachers);
  const teacherNonHdtn = new Int32Array(numTeachers);
  const teacherClassSet = Array.from({ length: numTeachers }, () => new Set<number>());
  const teacherHdtnClasses = Array.from({ length: numTeachers }, () => new Set<number>());

  for (const a of assignments) {
    const ci = classIdxMap.get(a.classId);
    const ti = teacherIdxMap.get(a.teacherId);
    if (ci === undefined || ti === undefined) return null;
    classTotals[ci] += a.periodsPerWeek;
    teacherTotals[ti] += a.periodsPerWeek;
    teacherClassSet[ti].add(ci);
    if (a.subject === 'HĐTN') {
      teacherHdtnClasses[ti].add(ci);
    } else {
      teacherNonHdtn[ti] += a.periodsPerWeek;
    }
  }

  for (let c = 0; c < numClasses; c++) {
    let expected = 0;
    for (let s = 0; s < S; s++) expected += sessions[s].classCap[c];
    if (classTotals[c] !== expected) return null;
  }

  // Teachers whose non-HĐTN load + distinct HĐTN classes < minTeacherPerSession (e.g., GV02: 6/1 HĐTN x3)
  // must split into 1-period bundles on distinct days when hdtnMaxOnePerDay is enabled.
  const isSingleHdtnExempt = Array.from(
    { length: numTeachers },
    (_, t) =>
      hdtnMaxOnePerDay &&
      teacherTotals[t] > 0 &&
      teacherNonHdtn[t] + teacherHdtnClasses[t].size < minTeacherPerSession
  );

  const monAmSessIdx = sessions.findIndex((s) => s.day === 0 && s.isMorning);
  const twoSize = Math.max(1, minTeacherPerSession - 1);
  const canPartitionMinMax = (val: number): boolean => {
    if (val === 0) return true;
    if (allowTwoSplits) {
      return val >= twoSize;
    }
    if (val < minTeacherPerSession) return false;
    const r = val % minTeacherPerSession;
    return r * (minTeacherPerSession + 1) <= val;
  };

  const isHomeroomTeacher = Array.from(
    { length: numTeachers },
    (_, t) =>
      teacherTotals[t] > 0 &&
      (teachers[t].roles.includes('homeroom') || Boolean(teachers[t].homeroomClassId))
  );

  const teacherPePairCount = new Int32Array(numTeachers);
  const teacherNonPePairLoad = new Int32Array(numTeachers);
  for (let ai = 0; ai < assignments.length; ai++) {
    const a = assignments[ai];
    const ti = teacherIdxMap.get(a.teacherId);
    if (ti === undefined) continue;
    if (isPeAsgn[ai] && a.periodsPerWeek >= 2) {
      teacherPePairCount[ti] += Math.floor(a.periodsPerWeek / 2);
      teacherNonPePairLoad[ti] += a.periodsPerWeek % 2;
    } else {
      teacherNonPePairLoad[ti] += a.periodsPerWeek;
    }
  }
  const isPurePeDoubleTeacher = Array.from(
    { length: numTeachers },
    (_, t) =>
      gdtcRequireDoublePeriod &&
      teacherTotals[t] > 0 &&
      teacherPePairCount[t] > 0 &&
      teacherNonPePairLoad[t] === 0
  );

  // Homeroom teacher (e.g., GV25 with 8 periods) whose remaining load after 3 Mon AM periods (8-3=5)
  // cannot be partitioned into {3, 4}, but whose load after 2 Mon AM periods + Chào Cờ T1 (8-2=6 -> 3+3) can.
  const monTwoSize = minTeacherPerSession - 1;
  const needsTwoOnMonAM = Array.from({ length: numTeachers }, (_, t) => {
    if (!homeroomTeachMondayMorning || monAmSessIdx < 0) return false;
    if (!isHomeroomTeacher[t] || isSingleHdtnExempt[t] || isPurePeDoubleTeacher[t]) return false;
    if (sessions[monAmSessIdx].periods.length > minTeacherPerSession) return false;
    const tot = teacherTotals[t];
    if (tot < monTwoSize) return false;
    return !canPartitionMinMax(tot - minTeacherPerSession) && canPartitionMinMax(tot - monTwoSize);
  });

  // When both Music (Âm nhạc) and Art (Mĩ thuật) teachers are homeroom teachers required on Mon AM (3 periods),
  // 3-period bundles for both force >=2 Music + >=2 Art = 4 > 3 periods -> pigeonhole impossibility!
  // Under allowTwoSplits, assign 2-period Mon AM bundles (1 HĐTN + 1 Music/Art) so Music+Art <= 3 cleanly.
  if (
    noMusicArtOverlap &&
    homeroomTeachMondayMorning &&
    monAmSessIdx >= 0 &&
    sessions[monAmSessIdx].periods.length <= minTeacherPerSession
  ) {
    const monCap = sessions[monAmSessIdx].periods.length;
    const calcMinForcedMon = (t: number, bundleSz: number, target: 'music' | 'art'): number => {
      let targetTotal = 0;
      let maxOtherOnDay = 0;
      for (let ai = 0; ai < assignments.length; ai++) {
        const a = assignments[ai];
        if (teacherIdxMap.get(a.teacherId) !== t) continue;
        const isTarget = target === 'music' ? isMusicAsgn[ai] : isArtAsgn[ai];
        if (isTarget) {
          targetTotal += a.periodsPerWeek;
        } else {
          maxOtherOnDay += hdtnMaxOnePerDay && a.subject === 'HĐTN' ? 1 : a.periodsPerWeek;
        }
      }
      return Math.min(targetTotal, Math.max(0, bundleSz - maxOtherOnDay));
    };

    const hrMusicArtCands: { t: number; saved: number }[] = [];
    let forcedMusicSum = 0;
    let forcedArtSum = 0;
    for (let t = 0; t < numTeachers; t++) {
      if (!isHomeroomTeacher[t] || isSingleHdtnExempt[t]) continue;
      const bSz = needsTwoOnMonAM[t] ? monTwoSize : minTeacherPerSession;
      const fm = calcMinForcedMon(t, bSz, 'music');
      const fa = calcMinForcedMon(t, bSz, 'art');
      forcedMusicSum += fm;
      forcedArtSum += fa;
      if (!needsTwoOnMonAM[t] && (fm > 0 || fa > 0)) {
        const tot = teacherTotals[t];
        if (tot >= monTwoSize && canPartitionMinMax(tot - monTwoSize)) {
          const fm2 = calcMinForcedMon(t, monTwoSize, 'music');
          const fa2 = calcMinForcedMon(t, monTwoSize, 'art');
          const saved = fm + fa - (fm2 + fa2);
          if (saved > 0) hrMusicArtCands.push({ t, saved });
        }
      }
    }

    if (forcedMusicSum > 0 && forcedArtSum > 0 && forcedMusicSum + forcedArtSum > monCap) {
      const singleHdtnAvailable = isSingleHdtnExempt.filter(Boolean).length;
      const purePeHrMonTwos =
        sessions[monAmSessIdx].periods.length < 4
          ? isPurePeDoubleTeacher.filter((v, idx) => v && isHomeroomTeacher[idx]).length
          : 0;
      const existingTwoCount = needsTwoOnMonAM.filter(Boolean).length + purePeHrMonTwos;
      hrMusicArtCands.sort((a, b) => b.saved - a.saved);

      let curSum = forcedMusicSum + forcedArtSum;
      const picked: number[] = [];
      for (const cand of hrMusicArtCands) {
        if (curSum <= monCap) break;
        picked.push(cand.t);
        curSum -= cand.saved;
      }
      const remAfterPicked = (existingTwoCount + picked.length) % minTeacherPerSession;
      if (remAfterPicked > 0) {
        const neededToZero = minTeacherPerSession - remAfterPicked;
        const remainingCands = hrMusicArtCands.filter((c) => !picked.includes(c.t));
        if (
          remainingCands.length >= neededToZero &&
          (remAfterPicked > singleHdtnAvailable || neededToZero === 1)
        ) {
          for (let i = 0; i < neededToZero; i++) {
            picked.push(remainingCands[i].t);
          }
        }
      }
      for (const t of picked) {
        needsTwoOnMonAM[t] = true;
      }
    }
  }

  const teacherMaxSessByIdx = teachers.map((teacher) =>
    getEffectiveTeacherMaxSessions(teacher, maxTeacherSessions)
  );

  for (let t = 0; t < numTeachers; t++) {
    const tot = teacherTotals[t];
    if (tot === 0) continue;
    const tMaxSess = teacherMaxSessByIdx[t];
    if (isSingleHdtnExempt[t]) {
      if (tot > numDays) return null;
      if (tMaxSess > 0 && tot > tMaxSess) return null;
      continue;
    }
    if (isPurePeDoubleTeacher[t]) {
      if (tot % 2 !== 0) return null;
      const needsMon2 =
        homeroomTeachMondayMorning &&
        monAmSessIdx >= 0 &&
        isHomeroomTeacher[t] &&
        sessions[monAmSessIdx].periods.length < 4;
      if (!allowTwoSplits && (tot % 4 !== 0 || needsMon2)) return null;
      continue;
    }
    if (needsTwoOnMonAM[t]) continue;
    if (!canPartitionMinMax(tot)) return null;
  }

  // Precompute teacher free period counts and whether teacher has any cap-4 class per session
  const teacherFreeInSess: number[][] = Array.from({ length: numTeachers }, (_, ti) => {
    const unavail = teacherUnavailable.get(teachers[ti].id);
    return sessions.map((sess) => {
      let free = 0;
      for (const p of sess.periods) {
        if (!unavail?.has(slotKey(sess.day, p))) free++;
      }
      return free;
    });
  });

  const teacherCap4CountInSess: number[][] = Array.from({ length: numTeachers }, (_, ti) =>
    sessions.map((sess) => {
      if (sess.periods.length < minTeacherPerSession + 1) return 0;
      let cnt = 0;
      for (const ci of teacherClassSet[ti]) {
        if (sess.classCap[ci] === minTeacherPerSession + 1) cnt++;
      }
      return cnt;
    })
  );
  const teacherHasCap4InSess: boolean[][] = teacherCap4CountInSess.map((row) =>
    row.map((cnt) => cnt > 0)
  );

  // Teacher can only teach in session s if at least one of their assigned classes is active (classCap > 0) in s
  const teacherHasActiveClassInSess: boolean[][] = Array.from({ length: numTeachers }, (_, ti) =>
    sessions.map((sess) => {
      for (const ci of teacherClassSet[ti]) {
        if (sess.classCap[ci] > 0) return true;
      }
      return false;
    })
  );

  // Collect valid locked slots mapped into our session structure
  const lockedByTeacherSess = Array.from({ length: numTeachers }, () =>
    new Map<number, DualUnit[]>()
  );
  const lockedCountPerAsgn = new Int32Array(assignments.length);
  const lockedCellUsed = new Set<string>();
  const lockedTeacherSlotUsed = new Set<string>();

  for (const ls of existingLockedSlots) {
    if (!ls.locked || ls.isFlagSalute) continue;
    if (ls.day < 0 || ls.day >= numDays || ls.period < 0 || ls.period >= totalGridPeriods) {
      return null;
    }
    const mapping = periodToSession[ls.day][ls.period];
    if (!mapping) return null;
    const ci = classIdxMap.get(ls.classId);
    const ai = ls.assignmentId ? asgnIdxMap.get(ls.assignmentId) : undefined;
    if (ci === undefined || ai === undefined) continue;
    if (mapping.localIdx >= sessions[mapping.sess].classCap[ci]) return null;
    const asgn = assignments[ai];
    const ti = teacherIdxMap.get(asgn.teacherId);
    if (ti === undefined) continue;
    if (lockedCountPerAsgn[ai] >= asgn.periodsPerWeek) continue;
    if (teacherUnavailable.get(asgn.teacherId)?.has(slotKey(ls.day, ls.period))) continue;

    const ck = `${ci}|${ls.day}|${ls.period}`;
    const tk = `${ti}|${ls.day}|${ls.period}`;
    if (lockedCellUsed.has(ck) || lockedTeacherSlotUsed.has(tk)) return null;
    lockedCellUsed.add(ck);
    lockedTeacherSlotUsed.add(tk);
    lockedCountPerAsgn[ai]++;

    const list = lockedByTeacherSess[ti].get(mapping.sess) ?? [];
    list.push({
      asgnIdx: ai,
      c: ci,
      t: ti,
      subject: asgn.subject,
      assignmentId: asgn.id,
      allowDouble: asgn.allowDoublePeriod,
      locked: true,
      isFixed: ls.isFixed,
      lockedLocalPeriod: mapping.localIdx,
    });
    lockedByTeacherSess[ti].set(mapping.sess, list);
  }

  const fourSessions = sessions
    .map((s, idx) => (s.periods.length === minTeacherPerSession + 1 ? idx : -1))
    .filter((idx) => idx >= 0);
  const maxFourInSess = sessions.map(
    (s) => s.classCap.filter((cap) => cap === minTeacherPerSession + 1).length
  );
  const sessTargetLoad = sessions.map((s) => s.classCap.reduce((sum, cap) => sum + cap, 0));

  // Up to 8 fast restarts for minimal-4-period plans, 5–6 for standard plans
  const maxRestarts =
    maxRestartsOverride ??
    (allowTwoSplits ? 8 : gapMinFillRatio >= 0.95 ? 5 : gapMinFillRatio > 0 ? 3 : 6);
  let totalIters = 0;
  for (let restart = 0; restart < maxRestarts; restart++) {
    const bundles: DualBundle[] = [];
    const teacherBundles: DualBundle[][] = Array.from({ length: numTeachers }, () => []);
    const fourBundles: DualBundle[] = [];
    const threeBundles: DualBundle[] = [];
    const twoBundles: DualBundle[] = [];
    const singleBundles: DualBundle[] = [];
    const teacherSessUsed = Array.from({ length: numTeachers }, () => new Uint8Array(S));
    const teacherDayLoad = Array.from({ length: numTeachers }, () => new Int32Array(numDays));
    const sessTotalLoad = new Int32Array(S);
    const fourCounts = new Map<number, number>(fourSessions.map((s) => [s, 0]));

    // Build unlocked unit pools per teacher
    const unlockedByTeacher: DualUnit[][] = Array.from({ length: numTeachers }, () => []);
    assignments.forEach((a, ai) => {
      const ci = classIdxMap.get(a.classId)!;
      const ti = teacherIdxMap.get(a.teacherId)!;
      const rem = a.periodsPerWeek - lockedCountPerAsgn[ai];
      for (let k = 0; k < rem; k++) {
        unlockedByTeacher[ti].push({
          asgnIdx: ai,
          c: ci,
          t: ti,
          subject: a.subject,
          assignmentId: a.id,
          allowDouble: a.allowDoublePeriod,
          locked: false,
          lockedLocalPeriod: -1,
        });
      }
    });

    for (let t = 0; t < numTeachers; t++) {
      const arr = unlockedByTeacher[t];
      if (isPurePeDoubleTeacher[t] && arr.length > 2) {
        // Keep mandatory GDTC 2-period pairs grouped together when shuffling so Stage 1B starts with 0 GDTC pair splits
        const groups: DualUnit[][] = [];
        const byAsgn = new Map<number, DualUnit[]>();
        for (const u of arr) {
          const list = byAsgn.get(u.asgnIdx) ?? [];
          list.push(u);
          byAsgn.set(u.asgnIdx, list);
        }
        for (const list of byAsgn.values()) {
          for (let i = 0; i < list.length; i += 2) {
            groups.push(list.slice(i, i + 2));
          }
        }
        if (restart > 0 && groups.length > 1) {
          for (let i = groups.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [groups[i], groups[j]] = [groups[j], groups[i]];
          }
        }
        arr.length = 0;
        for (const g of groups) arr.push(...g);
      } else if (restart > 0 && arr.length > 1) {
        for (let i = arr.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [arr[i], arr[j]] = [arr[j], arr[i]];
        }
      }
    }

    let setupValid = true;
    const activeTeachers = Array.from({ length: numTeachers }, (_, i) => i)
      .filter((t) => teacherTotals[t] > 0)
      .sort((a, b) => {
        if (isSingleHdtnExempt[a] !== isSingleHdtnExempt[b]) {
          return isSingleHdtnExempt[a] ? -1 : 1;
        }
        if (needsTwoOnMonAM[a] !== needsTwoOnMonAM[b]) {
          return needsTwoOnMonAM[a] ? -1 : 1;
        }
        if (homeroomTeachMondayMorning && isHomeroomTeacher[a] !== isHomeroomTeacher[b]) {
          return isHomeroomTeacher[a] ? -1 : 1;
        }
        const modA = teacherTotals[a] % minTeacherPerSession;
        const modB = teacherTotals[b] % minTeacherPerSession;
        if (modB !== modA) return modB - modA;
        return teacherTotals[b] - teacherTotals[a];
      });

    // When homeroom teachers use 2-period bundles on Mon AM (e.g., GV25: 2+3+3, or pure-PE double-period
    // homeroom teachers GV17/GV25), pair any mod-3 remainder with a 1-period single-HĐTN bundle on Mon AM.
    const purePeHrMonTwoCount =
      homeroomTeachMondayMorning &&
      monAmSessIdx >= 0 &&
      sessions[monAmSessIdx].periods.length < 4
        ? isPurePeDoubleTeacher.filter((v, idx) => v && isHomeroomTeacher[idx]).length
        : 0;
    const totalMonAmHrTwos = needsTwoOnMonAM.filter(Boolean).length + purePeHrMonTwoCount;
    const rawMonSingleRem =
      homeroomTeachMondayMorning && monAmSessIdx >= 0
        ? totalMonAmHrTwos % minTeacherPerSession
        : 0;
    const singleHdtnCount = isSingleHdtnExempt.filter(Boolean).length;
    let monAmSingleNeeded =
      rawMonSingleRem === 0
        ? 0
        : rawMonSingleRem <= singleHdtnCount
          ? rawMonSingleRem
          : allowTwoSplits
            ? 0
            : rawMonSingleRem;

    const fourPerTeacher = new Int32Array(numTeachers);

    // Pre-plan (n4, n3) bundle counts for regular teachers, optionally upgrading (n3 -= 4, n4 += 3)
    // to fill 4-period session capacities so deg-3 teachers in 4-period sessions drop near 0 -> minimal gaps!
    const planN4 = new Int32Array(numTeachers);
    const planN3 = new Int32Array(numTeachers);
    const planN2 = new Int32Array(numTeachers);
    const teacherEligibleFourLimit = new Int32Array(numTeachers);
    const teacherEligibleAllSessCount = new Int32Array(numTeachers);
    for (let t = 0; t < numTeachers; t++) {
      const eligSess = fourSessions.filter(
        (s) => teacherFreeInSess[t][s] >= minTeacherPerSession + 1 && teacherHasCap4InSess[t][s]
      );
      if (maxPerDay < (minTeacherPerSession + 1) * 2) {
        const eligDays = new Set(eligSess.map((s) => sessions[s].day));
        const monHrSize =
          needsTwoOnMonAM[t] ||
          (isPurePeDoubleTeacher[t] &&
            monAmSessIdx >= 0 &&
            sessions[monAmSessIdx].periods.length < 4)
            ? twoSize
            : minTeacherPerSession;
        if (
          maxPerDay < monHrSize + (minTeacherPerSession + 1) &&
          homeroomTeachMondayMorning &&
          monAmSessIdx >= 0 &&
          isHomeroomTeacher[t] &&
          sessions[monAmSessIdx].periods.length <= minTeacherPerSession
        ) {
          eligDays.delete(0);
        }
        teacherEligibleFourLimit[t] = eligDays.size;
      } else {
        teacherEligibleFourLimit[t] = eligSess.length;
      }
      let allElig = 0;
      const monAmReservedForHr =
        homeroomTeachMondayMorning &&
        monAmSessIdx >= 0 &&
        !isHomeroomTeacher[t] &&
        !lockedByTeacherSess[t].has(monAmSessIdx) &&
        isHomeroomTeacher.filter(Boolean).length >= numClasses;
      for (let s = 0; s < S; s++) {
        if (monAmReservedForHr && s === monAmSessIdx) continue;
        if (teacherFreeInSess[t][s] >= twoSize && teacherHasActiveClassInSess[t][s]) {
          allElig++;
        }
      }
      teacherEligibleAllSessCount[t] = allElig;
    }

    const resolveTeacherMaxSess = (t: number, remOrTotalLoad: number, monPreCount: number): number => {
      const hardCap = teacherMaxSessByIdx[t];
      const availCap = teacherEligibleAllSessCount[t];
      let effectiveCap = hardCap;
      if (availCap > 0 && (effectiveCap === 0 || availCap < effectiveCap)) {
        effectiveCap = availCap;
      }
      const hasExplicit =
        typeof teachers[t].maxSessionsPerWeek === 'number' &&
        Number.isFinite(teachers[t].maxSessionsPerWeek) &&
        teachers[t].maxSessionsPerWeek! > 0;
      if (
        softMaxTeacherSessions <= 0 ||
        hasExplicit ||
        (effectiveCap > 0 && softMaxTeacherSessions >= effectiveCap)
      ) {
        return effectiveCap;
      }
      const remBudget = softMaxTeacherSessions - monPreCount;
      if (remBudget <= 0) return effectiveCap;
      const minSessNeeded = Math.ceil(remOrTotalLoad / (minTeacherPerSession + 1));
      if (minSessNeeded > remBudget) return effectiveCap;
      const minFourNeeded = Math.max(0, remOrTotalLoad - remBudget * minTeacherPerSession);
      if (minFourNeeded > teacherEligibleFourLimit[t]) return effectiveCap;
      if (minSessNeeded + monPreCount > teacherEligibleAllSessCount[t]) return effectiveCap;
      return softMaxTeacherSessions;
    };

    let estSingleInFourSess = 0;
    let curPlannedFour = 0;
    for (const t of activeTeachers) {
      const N = teacherTotals[t];
      if (isSingleHdtnExempt[t]) {
        estSingleInFourSess += Math.max(0, N - monAmSingleNeeded);
        continue;
      }
      if (needsTwoOnMonAM[t]) {
        const remLoad = N - monTwoSize;
        let n4 = remLoad % minTeacherPerSession;
        let n3 = (remLoad - (minTeacherPerSession + 1) * n4) / minTeacherPerSession;
        const otherLocked = Array.from(lockedByTeacherSess[t].entries()).filter(
          ([sIdx]) => sIdx !== monAmSessIdx
        );
        const forced4Locked = otherLocked.filter(
          ([, list]) => list.length === minTeacherPerSession + 1
        ).length;
        const tMaxSess = resolveTeacherMaxSess(t, remLoad, 1);
        while (
          (n4 < forced4Locked || (tMaxSess > 0 && 1 + n4 + n3 > tMaxSess)) &&
          n3 >= minTeacherPerSession + 1 &&
          n4 + minTeacherPerSession <= Math.min(fourSessions.length, teacherEligibleFourLimit[t])
        ) {
          n4 += minTeacherPerSession;
          n3 -= minTeacherPerSession + 1;
        }
        curPlannedFour += n4;
        continue;
      }
      if (isPurePeDoubleTeacher[t]) {
        // Pure GDTC double-period teacher: every session must have an even bundle size (2 or 4, never 3).
        const lockedEntries = Array.from(lockedByTeacherSess[t].entries());
        const forced4Locked = lockedEntries.filter(
          ([, list]) => list.length > twoSize
        ).length;
        const needsHrMon2 =
          homeroomTeachMondayMorning &&
          monAmSessIdx >= 0 &&
          isHomeroomTeacher[t] &&
          !lockedByTeacherSess[t].has(monAmSessIdx) &&
          sessions[monAmSessIdx].periods.length < 4
            ? 1
            : 0;
        const tMaxSess = resolveTeacherMaxSess(t, N, 0);
        const maxFourByLoad = Math.floor((N - needsHrMon2 * twoSize) / 4);
        let n4 = Math.min(maxFourByLoad, fourSessions.length, teacherEligibleFourLimit[t]);
        let n2 = Math.floor((N - n4 * 4) / 2);
        const n3 = 0;
        if (allowTwoSplits && gapMinFillRatio === 0) {
          const maxAllowedSess =
            tMaxSess > 0
              ? Math.min(tMaxSess, teacherEligibleAllSessCount[t])
              : teacherEligibleAllSessCount[t];
          while (n4 > forced4Locked && n4 + n2 + 1 <= maxAllowedSess) {
            n4 -= 1;
            n2 += 2;
          }
        }
        planN4[t] = n4;
        planN3[t] = n3;
        planN2[t] = n2;
        curPlannedFour += n4;
        continue;
      }

      let n4 = N % minTeacherPerSession;
      let n3 = (N - (minTeacherPerSession + 1) * n4) / minTeacherPerSession;
      let n2 = 0;
      if (allowTwoSplits && (n3 < 0 || N < minTeacherPerSession)) {
        // Fallback exact {2, 3} partition for loads like 2 or 5 when 2-period sessions are allowed
        n4 = 0;
        const rem2 = ((minTeacherPerSession - (N % minTeacherPerSession)) % minTeacherPerSession);
        n2 = rem2;
        n3 = (N - n2 * twoSize) / minTeacherPerSession;
        if (n3 < 0) {
          n2 = 0;
          n3 = 0;
        }
      }
      const lockedEntries = Array.from(lockedByTeacherSess[t].entries());
      const forced4Locked = lockedEntries.filter(
        ([, list]) => list.length === minTeacherPerSession + 1
      ).length;
      const tMaxSess = resolveTeacherMaxSess(t, N, 0);
      while (
        (n4 < forced4Locked || (tMaxSess > 0 && n4 + n3 + n2 > tMaxSess)) &&
        n3 >= minTeacherPerSession + 1 &&
        n4 + minTeacherPerSession <= Math.min(fourSessions.length, teacherEligibleFourLimit[t])
      ) {
        n4 += minTeacherPerSession;
        n3 -= minTeacherPerSession + 1;
      }

      // When avoiding 4-period sessions is active (gapMinFillRatio === 0 & 2-period sessions legal),
      // split unnecessary 4-period sessions into 3+3+2 or 2+2 within the teacher's session cap.
      // When maxPerDay < 6 (<=5 periods/day), also split excess 3+3 into 2+2+2 so no day needs 3+3=6.
      if (allowTwoSplits && gapMinFillRatio === 0) {
        const needsHrMon3 =
          homeroomTeachMondayMorning &&
          monAmSessIdx >= 0 &&
          isHomeroomTeacher[t] &&
          !lockedByTeacherSess[t].has(monAmSessIdx)
            ? 1
            : 0;
        const maxAllowedSess =
          tMaxSess > 0
            ? Math.min(tMaxSess, teacherEligibleAllSessCount[t])
            : teacherEligibleAllSessCount[t];
        while (n4 > forced4Locked && n4 + n3 + n2 + 1 <= maxAllowedSess) {
          if (n4 >= forced4Locked + 2) {
            // 4 + 4 -> 3 + 3 + 2 (eliminates two 4-period sessions at +1 session cost)
            n4 -= 2;
            n3 += 2;
            n2 += 1;
          } else if (n3 >= needsHrMon3) {
            // 4 -> 2 + 2 (eliminates one 4-period session at +1 session cost)
            n4 -= 1;
            n2 += 2;
          } else {
            break;
          }
        }
        if (maxPerDay < minTeacherPerSession * 2) {
          while (
            n3 > numDays &&
            n3 >= 2 + needsHrMon3 &&
            n4 + n3 + n2 + 1 <= maxAllowedSess
          ) {
            // 3 + 3 -> 2 + 2 + 2 (keeps every teaching day <= 5 periods with 0 four-period sessions)
            n3 -= 2;
            n2 += 3;
          }
        }
      }

      planN4[t] = n4;
      planN3[t] = n3;
      planN2[t] = n2;
      curPlannedFour += n4;
    }

    // Per-teacher daily period cap: when tightenPerTeacherDayCap is ON, restrict teachers whose
    // 3-bundle count fits within numDays (and no 4-bundles) to <= 5 periods/day so they have 0 six-period days.
    const teacherDayCap = new Int32Array(numTeachers).fill(maxPerDay);
    if (tightenPerTeacherDayCap && maxPerDay >= minTeacherPerSession * 2) {
      const capFive = minTeacherPerSession * 2 - 1; // 5 when min=3
      for (const t of activeTeachers) {
        if (isSingleHdtnExempt[t] || planN4[t] > 0) continue;
        const needed3 = needsTwoOnMonAM[t]
          ? Math.floor((teacherTotals[t] - monTwoSize) / minTeacherPerSession)
          : planN3[t];
        if (needed3 > numDays) continue;
        let maxLockedDay = 0;
        const lockedDaySum = new Int32Array(numDays);
        for (const [sIdx, list] of lockedByTeacherSess[t].entries()) {
          const d = sessions[sIdx].day;
          lockedDaySum[d] += list.length;
          if (lockedDaySum[d] > maxLockedDay) maxLockedDay = lockedDaySum[d];
        }
        if (maxLockedDay > capFive) continue;
        let avail3Days = 0;
        for (let d = 0; d < numDays; d++) {
          let okDay = false;
          for (let s = 0; s < S; s++) {
            if (
              sessions[s].day === d &&
              teacherHasActiveClassInSess[t][s] &&
              teacherFreeInSess[t][s] >= minTeacherPerSession
            ) {
              okDay = true;
              break;
            }
          }
          if (okDay) avail3Days++;
        }
        // Account for Monday Morning being 100% reserved by homeroom teachers (non-HR teachers cannot use Mon AM)
        if (
          homeroomTeachMondayMorning &&
          monAmSessIdx >= 0 &&
          !isHomeroomTeacher[t] &&
          !lockedByTeacherSess[t].has(monAmSessIdx)
        ) {
          const monOther3 = sessions.some(
            (ss, s) =>
              ss.day === 0 &&
              s !== monAmSessIdx &&
              teacherHasActiveClassInSess[t][s] &&
              teacherFreeInSess[t][s] >= minTeacherPerSession
          );
          if (!monOther3) avail3Days = Math.max(0, avail3Days - 1);
        }
        if (avail3Days >= needed3) {
          teacherDayCap[t] = capFive;
        }
      }
    }

    if (gapMinFillRatio > 0 && fourSessions.length > 0) {
      const rawFourCap = fourSessions.reduce((sum, s) => sum + maxFourInSess[s], 0);
      const maxTotalFour = Math.max(curPlannedFour, rawFourCap - estSingleInFourSess);
      const targetTotalFour = Math.floor(maxTotalFour * Math.min(1, gapMinFillRatio));

      const mixedCap4Score = new Int32Array(numTeachers);
      for (let t = 0; t < numTeachers; t++) {
        let sc = 0;
        for (const s of fourSessions) {
          if (sessions[s].isMixed) sc += Math.min(3, teacherCap4CountInSess[t][s]);
        }
        mixedCap4Score[t] = sc;
      }

      const teacherIsPureMathLit = new Uint8Array(numTeachers);
      for (let t = 0; t < numTeachers; t++) {
        const tAsgns = assignments.filter((a) => teacherIdxMap.get(a.teacherId) === t);
        if (tAsgns.length > 0 && tAsgns.every((a) => isMathOrLitSubject(a.subject))) {
          teacherIsPureMathLit[t] = 1;
        }
      }

      const upgradeCandidates = activeTeachers
        .filter((t) => !isSingleHdtnExempt[t] && !needsTwoOnMonAM[t])
        .sort((a, z) => {
          const cDiff = teacherClassSet[z].size - teacherClassSet[a].size;
          if (Math.abs(cDiff) >= 2) return cDiff;
          if (teacherIsPureMathLit[a] !== teacherIsPureMathLit[z]) {
            return teacherIsPureMathLit[a] - teacherIsPureMathLit[z];
          }
          const mDiff = mixedCap4Score[z] - mixedCap4Score[a];
          if (mDiff !== 0) return mDiff;
          const eDiff = teacherEligibleFourLimit[z] - teacherEligibleFourLimit[a];
          if (eDiff !== 0) return eDiff;
          if (cDiff !== 0) return cDiff;
          return restart > 0 ? Math.random() - 0.5 : teacherTotals[z] - teacherTotals[a];
        });

      let upgradedAny = true;
      while (upgradedAny && curPlannedFour + minTeacherPerSession <= targetTotalFour) {
        upgradedAny = false;
        for (const t of upgradeCandidates) {
          if (curPlannedFour + minTeacherPerSession > targetTotalFour) break;
          const lockedEntriesCount = lockedByTeacherSess[t].size;
          const needsHrMon3 =
            homeroomTeachMondayMorning &&
            monAmSessIdx >= 0 &&
            isHomeroomTeacher[t] &&
            !lockedByTeacherSess[t].has(monAmSessIdx)
              ? 1
              : 0;
          if (
            planN3[t] >= minTeacherPerSession + 1 + needsHrMon3 &&
            planN4[t] + minTeacherPerSession <= teacherEligibleFourLimit[t] &&
            planN4[t] + planN3[t] - 1 >= lockedEntriesCount
          ) {
            planN4[t] += minTeacherPerSession;
            planN3[t] -= minTeacherPerSession + 1;
            curPlannedFour += minTeacherPerSession;
            upgradedAny = true;
          }
        }
      }
    }

    const takeFromPool = (pool: DualUnit[], count: number, preferClassIdx: number): DualUnit[] => {
      const taken: DualUnit[] = [];
      if (preferClassIdx >= 0 && count > 0) {
        const prefIdx = pool.findIndex((u) => u.c === preferClassIdx);
        if (prefIdx >= 0) {
          const picked = pool.splice(prefIdx, 1)[0];
          taken.push(picked);
          if (gdtcRequireDoublePeriod && isPeAsgn[picked.asgnIdx] && taken.length < count) {
            const twinIdx = pool.findIndex((u) => u.asgnIdx === picked.asgnIdx);
            if (twinIdx >= 0) {
              taken.push(pool.splice(twinIdx, 1)[0]);
            }
          }
        }
      }
      while (taken.length < count && pool.length > 0) {
        taken.push(pool.shift()!);
      }
      return taken;
    };

    for (const t of activeTeachers) {
      const N = teacherTotals[t];
      const lockedEntries = Array.from(lockedByTeacherSess[t].entries());
      const pool = unlockedByTeacher[t];
      const hrClassIdx = teachers[t].homeroomClassId
        ? (classIdxMap.get(teachers[t].homeroomClassId!) ?? -1)
        : -1;

      if (isSingleHdtnExempt[t]) {
        // Place each unit as an individual 1-period bundle on distinct days
        const usedDays = new Set<number>();
        for (const [sIdx, lockedList] of lockedEntries) {
          if (lockedList.length > 1) {
            setupValid = false;
            break;
          }
          const d = sessions[sIdx].day;
          if (usedDays.has(d) || sessTotalLoad[sIdx] + 1 > sessTargetLoad[sIdx]) {
            setupValid = false;
            break;
          }
          usedDays.add(d);
          if (sIdx === monAmSessIdx && monAmSingleNeeded > 0) {
            monAmSingleNeeded--;
          }
          const b: DualBundle = {
            t,
            size: 1,
            sess: sIdx,
            pinned: true,
            units: [lockedList[0]],
          };
          bundles.push(b);
          teacherBundles[t].push(b);
          singleBundles.push(b);
          teacherSessUsed[t][sIdx] = 1;
          teacherDayLoad[t][d] += 1;
          sessTotalLoad[sIdx] += 1;
        }
        if (!setupValid) break;

        let singleAmPlaced = 0;
        let singlePmPlaced = 0;
        for (const [sIdx] of lockedEntries) {
          if (sessions[sIdx].isMorning) singleAmPlaced++;
          else singlePmPlaced++;
        }

        for (let pi = 0; pi < pool.length; pi++) {
          const u = pool[pi];
          let chosen = -1;
          const needPm =
            teacherBothMorningAndAfternoon &&
            singlePmPlaced === 0 &&
            (singleAmPlaced > 0 || pi === pool.length - 1);
          const needAm =
            teacherBothMorningAndAfternoon &&
            singleAmPlaced === 0 &&
            (singlePmPlaced > 0 || pi === pool.length - 1);

          if (
            (monAmSingleNeeded > 0 || (homeroomTeachMondayMorning && isHomeroomTeacher[t])) &&
            monAmSessIdx >= 0 &&
            !needPm &&
            !teacherSessUsed[t][monAmSessIdx] &&
            !usedDays.has(0) &&
            teacherFreeInSess[t][monAmSessIdx] >= 1 &&
            sessions[monAmSessIdx].classCap[u.c] >= 1 &&
            sessTargetLoad[monAmSessIdx] - sessTotalLoad[monAmSessIdx] >= 1
          ) {
            chosen = monAmSessIdx;
            if (monAmSingleNeeded > 0) monAmSingleNeeded--;
          } else {
            // Prefer fourSessions on unused days so remaining session capacities stay tileable by {3, 4};
            // when teacherBothMorningAndAfternoon is on, actively balance Morning & Afternoon halves.
            const isValidSingleSess = (s: number) =>
              !teacherSessUsed[t][s] &&
              !usedDays.has(sessions[s].day) &&
              teacherFreeInSess[t][s] >= 1 &&
              sessions[s].classCap[u.c] >= 1 &&
              sessTargetLoad[s] - sessTotalLoad[s] >= 1;
            const sortCands = (list: number[]) =>
              list.sort((a, z) => {
                if (needPm) {
                  const pmA = sessions[a].isMorning ? 0 : 1;
                  const pmZ = sessions[z].isMorning ? 0 : 1;
                  if (pmZ !== pmA) return pmZ - pmA;
                } else if (needAm) {
                  const amA = sessions[a].isMorning ? 1 : 0;
                  const amZ = sessions[z].isMorning ? 1 : 0;
                  if (amZ !== amA) return amZ - amA;
                }
                return sessTotalLoad[a] - sessTotalLoad[z];
              });

            const fourCands = sortCands(fourSessions.filter(isValidSingleSess));
            const matchingHalfFour = fourCands.find((s) =>
              needPm ? !sessions[s].isMorning : needAm ? sessions[s].isMorning : true
            );
            if (matchingHalfFour !== undefined) {
              chosen = matchingHalfFour;
            } else if ((needPm || needAm) && allowTwoSplits) {
              const allHalfCands = sortCands(
                Array.from({ length: S }, (_, s) => s).filter(
                  (s) =>
                    isValidSingleSess(s) &&
                    (needPm ? !sessions[s].isMorning : sessions[s].isMorning)
                )
              );
              if (allHalfCands.length > 0) chosen = allHalfCands[0];
              else if (fourCands.length > 0) chosen = fourCands[0];
            } else if (fourCands.length > 0) {
              chosen = fourCands[0];
            }
          }
          if (chosen < 0) {
            setupValid = false;
            break;
          }
          const d = sessions[chosen].day;
          usedDays.add(d);
          if (sessions[chosen].isMorning) singleAmPlaced++;
          else singlePmPlaced++;
          const b: DualBundle = {
            t,
            size: 1,
            sess: chosen,
            pinned: true,
            units: [u],
          };
          bundles.push(b);
          teacherBundles[t].push(b);
          singleBundles.push(b);
          teacherSessUsed[t][chosen] = 1;
          teacherDayLoad[t][d] += 1;
          sessTotalLoad[chosen] += 1;
        }
        if (!setupValid) break;
        continue;
      }

      if (needsTwoOnMonAM[t]) {
        // Partition remaining load (N - monTwoSize) into {3, 4} + one pinned 2-period bundle on Mon AM
        const remLoad = N - monTwoSize;
        let n4 = remLoad % minTeacherPerSession;
        let n3 = (remLoad - (minTeacherPerSession + 1) * n4) / minTeacherPerSession;
        const otherLocked = lockedEntries.filter(([sIdx]) => sIdx !== monAmSessIdx);
        const monLocked = lockedByTeacherSess[t].get(monAmSessIdx) ?? [];
        const forced4Locked = otherLocked.filter(
          ([, list]) => list.length === minTeacherPerSession + 1
        ).length;

        const tMaxSess = teacherMaxSessByIdx[t];
        while (
          (n4 < forced4Locked || (tMaxSess > 0 && 1 + n4 + n3 > tMaxSess)) &&
          n3 >= minTeacherPerSession + 1 &&
          n4 + minTeacherPerSession <= fourSessions.length
        ) {
          n4 += minTeacherPerSession;
          n3 -= minTeacherPerSession + 1;
        }
        if (
          monLocked.length > monTwoSize ||
          teacherFreeInSess[t][monAmSessIdx] < monTwoSize ||
          sessTotalLoad[monAmSessIdx] + monTwoSize > sessTargetLoad[monAmSessIdx] ||
          n4 < forced4Locked ||
          otherLocked.length > n4 + n3 ||
          (tMaxSess > 0 && 1 + n4 + n3 > tMaxSess)
        ) {
          setupValid = false;
          break;
        }

        const monUnits = [
          ...monLocked,
          ...takeFromPool(pool, monTwoSize - monLocked.length, hrClassIdx),
        ];
        if (monUnits.length !== monTwoSize) {
          setupValid = false;
          break;
        }
        const monB: DualBundle = {
          t,
          size: monTwoSize,
          sess: monAmSessIdx,
          pinned: true,
          units: monUnits,
        };
        bundles.push(monB);
        teacherBundles[t].push(monB);
        teacherSessUsed[t][monAmSessIdx] = 1;
        teacherDayLoad[t][0] += monTwoSize;
        sessTotalLoad[monAmSessIdx] += monTwoSize;

        fourPerTeacher[t] = n4;
        let rem4 = n4;
        let rem3 = n3;

        for (const [sIdx, lockedList] of otherLocked) {
          const cap = sessions[sIdx].periods.length;
          if (lockedList.length > cap || teacherFreeInSess[t][sIdx] < minTeacherPerSession) {
            setupValid = false;
            break;
          }
          let bSize = minTeacherPerSession;
          const canBe4 =
            cap === minTeacherPerSession + 1 &&
            rem4 > 0 &&
            teacherFreeInSess[t][sIdx] >= minTeacherPerSession + 1 &&
            teacherHasCap4InSess[t][sIdx] &&
            (fourCounts.get(sIdx) ?? 0) < maxFourInSess[sIdx];

          if (lockedList.length === minTeacherPerSession + 1 || (canBe4 && rem3 === 0)) {
            if (!canBe4) {
              setupValid = false;
              break;
            }
            bSize = minTeacherPerSession + 1;
            rem4--;
          } else if (rem3 > 0) {
            bSize = minTeacherPerSession;
            rem3--;
          } else if (canBe4) {
            bSize = minTeacherPerSession + 1;
            rem4--;
          } else {
            setupValid = false;
            break;
          }

          if (
            sessTotalLoad[sIdx] + bSize > sessTargetLoad[sIdx] ||
            teacherDayLoad[t][sessions[sIdx].day] + bSize > maxPerDay
          ) {
            setupValid = false;
            break;
          }
          const units = [...lockedList, ...takeFromPool(pool, bSize - lockedList.length, -1)];
          if (units.length !== bSize) {
            setupValid = false;
            break;
          }
          const b: DualBundle = { t, size: bSize, sess: sIdx, pinned: true, units };
          bundles.push(b);
          teacherBundles[t].push(b);
          teacherSessUsed[t][sIdx] = 1;
          teacherDayLoad[t][sessions[sIdx].day] += bSize;
          sessTotalLoad[sIdx] += bSize;
          if (bSize === minTeacherPerSession + 1) {
            fourBundles.push(b);
            fourCounts.set(sIdx, (fourCounts.get(sIdx) ?? 0) + 1);
          } else {
            threeBundles.push(b);
          }
        }
        if (!setupValid) break;

        for (let k = 0; k < rem4; k++) {
          const units = takeFromPool(pool, minTeacherPerSession + 1, -1);
          const b: DualBundle = {
            t,
            size: minTeacherPerSession + 1,
            sess: -1,
            pinned: false,
            units,
          };
          bundles.push(b);
          teacherBundles[t].push(b);
          fourBundles.push(b);
        }
        for (let k = 0; k < rem3; k++) {
          const units = takeFromPool(pool, minTeacherPerSession, -1);
          const b: DualBundle = {
            t,
            size: minTeacherPerSession,
            sess: -1,
            pinned: false,
            units,
          };
          bundles.push(b);
          teacherBundles[t].push(b);
          threeBundles.push(b);
        }
        continue;
      }

      const n4 = planN4[t];
      const n3 = planN3[t];
      const n2 = planN2[t];
      const forced4Locked = lockedEntries.filter(
        ([, list]) => list.length === minTeacherPerSession + 1
      ).length;
      const tMaxSess = teacherMaxSessByIdx[t];
      if (
        n4 < forced4Locked ||
        n3 < 0 ||
        n2 < 0 ||
        n4 * (minTeacherPerSession + 1) + n3 * minTeacherPerSession + n2 * twoSize !== N ||
        lockedEntries.length > n4 + n3 + n2 ||
        (tMaxSess > 0 && n4 + n3 + n2 > tMaxSess)
      ) {
        setupValid = false;
        break;
      }

      fourPerTeacher[t] = n4;
      let rem4 = n4;
      let rem3 = n3;
      let rem2 = n2;

      for (const [sIdx, lockedList] of lockedEntries) {
        const cap = sessions[sIdx].periods.length;
        const minNeed = rem2 > 0 && lockedList.length <= twoSize ? twoSize : minTeacherPerSession;
        if (lockedList.length > cap || teacherFreeInSess[t][sIdx] < minNeed) {
          setupValid = false;
          break;
        }
        let bSize = minTeacherPerSession;
        const canBe4 =
          cap === minTeacherPerSession + 1 &&
          rem4 > 0 &&
          teacherFreeInSess[t][sIdx] >= minTeacherPerSession + 1 &&
          teacherHasCap4InSess[t][sIdx] &&
          (fourCounts.get(sIdx) ?? 0) < maxFourInSess[sIdx];
        const canBe3 =
          lockedList.length <= minTeacherPerSession &&
          rem3 > 0 &&
          teacherFreeInSess[t][sIdx] >= minTeacherPerSession;
        const canBe2 =
          lockedList.length <= twoSize &&
          rem2 > 0 &&
          teacherFreeInSess[t][sIdx] >= twoSize;

        if (lockedList.length === minTeacherPerSession + 1 || (canBe4 && !canBe3 && !canBe2)) {
          if (!canBe4) {
            setupValid = false;
            break;
          }
          bSize = minTeacherPerSession + 1;
          rem4--;
        } else if (canBe3) {
          bSize = minTeacherPerSession;
          rem3--;
        } else if (canBe2) {
          bSize = twoSize;
          rem2--;
        } else if (canBe4) {
          bSize = minTeacherPerSession + 1;
          rem4--;
        } else {
          setupValid = false;
          break;
        }

        if (
          sessTotalLoad[sIdx] + bSize > sessTargetLoad[sIdx] ||
          teacherDayLoad[t][sessions[sIdx].day] + bSize > maxPerDay
        ) {
          setupValid = false;
          break;
        }
        const units = [
          ...lockedList,
          ...takeFromPool(pool, bSize - lockedList.length, sIdx === monAmSessIdx ? hrClassIdx : -1),
        ];
        if (units.length !== bSize) {
          setupValid = false;
          break;
        }
        const b: DualBundle = { t, size: bSize, sess: sIdx, pinned: true, units };
        bundles.push(b);
        teacherBundles[t].push(b);
        teacherSessUsed[t][sIdx] = 1;
        teacherDayLoad[t][sessions[sIdx].day] += bSize;
        sessTotalLoad[sIdx] += bSize;
        if (bSize === minTeacherPerSession + 1) {
          fourBundles.push(b);
          fourCounts.set(sIdx, (fourCounts.get(sIdx) ?? 0) + 1);
        } else if (bSize === twoSize) {
          twoBundles.push(b);
        } else {
          threeBundles.push(b);
        }
      }
      if (!setupValid) break;

      // Pin one 3-period (or 2-period if no 3-bundle left) bundle onto Monday Morning for every homeroom teacher when required
      if (
        homeroomTeachMondayMorning &&
        monAmSessIdx >= 0 &&
        isHomeroomTeacher[t] &&
        !teacherSessUsed[t][monAmSessIdx]
      ) {
        const hrSize = rem3 > 0 ? minTeacherPerSession : rem2 > 0 ? twoSize : 0;
        if (
          hrSize === 0 ||
          teacherFreeInSess[t][monAmSessIdx] < hrSize ||
          teacherDayLoad[t][0] + hrSize > maxPerDay ||
          sessTotalLoad[monAmSessIdx] + hrSize > sessTargetLoad[monAmSessIdx]
        ) {
          setupValid = false;
          break;
        }
        if (hrSize === minTeacherPerSession) rem3--;
        else rem2--;
        const units = takeFromPool(pool, hrSize, hrClassIdx);
        if (units.length !== hrSize) {
          setupValid = false;
          break;
        }
        const b: DualBundle = {
          t,
          size: hrSize,
          sess: monAmSessIdx,
          pinned: true,
          units,
        };
        bundles.push(b);
        teacherBundles[t].push(b);
        if (hrSize === minTeacherPerSession) threeBundles.push(b);
        else twoBundles.push(b);
        teacherSessUsed[t][monAmSessIdx] = 1;
        teacherDayLoad[t][0] += hrSize;
        sessTotalLoad[monAmSessIdx] += hrSize;
      }

      for (let k = 0; k < rem4; k++) {
        const units = takeFromPool(pool, minTeacherPerSession + 1, -1);
        const b: DualBundle = {
          t,
          size: minTeacherPerSession + 1,
          sess: -1,
          pinned: false,
          units,
        };
        bundles.push(b);
        teacherBundles[t].push(b);
        fourBundles.push(b);
      }
      for (let k = 0; k < rem3; k++) {
        const units = takeFromPool(pool, minTeacherPerSession, -1);
        const b: DualBundle = {
          t,
          size: minTeacherPerSession,
          sess: -1,
          pinned: false,
          units,
        };
        bundles.push(b);
        teacherBundles[t].push(b);
        threeBundles.push(b);
      }
      for (let k = 0; k < rem2; k++) {
        const units = takeFromPool(pool, twoSize, -1);
        const b: DualBundle = {
          t,
          size: twoSize,
          sess: -1,
          pinned: false,
          units,
        };
        bundles.push(b);
        teacherBundles[t].push(b);
        twoBundles.push(b);
      }
    }
    if (!setupValid) continue;

    // Compute exact tileable max 4-bundle cap per session (accounting for pinned/single loads so remMod === 0)
    const validMaxFourInSess = new Int32Array(S);
    for (const s of fourSessions) {
      const pinned4 = fourCounts.get(s) ?? 0;
      let extraCap = Math.max(0, maxFourInSess[s] - pinned4);
      const remLoad = sessTargetLoad[s] - sessTotalLoad[s];
      while (
        extraCap > 0 &&
        (extraCap * (minTeacherPerSession + 1) > remLoad ||
          (remLoad - extraCap * (minTeacherPerSession + 1)) % minTeacherPerSession !== 0)
      ) {
        extraCap--;
      }
      validMaxFourInSess[s] = pinned4 + extraCap;
    }

    // Assign sessions to unpinned 4-bundles: place teachers with tightest distinct-day slack first
    const eligibleFourDays = (t: number) => {
      const days = new Set<number>();
      for (const s of fourSessions) {
        if (
          !teacherSessUsed[t][s] &&
          teacherFreeInSess[t][s] >= minTeacherPerSession + 1 &&
          teacherHasCap4InSess[t][s] &&
          (fourCounts.get(s) ?? 0) < validMaxFourInSess[s]
        ) {
          days.add(sessions[s].day);
        }
      }
      return days.size;
    };

    const unpinnedFour = fourBundles
      .filter((b) => !b.pinned)
      .sort((a, z) => {
        const slackA = eligibleFourDays(a.t) - fourPerTeacher[a.t];
        const slackZ = eligibleFourDays(z.t) - fourPerTeacher[z.t];
        if (slackA !== slackZ) return slackA - slackZ;
        if (fourPerTeacher[z.t] !== fourPerTeacher[a.t]) {
          return fourPerTeacher[z.t] - fourPerTeacher[a.t];
        }
        return teacherClassSet[a.t].size - teacherClassSet[z.t].size;
      });

    const remMod = (s: number) =>
      ((sessTargetLoad[s] - sessTotalLoad[s]) % minTeacherPerSession + minTeacherPerSession) %
      minTeacherPerSession;

    // Count how many unpinned-4 teachers can cover each fourSession (scarce mixed sessions get filled earlier)
    const sessSupply = new Int32Array(S);
    for (const s of fourSessions) {
      let sup = 0;
      for (let t = 0; t < numTeachers; t++) {
        if (fourPerTeacher[t] > 0 && teacherHasCap4InSess[t][s] && teacherFreeInSess[t][s] >= minTeacherPerSession + 1) {
          sup++;
        }
      }
      sessSupply[s] = sup;
    }

    // Identify Math/Lit, PE (GDTC), and Music/Art teachers early so bundles avoid spacing & session-sharing conflicts
    const teacherHasMathLit = new Uint8Array(numTeachers);
    const teacherHasPe = new Uint8Array(numTeachers);
    const teacherPeOnly = new Uint8Array(numTeachers);
    const teacherHasMusic = new Uint8Array(numTeachers);
    const teacherHasArt = new Uint8Array(numTeachers);
    if (mathLitMaxTwoAdjacentPerSession) {
      for (const a of assignments) {
        if (isMathOrLitSubject(a.subject)) {
          const ti = teacherIdxMap.get(a.teacherId);
          if (ti !== undefined) teacherHasMathLit[ti] = 1;
        }
      }
    }
    if (gdtcMaxOnePerDaySpaced) {
      const hasNonPe = new Uint8Array(numTeachers);
      for (const a of assignments) {
        const ti = teacherIdxMap.get(a.teacherId);
        if (ti === undefined) continue;
        if (isPeSubject(a.subject)) teacherHasPe[ti] = 1;
        else hasNonPe[ti] = 1;
      }
      for (let ti = 0; ti < numTeachers; ti++) {
        if (teacherHasPe[ti] && !hasNonPe[ti]) teacherPeOnly[ti] = 1;
      }
    }
    if (noMusicArtOverlap) {
      for (let ai = 0; ai < assignments.length; ai++) {
        const ti = teacherIdxMap.get(assignments[ai].teacherId);
        if (ti === undefined) continue;
        if (isMusicAsgn[ai]) teacherHasMusic[ti] = 1;
        if (isArtAsgn[ai]) teacherHasArt[ti] = 1;
      }
    }

    // Score session day spread for PE teachers (0 = ideal, higher = worse):
    // strongly avoid putting 2 PE bundles on the same day so classes naturally get <= 1 GDTC/day
    const peDayPenalty = (t: number, s: number): number => {
      if (!teacherHasPe[t]) return 0;
      const d = sessions[s].day;
      return teacherDayLoad[t][d] > 0 ? 100 : 0;
    };

    // Prefer separate sessions for Music (Âm nhạc) and Art (Mĩ thuật) teachers from Stage 1A onward
    const musicArtSessOverlapPenalty = (t: number, s: number): number => {
      if (!noMusicArtOverlap) return 0;
      if (!teacherHasMusic[t] && !teacherHasArt[t]) return 0;
      let opp = 0;
      for (let ot = 0; ot < numTeachers; ot++) {
        if (ot === t || !teacherSessUsed[ot][s]) continue;
        if ((teacherHasMusic[t] && teacherHasArt[ot]) || (teacherHasArt[t] && teacherHasMusic[ot])) {
          opp++;
        }
      }
      return opp;
    };

    for (const b of unpinnedFour) {
      const cands = fourSessions
        .filter(
          (s) =>
            !teacherSessUsed[b.t][s] &&
            teacherFreeInSess[b.t][s] >= b.size &&
            teacherHasCap4InSess[b.t][s] &&
            (fourCounts.get(s) ?? 0) < validMaxFourInSess[s] &&
            teacherDayLoad[b.t][sessions[s].day] + b.size <= teacherDayCap[b.t] &&
            sessTargetLoad[s] - sessTotalLoad[s] >= b.size
        )
        .sort((a, z) => {
          if (noMusicArtOverlap && (teacherHasMusic[b.t] || teacherHasArt[b.t])) {
            const maDiff =
              musicArtSessOverlapPenalty(b.t, a) - musicArtSessOverlapPenalty(b.t, z);
            if (maDiff !== 0) return maDiff;
          }
          if (teacherHasPe[b.t]) {
            const peDiff = peDayPenalty(b.t, a) - peDayPenalty(b.t, z);
            if (peDiff !== 0) return peDiff;
            // Prefer sessions where more of the PE teacher's classes are active (avoid Grade 8/9 blocked Fri for 4-bundles)
            let actA = 0;
            let actZ = 0;
            for (const ci of teacherClassSet[b.t]) {
              if (sessions[a].classCap[ci] > 0) actA++;
              if (sessions[z].classCap[ci] > 0) actZ++;
            }
            if (actZ !== actA) return actZ - actA;
          }
          // When maxPerDay <= 6 (no 7-period teacher days), strongly prefer single-session days (e.g. Wed AM)
          // so placing a 4-period bundle does not block an afternoon teaching slot on the same day.
          if (maxPerDay < minTeacherPerSession + (minTeacherPerSession + 1)) {
            const soloA = sessionsOnDay[sessions[a].day] === 1 ? 1 : 0;
            const soloZ = sessionsOnDay[sessions[z].day] === 1 ? 1 : 0;
            if (soloZ !== soloA) return soloZ - soloA;
          }
          // On mixed sessions with tight cap-4 classes, strongly prefer sessions where teacher covers >= 2 cap-4 classes
          const covA = sessions[a].isMixed ? Math.min(3, teacherCap4CountInSess[b.t][a]) : 3;
          const covZ = sessions[z].isMixed ? Math.min(3, teacherCap4CountInSess[b.t][z]) : 3;
          if (covZ !== covA) return covZ - covA;
          // Fill scarcer mixed sessions (fewer eligible teachers relative to remaining slots) before abundant sessions
          const remA = validMaxFourInSess[a] - (fourCounts.get(a) ?? 0);
          const remZ = validMaxFourInSess[z] - (fourCounts.get(z) ?? 0);
          const ratioA = remA / Math.max(1, sessSupply[a]);
          const ratioZ = remZ / Math.max(1, sessSupply[z]);
          if (Math.abs(ratioZ - ratioA) > 0.08) return ratioZ - ratioA;
          const needA = remMod(a) !== 0 ? 1 : 0;
          const needZ = remMod(z) !== 0 ? 1 : 0;
          if (needZ !== needA) return needZ - needA;
          if (needA === 1 && remMod(a) !== remMod(z)) return remMod(a) - remMod(z);
          return remZ - remA;
        });
      if (cands.length === 0) {
        setupValid = false;
        break;
      }
      const chosen =
        restart > 0 &&
        cands.length > 1 &&
        !(
          (teacherHasMusic[b.t] || teacherHasArt[b.t]) &&
          musicArtSessOverlapPenalty(b.t, cands[1]) > musicArtSessOverlapPenalty(b.t, cands[0])
        ) &&
        Math.random() < 0.2
          ? cands[1]
          : cands[0];
      b.sess = chosen;
      teacherSessUsed[b.t][chosen] = 1;
      teacherDayLoad[b.t][sessions[chosen].day] += b.size;
      sessTotalLoad[chosen] += b.size;
      fourCounts.set(chosen, (fourCounts.get(chosen) ?? 0) + 1);
    }
    if (!setupValid) continue;

    // Precompute how many unpinned 3-bundles each teacher still needs to place after 2-bundles
    const unpinned3Need = new Int32Array(numTeachers);
    for (const tb of threeBundles) {
      if (!tb.pinned) unpinned3Need[tb.t]++;
    }

    // Exact feasibility check for placing/moving a 2-bundle when teacherDayCap[t] < 6 (so two 3-bundles cannot share a day):
    // guarantees the teacher still has at least unpinned3Need[t] distinct days capable of hosting a 3-bundle.
    const canFitRemainingThree = (t: number, addSess: number, removeSess = -1): boolean => {
      const tCap = teacherDayCap[t];
      if (tCap >= minTeacherPerSession * 2) return true;
      const need3 = unpinned3Need[t];
      if (need3 === 0) return true;
      const addDay = sessions[addSess].day;
      const remDay = removeSess >= 0 ? sessions[removeSess].day : -1;
      let openDays = 0;
      for (let d = 0; d < numDays; d++) {
        let dLoad = teacherDayLoad[t][d];
        if (d === remDay) dLoad -= twoSize;
        if (d === addDay) dLoad += twoSize;
        if (dLoad + minTeacherPerSession > tCap) continue;
        let hasFree3Sess = false;
        for (let os = 0; os < S; os++) {
          if (sessions[os].day !== d) continue;
          const isUsedAfter = os === addSess || (teacherSessUsed[t][os] === 1 && os !== removeSess);
          const remAfter =
            sessTargetLoad[os] -
            sessTotalLoad[os] +
            (os === removeSess ? twoSize : 0) -
            (os === addSess ? twoSize : 0);
          if (
            !isUsedAfter &&
            remAfter >= minTeacherPerSession &&
            teacherHasActiveClassInSess[t][os] &&
            teacherFreeInSess[t][os] >= minTeacherPerSession
          ) {
            hasFree3Sess = true;
            break;
          }
        }
        if (hasFree3Sess) openDays++;
      }
      return openDays >= need3;
    };

    // Precompute per-day total target load vs base 3-period-per-teacher capacity so 2-bundles
    // are prioritized onto heavy days (e.g. Tue/Thu = 84 periods > 24*3+1 = 73) when teacherDayCap <= 5!
    const dayTargetLoad = new Int32Array(numDays);
    for (let s = 0; s < S; s++) dayTargetLoad[sessions[s].day] += sessTargetLoad[s];
    const dayBaseThreeCap = new Int32Array(numDays);
    for (let d = 0; d < numDays; d++) {
      let cap = 0;
      for (const t of activeTeachers) {
        if (isSingleHdtnExempt[t]) {
          cap += 1;
        } else {
          let can3 = false;
          for (let s = 0; s < S; s++) {
            if (
              sessions[s].day === d &&
              teacherHasActiveClassInSess[t][s] &&
              teacherFreeInSess[t][s] >= minTeacherPerSession
            ) {
              can3 = true;
              break;
            }
          }
          if (can3) cap += minTeacherPerSession;
        }
      }
      dayBaseThreeCap[d] = cap;
    }
    const dayTwoBoost = new Int32Array(numDays);
    for (const b of twoBundles) {
      if (b.pinned && b.sess >= 0) {
        dayTwoBoost[sessions[b.sess].day] += twoSize;
      }
    }

    // When Monday AM is 100% saturated by pinned homeroom teachers, Monday PM can only receive 3-bundles
    // from non-homeroom teachers (plus any HR teacher with teacherDayCap >= 6). If Mon PM target > that capacity
    // (e.g. 42 > 12*3 = 36), homeroom teachers with 2-bundles (3+2=5) MUST cover the excess on Mon PM,
    // and non-homeroom teachers must NOT waste their Mon PM slot on a 2-bundle!
    const monPmSessIdx = sessions.findIndex((ss) => ss.day === 0 && !ss.isMorning);
    const monAmSaturated =
      monAmSessIdx >= 0 &&
      monPmSessIdx >= 0 &&
      sessTotalLoad[monAmSessIdx] >= sessTargetLoad[monAmSessIdx];
    let monPmMaxThreeCap = 0;
    if (monAmSaturated) {
      for (const t of activeTeachers) {
        if (
          !isSingleHdtnExempt[t] &&
          !teacherSessUsed[t][monPmSessIdx] &&
          teacherHasActiveClassInSess[t][monPmSessIdx] &&
          teacherFreeInSess[t][monPmSessIdx] >= minTeacherPerSession &&
          teacherDayLoad[t][0] + minTeacherPerSession <= teacherDayCap[t]
        ) {
          monPmMaxThreeCap += minTeacherPerSession;
        }
      }
    }
    let monPmHrTwoAdded = 0;
    let monPmNonHrTwoLost = 0;
    const getMonPmDeficit = (): number => {
      if (!monAmSaturated) return -99;
      return (
        sessTargetLoad[monPmSessIdx] -
        sessTotalLoad[monPmSessIdx] -
        (monPmMaxThreeCap - monPmNonHrTwoLost)
      );
    };

    // Assign sessions to unpinned 2-bundles (can go in any 3- or 4-period session; fix remMod !== 0 first)
    const unpinnedTwo = twoBundles
      .filter((b) => !b.pinned)
      .sort((a, z) => {
        // Place homeroom teachers' 2-bundles FIRST when Mon PM needs HR 2-bundle help (3+2=5)
        if (monAmSaturated) {
          const hrA = teacherSessUsed[a.t][monAmSessIdx] ? 1 : 0;
          const hrZ = teacherSessUsed[z.t][monAmSessIdx] ? 1 : 0;
          if (hrZ !== hrA) return hrZ - hrA;
        }
        if (teacherHasPe[z.t] !== teacherHasPe[a.t]) {
          return teacherHasPe[z.t] - teacherHasPe[a.t];
        }
        const maA = teacherHasMusic[a.t] || teacherHasArt[a.t] ? 1 : 0;
        const maZ = teacherHasMusic[z.t] || teacherHasArt[z.t] ? 1 : 0;
        if (maZ !== maA) return maZ - maA;
        if (teacherHasMathLit[z.t] !== teacherHasMathLit[a.t]) {
          return teacherHasMathLit[z.t] - teacherHasMathLit[a.t];
        }
        const freeA = sessions.filter(
          (_, s) => teacherFreeInSess[a.t][s] >= a.size && teacherHasActiveClassInSess[a.t][s]
        ).length;
        const freeZ = sessions.filter(
          (_, s) => teacherFreeInSess[z.t][s] >= z.size && teacherHasActiveClassInSess[z.t][s]
        ).length;
        return freeA - freeZ;
      });

    for (const b of unpinnedTwo) {
      const isMlTeacher = teacherHasMathLit[b.t] === 1;
      const isPeTeacher = teacherHasPe[b.t] === 1;
      const isMaTeacher = teacherHasMusic[b.t] === 1 || teacherHasArt[b.t] === 1;
      const isTightFive = teacherDayCap[b.t] < minTeacherPerSession * 2;
      const isHrOnMonAm = monAmSaturated && teacherSessUsed[b.t][monAmSessIdx] === 1;
      const adjConflictCount = (s: number): number => {
        if (!isMlTeacher) return 0;
        const h = sessionHalfIdx[s];
        let c = 0;
        for (let os = 0; os < S; os++) {
          if (teacherSessUsed[b.t][os] && Math.abs(sessionHalfIdx[os] - h) <= 1) c++;
        }
        return c;
      };
      const cands = Array.from({ length: S }, (_, s) => s)
        .filter(
          (s) =>
            !teacherSessUsed[b.t][s] &&
            teacherHasActiveClassInSess[b.t][s] &&
            teacherFreeInSess[b.t][s] >= b.size &&
            teacherDayLoad[b.t][sessions[s].day] + b.size <= teacherDayCap[b.t] &&
            sessTargetLoad[s] - sessTotalLoad[s] >= b.size &&
            canFitRemainingThree(b.t, s) &&
            // Never waste a non-HR teacher's Mon PM 3-bundle slot on a 2-bundle if Mon PM is tight
            !(
              monAmSaturated &&
              s === monPmSessIdx &&
              !isHrOnMonAm &&
              getMonPmDeficit() + (minTeacherPerSession - b.size) > 0
            )
        )
        .sort((a, z) => {
          // Highest priority when Mon PM has a deficit: route HR teachers' 2-bundles onto Mon PM (3+2=5)!
          if (isHrOnMonAm && getMonPmDeficit() > 0) {
            const mA = a === monPmSessIdx ? 1 : 0;
            const mZ = z === monPmSessIdx ? 1 : 0;
            if (mZ !== mA) return mZ - mA;
          }
          if (isMaTeacher) {
            const maDiff =
              musicArtSessOverlapPenalty(b.t, a) - musicArtSessOverlapPenalty(b.t, z);
            if (maDiff !== 0) return maDiff;
          }
          if (isPeTeacher) {
            const peDiff = peDayPenalty(b.t, a) - peDayPenalty(b.t, z);
            if (peDiff !== 0) return peDiff;
          }
          // When teacherDayCap <= 5, heavy days (Tue/Thu: 84 > 73) MUST receive enough 2-bundles (+2 each)
          // so that pairing 3+2=5 gives those days >= dayTargetLoad capacity (6 two-bundles = +12, a multiple of 3!).
          if (isTightFive) {
            const dA = sessions[a].day;
            const dZ = sessions[z].day;
            const defA =
              sessionsOnDay[dA] >= 2 && (dA !== 0 || isHrOnMonAm)
                ? dayTargetLoad[dA] - (dayBaseThreeCap[dA] + dayTwoBoost[dA])
                : -99;
            const defZ =
              sessionsOnDay[dZ] >= 2 && (dZ !== 0 || isHrOnMonAm)
                ? dayTargetLoad[dZ] - (dayBaseThreeCap[dZ] + dayTwoBoost[dZ])
                : -99;
            const needA = defA > 0 ? 1 : 0;
            const needZ = defZ > 0 ? 1 : 0;
            if (needZ !== needA) return needZ - needA;
            if (needA === 1 && defZ !== defA) return defZ - defA;
          }
          // Next priority: adding a 2-bundle to a remMod===2 session brings remMod to 0 immediately!
          const modPri = (s: number) => {
            const m = remMod(s);
            if (m === twoSize) return 0;
            if (m !== 0) return 1;
            return 2;
          };
          const pA = modPri(a);
          const pZ = modPri(z);
          if (pA !== pZ) return pA - pZ;
          if (isMlTeacher && !isTightFive) {
            const adjDiff = adjConflictCount(a) - adjConflictCount(z);
            if (adjDiff !== 0) return adjDiff;
          }
          if (penalizeSixPeriodDay) {
            const heavyA = teacherDayLoad[b.t][sessions[a].day] + b.size >= 7 ? 1 : 0;
            const heavyZ = teacherDayLoad[b.t][sessions[z].day] + b.size >= 7 ? 1 : 0;
            if (heavyA !== heavyZ) return heavyA - heavyZ;
          }
          // Slightly prefer 3-period sessions (easier 0-gap coloring for 2-period bundles)
          const lenDiff = sessions[a].periods.length - sessions[z].periods.length;
          if (lenDiff !== 0) return lenDiff;
          return sessTargetLoad[z] - sessTotalLoad[z] - (sessTargetLoad[a] - sessTotalLoad[a]);
        });
      if (cands.length === 0) {
        setupValid = false;
        break;
      }
      const chosen =
        restart > 0 &&
        cands.length > 1 &&
        !(isHrOnMonAm && getMonPmDeficit() > 0 && cands[0] === monPmSessIdx) &&
        !(
          isMaTeacher &&
          musicArtSessOverlapPenalty(b.t, cands[1]) > musicArtSessOverlapPenalty(b.t, cands[0])
        ) &&
        Math.random() < 0.2
          ? cands[1]
          : cands[0];
      b.sess = chosen;
      teacherSessUsed[b.t][chosen] = 1;
      teacherDayLoad[b.t][sessions[chosen].day] += b.size;
      sessTotalLoad[chosen] += b.size;
      dayTwoBoost[sessions[chosen].day] += b.size;
      if (monAmSaturated && chosen === monPmSessIdx) {
        if (isHrOnMonAm) monPmHrTwoAdded += b.size;
        else monPmNonHrTwoLost += minTeacherPerSession;
      }
    }
    void monPmHrTwoAdded;
    if (!setupValid) continue;

    // Balance 4-bundle and 2-bundle placements so every session's remaining load is divisible by minTeacherPerSession (3)
    const countBadModSessions = () => {
      let cnt = 0;
      for (let s = 0; s < S; s++) {
        if (remMod(s) !== 0) cnt++;
      }
      return cnt;
    };

    let balanceGuard = 0;
    while (balanceGuard++ < 100 && countBadModSessions() > 0) {
      let moved = false;
      const curBad = countBadModSessions();

      // Try moving a 2-bundle to reduce the number of non-divisible sessions
      if (unpinnedTwo.length > 0) {
        let bestMove: { b: DualBundle; sTo: number; deltaBad: number; deltaMa: number } | null = null;
        for (const b of unpinnedTwo) {
          const sFrom = b.sess;
          const oldFromBad = remMod(sFrom) !== 0 ? 1 : 0;
          const newFromMod =
            (((sessTargetLoad[sFrom] - (sessTotalLoad[sFrom] - b.size)) % minTeacherPerSession) +
              minTeacherPerSession) %
            minTeacherPerSession;
          const newFromBad = newFromMod !== 0 ? 1 : 0;

          for (let sTo = 0; sTo < S; sTo++) {
            if (sTo === sFrom) continue;
            if (
              teacherSessUsed[b.t][sTo] ||
              !teacherHasActiveClassInSess[b.t][sTo] ||
              teacherFreeInSess[b.t][sTo] < b.size ||
              sessTargetLoad[sTo] - sessTotalLoad[sTo] < b.size
            ) {
              continue;
            }
            const dFrom = sessions[sFrom].day;
            const dTo = sessions[sTo].day;
            if (dFrom !== dTo && teacherDayLoad[b.t][dTo] + b.size > teacherDayCap[b.t]) continue;
            if (!canFitRemainingThree(b.t, sTo, sFrom)) continue;
            // Protect Monday PM capacity when Mon AM is homeroom-saturated
            if (monAmSaturated) {
              const isHrMon = teacherSessUsed[b.t][monAmSessIdx] === 1;
              if (sFrom === monPmSessIdx && isHrMon && getMonPmDeficit() + b.size > 0) continue;
              if (
                sTo === monPmSessIdx &&
                !isHrMon &&
                getMonPmDeficit() + (minTeacherPerSession - b.size) > 0
              ) {
                continue;
              }
            }
            // Under dayCap<=5, never starve a heavy day (Tue/Thu) below its minimum needed 2-bundle boost
            if (
              dFrom !== dTo &&
              teacherDayCap[b.t] < minTeacherPerSession * 2 &&
              dayTargetLoad[dFrom] > dayBaseThreeCap[dFrom] &&
              dayBaseThreeCap[dFrom] + dayTwoBoost[dFrom] - b.size < dayTargetLoad[dFrom]
            ) {
              continue;
            }

            const oldToBad = remMod(sTo) !== 0 ? 1 : 0;
            const newToMod =
              (((sessTargetLoad[sTo] - (sessTotalLoad[sTo] + b.size)) % minTeacherPerSession) +
                minTeacherPerSession) %
              minTeacherPerSession;
            const newToBad = newToMod !== 0 ? 1 : 0;
            const deltaBad = newFromBad + newToBad - (oldFromBad + oldToBad);
            const deltaMa =
              musicArtSessOverlapPenalty(b.t, sTo) - musicArtSessOverlapPenalty(b.t, sFrom);
            if (
              !bestMove ||
              deltaBad < bestMove.deltaBad ||
              (deltaBad === bestMove.deltaBad && deltaMa < bestMove.deltaMa)
            ) {
              bestMove = { b, sTo, deltaBad, deltaMa };
            }
          }
        }
        if (bestMove && (bestMove.deltaBad < 0 || (bestMove.deltaBad === 0 && curBad > 0 && Math.random() < 0.5))) {
          const { b, sTo } = bestMove;
          const sFrom = b.sess;
          teacherSessUsed[b.t][sFrom] = 0;
          teacherSessUsed[b.t][sTo] = 1;
          teacherDayLoad[b.t][sessions[sFrom].day] -= b.size;
          teacherDayLoad[b.t][sessions[sTo].day] += b.size;
          sessTotalLoad[sFrom] -= b.size;
          sessTotalLoad[sTo] += b.size;
          dayTwoBoost[sessions[sFrom].day] -= b.size;
          dayTwoBoost[sessions[sTo].day] += b.size;
          if (monAmSaturated) {
            const isHrMon = teacherSessUsed[b.t][monAmSessIdx] === 1;
            if (sFrom === monPmSessIdx && !isHrMon) monPmNonHrTwoLost -= minTeacherPerSession;
            if (sTo === monPmSessIdx && !isHrMon) monPmNonHrTwoLost += minTeacherPerSession;
          }
          b.sess = sTo;
          moved = true;
        }
      }

      if (!moved) {
        const badSessions = fourSessions.filter((s) => remMod(s) !== 0);
        for (const sFrom of badSessions) {
          const targets = fourSessions
            .filter((s) => s !== sFrom && (fourCounts.get(s) ?? 0) < validMaxFourInSess[s])
            .sort((a, z) => (remMod(z) !== 0 ? 1 : 0) - (remMod(a) !== 0 ? 1 : 0));
          for (const sTo of targets) {
            const movableCands = unpinnedFour.filter(
              (b) =>
                b.sess === sFrom &&
                !teacherSessUsed[b.t][sTo] &&
                teacherFreeInSess[b.t][sTo] >= b.size &&
                teacherHasCap4InSess[b.t][sTo] &&
                (sessions[sFrom].day === sessions[sTo].day ||
                  teacherDayLoad[b.t][sessions[sTo].day] + b.size <= teacherDayCap[b.t]) &&
                sessTargetLoad[sTo] - sessTotalLoad[sTo] >= b.size
            );
            if (movableCands.length === 0) continue;
            movableCands.sort(
              (a, z) =>
                musicArtSessOverlapPenalty(a.t, sTo) -
                musicArtSessOverlapPenalty(a.t, sFrom) -
                (musicArtSessOverlapPenalty(z.t, sTo) - musicArtSessOverlapPenalty(z.t, sFrom))
            );
            const movable = movableCands[0];
            teacherSessUsed[movable.t][sFrom] = 0;
            teacherSessUsed[movable.t][sTo] = 1;
            teacherDayLoad[movable.t][sessions[sFrom].day] -= movable.size;
            teacherDayLoad[movable.t][sessions[sTo].day] += movable.size;
            sessTotalLoad[sFrom] -= movable.size;
            sessTotalLoad[sTo] += movable.size;
            fourCounts.set(sFrom, (fourCounts.get(sFrom) ?? 0) - 1);
            fourCounts.set(sTo, (fourCounts.get(sTo) ?? 0) + 1);
            movable.sess = sTo;
            moved = true;
            break;
          }
          if (moved) break;
        }
      }
      if (!moved) break;
    }

    if (
      sessions.some(
        (_, s) =>
          sessTotalLoad[s] > sessTargetLoad[s] ||
          (sessTargetLoad[s] - sessTotalLoad[s]) % minTeacherPerSession !== 0
      )
    ) {
      continue;
    }

    // Assign sessions to unpinned 3-bundles (most constrained teachers first; tight dayCap<=5 full-week teachers placed early)
    const unpinnedThree = threeBundles
      .filter((b) => !b.pinned)
      .sort((a, z) => {
        const tightA =
          teacherDayCap[a.t] < minTeacherPerSession * 2 && unpinned3Need[a.t] >= numDays ? 1 : 0;
        const tightZ =
          teacherDayCap[z.t] < minTeacherPerSession * 2 && unpinned3Need[z.t] >= numDays ? 1 : 0;
        if (tightZ !== tightA) return tightZ - tightA;
        if (teacherHasPe[z.t] !== teacherHasPe[a.t]) {
          return teacherHasPe[z.t] - teacherHasPe[a.t];
        }
        const maA = teacherHasMusic[a.t] || teacherHasArt[a.t] ? 1 : 0;
        const maZ = teacherHasMusic[z.t] || teacherHasArt[z.t] ? 1 : 0;
        if (maZ !== maA) return maZ - maA;
        if (teacherHasMathLit[z.t] !== teacherHasMathLit[a.t]) {
          return teacherHasMathLit[z.t] - teacherHasMathLit[a.t];
        }
        if (fourPerTeacher[z.t] !== fourPerTeacher[a.t]) {
          return fourPerTeacher[z.t] - fourPerTeacher[a.t];
        }
        const freeA = sessions.filter((_, s) => teacherFreeInSess[a.t][s] >= a.size).length;
        const freeZ = sessions.filter((_, s) => teacherFreeInSess[z.t][s] >= z.size).length;
        return freeA - freeZ;
      });

    for (const b of unpinnedThree) {
      const isMlTeacher = teacherHasMathLit[b.t] === 1;
      const isPeTeacher = teacherHasPe[b.t] === 1;
      const isMaTeacher = teacherHasMusic[b.t] === 1 || teacherHasArt[b.t] === 1;
      const isTightFive = teacherDayCap[b.t] < minTeacherPerSession * 2;
      const adjConflictCount = (s: number): number => {
        if (!isMlTeacher) return 0;
        const h = sessionHalfIdx[s];
        let c = 0;
        for (let os = 0; os < S; os++) {
          if (teacherSessUsed[b.t][os] && Math.abs(sessionHalfIdx[os] - h) <= 1) c++;
        }
        return c;
      };
      const cands = Array.from({ length: S }, (_, s) => s)
        .filter(
          (s) =>
            !teacherSessUsed[b.t][s] &&
            teacherHasActiveClassInSess[b.t][s] &&
            teacherFreeInSess[b.t][s] >= b.size &&
            teacherDayLoad[b.t][sessions[s].day] + b.size <= teacherDayCap[b.t] &&
            sessTargetLoad[s] - sessTotalLoad[s] >= b.size
        )
        .sort((a, z) => {
          if (isMaTeacher) {
            const maDiff =
              musicArtSessOverlapPenalty(b.t, a) - musicArtSessOverlapPenalty(b.t, z);
            if (maDiff !== 0) return maDiff;
          }
          if (isPeTeacher) {
            const peDiff = peDayPenalty(b.t, a) - peDayPenalty(b.t, z);
            if (peDiff !== 0) return peDiff;
          }
          if (isMlTeacher && !isTightFive) {
            const adjDiff = adjConflictCount(a) - adjConflictCount(z);
            if (adjDiff !== 0) return adjDiff;
          }
          // Balance remaining session capacity FIRST (prevents starving Fri AM/PM);
          // under dayCap<=5, strongly pair 3-bundles onto heavy days where teacher already has a 2-bundle (3+2=5)!
          const scoreSess = (s: number): number => {
            const d = sessions[s].day;
            const dLoad = teacherDayLoad[b.t][d];
            let sc = sessTargetLoad[s] - sessTotalLoad[s];
            if (isTightFive && dLoad === twoSize && dayTargetLoad[d] > dayBaseThreeCap[d]) {
              sc += 28;
            } else if (penalizeSixPeriodDay) {
              if (dLoad + b.size >= 8) sc -= 28;
              else if (dLoad + b.size === 7) sc -= 14;
            }
            if (teacherBothMorningAndAfternoon) {
              let hasAm = false;
              let hasPm = false;
              for (let os = 0; os < S; os++) {
                if (!teacherSessUsed[b.t][os]) continue;
                if (sessions[os].isMorning) hasAm = true;
                else hasPm = true;
              }
              if ((hasAm && !hasPm && !sessions[s].isMorning) || (!hasAm && hasPm && sessions[s].isMorning)) {
                sc += isPeTeacher ? 42 : 14;
              }
            }
            return sc;
          };
          return scoreSess(z) - scoreSess(a);
        });
      if (cands.length > 0) {
        const chosen =
          restart > 0 &&
          cands.length > 1 &&
          !(isPeTeacher && peDayPenalty(b.t, cands[1]) > peDayPenalty(b.t, cands[0])) &&
          !(
            isMaTeacher &&
            musicArtSessOverlapPenalty(b.t, cands[1]) > musicArtSessOverlapPenalty(b.t, cands[0])
          ) &&
          Math.random() < 0.2
            ? cands[1]
            : cands[0];
        b.sess = chosen;
        teacherSessUsed[b.t][chosen] = 1;
        teacherDayLoad[b.t][sessions[chosen].day] += b.size;
        sessTotalLoad[chosen] += b.size;
      } else {
        // BFS augmenting-path relocation across already-placed unpinned 3-bundles to resolve greedy bottlenecks
        const placedThree = unpinnedThree.filter((tb) => tb.sess >= 0);
        const canAccept = (tb: DualBundle, sTo: number, ignoreFromSess = -1): boolean => {
          if (teacherSessUsed[tb.t][sTo] && sTo !== ignoreFromSess) return false;
          if (!teacherHasActiveClassInSess[tb.t][sTo] || teacherFreeInSess[tb.t][sTo] < tb.size) {
            return false;
          }
          const dTo = sessions[sTo].day;
          const dRem =
            ignoreFromSess >= 0 && sessions[ignoreFromSess].day === dTo ? tb.size : 0;
          return teacherDayLoad[tb.t][dTo] - dRem + tb.size <= teacherDayCap[tb.t];
        };

        const parentSess = new Int32Array(S).fill(-1);
        const viaBundle: (DualBundle | null)[] = Array(S).fill(null);
        const visitedSess = new Uint8Array(S);
        const queue: number[] = [];
        for (let s = 0; s < S; s++) {
          if (canAccept(b, s)) {
            visitedSess[s] = 1;
            queue.push(s);
          }
        }
        let targetOpen = -1;
        let qHead = 0;
        while (qHead < queue.length && targetOpen === -1) {
          const sCur = queue[qHead++];
          if (sessTargetLoad[sCur] - sessTotalLoad[sCur] >= b.size) {
            targetOpen = sCur;
            break;
          }
          for (const tb of placedThree) {
            if (tb.sess !== sCur) continue;
            for (let sNext = 0; sNext < S; sNext++) {
              if (visitedSess[sNext]) continue;
              if (!canAccept(tb, sNext, sCur)) continue;
              visitedSess[sNext] = 1;
              parentSess[sNext] = sCur;
              viaBundle[sNext] = tb;
              queue.push(sNext);
              if (sessTargetLoad[sNext] - sessTotalLoad[sNext] >= tb.size) {
                targetOpen = sNext;
                break;
              }
            }
            if (targetOpen !== -1) break;
          }
        }
        if (targetOpen === -1) {
          setupValid = false;
          break;
        }
        const chain: { tb: DualBundle; sFrom: number; sTo: number }[] = [];
        let cur = targetOpen;
        while (viaBundle[cur] !== null) {
          const prev = parentSess[cur];
          chain.push({ tb: viaBundle[cur]!, sFrom: prev, sTo: cur });
          cur = prev;
        }
        for (const step of chain) {
          const { tb, sFrom, sTo } = step;
          teacherSessUsed[tb.t][sFrom] = 0;
          teacherSessUsed[tb.t][sTo] = 1;
          teacherDayLoad[tb.t][sessions[sFrom].day] -= tb.size;
          teacherDayLoad[tb.t][sessions[sTo].day] += tb.size;
          sessTotalLoad[sFrom] -= tb.size;
          sessTotalLoad[sTo] += tb.size;
          tb.sess = sTo;
        }
        b.sess = cur;
        teacherSessUsed[b.t][cur] = 1;
        teacherDayLoad[b.t][sessions[cur].day] += b.size;
        sessTotalLoad[cur] += b.size;
      }
    }
    if (!setupValid) continue;

    // Verify exact session load conservation
    if (sessions.some((_, s) => sessTotalLoad[s] !== sessTargetLoad[s])) continue;

    // Stage 1B: Dual Bundle SA (under-3 === 0 is an INVARIANT for all non-exempt teachers!)
    const classSess = Array.from({ length: numClasses }, () => new Int32Array(S));
    const asgnSess = Array.from({ length: assignments.length }, () => new Int32Array(S));
    const asgnDay = Array.from({ length: assignments.length }, () => new Int32Array(numDays));
    const teacherAmCount = new Int32Array(numTeachers);
    const teacherPmCount = new Int32Array(numTeachers);
    const sessMusicCount = new Int32Array(S);
    const sessArtCount = new Int32Array(S);

    for (const b of bundles) {
      const d = sessions[b.sess].day;
      if (sessions[b.sess].isMorning) teacherAmCount[b.t]++;
      else teacherPmCount[b.t]++;
      for (const u of b.units) {
        classSess[u.c][b.sess]++;
        asgnSess[u.asgnIdx][b.sess]++;
        asgnDay[u.asgnIdx][d]++;
        if (isMusicAsgn[u.asgnIdx]) sessMusicCount[b.sess]++;
        if (isArtAsgn[u.asgnIdx]) sessArtCount[b.sess]++;
      }
    }

    const musicArtHardPen = (s: number, hardW: number): number => {
      if (!noMusicArtOverlap) return 0;
      const m = sessMusicCount[s];
      const a = sessArtCount[s];
      if (m === 0 || a === 0) return 0;
      const cap = sessions[s].periods.length;
      if (m + a > cap) return (m + a - cap) * hardW * 2.2;
      return 0;
    };

    const musicArtSoftPen = (s: number): number => {
      if (!noMusicArtOverlap) return 0;
      const m = sessMusicCount[s];
      const a = sessArtCount[s];
      if (m === 0 || a === 0) return 0;
      return (290 + Math.min(m, a) * 40) * musicArtScale;
    };

    // Track teachers required to teach in BOTH Morning and Afternoon sessions
    const requiresBothHalf = new Uint8Array(numTeachers);
    if (teacherBothMorningAndAfternoon) {
      for (const t of activeTeachers) {
        if (teacherBundles[t].length < 2) continue;
        let minBSize = 99;
        let hasUnpinned = false;
        for (const b of teacherBundles[t]) {
          if (b.size < minBSize) minBSize = b.size;
          if (!b.pinned) hasUnpinned = true;
        }
        let hasEligAm = false;
        let hasEligPm = false;
        for (let s = 0; s < S; s++) {
          if (teacherHasActiveClassInSess[t][s] && teacherFreeInSess[t][s] >= minBSize) {
            if (sessions[s].isMorning) hasEligAm = true;
            else hasEligPm = true;
          }
        }
        if (hasEligAm && hasEligPm && (hasUnpinned || (teacherAmCount[t] > 0 && teacherPmCount[t] > 0))) {
          requiresBothHalf[t] = 1;
        }
      }
    }

    const teacherHalfPen = (t: number, hardW: number): number => {
      if (!requiresBothHalf[t]) return 0;
      if (teacherAmCount[t] !== 0 && teacherPmCount[t] !== 0) return 0;
      return (requireBothHalfStrict ? hardW * 2.4 : Math.max(hardW * 1.15, 65)) * bothHalfScale;
    };

    let imb = 0;
    for (let c = 0; c < numClasses; c++) {
      for (let s = 0; s < S; s++) {
        const diff = classSess[c][s] - sessions[s].classCap[c];
        imb += diff * diff;
      }
    }

    // Track 4-bundles per session for O(1) microsecond exact Hall matching check on mixed sessions
    const fourBundlesBySess: DualBundle[][] = Array.from({ length: S }, () => []);
    for (const b of fourBundles) {
      if (b.sess >= 0) fourBundlesBySess[b.sess].push(b);
    }
    const swapFourSessList = (b1: DualBundle, s1: number, b2: DualBundle, s2: number) => {
      if (b1.size < minTeacherPerSession + 1) return;
      const list1 = fourBundlesBySess[s1];
      const list2 = fourBundlesBySess[s2];
      const i1 = list1.indexOf(b1);
      const i2 = list2.indexOf(b2);
      if (i1 >= 0) list1[i1] = b2;
      if (i2 >= 0) list2[i2] = b1;
    };

    const hallMatchC = new Int32Array(numClasses);
    const hallVisC = new Uint8Array(numClasses);
    const sessionP4HallDeficit = (s: number): number => {
      const sess = sessions[s];
      if (!sess.isMixed) return 0;
      const fbs = fourBundlesBySess[s];
      const k = fbs.length;
      if (k === 0) return 0;
      hallMatchC.fill(-1);
      const cap4 = minTeacherPerSession + 1;
      const dfs = (bi: number): boolean => {
        const units = fbs[bi].units;
        for (let ui = 0; ui < units.length; ui++) {
          const ci = units[ui].c;
          if (sess.classCap[ci] !== cap4 || hallVisC[ci]) continue;
          hallVisC[ci] = 1;
          if (hallMatchC[ci] === -1 || dfs(hallMatchC[ci])) {
            hallMatchC[ci] = bi;
            return true;
          }
        }
        return false;
      };
      let matched = 0;
      for (let bi = 0; bi < k; bi++) {
        hallVisC.fill(0);
        if (dfs(bi)) matched++;
      }
      return k - matched;
    };

    const mixedHallPen = (b1: DualBundle, b2: DualBundle, hardW: number): number => {
      const s1 = b1.size >= minTeacherPerSession + 1 && sessions[b1.sess].isMixed ? b1.sess : -1;
      const s2 = b2.size >= minTeacherPerSession + 1 && sessions[b2.sess].isMixed ? b2.sess : -1;
      if (s1 < 0 && s2 < 0) return 0;
      let def = 0;
      if (s1 >= 0) def += sessionP4HallDeficit(s1);
      if (s2 >= 0 && s2 !== s1) def += sessionP4HallDeficit(s2);
      return def * hardW * 1.4;
    };

    const asgnHardPen = (ai: number, hardW: number): number => {
      const a = assignments[ai];
      let pen = 0;
      if (hdtnMaxOnePerDay && a.subject === 'HĐTN') {
        for (let d = 0; d < numDays; d++) {
          const dc = asgnDay[ai][d];
          if (dc > 1) pen += (dc - 1) * hardW;
        }
      }
      if (gdtcMaxOnePerDaySpaced && isPeAsgn[ai]) {
        for (let d = 0; d < numDays; d++) {
          const dc = asgnDay[ai][d];
          if (dc > 1) pen += (dc - 1) * hardW;
        }
      }
      if (gdtcRequireDoublePeriod && isPeAsgn[ai] && a.periodsPerWeek >= 2) {
        let oddSess = 0;
        let overTwo = 0;
        for (let s = 0; s < S; s++) {
          const sc = asgnSess[ai][s];
          if (sc === 1) oddSess++;
          else if (sc > 2) overTwo += sc - 2;
        }
        const allowedOdd = a.periodsPerWeek % 2;
        if (oddSess > allowedOdd) pen += (oddSess - allowedOdd) * hardW * 1.25;
        if (overTwo > 0) pen += overTwo * hardW * 1.25;
      }
      if (englishMaxOnePerSession && a.subject === 'Tiếng Anh') {
        for (let s = 0; s < S; s++) {
          const sc = asgnSess[ai][s];
          if (sc > 1) pen += (sc - 1) * hardW;
        }
      }
      if (mathLitMaxTwoAdjacentPerSession && isMathOrLitSubject(a.subject)) {
        for (let d = 0; d < numDays; d++) {
          const dc = asgnDay[ai][d];
          if (dc > 2) pen += (dc - 2) * hardW;
        }
        let prevHalf = -1;
        for (let ci = 0; ci < S; ci++) {
          const s = chronoSessOrder[ci];
          const sc = asgnSess[ai][s];
          if (sc > 2) pen += (sc - 2) * hardW;
          if (sc > 0) {
            const h = sessionHalfIdx[s];
            if (prevHalf >= 0) {
              const diff = h - prevHalf;
              if (diff < 2) pen += (2 - diff) * hardW;
              else if (diff > 4) pen += (diff - 4) * hardW;
            }
            prevHalf = h;
          }
        }
      }
      return pen;
    };

    const asgnSoftPen = (ai: number): number => {
      const a = assignments[ai];
      const ti = teacherIdxMap.get(a.teacherId)!;
      if (teacherClassSet[ti].size <= 1) return 0;
      const effAllowDouble =
        (a.allowDoublePeriod || (gdtcRequireDoublePeriod && isPeAsgn[ai])) &&
        !(gdtcMaxOnePerDaySpaced && isPeAsgn[ai]) &&
        !(hdtnMaxOnePerDay && a.subject === 'HĐTN');
      let pen = 0;
      let doubles = 0;
      for (let s = 0; s < S; s++) {
        const cnt = asgnSess[ai][s];
        if (cnt <= 1) continue;
        if (effAllowDouble) {
          if (cnt === 2) {
            doubles++;
            pen -= 22;
          } else {
            pen += (cnt - 2) * 40;
          }
        } else {
          pen += (cnt - 1) * 32;
        }
      }
      for (let d = 0; d < numDays; d++) {
        const dc = asgnDay[ai][d];
        if (effAllowDouble) {
          if (dc > 2) pen += (dc - 2) * 26;
        } else {
          if (dc > 1) pen += (dc - 1) * 22;
        }
      }
      if (effAllowDouble && a.periodsPerWeek >= 2 && doubles === 0) {
        pen += 16;
      }
      // Gentle soft preference for homeroom teachers to also teach their own homeroom class on Monday morning
      if (
        homeroomTeachMondayMorning &&
        monAmSessIdx >= 0 &&
        teachers[ti].homeroomClassId &&
        a.classId === teachers[ti].homeroomClassId &&
        asgnSess[ai][monAmSessIdx] >= 1
      ) {
        pen -= 18;
      }
      return pen;
    };

    const countHardViolations = (): {
      hdtnViol: number;
      gdtcViol: number;
      englishViol: number;
      mathLitViol: number;
      p4Viol: number;
      bothHalfViol: number;
      musicArtCapViol: number;
    } => {
      let hdtnViol = 0;
      if (hdtnMaxOnePerDay) {
        for (let ai = 0; ai < assignments.length; ai++) {
          if (assignments[ai].subject !== 'HĐTN') continue;
          for (let d = 0; d < numDays; d++) {
            if (asgnDay[ai][d] > 1) hdtnViol += asgnDay[ai][d] - 1;
          }
        }
      }
      let gdtcViol = 0;
      if (gdtcMaxOnePerDaySpaced) {
        for (let ai = 0; ai < assignments.length; ai++) {
          if (!isPeAsgn[ai]) continue;
          for (let d = 0; d < numDays; d++) {
            if (asgnDay[ai][d] > 1) gdtcViol += asgnDay[ai][d] - 1;
          }
        }
      }
      if (gdtcRequireDoublePeriod) {
        for (let ai = 0; ai < assignments.length; ai++) {
          if (!isPeAsgn[ai] || assignments[ai].periodsPerWeek < 2) continue;
          let oddSess = 0;
          let overTwo = 0;
          for (let s = 0; s < S; s++) {
            const sc = asgnSess[ai][s];
            if (sc === 1) oddSess++;
            else if (sc > 2) overTwo += sc - 2;
          }
          const allowedOdd = assignments[ai].periodsPerWeek % 2;
          if (oddSess > allowedOdd) gdtcViol += oddSess - allowedOdd;
          gdtcViol += overTwo;
        }
      }
      let englishViol = 0;
      if (englishMaxOnePerSession) {
        for (let ai = 0; ai < assignments.length; ai++) {
          if (assignments[ai].subject !== 'Tiếng Anh') continue;
          for (let s = 0; s < S; s++) {
            if (asgnSess[ai][s] > 1) englishViol += asgnSess[ai][s] - 1;
          }
        }
      }
      let mathLitViol = 0;
      if (mathLitMaxTwoAdjacentPerSession) {
        for (let ai = 0; ai < assignments.length; ai++) {
          if (!isMathOrLitSubject(assignments[ai].subject)) continue;
          for (let d = 0; d < numDays; d++) {
            if (asgnDay[ai][d] > 2) mathLitViol += asgnDay[ai][d] - 2;
          }
          let prevHalf = -1;
          for (let ci = 0; ci < S; ci++) {
            const s = chronoSessOrder[ci];
            const sc = asgnSess[ai][s];
            if (sc > 2) mathLitViol += sc - 2;
            if (sc > 0) {
              const h = sessionHalfIdx[s];
              if (prevHalf >= 0) {
                const diff = h - prevHalf;
                if (diff < 2 || diff > 4) mathLitViol++;
              }
              prevHalf = h;
            }
          }
        }
      }
      let p4Viol = 0;
      for (const s of fourSessions) {
        if (sessions[s].isMixed) {
          p4Viol += sessionP4HallDeficit(s);
        }
      }
      let bothHalfViol = 0;
      if (teacherBothMorningAndAfternoon) {
        for (let t = 0; t < numTeachers; t++) {
          if (requiresBothHalf[t] && (teacherAmCount[t] === 0 || teacherPmCount[t] === 0)) {
            bothHalfViol++;
          }
        }
      }
      let musicArtCapViol = 0;
      if (noMusicArtOverlap) {
        for (let s = 0; s < S; s++) {
          if (sessMusicCount[s] > 0 && sessArtCount[s] > 0) {
            const cap = sessions[s].periods.length;
            if (sessMusicCount[s] + sessArtCount[s] > cap) {
              musicArtCapViol += sessMusicCount[s] + sessArtCount[s] - cap;
            }
          }
        }
      }
      return { hdtnViol, gdtcViol, englishViol, mathLitViol, p4Viol, bothHalfViol, musicArtCapViol };
    };

    const multiBundleTeachers = activeTeachers.filter(
      (t) => !isSingleHdtnExempt[t] && teacherBundles[t].length >= 2
    );
    const unpinnedThreeArr = threeBundles.filter((b) => !b.pinned);
    const unpinnedFourArr = fourBundles.filter((b) => !b.pinned);
    const unpinnedTwoArr = twoBundles.filter((b) => !b.pinned);
    const unpinnedMaBundles = noMusicArtOverlap
      ? bundles.filter((b) => !b.pinned && (teacherHasMusic[b.t] || teacherHasArt[b.t]))
      : [];
    // Pigeonhole lower bound on shared Music/Art sessions (e.g., 5 + 5 bundles across 9 sessions => min 1 shared)
    let maxMusicTeacherBundles = 0;
    let maxArtTeacherBundles = 0;
    if (noMusicArtOverlap) {
      for (let ti = 0; ti < numTeachers; ti++) {
        if (teacherHasMusic[ti] && teacherBundles[ti].length > maxMusicTeacherBundles) {
          maxMusicTeacherBundles = teacherBundles[ti].length;
        }
        if (teacherHasArt[ti] && teacherBundles[ti].length > maxArtTeacherBundles) {
          maxArtTeacherBundles = teacherBundles[ti].length;
        }
      }
    }
    const minPossibleSharedMa =
      maxMusicTeacherBundles > 0 && maxArtTeacherBundles > 0
        ? Math.max(0, maxMusicTeacherBundles + maxArtTeacherBundles - S)
        : 0;
    const countSharedMusicArtSessions = (): number => {
      if (!noMusicArtOverlap) return 0;
      let shared = 0;
      for (let s = 0; s < S; s++) {
        if (sessMusicCount[s] > 0 && sessArtCount[s] > 0) shared++;
      }
      return shared;
    };
    const countUnpinnedSharedMusicArtSessions = (): number => {
      if (!noMusicArtOverlap) return 0;
      let shared = 0;
      for (let s = 0; s < S; s++) {
        if (sessMusicCount[s] > 0 && sessArtCount[s] > 0) {
          for (const b of unpinnedMaBundles) {
            if (b.sess === s) {
              shared++;
              break;
            }
          }
        }
      }
      return shared;
    };
    void singleBundles;

    const runDualSA = (
      iters: number,
      tStart: number,
      tEnd: number,
      imbWeight: number,
      hardW: number,
      softW: number,
      focusMusicArt = false
    ) => {
      const ratio = Math.pow(tEnd / tStart, 1 / iters);
      // Keep gentle Music/Art session-separation pressure even during Phase 1 (capped below 2 * imbWeight so imb=0 always wins)
      const maShareW =
        softW > 0
          ? softW
          : noMusicArtOverlap
            ? Math.min(0.15, (imbWeight * 1.45) / Math.max(1, 330 * musicArtScale))
            : 0;
      let temp = tStart;
      for (let iter = 0; iter < iters; iter++) {
        totalIters++;
        const r = Math.random();
        if (r < 0.5 && multiBundleTeachers.length > 0) {
          // Move 1: Swap two unlocked units between two bundles of the SAME teacher
          const t = multiBundleTeachers[Math.floor(Math.random() * multiBundleTeachers.length)];
          const tbs = teacherBundles[t];
          const bi1 = Math.floor(Math.random() * tbs.length);
          const bi2 = Math.floor(Math.random() * tbs.length);
          if (bi1 === bi2) {
            temp *= ratio;
            continue;
          }
          const b1 = tbs[bi1];
          const b2 = tbs[bi2];
          const ui1 = Math.floor(Math.random() * b1.units.length);
          const ui2 = Math.floor(Math.random() * b2.units.length);
          const u1 = b1.units[ui1];
          const u2 = b2.units[ui2];
          if (u1.locked || u2.locked || u1.asgnIdx === u2.asgnIdx) {
            temp *= ratio;
            continue;
          }

          // When gdtcRequireDoublePeriod is enabled and both picked units have unlocked GDTC twins
          // in their respective bundles, swap the full 2-period GDTC blocks atomically (zero pair-break barrier).
          let ui1b = -1;
          let ui2b = -1;
          if (gdtcRequireDoublePeriod && isPeAsgn[u1.asgnIdx] && isPeAsgn[u2.asgnIdx]) {
            for (let k = 0; k < b1.units.length; k++) {
              if (k !== ui1 && !b1.units[k].locked && b1.units[k].asgnIdx === u1.asgnIdx) {
                ui1b = k;
                break;
              }
            }
            if (ui1b >= 0) {
              for (let k = 0; k < b2.units.length; k++) {
                if (k !== ui2 && !b2.units[k].locked && b2.units[k].asgnIdx === u2.asgnIdx) {
                  ui2b = k;
                  break;
                }
              }
            }
          }
          const isPairSwap = ui1b >= 0 && ui2b >= 0;
          const moveCount = isPairSwap ? 2 : 1;
          const u1b = isPairSwap ? b1.units[ui1b] : null;
          const u2b = isPairSwap ? b2.units[ui2b] : null;

          const s1 = b1.sess;
          const s2 = b2.sess;
          const c1 = u1.c;
          const c2 = u2.c;
          const d1 = sessions[s1].day;
          const d2 = sessions[s2].day;

          let dImb = 0;
          if (c1 !== c2) {
            const o11 = classSess[c1][s1] - sessions[s1].classCap[c1];
            const o12 = classSess[c1][s2] - sessions[s2].classCap[c1];
            const o21 = classSess[c2][s1] - sessions[s1].classCap[c2];
            const o22 = classSess[c2][s2] - sessions[s2].classCap[c2];
            dImb =
              (o11 - moveCount) * (o11 - moveCount) -
              o11 * o11 +
              ((o12 + moveCount) * (o12 + moveCount) - o12 * o12) +
              ((o21 + moveCount) * (o21 + moveCount) - o21 * o21) +
              ((o22 - moveCount) * (o22 - moveCount) - o22 * o22);
          }

          const beforeHard =
            asgnHardPen(u1.asgnIdx, hardW) +
            asgnHardPen(u2.asgnIdx, hardW) +
            mixedHallPen(b1, b2, hardW) +
            musicArtHardPen(s1, hardW) +
            musicArtHardPen(s2, hardW);
          const beforeSoft =
            (softW > 0 ? (asgnSoftPen(u1.asgnIdx) + asgnSoftPen(u2.asgnIdx)) * softW : 0) +
            (maShareW > 0 ? (musicArtSoftPen(s1) + musicArtSoftPen(s2)) * maShareW : 0);

          const dmMusic =
            ((isMusicAsgn[u2.asgnIdx] ? 1 : 0) - (isMusicAsgn[u1.asgnIdx] ? 1 : 0)) * moveCount;
          const dmArt =
            ((isArtAsgn[u2.asgnIdx] ? 1 : 0) - (isArtAsgn[u1.asgnIdx] ? 1 : 0)) * moveCount;

          b1.units[ui1] = u2;
          b2.units[ui2] = u1;
          if (isPairSwap && u1b && u2b) {
            b1.units[ui1b] = u2b;
            b2.units[ui2b] = u1b;
          }
          asgnSess[u1.asgnIdx][s1] -= moveCount;
          asgnSess[u1.asgnIdx][s2] += moveCount;
          asgnSess[u2.asgnIdx][s2] -= moveCount;
          asgnSess[u2.asgnIdx][s1] += moveCount;
          asgnDay[u1.asgnIdx][d1] -= moveCount;
          asgnDay[u1.asgnIdx][d2] += moveCount;
          asgnDay[u2.asgnIdx][d2] -= moveCount;
          asgnDay[u2.asgnIdx][d1] += moveCount;
          if (dmMusic !== 0) {
            sessMusicCount[s1] += dmMusic;
            sessMusicCount[s2] -= dmMusic;
          }
          if (dmArt !== 0) {
            sessArtCount[s1] += dmArt;
            sessArtCount[s2] -= dmArt;
          }

          const afterHard =
            asgnHardPen(u1.asgnIdx, hardW) +
            asgnHardPen(u2.asgnIdx, hardW) +
            mixedHallPen(b1, b2, hardW) +
            musicArtHardPen(s1, hardW) +
            musicArtHardPen(s2, hardW);
          const afterSoft =
            (softW > 0 ? (asgnSoftPen(u1.asgnIdx) + asgnSoftPen(u2.asgnIdx)) * softW : 0) +
            (maShareW > 0 ? (musicArtSoftPen(s1) + musicArtSoftPen(s2)) * maShareW : 0);

          const delta = dImb * imbWeight + (afterHard - beforeHard) + (afterSoft - beforeSoft);
          if (delta <= 0 || Math.random() < Math.exp(-delta / Math.max(0.05, temp))) {
            if (c1 !== c2) {
              classSess[c1][s1] -= moveCount;
              classSess[c1][s2] += moveCount;
              classSess[c2][s1] += moveCount;
              classSess[c2][s2] -= moveCount;
              imb += dImb;
            }
          } else {
            b1.units[ui1] = u1;
            b2.units[ui2] = u2;
            if (isPairSwap && u1b && u2b) {
              b1.units[ui1b] = u1b;
              b2.units[ui2b] = u2b;
            }
            asgnSess[u1.asgnIdx][s1] += moveCount;
            asgnSess[u1.asgnIdx][s2] -= moveCount;
            asgnSess[u2.asgnIdx][s2] += moveCount;
            asgnSess[u2.asgnIdx][s1] -= moveCount;
            asgnDay[u1.asgnIdx][d1] += moveCount;
            asgnDay[u1.asgnIdx][d2] -= moveCount;
            asgnDay[u2.asgnIdx][d2] += moveCount;
            asgnDay[u2.asgnIdx][d1] -= moveCount;
            if (dmMusic !== 0) {
              sessMusicCount[s1] -= dmMusic;
              sessMusicCount[s2] += dmMusic;
            }
            if (dmArt !== 0) {
              sessArtCount[s1] -= dmArt;
              sessArtCount[s2] += dmArt;
            }
          }
        } else if (r < 0.85) {
          // Move 2: Swap sessions of two unpinned same-sized bundles of two DIFFERENT teachers
          let isFourSwap = false;
          let b1: DualBundle | null = null;
          let b2: DualBundle | null = null;
          let targetedSharedMa = false;
          if (focusMusicArt && unpinnedMaBundles.length > 0 && Math.random() < 0.35) {
            const sharedMa = unpinnedMaBundles.filter(
              (b) => sessMusicCount[b.sess] > 0 && sessArtCount[b.sess] > 0
            );
            if (sharedMa.length > 0) {
              const candB1 = sharedMa[Math.floor(Math.random() * sharedMa.length)];
              const samePool =
                candB1.size >= minTeacherPerSession + 1
                  ? unpinnedFourArr
                  : candB1.size < minTeacherPerSession
                    ? unpinnedTwoArr
                    : unpinnedThreeArr;
              if (samePool.length >= 2) {
                isFourSwap = candB1.size >= minTeacherPerSession + 1;
                b1 = candB1;
                b2 = samePool[Math.floor(Math.random() * samePool.length)];
                targetedSharedMa = true;
              }
            }
          }
          if (!targetedSharedMa) {
            const totalPool =
              unpinnedFourArr.length + unpinnedTwoArr.length + unpinnedThreeArr.length;
            const fourProb =
              unpinnedFourArr.length >= 2
                ? Math.max(0.14, Math.min(0.45, unpinnedFourArr.length / Math.max(1, totalPool)))
                : 0;
            const twoProb =
              unpinnedTwoArr.length >= 2
                ? Math.max(0.14, Math.min(0.35, unpinnedTwoArr.length / Math.max(1, totalPool)))
                : 0;
            const rollPool = Math.random();
            isFourSwap = rollPool < fourProb;
            const isTwoSwap = !isFourSwap && rollPool < fourProb + twoProb;
            const pool = isFourSwap
              ? unpinnedFourArr
              : isTwoSwap
                ? unpinnedTwoArr
                : unpinnedThreeArr;
            if (pool.length < 2) {
              temp *= ratio;
              continue;
            }
            b1 = pool[Math.floor(Math.random() * pool.length)];
            b2 = pool[Math.floor(Math.random() * pool.length)];
          }
          if (!b1 || !b2 || b1.t === b2.t || b1.sess === b2.sess) {
            temp *= ratio;
            continue;
          }
          const s1 = b1.sess;
          const s2 = b2.sess;
          const d1 = sessions[s1].day;
          const d2 = sessions[s2].day;

          if (
            teacherSessUsed[b1.t][s2] ||
            teacherSessUsed[b2.t][s1] ||
            !teacherHasActiveClassInSess[b1.t][s2] ||
            !teacherHasActiveClassInSess[b2.t][s1] ||
            teacherFreeInSess[b1.t][s2] < b1.size ||
            teacherFreeInSess[b2.t][s1] < b2.size
          ) {
            temp *= ratio;
            continue;
          }
          if (
            isFourSwap &&
            (!teacherHasCap4InSess[b1.t][s2] || !teacherHasCap4InSess[b2.t][s1])
          ) {
            temp *= ratio;
            continue;
          }
          if (
            d1 !== d2 &&
            (teacherDayLoad[b1.t][d2] + b1.size > teacherDayCap[b1.t] ||
              teacherDayLoad[b2.t][d1] + b2.size > teacherDayCap[b2.t])
          ) {
            temp *= ratio;
            continue;
          }

          const affectedC = new Set<number>();
          const affectedA = new Set<number>();
          for (const u of b1.units) {
            affectedC.add(u.c);
            affectedA.add(u.asgnIdx);
          }
          for (const u of b2.units) {
            affectedC.add(u.c);
            affectedA.add(u.asgnIdx);
          }

          const pePigeonholePen = (
            t: number,
            decDay: number,
            incDay: number,
            sz: number
          ): number => {
            if (!teacherPeOnly[t]) return 0;
            const kClasses = teacherClassSet[t].size;
            if (kClasses <= 0) return 0;
            let excess = 0;
            for (let d = 0; d < numDays; d++) {
              const ld =
                teacherDayLoad[t][d] - (d === decDay ? sz : 0) + (d === incDay ? sz : 0);
              if (ld > kClasses) excess += ld - kClasses;
            }
            return excess * hardW * 1.6;
          };

          const m1 = sessions[s1].isMorning;
          const m2 = sessions[s2].isMorning;
          let beforeImb = 0;
          let beforeHard =
            mixedHallPen(b1, b2, hardW) +
            musicArtHardPen(s1, hardW) +
            musicArtHardPen(s2, hardW) +
            (m1 !== m2 ? teacherHalfPen(b1.t, hardW) + teacherHalfPen(b2.t, hardW) : 0) +
            (d1 !== d2
              ? pePigeonholePen(b1.t, -1, -1, 0) + pePigeonholePen(b2.t, -1, -1, 0)
              : 0);
          let beforeSoft =
            maShareW > 0 ? (musicArtSoftPen(s1) + musicArtSoftPen(s2)) * maShareW : 0;
          const dayHeavyPen = (load: number): number => {
            if (!penalizeSixPeriodDay) return 0;
            if (load >= 8) return 220 * (load - 6) * heavyDayScale;
            if (load === 7) return 45 * heavyDayScale;
            return 0;
          };
          if (penalizeSixPeriodDay && softW > 0 && d1 !== d2) {
            beforeSoft +=
              (dayHeavyPen(teacherDayLoad[b1.t][d1]) +
                dayHeavyPen(teacherDayLoad[b1.t][d2]) +
                dayHeavyPen(teacherDayLoad[b2.t][d1]) +
                dayHeavyPen(teacherDayLoad[b2.t][d2])) *
              softW;
          }
          for (const c of affectedC) {
            const x1 = classSess[c][s1] - sessions[s1].classCap[c];
            const x2 = classSess[c][s2] - sessions[s2].classCap[c];
            beforeImb += x1 * x1 + x2 * x2;
          }
          for (const a of affectedA) {
            beforeHard += asgnHardPen(a, hardW);
            if (softW > 0) beforeSoft += asgnSoftPen(a) * softW;
          }

          b1.sess = s2;
          b2.sess = s1;
          if (m1 !== m2) {
            if (m1) {
              teacherAmCount[b1.t]--;
              teacherPmCount[b1.t]++;
              teacherPmCount[b2.t]--;
              teacherAmCount[b2.t]++;
            } else {
              teacherPmCount[b1.t]--;
              teacherAmCount[b1.t]++;
              teacherAmCount[b2.t]--;
              teacherPmCount[b2.t]++;
            }
          }
          if (isFourSwap) swapFourSessList(b1, s1, b2, s2);
          for (const u of b1.units) {
            classSess[u.c][s1]--;
            classSess[u.c][s2]++;
            asgnSess[u.asgnIdx][s1]--;
            asgnSess[u.asgnIdx][s2]++;
            asgnDay[u.asgnIdx][d1]--;
            asgnDay[u.asgnIdx][d2]++;
            if (isMusicAsgn[u.asgnIdx]) {
              sessMusicCount[s1]--;
              sessMusicCount[s2]++;
            }
            if (isArtAsgn[u.asgnIdx]) {
              sessArtCount[s1]--;
              sessArtCount[s2]++;
            }
          }
          for (const u of b2.units) {
            classSess[u.c][s2]--;
            classSess[u.c][s1]++;
            asgnSess[u.asgnIdx][s2]--;
            asgnSess[u.asgnIdx][s1]++;
            asgnDay[u.asgnIdx][d2]--;
            asgnDay[u.asgnIdx][d1]++;
            if (isMusicAsgn[u.asgnIdx]) {
              sessMusicCount[s2]--;
              sessMusicCount[s1]++;
            }
            if (isArtAsgn[u.asgnIdx]) {
              sessArtCount[s2]--;
              sessArtCount[s1]++;
            }
          }

          let afterImb = 0;
          let afterHard =
            mixedHallPen(b1, b2, hardW) +
            musicArtHardPen(s1, hardW) +
            musicArtHardPen(s2, hardW) +
            (m1 !== m2 ? teacherHalfPen(b1.t, hardW) + teacherHalfPen(b2.t, hardW) : 0) +
            (d1 !== d2
              ? pePigeonholePen(b1.t, d1, d2, b1.size) + pePigeonholePen(b2.t, d2, d1, b2.size)
              : 0);
          let afterSoft =
            maShareW > 0 ? (musicArtSoftPen(s1) + musicArtSoftPen(s2)) * maShareW : 0;
          if (penalizeSixPeriodDay && softW > 0 && d1 !== d2) {
            afterSoft +=
              (dayHeavyPen(teacherDayLoad[b1.t][d1] - b1.size) +
                dayHeavyPen(teacherDayLoad[b1.t][d2] + b1.size) +
                dayHeavyPen(teacherDayLoad[b2.t][d2] - b2.size) +
                dayHeavyPen(teacherDayLoad[b2.t][d1] + b2.size)) *
              softW;
          }
          for (const c of affectedC) {
            const x1 = classSess[c][s1] - sessions[s1].classCap[c];
            const x2 = classSess[c][s2] - sessions[s2].classCap[c];
            afterImb += x1 * x1 + x2 * x2;
          }
          for (const a of affectedA) {
            afterHard += asgnHardPen(a, hardW);
            if (softW > 0) afterSoft += asgnSoftPen(a) * softW;
          }

          const dImb = afterImb - beforeImb;
          const delta = dImb * imbWeight + (afterHard - beforeHard) + (afterSoft - beforeSoft);
          if (delta <= 0 || Math.random() < Math.exp(-delta / Math.max(0.05, temp))) {
            teacherSessUsed[b1.t][s1] = 0;
            teacherSessUsed[b1.t][s2] = 1;
            teacherSessUsed[b2.t][s2] = 0;
            teacherSessUsed[b2.t][s1] = 1;
            teacherDayLoad[b1.t][d1] -= b1.size;
            teacherDayLoad[b1.t][d2] += b1.size;
            teacherDayLoad[b2.t][d2] -= b2.size;
            teacherDayLoad[b2.t][d1] += b2.size;
            imb += dImb;
          } else {
            b1.sess = s1;
            b2.sess = s2;
            if (m1 !== m2) {
              if (m1) {
                teacherAmCount[b1.t]++;
                teacherPmCount[b1.t]--;
                teacherPmCount[b2.t]++;
                teacherAmCount[b2.t]--;
              } else {
                teacherPmCount[b1.t]++;
                teacherAmCount[b1.t]--;
                teacherAmCount[b2.t]++;
                teacherPmCount[b2.t]--;
              }
            }
            if (isFourSwap) swapFourSessList(b2, s1, b1, s2);
            for (const u of b1.units) {
              classSess[u.c][s1]++;
              classSess[u.c][s2]--;
              asgnSess[u.asgnIdx][s1]++;
              asgnSess[u.asgnIdx][s2]--;
              asgnDay[u.asgnIdx][d1]++;
              asgnDay[u.asgnIdx][d2]--;
              if (isMusicAsgn[u.asgnIdx]) {
                sessMusicCount[s1]++;
                sessMusicCount[s2]--;
              }
              if (isArtAsgn[u.asgnIdx]) {
                sessArtCount[s1]++;
                sessArtCount[s2]--;
              }
            }
            for (const u of b2.units) {
              classSess[u.c][s2]++;
              classSess[u.c][s1]--;
              asgnSess[u.asgnIdx][s2]++;
              asgnSess[u.asgnIdx][s1]--;
              asgnDay[u.asgnIdx][d2]++;
              asgnDay[u.asgnIdx][d1]--;
              if (isMusicAsgn[u.asgnIdx]) {
                sessMusicCount[s2]++;
                sessMusicCount[s1]--;
              }
              if (isArtAsgn[u.asgnIdx]) {
                sessArtCount[s2]++;
                sessArtCount[s1]--;
              }
            }
          }
        } else if (multiBundleTeachers.length > 0) {
          // Move 3: Swap sessions of two unpinned same-sized bundles of the SAME teacher
          const t = multiBundleTeachers[Math.floor(Math.random() * multiBundleTeachers.length)];
          const tbs = teacherBundles[t];
          const b1 = tbs[Math.floor(Math.random() * tbs.length)];
          const b2 = tbs[Math.floor(Math.random() * tbs.length)];
          if (b1 === b2 || b1.pinned || b2.pinned || b1.size !== b2.size) {
            temp *= ratio;
            continue;
          }
          const s1 = b1.sess;
          const s2 = b2.sess;
          const d1 = sessions[s1].day;
          const d2 = sessions[s2].day;

          const affectedC = new Set<number>();
          const affectedA = new Set<number>();
          for (const u of b1.units) {
            affectedC.add(u.c);
            affectedA.add(u.asgnIdx);
          }
          for (const u of b2.units) {
            affectedC.add(u.c);
            affectedA.add(u.asgnIdx);
          }

          let beforeImb = 0;
          let beforeHard =
            mixedHallPen(b1, b2, hardW) +
            musicArtHardPen(s1, hardW) +
            musicArtHardPen(s2, hardW);
          let beforeSoft =
            maShareW > 0 ? (musicArtSoftPen(s1) + musicArtSoftPen(s2)) * maShareW : 0;
          for (const c of affectedC) {
            const x1 = classSess[c][s1] - sessions[s1].classCap[c];
            const x2 = classSess[c][s2] - sessions[s2].classCap[c];
            beforeImb += x1 * x1 + x2 * x2;
          }
          for (const a of affectedA) {
            beforeHard += asgnHardPen(a, hardW);
            if (softW > 0) beforeSoft += asgnSoftPen(a) * softW;
          }

          b1.sess = s2;
          b2.sess = s1;
          swapFourSessList(b1, s1, b2, s2);
          for (const u of b1.units) {
            classSess[u.c][s1]--;
            classSess[u.c][s2]++;
            asgnSess[u.asgnIdx][s1]--;
            asgnSess[u.asgnIdx][s2]++;
            asgnDay[u.asgnIdx][d1]--;
            asgnDay[u.asgnIdx][d2]++;
            if (isMusicAsgn[u.asgnIdx]) {
              sessMusicCount[s1]--;
              sessMusicCount[s2]++;
            }
            if (isArtAsgn[u.asgnIdx]) {
              sessArtCount[s1]--;
              sessArtCount[s2]++;
            }
          }
          for (const u of b2.units) {
            classSess[u.c][s2]--;
            classSess[u.c][s1]++;
            asgnSess[u.asgnIdx][s2]--;
            asgnSess[u.asgnIdx][s1]++;
            asgnDay[u.asgnIdx][d2]--;
            asgnDay[u.asgnIdx][d1]++;
            if (isMusicAsgn[u.asgnIdx]) {
              sessMusicCount[s2]--;
              sessMusicCount[s1]++;
            }
            if (isArtAsgn[u.asgnIdx]) {
              sessArtCount[s2]--;
              sessArtCount[s1]++;
            }
          }

          let afterImb = 0;
          let afterHard =
            mixedHallPen(b1, b2, hardW) +
            musicArtHardPen(s1, hardW) +
            musicArtHardPen(s2, hardW);
          let afterSoft =
            maShareW > 0 ? (musicArtSoftPen(s1) + musicArtSoftPen(s2)) * maShareW : 0;
          for (const c of affectedC) {
            const x1 = classSess[c][s1] - sessions[s1].classCap[c];
            const x2 = classSess[c][s2] - sessions[s2].classCap[c];
            afterImb += x1 * x1 + x2 * x2;
          }
          for (const a of affectedA) {
            afterHard += asgnHardPen(a, hardW);
            if (softW > 0) afterSoft += asgnSoftPen(a) * softW;
          }

          const dImb = afterImb - beforeImb;
          const delta = dImb * imbWeight + (afterHard - beforeHard) + (afterSoft - beforeSoft);
          if (delta <= 0 || Math.random() < Math.exp(-delta / Math.max(0.05, temp))) {
            imb += dImb;
          } else {
            b1.sess = s1;
            b2.sess = s2;
            swapFourSessList(b2, s1, b1, s2);
            for (const u of b1.units) {
              classSess[u.c][s1]++;
              classSess[u.c][s2]--;
              asgnSess[u.asgnIdx][s1]++;
              asgnSess[u.asgnIdx][s2]--;
              asgnDay[u.asgnIdx][d1]++;
              asgnDay[u.asgnIdx][d2]--;
              if (isMusicAsgn[u.asgnIdx]) {
                sessMusicCount[s1]++;
                sessMusicCount[s2]--;
              }
              if (isArtAsgn[u.asgnIdx]) {
                sessArtCount[s1]++;
                sessArtCount[s2]--;
              }
            }
            for (const u of b2.units) {
              classSess[u.c][s2]++;
              classSess[u.c][s1]--;
              asgnSess[u.asgnIdx][s2]++;
              asgnSess[u.asgnIdx][s1]--;
              asgnDay[u.asgnIdx][d2]++;
              asgnDay[u.asgnIdx][d1]--;
              if (isMusicAsgn[u.asgnIdx]) {
                sessMusicCount[s2]++;
                sessMusicCount[s1]--;
              }
              if (isArtAsgn[u.asgnIdx]) {
                sessArtCount[s2]++;
                sessArtCount[s1]--;
              }
            }
          }
        }
        temp *= ratio;
        if (softW === 0 && imb === 0 && iter % 128 === 0) {
          const hv = countHardViolations();
          if (
            hv.hdtnViol === 0 &&
            hv.gdtcViol === 0 &&
            hv.englishViol === 0 &&
            hv.mathLitViol === 0 &&
            hv.p4Viol === 0 &&
            hv.bothHalfViol === 0 &&
            hv.musicArtCapViol === 0
          ) {
            break;
          }
        }
      }
    };

    // Phase 1: Pure feasibility (drive imb -> 0, hdtnViol -> 0, gdtcViol -> 0, englishViol -> 0, mathLitViol -> 0, p4Viol -> 0, bothHalfViol -> 0, musicArtCapViol -> 0)
    runDualSA(48000, 75, 0.7, 32, 130, 0);
    let hv = countHardViolations();
    if (
      imb !== 0 ||
      hv.hdtnViol !== 0 ||
      hv.gdtcViol !== 0 ||
      hv.englishViol !== 0 ||
      hv.mathLitViol !== 0 ||
      hv.p4Viol !== 0 ||
      hv.musicArtCapViol !== 0 ||
      (requireBothHalfStrict && hv.bothHalfViol !== 0)
    ) {
      // Quick reheat pass to tunnel out of imb=4..12 or spacing local minima
      runDualSA(32000, 58, 0.35, 38, 165, 0);
      hv = countHardViolations();
    }
    if (
      imb !== 0 ||
      hv.hdtnViol !== 0 ||
      hv.gdtcViol !== 0 ||
      hv.englishViol !== 0 ||
      hv.mathLitViol !== 0 ||
      hv.p4Viol !== 0 ||
      hv.musicArtCapViol !== 0 ||
      (requireBothHalfStrict && hv.bothHalfViol !== 0)
    ) {
      continue;
    }

    // Targeted Music/Art session-separation pass ONLY when avoidable shared sessions exceed the pigeonhole lower bound
    if (
      noMusicArtOverlap &&
      countSharedMusicArtSessions() > minPossibleSharedMa &&
      countUnpinnedSharedMusicArtSessions() > 0
    ) {
      runDualSA(12000, 55, 0.5, 28, 165, 1.0, true);
    }

    // Phase 2A: Explore double-period pairs & Music/Art session separation while keeping hard constraints protected
    runDualSA(24000, 65, 1.0, 140, 260, 1.0);
    // Phase 2B: Lock class balance & hard constraints back to exact 0 while preserving doubles & Music/Art separation
    runDualSA(20000, 50, 0.25, 220, 340, 1.0);
    hv = countHardViolations();
    if (
      imb !== 0 ||
      hv.hdtnViol !== 0 ||
      hv.gdtcViol !== 0 ||
      hv.englishViol !== 0 ||
      hv.mathLitViol !== 0 ||
      hv.p4Viol !== 0 ||
      hv.musicArtCapViol !== 0 ||
      (requireBothHalfStrict && hv.bothHalfViol !== 0)
    ) {
      runDualSA(24000, 60, 0.25, 80, 120, 0);
      hv = countHardViolations();
      if (
        imb !== 0 ||
        hv.hdtnViol !== 0 ||
        hv.gdtcViol !== 0 ||
        hv.englishViol !== 0 ||
        hv.mathLitViol !== 0 ||
        hv.p4Viol !== 0 ||
        hv.musicArtCapViol !== 0 ||
        (requireBothHalfStrict && hv.bothHalfViol !== 0)
      ) {
        continue;
      }
    }

    // Stage 2: Kuhn P4 Matching (for mixed sessions) + Konig Bipartite Edge Coloring + Kempe Polish
    const finalGrid: (TimetableSlot | null)[][][] = Array.from({ length: numClasses }, () =>
      Array.from({ length: numDays }, () =>
        Array<TimetableSlot | null>(totalGridPeriods).fill(null)
      )
    );

    let slotCounter = 1;
    // Place fixed Chào Cờ at Mon Morning P1 (day=0, period=0)
    for (let c = 0; c < numClasses; c++) {
      finalGrid[c][0][0] = {
        id: `slot-${classes[c].id}-0-0-${slotCounter++}`,
        classId: classes[c].id,
        day: 0,
        period: 0,
        subject: 'Chào Cờ',
        teacherId: null,
        assignmentId: null,
        locked: true,
        isFlagSalute: true,
      };
    }

    let allSessionsColored = true;
    const teacherCumGaps = new Int32Array(numTeachers);

    // Color hardest 4-period sessions first so later sessions can easily route 0-gap slots to teachers with existing gaps
    const sessionColorOrder = Array.from({ length: S }, (_, s) => s).sort((a, b) => {
      const lenDiff = sessions[b].periods.length - sessions[a].periods.length;
      if (lenDiff !== 0) return lenDiff;
      return sessTargetLoad[b] - sessTargetLoad[a];
    });

    for (const s of sessionColorOrder) {
      const sess = sessions[s];
      const L = sess.periods.length;
      const edges: DualUnit[] = [];
      const tDegInSess = new Int32Array(numTeachers);
      for (const b of bundles) {
        if (b.sess !== s) continue;
        for (const u of b.units) {
          edges.push(u);
          tDegInSess[u.t]++;
        }
      }

      const hasConstrainedEdges =
        sess.isMixed ||
        edges.some((u) => u.locked) ||
        teachers.some((t) =>
          sess.periods.some((p) => teacherUnavailable.get(t.id)?.has(slotKey(sess.day, p)))
        );
      const maxColorTries = hasConstrainedEdges ? 18 : 2;

      let tUsed: Int32Array[] = [];
      let cUsed: Int32Array[] = [];
      let edgeColor = new Int32Array(edges.length).fill(-1);
      let sessOk = false;

      for (let colorTry = 0; colorTry < maxColorTries && !sessOk; colorTry++) {
        // -1 = free, -2 = unavailable/forbidden, >= 0 = edge index
        tUsed = Array.from({ length: numTeachers }, (_, ti) => {
          const arr = new Int32Array(L).fill(-1);
          const unavail = teacherUnavailable.get(teachers[ti].id);
          for (let k = 0; k < L; k++) {
            if (unavail?.has(slotKey(sess.day, sess.periods[k]))) {
              arr[k] = -2;
            }
          }
          return arr;
        });
        cUsed = Array.from({ length: numClasses }, (_, ci) => {
          const arr = new Int32Array(L).fill(-1);
          for (let k = sess.classCap[ci]; k < L; k++) {
            arr[k] = -2; // strictly trailing 'X' for cap-3 classes in a mixed session
          }
          return arr;
        });
        edgeColor = new Int32Array(edges.length).fill(-1);

        // Pre-place locked edges first
        let tryOk = true;
        for (let ei = 0; ei < edges.length; ei++) {
          const u = edges[ei];
          if (!u.locked) continue;
          const col = u.lockedLocalPeriod;
          if (col < 0 || col >= L || tUsed[u.t][col] !== -1 || cUsed[u.c][col] !== -1) {
            tryOk = false;
            break;
          }
          edgeColor[ei] = col;
          tUsed[u.t][col] = ei;
          cUsed[u.c][col] = ei;
        }
        if (!tryOk) break;

        // Mixed-session P4 (color L-1 = 3) exact matching via 2-phase Kuhn augmenting paths:
        // Covers EVERY deg-4 teacher AND EVERY cap-4 class, leaving a pure 3-regular multigraph!
        if (sess.isMixed) {
          const p4Col = L - 1;
          const cap4Classes: number[] = [];
          for (let ci = 0; ci < numClasses; ci++) {
            if (sess.classCap[ci] === L && cUsed[ci][p4Col] === -1) {
              cap4Classes.push(ci);
            }
          }
          const deg4Teachers: number[] = [];
          for (let ti = 0; ti < numTeachers; ti++) {
            if (tDegInSess[ti] === L && tUsed[ti][p4Col] === -1) {
              deg4Teachers.push(ti);
            }
          }

          const eligibleByT: number[][] = Array.from({ length: numTeachers }, () => []);
          const eligibleByC: number[][] = Array.from({ length: numClasses }, () => []);
          const edgeOrder = Array.from({ length: edges.length }, (_, i) => i);
          if (colorTry > 0) {
            for (let i = edgeOrder.length - 1; i > 0; i--) {
              const j = Math.floor(Math.random() * (i + 1));
              [edgeOrder[i], edgeOrder[j]] = [edgeOrder[j], edgeOrder[i]];
            }
          }
          for (const ei of edgeOrder) {
            if (edgeColor[ei] !== -1) continue;
            const u = edges[ei];
            if (sess.classCap[u.c] === L && tUsed[u.t][p4Col] === -1 && cUsed[u.c][p4Col] === -1) {
              eligibleByT[u.t].push(ei);
              eligibleByC[u.c].push(ei);
            }
          }

          const matchT = new Int32Array(numTeachers).fill(-1); // teacher -> ei
          const matchC = new Int32Array(numClasses).fill(-1); // class -> ei

          // Phase A: Match every deg-4 teacher to a cap-4 class
          const augmentFromT = (ti: number, visC: Uint8Array): boolean => {
            for (const ei of eligibleByT[ti]) {
              const ci = edges[ei].c;
              if (visC[ci]) continue;
              visC[ci] = 1;
              if (matchC[ci] === -1 || augmentFromT(edges[matchC[ci]].t, visC)) {
                matchT[ti] = ei;
                matchC[ci] = ei;
                return true;
              }
            }
            return false;
          };

          for (const ti of deg4Teachers) {
            const visC = new Uint8Array(numClasses);
            if (!augmentFromT(ti, visC)) {
              tryOk = false;
              break;
            }
          }

          // Phase B: Match every remaining unmatched cap-4 class (never unmatches any Phase A deg-4 teacher!)
          if (tryOk) {
            const augmentFromC = (ci: number, visT: Uint8Array): boolean => {
              for (const ei of eligibleByC[ci]) {
                const ti = edges[ei].t;
                if (visT[ti]) continue;
                visT[ti] = 1;
                if (matchT[ti] === -1 || augmentFromC(edges[matchT[ti]].c, visT)) {
                  matchT[ti] = ei;
                  matchC[ci] = ei;
                  return true;
                }
              }
              return false;
            };

            for (const ci of cap4Classes) {
              if (matchC[ci] !== -1) continue;
              const visT = new Uint8Array(numTeachers);
              if (!augmentFromC(ci, visT)) {
                tryOk = false;
                break;
              }
            }
          }

          if (!tryOk) continue;

          // Commit P4 matching
          for (const ci of cap4Classes) {
            const ei = matchC[ci];
            const u = edges[ei];
            edgeColor[ei] = p4Col;
            tUsed[u.t][p4Col] = ei;
            cUsed[u.c][p4Col] = ei;
          }
        }

        // Build edge processing order for Konig coloring on {0 .. colorLimit - 1}
        const colorLimit = sess.isMixed ? L - 1 : L;
        const order = Array.from({ length: edges.length }, (_, i) => i);
        if (colorTry > 0) {
          for (let i = order.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [order[i], order[j]] = [order[j], order[i]];
          }
        }

        for (const ei of order) {
          if (edgeColor[ei] !== -1) continue;
          const { t, c } = edges[ei];

          // 1. Direct common free color
          let freeColor = -1;
          for (let col = 0; col < colorLimit; col++) {
            if (tUsed[t][col] === -1 && cUsed[c][col] === -1) {
              freeColor = col;
              break;
            }
          }
          if (freeColor !== -1) {
            edgeColor[ei] = freeColor;
            tUsed[t][freeColor] = ei;
            cUsed[c][freeColor] = ei;
            continue;
          }

          // 2. Kempe alternating path inside {0 .. colorLimit - 1}
          let coloredViaKempe = false;
          for (let alpha = 0; alpha < colorLimit && !coloredViaKempe; alpha++) {
            if (tUsed[t][alpha] !== -1) continue;
            for (let beta = 0; beta < colorLimit && !coloredViaKempe; beta++) {
              if (cUsed[c][beta] !== -1 || alpha === beta) continue;

              const pathEdges: number[] = [];
              let curColor = alpha;
              let onClass = true;
              let curNode = c;
              let blocked = false;
              const visited = new Set<number>();

              while (true) {
                const nextEi = onClass ? cUsed[curNode][curColor] : tUsed[curNode][curColor];
                if (nextEi === -2) {
                  blocked = true;
                  break;
                }
                if (nextEi === -1) break;
                if (edges[nextEi].locked || visited.has(nextEi)) {
                  blocked = true;
                  break;
                }
                visited.add(nextEi);
                pathEdges.push(nextEi);
                const e = edges[nextEi];
                const otherColor = curColor === alpha ? beta : alpha;
                if (onClass && tUsed[e.t][otherColor] === -2) {
                  blocked = true;
                  break;
                }
                if (!onClass && cUsed[e.c][otherColor] === -2) {
                  blocked = true;
                  break;
                }
                curNode = onClass ? e.t : e.c;
                onClass = !onClass;
                curColor = otherColor;
              }

              if (blocked) continue;
              if (!onClass && curNode === t) continue;

              for (const pei of pathEdges) {
                const pe = edges[pei];
                const oldCol = edgeColor[pei];
                tUsed[pe.t][oldCol] = -1;
                cUsed[pe.c][oldCol] = -1;
              }
              for (const pei of pathEdges) {
                const pe = edges[pei];
                const newCol = edgeColor[pei] === alpha ? beta : alpha;
                edgeColor[pei] = newCol;
                tUsed[pe.t][newCol] = pei;
                cUsed[pe.c][newCol] = pei;
              }
              edgeColor[ei] = alpha;
              tUsed[t][alpha] = ei;
              cUsed[c][alpha] = ei;
              coloredViaKempe = true;
            }
          }

          if (!coloredViaKempe) {
            tryOk = false;
            break;
          }
        }

        if (tryOk) sessOk = true;
      }

      if (!sessOk) {
        allSessionsColored = false;
        break;
      }

      // Stage 2B: Intra-Session Kempe Chain Polish (strictly preserves 0 clashes, 0 under-3, & trailing 'X'!)
      const countAvoidableItAfterPe = (): number => {
        if (!noItAfterPe) return 0;
        let viol = 0;
        for (let ci = 0; ci < numClasses; ci++) {
          const cap = sess.classCap[ci];
          for (let k = 0; k + 1 < cap; k++) {
            const e1 = cUsed[ci][k];
            const e2 = cUsed[ci][k + 1];
            if (
              e1 >= 0 &&
              e2 >= 0 &&
              isPeAsgn[edges[e1].asgnIdx] &&
              edges[e2].subject === 'Tin học' &&
              (!edges[e1].locked || !edges[e2].locked)
            ) {
              viol++;
            }
          }
        }
        return viol;
      };

      const countAvoidableGdtcNonAdj = (): number => {
        if (!gdtcRequireDoublePeriod) return 0;
        let viol = 0;
        for (let ci = 0; ci < numClasses; ci++) {
          const cap = sess.classCap[ci];
          const pePos: number[] = [];
          for (let k = 0; k < cap; k++) {
            const ei = cUsed[ci][k];
            if (ei >= 0 && isPeAsgn[edges[ei].asgnIdx]) pePos.push(k);
          }
          if (pePos.length === 2 && pePos[1] - pePos[0] > 1) {
            const e1 = cUsed[ci][pePos[0]];
            const e2 = cUsed[ci][pePos[1]];
            if (e1 >= 0 && e2 >= 0 && (!edges[e1].locked || !edges[e2].locked)) {
              viol++;
            }
          }
        }
        return viol;
      };

      const countAvoidableMathLitNonAdj = (): number => {
        if (!mathLitMaxTwoAdjacentPerSession) return 0;
        let viol = 0;
        for (let ci = 0; ci < numClasses; ci++) {
          const cap = sess.classCap[ci];
          const mathPos: number[] = [];
          const litPos: number[] = [];
          for (let k = 0; k < cap; k++) {
            const ei = cUsed[ci][k];
            if (ei < 0) continue;
            const mlKey = getMathOrLitSubjectKey(edges[ei].subject);
            if (mlKey === 'Toán') mathPos.push(k);
            else if (mlKey === 'Ngữ văn') litPos.push(k);
          }
          for (const arr of [mathPos, litPos]) {
            if (arr.length === 2 && arr[1] - arr[0] > 1) {
              const e1 = cUsed[ci][arr[0]];
              const e2 = cUsed[ci][arr[1]];
              if (e1 >= 0 && e2 >= 0 && (!edges[e1].locked || !edges[e2].locked)) {
                viol++;
              }
            }
          }
        }
        return viol;
      };

      const getTeacherSessionGap = (ti: number): number => {
        if (L < 3) return 0;
        let first = -1;
        let last = -1;
        let cnt = 0;
        for (let k = 0; k < L; k++) {
          if (tUsed[ti][k] >= 0) {
            if (first === -1) first = k;
            last = k;
            cnt++;
          }
        }
        return cnt >= 2 ? last - first + 1 - cnt : 0;
      };

      const countAvoidableGapCapViolations = (): number => {
        if (maxTeacherGapsPerWeek <= 0 || L < 3) return 0;
        let viol = 0;
        for (let ti = 0; ti < numTeachers; ti++) {
          const g = getTeacherSessionGap(ti);
          if (g > 0 && teacherCumGaps[ti] + g > maxTeacherGapsPerWeek) {
            let hasUnlocked = false;
            for (let k = 0; k < L; k++) {
              const ei = tUsed[ti][k];
              if (ei >= 0 && !edges[ei].locked) {
                hasUnlocked = true;
                break;
              }
            }
            if (hasUnlocked) {
              viol += teacherCumGaps[ti] + g - maxTeacherGapsPerWeek;
            }
          }
        }
        return viol;
      };

      const countAvoidableMusicArtOverlap = (): number => {
        if (!noMusicArtOverlap) return 0;
        let viol = 0;
        for (let k = 0; k < L; k++) {
          let hasMusic = false;
          let hasArt = false;
          let hasUnlocked = false;
          for (let ci = 0; ci < numClasses; ci++) {
            const ei = cUsed[ci][k];
            if (ei < 0) continue;
            if (isMusicAsgn[edges[ei].asgnIdx]) {
              hasMusic = true;
              if (!edges[ei].locked) hasUnlocked = true;
            } else if (isArtAsgn[edges[ei].asgnIdx]) {
              hasArt = true;
              if (!edges[ei].locked) hasUnlocked = true;
            }
          }
          if (hasMusic && hasArt && hasUnlocked) viol++;
        }
        return viol;
      };

      const scoreSessionColoring = (): number => {
        let sc = 0;
        if (noMusicArtOverlap) {
          for (let k = 0; k < L; k++) {
            let musicCnt = 0;
            let artCnt = 0;
            for (let ci = 0; ci < numClasses; ci++) {
              const ei = cUsed[ci][k];
              if (ei < 0) continue;
              if (isMusicAsgn[edges[ei].asgnIdx]) musicCnt++;
              else if (isArtAsgn[edges[ei].asgnIdx]) artCnt++;
            }
            if (musicCnt > 0 && artCnt > 0) {
              sc += 12000 * (musicCnt + artCnt - 1);
            }
          }
        }
        if (L >= 3) {
          for (let ti = 0; ti < numTeachers; ti++) {
            const g = getTeacherSessionGap(ti);
            if (g > 0) {
              sc += g * 90 + teacherCumGaps[ti] * g * 260;
              if (maxTeacherGapsPerWeek > 0 && teacherCumGaps[ti] + g > maxTeacherGapsPerWeek) {
                sc += (teacherCumGaps[ti] + g - maxTeacherGapsPerWeek) * 8000;
              }
            }
          }
        }
        for (let ci = 0; ci < numClasses; ci++) {
          const cap = sess.classCap[ci];
          for (let k1 = 0; k1 < cap; k1++) {
            const e1 = cUsed[ci][k1];
            if (e1 < 0) continue;
            const ml1 = mathLitMaxTwoAdjacentPerSession
              ? getMathOrLitSubjectKey(edges[e1].subject)
              : null;
            if (ml1) {
              for (let k2 = k1 + 1; k2 < cap; k2++) {
                const e2 = cUsed[ci][k2];
                if (e2 >= 0 && getMathOrLitSubjectKey(edges[e2].subject) === ml1) {
                  if (k2 - k1 === 1) sc -= 40;
                  else sc += 10000;
                }
              }
            } else if (gdtcRequireDoublePeriod && isPeAsgn[edges[e1].asgnIdx]) {
              for (let k2 = k1 + 1; k2 < cap; k2++) {
                const e2 = cUsed[ci][k2];
                if (e2 >= 0 && isPeAsgn[edges[e2].asgnIdx]) {
                  if (k2 - k1 === 1) sc -= 40;
                  else sc += 12000;
                }
              }
            } else if (edges[e1].allowDouble) {
              for (let k2 = k1 + 1; k2 < cap; k2++) {
                const e2 = cUsed[ci][k2];
                if (e2 >= 0 && edges[e2].asgnIdx === edges[e1].asgnIdx) {
                  if (k2 - k1 === 1) sc -= 28;
                  else sc += 32;
                }
              }
            }
            if (noItAfterPe && isPeAsgn[edges[e1].asgnIdx]) {
              if (k1 + 1 < cap) {
                const eNext = cUsed[ci][k1 + 1];
                if (eNext >= 0 && edges[eNext].subject === 'Tin học') {
                  sc += 10000;
                }
              }
              for (let k2 = k1 + 2; k2 < cap; k2++) {
                const eLater = cUsed[ci][k2];
                if (eLater >= 0 && edges[eLater].subject === 'Tin học') {
                  sc += 14;
                }
              }
            }
          }
        }
        return sc;
      };

      let curSessScore = scoreSessionColoring();
      const kempeIters = L >= 4 ? 1800 : 900;
      const polishLimit = sess.isMixed ? L - 1 : L;

      const tryKempeFlip = (cStart: number, colA: number, colB: number): boolean => {
        if (colA === colB || colA < 0 || colB < 0 || colA >= L || colB >= L) return false;
        const compEdges: number[] = [];
        const visitedE = new Set<number>();
        const queueC: number[] = [cStart];
        const visitedC = new Set<number>([cStart]);
        const visitedT = new Set<number>();
        let validFlip = true;

        while (queueC.length > 0 && validFlip) {
          const curC = queueC.pop()!;
          if (cUsed[curC][colA] === -2 || cUsed[curC][colB] === -2) {
            validFlip = false;
            break;
          }
          for (const col of [colA, colB]) {
            const ei = cUsed[curC][col];
            if (ei < 0 || visitedE.has(ei)) continue;
            if (edges[ei].locked) {
              validFlip = false;
              break;
            }
            visitedE.add(ei);
            compEdges.push(ei);
            const tNode = edges[ei].t;
            if (!visitedT.has(tNode)) {
              visitedT.add(tNode);
              if (tUsed[tNode][colA] === -2 || tUsed[tNode][colB] === -2) {
                validFlip = false;
                break;
              }
              for (const tCol of [colA, colB]) {
                const tei = tUsed[tNode][tCol];
                if (tei >= 0 && !visitedE.has(tei)) {
                  if (edges[tei].locked) {
                    validFlip = false;
                    break;
                  }
                  visitedE.add(tei);
                  compEdges.push(tei);
                  const nextC = edges[tei].c;
                  if (cUsed[nextC][colA] === -2 || cUsed[nextC][colB] === -2) {
                    validFlip = false;
                    break;
                  }
                  if (!visitedC.has(nextC)) {
                    visitedC.add(nextC);
                    queueC.push(nextC);
                  }
                }
              }
            }
          }
        }

        if (!validFlip || compEdges.length === 0) return false;

        for (const ei of compEdges) {
          const e = edges[ei];
          const oldCol = edgeColor[ei];
          tUsed[e.t][oldCol] = -1;
          cUsed[e.c][oldCol] = -1;
        }
        for (const ei of compEdges) {
          const e = edges[ei];
          const newCol = edgeColor[ei] === colA ? colB : colA;
          edgeColor[ei] = newCol;
          tUsed[e.t][newCol] = ei;
          cUsed[e.c][newCol] = ei;
        }

        const nextScore = scoreSessionColoring();
        if (nextScore <= curSessScore) {
          curSessScore = nextScore;
          return true;
        }

        for (const ei of compEdges) {
          const e = edges[ei];
          const oldCol = edgeColor[ei];
          tUsed[e.t][oldCol] = -1;
          cUsed[e.c][oldCol] = -1;
        }
        for (const ei of compEdges) {
          const e = edges[ei];
          const origCol = edgeColor[ei] === colA ? colB : colA;
          edgeColor[ei] = origCol;
          tUsed[e.t][origCol] = ei;
          cUsed[e.c][origCol] = ei;
        }
        return false;
      };

      for (let ki = 0; ki < kempeIters; ki++) {
        const cStart = Math.floor(Math.random() * numClasses);
        let colA = Math.floor(Math.random() * polishLimit);
        let colB = Math.floor(Math.random() * polishLimit);
        // On mixed sessions, occasionally also try flipping with P4 (L-1) if starting from a cap-4 class
        if (sess.isMixed && sess.classCap[cStart] === L && Math.random() < 0.22) {
          colA = Math.floor(Math.random() * (L - 1));
          colB = L - 1;
        }
        tryKempeFlip(cStart, colA, colB);
      }

      // Targeted deterministic Kempe repair if any avoidable GDTC -> Tin học, non-adjacent GDTC double period, Music/Art overlap, non-adjacent Toán/Văn, or teacher gap-cap violation remains
      const totalAvoidableSessionViol = () =>
        countAvoidableItAfterPe() +
        countAvoidableGdtcNonAdj() +
        countAvoidableMusicArtOverlap() +
        countAvoidableMathLitNonAdj() +
        countAvoidableGapCapViolations();

      if (totalAvoidableSessionViol() > 0) {
        for (let pass = 0; pass < 8 && totalAvoidableSessionViol() > 0; pass++) {
          for (let ci = 0; ci < numClasses; ci++) {
            const cap = sess.classCap[ci];
            if (noItAfterPe) {
              for (let k = 0; k + 1 < cap; k++) {
                const e1 = cUsed[ci][k];
                const e2 = cUsed[ci][k + 1];
                if (
                  e1 >= 0 &&
                  e2 >= 0 &&
                  isPeAsgn[edges[e1].asgnIdx] &&
                  edges[e2].subject === 'Tin học'
                ) {
                  for (let a = 0; a < cap; a++) {
                    for (let b = a + 1; b < cap; b++) {
                      tryKempeFlip(ci, a, b);
                      if (totalAvoidableSessionViol() === 0) break;
                    }
                    if (totalAvoidableSessionViol() === 0) break;
                  }
                }
              }
            }
            if (gdtcRequireDoublePeriod && countAvoidableGdtcNonAdj() > 0) {
              const pePos: number[] = [];
              for (let k = 0; k < cap; k++) {
                const ei = cUsed[ci][k];
                if (ei >= 0 && isPeAsgn[edges[ei].asgnIdx]) pePos.push(k);
              }
              if (pePos.length === 2 && pePos[1] - pePos[0] > 1) {
                for (let a = 0; a < cap; a++) {
                  for (let b = a + 1; b < cap; b++) {
                    tryKempeFlip(ci, a, b);
                    if (countAvoidableGdtcNonAdj() === 0) break;
                  }
                  if (countAvoidableGdtcNonAdj() === 0) break;
                }
              }
            }
            if (mathLitMaxTwoAdjacentPerSession && countAvoidableMathLitNonAdj() > 0) {
              const mathPos: number[] = [];
              const litPos: number[] = [];
              for (let k = 0; k < cap; k++) {
                const ei = cUsed[ci][k];
                if (ei < 0) continue;
                const mlKey = getMathOrLitSubjectKey(edges[ei].subject);
                if (mlKey === 'Toán') mathPos.push(k);
                else if (mlKey === 'Ngữ văn') litPos.push(k);
              }
              for (const arr of [mathPos, litPos]) {
                if (arr.length === 2 && arr[1] - arr[0] > 1) {
                  for (let a = 0; a < cap; a++) {
                    for (let b = a + 1; b < cap; b++) {
                      tryKempeFlip(ci, a, b);
                      if (countAvoidableMathLitNonAdj() === 0) break;
                    }
                    if (countAvoidableMathLitNonAdj() === 0) break;
                  }
                }
              }
            }
          }
          if (noMusicArtOverlap && countAvoidableMusicArtOverlap() > 0) {
            for (let k = 0; k < L && countAvoidableMusicArtOverlap() > 0; k++) {
              const overlapEdges: number[] = [];
              let hasM = false;
              let hasA = false;
              for (let ci = 0; ci < numClasses; ci++) {
                const ei = cUsed[ci][k];
                if (ei < 0) continue;
                if (isMusicAsgn[edges[ei].asgnIdx]) {
                  hasM = true;
                  overlapEdges.push(ei);
                } else if (isArtAsgn[edges[ei].asgnIdx]) {
                  hasA = true;
                  overlapEdges.push(ei);
                }
              }
              if (!hasM || !hasA) continue;
              for (const ei of overlapEdges) {
                if (edges[ei].locked) continue;
                const ci = edges[ei].c;
                const cap = sess.classCap[ci];
                for (let otherCol = 0; otherCol < cap; otherCol++) {
                  if (otherCol === k) continue;
                  tryKempeFlip(ci, k, otherCol);
                  if (countAvoidableMusicArtOverlap() === 0) break;
                }
                if (countAvoidableMusicArtOverlap() === 0) break;
              }
              if (countAvoidableMusicArtOverlap() > 0) {
                for (let ci = 0; ci < numClasses && countAvoidableMusicArtOverlap() > 0; ci++) {
                  const cap = sess.classCap[ci];
                  for (let a = 0; a < cap && countAvoidableMusicArtOverlap() > 0; a++) {
                    for (let b = a + 1; b < cap && countAvoidableMusicArtOverlap() > 0; b++) {
                      tryKempeFlip(ci, a, b);
                    }
                  }
                }
              }
            }
          }
          if (countAvoidableGapCapViolations() > 0) {
            for (let ti = 0; ti < numTeachers && countAvoidableGapCapViolations() > 0; ti++) {
              const g = getTeacherSessionGap(ti);
              if (g > 0 && teacherCumGaps[ti] + g > maxTeacherGapsPerWeek) {
                for (let k = 0; k < L; k++) {
                  const ei = tUsed[ti][k];
                  if (ei < 0 || edges[ei].locked) continue;
                  const ci = edges[ei].c;
                  const cap = sess.classCap[ci];
                  for (let a = 0; a < cap; a++) {
                    for (let b = a + 1; b < cap; b++) {
                      tryKempeFlip(ci, a, b);
                      if (getTeacherSessionGap(ti) + teacherCumGaps[ti] <= maxTeacherGapsPerWeek) {
                        break;
                      }
                    }
                    if (getTeacherSessionGap(ti) + teacherCumGaps[ti] <= maxTeacherGapsPerWeek) {
                      break;
                    }
                  }
                }
              }
            }
          }
        }
      }

      if (totalAvoidableSessionViol() > 0) {
        allSessionsColored = false;
        break;
      }

      // Accumulate realized gaps for this session into weekly teacher totals
      if (L >= 3) {
        for (let ti = 0; ti < numTeachers; ti++) {
          teacherCumGaps[ti] += getTeacherSessionGap(ti);
        }
      }

      // Materialize colored edges into finalGrid
      for (let ei = 0; ei < edges.length; ei++) {
        const u = edges[ei];
        const col = edgeColor[ei];
        const p = sess.periods[col];
        finalGrid[u.c][sess.day][p] = {
          id: `slot-${classes[u.c].id}-${sess.day}-${p}-${slotCounter++}`,
          classId: classes[u.c].id,
          day: sess.day,
          period: p,
          subject: u.subject,
          teacherId: teachers[u.t].id,
          assignmentId: u.assignmentId,
          locked: u.locked,
          isFixed: u.isFixed ? true : undefined,
        };
      }
    }

    if (allSessionsColored) {
      return { grid: finalGrid, iterations: totalIters };
    }
  }

  return null;
}

export function generateTimetable(
  classes: ClassRoom[],
  teachers: Teacher[],
  rawAssignments: TeachingAssignment[],
  config: ScheduleConfig,
  existingLockedSlots: TimetableSlot[] = []
): ScheduleResult {
  const startTime = performance.now();
  const assignments = rawAssignments.filter(isAssignmentActive);
  const numDays = config.includeSaturday ? 6 : 5;
  const noWedAfternoon = config.noWednesdayAfternoon ?? true;
  const morningPeriods = Math.min(4, config.morningPeriods || MORNING_PERIODS); // max 4/session
  const afternoonPeriods = Math.min(4, config.afternoonPeriods || AFTERNOON_PERIODS); // max 4/session
  const totalGridPeriods = morningPeriods + afternoonPeriods; // 8 grid positions (0..3 Sáng, 4..7 Chiều)
  const maxPerDay = Math.min(
    totalGridPeriods,
    Math.max(4, config.maxPeriodsPerDay || MAX_PERIODS_PER_DAY)
  ); // 7–8 periods/day hard cap
  const preferMaxSevenPerDay = config.preferMaxSevenPeriodsPerDay ?? true;
  const minTeacherPerSession = Math.max(
    0,
    Math.min(morningPeriods, config.minTeacherPeriodsPerSession ?? 2)
  );
  const preferThreePerSession = config.preferTeacherThreePeriodsPerSession ?? true;
  const maxTeacherSessions = Math.max(0, config.maxTeacherSessionsPerWeek ?? 5);
  const preferSixSessions = config.preferTeacherSixSessionsPerWeek ?? true;
  const preferUnderSixSessions = config.preferTeacherUnderSixSessionsPerWeek ?? true;
  const maxTeacherGapsPerWeek = Math.max(0, config.maxTeacherGapsPerWeek ?? 2);
  const limitHeavyTeacherLoad = config.limitTeacherFourPerSessionAndSevenPerDay ?? true;
  const teacherMaxSessionsMap = new Map<string, number>();
  const teacherExplicitMaxSess = new Set<string>();
  for (const t of teachers) {
    teacherMaxSessionsMap.set(t.id, getEffectiveTeacherMaxSessions(t, maxTeacherSessions));
    if (typeof t.maxSessionsPerWeek === 'number' && t.maxSessionsPerWeek > 0) {
      teacherExplicitMaxSess.add(t.id);
    }
  }
  const hdtnMaxOnePerDay = config.hdtnMaxOnePerDay ?? true;
  const gdtcRequireDoublePeriod = config.gdtcRequireDoublePeriod ?? false;
  const gdtcMaxOnePerDaySpaced = !gdtcRequireDoublePeriod && (config.gdtcMaxOnePerDaySpaced ?? true);
  const englishMaxOnePerSession = config.englishMaxOnePerSession ?? true;
  const mathLitMaxTwoAdjacentPerSession = config.mathLitMaxTwoAdjacentPerSession ?? true;
  const noItAfterPe = config.noItAfterPe ?? true;
  const noMusicArtOverlap = config.noMusicArtOverlap ?? true;
  const homeroomTeachMondayMorning = config.homeroomTeachMondayMorning ?? true;
  const teacherBothMorningAndAfternoon = config.teacherBothMorningAndAfternoon ?? true;
  const priorityOrder = normalizeConstraintPriorityOrder(config.constraintPriorityOrder);
  const priorityRank = (key: ScheduleConstraintKey): number => {
    const idx = priorityOrder.indexOf(key);
    return idx >= 0 ? idx : priorityOrder.length;
  };
  const activeSessionPriorityKey: ScheduleConstraintKey =
    maxTeacherSessions === 5 ? 'maxTeacherSessionsPerWeek' : 'maxTeacherSixSessionsPerWeek';
  // Continuous priority multiplier: 1.45 at rank #1 down to 0.65 at last rank
  const priorityWeight = (key: ScheduleConstraintKey): number => {
    const n = Math.max(1, priorityOrder.length - 1);
    const rank = Math.min(n, priorityRank(key));
    return 1.45 - (0.8 * rank) / n;
  };
  const musicArtPriorityScale = priorityWeight('noMusicArtOverlap');
  const dualPriorityScales = {
    bothHalfScale: priorityWeight('teacherBothMorningAndAfternoon'),
    heavyDayScale: priorityWeight('limitTeacherFourPerSessionAndSevenPerDay'),
    musicArtScale: musicArtPriorityScale,
  };
  const availableAfternoonDays: number[] = [];
  for (let d = 0; d < numDays; d++) {
    if (!(noWedAfternoon && d === 2)) availableAfternoonDays.push(d);
  }
  const maxAfternoonPerAvailableDay = Math.min(afternoonPeriods, maxPerDay);
  const maxSlotsPerClass =
    numDays * morningPeriods +
    availableAfternoonDays.length * Math.min(maxAfternoonPerAvailableDay, maxPerDay - morningPeriods);
  const numClasses = classes.length;

  const isMorning = (p: number) => p < morningPeriods;
  const isBlockedAfternoon = (d: number, p: number) =>
    noWedAfternoon && d === 2 && p >= morningPeriods;
  const isBlockedForClass = (cIdx: number, d: number, p: number) =>
    isBlockedClassSlot(d, p, classes[cIdx]?.grade, config);
  const sameSession = (p1: number, p2: number) => isMorning(p1) === isMorning(p2);

  const classIdxMap = new Map<string, number>();
  classes.forEach((c, idx) => classIdxMap.set(c.id, idx));

  const teacherUnavailable = new Map<string, Set<string>>();
  for (const t of teachers) {
    teacherUnavailable.set(t.id, new Set(t.unavailableSlots));
  }

  const assignmentMap = new Map<string, TeachingAssignment>();
  for (const a of assignments) {
    assignmentMap.set(a.id, a);
  }

  // Initialize grid[cIdx][day][period] (0..totalGridPeriods-1)
  const grid: (TimetableSlot | null)[][][] = Array.from({ length: numClasses }, () =>
    Array.from({ length: numDays }, () => Array<TimetableSlot | null>(totalGridPeriods).fill(null))
  );

  // Teacher occupancy: teacherBusy.get(teacherId)[day][period] = classIdx | -1
  const teacherBusy = new Map<string, number[][]>();
  const ensureTeacherMatrix = (teacherId: string): number[][] => {
    let mat = teacherBusy.get(teacherId);
    if (!mat) {
      mat = Array.from({ length: numDays }, () => Array<number>(totalGridPeriods).fill(-1));
      teacherBusy.set(teacherId, mat);
    }
    return mat;
  };
  teachers.forEach((t) => ensureTeacherMatrix(t.id));

  let slotIdCounter = 1;
  const makeSlotId = (classId: string, day: number, period: number) =>
    `slot-${classId}-${day}-${period}-${slotIdCounter++}`;

  // 1. Place Fixed "Chào Cờ" at (day=0, period=0) for every class
  for (let cIdx = 0; cIdx < numClasses; cIdx++) {
    const cls = classes[cIdx];
    grid[cIdx][0][0] = {
      id: makeSlotId(cls.id, 0, 0),
      classId: cls.id,
      day: 0,
      period: 0,
      subject: 'Chào Cờ',
      teacherId: null,
      assignmentId: null,
      locked: true,
      isFlagSalute: true,
    };
  }

  // 2. Build merged locked slots: Teacher.fixedSlots take highest priority, then manual grid locks
  const mergedLockedSlots: TimetableSlot[] = [];
  const mergedAsgnCount = new Map<string, number>();
  const mergedCellUsed = new Set<string>();
  const mergedTeacherUsed = new Set<string>();

  // 2A. Teacher-configured fixed slots (Tiết cố định)
  for (const t of teachers) {
    for (const fs of t.fixedSlots ?? []) {
      if (fs.day < 0 || fs.day >= numDays || fs.period < 0 || fs.period >= totalGridPeriods) {
        continue;
      }
      if (fs.day === 0 && fs.period === 0) continue;
      if (isBlockedAfternoon(fs.day, fs.period)) continue;
      const cIdx = classIdxMap.get(fs.classId);
      if (cIdx === undefined) continue;
      if (isBlockedForClass(cIdx, fs.day, fs.period)) continue;
      const asgn = assignmentMap.get(fs.assignmentId);
      if (!asgn || asgn.teacherId !== t.id || asgn.classId !== fs.classId) continue;
      if (teacherUnavailable.get(t.id)?.has(slotKey(fs.day, fs.period))) continue;

      const curCount = mergedAsgnCount.get(asgn.id) ?? 0;
      if (curCount >= asgn.periodsPerWeek) continue;

      const ck = `${fs.classId}|${fs.day}|${fs.period}`;
      const tk = `${t.id}|${fs.day}|${fs.period}`;
      if (mergedCellUsed.has(ck) || mergedTeacherUsed.has(tk)) continue;

      mergedCellUsed.add(ck);
      mergedTeacherUsed.add(tk);
      mergedAsgnCount.set(asgn.id, curCount + 1);
      mergedLockedSlots.push({
        id: makeSlotId(fs.classId, fs.day, fs.period),
        classId: fs.classId,
        day: fs.day,
        period: fs.period,
        subject: asgn.subject,
        teacherId: t.id,
        assignmentId: asgn.id,
        locked: true,
        isFixed: true,
      });
    }
  }

  // 2B. Manual grid-locked slots that do not collide with teacher fixed slots
  for (const locked of existingLockedSlots) {
    if (!locked.locked || locked.isFlagSalute || locked.isFixed) continue;
    if (
      locked.day < 0 ||
      locked.day >= numDays ||
      locked.period < 0 ||
      locked.period >= totalGridPeriods
    ) {
      continue;
    }
    if (locked.day === 0 && locked.period === 0) continue;
    if (isBlockedAfternoon(locked.day, locked.period)) continue;

    const cIdx = classIdxMap.get(locked.classId);
    if (cIdx === undefined) continue;
    if (isBlockedForClass(cIdx, locked.day, locked.period)) continue;
    const asgn = locked.assignmentId ? assignmentMap.get(locked.assignmentId) : undefined;
    if (!asgn) continue;

    const curCount = mergedAsgnCount.get(asgn.id) ?? 0;
    if (curCount >= asgn.periodsPerWeek) continue;

    const ck = `${locked.classId}|${locked.day}|${locked.period}`;
    if (mergedCellUsed.has(ck)) continue;

    if (locked.teacherId) {
      if (teacherUnavailable.get(locked.teacherId)?.has(slotKey(locked.day, locked.period))) {
        continue;
      }
      const tk = `${locked.teacherId}|${locked.day}|${locked.period}`;
      if (mergedTeacherUsed.has(tk)) continue;
      mergedTeacherUsed.add(tk);
    }

    mergedCellUsed.add(ck);
    mergedAsgnCount.set(asgn.id, curCount + 1);
    mergedLockedSlots.push({
      ...locked,
      id: makeSlotId(locked.classId, locked.day, locked.period),
      locked: true,
      isFixed: undefined,
    });
  }

  // Place merged locked slots onto grid and track locked bounds per session
  const placedPerAssignment = new Map<string, number>();
  const lockedMaxMorning: number[][] = Array.from({ length: numClasses }, () =>
    Array<number>(numDays).fill(-1)
  );
  const lockedMaxAfternoon: number[][] = Array.from({ length: numClasses }, () =>
    Array<number>(numDays).fill(-1)
  );
  for (let cIdx = 0; cIdx < numClasses; cIdx++) {
    lockedMaxMorning[cIdx][0] = 0; // Chào Cờ at Mon Morning P1
  }

  for (const locked of mergedLockedSlots) {
    const cIdx = classIdxMap.get(locked.classId);
    if (cIdx === undefined) continue;
    if (grid[cIdx][locked.day][locked.period] !== null) continue;
    const asgn = locked.assignmentId ? assignmentMap.get(locked.assignmentId) : undefined;
    if (!asgn) continue;

    if (locked.teacherId) {
      const mat = ensureTeacherMatrix(locked.teacherId);
      if (mat[locked.day][locked.period] !== -1) continue;
      mat[locked.day][locked.period] = cIdx;
    }

    grid[cIdx][locked.day][locked.period] = {
      ...locked,
      locked: true,
    };
    placedPerAssignment.set(asgn.id, (placedPerAssignment.get(asgn.id) ?? 0) + 1);

    if (locked.period < morningPeriods) {
      lockedMaxMorning[cIdx][locked.day] = Math.max(
        lockedMaxMorning[cIdx][locked.day],
        locked.period
      );
    } else {
      lockedMaxAfternoon[cIdx][locked.day] = Math.max(
        lockedMaxAfternoon[cIdx][locked.day],
        locked.period - morningPeriods
      );
    }
  }

  // 3. Allocate active slots per (class, day) split cleanly into Morning (0..3) & Afternoon (4..6)
  //    Guarantees:
  //      - Total per day <= periodsPerDay (7)
  //      - Morning is packed 0..morningLen-1, Afternoon is packed morningPeriods..morningPeriods+afternoonLen-1
  //      - All empty slots are strictly trailing 'X' slots at the end of a session
  const morningActiveLen: number[][] = Array.from({ length: numClasses }, () =>
    Array<number>(numDays).fill(0)
  );
  const afternoonActiveLen: number[][] = Array.from({ length: numClasses }, () =>
    Array<number>(numDays).fill(0)
  );

  const useDualPreferThree =
    minTeacherPerSession >= 3 ||
    (minTeacherPerSession <= 2 &&
      (preferThreePerSession || limitHeavyTeacherLoad || maxTeacherSessions > 0));
  const dualTargetMin = useDualPreferThree
    ? Math.max(3, minTeacherPerSession)
    : minTeacherPerSession;

  // Detect whether any teacher is a single-class HĐTN-only teacher (e.g., GV02: 6/1 HĐTN x3)
  // whose non-HĐTN load + distinct HĐTN classes < dualTargetMin. When hdtnMaxOnePerDay is ON,
  // splitting 4-period upgrades across Block A (Wed+Fri AM) & Block B (Wed+Tue AM) creates 3 distinct
  // days with 4-period slots (Tue, Wed, Fri AM) so all {1, 3, 4} bundles tile with 0 clashes & 0 violations.
  const hasSingleHdtnExemptTeacher = (() => {
    if (!hdtnMaxOnePerDay || !useDualPreferThree) return false;
    const tTotal = new Map<string, number>();
    const tNonHdtn = new Map<string, number>();
    const tHdtnClasses = new Map<string, Set<string>>();
    for (const a of assignments) {
      tTotal.set(a.teacherId, (tTotal.get(a.teacherId) ?? 0) + a.periodsPerWeek);
      if (a.subject === 'HĐTN') {
        let s = tHdtnClasses.get(a.teacherId);
        if (!s) {
          s = new Set<string>();
          tHdtnClasses.set(a.teacherId, s);
        }
        s.add(a.classId);
      } else {
        tNonHdtn.set(a.teacherId, (tNonHdtn.get(a.teacherId) ?? 0) + a.periodsPerWeek);
      }
    }
    for (const [tId, tot] of tTotal.entries()) {
      if (tot > 0 && (tNonHdtn.get(tId) ?? 0) + (tHdtnClasses.get(tId)?.size ?? 0) < dualTargetMin) {
        return true;
      }
    }
    return false;
  })();

  // If a homeroom teacher (e.g., GV25 with 8 periods) uses a 2-period Mon AM bundle alongside Chào Cờ T1,
  // one single-HĐTN unit pairs on Mon AM (2 + 1 = 3), leaving only 2 four-period sessions needed (uniform grid!).
  const hasHomeroomNeedsTwoOnMonAM = (() => {
    if (!homeroomTeachMondayMorning || !useDualPreferThree) return false;
    const canPart = (v: number): boolean => {
      if (v === 0) return true;
      if (v < dualTargetMin) return false;
      const r = v % dualTargetMin;
      return r * (dualTargetMin + 1) <= v;
    };
    const tTotal = new Map<string, number>();
    const tNonHdtn = new Map<string, number>();
    const tHdtnClasses = new Map<string, Set<string>>();
    for (const a of assignments) {
      tTotal.set(a.teacherId, (tTotal.get(a.teacherId) ?? 0) + a.periodsPerWeek);
      if (a.subject === 'HĐTN') {
        let s = tHdtnClasses.get(a.teacherId);
        if (!s) {
          s = new Set<string>();
          tHdtnClasses.set(a.teacherId, s);
        }
        s.add(a.classId);
      } else {
        tNonHdtn.set(a.teacherId, (tNonHdtn.get(a.teacherId) ?? 0) + a.periodsPerWeek);
      }
    }
    for (const t of teachers) {
      const isHr = t.roles.includes('homeroom') || Boolean(t.homeroomClassId);
      if (!isHr) continue;
      const tot = tTotal.get(t.id) ?? 0;
      if (tot < dualTargetMin - 1) continue;
      if (
        hdtnMaxOnePerDay &&
        (tNonHdtn.get(t.id) ?? 0) + (tHdtnClasses.get(t.id)?.size ?? 0) < dualTargetMin
      ) {
        continue;
      }
      if (!canPart(tot - dualTargetMin) && canPart(tot - (dualTargetMin - 1))) {
        return true;
      }
    }
    return false;
  })();

  const useHdtnSplitBlock =
    hasSingleHdtnExemptTeacher &&
    !(homeroomTeachMondayMorning && hasHomeroomNeedsTwoOnMonAM) &&
    numClasses >= 6 &&
    numDays >= 5;
  const grade69Count = classes.filter((c) => c.grade === 6 || c.grade === 9).length;
  const splitByGrade = grade69Count > 0 && grade69Count < numClasses;

  // Precompute session commonality across all classes so universally available sessions are selected
  // first and partially blocked sessions (e.g. Fri AM/PM when Sat or Wed PM is enabled) stay balanced
  // instead of stranding a single grade alone in a session.
  const sessionKeyStr = (d: number, isM: boolean) => `${d}:${isM ? 'M' : 'A'}`;
  const sessionCommonality = new Map<string, number>();
  const classAllSessionsInfo: {
    morningDays: number[];
    afternoonDays: number[];
    allSessions: { day: number; isMorning: boolean; cap: number; key: string }[];
    targetTeaching: number;
    activeCount: number;
  }[] = [];

  for (let cIdx = 0; cIdx < numClasses; cIdx++) {
    const cls = classes[cIdx];
    const classMorningDays = Array.from({ length: numDays }, (_, d) => d).filter(
      (d) => !isBlockedForClass(cIdx, d, d === 0 ? 1 : 0)
    );
    const classAfternoonDays = availableAfternoonDays.filter(
      (d) => !isBlockedForClass(cIdx, d, morningPeriods)
    );
    for (const d of classMorningDays) {
      const k = sessionKeyStr(d, true);
      sessionCommonality.set(k, (sessionCommonality.get(k) ?? 0) + 1);
    }
    for (const d of classAfternoonDays) {
      const k = sessionKeyStr(d, false);
      sessionCommonality.set(k, (sessionCommonality.get(k) ?? 0) + 1);
    }
    const classMaxSlots = (() => {
      let total = 1; // Chào Cờ on Mon P1
      for (let d = 0; d < numDays; d++) {
        const mCap = classMorningDays.includes(d)
          ? d === 0
            ? morningPeriods - 1
            : morningPeriods
          : 0;
        const aCap = classAfternoonDays.includes(d) ? afternoonPeriods : 0;
        total += Math.min(maxPerDay, mCap + aCap);
      }
      return total;
    })();
    const classTeachingTotal = assignments
      .filter((a) => a.classId === cls.id)
      .reduce((sum, a) => sum + a.periodsPerWeek, 0);
    const targetTotal = Math.min(classMaxSlots, 1 + classTeachingTotal);
    const targetTeaching = Math.max(0, targetTotal - 1);
    const allSessions = [
      ...classMorningDays.map((d) => ({
        day: d,
        isMorning: true,
        cap: d === 0 ? morningPeriods - 1 : morningPeriods,
        key: sessionKeyStr(d, true),
      })),
      ...classAfternoonDays.map((d) => ({
        day: d,
        isMorning: false,
        cap: afternoonPeriods,
        key: sessionKeyStr(d, false),
      })),
    ];
    let activeCount = Math.min(
      allSessions.length,
      Math.max(1, Math.floor(targetTeaching / Math.max(1, dualTargetMin)))
    );
    while (activeCount < allSessions.length) {
      const sortedCaps = allSessions
        .map((x) => x.cap)
        .sort((a, b) => b - a)
        .slice(0, activeCount);
      if (sortedCaps.reduce((s, v) => s + v, 0) >= targetTeaching) break;
      activeCount++;
    }
    classAllSessionsInfo.push({
      morningDays: classMorningDays,
      afternoonDays: classAfternoonDays,
      allSessions,
      targetTeaching,
      activeCount,
    });
  }

  // Ensure the school session layout provides enough distinct 4-period sessions and total 4-period
  // class capacity when teacher weekly session caps (e.g. <= 5 sessions/week) mathematically require
  // teachers with 17–19 periods to teach 3–4 four-period sessions.
  if (useDualPreferThree && dualTargetMin >= 3) {
    const teacherLoadMap = new Map<string, number>();
    for (const a of assignments) {
      if (classIdxMap.has(a.classId)) {
        teacherLoadMap.set(a.teacherId, (teacherLoadMap.get(a.teacherId) ?? 0) + a.periodsPerWeek);
      }
    }
    const preferHeavyOverSessions =
      limitHeavyTeacherLoad &&
      maxTeacherSessions !== 5 &&
      priorityRank('limitTeacherFourPerSessionAndSevenPerDay') <
        priorityRank(activeSessionPriorityKey);
    const layoutGlobalCap =
      maxTeacherSessions === 6 && preferUnderSixSessions && !preferHeavyOverSessions
        ? 5
        : maxTeacherSessions;
    let maxTeacherMinFourNeeded = 0;
    let sumTeacherMinFourNeeded = 0;
    for (const t of teachers) {
      const effCap = getEffectiveTeacherMaxSessions(t, layoutGlobalCap);
      if (effCap > 0) {
        const tot = teacherLoadMap.get(t.id) ?? 0;
        const mf = Math.max(0, tot - effCap * dualTargetMin);
        sumTeacherMinFourNeeded += mf;
        if (mf > maxTeacherMinFourNeeded) maxTeacherMinFourNeeded = mf;
      }
    }

    if (maxTeacherMinFourNeeded > 0) {
      const computeClassFourStats = () => {
        let maxClassFour = 0;
        let sumClassFour = 0;
        for (const info of classAllSessionsInfo) {
          const fc = Math.max(0, info.targetTeaching - info.activeCount * dualTargetMin);
          sumClassFour += fc;
          if (fc > maxClassFour) maxClassFour = fc;
        }
        return { maxClassFour, sumClassFour };
      };

      const targetSumFour = sumTeacherMinFourNeeded + Math.min(12, numClasses);
      // Prefer compacting higher grades (8/9) first, matching the natural 8-session layout
      const compactOrder = Array.from({ length: numClasses }, (_, i) => i).sort((a, b) => {
        const gDiff = (classes[b]?.grade ?? 0) - (classes[a]?.grade ?? 0);
        if (gDiff !== 0) return gDiff;
        return a - b;
      });

      for (const cIdx of compactOrder) {
        const { maxClassFour, sumClassFour } = computeClassFourStats();
        if (maxClassFour >= maxTeacherMinFourNeeded && sumClassFour >= targetSumFour) {
          break;
        }
        const info = classAllSessionsInfo[cIdx];
        if (info.activeCount <= 1) continue;
        const candidateCount = info.activeCount - 1;
        // Verify targetTeaching fits in candidateCount sessions (Mon AM has cap=3, others cap=4)
        const sortedCaps = info.allSessions
          .map((x) => x.cap)
          .sort((a, b) => b - a)
          .slice(0, candidateCount);
        const capSum = sortedCaps.reduce((s, v) => s + v, 0);
        // Also ensure candidateCount fits within maxPerDay per active day
        if (capSum >= info.targetTeaching) {
          info.activeCount = candidateCount;
        }
      }
    }
  }

  // Assign forced sessions first (where class needs all its available sessions or a session is universal),
  // then balance flexible classes across partially blocked sessions so every active session has high class density.
  const dualSelectedSessions: { day: number; isMorning: boolean; cap: number; key: string }[][] =
    Array.from({ length: numClasses }, () => []);
  if (useDualPreferThree) {
    const sessionAssignedClasses = new Map<string, number>();
    // Order classes with fewer spare sessions first (most constrained classes lock their sessions first)
    const classPickOrder = Array.from({ length: numClasses }, (_, i) => i).sort((a, b) => {
      const spareA =
        classAllSessionsInfo[a].allSessions.length - classAllSessionsInfo[a].activeCount;
      const spareB =
        classAllSessionsInfo[b].allSessions.length - classAllSessionsInfo[b].activeCount;
      if (spareA !== spareB) return spareA - spareB;
      return a - b;
    });

    for (const cIdx of classPickOrder) {
      const info = classAllSessionsInfo[cIdx];
      const needed = info.activeCount;
      // Always keep Mon AM first if available (Chào Cờ + GVCN Monday morning)
      const candidates = [...info.allSessions];
      const chosen: typeof candidates = [];

      const pickCandidates = (list: typeof candidates) => {
        for (const sess of list) {
          if (chosen.length >= needed) break;
          if (chosen.some((x) => x.key === sess.key)) continue;
          chosen.push(sess);
        }
      };

      // Priority 1: Mon AM (homeroom anchor)
      const monAm = candidates.find((s) => s.day === 0 && s.isMorning);
      if (monAm) pickCandidates([monAm]);

      // Priority 2: Universally available sessions (available to ALL classes), morning before afternoon, earlier day first
      const universal = candidates
        .filter((s) => (sessionCommonality.get(s.key) ?? 0) === numClasses)
        .sort((a, b) => {
          if (a.isMorning !== b.isMorning) return a.isMorning ? -1 : 1;
          return a.day - b.day;
        });
      pickCandidates(universal);

      // Priority 3: Partially-blocked sessions — prefer balancing across sessions that already need support
      // (pick the session with the fewest assigned classes so far when forced classes exist, else highest commonality)
      if (chosen.length < needed) {
        const remaining = candidates.filter((s) => !chosen.some((x) => x.key === s.key));
        while (chosen.length < needed && remaining.length > 0) {
          remaining.sort((a, b) => {
            const cntA = sessionAssignedClasses.get(a.key) ?? 0;
            const cntB = sessionAssignedClasses.get(b.key) ?? 0;
            // Sessions that already have some forced classes (>0) but fewer total classes get priority to avoid orphan sessions
            const hasForcedA = cntA > 0 ? 1 : 0;
            const hasForcedB = cntB > 0 ? 1 : 0;
            if (hasForcedA !== hasForcedB) return hasForcedB - hasForcedA;
            if (hasForcedA === 1 && cntA !== cntB) return cntA - cntB;
            const commA = sessionCommonality.get(a.key) ?? 0;
            const commB = sessionCommonality.get(b.key) ?? 0;
            if (commA !== commB) return commB - commA;
            if (a.isMorning !== b.isMorning) return a.isMorning ? -1 : 1;
            return a.day - b.day;
          });
          const best = remaining.shift()!;
          chosen.push(best);
        }
      }

      // Ensure chosen sessions have enough total capacity for targetTeaching
      while (
        chosen.reduce((s, x) => s + x.cap, 0) < info.targetTeaching &&
        chosen.length < candidates.length
      ) {
        const nextCand = candidates.find((c) => !chosen.some((x) => x.key === c.key));
        if (!nextCand) break;
        chosen.push(nextCand);
      }

      for (const s of chosen) {
        sessionAssignedClasses.set(s.key, (sessionAssignedClasses.get(s.key) ?? 0) + 1);
      }
      dualSelectedSessions[cIdx] = chosen;
    }
  }

  for (let cIdx = 0; cIdx < numClasses; cIdx++) {
    const cls = classes[cIdx];
    const info = classAllSessionsInfo[cIdx];
    const classMorningDays = info.morningDays;
    const classAfternoonDays = info.afternoonDays;
    const targetTeaching = info.targetTeaching;
    const targetTotal = targetTeaching + 1;

    if (useDualPreferThree) {
      // Build uniform or split-block sessions of 3 or 4 teaching periods so teachers can cleanly
      // pack 3-period sessions (within [2..4]) with zero gaps and zero conflicts.
      const allSessions = dualSelectedSessions[cIdx];
      const activeCount = allSessions.length;

      const mTeach = Array<number>(numDays).fill(0);
      const aTeach = Array<number>(numDays).fill(0);

      let rem = targetTeaching;
      for (let i = 0; i < activeCount; i++) {
        const sess = allSessions[i];
        const give = Math.min(dualTargetMin, sess.cap, rem);
        if (sess.isMorning) mTeach[sess.day] += give;
        else aTeach[sess.day] += give;
        rem -= give;
      }

      // Distribute remaining teaching periods (+1 from 3 -> 4).
      // Prefer Wed AM, Tue/Fri AM, Thu AM, then Fri PM (for Grade 8), then Mon PM last so
      // classes with 9 sessions keep <= 7 total slots on Monday while 8-session classes (G8/G9)
      // cleanly reach 29 teaching periods (<= 7 teaching periods/day, 3-4 periods/session).
      const isBlockB =
        useHdtnSplitBlock &&
        (splitByGrade
          ? !(cls.grade === 6 || cls.grade === 9)
          : cIdx >= Math.floor(numClasses / 2));

      const afternoonUpgradeDays = [
        ...classAfternoonDays.filter((d) => d === 4),
        ...classAfternoonDays.filter((d) => d !== 4 && d !== 0),
        ...classAfternoonDays.filter((d) => d === 0),
      ];

      const rawUpgradeOrder: { day: number; isMorning: boolean }[] = isBlockB
        ? [
            ...(numDays > 2 ? [{ day: 2, isMorning: true }] : []), // Wed AM
            ...(numDays > 1 ? [{ day: 1, isMorning: true }] : []), // Tue AM
            ...(numDays > 3 ? [{ day: 3, isMorning: true }] : []), // Thu AM
            ...(numDays > 4 ? [{ day: 4, isMorning: true }] : []), // Fri AM
            ...(numDays > 5 ? [{ day: 5, isMorning: true }] : []), // Sat AM
            ...afternoonUpgradeDays.map((d) => ({ day: d, isMorning: false })),
          ]
        : [
            ...(numDays > 2 ? [{ day: 2, isMorning: true }] : []), // Wed AM
            ...(numDays > 1 ? [{ day: 1, isMorning: true }] : []), // Tue AM
            ...(numDays > 3 ? [{ day: 3, isMorning: true }] : []), // Thu AM
            ...(numDays > 4 ? [{ day: 4, isMorning: true }] : []), // Fri AM
            ...(numDays > 5 ? [{ day: 5, isMorning: true }] : []), // Sat AM
            ...afternoonUpgradeDays.map((d) => ({ day: d, isMorning: false })),
          ];

      const upgradeOrder = rawUpgradeOrder.filter((up) =>
        up.isMorning ? classMorningDays.includes(up.day) : classAfternoonDays.includes(up.day)
      );

      const preferredDayCap =
        preferMaxSevenPerDay && maxPerDay > 7 ? 7 : maxPerDay;

      // Pass 1: Respect strict <= preferredDayCap including Chào Cờ on Monday first
      for (const up of upgradeOrder) {
        if (rem <= 0) break;
        const d = up.day;
        const curDayTotal = (d === 0 ? 1 : 0) + mTeach[d] + aTeach[d];
        if (curDayTotal >= preferredDayCap) continue;
        if (up.isMorning) {
          const cap = d === 0 ? morningPeriods - 1 : morningPeriods;
          if (mTeach[d] > 0 && mTeach[d] < cap) {
            const add = Math.min(cap - mTeach[d], preferredDayCap - curDayTotal, rem);
            mTeach[d] += add;
            rem -= add;
          }
        } else {
          if (aTeach[d] > 0 && aTeach[d] < afternoonPeriods) {
            const add = Math.min(afternoonPeriods - aTeach[d], preferredDayCap - curDayTotal, rem);
            aTeach[d] += add;
            rem -= add;
          }
        }
      }

      // Pass 2: If a class still needs more periods (e.g., Grade 8/9 with 2 blocked sessions on Mon-Fri),
      // count <= preferredDayCap teaching periods (Monday: Chào Cờ + 3 Sáng + 4 Chiều = 7 teaching periods)
      for (const up of upgradeOrder) {
        if (rem <= 0) break;
        const d = up.day;
        const curDayTeaching = mTeach[d] + aTeach[d];
        if (curDayTeaching >= preferredDayCap) continue;
        if (up.isMorning) {
          const cap = d === 0 ? morningPeriods - 1 : morningPeriods;
          if (mTeach[d] > 0 && mTeach[d] < cap) {
            const add = Math.min(cap - mTeach[d], preferredDayCap - curDayTeaching, rem);
            mTeach[d] += add;
            rem -= add;
          }
        } else {
          if (aTeach[d] > 0 && aTeach[d] < afternoonPeriods) {
            const add = Math.min(afternoonPeriods - aTeach[d], preferredDayCap - curDayTeaching, rem);
            aTeach[d] += add;
            rem -= add;
          }
        }
      }

      // Pass 3: When 8 periods/day is allowed and preferred <= 7 was not enough, expand up to maxPerDay
      if (rem > 0 && maxPerDay > preferredDayCap) {
        for (const up of upgradeOrder) {
          if (rem <= 0) break;
          const d = up.day;
          const curDayTeaching = mTeach[d] + aTeach[d];
          if (curDayTeaching >= maxPerDay) continue;
          if (up.isMorning) {
            const cap = d === 0 ? morningPeriods - 1 : morningPeriods;
            if (mTeach[d] > 0 && mTeach[d] < cap) {
              const add = Math.min(cap - mTeach[d], maxPerDay - curDayTeaching, rem);
              mTeach[d] += add;
              rem -= add;
            }
          } else {
            if (aTeach[d] > 0 && aTeach[d] < afternoonPeriods) {
              const add = Math.min(afternoonPeriods - aTeach[d], maxPerDay - curDayTeaching, rem);
              aTeach[d] += add;
              rem -= add;
            }
          }
        }
      }

      // Fallback if any remainder still left (e.g., very small targetTeaching < activeCount*3)
      for (const sess of allSessions) {
        if (rem <= 0) break;
        const d = sess.day;
        const curDayTeaching = mTeach[d] + aTeach[d];
        if (curDayTeaching >= maxPerDay) continue;
        if (sess.isMorning && mTeach[d] < sess.cap) {
          const add = Math.min(sess.cap - mTeach[d], maxPerDay - curDayTeaching, rem);
          mTeach[d] += add;
          rem -= add;
        } else if (!sess.isMorning && aTeach[d] < sess.cap) {
          const add = Math.min(sess.cap - aTeach[d], maxPerDay - curDayTeaching, rem);
          aTeach[d] += add;
          rem -= add;
        }
      }

      for (let d = 0; d < numDays; d++) {
        morningActiveLen[cIdx][d] = (d === 0 ? 1 : 0) + mTeach[d];
        afternoonActiveLen[cIdx][d] = aTeach[d];
      }
      for (let d = 0; d < numDays; d++) {
        if (!classMorningDays.includes(d)) morningActiveLen[cIdx][d] = d === 0 ? 1 : 0;
        if (!classAfternoonDays.includes(d)) afternoonActiveLen[cIdx][d] = 0;
      }
    } else {
      const mAvailCount = classMorningDays.length;
      const morningCap = classMorningDays.reduce(
        (s, d) => s + (d === 0 ? morningPeriods : morningPeriods),
        0
      );
      const targetMorning = Math.min(morningCap, targetTotal);
      const targetAfternoon = Math.max(0, targetTotal - targetMorning);

      // Distribute morning slots evenly ONLY across allowed morning days for this class
      if (mAvailCount > 0) {
        const mBase = Math.floor(targetMorning / mAvailCount);
        const mRem = targetMorning % mAvailCount;
        for (const d of classMorningDays) morningActiveLen[cIdx][d] = Math.min(morningPeriods, mBase);
        for (let i = 0; i < mRem; i++) {
          const d = classMorningDays[(i + cIdx) % mAvailCount];
          if (morningActiveLen[cIdx][d] < morningPeriods) {
            morningActiveLen[cIdx][d]++;
          }
        }
      }
      if (morningActiveLen[cIdx][0] < 1) morningActiveLen[cIdx][0] = 1;

      // Distribute afternoon slots evenly ONLY across allowed afternoon days for this class
      const availCount = classAfternoonDays.length;
      if (availCount > 0 && targetAfternoon > 0) {
        const aBase = Math.floor(targetAfternoon / availCount);
        const aRem = targetAfternoon % availCount;
        for (const d of classAfternoonDays) {
          afternoonActiveLen[cIdx][d] = Math.min(afternoonPeriods, aBase);
        }
        for (let i = 0; i < aRem; i++) {
          const d = classAfternoonDays[(i + cIdx) % availCount];
          if (afternoonActiveLen[cIdx][d] < afternoonPeriods) {
            afternoonActiveLen[cIdx][d]++;
          }
        }
      }
      for (let d = 0; d < numDays; d++) {
        if (!classMorningDays.includes(d)) morningActiveLen[cIdx][d] = d === 0 ? 1 : 0;
        if (!classAfternoonDays.includes(d)) afternoonActiveLen[cIdx][d] = 0;
      }
    }
    const availCount = classAfternoonDays.length;

    // Ensure locked floors are covered in morning
    for (let d = 0; d < numDays; d++) {
      if (classMorningDays.includes(d)) {
        const minM = Math.max(d === 0 ? 1 : 0, lockedMaxMorning[cIdx][d] + 1);
        if (morningActiveLen[cIdx][d] < minM) {
          let deficit = minM - morningActiveLen[cIdx][d];
          morningActiveLen[cIdx][d] = minM;
          if (useDualPreferThree) {
            for (let od = numDays - 1; od >= 0 && deficit > 0; od--) {
              if (od === d || !classMorningDays.includes(od)) continue;
              const minTeachFloor = (od === 0 ? 1 : 0) + dualTargetMin;
              const floor = Math.max(minTeachFloor, lockedMaxMorning[cIdx][od] + 1);
              const spare = morningActiveLen[cIdx][od] - floor;
              if (spare > 0) {
                const take = Math.min(spare, deficit);
                morningActiveLen[cIdx][od] -= take;
                deficit -= take;
              }
            }
          }
          for (let od = numDays - 1; od >= 0 && deficit > 0; od--) {
            if (od === d || !classMorningDays.includes(od)) continue;
            const floor = Math.max(od === 0 ? 1 : 0, lockedMaxMorning[cIdx][od] + 1);
            const spare = morningActiveLen[cIdx][od] - floor;
            if (spare > 0) {
              const take = Math.min(spare, deficit);
              morningActiveLen[cIdx][od] -= take;
              deficit -= take;
            }
          }
        }
      }

      // Ensure locked floors are covered in afternoon (only on allowed afternoon days for this class)
      if (classAfternoonDays.includes(d)) {
        const minA = Math.max(0, lockedMaxAfternoon[cIdx][d] + 1);
        if (afternoonActiveLen[cIdx][d] < minA) {
          let deficit = minA - afternoonActiveLen[cIdx][d];
          afternoonActiveLen[cIdx][d] = minA;
          for (let i = availCount - 1; i >= 0 && deficit > 0; i--) {
            const od = classAfternoonDays[i];
            if (od === d) continue;
            const floor = Math.max(0, lockedMaxAfternoon[cIdx][od] + 1);
            const spare = afternoonActiveLen[cIdx][od] - floor;
            if (spare > 0) {
              const take = Math.min(spare, deficit);
              afternoonActiveLen[cIdx][od] -= take;
              deficit -= take;
            }
          }
        }
      }

      // Ensure total teaching slots on day d never exceed maxPerDay (7 teaching periods; Monday has +1 Chào Cờ)
      const daySlotCap = maxPerDay + (d === 0 ? 1 : 0);
      while (morningActiveLen[cIdx][d] + afternoonActiveLen[cIdx][d] > daySlotCap) {
        let shifted = false;
        const aFloor = Math.max(0, lockedMaxAfternoon[cIdx][d] + 1);
        const mFloor = Math.max(d === 0 ? 1 : 0, lockedMaxMorning[cIdx][d] + 1);

        if (afternoonActiveLen[cIdx][d] > aFloor) {
          afternoonActiveLen[cIdx][d]--;
          for (const od of classAfternoonDays) {
            const odCap = maxPerDay + (od === 0 ? 1 : 0);
            if (
              od !== d &&
              afternoonActiveLen[cIdx][od] < afternoonPeriods &&
              morningActiveLen[cIdx][od] + afternoonActiveLen[cIdx][od] < odCap
            ) {
              afternoonActiveLen[cIdx][od]++;
              break;
            }
          }
          shifted = true;
        } else if (morningActiveLen[cIdx][d] > mFloor) {
          morningActiveLen[cIdx][d]--;
          for (const od of classMorningDays) {
            const odCap = maxPerDay + (od === 0 ? 1 : 0);
            if (
              od !== d &&
              morningActiveLen[cIdx][od] < morningPeriods &&
              morningActiveLen[cIdx][od] + afternoonActiveLen[cIdx][od] < odCap
            ) {
              morningActiveLen[cIdx][od]++;
              break;
            }
          }
          shifted = true;
        }
        if (!shifted) break;
      }
    }
  }

  // Exact Dual Bundle + Konig Edge Coloring fast path when minTeacherPerSession >= 3
  // or when minTeacherPerSession === 2 with 3-period session preference enabled.
  // Cascading preferences when limitHeavyTeacherLoad is ON:
  //   1. Try <= 5 periods/day + 0 four-period sessions (2-period splits) + >= 2 periods/session FIRST!
  //   2. Fall back to <= 6 periods/day + 0 four-period sessions (with SA penalty minimizing 6-period days).
  //   3. Fall back to <= 6 periods/day without 2-period splits (minimal 4-period -> higher gap-fill),
  //      then <= 7 periods/day, then maxPerDay.
  if (useDualPreferThree) {
    const baseDayCaps: number[] =
      preferMaxSevenPerDay && maxPerDay > 7 ? [7, maxPerDay] : [maxPerDay];
    const dualDayCaps: number[] =
      limitHeavyTeacherLoad && maxPerDay >= 7 && !baseDayCaps.includes(6)
        ? [6, ...baseDayCaps]
        : baseDayCaps;
    const dualSessionCaps: number[] =
      preferSixSessions && (maxTeacherSessions === 0 || maxTeacherSessions > 6)
        ? [6, maxTeacherSessions]
        : [maxTeacherSessions];

    const canSplitFourToTwo =
      (limitHeavyTeacherLoad || gdtcRequireDoublePeriod) &&
      minTeacherPerSession <= 2 &&
      dualTargetMin === 3;

    type DualAttempt = {
      dayCap: number;
      sessCap: number;
      softSessCap?: number;
      allowTwo: boolean;
      fill: number;
      tighten?: boolean;
      restarts?: number;
      requireBothHalfStrict?: boolean;
    };
    const buildDualAttempts = (strictBothHalf: boolean): DualAttempt[] => {
      const list: DualAttempt[] = [];
      const tryUnderSix =
        preferUnderSixSessions && (maxTeacherSessions === 0 || maxTeacherSessions >= 5);
      const preferHeavyLoadBeforeUnderSix =
        limitHeavyTeacherLoad &&
        maxTeacherSessions !== 5 &&
        priorityRank('limitTeacherFourPerSessionAndSevenPerDay') <
          priorityRank(activeSessionPriorityKey);
      const preferGapsOverHeavyLoad =
        maxTeacherGapsPerWeek > 0 &&
        priorityRank('maxTeacherGapsPerWeek') <
          priorityRank('limitTeacherFourPerSessionAndSevenPerDay');

      const baseAllowTwo = gdtcRequireDoublePeriod && canSplitFourToTwo;
      if (!strictBothHalf) {
        // Compact best-effort fallback when 100% strict AM+PM is infeasible under tight busy/fixed slots
        if (tryUnderSix && canSplitFourToTwo && !preferHeavyLoadBeforeUnderSix) {
          if (maxPerDay >= 6) {
            list.push({
              dayCap: 6,
              sessCap: maxTeacherSessions,
              softSessCap: 5,
              allowTwo: true,
              fill: 0.0,
              tighten: false,
              restarts: 5,
              requireBothHalfStrict: false,
            });
          }
          if (maxPerDay >= 7) {
            list.push({
              dayCap: 7,
              sessCap: maxTeacherSessions,
              softSessCap: 5,
              allowTwo: true,
              fill: 0.0,
              tighten: false,
              restarts: 5,
              requireBothHalfStrict: false,
            });
          }
        }
        if (canSplitFourToTwo && maxPerDay >= 6) {
          list.push({
            dayCap: 6,
            sessCap: maxTeacherSessions,
            allowTwo: true,
            fill: 0.0,
            tighten: false,
            restarts: 5,
            requireBothHalfStrict: false,
          });
        }
        for (const dCap of maxPerDay >= 7 ? [6, 7] : [maxPerDay]) {
          list.push({
            dayCap: dCap,
            sessCap: maxTeacherSessions,
            softSessCap: tryUnderSix ? 5 : 0,
            allowTwo: baseAllowTwo,
            fill: preferGapsOverHeavyLoad ? 0.72 : 0.0,
            restarts: 4,
            requireBothHalfStrict: false,
          });
          list.push({
            dayCap: dCap,
            sessCap: maxTeacherSessions,
            allowTwo: baseAllowTwo,
            fill: 0.35,
            restarts: 3,
            requireBothHalfStrict: false,
          });
        }
        return list;
      }

      const pushUnderSixTier = () => {
        if (!tryUnderSix) return;
        if (canSplitFourToTwo) {
          if (maxPerDay >= 6) {
            list.push({
              dayCap: 6,
              sessCap: maxTeacherSessions,
              softSessCap: 5,
              allowTwo: true,
              fill: 0.0,
              tighten: false,
              restarts: 8,
              requireBothHalfStrict: true,
            });
          }
          if (maxPerDay >= 7) {
            list.push({
              dayCap: 7,
              sessCap: maxTeacherSessions,
              softSessCap: 5,
              allowTwo: true,
              fill: 0.0,
              tighten: false,
              restarts: 6,
              requireBothHalfStrict: true,
            });
          }
        }
        const underSixFills = preferGapsOverHeavyLoad ? [0.72, 0.35, 0.0] : [0.0, 0.35];
        for (const dCap of maxPerDay >= 7 ? [6, 7] : [maxPerDay]) {
          for (const fill of underSixFills) {
            list.push({
              dayCap: dCap,
              sessCap: maxTeacherSessions,
              softSessCap: 5,
              allowTwo: baseAllowTwo,
              fill,
              tighten: false,
              restarts: fill === underSixFills[0] ? 5 : 3,
              requireBothHalfStrict: true,
            });
          }
        }
      };

      const pushHeavyLoadPrimaryTier = () => {
        if (!limitHeavyTeacherLoad) return;
        // Minimize 4-period sessions AND 0 seven-period / eight-period days (<= 6 periods/day) AND 0 <2-period sessions
        if (canSplitFourToTwo && maxPerDay >= 6) {
          list.push({
            dayCap: 6,
            sessCap: maxTeacherSessions,
            allowTwo: true,
            fill: 0.0,
            tighten: false,
            restarts: 8,
            requireBothHalfStrict: true,
          });
        }
        // Minimize 4-period sessions AND strictly <= 7 periods/day (0 eight-period days, SA minimizes 7-period days)
        if (canSplitFourToTwo && maxPerDay >= 7) {
          list.push({
            dayCap: 7,
            sessCap: maxTeacherSessions,
            allowTwo: true,
            fill: 0.0,
            tighten: false,
            restarts: 6,
            requireBothHalfStrict: true,
          });
        }
      };

      // Respect user priority ordering between weekly session cap (<6b/<=5b) and minimizing 4t/session
      if (preferHeavyLoadBeforeUnderSix) {
        pushHeavyLoadPrimaryTier();
        pushUnderSixTier();
      } else {
        pushUnderSixTier();
        pushHeavyLoadPrimaryTier();
      }

      if (limitHeavyTeacherLoad) {
        const standardFills = preferGapsOverHeavyLoad
          ? [0.72, 1.0, 0.35, 0.0]
          : [0.0, 0.35, 0.72, 1.0];
        // Standard fallback cascade across dayCaps (6 -> 7 -> maxPerDay)
        for (const dayCap of dualDayCaps) {
          if (canSplitFourToTwo && dayCap > 6) {
            list.push({
              dayCap,
              sessCap: maxTeacherSessions,
              allowTwo: true,
              fill: 0.0,
              tighten: false,
              restarts: 4,
              requireBothHalfStrict: true,
            });
          }
          for (const sessCap of [maxTeacherSessions]) {
            if (dayCap === 6) {
              list.push({
                dayCap,
                sessCap,
                allowTwo: baseAllowTwo,
                fill: standardFills[0],
                tighten: true,
                requireBothHalfStrict: true,
              });
            }
            for (const fill of standardFills) {
              list.push({
                dayCap,
                sessCap,
                allowTwo: baseAllowTwo,
                fill,
                requireBothHalfStrict: true,
              });
            }
          }
        }
      } else {
        for (const dayCap of dualDayCaps) {
          for (const sessCap of dualSessionCaps) {
            if (gdtcRequireDoublePeriod && canSplitFourToTwo) {
              list.push({
                dayCap,
                sessCap,
                allowTwo: true,
                fill: 0.72,
                restarts: 6,
                requireBothHalfStrict: true,
              });
              list.push({
                dayCap,
                sessCap,
                allowTwo: true,
                fill: 0.0,
                restarts: 6,
                requireBothHalfStrict: true,
              });
            }
            list.push({
              dayCap,
              sessCap,
              allowTwo: false,
              fill: 1.0,
              requireBothHalfStrict: true,
            });
            list.push({
              dayCap,
              sessCap,
              allowTwo: false,
              fill: 0.72,
              requireBothHalfStrict: true,
            });
            list.push({
              dayCap,
              sessCap,
              allowTwo: false,
              fill: 0.0,
              requireBothHalfStrict: true,
            });
          }
        }
      }
      return list;
    };

    // First try strict AM+PM for 100% of eligible teachers; if infeasible under custom busy/fixed
    // constraints, automatically fall back to best-effort ("Nếu được") AM+PM optimization.
    // Deduplicate identical normalized attempts to eliminate redundant solver restarts.
    const rawDualAttempts: DualAttempt[] = [
      ...buildDualAttempts(true),
      ...(teacherBothMorningAndAfternoon ? buildDualAttempts(false) : []),
    ];
    const seenDualAttemptKeys = new Set<string>();
    const dualAttempts: DualAttempt[] = [];
    for (const att of rawDualAttempts) {
      const effSoft =
        att.softSessCap && att.softSessCap > 0 && (att.sessCap === 0 || att.softSessCap < att.sessCap)
          ? att.softSessCap
          : 0;
      const key = `${att.dayCap}|${att.sessCap}|${effSoft}|${att.allowTwo ? 1 : 0}|${att.fill}|${att.tighten ? 1 : 0}|${att.requireBothHalfStrict ?? true ? 1 : 0}`;
      if (seenDualAttemptKeys.has(key)) continue;
      seenDualAttemptKeys.add(key);
      dualAttempts.push({ ...att, softSessCap: effSoft });
    }

    let dualSolved: ReturnType<typeof trySolveMinSessionDual> = null;
    for (const attempt of dualAttempts) {
      dualSolved = trySolveMinSessionDual(
        classes,
        teachers,
        assignments,
        mergedLockedSlots,
        morningActiveLen,
        afternoonActiveLen,
        numDays,
        morningPeriods,
        totalGridPeriods,
        attempt.dayCap,
        dualTargetMin,
        attempt.sessCap,
        maxTeacherGapsPerWeek,
        attempt.fill,
        noWedAfternoon,
        hdtnMaxOnePerDay,
        gdtcMaxOnePerDaySpaced,
        gdtcRequireDoublePeriod,
        englishMaxOnePerSession,
        mathLitMaxTwoAdjacentPerSession,
        noItAfterPe,
        noMusicArtOverlap,
        homeroomTeachMondayMorning,
        teacherBothMorningAndAfternoon,
        teacherUnavailable,
        attempt.allowTwo,
        limitHeavyTeacherLoad,
        attempt.restarts,
        attempt.tighten ?? false,
        attempt.requireBothHalfStrict ?? true,
        attempt.softSessCap ?? 0,
        dualPriorityScales
      );
      if (dualSolved) break;
    }

    if (dualSolved) {
      const finalSlots: TimetableSlot[] = [];
      for (let c = 0; c < numClasses; c++) {
        for (let d = 0; d < numDays; d++) {
          for (let p = 0; p < totalGridPeriods; p++) {
            const s = dualSolved.grid[c][d][p];
            if (s) finalSlots.push({ ...s, day: d, period: p });
          }
        }
      }

      let totalRequiredDual = numClasses;
      for (const a of assignments) {
        if (classIdxMap.has(a.classId)) totalRequiredDual += a.periodsPerWeek;
      }

      let totalTeacherGaps = 0;
      for (const t of teachers) {
        for (let d = 0; d < numDays; d++) {
          const mPs = finalSlots
            .filter((s) => s.teacherId === t.id && s.day === d && s.period < morningPeriods)
            .map((s) => s.period)
            .sort((a, b) => a - b);
          if (mPs.length >= 2) {
            totalTeacherGaps += mPs[mPs.length - 1] - mPs[0] + 1 - mPs.length;
          }
          const aPs = finalSlots
            .filter((s) => s.teacherId === t.id && s.day === d && s.period >= morningPeriods)
            .map((s) => s.period)
            .sort((a, b) => a - b);
          if (aPs.length >= 2) {
            totalTeacherGaps += aPs[aPs.length - 1] - aPs[0] + 1 - aPs.length;
          }
        }
      }

      let doublePeriodsRequested = 0;
      let doublePeriodsSatisfied = 0;
      for (const a of assignments) {
        const wantsDouble = a.allowDoublePeriod || (gdtcRequireDoublePeriod && isPeSubject(a.subject));
        if (!wantsDouble || a.periodsPerWeek < 2) continue;
        doublePeriodsRequested++;
        let foundPair = false;
        for (let d = 0; d < numDays; d++) {
          const ps = finalSlots
            .filter((s) => s.assignmentId === a.id && s.day === d)
            .map((s) => s.period)
            .sort((a2, b2) => a2 - b2);
          for (let i = 1; i < ps.length; i++) {
            if (ps[i] - ps[i - 1] === 1 && sameSession(ps[i - 1], ps[i])) {
              foundPair = true;
              break;
            }
          }
          if (foundPair) break;
        }
        if (foundPair) doublePeriodsSatisfied++;
      }

      return {
        slots: finalSlots,
        unplaced: [],
        metrics: {
          totalPlaced: finalSlots.length,
          totalRequired: totalRequiredDual,
          unplacedCount: 0,
          totalTeacherGaps,
          doublePeriodsSatisfied,
          doublePeriodsRequested,
          elapsedMs: Math.round(performance.now() - startTime),
          iterations: dualSolved.iterations,
        },
      };
    }
  }

  const isActiveSlot = (cIdx: number, d: number, p: number): boolean => {
    if (p < morningPeriods) return p < morningActiveLen[cIdx][d];
    return p - morningPeriods < afternoonActiveLen[cIdx][d];
  };

  const getActivePeriods = (cIdx: number, d: number): number[] => {
    const res: number[] = [];
    for (let p = 0; p < morningActiveLen[cIdx][d]; p++) res.push(p);
    for (let a = 0; a < afternoonActiveLen[cIdx][d]; a++) res.push(morningPeriods + a);
    return res;
  };

  const countTeacherDayPeriods = (teacherId: string, d: number): number => {
    const row = ensureTeacherMatrix(teacherId)[d];
    let count = 0;
    for (let p = 0; p < totalGridPeriods; p++) {
      if (row[p] !== -1) count++;
    }
    return count;
  };

  const isTeacherFree = (teacherId: string, d: number, p: number): boolean => {
    if (isBlockedAfternoon(d, p)) return false;
    if (teacherUnavailable.get(teacherId)?.has(slotKey(d, p))) return false;
    const mat = ensureTeacherMatrix(teacherId);
    if (mat[d][p] !== -1) return false;
    // Hard constraint: max 7 periods/day per teacher (and naturally <= 4/session)
    if (countTeacherDayPeriods(teacherId, d) >= maxPerDay) return false;
    return true;
  };

  const placeSlot = (
    cIdx: number,
    d: number,
    p: number,
    unit: PendingUnit
  ): TimetableSlot => {
    const slot: TimetableSlot = {
      id: makeSlotId(unit.classId, d, p),
      classId: unit.classId,
      day: d,
      period: p,
      subject: unit.subject,
      teacherId: unit.teacherId,
      assignmentId: unit.assignmentId,
      locked: false,
    };
    grid[cIdx][d][p] = slot;
    ensureTeacherMatrix(unit.teacherId)[d][p] = cIdx;
    return slot;
  };

  // Compute remaining units with MRV sorting
  const teacherTotalRemaining = new Map<string, number>();
  const pendingPairs: PendingUnit[] = [];
  const pendingSingles: PendingUnit[] = [];
  let totalRequired = numClasses; // Chào Cờ for each class

  for (const a of assignments) {
    const cIdx = classIdxMap.get(a.classId);
    if (cIdx === undefined) continue;
    totalRequired += a.periodsPerWeek;
    const already = placedPerAssignment.get(a.id) ?? 0;
    let remaining = Math.max(0, a.periodsPerWeek - already);
    teacherTotalRemaining.set(
      a.teacherId,
      (teacherTotalRemaining.get(a.teacherId) ?? 0) + remaining
    );

    const effDoublePeriod =
      a.allowDoublePeriod || (gdtcRequireDoublePeriod && isPeSubject(a.subject));
    const baseUnit: PendingUnit = {
      assignmentId: a.id,
      classId: a.classId,
      classIdx: cIdx,
      teacherId: a.teacherId,
      subject: a.subject,
      allowDoublePeriod: effDoublePeriod,
      totalWeeklyPeriods: a.periodsPerWeek,
    };

    if (effDoublePeriod && remaining >= 2) {
      const numPairs =
        gdtcRequireDoublePeriod && isPeSubject(a.subject)
          ? Math.floor(remaining / 2)
          : a.periodsPerWeek >= 4
            ? 1
            : Math.floor(remaining / 2);
      for (let i = 0; i < numPairs; i++) {
        pendingPairs.push(baseUnit);
        remaining -= 2;
      }
    }
    while (remaining > 0) {
      pendingSingles.push(baseUnit);
      remaining--;
    }
  }

  const mrvWeight = (u: PendingUnit): number => {
    const tLoad = teacherTotalRemaining.get(u.teacherId) ?? 0;
    const unavail = teacherUnavailable.get(u.teacherId)?.size ?? 0;
    return tLoad * 3 + unavail * 4 + u.totalWeeklyPeriods;
  };

  const jitter = () => (Math.random() - 0.5) * 2;
  pendingPairs.sort((a, b) => {
    if (gdtcRequireDoublePeriod) {
      const peA = isPeSubject(a.subject) ? 1 : 0;
      const peB = isPeSubject(b.subject) ? 1 : 0;
      if (peB !== peA) return peB - peA;
    }
    return mrvWeight(b) - mrvWeight(a) + jitter();
  });
  pendingSingles.sort((a, b) => mrvWeight(b) - mrvWeight(a) + jitter());

  const homeroomTeacherIds = new Set<string>();
  const homeroomClassByTeacher = new Map<string, string>();
  for (const t of teachers) {
    if (t.roles.includes('homeroom') || Boolean(t.homeroomClassId)) {
      homeroomTeacherIds.add(t.id);
      if (t.homeroomClassId) homeroomClassByTeacher.set(t.id, t.homeroomClassId);
    }
  }

  // Heuristic score for placing a single lesson at (cIdx, d, p)
  const scoreSinglePlacement = (u: PendingUnit, d: number, p: number): number => {
    let score = 0;
    if (homeroomTeachMondayMorning && homeroomTeacherIds.has(u.teacherId) && d === 0 && isMorning(p)) {
      const tRow0 = ensureTeacherMatrix(u.teacherId)[0];
      let monAmCnt = 0;
      for (let pp = 0; pp < morningPeriods; pp++) {
        if (tRow0[pp] !== -1) monAmCnt++;
      }
      if (monAmCnt === 0) {
        score -= 260;
      }
      if (homeroomClassByTeacher.get(u.teacherId) === u.classId) {
        score -= 25;
      }
    }
    if (teacherBothMorningAndAfternoon) {
      const tMatCheck = ensureTeacherMatrix(u.teacherId);
      let hasAm = false;
      let hasPm = false;
      for (let od = 0; od < numDays && (!hasAm || !hasPm); od++) {
        for (let pp = 0; pp < morningPeriods && !hasAm; pp++) {
          if (tMatCheck[od][pp] !== -1) hasAm = true;
        }
        for (let pp = morningPeriods; pp < totalGridPeriods && !hasPm; pp++) {
          if (tMatCheck[od][pp] !== -1) hasPm = true;
        }
      }
      if ((hasAm && !hasPm && !isMorning(p)) || (!hasAm && hasPm && isMorning(p))) {
        score -= 48;
      }
    }
    if (noMusicArtOverlap && (isMusicSubject(u.subject) || isArtSubject(u.subject))) {
      const uIsMusic = isMusicSubject(u.subject);
      const pStart = isMorning(p) ? 0 : morningPeriods;
      const pEnd = isMorning(p) ? morningPeriods : totalGridPeriods;
      let oppSamePeriod = false;
      let oppSameSession = false;
      for (let ci = 0; ci < numClasses; ci++) {
        const atP = grid[ci][d][p];
        if (atP && !atP.isFlagSalute && (uIsMusic ? isArtSubject(atP.subject) : isMusicSubject(atP.subject))) {
          oppSamePeriod = true;
        }
        if (!oppSameSession) {
          for (let pp = pStart; pp < pEnd; pp++) {
            const sl = grid[ci][d][pp];
            if (sl && !sl.isFlagSalute && (uIsMusic ? isArtSubject(sl.subject) : isMusicSubject(sl.subject))) {
              oppSameSession = true;
              break;
            }
          }
        }
      }
      if (oppSamePeriod) score += 1400;
      if (oppSameSession) score += 360 * musicArtPriorityScale;
    }
    let sameSubjDay = 0;
    let sameSubjSession = 0;
    let adjSameSubjSameSession = false;

    for (let pp = 0; pp < totalGridPeriods; pp++) {
      const s = grid[u.classIdx][d][pp];
      if (s && s.subject === u.subject) {
        sameSubjDay++;
        if (sameSession(pp, p)) {
          sameSubjSession++;
          if (Math.abs(pp - p) === 1) {
            adjSameSubjSameSession = true;
          }
        }
      }
    }
    if (hdtnMaxOnePerDay && u.subject === 'HĐTN') {
      if (sameSubjDay >= 1) score += 380;
    } else if (gdtcMaxOnePerDaySpaced && isPeSubject(u.subject)) {
      if (sameSubjDay >= 1) score += 1200;
    } else if (gdtcRequireDoublePeriod && isPeSubject(u.subject)) {
      if (sameSubjSession >= 2) score += 1400;
      else if (sameSubjSession === 1 && adjSameSubjSameSession) score -= 120;
      else if (sameSubjSession === 1 && !adjSameSubjSameSession) score += 1200;
      else if (sameSubjDay >= 1) score += 1200;
    } else if (englishMaxOnePerSession && u.subject === 'Tiếng Anh') {
      if (sameSubjSession >= 1) score += 1200;
      else if (sameSubjDay >= 1) score += 32;
    } else if (mathLitMaxTwoAdjacentPerSession && isMathOrLitSubject(u.subject)) {
      const mlKey = getMathOrLitSubjectKey(u.subject);
      if (sameSubjSession >= 2 || sameSubjDay >= 2) score += 1400;
      else if (sameSubjSession === 1 && adjSameSubjSameSession) score -= 22;
      else if (sameSubjSession === 1 && !adjSameSubjSameSession) score += 1200;
      else if (sameSubjDay >= 1) score += 1200; // same day other half-session => 1 session apart (< 2)
      // Avoid placing in immediately adjacent half-session (Chiều hôm trước <-> Sáng hôm sau)
      const curHalf = d * 2 + (isMorning(p) ? 0 : 1);
      for (const adjHalf of [curHalf - 1, curHalf + 1]) {
        if (adjHalf < 0 || adjHalf >= numDays * 2) continue;
        const ad = Math.floor(adjHalf / 2);
        const aStart = adjHalf % 2 === 0 ? 0 : morningPeriods;
        const aEnd = adjHalf % 2 === 0 ? morningPeriods : totalGridPeriods;
        let hasAdj = false;
        for (let ap = aStart; ap < aEnd; ap++) {
          if (getMathOrLitSubjectKey(grid[u.classIdx][ad][ap]?.subject) === mlKey) {
            hasAdj = true;
            break;
          }
        }
        if (hasAdj) score += 1200;
      }
    } else if (u.allowDoublePeriod) {
      if (sameSubjDay === 1 && adjSameSubjSameSession) score -= 14;
      else if (sameSubjDay === 1 && !adjSameSubjSameSession) score += 22;
      else if (sameSubjDay >= 2) score += 42;
    } else {
      if (sameSubjDay >= 1) score += 32;
    }

    // Hard preference: do not schedule Tin học immediately after GDTC in the same session
    if (noItAfterPe) {
      if (
        u.subject === 'Tin học' &&
        p > 0 &&
        sameSession(p - 1, p) &&
        isPeSubject(grid[u.classIdx][d][p - 1]?.subject)
      ) {
        score += 1200;
      }
      if (
        isPeSubject(u.subject) &&
        p + 1 < totalGridPeriods &&
        sameSession(p, p + 1) &&
        grid[u.classIdx][d][p + 1]?.subject === 'Tin học'
      ) {
        score += 1200;
      }
    }

    // Teacher adjacency, session consolidation (>= minTeacherPerSession), and gaps INSIDE the same session
    const tMat = ensureTeacherMatrix(u.teacherId);
    const tRow = tMat[d];
    const sessStart = isMorning(p) ? 0 : morningPeriods;
    const sessEnd = isMorning(p) ? morningPeriods : totalGridPeriods;
    let hasBefore = false;
    let hasAfter = false;
    let hasAdj = false;
    let sessCount = 0;
    let dayCount = 0;

    for (let pp = 0; pp < totalGridPeriods; pp++) {
      if (tRow[pp] !== -1) {
        dayCount++;
        if (pp >= sessStart && pp < sessEnd) {
          sessCount++;
          if (Math.abs(pp - p) === 1) hasAdj = true;
          if (pp < p) hasBefore = true;
          if (pp > p) hasAfter = true;
        }
      }
    }

    if (minTeacherPerSession >= 2) {
      if (sessCount > 0 && sessCount < minTeacherPerSession) {
        // Strongly attract into an already-started session to reach >= minTeacherPerSession
        score -= 52;
      } else if (preferThreePerSession && sessCount === 2) {
        // Prefer growing a 2-period session into a 3-period session
        score -= 26;
      } else if (preferThreePerSession && sessCount === 3) {
        // Prefer keeping a 3-period session at 3 rather than expanding to 4 when avoidable
        score += 12;
      } else if (sessCount >= minTeacherPerSession && sessCount < 4) {
        score -= 10;
      } else if (sessCount === 0) {
        // Check if teacher already has incomplete (< minTeacherPerSession) sessions elsewhere
        let hasIncompleteOther = false;
        let hasTwoSessionOther = false;
        for (let od = 0; od < numDays; od++) {
          let mC = 0;
          for (let pp = 0; pp < morningPeriods; pp++) if (tMat[od][pp] !== -1) mC++;
          if (mC > 0 && mC < minTeacherPerSession) hasIncompleteOther = true;
          if (mC === 2) hasTwoSessionOther = true;
          let aC = 0;
          for (let pp = morningPeriods; pp < totalGridPeriods; pp++) if (tMat[od][pp] !== -1) aC++;
          if (aC > 0 && aC < minTeacherPerSession) hasIncompleteOther = true;
          if (aC === 2) hasTwoSessionOther = true;
        }
        if (hasIncompleteOther) score += 44;
        else if (preferThreePerSession && hasTwoSessionOther) score += 16;
      }
    }

    // Encourage homeroom teachers to receive at least one period on Monday morning
    if (
      homeroomTeachMondayMorning &&
      d === 0 &&
      isMorning(p) &&
      sessCount === 0 &&
      teachers.some(
        (t) => t.id === u.teacherId && (t.roles.includes('homeroom') || Boolean(t.homeroomClassId))
      )
    ) {
      score -= 48;
    }

    // Strongly discourage opening a new teaching session when teacher is already at/above their max sessions
    const tMaxSess = teacherMaxSessionsMap.get(u.teacherId) ?? maxTeacherSessions;
    const tExplicitCap = teacherExplicitMaxSess.has(u.teacherId);
    if (tMaxSess > 0 && sessCount === 0) {
      let activeSessions = 0;
      for (let od = 0; od < numDays; od++) {
        let hasM = false;
        for (let pp = 0; pp < morningPeriods; pp++) {
          if (tMat[od][pp] !== -1) {
            hasM = true;
            break;
          }
        }
        if (hasM) activeSessions++;
        let hasA = false;
        for (let pp = morningPeriods; pp < totalGridPeriods; pp++) {
          if (tMat[od][pp] !== -1) {
            hasA = true;
            break;
          }
        }
        if (hasA) activeSessions++;
      }
      if (activeSessions >= tMaxSess) {
        score += 180;
      } else if (!tExplicitCap && preferSixSessions && tMaxSess > 6 && activeSessions >= 6) {
        score += 42;
      } else if (activeSessions === tMaxSess - 1) {
        score += 12;
      }
    }

    if (hasAdj) score -= 14;
    if (hasBefore && hasAfter && !hasAdj) score -= 10; // fills an internal session gap
    if (sessCount > 0 && !hasAdj) score += 18; // creates an internal session gap
    if (limitHeavyTeacherLoad && sessCount >= 3) {
      score += 14; // discourage 4-period teaching sessions when avoidable
    }
    if (limitHeavyTeacherLoad && dayCount >= 6) {
      score += dayCount >= 7 ? 78 : 28; // strongly avoid 8-period days (>7t) and discourage 7-period days
    } else if (preferMaxSevenPerDay && maxPerDay > 7 && dayCount >= 7) {
      score += 48; // strong preference to stay <= 7 periods/day when 8 is permitted
    } else if (dayCount >= 6) {
      score += 8; // discourage overloading a teacher on one day
    }

    if (u.totalWeeklyPeriods <= 3) {
      for (const adjD of [d - 1, d + 1]) {
        if (adjD >= 0 && adjD < numDays) {
          for (let pp = 0; pp < totalGridPeriods; pp++) {
            if (grid[u.classIdx][adjD][pp]?.subject === u.subject) {
              score += 3;
              break;
            }
          }
        }
      }
    }

    return score + Math.random() * 1.5;
  };

  // 4A. Place Double-Period Pairs strictly WITHIN the same session (never across lunch break)
  for (const pair of pendingPairs) {
    let bestD = -1;
    let bestP = -1;
    let bestScore = Infinity;

    for (let d = 0; d < numDays; d++) {
      // Check morning pairs (0..morningActiveLen-2) and afternoon pairs (morningPeriods..morningPeriods+afternoonActiveLen-2)
      const pairStarts: number[] = [];
      for (let p = 0; p + 1 < morningActiveLen[pair.classIdx][d]; p++) {
        pairStarts.push(p);
      }
      for (let a = 0; a + 1 < afternoonActiveLen[pair.classIdx][d]; a++) {
        pairStarts.push(morningPeriods + a);
      }

      for (const p of pairStarts) {
        if (grid[pair.classIdx][d][p] !== null || grid[pair.classIdx][d][p + 1] !== null) {
          continue;
        }
        if (!isTeacherFree(pair.teacherId, d, p) || !isTeacherFree(pair.teacherId, d, p + 1)) {
          continue;
        }
        if (countTeacherDayPeriods(pair.teacherId, d) + 2 > maxPerDay) continue;

        let alreadyOnDay = false;
        for (let pp = 0; pp < totalGridPeriods; pp++) {
          if (grid[pair.classIdx][d][pp]?.subject === pair.subject) {
            alreadyOnDay = true;
            break;
          }
        }
        if (alreadyOnDay) continue;

        const s =
          scoreSinglePlacement(pair, d, p) + scoreSinglePlacement(pair, d, p + 1) - 10;
        if (s < bestScore) {
          bestScore = s;
          bestD = d;
          bestP = p;
        }
      }
    }

    if (bestD !== -1) {
      placeSlot(pair.classIdx, bestD, bestP, pair);
      placeSlot(pair.classIdx, bestD, bestP + 1, pair);
    } else {
      pendingSingles.push(pair, pair);
    }
  }

  pendingSingles.sort((a, b) => mrvWeight(b) - mrvWeight(a) + jitter());

  // 4B. Place Singles with multi-stage Ejection / Augmenting Swap Repair
  const unplacedMap = new Map<string, UnplacedUnit>();

  const tryDirectPlace = (u: PendingUnit): boolean => {
    let bestD = -1;
    let bestP = -1;
    let bestScore = Infinity;

    for (let d = 0; d < numDays; d++) {
      for (const p of getActivePeriods(u.classIdx, d)) {
        if (grid[u.classIdx][d][p] !== null) continue;
        if (!isTeacherFree(u.teacherId, d, p)) continue;
        const sc = scoreSinglePlacement(u, d, p);
        if (sc < bestScore) {
          bestScore = sc;
          bestD = d;
          bestP = p;
        }
      }
    }
    if (bestD !== -1) {
      placeSlot(u.classIdx, bestD, bestP, u);
      return true;
    }
    return false;
  };

  const tryIntraClassRepair = (u: PendingUnit): boolean => {
    const emptySlots: [number, number][] = [];
    for (let d = 0; d < numDays; d++) {
      for (const p of getActivePeriods(u.classIdx, d)) {
        if (grid[u.classIdx][d][p] === null) emptySlots.push([d, p]);
      }
    }
    if (emptySlots.length === 0) return false;

    for (let d1 = 0; d1 < numDays; d1++) {
      for (const p1 of getActivePeriods(u.classIdx, d1)) {
        const existing = grid[u.classIdx][d1][p1];
        if (!existing || existing.locked || existing.isFlagSalute || !existing.teacherId) continue;
        if (!isTeacherFree(u.teacherId, d1, p1)) continue;

        for (const [d2, p2] of emptySlots) {
          if (isTeacherFree(existing.teacherId, d2, p2)) {
            const oldMat = ensureTeacherMatrix(existing.teacherId);
            oldMat[d1][p1] = -1;
            oldMat[d2][p2] = u.classIdx;
            grid[u.classIdx][d2][p2] = { ...existing, day: d2, period: p2 };
            grid[u.classIdx][d1][p1] = null;
            placeSlot(u.classIdx, d1, p1, u);
            return true;
          }
        }
      }
    }
    return false;
  };

  const tryCrossClassRepair = (u: PendingUnit): boolean => {
    const tMat = ensureTeacherMatrix(u.teacherId);
    for (let d = 0; d < numDays; d++) {
      for (const p of getActivePeriods(u.classIdx, d)) {
        if (grid[u.classIdx][d][p] !== null) continue;
        if (teacherUnavailable.get(u.teacherId)?.has(slotKey(d, p))) continue;

        const blockingClassIdx = tMat[d][p];
        if (blockingClassIdx === -1 || blockingClassIdx === u.classIdx) continue;
        const blockingSlot = grid[blockingClassIdx][d][p];
        if (!blockingSlot || blockingSlot.locked || blockingSlot.isFlagSalute) continue;

        // Option B1: Move blockingSlot to an empty active slot in blockingClassIdx
        for (let bd = 0; bd < numDays; bd++) {
          for (const bp of getActivePeriods(blockingClassIdx, bd)) {
            if (grid[blockingClassIdx][bd][bp] !== null) continue;
            if (!isTeacherFree(u.teacherId, bd, bp)) continue;

            tMat[d][p] = -1;
            tMat[bd][bp] = blockingClassIdx;
            grid[blockingClassIdx][bd][bp] = { ...blockingSlot, day: bd, period: bp };
            grid[blockingClassIdx][d][p] = null;
            placeSlot(u.classIdx, d, p, u);
            return true;
          }
        }

        // Option B2: Swap blockingSlot with another unlocked slot in blockingClassIdx
        for (let bd = 0; bd < numDays; bd++) {
          for (const bp of getActivePeriods(blockingClassIdx, bd)) {
            if (bd === d && bp === p) continue;
            const otherSlot = grid[blockingClassIdx][bd][bp];
            if (!otherSlot || otherSlot.locked || otherSlot.isFlagSalute || !otherSlot.teacherId) {
              continue;
            }
            if (otherSlot.teacherId === u.teacherId) continue;

            if (
              isTeacherFree(u.teacherId, bd, bp) &&
              isTeacherFree(otherSlot.teacherId, d, p)
            ) {
              const otherMat = ensureTeacherMatrix(otherSlot.teacherId);
              tMat[d][p] = -1;
              tMat[bd][bp] = blockingClassIdx;
              otherMat[bd][bp] = -1;
              otherMat[d][p] = blockingClassIdx;

              grid[blockingClassIdx][bd][bp] = { ...blockingSlot, day: bd, period: bp };
              grid[blockingClassIdx][d][p] = { ...otherSlot, day: d, period: p };
              placeSlot(u.classIdx, d, p, u);
              return true;
            }
          }
        }
      }
    }
    return false;
  };

  // Repair C: Shift 1 trailing afternoon capacity between days (preserving <= 7/day & trailing 'X')
  const tryShiftCapacityRepair = (u: PendingUnit): boolean => {
    let emptyDay = -1;
    for (let d = 0; d < numDays; d++) {
      const aLen = afternoonActiveLen[u.classIdx][d];
      if (aLen > 0) {
        const tailP = morningPeriods + aLen - 1;
        if (
          grid[u.classIdx][d][tailP] === null &&
          lockedMaxAfternoon[u.classIdx][d] < aLen - 1
        ) {
          emptyDay = d;
          break;
        }
      }
    }
    if (emptyDay === -1) return false;

    for (const dGrow of availableAfternoonDays) {
      if (dGrow === emptyDay) continue;
      if (isBlockedForClass(u.classIdx, dGrow, morningPeriods)) continue;
      const aLen = afternoonActiveLen[u.classIdx][dGrow];
      if (aLen >= afternoonPeriods) continue;
      const dayCap = maxPerDay + (dGrow === 0 ? 1 : 0);
      if (morningActiveLen[u.classIdx][dGrow] + aLen + 1 > dayCap) continue;
      const targetP = morningPeriods + aLen;
      if (isTeacherFree(u.teacherId, dGrow, targetP)) {
        afternoonActiveLen[u.classIdx][emptyDay]--;
        afternoonActiveLen[u.classIdx][dGrow]++;
        placeSlot(u.classIdx, dGrow, targetP, u);
        return true;
      }
    }
    return false;
  };

  for (const u of pendingSingles) {
    const placed =
      tryDirectPlace(u) ||
      tryIntraClassRepair(u) ||
      tryCrossClassRepair(u) ||
      tryShiftCapacityRepair(u);

    if (!placed) {
      const existing = unplacedMap.get(u.assignmentId);
      if (existing) {
        existing.remainingPeriods++;
      } else {
        unplacedMap.set(u.assignmentId, {
          assignmentId: u.assignmentId,
          classId: u.classId,
          teacherId: u.teacherId,
          subject: u.subject,
          remainingPeriods: 1,
          reason:
            'Không đủ khung tiết trống tương thích giữa lớp và lịch bận của giáo viên (hãy thử bật Thứ 7 hoặc giảm tiết khóa/bận).',
        });
      }
    }
  }

  // 5. Phase 2: Simulated Annealing Optimization (Session-Aware Soft Constraints)
  const allowDoubleLookup = new Map<string, boolean>();
  const weeklyPeriodsLookup = new Map<string, number>();
  const subjectLookup = new Map<string, string>();
  for (const a of assignments) {
    allowDoubleLookup.set(a.id, a.allowDoublePeriod);
    weeklyPeriodsLookup.set(a.id, a.periodsPerWeek);
    subjectLookup.set(a.id, a.subject);
  }

  const teacherWeeklyTotal = new Map<string, number>();
  const teacherNonHdtnFallback = new Map<string, number>();
  const teacherHdtnClassesFallback = new Map<string, Set<string>>();
  for (const a of assignments) {
    teacherWeeklyTotal.set(
      a.teacherId,
      (teacherWeeklyTotal.get(a.teacherId) ?? 0) + a.periodsPerWeek
    );
    if (a.subject === 'HĐTN') {
      let s = teacherHdtnClassesFallback.get(a.teacherId);
      if (!s) {
        s = new Set<string>();
        teacherHdtnClassesFallback.set(a.teacherId, s);
      }
      s.add(a.classId);
    } else {
      teacherNonHdtnFallback.set(
        a.teacherId,
        (teacherNonHdtnFallback.get(a.teacherId) ?? 0) + a.periodsPerWeek
      );
    }
  }

  const isExemptFromMinSession = (teacherId: string): boolean => {
    const total = teacherWeeklyTotal.get(teacherId) ?? 0;
    if (total < minTeacherPerSession) return true;
    if (hdtnMaxOnePerDay) {
      const maxFeasible =
        (teacherNonHdtnFallback.get(teacherId) ?? 0) +
        (teacherHdtnClassesFallback.get(teacherId)?.size ?? 0);
      if (maxFeasible < minTeacherPerSession) return true;
    }
    return false;
  };

  const canPartitionFallback = (val: number): boolean => {
    if (val === 0) return true;
    if (val < minTeacherPerSession) return false;
    const r = val % minTeacherPerSession;
    return r * (minTeacherPerSession + 1) <= val;
  };

  const isMonAmTwoAllowanceTeacher = (teacherId: string): boolean => {
    if (!homeroomTeachMondayMorning || minTeacherPerSession < 3) return false;
    if (!homeroomTeacherIds.has(teacherId)) return false;
    const tot = teacherWeeklyTotal.get(teacherId) ?? 0;
    return (
      tot >= minTeacherPerSession - 1 &&
      !canPartitionFallback(tot - minTeacherPerSession) &&
      canPartitionFallback(tot - (minTeacherPerSession - 1))
    );
  };

  // Concave under-minimum session penalty so every consolidation move (2+2->1+3, 1+2->0+3, 2+3->1+4, 1+3->0+4) is strictly downhill
  const underMinSessionPenalty = (count: number, teacherId: string, isMonAm = false): number => {
    if (minTeacherPerSession <= 1 || count === 0 || count >= minTeacherPerSession) return 0;
    if (isExemptFromMinSession(teacherId)) return 0;
    if (isMonAm && count + 1 >= minTeacherPerSession && isMonAmTwoAllowanceTeacher(teacherId)) {
      return 0;
    }
    if (count === 1) return 260;
    if (count === 2) return 320;
    return 240;
  };

  // Soft preference for 3-period teaching sessions within valid [2..4] range,
  // plus stronger discouragement of 4-period sessions when limitHeavyTeacherLoad is enabled.
  const preferThreeSessionPenalty = (count: number): number => {
    if (count === 0) return 0;
    if (limitHeavyTeacherLoad && count >= 4) {
      return preferThreePerSession && minTeacherPerSession >= 2 ? 26 : 22;
    }
    if (!preferThreePerSession || minTeacherPerSession < 2) return 0;
    if (count === 3) return 0;
    if (count === 2) return 9;
    if (count === 4) return 11;
    return 0;
  };

  const countUnderMinSessionsForTeacher = (teacherId: string): number => {
    const mat = teacherBusy.get(teacherId);
    if (!mat) return 0;
    const exemptMin = isExemptFromMinSession(teacherId);
    const monTwoOk = isMonAmTwoAllowanceTeacher(teacherId);
    let violations = 0;
    let activeSessions = 0;
    let monAmCount = 0;
    let totalAmPeriods = 0;
    let totalPmPeriods = 0;
    let totalWeeklyGaps = 0;
    for (let d = 0; d < numDays; d++) {
      let mFirst = -1;
      let mLast = -1;
      let mCount = 0;
      for (let p = 0; p < morningPeriods; p++) {
        if (mat[d][p] !== -1) {
          if (mFirst === -1) mFirst = p;
          mLast = p;
          mCount++;
        }
      }
      if (d === 0) monAmCount = mCount;
      totalAmPeriods += mCount;
      if (mCount > 0) {
        activeSessions++;
        if (mCount >= 2) totalWeeklyGaps += mLast - mFirst + 1 - mCount;
        const effectiveM = d === 0 && monTwoOk ? mCount + 1 : mCount;
        if (minTeacherPerSession > 1 && !exemptMin && effectiveM < minTeacherPerSession) {
          violations++;
        }
      }
      let aFirst = -1;
      let aLast = -1;
      let aCount = 0;
      for (let p = morningPeriods; p < totalGridPeriods; p++) {
        if (mat[d][p] !== -1) {
          if (aFirst === -1) aFirst = p;
          aLast = p;
          aCount++;
        }
      }
      totalPmPeriods += aCount;
      if (aCount > 0) {
        activeSessions++;
        if (aCount >= 2) totalWeeklyGaps += aLast - aFirst + 1 - aCount;
        if (minTeacherPerSession > 1 && !exemptMin && aCount < minTeacherPerSession) {
          violations++;
        }
      }
    }
    const tMaxSess = teacherMaxSessionsMap.get(teacherId) ?? maxTeacherSessions;
    if (tMaxSess > 0 && activeSessions > tMaxSess) {
      violations += activeSessions - tMaxSess;
    }
    if (maxTeacherGapsPerWeek > 0 && totalWeeklyGaps > maxTeacherGapsPerWeek) {
      violations += totalWeeklyGaps - maxTeacherGapsPerWeek;
    }
    if (
      homeroomTeachMondayMorning &&
      homeroomTeacherIds.has(teacherId) &&
      (teacherWeeklyTotal.get(teacherId) ?? 0) > 0 &&
      monAmCount === 0
    ) {
      violations++;
    }
    // Teacher Morning + Afternoon is a best-effort ("Nếu được") priority weighted in computeTeacherCost,
    // not a blocking hard violation.
    return violations;
  };

  const computeTeacherCost = (teacherId: string): number => {
    const mat = teacherBusy.get(teacherId);
    if (!mat) return 0;
    let cost = 0;
    let activeSessions = 0;
    let monAmCount = 0;
    let totalAmPeriods = 0;
    let totalPmPeriods = 0;
    let totalWeeklyGaps = 0;
    for (let d = 0; d < numDays; d++) {
      let dayTotal = 0;
      // Morning session (0..morningPeriods-1)
      let mFirst = -1;
      let mLast = -1;
      let mCount = 0;
      for (let p = 0; p < morningPeriods; p++) {
        if (mat[d][p] !== -1) {
          if (mFirst === -1) mFirst = p;
          mLast = p;
          mCount++;
          dayTotal++;
        }
      }
      if (d === 0) monAmCount = mCount;
      totalAmPeriods += mCount;
      if (mCount > 0) {
        activeSessions++;
        cost += 2;
        const mGaps = mLast - mFirst + 1 - mCount;
        totalWeeklyGaps += mGaps;
        cost += mGaps * 42 * priorityWeight('maxTeacherGapsPerWeek');
        cost += underMinSessionPenalty(mCount, teacherId, d === 0);
        cost += preferThreeSessionPenalty(mCount) * priorityWeight('minTeacherPeriodsPerSession');
      }

      // Afternoon session (morningPeriods..totalGridPeriods-1)
      let aFirst = -1;
      let aLast = -1;
      let aCount = 0;
      for (let p = morningPeriods; p < totalGridPeriods; p++) {
        if (mat[d][p] !== -1) {
          if (aFirst === -1) aFirst = p;
          aLast = p;
          aCount++;
          dayTotal++;
        }
      }
      totalPmPeriods += aCount;
      if (aCount > 0) {
        activeSessions++;
        cost += 3; // encourage grouping afternoons cleanly
        const aGaps = aLast - aFirst + 1 - aCount;
        totalWeeklyGaps += aGaps;
        cost += aGaps * 42 * priorityWeight('maxTeacherGapsPerWeek');
        cost += underMinSessionPenalty(aCount, teacherId, false);
        cost += preferThreeSessionPenalty(aCount) * priorityWeight('minTeacherPeriodsPerSession');
      }

      // Discourage 7-period days and strongly prevent 8-period (>7) teaching days for teachers
      if (limitHeavyTeacherLoad && dayTotal >= 7) {
        cost +=
          (dayTotal === 7 ? 24 : 24 + (dayTotal - 7) * 95) *
          priorityWeight('limitTeacherFourPerSessionAndSevenPerDay');
      } else if (preferMaxSevenPerDay && maxPerDay > 7 && dayTotal > 7) {
        cost += (dayTotal - 7) * 55 * priorityWeight('maxPeriodsPerDay');
      } else if (dayTotal >= 7) {
        // Mild preference against 7-period days when avoidable
        cost += 4;
      }
    }
    // Hard cap on maximum active sessions/week per teacher (per-teacher override or global default)
    const tMaxSess = teacherMaxSessionsMap.get(teacherId) ?? maxTeacherSessions;
    const tExplicitCap = teacherExplicitMaxSess.has(teacherId);
    if (tMaxSess > 0 && activeSessions > tMaxSess) {
      cost += (activeSessions - tMaxSess) * 450 * priorityWeight(activeSessionPriorityKey);
    }
    // Hard cap on maximum weekly gaps per teacher (mỗi GV lủng tối đa 2 tiết/tuần)
    if (maxTeacherGapsPerWeek > 0 && totalWeeklyGaps > maxTeacherGapsPerWeek) {
      cost += (totalWeeklyGaps - maxTeacherGapsPerWeek) * 520 * priorityWeight('maxTeacherGapsPerWeek');
    }
    // Soft preference for < 6 sessions/week (<= 5 sessions/week, "nếu được")
    if (
      !tExplicitCap &&
      preferUnderSixSessions &&
      (tMaxSess === 0 || tMaxSess >= 5) &&
      activeSessions > 5 &&
      (tMaxSess === 0 || activeSessions <= tMaxSess)
    ) {
      cost += (activeSessions - 5) * 65 * priorityWeight('maxTeacherSessionsPerWeek');
    } else if (
      !tExplicitCap &&
      preferSixSessions &&
      (tMaxSess === 0 || tMaxSess > 6) &&
      activeSessions > 6 &&
      (tMaxSess === 0 || activeSessions <= tMaxSess)
    ) {
      cost += (activeSessions - 6) * 45 * priorityWeight('maxTeacherSixSessionsPerWeek');
    }
    // Hard requirement: homeroom teachers must teach on Monday morning
    if (
      homeroomTeachMondayMorning &&
      homeroomTeacherIds.has(teacherId) &&
      (teacherWeeklyTotal.get(teacherId) ?? 0) > 0 &&
      monAmCount === 0
    ) {
      cost += 520 * priorityWeight('homeroomTeachMondayMorning');
    }
    // Best-effort ("Nếu được") preference: every eligible teacher has both morning and afternoon teaching periods
    if (teacherBothMorningAndAfternoon && tMaxSess !== 1) {
      const totT = totalAmPeriods + totalPmPeriods;
      const exemptMin = isExemptFromMinSession(teacherId);
      const canSplitBoth =
        totT >= 2 &&
        (minTeacherPerSession <= 1 || exemptMin || totT >= minTeacherPerSession * 2);
      if (canSplitBoth && (totalAmPeriods === 0 || totalPmPeriods === 0)) {
        cost += 240 * priorityWeight('teacherBothMorningAndAfternoon');
      }
    }
    return cost;
  };

  const computeClassCost = (cIdx: number): number => {
    let cost = 0;
    const byAsgn = new Map<string, number[][]>();

    for (let d = 0; d < numDays; d++) {
      let dayTeaching = 0;
      for (let p = 0; p < totalGridPeriods; p++) {
        const s = grid[cIdx][d][p];
        if (!s || !s.assignmentId) continue;
        dayTeaching++;
        let daysArr = byAsgn.get(s.assignmentId);
        if (!daysArr) {
          daysArr = Array.from({ length: numDays }, () => []);
          byAsgn.set(s.assignmentId, daysArr);
        }
        daysArr[d].push(p);
      }
      if (englishMaxOnePerSession) {
        let engMorning = 0;
        let engAfternoon = 0;
        for (let p = 0; p < totalGridPeriods; p++) {
          if (grid[cIdx][d][p]?.subject === 'Tiếng Anh') {
            if (p < morningPeriods) engMorning++;
            else engAfternoon++;
          }
        }
        if (engMorning > 1) cost += 1200 * (engMorning - 1);
        if (engAfternoon > 1) cost += 1200 * (engAfternoon - 1);
      }
      if (mathLitMaxTwoAdjacentPerSession) {
        const mathM: number[] = [];
        const mathA: number[] = [];
        const litM: number[] = [];
        const litA: number[] = [];
        for (let p = 0; p < totalGridPeriods; p++) {
          const mlKey = getMathOrLitSubjectKey(grid[cIdx][d][p]?.subject);
          if (mlKey === 'Toán') {
            if (p < morningPeriods) mathM.push(p);
            else mathA.push(p);
          } else if (mlKey === 'Ngữ văn') {
            if (p < morningPeriods) litM.push(p);
            else litA.push(p);
          }
        }
        for (const arr of [mathM, mathA, litM, litA]) {
          if (arr.length > 2) cost += 1400 * (arr.length - 2);
          else if (arr.length === 2 && arr[1] - arr[0] !== 1) cost += 1200;
        }
        if (mathM.length + mathA.length > 2) cost += 1400 * (mathM.length + mathA.length - 2);
        if (litM.length + litA.length > 2) cost += 1400 * (litM.length + litA.length - 2);
      }
      if (noItAfterPe) {
        for (let p = 0; p + 1 < totalGridPeriods; p++) {
          if (
            sameSession(p, p + 1) &&
            grid[cIdx][d][p]?.subject === 'GDTC' &&
            grid[cIdx][d][p + 1]?.subject === 'Tin học'
          ) {
            cost += 1200;
          }
        }
      }
      if (preferMaxSevenPerDay && maxPerDay > 7 && dayTeaching > 7) {
        cost += (dayTeaching - 7) * 40;
      }
    }

    if (mathLitMaxTwoAdjacentPerSession) {
      for (const targetKey of ['Toán', 'Ngữ văn'] as const) {
        let prevHalf = -1;
        for (let d = 0; d < numDays; d++) {
          for (let half = 0; half < 2; half++) {
            const pStart = half === 0 ? 0 : morningPeriods;
            const pEnd = half === 0 ? morningPeriods : totalGridPeriods;
            let hasAny = false;
            for (let p = pStart; p < pEnd; p++) {
              if (getMathOrLitSubjectKey(grid[cIdx][d][p]?.subject) === targetKey) {
                hasAny = true;
                break;
              }
            }
            if (hasAny) {
              const h = d * 2 + half;
              if (prevHalf >= 0) {
                const diff = h - prevHalf;
                if (diff < 2) cost += 1200 * (2 - diff);
                else if (diff > 4) cost += 1200 * (diff - 4);
              }
              prevHalf = h;
            }
          }
        }
      }
    }

    if (gdtcMaxOnePerDaySpaced) {
      for (let d = 0; d < numDays; d++) {
        let gdtcCnt = 0;
        for (let p = 0; p < totalGridPeriods; p++) {
          if (isPeSubject(grid[cIdx][d][p]?.subject)) gdtcCnt++;
        }
        if (gdtcCnt > 1) cost += 1200 * (gdtcCnt - 1);
      }
    }
    if (gdtcRequireDoublePeriod) {
      let totalPe = 0;
      let pePairs = 0;
      let nonAdjSameSess = 0;
      let overTwoSess = 0;
      for (let d = 0; d < numDays; d++) {
        const peM: number[] = [];
        const peA: number[] = [];
        for (let p = 0; p < totalGridPeriods; p++) {
          const sl = grid[cIdx][d][p];
          if (!sl || sl.isFlagSalute || !isPeSubject(sl.subject)) continue;
          totalPe++;
          if (p < morningPeriods) peM.push(p);
          else peA.push(p);
        }
        for (const arr of [peM, peA]) {
          if (arr.length > 2) overTwoSess += arr.length - 2;
          let i = 0;
          while (i < arr.length) {
            if (i + 1 < arr.length && arr[i + 1] - arr[i] === 1) {
              pePairs++;
              i += 2;
            } else {
              i++;
            }
          }
          if (arr.length === 2 && arr[1] - arr[0] !== 1) nonAdjSameSess++;
        }
      }
      if (totalPe >= 2) {
        const reqPairs = Math.floor(totalPe / 2);
        const missingPairs = Math.max(0, reqPairs - pePairs);
        const splitPairs = Math.max(0, missingPairs - nonAdjSameSess);
        cost += nonAdjSameSess * 1150 + splitPairs * 1500 + overTwoSess * 1400 - pePairs * 20;
      }
    }

    for (const [asgnId, daysArr] of byAsgn.entries()) {
      const subj = subjectLookup.get(asgnId) ?? '';
      const allowDouble =
        (allowDoubleLookup.get(asgnId) ?? false) &&
        !(gdtcMaxOnePerDaySpaced && isPeSubject(subj)) &&
        !(gdtcRequireDoublePeriod && isPeSubject(subj)) &&
        !(hdtnMaxOnePerDay && subj === 'HĐTN');
      const weekly = weeklyPeriodsLookup.get(asgnId) ?? 1;
      let pairsFound = 0;
      const activeDays: number[] = [];

      for (let d = 0; d < numDays; d++) {
        const ps = daysArr[d];
        if (ps.length === 0) continue;
        activeDays.push(d);

        if (hdtnMaxOnePerDay && subj === 'HĐTN') {
          if (ps.length > 1) {
            cost += 420 * (ps.length - 1);
          }
        } else if ((gdtcMaxOnePerDaySpaced || gdtcRequireDoublePeriod) && isPeSubject(subj)) {
          // GDTC constraint already accounted above
        } else if (allowDouble) {
          if (ps.length === 2) {
            if (ps[1] - ps[0] === 1 && sameSession(ps[0], ps[1])) {
              pairsFound++;
              cost -= 14; // clean same-session consecutive double period
            } else {
              cost += 24; // penalize split or cross-lunch same-day pair
            }
          } else if (ps.length >= 3) {
            cost += 38 * (ps.length - 2);
          }
        } else {
          if (ps.length > 1) {
            cost += 30 * (ps.length - 1);
          }
        }
      }

      if (allowDouble && weekly >= 2 && pairsFound === 0) {
        cost += 12;
      }

      if (weekly <= 3 && activeDays.length >= 2) {
        for (let i = 1; i < activeDays.length; i++) {
          if (activeDays[i] - activeDays[i - 1] === 1) {
            cost += 3;
          }
        }
      }
    }

    return cost;
  };

  const cloneGrid = (): (TimetableSlot | null)[][][] =>
    grid.map((clsDays) =>
      clsDays.map((dayPeriods) => dayPeriods.map((s) => (s ? { ...s } : null)))
    );

  const computeMusicArtHalfCost = (d: number, half: 0 | 1): number => {
    if (!noMusicArtOverlap) return 0;
    const pStart = half === 0 ? 0 : morningPeriods;
    const pEnd = half === 0 ? morningPeriods : totalGridPeriods;
    let cost = 0;
    let sessMusic = 0;
    let sessArt = 0;
    for (let p = pStart; p < pEnd; p++) {
      let mAtP = 0;
      let aAtP = 0;
      for (let ci = 0; ci < numClasses; ci++) {
        const sl = grid[ci][d][p];
        if (!sl || sl.isFlagSalute) continue;
        if (isMusicSubject(sl.subject)) mAtP++;
        else if (isArtSubject(sl.subject)) aAtP++;
      }
      sessMusic += mAtP;
      sessArt += aAtP;
      if (mAtP > 0 && aAtP > 0) {
        cost += 1400 * (mAtP + aAtP - 1);
      }
    }
    if (sessMusic > 0 && sessArt > 0) {
      cost += (260 + Math.min(sessMusic, sessArt) * 140) * musicArtPriorityScale;
    }
    return cost;
  };

  const computeFullCost = (): number => {
    let total = 0;
    for (let c = 0; c < numClasses; c++) total += computeClassCost(c);
    for (const t of teachers) total += computeTeacherCost(t.id);
    if (noMusicArtOverlap) {
      for (let d = 0; d < numDays; d++) {
        total += computeMusicArtHalfCost(d, 0) + computeMusicArtHalfCost(d, 1);
      }
    }
    return total;
  };

  const computeTotalUnderMin = (): number => {
    let sum = 0;
    for (const t of teachers) sum += countUnderMinSessionsForTeacher(t.id);
    if (hdtnMaxOnePerDay) {
      for (let c = 0; c < numClasses; c++) {
        for (let d = 0; d < numDays; d++) {
          let hdtnCnt = 0;
          for (let p = 0; p < totalGridPeriods; p++) {
            if (grid[c][d][p]?.subject === 'HĐTN') hdtnCnt++;
          }
          if (hdtnCnt > 1) sum += hdtnCnt - 1;
        }
      }
    }
    if (gdtcMaxOnePerDaySpaced) {
      for (let c = 0; c < numClasses; c++) {
        for (let d = 0; d < numDays; d++) {
          let gdtcCnt = 0;
          for (let p = 0; p < totalGridPeriods; p++) {
            if (isPeSubject(grid[c][d][p]?.subject)) gdtcCnt++;
          }
          if (gdtcCnt > 1) sum += gdtcCnt - 1;
        }
      }
    }
    if (gdtcRequireDoublePeriod) {
      for (let c = 0; c < numClasses; c++) {
        let totalPe = 0;
        let pePairs = 0;
        let overTwoSess = 0;
        for (let d = 0; d < numDays; d++) {
          const peM: number[] = [];
          const peA: number[] = [];
          for (let p = 0; p < totalGridPeriods; p++) {
            const sl = grid[c][d][p];
            if (!sl || sl.isFlagSalute || !isPeSubject(sl.subject)) continue;
            totalPe++;
            if (p < morningPeriods) peM.push(p);
            else peA.push(p);
          }
          for (const arr of [peM, peA]) {
            if (arr.length > 2) overTwoSess += arr.length - 2;
            let i = 0;
            while (i < arr.length) {
              if (i + 1 < arr.length && arr[i + 1] - arr[i] === 1) {
                pePairs++;
                i += 2;
              } else {
                i++;
              }
            }
          }
        }
        if (totalPe >= 2) {
          const reqPairs = Math.floor(totalPe / 2);
          if (pePairs < reqPairs) sum += reqPairs - pePairs;
          sum += overTwoSess;
        }
      }
    }
    if (englishMaxOnePerSession) {
      for (let c = 0; c < numClasses; c++) {
        for (let d = 0; d < numDays; d++) {
          let engM = 0;
          let engA = 0;
          for (let p = 0; p < totalGridPeriods; p++) {
            if (grid[c][d][p]?.subject === 'Tiếng Anh') {
              if (p < morningPeriods) engM++;
              else engA++;
            }
          }
          if (engM > 1) sum += engM - 1;
          if (engA > 1) sum += engA - 1;
        }
      }
    }
    if (mathLitMaxTwoAdjacentPerSession) {
      for (let c = 0; c < numClasses; c++) {
        let prevMathHalf = -1;
        let prevLitHalf = -1;
        for (let d = 0; d < numDays; d++) {
          const mathM: number[] = [];
          const mathA: number[] = [];
          const litM: number[] = [];
          const litA: number[] = [];
          for (let p = 0; p < totalGridPeriods; p++) {
            const mlKey = getMathOrLitSubjectKey(grid[c][d][p]?.subject);
            if (mlKey === 'Toán') {
              if (p < morningPeriods) mathM.push(p);
              else mathA.push(p);
            } else if (mlKey === 'Ngữ văn') {
              if (p < morningPeriods) litM.push(p);
              else litA.push(p);
            }
          }
          for (const arr of [mathM, mathA, litM, litA]) {
            if (arr.length > 2) sum += arr.length - 2;
            else if (arr.length === 2 && arr[1] - arr[0] !== 1) sum += 1;
          }
          if (mathM.length + mathA.length > 2) sum += mathM.length + mathA.length - 2;
          if (litM.length + litA.length > 2) sum += litM.length + litA.length - 2;
          if (mathM.length > 0) {
            const h = d * 2;
            if (prevMathHalf >= 0 && (h - prevMathHalf < 2 || h - prevMathHalf > 4)) sum++;
            prevMathHalf = h;
          }
          if (mathA.length > 0) {
            const h = d * 2 + 1;
            if (prevMathHalf >= 0 && (h - prevMathHalf < 2 || h - prevMathHalf > 4)) sum++;
            prevMathHalf = h;
          }
          if (litM.length > 0) {
            const h = d * 2;
            if (prevLitHalf >= 0 && (h - prevLitHalf < 2 || h - prevLitHalf > 4)) sum++;
            prevLitHalf = h;
          }
          if (litA.length > 0) {
            const h = d * 2 + 1;
            if (prevLitHalf >= 0 && (h - prevLitHalf < 2 || h - prevLitHalf > 4)) sum++;
            prevLitHalf = h;
          }
        }
      }
    }
    if (noItAfterPe) {
      for (let c = 0; c < numClasses; c++) {
        for (let d = 0; d < numDays; d++) {
          for (let p = 0; p + 1 < totalGridPeriods; p++) {
            if (
              sameSession(p, p + 1) &&
              isPeSubject(grid[c][d][p]?.subject) &&
              grid[c][d][p + 1]?.subject === 'Tin học'
            ) {
              sum++;
            }
          }
        }
      }
    }
    if (noMusicArtOverlap) {
      for (let d = 0; d < numDays; d++) {
        for (let p = 0; p < totalGridPeriods; p++) {
          let hasM = false;
          let hasA = false;
          for (let c = 0; c < numClasses; c++) {
            const sl = grid[c][d][p];
            if (!sl || sl.isFlagSalute) continue;
            if (isMusicSubject(sl.subject)) hasM = true;
            else if (isArtSubject(sl.subject)) hasA = true;
          }
          if (hasM && hasA) sum++;
        }
      }
    }
    return sum;
  };

  // Helper to get active coords for a class dynamically (since afternoon tail shifts may update afternoonActiveLen)
  const getClassCoords = (cIdx: number): [number, number][] => {
    const coords: [number, number][] = [];
    for (let d = 0; d < numDays; d++) {
      for (const p of getActivePeriods(cIdx, d)) {
        if (isActiveSlot(cIdx, d, p)) coords.push([d, p]);
      }
    }
    return coords;
  };

  let currentCost = computeFullCost();
  let bestCost = currentCost;
  let bestUnderMin = computeTotalUnderMin();
  let bestGrid = cloneGrid();
  let acceptedSinceUnderMinCheck = 0;

  const tryAcceptBest = (forceCheck = false) => {
    acceptedSinceUnderMinCheck++;
    if (!forceCheck && bestUnderMin === 0 && currentCost >= bestCost) return;
    if (!forceCheck && currentCost >= bestCost && acceptedSinceUnderMinCheck < 8) return;
    acceptedSinceUnderMinCheck = 0;
    const curUnderMin = computeTotalUnderMin();
    if (
      curUnderMin < bestUnderMin ||
      (curUnderMin === bestUnderMin && currentCost < bestCost)
    ) {
      bestUnderMin = curUnderMin;
      bestCost = currentCost;
      bestGrid = cloneGrid();
    }
  };

  const collectViolatingSlots = (): [number, number, number][] => {
    const violatingSlots: [number, number, number][] = [];
    for (const t of teachers) {
      if (countUnderMinSessionsForTeacher(t.id) === 0) continue;
      const mat = ensureTeacherMatrix(t.id);
      for (let d = 0; d < numDays; d++) {
        for (let p = 0; p < totalGridPeriods; p++) {
          const ci = mat[d][p];
          if (ci !== -1) {
            const sl = grid[ci][d][p];
            if (sl && !sl.locked && !sl.isFlagSalute) {
              violatingSlots.push([ci, d, p]);
            }
          }
        }
      }
    }
    if (englishMaxOnePerSession) {
      for (let ci = 0; ci < numClasses; ci++) {
        for (let d = 0; d < numDays; d++) {
          const mEng: number[] = [];
          const aEng: number[] = [];
          for (let p = 0; p < totalGridPeriods; p++) {
            if (grid[ci][d][p]?.subject === 'Tiếng Anh') {
              if (p < morningPeriods) mEng.push(p);
              else aEng.push(p);
            }
          }
          if (mEng.length > 1) {
            for (const p of mEng) {
              const sl = grid[ci][d][p];
              if (sl && !sl.locked && !sl.isFlagSalute) violatingSlots.push([ci, d, p]);
            }
          }
          if (aEng.length > 1) {
            for (const p of aEng) {
              const sl = grid[ci][d][p];
              if (sl && !sl.locked && !sl.isFlagSalute) violatingSlots.push([ci, d, p]);
            }
          }
        }
      }
    }
    if (mathLitMaxTwoAdjacentPerSession) {
      for (let ci = 0; ci < numClasses; ci++) {
        const mathHalfSlots: { h: number; d: number; ps: number[] }[] = [];
        const litHalfSlots: { h: number; d: number; ps: number[] }[] = [];
        for (let d = 0; d < numDays; d++) {
          const mathM: number[] = [];
          const mathA: number[] = [];
          const litM: number[] = [];
          const litA: number[] = [];
          for (let p = 0; p < totalGridPeriods; p++) {
            const mlKey = getMathOrLitSubjectKey(grid[ci][d][p]?.subject);
            if (mlKey === 'Toán') {
              if (p < morningPeriods) mathM.push(p);
              else mathA.push(p);
            } else if (mlKey === 'Ngữ văn') {
              if (p < morningPeriods) litM.push(p);
              else litA.push(p);
            }
          }
          if (mathM.length > 0) mathHalfSlots.push({ h: d * 2, d, ps: mathM });
          if (mathA.length > 0) mathHalfSlots.push({ h: d * 2 + 1, d, ps: mathA });
          if (litM.length > 0) litHalfSlots.push({ h: d * 2, d, ps: litM });
          if (litA.length > 0) litHalfSlots.push({ h: d * 2 + 1, d, ps: litA });

          for (const arr of [mathM, mathA, litM, litA]) {
            if (arr.length > 2 || (arr.length === 2 && arr[1] - arr[0] !== 1)) {
              for (const p of arr) {
                const sl = grid[ci][d][p];
                if (sl && !sl.locked && !sl.isFlagSalute) violatingSlots.push([ci, d, p]);
              }
            }
          }
          if (mathM.length + mathA.length > 2) {
            for (const p of [...mathM, ...mathA]) {
              const sl = grid[ci][d][p];
              if (sl && !sl.locked && !sl.isFlagSalute) violatingSlots.push([ci, d, p]);
            }
          }
          if (litM.length + litA.length > 2) {
            for (const p of [...litM, ...litA]) {
              const sl = grid[ci][d][p];
              if (sl && !sl.locked && !sl.isFlagSalute) violatingSlots.push([ci, d, p]);
            }
          }
        }
        for (const list of [mathHalfSlots, litHalfSlots]) {
          for (let i = 0; i + 1 < list.length; i++) {
            const diff = list[i + 1].h - list[i].h;
            if (diff < 2 || diff > 4) {
              for (const entry of [list[i], list[i + 1]]) {
                for (const p of entry.ps) {
                  const sl = grid[ci][entry.d][p];
                  if (sl && !sl.locked && !sl.isFlagSalute) {
                    violatingSlots.push([ci, entry.d, p]);
                  }
                }
              }
            }
          }
        }
      }
    }
    if (noItAfterPe) {
      for (let ci = 0; ci < numClasses; ci++) {
        for (let d = 0; d < numDays; d++) {
          for (let p = 0; p + 1 < totalGridPeriods; p++) {
            if (!sameSession(p, p + 1)) continue;
            const prevSl = grid[ci][d][p];
            const nextSl = grid[ci][d][p + 1];
            if (isPeSubject(prevSl?.subject) && nextSl?.subject === 'Tin học') {
              if (!prevSl?.locked && !prevSl?.isFlagSalute) violatingSlots.push([ci, d, p]);
              if (!nextSl.locked && !nextSl.isFlagSalute) violatingSlots.push([ci, d, p + 1]);
            }
          }
        }
      }
    }
    if (gdtcMaxOnePerDaySpaced) {
      for (let ci = 0; ci < numClasses; ci++) {
        for (let d = 0; d < numDays; d++) {
          const ps: number[] = [];
          for (let p = 0; p < totalGridPeriods; p++) {
            if (isPeSubject(grid[ci][d][p]?.subject)) ps.push(p);
          }
          if (ps.length > 1) {
            for (const p of ps) {
              const sl = grid[ci][d][p];
              if (sl && !sl.locked && !sl.isFlagSalute) violatingSlots.push([ci, d, p]);
            }
          }
        }
      }
    }
    if (gdtcRequireDoublePeriod) {
      for (let ci = 0; ci < numClasses; ci++) {
        const allPe: [number, number][] = [];
        let pePairs = 0;
        let overTwoSess = 0;
        for (let d = 0; d < numDays; d++) {
          const peM: number[] = [];
          const peA: number[] = [];
          for (let p = 0; p < totalGridPeriods; p++) {
            const sl = grid[ci][d][p];
            if (!sl || sl.isFlagSalute || !isPeSubject(sl.subject)) continue;
            allPe.push([d, p]);
            if (p < morningPeriods) peM.push(p);
            else peA.push(p);
          }
          for (const arr of [peM, peA]) {
            if (arr.length > 2) overTwoSess += arr.length - 2;
            let i = 0;
            while (i < arr.length) {
              if (i + 1 < arr.length && arr[i + 1] - arr[i] === 1) {
                pePairs++;
                i += 2;
              } else {
                i++;
              }
            }
          }
        }
        if (allPe.length >= 2 && (pePairs < Math.floor(allPe.length / 2) || overTwoSess > 0)) {
          for (const [d, p] of allPe) {
            const sl = grid[ci][d][p];
            if (sl && !sl.locked && !sl.isFlagSalute) violatingSlots.push([ci, d, p]);
          }
        }
      }
    }
    if (noMusicArtOverlap) {
      for (let d = 0; d < numDays; d++) {
        for (let p = 0; p < totalGridPeriods; p++) {
          let hasM = false;
          let hasA = false;
          for (let ci = 0; ci < numClasses; ci++) {
            const sl = grid[ci][d][p];
            if (!sl || sl.isFlagSalute) continue;
            if (isMusicSubject(sl.subject)) hasM = true;
            else if (isArtSubject(sl.subject)) hasA = true;
          }
          if (hasM && hasA) {
            for (let ci = 0; ci < numClasses; ci++) {
              const sl = grid[ci][d][p];
              if (
                sl &&
                !sl.locked &&
                !sl.isFlagSalute &&
                (isMusicSubject(sl.subject) || isArtSubject(sl.subject))
              ) {
                violatingSlots.push([ci, d, p]);
              }
            }
          }
        }
      }
    }
    return violatingSlots;
  };

  const runSAPass = (
    iterations: number,
    startTemp: number,
    cooling: number,
    focusUnderMin: boolean,
    deadlineMs: number
  ) => {
    let temp = startTemp;
    let cachedViolating: [number, number, number][] = focusUnderMin ? collectViolatingSlots() : [];
    let movesSinceViolRefresh = 0;
    for (let iter = 0; iter < iterations; iter++) {
      if ((iter & 255) === 0 && performance.now() > deadlineMs) break;
      // Only shift trailing afternoon capacity when minTeacherPerSession < 3 (otherwise keep uniform 3/4-period sessions intact)
      if (minTeacherPerSession < 3 && availableAfternoonDays.length >= 2 && Math.random() < 0.12) {
        const cIdx = Math.floor(Math.random() * numClasses);
        const dFrom =
          availableAfternoonDays[Math.floor(Math.random() * availableAfternoonDays.length)];
        const dTo =
          availableAfternoonDays[Math.floor(Math.random() * availableAfternoonDays.length)];
        if (dFrom !== dTo && !isBlockedForClass(cIdx, dTo, morningPeriods)) {
          const lenFrom = afternoonActiveLen[cIdx][dFrom];
          const lenTo = afternoonActiveLen[cIdx][dTo];
          const dayCapTo = maxPerDay + (dTo === 0 ? 1 : 0);
          if (
            lenFrom > 0 &&
            lockedMaxAfternoon[cIdx][dFrom] < lenFrom - 1 &&
            lenTo < afternoonPeriods &&
            morningActiveLen[cIdx][dTo] + lenTo + 1 <= dayCapTo
          ) {
            const pFrom = morningPeriods + lenFrom - 1;
            const pTo = morningPeriods + lenTo;
            const sMove = grid[cIdx][dFrom][pFrom];
            if (sMove && !sMove.locked && !sMove.isFlagSalute && sMove.teacherId) {
              const tId = sMove.teacherId;
              if (
                !teacherUnavailable.get(tId)?.has(slotKey(dTo, pTo)) &&
                ensureTeacherMatrix(tId)[dTo][pTo] === -1 &&
                countTeacherDayPeriods(tId, dTo) < maxPerDay
              ) {
                const touchesMusicArt =
                  noMusicArtOverlap &&
                  (isMusicSubject(sMove.subject) || isArtSubject(sMove.subject));
                const beforeCost =
                  computeClassCost(cIdx) +
                  computeTeacherCost(tId) +
                  (touchesMusicArt
                    ? computeMusicArtHalfCost(dFrom, 1) + computeMusicArtHalfCost(dTo, 1)
                    : 0);
                ensureTeacherMatrix(tId)[dFrom][pFrom] = -1;
                ensureTeacherMatrix(tId)[dTo][pTo] = cIdx;
                grid[cIdx][dFrom][pFrom] = null;
                grid[cIdx][dTo][pTo] = { ...sMove, day: dTo, period: pTo };
                afternoonActiveLen[cIdx][dFrom]--;
                afternoonActiveLen[cIdx][dTo]++;

                const afterCost =
                  computeClassCost(cIdx) +
                  computeTeacherCost(tId) +
                  (touchesMusicArt
                    ? computeMusicArtHalfCost(dFrom, 1) + computeMusicArtHalfCost(dTo, 1)
                    : 0);
                const delta = afterCost - beforeCost;
                if (delta <= 0 || Math.random() < Math.exp(-delta / Math.max(0.05, temp))) {
                  currentCost += delta;
                  tryAcceptBest();
                } else {
                  ensureTeacherMatrix(tId)[dTo][pTo] = -1;
                  ensureTeacherMatrix(tId)[dFrom][pFrom] = cIdx;
                  grid[cIdx][dTo][pTo] = null;
                  grid[cIdx][dFrom][pFrom] = sMove;
                  afternoonActiveLen[cIdx][dFrom]++;
                  afternoonActiveLen[cIdx][dTo]--;
                }
              }
            }
          }
        }
        temp *= cooling;
        continue;
      }

      let cIdx = Math.floor(Math.random() * numClasses);
      let d1 = -1;
      let p1 = -1;
      let d2 = -1;
      let p2 = -1;

      if (focusUnderMin && Math.random() < 0.65) {
        if (movesSinceViolRefresh >= 12 || (iter & 127) === 0) {
          cachedViolating = collectViolatingSlots();
          movesSinceViolRefresh = 0;
        }
        if (cachedViolating.length > 0) {
          const pick = cachedViolating[Math.floor(Math.random() * cachedViolating.length)];
          cIdx = pick[0];
          d1 = pick[1];
          p1 = pick[2];
          const coords = getClassCoords(cIdx);
          if (coords.length >= 2) {
            const pick2 = coords[Math.floor(Math.random() * coords.length)];
            d2 = pick2[0];
            p2 = pick2[1];
          }
        }
      }

      if (d1 === -1) {
        const coords = getClassCoords(cIdx);
        if (coords.length < 2) {
          temp *= cooling;
          continue;
        }
        const idx1 = Math.floor(Math.random() * coords.length);
        const idx2 = Math.floor(Math.random() * coords.length);
        if (idx1 === idx2) {
          temp *= cooling;
          continue;
        }
        [d1, p1] = coords[idx1];
        [d2, p2] = coords[idx2];
      }

      if (d1 === d2 && p1 === p2) {
        temp *= cooling;
        continue;
      }

      const s1 = grid[cIdx][d1][p1];
      if (s1?.locked || s1?.isFlagSalute) {
        temp *= cooling;
        continue;
      }
      const s2 = grid[cIdx][d2][p2];
      if (s2?.locked || s2?.isFlagSalute) {
        temp *= cooling;
        continue;
      }
      if (!s1 && !s2) {
        temp *= cooling;
        continue;
      }

      const t1 = s1?.teacherId ?? null;
      const t2 = s2?.teacherId ?? null;

      // Hard constraint verification for swap
      if (t1 && t1 !== t2) {
        if (isBlockedAfternoon(d2, p2)) {
          temp *= cooling;
          continue;
        }
        if (teacherUnavailable.get(t1)?.has(slotKey(d2, p2))) {
          temp *= cooling;
          continue;
        }
        if (ensureTeacherMatrix(t1)[d2][p2] !== -1) {
          temp *= cooling;
          continue;
        }
        if (d1 !== d2 && countTeacherDayPeriods(t1, d2) >= maxPerDay) {
          temp *= cooling;
          continue;
        }
      }
      if (t2 && t2 !== t1) {
        if (isBlockedAfternoon(d1, p1)) {
          temp *= cooling;
          continue;
        }
        if (teacherUnavailable.get(t2)?.has(slotKey(d1, p1))) {
          temp *= cooling;
          continue;
        }
        if (ensureTeacherMatrix(t2)[d1][p1] !== -1) {
          temp *= cooling;
          continue;
        }
        if (d1 !== d2 && countTeacherDayPeriods(t2, d1) >= maxPerDay) {
          temp *= cooling;
          continue;
        }
      }

      const touchesMusicArtSwap =
        noMusicArtOverlap &&
        ((s1 !== null && (isMusicSubject(s1.subject) || isArtSubject(s1.subject))) ||
          (s2 !== null && (isMusicSubject(s2.subject) || isArtSubject(s2.subject))));
      const h1: 0 | 1 = isMorning(p1) ? 0 : 1;
      const h2: 0 | 1 = isMorning(p2) ? 0 : 1;
      const sameHalfSwap = d1 === d2 && h1 === h2;
      const musicArtCostDelta = () =>
        !touchesMusicArtSwap
          ? 0
          : sameHalfSwap
            ? computeMusicArtHalfCost(d1, h1)
            : computeMusicArtHalfCost(d1, h1) + computeMusicArtHalfCost(d2, h2);

      const beforeCost =
        computeClassCost(cIdx) +
        (t1 ? computeTeacherCost(t1) : 0) +
        (t2 && t2 !== t1 ? computeTeacherCost(t2) : 0) +
        musicArtCostDelta();

      if (t1) ensureTeacherMatrix(t1)[d1][p1] = -1;
      if (t2) ensureTeacherMatrix(t2)[d2][p2] = -1;
      if (t1) ensureTeacherMatrix(t1)[d2][p2] = cIdx;
      if (t2) ensureTeacherMatrix(t2)[d1][p1] = cIdx;

      grid[cIdx][d1][p1] = s2 ? { ...s2, day: d1, period: p1 } : null;
      grid[cIdx][d2][p2] = s1 ? { ...s1, day: d2, period: p2 } : null;

      const afterCost =
        computeClassCost(cIdx) +
        (t1 ? computeTeacherCost(t1) : 0) +
        (t2 && t2 !== t1 ? computeTeacherCost(t2) : 0) +
        musicArtCostDelta();

      const delta = afterCost - beforeCost;

      if (delta <= 0 || Math.random() < Math.exp(-delta / Math.max(0.05, temp))) {
        currentCost += delta;
        movesSinceViolRefresh++;
        tryAcceptBest();
      } else {
        if (t1) ensureTeacherMatrix(t1)[d2][p2] = -1;
        if (t2) ensureTeacherMatrix(t2)[d1][p1] = -1;
        if (t1) ensureTeacherMatrix(t1)[d1][p1] = cIdx;
        if (t2) ensureTeacherMatrix(t2)[d2][p2] = cIdx;
        grid[cIdx][d1][p1] = s1;
        grid[cIdx][d2][p2] = s2;
      }

      temp *= cooling;
    }
    tryAcceptBest(true);
  };

  const fallbackDeadline = performance.now() + 4500;
  let SA_ITERATIONS = 16000;
  runSAPass(16000, 95.0, 0.99955, false, fallbackDeadline);

  // Targeted reheated polish passes if any teacher still has a session with < minTeacherPerSession periods
  let polishAttempt = 0;
  while (bestUnderMin > 0 && polishAttempt < 5 && performance.now() < fallbackDeadline) {
    polishAttempt++;
    SA_ITERATIONS += 10000;
    runSAPass(10000, 65.0, 0.99945, true, fallbackDeadline);
  }

  // Flatten bestGrid into TimetableSlot[]
  const finalSlots: TimetableSlot[] = [];
  for (let c = 0; c < numClasses; c++) {
    for (let d = 0; d < numDays; d++) {
      for (let p = 0; p < totalGridPeriods; p++) {
        const s = bestGrid[c][d][p];
        if (s) {
          finalSlots.push({ ...s, day: d, period: p });
        }
      }
    }
  }

  // Compute session-aware teacher gap count
  let totalTeacherGaps = 0;
  for (const t of teachers) {
    for (let d = 0; d < numDays; d++) {
      const mPs = finalSlots
        .filter((s) => s.teacherId === t.id && s.day === d && s.period < morningPeriods)
        .map((s) => s.period)
        .sort((a, b) => a - b);
      if (mPs.length >= 2) {
        totalTeacherGaps += mPs[mPs.length - 1] - mPs[0] + 1 - mPs.length;
      }
      const aPs = finalSlots
        .filter((s) => s.teacherId === t.id && s.day === d && s.period >= morningPeriods)
        .map((s) => s.period)
        .sort((a, b) => a - b);
      if (aPs.length >= 2) {
        totalTeacherGaps += aPs[aPs.length - 1] - aPs[0] + 1 - aPs.length;
      }
    }
  }

  let doublePeriodsRequested = 0;
  let doublePeriodsSatisfied = 0;
  for (const a of assignments) {
    const wantsDouble = a.allowDoublePeriod || (gdtcRequireDoublePeriod && isPeSubject(a.subject));
    if (!wantsDouble || a.periodsPerWeek < 2) continue;
    doublePeriodsRequested++;
    let foundPair = false;
    for (let d = 0; d < numDays; d++) {
      const ps = finalSlots
        .filter((s) => s.assignmentId === a.id && s.day === d)
        .map((s) => s.period)
        .sort((a2, b2) => a2 - b2);
      for (let i = 1; i < ps.length; i++) {
        if (ps[i] - ps[i - 1] === 1 && sameSession(ps[i - 1], ps[i])) {
          foundPair = true;
          break;
        }
      }
      if (foundPair) break;
    }
    if (foundPair) doublePeriodsSatisfied++;
  }

  const unplaced = Array.from(unplacedMap.values());
  const unplacedCount = unplaced.reduce((acc, u) => acc + u.remainingPeriods, 0);

  return {
    slots: finalSlots,
    unplaced,
    metrics: {
      totalPlaced: finalSlots.length,
      totalRequired,
      unplacedCount,
      totalTeacherGaps,
      doublePeriodsSatisfied,
      doublePeriodsRequested,
      elapsedMs: Math.round(performance.now() - startTime),
      iterations: SA_ITERATIONS,
    },
  };
}
