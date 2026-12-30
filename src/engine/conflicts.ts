import {
  ClassRoom,
  ConflictItem,
  DAY_LABELS,
  getEffectiveTeacherMaxSessions,
  getMathOrLitSubjectKey,
  isArtSubject,
  isAssignmentActive,
  isBlockedClassSlot,
  isItAfterPePair,
  isMusicSubject,
  isPeSubject,
  PERIOD_LABELS,
  ScheduleConfig,
  slotKey,
  Teacher,
  TeachingAssignment,
  TimetableSlot,
} from '../types/schedule';

export interface ConflictReport {
  conflicts: ConflictItem[];
  bySlotId: Map<string, ConflictItem[]>;
  byCellKey: Map<string, ConflictItem[]>; // `${classId}|${day}|${period}`
}

export function cellKey(classId: string, day: number, period: number): string {
  return `${classId}|${day}|${period}`;
}

interface GdtcSlotLike {
  day: number;
  period: number;
}

function evaluateClassGdtcDoublePeriod<T extends GdtcSlotLike>(
  classId: string,
  peSlots: T[],
  morningPeriods: number
): { valid: boolean; reason: string; leadDay: number; leadPeriod: number } {
  if (peSlots.length < 2) {
    return { valid: true, reason: '', leadDay: 0, leadPeriod: 0 };
  }
  const bySess = new Map<string, T[]>();
  const distinctDays = new Set<number>();
  for (const s of peSlots) {
    distinctDays.add(s.day);
    const sessKey = `${s.day}|${s.period < morningPeriods ? 'morning' : 'afternoon'}`;
    const list = bySess.get(sessKey) ?? [];
    list.push(s);
    bySess.set(sessKey, list);
  }

  let pairsFound = 0;
  let overTwoSess: { day: number; sessLabel: string; count: number; leadPeriod: number } | null = null;
  let nonAdjSess: { day: number; sessLabel: string; p1: number; p2: number } | null = null;

  for (const [sk, group] of bySess.entries()) {
    const sorted = [...group].sort((a, b) => a.period - b.period);
    const [dStr, sessKey] = sk.split('|');
    const d = Number(dStr);
    const sessLabel = sessKey === 'morning' ? 'Buổi Sáng' : 'Buổi Chiều';
    if (sorted.length > 2) {
      overTwoSess = {
        day: d,
        sessLabel,
        count: sorted.length,
        leadPeriod: sorted[sorted.length - 1].period,
      };
    }
    let i = 0;
    while (i < sorted.length) {
      if (i + 1 < sorted.length && sorted[i + 1].period - sorted[i].period === 1) {
        pairsFound++;
        i += 2;
      } else {
        i += 1;
      }
    }
    if (sorted.length === 2 && sorted[1].period - sorted[0].period !== 1) {
      nonAdjSess = { day: d, sessLabel, p1: sorted[0].period, p2: sorted[1].period };
    }
  }

  const requiredPairs = Math.floor(peSlots.length / 2);
  if (!overTwoSess && pairsFound >= requiredPairs) {
    return { valid: true, reason: '', leadDay: 0, leadPeriod: 0 };
  }

  if (overTwoSess) {
    return {
      valid: false,
      leadDay: overTwoSess.day,
      leadPeriod: overTwoSess.leadPeriod,
      reason: `Lớp ${classId} đang xếp ${overTwoSess.count} tiết GDTC trong ${overTwoSess.sessLabel} ${DAY_LABELS[overTwoSess.day]} (môn GDTC chỉ xếp thành từng tiết đôi 2 tiết liên tục trong buổi).`,
    };
  }
  if (nonAdjSess) {
    return {
      valid: false,
      leadDay: nonAdjSess.day,
      leadPeriod: nonAdjSess.p2,
      reason: `Lớp ${classId} có 2 tiết GDTC (${PERIOD_LABELS[nonAdjSess.p1]}, ${PERIOD_LABELS[nonAdjSess.p2]}) vào ${nonAdjSess.sessLabel} ${DAY_LABELS[nonAdjSess.day]} chưa liền nhau (môn GDTC bắt buộc dạy tiết đôi 2 tiết liên tục).`,
    };
  }
  const sortedAll = [...peSlots].sort((a, b) => (a.day !== b.day ? a.day - b.day : a.period - b.period));
  const last = sortedAll[sortedAll.length - 1];
  if (distinctDays.size === 1) {
    return {
      valid: false,
      leadDay: last.day,
      leadPeriod: last.period,
      reason: `Lớp ${classId} có tiết GDTC tách giữa Buổi Sáng và Buổi Chiều ngày ${DAY_LABELS[last.day]} (môn GDTC bắt buộc dạy tiết đôi 2 tiết liên tục trong cùng một buổi).`,
    };
  }
  const posSummary = sortedAll
    .map((s) => `${DAY_LABELS[s.day]} ${PERIOD_LABELS[s.period]}`)
    .join(', ');
  return {
    valid: false,
    leadDay: last.day,
    leadPeriod: last.period,
    reason: `Lớp ${classId} đang xếp tách rời môn GDTC (${posSummary}) — bắt buộc xếp thành tiết đôi (2 tiết GDTC liên tục trong cùng một buổi).`,
  };
}

export function detectConflicts(
  slots: TimetableSlot[],
  teachers: Teacher[],
  includeSaturday: boolean,
  maxPeriodsPerDay = 8,
  noWednesdayAfternoon = true,
  morningPeriods = 4,
  minTeacherPeriodsPerSession = 2,
  maxTeacherSessionsPerWeek = 5,
  hdtnMaxOnePerDay = true,
  homeroomTeachMondayMorning = true,
  classes: ClassRoom[] = [],
  noGrade9FridayAfternoon = true,
  noGrade8FridayMorning = true,
  noItAfterPe = true,
  englishMaxOnePerSession = true,
  mathLitMaxTwoAdjacentPerSession = true,
  maxTeacherGapsPerWeek = 2,
  assignments?: TeachingAssignment[],
  teacherBothMorningAndAfternoon = true,
  gdtcMaxOnePerDaySpaced = true,
  noMusicArtOverlap = true,
  gdtcRequireDoublePeriod = false
): ConflictReport {
  const effectiveGdtcDouble = Boolean(gdtcRequireDoublePeriod);
  const effectiveGdtcSpaced = !effectiveGdtcDouble && gdtcMaxOnePerDaySpaced;
  const maxDays = includeSaturday ? 6 : 5;
  const teacherMap = new Map(teachers.map((t) => [t.id, t]));
  const inactiveAssignmentIds = new Set(
    (assignments ?? []).filter((a) => !isAssignmentActive(a)).map((a) => a.id)
  );
  const classGradeMap = new Map(classes.map((c) => [c.id, c.grade]));
  const inferGrade = (classId: string): number | undefined => {
    const known = classGradeMap.get(classId);
    if (known !== undefined) return known;
    const m = /^(\d+)/.exec(classId.trim());
    return m ? Number(m[1]) : undefined;
  };
  const blockConfig = {
    morningPeriods,
    noWednesdayAfternoon,
    noGrade9FridayAfternoon,
    noGrade8FridayMorning,
  };
  const conflicts: ConflictItem[] = [];
  const bySlotId = new Map<string, ConflictItem[]>();
  const byCellKey = new Map<string, ConflictItem[]>();

  const activeSlots = slots.filter((s) => s.day < maxDays);

  const pushConflict = (c: ConflictItem, affectedSlots: TimetableSlot[]) => {
    conflicts.push(c);
    for (const s of affectedSlots) {
      const list = bySlotId.get(s.id) ?? [];
      list.push(c);
      bySlotId.set(s.id, list);

      const ck = cellKey(s.classId, s.day, s.period);
      const clist = byCellKey.get(ck) ?? [];
      clist.push(c);
      byCellKey.set(ck, clist);
    }
  };

  // 1. Check Teacher Double Booking at same (day, period)
  const teacherTimeMap = new Map<string, TimetableSlot[]>();
  // 2. Check Class Double Booking at same (day, period)
  const classTimeMap = new Map<string, TimetableSlot[]>();

  for (const s of activeSlots) {
    const clsGrade = inferGrade(s.classId);
    if (noWednesdayAfternoon && s.day === 2 && s.period >= morningPeriods) {
      pushConflict(
        {
          id: `wed-pm-${s.id}`,
          type: 'blocked_session_violation',
          day: s.day,
          period: s.period,
          slotIds: [s.id],
          classId: s.classId,
          teacherId: s.teacherId ?? undefined,
          message: `Lớp ${s.classId} (${s.subject}) đang xếp vào Chiều Thứ 4 (${PERIOD_LABELS[s.period]}), vi phạm quy định không dạy Chiều Thứ 4.`,
        },
        [s]
      );
    } else if (
      noGrade9FridayAfternoon &&
      clsGrade === 9 &&
      s.day === 4 &&
      s.period >= morningPeriods
    ) {
      pushConflict(
        {
          id: `g9-fri-pm-${s.id}`,
          type: 'blocked_session_violation',
          day: s.day,
          period: s.period,
          slotIds: [s.id],
          classId: s.classId,
          teacherId: s.teacherId ?? undefined,
          message: `Lớp ${s.classId} (${s.subject}) đang xếp vào Chiều Thứ 6 (${PERIOD_LABELS[s.period]}), vi phạm quy định không dạy Chiều Thứ 6 đối với Khối 9 (phụ đạo & bồi dưỡng HSG).`,
        },
        [s]
      );
    } else if (
      noGrade8FridayMorning &&
      clsGrade === 8 &&
      s.day === 4 &&
      s.period < morningPeriods
    ) {
      pushConflict(
        {
          id: `g8-fri-am-${s.id}`,
          type: 'blocked_session_violation',
          day: s.day,
          period: s.period,
          slotIds: [s.id],
          classId: s.classId,
          teacherId: s.teacherId ?? undefined,
          message: `Lớp ${s.classId} (${s.subject}) đang xếp vào Sáng Thứ 6 (${PERIOD_LABELS[s.period]}), vi phạm quy định không dạy Sáng Thứ 6 đối với Khối 8 (phụ đạo & bồi dưỡng HSG).`,
        },
        [s]
      );
    }

    const cKey = `${s.classId}|${s.day}|${s.period}`;
    const cList = classTimeMap.get(cKey) ?? [];
    cList.push(s);
    classTimeMap.set(cKey, cList);

    if (s.teacherId && !s.isFlagSalute) {
      const tKey = `${s.teacherId}|${s.day}|${s.period}`;
      const tList = teacherTimeMap.get(tKey) ?? [];
      tList.push(s);
      teacherTimeMap.set(tKey, tList);

      // 3. Check Teacher Unavailable Slot
      const teacher = teacherMap.get(s.teacherId);
      if (teacher && teacher.unavailableSlots.includes(slotKey(s.day, s.period))) {
        pushConflict(
          {
            id: `unavail-${s.id}`,
            type: 'teacher_unavailable',
            day: s.day,
            period: s.period,
            slotIds: [s.id],
            teacherId: teacher.id,
            classId: s.classId,
            message: `GV ${teacher.shortName} (${teacher.id}) đã đánh dấu bận vào ${DAY_LABELS[s.day]} ${PERIOD_LABELS[s.period]} (lớp ${s.classId}).`,
          },
          [s]
        );
      }
    }
  }

  for (const [, group] of teacherTimeMap.entries()) {
    if (group.length > 1) {
      const teacher = group[0].teacherId ? teacherMap.get(group[0].teacherId) : undefined;
      const classesStr = group.map((g) => g.classId).join(', ');
      pushConflict(
        {
          id: `tdb-${group[0].teacherId}-${group[0].day}-${group[0].period}`,
          type: 'teacher_double_booking',
          day: group[0].day,
          period: group[0].period,
          slotIds: group.map((g) => g.id),
          teacherId: group[0].teacherId ?? undefined,
          message: `Trùng giáo viên ${teacher?.shortName ?? group[0].teacherId}: đang dạy cùng lúc các lớp ${classesStr} (${DAY_LABELS[group[0].day]}, ${PERIOD_LABELS[group[0].period]}).`,
        },
        group
      );
    }
  }

  for (const [, group] of classTimeMap.entries()) {
    if (group.length > 1) {
      const subjectsStr = group.map((g) => g.subject).join(' & ');
      pushConflict(
        {
          id: `cdb-${group[0].classId}-${group[0].day}-${group[0].period}`,
          type: 'class_double_booking',
          day: group[0].day,
          period: group[0].period,
          slotIds: group.map((g) => g.id),
          classId: group[0].classId,
          message: `Trùng lớp ${group[0].classId}: xếp cùng lúc ${subjectsStr} (${DAY_LABELS[group[0].day]}, ${PERIOD_LABELS[group[0].period]}).`,
        },
        group
      );
    }
  }

  // 4. Check Daily Teaching Period Limit (<= maxPeriodsPerDay, default 7) for Classes & Teachers
  const classDayMap = new Map<string, TimetableSlot[]>();
  const teacherDayMap = new Map<string, TimetableSlot[]>();
  for (const s of activeSlots) {
    if (!s.isFlagSalute) {
      const cdKey = `${s.classId}|${s.day}`;
      const cdList = classDayMap.get(cdKey) ?? [];
      cdList.push(s);
      classDayMap.set(cdKey, cdList);
    }

    if (s.teacherId && !s.isFlagSalute) {
      const tdKey = `${s.teacherId}|${s.day}`;
      const tdList = teacherDayMap.get(tdKey) ?? [];
      tdList.push(s);
      teacherDayMap.set(tdKey, tdList);
    }
  }

  for (const [, group] of classDayMap.entries()) {
    if (group.length > maxPeriodsPerDay) {
      pushConflict(
        {
          id: `cdl-${group[0].classId}-${group[0].day}`,
          type: 'daily_limit_exceeded',
          day: group[0].day,
          period: group[group.length - 1].period,
          slotIds: group.map((g) => g.id),
          classId: group[0].classId,
          message: `Lớp ${group[0].classId} đang xếp ${group.length} tiết vào ${DAY_LABELS[group[0].day]} (vượt giới hạn tối đa ${maxPeriodsPerDay} tiết/ngày).`,
        },
        group
      );
    }
  }

  for (const [, group] of teacherDayMap.entries()) {
    if (group.length > maxPeriodsPerDay) {
      const teacher = group[0].teacherId ? teacherMap.get(group[0].teacherId) : undefined;
      pushConflict(
        {
          id: `tdl-${group[0].teacherId}-${group[0].day}`,
          type: 'daily_limit_exceeded',
          day: group[0].day,
          period: group[group.length - 1].period,
          slotIds: group.map((g) => g.id),
          teacherId: group[0].teacherId ?? undefined,
          message: `GV ${teacher?.shortName ?? group[0].teacherId} đang dạy ${group.length} tiết vào ${DAY_LABELS[group[0].day]} (vượt giới hạn tối đa ${maxPeriodsPerDay} tiết/ngày).`,
        },
        group
      );
    }
  }

  // 5. Check Minimum Teacher Periods Per Active Session (>= minTeacherPeriodsPerSession, default 3)
  if (minTeacherPeriodsPerSession > 1) {
    const teacherTotalActive = new Map<string, number>();
    const teacherNonHdtnCount = new Map<string, number>();
    const teacherHdtnClasses = new Map<string, Set<string>>();
    const teacherSessionMap = new Map<string, TimetableSlot[]>();
    for (const s of activeSlots) {
      if (!s.teacherId || s.isFlagSalute) continue;
      teacherTotalActive.set(s.teacherId, (teacherTotalActive.get(s.teacherId) ?? 0) + 1);
      if (s.subject === 'HĐTN') {
        let cSet = teacherHdtnClasses.get(s.teacherId);
        if (!cSet) {
          cSet = new Set<string>();
          teacherHdtnClasses.set(s.teacherId, cSet);
        }
        cSet.add(s.classId);
      } else {
        teacherNonHdtnCount.set(s.teacherId, (teacherNonHdtnCount.get(s.teacherId) ?? 0) + 1);
      }
      const sessKey = s.period < morningPeriods ? 'morning' : 'afternoon';
      const tsKey = `${s.teacherId}|${s.day}|${sessKey}`;
      const list = teacherSessionMap.get(tsKey) ?? [];
      list.push(s);
      teacherSessionMap.set(tsKey, list);
    }

    for (const [tsKey, group] of teacherSessionMap.entries()) {
      const [teacherId, dayStr, sessKey] = tsKey.split('|');
      const total = teacherTotalActive.get(teacherId) ?? 0;
      if (total < minTeacherPeriodsPerSession) continue;
      // If HĐTN <= 1/lớp/ngày is enabled, a teacher whose total non-HĐTN periods + distinct HĐTN classes
      // is strictly below minTeacherPeriodsPerSession (e.g., GV02 teaching only 6/1 HĐTN x3) cannot
      // mathematically teach >= 3 periods in a single session without violating HĐTN <= 1/lớp/ngày.
      if (hdtnMaxOnePerDay) {
        const maxFeasibleInSession =
          (teacherNonHdtnCount.get(teacherId) ?? 0) +
          (teacherHdtnClasses.get(teacherId)?.size ?? 0);
        if (maxFeasibleInSession < minTeacherPeriodsPerSession) continue;
      }
      const teacher = teacherMap.get(teacherId);
      const day = Number(dayStr);
      // Homeroom teachers supervise Chào Cờ (Mon P1). When their weekly load minus minTeacherPerSession
      // cannot be partitioned into {3, 4} (e.g., GV25 with 8 periods: 2 on Mon AM + Chào Cờ = 3, plus 3+3),
      // teaching 2 periods on Mon AM alongside Chào Cờ satisfies the session minimum.
      if (
        homeroomTeachMondayMorning &&
        day === 0 &&
        sessKey === 'morning' &&
        teacher &&
        (teacher.roles.includes('homeroom') || Boolean(teacher.homeroomClassId)) &&
        group.length + 1 >= minTeacherPeriodsPerSession
      ) {
        const remAfterMin = total - minTeacherPeriodsPerSession;
        const cannotFitFullMinOnMon =
          remAfterMin > 0 &&
          (remAfterMin < minTeacherPeriodsPerSession ||
            (remAfterMin % minTeacherPeriodsPerSession) * (minTeacherPeriodsPerSession + 1) > remAfterMin);
        if (cannotFitFullMinOnMon) continue;
      }
      if (group.length > 0 && group.length < minTeacherPeriodsPerSession) {
        const sessLabel = sessKey === 'morning' ? 'Buổi Sáng' : 'Buổi Chiều';
        pushConflict(
          {
            id: `tms-${teacherId}-${day}-${sessKey}`,
            type: 'teacher_min_session_violation',
            day,
            period: group[0].period,
            slotIds: group.map((g) => g.id),
            teacherId,
            message: `GV ${teacher?.shortName ?? teacherId} (${teacherId}) chỉ dạy ${group.length} tiết vào ${sessLabel} ${DAY_LABELS[day]} (yêu cầu mỗi buổi tối thiểu ${minTeacherPeriodsPerSession} tiết).`,
          },
          group
        );
      }
    }
  }

  // 6. Check Maximum Active Sessions Per Week per Teacher (per-teacher override or global maxTeacherSessionsPerWeek)
  {
    const teacherSessionsSet = new Map<string, Set<string>>();
    const teacherAllSlots = new Map<string, TimetableSlot[]>();
    for (const s of activeSlots) {
      if (!s.teacherId || s.isFlagSalute) continue;
      const sessKey = `${s.day}|${s.period < morningPeriods ? 'morning' : 'afternoon'}`;
      let sSet = teacherSessionsSet.get(s.teacherId);
      if (!sSet) {
        sSet = new Set<string>();
        teacherSessionsSet.set(s.teacherId, sSet);
      }
      sSet.add(sessKey);
      const list = teacherAllSlots.get(s.teacherId) ?? [];
      list.push(s);
      teacherAllSlots.set(s.teacherId, list);
    }

    for (const [teacherId, sSet] of teacherSessionsSet.entries()) {
      const teacher = teacherMap.get(teacherId);
      const effectiveMaxSess = getEffectiveTeacherMaxSessions(teacher, maxTeacherSessionsPerWeek);
      if (effectiveMaxSess > 0 && sSet.size > effectiveMaxSess) {
        const tSlots = teacherAllSlots.get(teacherId) ?? [];
        const lastSlot = tSlots[tSlots.length - 1];
        pushConflict(
          {
            id: `tmaxsess-${teacherId}`,
            type: 'teacher_max_sessions_exceeded',
            day: lastSlot?.day ?? 0,
            period: lastSlot?.period ?? 0,
            slotIds: tSlots.map((g) => g.id),
            teacherId,
            message: `GV ${teacher?.shortName ?? teacherId} (${teacherId}) đang dạy ${sSet.size} buổi/tuần (vượt giới hạn tối đa ${effectiveMaxSess} buổi/tuần${teacher?.maxSessionsPerWeek ? ' đã chọn cho GV' : ''}).`,
          },
          tSlots
        );
      }
    }
  }

  // 7. Check HĐTN max 1 period per class per day (riêng môn HĐTN không dạy quá 1 tiết/lớp)
  if (hdtnMaxOnePerDay) {
    const hdtnClassDayMap = new Map<string, TimetableSlot[]>();
    for (const s of activeSlots) {
      if (s.subject !== 'HĐTN') continue;
      const hk = `${s.classId}|${s.day}`;
      const list = hdtnClassDayMap.get(hk) ?? [];
      list.push(s);
      hdtnClassDayMap.set(hk, list);
    }
    for (const [, group] of hdtnClassDayMap.entries()) {
      if (group.length > 1) {
        pushConflict(
          {
            id: `hdtn-${group[0].classId}-${group[0].day}`,
            type: 'hdtn_daily_limit_exceeded',
            day: group[0].day,
            period: group[group.length - 1].period,
            slotIds: group.map((g) => g.id),
            classId: group[0].classId,
            teacherId: group[0].teacherId ?? undefined,
            message: `Lớp ${group[0].classId} đang xếp ${group.length} tiết HĐTN vào ${DAY_LABELS[group[0].day]} (riêng môn HĐTN không dạy quá 1 tiết/lớp/ngày).`,
          },
          group
        );
      }
    }
  }

  // 7b. Check GDTC max 1 period/class/day (mỗi ngày mỗi lớp chỉ học 1 tiết GDTC)
  if (effectiveGdtcSpaced) {
    const gdtcByClassDay = new Map<string, TimetableSlot[]>();
    for (const s of activeSlots) {
      if (s.isFlagSalute || !isPeSubject(s.subject)) continue;
      const k = `${s.classId}|${s.day}`;
      const list = gdtcByClassDay.get(k) ?? [];
      list.push(s);
      gdtcByClassDay.set(k, list);
    }

    for (const group of gdtcByClassDay.values()) {
      if (group.length > 1) {
        pushConflict(
          {
            id: `gdtc-day-${group[0].classId}-${group[0].day}`,
            type: 'gdtc_daily_spacing_violation',
            day: group[0].day,
            period: group[group.length - 1].period,
            slotIds: group.map((g) => g.id),
            classId: group[0].classId,
            teacherId: group[0].teacherId ?? undefined,
            message: `Lớp ${group[0].classId} đang xếp ${group.length} tiết GDTC vào ${DAY_LABELS[group[0].day]} (mỗi ngày mỗi lớp chỉ học 1 tiết GDTC).`,
          },
          group
        );
      }
    }
  }

  // 7c. Check GDTC mandatory double period (mỗi lớp học 2 tiết GDTC liên tục trong cùng một buổi)
  if (effectiveGdtcDouble) {
    const gdtcByClass = new Map<string, TimetableSlot[]>();
    for (const s of activeSlots) {
      if (s.isFlagSalute || !isPeSubject(s.subject)) continue;
      const list = gdtcByClass.get(s.classId) ?? [];
      list.push(s);
      gdtcByClass.set(s.classId, list);
    }

    for (const [classId, group] of gdtcByClass.entries()) {
      const evalRes = evaluateClassGdtcDoublePeriod(classId, group, morningPeriods);
      if (!evalRes.valid) {
        pushConflict(
          {
            id: `gdtc-double-${classId}`,
            type: 'gdtc_double_period_violation',
            day: evalRes.leadDay,
            period: evalRes.leadPeriod,
            slotIds: group.map((g) => g.id),
            classId,
            teacherId: group[0]?.teacherId ?? undefined,
            message: evalRes.reason,
          },
          group
        );
      }
    }
  }

  // 8. Check Homeroom Teachers must teach on Monday Morning (GVCN phải có tiết dạy vào Sáng Thứ 2)
  if (homeroomTeachMondayMorning) {
    const teacherActiveTotal = new Map<string, number>();
    const teacherMonMorningCount = new Map<string, number>();
    for (const s of activeSlots) {
      if (!s.teacherId || s.isFlagSalute) continue;
      teacherActiveTotal.set(s.teacherId, (teacherActiveTotal.get(s.teacherId) ?? 0) + 1);
      if (s.day === 0 && s.period > 0 && s.period < morningPeriods) {
        teacherMonMorningCount.set(s.teacherId, (teacherMonMorningCount.get(s.teacherId) ?? 0) + 1);
      }
    }
    for (const t of teachers) {
      const isHomeroom = t.roles.includes('homeroom') || Boolean(t.homeroomClassId);
      if (!isHomeroom) continue;
      if ((teacherActiveTotal.get(t.id) ?? 0) === 0) continue;
      if ((teacherMonMorningCount.get(t.id) ?? 0) === 0) {
        pushConflict(
          {
            id: `hr-mon-am-${t.id}`,
            type: 'homeroom_monday_morning_missing',
            day: 0,
            period: 1,
            slotIds: [],
            teacherId: t.id,
            classId: t.homeroomClassId,
            message: `GVCN ${t.shortName} (${t.id}${t.homeroomClassId ? ` - lớp ${t.homeroomClassId}` : ''}) chưa có tiết dạy vào Sáng Thứ 2.`,
          },
          []
        );
      }
    }
  }

  // 9. Check Teacher Fixed Slots (Tiết cố định của giáo viên)
  for (const t of teachers) {
    const fixedList = t.fixedSlots ?? [];
    for (const fs of fixedList) {
      if (inactiveAssignmentIds.has(fs.assignmentId)) continue;
      if (fs.day < 0 || fs.day >= maxDays) continue;
      if (fs.day === 0 && fs.period === 0) continue;
      if (isBlockedClassSlot(fs.day, fs.period, inferGrade(fs.classId), blockConfig)) continue;

      const matched = activeSlots.some(
        (s) =>
          !s.isFlagSalute &&
          s.classId === fs.classId &&
          s.day === fs.day &&
          s.period === fs.period &&
          s.teacherId === t.id &&
          (s.assignmentId === fs.assignmentId || s.subject === fs.subject)
      );
      if (!matched) {
        const occupying = activeSlots.filter(
          (s) => s.classId === fs.classId && s.day === fs.day && s.period === fs.period
        );
        pushConflict(
          {
            id: `fixed-${t.id}-${fs.classId}-${fs.day}-${fs.period}`,
            type: 'fixed_slot_violation',
            day: fs.day,
            period: fs.period,
            slotIds: occupying.map((o) => o.id),
            teacherId: t.id,
            classId: fs.classId,
            message: `Tiết cố định của GV ${t.shortName} (${t.id}) — lớp ${fs.classId} (${fs.subject}) vào ${DAY_LABELS[fs.day]} ${PERIOD_LABELS[fs.period]} chưa được xếp đúng vị trí.`,
          },
          occupying
        );
      }
    }
  }

  // 10. Check IT (Tin học) must not be scheduled immediately after PE (GDTC) in the same session
  if (noItAfterPe) {
    const classDaySlots = new Map<string, TimetableSlot[]>();
    for (const s of activeSlots) {
      if (s.isFlagSalute) continue;
      const k = `${s.classId}|${s.day}`;
      const list = classDaySlots.get(k) ?? [];
      list.push(s);
      classDaySlots.set(k, list);
    }
    for (const [, daySlots] of classDaySlots.entries()) {
      const byPeriod = new Map<number, TimetableSlot[]>();
      for (const s of daySlots) {
        const list = byPeriod.get(s.period) ?? [];
        list.push(s);
        byPeriod.set(s.period, list);
      }
      for (const s of daySlots) {
        if (s.subject !== 'Tin học') continue;
        const prevList = byPeriod.get(s.period - 1) ?? [];
        for (const prev of prevList) {
          if (isItAfterPePair(prev.subject, s.subject, prev.period, s.period, morningPeriods)) {
            pushConflict(
              {
                id: `it-after-pe-${s.classId}-${s.day}-${prev.period}-${s.period}`,
                type: 'it_after_pe_violation',
                day: s.day,
                period: s.period,
                slotIds: [prev.id, s.id],
                classId: s.classId,
                teacherId: s.teacherId ?? undefined,
                message: `Lớp ${s.classId}: môn Tin học (${PERIOD_LABELS[s.period]}) đang xếp ngay sau tiết GDTC (${PERIOD_LABELS[prev.period]}) vào ${DAY_LABELS[s.day]} (không bố trí Tin học sau tiết GDTC).`,
              },
              [prev, s]
            );
          }
        }
      }
    }
  }

  // 11. Check English (Tiếng Anh) max 1 period per class per session (mỗi lớp học tối đa 1 tiết/buổi)
  if (englishMaxOnePerSession) {
    const englishClassSessMap = new Map<string, TimetableSlot[]>();
    for (const s of activeSlots) {
      if (s.isFlagSalute || s.subject !== 'Tiếng Anh') continue;
      const sessKey = s.period < morningPeriods ? 'morning' : 'afternoon';
      const ek = `${s.classId}|${s.day}|${sessKey}`;
      const list = englishClassSessMap.get(ek) ?? [];
      list.push(s);
      englishClassSessMap.set(ek, list);
    }
    for (const [ek, group] of englishClassSessMap.entries()) {
      if (group.length > 1) {
        const [, , sessKey] = ek.split('|');
        const sessLabel = sessKey === 'morning' ? 'Buổi Sáng' : 'Buổi Chiều';
        pushConflict(
          {
            id: `eng-sess-${group[0].classId}-${group[0].day}-${sessKey}`,
            type: 'english_session_limit_exceeded',
            day: group[0].day,
            period: group[group.length - 1].period,
            slotIds: group.map((g) => g.id),
            classId: group[0].classId,
            teacherId: group[0].teacherId ?? undefined,
            message: `Lớp ${group[0].classId} đang xếp ${group.length} tiết Tiếng Anh trong ${sessLabel} ${DAY_LABELS[group[0].day]} (môn Tiếng Anh mỗi lớp chỉ học 1 tiết/buổi).`,
          },
          group
        );
      }
    }
  }

  // 12. Check Math (Toán) & Literature (Ngữ văn):
  //     - max 2 periods/class/session and adjacent when 2
  //     - max 2 periods/class/day
  //     - consecutive teaching sessions spaced 2..4 half-days (1..2 days) apart
  if (mathLitMaxTwoAdjacentPerSession) {
    const mathLitSessMap = new Map<string, TimetableSlot[]>();
    const mathLitDayMap = new Map<string, TimetableSlot[]>();
    const mathLitClassSubjHalfMap = new Map<string, Map<number, TimetableSlot[]>>();

    for (const s of activeSlots) {
      if (s.isFlagSalute) continue;
      const subjKey = getMathOrLitSubjectKey(s.subject);
      if (!subjKey) continue;
      const isAfternoon = s.period >= morningPeriods;
      const sessKey = isAfternoon ? 'afternoon' : 'morning';
      const mk = `${s.classId}|${s.day}|${sessKey}|${subjKey}`;
      const list = mathLitSessMap.get(mk) ?? [];
      list.push(s);
      mathLitSessMap.set(mk, list);

      const dk = `${s.classId}|${s.day}|${subjKey}`;
      const dList = mathLitDayMap.get(dk) ?? [];
      dList.push(s);
      mathLitDayMap.set(dk, dList);

      const csk = `${s.classId}|${subjKey}`;
      let halfMap = mathLitClassSubjHalfMap.get(csk);
      if (!halfMap) {
        halfMap = new Map<number, TimetableSlot[]>();
        mathLitClassSubjHalfMap.set(csk, halfMap);
      }
      const halfIdx = s.day * 2 + (isAfternoon ? 1 : 0);
      const hList = halfMap.get(halfIdx) ?? [];
      hList.push(s);
      halfMap.set(halfIdx, hList);
    }

    const flaggedMaxSessDayKey = new Set<string>();
    for (const [mk, group] of mathLitSessMap.entries()) {
      if (group.length < 2) continue;
      const sorted = [...group].sort((a, b) => a.period - b.period);
      const [, , sessKey, subjKey] = mk.split('|');
      const sessLabel = sessKey === 'morning' ? 'Buổi Sáng' : 'Buổi Chiều';
      if (sorted.length > 2) {
        flaggedMaxSessDayKey.add(`${sorted[0].classId}|${sorted[0].day}|${subjKey}`);
        pushConflict(
          {
            id: `mathlit-max-${sorted[0].classId}-${sorted[0].day}-${sessKey}-${subjKey}`,
            type: 'math_lit_session_violation',
            day: sorted[0].day,
            period: sorted[sorted.length - 1].period,
            slotIds: sorted.map((g) => g.id),
            classId: sorted[0].classId,
            teacherId: sorted[0].teacherId ?? undefined,
            message: `Lớp ${sorted[0].classId} đang xếp ${sorted.length} tiết ${subjKey} trong ${sessLabel} ${DAY_LABELS[sorted[0].day]} (môn Toán, Ngữ văn chỉ dạy tối đa 2 tiết/lớp/buổi và tối đa 2 tiết/ngày).`,
          },
          sorted
        );
      } else if (sorted[1].period - sorted[0].period !== 1) {
        pushConflict(
          {
            id: `mathlit-adj-${sorted[0].classId}-${sorted[0].day}-${sessKey}-${subjKey}`,
            type: 'math_lit_session_violation',
            day: sorted[0].day,
            period: sorted[1].period,
            slotIds: sorted.map((g) => g.id),
            classId: sorted[0].classId,
            teacherId: sorted[0].teacherId ?? undefined,
            message: `Lớp ${sorted[0].classId} có 2 tiết ${subjKey} (${PERIOD_LABELS[sorted[0].period]}, ${PERIOD_LABELS[sorted[1].period]}) trong ${sessLabel} ${DAY_LABELS[sorted[0].day]} chưa xếp gần nhau (nếu học 2 tiết/buổi phải xếp liền nhau).`,
          },
          sorted
        );
      }
    }

    for (const [dk, dayGroup] of mathLitDayMap.entries()) {
      if (dayGroup.length <= 2 || flaggedMaxSessDayKey.has(dk)) continue;
      const sorted = [...dayGroup].sort((a, b) => a.period - b.period);
      const [classId, , subjKey] = dk.split('|');
      pushConflict(
        {
          id: `mathlit-daymax-${classId}-${sorted[0].day}-${subjKey}`,
          type: 'math_lit_session_violation',
          day: sorted[0].day,
          period: sorted[sorted.length - 1].period,
          slotIds: sorted.map((g) => g.id),
          classId,
          teacherId: sorted[0].teacherId ?? undefined,
          message: `Lớp ${classId} đang xếp ${sorted.length} tiết ${subjKey} trong ngày ${DAY_LABELS[sorted[0].day]} (môn Toán, Ngữ văn mỗi ngày dạy tối đa 2 tiết).`,
        },
        sorted
      );
    }

    const formatHalfLabel = (h: number) =>
      `${h % 2 === 0 ? 'Sáng' : 'Chiều'} ${DAY_LABELS[Math.floor(h / 2)]}`;

    for (const [csk, halfMap] of mathLitClassSubjHalfMap.entries()) {
      const halves = Array.from(halfMap.keys()).sort((a, b) => a - b);
      if (halves.length < 2) continue;
      const [classId, subjKey] = csk.split('|');
      for (let i = 0; i + 1 < halves.length; i++) {
        const h1 = halves[i];
        const h2 = halves[i + 1];
        const diff = h2 - h1;
        if (diff >= 2 && diff <= 4) continue;
        const pairSlots = [...(halfMap.get(h1) ?? []), ...(halfMap.get(h2) ?? [])];
        const leadSlot = pairSlots[pairSlots.length - 1];
        pushConflict(
          {
            id: `mathlit-gap-${classId}-${subjKey}-${h1}-${h2}`,
            type: 'math_lit_session_violation',
            day: leadSlot.day,
            period: leadSlot.period,
            slotIds: pairSlots.map((g) => g.id),
            classId,
            teacherId: leadSlot.teacherId ?? undefined,
            message:
              diff < 2
                ? `Lớp ${classId} xếp môn ${subjKey} vào ${formatHalfLabel(h1)} và ${formatHalfLabel(h2)} chỉ cách nhau ${diff} buổi (yêu cầu cách nhau từ 2 đến 4 buổi / 1 đến 2 ngày).`
                : `Lớp ${classId} xếp môn ${subjKey} vào ${formatHalfLabel(h1)} và ${formatHalfLabel(h2)} cách nhau ${diff} buổi (yêu cầu cách nhau từ 2 đến 4 buổi / 1 đến 2 ngày).`,
          },
          pairSlots
        );
      }
    }
  }

  // 13. Check maximum teacher weekly gaps (mỗi GV lủng tối đa maxTeacherGapsPerWeek tiết/tuần)
  if (maxTeacherGapsPerWeek > 0) {
    for (const teacher of teachers) {
      const gapInfo = analyzeTeacherGaps(teacher.id, activeSlots, maxDays, morningPeriods);
      if (gapInfo.totalGaps > maxTeacherGapsPerWeek) {
        const gappedSlots: TimetableSlot[] = [];
        let firstGapDay = 0;
        let firstGapPeriod = 0;
        for (let d = 0; d < maxDays; d++) {
          if (gapInfo.gapsByDay[d] <= 0) continue;
          const daySlots = activeSlots.filter(
            (s) => s.teacherId === teacher.id && !s.isFlagSalute && s.day === d
          );
          for (const sessIsMorning of [true, false]) {
            const sSlots = daySlots
              .filter((s) => (sessIsMorning ? s.period < morningPeriods : s.period >= morningPeriods))
              .sort((a, b) => a.period - b.period);
            if (sSlots.length >= 2) {
              const span = sSlots[sSlots.length - 1].period - sSlots[0].period + 1;
              if (span > sSlots.length) {
                if (gappedSlots.length === 0) {
                  firstGapDay = d;
                  firstGapPeriod = sSlots[0].period;
                }
                gappedSlots.push(...sSlots);
              }
            }
          }
        }
        pushConflict(
          {
            id: `tmaxgap-${teacher.id}`,
            type: 'teacher_max_gaps_exceeded',
            day: firstGapDay,
            period: firstGapPeriod,
            slotIds: gappedSlots.map((s) => s.id),
            teacherId: teacher.id,
            message: `GV ${teacher.shortName} (${teacher.id}) bị lủng ${gapInfo.totalGaps} tiết/tuần (vượt giới hạn tối đa ${maxTeacherGapsPerWeek} tiết lủng/tuần).`,
          },
          gappedSlots
        );
      }
    }
  }

  // 14. Teacher Morning + Afternoon is a best-effort ("Nếu được") priority handled by the scheduler
  // and surfaced in the timetable audit bar, so it does not raise blocking hard conflicts.
  void teacherBothMorningAndAfternoon;

  // 15. Check Music (Âm nhạc) and Art (Mĩ thuật) must not be taught in the same (day, period) across the school
  if (noMusicArtOverlap) {
    const musicArtByTime = new Map<string, { music: TimetableSlot[]; art: TimetableSlot[] }>();
    for (const s of activeSlots) {
      if (s.isFlagSalute) continue;
      const isMusic = isMusicSubject(s.subject);
      const isArt = !isMusic && isArtSubject(s.subject);
      if (!isMusic && !isArt) continue;
      const tk = `${s.day}|${s.period}`;
      let entry = musicArtByTime.get(tk);
      if (!entry) {
        entry = { music: [], art: [] };
        musicArtByTime.set(tk, entry);
      }
      if (isMusic) entry.music.push(s);
      else entry.art.push(s);
    }
    for (const [tk, entry] of musicArtByTime.entries()) {
      if (entry.music.length === 0 || entry.art.length === 0) continue;
      const [dayStr, periodStr] = tk.split('|');
      const day = Number(dayStr);
      const period = Number(periodStr);
      const allAffected = [...entry.music, ...entry.art];
      const musicClasses = entry.music.map((s) => `lớp ${s.classId}`).join(', ');
      const artClasses = entry.art.map((s) => `lớp ${s.classId}`).join(', ');
      pushConflict(
        {
          id: `music-art-${day}-${period}`,
          type: 'music_art_overlap_violation',
          day,
          period,
          slotIds: allAffected.map((s) => s.id),
          classId: entry.music[0].classId,
          teacherId: entry.music[0].teacherId ?? undefined,
          message: `Môn Âm nhạc (${musicClasses}) và môn Mĩ thuật (${artClasses}) đang dạy cùng tiết vào ${DAY_LABELS[day]} ${PERIOD_LABELS[period]} (quy định có tiết Âm nhạc thì không có tiết Mĩ thuật).`,
        },
        allAffected
      );
    }
  }

  return { conflicts, bySlotId, byCellKey };
}

/**
 * Real-time drag-over validation: simulates swapping/moving a dragged slot
 * into target (classId, day, period) and returns human-readable conflict warnings.
 */
export function previewDragConflict(
  slots: TimetableSlot[],
  teachers: Teacher[],
  source: { classId: string; day: number; period: number },
  target: { classId: string; day: number; period: number },
  maxPeriodsPerDay = 8,
  noWednesdayAfternoon = true,
  morningPeriods = 4,
  minTeacherPeriodsPerSession = 2,
  maxTeacherSessionsPerWeek = 5,
  hdtnMaxOnePerDay = true,
  homeroomTeachMondayMorning = true,
  classes: ClassRoom[] = [],
  noGrade9FridayAfternoon = true,
  noGrade8FridayMorning = true,
  noItAfterPe = true,
  englishMaxOnePerSession = true,
  mathLitMaxTwoAdjacentPerSession = true,
  maxTeacherGapsPerWeek = 2,
  teacherBothMorningAndAfternoon = true,
  gdtcMaxOnePerDaySpaced = true,
  noMusicArtOverlap = true,
  gdtcRequireDoublePeriod = false
): { hasConflict: boolean; reasons: string[]; blocked: boolean } {
  const effectiveGdtcDouble = Boolean(gdtcRequireDoublePeriod);
  const effectiveGdtcSpaced = !effectiveGdtcDouble && gdtcMaxOnePerDaySpaced;
  if (
    source.classId === target.classId &&
    source.day === target.day &&
    source.period === target.period
  ) {
    return { hasConflict: false, reasons: [], blocked: false };
  }

  // Flag salute slot at Mon P1 is always fixed
  if ((target.day === 0 && target.period === 0) || (source.day === 0 && source.period === 0)) {
    return {
      hasConflict: true,
      blocked: true,
      reasons: ['Tiết 1 Thứ 2 cố định là Chào Cờ, không thể hoán đổi.'],
    };
  }

  // No classes on Wednesday afternoon (day=2, period>=morningPeriods)
  if (
    noWednesdayAfternoon &&
    ((target.day === 2 && target.period >= morningPeriods) ||
      (source.day === 2 && source.period >= morningPeriods))
  ) {
    return {
      hasConflict: true,
      blocked: true,
      reasons: ['Chiều Thứ 4 không dạy theo quy định của trường, không thể xếp tiết vào buổi này.'],
    };
  }

  const classGradeMap = new Map(classes.map((c) => [c.id, c.grade]));
  const inferGrade = (classId: string): number | undefined => {
    const known = classGradeMap.get(classId);
    if (known !== undefined) return known;
    const m = /^(\d+)/.exec(classId.trim());
    return m ? Number(m[1]) : undefined;
  };
  const tgtGrade = inferGrade(target.classId);
  if (
    noGrade9FridayAfternoon &&
    tgtGrade === 9 &&
    target.day === 4 &&
    target.period >= morningPeriods
  ) {
    return {
      hasConflict: true,
      blocked: true,
      reasons: [
        'Khối 9 không dạy Chiều Thứ 6 (phụ đạo & bồi dưỡng HSG), không thể xếp tiết vào buổi này.',
      ],
    };
  }
  if (
    noGrade8FridayMorning &&
    tgtGrade === 8 &&
    target.day === 4 &&
    target.period < morningPeriods
  ) {
    return {
      hasConflict: true,
      blocked: true,
      reasons: [
        'Khối 8 không dạy Sáng Thứ 6 (phụ đạo & bồi dưỡng HSG), không thể xếp tiết vào buổi này.',
      ],
    };
  }

  // Cross-class drag is a class mismatch warning
  if (source.classId !== target.classId) {
    return {
      hasConflict: true,
      blocked: true,
      reasons: [`Không thể kéo tiết từ lớp ${source.classId} sang lớp ${target.classId} (trùng/sai lớp phân công).`],
    };
  }

  const srcSlot = slots.find(
    (s) => s.classId === source.classId && s.day === source.day && s.period === source.period
  );
  const tgtSlot = slots.find(
    (s) => s.classId === target.classId && s.day === target.day && s.period === target.period
  );

  if (!srcSlot) {
    return { hasConflict: false, reasons: [], blocked: false };
  }

  if (srcSlot.isFixed) {
    return {
      hasConflict: true,
      blocked: true,
      reasons: [
        `Tiết ${srcSlot.subject} lớp ${srcSlot.classId} là tiết cố định của GV (chỉnh sửa tại mục Giáo viên & Tiết bận).`,
      ],
    };
  }

  if (tgtSlot?.locked) {
    return {
      hasConflict: true,
      blocked: true,
      reasons: [
        tgtSlot.isFixed
          ? `Ô đích (${DAY_LABELS[target.day]} ${PERIOD_LABELS[target.period]}) là tiết cố định của GV (chỉnh sửa tại mục Giáo viên & Tiết bận).`
          : `Ô đích (${DAY_LABELS[target.day]} ${PERIOD_LABELS[target.period]}) đang được khóa.`,
      ],
    };
  }

  const teacherMap = new Map(teachers.map((t) => [t.id, t]));
  const reasons: string[] = [];

  // Check if srcSlot's teacher conflicts at target (day, period)
  if (srcSlot.teacherId) {
    const teacher = teacherMap.get(srcSlot.teacherId);
    if (teacher?.unavailableSlots.includes(slotKey(target.day, target.period))) {
      reasons.push(
        `GV ${teacher.shortName} đã đánh dấu bận vào ${DAY_LABELS[target.day]} ${PERIOD_LABELS[target.period]}.`
      );
    }
    const clash = slots.find(
      (s) =>
        s.id !== srcSlot.id &&
        s.id !== tgtSlot?.id &&
        s.teacherId === srcSlot.teacherId &&
        s.day === target.day &&
        s.period === target.period
    );
    if (clash) {
      reasons.push(
        `Trùng GV ${teacher?.shortName ?? srcSlot.teacherId}: đang dạy lớp ${clash.classId} (${clash.subject}) ở ${DAY_LABELS[target.day]} ${PERIOD_LABELS[target.period]}.`
      );
    }
  }

  // Check if tgtSlot's teacher conflicts at source (day, period)
  if (tgtSlot?.teacherId) {
    const teacher = teacherMap.get(tgtSlot.teacherId);
    if (teacher?.unavailableSlots.includes(slotKey(source.day, source.period))) {
      reasons.push(
        `GV ${teacher.shortName} đã đánh dấu bận vào ${DAY_LABELS[source.day]} ${PERIOD_LABELS[source.period]}.`
      );
    }
    const clash = slots.find(
      (s) =>
        s.id !== tgtSlot.id &&
        s.id !== srcSlot.id &&
        s.teacherId === tgtSlot.teacherId &&
        s.day === source.day &&
        s.period === source.period
    );
    if (clash) {
      reasons.push(
        `Trùng GV ${teacher?.shortName ?? tgtSlot.teacherId}: đang dạy lớp ${clash.classId} (${clash.subject}) ở ${DAY_LABELS[source.day]} ${PERIOD_LABELS[source.period]}.`
      );
    }
  }

  // Check daily period limit (<= maxPeriodsPerDay) when moving/swapping across different days
  if (source.day !== target.day) {
    if (!tgtSlot) {
      const classTargetCount = slots.filter(
        (s) => s.classId === target.classId && s.day === target.day && !s.isFlagSalute
      ).length;
      if (classTargetCount + 1 > maxPeriodsPerDay) {
        reasons.push(
          `Lớp ${target.classId} sẽ có ${classTargetCount + 1} tiết vào ${DAY_LABELS[target.day]} (vượt quá ${maxPeriodsPerDay} tiết/ngày).`
        );
      }
    }
    if (srcSlot.teacherId && srcSlot.teacherId !== tgtSlot?.teacherId) {
      const teacher = teacherMap.get(srcSlot.teacherId);
      const tTargetCount = slots.filter(
        (s) => s.teacherId === srcSlot.teacherId && !s.isFlagSalute && s.day === target.day
      ).length;
      if (tTargetCount + 1 > maxPeriodsPerDay) {
        reasons.push(
          `GV ${teacher?.shortName ?? srcSlot.teacherId} sẽ dạy ${tTargetCount + 1} tiết vào ${DAY_LABELS[target.day]} (vượt quá ${maxPeriodsPerDay} tiết/ngày).`
        );
      }
    }
    if (tgtSlot?.teacherId && tgtSlot.teacherId !== srcSlot.teacherId) {
      const teacher = teacherMap.get(tgtSlot.teacherId);
      const tSourceCount = slots.filter(
        (s) => s.teacherId === tgtSlot.teacherId && !s.isFlagSalute && s.day === source.day
      ).length;
      if (tSourceCount + 1 > maxPeriodsPerDay) {
        reasons.push(
          `GV ${teacher?.shortName ?? tgtSlot.teacherId} sẽ dạy ${tSourceCount + 1} tiết vào ${DAY_LABELS[source.day]} (vượt quá ${maxPeriodsPerDay} tiết/ngày).`
        );
      }
    }
  }

  // Check minimum periods per active session for affected teachers when moving across sessions
  const srcSess = source.period < morningPeriods ? 'morning' : 'afternoon';
  const tgtSess = target.period < morningPeriods ? 'morning' : 'afternoon';
  if (
    minTeacherPeriodsPerSession > 1 &&
    (source.day !== target.day || srcSess !== tgtSess)
  ) {
    const checkTeacherSessionImpact = (teacherId: string, leavingDay: number, leavingSess: 'morning' | 'afternoon', enteringDay: number, enteringSess: 'morning' | 'afternoon') => {
      const teacher = teacherMap.get(teacherId);
      const tSlots = slots.filter((s) => s.teacherId === teacherId && !s.isFlagSalute);
      if (tSlots.length < minTeacherPeriodsPerSession) return;
      if (hdtnMaxOnePerDay) {
        const nonHdtn = tSlots.filter((s) => s.subject !== 'HĐTN').length;
        const hdtnClasses = new Set(tSlots.filter((s) => s.subject === 'HĐTN').map((s) => s.classId));
        if (nonHdtn + hdtnClasses.size < minTeacherPeriodsPerSession) return;
      }

      const leaveCount =
        tSlots.filter(
          (s) =>
            s.day === leavingDay &&
            (leavingSess === 'morning' ? s.period < morningPeriods : s.period >= morningPeriods)
        ).length - 1;
      const enterCount =
        tSlots.filter(
          (s) =>
            s.day === enteringDay &&
            (enteringSess === 'morning' ? s.period < morningPeriods : s.period >= morningPeriods)
        ).length + 1;

      const isHomeroomWithMon2Allowance =
        homeroomTeachMondayMorning &&
        Boolean(teacher && (teacher.roles.includes('homeroom') || Boolean(teacher.homeroomClassId))) &&
        (() => {
          const remAfterMin = tSlots.length - minTeacherPeriodsPerSession;
          return (
            remAfterMin > 0 &&
            (remAfterMin < minTeacherPeriodsPerSession ||
              (remAfterMin % minTeacherPeriodsPerSession) * (minTeacherPeriodsPerSession + 1) > remAfterMin)
          );
        })();

      const leaveMin =
        isHomeroomWithMon2Allowance && leavingDay === 0 && leavingSess === 'morning'
          ? minTeacherPeriodsPerSession - 1
          : minTeacherPeriodsPerSession;
      const enterMin =
        isHomeroomWithMon2Allowance && enteringDay === 0 && enteringSess === 'morning'
          ? minTeacherPeriodsPerSession - 1
          : minTeacherPeriodsPerSession;

      if (leaveCount > 0 && leaveCount < leaveMin) {
        reasons.push(
          `GV ${teacher?.shortName ?? teacherId} sẽ chỉ còn ${leaveCount} tiết vào ${leavingSess === 'morning' ? 'Buổi Sáng' : 'Buổi Chiều'} ${DAY_LABELS[leavingDay]} (dưới mức tối thiểu ${minTeacherPeriodsPerSession} tiết/buổi).`
        );
      }
      if (enterCount > 0 && enterCount < enterMin) {
        reasons.push(
          `GV ${teacher?.shortName ?? teacherId} sẽ chỉ có ${enterCount} tiết vào ${enteringSess === 'morning' ? 'Buổi Sáng' : 'Buổi Chiều'} ${DAY_LABELS[enteringDay]} (dưới mức tối thiểu ${minTeacherPeriodsPerSession} tiết/buổi).`
        );
      }
    };

    if (srcSlot.teacherId && srcSlot.teacherId !== tgtSlot?.teacherId) {
      checkTeacherSessionImpact(srcSlot.teacherId, source.day, srcSess, target.day, tgtSess);
    }
    if (tgtSlot?.teacherId && tgtSlot.teacherId !== srcSlot.teacherId) {
      checkTeacherSessionImpact(tgtSlot.teacherId, target.day, tgtSess, source.day, srcSess);
    }
  }

  // Check maximum active sessions per week per teacher when moving across sessions
  if (source.day !== target.day || srcSess !== tgtSess) {
    const checkTeacherMaxSessions = (
      teacherId: string,
      leavingDay: number,
      leavingSess: 'morning' | 'afternoon',
      enteringDay: number,
      enteringSess: 'morning' | 'afternoon'
    ) => {
      const teacher = teacherMap.get(teacherId);
      const effectiveMaxSess = getEffectiveTeacherMaxSessions(teacher, maxTeacherSessionsPerWeek);
      if (effectiveMaxSess <= 0) return;
      const tSlots = slots.filter((s) => s.teacherId === teacherId && !s.isFlagSalute);
      const sessCounts = new Map<string, number>();
      for (const s of tSlots) {
        const k = `${s.day}|${s.period < morningPeriods ? 'morning' : 'afternoon'}`;
        sessCounts.set(k, (sessCounts.get(k) ?? 0) + 1);
      }
      const leaveK = `${leavingDay}|${leavingSess}`;
      const enterK = `${enteringDay}|${enteringSess}`;
      const nextLeave = (sessCounts.get(leaveK) ?? 0) - 1;
      if (nextLeave <= 0) sessCounts.delete(leaveK);
      else sessCounts.set(leaveK, nextLeave);
      sessCounts.set(enterK, (sessCounts.get(enterK) ?? 0) + 1);

      if (sessCounts.size > effectiveMaxSess) {
        reasons.push(
          `GV ${teacher?.shortName ?? teacherId} sẽ dạy ${sessCounts.size} buổi/tuần (vượt giới hạn tối đa ${effectiveMaxSess} buổi/tuần).`
        );
      }
    };

    if (srcSlot.teacherId && srcSlot.teacherId !== tgtSlot?.teacherId) {
      checkTeacherMaxSessions(srcSlot.teacherId, source.day, srcSess, target.day, tgtSess);
    }
    if (tgtSlot?.teacherId && tgtSlot.teacherId !== srcSlot.teacherId) {
      checkTeacherMaxSessions(tgtSlot.teacherId, target.day, tgtSess, source.day, srcSess);
    }
  }

  // Check HĐTN max 1 period/class/day when moving/swapping across days
  if (hdtnMaxOnePerDay && source.day !== target.day) {
    if (srcSlot.subject === 'HĐTN' && tgtSlot?.subject !== 'HĐTN') {
      const existingTargetHdtn = slots.filter(
        (s) =>
          s.id !== srcSlot.id &&
          s.id !== tgtSlot?.id &&
          s.classId === target.classId &&
          s.day === target.day &&
          s.subject === 'HĐTN'
      ).length;
      if (existingTargetHdtn >= 1) {
        reasons.push(
          `Lớp ${target.classId} đã có tiết HĐTN vào ${DAY_LABELS[target.day]} (riêng môn HĐTN không dạy quá 1 tiết/lớp/ngày).`
        );
      }
    }
    if (tgtSlot?.subject === 'HĐTN' && srcSlot.subject !== 'HĐTN') {
      const existingSourceHdtn = slots.filter(
        (s) =>
          s.id !== srcSlot.id &&
          s.id !== tgtSlot.id &&
          s.classId === source.classId &&
          s.day === source.day &&
          s.subject === 'HĐTN'
      ).length;
      if (existingSourceHdtn >= 1) {
        reasons.push(
          `Lớp ${source.classId} đã có tiết HĐTN vào ${DAY_LABELS[source.day]} (riêng môn HĐTN không dạy quá 1 tiết/lớp/ngày).`
        );
      }
    }
  }

  // Check Homeroom teacher leaving Monday Morning with 0 remaining teaching periods
  if (homeroomTeachMondayMorning) {
    const srcIsMonAm = source.day === 0 && source.period > 0 && source.period < morningPeriods;
    const tgtIsMonAm = target.day === 0 && target.period > 0 && target.period < morningPeriods;
    if (srcIsMonAm && !tgtIsMonAm && srcSlot.teacherId && srcSlot.teacherId !== tgtSlot?.teacherId) {
      const teacher = teacherMap.get(srcSlot.teacherId);
      if (teacher && (teacher.roles.includes('homeroom') || Boolean(teacher.homeroomClassId))) {
        const remMonAm = slots.filter(
          (s) =>
            s.id !== srcSlot.id &&
            s.teacherId === srcSlot.teacherId &&
            !s.isFlagSalute &&
            s.day === 0 &&
            s.period > 0 &&
            s.period < morningPeriods
        ).length;
        if (remMonAm === 0) {
          reasons.push(
            `GVCN ${teacher.shortName} sẽ không còn tiết dạy nào vào Sáng Thứ 2.`
          );
        }
      }
    }
    if (tgtIsMonAm && !srcIsMonAm && tgtSlot?.teacherId && tgtSlot.teacherId !== srcSlot.teacherId) {
      const teacher = teacherMap.get(tgtSlot.teacherId);
      if (teacher && (teacher.roles.includes('homeroom') || Boolean(teacher.homeroomClassId))) {
        const remMonAm = slots.filter(
          (s) =>
            s.id !== tgtSlot.id &&
            s.teacherId === tgtSlot.teacherId &&
            !s.isFlagSalute &&
            s.day === 0 &&
            s.period > 0 &&
            s.period < morningPeriods
        ).length;
        if (remMonAm === 0) {
          reasons.push(
            `GVCN ${teacher.shortName} sẽ không còn tiết dạy nào vào Sáng Thứ 2.`
          );
        }
      }
    }
  }

  // Check IT (Tin học) immediately after PE (GDTC) in the same session after swap
  if (noItAfterPe) {
    const affectedDays = source.day === target.day ? [target.day] : [source.day, target.day];
    for (const d of affectedDays) {
      const subjByPeriod = new Map<number, string>();
      for (const s of slots) {
        if (s.classId !== source.classId || s.day !== d || s.isFlagSalute) continue;
        if (s.id === srcSlot.id || s.id === tgtSlot?.id) continue;
        subjByPeriod.set(s.period, s.subject);
      }
      if (d === target.day) {
        subjByPeriod.set(target.period, srcSlot.subject);
      }
      if (d === source.day && tgtSlot) {
        subjByPeriod.set(source.period, tgtSlot.subject);
      }

      for (const [p, subj] of subjByPeriod.entries()) {
        if (subj !== 'Tin học') continue;
        const prevSubj = subjByPeriod.get(p - 1);
        if (isItAfterPePair(prevSubj, subj, p - 1, p, morningPeriods)) {
          reasons.push(
            `Lớp ${source.classId}: môn Tin học (${PERIOD_LABELS[p]}) không được bố trí ngay sau tiết GDTC (${PERIOD_LABELS[p - 1]}) vào ${DAY_LABELS[d]}.`
          );
        }
      }
    }
  }

  // Check English (Tiếng Anh) max 1 period/class/session after swap
  if (englishMaxOnePerSession && (source.day !== target.day || srcSess !== tgtSess)) {
    const checkSessionEnglish = (d: number, sess: 'morning' | 'afternoon', incomingSubj?: string) => {
      if (incomingSubj !== 'Tiếng Anh') return;
      const existing = slots.filter(
        (s) =>
          s.id !== srcSlot.id &&
          s.id !== tgtSlot?.id &&
          s.classId === source.classId &&
          s.day === d &&
          !s.isFlagSalute &&
          s.subject === 'Tiếng Anh' &&
          (sess === 'morning' ? s.period < morningPeriods : s.period >= morningPeriods)
      ).length;
      if (existing >= 1) {
        const sessLabel = sess === 'morning' ? 'Buổi Sáng' : 'Buổi Chiều';
        reasons.push(
          `Lớp ${source.classId} đã có tiết Tiếng Anh vào ${sessLabel} ${DAY_LABELS[d]} (môn Tiếng Anh mỗi lớp chỉ học 1 tiết/buổi).`
        );
      }
    };
    checkSessionEnglish(target.day, tgtSess, srcSlot.subject);
    checkSessionEnglish(source.day, srcSess, tgtSlot?.subject);
  }

  // Check GDTC max 1 period/class/day after swap
  if (
    effectiveGdtcSpaced &&
    source.day !== target.day &&
    (isPeSubject(srcSlot.subject) || isPeSubject(tgtSlot?.subject))
  ) {
    const dayCounts = new Map<number, number>();
    for (const s of slots) {
      if (s.classId !== source.classId || s.isFlagSalute || !isPeSubject(s.subject)) continue;
      if (s.id === srcSlot.id || s.id === tgtSlot?.id) continue;
      dayCounts.set(s.day, (dayCounts.get(s.day) ?? 0) + 1);
    }
    if (isPeSubject(srcSlot.subject)) {
      dayCounts.set(target.day, (dayCounts.get(target.day) ?? 0) + 1);
    }
    if (tgtSlot && isPeSubject(tgtSlot.subject)) {
      dayCounts.set(source.day, (dayCounts.get(source.day) ?? 0) + 1);
    }
    for (const [d, cnt] of dayCounts.entries()) {
      if (cnt > 1) {
        reasons.push(
          `Lớp ${source.classId} sẽ có ${cnt} tiết GDTC vào ${DAY_LABELS[d]} (mỗi ngày mỗi lớp chỉ học 1 tiết GDTC).`
        );
      }
    }
  }

  // Check GDTC mandatory double period (2 consecutive periods in the same session) after swap
  if (
    effectiveGdtcDouble &&
    (isPeSubject(srcSlot.subject) || isPeSubject(tgtSlot?.subject))
  ) {
    const simulatedPeSlots: GdtcSlotLike[] = [];
    for (const s of slots) {
      if (s.classId !== source.classId || s.isFlagSalute || !isPeSubject(s.subject)) continue;
      if (s.id === srcSlot.id || s.id === tgtSlot?.id) continue;
      simulatedPeSlots.push({ day: s.day, period: s.period });
    }
    if (isPeSubject(srcSlot.subject)) {
      simulatedPeSlots.push({ day: target.day, period: target.period });
    }
    if (tgtSlot && isPeSubject(tgtSlot.subject)) {
      simulatedPeSlots.push({ day: source.day, period: source.period });
    }
    const evalRes = evaluateClassGdtcDoublePeriod(
      source.classId,
      simulatedPeSlots,
      morningPeriods
    );
    if (!evalRes.valid) {
      reasons.push(evalRes.reason);
    }
  }

  // Check Math (Toán) & Literature (Ngữ văn):
  // max 2 periods/class/session (adjacent when 2), max 2 periods/day, and 2..4 sessions (1..2 days) spacing
  if (
    mathLitMaxTwoAdjacentPerSession &&
    (getMathOrLitSubjectKey(srcSlot.subject) !== null ||
      getMathOrLitSubjectKey(tgtSlot?.subject) !== null)
  ) {
    const subjectsToCheck = new Set<'Toán' | 'Ngữ văn'>();
    const srcMl = getMathOrLitSubjectKey(srcSlot.subject);
    const tgtMl = getMathOrLitSubjectKey(tgtSlot?.subject);
    if (srcMl) subjectsToCheck.add(srcMl);
    if (tgtMl) subjectsToCheck.add(tgtMl);

    const formatHalfLabel = (h: number) =>
      `${h % 2 === 0 ? 'Sáng' : 'Chiều'} ${DAY_LABELS[Math.floor(h / 2)]}`;

    for (const subjKey of subjectsToCheck) {
      const dayPeriodsMap = new Map<number, number[]>();
      const halfPeriodsMap = new Map<number, number[]>();

      const addEntry = (d: number, p: number) => {
        const dp = dayPeriodsMap.get(d) ?? [];
        dp.push(p);
        dayPeriodsMap.set(d, dp);
        const h = d * 2 + (p >= morningPeriods ? 1 : 0);
        const hp = halfPeriodsMap.get(h) ?? [];
        hp.push(p);
        halfPeriodsMap.set(h, hp);
      };

      for (const s of slots) {
        if (
          s.id === srcSlot.id ||
          s.id === tgtSlot?.id ||
          s.isFlagSalute ||
          s.classId !== source.classId
        ) {
          continue;
        }
        if (getMathOrLitSubjectKey(s.subject) === subjKey) {
          addEntry(s.day, s.period);
        }
      }
      if (srcMl === subjKey) addEntry(target.day, target.period);
      if (tgtMl === subjKey) addEntry(source.day, source.period);

      const flaggedDays = new Set<number>();
      for (const [h, periods] of halfPeriodsMap.entries()) {
        periods.sort((a, b) => a - b);
        const d = Math.floor(h / 2);
        const sessLabel = h % 2 === 0 ? 'Buổi Sáng' : 'Buổi Chiều';
        if (periods.length > 2) {
          flaggedDays.add(d);
          reasons.push(
            `Lớp ${source.classId} sẽ có ${periods.length} tiết ${subjKey} trong ${sessLabel} ${DAY_LABELS[d]} (môn Toán, Ngữ văn chỉ dạy tối đa 2 tiết/lớp/buổi).`
          );
        } else if (periods.length === 2 && periods[1] - periods[0] !== 1) {
          reasons.push(
            `Lớp ${source.classId} có 2 tiết ${subjKey} (${PERIOD_LABELS[periods[0]]}, ${PERIOD_LABELS[periods[1]]}) trong ${sessLabel} ${DAY_LABELS[d]} không xếp gần nhau (nếu học 2 tiết/buổi phải xếp liền nhau).`
          );
        }
      }

      for (const [d, periods] of dayPeriodsMap.entries()) {
        if (periods.length > 2 && !flaggedDays.has(d)) {
          reasons.push(
            `Lớp ${source.classId} sẽ có ${periods.length} tiết ${subjKey} trong ngày ${DAY_LABELS[d]} (môn Toán, Ngữ văn mỗi ngày dạy tối đa 2 tiết).`
          );
        }
      }

      const sortedHalves = Array.from(halfPeriodsMap.keys()).sort((a, b) => a - b);
      for (let i = 0; i + 1 < sortedHalves.length; i++) {
        const h1 = sortedHalves[i];
        const h2 = sortedHalves[i + 1];
        const diff = h2 - h1;
        if (diff < 2 || diff > 4) {
          reasons.push(
            `Lớp ${source.classId} xếp môn ${subjKey} vào ${formatHalfLabel(h1)} và ${formatHalfLabel(h2)} cách nhau ${diff} buổi (yêu cầu cách nhau từ 2 đến 4 buổi / 1 đến 2 ngày).`
          );
        }
      }
    }
  }

  // Check maximum weekly gaps per teacher (<= maxTeacherGapsPerWeek) after swap
  if (maxTeacherGapsPerWeek > 0) {
    const affectedTeacherIds = new Set<string>();
    if (srcSlot.teacherId) affectedTeacherIds.add(srcSlot.teacherId);
    if (tgtSlot?.teacherId) affectedTeacherIds.add(tgtSlot.teacherId);

    if (affectedTeacherIds.size > 0) {
      const simulatedSlots: TimetableSlot[] = slots.map((s) => {
        if (s.id === srcSlot.id) {
          return { ...s, day: target.day, period: target.period };
        }
        if (tgtSlot && s.id === tgtSlot.id) {
          return { ...s, day: source.day, period: source.period };
        }
        return s;
      });
      const maxDayInSlots = Math.max(
        5,
        source.day + 1,
        target.day + 1,
        ...slots.map((s) => s.day + 1)
      );
      for (const tid of affectedTeacherIds) {
        const nextGapInfo = analyzeTeacherGaps(tid, simulatedSlots, maxDayInSlots, morningPeriods);
        if (nextGapInfo.totalGaps > maxTeacherGapsPerWeek) {
          const teacher = teacherMap.get(tid);
          reasons.push(
            `GV ${teacher?.shortName ?? tid} sẽ bị lủng ${nextGapInfo.totalGaps} tiết/tuần (vượt giới hạn tối đa ${maxTeacherGapsPerWeek} tiết lủng/tuần).`
          );
        }
      }
    }
  }

  // Check Music (Âm nhạc) and Art (Mĩ thuật) must not overlap at the same (day, period) across classes
  if (noMusicArtOverlap) {
    const checkMusicArtOverlapAt = (movingSlot: TimetableSlot, destDay: number, destPeriod: number) => {
      const movingMusic = isMusicSubject(movingSlot.subject);
      const movingArt = !movingMusic && isArtSubject(movingSlot.subject);
      if (!movingMusic && !movingArt) return;
      const clash = slots.find(
        (s) =>
          s.id !== srcSlot.id &&
          s.id !== tgtSlot?.id &&
          !s.isFlagSalute &&
          s.day === destDay &&
          s.period === destPeriod &&
          (movingMusic ? isArtSubject(s.subject) : isMusicSubject(s.subject))
      );
      if (clash) {
        reasons.push(
          `Môn ${movingSlot.subject} (lớp ${movingSlot.classId}) không được dạy cùng tiết với môn ${clash.subject} (lớp ${clash.classId}) vào ${DAY_LABELS[destDay]} ${PERIOD_LABELS[destPeriod]}.`
        );
      }
    };
    checkMusicArtOverlapAt(srcSlot, target.day, target.period);
    if (tgtSlot) {
      checkMusicArtOverlapAt(tgtSlot, source.day, source.period);
    }
  }

  // Teacher Morning + Afternoon is a soft ("Nếu được") priority; do not block manual swaps.
  void teacherBothMorningAndAfternoon;

  return {
    hasConflict: reasons.length > 0,
    blocked: false,
    reasons,
  };
}

export interface TeacherGapInfo {
  teacherId: string;
  totalPeriods: number;
  teachingDays: number;
  teachingSessions: number;
  totalGaps: number;
  gapKeys: Set<string>; // "day-period" keys that are internal session gaps
  gapsByDay: number[];
}

export function analyzeTeacherGaps(
  teacherId: string,
  slots: TimetableSlot[],
  numDays: number,
  morningPeriods = 4
): TeacherGapInfo {
  const teacherSlots = slots.filter(
    (s) => s.teacherId === teacherId && !s.isFlagSalute && s.day < numDays
  );

  const gapKeys = new Set<string>();
  const gapsByDay: number[] = Array(numDays).fill(0);
  let totalGaps = 0;
  let teachingDays = 0;
  let teachingSessions = 0;

  for (let d = 0; d < numDays; d++) {
    const dayPeriods = teacherSlots
      .filter((s) => s.day === d)
      .map((s) => s.period)
      .sort((a, b) => a - b);

    if (dayPeriods.length === 0) continue;
    teachingDays++;

    // Evaluate gaps separately inside Morning session (0..morningPeriods-1)
    // and Afternoon session (morningPeriods..7) so lunch break is never counted as a gap.
    const sessions = [
      dayPeriods.filter((p) => p < morningPeriods),
      dayPeriods.filter((p) => p >= morningPeriods),
    ];

    for (const sessionPeriods of sessions) {
      if (sessionPeriods.length === 0) continue;
      teachingSessions++;
      if (sessionPeriods.length < 2) continue;
      const occupied = new Set(sessionPeriods);
      const first = sessionPeriods[0];
      const last = sessionPeriods[sessionPeriods.length - 1];
      for (let p = first + 1; p < last; p++) {
        if (!occupied.has(p)) {
          gapKeys.add(slotKey(d, p));
          gapsByDay[d]++;
          totalGaps++;
        }
      }
    }
  }

  return {
    teacherId,
    totalPeriods: teacherSlots.length,
    teachingDays,
    teachingSessions,
    totalGaps,
    gapKeys,
    gapsByDay,
  };
}

/**
 * Single-pass O(S) teacher gap analysis for all teachers (avoids O(T * S) repeated scans).
 */
export function analyzeAllTeacherGaps(
  teachers: Teacher[],
  slots: TimetableSlot[],
  numDays: number,
  morningPeriods = 4
): Map<string, TeacherGapInfo> {
  const byTeacher = new Map<string, TimetableSlot[]>();
  for (const t of teachers) {
    byTeacher.set(t.id, []);
  }
  for (const s of slots) {
    if (!s.teacherId || s.isFlagSalute || s.day >= numDays) continue;
    const arr = byTeacher.get(s.teacherId);
    if (arr) arr.push(s);
  }

  const result = new Map<string, TeacherGapInfo>();
  for (const t of teachers) {
    const teacherSlots = byTeacher.get(t.id) ?? [];
    const gapKeys = new Set<string>();
    const gapsByDay: number[] = Array(numDays).fill(0);
    const dayBuckets: number[][] = Array.from({ length: numDays }, () => []);
    for (const s of teacherSlots) {
      dayBuckets[s.day].push(s.period);
    }

    let totalGaps = 0;
    let teachingDays = 0;
    let teachingSessions = 0;

    for (let d = 0; d < numDays; d++) {
      const dayPeriods = dayBuckets[d];
      if (dayPeriods.length === 0) continue;
      dayPeriods.sort((a, b) => a - b);
      teachingDays++;

      let mCount = 0;
      let mMin = 99;
      let mMax = -1;
      let aCount = 0;
      let aMin = 99;
      let aMax = -1;
      const mSet = new Set<number>();
      const aSet = new Set<number>();

      for (const p of dayPeriods) {
        if (p < morningPeriods) {
          mCount++;
          if (p < mMin) mMin = p;
          if (p > mMax) mMax = p;
          mSet.add(p);
        } else {
          aCount++;
          if (p < aMin) aMin = p;
          if (p > aMax) aMax = p;
          aSet.add(p);
        }
      }

      if (mCount > 0) {
        teachingSessions++;
        if (mCount >= 2 && mMax - mMin + 1 > mCount) {
          for (let p = mMin + 1; p < mMax; p++) {
            if (!mSet.has(p)) {
              gapKeys.add(slotKey(d, p));
              gapsByDay[d]++;
              totalGaps++;
            }
          }
        }
      }
      if (aCount > 0) {
        teachingSessions++;
        if (aCount >= 2 && aMax - aMin + 1 > aCount) {
          for (let p = aMin + 1; p < aMax; p++) {
            if (!aSet.has(p)) {
              gapKeys.add(slotKey(d, p));
              gapsByDay[d]++;
              totalGaps++;
            }
          }
        }
      }
    }

    result.set(t.id, {
      teacherId: t.id,
      totalPeriods: teacherSlots.length,
      teachingDays,
      teachingSessions,
      totalGaps,
      gapKeys,
      gapsByDay,
    });
  }

  return result;
}

export interface ConflictRepairResult {
  slots: TimetableSlot[];
  initialConflictCount: number;
  remainingConflictCount: number;
  resolvedCount: number;
  swapsApplied: number;
}

/**
 * Surgical local-repair conflict resolver: tries minimal intra-class swaps on unlocked slots
 * belonging to conflicting classes/teachers so manual edits are preserved wherever possible.
 */
export function resolveTimetableConflicts(
  slots: TimetableSlot[],
  classes: ClassRoom[],
  teachers: Teacher[],
  assignments: TeachingAssignment[],
  config: ScheduleConfig
): ConflictRepairResult {
  const numDays = config.includeSaturday ? 6 : 5;
  const morningPeriods = config.morningPeriods || 4;
  const afternoonPeriods = config.afternoonPeriods || 4;
  const totalGridPeriods = morningPeriods + afternoonPeriods;
  const classGradeMap = new Map(classes.map((c) => [c.id, c.grade]));

  const evaluate = (candidate: TimetableSlot[]) =>
    detectConflicts(
      candidate,
      teachers,
      config.includeSaturday,
      config.maxPeriodsPerDay ?? 8,
      config.noWednesdayAfternoon ?? true,
      morningPeriods,
      config.minTeacherPeriodsPerSession ?? 2,
      config.maxTeacherSessionsPerWeek ?? 5,
      config.hdtnMaxOnePerDay ?? true,
      config.homeroomTeachMondayMorning ?? true,
      classes,
      config.noGrade9FridayAfternoon ?? true,
      config.noGrade8FridayMorning ?? true,
      config.noItAfterPe ?? true,
      config.englishMaxOnePerSession ?? true,
      config.mathLitMaxTwoAdjacentPerSession ?? true,
      config.maxTeacherGapsPerWeek ?? 2,
      assignments,
      config.teacherBothMorningAndAfternoon ?? true,
      config.gdtcMaxOnePerDaySpaced ?? true,
      config.noMusicArtOverlap ?? true,
      config.gdtcRequireDoublePeriod ?? false
    );

  let working = slots.map((s) => ({ ...s }));
  let report = evaluate(working);
  const initialConflictCount = report.conflicts.length;
  if (initialConflictCount === 0) {
    return {
      slots: working,
      initialConflictCount: 0,
      remainingConflictCount: 0,
      resolvedCount: 0,
      swapsApplied: 0,
    };
  }

  let swapsApplied = 0;
  const deadline = performance.now() + 900;

  for (let round = 0; round < 24 && report.conflicts.length > 0 && performance.now() < deadline; round++) {
    // Identify movable slots directly involved in current conflicts
    const conflictSlotIds = new Set<string>(report.bySlotId.keys());
    const candidateIndices: number[] = [];
    for (let i = 0; i < working.length; i++) {
      const s = working[i];
      if (s.locked || s.isFlagSalute || s.isFixed) continue;
      if (conflictSlotIds.has(s.id)) {
        candidateIndices.push(i);
      }
    }
    if (candidateIndices.length === 0) break;

    let bestMove: {
      srcIdx: number;
      tgtIdx: number;
      tgtDay: number;
      tgtPeriod: number;
      nextCount: number;
      nextReport: ConflictReport;
      nextSlots: TimetableSlot[];
    } | null = null;

    // Limit candidate exploration per round to keep repair instant (< 200ms)
    const maxSrcToTest = Math.min(candidateIndices.length, 14);
    for (let k = 0; k < maxSrcToTest && performance.now() < deadline; k++) {
      const srcIdx = candidateIndices[k];
      const src = working[srcIdx];
      const clsGrade = classGradeMap.get(src.classId);

      // Build map of occupied cells in src.classId
      const occupiedInClass = new Map<string, number>();
      for (let i = 0; i < working.length; i++) {
        if (working[i].classId === src.classId) {
          occupiedInClass.set(`${working[i].day}|${working[i].period}`, i);
        }
      }

      for (let d = 0; d < numDays; d++) {
        for (let p = 0; p < totalGridPeriods; p++) {
          if (d === src.day && p === src.period) continue;
          if (d === 0 && p === 0) continue;
          if (isBlockedClassSlot(d, p, clsGrade, config)) continue;

          const occIdx = occupiedInClass.get(`${d}|${p}`);
          if (occIdx !== undefined) {
            const tgt = working[occIdx];
            if (tgt.locked || tgt.isFlagSalute || tgt.isFixed) continue;
          }

          const trial = working.slice();
          if (occIdx !== undefined) {
            trial[srcIdx] = { ...src, day: d, period: p };
            trial[occIdx] = { ...working[occIdx], day: src.day, period: src.period };
          } else {
            trial[srcIdx] = { ...src, day: d, period: p };
          }

          const trialReport = evaluate(trial);
          const nextCount = trialReport.conflicts.length;
          if (
            nextCount < report.conflicts.length &&
            (!bestMove || nextCount < bestMove.nextCount)
          ) {
            bestMove = {
              srcIdx,
              tgtIdx: occIdx ?? -1,
              tgtDay: d,
              tgtPeriod: p,
              nextCount,
              nextReport: trialReport,
              nextSlots: trial,
            };
            if (nextCount === 0) break;
          }
        }
        if (bestMove?.nextCount === 0) break;
      }
      if (bestMove?.nextCount === 0) break;
    }

    if (!bestMove) break;
    working = bestMove.nextSlots;
    report = bestMove.nextReport;
    swapsApplied++;
  }

  return {
    slots: working,
    initialConflictCount,
    remainingConflictCount: report.conflicts.length,
    resolvedCount: Math.max(0, initialConflictCount - report.conflicts.length),
    swapsApplied,
  };
}

