import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  GripVertical,
  ListOrdered,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
  AlertCircle,
} from 'lucide-react';
import {
  ClassRoom,
  composeTeacherSessionConfig,
  DEFAULT_CONSTRAINT_PRIORITY_ORDER,
  getTeacherSessionConstraintState,
  normalizeConstraintPriorityOrder,
  ScheduleConfig,
  ScheduleConstraintKey,
  Teacher,
  TeacherFiveSessionsMode,
  TeacherSixSessionsMode,
  TeachingAssignment,
} from '../types/schedule';
import {
  exportInputDataToExcel,
  importInputDataFromFile,
  ImportedDataResult,
} from '../utils/excel';

interface DataSettingsViewProps {
  classes: ClassRoom[];
  teachers: Teacher[];
  assignments: TeachingAssignment[];
  config: ScheduleConfig;
  onUpdateConfig: (next: ScheduleConfig) => void;
  onAddClass: (cls: ClassRoom) => void;
  onDeleteClass: (classId: string) => void;
  onImportData: (data: ImportedDataResult) => void;
  onExportTimetableExcel: () => void;
  onExportAssignmentsExcel: () => void;
  onResetSampleData: () => void;
}

interface ToggleSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
}

const ToggleSwitch: React.FC<ToggleSwitchProps> = ({ checked, onChange, ariaLabel }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    title={checked ? 'Đang bật — bấm để tắt ràng buộc' : 'Đang tắt — bấm để bật ràng buộc'}
    onMouseDown={(e) => e.stopPropagation()}
    onClick={(e) => {
      e.stopPropagation();
      onChange(!checked);
    }}
    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-blue-500/40 ${
      checked ? 'bg-blue-700 border-blue-700' : 'bg-slate-200 border-slate-300'
    }`}
  >
    <span
      className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-xs transition-transform ${
        checked ? 'translate-x-4' : 'translate-x-0.5'
      }`}
    />
  </button>
);

export const DataSettingsView: React.FC<DataSettingsViewProps> = ({
  classes,
  teachers,
  assignments,
  config,
  onUpdateConfig,
  onAddClass,
  onDeleteClass,
  onImportData,
  onExportTimetableExcel,
  onExportAssignmentsExcel,
  onResetSampleData,
}) => {
  const [newClassName, setNewClassName] = useState('');
  const [newGrade, setNewGrade] = useState<number>(6);
  const [importFeedback, setImportFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [draggingKey, setDraggingKey] = useState<ScheduleConstraintKey | null>(null);
  const [dragOverKey, setDragOverKey] = useState<ScheduleConstraintKey | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Remember the last active dropdown values when toggling parameterized constraints OFF -> ON
  const savedMaxDayModeRef = useRef<'range7_8_pref7' | 'max7'>('range7_8_pref7');
  const savedMinTeacherModeRef = useRef<'range2_4_pref3' | 'min3' | 'range2_4'>('range2_4_pref3');
  const savedFiveSessionsModeRef = useRef<TeacherFiveSessionsMode>('max5');
  const savedSixSessionsModeRef = useRef<TeacherSixSessionsMode>('max6');
  const savedMaxGapsRef = useRef<number>(2);

  const orderedConstraints = useMemo(
    () => normalizeConstraintPriorityOrder(config.constraintPriorityOrder),
    [config.constraintPriorityOrder]
  );

  const isCustomPriorityOrder = useMemo(
    () =>
      orderedConstraints.some((key, idx) => key !== DEFAULT_CONSTRAINT_PRIORITY_ORDER[idx]),
    [orderedConstraints]
  );

  const isConstraintEnabled = (key: ScheduleConstraintKey): boolean => {
    switch (key) {
      case 'noWednesdayAfternoon':
        return config.noWednesdayAfternoon ?? true;
      case 'noGrade9FridayAfternoon':
        return config.noGrade9FridayAfternoon ?? true;
      case 'noGrade8FridayMorning':
        return config.noGrade8FridayMorning ?? true;
      case 'maxPeriodsPerDay':
        return (config.maxPeriodsPerDay ?? 8) <= 7 || (config.preferMaxSevenPeriodsPerDay ?? true);
      case 'minTeacherPeriodsPerSession':
        return (config.minTeacherPeriodsPerSession ?? 2) >= 2;
      case 'maxTeacherSessionsPerWeek':
        return getTeacherSessionConstraintState(config).fiveEnabled;
      case 'maxTeacherSixSessionsPerWeek':
        return getTeacherSessionConstraintState(config).sixEnabled;
      case 'maxTeacherGapsPerWeek':
        return (config.maxTeacherGapsPerWeek ?? 2) > 0;
      case 'limitTeacherFourPerSessionAndSevenPerDay':
        return config.limitTeacherFourPerSessionAndSevenPerDay ?? true;
      case 'hdtnMaxOnePerDay':
        return config.hdtnMaxOnePerDay ?? true;
      case 'gdtcMaxOnePerDaySpaced':
        return !(config.gdtcRequireDoublePeriod ?? false) && (config.gdtcMaxOnePerDaySpaced ?? true);
      case 'gdtcRequireDoublePeriod':
        return config.gdtcRequireDoublePeriod ?? false;
      case 'englishMaxOnePerSession':
        return config.englishMaxOnePerSession ?? true;
      case 'mathLitMaxTwoAdjacentPerSession':
        return config.mathLitMaxTwoAdjacentPerSession ?? true;
      case 'noItAfterPe':
        return config.noItAfterPe ?? true;
      case 'noMusicArtOverlap':
        return config.noMusicArtOverlap ?? true;
      case 'homeroomTeachMondayMorning':
        return config.homeroomTeachMondayMorning ?? true;
      case 'teacherBothMorningAndAfternoon':
        return config.teacherBothMorningAndAfternoon ?? true;
    }
  };

  const enabledConstraintsCount = useMemo(
    () => orderedConstraints.filter((key) => isConstraintEnabled(key)).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [orderedConstraints, config]
  );

  const applyMaxDayMode = (mode: 'range7_8_pref7' | 'max7') => {
    savedMaxDayModeRef.current = mode;
    if (mode === 'max7') {
      onUpdateConfig({
        ...config,
        maxPeriodsPerDay: 7,
        preferMaxSevenPeriodsPerDay: true,
      });
    } else {
      onUpdateConfig({
        ...config,
        maxPeriodsPerDay: 8,
        preferMaxSevenPeriodsPerDay: true,
      });
    }
  };

  const applyMinTeacherMode = (mode: 'range2_4_pref3' | 'min3' | 'range2_4') => {
    savedMinTeacherModeRef.current = mode;
    if (mode === 'min3') {
      onUpdateConfig({
        ...config,
        minTeacherPeriodsPerSession: 3,
        preferTeacherThreePeriodsPerSession: true,
      });
    } else if (mode === 'range2_4') {
      onUpdateConfig({
        ...config,
        minTeacherPeriodsPerSession: 2,
        preferTeacherThreePeriodsPerSession: false,
      });
    } else {
      onUpdateConfig({
        ...config,
        minTeacherPeriodsPerSession: 2,
        preferTeacherThreePeriodsPerSession: true,
      });
    }
  };

  const updateTeacherSessionConstraints = (
    fiveEnabled: boolean,
    fiveMode: TeacherFiveSessionsMode,
    sixEnabled: boolean,
    sixMode: TeacherSixSessionsMode
  ) => {
    savedFiveSessionsModeRef.current = fiveMode;
    savedSixSessionsModeRef.current = sixMode;
    onUpdateConfig({
      ...config,
      ...composeTeacherSessionConfig(fiveEnabled, fiveMode, sixEnabled, sixMode),
    });
  };

  const handleToggleAllConstraints = (enableAll: boolean) => {
    if (enableAll) {
      onUpdateConfig({
        ...config,
        noWednesdayAfternoon: true,
        noGrade9FridayAfternoon: true,
        noGrade8FridayMorning: true,
        maxPeriodsPerDay: savedMaxDayModeRef.current === 'max7' ? 7 : 8,
        preferMaxSevenPeriodsPerDay: true,
        minTeacherPeriodsPerSession: savedMinTeacherModeRef.current === 'min3' ? 3 : 2,
        preferTeacherThreePeriodsPerSession: savedMinTeacherModeRef.current !== 'range2_4',
        ...composeTeacherSessionConfig(
          true,
          savedFiveSessionsModeRef.current,
          true,
          savedSixSessionsModeRef.current
        ),
        maxTeacherGapsPerWeek: savedMaxGapsRef.current || 2,
        limitTeacherFourPerSessionAndSevenPerDay: true,
        hdtnMaxOnePerDay: true,
        gdtcMaxOnePerDaySpaced: !(config.gdtcRequireDoublePeriod ?? false),
        gdtcRequireDoublePeriod: config.gdtcRequireDoublePeriod ?? false,
        englishMaxOnePerSession: true,
        mathLitMaxTwoAdjacentPerSession: true,
        noItAfterPe: true,
        noMusicArtOverlap: true,
        homeroomTeachMondayMorning: true,
        teacherBothMorningAndAfternoon: true,
      });
    } else {
      onUpdateConfig({
        ...config,
        noWednesdayAfternoon: false,
        noGrade9FridayAfternoon: false,
        noGrade8FridayMorning: false,
        maxPeriodsPerDay: 8,
        preferMaxSevenPeriodsPerDay: false,
        minTeacherPeriodsPerSession: 0,
        preferTeacherThreePeriodsPerSession: false,
        ...composeTeacherSessionConfig(
          false,
          savedFiveSessionsModeRef.current,
          false,
          savedSixSessionsModeRef.current
        ),
        maxTeacherGapsPerWeek: 0,
        limitTeacherFourPerSessionAndSevenPerDay: false,
        hdtnMaxOnePerDay: false,
        gdtcMaxOnePerDaySpaced: false,
        gdtcRequireDoublePeriod: false,
        englishMaxOnePerSession: false,
        mathLitMaxTwoAdjacentPerSession: false,
        noItAfterPe: false,
        noMusicArtOverlap: false,
        homeroomTeachMondayMorning: false,
        teacherBothMorningAndAfternoon: false,
      });
    }
  };

  const moveConstraintByIndex = (fromIdx: number, toIdx: number) => {
    if (
      fromIdx === toIdx ||
      fromIdx < 0 ||
      toIdx < 0 ||
      fromIdx >= orderedConstraints.length ||
      toIdx >= orderedConstraints.length
    ) {
      return;
    }
    const nextOrder = [...orderedConstraints];
    const [moved] = nextOrder.splice(fromIdx, 1);
    nextOrder.splice(toIdx, 0, moved);
    onUpdateConfig({
      ...config,
      constraintPriorityOrder: nextOrder,
    });
  };

  const handleResetPriorityOrder = () => {
    onUpdateConfig({
      ...config,
      constraintPriorityOrder: [...DEFAULT_CONSTRAINT_PRIORITY_ORDER],
    });
  };

  const handleAddClass = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newClassName.trim();
    if (!trimmed) return;
    if (classes.some((c) => c.id.toLowerCase() === trimmed.toLowerCase())) return;
    onAddClass({ id: trimmed, name: trimmed, grade: newGrade });
    setNewClassName('');
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = await importInputDataFromFile(file);
      if (parsed.summary.length === 0) {
        setImportFeedback({
          type: 'error',
          message:
            'Không nhận diện được cột dữ liệu hợp lệ. Hãy xuất file Excel mẫu để xem đúng tên cột (Lop, GiaoVien, PhanCong).',
        });
      } else {
        onImportData(parsed);
        setImportFeedback({
          type: 'success',
          message: `${parsed.summary.join(' · ')}. Dữ liệu đã được cập nhật — bấm "Xếp TKB tự động" để tiến hành xếp thời khóa biểu.`,
        });
      }
    } catch {
      setImportFeedback({
        type: 'error',
        message: 'Không thể đọc tệp Excel/CSV. Vui lòng kiểm tra định dạng tệp.',
      });
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <div className="space-y-6">
      {/* Row 1: Excel Import / Export Hub */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div>
          <h3 className="text-sm font-bold text-slate-900">
            Nhập / Xuất dữ liệu Excel (.xlsx / .csv) bằng SheetJS
          </h3>
          <p className="text-xs text-slate-500 mt-1">
            Toàn bộ dữ liệu lớp học, giáo viên và phân công giảng dạy có thể tải về dạng bảng tính
            Excel (3 sheet: <span className="font-mono">Lop</span>,{' '}
            <span className="font-mono">GiaoVien</span>,{' '}
            <span className="font-mono">PhanCong</span>), chỉnh sửa hàng loạt và nhập ngược lại
            trực tiếp trên trình duyệt.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          <button
            type="button"
            onClick={() => exportInputDataToExcel(classes, teachers, assignments)}
            className="flex items-start gap-3 p-4 text-left bg-slate-50 border border-slate-200 rounded-lg hover:border-blue-400 hover:bg-blue-50/40 transition-colors cursor-pointer"
          >
            <FileSpreadsheet className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
            <div>
              <div className="text-xs font-bold text-slate-900">
                Xuất dữ liệu đầu vào (.xlsx)
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Tải file chuẩn gồm danh sách lớp, giáo viên và phân công
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={onExportAssignmentsExcel}
            className="flex items-start gap-3 p-4 text-left bg-slate-50 border border-slate-200 rounded-lg hover:border-blue-400 hover:bg-blue-50/40 transition-colors cursor-pointer"
          >
            <Download className="w-5 h-5 text-teal-700 shrink-0 mt-0.5" />
            <div>
              <div className="text-xs font-bold text-slate-900">
                Xuất sheet Phân công giảng dạy (.xlsx)
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Bảng phân công theo từng giáo viên (mỗi GV 1 dòng) &amp; sheet chuẩn nhập lại
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex items-start gap-3 p-4 text-left bg-slate-50 border border-slate-200 rounded-lg hover:border-blue-400 hover:bg-blue-50/40 transition-colors cursor-pointer"
          >
            <Upload className="w-5 h-5 text-blue-800 shrink-0 mt-0.5" />
            <div>
              <div className="text-xs font-bold text-slate-900">
                Nhập từ Excel / CSV (.xlsx, .csv)
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Chọn file dữ liệu đầu vào để nạp ngay vào hệ thống
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={onExportTimetableExcel}
            className="flex items-start gap-3 p-4 text-left bg-slate-50 border border-slate-200 rounded-lg hover:border-blue-400 hover:bg-blue-50/40 transition-colors cursor-pointer"
          >
            <Download className="w-5 h-5 text-indigo-700 shrink-0 mt-0.5" />
            <div>
              <div className="text-xs font-bold text-slate-900">
                Xuất Thời khóa biểu chuẩn (.xlsx)
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Gồm TKB Toàn trường, Từng khối, Từng GV, Định mức &amp; Phân công
              </div>
            </div>
          </button>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".xlsx,.xls,.csv"
          onChange={handleFileChange}
          className="hidden"
        />

        {importFeedback && (
          <div
            className={`rounded-md px-3.5 py-2.5 text-xs flex items-center gap-2 border ${
              importFeedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            {importFeedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-red-700 shrink-0" />
            )}
            <span>{importFeedback.message}</span>
          </div>
        )}
      </div>

      {/* Row 2: School Config + Class Management */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* School Parameters */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <h3 className="text-sm font-bold text-slate-900">
            Cấu hình khung thời gian &amp; thông tin trường
          </h3>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Năm học
              </label>
              <input
                type="text"
                value={config.schoolYear}
                onChange={(e) =>
                  onUpdateConfig({ ...config, schoolYear: e.target.value })
                }
                className="w-full h-9 px-3 text-xs border border-slate-300 rounded-md"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Học kỳ
              </label>
              <input
                type="text"
                value={config.semester}
                onChange={(e) =>
                  onUpdateConfig({ ...config, semester: e.target.value })
                }
                className="w-full h-9 px-3 text-xs border border-slate-300 rounded-md"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Dòng ghi chú ngày áp dụng (hiển thị khi in &amp; xuất Excel)
              </label>
              <input
                type="text"
                value={config.effectiveDate}
                onChange={(e) =>
                  onUpdateConfig({ ...config, effectiveDate: e.target.value })
                }
                className="w-full h-9 px-3 text-xs border border-slate-300 rounded-md"
              />
            </div>

            <div className="flex items-center justify-between gap-3 p-3 bg-slate-50 border border-slate-200 rounded-md">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-900">
                  Học thêm ngày Thứ 7
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  Tắt để xếp 2 buổi/ngày từ Thứ 2 – Thứ 6 (mỗi buổi 2–4 tiết, mỗi ngày 7–8 tiết)
                </div>
              </div>
              <ToggleSwitch
                checked={config.includeSaturday}
                onChange={(next) => onUpdateConfig({ ...config, includeSaturday: next })}
                ariaLabel="Bật hoặc tắt học thêm ngày Thứ 7"
              />
            </div>

            <div className="pt-2 border-t border-slate-200 space-y-2.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
                    <ListOrdered className="w-3.5 h-3.5 text-blue-700 shrink-0" />
                    <span>Trật tự ưu tiên &amp; bật/tắt ràng buộc</span>
                    <span className="font-mono text-[11px] font-semibold text-blue-800 bg-blue-50 border border-blue-200 px-1.5 py-0.5 rounded">
                      {enabledConstraintsCount}/{orderedConstraints.length} bật
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Bật/tắt từng tiêu chí để chọn hoặc bỏ chọn ràng buộc; kéo thả hoặc bấm ▲ / ▼ để sắp xếp mức ưu tiên
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      handleToggleAllConstraints(enabledConstraintsCount < orderedConstraints.length)
                    }
                    className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded transition-colors cursor-pointer"
                  >
                    {enabledConstraintsCount < orderedConstraints.length
                      ? 'Bật tất cả'
                      : 'Tắt tất cả'}
                  </button>
                  {isCustomPriorityOrder && (
                    <button
                      type="button"
                      onClick={handleResetPriorityOrder}
                      className="px-2 py-1 text-[11px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded transition-colors cursor-pointer"
                    >
                      Thứ tự mặc định
                    </button>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                {orderedConstraints.map((constraintKey, index) => {
                  const isDragging = draggingKey === constraintKey;
                  const isDragOver = dragOverKey === constraintKey && draggingKey !== constraintKey;
                  const enabled = isConstraintEnabled(constraintKey);

                  const renderConstraintContent = () => {
                    switch (constraintKey) {
                      case 'noWednesdayAfternoon':
                        return (
                          <div className="flex-1 min-w-0 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div
                                className={`text-xs font-semibold ${
                                  enabled ? 'text-slate-900' : 'text-slate-500'
                                }`}
                              >
                                Không dạy Chiều Thứ 4 (ràng buộc cứng toàn trường)
                              </div>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                Khóa toàn bộ Buổi Chiều Thứ 4 cho tất cả lớp &amp; giáo viên (Thứ 2–Thứ 6)
                              </div>
                            </div>
                            <ToggleSwitch
                              checked={enabled}
                              onChange={(next) =>
                                onUpdateConfig({ ...config, noWednesdayAfternoon: next })
                              }
                              ariaLabel="Bật hoặc tắt không dạy Chiều Thứ 4"
                            />
                          </div>
                        );

                      case 'noGrade9FridayAfternoon':
                        return (
                          <div className="flex-1 min-w-0 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div
                                className={`text-xs font-semibold ${
                                  enabled ? 'text-slate-900' : 'text-slate-500'
                                }`}
                              >
                                Không dạy Chiều Thứ 6 đối với Khối 9 (Phụ đạo &amp; BD HSG)
                              </div>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                Khóa toàn bộ Buổi Chiều Thứ 6 cho các lớp Khối 9 để phục vụ phụ đạo và bồi dưỡng HSG
                              </div>
                            </div>
                            <ToggleSwitch
                              checked={enabled}
                              onChange={(next) =>
                                onUpdateConfig({ ...config, noGrade9FridayAfternoon: next })
                              }
                              ariaLabel="Bật hoặc tắt không dạy Chiều Thứ 6 Khối 9"
                            />
                          </div>
                        );

                      case 'noGrade8FridayMorning':
                        return (
                          <div className="flex-1 min-w-0 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div
                                className={`text-xs font-semibold ${
                                  enabled ? 'text-slate-900' : 'text-slate-500'
                                }`}
                              >
                                Không dạy Sáng Thứ 6 đối với Khối 8 (Phụ đạo &amp; BD HSG)
                              </div>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                Khóa toàn bộ Buổi Sáng Thứ 6 cho các lớp Khối 8 để phục vụ phụ đạo và bồi dưỡng HSG
                              </div>
                            </div>
                            <ToggleSwitch
                              checked={enabled}
                              onChange={(next) =>
                                onUpdateConfig({ ...config, noGrade8FridayMorning: next })
                              }
                              ariaLabel="Bật hoặc tắt không dạy Sáng Thứ 6 Khối 8"
                            />
                          </div>
                        );

                      case 'maxPeriodsPerDay': {
                        const currentVal: 'range7_8_pref7' | 'max7' =
                          (config.maxPeriodsPerDay ?? 8) <= 7 ? 'max7' : 'range7_8_pref7';
                        return (
                          <div className="flex-1 min-w-0 space-y-2">
                            <div className="flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <div
                                  className={`text-xs font-semibold ${
                                    enabled ? 'text-slate-900' : 'text-slate-500'
                                  }`}
                                >
                                  Số tiết dạy tối đa mỗi ngày (7 – 8 tiết/ngày)
                                </div>
                                <div className="text-[11px] text-slate-500 mt-0.5">
                                  {enabled
                                    ? 'Giới hạn hoặc ưu tiên giữ gọn trong ≤ 7 tiết/ngày khi khả thi'
                                    : 'Đang tắt — không giới hạn ưu tiên ngày 7 tiết (tối đa 8 tiết/ngày tự do)'}
                                </div>
                              </div>
                              <ToggleSwitch
                                checked={enabled}
                                onChange={(next) => {
                                  if (next) {
                                    applyMaxDayMode(savedMaxDayModeRef.current);
                                  } else {
                                    savedMaxDayModeRef.current = currentVal;
                                    onUpdateConfig({
                                      ...config,
                                      maxPeriodsPerDay: 8,
                                      preferMaxSevenPeriodsPerDay: false,
                                    });
                                  }
                                }}
                                ariaLabel="Bật hoặc tắt ràng buộc số tiết tối đa mỗi ngày"
                              />
                            </div>
                            {enabled && (
                              <select
                                value={currentVal}
                                onMouseDown={(e) => e.stopPropagation()}
                                onChange={(e) =>
                                  applyMaxDayMode(e.target.value as 'range7_8_pref7' | 'max7')
                                }
                                aria-label="Số tiết dạy tối đa mỗi ngày"
                                className="h-8 px-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-md w-full sm:w-auto max-w-full"
                              >
                                <option value="range7_8_pref7">7–8 tiết (Ưu tiên ≤ 7 tiết)</option>
                                <option value="max7">Bắt buộc ≤ 7 tiết/ngày</option>
                              </select>
                            )}
                          </div>
                        );
                      }

                      case 'minTeacherPeriodsPerSession': {
                        const currentVal: 'range2_4_pref3' | 'min3' | 'range2_4' =
                          (config.minTeacherPeriodsPerSession ?? 2) >= 3
                            ? 'min3'
                            : (config.preferTeacherThreePeriodsPerSession ?? true)
                              ? 'range2_4_pref3'
                              : 'range2_4';
                        return (
                          <div className="flex-1 min-w-0 space-y-2">
                            <div className="flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <div
                                  className={`text-xs font-semibold ${
                                    enabled ? 'text-slate-900' : 'text-slate-500'
                                  }`}
                                >
                                  Số tiết dạy mỗi buổi của giáo viên (2 – 4 tiết/buổi)
                                </div>
                                <div className="text-[11px] text-slate-500 mt-0.5">
                                  {enabled
                                    ? 'Cho phép xếp từ 2 đến 4 tiết/buổi, ưu tiên gom thành các buổi 3 tiết để giảm lủng tiết'
                                    : 'Đang tắt — không ràng buộc số tiết tối thiểu mỗi buổi của giáo viên'}
                                </div>
                              </div>
                              <ToggleSwitch
                                checked={enabled}
                                onChange={(next) => {
                                  if (next) {
                                    applyMinTeacherMode(savedMinTeacherModeRef.current);
                                  } else {
                                    savedMinTeacherModeRef.current = currentVal;
                                    onUpdateConfig({
                                      ...config,
                                      minTeacherPeriodsPerSession: 0,
                                      preferTeacherThreePeriodsPerSession: false,
                                    });
                                  }
                                }}
                                ariaLabel="Bật hoặc tắt ràng buộc số tiết mỗi buổi của giáo viên"
                              />
                            </div>
                            {enabled && (
                              <select
                                value={currentVal}
                                onMouseDown={(e) => e.stopPropagation()}
                                onChange={(e) =>
                                  applyMinTeacherMode(
                                    e.target.value as 'range2_4_pref3' | 'min3' | 'range2_4'
                                  )
                                }
                                aria-label="Số tiết dạy mỗi buổi của giáo viên"
                                className="h-8 px-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-md w-full sm:w-auto max-w-full"
                              >
                                <option value="range2_4_pref3">2–4 tiết (Ưu tiên 3 tiết)</option>
                                <option value="min3">3–4 tiết (Tối thiểu 3 tiết)</option>
                                <option value="range2_4">2–4 tiết (Tự do)</option>
                              </select>
                            )}
                          </div>
                        );
                      }

                      case 'maxTeacherSessionsPerWeek': {
                        const sessState = getTeacherSessionConstraintState(config);
                        return (
                          <div className="flex-1 min-w-0 space-y-2">
                            <div className="flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <div
                                  className={`text-xs font-semibold ${
                                    enabled ? 'text-slate-900' : 'text-slate-500'
                                  }`}
                                >
                                  Số buổi dạy mỗi tuần của giáo viên (5 buổi/tuần)
                                </div>
                                <div className="text-[11px] text-slate-500 mt-0.5">
                                  {enabled
                                    ? 'Bố trí giáo viên dạy tối đa 5 buổi/tuần (hoặc ưu tiên dưới 6 buổi/tuần)'
                                    : 'Đang tắt — không bắt buộc giới hạn 5 buổi dạy mỗi tuần'}
                                </div>
                              </div>
                              <ToggleSwitch
                                checked={enabled}
                                onChange={(next) => {
                                  if (next) {
                                    updateTeacherSessionConstraints(
                                      true,
                                      savedFiveSessionsModeRef.current,
                                      sessState.sixEnabled,
                                      sessState.sixMode
                                    );
                                  } else {
                                    savedFiveSessionsModeRef.current = sessState.fiveMode;
                                    updateTeacherSessionConstraints(
                                      false,
                                      sessState.fiveMode,
                                      sessState.sixEnabled,
                                      sessState.sixMode
                                    );
                                  }
                                }}
                                ariaLabel="Bật hoặc tắt ràng buộc số buổi dạy mỗi tuần của giáo viên (5 buổi/tuần)"
                              />
                            </div>
                            {enabled && (
                              <select
                                value={sessState.fiveMode}
                                onMouseDown={(e) => e.stopPropagation()}
                                onChange={(e) =>
                                  updateTeacherSessionConstraints(
                                    true,
                                    e.target.value as TeacherFiveSessionsMode,
                                    sessState.sixEnabled,
                                    sessState.sixMode
                                  )
                                }
                                aria-label="Chế độ giới hạn 5 buổi dạy mỗi tuần của giáo viên"
                                className="h-8 px-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-md w-full sm:w-auto max-w-full"
                              >
                                <option value="max5">Bắt buộc ≤ 5 buổi/tuần (Mặc định)</option>
                                <option value="pref_under6">
                                  Linh hoạt — Ưu tiên &lt; 6 buổi/tuần
                                </option>
                              </select>
                            )}
                          </div>
                        );
                      }

                      case 'maxTeacherSixSessionsPerWeek': {
                        const sessState = getTeacherSessionConstraintState(config);
                        const stricterFiveActive =
                          sessState.fiveEnabled && sessState.fiveMode === 'max5';
                        return (
                          <div className="flex-1 min-w-0 space-y-2">
                            <div className="flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <div
                                  className={`text-xs font-semibold ${
                                    enabled ? 'text-slate-900' : 'text-slate-500'
                                  }`}
                                >
                                  Số buổi dạy mỗi tuần của giáo viên (6 buổi/tuần)
                                </div>
                                <div className="text-[11px] text-slate-500 mt-0.5">
                                  {enabled
                                    ? 'Bố trí giáo viên dạy tối đa 6 buổi/tuần (hoặc chọn linh hoạt)'
                                    : 'Đang tắt — không giới hạn mức 6 buổi dạy mỗi tuần cho giáo viên'}
                                </div>
                              </div>
                              <ToggleSwitch
                                checked={enabled}
                                onChange={(next) => {
                                  if (next) {
                                    updateTeacherSessionConstraints(
                                      sessState.fiveEnabled,
                                      sessState.fiveMode,
                                      true,
                                      savedSixSessionsModeRef.current
                                    );
                                  } else {
                                    savedSixSessionsModeRef.current = sessState.sixMode;
                                    updateTeacherSessionConstraints(
                                      sessState.fiveEnabled,
                                      sessState.fiveMode,
                                      false,
                                      sessState.sixMode
                                    );
                                  }
                                }}
                                ariaLabel="Bật hoặc tắt ràng buộc số buổi dạy mỗi tuần của giáo viên (6 buổi/tuần)"
                              />
                            </div>
                            {enabled && (
                              <div className="flex flex-wrap items-center gap-2">
                                <select
                                  value={sessState.sixMode}
                                  onMouseDown={(e) => e.stopPropagation()}
                                  onChange={(e) => {
                                    const nextMode = e.target.value as TeacherSixSessionsMode;
                                    // If user explicitly chooses a 6/7-session flexible mode while strict 5-session cap is ON,
                                    // switch off strict 5-session cap so the selected 6-session mode takes immediate effect.
                                    updateTeacherSessionConstraints(
                                      stricterFiveActive ? false : sessState.fiveEnabled,
                                      sessState.fiveMode,
                                      true,
                                      nextMode
                                    );
                                  }}
                                  aria-label="Chế độ giới hạn 6 buổi dạy mỗi tuần của giáo viên"
                                  className="h-8 px-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-md w-full sm:w-auto max-w-full"
                                >
                                  <option value="max6">Bắt buộc ≤ 6 buổi/tuần (Mặc định)</option>
                                  <option value="max6_pref_under6">
                                    Tối đa 6 buổi/tuần (Ưu tiên &lt; 6 buổi)
                                  </option>
                                  <option value="range6_7_pref6">
                                    Linh hoạt 6–7 buổi/tuần (Ưu tiên ≤ 6 buổi)
                                  </option>
                                  <option value="max7">Linh hoạt tối đa 7 buổi/tuần</option>
                                </select>
                                {stricterFiveActive && (
                                  <div className="flex items-center gap-1.5 text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1">
                                    <span>Đang bật mức chặt hơn (≤ 5 buổi).</span>
                                    <button
                                      type="button"
                                      onMouseDown={(e) => e.stopPropagation()}
                                      onClick={() =>
                                        updateTeacherSessionConstraints(
                                          false,
                                          sessState.fiveMode,
                                          true,
                                          sessState.sixMode
                                        )
                                      }
                                      className="font-semibold text-blue-700 hover:text-blue-900 underline underline-offset-2 cursor-pointer"
                                    >
                                      Chỉ dùng 6 buổi
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      }

                      case 'maxTeacherGapsPerWeek': {
                        const currentGap = config.maxTeacherGapsPerWeek ?? 2;
                        return (
                          <div className="flex-1 min-w-0 space-y-2">
                            <div className="flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <div
                                  className={`text-xs font-semibold ${
                                    enabled ? 'text-slate-900' : 'text-slate-500'
                                  }`}
                                >
                                  Hạn chế tối đa lủng tiết của giáo viên
                                </div>
                                <div className="text-[11px] text-slate-500 mt-0.5">
                                  {enabled
                                    ? 'Tối ưu giảm tối đa tiết trống chen giữa buổi dạy theo mức giới hạn mỗi tuần'
                                    : 'Đang tắt — không giới hạn số tiết lủng mỗi tuần của giáo viên'}
                                </div>
                              </div>
                              <ToggleSwitch
                                checked={enabled}
                                onChange={(next) => {
                                  if (next) {
                                    onUpdateConfig({
                                      ...config,
                                      maxTeacherGapsPerWeek: savedMaxGapsRef.current || 2,
                                    });
                                  } else {
                                    if (currentGap > 0) savedMaxGapsRef.current = currentGap;
                                    onUpdateConfig({
                                      ...config,
                                      maxTeacherGapsPerWeek: 0,
                                    });
                                  }
                                }}
                                ariaLabel="Bật hoặc tắt ràng buộc hạn chế lủng tiết của giáo viên"
                              />
                            </div>
                            {enabled && (
                              <select
                                value={String(currentGap)}
                                onMouseDown={(e) => e.stopPropagation()}
                                onChange={(e) => {
                                  const nextVal = Number(e.target.value);
                                  savedMaxGapsRef.current = nextVal;
                                  onUpdateConfig({
                                    ...config,
                                    maxTeacherGapsPerWeek: nextVal,
                                  });
                                }}
                                aria-label="Số tiết lủng tối đa mỗi tuần của giáo viên"
                                className="h-8 px-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-md w-full sm:w-auto max-w-full"
                              >
                                <option value="1">Tối đa 1 tiết lủng/tuần</option>
                                <option value="2">Tối đa 2 tiết lủng/tuần (Mặc định)</option>
                                <option value="3">Tối đa 3 tiết lủng/tuần</option>
                              </select>
                            )}
                          </div>
                        );
                      }

                      case 'limitTeacherFourPerSessionAndSevenPerDay':
                        return (
                          <div className="flex-1 min-w-0 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div
                                className={`text-xs font-semibold ${
                                  enabled ? 'text-slate-900' : 'text-slate-500'
                                }`}
                              >
                                Hạn chế tối đa: 4 tiết/buổi, 7 tiết/ngày và dưới 2 tiết/buổi cho giáo viên
                              </div>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                Ưu tiên mỗi giáo viên dạy 3 tiết/buổi (không dưới 2 tiết/buổi) và tối đa ≤ 7 tiết/ngày (hạn chế tối đa ngày 8 tiết, không vượt quá 7 tiết/ngày)
                              </div>
                            </div>
                            <ToggleSwitch
                              checked={enabled}
                              onChange={(next) =>
                                onUpdateConfig({
                                  ...config,
                                  limitTeacherFourPerSessionAndSevenPerDay: next,
                                })
                              }
                              ariaLabel="Bật hoặc tắt hạn chế 4 tiết/buổi và 7 tiết/ngày"
                            />
                          </div>
                        );

                      case 'hdtnMaxOnePerDay':
                        return (
                          <div className="flex-1 min-w-0 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div
                                className={`text-xs font-semibold ${
                                  enabled ? 'text-slate-900' : 'text-slate-500'
                                }`}
                              >
                                Riêng môn HĐTN không dạy quá 1 tiết/lớp/ngày
                              </div>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                Rải các tiết HĐTN của từng lớp sang các ngày khác nhau (không xếp 2–3 tiết HĐTN cùng một ngày cho một lớp)
                              </div>
                            </div>
                            <ToggleSwitch
                              checked={enabled}
                              onChange={(next) =>
                                onUpdateConfig({ ...config, hdtnMaxOnePerDay: next })
                              }
                              ariaLabel="Bật hoặc tắt ràng buộc môn HĐTN tối đa 1 tiết/ngày"
                            />
                          </div>
                        );

                      case 'gdtcMaxOnePerDaySpaced':
                        return (
                          <div className="flex-1 min-w-0 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div
                                className={`text-xs font-semibold ${
                                  enabled ? 'text-slate-900' : 'text-slate-500'
                                }`}
                              >
                                Môn GDTC mỗi ngày mỗi lớp chỉ học 1 tiết
                              </div>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                Không xếp quá 1 tiết Giáo dục thể chất (GDTC) trong cùng một ngày đối với cùng một lớp (tự động tắt ràng buộc GDTC tiết đôi nếu bật)
                              </div>
                            </div>
                            <ToggleSwitch
                              checked={enabled}
                              onChange={(next) =>
                                onUpdateConfig({
                                  ...config,
                                  gdtcMaxOnePerDaySpaced: next,
                                  ...(next ? { gdtcRequireDoublePeriod: false } : {}),
                                })
                              }
                              ariaLabel="Bật hoặc tắt ràng buộc môn GDTC tối đa 1 tiết/lớp/ngày"
                            />
                          </div>
                        );

                      case 'gdtcRequireDoublePeriod':
                        return (
                          <div className="flex-1 min-w-0 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div
                                className={`text-xs font-semibold ${
                                  enabled ? 'text-slate-900' : 'text-slate-500'
                                }`}
                              >
                                Môn GDTC bắt buộc dạy tiết đôi (2 tiết liên tục/lớp)
                              </div>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                Mỗi lớp học 2 tiết Giáo dục thể chất (GDTC) liên tiếp trong cùng một buổi (tự động tắt ràng buộc tối đa 1 tiết GDTC/ngày nếu bật)
                              </div>
                            </div>
                            <ToggleSwitch
                              checked={enabled}
                              onChange={(next) =>
                                onUpdateConfig({
                                  ...config,
                                  gdtcRequireDoublePeriod: next,
                                  ...(next ? { gdtcMaxOnePerDaySpaced: false } : {}),
                                })
                              }
                              ariaLabel="Bật hoặc tắt ràng buộc môn GDTC bắt buộc dạy tiết đôi"
                            />
                          </div>
                        );

                      case 'englishMaxOnePerSession':
                        return (
                          <div className="flex-1 min-w-0 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div
                                className={`text-xs font-semibold ${
                                  enabled ? 'text-slate-900' : 'text-slate-500'
                                }`}
                              >
                                Môn Tiếng Anh mỗi lớp học tối đa 1 tiết/buổi
                              </div>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                Không xếp từ 2 tiết Tiếng Anh trở lên trong cùng một buổi (Sáng hoặc Chiều) đối với cùng một lớp
                              </div>
                            </div>
                            <ToggleSwitch
                              checked={enabled}
                              onChange={(next) =>
                                onUpdateConfig({ ...config, englishMaxOnePerSession: next })
                              }
                              ariaLabel="Bật hoặc tắt ràng buộc Tiếng Anh tối đa 1 tiết/buổi"
                            />
                          </div>
                        );

                      case 'mathLitMaxTwoAdjacentPerSession':
                        return (
                          <div className="flex-1 min-w-0 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div
                                className={`text-xs font-semibold ${
                                  enabled ? 'text-slate-900' : 'text-slate-500'
                                }`}
                              >
                                Môn Ngữ văn, Toán tối đa 2 tiết/ngày (liền nhau), cách nhau 2–4 buổi (1–2 ngày)
                              </div>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                Mỗi lớp dạy tối đa 2 tiết Ngữ văn hoặc Toán trong một ngày/buổi (nếu có 2 tiết thì xếp liền nhau) và cách nhau 2–4 buổi
                              </div>
                            </div>
                            <ToggleSwitch
                              checked={enabled}
                              onChange={(next) =>
                                onUpdateConfig({
                                  ...config,
                                  mathLitMaxTwoAdjacentPerSession: next,
                                })
                              }
                              ariaLabel="Bật hoặc tắt ràng buộc Ngữ văn và Toán"
                            />
                          </div>
                        );

                      case 'noItAfterPe':
                        return (
                          <div className="flex-1 min-w-0 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div
                                className={`text-xs font-semibold ${
                                  enabled ? 'text-slate-900' : 'text-slate-500'
                                }`}
                              >
                                Không bố trí môn Tin học sau tiết GDTC
                              </div>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                Không xếp tiết Tin học liền ngay sau tiết Giáo dục thể chất (GDTC) trong cùng một buổi học
                              </div>
                            </div>
                            <ToggleSwitch
                              checked={enabled}
                              onChange={(next) =>
                                onUpdateConfig({ ...config, noItAfterPe: next })
                              }
                              ariaLabel="Bật hoặc tắt không xếp Tin học sau GDTC"
                            />
                          </div>
                        );

                      case 'noMusicArtOverlap':
                        return (
                          <div className="flex-1 min-w-0 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div
                                className={`text-xs font-semibold ${
                                  enabled ? 'text-slate-900' : 'text-slate-500'
                                }`}
                              >
                                Môn Âm nhạc không dạy cùng tiết với môn Mĩ thuật (ưu tiên mỗi môn dạy một buổi)
                              </div>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                Trong toàn trường, có tiết môn Âm nhạc thì không có tiết môn Mĩ thuật ở cùng tiết; đồng thời ưu tiên tách riêng mỗi môn dạy một buổi
                              </div>
                            </div>
                            <ToggleSwitch
                              checked={enabled}
                              onChange={(next) =>
                                onUpdateConfig({ ...config, noMusicArtOverlap: next })
                              }
                              ariaLabel="Bật hoặc tắt ràng buộc môn Âm nhạc không dạy cùng tiết với môn Mĩ thuật"
                            />
                          </div>
                        );

                      case 'homeroomTeachMondayMorning':
                        return (
                          <div className="flex-1 min-w-0 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div
                                className={`text-xs font-semibold ${
                                  enabled ? 'text-slate-900' : 'text-slate-500'
                                }`}
                              >
                                Giáo viên chủ nhiệm phải có tiết dạy vào Sáng Thứ 2
                              </div>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                Bảo đảm tất cả giáo viên chủ nhiệm đều có tiết giảng dạy trong Buổi Sáng Thứ 2 (sau tiết Chào Cờ)
                              </div>
                            </div>
                            <ToggleSwitch
                              checked={enabled}
                              onChange={(next) =>
                                onUpdateConfig({ ...config, homeroomTeachMondayMorning: next })
                              }
                              ariaLabel="Bật hoặc tắt GVCN dạy Sáng Thứ 2"
                            />
                          </div>
                        );

                      case 'teacherBothMorningAndAfternoon':
                        return (
                          <div className="flex-1 min-w-0 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div
                                className={`text-xs font-semibold ${
                                  enabled ? 'text-slate-900' : 'text-slate-500'
                                }`}
                              >
                                Có tiết dạy cả buổi sáng và buổi chiều (ưu tiên nếu được)
                              </div>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                Ưu tiên bố trí mỗi giáo viên có cả tiết dạy Buổi Sáng và Buổi Chiều nếu điều kiện tiết bận &amp; phân công cho phép
                              </div>
                            </div>
                            <ToggleSwitch
                              checked={enabled}
                              onChange={(next) =>
                                onUpdateConfig({
                                  ...config,
                                  teacherBothMorningAndAfternoon: next,
                                })
                              }
                              ariaLabel="Bật hoặc tắt ưu tiên GV dạy cả sáng và chiều"
                            />
                          </div>
                        );
                    }
                  };

                  return (
                    <div
                      key={constraintKey}
                      draggable
                      onDragStart={(e) => {
                        setDraggingKey(constraintKey);
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', constraintKey);
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'move';
                        if (dragOverKey !== constraintKey) {
                          setDragOverKey(constraintKey);
                        }
                      }}
                      onDragLeave={() => {
                        if (dragOverKey === constraintKey) {
                          setDragOverKey(null);
                        }
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        const srcKey =
                          draggingKey ??
                          (e.dataTransfer.getData('text/plain') as ScheduleConstraintKey);
                        const fromIdx = orderedConstraints.indexOf(srcKey);
                        const toIdx = index;
                        if (fromIdx >= 0 && toIdx >= 0 && fromIdx !== toIdx) {
                          moveConstraintByIndex(fromIdx, toIdx);
                        }
                        setDraggingKey(null);
                        setDragOverKey(null);
                      }}
                      onDragEnd={() => {
                        setDraggingKey(null);
                        setDragOverKey(null);
                      }}
                      className={`flex items-center gap-2.5 p-2.5 rounded-md border transition-all ${
                        isDragging
                          ? 'opacity-45 bg-slate-100 border-slate-300'
                          : isDragOver
                            ? 'bg-blue-50/70 border-blue-500 ring-2 ring-blue-500/30'
                            : enabled
                              ? 'bg-slate-50 border-slate-200 hover:border-slate-300'
                              : 'bg-white border-slate-200/80 opacity-75 hover:opacity-100'
                      }`}
                    >
                      {/* Priority rank + drag handle + up/down arrows */}
                      <div className="flex items-center gap-1.5 shrink-0 select-none">
                        <span
                          title="Kéo thả để thay đổi vị trí ưu tiên"
                          className="text-slate-400 hover:text-slate-600 cursor-grab active:cursor-grabbing"
                        >
                          <GripVertical className="w-3.5 h-3.5" />
                        </span>
                        <span
                          title={`Mức ưu tiên #${index + 1}`}
                          className={`w-6 h-6 rounded text-[10px] font-mono font-bold tabular-nums flex items-center justify-center border ${
                            !enabled
                              ? 'bg-slate-100 text-slate-400 border-slate-200'
                              : index < 3
                                ? 'bg-blue-50 text-blue-800 border-blue-200'
                                : 'bg-white text-slate-600 border-slate-200'
                          }`}
                        >
                          {index + 1}
                        </span>
                        <div className="flex flex-col gap-0.5">
                          <button
                            type="button"
                            disabled={index === 0}
                            onClick={() => moveConstraintByIndex(index, index - 1)}
                            aria-label={`Tăng mức ưu tiên mục ${index + 1}`}
                            title="Di chuyển lên (ưu tiên cao hơn)"
                            className="p-0.5 rounded bg-white border border-slate-200 text-slate-600 hover:text-blue-700 hover:border-blue-300 disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={index === orderedConstraints.length - 1}
                            onClick={() => moveConstraintByIndex(index, index + 1)}
                            aria-label={`Giảm mức ưu tiên mục ${index + 1}`}
                            title="Di chuyển xuống (ưu tiên thấp hơn)"
                            className="p-0.5 rounded bg-white border border-slate-200 text-slate-600 hover:text-blue-700 hover:border-blue-300 disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                        </div>
                      </div>

                      {renderConstraintContent()}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-slate-200">
            {!confirmReset ? (
              <button
                type="button"
                onClick={() => setConfirmReset(true)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-red-700"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Khôi phục dữ liệu mẫu ban đầu (12 lớp, 26 GV)
              </button>
            ) : (
              <div className="flex items-center justify-between gap-2 bg-red-50 border border-red-200 rounded-md px-3 py-2 text-xs">
                <span className="text-red-900 font-medium">
                  Xác nhận đặt lại toàn bộ dữ liệu mẫu?
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setConfirmReset(false)}
                    className="px-2 py-1 text-slate-700 bg-white border border-slate-300 rounded"
                  >
                    Hủy
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onResetSampleData();
                      setConfirmReset(false);
                    }}
                    className="px-2.5 py-1 text-white bg-red-700 rounded font-semibold hover:bg-red-800"
                  >
                    Khôi phục
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Class List Management */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900">
              Danh sách lớp học ({classes.length} lớp)
            </h3>
            <span className="text-xs text-slate-500">
              Nhóm hiển thị: Khối 6 &amp; 9 · Khối 7 &amp; 8
            </span>
          </div>

          <form onSubmit={handleAddClass} className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={newClassName}
              onChange={(e) => setNewClassName(e.target.value)}
              placeholder="Tên lớp mới (vd: 6/4)"
              className="h-9 px-3 text-xs border border-slate-300 rounded-md w-44"
            />
            <select
              value={newGrade}
              onChange={(e) => setNewGrade(Number(e.target.value))}
              className="h-9 px-3 text-xs border border-slate-300 rounded-md bg-white"
            >
              <option value={6}>Khối 6</option>
              <option value={7}>Khối 7</option>
              <option value={8}>Khối 8</option>
              <option value={9}>Khối 9</option>
            </select>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-semibold text-white bg-blue-800 rounded-md hover:bg-blue-900"
            >
              <Plus className="w-3.5 h-3.5" />
              Thêm lớp
            </button>
          </form>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
            {classes.map((cls) => {
              const count = assignments
                .filter((a) => a.classId === cls.id)
                .reduce((s, a) => s + a.periodsPerWeek, 0);
              return (
                <div
                  key={cls.id}
                  className="flex items-center justify-between px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-md"
                >
                  <div>
                    <div className="text-xs font-bold text-slate-900">
                      Lớp {cls.name}
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                      Khối {cls.grade} · {count} tiết
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onDeleteClass(cls.id)}
                    title={`Xóa lớp ${cls.name}`}
                    className="p-1 text-slate-400 hover:text-red-700 rounded"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
