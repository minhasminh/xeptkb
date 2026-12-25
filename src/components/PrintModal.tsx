import React, { useMemo, useState } from 'react';
import { CheckCircle2, FileDown, Palette, Printer, Scissors, X } from 'lucide-react';
import {
  AFTERNOON_PERIOD_META,
  ClassRoom,
  DAY_LABELS,
  findMergedGradeBlockedRuns,
  formatHomeroomShortUpper,
  getBlockedClassSlotLabel,
  getOrderedTemplateHalves,
  getSubjectColor,
  isBlockedClassSlot,
  isBlockedSchoolSlot,
  MORNING_PERIOD_META,
  ScheduleConfig,
  slotKey,
  Teacher,
  TimetableSlot,
} from '../types/schedule';
import { analyzeTeacherGaps } from '../engine/conflicts';
import { formatRoleSummary } from '../utils/quota';
import {
  DEFAULT_STUDENT_NOTE,
  exportTimetableToPdf,
  PrintScope,
  StudentCardsPerPage,
  StudentSlipPrintOptions,
} from '../utils/pdfPrint';

interface PrintModalProps {
  classes: ClassRoom[];
  teachers: Teacher[];
  slots: TimetableSlot[];
  config: ScheduleConfig;
  initialScope?: PrintScope;
  initialStudentClassId?: string;
  initialStudentCardsPerPage?: StudentCardsPerPage;
  initialShowTeacherName?: boolean;
  initialStudentNote?: string;
  onClose: () => void;
}

export const PrintModal: React.FC<PrintModalProps> = ({
  classes,
  teachers,
  slots,
  config,
  initialScope = 'school_both',
  initialStudentClassId = 'ALL',
  initialStudentCardsPerPage = 4,
  initialShowTeacherName = true,
  initialStudentNote = DEFAULT_STUDENT_NOTE,
  onClose,
}) => {
  const [scope, setScope] = useState<PrintScope>(initialScope);
  const [printInColor, setPrintInColor] = useState<boolean>(true);
  const [studentClassId, setStudentClassId] = useState<string>(initialStudentClassId);
  const [studentCardsPerPage, setStudentCardsPerPage] =
    useState<StudentCardsPerPage>(initialStudentCardsPerPage);
  const [studentShowTeacher, setStudentShowTeacher] = useState<boolean>(initialShowTeacherName);
  const [studentNote, setStudentNote] = useState<string>(initialStudentNote);
  const [isExportingPdf, setIsExportingPdf] = useState<boolean>(false);
  const [printFeedback, setPrintFeedback] = useState<string | null>(null);
  const numDays = config.includeSaturday ? 6 : 5;

  const studentOptions: StudentSlipPrintOptions = {
    classId: studentClassId,
    cardsPerPage: studentCardsPerPage,
    showTeacherName: studentShowTeacher,
    studentNote,
  };

  const handleDownloadPdf = (autoFallback = false) => {
    setIsExportingPdf(true);
    window.setTimeout(() => {
      try {
        const fileName = exportTimetableToPdf(
          scope,
          classes,
          teachers,
          slots,
          config,
          printInColor,
          studentOptions
        );
        setPrintFeedback(
          autoFallback
            ? `Khung xem trước chặn hộp thoại in trực tiếp — hệ thống đã tự động tải tệp "${fileName}" (chuẩn A4 Ngang). Hãy mở tệp PDF để in ngay.`
            : `Đã tải xuống tệp "${fileName}" (chuẩn A4 Ngang) sẵn sàng để in.`
        );
      } catch {
        setPrintFeedback('Không thể tạo tệp PDF. Vui lòng thử lại hoặc dùng nút Xuất Excel.');
      } finally {
        setIsExportingPdf(false);
      }
    }, 30);
  };

  const handlePrintNow = () => {
    setPrintFeedback(null);
    let dialogOpened = false;
    const onBeforePrint = () => {
      dialogOpened = true;
    };
    window.addEventListener('beforeprint', onBeforePrint, { once: true });

    const start = performance.now();
    try {
      window.print();
    } catch {
      // Blocked in sandboxed iframe — fall back below
    }
    const elapsed = performance.now() - start;

    window.setTimeout(() => {
      window.removeEventListener('beforeprint', onBeforePrint);
      // Native print either fires beforeprint or synchronously blocks JS (> 120ms).
      // If neither happened, the browser/iframe silently blocked window.print().
      if (!dialogOpened && elapsed < 120) {
        handleDownloadPdf(true);
      }
    }, 220);
  };

  const teacherMap = useMemo(() => new Map(teachers.map((t) => [t.id, t])), [teachers]);
  const homeroomByClassId = useMemo(() => {
    const map = new Map<string, Teacher>();
    for (const t of teachers) {
      if (t.homeroomClassId) map.set(t.homeroomClassId, t);
    }
    return map;
  }, [teachers]);

  const slotMap = useMemo(() => {
    const map = new Map<string, TimetableSlot>();
    for (const s of slots) {
      map.set(`${s.classId}|${s.day}|${s.period}`, s);
    }
    return map;
  }, [slots]);

  const renderOfficialTemplateTable = (
    session: 'morning' | 'afternoon',
    pageBreak = false
  ) => {
    const sessionMeta = session === 'morning' ? MORNING_PERIOD_META : AFTERNOON_PERIOD_META;
    const isAfternoon = session === 'afternoon';
    const sessionTag = isAfternoon ? 'THỜI KHÓA BIỂU (CHIỀU)' : 'THỜI KHÓA BIỂU (SÁNG)';
    const halves = getOrderedTemplateHalves(classes, session);
    const hasTwoHalves = halves.right.length > 0;
    const orderedClasses = [...halves.left, ...halves.right];
    const rightStartIdx = halves.left.length;

    const noWedPm = config.noWednesdayAfternoon ?? true;
    const hasAnyWedPmSlot =
      isAfternoon &&
      orderedClasses.some((cls) =>
        sessionMeta.some((meta) => slotMap.has(`${cls.id}|2|${meta.index}`))
      );
    const showMergedWedPm = isAfternoon && noWedPm && !hasAnyWedPmSlot;

    return (
      <div className={pageBreak ? 'print-page-break pt-6 print:pt-0' : ''}>
        <table className="w-full border-collapse border-2 border-slate-900 text-[10px] table-fixed">
          <colgroup>
            <col className="w-[22px]" />
            <col className="w-[20px]" />
            {orderedClasses.map((cls) => (
              <col key={`pcol-${cls.id}`} />
            ))}
          </colgroup>
          <thead>
            {/* Repeated dual school header row matching PDF template */}
            <tr className="border-b-2 border-slate-900 bg-white">
              <th
                colSpan={2}
                className="border-r border-slate-900 py-1 px-0 text-center text-[8.5px] font-bold whitespace-nowrap"
              >
                {isAfternoon ? 'CHIỀU' : 'SÁNG'}
              </th>
              <th
                colSpan={halves.left.length}
                className="border-r border-slate-900 py-1.5 px-2 bg-white"
              >
                <div className="flex items-center justify-between gap-2 text-[10px] font-bold text-slate-950">
                  <span>TRƯỜNG TH&amp;THCS NGUYỄN ĐÌNH ANH</span>
                  <span>{sessionTag}</span>
                  <span>{config.effectiveDate}</span>
                </div>
              </th>
              {hasTwoHalves && (
                <th
                  colSpan={halves.right.length}
                  className="border-l-2 border-l-slate-950 py-1.5 px-2 bg-white"
                >
                  <div className="flex items-center justify-between gap-2 text-[10px] font-bold text-slate-950">
                    <span>TRƯỜNG TH&amp;THCS NGUYỄN ĐÌNH ANH</span>
                    <span>{sessionTag}</span>
                    <span>{config.effectiveDate}</span>
                  </div>
                </th>
              )}
            </tr>

            {/* THỨ | TIẾT | Class Headers */}
            <tr className="bg-slate-100 border-b-2 border-slate-900">
              <th className="border-r border-slate-700 py-1 px-0 text-center text-[8px] font-bold leading-none">
                Thứ
              </th>
              <th className="border-r border-slate-900 py-1 px-0 text-center text-[8px] font-bold leading-none">
                Tiết
              </th>
              {orderedClasses.map((cls, cIdx) => {
                const isSplit = hasTwoHalves && cIdx === rightStartIdx;
                return (
                  <th
                    key={cls.id}
                    className={`border-r border-slate-700 last:border-r-0 py-1 px-1 text-center text-[10.5px] font-bold text-slate-950 ${
                      isSplit ? 'border-l-2 border-l-slate-950' : ''
                    }`}
                  >
                    {cls.name}
                  </th>
                );
              })}
            </tr>
          </thead>

          <tbody>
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
                    (cId, d, p) => slotMap.has(`${cId}|${d}|${p}`)
                  );
              const pdRunByStart = new Map(mergedPdRuns.map((r) => [r.startIdx, r]));
              const pdCoveredCols = new Set<number>();
              for (const run of mergedPdRuns) {
                for (let c = run.startIdx; c <= run.endIdx; c++) pdCoveredCols.add(c);
              }

              return sessionMeta.map((meta, idx) => {
                const period = meta.index;
                const isLastOfDay = idx === sessionMeta.length - 1;
                const dayBottomBorder = isLastOfDay
                  ? 'border-b-2 border-b-slate-900'
                  : 'border-b border-b-slate-400';
                const isWedPmMergedRow = isWedPmMergedDay;

                return (
                  <tr key={`${day}-${period}`}>
                    {idx === 0 && (
                      <td
                        rowSpan={sessionMeta.length}
                        className="border-r border-slate-700 border-b-2 border-b-slate-900 text-center font-bold bg-slate-50"
                      >
                        {day + 2}
                      </td>
                    )}
                    <td
                      className={`border-r border-slate-900 text-center font-mono font-semibold bg-slate-50/50 ${dayBottomBorder}`}
                    >
                      {meta.sessionPeriod}
                    </td>

                    {isWedPmMergedRow ? (
                      idx === 0 ? (
                        <>
                          <td
                            rowSpan={sessionMeta.length}
                            colSpan={halves.left.length}
                            className="bg-slate-100/80 border-b-2 border-b-slate-900 border-r border-slate-700 text-center align-middle py-2 font-bold text-slate-500 uppercase"
                          >
                            NGHỈ DẠY CHIỀU THỨ TƯ
                          </td>
                          {hasTwoHalves && (
                            <td
                              rowSpan={sessionMeta.length}
                              colSpan={halves.right.length}
                              className="bg-slate-100/80 border-b-2 border-b-slate-900 border-l-2 border-l-slate-950 text-center align-middle py-2 font-bold text-slate-500 uppercase"
                            >
                              NGHỈ DẠY CHIỀU THỨ TƯ
                            </td>
                          )}
                        </>
                      ) : null
                    ) : (
                      orderedClasses.map((cls, cIdx) => {
                        if (pdCoveredCols.has(cIdx)) {
                          const run = pdRunByStart.get(cIdx);
                          if (idx === 0 && run) {
                            const isSplit = hasTwoHalves && cIdx === rightStartIdx;
                            return (
                              <td
                                key={`print-pdbd-${day}-${run.grade}-${cIdx}`}
                                rowSpan={sessionMeta.length}
                                colSpan={run.endIdx - run.startIdx + 1}
                                className={`border-r border-slate-400 last:border-r-0 border-b-2 border-b-slate-900 text-center align-middle p-1.5 ${
                                  isSplit ? 'border-l-2 border-l-slate-950' : ''
                                } ${printInColor ? 'bg-amber-50' : 'bg-slate-50'}`}
                              >
                                <div
                                  className={`h-full min-h-[76px] flex flex-col items-center justify-center gap-0.5 rounded border-2 px-1.5 py-1 ${
                                    printInColor
                                      ? 'border-amber-500 bg-amber-100/70 text-amber-950'
                                      : 'border-slate-600 bg-slate-100 text-slate-900'
                                  }`}
                                >
                                  <div className="text-[9.5px] font-extrabold uppercase leading-tight">
                                    {run.title}
                                  </div>
                                  <div className="text-[8.5px] italic opacity-85">
                                    {run.subtitle}
                                  </div>
                                </div>
                              </td>
                            );
                          }
                          return null;
                        }

                        const isSplit = hasTwoHalves && cIdx === rightStartIdx;
                        const s = slotMap.get(`${cls.id}|${day}|${period}`);
                        const t = s?.teacherId ? teacherMap.get(s.teacherId) : undefined;
                        const isBlocked = isBlockedClassSlot(day, period, cls.grade, config);
                        const isGradeBlockedFri =
                          isBlocked && !isBlockedSchoolSlot(day, period, config);
                        const blockedLabel = getBlockedClassSlotLabel(
                          day,
                          period,
                          cls.grade,
                          config
                        );
                        const subjColor = s ? getSubjectColor(s.subject) : null;

                        return (
                          <td
                            key={`${cls.id}-${day}-${period}`}
                            className={`border-r border-slate-400 last:border-r-0 py-0.5 px-1 text-center leading-tight ${dayBottomBorder} ${
                              isSplit ? 'border-l-2 border-l-slate-950' : ''
                            } ${
                              s && printInColor && subjColor
                                ? subjColor.bg
                                : !s && isBlocked
                                  ? isGradeBlockedFri && printInColor
                                    ? 'bg-amber-50/70'
                                    : 'bg-slate-100/70'
                                  : 'bg-white'
                            }`}
                          >
                            {s ? (
                              s.isFlagSalute ? (
                                <span className="font-bold text-indigo-950">Chào Cờ</span>
                              ) : (
                                <div className="truncate">
                                  <div
                                    className={`font-bold truncate ${
                                      printInColor && subjColor ? subjColor.text : 'text-slate-950'
                                    }`}
                                  >
                                    {s.subject}
                                  </div>
                                  <div className="text-[9px] text-slate-700 truncate">
                                    {t?.shortName ?? s.teacherId}
                                  </div>
                                </div>
                              )
                            ) : isBlocked ? (
                              <span
                                className={`text-[9px] italic ${
                                  isGradeBlockedFri
                                    ? 'text-amber-900 font-semibold'
                                    : 'text-slate-400'
                                }`}
                              >
                                {isGradeBlockedFri ? blockedLabel ?? 'PĐ/BD' : 'Nghỉ'}
                              </span>
                            ) : (
                              <span className="font-mono text-slate-400">X</span>
                            )}
                          </td>
                        );
                      })
                    )}
                  </tr>
                );
              });
            })}

            {/* Official Thứ 7 Banner Row when Saturday is OFF */}
            {!config.includeSaturday &&
              [1, 2, 3, 4].map((pNum, idx) => (
                <tr key={`print-sat-${pNum}`}>
                  {idx === 0 && (
                    <td
                      rowSpan={4}
                      className="border-r border-slate-700 border-b-2 border-b-slate-900 text-center font-bold bg-slate-50"
                    >
                      7
                    </td>
                  )}
                  <td
                    className={`border-r border-slate-900 text-center font-mono text-[9px] bg-slate-50/50 py-0.5 ${
                      idx === 3 ? 'border-b-2 border-b-slate-900' : 'border-b border-slate-300'
                    }`}
                  >
                    {pNum}
                  </td>
                  {idx === 0 && (
                    <>
                      <td
                        rowSpan={4}
                        colSpan={halves.left.length}
                        className="border-r border-slate-700 border-b-2 border-b-slate-900 text-center align-middle font-bold text-[10px] text-slate-950 py-1.5 px-2"
                      >
                        BỒI DƯỠNG HỌC SINH GIỎI, SINH HOẠT CÁC CLB - CÁC HOẠT ĐỘNG KHÁC
                      </td>
                      {hasTwoHalves && (
                        <td
                          rowSpan={4}
                          colSpan={halves.right.length}
                          className="border-l-2 border-l-slate-950 border-b-2 border-b-slate-900 text-center align-middle font-bold text-[10px] text-slate-950 py-1.5 px-2"
                        >
                          BỒI DƯỠNG HỌC SINH GIỎI, SINH HOẠT CÁC CLB - CÁC HOẠT ĐỘNG KHÁC
                        </td>
                      )}
                    </>
                  )}
                </tr>
              ))}

            {/* Official GVCN Row at the very bottom of both Morning & Afternoon print previews */}
            <tr
              className={`border-t-2 border-slate-900 ${
                printInColor ? (isAfternoon ? 'bg-amber-50/80' : 'bg-blue-50/70') : 'bg-slate-100'
              }`}
            >
              <td
                colSpan={2}
                className={`border-r border-slate-900 py-1.5 px-0.5 text-center font-extrabold text-[9.5px] ${
                  printInColor ? (isAfternoon ? 'bg-amber-100 text-amber-950' : 'bg-blue-100 text-blue-950') : ''
                }`}
              >
                GVCN
              </td>
              {orderedClasses.map((cls, cIdx) => {
                const isSplit = hasTwoHalves && cIdx === rightStartIdx;
                const hr = homeroomByClassId.get(cls.id);
                return (
                  <td
                    key={`print-gvcn-${cls.id}`}
                    className={`border-r border-slate-700 last:border-r-0 py-1 px-0.5 text-center leading-tight ${
                      isSplit ? 'border-l-2 border-l-slate-950' : ''
                    }`}
                  >
                    <div className="text-[8px] font-bold text-slate-500">Lớp {cls.name}</div>
                    <div className="font-bold text-[9px] text-slate-950 whitespace-normal break-words">
                      {hr ? hr.fullName : '—'}
                    </div>
                  </td>
                );
              })}
            </tr>
          </tbody>
        </table>

        <div className="mt-1.5 text-[10.5px] italic font-semibold text-slate-900 pl-6">
          Nếu có vướng mắc gì về TKB, xin vui lòng liên hệ BGH để được giải quyết.
        </div>
      </div>
    );
  };

  return (
    <div className="print-root fixed inset-0 z-50 bg-slate-900/50 flex flex-col overflow-y-auto print:static print:block print:bg-white print:overflow-visible">
      {/* Top Action Bar (Hidden in print) */}
      <div className="no-print sticky top-0 z-10 bg-white border-b border-slate-200 px-6 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4">
          <h2 className="text-sm font-bold text-slate-900">
            Chế độ In ấn (Mẫu chuẩn trường) — TH&amp;THCS Nguyễn Đình Anh
          </h2>
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {(
              [
                ['school_both', 'Cả 2 buổi (Sáng & Chiều)'],
                ['school_morning', 'Chỉ Buổi Sáng'],
                ['school_afternoon', 'Chỉ Buổi Chiều'],
                ['student_slips', `Phiếu phát HS (${classes.length} lớp)`],
                ['teachers', `Phiếu từng GV (${teachers.length})`],
              ] as [PrintScope, string][]
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setScope(k)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  scope === k
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {scope !== 'teachers' && (
            <button
              type="button"
              onClick={() => setPrintInColor((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border transition-colors whitespace-nowrap cursor-pointer ${
                printInColor
                  ? 'bg-blue-50 border-blue-200 text-blue-800'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Palette className="w-3.5 h-3.5" />
              {printInColor ? 'In có màu môn' : 'In đen trắng'}
            </button>
          )}
          <button
            type="button"
            disabled={isExportingPdf}
            onClick={() => handleDownloadPdf(false)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-60 transition-colors whitespace-nowrap cursor-pointer"
          >
            <FileDown className="w-3.5 h-3.5" />
            {isExportingPdf ? 'Đang tạo PDF...' : 'Tải PDF (A4 Ngang)'}
          </button>
          <button
            type="button"
            disabled={isExportingPdf}
            onClick={handlePrintNow}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-800 rounded-md hover:bg-blue-900 disabled:opacity-60 transition-colors whitespace-nowrap cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            In ngay (A4 Ngang)
          </button>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            Đóng
          </button>
        </div>
      </div>

      {/* Inline Print / PDF Feedback Banner (Hidden in print) */}
      {printFeedback && (
        <div className="no-print bg-emerald-50 border-b border-emerald-200 px-6 py-2.5 flex items-center justify-between gap-3 text-xs text-emerald-950">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            <span>{printFeedback}</span>
          </div>
          <button
            type="button"
            onClick={() => setPrintFeedback(null)}
            className="text-emerald-800 hover:text-emerald-950 font-semibold shrink-0 cursor-pointer"
          >
            Đóng
          </button>
        </div>
      )}

      {/* Student Handout Sub-toolbar (Hidden in print) */}
      {scope === 'student_slips' && (
        <div className="no-print bg-slate-50 border-b border-slate-200 px-6 py-2.5 flex flex-wrap items-center gap-3 text-xs">
          <div className="flex items-center gap-1.5">
            <label htmlFor="print-student-class" className="font-semibold text-slate-700">
              Chọn lớp:
            </label>
            <select
              id="print-student-class"
              value={studentClassId}
              onChange={(e) => setStudentClassId(e.target.value)}
              className="h-8 px-2.5 text-xs bg-white border border-slate-300 rounded-md text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            >
              <option value="ALL">Tất cả {classes.length} lớp</option>
              {classes.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  Lớp {cls.name} (lặp {studentCardsPerPage} phiếu/trang để cắt phát)
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1 p-0.5 bg-slate-200/80 rounded-md">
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
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                  studentCardsPerPage === n
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <label className="inline-flex items-center gap-1.5 text-slate-700 font-medium cursor-pointer select-none">
            <input
              type="checkbox"
              checked={studentShowTeacher}
              onChange={(e) => setStudentShowTeacher(e.target.checked)}
              className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
            />
            Hiện tên GV
          </label>

          <div className="flex items-center gap-1.5 flex-1 min-w-[240px]">
            <label htmlFor="print-student-note" className="font-semibold text-slate-700 shrink-0">
              Ghi chú:
            </label>
            <input
              id="print-student-note"
              type="text"
              value={studentNote}
              onChange={(e) => setStudentNote(e.target.value)}
              placeholder="Ghi chú cuối phiếu phát học sinh..."
              className="h-8 px-2.5 w-full text-xs bg-white border border-slate-300 rounded-md text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>
        </div>
      )}

      {/* Printable Document Area */}
      <div className="flex-1 p-6 print:p-0 print:block">
        <div className="max-w-[1280px] mx-auto bg-white p-6 border border-slate-200 shadow-sm print:border-0 print:shadow-none print:p-0 print:max-w-none print:mx-0">
          {scope === 'school_both' && (
            <div className="space-y-8 print:space-y-0">
              {renderOfficialTemplateTable('morning', false)}
              {renderOfficialTemplateTable('afternoon', true)}
            </div>
          )}

          {scope === 'school_morning' && renderOfficialTemplateTable('morning', false)}

          {scope === 'school_afternoon' && renderOfficialTemplateTable('afternoon', false)}

          {scope === 'student_slips' && (() => {
            const pages: ClassRoom[][] = [];
            if (studentClassId !== 'ALL') {
              const target = classes.find((c) => c.id === studentClassId) ?? classes[0];
              if (target) {
                pages.push(Array.from({ length: studentCardsPerPage }, () => target));
              }
            } else {
              for (let i = 0; i < classes.length; i += studentCardsPerPage) {
                pages.push(classes.slice(i, i + studentCardsPerPage));
              }
            }

            const isCompact = studentCardsPerPage === 4;
            const isPoster = studentCardsPerPage === 1;

            return (
              <div className="space-y-8 print:space-y-0">
                {pages.map((pageClasses, pageIdx) => (
                  <div
                    key={`student-page-${pageIdx}`}
                    className={`${pageIdx > 0 ? 'print-page-break pt-6 print:pt-0' : ''}`}
                  >
                    {studentCardsPerPage >= 2 && (
                      <div className="no-print mb-2 flex items-center justify-between text-[11px] text-slate-500">
                        <span className="inline-flex items-center gap-1.5 font-medium">
                          <Scissors className="w-3.5 h-3.5 text-slate-400" />
                          Trang A4 #{pageIdx + 1} · {pageClasses.length} phiếu/trang (có đường nét đứt để cắt phát học sinh)
                        </span>
                        <span>
                          {studentClassId !== 'ALL'
                            ? `In lặp ${studentCardsPerPage} bản của lớp ${studentClassId}`
                            : `Các lớp: ${pageClasses.map((c) => c.name).join(', ')}`}
                        </span>
                      </div>
                    )}
                    <div
                      className={`grid ${
                        isPoster
                          ? 'grid-cols-1'
                          : studentCardsPerPage === 2
                            ? 'grid-cols-1 md:grid-cols-2 print:grid-cols-2 gap-4 print:gap-3'
                            : 'grid-cols-1 md:grid-cols-2 print:grid-cols-2 gap-4 print:gap-3'
                      }`}
                    >
                      {pageClasses.map((cls, cIdx) => {
                        const hr = homeroomByClassId.get(cls.id);
                        const totalClassPeriods = slots.filter(
                          (s) => s.classId === cls.id && s.day < numDays
                        ).length;

                        return (
                          <div
                            key={`${cls.id}-${pageIdx}-${cIdx}`}
                            className={`print-avoid-break border-2 border-slate-900 bg-white ${
                              isPoster ? 'p-5' : isCompact ? 'p-2.5' : 'p-3.5'
                            } ${
                              studentCardsPerPage >= 2
                                ? 'outline-1 outline-dashed outline-slate-300 outline-offset-4'
                                : ''
                            }`}
                          >
                            {/* Card Header */}
                            <div
                              className={`border-b-2 border-slate-900 pb-2 mb-2 ${
                                printInColor ? 'bg-blue-50/70 -mx-2.5 -mt-2.5 px-2.5 pt-2' : ''
                              } ${isPoster && printInColor ? '-mx-5 -mt-5 px-5 pt-3.5 mb-3' : ''} ${
                                studentCardsPerPage === 2 && printInColor
                                  ? '-mx-3.5 -mt-3.5 px-3.5 pt-2.5 mb-2.5'
                                  : ''
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2 text-[10px] font-bold text-blue-900">
                                <span>TRƯỜNG TH&amp;THCS NGUYỄN ĐÌNH ANH</span>
                                <span className="text-slate-700 font-semibold">
                                  {config.semester} · {config.schoolYear} · {config.effectiveDate}
                                </span>
                              </div>
                              <div
                                className={`text-center font-extrabold text-slate-950 tracking-tight mt-1 ${
                                  isPoster ? 'text-xl' : isCompact ? 'text-sm' : 'text-base'
                                }`}
                              >
                                THỜI KHÓA BIỂU LỚP {cls.name.toUpperCase()}
                              </div>
                              <div
                                className={`text-center text-slate-700 font-medium ${
                                  isPoster ? 'text-xs mt-0.5' : 'text-[10.5px]'
                                }`}
                              >
                                GVCN:{' '}
                                <strong className="text-slate-950">
                                  {hr ? `${hr.fullName} (${hr.shortName})` : 'Chưa phân công'}
                                </strong>{' '}
                                · Tổng: <strong>{totalClassPeriods} tiết/tuần</strong>
                              </div>
                            </div>

                            {/* Student Timetable Grid */}
                            <table
                              className={`w-full border-collapse border border-slate-900 table-fixed ${
                                isPoster ? 'text-xs' : isCompact ? 'text-[10px]' : 'text-[11px]'
                              }`}
                            >
                              <thead>
                                <tr className="bg-slate-100 border-b-2 border-slate-900">
                                  <th
                                    className={`border-r border-slate-700 py-1 text-center font-bold text-slate-900 ${
                                      isPoster ? 'w-16' : 'w-11'
                                    }`}
                                  >
                                    Buổi
                                  </th>
                                  <th
                                    className={`border-r border-slate-900 py-1 text-center font-bold text-slate-900 ${
                                      isPoster ? 'w-12' : 'w-8'
                                    }`}
                                  >
                                    Tiết
                                  </th>
                                  {DAY_LABELS.slice(0, numDays).map((d) => (
                                    <th
                                      key={d}
                                      className="border-r border-slate-700 last:border-r-0 py-1 px-0.5 text-center font-bold text-slate-950"
                                    >
                                      {d}
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {(
                                  [
                                    ['SÁNG', MORNING_PERIOD_META, false],
                                    ['CHIỀU', AFTERNOON_PERIOD_META, true],
                                  ] as const
                                ).map(([sessLabel, metaList, isAfternoon]) =>
                                  metaList.map((meta, mIdx) => {
                                    const isLastSessionRow = mIdx === metaList.length - 1;
                                    const rowBottomBorder =
                                      isLastSessionRow && !isAfternoon
                                        ? 'border-b-2 border-b-slate-900'
                                        : 'border-b border-b-slate-400';

                                    return (
                                      <tr key={`${sessLabel}-${meta.index}`}>
                                        {mIdx === 0 && (
                                          <td
                                            rowSpan={metaList.length}
                                            className={`border-r border-slate-700 text-center font-extrabold align-middle ${
                                              !isAfternoon
                                                ? 'border-b-2 border-b-slate-900 bg-blue-50/70 text-blue-950'
                                                : 'bg-amber-50/70 text-amber-950'
                                            }`}
                                          >
                                            {sessLabel}
                                          </td>
                                        )}
                                        <td
                                          className={`border-r border-slate-900 text-center font-mono font-bold bg-slate-50 text-slate-700 ${rowBottomBorder} ${
                                            isPoster ? 'py-2' : isCompact ? 'py-0.5' : 'py-1'
                                          }`}
                                        >
                                          {meta.sessionPeriod}
                                        </td>
                                        {Array.from({ length: numDays }, (_, d) => {
                                          const allSessionGradeBlocked = metaList.every(
                                            (m) =>
                                              !slotMap.has(`${cls.id}|${d}|${m.index}`) &&
                                              isBlockedClassSlot(d, m.index, cls.grade, config) &&
                                              !isBlockedSchoolSlot(d, m.index, config)
                                          );
                                          if (allSessionGradeBlocked) {
                                            if (mIdx > 0) return null;
                                            const sessionEndBorder = !isAfternoon
                                              ? 'border-b-2 border-b-slate-900'
                                              : 'border-b border-b-slate-400';
                                            return (
                                              <td
                                                key={`${d}-pdbd-${isAfternoon ? 'pm' : 'am'}`}
                                                rowSpan={metaList.length}
                                                className={`border-r border-slate-400 last:border-r-0 text-center align-middle p-1 ${sessionEndBorder} ${
                                                  printInColor ? 'bg-amber-50' : 'bg-slate-50'
                                                }`}
                                              >
                                                <div
                                                  className={`h-full flex flex-col items-center justify-center rounded border-2 px-1 py-1 ${
                                                    printInColor
                                                      ? 'border-amber-500 bg-amber-100/70 text-amber-950'
                                                      : 'border-slate-600 bg-slate-100 text-slate-900'
                                                  }`}
                                                >
                                                  <span className="font-extrabold uppercase leading-tight">
                                                    PĐ / BD HSG
                                                  </span>
                                                  <span className="text-[8.5px] italic opacity-85">
                                                    {isAfternoon ? 'Chiều T6' : 'Sáng T6'}
                                                  </span>
                                                </div>
                                              </td>
                                            );
                                          }

                                          const s = slotMap.get(`${cls.id}|${d}|${meta.index}`);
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
                                              key={`${d}-${meta.index}`}
                                              className={`border-r border-slate-400 last:border-r-0 text-center align-middle px-0.5 ${rowBottomBorder} ${
                                                isPoster
                                                  ? 'py-1.5'
                                                  : isCompact
                                                    ? 'py-0.5'
                                                    : 'py-1'
                                              } ${
                                                s && printInColor && subjColor
                                                  ? subjColor.bg
                                                  : !s && isBlocked
                                                    ? isGradeBlockedFri && printInColor
                                                      ? 'bg-amber-50/75'
                                                      : 'bg-slate-100/80'
                                                    : 'bg-white'
                                              }`}
                                            >
                                              {s ? (
                                                s.isFlagSalute ? (
                                                  <span className="font-bold text-indigo-950">
                                                    Chào Cờ
                                                  </span>
                                                ) : (
                                                  <div className="leading-tight truncate">
                                                    <div
                                                      className={`font-bold truncate ${
                                                        printInColor && subjColor
                                                          ? subjColor.text
                                                          : 'text-slate-950'
                                                      }`}
                                                    >
                                                      {s.subject}
                                                    </div>
                                                    {studentShowTeacher && t && (
                                                      <div
                                                        className={`text-slate-600 truncate ${
                                                          isPoster ? 'text-[10.5px]' : 'text-[9px]'
                                                        }`}
                                                      >
                                                        {t.shortName}
                                                      </div>
                                                    )}
                                                  </div>
                                                )
                                              ) : isBlocked ? (
                                                <span
                                                  className={`italic font-medium ${
                                                    isGradeBlockedFri
                                                      ? 'text-amber-900'
                                                      : 'text-slate-500'
                                                  }`}
                                                >
                                                  {isGradeBlockedFri ? 'PĐ / BD HSG' : 'Nghỉ'}
                                                </span>
                                              ) : (
                                                <span className="text-slate-300">—</span>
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

                            {studentNote.trim() && (
                              <div
                                className={`mt-1.5 italic text-slate-700 ${
                                  isPoster ? 'text-xs' : isCompact ? 'text-[9.5px]' : 'text-[10.5px]'
                                }`}
                              >
                                <strong>Lưu ý:</strong> {studentNote.trim()}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            );
          })()}

          {scope === 'teachers' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 print:grid-cols-2 print:gap-4">
              {teachers.map((t) => {
                const gapInfo = analyzeTeacherGaps(t.id, slots, numDays, config.morningPeriods);
                const tSlotMap = new Map<string, TimetableSlot>();
                for (const s of slots) {
                  if (s.teacherId === t.id && !s.isFlagSalute) {
                    tSlotMap.set(slotKey(s.day, s.period), s);
                  }
                }
                return (
                  <div
                    key={t.id}
                    className="print-avoid-break border border-slate-300 rounded p-3 text-[11px] space-y-2"
                  >
                    <div className="flex items-start justify-between border-b border-slate-200 pb-2">
                      <div>
                        <div className="font-bold text-slate-950 text-xs">
                          {t.id} — {t.fullName} ({t.shortName})
                        </div>
                        <div className="text-[10px] text-slate-600">
                          {t.department} · {formatRoleSummary(t)}
                        </div>
                      </div>
                      <div className="text-right font-mono text-[10px] text-slate-700">
                        <div>{gapInfo.totalPeriods} tiết/tuần</div>
                        <div>{gapInfo.totalGaps} lủng tiết</div>
                      </div>
                    </div>

                    {(
                      [
                        ['Buổi Sáng (Tiết 1 – 4)', MORNING_PERIOD_META],
                        ['Buổi Chiều (Tiết 1 – 4)', AFTERNOON_PERIOD_META],
                      ] as const
                    ).map(([sessLabel, sessMeta]) => (
                      <div key={sessLabel}>
                        <div className="text-[10px] font-bold text-slate-700 mb-0.5">
                          {sessLabel}
                        </div>
                        <table className="w-full border-collapse border border-slate-400 text-[10px]">
                          <thead>
                            <tr className="bg-slate-100">
                              <th className="border border-slate-400 py-0.5 px-1 w-10">Tiết</th>
                              {DAY_LABELS.slice(0, numDays).map((d) => (
                                <th key={d} className="border border-slate-400 py-0.5 px-1">
                                  {d}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {sessMeta.map((meta) => {
                              const p = meta.index;
                              return (
                                <tr key={meta.label}>
                                  <td className="border border-slate-400 py-0.5 px-1 text-center font-mono font-semibold bg-slate-50">
                                    {meta.sessionPeriod}
                                  </td>
                                  {Array.from({ length: numDays }, (_, d) => {
                                    const s = tSlotMap.get(slotKey(d, p));
                                    const isBusy = t.unavailableSlots.includes(slotKey(d, p));
                                    const isBlockedWedPm = isBlockedSchoolSlot(d, p, config);
                                    return (
                                      <td
                                        key={`${d}-${p}`}
                                        className={`border border-slate-400 py-0.5 px-1 text-center ${
                                          !s && isBlockedWedPm ? 'bg-slate-100/70' : ''
                                        }`}
                                      >
                                        {s ? (
                                          <span className="font-semibold">
                                            {s.classId} ({s.subject})
                                          </span>
                                        ) : isBlockedWedPm ? (
                                          <span className="text-slate-400 italic">Nghỉ</span>
                                        ) : isBusy ? (
                                          <span className="text-slate-500 italic">Bận</span>
                                        ) : (
                                          <span className="text-slate-300">-</span>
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
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
