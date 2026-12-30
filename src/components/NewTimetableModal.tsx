import React, { useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Eraser,
  FilePlus2,
  FolderPlus,
  Sparkles,
  X,
} from 'lucide-react';
import { ScheduleConfig } from '../types/schedule';

export type NewTimetableMode = 'fresh_auto' | 'blank_slots' | 'blank_all';

export interface CreateNewTimetablePayload {
  mode: NewTimetableMode;
  semester: string;
  schoolYear: string;
  effectiveDate: string;
  includeSaturday: boolean;
  noWednesdayAfternoon: boolean;
  noGrade9FridayAfternoon: boolean;
  noGrade8FridayMorning: boolean;
  englishMaxOnePerSession: boolean;
  mathLitMaxTwoAdjacentPerSession: boolean;
  gdtcMaxOnePerDaySpaced: boolean;
  gdtcRequireDoublePeriod: boolean;
  noItAfterPe: boolean;
  noMusicArtOverlap: boolean;
  homeroomTeachMondayMorning: boolean;
  teacherBothMorningAndAfternoon: boolean;
  maxTeacherSessionsPerWeek: number;
  preferTeacherSixSessionsPerWeek: boolean;
  preferTeacherUnderSixSessionsPerWeek: boolean;
  maxTeacherGapsPerWeek: number;
  limitTeacherFourPerSessionAndSevenPerDay: boolean;
  archiveCurrentFirst: boolean;
  archiveName: string;
}

interface NewTimetableModalProps {
  currentConfig: ScheduleConfig;
  classCount: number;
  teacherCount: number;
  assignmentCount: number;
  slotCount: number;
  isScheduleLocked: boolean;
  onCreate: (payload: CreateNewTimetablePayload) => void;
  onClose: () => void;
}

function getDefaultTodayEffectiveDate(): string {
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const yyyy = now.getFullYear();
  return `Từ ${dd}/${mm}/${yyyy}`;
}

export const NewTimetableModal: React.FC<NewTimetableModalProps> = ({
  currentConfig,
  classCount,
  teacherCount,
  assignmentCount,
  slotCount,
  isScheduleLocked,
  onCreate,
  onClose,
}) => {
  const [mode, setMode] = useState<NewTimetableMode>('fresh_auto');
  const [semester, setSemester] = useState<string>(currentConfig.semester);
  const [schoolYear, setSchoolYear] = useState<string>(currentConfig.schoolYear);
  const [effectiveDate, setEffectiveDate] = useState<string>(getDefaultTodayEffectiveDate());
  const [includeSaturday, setIncludeSaturday] = useState<boolean>(currentConfig.includeSaturday);
  const [noWednesdayAfternoon, setNoWednesdayAfternoon] = useState<boolean>(
    currentConfig.noWednesdayAfternoon ?? true
  );
  const [noGrade9FridayAfternoon, setNoGrade9FridayAfternoon] = useState<boolean>(
    currentConfig.noGrade9FridayAfternoon ?? true
  );
  const [noGrade8FridayMorning, setNoGrade8FridayMorning] = useState<boolean>(
    currentConfig.noGrade8FridayMorning ?? true
  );
  const [englishMaxOnePerSession, setEnglishMaxOnePerSession] = useState<boolean>(
    currentConfig.englishMaxOnePerSession ?? true
  );
  const [mathLitMaxTwoAdjacentPerSession, setMathLitMaxTwoAdjacentPerSession] = useState<boolean>(
    currentConfig.mathLitMaxTwoAdjacentPerSession ?? true
  );
  const [gdtcRequireDoublePeriod, setGdtcRequireDoublePeriod] = useState<boolean>(
    currentConfig.gdtcRequireDoublePeriod ?? false
  );
  const [gdtcMaxOnePerDaySpaced, setGdtcMaxOnePerDaySpaced] = useState<boolean>(
    !(currentConfig.gdtcRequireDoublePeriod ?? false) &&
      (currentConfig.gdtcMaxOnePerDaySpaced ?? true)
  );
  const [noItAfterPe, setNoItAfterPe] = useState<boolean>(
    currentConfig.noItAfterPe ?? true
  );
  const [noMusicArtOverlap, setNoMusicArtOverlap] = useState<boolean>(
    currentConfig.noMusicArtOverlap ?? true
  );
  const [homeroomTeachMondayMorning, setHomeroomTeachMondayMorning] = useState<boolean>(
    currentConfig.homeroomTeachMondayMorning ?? true
  );
  const [teacherBothMorningAndAfternoon, setTeacherBothMorningAndAfternoon] = useState<boolean>(
    currentConfig.teacherBothMorningAndAfternoon ?? true
  );
  const [maxTeacherSessionsPerWeek, setMaxTeacherSessionsPerWeek] = useState<number>(
    currentConfig.maxTeacherSessionsPerWeek ?? 5
  );
  const [preferTeacherSixSessionsPerWeek, setPreferTeacherSixSessionsPerWeek] = useState<boolean>(
    currentConfig.preferTeacherSixSessionsPerWeek ?? true
  );
  const [preferTeacherUnderSixSessionsPerWeek, setPreferTeacherUnderSixSessionsPerWeek] =
    useState<boolean>(currentConfig.preferTeacherUnderSixSessionsPerWeek ?? true);
  const [maxTeacherGapsPerWeek, setMaxTeacherGapsPerWeek] = useState<number>(
    currentConfig.maxTeacherGapsPerWeek ?? 2
  );
  const [limitTeacherFourPerSessionAndSevenPerDay, setLimitTeacherFourPerSessionAndSevenPerDay] =
    useState<boolean>(currentConfig.limitTeacherFourPerSessionAndSevenPerDay ?? true);
  const [archiveCurrentFirst, setArchiveCurrentFirst] = useState<boolean>(slotCount > 0);
  const [archiveName, setArchiveName] = useState<string>(() => {
    const now = new Date();
    const dd = String(now.getDate()).padStart(2, '0');
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    return `TKB ${currentConfig.semester} (${currentConfig.effectiveDate}) - Lưu ${dd}/${mm}`;
  });
  const [confirmBlankAll, setConfirmBlankAll] = useState<boolean>(false);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'blank_all' && !confirmBlankAll) {
      setConfirmBlankAll(true);
      return;
    }
    onCreate({
      mode,
      semester: semester.trim() || currentConfig.semester,
      schoolYear: schoolYear.trim() || currentConfig.schoolYear,
      effectiveDate: effectiveDate.trim() || getDefaultTodayEffectiveDate(),
      includeSaturday,
      noWednesdayAfternoon,
      noGrade9FridayAfternoon,
      noGrade8FridayMorning,
      englishMaxOnePerSession,
      mathLitMaxTwoAdjacentPerSession,
      gdtcMaxOnePerDaySpaced,
      gdtcRequireDoublePeriod,
      noItAfterPe,
      noMusicArtOverlap,
      homeroomTeachMondayMorning,
      teacherBothMorningAndAfternoon,
      maxTeacherSessionsPerWeek,
      preferTeacherSixSessionsPerWeek,
      preferTeacherUnderSixSessionsPerWeek,
      maxTeacherGapsPerWeek,
      limitTeacherFourPerSessionAndSevenPerDay,
      archiveCurrentFirst: archiveCurrentFirst && slotCount > 0,
      archiveName:
        archiveName.trim() ||
        `Bản lưu tự động (${currentConfig.semester} · ${currentConfig.schoolYear})`,
    });
  };

  const modeCards: {
    id: NewTimetableMode;
    title: string;
    subtitle: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: string;
    danger?: boolean;
  }[] = [
    {
      id: 'fresh_auto',
      title: 'Tạo mới & Xếp tự động phương án mới',
      subtitle: `Giữ nguyên ${classCount} lớp, ${teacherCount} giáo viên & ${assignmentCount} phân công hiện có; xóa vị trí & khóa tiết cũ rồi xếp mới hoàn toàn.`,
      icon: Sparkles,
      badge: 'Đề xuất',
    },
    {
      id: 'blank_slots',
      title: 'Tạo bảng TKB trống (giữ nguyên lớp & GV)',
      subtitle:
        'Xóa sạch các tiết đã xếp (chỉ giữ Tiết 1 Thứ 2: Chào Cờ) để chỉnh phân công, cập nhật tiết bận hoặc xếp mới sau.',
      icon: Eraser,
    },
    {
      id: 'blank_all',
      title: 'Tạo mới trắng hoàn toàn (trường / năm học mới)',
      subtitle:
        'Xóa sạch TKB, danh sách lớp, giáo viên và phân công hiện tại để nhập mới từ đầu hoặc tải từ tệp Excel.',
      icon: FolderPlus,
      danger: true,
    },
  ];

  return (
    <div
      className="no-print fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white border border-slate-200 rounded-xl shadow-xl w-full max-w-2xl max-h-[92vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-blue-50 border border-blue-200 flex items-center justify-center shrink-0">
              <FilePlus2 className="w-4 h-4 text-blue-800" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-slate-900">Tạo mới Thời khóa biểu</h2>
              <p className="text-xs text-slate-500">
                Thiết lập thông tin đợt áp dụng mới và chọn cách khởi tạo dữ liệu
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng hộp thoại tạo mới"
            className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 space-y-5">
          {isScheduleLocked && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-amber-950">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>
                Thời khóa biểu hiện tại đang được <strong>KHÓA CỐ ĐỊNH</strong>. Khi tạo mới, hệ
                thống sẽ tự động mở khóa cho bảng mới (khuyên dùng tùy chọn lưu trữ TKB cũ bên dưới
                để giữ an toàn).
              </span>
            </div>
          )}

          {/* Section 1: Mode Selection */}
          <div className="space-y-2">
            <label className="block text-xs font-bold text-slate-800 uppercase tracking-wide">
              1. Chọn phương thức khởi tạo
            </label>
            <div className="space-y-2">
              {modeCards.map((card) => {
                const Icon = card.icon;
                const selected = mode === card.id;
                return (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => {
                      setMode(card.id);
                      setConfirmBlankAll(false);
                    }}
                    className={`w-full text-left p-3 rounded-lg border transition-colors flex items-start gap-3 cursor-pointer ${
                      selected
                        ? card.danger
                          ? 'bg-red-50/70 border-red-400 ring-1 ring-red-400'
                          : 'bg-blue-50/70 border-blue-600 ring-1 ring-blue-600'
                        : 'bg-white border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <div
                      className={`mt-0.5 w-7 h-7 rounded-md flex items-center justify-center shrink-0 ${
                        selected
                          ? card.danger
                            ? 'bg-red-100 text-red-700'
                            : 'bg-blue-100 text-blue-800'
                          : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={`text-xs font-bold ${
                            card.danger && selected ? 'text-red-900' : 'text-slate-900'
                          }`}
                        >
                          {card.title}
                        </span>
                        {card.badge && (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-blue-100 text-blue-800">
                            {card.badge}
                          </span>
                        )}
                      </div>
                      <p className="text-[11.5px] text-slate-600 mt-0.5 leading-relaxed">
                        {card.subtitle}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Section 2: Metadata for New Timetable */}
          <div className="space-y-3">
            <label className="block text-xs font-bold text-slate-800 uppercase tracking-wide">
              2. Thông tin Thời khóa biểu mới
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label
                  htmlFor="new-tkb-semester"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Học kỳ
                </label>
                <input
                  id="new-tkb-semester"
                  type="text"
                  value={semester}
                  onChange={(e) => setSemester(e.target.value)}
                  placeholder="VD: Học kỳ II"
                  className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>
              <div>
                <label
                  htmlFor="new-tkb-year"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Năm học
                </label>
                <input
                  id="new-tkb-year"
                  type="text"
                  value={schoolYear}
                  onChange={(e) => setSchoolYear(e.target.value)}
                  placeholder="VD: 2025 - 2026"
                  className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>
              <div>
                <label
                  htmlFor="new-tkb-effective"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Áp dụng từ
                </label>
                <input
                  id="new-tkb-effective"
                  type="text"
                  value={effectiveDate}
                  onChange={(e) => setEffectiveDate(e.target.value)}
                  placeholder="VD: Từ 05/01/2026"
                  className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-1 text-xs text-slate-700">
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeSaturday}
                  onChange={(e) => setIncludeSaturday(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                Học cả Thứ 7
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={noWednesdayAfternoon}
                  onChange={(e) => setNoWednesdayAfternoon(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                Nghỉ Chiều Thứ 4
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={noGrade9FridayAfternoon}
                  onChange={(e) => setNoGrade9FridayAfternoon(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                Nghỉ Chiều T6 (Khối 9)
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={noGrade8FridayMorning}
                  onChange={(e) => setNoGrade8FridayMorning(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                Nghỉ Sáng T6 (Khối 8)
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={englishMaxOnePerSession}
                  onChange={(e) => setEnglishMaxOnePerSession(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                Tiếng Anh ≤ 1 tiết/lớp/buổi
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={mathLitMaxTwoAdjacentPerSession}
                  onChange={(e) => setMathLitMaxTwoAdjacentPerSession(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                Toán, Văn ≤ 2t/ngày (liền nhau), cách 2–4 buổi (1–2 ngày)
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={gdtcMaxOnePerDaySpaced}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setGdtcMaxOnePerDaySpaced(checked);
                    if (checked) setGdtcRequireDoublePeriod(false);
                  }}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                GDTC ≤ 1 tiết/lớp/ngày
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={gdtcRequireDoublePeriod}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setGdtcRequireDoublePeriod(checked);
                    if (checked) setGdtcMaxOnePerDaySpaced(false);
                  }}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                GDTC bắt buộc tiết đôi (2 tiết liên tục/lớp)
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={noItAfterPe}
                  onChange={(e) => setNoItAfterPe(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                Không xếp Tin học sau GDTC
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={noMusicArtOverlap}
                  onChange={(e) => setNoMusicArtOverlap(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                Âm nhạc &amp; Mĩ thuật không trùng tiết (ưu tiên tách buổi)
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={homeroomTeachMondayMorning}
                  onChange={(e) => setHomeroomTeachMondayMorning(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                GVCN dạy Sáng Thứ 2
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={teacherBothMorningAndAfternoon}
                  onChange={(e) => setTeacherBothMorningAndAfternoon(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                GV có tiết dạy Sáng &amp; Chiều (nếu được)
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={maxTeacherSessionsPerWeek === 5}
                  onChange={(e) => {
                    if (e.target.checked) {
                      setMaxTeacherSessionsPerWeek(5);
                      setPreferTeacherSixSessionsPerWeek(true);
                      setPreferTeacherUnderSixSessionsPerWeek(true);
                    } else {
                      setMaxTeacherSessionsPerWeek(6);
                      setPreferTeacherSixSessionsPerWeek(true);
                      setPreferTeacherUnderSixSessionsPerWeek(false);
                    }
                  }}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                GV dạy tối đa 5 buổi/tuần
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={maxTeacherSessionsPerWeek === 6}
                  onChange={(e) => {
                    if (e.target.checked) {
                      setMaxTeacherSessionsPerWeek(6);
                      setPreferTeacherSixSessionsPerWeek(true);
                      setPreferTeacherUnderSixSessionsPerWeek(false);
                    } else {
                      setMaxTeacherSessionsPerWeek(7);
                      setPreferTeacherSixSessionsPerWeek(true);
                      setPreferTeacherUnderSixSessionsPerWeek(false);
                    }
                  }}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                GV dạy tối đa 6 buổi/tuần
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={maxTeacherGapsPerWeek > 0}
                  onChange={(e) =>
                    setMaxTeacherGapsPerWeek(
                      e.target.checked ? (currentConfig.maxTeacherGapsPerWeek || 2) : 0
                    )
                  }
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                Hạn chế lủng tiết (≤ {maxTeacherGapsPerWeek || 2}t/GV/tuần)
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={limitTeacherFourPerSessionAndSevenPerDay}
                  onChange={(e) =>
                    setLimitTeacherFourPerSessionAndSevenPerDay(e.target.checked)
                  }
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                Hạn chế tối đa GV dạy 4t/buổi, 7t/ngày, &lt;2t/buổi (≤ 7t/ngày)
              </label>
            </div>
          </div>

          {/* Section 3: Auto-Backup Safety Option */}
          {slotCount > 0 && (
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-2.5">
              <label className="flex items-start gap-2.5 text-xs text-slate-800 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={archiveCurrentFirst}
                  onChange={(e) => setArchiveCurrentFirst(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                <span>
                  <strong className="inline-flex items-center gap-1 text-slate-900">
                    <Archive className="w-3.5 h-3.5 text-blue-700" />
                    Tự động lưu TKB hiện tại ({slotCount} tiết) vào Kho lưu trữ trước khi tạo mới
                  </strong>
                  <span className="block text-[11px] text-slate-500 mt-0.5">
                    Giúp bạn luôn có thể mở lại thời khóa biểu cũ bất cứ lúc nào.
                  </span>
                </span>
              </label>

              {archiveCurrentFirst && (
                <div className="pl-6">
                  <input
                    type="text"
                    value={archiveName}
                    onChange={(e) => setArchiveName(e.target.value)}
                    placeholder="Tên bản lưu cho TKB hiện tại..."
                    className="w-full h-8 px-2.5 text-xs bg-white border border-slate-300 rounded-md text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
              )}
            </div>
          )}

          {mode === 'blank_all' && confirmBlankAll && (
            <div className="bg-red-50 border border-red-300 rounded-lg px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-red-900">
              <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
              <span>
                <strong>Xác nhận xóa trắng toàn bộ dữ liệu hiện tại?</strong> Toàn bộ {classCount}{' '}
                lớp, {teacherCount} giáo viên và {assignmentCount} phân công sẽ được làm trống để
                nhập mới. Bấm lại nút bên dưới để thực hiện.
              </span>
            </div>
          )}

          {/* Footer Buttons */}
          <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
            >
              Hủy
            </button>
            <button
              type="submit"
              className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white rounded-md transition-colors cursor-pointer ${
                mode === 'blank_all'
                  ? 'bg-red-700 hover:bg-red-800'
                  : 'bg-blue-800 hover:bg-blue-900'
              }`}
            >
              <FilePlus2 className="w-3.5 h-3.5" />
              {mode === 'blank_all'
                ? confirmBlankAll
                  ? 'Xác nhận tạo trắng hoàn toàn'
                  : 'Tạo mới trắng hoàn toàn'
                : mode === 'blank_slots'
                  ? 'Tạo bảng TKB trống'
                  : 'Tạo mới & Xếp TKB tự động'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
