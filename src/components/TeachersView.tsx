import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Ban,
  CalendarOff,
  Check,
  Edit3,
  Pin,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  UserCog,
  X,
} from 'lucide-react';
import {
  AFTERNOON_PERIOD_META,
  BASE_ROLE_META,
  BaseRole,
  ClassRoom,
  CONCURRENT_ROLE_META,
  ConcurrentRole,
  DAY_LABELS,
  EXTRA_DUTY_META,
  ExtraDuty,
  getBlockedClassSlotLabel,
  getMathOrLitSubjectKey,
  getSubjectColor,
  isArtSubject,
  isAssignmentActive,
  isBlockedClassSlot,
  isBlockedSchoolSlot,
  isItAfterPePair,
  isMusicSubject,
  isPeSubject,
  MORNING_PERIOD_META,
  PERIOD_LABELS,
  ScheduleConfig,
  slotKey,
  SUBJECT_LIST,
  Teacher,
  TEACHER_SESSION_OPTIONS,
  TeacherFixedSlot,
  TeachingAssignment,
} from '../types/schedule';
import {
  calculateTeacherQuota,
  formatExtraDutiesSummary,
  formatRoleSummary,
} from '../utils/quota';

type ModalTab = 'info' | 'busy' | 'fixed';

interface TeachersViewProps {
  teachers: Teacher[];
  classes: ClassRoom[];
  assignments: TeachingAssignment[];
  config: ScheduleConfig;
  initialEditTeacherId?: string | null;
  onClearInitialEdit?: () => void;
  onAddTeacher: (teacher: Teacher) => void;
  onUpdateTeacher: (teacher: Teacher) => void;
  onDeleteTeacher: (teacherId: string) => void;
}

function cloneTeacher(t: Teacher): Teacher {
  return {
    ...t,
    roles: [...t.roles],
    extraDuties: [...(t.extraDuties ?? [])],
    unavailableSlots: [...t.unavailableSlots],
    fixedSlots: (t.fixedSlots ?? []).map((fs) => ({ ...fs })),
  };
}

export const TeachersView: React.FC<TeachersViewProps> = ({
  teachers,
  classes,
  assignments,
  config,
  initialEditTeacherId,
  onClearInitialEdit,
  onAddTeacher,
  onUpdateTeacher,
  onDeleteTeacher,
}) => {
  const [search, setSearch] = useState('');
  const [deptFilter, setDeptFilter] = useState('all');
  const [editingTeacher, setEditingTeacher] = useState<Teacher | null>(() => {
    if (initialEditTeacherId) {
      const found = teachers.find((t) => t.id === initialEditTeacherId);
      return found ? cloneTeacher(found) : null;
    }
    return null;
  });
  const [modalTab, setModalTab] = useState<ModalTab>('info');
  const [isCreating, setIsCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fixedNotice, setFixedNotice] = useState<string | null>(null);
  const [selectedAssignmentId, setSelectedAssignmentId] = useState<string>('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const numDays = config.includeSaturday ? 6 : 5;

  useEffect(() => {
    if (!initialEditTeacherId) return;
    const found = teachers.find((t) => t.id === initialEditTeacherId);
    if (found) {
      setIsCreating(false);
      setFormError(null);
      setFixedNotice(null);
      setModalTab('info');
      setEditingTeacher(cloneTeacher(found));
    }
  }, [initialEditTeacherId, teachers]);

  const departments = useMemo(() => {
    const set = new Set(teachers.map((t) => t.department));
    return Array.from(set).sort();
  }, [teachers]);

  const departmentOptions = useMemo(() => {
    const set = new Set<string>(SUBJECT_LIST);
    for (const t of teachers) {
      if (t.department) set.add(t.department);
    }
    if (editingTeacher?.department) set.add(editingTeacher.department);
    return Array.from(set);
  }, [teachers, editingTeacher?.department]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return teachers.filter((t) => {
      if (deptFilter !== 'all' && t.department !== deptFilter) return false;
      if (!q) return true;
      return (
        t.id.toLowerCase().includes(q) ||
        t.fullName.toLowerCase().includes(q) ||
        t.shortName.toLowerCase().includes(q) ||
        t.department.toLowerCase().includes(q)
      );
    });
  }, [teachers, search, deptFilter]);

  const totalBusyTeachers = useMemo(
    () => teachers.filter((t) => t.unavailableSlots.length > 0).length,
    [teachers]
  );

  const fixedStats = useMemo(() => {
    let teacherCount = 0;
    let slotCount = 0;
    for (const t of teachers) {
      const len = t.fixedSlots?.length ?? 0;
      if (len > 0) {
        teacherCount++;
        slotCount += len;
      }
    }
    return { teacherCount, slotCount };
  }, [teachers]);

  const customSessionsCount = useMemo(
    () => teachers.filter((t) => typeof t.maxSessionsPerWeek === 'number' && t.maxSessionsPerWeek > 0).length,
    [teachers]
  );

  const nursingInfantCount = useMemo(
    () => teachers.filter((t) => t.roles.includes('nursing_infant')).length,
    [teachers]
  );

  const globalMaxSessionsLabel = useMemo(() => {
    const cap = config.maxTeacherSessionsPerWeek ?? 5;
    if (cap <= 0) return 'Không giới hạn';
    if (cap >= 6 && (config.preferTeacherUnderSixSessionsPerWeek ?? true)) {
      return `≤ ${cap} buổi (ưu tiên < 6)`;
    }
    if (cap === 7 && (config.preferTeacherSixSessionsPerWeek ?? true)) {
      return '6–7 buổi (ưu tiên ≤ 6)';
    }
    return `≤ ${cap} buổi`;
  }, [
    config.maxTeacherSessionsPerWeek,
    config.preferTeacherSixSessionsPerWeek,
    config.preferTeacherUnderSixSessionsPerWeek,
  ]);

  const activeAssignmentIds = useMemo(
    () => new Set(assignments.filter(isAssignmentActive).map((a) => a.id)),
    [assignments]
  );

  // Assignments belonging to the teacher currently being edited (active only)
  const editingTeacherAssignments = useMemo(() => {
    if (!editingTeacher || isCreating) return [];
    return assignments
      .filter((a) => a.teacherId === editingTeacher.id && isAssignmentActive(a))
      .sort((a, b) => a.classId.localeCompare(b.classId) || a.subject.localeCompare(b.subject));
  }, [assignments, editingTeacher?.id, isCreating]);

  useEffect(() => {
    if (editingTeacherAssignments.length === 0) {
      setSelectedAssignmentId('');
    } else if (!editingTeacherAssignments.some((a) => a.id === selectedAssignmentId)) {
      setSelectedAssignmentId(editingTeacherAssignments[0].id);
    }
  }, [editingTeacherAssignments, selectedAssignmentId]);

  const activeAssignment = useMemo(
    () => editingTeacherAssignments.find((a) => a.id === selectedAssignmentId) ?? null,
    [editingTeacherAssignments, selectedAssignmentId]
  );

  const classGradeMap = useMemo(
    () => new Map(classes.map((c) => [c.id, c.grade])),
    [classes]
  );

  // Map other teachers' fixed slots by `${classId}|${day}|${period}` to warn against class collisions
  const otherTeachersFixedMap = useMemo(() => {
    const map = new Map<string, { teacherId: string; shortName: string; subject: string }>();
    if (!editingTeacher) return map;
    for (const t of teachers) {
      if (t.id === editingTeacher.id) continue;
      for (const fs of t.fixedSlots ?? []) {
        if (!activeAssignmentIds.has(fs.assignmentId)) continue;
        map.set(`${fs.classId}|${fs.day}|${fs.period}`, {
          teacherId: t.id,
          shortName: t.shortName,
          subject: fs.subject,
        });
      }
    }
    return map;
  }, [teachers, editingTeacher?.id, activeAssignmentIds]);

  const editingFixedBySlotKey = useMemo(() => {
    const map = new Map<string, TeacherFixedSlot>();
    for (const fs of editingTeacher?.fixedSlots ?? []) {
      if (!activeAssignmentIds.has(fs.assignmentId)) continue;
      map.set(slotKey(fs.day, fs.period), fs);
    }
    return map;
  }, [editingTeacher?.fixedSlots, activeAssignmentIds]);

  const pinnedCountByAssignment = useMemo(() => {
    const map = new Map<string, number>();
    for (const fs of editingTeacher?.fixedSlots ?? []) {
      if (!activeAssignmentIds.has(fs.assignmentId)) continue;
      map.set(fs.assignmentId, (map.get(fs.assignmentId) ?? 0) + 1);
    }
    return map;
  }, [editingTeacher?.fixedSlots, activeAssignmentIds]);

  const openCreateModal = () => {
    const nextNum = teachers.length + 1;
    let candidateId = `GV${String(nextNum).padStart(2, '0')}`;
    const existingIds = new Set(teachers.map((t) => t.id));
    let n = nextNum;
    while (existingIds.has(candidateId)) {
      n++;
      candidateId = `GV${String(n).padStart(2, '0')}`;
    }
    setIsCreating(true);
    setModalTab('info');
    setFormError(null);
    setFixedNotice(null);
    setEditingTeacher({
      id: candidateId,
      fullName: '',
      shortName: '',
      qualification: '',
      department: 'Toán',
      baseRole: 'teacher',
      roles: [],
      extraDuties: [],
      homeroomClassId: undefined,
      note: '',
      unavailableSlots: [],
      fixedSlots: [],
    });
  };

  const openEditModal = (t: Teacher, initialTab: ModalTab = 'info') => {
    setIsCreating(false);
    setModalTab(initialTab);
    setFormError(null);
    setFixedNotice(null);
    setEditingTeacher(cloneTeacher(t));
  };

  const closeModal = () => {
    setEditingTeacher(null);
    setIsCreating(false);
    setFormError(null);
    setFixedNotice(null);
    onClearInitialEdit?.();
  };

  const toggleRole = (role: ConcurrentRole) => {
    if (!editingTeacher) return;
    const has = editingTeacher.roles.includes(role);
    const nextRoles = has
      ? editingTeacher.roles.filter((r) => r !== role)
      : [...editingTeacher.roles, role];
    setEditingTeacher({
      ...editingTeacher,
      roles: nextRoles,
      homeroomClassId:
        role === 'homeroom' && has
          ? undefined
          : role === 'homeroom' && !has
            ? editingTeacher.homeroomClassId ?? classes[0]?.id
            : editingTeacher.homeroomClassId,
    });
  };

  const toggleExtraDuty = (duty: ExtraDuty) => {
    if (!editingTeacher) return;
    const current = editingTeacher.extraDuties ?? [];
    const has = current.includes(duty);
    setEditingTeacher({
      ...editingTeacher,
      extraDuties: has ? current.filter((d) => d !== duty) : [...current, duty],
    });
  };

  const toggleUnavailable = (day: number, period: number) => {
    if (!editingTeacher) return;
    if (day === 0 && period === 0) return;
    if (isBlockedSchoolSlot(day, period, config)) return;
    const key = slotKey(day, period);
    const exists = editingTeacher.unavailableSlots.includes(key);
    const nextUnavailable = exists
      ? editingTeacher.unavailableSlots.filter((k) => k !== key)
      : [...editingTeacher.unavailableSlots, key];
    // Marking a slot as busy automatically clears any fixed slot at the same cell
    const nextFixed = exists
      ? editingTeacher.fixedSlots ?? []
      : (editingTeacher.fixedSlots ?? []).filter((fs) => !(fs.day === day && fs.period === period));
    setEditingTeacher({
      ...editingTeacher,
      unavailableSlots: nextUnavailable,
      fixedSlots: nextFixed,
    });
  };

  const toggleWholeSessionBusy = (day: number, session: 'morning' | 'afternoon') => {
    if (!editingTeacher) return;
    const metaList = session === 'morning' ? MORNING_PERIOD_META : AFTERNOON_PERIOD_META;
    const eligibleKeys = metaList
      .filter((m) => !(day === 0 && m.index === 0) && !isBlockedSchoolSlot(day, m.index, config))
      .map((m) => slotKey(day, m.index));
    if (eligibleKeys.length === 0) return;

    const currentSet = new Set(editingTeacher.unavailableSlots);
    const allMarked = eligibleKeys.every((k) => currentSet.has(k));

    if (allMarked) {
      for (const k of eligibleKeys) currentSet.delete(k);
    } else {
      for (const k of eligibleKeys) currentSet.add(k);
    }
    const nextFixed = allMarked
      ? editingTeacher.fixedSlots ?? []
      : (editingTeacher.fixedSlots ?? []).filter((fs) => !currentSet.has(slotKey(fs.day, fs.period)));

    setEditingTeacher({
      ...editingTeacher,
      unavailableSlots: Array.from(currentSet),
      fixedSlots: nextFixed,
    });
  };

  const clearAllUnavailable = () => {
    if (!editingTeacher) return;
    setEditingTeacher({
      ...editingTeacher,
      unavailableSlots: [],
    });
  };

  const removeFixedSlot = (day: number, period: number) => {
    if (!editingTeacher) return;
    setFixedNotice(null);
    setEditingTeacher({
      ...editingTeacher,
      fixedSlots: (editingTeacher.fixedSlots ?? []).filter(
        (fs) => !(fs.day === day && fs.period === period)
      ),
    });
  };

  const handleToggleFixedSlot = (day: number, period: number) => {
    if (!editingTeacher) return;
    if (day === 0 && period === 0) return;
    if (isBlockedSchoolSlot(day, period, config)) return;

    const currentFixed = editingTeacher.fixedSlots ?? [];
    const existing = currentFixed.find((fs) => fs.day === day && fs.period === period);

    // Clicking an already-pinned slot with the same active assignment (or with no active assignment) unpins it
    if (existing && (!activeAssignment || existing.assignmentId === activeAssignment.id)) {
      removeFixedSlot(day, period);
      return;
    }

    if (!activeAssignment) {
      setFixedNotice('Giáo viên này chưa có lớp phân công giảng dạy để chọn tiết cố định.');
      return;
    }

    const activeGrade = classGradeMap.get(activeAssignment.classId);
    if (isBlockedClassSlot(day, period, activeGrade, config)) {
      const lbl = getBlockedClassSlotLabel(day, period, activeGrade, config);
      setFixedNotice(
        `Lớp ${activeAssignment.classId} (Khối ${activeGrade}) không dạy ${
          period < (config.morningPeriods || 4) ? 'Sáng Thứ 6' : 'Chiều Thứ 6'
        } (${lbl ?? 'phụ đạo & bồi dưỡng HSG'}).`
      );
      return;
    }

    // Check class collision with another teacher's fixed slot
    const collision = otherTeachersFixedMap.get(`${activeAssignment.classId}|${day}|${period}`);
    if (collision) {
      setFixedNotice(
        `Lớp ${activeAssignment.classId} đã được GV ${collision.shortName} (${collision.teacherId}) cố định môn ${collision.subject} vào ${DAY_LABELS[day]} ${PERIOD_LABELS[period]}.`
      );
      return;
    }

    // Check assignment weekly period limit (exclude the slot being replaced if same assignment)
    const usedForAsgn = currentFixed.filter(
      (fs) =>
        fs.assignmentId === activeAssignment.id && !(fs.day === day && fs.period === period)
    ).length;
    if (usedForAsgn >= activeAssignment.periodsPerWeek) {
      setFixedNotice(
        `Lớp ${activeAssignment.classId} (${activeAssignment.subject}) đã cố định đủ ${activeAssignment.periodsPerWeek}/${activeAssignment.periodsPerWeek} tiết/tuần. Bấm vào ô đã cố định để gỡ bớt trước.`
      );
      return;
    }

    // Check HĐTN <= 1 period/class/day rule
    if ((config.hdtnMaxOnePerDay ?? true) && activeAssignment.subject === 'HĐTN') {
      const sameDayHdtn = currentFixed.some(
        (fs) =>
          fs.classId === activeAssignment.classId &&
          fs.subject === 'HĐTN' &&
          fs.day === day &&
          fs.period !== period
      );
      if (sameDayHdtn) {
        setFixedNotice(
          `Môn HĐTN không dạy quá 1 tiết/lớp/ngày (lớp ${activeAssignment.classId} đã có 1 tiết HĐTN cố định vào ${DAY_LABELS[day]}).`
        );
        return;
      }
    }

    // Check Tiếng Anh <= 1 period/class/session rule
    if ((config.englishMaxOnePerSession ?? true) && activeAssignment.subject === 'Tiếng Anh') {
      const morningCount = config.morningPeriods || 4;
      const isAfternoon = period >= morningCount;
      const sameSessionEnglish =
        currentFixed.some(
          (fs) =>
            fs.classId === activeAssignment.classId &&
            fs.subject === 'Tiếng Anh' &&
            fs.day === day &&
            fs.period !== period &&
            (fs.period >= morningCount) === isAfternoon
        ) ||
        Array.from({ length: 4 }, (_, k) => (isAfternoon ? morningCount + k : k)).some((p) => {
          if (p === period) return false;
          const other = otherTeachersFixedMap.get(`${activeAssignment.classId}|${day}|${p}`);
          return other?.subject === 'Tiếng Anh';
        });
      if (sameSessionEnglish) {
        setFixedNotice(
          `Môn Tiếng Anh mỗi lớp chỉ học 1 tiết/buổi (lớp ${activeAssignment.classId} đã có 1 tiết Tiếng Anh cố định vào ${isAfternoon ? 'Buổi Chiều' : 'Buổi Sáng'} ${DAY_LABELS[day]}).`
        );
        return;
      }
    }

    // Check Toán & Ngữ văn <= 2 periods/class/session (adjacent when 2), <= 2/day, and >= 2 sessions apart
    const activeMathLitKey = getMathOrLitSubjectKey(activeAssignment.subject);
    if ((config.mathLitMaxTwoAdjacentPerSession ?? true) && activeMathLitKey) {
      const morningCount = config.morningPeriods || 4;
      const isAfternoon = period >= morningCount;
      const curHalf = day * 2 + (isAfternoon ? 1 : 0);
      const existingPeriods = new Set<number>();
      let sameDayOtherCount = 0;
      let adjacentHalfConflictLabel: string | null = null;

      const inspectOtherFixed = (fDay: number, fPeriod: number) => {
        if (fDay === day && fPeriod === period) return;
        const fAf = fPeriod >= morningCount;
        const fHalf = fDay * 2 + (fAf ? 1 : 0);
        if (fDay === day) {
          if (fAf === isAfternoon) {
            existingPeriods.add(fPeriod);
          } else {
            sameDayOtherCount++;
          }
        }
        if (Math.abs(fHalf - curHalf) === 1 && !adjacentHalfConflictLabel) {
          adjacentHalfConflictLabel = `${fAf ? 'Chiều' : 'Sáng'} ${DAY_LABELS[fDay]}`;
        }
      };

      for (const fs of currentFixed) {
        if (
          fs.classId === activeAssignment.classId &&
          getMathOrLitSubjectKey(fs.subject) === activeMathLitKey
        ) {
          inspectOtherFixed(fs.day, fs.period);
        }
      }
      for (const [k, other] of otherTeachersFixedMap.entries()) {
        if (!k.startsWith(`${activeAssignment.classId}|`)) continue;
        if (getMathOrLitSubjectKey(other.subject) !== activeMathLitKey) continue;
        const parts = k.split('|');
        inspectOtherFixed(Number(parts[1]), Number(parts[2]));
      }

      const nextPeriods = [...existingPeriods, period].sort((a, b) => a - b);
      const sessLabel = isAfternoon ? 'Buổi Chiều' : 'Buổi Sáng';
      if (nextPeriods.length > 2) {
        setFixedNotice(
          `Môn ${activeMathLitKey} chỉ dạy tối đa 2 tiết/lớp/buổi (lớp ${activeAssignment.classId} đã có đủ 2 tiết ${activeMathLitKey} cố định vào ${sessLabel} ${DAY_LABELS[day]}).`
        );
        return;
      }
      if (nextPeriods.length + sameDayOtherCount > 2) {
        setFixedNotice(
          `Môn ${activeMathLitKey} mỗi ngày dạy tối đa 2 tiết (lớp ${activeAssignment.classId} đã có tiết cố định trong ngày ${DAY_LABELS[day]}).`
        );
        return;
      }
      if (adjacentHalfConflictLabel) {
        setFixedNotice(
          `Môn ${activeMathLitKey} cần cách nhau từ 2 đến 4 buổi (1–2 ngày) — lớp ${activeAssignment.classId} đã có tiết cố định vào ${adjacentHalfConflictLabel}.`
        );
        return;
      }
      if (nextPeriods.length === 2 && nextPeriods[1] - nextPeriods[0] !== 1) {
        setFixedNotice(
          `Nếu học 2 tiết ${activeMathLitKey} trong ${sessLabel} ${DAY_LABELS[day]} thì phải xếp liền nhau (lớp ${activeAssignment.classId} đã cố định tại ${PERIOD_LABELS[existingPeriods.values().next().value as number]}).`
        );
        return;
      }
    }

    // Check GDTC max 1 period/class/day (when GDTC mandatory double period is off)
    const gdtcDoubleEnabled = config.gdtcRequireDoublePeriod ?? false;
    if (
      !gdtcDoubleEnabled &&
      (config.gdtcMaxOnePerDaySpaced ?? true) &&
      isPeSubject(activeAssignment.subject)
    ) {
      const otherGdtcDays = new Set<number>();
      for (const fs of currentFixed) {
        if (fs.day === day && fs.period === period) continue;
        if (fs.classId === activeAssignment.classId && isPeSubject(fs.subject)) {
          otherGdtcDays.add(fs.day);
        }
      }
      for (const [cellK, info] of otherTeachersFixedMap.entries()) {
        const [cid, dStr] = cellK.split('|');
        const dNum = Number(dStr);
        if (cid === activeAssignment.classId && isPeSubject(info.subject)) {
          otherGdtcDays.add(dNum);
        }
      }
      if (otherGdtcDays.has(day)) {
        setFixedNotice(
          `Môn GDTC mỗi ngày mỗi lớp chỉ học 1 tiết — lớp ${activeAssignment.classId} đã có tiết GDTC cố định vào ${DAY_LABELS[day]}.`
        );
        return;
      }
    }

    // Check GDTC mandatory double period: when pinning 2 fixed GDTC slots for the same class, they must be adjacent in the same session
    if (gdtcDoubleEnabled && isPeSubject(activeAssignment.subject) && activeAssignment.periodsPerWeek === 2) {
      const morningCount = config.morningPeriods || 4;
      const existingPeFixed: { day: number; period: number }[] = [];
      for (const fs of currentFixed) {
        if (fs.day === day && fs.period === period) continue;
        if (fs.classId === activeAssignment.classId && isPeSubject(fs.subject)) {
          existingPeFixed.push({ day: fs.day, period: fs.period });
        }
      }
      for (const [cellK, info] of otherTeachersFixedMap.entries()) {
        const [cid, dStr, pStr] = cellK.split('|');
        if (cid === activeAssignment.classId && isPeSubject(info.subject)) {
          existingPeFixed.push({ day: Number(dStr), period: Number(pStr) });
        }
      }
      if (existingPeFixed.length === 1) {
        const prev = existingPeFixed[0];
        const sameHalf =
          prev.day === day && (prev.period < morningCount) === (period < morningCount);
        if (!sameHalf || Math.abs(prev.period - period) !== 1) {
          setFixedNotice(
            `Môn GDTC bắt buộc dạy tiết đôi (2 tiết liên tục trong cùng buổi) — lớp ${activeAssignment.classId} đã cố định tiết GDTC tại ${DAY_LABELS[prev.day]} ${PERIOD_LABELS[prev.period]}, hãy chọn tiết liền kề trong cùng buổi.`
          );
          return;
        }
      }
    }

    // Check Tin học must not be pinned immediately after GDTC in the same session
    if (
      (config.noItAfterPe ?? true) &&
      (activeAssignment.subject === 'Tin học' || activeAssignment.subject === 'GDTC')
    ) {
      const morningCount = config.morningPeriods || 4;
      const getFixedSubjectAt = (targetPeriod: number): string | null => {
        const own = currentFixed.find(
          (fs) =>
            fs.classId === activeAssignment.classId &&
            fs.day === day &&
            fs.period === targetPeriod
        );
        if (own) return own.subject;
        const other = otherTeachersFixedMap.get(
          `${activeAssignment.classId}|${day}|${targetPeriod}`
        );
        return other ? other.subject : null;
      };

      if (
        activeAssignment.subject === 'Tin học' &&
        isItAfterPePair(getFixedSubjectAt(period - 1), 'Tin học', period - 1, period, morningCount)
      ) {
        setFixedNotice(
          `Không bố trí môn Tin học (${PERIOD_LABELS[period]}) ngay sau tiết GDTC (${PERIOD_LABELS[period - 1]}) của lớp ${activeAssignment.classId} vào ${DAY_LABELS[day]}.`
        );
        return;
      }
      if (
        activeAssignment.subject === 'GDTC' &&
        isItAfterPePair('GDTC', getFixedSubjectAt(period + 1), period, period + 1, morningCount)
      ) {
        setFixedNotice(
          `Không bố trí tiết GDTC (${PERIOD_LABELS[period]}) ngay trước tiết Tin học (${PERIOD_LABELS[period + 1]}) cố định của lớp ${activeAssignment.classId} vào ${DAY_LABELS[day]}.`
        );
        return;
      }
    }

    // Check Music (Âm nhạc) and Art (Mĩ thuật) must not be pinned at the same (day, period)
    if (
      (config.noMusicArtOverlap ?? true) &&
      (isMusicSubject(activeAssignment.subject) || isArtSubject(activeAssignment.subject))
    ) {
      const pinningMusic = isMusicSubject(activeAssignment.subject);
      const isOpposite = (subj: string) =>
        pinningMusic ? isArtSubject(subj) : isMusicSubject(subj);
      let conflictClassId: string | null = null;
      let conflictSubj: string | null = null;
      for (const fs of currentFixed) {
        if (fs.day === day && fs.period === period && isOpposite(fs.subject)) {
          conflictClassId = fs.classId;
          conflictSubj = fs.subject;
          break;
        }
      }
      if (!conflictClassId) {
        for (const [cellK, info] of otherTeachersFixedMap.entries()) {
          const [cid, dStr, pStr] = cellK.split('|');
          if (Number(dStr) === day && Number(pStr) === period && isOpposite(info.subject)) {
            conflictClassId = cid;
            conflictSubj = info.subject;
            break;
          }
        }
      }
      if (conflictClassId && conflictSubj) {
        setFixedNotice(
          `Môn ${activeAssignment.subject} không được dạy cùng tiết với môn ${conflictSubj} (lớp ${conflictClassId} đã cố định tại ${DAY_LABELS[day]} ${PERIOD_LABELS[period]}).`
        );
        return;
      }
    }

    const k = slotKey(day, period);
    const wasBusy = editingTeacher.unavailableSlots.includes(k);
    const nextFixed: TeacherFixedSlot[] = [
      ...currentFixed.filter((fs) => !(fs.day === day && fs.period === period)),
      {
        day,
        period,
        assignmentId: activeAssignment.id,
        classId: activeAssignment.classId,
        subject: activeAssignment.subject,
      },
    ];
    const nextUnavailable = wasBusy
      ? editingTeacher.unavailableSlots.filter((x) => x !== k)
      : editingTeacher.unavailableSlots;

    setFixedNotice(
      wasBusy
        ? `Đã tự động bỏ đánh dấu Bận ở ${DAY_LABELS[day]} ${PERIOD_LABELS[period]} để cố định lớp ${activeAssignment.classId} (${activeAssignment.subject}).`
        : null
    );
    setEditingTeacher({
      ...editingTeacher,
      unavailableSlots: nextUnavailable,
      fixedSlots: nextFixed,
    });
  };

  const clearAllFixedSlots = () => {
    if (!editingTeacher) return;
    setFixedNotice(null);
    setEditingTeacher({
      ...editingTeacher,
      fixedSlots: [],
    });
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTeacher) return;
    const trimmedId = editingTeacher.id.trim().toUpperCase();
    const trimmedName = editingTeacher.fullName.trim();
    const trimmedShort = editingTeacher.shortName.trim();

    if (!trimmedId || !trimmedName || !trimmedShort) {
      setModalTab('info');
      setFormError('Vui lòng nhập đầy đủ Mã GV, Họ tên và Tên hiển thị ngắn.');
      return;
    }

    if (isCreating && teachers.some((t) => t.id.toUpperCase() === trimmedId)) {
      setModalTab('info');
      setFormError(`Mã giáo viên "${trimmedId}" đã tồn tại. Vui lòng chọn mã khác.`);
      return;
    }

    const cleaned: Teacher = {
      ...editingTeacher,
      id: trimmedId,
      fullName: trimmedName,
      shortName: trimmedShort,
    };

    if (isCreating) {
      onAddTeacher(cleaned);
    } else {
      onUpdateTeacher(cleaned);
    }
    closeModal();
  };

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="bg-white border border-slate-200 rounded-lg p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Tìm mã GV, họ tên, tên ngắn..."
              className="h-9 pl-8 pr-3 text-xs border border-slate-200 rounded-md w-64 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>

          <select
            value={deptFilter}
            onChange={(e) => setDeptFilter(e.target.value)}
            className="h-9 px-3 text-xs border border-slate-200 rounded-md bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
          >
            <option value="all">Tất cả chuyên môn ({teachers.length})</option>
            {departments.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>

          <span className="text-xs text-slate-500 pl-1">
            GV có tiết bận:{' '}
            <strong className="font-mono text-slate-800">{totalBusyTeachers}</strong>/{teachers.length}
            {' · '}
            Tiết cố định:{' '}
            <strong className="font-mono text-blue-800">{fixedStats.slotCount}</strong>
            {fixedStats.teacherCount > 0 ? ` (${fixedStats.teacherCount} GV)` : ''}
            {customSessionsCount > 0 ? (
              <>
                {' · '}
                Chọn số buổi riêng:{' '}
                <strong className="font-mono text-emerald-800">{customSessionsCount} GV</strong>
              </>
            ) : null}
            {nursingInfantCount > 0 ? (
              <>
                {' · '}
                Nuôi con &lt;12T (-3t):{' '}
                <strong className="font-mono text-rose-700">{nursingInfantCount} GV</strong>
              </>
            ) : null}
          </span>
        </div>

        <button
          type="button"
          onClick={openCreateModal}
          className="inline-flex items-center gap-1.5 h-9 px-4 text-xs font-semibold text-white bg-blue-800 rounded-md hover:bg-blue-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          Thêm giáo viên
        </button>
      </div>

      {/* Teachers Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                <th className="py-2.5 px-3 w-20">Mã GV</th>
                <th className="py-2.5 px-3">Họ và tên</th>
                <th className="py-2.5 px-3">Tên ngắn TKB</th>
                <th className="py-2.5 px-3">Trình độ / Bộ môn</th>
                <th className="py-2.5 px-3">Chức vụ &amp; Kiêm nhiệm</th>
                <th className="py-2.5 px-3">Ghi chú</th>
                <th className="py-2.5 px-3 text-right">ĐM thực tế</th>
                <th
                  className="py-2.5 px-3 text-center whitespace-nowrap"
                  title="GV nữ nuôi con dưới 12 tháng tuổi được giảm 3 tiết/tuần"
                >
                  Nuôi con &lt;12T (-3t)
                </th>
                <th className="py-2.5 px-3 text-center">Số buổi/tuần</th>
                <th className="py-2.5 px-3 text-center">Tiết bận</th>
                <th className="py-2.5 px-3 text-center">Tiết cố định</th>
                <th className="py-2.5 px-3 text-right w-36">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filtered.map((t) => {
                const quota = calculateTeacherQuota(t, assignments);
                const isNursingInfant = t.roles.includes('nursing_infant');
                const isConfirmingDel = confirmDeleteId === t.id;
                return (
                  <tr key={t.id} className="hover:bg-slate-50 transition-colors">
                    <td className="py-2.5 px-3 font-mono font-semibold text-blue-900">
                      {t.id}
                    </td>
                    <td className="py-2.5 px-3 font-semibold text-slate-900">
                      {t.fullName}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-700">
                      {t.shortName}
                    </td>
                    <td className="py-2.5 px-3 text-slate-700">
                      <div>{t.qualification || t.department}</div>
                      {t.qualification && (
                        <div className="text-[11px] text-slate-500">{t.department}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600">
                      <div>{formatRoleSummary(t)}</div>
                      {formatExtraDutiesSummary(t) && (
                        <div className="text-[11px] text-blue-800 font-medium mt-0.5">
                          {formatExtraDutiesSummary(t)}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 max-w-[180px]">
                      {t.note || '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                      {quota.assignedPeriods}/{quota.effectiveQuota}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <label
                        title="GV nữ nuôi con dưới 12 tháng tuổi được giảm 3 tiết/tuần"
                        className="inline-flex items-center justify-center gap-1.5 cursor-pointer select-none"
                      >
                        <input
                          type="checkbox"
                          checked={isNursingInfant}
                          aria-label={`GV nữ nuôi con dưới 12 tháng tuổi (-3 tiết/tuần) cho ${t.fullName}`}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            const nextRoles: ConcurrentRole[] = checked
                              ? Array.from(new Set([...t.roles, 'nursing_infant']))
                              : t.roles.filter((r) => r !== 'nursing_infant');
                            onUpdateTeacher({
                              ...t,
                              roles: nextRoles,
                            });
                          }}
                          className="w-4 h-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500/30 cursor-pointer"
                        />
                        {isNursingInfant && (
                          <span className="font-mono text-[11px] font-semibold text-rose-700">
                            -3t
                          </span>
                        )}
                      </label>
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <select
                        aria-label={`Chọn số buổi dạy tối đa cho ${t.fullName}`}
                        value={t.maxSessionsPerWeek ?? ''}
                        onChange={(e) => {
                          const raw = e.target.value;
                          const nextVal = raw ? Number(raw) : undefined;
                          onUpdateTeacher({
                            ...t,
                            maxSessionsPerWeek: nextVal,
                          });
                        }}
                        title={`Số buổi dạy tối đa/tuần (Mặc định chung: ${globalMaxSessionsLabel})`}
                        className={`h-7 px-2 text-[11px] font-semibold rounded-md border cursor-pointer focus:outline-none focus:ring-2 focus:ring-blue-600/20 ${
                          t.maxSessionsPerWeek
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                            : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'
                        }`}
                      >
                        <option value="">Mặc định</option>
                        {TEACHER_SESSION_OPTIONS.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt} buổi
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <button
                        type="button"
                        onClick={() => openEditModal(t, 'busy')}
                        title="Bấm để thiết lập tiết bận / xin nghỉ của giáo viên"
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11px] font-semibold font-mono tabular-nums transition-colors cursor-pointer whitespace-nowrap ${
                          t.unavailableSlots.length > 0
                            ? 'bg-red-50 border-red-200 text-red-800 hover:bg-red-100'
                            : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-blue-50 hover:border-blue-200 hover:text-blue-800'
                        }`}
                      >
                        <Ban className="w-3 h-3" />
                        {t.unavailableSlots.length > 0
                          ? `${t.unavailableSlots.length} tiết bận`
                          : 'Thiết lập'}
                      </button>
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <button
                        type="button"
                        onClick={() => openEditModal(t, 'fixed')}
                        title="Bấm để chọn các tiết dạy cố định cho giáo viên"
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11px] font-semibold font-mono tabular-nums transition-colors cursor-pointer whitespace-nowrap ${
                          (t.fixedSlots?.length ?? 0) > 0
                            ? 'bg-indigo-50 border-indigo-200 text-indigo-800 hover:bg-indigo-100'
                            : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-indigo-50 hover:border-indigo-200 hover:text-indigo-800'
                        }`}
                      >
                        <Pin className="w-3 h-3" />
                        {(t.fixedSlots?.length ?? 0) > 0
                          ? `${t.fixedSlots!.length} tiết cố định`
                          : 'Chọn tiết'}
                      </button>
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      {isConfirmingDel ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              onDeleteTeacher(t.id);
                              setConfirmDeleteId(null);
                            }}
                            className="px-2 py-1 text-[11px] font-semibold text-white bg-red-700 hover:bg-red-800 rounded cursor-pointer"
                          >
                            Xóa
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2 py-1 text-[11px] font-medium text-slate-600 bg-white border border-slate-300 hover:bg-slate-50 rounded cursor-pointer"
                          >
                            Hủy
                          </button>
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openEditModal(t, 'busy')}
                            title="Thiết lập tiết bận / xin nghỉ"
                            className="p-1.5 text-slate-500 hover:text-amber-700 hover:bg-amber-50 rounded transition-colors cursor-pointer"
                          >
                            <CalendarOff className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(t, 'fixed')}
                            title="Chọn tiết dạy cố định"
                            className="p-1.5 text-slate-500 hover:text-indigo-700 hover:bg-indigo-50 rounded transition-colors cursor-pointer"
                          >
                            <Pin className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(t, 'info')}
                            title="Chỉnh sửa thông tin giáo viên"
                            className="p-1.5 text-slate-500 hover:text-blue-800 hover:bg-blue-50 rounded transition-colors cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(t.id)}
                            title="Xóa giáo viên"
                            className="p-1.5 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add / Edit Teacher Modal (Scroll-Safe Sticky Header & Footer + Dedicated Busy Tab) */}
      {editingTeacher && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-3 sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeModal();
          }}
        >
          <form
            onSubmit={handleSave}
            className="bg-white border border-slate-200 rounded-lg max-w-3xl w-full max-h-[92vh] shadow-xl flex flex-col overflow-hidden"
          >
            {/* Sticky Modal Header */}
            <div className="shrink-0 px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-slate-900 truncate">
                  {isCreating
                    ? 'Thêm giáo viên mới'
                    : `${editingTeacher.id} — ${editingTeacher.fullName || editingTeacher.shortName}`}
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Chỉnh sửa hồ sơ, kiêm nhiệm, tiết bận hoặc chọn tiết dạy cố định (bấm &quot;Xếp TKB tự động&quot; sau khi lưu để cập nhật TKB)
                </p>
              </div>
              <button
                type="button"
                onClick={closeModal}
                aria-label="Đóng cửa sổ"
                className="p-1.5 text-slate-400 hover:text-slate-800 hover:bg-slate-200/70 rounded-md cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Section Tabs */}
            <div className="shrink-0 px-5 pt-2.5 bg-white border-b border-slate-200 flex items-center gap-1 overflow-x-auto">
              <button
                type="button"
                onClick={() => setModalTab('info')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                  modalTab === 'info'
                    ? 'border-blue-800 text-blue-900'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                <UserCog className="w-3.5 h-3.5" />
                Thông tin &amp; Kiêm nhiệm
              </button>
              <button
                type="button"
                onClick={() => setModalTab('busy')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                  modalTab === 'busy'
                    ? 'border-blue-800 text-blue-900'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                <CalendarOff className="w-3.5 h-3.5" />
                Tiết bận / Xin nghỉ
                <span
                  className={`font-mono text-[11px] px-1.5 py-0.2 rounded ${
                    editingTeacher.unavailableSlots.length > 0
                      ? 'bg-red-100 text-red-800'
                      : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {editingTeacher.unavailableSlots.length}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setFixedNotice(null);
                  setModalTab('fixed');
                }}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                  modalTab === 'fixed'
                    ? 'border-indigo-700 text-indigo-900'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                <Pin className="w-3.5 h-3.5" />
                Tiết cố định
                <span
                  className={`font-mono text-[11px] px-1.5 py-0.2 rounded ${
                    (editingTeacher.fixedSlots?.length ?? 0) > 0
                      ? 'bg-indigo-100 text-indigo-800'
                      : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {editingTeacher.fixedSlots?.length ?? 0}
                </span>
              </button>
            </div>

            {/* Scrollable Modal Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {formError && (
                <div className="bg-red-50 border border-red-200 text-red-800 text-xs rounded-md px-3 py-2">
                  {formError}
                </div>
              )}

              {modalTab === 'info' && (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Mã GV (duy nhất)
                      </label>
                      <input
                        type="text"
                        value={editingTeacher.id}
                        disabled={!isCreating}
                        onChange={(e) =>
                          setEditingTeacher({ ...editingTeacher, id: e.target.value })
                        }
                        className="w-full h-9 px-3 text-xs font-mono border border-slate-300 rounded-md disabled:bg-slate-100 disabled:text-slate-500"
                        placeholder="GV27"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Họ và tên đầy đủ
                      </label>
                      <input
                        type="text"
                        value={editingTeacher.fullName}
                        onChange={(e) =>
                          setEditingTeacher({ ...editingTeacher, fullName: e.target.value })
                        }
                        className="w-full h-9 px-3 text-xs border border-slate-300 rounded-md"
                        placeholder="Nguyễn Văn A"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Tên ngắn trên TKB
                      </label>
                      <input
                        type="text"
                        value={editingTeacher.shortName}
                        onChange={(e) =>
                          setEditingTeacher({ ...editingTeacher, shortName: e.target.value })
                        }
                        className="w-full h-9 px-3 text-xs border border-slate-300 rounded-md"
                        placeholder="Trang.T"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Chuyên môn chính
                      </label>
                      <select
                        value={editingTeacher.department}
                        onChange={(e) =>
                          setEditingTeacher({ ...editingTeacher, department: e.target.value })
                        }
                        className="w-full h-9 px-2.5 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        {departmentOptions.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Vai trò / Định mức gốc
                      </label>
                      <select
                        value={editingTeacher.baseRole}
                        onChange={(e) =>
                          setEditingTeacher({
                            ...editingTeacher,
                            baseRole: e.target.value as BaseRole,
                          })
                        }
                        className="w-full h-9 px-2.5 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        {(Object.keys(BASE_ROLE_META) as BaseRole[]).map((roleKey) => (
                          <option key={roleKey} value={roleKey}>
                            {BASE_ROLE_META[roleKey].label} ({BASE_ROLE_META[roleKey].quota} tiết)
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Trình độ
                      </label>
                      <input
                        type="text"
                        value={editingTeacher.qualification ?? ''}
                        onChange={(e) =>
                          setEditingTeacher({
                            ...editingTeacher,
                            qualification: e.target.value,
                          })
                        }
                        className="w-full h-9 px-3 text-xs border border-slate-300 rounded-md"
                        placeholder="VD: ĐH Toán, Th sĩ Sinh..."
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Ghi chú
                      </label>
                      <input
                        type="text"
                        value={editingTeacher.note ?? ''}
                        onChange={(e) =>
                          setEditingTeacher({ ...editingTeacher, note: e.target.value })
                        }
                        className="w-full h-9 px-3 text-xs border border-slate-300 rounded-md"
                        placeholder="VD: Bồi dưỡng Toán 9; Phụ đạo Văn 9"
                      />
                    </div>
                  </div>

                  {/* Cumulative Concurrent Roles */}
                  <div className="border border-slate-200 rounded-md p-3 bg-slate-50/70 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-800">
                        Kiêm nhiệm &amp; chế độ giảm trừ định mức (cộng dồn)
                      </span>
                      <span className="font-mono text-xs text-blue-900 font-semibold">
                        ĐM thực tế:{' '}
                        {calculateTeacherQuota(editingTeacher, assignments).effectiveQuota} tiết/tuần
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {(Object.keys(CONCURRENT_ROLE_META) as ConcurrentRole[]).map((r) => {
                        const checked = editingTeacher.roles.includes(r);
                        return (
                          <label
                            key={r}
                            className="flex items-center justify-between gap-2 px-3 py-2 bg-white border border-slate-200 rounded-md text-xs cursor-pointer hover:border-slate-300"
                          >
                            <div className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleRole(r)}
                                className="rounded border-slate-300 text-blue-700"
                              />
                              <span className="font-medium text-slate-800">
                                {CONCURRENT_ROLE_META[r].label}
                              </span>
                            </div>
                            <span className="font-mono text-[11px] text-slate-500">
                              -{CONCURRENT_ROLE_META[r].reduction} tiết
                            </span>
                          </label>
                        );
                      })}
                    </div>

                    {editingTeacher.roles.includes('homeroom') && (
                      <div className="flex items-center gap-2 pt-1">
                        <label className="text-xs font-medium text-slate-700">
                          Chủ nhiệm lớp:
                        </label>
                        <select
                          value={editingTeacher.homeroomClassId ?? ''}
                          onChange={(e) =>
                            setEditingTeacher({
                              ...editingTeacher,
                              homeroomClassId: e.target.value || undefined,
                            })
                          }
                          className="h-8 px-2.5 text-xs border border-slate-300 rounded-md bg-white"
                        >
                          <option value="">-- Chọn lớp --</option>
                          {classes.map((c) => (
                            <option key={c.id} value={c.id}>
                              Lớp {c.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>

                  {/* Extra Teaching-Equivalent Duties */}
                  <div className="border border-slate-200 rounded-md p-3 bg-slate-50/70 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-800">
                        Công tác quy đổi tiết dạy (cộng vào số tiết thực dạy)
                      </span>
                      <span className="font-mono text-xs text-blue-900 font-semibold">
                        Tổng tính ĐM:{' '}
                        {calculateTeacherQuota(editingTeacher, assignments).assignedPeriods} tiết/tuần
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {(Object.keys(EXTRA_DUTY_META) as ExtraDuty[]).map((dutyKey) => {
                        const checked = (editingTeacher.extraDuties ?? []).includes(dutyKey);
                        return (
                          <label
                            key={dutyKey}
                            className="flex items-center justify-between gap-2 px-3 py-2 bg-white border border-slate-200 rounded-md text-xs cursor-pointer hover:border-slate-300"
                          >
                            <div className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleExtraDuty(dutyKey)}
                                className="rounded border-slate-300 text-blue-700"
                              />
                              <span className="font-medium text-slate-800">
                                {EXTRA_DUTY_META[dutyKey].label}
                              </span>
                            </div>
                            <span className="font-mono text-[11px] text-blue-800 font-medium">
                              +{EXTRA_DUTY_META[dutyKey].periods} tiết
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  {/* Per-Teacher Weekly Sessions Limit */}
                  {(() => {
                    const editingQuota = calculateTeacherQuota(editingTeacher, assignments);
                    const minNeededSessions = Math.ceil(editingQuota.teachingPeriods / 4);
                    const selectedMax = editingTeacher.maxSessionsPerWeek;
                    const tooLow =
                      typeof selectedMax === 'number' &&
                      editingQuota.teachingPeriods > 0 &&
                      selectedMax < minNeededSessions;
                    return (
                      <div className="border border-slate-200 rounded-md p-3 bg-slate-50/70 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <span className="text-xs font-semibold text-slate-800">
                              Số buổi dạy tối đa / tuần
                            </span>
                            <span className="block text-[11px] text-slate-500 mt-0.5">
                              Mặc định chung: {globalMaxSessionsLabel} · Chọn riêng 4–8 buổi nếu muốn giới hạn cụ thể cho GV này
                            </span>
                          </div>
                          <span className="font-mono text-xs text-emerald-900 font-semibold">
                            {selectedMax ? `≤ ${selectedMax} buổi/tuần` : 'Theo mặc định chung'}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setEditingTeacher({
                                ...editingTeacher,
                                maxSessionsPerWeek: undefined,
                              })
                            }
                            className={`px-3 py-1.5 text-xs font-semibold rounded-md border transition-colors cursor-pointer ${
                              !selectedMax
                                ? 'bg-blue-800 text-white border-blue-800'
                                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                            }`}
                          >
                            Mặc định
                          </button>
                          {TEACHER_SESSION_OPTIONS.map((opt) => {
                            const active = selectedMax === opt;
                            return (
                              <button
                                key={opt}
                                type="button"
                                onClick={() =>
                                  setEditingTeacher({
                                    ...editingTeacher,
                                    maxSessionsPerWeek: opt,
                                  })
                                }
                                className={`px-3 py-1.5 text-xs font-semibold rounded-md border transition-colors cursor-pointer ${
                                  active
                                    ? 'bg-emerald-700 text-white border-emerald-700'
                                    : 'bg-white text-slate-700 border-slate-300 hover:bg-emerald-50 hover:border-emerald-300'
                                }`}
                              >
                                {opt} buổi
                              </button>
                            );
                          })}
                        </div>
                        {tooLow && (
                          <div className="flex items-start gap-1.5 text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5">
                            <AlertCircle className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" />
                            <span>
                              Lưu ý: GV đang được phân công{' '}
                              <strong className="font-mono">{editingQuota.teachingPeriods}</strong>{' '}
                              tiết/tuần — với tối đa 4 tiết/buổi cần ít nhất{' '}
                              <strong className="font-mono">{minNeededSessions} buổi</strong> để
                              xếp đủ tiết.
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </>
              )}

              {modalTab === 'busy' && (
                <div className="space-y-3">
                  {/* Quick per-teacher sessions selector inside Busy tab */}
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-emerald-50/60 border border-emerald-200 rounded-md px-3 py-2">
                    <div className="text-xs text-slate-800 font-semibold">
                      Số buổi dạy tối đa / tuần:
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          setEditingTeacher({
                            ...editingTeacher,
                            maxSessionsPerWeek: undefined,
                          })
                        }
                        className={`px-2.5 py-1 text-[11px] font-semibold rounded border transition-colors cursor-pointer ${
                          !editingTeacher.maxSessionsPerWeek
                            ? 'bg-blue-800 text-white border-blue-800'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                        }`}
                      >
                        Mặc định
                      </button>
                      {TEACHER_SESSION_OPTIONS.map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          onClick={() =>
                            setEditingTeacher({
                              ...editingTeacher,
                              maxSessionsPerWeek: opt,
                            })
                          }
                          className={`px-2.5 py-1 text-[11px] font-semibold rounded border transition-colors cursor-pointer ${
                            editingTeacher.maxSessionsPerWeek === opt
                              ? 'bg-emerald-700 text-white border-emerald-700'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-emerald-50 hover:border-emerald-300'
                          }`}
                        >
                          {opt} buổi
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
                    <div className="text-xs text-slate-700">
                      Bấm từng ô để bật/tắt <strong>Bận</strong>, hoặc bấm tên <strong>Thứ</strong>{' '}
                      để chọn nhanh <strong>bận cả buổi</strong>.
                    </div>
                    {editingTeacher.unavailableSlots.length > 0 && (
                      <button
                        type="button"
                        onClick={clearAllUnavailable}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-red-700 bg-white border border-red-200 rounded hover:bg-red-50 cursor-pointer shrink-0"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Xóa toàn bộ ({editingTeacher.unavailableSlots.length})
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-3">
                    {(
                      [
                        ['morning', 'Buổi Sáng (Tiết 1 – 4)', MORNING_PERIOD_META],
                        ['afternoon', 'Buổi Chiều (Tiết 1 – 4)', AFTERNOON_PERIOD_META],
                      ] as const
                    ).map(([sessKey, sessTitle, sessMeta]) => {
                      const isAfternoon = sessKey === 'afternoon';
                      return (
                        <div
                          key={sessKey}
                          className="border border-slate-200 rounded-md overflow-hidden"
                        >
                          <div
                            className={`px-3 py-1.5 text-[11px] font-bold border-b border-slate-200 ${
                              isAfternoon
                                ? 'bg-amber-50/70 text-amber-950'
                                : 'bg-blue-50/60 text-blue-950'
                            }`}
                          >
                            {sessTitle}
                          </div>
                          <table className="w-full border-collapse text-xs">
                            <thead>
                              <tr className="bg-slate-100/70 border-b border-slate-200">
                                <th className="py-1.5 px-2 text-center font-semibold text-slate-600 w-16 border-r border-slate-200">
                                  Tiết
                                </th>
                                {DAY_LABELS.slice(0, numDays).map((dLabel, dayIdx) => {
                                  const isWedPmBlocked =
                                    isAfternoon && dayIdx === 2 && (config.noWednesdayAfternoon ?? true);
                                  const eligible = sessMeta
                                    .filter(
                                      (m) =>
                                        !(dayIdx === 0 && m.index === 0) &&
                                        !isBlockedSchoolSlot(dayIdx, m.index, config)
                                    )
                                    .map((m) => slotKey(dayIdx, m.index));
                                  const allBusy =
                                    eligible.length > 0 &&
                                    eligible.every((k) =>
                                      editingTeacher.unavailableSlots.includes(k)
                                    );
                                  return (
                                    <th
                                      key={dLabel}
                                      className="py-1 px-1 text-center font-semibold text-slate-700 border-r border-slate-200 last:border-r-0"
                                    >
                                      {isWedPmBlocked ? (
                                        <span className="text-slate-400">{dLabel}</span>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={() => toggleWholeSessionBusy(dayIdx, sessKey)}
                                          title={`Bấm để đánh dấu/bỏ bận cả ${isAfternoon ? 'Buổi Chiều' : 'Buổi Sáng'} ${dLabel}`}
                                          className={`w-full py-1 px-1 rounded text-[11px] font-bold transition-colors cursor-pointer ${
                                            allBusy
                                              ? 'bg-red-100 text-red-800 hover:bg-red-200'
                                              : 'hover:bg-slate-200/80 text-slate-800'
                                          }`}
                                        >
                                          {dLabel}
                                        </button>
                                      )}
                                    </th>
                                  );
                                })}
                              </tr>
                            </thead>
                            <tbody>
                              {sessMeta.map((meta) => {
                                const period = meta.index;
                                return (
                                  <tr
                                    key={meta.label}
                                    className="border-b border-slate-200 last:border-b-0"
                                  >
                                    <td
                                      className={`py-1.5 px-2 text-center font-mono text-[11px] font-medium whitespace-nowrap border-r border-slate-200 ${
                                        isAfternoon
                                          ? 'bg-amber-50/30 text-amber-900'
                                          : 'bg-slate-50 text-slate-600'
                                      }`}
                                    >
                                      Tiết {meta.sessionPeriod}
                                    </td>
                                    {Array.from({ length: numDays }, (_, day) => {
                                      const isMonP1 = day === 0 && period === 0;
                                      const isBlockedWedPm = isBlockedSchoolSlot(day, period, config);
                                      const sKey = slotKey(day, period);
                                      const isBusy = editingTeacher.unavailableSlots.includes(sKey);
                                      const fixedHere = editingFixedBySlotKey.get(sKey);
                                      return (
                                        <td
                                          key={`${day}-${period}`}
                                          className={`p-1 text-center border-r border-slate-200 last:border-r-0 ${
                                            isBlockedWedPm ? 'bg-slate-100/80' : ''
                                          }`}
                                        >
                                          {isMonP1 ? (
                                            <span className="text-[10px] text-slate-400 font-medium">
                                              Chào Cờ
                                            </span>
                                          ) : isBlockedWedPm ? (
                                            <span className="text-[10px] text-slate-400 italic">
                                              Nghỉ T4
                                            </span>
                                          ) : (
                                            <button
                                              type="button"
                                              onClick={() => toggleUnavailable(day, period)}
                                              title={
                                                fixedHere
                                                  ? `Đang cố định lớp ${fixedHere.classId} (${fixedHere.subject}). Bấm nếu muốn đổi thành Bận.`
                                                  : undefined
                                              }
                                              className={`w-full py-1.5 rounded text-[11px] font-semibold transition-colors inline-flex items-center justify-center gap-1 cursor-pointer ${
                                                isBusy
                                                  ? 'bg-red-100 text-red-800 border border-red-300 hover:bg-red-200/80'
                                                  : fixedHere
                                                    ? 'bg-indigo-50 text-indigo-800 border border-indigo-200 hover:bg-red-50 hover:text-red-700 hover:border-red-200'
                                                    : 'bg-slate-50 text-slate-500 border border-transparent hover:bg-slate-100 hover:text-slate-800'
                                              }`}
                                            >
                                              {isBusy ? (
                                                <>
                                                  <Ban className="w-3 h-3" />
                                                  Bận
                                                </>
                                              ) : fixedHere ? (
                                                <>
                                                  <Pin className="w-2.5 h-2.5 shrink-0" />
                                                  <span className="truncate">{fixedHere.classId}</span>
                                                </>
                                              ) : (
                                                'Rảnh'
                                              )}
                                            </button>
                                          )}
                                        </td>
                                      );
                                    })}
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {modalTab === 'fixed' && (
                <div className="space-y-3">
                  {editingTeacherAssignments.length === 0 ? (
                    <div className="bg-slate-50 border border-slate-200 rounded-md p-5 text-center space-y-1.5">
                      <Pin className="w-5 h-5 text-slate-400 mx-auto" />
                      <div className="text-xs font-semibold text-slate-700">
                        Chưa có phân công giảng dạy cho giáo viên này
                      </div>
                      <p className="text-[11px] text-slate-500 max-w-md mx-auto">
                        {isCreating
                          ? 'Hãy lưu giáo viên mới và thêm phân công lớp dạy ở mục Phân công giảng dạy trước khi chọn tiết cố định.'
                          : 'Hãy thêm lớp dạy cho giáo viên ở mục Phân công giảng dạy trước khi chọn tiết cố định.'}
                      </p>
                    </div>
                  ) : (
                    <>
                      {/* Step 1: Select Assignment Brush */}
                      <div className="bg-slate-50 border border-slate-200 rounded-md p-3 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="text-xs text-slate-700">
                            <strong>Bước 1:</strong> Chọn lớp &amp; môn học, sau đó bấm vào ô tiết
                            bên dưới để <strong>cố định</strong> (bấm lại để gỡ).
                          </div>
                          {(editingTeacher.fixedSlots?.length ?? 0) > 0 && (
                            <button
                              type="button"
                              onClick={clearAllFixedSlots}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-red-700 bg-white border border-red-200 rounded hover:bg-red-50 cursor-pointer shrink-0"
                            >
                              <RotateCcw className="w-3 h-3" />
                              Xóa toàn bộ ({editingTeacher.fixedSlots!.length})
                            </button>
                          )}
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                          {editingTeacherAssignments.map((a) => {
                            const selected = a.id === selectedAssignmentId;
                            const pinnedCnt = pinnedCountByAssignment.get(a.id) ?? 0;
                            const isFull = pinnedCnt >= a.periodsPerWeek;
                            const color = getSubjectColor(a.subject);
                            return (
                              <button
                                key={a.id}
                                type="button"
                                onClick={() => {
                                  setSelectedAssignmentId(a.id);
                                  setFixedNotice(null);
                                }}
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-[11px] font-semibold transition-all cursor-pointer ${
                                  selected
                                    ? `${color.bg} ${color.text} ${color.border} ring-2 ring-indigo-600/35 shadow-xs`
                                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                                }`}
                              >
                                <span className="font-mono font-bold">{a.classId}</span>
                                <span>· {a.subject}</span>
                                <span
                                  className={`font-mono text-[10px] px-1 rounded ${
                                    isFull
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : pinnedCnt > 0
                                        ? 'bg-indigo-100 text-indigo-800'
                                        : 'bg-slate-100 text-slate-500'
                                  }`}
                                >
                                  {pinnedCnt}/{a.periodsPerWeek}t
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {fixedNotice && (
                        <div className="bg-amber-50 border border-amber-200 text-amber-900 text-xs rounded-md px-3 py-2 flex items-start gap-2">
                          <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                          <span>{fixedNotice}</span>
                        </div>
                      )}

                      {/* Step 2: Interactive Fixed Slot Grid */}
                      <div className="grid grid-cols-1 gap-3">
                        {(
                          [
                            ['morning', 'Buổi Sáng (Tiết 1 – 4)', MORNING_PERIOD_META],
                            ['afternoon', 'Buổi Chiều (Tiết 1 – 4)', AFTERNOON_PERIOD_META],
                          ] as const
                        ).map(([sessKey, sessTitle, sessMeta]) => {
                          const isAfternoon = sessKey === 'afternoon';
                          return (
                            <div
                              key={sessKey}
                              className="border border-slate-200 rounded-md overflow-hidden"
                            >
                              <div
                                className={`px-3 py-1.5 text-[11px] font-bold border-b border-slate-200 ${
                                  isAfternoon
                                    ? 'bg-amber-50/70 text-amber-950'
                                    : 'bg-blue-50/60 text-blue-950'
                                }`}
                              >
                                {sessTitle}
                              </div>
                              <table className="w-full border-collapse text-xs table-fixed">
                                <thead>
                                  <tr className="bg-slate-100/70 border-b border-slate-200">
                                    <th className="py-1.5 px-2 text-center font-semibold text-slate-600 w-16 border-r border-slate-200">
                                      Tiết
                                    </th>
                                    {DAY_LABELS.slice(0, numDays).map((dLabel) => (
                                      <th
                                        key={dLabel}
                                        className="py-1.5 px-1 text-center font-semibold text-slate-700 border-r border-slate-200 last:border-r-0"
                                      >
                                        {dLabel}
                                      </th>
                                    ))}
                                  </tr>
                                </thead>
                                <tbody>
                                  {sessMeta.map((meta) => {
                                    const period = meta.index;
                                    return (
                                      <tr
                                        key={meta.label}
                                        className="border-b border-slate-200 last:border-b-0"
                                      >
                                        <td
                                          className={`py-1.5 px-2 text-center font-mono text-[11px] font-medium whitespace-nowrap border-r border-slate-200 ${
                                            isAfternoon
                                              ? 'bg-amber-50/30 text-amber-900'
                                              : 'bg-slate-50 text-slate-600'
                                          }`}
                                        >
                                          Tiết {meta.sessionPeriod}
                                        </td>
                                        {Array.from({ length: numDays }, (_, day) => {
                                          const isMonP1 = day === 0 && period === 0;
                                          const isBlockedWedPm = isBlockedSchoolSlot(
                                            day,
                                            period,
                                            config
                                          );
                                          const activeGrade = activeAssignment
                                            ? classGradeMap.get(activeAssignment.classId)
                                            : undefined;
                                          const sKey = slotKey(day, period);
                                          const isBusy =
                                            editingTeacher.unavailableSlots.includes(sKey);
                                          const fixedHere = editingFixedBySlotKey.get(sKey);
                                          const fixedColor = fixedHere
                                            ? getSubjectColor(fixedHere.subject)
                                            : null;
                                          const isBlockedForActive =
                                            !isBlockedWedPm &&
                                            !fixedHere &&
                                            isBlockedClassSlot(day, period, activeGrade, config);
                                          const blockedActiveLabel = isBlockedForActive
                                            ? getBlockedClassSlotLabel(
                                                day,
                                                period,
                                                activeGrade,
                                                config
                                              )
                                            : null;
                                          const otherCollision =
                                            !fixedHere && !isBlockedForActive && activeAssignment
                                              ? otherTeachersFixedMap.get(
                                                  `${activeAssignment.classId}|${day}|${period}`
                                                )
                                              : undefined;

                                          return (
                                            <td
                                              key={`${day}-${period}`}
                                              className={`p-1 text-center border-r border-slate-200 last:border-r-0 align-middle ${
                                                isBlockedWedPm
                                                  ? 'bg-slate-100/80'
                                                  : isBlockedForActive
                                                    ? 'bg-amber-50/60'
                                                    : ''
                                              }`}
                                            >
                                              {isMonP1 ? (
                                                <span className="text-[10px] text-slate-400 font-medium">
                                                  Chào Cờ
                                                </span>
                                              ) : isBlockedWedPm ? (
                                                <span className="text-[10px] text-slate-400 italic">
                                                  Nghỉ T4
                                                </span>
                                              ) : isBlockedForActive ? (
                                                <button
                                                  type="button"
                                                  onClick={() => handleToggleFixedSlot(day, period)}
                                                  title={`Lớp ${activeAssignment?.classId} (Khối ${activeGrade}) nghỉ để phụ đạo & bồi dưỡng HSG`}
                                                  className="w-full py-1.5 px-1 rounded text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200 truncate cursor-not-allowed"
                                                >
                                                  {blockedActiveLabel ?? 'PĐ/BD'}
                                                </button>
                                              ) : fixedHere && fixedColor ? (
                                                <div className="relative group">
                                                  <button
                                                    type="button"
                                                    onClick={() =>
                                                      handleToggleFixedSlot(day, period)
                                                    }
                                                    title={
                                                      activeAssignment &&
                                                      activeAssignment.id !== fixedHere.assignmentId
                                                        ? `Đang cố định ${fixedHere.classId} (${fixedHere.subject}). Bấm để đổi sang ${activeAssignment.classId} (${activeAssignment.subject}) hoặc bấm × để gỡ.`
                                                        : `Đang cố định ${fixedHere.classId} (${fixedHere.subject}). Bấm để gỡ tiết cố định.`
                                                    }
                                                    className={`w-full py-1 px-1.5 rounded border text-[11px] leading-tight transition-colors cursor-pointer ${fixedColor.bg} ${fixedColor.text} ${fixedColor.border}`}
                                                  >
                                                    <div className="flex items-center justify-center gap-0.5 font-bold font-mono">
                                                      <Pin className="w-2.5 h-2.5 shrink-0" />
                                                      <span className="truncate">
                                                        {fixedHere.classId}
                                                      </span>
                                                    </div>
                                                    <div className="text-[10px] truncate opacity-90">
                                                      {fixedHere.subject}
                                                    </div>
                                                  </button>
                                                  <button
                                                    type="button"
                                                    onClick={(e) => {
                                                      e.stopPropagation();
                                                      removeFixedSlot(day, period);
                                                    }}
                                                    title="Gỡ tiết cố định này"
                                                    aria-label="Gỡ tiết cố định"
                                                    className="opacity-0 group-hover:opacity-100 absolute -top-1 -right-1 w-4 h-4 rounded-full bg-slate-800 text-white flex items-center justify-center hover:bg-red-700 transition-opacity cursor-pointer"
                                                  >
                                                    <X className="w-2.5 h-2.5" />
                                                  </button>
                                                </div>
                                              ) : otherCollision ? (
                                                <button
                                                  type="button"
                                                  onClick={() => handleToggleFixedSlot(day, period)}
                                                  title={`Lớp ${activeAssignment?.classId} đã được GV ${otherCollision.shortName} cố định môn ${otherCollision.subject} ở ô này`}
                                                  className="w-full py-1.5 px-1 rounded text-[10px] font-medium bg-amber-50 text-amber-800 border border-amber-200 truncate cursor-not-allowed"
                                                >
                                                  Trùng {activeAssignment?.classId}
                                                </button>
                                              ) : isBusy ? (
                                                <button
                                                  type="button"
                                                  onClick={() => handleToggleFixedSlot(day, period)}
                                                  title="Ô này đang đánh dấu Bận. Bấm để bỏ Bận và cố định tiết dạy vào đây."
                                                  className="w-full py-1.5 rounded text-[11px] font-semibold bg-red-50/80 text-red-700 border border-red-200 hover:bg-indigo-50 hover:text-indigo-800 hover:border-indigo-300 inline-flex items-center justify-center gap-1 cursor-pointer transition-colors"
                                                >
                                                  <Ban className="w-3 h-3" />
                                                  Bận
                                                </button>
                                              ) : (
                                                <button
                                                  type="button"
                                                  onClick={() => handleToggleFixedSlot(day, period)}
                                                  title={
                                                    activeAssignment
                                                      ? `Cố định ${activeAssignment.classId} (${activeAssignment.subject}) vào ${DAY_LABELS[day]} ${PERIOD_LABELS[period]}`
                                                      : undefined
                                                  }
                                                  className="w-full py-1.5 rounded text-[11px] font-medium bg-slate-50 text-slate-400 border border-transparent hover:bg-indigo-50 hover:text-indigo-800 hover:border-indigo-200 cursor-pointer transition-colors"
                                                >
                                                  + Chọn
                                                </button>
                                              )}
                                            </td>
                                          );
                                        })}
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          );
                        })}
                      </div>

                      {/* Compact Summary of Pinned Slots */}
                      {(editingTeacher.fixedSlots?.length ?? 0) > 0 && (
                        <div className="bg-indigo-50/60 border border-indigo-200/80 rounded-md p-2.5 space-y-1.5">
                          <div className="text-[11px] font-semibold text-indigo-950">
                            Danh sách tiết cố định đã chọn ({editingTeacher.fixedSlots!.length}):
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {[...editingTeacher.fixedSlots!]
                              .sort((a, b) => a.day - b.day || a.period - b.period)
                              .map((fs) => (
                                <span
                                  key={`${fs.day}-${fs.period}`}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 bg-white border border-indigo-200 rounded text-[11px] text-indigo-950"
                                >
                                  <span className="font-semibold">
                                    {DAY_LABELS[fs.day]} · {PERIOD_LABELS[fs.period]}
                                  </span>
                                  <span className="text-slate-400">|</span>
                                  <span className="font-mono font-bold">{fs.classId}</span>
                                  <span>({fs.subject})</span>
                                  <button
                                    type="button"
                                    onClick={() => removeFixedSlot(fs.day, fs.period)}
                                    aria-label="Gỡ tiết cố định"
                                    className="ml-0.5 text-slate-400 hover:text-red-700 cursor-pointer"
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                </span>
                              ))}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Sticky Modal Footer */}
            <div className="shrink-0 px-5 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-2">
              <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                <span>
                  Tiết bận:{' '}
                  <strong className="font-mono text-slate-800">
                    {editingTeacher.unavailableSlots.length}
                  </strong>
                </span>
                <span>
                  Tiết cố định:{' '}
                  <strong className="font-mono text-indigo-800">
                    {editingTeacher.fixedSlots?.length ?? 0}
                  </strong>
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={closeModal}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-800 rounded-md hover:bg-blue-900 cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  Lưu &amp; cập nhật
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
