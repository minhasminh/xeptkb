import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CalendarDays,
  CheckCircle2,
  Download,
  FileDown,
  GraduationCap,
  Lock,
  Pin,
  Printer,
  RotateCcw,
  Search,
  Unlock,
  Users,
  LayoutGrid,
  Palette,
  Ban,
  Sun,
  Sunset,
  Wrench,
} from 'lucide-react';
import {
  AFTERNOON_PERIOD_META,
  ClassRoom,
  DAY_LABELS,
  findMergedGradeBlockedRuns,
  formatHomeroomShortUpper,
  getBlockedClassSlotLabel,
  getEffectiveTeacherMaxSessions,
  getOrderedTemplateHalves,
  getSubjectColor,
  isArtSubject,
  isBlockedClassSlot,
  isBlockedSchoolSlot,
  isMusicSubject,
  MORNING_PERIOD_META,
  PERIOD_LABELS,
  ScheduleConfig,
  ScheduleMetrics,
  slotKey,
  SUBJECT_LIST,
  Teacher,
  TimetableSlot,
  UnplacedUnit,
} from '../types/schedule';
import {
  analyzeAllTeacherGaps,
  cellKey,
  ConflictReport,
  previewDragConflict,
} from '../engine/conflicts';
import { formatRoleSummary } from '../utils/quota';
import {
  DEFAULT_STUDENT_NOTE,
  exportTimetableToPdf,
  PrintScope,
  StudentCardsPerPage,
} from '../utils/pdfPrint';

type ViewMode = 'by_class' | 'by_teacher' | 'by_day' | 'student_slips';
type ClassLayoutMode = 'official_template' | 'group_69' | 'group_78';
type SessionFilter = 'both' | 'morning' | 'afternoon';

interface DragPayload {
  classId: string;
  day: number;
  period: number;
}

interface TimetableViewProps {
  classes: ClassRoom[];
  teachers: Teacher[];
  slots: TimetableSlot[];
  config: ScheduleConfig;
  conflictReport: ConflictReport;
  metrics: ScheduleMetrics | null;
  unplaced: UnplacedUnit[];
  canUndo: boolean;
  isScheduleLocked: boolean;
  isSolving?: boolean;
  archiveCount: number;
  activeArchiveName?: string | null;
  onSwapCells: (
    src: { classId: string; day: number; period: number },
    tgt: { classId: string; day: number; period: number }
  ) => void;
  onAutoFixConflicts?: () => void;
  onToggleLockSlot: (slotId: string) => void;
  onUnlockAll: () => void;
  onToggleScheduleLock: () => void;
  onOpenArchive: () => void;
  onToggleSaturday: (enabled: boolean) => void;
  onToggleTeacherBusy: (teacherId: string, day: number, period: number) => void;
  onUndo: () => void;
  onExportExcel: () => void;
  onOpenPrint: (opts?: {
    scope?: PrintScope;
    studentClassId?: string;
    studentCardsPerPage?: StudentCardsPerPage;
    showTeacherName?: boolean;
    studentNote?: string;
  }) => void;
}

export const TimetableView: React.FC<TimetableViewProps> = ({
  classes,
  teachers,
  slots,
  config,
  conflictReport,
  metrics,
  unplaced,
  canUndo,
  isScheduleLocked,
  isSolving = false,
  archiveCount,
  activeArchiveName,
  onSwapCells,
  onAutoFixConflicts,
  onToggleLockSlot,
  onUnlockAll,
  onToggleScheduleLock,
  onOpenArchive,
  onToggleSaturday,
  onToggleTeacherBusy,
  onUndo,
  onExportExcel,
  onOpenPrint,
}) => {
  const [viewMode, setViewMode] = useState<ViewMode>('by_class');
  const [sessionFilter, setSessionFilter] = useState<SessionFilter>('both');
  const [classLayout, setClassLayout] = useState<ClassLayoutMode>('official_template');
  const [colorizeSubjects, setColorizeSubjects] = useState<boolean>(true);
  const [highlightTeacherId, setHighlightTeacherId] = useState<string>('');
  const [highlightSubject, setHighlightSubject] = useState<string>('');
  const [selectedDay, setSelectedDay] = useState<number>(0);

  // Student slip (per-class handout) state
  const [studentClassFilter, setStudentClassFilter] = useState<string>(classes[0]?.id ?? 'ALL');
  const [studentShowTeacher, setStudentShowTeacher] = useState<boolean>(true);
  const [studentCardsPerPage, setStudentCardsPerPage] = useState<StudentCardsPerPage>(4);
  const [studentNote, setStudentNote] = useState<string>(DEFAULT_STUDENT_NOTE);

  // Teacher view state
  const [selectedTeacherId, setSelectedTeacherId] = useState<string>(teachers[0]?.id ?? '');
  const [teacherSearch, setTeacherSearch] = useState<string>('');
  const [teacherSubView, setTeacherSubView] = useState<'single' | 'summary'>('single');

  // Drag & Drop + Click-to-swap state
  const [dragSource, setDragSource] = useState<DragPayload | null>(null);
  const [dragOverCell, setDragOverCell] = useState<DragPayload | null>(null);
  const [selectedCell, setSelectedCell] = useState<DragPayload | null>(null);
  const [toastWarning, setToastWarning] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Keep selectedTeacherId & studentClassFilter valid after Excel import or deletions
  useEffect(() => {
    if (teachers.length > 0 && !teachers.some((t) => t.id === selectedTeacherId)) {
      setSelectedTeacherId(teachers[0].id);
    }
  }, [teachers, selectedTeacherId]);

  useEffect(() => {
    if (
      studentClassFilter !== 'ALL' &&
      classes.length > 0 &&
      !classes.some((c) => c.id === studentClassFilter)
    ) {
      setStudentClassFilter(classes[0].id);
    }
  }, [classes, studentClassFilter]);

  const numDays = config.includeSaturday ? 6 : 5;
  const teacherMap = useMemo(() => new Map(teachers.map((t) => [t.id, t])), [teachers]);
  const classMap = useMemo(() => new Map(classes.map((c) => [c.id, c])), [classes]);

  // Fast cell lookup: `${classId}|${day}|${period}` -> TimetableSlot[]
  const cellLookup = useMemo(() => {
    const map = new Map<string, TimetableSlot[]>();
    for (const s of slots) {
      if (s.day >= numDays) continue;
      const k = cellKey(s.classId, s.day, s.period);
      const arr = map.get(k) ?? [];
      arr.push(s);
      map.set(k, arr);
    }
    return map;
  }, [slots, numDays]);

  const userLockedCount = useMemo(
    () => slots.filter((s) => s.locked && !s.isFlagSalute && !s.isFixed && s.day < numDays).length,
    [slots, numDays]
  );

  const teacherFixedCount = useMemo(
    () => slots.filter((s) => s.isFixed && !s.isFlagSalute && s.day < numDays).length,
    [slots, numDays]
  );

  const homeroomByClassId = useMemo(() => {
    const map = new Map<string, Teacher>();
    for (const t of teachers) {
      if (t.homeroomClassId) {
        map.set(t.homeroomClassId, t);
      }
    }
    return map;
  }, [teachers]);

  const group69 = useMemo(
    () => [
      ...classes.filter((c) => c.grade === 6),
      ...classes.filter((c) => c.grade === 9),
    ],
    [classes]
  );
  const group78 = useMemo(
    () => [
      ...classes.filter((c) => c.grade === 7),
      ...classes.filter((c) => c.grade === 8),
    ],
    [classes]
  );

  // Real-time drag-over conflict preview
  const dragPreview = useMemo(() => {
    if (!dragSource || !dragOverCell) return null;
    return previewDragConflict(
      slots,
      teachers,
      dragSource,
      dragOverCell,
      config.maxPeriodsPerDay,
      config.noWednesdayAfternoon ?? true,
      config.morningPeriods,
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
      config.teacherBothMorningAndAfternoon ?? true,
      config.gdtcMaxOnePerDaySpaced ?? true,
      config.noMusicArtOverlap ?? true,
      config.gdtcRequireDoublePeriod ?? false
    );
  }, [
    dragSource,
    dragOverCell,
    slots,
    teachers,
    classes,
    config.maxPeriodsPerDay,
    config.noWednesdayAfternoon,
    config.morningPeriods,
    config.minTeacherPeriodsPerSession,
    config.maxTeacherSessionsPerWeek,
    config.hdtnMaxOnePerDay,
    config.homeroomTeachMondayMorning,
    config.noGrade9FridayAfternoon,
    config.noGrade8FridayMorning,
    config.noItAfterPe,
    config.englishMaxOnePerSession,
    config.mathLitMaxTwoAdjacentPerSession,
    config.maxTeacherGapsPerWeek,
    config.teacherBothMorningAndAfternoon,
    config.gdtcMaxOnePerDaySpaced,
    config.noMusicArtOverlap,
    config.gdtcRequireDoublePeriod,
  ]);

  // Single-pass O(S) gap summary for all teachers
  const allTeacherGaps = useMemo(
    () => analyzeAllTeacherGaps(teachers, slots, numDays, config.morningPeriods),
    [teachers, slots, numDays, config.morningPeriods]
  );

  // Precompute conflict counts by type once per conflictReport update
  const conflictCountsByType = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of conflictReport.conflicts) {
      counts.set(c.type, (counts.get(c.type) ?? 0) + 1);
    }
    return counts;
  }, [conflictReport.conflicts]);

  // Precompute teacher session/day load distribution once per slots/config update
  const teacherLoadAudit = useMemo(() => {
    const minReq = config.minTeacherPeriodsPerSession ?? 2;
    let totalSess = 0;
    let threeSess = 0;
    let fourSess = 0;
    let sevenDays = 0;
    let overSevenDays = 0;
    const byT = new Map<string, number[]>();
    for (const s of slots) {
      if (!s.teacherId || s.isFlagSalute || s.day >= numDays) continue;
      let arr = byT.get(s.teacherId);
      if (!arr) {
        arr = Array(numDays * 2).fill(0);
        byT.set(s.teacherId, arr);
      }
      const idx = s.day * 2 + (s.period < config.morningPeriods ? 0 : 1);
      arr[idx]++;
    }
    for (const arr of byT.values()) {
      for (let d = 0; d < numDays; d++) {
        const mCnt = arr[d * 2];
        const aCnt = arr[d * 2 + 1];
        if (mCnt >= minReq) {
          totalSess++;
          if (mCnt === 3) threeSess++;
        }
        if (aCnt >= minReq) {
          totalSess++;
          if (aCnt === 3) threeSess++;
        }
        if (mCnt >= 4) fourSess++;
        if (aCnt >= 4) fourSess++;
        const dayTotal = mCnt + aCnt;
        if (dayTotal === 7) sevenDays++;
        else if (dayTotal > 7) overSevenDays++;
      }
    }
    return { totalSess, threeSess, fourSess, sevenDays, overSevenDays };
  }, [slots, numDays, config.morningPeriods, config.minTeacherPeriodsPerSession]);

  const totalGapsLive = useMemo(() => {
    let sum = 0;
    for (const g of allTeacherGaps.values()) sum += g.totalGaps;
    return sum;
  }, [allTeacherGaps]);

  const maxTeacherGapsLive = useMemo(() => {
    let maxG = 0;
    for (const g of allTeacherGaps.values()) {
      if (g.totalGaps > maxG) maxG = g.totalGaps;
    }
    return maxG;
  }, [allTeacherGaps]);

  const maxTeacherSessionsLive = useMemo(() => {
    let maxS = 0;
    for (const g of allTeacherGaps.values()) {
      if (g.teachingSessions > maxS) maxS = g.teachingSessions;
    }
    return maxS;
  }, [allTeacherGaps]);

  // Live audit of hard session (<=4) & daily (<=7) caps across all classes and teachers
  const limitAudit = useMemo(() => {
    const morningLimit = config.morningPeriods || 4;
    let maxSession = 0;
    let maxDay = 0;

    const classDayCounts = new Map<string, { m: number; a: number; teaching: number }>();
    const teacherDayCounts = new Map<string, { m: number; a: number }>();

    for (const s of slots) {
      if (s.day >= numDays) continue;
      const ck = `${s.classId}|${s.day}`;
      const cObj = classDayCounts.get(ck) ?? { m: 0, a: 0, teaching: 0 };
      if (s.period < morningLimit) cObj.m++;
      else cObj.a++;
      if (!s.isFlagSalute) cObj.teaching++;
      classDayCounts.set(ck, cObj);

      if (s.teacherId && !s.isFlagSalute) {
        const tk = `${s.teacherId}|${s.day}`;
        const tObj = teacherDayCounts.get(tk) ?? { m: 0, a: 0 };
        if (s.period < morningLimit) tObj.m++;
        else tObj.a++;
        teacherDayCounts.set(tk, tObj);
      }
    }

    for (const v of classDayCounts.values()) {
      maxSession = Math.max(maxSession, v.m, v.a);
      maxDay = Math.max(maxDay, v.teaching);
    }
    for (const v of teacherDayCounts.values()) {
      maxSession = Math.max(maxSession, v.m, v.a);
      maxDay = Math.max(maxDay, v.m + v.a);
    }

    return { maxSession, maxDay };
  }, [slots, numDays, config.morningPeriods]);

  const filteredTeachers = useMemo(() => {
    const q = teacherSearch.trim().toLowerCase();
    if (!q) return teachers;
    return teachers.filter(
      (t) =>
        t.id.toLowerCase().includes(q) ||
        t.fullName.toLowerCase().includes(q) ||
        t.shortName.toLowerCase().includes(q) ||
        t.department.toLowerCase().includes(q)
    );
  }, [teachers, teacherSearch]);

  const activeTeacher =
    teacherMap.get(selectedTeacherId) ?? teachers[0] ?? null;

  const showTempWarning = (msg: string) => {
    setToastWarning(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastWarning((prev) => (prev === msg ? null : prev));
      toastTimerRef.current = null;
    }, 4500);
  };

  const handleDragStart = (
    e: React.DragEvent,
    classId: string,
    day: number,
    period: number,
    slot?: TimetableSlot
  ) => {
    if (isScheduleLocked) {
      e.preventDefault();
      showTempWarning(
        "Thời khóa biểu đang được khóa cố định. Hãy bấm 'Mở khóa TKB' để kéo thả chỉnh sửa."
      );
      return;
    }
    if (!slot || slot.locked || slot.isFlagSalute) {
      e.preventDefault();
      return;
    }
    setDragSource({ classId, day, period });
    setSelectedCell(null);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', `${classId}|${day}|${period}`);
  };

  const handleDragOver = (
    e: React.DragEvent,
    classId: string,
    day: number,
    period: number
  ) => {
    e.preventDefault();
    if (
      dragOverCell?.classId !== classId ||
      dragOverCell?.day !== day ||
      dragOverCell?.period !== period
    ) {
      setDragOverCell({ classId, day, period });
    }
  };

  const handleDrop = (
    e: React.DragEvent,
    classId: string,
    day: number,
    period: number
  ) => {
    e.preventDefault();
    if (isScheduleLocked) {
      setDragSource(null);
      setDragOverCell(null);
      showTempWarning(
        "Thời khóa biểu đang được khóa cố định. Hãy bấm 'Mở khóa TKB' để chỉnh sửa."
      );
      return;
    }
    if (!dragSource) return;

    const preview = previewDragConflict(
      slots,
      teachers,
      dragSource,
      {
        classId,
        day,
        period,
      },
      config.maxPeriodsPerDay,
      config.noWednesdayAfternoon ?? true,
      config.morningPeriods,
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
      config.teacherBothMorningAndAfternoon ?? true,
      config.gdtcMaxOnePerDaySpaced ?? true,
      config.noMusicArtOverlap ?? true,
      config.gdtcRequireDoublePeriod ?? false
    );

    if (preview.blocked) {
      showTempWarning(preview.reasons[0] ?? 'Không thể di chuyển vào vị trí này.');
    } else if (
      dragSource.classId === classId &&
      dragSource.day === day &&
      dragSource.period === period
    ) {
      // no-op
    } else {
      onSwapCells(dragSource, { classId, day, period });
      if (preview.hasConflict) {
        showTempWarning(`Cảnh báo xung đột: ${preview.reasons.join(' ')}`);
      }
    }

    setDragSource(null);
    setDragOverCell(null);
  };

  const handleDragEnd = () => {
    setDragSource(null);
    setDragOverCell(null);
  };

  const handleCellClick = (
    classId: string,
    day: number,
    period: number,
    slot?: TimetableSlot
  ) => {
    if (day === 0 && period === 0) return;
    const clsGrade = classMap.get(classId)?.grade;
    if (isBlockedClassSlot(day, period, clsGrade, config)) return;
    if (isScheduleLocked) {
      if (slot && !slot.isFlagSalute) {
        showTempWarning(
          "Thời khóa biểu đang được khóa cố định. Hãy bấm 'Mở khóa TKB' để hoán đổi tiết."
        );
      }
      return;
    }

    if (!selectedCell) {
      if (!slot || slot.locked || slot.isFlagSalute) return;
      setSelectedCell({ classId, day, period });
      return;
    }

    if (
      selectedCell.classId === classId &&
      selectedCell.day === day &&
      selectedCell.period === period
    ) {
      setSelectedCell(null);
      return;
    }

    const preview = previewDragConflict(
      slots,
      teachers,
      selectedCell,
      {
        classId,
        day,
        period,
      },
      config.maxPeriodsPerDay,
      config.noWednesdayAfternoon ?? true,
      config.morningPeriods,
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
      config.teacherBothMorningAndAfternoon ?? true,
      config.gdtcMaxOnePerDaySpaced ?? true,
      config.noMusicArtOverlap ?? true,
      config.gdtcRequireDoublePeriod ?? false
    );

    if (preview.blocked) {
      showTempWarning(preview.reasons[0] ?? 'Không thể hoán đổi vị trí này.');
      setSelectedCell(null);
      return;
    }

    onSwapCells(selectedCell, { classId, day, period });
    if (preview.hasConflict) {
      showTempWarning(`Cảnh báo xung đột: ${preview.reasons.join(' ')}`);
    }
    setSelectedCell(null);
  };

  // Render a single class timetable cell (used in both By Class & By Day views)
  const renderGridCell = (
    classId: string,
    day: number,
    period: number,
    compact = false,
    extraBorderClass = ''
  ) => {
    const ck = cellKey(classId, day, period);
    const cellSlots = cellLookup.get(ck) ?? [];
    const slot = cellSlots[0];
    const conflictsHere = conflictReport.byCellKey.get(ck) ?? [];
    const hasConflict = conflictsHere.length > 0;

    const isDraggingSource =
      dragSource?.classId === classId &&
      dragSource?.day === day &&
      dragSource?.period === period;

    const isDragTarget =
      dragOverCell?.classId === classId &&
      dragOverCell?.day === day &&
      dragOverCell?.period === period;

    const isSelected =
      selectedCell?.classId === classId &&
      selectedCell?.day === day &&
      selectedCell?.period === period;

    const clsGrade = classMap.get(classId)?.grade;
    const isBlockedSlot = isBlockedClassSlot(day, period, clsGrade, config);
    const blockedLabel = getBlockedClassSlotLabel(day, period, clsGrade, config);
    const isGradeBlockedFri = isBlockedSlot && !isBlockedSchoolSlot(day, period, config);

    const isHighlightedTeacher =
      Boolean(highlightTeacherId) && slot?.teacherId === highlightTeacherId;
    const isHighlightedSubject =
      Boolean(highlightSubject) && slot?.subject === highlightSubject;
    const isHighlighted = isHighlightedTeacher || isHighlightedSubject;

    const hasActiveFilter = Boolean(highlightTeacherId) || Boolean(highlightSubject);
    const isDimmed =
      hasActiveFilter &&
      Boolean(slot) &&
      !(
        (highlightTeacherId && slot?.teacherId === highlightTeacherId) ||
        (highlightSubject && slot?.subject === highlightSubject)
      );

    const teacher = slot?.teacherId ? teacherMap.get(slot.teacherId) : undefined;
    const subjColor = slot ? getSubjectColor(slot.subject) : null;

    let bgClass = 'bg-white';
    if (isBlockedSlot && !slot) {
      bgClass = isGradeBlockedFri ? 'bg-amber-50/75' : 'bg-slate-100/90';
    } else if (slot?.isFlagSalute) {
      bgClass = colorizeSubjects ? 'bg-indigo-100' : 'bg-indigo-50/90';
    } else if (hasConflict) {
      bgClass = 'bg-red-100';
    } else if (isDragTarget && dragPreview) {
      bgClass = dragPreview.hasConflict ? 'bg-red-100' : 'bg-blue-50';
    } else if (isHighlightedTeacher) {
      bgClass = 'bg-blue-100/95';
    } else if (slot && colorizeSubjects && subjColor) {
      bgClass = subjColor.bg;
    } else if (!slot) {
      bgClass = 'bg-slate-50/60';
    }

    let ringClass = '';
    if (isDragTarget && dragPreview) {
      ringClass = dragPreview.hasConflict
        ? 'ring-2 ring-inset ring-red-600 z-10'
        : 'ring-2 ring-inset ring-blue-600 z-10';
    } else if (hasConflict) {
      ringClass = 'ring-2 ring-inset ring-red-500';
    } else if (isSelected) {
      ringClass = 'ring-2 ring-inset ring-blue-700 bg-blue-50';
    } else if (isHighlighted) {
      ringClass = isHighlightedSubject
        ? 'ring-2 ring-inset ring-slate-900 z-10'
        : 'ring-2 ring-inset ring-blue-600 z-10';
    }

    const canDrag = Boolean(!isScheduleLocked && slot && !slot.locked && !slot.isFlagSalute);
    const titleTooltip = hasConflict
      ? conflictsHere.map((c) => c.message).join('\n')
      : isBlockedSlot && !slot
        ? isGradeBlockedFri
          ? clsGrade === 9
            ? 'Chiều Thứ 6 nghỉ học chính khóa Khối 9 (dành cho phụ đạo & bồi dưỡng HSG)'
            : 'Sáng Thứ 6 nghỉ học chính khóa Khối 8 (dành cho phụ đạo & bồi dưỡng HSG)'
          : 'Chiều Thứ 4 không dạy theo quy định của trường'
        : slot
          ? slot.isFlagSalute
            ? 'Tiết 1 Thứ 2 cố định Chào Cờ toàn trường'
            : `${slot.subject} — ${teacher ? `${teacher.fullName} (${teacher.id})` : ''}${
                isScheduleLocked
                  ? ' [TKB đang khóa cố định]'
                  : slot.locked
                    ? ' [Đã khóa]'
                    : ' — Kéo thả hoặc bấm để hoán đổi'
              }`
          : isScheduleLocked
            ? 'Tiết trống (X) — TKB đang khóa cố định'
            : 'Tiết trống cuối buổi (X) — Có thể thả tiết vào đây';

    return (
      <td
        key={ck}
        draggable={canDrag}
        onDragStart={(e) => handleDragStart(e, classId, day, period, slot)}
        onDragOver={(e) => handleDragOver(e, classId, day, period)}
        onDrop={(e) => handleDrop(e, classId, day, period)}
        onDragEnd={handleDragEnd}
        onClick={() => handleCellClick(classId, day, period, slot)}
        title={titleTooltip}
        className={`group relative border-b border-r border-slate-200 align-middle transition-colors duration-100 select-none ${
          compact ? 'px-1.5 py-1.5 h-[48px]' : 'px-2 py-1.5 h-[52px]'
        } ${bgClass} ${ringClass} ${extraBorderClass} ${
          isBlockedSlot && !slot
            ? 'cursor-not-allowed'
            : canDrag
              ? 'cursor-grab active:cursor-grabbing'
              : slot || isScheduleLocked
                ? 'cursor-default'
                : 'cursor-pointer'
        } ${isDraggingSource ? 'opacity-40' : ''} ${isDimmed ? 'opacity-25' : ''}`}
      >
        {slot ? (
          <div className="flex flex-col justify-center min-w-0 leading-tight">
            <div className={slot.locked || slot.isFlagSalute ? 'pr-3.5 min-w-0' : 'min-w-0'}>
              <span
                className={`block truncate font-semibold ${compact ? 'text-[12px]' : 'text-[12.5px]'} ${
                  hasConflict
                    ? 'text-red-900'
                    : slot.isFlagSalute
                      ? 'text-indigo-950'
                      : colorizeSubjects && subjColor
                        ? subjColor.text
                        : 'text-slate-900'
                }`}
              >
                {slot.subject}
              </span>
            </div>

            {/* Lock / Pin / Flag Affordance positioned cleanly at top-right without consuming horizontal text space */}
            {slot.isFlagSalute ? (
              <Lock className="w-2.5 h-2.5 text-indigo-500 absolute top-1 right-1 pointer-events-none" />
            ) : slot.isFixed ? (
              <span
                title="Tiết dạy cố định của giáo viên (chỉnh sửa tại mục Giáo viên & Tiết bận)"
                className="absolute top-0.5 right-0.5 p-0.5 rounded bg-indigo-100/95 text-indigo-800 pointer-events-auto"
              >
                <Pin className="w-2.5 h-2.5" />
              </span>
            ) : !isScheduleLocked ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleLockSlot(slot.id);
                }}
                title={slot.locked ? 'Mở khóa tiết này' : 'Khóa cố định tiết này'}
                className={`absolute top-0.5 right-0.5 p-0.5 rounded transition-opacity ${
                  slot.locked
                    ? 'opacity-100 text-amber-800 bg-amber-100/95 hover:bg-amber-200'
                    : 'opacity-0 group-hover:opacity-100 text-slate-600 hover:text-slate-900 bg-white/85 shadow-xs'
                }`}
              >
                {slot.locked ? (
                  <Lock className="w-2.5 h-2.5" />
                ) : (
                  <Unlock className="w-2.5 h-2.5" />
                )}
              </button>
            ) : slot.locked ? (
              <Lock className="w-2.5 h-2.5 text-amber-700 absolute top-1 right-1 pointer-events-none" />
            ) : null}

            {!slot.isFlagSalute && (
              <div className="flex items-center justify-between gap-1 mt-0.5">
                <span
                  className={`truncate text-[11px] ${
                    hasConflict ? 'text-red-800 font-medium' : 'text-slate-700'
                  }`}
                >
                  {teacher?.shortName ?? slot.teacherId}
                </span>
                {hasConflict && (
                  <AlertTriangle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                )}
              </div>
            )}

            {cellSlots.length > 1 && (
              <div className="text-[10px] font-semibold text-red-700 mt-0.5 truncate">
                + {cellSlots.length - 1} tiết trùng
              </div>
            )}
          </div>
        ) : isBlockedSlot ? (
          <div className="flex items-center justify-center h-full">
            <span
              className={`text-[10px] font-semibold italic truncate ${
                isGradeBlockedFri ? 'text-amber-800/90' : 'text-slate-400 font-medium'
              }`}
            >
              {isGradeBlockedFri ? blockedLabel ?? 'PĐ/BD' : 'Nghỉ'}
            </span>
          </div>
        ) : (
          <div className="flex items-center justify-center h-full">
            <span className="font-mono text-xs font-medium text-slate-400">X</span>
          </div>
        )}
      </td>
    );
  };

  // Render Official School Template Table (TH&THCS Nguyễn Đình Anh format: Sáng / Chiều)
  const renderOfficialSessionTable = (
    session: 'morning' | 'afternoon',
    singleGroupClasses?: ClassRoom[]
  ) => {
    const sessionMeta = session === 'morning' ? MORNING_PERIOD_META : AFTERNOON_PERIOD_META;
    const isAfternoon = session === 'afternoon';
    const sessionTag = isAfternoon ? 'THỜI KHÓA BIỂU (CHIỀU)' : 'THỜI KHÓA BIỂU (SÁNG)';

    const halves = singleGroupClasses
      ? { left: singleGroupClasses, right: [] as ClassRoom[] }
      : getOrderedTemplateHalves(classes, session);
    const hasTwoHalves = halves.right.length > 0;
    const orderedClasses = [...halves.left, ...halves.right];
    const rightStartIdx = halves.left.length;

    const noWedPm = config.noWednesdayAfternoon ?? true;
    const hasAnyWedPmSlot =
      isAfternoon &&
      orderedClasses.some((cls) =>
        sessionMeta.some((meta) => (cellLookup.get(cellKey(cls.id, 2, meta.index))?.length ?? 0) > 0)
      );
    const showMergedWedPm = isAfternoon && noWedPm && !hasAnyWedPmSlot;

    return (
      <section className="space-y-1.5">
        <div className="bg-white border border-slate-300 rounded-lg overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table
              className={`w-full border-collapse table-fixed ${
                hasTwoHalves ? 'min-w-[1160px]' : 'min-w-[640px]'
              }`}
            >
              <colgroup>
                <col className="w-[26px]" />
                <col className="w-[24px]" />
                {orderedClasses.map((cls) => (
                  <col key={`col-${cls.id}`} />
                ))}
              </colgroup>
              <thead>
                {/* Official Top School Banner Row (repeated over left & right 6-class halves) */}
                <tr className="bg-white border-b-2 border-slate-800">
                  <th
                    colSpan={2}
                    className={`py-1.5 px-0.5 border-r border-slate-800 text-center text-[9.5px] font-bold uppercase tracking-tight whitespace-nowrap ${
                      isAfternoon ? 'bg-amber-50/70 text-amber-950' : 'bg-blue-50/70 text-blue-950'
                    }`}
                  >
                    {isAfternoon ? 'CHIỀU' : 'SÁNG'}
                  </th>
                  <th
                    colSpan={halves.left.length}
                    className="py-2 px-3 border-r border-slate-800 bg-white"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-slate-950">
                      <span className="truncate">TRƯỜNG TH&amp;THCS NGUYỄN ĐÌNH ANH</span>
                      <span className="whitespace-nowrap">{sessionTag}</span>
                      <span className="whitespace-nowrap font-semibold text-slate-800">
                        {config.effectiveDate}
                      </span>
                    </div>
                  </th>
                  {hasTwoHalves && (
                    <th
                      colSpan={halves.right.length}
                      className="py-2 px-3 border-l-2 border-l-slate-900 bg-white"
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-slate-950">
                        <span className="truncate">TRƯỜNG TH&amp;THCS NGUYỄN ĐÌNH ANH</span>
                        <span className="whitespace-nowrap">{sessionTag}</span>
                        <span className="whitespace-nowrap font-semibold text-slate-800">
                          {config.effectiveDate}
                        </span>
                      </div>
                    </th>
                  )}
                </tr>

                {/* Column Header Row: THỨ | TIẾT | Class Columns */}
                <tr className="bg-slate-100 border-b-2 border-slate-800 text-slate-900">
                  <th className="py-1.5 px-0 text-center text-[9px] font-bold uppercase border-r border-slate-400 leading-none">
                    Thứ
                  </th>
                  <th className="py-1.5 px-0 text-center text-[9px] font-bold uppercase border-r border-slate-800 leading-none">
                    Tiết
                  </th>
                  {orderedClasses.map((cls, cIdx) => {
                    const isSplitCol = hasTwoHalves && cIdx === rightStartIdx;
                    return (
                      <th
                        key={cls.id}
                        className={`py-1.5 px-1 text-center text-xs font-bold text-slate-950 border-r border-slate-300 last:border-r-0 ${
                          isSplitCol ? 'border-l-2 border-l-slate-900' : ''
                        }`}
                      >
                        {cls.name}
                      </th>
                    );
                  })}
                </tr>
              </thead>

              <tbody>
                {/* Teaching Days (Thứ 2 – Thứ 6, or Thứ 2 – Thứ 7 if Saturday enabled) */}
                {Array.from({ length: numDays }, (_, day) => {
                  const sessionPeriodIndices = sessionMeta.map((m) => m.index);
                  const isWedPmMergedDay = showMergedWedPm && day === 2;
                  const mergedPdRuns = isWedPmMergedDay
                    ? []
                    : findMergedGradeBlockedRuns(
                        orderedClasses,
                        hasTwoHalves ? rightStartIdx : -1,
                        day,
                        sessionPeriodIndices,
                        config,
                        (cId, d, p) => (cellLookup.get(cellKey(cId, d, p))?.length ?? 0) > 0
                      );
                  const pdRunByStart = new Map(mergedPdRuns.map((r) => [r.startIdx, r]));
                  const pdCoveredCols = new Set<number>();
                  for (const run of mergedPdRuns) {
                    for (let c = run.startIdx; c <= run.endIdx; c++) pdCoveredCols.add(c);
                  }

                  return sessionMeta.map((meta, idx) => {
                    const period = meta.index;
                    const isLastOfDay = idx === sessionMeta.length - 1;
                    const dayDividerClass = isLastOfDay
                      ? 'border-b-2 border-b-slate-700'
                      : '';
                    const isWedPmMergedRow = isWedPmMergedDay;

                    return (
                      <tr key={`${day}-${period}`}>
                        {idx === 0 && (
                          <td
                            rowSpan={sessionMeta.length}
                            className={`border-r border-r-slate-400 border-b-2 border-b-slate-700 text-center align-middle font-bold text-xs text-slate-900 ${
                              isAfternoon ? 'bg-amber-50/40' : 'bg-slate-50'
                            }`}
                          >
                            {day + 2}
                          </td>
                        )}
                        <td
                          title={`${DAY_LABELS[day]} · ${meta.fullLabel}`}
                          className={`border-r border-r-slate-800 border-b border-b-slate-200 text-center font-mono text-[11px] font-semibold tabular-nums ${
                            isAfternoon
                              ? 'bg-amber-50/20 text-amber-950'
                              : 'bg-slate-50/60 text-slate-700'
                          } ${dayDividerClass}`}
                        >
                          {meta.sessionPeriod}
                        </td>

                        {isWedPmMergedRow ? (
                          idx === 0 ? (
                            <>
                              <td
                                rowSpan={sessionMeta.length}
                                colSpan={halves.left.length}
                                className="bg-slate-100/80 border-b-2 border-b-slate-700 border-r border-slate-300 text-center align-middle px-3 py-2"
                              >
                                <span className="text-xs font-bold tracking-wide text-slate-500 uppercase">
                                  NGHỈ DẠY CHIỀU THỨ TƯ
                                </span>
                              </td>
                              {hasTwoHalves && (
                                <td
                                  rowSpan={sessionMeta.length}
                                  colSpan={halves.right.length}
                                  className="bg-slate-100/80 border-b-2 border-b-slate-700 border-l-2 border-l-slate-900 text-center align-middle px-3 py-2"
                                >
                                  <span className="text-xs font-bold tracking-wide text-slate-500 uppercase">
                                    NGHỈ DẠY CHIỀU THỨ TƯ
                                  </span>
                                </td>
                              )}
                            </>
                          ) : null
                        ) : (
                          orderedClasses.map((cls, cIdx) => {
                            if (pdCoveredCols.has(cIdx)) {
                              const run = pdRunByStart.get(cIdx);
                              if (idx === 0 && run) {
                                const isSplitCol = hasTwoHalves && cIdx === rightStartIdx;
                                return (
                                  <td
                                    key={`pdbd-${day}-${run.grade}-${cIdx}`}
                                    rowSpan={sessionMeta.length}
                                    colSpan={run.endIdx - run.startIdx + 1}
                                    title={`${run.title} (${run.subtitle})`}
                                    className={`bg-amber-50/90 border-b-2 border-b-slate-700 border-r border-slate-300 last:border-r-0 text-center align-middle p-2 select-none ${
                                      isSplitCol ? 'border-l-2 border-l-slate-900' : ''
                                    }`}
                                  >
                                    <div className="h-full min-h-[140px] flex flex-col items-center justify-center gap-1 rounded-md border-2 border-amber-400/90 bg-amber-100/60 px-2.5 py-2 shadow-2xs">
                                      <span className="text-[11px] font-extrabold tracking-wide text-amber-950 uppercase leading-snug">
                                        {run.title}
                                      </span>
                                      <span className="text-[10px] font-medium italic text-amber-800">
                                        {run.subtitle}
                                      </span>
                                    </div>
                                  </td>
                                );
                              }
                              return null;
                            }

                            const isSplitCol = hasTwoHalves && cIdx === rightStartIdx;
                            const extraClass = `${dayDividerClass} ${
                              isSplitCol ? 'border-l-2 border-l-slate-900' : ''
                            }`.trim();
                            return renderGridCell(cls.id, day, period, true, extraClass);
                          })
                        )}
                      </tr>
                    );
                  });
                })}

                {/* Official Saturday (Thứ 7) Activities Banner Row when Saturday classes are OFF */}
                {!config.includeSaturday &&
                  [1, 2, 3, 4].map((pNum, idx) => (
                    <tr key={`sat-banner-${pNum}`}>
                      {idx === 0 && (
                        <td
                          rowSpan={4}
                          className="border-r border-r-slate-400 border-b-2 border-b-slate-800 text-center align-middle font-bold text-xs text-slate-900 bg-slate-50"
                        >
                          7
                        </td>
                      )}
                      <td
                        className={`border-r border-r-slate-800 text-center font-mono text-[10px] text-slate-600 bg-slate-50/50 py-0.5 ${
                          idx === 3 ? 'border-b-2 border-b-slate-800' : 'border-b border-b-slate-200'
                        }`}
                      >
                        {pNum}
                      </td>
                      {idx === 0 && (
                        <>
                          <td
                            rowSpan={4}
                            colSpan={halves.left.length}
                            className="bg-white text-center align-middle px-3 py-2 border-r border-slate-300 border-b-2 border-b-slate-800"
                          >
                            <span className="text-xs font-bold text-slate-900 tracking-wide">
                              BỒI DƯỠNG HỌC SINH GIỎI, SINH HOẠT CÁC CLB - CÁC HOẠT ĐỘNG KHÁC
                            </span>
                          </td>
                          {hasTwoHalves && (
                            <td
                              rowSpan={4}
                              colSpan={halves.right.length}
                              className="bg-white text-center align-middle px-3 py-2 border-l-2 border-l-slate-900 border-b-2 border-b-slate-800"
                            >
                              <span className="text-xs font-bold text-slate-900 tracking-wide">
                                BỒI DƯỠNG HỌC SINH GIỎI, SINH HOẠT CÁC CLB - CÁC HOẠT ĐỘNG KHÁC
                              </span>
                            </td>
                          )}
                        </>
                      )}
                    </tr>
                  ))}

                {/* Official GVCN Row at the very bottom of both Morning & Afternoon timetables */}
                <tr
                  className={`border-t-2 border-t-slate-800 ${
                    isAfternoon ? 'bg-amber-50/70' : 'bg-blue-50/60'
                  }`}
                >
                  <td
                    colSpan={2}
                    className={`py-2 px-1 text-center text-[10.5px] font-extrabold uppercase tracking-tight border-r border-r-slate-800 ${
                      isAfternoon ? 'bg-amber-100/80 text-amber-950' : 'bg-blue-100/80 text-blue-950'
                    }`}
                  >
                    GVCN
                  </td>
                  {orderedClasses.map((cls, cIdx) => {
                    const isSplitCol = hasTwoHalves && cIdx === rightStartIdx;
                    const hrTeacher = homeroomByClassId.get(cls.id);
                    return (
                      <td
                        key={`gvcn-${cls.id}`}
                        title={
                          hrTeacher
                            ? `GVCN lớp ${cls.name}: ${hrTeacher.fullName} (${hrTeacher.id})`
                            : `Chưa phân công GVCN lớp ${cls.name}`
                        }
                        className={`py-1.5 px-1 text-center align-middle border-r border-slate-300 last:border-r-0 ${
                          isSplitCol ? 'border-l-2 border-l-slate-900' : ''
                        }`}
                      >
                        <div className="flex flex-col items-center justify-center leading-tight gap-0.5">
                          <span className="text-[9px] font-bold text-slate-500 uppercase">
                            Lớp {cls.name}
                          </span>
                          <span className="text-[10.5px] font-bold text-slate-950 whitespace-normal break-words">
                            {hrTeacher ? hrTeacher.fullName : '—'}
                          </span>
                        </div>
                      </td>
                    );
                  })}
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {/* Official Italic Footer Contact Note */}
        <p className="text-[11.5px] italic font-semibold text-slate-700 pl-2">
          Nếu có vướng mắc gì về TKB, xin vui lòng liên hệ BGH để được giải quyết.
        </p>
      </section>
    );
  };

  return (
    <div className="space-y-4">
      {/* Control Toolbar */}
      <div className="bg-white border border-slate-200 rounded-lg p-3 flex flex-wrap items-center justify-between gap-3">
        {/* View Mode Segmented Switch */}
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
          <button
            type="button"
            onClick={() => setViewMode('by_class')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              viewMode === 'by_class'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            Theo Lớp
          </button>
          <button
            type="button"
            onClick={() => setViewMode('by_teacher')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              viewMode === 'by_teacher'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            Theo Giáo viên
          </button>
          <button
            type="button"
            onClick={() => setViewMode('by_day')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              viewMode === 'by_day'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <CalendarDays className="w-3.5 h-3.5" />
            Theo Ngày
          </button>
          <button
            type="button"
            onClick={() => setViewMode('student_slips')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              viewMode === 'student_slips'
                ? 'bg-white text-blue-900 shadow-xs font-semibold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <GraduationCap className="w-3.5 h-3.5" />
            Phiếu học sinh
          </button>
        </div>

        {/* Session Filter (Cả 2 buổi / Buổi Sáng / Buổi Chiều) */}
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {(
            [
              ['both', 'Cả 2 buổi'],
              ['morning', 'Buổi Sáng'],
              ['afternoon', 'Buổi Chiều'],
            ] as [SessionFilter, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setSessionFilter(key)}
              className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                sessionFilter === key
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Secondary Workspace Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Highlight Teacher Filter (for Class & Day views) */}
          {(viewMode === 'by_class' || viewMode === 'by_day') && (
            <select
              value={highlightTeacherId}
              onChange={(e) => setHighlightTeacherId(e.target.value)}
              aria-label="Làm nổi bật lịch giáo viên"
              className="h-8 px-2.5 text-xs bg-white border border-slate-200 rounded-md text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            >
              <option value="">Đánh dấu GV: Tất cả</option>
              {teachers.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.id} · {t.shortName} ({t.fullName})
                </option>
              ))}
            </select>
          )}

          {/* Saturday Toggle */}
          <label className="inline-flex items-center gap-2 h-8 px-2.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-md cursor-pointer select-none whitespace-nowrap shrink-0">
            <input
              type="checkbox"
              checked={config.includeSaturday}
              onChange={(e) => onToggleSaturday(e.target.checked)}
              className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
            />
            Bật Thứ 7
          </label>

          {/* Subject Color Toggle */}
          {viewMode !== 'by_teacher' && (
            <button
              type="button"
              onClick={() => setColorizeSubjects((v) => !v)}
              className={`inline-flex items-center gap-1.5 h-8 px-2.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                colorizeSubjects
                  ? 'bg-blue-50 border-blue-200 text-blue-800'
                  : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
              }`}
            >
              <Palette className="w-3.5 h-3.5" />
              Màu môn
            </button>
          )}

          {canUndo && (
            <button
              type="button"
              onClick={onUndo}
              className="inline-flex items-center gap-1.5 h-8 px-2.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Hoàn tác
            </button>
          )}

          {userLockedCount > 0 && !isScheduleLocked && (
            <button
              type="button"
              onClick={onUnlockAll}
              className="inline-flex items-center gap-1.5 h-8 px-2.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-md hover:bg-amber-100 transition-colors whitespace-nowrap shrink-0"
            >
              <Unlock className="w-3.5 h-3.5" />
              Mở khóa tiết ({userLockedCount})
            </button>
          )}

          {/* Global Schedule Lock / Unlock */}
          <button
            type="button"
            onClick={onToggleScheduleLock}
            title={
              isScheduleLocked
                ? 'Mở khóa Thời khóa biểu để tiếp tục chỉnh sửa hoặc xếp tự động'
                : 'Khóa cố định toàn bộ Thời khóa biểu hiện tại'
            }
            className={`inline-flex items-center gap-1.5 h-8 px-3 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              isScheduleLocked
                ? 'bg-amber-100 border-amber-300 text-amber-950 hover:bg-amber-200'
                : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-50'
            }`}
          >
            {isScheduleLocked ? (
              <>
                <Unlock className="w-3.5 h-3.5 text-amber-800" />
                Mở khóa TKB
              </>
            ) : (
              <>
                <Lock className="w-3.5 h-3.5 text-slate-600" />
                Khóa TKB
              </>
            )}
          </button>

          {/* Archive / Saved Snapshots */}
          <button
            type="button"
            onClick={onOpenArchive}
            title="Lưu phiên bản hiện tại hoặc mở lại các Thời khóa biểu đã lưu trữ"
            className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-blue-900 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Archive className="w-3.5 h-3.5 text-blue-700" />
            Lưu trữ TKB{archiveCount > 0 ? ` (${archiveCount})` : ''}
          </button>

          <button
            type="button"
            onClick={onExportExcel}
            className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Xuất Excel
          </button>

          <button
            type="button"
            onClick={() =>
              viewMode === 'student_slips'
                ? onOpenPrint({
                    scope: 'student_slips',
                    studentClassId: studentClassFilter,
                    studentCardsPerPage,
                    showTeacherName: studentShowTeacher,
                    studentNote,
                  })
                : onOpenPrint()
            }
            className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Printer className="w-3.5 h-3.5" />
            In TKB
          </button>
        </div>
      </div>

      {/* Global Lock Status Banner */}
      {isScheduleLocked && (
        <div className="bg-amber-50 border border-amber-300 rounded-lg px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-950">
          <div className="flex items-center gap-2 min-w-0">
            <Lock className="w-4 h-4 text-amber-700 shrink-0" />
            <span>
              <strong>Thời khóa biểu đang được KHÓA CỐ ĐỊNH</strong>
              {activeArchiveName ? (
                <>
                  {' '}
                  · Bản lưu: <strong>{activeArchiveName}</strong>
                </>
              ) : null}{' '}
              — Đã tạm khóa kéo thả, hoán đổi và xếp tự động để bảo vệ dữ liệu.
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenArchive}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-amber-900 bg-white border border-amber-300 rounded-md hover:bg-amber-100 cursor-pointer"
            >
              <Archive className="w-3.5 h-3.5" />
              Kho lưu trữ ({archiveCount})
            </button>
            <button
              type="button"
              onClick={onToggleScheduleLock}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-amber-700 rounded-md hover:bg-amber-800 cursor-pointer"
            >
              <Unlock className="w-3.5 h-3.5" />
              Mở khóa TKB
            </button>
          </div>
        </div>
      )}

      {/* Quiet Typographic Summary Line (Zero-Pill Discipline) */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-1 text-xs text-slate-600">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
          <span>
            Đã xếp:{' '}
            <strong className="font-mono font-semibold text-slate-900">
              {metrics ? `${metrics.totalPlaced}/${metrics.totalRequired}` : slots.length}
            </strong>{' '}
            tiết
          </span>
          <span aria-hidden="true" className="text-slate-300">
            ·
          </span>
          <span>
            Tối đa/buổi:{' '}
            <strong
              className={`font-mono font-semibold ${
                limitAudit.maxSession <= 4 ? 'text-emerald-700' : 'text-red-700'
              }`}
            >
              {limitAudit.maxSession}/4
            </strong>
          </span>
          <span aria-hidden="true" className="text-slate-300">
            ·
          </span>
          <span>
            Tối đa/ngày:{' '}
            <strong
              className={`font-mono font-semibold ${
                limitAudit.maxDay <= (config.maxPeriodsPerDay ?? 8)
                  ? 'text-emerald-700'
                  : 'text-red-700'
              }`}
            >
              {limitAudit.maxDay}/{config.maxPeriodsPerDay ?? 8}
              {(config.maxPeriodsPerDay ?? 8) === 8 &&
              (config.preferMaxSevenPeriodsPerDay ?? true) &&
              limitAudit.maxDay <= 7
                ? ' (100% ≤ 7t)'
                : ''}
            </strong>
          </span>
          <span aria-hidden="true" className="text-slate-300">
            ·
          </span>
          <span>
            Lủng tiết GV toàn trường:{' '}
            {(() => {
              const maxGapCap = config.maxTeacherGapsPerWeek ?? 2;
              const gapViolCount = conflictCountsByType.get('teacher_max_gaps_exceeded') ?? 0;
              const capOk = maxGapCap === 0 || gapViolCount === 0;
              return (
                <strong
                  className={`font-mono font-semibold ${
                    !capOk
                      ? 'text-red-700'
                      : totalGapsLive === 0
                        ? 'text-emerald-700'
                        : totalGapsLive <= 8
                          ? 'text-emerald-700'
                          : 'text-amber-700'
                  }`}
                >
                  {totalGapsLive}
                  {maxGapCap > 0
                    ? capOk
                      ? ` (≤ ${maxTeacherGapsLive}/${maxGapCap}t/GV · Đạt)`
                      : ` (${gapViolCount} GV > ${maxGapCap}t)`
                    : ''}
                </strong>
              );
            })()}
          </span>
          {metrics && (
            <>
              <span aria-hidden="true" className="text-slate-300">
                ·
              </span>
              <span>
                Tiết đôi đạt:{' '}
                <strong className="font-mono font-semibold text-slate-900">
                  {metrics.doublePeriodsSatisfied}/{metrics.doublePeriodsRequested}
                </strong>
              </span>
            </>
          )}
          <span aria-hidden="true" className="text-slate-300">
            ·
          </span>
          <span>
            Tiết đã khóa:{' '}
            <strong className="font-mono font-semibold text-slate-900">
              {userLockedCount}
            </strong>
          </span>
          {teacherFixedCount > 0 && (
            <>
              <span aria-hidden="true" className="text-slate-300">
                ·
              </span>
              <span>
                Tiết cố định GV:{' '}
                <strong className="font-mono font-semibold text-indigo-800">
                  {teacherFixedCount}
                </strong>
              </span>
            </>
          )}
          {(config.noWednesdayAfternoon ?? true) && (
            <>
              <span aria-hidden="true" className="text-slate-300">
                ·
              </span>
              <span className="font-medium text-slate-700">Nghỉ Chiều Thứ 4</span>
            </>
          )}
          {(config.noGrade9FridayAfternoon ?? true) && (
            <>
              <span aria-hidden="true" className="text-slate-300">
                ·
              </span>
              <span className="font-medium text-amber-800">Nghỉ Chiều T6 (K9)</span>
            </>
          )}
          {(config.noGrade8FridayMorning ?? true) && (
            <>
              <span aria-hidden="true" className="text-slate-300">
                ·
              </span>
              <span className="font-medium text-amber-800">Nghỉ Sáng T6 (K8)</span>
            </>
          )}
          {(config.minTeacherPeriodsPerSession ?? 2) >= 2 && (() => {
            const minReq = config.minTeacherPeriodsPerSession ?? 2;
            const preferThree = config.preferTeacherThreePeriodsPerSession ?? true;
            const limitHeavy = config.limitTeacherFourPerSessionAndSevenPerDay ?? true;
            const underMinCount = conflictCountsByType.get('teacher_min_session_violation') ?? 0;
            const { totalSess, threeSess, fourSess, sevenDays, overSevenDays } = teacherLoadAudit;
            return (
              <>
                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>
                <span>
                  GV {minReq}–4 tiết/buổi{preferThree ? ' (ưu tiên 3t)' : ''}:{' '}
                  <strong
                    className={`font-mono font-semibold ${
                      underMinCount === 0 ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {underMinCount === 0
                      ? preferThree && totalSess > 0
                        ? `Đạt 100% (${threeSess}/${totalSess} buổi 3t)`
                        : 'Đạt 100%'
                      : `${underMinCount} buổi < ${minReq}t`}
                  </strong>
                </span>
                {limitHeavy && (
                  <>
                    <span aria-hidden="true" className="text-slate-300">
                      ·
                    </span>
                    <span>
                      Hạn chế tải GV:{' '}
                      <strong
                        className={`font-mono font-semibold ${
                          overSevenDays === 0 && sevenDays === 0 && underMinCount === 0
                            ? 'text-emerald-700'
                            : 'text-amber-700'
                        }`}
                      >
                        {fourSess} buổi 4t · {sevenDays} ngày 7t
                        {overSevenDays > 0 ? ` · ${overSevenDays} ngày >7t` : ''} · {underMinCount}{' '}
                        buổi &lt;{minReq}t
                      </strong>
                    </span>
                  </>
                )}
              </>
            );
          })()}
          {(config.maxTeacherSessionsPerWeek ?? 5) > 0 && (() => {
            const maxSessCap = config.maxTeacherSessionsPerWeek ?? 5;
            const preferSix = config.preferTeacherSixSessionsPerWeek ?? true;
            const preferUnderSix = config.preferTeacherUnderSixSessionsPerWeek ?? true;
            const sessViolCount = conflictCountsByType.get('teacher_max_sessions_exceeded') ?? 0;
            const ok = sessViolCount === 0;
            const activeTeacherGaps = Array.from(allTeacherGaps.values()).filter(
              (g) => g.totalPeriods > 0
            );
            const underSixCount = activeTeacherGaps.filter((g) => g.teachingSessions <= 5).length;
            const sevenSessTeachers = activeTeacherGaps.filter(
              (g) => g.teachingSessions === 7
            ).length;
            const hasCustomCaps = teachers.some(
              (t) => typeof t.maxSessionsPerWeek === 'number' && t.maxSessionsPerWeek > 0
            );
            return (
              <>
                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>
                <span>
                  Buổi dạy/GV
                  {maxSessCap === 5
                    ? ' (≤ 5 buổi)'
                    : preferUnderSix && maxSessCap >= 6
                      ? ' (ưu tiên < 6b)'
                      : maxSessCap === 7 && preferSix
                        ? ' (ưu tiên ≤ 6b)'
                        : ''}
                  :{' '}
                  <strong
                    className={`font-mono font-semibold ${
                      ok ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {ok
                      ? maxSessCap === 5
                        ? `≤ ${maxTeacherSessionsLive}/5 buổi (Đạt 100%)`
                        : preferUnderSix && maxSessCap >= 6 && activeTeacherGaps.length > 0
                          ? `≤ ${maxTeacherSessionsLive}/${maxSessCap} buổi (${underSixCount}/${activeTeacherGaps.length} GV ≤ 5b)`
                          : `≤ ${maxTeacherSessionsLive}/${maxSessCap} buổi${
                              !hasCustomCaps &&
                              maxSessCap === 7 &&
                              preferSix &&
                              sevenSessTeachers === 0
                                ? ' (100% ≤ 6b)'
                                : hasCustomCaps
                                  ? ' (Đạt)'
                                  : ''
                            }`
                      : `${sessViolCount} GV vượt buổi`}
                  </strong>
                </span>
              </>
            );
          })()}
          {(config.hdtnMaxOnePerDay ?? true) && (() => {
            const hdtnViolCount = conflictCountsByType.get('hdtn_daily_limit_exceeded') ?? 0;
            return (
              <>
                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>
                <span>
                  HĐTN ≤ 1t/lớp/ngày:{' '}
                  <strong
                    className={`font-mono font-semibold ${
                      hdtnViolCount === 0 ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {hdtnViolCount === 0 ? 'Đạt 100%' : `${hdtnViolCount} vi phạm`}
                  </strong>
                </span>
              </>
            );
          })()}
          {!(config.gdtcRequireDoublePeriod ?? false) &&
            (config.gdtcMaxOnePerDaySpaced ?? true) &&
            (() => {
              const gdtcViolCount = conflictCountsByType.get('gdtc_daily_spacing_violation') ?? 0;
              return (
                <>
                  <span aria-hidden="true" className="text-slate-300">
                    ·
                  </span>
                  <span>
                    GDTC ≤ 1t/lớp/ngày:{' '}
                    <strong
                      className={`font-mono font-semibold ${
                        gdtcViolCount === 0 ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {gdtcViolCount === 0 ? 'Đạt 100%' : `${gdtcViolCount} vi phạm`}
                    </strong>
                  </span>
                </>
              );
            })()}
          {(config.gdtcRequireDoublePeriod ?? false) && (() => {
            const gdtcDoubleViolCount =
              conflictCountsByType.get('gdtc_double_period_violation') ?? 0;
            return (
              <>
                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>
                <span>
                  GDTC tiết đôi (2t liên tục):{' '}
                  <strong
                    className={`font-mono font-semibold ${
                      gdtcDoubleViolCount === 0 ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {gdtcDoubleViolCount === 0 ? 'Đạt 100%' : `${gdtcDoubleViolCount} vi phạm`}
                  </strong>
                </span>
              </>
            );
          })()}
          {(config.englishMaxOnePerSession ?? true) && (() => {
            const engViolCount = conflictCountsByType.get('english_session_limit_exceeded') ?? 0;
            return (
              <>
                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>
                <span>
                  Tiếng Anh ≤ 1t/buổi:{' '}
                  <strong
                    className={`font-mono font-semibold ${
                      engViolCount === 0 ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {engViolCount === 0 ? 'Đạt 100%' : `${engViolCount} vi phạm`}
                  </strong>
                </span>
              </>
            );
          })()}
          {(config.mathLitMaxTwoAdjacentPerSession ?? true) && (() => {
            const mathLitViolCount = conflictCountsByType.get('math_lit_session_violation') ?? 0;
            return (
              <>
                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>
                <span>
                  Toán, Văn ≤ 2t/ngày · cách 2–4 buổi:{' '}
                  <strong
                    className={`font-mono font-semibold ${
                      mathLitViolCount === 0 ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {mathLitViolCount === 0 ? 'Đạt 100%' : `${mathLitViolCount} vi phạm`}
                  </strong>
                </span>
              </>
            );
          })()}
          {(config.noItAfterPe ?? true) && (() => {
            const itAfterPeCount = conflictCountsByType.get('it_after_pe_violation') ?? 0;
            return (
              <>
                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>
                <span>
                  Tin sau GDTC:{' '}
                  <strong
                    className={`font-mono font-semibold ${
                      itAfterPeCount === 0 ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {itAfterPeCount === 0 ? 'Không trùng (Đạt)' : `${itAfterPeCount} vi phạm`}
                  </strong>
                </span>
              </>
            );
          })()}
          {(config.noMusicArtOverlap ?? true) && (() => {
            const musicArtViolCount = conflictCountsByType.get('music_art_overlap_violation') ?? 0;
            const morningLimit = config.morningPeriods || 4;
            const musicSessSet = new Set<string>();
            const artSessSet = new Set<string>();
            for (const s of slots) {
              if (s.isFlagSalute || s.day >= numDays) continue;
              const sessId = `${s.day}-${s.period < morningLimit ? 'am' : 'pm'}`;
              if (isMusicSubject(s.subject)) musicSessSet.add(sessId);
              else if (isArtSubject(s.subject)) artSessSet.add(sessId);
            }
            let sharedSessCount = 0;
            for (const sid of musicSessSet) {
              if (artSessSet.has(sid)) sharedSessCount++;
            }
            const totalMusicArtSess = new Set([...musicSessSet, ...artSessSet]).size;
            return (
              <>
                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>
                <span>
                  Âm nhạc / Mĩ thuật:{' '}
                  <strong
                    className={`font-mono font-semibold ${
                      musicArtViolCount === 0 ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {musicArtViolCount === 0
                      ? totalMusicArtSess > 0
                        ? sharedSessCount === 0
                          ? 'Đạt (tách 100% buổi)'
                          : `Đạt (tách ${totalMusicArtSess - sharedSessCount}/${totalMusicArtSess} buổi)`
                        : 'Đạt'
                      : `${musicArtViolCount} trùng tiết`}
                  </strong>
                </span>
              </>
            );
          })()}
          {(config.homeroomTeachMondayMorning ?? true) && (() => {
            const morningLimit = config.morningPeriods || 4;
            const activeHrTeachers = teachers.filter(
              (t) =>
                (t.roles.includes('homeroom') || Boolean(t.homeroomClassId)) &&
                slots.some((s) => s.teacherId === t.id && !s.isFlagSalute && s.day < numDays)
            );
            const monAmHrCount = activeHrTeachers.filter((t) =>
              slots.some(
                (s) =>
                  s.teacherId === t.id &&
                  !s.isFlagSalute &&
                  s.day === 0 &&
                  s.period < morningLimit
              )
            ).length;
            const totalHr = activeHrTeachers.length;
            const allOk = monAmHrCount === totalHr;
            return (
              <>
                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>
                <span>
                  GVCN Sáng T2:{' '}
                  <strong
                    className={`font-mono font-semibold ${
                      allOk ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {allOk ? `Đạt ${monAmHrCount}/${totalHr}` : `${monAmHrCount}/${totalHr} GVCN`}
                  </strong>
                </span>
              </>
            );
          })()}
          {(config.teacherBothMorningAndAfternoon ?? true) && (() => {
            const morningLimit = config.morningPeriods || 4;
            let eligibleCount = 0;
            let bothHalfCount = 0;
            for (const t of teachers) {
              const tSlots = slots.filter(
                (s) => s.teacherId === t.id && !s.isFlagSalute && s.day < numDays
              );
              if (tSlots.length < 2) continue;
              eligibleCount++;
              const hasAm = tSlots.some((s) => s.period < morningLimit);
              const hasPm = tSlots.some((s) => s.period >= morningLimit);
              if (hasAm && hasPm) bothHalfCount++;
            }
            const allOk = eligibleCount === 0 || bothHalfCount === eligibleCount;
            return (
              <>
                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>
                <span>
                  GV Sáng &amp; Chiều:{' '}
                  <strong
                    className={`font-mono font-semibold ${
                      allOk ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {eligibleCount === 0
                      ? '—'
                      : allOk
                        ? `Đạt ${bothHalfCount}/${eligibleCount} (100%)`
                        : `Đạt ${bothHalfCount}/${eligibleCount}`}
                  </strong>
                </span>
              </>
            );
          })()}
          <span aria-hidden="true" className="text-slate-300">
            ·
          </span>
          {conflictReport.conflicts.length === 0 ? (
            <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
              <CheckCircle2 className="w-3.5 h-3.5" />
              Không xung đột
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-red-700 font-semibold">
              <AlertTriangle className="w-3.5 h-3.5" />
              {conflictReport.conflicts.length} xung đột cần xử lý
            </span>
          )}
        </div>

        <div className="text-slate-500">
          Kéo thả hoặc bấm 2 ô cùng lớp để hoán đổi · Bấm biểu tượng khóa để giữ cố định tiết
        </div>
      </div>

      {/* Interactive Subject Color Legend Bar */}
      {colorizeSubjects && viewMode !== 'by_teacher' && (
        <div className="bg-white border border-slate-200 rounded-lg px-3 py-2 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold text-slate-600 mr-1 whitespace-nowrap">
            Chú giải màu môn (bấm để lọc):
          </span>
          {(['Chào Cờ', ...SUBJECT_LIST] as string[]).map((subj) => {
            const c = getSubjectColor(subj);
            const active = highlightSubject === subj;
            return (
              <button
                key={subj}
                type="button"
                onClick={() => setHighlightSubject(active ? '' : subj)}
                className={`px-2 py-0.5 rounded border text-[11px] font-semibold transition-all whitespace-nowrap cursor-pointer ${
                  c.bg
                } ${c.text} ${c.border} ${
                  active
                    ? 'ring-2 ring-slate-900 shadow-xs'
                    : highlightSubject
                      ? 'opacity-45 hover:opacity-90'
                      : 'hover:brightness-95'
                }`}
              >
                {subj}
              </button>
            );
          })}
          {highlightSubject && (
            <button
              type="button"
              onClick={() => setHighlightSubject('')}
              className="ml-auto text-[11px] font-semibold text-blue-800 hover:underline px-1.5 whitespace-nowrap cursor-pointer"
            >
              Bỏ lọc môn
            </button>
          )}
        </div>
      )}

      {/* Real-time Drag Conflict Preview Strip */}
      {dragPreview && dragPreview.hasConflict && (
        <div className="bg-red-50 border border-red-300 text-red-900 rounded-lg px-4 py-2.5 flex items-start gap-2.5 text-xs">
          <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-semibold">Cảnh báo khi thả tiết: </span>
            {dragPreview.reasons.join(' ')}
          </div>
        </div>
      )}

      {/* Toast Warning */}
      {toastWarning && (
        <div className="bg-red-50 border border-red-300 text-red-900 rounded-lg px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            <span>{toastWarning}</span>
          </div>
          <button
            type="button"
            onClick={() => setToastWarning(null)}
            className="text-red-700 hover:text-red-950 font-medium shrink-0"
          >
            Đóng
          </button>
        </div>
      )}

      {/* Persistent Conflict List (if manual swaps introduced conflicts) */}
      {conflictReport.conflicts.length > 0 && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-red-900">
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
              Phát hiện {conflictReport.conflicts.length} xung đột trên lưới Thời khóa biểu
            </div>
            <div className="flex items-center gap-2">
              {onAutoFixConflicts && !isScheduleLocked && (
                <button
                  type="button"
                  disabled={isSolving}
                  onClick={onAutoFixConflicts}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 disabled:opacity-60 rounded-md transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Wrench className="w-3.5 h-3.5" />
                  {isSolving ? 'Đang khắc phục...' : 'Tự động khắc phục xung đột'}
                </button>
              )}
              {canUndo && (
                <button
                  type="button"
                  onClick={onUndo}
                  className="text-xs font-medium text-red-800 underline hover:text-red-950 cursor-pointer"
                >
                  Hoàn tác thao tác gần nhất
                </button>
              )}
            </div>
          </div>
          <ul className="space-y-1 text-xs text-red-800 pl-6 list-disc">
            {conflictReport.conflicts.map((c) => (
              <li key={c.id}>{c.message}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Unplaced Lessons Warning (if user overloaded constraints) */}
      {unplaced.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-900">
            <AlertTriangle className="w-4 h-4 text-amber-600" />
            Có {unplaced.reduce((s, u) => s + u.remainingPeriods, 0)} tiết chưa thể xếp do ràng buộc quá chặt
          </div>
          <ul className="space-y-1 text-xs text-amber-800 pl-6 list-disc">
            {unplaced.map((u) => (
              <li key={u.assignmentId}>
                Lớp <strong>{u.classId}</strong> · {u.subject} (GV{' '}
                {teacherMap.get(u.teacherId)?.shortName ?? u.teacherId}): thiếu{' '}
                <strong>{u.remainingPeriods} tiết</strong> — {u.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* ==================== VIEW 1: BY CLASS (OFFICIAL TEMPLATE) ==================== */}
      {viewMode === 'by_class' && (
        <div className="space-y-4">
          {/* Sub-layout filter */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(
                [
                  ['official_template', 'Mẫu chuẩn trường (12 lớp: Sáng & Chiều)'],
                  ['group_69', 'Chỉ Khối 6 & 9'],
                  ['group_78', 'Chỉ Khối 7 & 8'],
                ] as [ClassLayoutMode, string][]
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setClassLayout(mode)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    classLayout === mode
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {selectedCell && (
              <div className="text-xs text-blue-800 bg-blue-50 border border-blue-200 rounded-md px-3 py-1 flex items-center gap-2">
                <span>
                  Đang chọn tiết lớp <strong>{selectedCell.classId}</strong> (
                  {DAY_LABELS[selectedCell.day]} {PERIOD_LABELS[selectedCell.period]}) — bấm
                  vào ô khác cùng lớp để hoán đổi
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedCell(null)}
                  className="font-semibold underline"
                >
                  Hủy
                </button>
              </div>
            )}
          </div>

          <div className="space-y-6">
            {(sessionFilter === 'both' || sessionFilter === 'morning') &&
              renderOfficialSessionTable(
                'morning',
                classLayout === 'group_69'
                  ? group69
                  : classLayout === 'group_78'
                    ? group78
                    : undefined
              )}
            {(sessionFilter === 'both' || sessionFilter === 'afternoon') &&
              renderOfficialSessionTable(
                'afternoon',
                classLayout === 'group_69'
                  ? group69
                  : classLayout === 'group_78'
                    ? group78
                    : undefined
              )}
          </div>
        </div>
      )}

      {/* ==================== VIEW 2: BY TEACHER ==================== */}
      {viewMode === 'by_teacher' && (
        <div className="space-y-4">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
            <button
              type="button"
              onClick={() => setTeacherSubView('single')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                teacherSubView === 'single'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Lịch chi tiết từng giáo viên
            </button>
            <button
              type="button"
              onClick={() => setTeacherSubView('summary')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                teacherSubView === 'summary'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Bảng rà soát lủng tiết 26 GV
            </button>
          </div>

          {teacherSubView === 'single' ? (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              {/* Teacher selector list */}
              <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="p-3 border-b border-slate-200">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={teacherSearch}
                      onChange={(e) => setTeacherSearch(e.target.value)}
                      placeholder="Tìm mã GV, họ tên, bộ môn..."
                      className="w-full h-9 pl-8 pr-3 text-xs border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                  </div>
                </div>
                <div className="max-h-[540px] overflow-y-auto divide-y divide-slate-100">
                  {filteredTeachers.map((t) => {
                    const g = allTeacherGaps.get(t.id);
                    const isSelected = activeTeacher?.id === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setSelectedTeacherId(t.id)}
                        className={`w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-2 transition-colors ${
                          isSelected
                            ? 'bg-blue-50 text-blue-950'
                            : 'hover:bg-slate-50 text-slate-800'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[11px] font-semibold text-slate-500">
                              {t.id}
                            </span>
                            <span className="text-xs font-semibold truncate">
                              {t.fullName}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 truncate mt-0.5">
                            {t.shortName} · {t.department}
                          </div>
                        </div>
                        <div className="text-right shrink-0 tabular-nums">
                          <div className="font-mono text-xs font-semibold text-slate-900">
                            {g?.totalPeriods ?? 0} tiết
                          </div>
                          <div
                            className={`text-[11px] font-medium ${
                              (g?.totalGaps ?? 0) === 0
                                ? 'text-emerald-700'
                                : (config.maxTeacherGapsPerWeek ?? 2) > 0 &&
                                    (g?.totalGaps ?? 0) > (config.maxTeacherGapsPerWeek ?? 2)
                                  ? 'text-red-700 font-semibold'
                                  : 'text-amber-700'
                            }`}
                          >
                            {(g?.totalGaps ?? 0) === 0
                              ? '0 trống'
                              : `${g?.totalGaps} lủng tiết`}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Active Teacher Timetable */}
              {activeTeacher && (
                <div className="lg:col-span-8 bg-white border border-slate-200 rounded-lg overflow-hidden">
                  {(() => {
                    const gapInfo = allTeacherGaps.get(activeTeacher.id) ?? {
                      teacherId: activeTeacher.id,
                      totalPeriods: 0,
                      teachingDays: 0,
                      teachingSessions: 0,
                      totalGaps: 0,
                      gapKeys: new Set<string>(),
                      gapsByDay: Array<number>(numDays).fill(0),
                    };
                    const tSlots = slots.filter(
                      (s) =>
                        s.teacherId === activeTeacher.id &&
                        !s.isFlagSalute &&
                        s.day < numDays
                    );

                    return (
                      <>
                        <div className="p-4 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-xs font-semibold text-blue-800">
                                {activeTeacher.id}
                              </span>
                              <h3 className="text-base font-bold text-slate-900">
                                {activeTeacher.fullName}
                              </h3>
                              <span className="text-xs text-slate-500">
                                ({activeTeacher.shortName})
                              </span>
                            </div>
                            <div className="text-xs text-slate-600 mt-1">
                              Chuyên môn: <strong>{activeTeacher.department}</strong> ·{' '}
                              {formatRoleSummary(activeTeacher)}
                            </div>
                          </div>

                          <div className="flex items-center gap-4 text-xs tabular-nums">
                            <div>
                              <div className="text-slate-500">Tiết đã xếp</div>
                              <div className="font-mono text-base font-bold text-slate-900">
                                {gapInfo.totalPeriods}
                              </div>
                            </div>
                            <div className="h-8 w-px bg-slate-200" />
                            <div>
                              <div className="text-slate-500">Buổi dạy</div>
                              {(() => {
                                const effectiveCap = getEffectiveTeacherMaxSessions(
                                  activeTeacher,
                                  config.maxTeacherSessionsPerWeek ?? 5
                                );
                                const isOver =
                                  effectiveCap > 0 && gapInfo.teachingSessions > effectiveCap;
                                return (
                                  <div
                                    className={`font-mono text-base font-bold ${
                                      isOver ? 'text-red-700' : 'text-slate-900'
                                    }`}
                                  >
                                    {gapInfo.teachingSessions}
                                    {effectiveCap > 0 ? `/${effectiveCap}` : ''}
                                  </div>
                                );
                              })()}
                            </div>
                            <div className="h-8 w-px bg-slate-200" />
                            <div>
                              <div className="text-slate-500">Ngày dạy</div>
                              <div className="font-mono text-base font-bold text-slate-900">
                                {gapInfo.teachingDays}/{numDays}
                              </div>
                            </div>
                            <div className="h-8 w-px bg-slate-200" />
                            <div>
                              <div className="text-slate-500">Lủng tiết</div>
                              <div
                                className={`font-mono text-base font-bold ${
                                  gapInfo.totalGaps === 0
                                    ? 'text-emerald-700'
                                    : 'text-amber-700'
                                }`}
                              >
                                {gapInfo.totalGaps}
                              </div>
                            </div>
                          </div>
                        </div>

                        <div className="p-4 space-y-5">
                          {(
                            (sessionFilter === 'both'
                              ? ['morning', 'afternoon']
                              : [sessionFilter]) as ('morning' | 'afternoon')[]
                          ).map((sess) => {
                            const sessionMeta =
                              sess === 'morning' ? MORNING_PERIOD_META : AFTERNOON_PERIOD_META;
                            const isAfternoon = sess === 'afternoon';
                            return (
                              <div key={sess} className="space-y-2">
                                <div className="flex items-center justify-between">
                                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
                                    {isAfternoon ? (
                                      <Sunset className="w-3.5 h-3.5 text-amber-700" />
                                    ) : (
                                      <Sun className="w-3.5 h-3.5 text-blue-800" />
                                    )}
                                    <span>
                                      {isAfternoon
                                        ? 'BUỔI CHIỀU (Tiết 1 – 4)'
                                        : 'BUỔI SÁNG (Tiết 1 – 4)'}
                                    </span>
                                  </div>
                                  <span className="text-[11px] text-slate-500">
                                    Tối đa 4 tiết/buổi
                                  </span>
                                </div>

                                <div className="overflow-x-auto">
                                  <table className="w-full border-collapse table-fixed min-w-[540px]">
                                    <thead>
                                      <tr
                                        className={`border border-slate-200 ${
                                          isAfternoon ? 'bg-amber-50/60' : 'bg-slate-100'
                                        }`}
                                      >
                                        <th className="w-16 py-2 px-2 text-center text-xs font-semibold text-slate-700 border-r border-slate-200">
                                          Tiết
                                        </th>
                                        {DAY_LABELS.slice(0, numDays).map((label, d) => {
                                          const dayTotal = tSlots.filter((s) => s.day === d).length;
                                          return (
                                            <th
                                              key={label}
                                              className="py-2 px-2 text-center text-xs font-bold text-slate-900 border-r border-slate-200 last:border-r-0"
                                            >
                                              {label}
                                              <span className="block text-[10px] font-mono font-normal text-slate-500">
                                                {dayTotal}/{config.maxPeriodsPerDay ?? 8} tiết/ngày
                                              </span>
                                            </th>
                                          );
                                        })}
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {sessionMeta.map((meta) => {
                                        const period = meta.index;
                                        return (
                                          <tr
                                            key={meta.label}
                                            className="border-b border-slate-200"
                                          >
                                            <td
                                              title={meta.fullLabel}
                                              className={`py-2.5 px-2 text-center text-xs font-semibold border-x border-slate-200 font-mono tabular-nums ${
                                                isAfternoon
                                                  ? 'bg-amber-50/25 text-amber-900/80'
                                                  : 'bg-slate-50 text-slate-600'
                                              }`}
                                            >
                                              Tiết {meta.sessionPeriod}
                                            </td>
                                            {Array.from({ length: numDays }, (_, day) => {
                                              const matching = tSlots.filter(
                                                (s) => s.day === day && s.period === period
                                              );
                                              const isBusy =
                                                activeTeacher.unavailableSlots.includes(
                                                  slotKey(day, period)
                                                );
                                              const isGap = gapInfo.gapKeys.has(
                                                slotKey(day, period)
                                              );
                                              const isBlockedWedPm = isBlockedSchoolSlot(
                                                day,
                                                period,
                                                config
                                              );
                                              const isClash =
                                                matching.length > 1 ||
                                                (matching.length > 0 && isBusy) ||
                                                (matching.length > 0 && isBlockedWedPm);
                                              const subjColor =
                                                matching.length > 0
                                                  ? getSubjectColor(matching[0].subject)
                                                  : null;

                                              return (
                                                <td
                                                  key={`${day}-${period}`}
                                                  onClick={() => {
                                                    if (matching.length === 0 && !isBlockedWedPm) {
                                                      onToggleTeacherBusy(
                                                        activeTeacher.id,
                                                        day,
                                                        period
                                                      );
                                                    }
                                                  }}
                                                  title={
                                                    isBlockedWedPm && matching.length === 0
                                                      ? 'Chiều Thứ 4 không dạy theo quy định'
                                                      : matching.length === 0
                                                        ? 'Bấm để đánh dấu/bỏ đánh dấu tiết bận của giáo viên'
                                                        : undefined
                                                  }
                                                  className={`group relative h-[58px] p-1.5 border-r border-slate-200 text-center align-middle transition-colors ${
                                                    isClash
                                                      ? 'bg-red-100 ring-2 ring-inset ring-red-500'
                                                      : matching.length > 0 && subjColor
                                                        ? subjColor.bg
                                                        : isBlockedWedPm
                                                          ? 'bg-slate-100/90 cursor-not-allowed'
                                                          : isBusy
                                                            ? 'bg-slate-200/80 cursor-pointer hover:bg-slate-200'
                                                            : isGap
                                                              ? 'bg-amber-50/90 cursor-pointer hover:bg-amber-100/70'
                                                              : 'bg-white cursor-pointer hover:bg-slate-50'
                                                  }`}
                                                >
                                                  {matching.length > 0 ? (
                                                    <div className="space-y-0.5">
                                                      {!(day === 0 && period === 0) && !isBlockedWedPm && (
                                                        <button
                                                          type="button"
                                                          onClick={(e) => {
                                                            e.stopPropagation();
                                                            onToggleTeacherBusy(
                                                              activeTeacher.id,
                                                              day,
                                                              period
                                                            );
                                                          }}
                                                          title="Đánh dấu tiết này là Bận (bấm 'Xếp TKB tự động' để xếp lại lịch GV)"
                                                          className="opacity-0 group-hover:opacity-100 absolute top-0.5 right-0.5 p-0.5 rounded bg-white/90 text-slate-500 hover:text-red-700 hover:bg-red-50 shadow-xs transition-opacity cursor-pointer"
                                                        >
                                                          <Ban className="w-3 h-3" />
                                                        </button>
                                                      )}
                                                      {matching.map((m) => {
                                                        const mc = getSubjectColor(m.subject);
                                                        return (
                                                          <div key={m.id}>
                                                            <div className="text-xs font-bold text-slate-900 inline-flex items-center justify-center gap-1">
                                                              {m.isFixed && (
                                                                <span
                                                                  title="Tiết dạy cố định"
                                                                  className="text-indigo-700 inline-flex"
                                                                >
                                                                  <Pin className="w-2.5 h-2.5" />
                                                                </span>
                                                              )}
                                                              <span>Lớp {m.classId}</span>
                                                            </div>
                                                            <div
                                                              className={`text-[11px] font-medium ${mc.text}`}
                                                            >
                                                              {m.subject}
                                                            </div>
                                                          </div>
                                                        );
                                                      })}
                                                      {isClash && (
                                                        <div className="text-[10px] font-semibold text-red-700">
                                                          Xung đột lịch
                                                        </div>
                                                      )}
                                                    </div>
                                                  ) : isBlockedWedPm ? (
                                                    <span className="text-[11px] font-medium text-slate-400 italic">
                                                      Nghỉ chiều T4
                                                    </span>
                                                  ) : isBusy ? (
                                                    <div className="inline-flex flex-col items-center text-slate-600">
                                                      <Ban className="w-3.5 h-3.5 mb-0.5" />
                                                      <span className="text-[11px] font-semibold">
                                                        Bận / Nghỉ
                                                      </span>
                                                    </div>
                                                  ) : isGap ? (
                                                    <span className="text-[11px] font-medium text-amber-800">
                                                      Trống giữa buổi
                                                    </span>
                                                  ) : (
                                                    <span className="text-xs text-slate-300">
                                                      —
                                                    </span>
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
                              </div>
                            );
                          })}
                          <p className="text-xs text-slate-500">
                            Mẹo: Bấm trực tiếp vào ô trống trên lịch Buổi Sáng hoặc Buổi Chiều để
                            khóa/mở tiết bận, sau đó bấm &ldquo;Xếp TKB tự động&rdquo; để hệ thống
                            né tiết đó.
                          </p>
                        </div>
                      </>
                    );
                  })()}
                </div>
              )}
            </div>
          ) : (
            /* Summary audit table of all 26 teachers' gaps */
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                      <th className="py-2.5 px-3">Mã GV</th>
                      <th className="py-2.5 px-3">Họ và tên</th>
                      <th className="py-2.5 px-3">Chuyên môn</th>
                      <th className="py-2.5 px-3 text-right">Tổng tiết</th>
                      <th className="py-2.5 px-3 text-right">Số buổi dạy</th>
                      <th className="py-2.5 px-3 text-right">Số ngày dạy</th>
                      <th className="py-2.5 px-3 text-right">Tiết bận khóa</th>
                      <th className="py-2.5 px-3 text-right">Lủng tiết giữa buổi</th>
                      <th className="py-2.5 px-3 text-right">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {teachers.map((t) => {
                      const g = allTeacherGaps.get(t.id);
                      const maxSessCap = getEffectiveTeacherMaxSessions(
                        t,
                        config.maxTeacherSessionsPerWeek ?? 5
                      );
                      const sessOver = maxSessCap > 0 && (g?.teachingSessions ?? 0) > maxSessCap;
                      return (
                        <tr key={t.id} className="hover:bg-slate-50">
                          <td className="py-2.5 px-3 font-mono font-medium text-slate-600">
                            {t.id}
                          </td>
                          <td className="py-2.5 px-3 font-semibold text-slate-900">
                            {t.fullName}{' '}
                            <span className="font-normal text-slate-500">
                              ({t.shortName})
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-slate-600">{t.department}</td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold">
                            {g?.totalPeriods ?? 0}
                          </td>
                          <td
                            className={`py-2.5 px-3 text-right font-mono tabular-nums font-semibold ${
                              sessOver ? 'text-red-700' : 'text-emerald-700'
                            }`}
                          >
                            {g?.teachingSessions ?? 0}
                            {maxSessCap > 0 ? `/${maxSessCap}` : ''} buổi
                            {t.maxSessionsPerWeek ? ' *' : ''}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                            {g?.teachingDays ?? 0}/{numDays}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600">
                            {t.unavailableSlots.length}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                            {(g?.totalGaps ?? 0) === 0 ? (
                              <span className="text-emerald-700 font-semibold">
                                0 (Tối ưu)
                              </span>
                            ) : (
                              <span className="text-amber-700 font-semibold">
                                {g?.totalGaps} tiết trống
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedTeacherId(t.id);
                                setTeacherSubView('single');
                              }}
                              className="text-blue-700 hover:text-blue-900 font-medium"
                            >
                              Xem lịch
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ==================== VIEW 3: BY DAY / FULL SCHOOL MATRIX ==================== */}
      {viewMode === 'by_day' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
              {DAY_LABELS.slice(0, numDays).map((label, idx) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => setSelectedDay(idx)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    selectedDay === idx
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <span className="text-xs text-slate-500">
              Ma trận toàn trường {DAY_LABELS[Math.min(selectedDay, numDays - 1)]} · Kiểm tra
              ngang từng tiết để đối soát trùng giáo viên
            </span>
          </div>

          <div className="space-y-4">
            {(
              (sessionFilter === 'both'
                ? ['morning', 'afternoon']
                : [sessionFilter]) as ('morning' | 'afternoon')[]
            ).map((sess) => {
              const sessionMeta =
                sess === 'morning' ? MORNING_PERIOD_META : AFTERNOON_PERIOD_META;
              const isAfternoon = sess === 'afternoon';
              const dayIdx = Math.min(selectedDay, numDays - 1);

              return (
                <div
                  key={sess}
                  className="bg-white border border-slate-200 rounded-lg overflow-hidden"
                >
                  <div
                    className={`flex items-center justify-between px-4 py-2.5 border-b border-slate-200 ${
                      isAfternoon ? 'bg-amber-50/50' : 'bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      {isAfternoon ? (
                        <Sunset className="w-4 h-4 text-amber-700" />
                      ) : (
                        <Sun className="w-4 h-4 text-blue-800" />
                      )}
                      <h3 className="text-xs font-bold text-slate-900 uppercase">
                        {isAfternoon ? 'Buổi Chiều' : 'Buổi Sáng'} — {DAY_LABELS[dayIdx]}
                      </h3>
                    </div>
                    <span className="text-[11px] text-slate-500">
                      {isAfternoon && dayIdx === 2 && (config.noWednesdayAfternoon ?? true)
                        ? 'Nghỉ dạy Chiều Thứ 4 theo quy định'
                        : isAfternoon && dayIdx === 4 && (config.noGrade9FridayAfternoon ?? true)
                          ? 'Khối 9 nghỉ Chiều Thứ 6 để phụ đạo & bồi dưỡng HSG'
                          : !isAfternoon && dayIdx === 4 && (config.noGrade8FridayMorning ?? true)
                            ? 'Khối 8 nghỉ Sáng Thứ 6 để phụ đạo & bồi dưỡng HSG'
                            : 'Tiết 1 – Tiết 4 (mỗi buổi không quá 4 tiết)'}
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse table-fixed min-w-[1060px]">
                      <thead>
                        <tr className="bg-slate-100 border-b border-slate-200">
                          <th className="w-[62px] py-2 px-1 text-center text-xs font-semibold text-slate-700 border-r border-slate-200">
                            Tiết
                          </th>
                          {classes.map((cls) => (
                            <th
                              key={cls.id}
                              className="py-2 px-1.5 text-center text-xs font-bold text-slate-900 border-r border-slate-200 last:border-r-0"
                            >
                              {cls.name}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {sessionMeta.map((meta) => {
                          const period = meta.index;
                          return (
                            <tr key={meta.label}>
                              <td
                                title={meta.fullLabel}
                                className={`border-r border-b border-slate-200 text-center font-mono text-xs font-semibold py-2.5 ${
                                  isAfternoon
                                    ? 'bg-amber-50/25 text-amber-900/80'
                                    : 'bg-slate-50/70 text-slate-700'
                                }`}
                              >
                                Tiết {meta.sessionPeriod}
                              </td>
                              {classes.map((cls) =>
                                renderGridCell(cls.id, dayIdx, period, true)
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ==================== VIEW 4: PER-CLASS STUDENT TIMETABLE HANDOUTS ==================== */}
      {viewMode === 'student_slips' && (() => {
        const displayedClasses =
          studentClassFilter === 'ALL'
            ? classes
            : classes.filter((c) => c.id === studentClassFilter);
        const visibleClasses = displayedClasses.length > 0 ? displayedClasses : classes;

        const handleDownloadStudentPdf = (targetClassId: string) => {
          const fileName = exportTimetableToPdf(
            'student_slips',
            classes,
            teachers,
            slots,
            config,
            colorizeSubjects,
            {
              classId: targetClassId,
              cardsPerPage: studentCardsPerPage,
              showTeacherName: studentShowTeacher,
              studentNote,
            }
          );
          showTempWarning(`Đã tải tệp "${fileName}" sẵn sàng để in và cắt phát cho học sinh.`);
        };

        return (
          <div className="space-y-4">
            {/* Student Handout Controls Panel */}
            <div className="bg-white border border-slate-200 rounded-lg p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setStudentClassFilter('ALL')}
                    className={`px-2.5 py-1.5 text-xs font-semibold rounded-md border transition-colors cursor-pointer ${
                      studentClassFilter === 'ALL'
                        ? 'bg-blue-800 text-white border-blue-800'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    Tất cả ({classes.length} lớp)
                  </button>
                  {classes.map((cls) => (
                    <button
                      key={cls.id}
                      type="button"
                      onClick={() => setStudentClassFilter(cls.id)}
                      className={`px-2.5 py-1.5 text-xs font-semibold rounded-md border transition-colors cursor-pointer ${
                        studentClassFilter === cls.id
                          ? 'bg-blue-800 text-white border-blue-800'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {cls.name}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleDownloadStudentPdf(studentClassFilter)}
                    className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-semibold text-white bg-blue-800 rounded-md hover:bg-blue-900 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <FileDown className="w-3.5 h-3.5" />
                    {studentClassFilter === 'ALL'
                      ? `Tải PDF cả ${classes.length} lớp`
                      : `Tải PDF lớp ${studentClassFilter} (${studentCardsPerPage} phiếu/trang)`}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onOpenPrint({
                        scope: 'student_slips',
                        studentClassId: studentClassFilter,
                        studentCardsPerPage,
                        showTeacherName: studentShowTeacher,
                        studentNote,
                      })
                    }
                    className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    Xem trước &amp; In A4
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100 text-xs">
                <div className="flex items-center gap-1.5">
                  <span className="font-semibold text-slate-600">Bố cục in A4:</span>
                  <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-md">
                    {(
                      [
                        [4, '4 phiếu/trang (Cắt phát HS)'],
                        [2, '2 phiếu/trang (Khổ A5)'],
                        [1, '1 phiếu/trang (Dán bảng lớp)'],
                      ] as [StudentCardsPerPage, string][]
                    ).map(([n, label]) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setStudentCardsPerPage(n)}
                        className={`px-2 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                          studentCardsPerPage === n
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="inline-flex items-center gap-1.5 text-slate-700 font-medium cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={studentShowTeacher}
                    onChange={(e) => setStudentShowTeacher(e.target.checked)}
                    className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                  />
                  Hiện tên giáo viên trên phiếu
                </label>

                <div className="flex items-center gap-1.5 flex-1 min-w-[260px]">
                  <label
                    htmlFor="student-slip-note"
                    className="font-semibold text-slate-600 shrink-0"
                  >
                    Lời nhắc HS:
                  </label>
                  <input
                    id="student-slip-note"
                    type="text"
                    value={studentNote}
                    onChange={(e) => setStudentNote(e.target.value)}
                    placeholder="Nhập ghi chú cuối phiếu phát cho học sinh..."
                    className="h-8 px-2.5 w-full text-xs bg-white border border-slate-200 rounded-md text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
              </div>
            </div>

            {/* Per-Class Student Timetable Cards */}
            <div
              className={`grid gap-4 ${
                studentClassFilter === 'ALL' ? 'grid-cols-1 xl:grid-cols-2' : 'grid-cols-1'
              }`}
            >
              {visibleClasses.map((cls) => {
                const hr = homeroomByClassId.get(cls.id);
                const totalClassPeriods = slots.filter(
                  (s) => s.classId === cls.id && s.day < numDays
                ).length;

                const sessionsToRender = (
                  sessionFilter === 'both'
                    ? [
                        ['SÁNG', MORNING_PERIOD_META, false],
                        ['CHIỀU', AFTERNOON_PERIOD_META, true],
                      ]
                    : sessionFilter === 'morning'
                      ? [['SÁNG', MORNING_PERIOD_META, false]]
                      : [['CHIỀU', AFTERNOON_PERIOD_META, true]]
                ) as readonly [string, typeof MORNING_PERIOD_META, boolean][];

                return (
                  <div
                    key={cls.id}
                    className="bg-white border-2 border-slate-800 rounded-lg overflow-hidden shadow-xs"
                  >
                    {/* Official Student Slip Header */}
                    <div
                      className={`px-4 py-3 border-b-2 border-slate-800 ${
                        colorizeSubjects ? 'bg-blue-50/70' : 'bg-slate-50'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold text-blue-900">
                        <span>TRƯỜNG TH&amp;THCS NGUYỄN ĐÌNH ANH</span>
                        <div className="flex items-center gap-2">
                          <span className="text-slate-600 font-semibold">
                            {config.semester} · {config.schoolYear} · {config.effectiveDate}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleDownloadStudentPdf(cls.id)}
                            title={`Tải PDF ${studentCardsPerPage} phiếu lớp ${cls.name} trên 1 trang A4 để in cắt phát học sinh`}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-blue-900 bg-white border border-blue-200 rounded hover:bg-blue-100 cursor-pointer"
                          >
                            <FileDown className="w-3 h-3" />
                            PDF lớp {cls.name}
                          </button>
                        </div>
                      </div>

                      <div className="text-center mt-1.5">
                        <h3 className="text-lg font-extrabold text-slate-950 tracking-tight">
                          THỜI KHÓA BIỂU LỚP {cls.name.toUpperCase()}
                        </h3>
                        <p className="text-xs text-slate-700 mt-0.5">
                          GVCN:{' '}
                          <strong className="text-slate-950">
                            {hr ? `${hr.fullName} (${hr.shortName})` : 'Chưa phân công'}
                          </strong>{' '}
                          <span className="text-slate-400 mx-1">·</span> Tổng:{' '}
                          <strong className="font-mono text-slate-950">
                            {totalClassPeriods} tiết/tuần
                          </strong>
                        </p>
                      </div>
                    </div>

                    {/* Clean Student Timetable Grid */}
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse table-fixed min-w-[560px]">
                        <thead>
                          <tr className="bg-slate-100 border-b-2 border-slate-800">
                            <th className="w-[62px] py-2 px-1 text-center text-xs font-bold text-slate-800 border-r border-slate-300">
                              Buổi
                            </th>
                            <th className="w-[46px] py-2 px-1 text-center text-xs font-bold text-slate-800 border-r border-slate-800">
                              Tiết
                            </th>
                            {DAY_LABELS.slice(0, numDays).map((d) => (
                              <th
                                key={d}
                                className="py-2 px-1.5 text-center text-xs font-bold text-slate-950 border-r border-slate-300 last:border-r-0"
                              >
                                {d}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {sessionsToRender.map(([sessLabel, metaList, isAfternoon], sIdx) =>
                            metaList.map((meta, mIdx) => {
                              const isSessionBottom =
                                mIdx === metaList.length - 1 &&
                                sIdx < sessionsToRender.length - 1;
                              const rowBorder = isSessionBottom
                                ? 'border-b-2 border-b-slate-800'
                                : 'border-b border-b-slate-200';

                              return (
                                <tr key={`${cls.id}-${sessLabel}-${meta.index}`}>
                                  {mIdx === 0 && (
                                    <td
                                      rowSpan={metaList.length}
                                      className={`border-r border-slate-300 text-center align-middle text-xs font-extrabold tracking-wide ${
                                        isAfternoon
                                          ? 'bg-amber-50/70 text-amber-900'
                                          : 'bg-blue-50/70 text-blue-900'
                                      } ${
                                        sIdx < sessionsToRender.length - 1
                                          ? 'border-b-2 border-b-slate-800'
                                          : ''
                                      }`}
                                    >
                                      {sessLabel}
                                    </td>
                                  )}
                                  <td
                                    className={`border-r border-slate-800 text-center font-mono text-xs font-bold text-slate-700 bg-slate-50/70 py-2 ${rowBorder}`}
                                  >
                                    {meta.sessionPeriod}
                                  </td>
                                  {Array.from({ length: numDays }, (_, d) => {
                                    const allSessionGradeBlocked = metaList.every(
                                      (m) =>
                                        (cellLookup.get(cellKey(cls.id, d, m.index))?.length ?? 0) ===
                                          0 &&
                                        isBlockedClassSlot(d, m.index, cls.grade, config) &&
                                        !isBlockedSchoolSlot(d, m.index, config)
                                    );
                                    if (allSessionGradeBlocked) {
                                      if (mIdx > 0) return null;
                                      const sessionEndBorder =
                                        sIdx < sessionsToRender.length - 1
                                          ? 'border-b-2 border-b-slate-800'
                                          : 'border-b border-b-slate-200';
                                      return (
                                        <td
                                          key={`${cls.id}-${d}-pdbd-${isAfternoon ? 'pm' : 'am'}`}
                                          rowSpan={metaList.length}
                                          className={`border-r border-slate-200 last:border-r-0 text-center align-middle p-1.5 bg-amber-50/90 ${sessionEndBorder}`}
                                        >
                                          <div className="h-full min-h-[120px] flex flex-col items-center justify-center gap-1 rounded-md border-2 border-amber-400/90 bg-amber-100/60 px-1.5 py-2">
                                            <span className="text-[11px] font-extrabold text-amber-950 uppercase leading-tight">
                                              PHỤ ĐẠO / BỒI DƯỠNG HSG
                                            </span>
                                            <span className="text-[10px] italic text-amber-800">
                                              {isAfternoon ? 'Chiều Thứ 6' : 'Sáng Thứ 6'}
                                            </span>
                                          </div>
                                        </td>
                                      );
                                    }

                                    const cellSlots =
                                      cellLookup.get(cellKey(cls.id, d, meta.index)) ?? [];
                                    const s = cellSlots[0];
                                    const t = s?.teacherId
                                      ? teacherMap.get(s.teacherId)
                                      : undefined;
                                    const isBlocked = isBlockedClassSlot(
                                      d,
                                      meta.index,
                                      cls.grade,
                                      config
                                    );
                                    const isGradeBlockedFri =
                                      isBlocked && !isBlockedSchoolSlot(d, meta.index, config);
                                    const subjColor = s ? getSubjectColor(s.subject) : null;

                                    return (
                                      <td
                                        key={`${cls.id}-${d}-${meta.index}`}
                                        className={`border-r border-slate-200 last:border-r-0 text-center align-middle px-1.5 py-2 ${rowBorder} ${
                                          s?.isFlagSalute
                                            ? colorizeSubjects
                                              ? 'bg-indigo-100'
                                              : 'bg-indigo-50/80'
                                            : s && colorizeSubjects && subjColor
                                              ? subjColor.bg
                                              : !s && isBlocked
                                                ? isGradeBlockedFri
                                                  ? 'bg-amber-50/75'
                                                  : 'bg-slate-100/80'
                                                : 'bg-white'
                                        }`}
                                      >
                                        {s ? (
                                          s.isFlagSalute ? (
                                            <span className="text-xs font-bold text-indigo-950">
                                              Chào Cờ
                                            </span>
                                          ) : (
                                            <div className="leading-tight min-w-0">
                                              <div
                                                className={`text-xs font-bold truncate ${
                                                  colorizeSubjects && subjColor
                                                    ? subjColor.text
                                                    : 'text-slate-950'
                                                }`}
                                              >
                                                {s.subject}
                                              </div>
                                              {studentShowTeacher && t && (
                                                <div className="text-[11px] text-slate-600 truncate mt-0.5">
                                                  {t.shortName}
                                                </div>
                                              )}
                                            </div>
                                          )
                                        ) : isBlocked ? (
                                          <span
                                            className={`text-[11px] italic font-medium ${
                                              isGradeBlockedFri
                                                ? 'text-amber-800'
                                                : 'text-slate-500'
                                            }`}
                                          >
                                            {isGradeBlockedFri ? 'PĐ / BD HSG' : 'Nghỉ học'}
                                          </span>
                                        ) : (
                                          <span className="text-xs text-slate-300">—</span>
                                        )}
                                      </td>
                                    );
                                  })}
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>

                    {studentNote.trim() && (
                      <div className="px-4 py-2 bg-slate-50 border-t border-slate-200 text-xs italic text-slate-700">
                        <strong className="not-italic text-slate-900">Lưu ý:</strong>{' '}
                        {studentNote.trim()}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}
    </div>
  );
};
