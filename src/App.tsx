import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  BarChart3,
  BookOpen,
  CalendarRange,
  CheckCircle2,
  Database,
  FilePlus2,
  Lock,
  LogOut,
  MailCheck,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  ClassRoom,
  getEffectiveTeacherMaxSessions,
  getMathOrLitSubjectKey,
  isAssignmentActive,
  isBlockedClassSlot,
  isBlockedSchoolSlot,
  isItAfterPePair,
  normalizeConstraintPriorityOrder,
  SavedTimetableSnapshot,
  ScheduleConfig,
  ScheduleMetrics,
  slotKey,
  Teacher,
  TeachingAssignment,
  TimetableSlot,
  UnplacedUnit,
} from './types/schedule';
import {
  DEFAULT_CONFIG,
  INITIAL_ASSIGNMENTS,
  INITIAL_CLASSES,
  INITIAL_TEACHERS,
} from './data/mockData';
import { generateTimetable } from './engine/scheduler';
import {
  analyzeAllTeacherGaps,
  analyzeTeacherGaps,
  detectConflicts,
  resolveTimetableConflicts,
} from './engine/conflicts';
import { calculateAllQuotas } from './utils/quota';
import {
  exportAssignmentsToExcel,
  exportTimetableToExcel,
  ImportedDataResult,
} from './utils/excel';
import { TimetableView } from './components/TimetableView';
import { QuotaView } from './components/QuotaView';
import { TeachersView } from './components/TeachersView';
import { AssignmentsView } from './components/AssignmentsView';
import { DataSettingsView } from './components/DataSettingsView';
import { PrintModal } from './components/PrintModal';
import { ArchiveModal } from './components/ArchiveModal';
import {
  CreateNewTimetablePayload,
  NewTimetableModal,
} from './components/NewTimetableModal';
import { AuthScreen } from './components/AuthScreen';
import { AccountsAdminView } from './components/AccountsAdminView';
import { useAuth } from './context/AuthContext';
import {
  deleteCloudArchive,
  loadCloudArchives,
  loadCloudWorkspace,
  renameCloudArchive,
  saveCloudArchive,
  saveCloudWorkspace,
} from './firebase';
import { PrintScope, StudentCardsPerPage } from './utils/pdfPrint';

type NavTab = 'timetable' | 'quota' | 'teachers' | 'assignments' | 'data' | 'accounts';

const STORAGE_KEY = 'tkb_nguyen_dinh_anh_v23';
const LEGACY_STORAGE_KEYS = [
  'tkb_nguyen_dinh_anh_v22',
  'tkb_nguyen_dinh_anh_v21',
  'tkb_nguyen_dinh_anh_v20',
  'tkb_nguyen_dinh_anh_v19',
  'tkb_nguyen_dinh_anh_v18',
  'tkb_nguyen_dinh_anh_v17',
  'tkb_nguyen_dinh_anh_v16',
  'tkb_nguyen_dinh_anh_v15',
  'tkb_nguyen_dinh_anh_v14',
  'tkb_nguyen_dinh_anh_v13',
];
const SIDEBAR_STORAGE_KEY = 'tkb_sidebar_collapsed';
const ARCHIVES_STORAGE_KEY = 'tkb_nguyen_dinh_anh_archives_v1';

interface PersistedState {
  classes: ClassRoom[];
  teachers: Teacher[];
  assignments: TeachingAssignment[];
  config: ScheduleConfig;
  slots: TimetableSlot[];
  metrics: ScheduleMetrics | null;
  unplaced: UnplacedUnit[];
  isScheduleLocked?: boolean;
  activeArchiveId?: string | null;
}

function loadArchives(): SavedTimetableSnapshot[] {
  try {
    const raw = localStorage.getItem(ARCHIVES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SavedTimetableSnapshot =>
        Boolean(item) &&
        typeof item.id === 'string' &&
        typeof item.name === 'string' &&
        Array.isArray(item.slots)
    );
  } catch {
    return [];
  }
}

function loadInitialState(): PersistedState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      if (
        Array.isArray(parsed.classes) &&
        parsed.classes.length > 0 &&
        Array.isArray(parsed.teachers) &&
        parsed.teachers.length > 0 &&
        Array.isArray(parsed.assignments) &&
        Array.isArray(parsed.slots)
      ) {
        return {
          classes: parsed.classes,
          teachers: parsed.teachers,
          assignments: parsed.assignments,
          config: { ...DEFAULT_CONFIG, ...(parsed.config ?? {}) },
          slots: parsed.slots,
          metrics: parsed.metrics ?? null,
          unplaced: parsed.unplaced ?? [],
          isScheduleLocked: Boolean(parsed.isScheduleLocked),
          activeArchiveId: parsed.activeArchiveId ?? null,
        };
      }
    }

    // Seamless upgrade from v15/v14/v13: preserve custom school data while enabling Grade 8/9 Friday constraints
    for (const legacyKey of LEGACY_STORAGE_KEYS) {
      const legacyRaw = localStorage.getItem(legacyKey);
      if (!legacyRaw) continue;
      const parsed = JSON.parse(legacyRaw) as Partial<PersistedState>;
      if (
        Array.isArray(parsed.classes) &&
        parsed.classes.length > 0 &&
        Array.isArray(parsed.teachers) &&
        parsed.teachers.length > 0 &&
        Array.isArray(parsed.assignments) &&
        Array.isArray(parsed.slots)
      ) {
        const upgradedConfig: ScheduleConfig = {
          ...DEFAULT_CONFIG,
          ...(parsed.config ?? {}),
          maxPeriodsPerDay: 8,
          preferMaxSevenPeriodsPerDay: true,
          minTeacherPeriodsPerSession: 2,
          preferTeacherThreePeriodsPerSession: true,
          maxTeacherSessionsPerWeek: 5,
          preferTeacherSixSessionsPerWeek: true,
          preferTeacherUnderSixSessionsPerWeek: true,
          maxTeacherGapsPerWeek: 2,
          noGrade9FridayAfternoon: true,
          noGrade8FridayMorning: true,
          englishMaxOnePerSession: true,
          mathLitMaxTwoAdjacentPerSession: true,
          noItAfterPe: true,
          teacherBothMorningAndAfternoon: true,
        };
        const gradeByClass = new Map(parsed.classes.map((c) => [c.id, c.grade]));
        const morningCount = upgradedConfig.morningPeriods || 4;
        const legacyNumDays = upgradedConfig.includeSaturday ? 6 : 5;
        const hasTeacherSessionViolation = (() => {
          for (const t of parsed.teachers!) {
            const g = analyzeTeacherGaps(t.id, parsed.slots!, legacyNumDays, morningCount);
            const effCap = getEffectiveTeacherMaxSessions(
              t,
              upgradedConfig.maxTeacherSessionsPerWeek ?? 5
            );
            if (effCap > 0 && g.teachingSessions > effCap) return true;
          }
          return false;
        })();
        const hasTeacherGapViolation = (() => {
          let totalLegacyGaps = 0;
          for (const t of parsed.teachers!) {
            const g = analyzeTeacherGaps(t.id, parsed.slots!, legacyNumDays, morningCount);
            if (g.totalGaps > (upgradedConfig.maxTeacherGapsPerWeek ?? 2)) return true;
            totalLegacyGaps += g.totalGaps;
          }
          return totalLegacyGaps > 10;
        })();
        const hasEnglishSessionViolation = (() => {
          const seen = new Set<string>();
          for (const s of parsed.slots!) {
            if (s.isFlagSalute || s.subject !== 'Tiếng Anh') continue;
            const k = `${s.classId}|${s.day}|${s.period < morningCount ? 'am' : 'pm'}`;
            if (seen.has(k)) return true;
            seen.add(k);
          }
          return false;
        })();
        const hasMathLitSessionViolation = (() => {
          const sessGroups = new Map<string, number[]>();
          const dayCounts = new Map<string, number>();
          const classSubjHalves = new Map<string, Set<number>>();
          for (const s of parsed.slots!) {
            if (s.isFlagSalute) continue;
            const mlKey = getMathOrLitSubjectKey(s.subject);
            if (!mlKey) continue;
            const isAf = s.period >= morningCount;
            const k = `${s.classId}|${s.day}|${isAf ? 'pm' : 'am'}|${mlKey}`;
            const arr = sessGroups.get(k) ?? [];
            arr.push(s.period);
            sessGroups.set(k, arr);

            const dk = `${s.classId}|${s.day}|${mlKey}`;
            dayCounts.set(dk, (dayCounts.get(dk) ?? 0) + 1);

            const csk = `${s.classId}|${mlKey}`;
            let hSet = classSubjHalves.get(csk);
            if (!hSet) {
              hSet = new Set<number>();
              classSubjHalves.set(csk, hSet);
            }
            hSet.add(s.day * 2 + (isAf ? 1 : 0));
          }
          for (const ps of sessGroups.values()) {
            if (ps.length > 2) return true;
            if (ps.length === 2) {
              ps.sort((a, b) => a - b);
              if (ps[1] - ps[0] !== 1) return true;
            }
          }
          for (const cnt of dayCounts.values()) {
            if (cnt > 2) return true;
          }
          for (const hSet of classSubjHalves.values()) {
            const sorted = Array.from(hSet).sort((a, b) => a - b);
            for (let i = 0; i + 1 < sorted.length; i++) {
              const diff = sorted[i + 1] - sorted[i];
              if (diff < 2 || diff > 4) return true;
            }
          }
          return false;
        })();
        const hasViolatingLegacySlot =
          hasTeacherSessionViolation ||
          hasTeacherGapViolation ||
          hasEnglishSessionViolation ||
          hasMathLitSessionViolation ||
          parsed.slots.some(
            (s) =>
              !s.isFlagSalute &&
              isBlockedClassSlot(s.day, s.period, gradeByClass.get(s.classId), upgradedConfig)
          ) ||
          parsed.slots.some((s) => {
            if (s.isFlagSalute || s.subject !== 'Tin học') return false;
            return parsed.slots!.some(
              (prev) =>
                !prev.isFlagSalute &&
                prev.classId === s.classId &&
                prev.day === s.day &&
                isItAfterPePair(prev.subject, s.subject, prev.period, s.period, morningCount)
            );
          });
        if (hasViolatingLegacySlot && !parsed.isScheduleLocked && parsed.assignments.length > 0) {
          const validLocked = parsed.slots.filter(
            (s) =>
              s.locked &&
              !s.isFlagSalute &&
              !s.isFixed &&
              !isBlockedClassSlot(s.day, s.period, gradeByClass.get(s.classId), upgradedConfig)
          );
          const refreshed = generateTimetable(
            parsed.classes,
            parsed.teachers,
            parsed.assignments,
            upgradedConfig,
            validLocked
          );
          return {
            classes: parsed.classes,
            teachers: parsed.teachers,
            assignments: parsed.assignments,
            config: upgradedConfig,
            slots: refreshed.slots,
            metrics: refreshed.metrics,
            unplaced: refreshed.unplaced,
            isScheduleLocked: false,
            activeArchiveId: null,
          };
        }
        return {
          classes: parsed.classes,
          teachers: parsed.teachers,
          assignments: parsed.assignments,
          config: upgradedConfig,
          slots: parsed.slots,
          metrics: parsed.metrics ?? null,
          unplaced: parsed.unplaced ?? [],
          isScheduleLocked: Boolean(parsed.isScheduleLocked),
          activeArchiveId: parsed.activeArchiveId ?? null,
        };
      }
    }
  } catch {
    // ignore corrupted local storage
  }

  const initialResult = generateTimetable(
    INITIAL_CLASSES,
    INITIAL_TEACHERS,
    INITIAL_ASSIGNMENTS,
    DEFAULT_CONFIG,
    []
  );

  return {
    classes: INITIAL_CLASSES,
    teachers: INITIAL_TEACHERS,
    assignments: INITIAL_ASSIGNMENTS,
    config: DEFAULT_CONFIG,
    slots: initialResult.slots,
    metrics: initialResult.metrics,
    unplaced: initialResult.unplaced,
    isScheduleLocked: false,
    activeArchiveId: null,
  };
}

const NAV_ITEMS: { id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'timetable', label: 'Thời khóa biểu', icon: CalendarRange },
  { id: 'quota', label: 'Định mức giờ dạy', icon: BarChart3 },
  { id: 'teachers', label: 'Giáo viên & Tiết bận', icon: Users },
  { id: 'assignments', label: 'Phân công giảng dạy', icon: BookOpen },
  { id: 'data', label: 'Lớp học & Excel', icon: Database },
];

function TimetableWorkspaceApp({ user }: { user: User }) {
  const { isAdmin, isEmailVerified, logout, resendVerificationEmail, refreshUser } = useAuth();
  const initial = useMemo(() => loadInitialState(), []);
  const cloudHydratedRef = useRef<boolean>(false);
  const cloudDocExistsRef = useRef<boolean>(false);
  const lastCloudHashRef = useRef<string>('');
  const [verifyingAction, setVerifyingAction] = useState(false);

  const [classes, setClasses] = useState<ClassRoom[]>(initial.classes);
  const [teachers, setTeachers] = useState<Teacher[]>(initial.teachers);
  const [assignments, setAssignments] = useState<TeachingAssignment[]>(initial.assignments);
  const [config, setConfig] = useState<ScheduleConfig>(initial.config);
  const [slots, setSlots] = useState<TimetableSlot[]>(initial.slots);
  const [metrics, setMetrics] = useState<ScheduleMetrics | null>(initial.metrics);
  const [unplaced, setUnplaced] = useState<UnplacedUnit[]>(initial.unplaced);
  const [isScheduleLocked, setIsScheduleLocked] = useState<boolean>(
    Boolean(initial.isScheduleLocked)
  );
  const [activeArchiveId, setActiveArchiveId] = useState<string | null>(
    initial.activeArchiveId ?? null
  );
  const [archives, setArchives] = useState<SavedTimetableSnapshot[]>(() => loadArchives());

  const [activeTab, setActiveTab] = useState<NavTab>(
    initial.assignments.length > 0 ? 'timetable' : 'quota'
  );
  const [undoStack, setUndoStack] = useState<TimetableSlot[][]>([]);
  const [showPrint, setShowPrint] = useState(false);
  const [printLaunchConfig, setPrintLaunchConfig] = useState<{
    scope?: PrintScope;
    studentClassId?: string;
    studentCardsPerPage?: StudentCardsPerPage;
    showTeacherName?: boolean;
    studentNote?: string;
  } | null>(null);
  const [showArchive, setShowArchive] = useState(false);
  const [showNewModal, setShowNewModal] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [isSolving, setIsSolving] = useState(false);
  const [hasPendingScheduleChanges, setHasPendingScheduleChanges] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [jumpTeacherId, setJumpTeacherId] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, sidebarCollapsed ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }, [sidebarCollapsed]);

  useEffect(() => {
    if (!isAdmin && activeTab === 'accounts') {
      setActiveTab('timetable');
    }
  }, [isAdmin, activeTab]);

  // Persist to localStorage with a short debounce to avoid synchronous serialization stalls during rapid edits
  useEffect(() => {
    const timerId = window.setTimeout(() => {
      try {
        const payload: PersistedState = {
          classes,
          teachers,
          assignments,
          config,
          slots,
          metrics,
          unplaced,
          isScheduleLocked,
          activeArchiveId,
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      } catch {
        // ignore storage quota errors
      }
    }, 220);
    return () => window.clearTimeout(timerId);
  }, [
    classes,
    teachers,
    assignments,
    config,
    slots,
    metrics,
    unplaced,
    isScheduleLocked,
    activeArchiveId,
  ]);

  // Persist archives independently so resetting sample data never erases saved timetables
  useEffect(() => {
    try {
      localStorage.setItem(ARCHIVES_STORAGE_KEY, JSON.stringify(archives));
    } catch {
      // ignore storage quota errors
    }
  }, [archives]);

  // One-time Firestore workspace & archive hydration when authenticated and email-verified
  useEffect(() => {
    if (!isEmailVerified) {
      cloudHydratedRef.current = false;
      return;
    }
    let cancelled = false;
    let inFlight = false;

    const hydrateFromCloud = async () => {
      if (cancelled || inFlight || cloudHydratedRef.current) return;
      inFlight = true;
      try {
        const [cloudWorkspace, cloudArchives] = await Promise.all([
          loadCloudWorkspace(user.uid),
          loadCloudArchives(user.uid),
        ]);
        if (cancelled) return;
        if (cloudWorkspace) {
          cloudDocExistsRef.current = true;
          const hydratedConfig = { ...DEFAULT_CONFIG, ...cloudWorkspace.config };
          setClasses(cloudWorkspace.classes);
          setTeachers(cloudWorkspace.teachers);
          setAssignments(cloudWorkspace.assignments);
          setConfig(hydratedConfig);
          setSlots(cloudWorkspace.slots);
          setIsScheduleLocked(cloudWorkspace.isScheduleLocked);
          lastCloudHashRef.current = JSON.stringify({
            classes: cloudWorkspace.classes,
            teachers: cloudWorkspace.teachers,
            assignments: cloudWorkspace.assignments,
            config: hydratedConfig,
            slots: cloudWorkspace.slots,
            isScheduleLocked: cloudWorkspace.isScheduleLocked,
          });
        }
        if (cloudArchives.length > 0) {
          setArchives((prev) => {
            const existingIds = new Set(cloudArchives.map((a) => a.id));
            const localOnly = prev.filter((a) => !existingIds.has(a.id));
            return [...cloudArchives, ...localOnly];
          });
        }
        cloudHydratedRef.current = true;
      } catch (err) {
        console.error('Could not load cloud workspace:', err);
      } finally {
        inFlight = false;
      }
    };

    void hydrateFromCloud();
    const handleOnline = () => {
      void hydrateFromCloud();
    };
    window.addEventListener('online', handleOnline);
    return () => {
      cancelled = true;
      window.removeEventListener('online', handleOnline);
    };
  }, [user.uid, isEmailVerified]);

  // Debounced cloud sync (>= 2s, skips no-op writes)
  useEffect(() => {
    if (!isEmailVerified || !cloudHydratedRef.current) return;
    const payload = {
      classes,
      teachers,
      assignments,
      config,
      slots,
      isScheduleLocked,
    };
    const nextHash = JSON.stringify(payload);
    if (nextHash === lastCloudHashRef.current) return;

    const timerId = window.setTimeout(() => {
      void saveCloudWorkspace(user.uid, payload, cloudDocExistsRef.current)
        .then(() => {
          cloudDocExistsRef.current = true;
          lastCloudHashRef.current = nextHash;
        })
        .catch((err) => {
          console.error('Cloud workspace save failed:', err);
        });
    }, 2200);

    return () => window.clearTimeout(timerId);
  }, [user.uid, isEmailVerified, classes, teachers, assignments, config, slots, isScheduleLocked]);

  const conflictReport = useMemo(
    () =>
      detectConflicts(
        slots,
        teachers,
        config.includeSaturday,
        config.maxPeriodsPerDay ?? 8,
        config.noWednesdayAfternoon ?? true,
        config.morningPeriods ?? 4,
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
      ),
    [
      slots,
      teachers,
      classes,
      assignments,
      config.includeSaturday,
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
    ]
  );

  const quotaSummaries = useMemo(
    () => calculateAllQuotas(teachers, assignments),
    [teachers, assignments]
  );

  const overQuotaCount = useMemo(
    () => quotaSummaries.filter((q) => q.status === 'over').length,
    [quotaSummaries]
  );

  const totalTeachingPeriods = useMemo(
    () =>
      assignments
        .filter(isAssignmentActive)
        .reduce((s, a) => s + a.periodsPerWeek, 0),
    [assignments]
  );

  const currentTotalGaps = useMemo(() => {
    const numDays = config.includeSaturday ? 6 : 5;
    const gapMap = analyzeAllTeacherGaps(teachers, slots, numDays, config.morningPeriods);
    let total = 0;
    for (const g of gapMap.values()) {
      total += g.totalGaps;
    }
    return total;
  }, [slots, teachers, config.includeSaturday, config.morningPeriods]);

  const activeArchiveName = useMemo(
    () => archives.find((a) => a.id === activeArchiveId)?.name ?? null,
    [archives, activeArchiveId]
  );

  const showNotice = (msg: string) => {
    setStatusNotice(msg);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setStatusNotice((prev) => (prev === msg ? null : prev));
      noticeTimerRef.current = null;
    }, 5000);
  };

  // Run CSP + Simulated Annealing Auto Scheduler preserving locked slots
  const runAutoSchedule = (
    nextClasses = classes,
    nextTeachers = teachers,
    nextAssignments = assignments,
    nextConfig = config,
    keepLocked = true,
    force = false
  ) => {
    if (isScheduleLocked && !force) {
      showNotice(
        "Thời khóa biểu đang được khóa cố định. Hãy bấm 'Mở khóa TKB' trước khi xếp lại tự động."
      );
      return;
    }
    setIsSolving(true);
    window.setTimeout(() => {
      const busyMap = new Map(
        nextTeachers.map((t) => [t.id, new Set(t.unavailableSlots)])
      );
      const classGradeMap = new Map(nextClasses.map((c) => [c.id, c.grade]));
      const lockedSlots = keepLocked
        ? slots.filter(
            (s) =>
              s.locked &&
              !s.isFlagSalute &&
              !s.isFixed &&
              !isBlockedClassSlot(s.day, s.period, classGradeMap.get(s.classId), nextConfig) &&
              !(s.teacherId && busyMap.get(s.teacherId)?.has(slotKey(s.day, s.period)))
          )
        : [];
      const res = generateTimetable(
        nextClasses,
        nextTeachers,
        nextAssignments,
        nextConfig,
        lockedSlots
      );
      setUndoStack((prev) => [...prev.slice(-24), slots]);
      setSlots(res.slots);
      setMetrics(res.metrics);
      setUnplaced(res.unplaced);
      setActiveArchiveId(null);
      setHasPendingScheduleChanges(false);
      setIsSolving(false);
      showNotice(
        `Đã xếp xong ${res.metrics.totalPlaced}/${res.metrics.totalRequired} tiết (${res.metrics.totalTeacherGaps} lủng tiết GV, tiết đôi ${res.metrics.doublePeriodsSatisfied}/${res.metrics.doublePeriodsRequested}) trong ${res.metrics.elapsedMs}ms.`
      );
    }, 20);
  };

  // One-click Conflict Auto-Resolver: first tries minimal local swaps preserving manual edits;
  // falls back to full auto-scheduler if structural conflicts remain.
  const handleAutoFixConflicts = () => {
    if (isScheduleLocked) {
      showNotice(
        "Thời khóa biểu đang được khóa cố định. Hãy bấm 'Mở khóa TKB' trước khi khắc phục xung đột."
      );
      return;
    }
    if (conflictReport.conflicts.length === 0) {
      showNotice('Thời khóa biểu hiện tại không còn xung đột nào.');
      return;
    }
    setIsSolving(true);
    window.setTimeout(() => {
      const repair = resolveTimetableConflicts(slots, classes, teachers, assignments, config);
      if (repair.remainingConflictCount === 0 && repair.swapsApplied > 0) {
        setUndoStack((prev) => [...prev.slice(-24), slots]);
        setSlots(repair.slots);
        setActiveArchiveId(null);
        setIsSolving(false);
        showNotice(
          `Đã tự động khắc phục toàn bộ ${repair.initialConflictCount} xung đột chỉ với ${repair.swapsApplied} lần hoán đổi cục bộ (giữ nguyên tối đa lịch hiện tại).`
        );
        return;
      }

      // Structural conflicts remain -> run full auto-scheduler keeping valid locked slots
      const busyMap = new Map(teachers.map((t) => [t.id, new Set(t.unavailableSlots)]));
      const classGradeMap = new Map(classes.map((c) => [c.id, c.grade]));
      const lockedSlots = slots.filter(
        (s) =>
          s.locked &&
          !s.isFlagSalute &&
          !s.isFixed &&
          !isBlockedClassSlot(s.day, s.period, classGradeMap.get(s.classId), config) &&
          !(s.teacherId && busyMap.get(s.teacherId)?.has(slotKey(s.day, s.period)))
      );
      const res = generateTimetable(classes, teachers, assignments, config, lockedSlots);
      const afterReport = detectConflicts(
        res.slots,
        teachers,
        config.includeSaturday,
        config.maxPeriodsPerDay ?? 8,
        config.noWednesdayAfternoon ?? true,
        config.morningPeriods ?? 4,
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

      // Prefer whichever result has fewer conflicts
      const useFullRes =
        afterReport.conflicts.length <= repair.remainingConflictCount || repair.swapsApplied === 0;
      setUndoStack((prev) => [...prev.slice(-24), slots]);
      if (useFullRes) {
        setSlots(res.slots);
        setMetrics(res.metrics);
        setUnplaced(res.unplaced);
        setHasPendingScheduleChanges(false);
        showNotice(
          afterReport.conflicts.length === 0
            ? `Đã khắc phục hoàn toàn ${repair.initialConflictCount} xung đột và tối ưu lại thời khóa biểu (${res.metrics.elapsedMs}ms).`
            : `Đã giảm xung đột từ ${repair.initialConflictCount} xuống còn ${afterReport.conflicts.length} (kiểm tra lại các tiết bận / tiết cố định quá chặt).`
        );
      } else {
        setSlots(repair.slots);
        showNotice(
          `Đã giảm xung đột từ ${repair.initialConflictCount} xuống còn ${repair.remainingConflictCount} bằng ${repair.swapsApplied} lần hoán đổi cục bộ.`
        );
      }
      setActiveArchiveId(null);
      setIsSolving(false);
    }, 20);
  };

  // Manual Drag & Drop or Click-to-Swap inside the same class
  const handleSwapCells = (
    src: { classId: string; day: number; period: number },
    tgt: { classId: string; day: number; period: number }
  ) => {
    if (isScheduleLocked) {
      showNotice(
        "Thời khóa biểu đang được khóa cố định. Hãy bấm 'Mở khóa TKB' để chỉnh sửa."
      );
      return;
    }
    if (src.classId !== tgt.classId) return;
    if (src.day === tgt.day && src.period === tgt.period) return;
    if ((src.day === 0 && src.period === 0) || (tgt.day === 0 && tgt.period === 0)) return;
    const targetCls = classes.find((c) => c.id === tgt.classId);
    if (isBlockedClassSlot(tgt.day, tgt.period, targetCls?.grade, config)) return;

    const srcSlotCheck = slots.find(
      (s) => s.classId === src.classId && s.day === src.day && s.period === src.period
    );
    const tgtSlotCheck = slots.find(
      (s) => s.classId === tgt.classId && s.day === tgt.day && s.period === tgt.period
    );
    if (!srcSlotCheck || srcSlotCheck.locked || srcSlotCheck.isFlagSalute || srcSlotCheck.isFixed) {
      return;
    }
    if (tgtSlotCheck && (tgtSlotCheck.locked || tgtSlotCheck.isFlagSalute || tgtSlotCheck.isFixed)) {
      showNotice('Ô đích đang được khóa hoặc là tiết cố định, không thể hoán đổi.');
      return;
    }

    setUndoStack((prev) => [...prev.slice(-24), slots]);
    setActiveArchiveId(null);

    setSlots((prev) => {
      const srcIdx = prev.findIndex(
        (s) => s.classId === src.classId && s.day === src.day && s.period === src.period
      );
      const tgtIdx = prev.findIndex(
        (s) => s.classId === tgt.classId && s.day === tgt.day && s.period === tgt.period
      );

      if (srcIdx === -1) return prev;
      const next = [...prev];

      if (tgtIdx !== -1) {
        const sObj = next[srcIdx];
        const tObj = next[tgtIdx];
        next[srcIdx] = { ...sObj, day: tgt.day, period: tgt.period };
        next[tgtIdx] = { ...tObj, day: src.day, period: src.period };
      } else {
        // Move into empty 'X' slot
        next[srcIdx] = { ...next[srcIdx], day: tgt.day, period: tgt.period };
      }
      return next;
    });
  };

  const handleUndo = () => {
    if (isScheduleLocked) {
      showNotice("Thời khóa biểu đang được khóa cố định. Hãy bấm 'Mở khóa TKB' để hoàn tác.");
      return;
    }
    if (undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setSlots(previous);
    setActiveArchiveId(null);
  };

  const handleToggleLockSlot = (slotId: string) => {
    if (isScheduleLocked) {
      showNotice(
        "Thời khóa biểu đang khóa toàn bộ. Hãy bấm 'Mở khóa TKB' để thay đổi khóa từng tiết."
      );
      return;
    }
    const targetSlot = slots.find((s) => s.id === slotId);
    if (targetSlot?.isFixed) {
      showNotice(
        'Đây là tiết dạy cố định của giáo viên. Vui lòng chỉnh sửa hoặc gỡ tại mục Giáo viên & Tiết bận.'
      );
      return;
    }
    setSlots((prev) =>
      prev.map((s) =>
        s.id === slotId && !s.isFlagSalute && !s.isFixed ? { ...s, locked: !s.locked } : s
      )
    );
  };

  const handleUnlockAll = () => {
    if (isScheduleLocked) {
      showNotice("Thời khóa biểu đang khóa toàn bộ. Hãy bấm 'Mở khóa TKB' trước.");
      return;
    }
    setSlots((prev) =>
      prev.map((s) => (s.isFlagSalute || s.isFixed ? s : { ...s, locked: false }))
    );
  };

  const handleToggleScheduleLock = () => {
    setIsScheduleLocked((prev) => {
      const next = !prev;
      showNotice(
        next
          ? 'Đã khóa cố định Thời khóa biểu hiện tại (chống xếp đè và kéo thả nhầm).'
          : 'Đã mở khóa Thời khóa biểu — bạn có thể kéo thả hoặc xếp lại tự động.'
      );
      return next;
    });
  };

  const handleSaveSnapshot = ({
    name,
    note,
    lockArchive,
    lockCurrentSchedule,
  }: {
    name: string;
    note: string;
    lockArchive: boolean;
    lockCurrentSchedule: boolean;
  }) => {
    const id = `tkb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const snapshot: SavedTimetableSnapshot = {
      id,
      name,
      note: note || undefined,
      savedAt: new Date().toISOString(),
      locked: lockArchive,
      semester: config.semester,
      schoolYear: config.schoolYear,
      effectiveDate: config.effectiveDate,
      config: { ...config },
      slots: slots.map((s) => ({ ...s })),
      metrics: metrics ? { ...metrics } : null,
      unplaced: unplaced.map((u) => ({ ...u })),
      stats: {
        totalPlaced: metrics?.totalPlaced ?? slots.length,
        totalRequired: metrics?.totalRequired ?? slots.length,
        conflictCount: conflictReport.conflicts.length,
        totalGaps: currentTotalGaps,
        classCount: classes.length,
        teacherCount: teachers.length,
      },
    };
    setArchives((prev) => [snapshot, ...prev]);
    setActiveArchiveId(id);
    if (lockCurrentSchedule) {
      setIsScheduleLocked(true);
    }
    if (isEmailVerified) {
      void saveCloudArchive(user.uid, snapshot, classes, teachers, assignments).catch((err) => {
        console.error('Cloud archive save failed:', err);
      });
    }
    showNotice(
      `Đã lưu trữ thời khóa biểu "${name}"${lockCurrentSchedule ? ' và khóa cố định TKB hiện tại' : ''}.`
    );
  };

  const handleRestoreSnapshot = (snapshot: SavedTimetableSnapshot) => {
    setUndoStack((prev) => [...prev.slice(-24), slots]);
    setSlots(snapshot.slots.map((s) => ({ ...s })));
    setConfig({ ...DEFAULT_CONFIG, ...(snapshot.config ?? {}) });
    setMetrics(snapshot.metrics ? { ...snapshot.metrics } : null);
    setUnplaced((snapshot.unplaced ?? []).map((u) => ({ ...u })));
    setActiveArchiveId(snapshot.id);
    setIsScheduleLocked(Boolean(snapshot.locked));
    setActiveTab('timetable');
    setShowArchive(false);
    showNotice(
      `Đã mở lại bản lưu "${snapshot.name}"${snapshot.locked ? ' (đang bật khóa cố định)' : ''}.`
    );
  };

  const handleToggleArchiveLock = (id: string) => {
    setArchives((prev) =>
      prev.map((item) => (item.id === id ? { ...item, locked: !item.locked } : item))
    );
  };

  const handleRenameArchive = (id: string, nextName: string, nextNote: string) => {
    setArchives((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, name: nextName, note: nextNote || undefined } : item
      )
    );
    if (isEmailVerified) {
      void renameCloudArchive(user.uid, id, nextName).catch((err) => {
        console.error('Cloud archive rename failed:', err);
      });
    }
    showNotice(`Đã cập nhật tên bản lưu thành "${nextName}".`);
  };

  const handleDeleteArchive = (id: string) => {
    const target = archives.find((a) => a.id === id);
    if (!target || target.locked) return;
    setArchives((prev) => prev.filter((item) => item.id !== id));
    if (activeArchiveId === id) {
      setActiveArchiveId(null);
    }
    if (isEmailVerified) {
      void deleteCloudArchive(user.uid, id).catch((err) => {
        console.error('Cloud archive delete failed:', err);
      });
    }
    showNotice(`Đã xóa bản lưu "${target.name}".`);
  };

  const handleImportSnapshot = (snapshot: SavedTimetableSnapshot) => {
    const uniqueId = archives.some((a) => a.id === snapshot.id)
      ? `tkb_imp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
      : snapshot.id;
    const normalized: SavedTimetableSnapshot = {
      ...snapshot,
      id: uniqueId,
      config: { ...DEFAULT_CONFIG, ...(snapshot.config ?? {}) },
      slots: snapshot.slots.map((s) => ({ ...s })),
      unplaced: (snapshot.unplaced ?? []).map((u) => ({ ...u })),
    };
    setArchives((prev) => [normalized, ...prev]);
    showNotice(`Đã nhập bản lưu "${normalized.name}" vào kho lưu trữ.`);
  };

  const handleCreateNewTimetable = (payload: CreateNewTimetablePayload) => {
    if (payload.archiveCurrentFirst && slots.length > 0) {
      const backupId = `tkb_auto_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const backupSnap: SavedTimetableSnapshot = {
        id: backupId,
        name: payload.archiveName,
        note: 'Bản sao lưu tự động trước khi tạo mới Thời khóa biểu',
        savedAt: new Date().toISOString(),
        locked: true,
        semester: config.semester,
        schoolYear: config.schoolYear,
        effectiveDate: config.effectiveDate,
        config: { ...config },
        slots: slots.map((s) => ({ ...s })),
        metrics: metrics ? { ...metrics } : null,
        unplaced: unplaced.map((u) => ({ ...u })),
        stats: {
          totalPlaced: metrics?.totalPlaced ?? slots.length,
          totalRequired: metrics?.totalRequired ?? slots.length,
          conflictCount: conflictReport.conflicts.length,
          totalGaps: currentTotalGaps,
          classCount: classes.length,
          teacherCount: teachers.length,
        },
      };
      setArchives((prev) => [backupSnap, ...prev]);
    }

    const nextConfig: ScheduleConfig = {
      ...config,
      semester: payload.semester,
      schoolYear: payload.schoolYear,
      effectiveDate: payload.effectiveDate,
      includeSaturday: payload.includeSaturday,
      noWednesdayAfternoon: payload.noWednesdayAfternoon,
      noGrade9FridayAfternoon: payload.noGrade9FridayAfternoon,
      noGrade8FridayMorning: payload.noGrade8FridayMorning,
      englishMaxOnePerSession: payload.englishMaxOnePerSession,
      mathLitMaxTwoAdjacentPerSession: payload.mathLitMaxTwoAdjacentPerSession,
      gdtcMaxOnePerDaySpaced: payload.gdtcMaxOnePerDaySpaced,
      gdtcRequireDoublePeriod: payload.gdtcRequireDoublePeriod,
      noItAfterPe: payload.noItAfterPe,
      noMusicArtOverlap: payload.noMusicArtOverlap,
      homeroomTeachMondayMorning: payload.homeroomTeachMondayMorning,
      teacherBothMorningAndAfternoon: payload.teacherBothMorningAndAfternoon,
      maxTeacherSessionsPerWeek: payload.maxTeacherSessionsPerWeek,
      maxTeacherFiveSessionsEnabled: payload.maxTeacherSessionsPerWeek === 5,
      maxTeacherFiveSessionsMode: 'max5',
      maxTeacherSixSessionsEnabled: payload.maxTeacherSessionsPerWeek >= 5,
      maxTeacherSixSessionsMode:
        payload.maxTeacherSessionsPerWeek === 6
          ? payload.preferTeacherUnderSixSessionsPerWeek
            ? 'max6_pref_under6'
            : 'max6'
          : payload.maxTeacherSessionsPerWeek >= 7
            ? payload.preferTeacherSixSessionsPerWeek
              ? 'range6_7_pref6'
              : 'max7'
            : 'max6',
      preferTeacherSixSessionsPerWeek: payload.preferTeacherSixSessionsPerWeek,
      preferTeacherUnderSixSessionsPerWeek: payload.preferTeacherUnderSixSessionsPerWeek,
      maxTeacherGapsPerWeek: payload.maxTeacherGapsPerWeek,
      limitTeacherFourPerSessionAndSevenPerDay: payload.limitTeacherFourPerSessionAndSevenPerDay,
    };

    setIsScheduleLocked(false);
    setActiveArchiveId(null);
    setShowNewModal(false);

    if (payload.mode === 'fresh_auto') {
      setConfig(nextConfig);
      setActiveTab('timetable');
      runAutoSchedule(classes, teachers, assignments, nextConfig, false, true);
    } else if (payload.mode === 'blank_slots') {
      setUndoStack((prev) => [...prev.slice(-24), slots]);
      setConfig(nextConfig);
      const flagSaluteOnly: TimetableSlot[] = classes.map((cls) => ({
        id: `flag-${cls.id}`,
        classId: cls.id,
        day: 0,
        period: 0,
        subject: 'Chào Cờ',
        teacherId: null,
        assignmentId: null,
        locked: true,
        isFlagSalute: true,
      }));
      const numDaysNext = nextConfig.includeSaturday ? 6 : 5;
      const validClassIds = new Set(classes.map((c) => c.id));
      const classGradeMap = new Map(classes.map((c) => [c.id, c.grade]));
      const asgnLookup = new Map(assignments.map((a) => [a.id, a]));
      const usedCellKeys = new Set(flagSaluteOnly.map((s) => `${s.classId}|${s.day}|${s.period}`));
      const fixedInitSlots: TimetableSlot[] = [];
      for (const t of teachers) {
        const unavailSet = new Set(t.unavailableSlots);
        for (const fs of t.fixedSlots ?? []) {
          if (fs.day < 0 || fs.day >= numDaysNext) continue;
          if (fs.day === 0 && fs.period === 0) continue;
          if (isBlockedClassSlot(fs.day, fs.period, classGradeMap.get(fs.classId), nextConfig)) {
            continue;
          }
          if (!validClassIds.has(fs.classId)) continue;
          if (unavailSet.has(slotKey(fs.day, fs.period))) continue;
          const asgn = asgnLookup.get(fs.assignmentId);
          if (!asgn || asgn.teacherId !== t.id || asgn.classId !== fs.classId) continue;
          const ck = `${fs.classId}|${fs.day}|${fs.period}`;
          if (usedCellKeys.has(ck)) continue;
          usedCellKeys.add(ck);
          fixedInitSlots.push({
            id: `fixed-${fs.classId}-${fs.day}-${fs.period}-${t.id}`,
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
      setSlots([...flagSaluteOnly, ...fixedInitSlots]);
      setMetrics(null);
      setUnplaced([]);
      setActiveTab('timetable');
      showNotice(
        `Đã tạo bảng Thời khóa biểu trống (${payload.semester} · ${payload.schoolYear}${
          fixedInitSlots.length > 0 ? ` · giữ ${fixedInitSlots.length} tiết cố định` : ''
        }${payload.archiveCurrentFirst ? ' — đã lưu trữ bản cũ' : ''}).`
      );
    } else {
      setUndoStack((prev) => [...prev.slice(-24), slots]);
      setConfig(nextConfig);
      setClasses([]);
      setTeachers([]);
      setAssignments([]);
      setSlots([]);
      setMetrics(null);
      setUnplaced([]);
      setActiveTab('data');
      showNotice(
        `Đã tạo mới trắng hoàn toàn (${payload.semester} · ${payload.schoolYear}). Hãy nhập danh sách lớp, giáo viên hoặc tải tệp Excel mới.`
      );
    }
  };

  const handleToggleSaturday = (enabled: boolean) => {
    if (isScheduleLocked) {
      showNotice(
        "Thời khóa biểu đang được khóa cố định. Hãy bấm 'Mở khóa TKB' trước khi đổi cấu hình Thứ 7."
      );
      return;
    }
    const nextConfig = { ...config, includeSaturday: enabled };
    setConfig(nextConfig);
    setHasPendingScheduleChanges(true);
    showNotice(
      `Đã ${enabled ? 'bật' : 'tắt'} học ngày Thứ 7 — bấm "Xếp TKB tự động" để tiến hành xếp thời khóa biểu.`
    );
  };

  const handleUpdateConfig = (nextConfig: ScheduleConfig) => {
    const scheduleStructureChanged =
      nextConfig.includeSaturday !== config.includeSaturday ||
      (nextConfig.noWednesdayAfternoon ?? true) !== (config.noWednesdayAfternoon ?? true) ||
      (nextConfig.noGrade9FridayAfternoon ?? true) !== (config.noGrade9FridayAfternoon ?? true) ||
      (nextConfig.noGrade8FridayMorning ?? true) !== (config.noGrade8FridayMorning ?? true) ||
      (nextConfig.maxPeriodsPerDay ?? 8) !== (config.maxPeriodsPerDay ?? 8) ||
      (nextConfig.preferMaxSevenPeriodsPerDay ?? true) !==
        (config.preferMaxSevenPeriodsPerDay ?? true) ||
      (nextConfig.minTeacherPeriodsPerSession ?? 2) !== (config.minTeacherPeriodsPerSession ?? 2) ||
      (nextConfig.preferTeacherThreePeriodsPerSession ?? true) !==
        (config.preferTeacherThreePeriodsPerSession ?? true) ||
      (nextConfig.maxTeacherSessionsPerWeek ?? 5) !== (config.maxTeacherSessionsPerWeek ?? 5) ||
      nextConfig.maxTeacherFiveSessionsEnabled !== config.maxTeacherFiveSessionsEnabled ||
      nextConfig.maxTeacherFiveSessionsMode !== config.maxTeacherFiveSessionsMode ||
      nextConfig.maxTeacherSixSessionsEnabled !== config.maxTeacherSixSessionsEnabled ||
      nextConfig.maxTeacherSixSessionsMode !== config.maxTeacherSixSessionsMode ||
      (nextConfig.preferTeacherSixSessionsPerWeek ?? true) !==
        (config.preferTeacherSixSessionsPerWeek ?? true) ||
      (nextConfig.preferTeacherUnderSixSessionsPerWeek ?? true) !==
        (config.preferTeacherUnderSixSessionsPerWeek ?? true) ||
      (nextConfig.maxTeacherGapsPerWeek ?? 2) !== (config.maxTeacherGapsPerWeek ?? 2) ||
      (nextConfig.limitTeacherFourPerSessionAndSevenPerDay ?? true) !==
        (config.limitTeacherFourPerSessionAndSevenPerDay ?? true) ||
      (nextConfig.hdtnMaxOnePerDay ?? true) !== (config.hdtnMaxOnePerDay ?? true) ||
      (nextConfig.gdtcMaxOnePerDaySpaced ?? true) !== (config.gdtcMaxOnePerDaySpaced ?? true) ||
      (nextConfig.gdtcRequireDoublePeriod ?? false) !== (config.gdtcRequireDoublePeriod ?? false) ||
      (nextConfig.englishMaxOnePerSession ?? true) !== (config.englishMaxOnePerSession ?? true) ||
      (nextConfig.mathLitMaxTwoAdjacentPerSession ?? true) !==
        (config.mathLitMaxTwoAdjacentPerSession ?? true) ||
      (nextConfig.noItAfterPe ?? true) !== (config.noItAfterPe ?? true) ||
      (nextConfig.noMusicArtOverlap ?? true) !== (config.noMusicArtOverlap ?? true) ||
      (nextConfig.homeroomTeachMondayMorning ?? true) !==
        (config.homeroomTeachMondayMorning ?? true) ||
      (nextConfig.teacherBothMorningAndAfternoon ?? true) !==
        (config.teacherBothMorningAndAfternoon ?? true) ||
      normalizeConstraintPriorityOrder(nextConfig.constraintPriorityOrder).join('|') !==
        normalizeConstraintPriorityOrder(config.constraintPriorityOrder).join('|');
    setConfig(nextConfig);
    if (scheduleStructureChanged) {
      setHasPendingScheduleChanges(true);
      showNotice(
        'Đã lưu cấu hình & trật tự ưu tiên — bấm "Xếp TKB tự động" sau khi chọn xong để tiến hành xếp thời khóa biểu.'
      );
    }
  };

  const handleToggleTeacherBusy = (teacherId: string, day: number, period: number) => {
    if (day === 0 && period === 0) return;
    if (isBlockedSchoolSlot(day, period, config)) return;
    const k = slotKey(day, period);
    const target = teachers.find((t) => t.id === teacherId);
    if (!target) return;
    const wasBusy = target.unavailableSlots.includes(k);
    const nextTeachers = teachers.map((t) => {
      if (t.id !== teacherId) return t;
      return {
        ...t,
        unavailableSlots: wasBusy
          ? t.unavailableSlots.filter((x) => x !== k)
          : [...t.unavailableSlots, k],
        fixedSlots: !wasBusy
          ? (t.fixedSlots ?? []).filter((fs) => !(fs.day === day && fs.period === period))
          : t.fixedSlots,
      };
    });
    setTeachers(nextTeachers);
    setHasPendingScheduleChanges(true);
    showNotice(
      wasBusy
        ? `Đã bỏ đánh dấu tiết bận của GV ${target.shortName} — bấm "Xếp TKB tự động" để xếp lại thời khóa biểu.`
        : `Đã đánh dấu tiết bận của GV ${target.shortName} — bấm "Xếp TKB tự động" để xếp lại thời khóa biểu.`
    );
  };

  const handleAddTeacher = (teacher: Teacher) => {
    setTeachers((prev) => [...prev, teacher]);
    setHasPendingScheduleChanges(true);
    showNotice(`Đã thêm giáo viên ${teacher.id} - ${teacher.fullName}.`);
  };

  const handleUpdateTeacher = (updated: Teacher) => {
    const prevTeacher = teachers.find((t) => t.id === updated.id);
    const nextTeachers = teachers.map((t) => (t.id === updated.id ? updated : t));
    setTeachers(nextTeachers);

    const prevBusy = [...(prevTeacher?.unavailableSlots ?? [])].sort().join(',');
    const nextBusy = [...updated.unavailableSlots].sort().join(',');
    const busyChanged = prevBusy !== nextBusy;

    const serializeFixed = (list?: Teacher['fixedSlots']) =>
      [...(list ?? [])]
        .map((fs) => `${fs.day}-${fs.period}-${fs.assignmentId}-${fs.classId}-${fs.subject}`)
        .sort()
        .join('|');
    const fixedChanged =
      serializeFixed(prevTeacher?.fixedSlots) !== serializeFixed(updated.fixedSlots);

    const homeroomChanged =
      prevTeacher?.homeroomClassId !== updated.homeroomClassId ||
      prevTeacher?.roles.includes('homeroom') !== updated.roles.includes('homeroom');

    const maxSessionsChanged =
      (prevTeacher?.maxSessionsPerWeek ?? 0) !== (updated.maxSessionsPerWeek ?? 0);

    if (busyChanged || fixedChanged || homeroomChanged || maxSessionsChanged) {
      setHasPendingScheduleChanges(true);
      showNotice(
        `Đã lưu thay đổi của GV ${updated.shortName} — bấm "Xếp TKB tự động" sau khi chọn xong để xếp lại thời khóa biểu.`
      );
    } else {
      showNotice(`Đã cập nhật thông tin giáo viên ${updated.id} - ${updated.fullName}.`);
    }
  };

  const handleDeleteTeacher = (teacherId: string) => {
    setTeachers((prev) => prev.filter((t) => t.id !== teacherId));
    setAssignments((prev) => prev.filter((a) => a.teacherId !== teacherId));
    setSlots((prev) => prev.filter((s) => s.teacherId !== teacherId));
    setHasPendingScheduleChanges(true);
    showNotice(
      `Đã xóa giáo viên ${teacherId} và các phân công liên quan — bấm "Xếp TKB tự động" để sắp xếp lại.`
    );
  };

  const handleAddAssignment = (asgn: TeachingAssignment) => {
    setAssignments((prev) => [asgn, ...prev]);
    setHasPendingScheduleChanges(true);
  };

  const handleUpdateAssignment = (updated: TeachingAssignment) => {
    const prevAssignment = assignments.find((a) => a.id === updated.id);
    const wasActive = prevAssignment ? isAssignmentActive(prevAssignment) : true;
    const nowActive = isAssignmentActive(updated);

    setAssignments((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
    setHasPendingScheduleChanges(true);

    if (!nowActive) {
      setSlots((prev) => prev.filter((s) => s.assignmentId !== updated.id));
    }

    if (wasActive && !nowActive) {
      showNotice(
        `Đã tạm nghỉ môn ${updated.subject} (${updated.classId}). Các tiết cũ đã được gỡ khỏi lưới — bấm "Xếp TKB tự động" để sắp xếp lại.`
      );
    } else if (!wasActive && nowActive) {
      showNotice(
        `Đã bật lại hoạt động môn ${updated.subject} (${updated.classId}) — bấm "Xếp TKB tự động" để xếp vào thời khóa biểu.`
      );
    }

    // Keep teacher fixedSlots synchronized when an assignment's teacher, class, subject, or weekly count changes
    setTeachers((prev) =>
      prev.map((t) => {
        if (!t.fixedSlots?.some((fs) => fs.assignmentId === updated.id)) return t;
        if (t.id !== updated.teacherId) {
          return {
            ...t,
            fixedSlots: t.fixedSlots.filter((fs) => fs.assignmentId !== updated.id),
          };
        }
        let keptForAsgn = 0;
        const nextFixed = t.fixedSlots.flatMap((fs) => {
          if (fs.assignmentId !== updated.id) return [fs];
          if (keptForAsgn >= updated.periodsPerWeek) return [];
          keptForAsgn++;
          return [{ ...fs, classId: updated.classId, subject: updated.subject }];
        });
        return { ...t, fixedSlots: nextFixed };
      })
    );
  };

  const handleDeleteAssignment = (id: string) => {
    setAssignments((prev) => prev.filter((a) => a.id !== id));
    setSlots((prev) => prev.filter((s) => s.assignmentId !== id));
    setHasPendingScheduleChanges(true);
    setTeachers((prev) =>
      prev.map((t) =>
        t.fixedSlots?.some((fs) => fs.assignmentId === id)
          ? { ...t, fixedSlots: t.fixedSlots.filter((fs) => fs.assignmentId !== id) }
          : t
      )
    );
  };

  const handleAddClass = (cls: ClassRoom) => {
    setClasses((prev) => [...prev, cls]);
    setHasPendingScheduleChanges(true);
  };

  const handleDeleteClass = (classId: string) => {
    setClasses((prev) => prev.filter((c) => c.id !== classId));
    setAssignments((prev) => prev.filter((a) => a.classId !== classId));
    setSlots((prev) => prev.filter((s) => s.classId !== classId));
    setHasPendingScheduleChanges(true);
    setTeachers((prev) =>
      prev.map((t) =>
        t.fixedSlots?.some((fs) => fs.classId === classId)
          ? { ...t, fixedSlots: t.fixedSlots.filter((fs) => fs.classId !== classId) }
          : t
      )
    );
  };

  const handleImportData = (data: ImportedDataResult) => {
    const nextClasses = data.classes ?? classes;
    const nextTeachers = data.teachers ?? teachers;
    const nextAssignments = data.assignments ?? assignments;
    if (data.classes) setClasses(nextClasses);
    if (data.teachers) setTeachers(nextTeachers);
    if (data.assignments) setAssignments(nextAssignments);

    setIsScheduleLocked(false);
    setActiveArchiveId(null);
    setHasPendingScheduleChanges(true);
    showNotice(
      `Đã nhập dữ liệu từ Excel (${data.summary.join(' · ')}) — bấm "Xếp TKB tự động" để tiến hành xếp thời khóa biểu.`
    );
  };

  const handleResetSampleData = () => {
    localStorage.removeItem(STORAGE_KEY);
    setClasses(INITIAL_CLASSES);
    setTeachers(INITIAL_TEACHERS);
    setAssignments(INITIAL_ASSIGNMENTS);
    setConfig(DEFAULT_CONFIG);
    setUndoStack([]);
    setIsScheduleLocked(false);
    setActiveArchiveId(null);
    setHasPendingScheduleChanges(true);
    const flagOnly: TimetableSlot[] = INITIAL_CLASSES.map((cls) => ({
      id: `flag-${cls.id}`,
      classId: cls.id,
      day: 0,
      period: 0,
      subject: 'Chào Cờ',
      teacherId: null,
      assignmentId: null,
      locked: true,
      isFlagSalute: true,
    }));
    setSlots(flagOnly);
    setMetrics(null);
    setUnplaced([]);
    showNotice(
      'Đã khôi phục dữ liệu mẫu ban đầu (12 lớp & 26 GV) — bấm "Xếp TKB tự động" để tiến hành xếp thời khóa biểu.'
    );
  };

  const handleExportTimetableExcel = async () => {
    try {
      await exportTimetableToExcel(classes, teachers, assignments, slots, config);
      showNotice('Đã xuất tệp Excel Thời khóa biểu định dạng màu sắc & kẻ khung (.xlsx).');
    } catch (err) {
      console.error('Excel export error:', err);
      showNotice('Không thể xuất tệp Excel. Vui lòng thử lại.');
    }
  };

  const handleExportAssignmentsExcel = async () => {
    try {
      await exportAssignmentsToExcel(classes, teachers, assignments, config);
      showNotice('Đã xuất tệp Excel Phân công giảng dạy định dạng màu sắc & chuẩn nhập lại (.xlsx).');
    } catch (err) {
      console.error('Assignments Excel export error:', err);
      showNotice('Không thể xuất tệp Excel phân công giảng dạy. Vui lòng thử lại.');
    }
  };

  const visibleNavItems = useMemo(
    () =>
      isAdmin
        ? [...NAV_ITEMS, { id: 'accounts' as NavTab, label: 'Quản lý tài khoản', icon: ShieldCheck }]
        : NAV_ITEMS,
    [isAdmin]
  );

  const currentNavLabel =
    visibleNavItems.find((n) => n.id === activeTab)?.label ?? 'Thời khóa biểu';

  return (
    <>
      <div className="no-print min-h-screen bg-slate-50 flex">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          onClick={() => setMobileMenuOpen(false)}
          className="fixed inset-0 bg-slate-900/40 z-30 lg:hidden no-print"
        />
      )}

      {/* Left Sidebar Navigation */}
      <aside
        className={`no-print fixed top-0 left-0 z-40 h-screen w-[252px] shrink-0 bg-white border-r border-slate-200 flex flex-col transition-transform duration-200 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        } ${sidebarCollapsed ? 'lg:hidden' : 'lg:sticky lg:translate-x-0'}`}
      >
        <div className="h-14 px-4 flex items-center justify-between gap-2 border-b border-slate-200">
          <div className="min-w-0">
            <div className="text-sm font-bold text-slate-900 tracking-tight truncate">
              TH&amp;THCS Nguyễn Đình Anh
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSidebarCollapsed(true)}
            title="Ẩn thanh điều hướng để mở rộng giao diện"
            aria-label="Ẩn thanh điều hướng"
            className="hidden lg:inline-flex p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md shrink-0 cursor-pointer transition-colors"
          >
            <PanelLeftClose className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            aria-label="Đóng menu điều hướng"
            className="lg:hidden p-1 text-slate-500 hover:text-slate-900"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;

            let rightMeta: React.ReactNode = null;
            if (item.id === 'timetable' && conflictReport.conflicts.length > 0) {
              rightMeta = (
                <span className="font-mono text-[11px] font-bold text-red-700">
                  {conflictReport.conflicts.length} trùng
                </span>
              );
            } else if (item.id === 'quota' && overQuotaCount > 0) {
              rightMeta = (
                <span className="font-mono text-[11px] font-semibold text-red-700">
                  {overQuotaCount} vượt
                </span>
              );
            } else if (item.id === 'teachers') {
              rightMeta = (
                <span className="font-mono text-[11px] text-slate-400">
                  {teachers.length}
                </span>
              );
            } else if (item.id === 'assignments') {
              rightMeta = (
                <span className="font-mono text-[11px] text-slate-400">
                  {totalTeachingPeriods}t
                </span>
              );
            } else if (item.id === 'data') {
              rightMeta = (
                <span className="font-mono text-[11px] text-slate-400">
                  {classes.length} lớp
                </span>
              );
            } else if (item.id === 'accounts') {
              rightMeta = (
                <span className="font-mono text-[10px] font-semibold text-blue-700">Admin</span>
              );
            }

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-50 text-blue-900 font-semibold'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      active ? 'text-blue-800' : 'text-slate-400'
                    }`}
                  />
                  <span className="truncate">{item.label}</span>
                </span>
                {rightMeta}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 text-[11px] text-slate-500 space-y-1">
          <div className="font-semibold text-slate-700">
            {config.semester} · {config.schoolYear}
          </div>
          <div>
            2 buổi/ngày (Sáng &amp; Chiều) ·{' '}
            {config.includeSaturday ? 'Thứ 2 – Thứ 7' : 'Thứ 2 – Thứ 6'} · ≤ 4 tiết/buổi · ≤{' '}
            {config.maxPeriodsPerDay ?? 8} tiết/ngày
            {(config.maxPeriodsPerDay ?? 8) === 8 && (config.preferMaxSevenPeriodsPerDay ?? true)
              ? ' (ưu tiên ≤ 7t)'
              : ''}
            {(config.noWednesdayAfternoon ?? true) ? ' · Nghỉ Chiều T4' : ''}
            {(config.noGrade9FridayAfternoon ?? true) ? ' · Nghỉ Chiều T6 (K9)' : ''}
            {(config.noGrade8FridayMorning ?? true) ? ' · Nghỉ Sáng T6 (K8)' : ''}
            {(config.minTeacherPeriodsPerSession ?? 2) >= 2
              ? ` · GV ${config.minTeacherPeriodsPerSession ?? 2}–4 tiết/buổi${
                  (config.preferTeacherThreePeriodsPerSession ?? true) ? ' (ưu tiên 3t)' : ''
                }`
              : ''}
            {(config.maxTeacherSessionsPerWeek ?? 5) > 0
              ? ` · GV ≤ ${config.maxTeacherSessionsPerWeek ?? 5} buổi/tuần${
                  (config.maxTeacherSessionsPerWeek ?? 5) >= 6 &&
                  (config.preferTeacherUnderSixSessionsPerWeek ?? true)
                    ? ' (ưu tiên < 6b)'
                    : (config.maxTeacherSessionsPerWeek ?? 5) === 7 &&
                        (config.preferTeacherSixSessionsPerWeek ?? true)
                      ? ' (ưu tiên ≤ 6b)'
                      : ''
                }`
              : ''}
            {(config.maxTeacherGapsPerWeek ?? 2) > 0
              ? ` · GV ≤ ${config.maxTeacherGapsPerWeek ?? 2} tiết lủng/tuần`
              : ''}
            {(config.hdtnMaxOnePerDay ?? true) ? ' · HĐTN ≤ 1 tiết/lớp/ngày' : ''}
            {(config.gdtcRequireDoublePeriod ?? false)
              ? ' · GDTC bắt buộc tiết đôi (2t liên tục)'
              : (config.gdtcMaxOnePerDaySpaced ?? true)
                ? ' · GDTC ≤ 1 tiết/lớp/ngày'
                : ''}
            {(config.englishMaxOnePerSession ?? true) ? ' · Tiếng Anh ≤ 1t/buổi' : ''}
            {(config.mathLitMaxTwoAdjacentPerSession ?? true)
              ? ' · Toán, Văn ≤ 2t/ngày (liền nhau), cách 2–4 buổi'
              : ''}
            {(config.noItAfterPe ?? true) ? ' · Không xếp Tin sau GDTC' : ''}
            {(config.noMusicArtOverlap ?? true) ? ' · Âm nhạc ≠ Mĩ thuật (tách buổi)' : ''}
            {(config.homeroomTeachMondayMorning ?? true) ? ' · GVCN dạy Sáng T2' : ''}
            {(config.teacherBothMorningAndAfternoon ?? true)
              ? ' · GV dạy cả Sáng & Chiều (nếu được)'
              : ''}
          </div>
          {/* Authenticated User Account & Logout */}
          <div className="pt-2.5 border-t border-slate-200 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-full bg-blue-100 text-blue-800 font-bold text-xs flex items-center justify-center shrink-0 uppercase">
                {(user.displayName || user.email || 'U').charAt(0)}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-slate-900 truncate">
                    {user.displayName || user.email?.split('@')[0] || 'Tài khoản'}
                  </span>
                  {isAdmin && (
                    <span className="text-[9px] font-bold uppercase tracking-wide px-1 py-0.5 rounded bg-blue-50 text-blue-800 border border-blue-200 shrink-0">
                      Admin
                    </span>
                  )}
                </div>
                <div className="text-[10px] text-slate-500 truncate">{user.email}</div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void logout()}
              title="Đăng xuất tài khoản"
              aria-label="Đăng xuất tài khoản"
              className="p-1.5 rounded-md text-slate-500 hover:text-red-700 hover:bg-red-50 transition-colors shrink-0 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Workspace */}
      <div className="flex-1 min-w-0 flex flex-col">
        {!isEmailVerified && (
          <div className="no-print bg-amber-50 border-b border-amber-200 px-4 lg:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950">
            <div className="flex items-center gap-2 min-w-0">
              <MailCheck className="w-4 h-4 text-amber-700 shrink-0" />
              <span>
                Email <strong>{user.email}</strong> chưa được xác minh. Vui lòng mở hộp thư và xác
                minh để bật đồng bộ dữ liệu đám mây.
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={verifyingAction}
                onClick={async () => {
                  setVerifyingAction(true);
                  const res = await resendVerificationEmail();
                  setVerifyingAction(false);
                  showNotice(res.message || res.error || 'Đã gửi email xác minh.');
                }}
                className="px-2.5 py-1 rounded bg-white border border-amber-300 text-amber-900 font-semibold hover:bg-amber-100 transition-colors cursor-pointer disabled:opacity-60"
              >
                Gửi lại email
              </button>
              <button
                type="button"
                disabled={verifyingAction}
                onClick={async () => {
                  setVerifyingAction(true);
                  const verified = await refreshUser();
                  setVerifyingAction(false);
                  showNotice(
                    verified
                      ? 'Đã xác minh email thành công! Đồng bộ đám mây đã được kích hoạt.'
                      : 'Email vẫn chưa được xác minh. Vui lòng nhấn vào liên kết trong hộp thư rồi thử lại.'
                  );
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-700 text-white font-semibold hover:bg-amber-800 transition-colors cursor-pointer disabled:opacity-60"
              >
                <RefreshCw className="w-3 h-3" />
                Tôi đã xác minh
              </button>
            </div>
          </div>
        )}
        {/* Top Header Bar (Clean SaaS Breadcrumb + Single Primary CTA) */}
        <header className="no-print sticky top-0 z-20 h-14 bg-white border-b border-slate-200 px-4 lg:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Mở menu điều hướng"
              className="lg:hidden p-1.5 text-slate-600 hover:bg-slate-100 rounded-md"
            >
              <Menu className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setSidebarCollapsed((prev) => !prev)}
              title={
                sidebarCollapsed
                  ? 'Hiện thanh điều hướng'
                  : 'Ẩn thanh điều hướng để mở rộng giao diện'
              }
              className={`hidden lg:inline-flex items-center gap-1.5 h-8 px-2.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                sidebarCollapsed
                  ? 'bg-blue-50 border-blue-200 text-blue-800 hover:bg-blue-100'
                  : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              {sidebarCollapsed ? (
                <>
                  <PanelLeftOpen className="w-3.5 h-3.5" />
                  Hiện menu
                </>
              ) : (
                <>
                  <PanelLeftClose className="w-3.5 h-3.5" />
                  Ẩn menu
                </>
              )}
            </button>
            <div className="flex items-center gap-2 text-xs min-w-0 whitespace-nowrap">
              <span className="text-slate-500 hidden sm:inline">
                Hệ thống Xếp Thời Khóa Biểu
              </span>
              <span className="text-slate-300 hidden sm:inline">/</span>
              <h1 className="text-sm font-bold text-slate-900 truncate">
                {currentNavLabel}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowNewModal(true)}
              title="Tạo mới Thời khóa biểu cho đợt áp dụng hoặc học kỳ mới"
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-blue-900 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FilePlus2 className="w-3.5 h-3.5 text-blue-700" />
              Tạo TKB mới
            </button>
            <button
              type="button"
              onClick={() => setShowArchive(true)}
              title="Lưu trữ và quản lý các phiên bản Thời khóa biểu"
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Archive className="w-3.5 h-3.5 text-slate-600" />
              Lưu trữ{archives.length > 0 ? ` (${archives.length})` : ''}
            </button>
            <button
              type="button"
              disabled={isSolving || isScheduleLocked}
              title={
                isScheduleLocked
                  ? "Thời khóa biểu đang khóa cố định. Bấm 'Mở khóa TKB' để xếp lại tự động."
                  : hasPendingScheduleChanges
                    ? 'Có thay đổi cấu hình / dữ liệu mới — bấm để tiến hành xếp Thời khóa biểu tự động'
                    : 'Chạy bộ giải tối ưu xếp Thời khóa biểu tự động'
              }
              onClick={() => {
                runAutoSchedule();
                setActiveTab('timetable');
              }}
              className={`relative inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                isScheduleLocked
                  ? 'bg-amber-100 text-amber-900 border border-amber-300 cursor-not-allowed'
                  : hasPendingScheduleChanges && !isSolving
                    ? 'text-white bg-blue-800 hover:bg-blue-900 ring-2 ring-amber-400 ring-offset-1 cursor-pointer'
                    : 'text-white bg-blue-800 hover:bg-blue-900 disabled:opacity-60 cursor-pointer'
              }`}
            >
              {isScheduleLocked ? (
                <>
                  <Lock className="w-3.5 h-3.5" />
                  TKB đang khóa
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5 fill-current" />
                  {isSolving ? 'Đang tối ưu TKB...' : 'Xếp TKB tự động'}
                  {hasPendingScheduleChanges && !isSolving && (
                    <span
                      aria-hidden="true"
                      className="w-2 h-2 rounded-full bg-amber-300 shrink-0"
                    />
                  )}
                </>
              )}
            </button>
          </div>
        </header>

        {/* Quiet Action Feedback Banner */}
        {statusNotice && (
          <div className="no-print bg-emerald-50 border-b border-emerald-200 px-4 lg:px-6 py-2 flex items-center justify-between gap-3 text-xs text-emerald-900">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>{statusNotice}</span>
            </div>
            <button
              type="button"
              onClick={() => setStatusNotice(null)}
              className="text-emerald-800 hover:text-emerald-950 font-medium shrink-0"
            >
              Đóng
            </button>
          </div>
        )}

        {/* Active Viewport Content */}
        <main
          className={`no-print flex-1 p-4 lg:p-6 w-full mx-auto ${
            sidebarCollapsed ? 'max-w-none' : 'max-w-[1680px]'
          }`}
        >
          {activeTab === 'timetable' && (
            <TimetableView
              classes={classes}
              teachers={teachers}
              slots={slots}
              config={config}
              conflictReport={conflictReport}
              metrics={metrics}
              unplaced={unplaced}
              canUndo={undoStack.length > 0 && !isScheduleLocked}
              isScheduleLocked={isScheduleLocked}
              isSolving={isSolving}
              archiveCount={archives.length}
              activeArchiveName={activeArchiveName}
              onSwapCells={handleSwapCells}
              onAutoFixConflicts={handleAutoFixConflicts}
              onToggleLockSlot={handleToggleLockSlot}
              onUnlockAll={handleUnlockAll}
              onToggleScheduleLock={handleToggleScheduleLock}
              onOpenArchive={() => setShowArchive(true)}
              onToggleSaturday={handleToggleSaturday}
              onToggleTeacherBusy={handleToggleTeacherBusy}
              onUndo={handleUndo}
              onExportExcel={handleExportTimetableExcel}
              onOpenPrint={(opts) => {
                setPrintLaunchConfig(opts ?? null);
                setShowPrint(true);
              }}
            />
          )}

          {activeTab === 'quota' && (
            <QuotaView
              teachers={teachers}
              assignments={assignments}
              onExportExcel={handleExportTimetableExcel}
              onJumpToTeacher={(teacherId) => {
                setJumpTeacherId(teacherId);
                setActiveTab('teachers');
              }}
            />
          )}

          {activeTab === 'teachers' && (
            <TeachersView
              teachers={teachers}
              classes={classes}
              assignments={assignments}
              config={config}
              initialEditTeacherId={jumpTeacherId}
              onClearInitialEdit={() => setJumpTeacherId(null)}
              onAddTeacher={handleAddTeacher}
              onUpdateTeacher={handleUpdateTeacher}
              onDeleteTeacher={handleDeleteTeacher}
            />
          )}

          {activeTab === 'assignments' && (
            <AssignmentsView
              classes={classes}
              teachers={teachers}
              assignments={assignments}
              config={config}
              onAddAssignment={handleAddAssignment}
              onUpdateAssignment={handleUpdateAssignment}
              onDeleteAssignment={handleDeleteAssignment}
              onExportExcel={handleExportAssignmentsExcel}
            />
          )}

          {activeTab === 'data' && (
            <DataSettingsView
              classes={classes}
              teachers={teachers}
              assignments={assignments}
              config={config}
              onUpdateConfig={handleUpdateConfig}
              onAddClass={handleAddClass}
              onDeleteClass={handleDeleteClass}
              onImportData={handleImportData}
              onExportTimetableExcel={handleExportTimetableExcel}
              onExportAssignmentsExcel={handleExportAssignmentsExcel}
              onResetSampleData={handleResetSampleData}
            />
          )}

          {isAdmin && activeTab === 'accounts' && (
            <AccountsAdminView
              currentUser={user}
              isEmailVerified={isEmailVerified}
              onNotify={showNotice}
              onResendVerification={resendVerificationEmail}
              onRefreshUser={refreshUser}
            />
          )}
        </main>
      </div>
      </div>

      {/* Print Preview Modal (rendered outside flex shell for clean multi-page printing) */}
      {showPrint && (
        <PrintModal
          classes={classes}
          teachers={teachers}
          slots={slots}
          config={config}
          initialScope={printLaunchConfig?.scope}
          initialStudentClassId={printLaunchConfig?.studentClassId}
          initialStudentCardsPerPage={printLaunchConfig?.studentCardsPerPage}
          initialShowTeacherName={printLaunchConfig?.showTeacherName}
          initialStudentNote={printLaunchConfig?.studentNote}
          onClose={() => {
            setShowPrint(false);
            setPrintLaunchConfig(null);
          }}
        />
      )}

      {/* Timetable Archive & Versioning Modal */}
      {showArchive && (
        <ArchiveModal
          archives={archives}
          activeArchiveId={activeArchiveId}
          currentConfig={config}
          currentMetrics={metrics}
          currentSlotCount={slots.length}
          currentConflictCount={conflictReport.conflicts.length}
          currentTotalGaps={currentTotalGaps}
          isScheduleLocked={isScheduleLocked}
          onSaveSnapshot={handleSaveSnapshot}
          onRestoreSnapshot={handleRestoreSnapshot}
          onToggleArchiveLock={handleToggleArchiveLock}
          onRenameArchive={handleRenameArchive}
          onDeleteArchive={handleDeleteArchive}
          onImportSnapshot={handleImportSnapshot}
          onClose={() => setShowArchive(false)}
        />
      )}

      {/* Create New Timetable Modal */}
      {showNewModal && (
        <NewTimetableModal
          currentConfig={config}
          classCount={classes.length}
          teacherCount={teachers.length}
          assignmentCount={assignments.filter(isAssignmentActive).length}
          slotCount={slots.length}
          isScheduleLocked={isScheduleLocked}
          onCreate={handleCreateNewTimetable}
          onClose={() => setShowNewModal(false)}
        />
      )}
    </>
  );
}

export default function App() {
  const { user, authReady, isAccountDisabled, logout } = useAuth();

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="text-center space-y-2">
          <div className="w-8 h-8 border-2 border-blue-700 border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="text-xs font-medium text-slate-600">Đang kiểm tra phiên đăng nhập...</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return <AuthScreen />;
  }

  if (isAccountDisabled) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white border border-amber-200 rounded-xl shadow-sm p-6 text-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-base font-bold text-slate-900">
              Tài khoản đã bị tạm khóa
            </h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              Tài khoản <strong className="text-slate-900">{user.email}</strong> hiện đang bị tạm
              khóa bởi Quản trị viên hệ thống. Vui lòng liên hệ Quản trị viên trường TH&amp;THCS
              Nguyễn Đình Anh để được hỗ trợ mở lại quyền truy cập.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void logout()}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-md bg-slate-900 text-white hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Đăng xuất
          </button>
        </div>
      </div>
    );
  }

  return <TimetableWorkspaceApp key={user.uid} user={user} />;
}
