import React, { useMemo, useState } from 'react';
import { AlertTriangle, Download, Plus, Search, Trash2 } from 'lucide-react';
import {
  ClassRoom,
  isAssignmentActive,
  ScheduleConfig,
  SUBJECT_LIST,
  Teacher,
  TeachingAssignment,
} from '../types/schedule';

interface AssignmentsViewProps {
  classes: ClassRoom[];
  teachers: Teacher[];
  assignments: TeachingAssignment[];
  config: ScheduleConfig;
  onAddAssignment: (asgn: TeachingAssignment) => void;
  onUpdateAssignment: (asgn: TeachingAssignment) => void;
  onDeleteAssignment: (id: string) => void;
  onExportExcel: () => void;
}

export const AssignmentsView: React.FC<AssignmentsViewProps> = ({
  classes,
  teachers,
  assignments,
  config,
  onAddAssignment,
  onUpdateAssignment,
  onDeleteAssignment,
  onExportExcel,
}) => {
  const [classFilter, setClassFilter] = useState<string>('all');
  const [teacherFilter, setTeacherFilter] = useState<string>('all');
  const [subjectFilter, setSubjectFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [search, setSearch] = useState('');

  // Quick Add Row State
  const [newTeacherId, setNewTeacherId] = useState(teachers[0]?.id ?? '');
  const [newSubject, setNewSubject] = useState<string>('Toán');
  const [newClassId, setNewClassId] = useState(classes[0]?.id ?? '');
  const [newPeriods, setNewPeriods] = useState<number>(2);
  const [newAllowDouble, setNewAllowDouble] = useState<boolean>(false);
  const [newIsActive, setNewIsActive] = useState<boolean>(true);

  const teacherMap = useMemo(() => new Map(teachers.map((t) => [t.id, t])), [teachers]);
  const numDays = config.includeSaturday ? 6 : 5;
  const morningCount = config.morningPeriods || 4;
  const maxDay = config.maxPeriodsPerDay || 8;
  const noWedPm = config.noWednesdayAfternoon ?? true;
  const fullDays = noWedPm && numDays >= 3 ? numDays - 1 : numDays;
  const halfDays = noWedPm && numDays >= 3 ? 1 : 0;
  const maxTeachingPerClass = fullDays * maxDay + halfDays * morningCount - 1; // minus 1 Chào Cờ

  const classTotals = useMemo(() => {
    const map = new Map<string, { active: number; paused: number }>();
    for (const c of classes) map.set(c.id, { active: 0, paused: 0 });
    for (const a of assignments) {
      const entry = map.get(a.classId) ?? { active: 0, paused: 0 };
      if (isAssignmentActive(a)) {
        entry.active += a.periodsPerWeek;
      } else {
        entry.paused += a.periodsPerWeek;
      }
      map.set(a.classId, entry);
    }
    return map;
  }, [classes, assignments]);

  const pausedRowCount = useMemo(
    () => assignments.filter((a) => !isAssignmentActive(a)).length,
    [assignments]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return assignments.filter((a) => {
      if (classFilter !== 'all' && a.classId !== classFilter) return false;
      if (teacherFilter !== 'all' && a.teacherId !== teacherFilter) return false;
      if (subjectFilter !== 'all' && a.subject !== subjectFilter) return false;
      const active = isAssignmentActive(a);
      if (statusFilter === 'active' && !active) return false;
      if (statusFilter === 'inactive' && active) return false;
      if (!q) return true;
      const t = teacherMap.get(a.teacherId);
      return (
        a.subject.toLowerCase().includes(q) ||
        a.classId.toLowerCase().includes(q) ||
        a.teacherId.toLowerCase().includes(q) ||
        (t?.fullName.toLowerCase().includes(q) ?? false) ||
        (t?.shortName.toLowerCase().includes(q) ?? false)
      );
    });
  }, [assignments, classFilter, teacherFilter, subjectFilter, statusFilter, search, teacherMap]);

  const filteredActivePeriods = useMemo(
    () => filtered.filter(isAssignmentActive).reduce((s, a) => s + a.periodsPerWeek, 0),
    [filtered]
  );

  const filteredPausedCount = useMemo(
    () => filtered.filter((a) => !isAssignmentActive(a)).length,
    [filtered]
  );

  const handleQuickAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTeacherId || !newClassId || !newSubject || newPeriods <= 0) return;
    const id = `PC${Date.now().toString().slice(-5)}`;
    onAddAssignment({
      id,
      teacherId: newTeacherId,
      subject: newSubject,
      classId: newClassId,
      periodsPerWeek: newPeriods,
      allowDoublePeriod: newAllowDouble,
      isActive: newIsActive,
    });
  };

  return (
    <div className="space-y-4">
      {/* Class Weekly Load Balance Overview */}
      <div className="bg-white border border-slate-200 rounded-lg p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
          <h3 className="text-xs font-semibold text-slate-900">
            Tổng số tiết đang hoạt động theo từng lớp (tối đa {maxTeachingPerClass} tiết dạy + 1 Chào Cờ ={' '}
            {maxTeachingPerClass + 1} tiết/tuần)
          </h3>
          <span className="text-[11px] text-slate-500">
            Bấm vào lớp để lọc nhanh phân công
            {pausedRowCount > 0 ? ` · Đang tạm nghỉ ${pausedRowCount} mục` : ''}
          </span>
        </div>
        <div className="grid grid-cols-3 sm:grid-cols-6 lg:grid-cols-12 gap-2">
          {classes.map((cls) => {
            const totals = classTotals.get(cls.id) ?? { active: 0, paused: 0 };
            const total = totals.active;
            const isOver = total > maxTeachingPerClass;
            const isSelected = classFilter === cls.id;
            return (
              <button
                key={cls.id}
                type="button"
                onClick={() => setClassFilter(isSelected ? 'all' : cls.id)}
                title={
                  totals.paused > 0
                    ? `Lớp ${cls.name}: ${total} tiết đang hoạt động, ${totals.paused} tiết tạm nghỉ`
                    : `Lớp ${cls.name}: ${total}/${maxTeachingPerClass} tiết`
                }
                className={`px-2 py-2 rounded-md border text-center transition-colors ${
                  isOver
                    ? 'bg-red-50 border-red-300 text-red-900'
                    : isSelected
                      ? 'bg-blue-50 border-blue-600 text-blue-950'
                      : 'bg-slate-50/70 border-slate-200 text-slate-800 hover:bg-slate-100'
                }`}
              >
                <div className="text-xs font-bold">{cls.name}</div>
                <div className="font-mono text-[11px] tabular-nums mt-0.5">
                  {total}/{maxTeachingPerClass}
                </div>
                {totals.paused > 0 && (
                  <div className="text-[10px] text-slate-400 font-mono tabular-nums">
                    nghỉ {totals.paused}t
                  </div>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Add New Assignment Bar */}
      <form
        onSubmit={handleQuickAdd}
        className="bg-white border border-slate-200 rounded-lg p-3.5 flex flex-wrap items-end gap-3"
      >
        <div className="flex-1 min-w-[180px]">
          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
            Giáo viên
          </label>
          <select
            value={newTeacherId}
            onChange={(e) => setNewTeacherId(e.target.value)}
            className="w-full h-9 px-2.5 text-xs border border-slate-300 rounded-md bg-white"
          >
            {teachers.map((t) => (
              <option key={t.id} value={t.id}>
                {t.id} · {t.fullName} ({t.shortName})
              </option>
            ))}
          </select>
        </div>

        <div className="w-36">
          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
            Môn / Phân môn
          </label>
          <select
            value={newSubject}
            onChange={(e) => setNewSubject(e.target.value)}
            className="w-full h-9 px-2.5 text-xs border border-slate-300 rounded-md bg-white"
          >
            {SUBJECT_LIST.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>

        <div className="w-28">
          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
            Lớp
          </label>
          <select
            value={newClassId}
            onChange={(e) => setNewClassId(e.target.value)}
            className="w-full h-9 px-2.5 text-xs border border-slate-300 rounded-md bg-white"
          >
            {classes.map((c) => (
              <option key={c.id} value={c.id}>
                Lớp {c.name}
              </option>
            ))}
          </select>
        </div>

        <div className="w-24">
          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
            Số tiết/tuần
          </label>
          <input
            type="number"
            min={1}
            max={10}
            value={newPeriods}
            onChange={(e) => setNewPeriods(Math.max(1, Number(e.target.value)))}
            className="w-full h-9 px-2.5 text-xs font-mono border border-slate-300 rounded-md"
          />
        </div>

        <label className="h-9 px-3 inline-flex items-center gap-2 text-xs text-slate-700 border border-slate-200 bg-slate-50 rounded-md cursor-pointer select-none">
          <input
            type="checkbox"
            checked={newAllowDouble}
            onChange={(e) => setNewAllowDouble(e.target.checked)}
            className="rounded border-slate-300 text-blue-700"
          />
          Cho phép tiết đôi
        </label>

        <label className="h-9 px-3 inline-flex items-center gap-2 text-xs text-slate-700 border border-slate-200 bg-slate-50 rounded-md cursor-pointer select-none">
          <input
            type="checkbox"
            checked={newIsActive}
            onChange={(e) => setNewIsActive(e.target.checked)}
            className="rounded border-slate-300 text-emerald-700"
          />
          Hoạt động
        </label>

        <button
          type="submit"
          className="inline-flex items-center gap-1.5 h-9 px-4 text-xs font-semibold text-white bg-blue-800 rounded-md hover:bg-blue-900 transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          Thêm phân công
        </button>
      </form>

      {/* Filter Bar + Assignments Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Tìm nhanh GV, môn, lớp..."
                className="h-8 pl-8 pr-3 text-xs border border-slate-200 rounded-md w-52 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <select
              value={classFilter}
              onChange={(e) => setClassFilter(e.target.value)}
              className="h-8 px-2.5 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
            >
              <option value="all">Tất cả lớp</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  Lớp {c.name}
                </option>
              ))}
            </select>

            <select
              value={teacherFilter}
              onChange={(e) => setTeacherFilter(e.target.value)}
              className="h-8 px-2.5 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
            >
              <option value="all">Tất cả giáo viên</option>
              {teachers.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.id} · {t.shortName} ({t.fullName})
                </option>
              ))}
            </select>

            <select
              value={subjectFilter}
              onChange={(e) => setSubjectFilter(e.target.value)}
              className="h-8 px-2.5 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
            >
              <option value="all">Tất cả môn học</option>
              {SUBJECT_LIST.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>

            <select
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as 'all' | 'active' | 'inactive')
              }
              className="h-8 px-2.5 text-xs border border-slate-200 rounded-md bg-white text-slate-700"
            >
              <option value="all">Tất cả trạng thái</option>
              <option value="active">Đang hoạt động</option>
              <option value="inactive">Tạm nghỉ ({pausedRowCount})</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              Hiển thị {filtered.length}/{assignments.length} dòng · {filteredActivePeriods} tiết
              hoạt động
              {filteredPausedCount > 0 ? ` · ${filteredPausedCount} tạm nghỉ` : ''}
            </span>
            <button
              type="button"
              onClick={onExportExcel}
              disabled={assignments.length === 0}
              title="Xuất bảng phân công giảng dạy ra tệp Excel (.xlsx)"
              className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md hover:bg-emerald-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Download className="w-3.5 h-3.5" />
              Xuất Excel phân công
            </button>
          </div>
        </div>

        <div className="overflow-x-auto max-h-[560px] overflow-y-auto">
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 bg-slate-50 z-10 border-b border-slate-200">
              <tr className="text-xs font-semibold text-slate-600">
                <th className="py-2.5 px-3 w-20">Lớp</th>
                <th className="py-2.5 px-3 w-36">Môn / Phân môn</th>
                <th className="py-2.5 px-3">Giáo viên phụ trách</th>
                <th className="py-2.5 px-3 text-right w-32">Số tiết / tuần</th>
                <th className="py-2.5 px-3 text-center w-36">Ưu tiên tiết đôi</th>
                <th className="py-2.5 px-3 text-center w-32">Hoạt động</th>
                <th className="py-2.5 px-3 text-right w-20">Xóa</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 px-4 text-center text-slate-500">
                    {assignments.length === 0
                      ? 'Chưa có dữ liệu phân công giảng dạy. Hãy thêm phân công ở thanh phía trên hoặc nhập tệp Excel/CSV tại mục "Lớp học & Excel".'
                      : 'Không có dòng phân công nào khớp với bộ lọc hiện tại.'}
                  </td>
                </tr>
              ) : (
                filtered.map((a) => {
                  const t = teacherMap.get(a.teacherId);
                  const active = isAssignmentActive(a);
                  return (
                    <tr
                      key={a.id}
                      className={`transition-colors ${
                        active
                          ? 'hover:bg-slate-50'
                          : 'bg-slate-50/80 text-slate-400 hover:bg-slate-100/80'
                      }`}
                    >
                      <td
                        className={`py-2 px-3 font-bold ${
                          active ? 'text-slate-900' : 'text-slate-400 line-through'
                        }`}
                      >
                        {a.classId}
                      </td>
                      <td
                        className={`py-2 px-3 font-semibold ${
                          active ? 'text-slate-800' : 'text-slate-400 line-through'
                        }`}
                      >
                        {a.subject}
                      </td>
                      <td className="py-2 px-3">
                        <select
                          value={a.teacherId}
                          onChange={(e) =>
                            onUpdateAssignment({ ...a, teacherId: e.target.value })
                          }
                          className={`h-8 px-2 text-xs border border-slate-200 rounded bg-white max-w-[280px] ${
                            active ? 'text-slate-800' : 'text-slate-400'
                          }`}
                        >
                          {teachers.map((teacherOpt) => (
                            <option key={teacherOpt.id} value={teacherOpt.id}>
                              {teacherOpt.id} · {teacherOpt.fullName} ({teacherOpt.shortName})
                            </option>
                          ))}
                        </select>
                        {!t && (
                          <span className="ml-2 inline-flex items-center gap-1 text-red-600">
                            <AlertTriangle className="w-3 h-3" />
                            GV không tồn tại
                          </span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-right">
                        <input
                          type="number"
                          min={1}
                          max={10}
                          value={a.periodsPerWeek}
                          onChange={(e) =>
                            onUpdateAssignment({
                              ...a,
                              periodsPerWeek: Math.max(1, Number(e.target.value) || 1),
                            })
                          }
                          className={`w-16 h-8 px-2 text-right font-mono tabular-nums border border-slate-200 rounded bg-white ${
                            active ? 'text-slate-800' : 'text-slate-400'
                          }`}
                        />
                      </td>
                      <td className="py-2 px-3 text-center">
                        <input
                          type="checkbox"
                          checked={a.allowDoublePeriod}
                          onChange={(e) =>
                            onUpdateAssignment({
                              ...a,
                              allowDoublePeriod: e.target.checked,
                            })
                          }
                          aria-label="Cho phép xếp tiết đôi"
                          className="rounded border-slate-300 text-blue-700 cursor-pointer"
                        />
                      </td>
                      <td className="py-2 px-3 text-center">
                        <label
                          className="inline-flex items-center justify-center gap-1.5 cursor-pointer select-none"
                          title={
                            active
                              ? 'Đang hoạt động — bỏ tích để tạm nghỉ môn này khi xếp TKB'
                              : 'Đang tạm nghỉ — tích chọn để đưa lại vào thời khóa biểu'
                          }
                        >
                          <input
                            type="checkbox"
                            checked={active}
                            onChange={(e) =>
                              onUpdateAssignment({
                                ...a,
                                isActive: e.target.checked,
                              })
                            }
                            aria-label={`Hoạt động cho môn ${a.subject} lớp ${a.classId}`}
                            className="rounded border-slate-300 text-emerald-700 cursor-pointer"
                          />
                          <span
                            className={`text-[11px] font-medium ${
                              active ? 'text-emerald-700' : 'text-slate-400'
                            }`}
                          >
                            {active ? 'Đang dạy' : 'Tạm nghỉ'}
                          </span>
                        </label>
                      </td>
                      <td className="py-2 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => onDeleteAssignment(a.id)}
                          title="Xóa phân công này"
                          className="p-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
