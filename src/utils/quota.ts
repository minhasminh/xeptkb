import {
  BASE_ROLE_META,
  CONCURRENT_ROLE_META,
  ConcurrentRole,
  EXTRA_DUTY_META,
  ExtraDuty,
  isAssignmentActive,
  QuotaSummary,
  Teacher,
  TeachingAssignment,
} from '../types/schedule';

/**
 * Calculates automatic teaching hour quota for a single teacher:
 * - Standard Teacher: 20 periods/week
 * - Principal: 2 periods/week
 * - Vice Principal: 3 periods/week
 * - Youth Union Leader (Phụ trách Đội): 12 periods/week
 * Cumulative concurrent reductions:
 * - Head of Department (Tổ trưởng): -3
 * - Deputy Head of Department (Tổ phó): -1
 * - Homeroom Teacher (GVCN): -4
 * - Council Secretary (TKHĐ): -3
 * - IT Coordinator (Phụ trách CNTT): -3
 * - Female Teacher nursing child under 12 months (GV nữ nuôi con dưới 12 tháng tuổi): -3
 * Extra teaching-equivalent duties (counted into total assigned hours):
 * - Enrichment (Bồi dưỡng): +2 periods/week
 * - Tutoring (Phụ đạo): +2 periods/week
 * - Club Advisor (Phụ trách câu lạc bộ): +2 periods/week
 * - Intensive Teaching (Dạy tăng cường): +4 periods/week
 */
export function calculateTeacherQuota(
  teacher: Teacher,
  assignments: TeachingAssignment[]
): QuotaSummary {
  const baseQuota = BASE_ROLE_META[teacher.baseRole].quota;

  // Deduplicate roles safely while preserving order
  const uniqueRoles = Array.from(new Set(teacher.roles));
  const reductions = uniqueRoles.map((role: ConcurrentRole) => {
    const meta = CONCURRENT_ROLE_META[role];
    const label =
      role === 'homeroom' && teacher.homeroomClassId
        ? `${meta.shortLabel} ${teacher.homeroomClassId}`
        : meta.shortLabel;
    return {
      role,
      label,
      amount: meta.reduction,
    };
  });

  const totalReduction = reductions.reduce((sum, item) => sum + item.amount, 0);
  const effectiveQuota = Math.max(0, baseQuota - totalReduction);

  const teachingPeriods = assignments
    .filter((a) => a.teacherId === teacher.id && isAssignmentActive(a))
    .reduce((sum, a) => sum + a.periodsPerWeek, 0);

  const uniqueDuties = Array.from(new Set(teacher.extraDuties ?? []));
  const extraDuties = uniqueDuties.map((duty: ExtraDuty) => {
    const meta = EXTRA_DUTY_META[duty];
    return {
      duty,
      label: meta.shortLabel,
      periods: meta.periods,
    };
  });

  const extraPeriods = extraDuties.reduce((sum, item) => sum + item.periods, 0);
  const assignedPeriods = teachingPeriods + extraPeriods;

  const diff = assignedPeriods - effectiveQuota;
  const status: QuotaSummary['status'] =
    diff > 0 ? 'over' : diff < 0 ? 'under' : 'balanced';

  return {
    teacher,
    baseQuota,
    reductions,
    totalReduction,
    effectiveQuota,
    teachingPeriods,
    extraDuties,
    extraPeriods,
    assignedPeriods,
    diff,
    status,
  };
}

export function calculateAllQuotas(
  teachers: Teacher[],
  assignments: TeachingAssignment[]
): QuotaSummary[] {
  return teachers.map((t) => calculateTeacherQuota(t, assignments));
}

export function formatRoleSummary(teacher: Teacher): string {
  const parts: string[] = [];
  if (teacher.baseRole !== 'teacher') {
    parts.push(BASE_ROLE_META[teacher.baseRole].label);
  }
  for (const role of teacher.roles) {
    const meta = CONCURRENT_ROLE_META[role];
    if (role === 'homeroom' && teacher.homeroomClassId) {
      parts.push(`${meta.shortLabel} ${teacher.homeroomClassId}`);
    } else {
      parts.push(meta.shortLabel);
    }
  }
  return parts.length > 0 ? parts.join(' · ') : 'Giáo viên bộ môn';
}

export function formatExtraDutiesSummary(teacher: Teacher): string {
  const duties = teacher.extraDuties ?? [];
  if (duties.length === 0) return '';
  return duties
    .map((d) => `${EXTRA_DUTY_META[d].shortLabel} (+${EXTRA_DUTY_META[d].periods})`)
    .join(' · ');
}
