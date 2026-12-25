import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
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
  findMergedGradeBlockedRuns,
  formatHomeroomShortUpper,
  getBlockedClassSlotLabel,
  getOrderedTemplateHalves,
  isAssignmentActive,
  isBlockedClassSlot,
  isBlockedSchoolSlot,
  MORNING_PERIOD_META,
  ScheduleConfig,
  slotKey,
  SUBJECT_LIST,
  Teacher,
  TeachingAssignment,
  TimetableSlot,
} from '../types/schedule';
import {
  calculateAllQuotas,
  formatExtraDutiesSummary,
  formatRoleSummary,
} from './quota';
import { analyzeTeacherGaps } from '../engine/conflicts';

const FONT_FAMILY = 'Arial';

interface ExcelSubjectPalette {
  bg: string;
  text: string;
}

/**
 * Exact Tailwind palette mapping matching SUBJECT_COLORS in src/types/schedule.ts
 * so every exported Excel cell looks visually identical to the on-screen timetable.
 */
const EXCEL_SUBJECT_COLORS: Record<string, ExcelSubjectPalette> = {
  'Chào Cờ': { bg: 'FFE0E7FF', text: 'FF1E1B4B' }, // indigo-100 / indigo-950
  'Toán': { bg: 'FFDBEAFE', text: 'FF172554' }, // blue-100 / blue-950
  'Ngữ văn': { bg: 'FFFFE4E6', text: 'FF4C0519' }, // rose-100 / rose-950
  'Tiếng Anh': { bg: 'FFF3E8FF', text: 'FF3B0764' }, // purple-100 / purple-950
  'KHTN (L)': { bg: 'FFCFFAFE', text: 'FF083344' }, // cyan-100 / cyan-950
  'KHTN (H)': { bg: 'FFCCFBF1', text: 'FF042F2E' }, // teal-100 / teal-950
  'KHTN (S)': { bg: 'FFD1FAE5', text: 'FF022C22' }, // emerald-100 / emerald-950
  'LS&ĐL (S)': { bg: 'FFFEF3C7', text: 'FF451A03' }, // amber-100 / amber-950
  'LS&ĐL (Đ)': { bg: 'FFFFEDD5', text: 'FF431407' }, // orange-100 / orange-950
  'GDCD': { bg: 'FFECFCCB', text: 'FF1A2E05' }, // lime-100 / lime-950
  'Tin học': { bg: 'FFE0F2FE', text: 'FF082F49' }, // sky-100 / sky-950
  'AI': { bg: 'FFEDE9FE', text: 'FF2E1065' }, // violet-100 / violet-950
  'Công nghệ': { bg: 'FFE2E8F0', text: 'FF0F172A' }, // slate-200 / slate-900
  'GDTC': { bg: 'FFDCFCE7', text: 'FF052E16' }, // green-100 / green-950
  'Âm nhạc': { bg: 'FFFAE8FF', text: 'FF4A044E' }, // fuchsia-100 / fuchsia-950
  'Mĩ thuật': { bg: 'FFFCE7F3', text: 'FF500724' }, // pink-100 / pink-950
  'HĐTN': { bg: 'FFFEF9C3', text: 'FF422006' }, // yellow-100 / yellow-950
  'GDĐP': { bg: 'FFE7E5E4', text: 'FF1C1917' }, // stone-200 / stone-900
};

function getExcelSubjectPalette(subject: string): ExcelSubjectPalette {
  return EXCEL_SUBJECT_COLORS[subject] ?? { bg: 'FFF1F5F9', text: 'FF0F172A' };
}

// Reusable border tokens matching TimetableView.tsx border hierarchy
const BORDER_THIN_GRID: Partial<ExcelJS.Border> = {
  style: 'thin',
  color: { argb: 'FFCBD5E1' }, // slate-300
};
const BORDER_THIN_SLATE: Partial<ExcelJS.Border> = {
  style: 'thin',
  color: { argb: 'FF94A3B8' }, // slate-400
};
const BORDER_MED_DAY: Partial<ExcelJS.Border> = {
  style: 'medium',
  color: { argb: 'FF334155' }, // slate-700
};
const BORDER_MED_HEADER: Partial<ExcelJS.Border> = {
  style: 'medium',
  color: { argb: 'FF1E293B' }, // slate-800
};
const BORDER_MED_SPLIT: Partial<ExcelJS.Border> = {
  style: 'medium',
  color: { argb: 'FF0F172A' }, // slate-900
};
const BORDER_MED_AMBER: Partial<ExcelJS.Border> = {
  style: 'medium',
  color: { argb: 'FFD97706' }, // amber-600 frame for PĐ/BD boxes
};

function renderMergedPdBdExcelBox(
  ws: ExcelJS.Worksheet,
  r1: number,
  c1: number,
  r2: number,
  c2: number,
  title: string,
  subtitle: string,
  borders: {
    top: Partial<ExcelJS.Border>;
    bottom: Partial<ExcelJS.Border>;
    left: Partial<ExcelJS.Border>;
    right: Partial<ExcelJS.Border>;
  }
): void {
  ws.mergeCells(r1, c1, r2, c2);
  const cell = ws.getCell(r1, c1);
  cell.value = {
    richText: [
      {
        text: title,
        font: { name: FONT_FAMILY, size: 10, bold: true, color: { argb: 'FF78350F' } },
      },
      {
        text: `\n(${subtitle})`,
        font: { name: FONT_FAMILY, size: 8.5, italic: true, color: { argb: 'FF92400E' } },
      },
    ],
  };
  cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  styleMergedRegion(ws, r1, c1, r2, c2, {
    fill: 'FFFEF3C7', // warm amber-100 matching on-screen framed box
    top: borders.top,
    bottom: borders.bottom,
    left: borders.left,
    right: borders.right,
  });
}

function solidFill(argb: string): ExcelJS.Fill {
  return {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb },
  };
}

/**
 * Applies outer edge borders around a merged rectangular region so Excel renders
 * crisp closed frames around merged cells (banners, day spans, Wed PM, Saturday).
 */
function styleMergedRegion(
  ws: ExcelJS.Worksheet,
  r1: number,
  c1: number,
  r2: number,
  c2: number,
  opts: {
    fill?: string;
    top?: Partial<ExcelJS.Border>;
    bottom?: Partial<ExcelJS.Border>;
    left?: Partial<ExcelJS.Border>;
    right?: Partial<ExcelJS.Border>;
  }
): void {
  for (let r = r1; r <= r2; r++) {
    for (let c = c1; c <= c2; c++) {
      const cell = ws.getCell(r, c);
      if (opts.fill) cell.fill = solidFill(opts.fill);
      const nextBorder: Partial<ExcelJS.Borders> = { ...(cell.border ?? {}) };
      if (r === r1 && opts.top) nextBorder.top = opts.top;
      if (r === r2 && opts.bottom) nextBorder.bottom = opts.bottom;
      if (c === c1 && opts.left) nextBorder.left = opts.left;
      if (c === c2 && opts.right) nextBorder.right = opts.right;
      cell.border = nextBorder;
    }
  }
}

/**
 * Formats a class timetable cell identically to TimetableView.tsx:
 * - Teaching slot: pastel subject fill + bold subject (line 1) + regular teacher shortName (line 2)
 * - Chào Cờ: indigo-100 fill + bold indigo-950 text
 * - Grade 8/9 blocked Friday session (PĐ/BD): soft amber fill + italic amber-800 label
 * - Wednesday PM blocked: soft slate fill + muted italic label
 * - Trailing empty period: very light slate-50 fill + muted centered 'X'
 */
function styleClassTimetableCell(
  cell: ExcelJS.Cell,
  slot: TimetableSlot | undefined,
  teacherMap: Map<string, Teacher>,
  blockedLabel: string | null,
  borders: Partial<ExcelJS.Borders>,
  compact = false
): void {
  cell.border = borders;

  if (!slot) {
    if (blockedLabel) {
      const isGradeBlocked = blockedLabel.startsWith('PĐ/BD');
      cell.value = blockedLabel;
      cell.fill = solidFill(isGradeBlocked ? 'FFFFFBEB' : 'FFF1F5F9'); // amber-50 / slate-100
      cell.font = {
        name: FONT_FAMILY,
        size: compact ? 8.5 : 9,
        bold: isGradeBlocked,
        italic: true,
        color: { argb: isGradeBlocked ? 'FF92400E' : 'FF64748B' },
      };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    } else {
      cell.value = 'X';
      cell.fill = solidFill('FFF8FAFC'); // slate-50
      cell.font = {
        name: FONT_FAMILY,
        size: compact ? 9 : 9.5,
        bold: false,
        color: { argb: 'FF94A3B8' }, // slate-400
      };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
    }
    return;
  }

  if (slot.isFlagSalute) {
    const pal = getExcelSubjectPalette('Chào Cờ');
    cell.value = 'Chào Cờ';
    cell.fill = solidFill(pal.bg);
    cell.font = {
      name: FONT_FAMILY,
      size: compact ? 9.5 : 10,
      bold: true,
      color: { argb: pal.text },
    };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    return;
  }

  const pal = getExcelSubjectPalette(slot.subject);
  const teacher = slot.teacherId ? teacherMap.get(slot.teacherId) : undefined;
  const teacherText = teacher?.shortName ?? slot.teacherId ?? '';

  const runs: ExcelJS.RichText[] = [
    {
      text: slot.subject,
      font: {
        name: FONT_FAMILY,
        size: compact ? 9.5 : 10,
        bold: true,
        color: { argb: pal.text },
      },
    },
  ];
  if (teacherText) {
    runs.push({
      text: `\n${teacherText}${slot.isFixed ? ' ★' : ''}`,
      font: {
        name: FONT_FAMILY,
        size: compact ? 8 : 8.5,
        bold: false,
        color: { argb: slot.isFixed ? 'FF3730A3' : 'FF334155' },
      },
    });
  }

  cell.value = { richText: runs };
  cell.fill = solidFill(pal.bg);
  cell.alignment = {
    horizontal: 'center',
    vertical: 'middle',
    wrapText: true,
  };
}

/**
 * Sheet 1: TKB_MauChuan — Pixel-faithful replica of the on-screen Official School Template
 * (SÁNG + CHIỀU blocks, 6-class left/right halves with thick dark vertical split,
 * exact subject colors, day dividers, GVCN row, Thứ 7 activities banner, BGH footer).
 */
function addOfficialMasterTemplateSheet(
  wb: ExcelJS.Workbook,
  classes: ClassRoom[],
  teachers: Teacher[],
  teacherMap: Map<string, Teacher>,
  slots: TimetableSlot[],
  config: ScheduleConfig
): void {
  const ws = wb.addWorksheet('TKB_MauChuan', {
    views: [{ showGridLines: true }],
    pageSetup: {
      paperSize: 9, // A4
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.25, right: 0.25, top: 0.3, bottom: 0.3, header: 0.15, footer: 0.15 },
    },
  });

  const numDays = config.includeSaturday ? 6 : 5;
  const slotLookup = new Map<string, TimetableSlot>();
  for (const s of slots) {
    slotLookup.set(`${s.classId}|${s.day}|${s.period}`, s);
  }
  const homeroomByClassId = new Map<string, Teacher>();
  for (const t of teachers) {
    if (t.homeroomClassId) homeroomByClassId.set(t.homeroomClassId, t);
  }

  // Column widths: Col 1 = Thứ, Col 2 = Tiết, Col 3..N = Classes
  ws.getColumn(1).width = 5.5;
  ws.getColumn(2).width = 5.5;
  for (let i = 0; i < classes.length; i++) {
    ws.getColumn(3 + i).width = 14.5;
  }

  let curRow = 1;

  const appendSessionSection = (session: 'morning' | 'afternoon') => {
    const isAfternoon = session === 'afternoon';
    const sessionMeta = isAfternoon ? AFTERNOON_PERIOD_META : MORNING_PERIOD_META;
    const sessionTag = isAfternoon ? 'THỜI KHÓA BIỂU (CHIỀU)' : 'THỜI KHÓA BIỂU (SÁNG)';
    const halves = getOrderedTemplateHalves(classes, session);
    const orderedClasses = [...halves.left, ...halves.right];
    const hasTwoHalves = halves.right.length > 0;
    const totalCols = 2 + orderedClasses.length;
    const rightStartCol = 3 + halves.left.length; // 1-based Excel column where right half starts

    // 1. Official Top Banner Row (repeated over left & right halves)
    const bannerRow = curRow++;
    ws.getRow(bannerRow).height = 24;

    ws.mergeCells(bannerRow, 1, bannerRow, 2);
    const sessionBadge = ws.getCell(bannerRow, 1);
    sessionBadge.value = isAfternoon ? 'CHIỀU' : 'SÁNG';
    sessionBadge.font = {
      name: FONT_FAMILY,
      size: 9.5,
      bold: true,
      color: { argb: isAfternoon ? 'FF451A03' : 'FF172554' },
    };
    sessionBadge.alignment = { horizontal: 'center', vertical: 'middle' };
    styleMergedRegion(ws, bannerRow, 1, bannerRow, 2, {
      fill: isAfternoon ? 'FFFFFBEB' : 'FFEFF6FF',
      top: BORDER_MED_HEADER,
      bottom: BORDER_MED_HEADER,
      left: BORDER_MED_HEADER,
      right: BORDER_MED_HEADER,
    });

    const bannerText = `TRƯỜNG TH&THCS NGUYỄN ĐÌNH ANH   •   ${sessionTag}   •   ${config.effectiveDate}`;

    if (halves.left.length > 0) {
      const lEnd = 2 + halves.left.length;
      ws.mergeCells(bannerRow, 3, bannerRow, lEnd);
      const lCell = ws.getCell(bannerRow, 3);
      lCell.value = bannerText;
      lCell.font = { name: FONT_FAMILY, size: 10, bold: true, color: { argb: 'FF0F172A' } };
      lCell.alignment = { horizontal: 'center', vertical: 'middle' };
      styleMergedRegion(ws, bannerRow, 3, bannerRow, lEnd, {
        fill: 'FFFFFFFF',
        top: BORDER_MED_HEADER,
        bottom: BORDER_MED_HEADER,
        left: BORDER_MED_HEADER,
        right: hasTwoHalves ? BORDER_MED_SPLIT : BORDER_MED_HEADER,
      });
    }

    if (hasTwoHalves) {
      const rEnd = totalCols;
      ws.mergeCells(bannerRow, rightStartCol, bannerRow, rEnd);
      const rCell = ws.getCell(bannerRow, rightStartCol);
      rCell.value = bannerText;
      rCell.font = { name: FONT_FAMILY, size: 10, bold: true, color: { argb: 'FF0F172A' } };
      rCell.alignment = { horizontal: 'center', vertical: 'middle' };
      styleMergedRegion(ws, bannerRow, rightStartCol, bannerRow, rEnd, {
        fill: 'FFFFFFFF',
        top: BORDER_MED_HEADER,
        bottom: BORDER_MED_HEADER,
        left: BORDER_MED_SPLIT,
        right: BORDER_MED_HEADER,
      });
    }

    // 2. Column Header Row: THỨ | TIẾT | Class names
    const headerRow = curRow++;
    ws.getRow(headerRow).height = 22;

    const hDay = ws.getCell(headerRow, 1);
    hDay.value = 'THỨ';
    hDay.fill = solidFill('FFF1F5F9');
    hDay.font = { name: FONT_FAMILY, size: 9, bold: true, color: { argb: 'FF0F172A' } };
    hDay.alignment = { horizontal: 'center', vertical: 'middle' };
    hDay.border = {
      top: BORDER_MED_HEADER,
      bottom: BORDER_MED_HEADER,
      left: BORDER_MED_HEADER,
      right: BORDER_THIN_SLATE,
    };

    const hPer = ws.getCell(headerRow, 2);
    hPer.value = 'TIẾT';
    hPer.fill = solidFill('FFF1F5F9');
    hPer.font = { name: FONT_FAMILY, size: 9, bold: true, color: { argb: 'FF0F172A' } };
    hPer.alignment = { horizontal: 'center', vertical: 'middle' };
    hPer.border = {
      top: BORDER_MED_HEADER,
      bottom: BORDER_MED_HEADER,
      left: BORDER_THIN_SLATE,
      right: BORDER_MED_HEADER,
    };

    orderedClasses.forEach((cls, cIdx) => {
      const col = 3 + cIdx;
      const isSplitCol = hasTwoHalves && col === rightStartCol;
      const isLastCol = col === totalCols;
      const cell = ws.getCell(headerRow, col);
      cell.value = cls.name;
      cell.fill = solidFill('FFF1F5F9');
      cell.font = { name: FONT_FAMILY, size: 10, bold: true, color: { argb: 'FF0F172A' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = {
        top: BORDER_MED_HEADER,
        bottom: BORDER_MED_HEADER,
        left: isSplitCol ? BORDER_MED_SPLIT : cIdx === 0 ? BORDER_MED_HEADER : BORDER_THIN_GRID,
        right: isLastCol ? BORDER_MED_HEADER : BORDER_THIN_GRID,
      };
    });

    // 3. Teaching Days Rows
    const noWedPm = config.noWednesdayAfternoon ?? true;
    const hasAnyWedPmSlot =
      isAfternoon &&
      orderedClasses.some((cls) =>
        sessionMeta.some((meta) => slotLookup.has(`${cls.id}|2|${meta.index}`))
      );
    const mergeWedPm = isAfternoon && noWedPm && !hasAnyWedPmSlot;

    const sessionPeriodIndices = sessionMeta.map((m) => m.index);

    for (let d = 0; d < numDays; d++) {
      const dayStartRow = curRow;
      const dayEndRow = curRow + sessionMeta.length - 1;
      const isWedPmMerged = mergeWedPm && d === 2;
      const mergedPdRuns = isWedPmMerged
        ? []
        : findMergedGradeBlockedRuns(
            orderedClasses,
            hasTwoHalves ? halves.left.length : -1,
            d,
            sessionPeriodIndices,
            config,
            (cId, day, period) => slotLookup.has(`${cId}|${day}|${period}`)
          );
      const pdCoveredCols = new Set<number>();
      for (const run of mergedPdRuns) {
        for (let c = run.startIdx; c <= run.endIdx; c++) pdCoveredCols.add(c);
      }

      for (let idx = 0; idx < sessionMeta.length; idx++) {
        const meta = sessionMeta[idx];
        const p = meta.index;
        const r = curRow++;
        const isLastOfDay = idx === sessionMeta.length - 1;
        ws.getRow(r).height = isWedPmMerged ? 22 : 30;

        // Period cell (Col 2)
        const pCell = ws.getCell(r, 2);
        pCell.value = meta.sessionPeriod;
        pCell.fill = solidFill(isAfternoon ? 'FFFFFBEB' : 'FFF8FAFC');
        pCell.font = {
          name: FONT_FAMILY,
          size: 9.5,
          bold: true,
          color: { argb: isAfternoon ? 'FF78350F' : 'FF334155' },
        };
        pCell.alignment = { horizontal: 'center', vertical: 'middle' };
        pCell.border = {
          top: idx === 0 ? BORDER_MED_DAY : BORDER_THIN_GRID,
          bottom: isLastOfDay ? BORDER_MED_DAY : BORDER_THIN_GRID,
          left: BORDER_THIN_SLATE,
          right: BORDER_MED_HEADER,
        };

        if (!isWedPmMerged) {
          orderedClasses.forEach((cls, cIdx) => {
            if (pdCoveredCols.has(cIdx)) return;
            const col = 3 + cIdx;
            const isSplitCol = hasTwoHalves && col === rightStartCol;
            const isLastCol = col === totalCols;
            const slot = slotLookup.get(`${cls.id}|${d}|${p}`);
            const blockedLbl = getBlockedClassSlotLabel(d, p, cls.grade, config);

            styleClassTimetableCell(
              ws.getCell(r, col),
              slot,
              teacherMap,
              blockedLbl,
              {
                top: idx === 0 && d === 0 ? BORDER_MED_HEADER : idx === 0 ? BORDER_MED_DAY : BORDER_THIN_GRID,
                bottom: isLastOfDay ? BORDER_MED_DAY : BORDER_THIN_GRID,
                left: isSplitCol ? BORDER_MED_SPLIT : cIdx === 0 ? BORDER_MED_HEADER : BORDER_THIN_GRID,
                right: isLastCol ? BORDER_MED_HEADER : BORDER_THIN_GRID,
              },
              true
            );
          });
        }
      }

      // Merged Day number cell (Col 1)
      ws.mergeCells(dayStartRow, 1, dayEndRow, 1);
      const dCell = ws.getCell(dayStartRow, 1);
      dCell.value = d + 2;
      dCell.font = { name: FONT_FAMILY, size: 10.5, bold: true, color: { argb: 'FF0F172A' } };
      dCell.alignment = { horizontal: 'center', vertical: 'middle' };
      styleMergedRegion(ws, dayStartRow, 1, dayEndRow, 1, {
        fill: isAfternoon ? 'FFFFFBEB' : 'FFF8FAFC',
        top: d === 0 ? BORDER_MED_HEADER : BORDER_MED_DAY,
        bottom: BORDER_MED_DAY,
        left: BORDER_MED_HEADER,
        right: BORDER_THIN_SLATE,
      });

      // Merged Wednesday Afternoon block
      if (isWedPmMerged) {
        if (halves.left.length > 0) {
          const lEnd = 2 + halves.left.length;
          ws.mergeCells(dayStartRow, 3, dayEndRow, lEnd);
          const lCell = ws.getCell(dayStartRow, 3);
          lCell.value = 'NGHỈ DẠY CHIỀU THỨ TƯ';
          lCell.font = { name: FONT_FAMILY, size: 10, bold: true, color: { argb: 'FF64748B' } };
          lCell.alignment = { horizontal: 'center', vertical: 'middle' };
          styleMergedRegion(ws, dayStartRow, 3, dayEndRow, lEnd, {
            fill: 'FFF1F5F9',
            top: BORDER_MED_DAY,
            bottom: BORDER_MED_DAY,
            left: BORDER_MED_HEADER,
            right: hasTwoHalves ? BORDER_MED_SPLIT : BORDER_MED_HEADER,
          });
        }
        if (hasTwoHalves) {
          ws.mergeCells(dayStartRow, rightStartCol, dayEndRow, totalCols);
          const rCell = ws.getCell(dayStartRow, rightStartCol);
          rCell.value = 'NGHỈ DẠY CHIỀU THỨ TƯ';
          rCell.font = { name: FONT_FAMILY, size: 10, bold: true, color: { argb: 'FF64748B' } };
          rCell.alignment = { horizontal: 'center', vertical: 'middle' };
          styleMergedRegion(ws, dayStartRow, rightStartCol, dayEndRow, totalCols, {
            fill: 'FFF1F5F9',
            top: BORDER_MED_DAY,
            bottom: BORDER_MED_DAY,
            left: BORDER_MED_SPLIT,
            right: BORDER_MED_HEADER,
          });
        }
      }

      // Merged PĐ/BD framed boxes (Grade 8 Fri AM / Grade 9 Fri PM)
      for (const run of mergedPdRuns) {
        const c1 = 3 + run.startIdx;
        const c2 = 3 + run.endIdx;
        const isSplitLeft = hasTwoHalves && c1 === rightStartCol;
        const isSplitRight = hasTwoHalves && c2 === rightStartCol - 1;
        renderMergedPdBdExcelBox(ws, dayStartRow, c1, dayEndRow, c2, run.title, run.subtitle, {
          top: BORDER_MED_AMBER,
          bottom: BORDER_MED_DAY,
          left: isSplitLeft
            ? BORDER_MED_SPLIT
            : run.startIdx === 0
              ? BORDER_MED_HEADER
              : BORDER_MED_AMBER,
          right:
            c2 === totalCols
              ? BORDER_MED_HEADER
              : isSplitRight
                ? BORDER_MED_SPLIT
                : BORDER_MED_AMBER,
        });
      }
    }

    // 4. Thứ 7 Activities Banner (when Saturday is OFF)
    if (!config.includeSaturday) {
      const satStart = curRow;
      const satEnd = curRow + 3;
      const satLabel = 'BỒI DƯỠNG HỌC SINH GIỎI, SINH HOẠT CÁC CLB - CÁC HOẠT ĐỘNG KHÁC';
      for (let i = 0; i < 4; i++) {
        const r = curRow++;
        ws.getRow(r).height = 17;
        const pCell = ws.getCell(r, 2);
        pCell.value = i + 1;
        pCell.fill = solidFill('FFF8FAFC');
        pCell.font = { name: FONT_FAMILY, size: 8.5, color: { argb: 'FF475569' } };
        pCell.alignment = { horizontal: 'center', vertical: 'middle' };
        pCell.border = {
          top: i === 0 ? BORDER_MED_HEADER : BORDER_THIN_GRID,
          bottom: i === 3 ? BORDER_MED_HEADER : BORDER_THIN_GRID,
          left: BORDER_THIN_SLATE,
          right: BORDER_MED_HEADER,
        };
      }
      ws.mergeCells(satStart, 1, satEnd, 1);
      const satDay = ws.getCell(satStart, 1);
      satDay.value = 7;
      satDay.font = { name: FONT_FAMILY, size: 10, bold: true, color: { argb: 'FF0F172A' } };
      satDay.alignment = { horizontal: 'center', vertical: 'middle' };
      styleMergedRegion(ws, satStart, 1, satEnd, 1, {
        fill: 'FFF8FAFC',
        top: BORDER_MED_HEADER,
        bottom: BORDER_MED_HEADER,
        left: BORDER_MED_HEADER,
        right: BORDER_THIN_SLATE,
      });

      if (halves.left.length > 0) {
        const lEnd = 2 + halves.left.length;
        ws.mergeCells(satStart, 3, satEnd, lEnd);
        const lSat = ws.getCell(satStart, 3);
        lSat.value = satLabel;
        lSat.font = { name: FONT_FAMILY, size: 9.5, bold: true, color: { argb: 'FF0F172A' } };
        lSat.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        styleMergedRegion(ws, satStart, 3, satEnd, lEnd, {
          fill: 'FFFFFFFF',
          top: BORDER_MED_HEADER,
          bottom: BORDER_MED_HEADER,
          left: BORDER_MED_HEADER,
          right: hasTwoHalves ? BORDER_MED_SPLIT : BORDER_MED_HEADER,
        });
      }
      if (hasTwoHalves) {
        ws.mergeCells(satStart, rightStartCol, satEnd, totalCols);
        const rSat = ws.getCell(satStart, rightStartCol);
        rSat.value = satLabel;
        rSat.font = { name: FONT_FAMILY, size: 9.5, bold: true, color: { argb: 'FF0F172A' } };
        rSat.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        styleMergedRegion(ws, satStart, rightStartCol, satEnd, totalCols, {
          fill: 'FFFFFFFF',
          top: BORDER_MED_HEADER,
          bottom: BORDER_MED_HEADER,
          left: BORDER_MED_SPLIT,
          right: BORDER_MED_HEADER,
        });
      }
    }

    // 5. Official GVCN Row at the very bottom of both Morning & Afternoon sections
    const gvcnRow = curRow++;
    ws.getRow(gvcnRow).height = 30;
    ws.mergeCells(gvcnRow, 1, gvcnRow, 2);
    const gvcnLbl = ws.getCell(gvcnRow, 1);
    gvcnLbl.value = 'GVCN';
    gvcnLbl.font = {
      name: FONT_FAMILY,
      size: 9.5,
      bold: true,
      color: { argb: isAfternoon ? 'FF451A03' : 'FF172554' },
    };
    gvcnLbl.alignment = { horizontal: 'center', vertical: 'middle' };
    styleMergedRegion(ws, gvcnRow, 1, gvcnRow, 2, {
      fill: isAfternoon ? 'FFFEF3C7' : 'FFDBEAFE',
      top: BORDER_MED_HEADER,
      bottom: BORDER_MED_HEADER,
      left: BORDER_MED_HEADER,
      right: BORDER_MED_HEADER,
    });

    orderedClasses.forEach((cls, cIdx) => {
      const col = 3 + cIdx;
      const isSplitCol = hasTwoHalves && col === rightStartCol;
      const isLastCol = col === totalCols;
      const hr = homeroomByClassId.get(cls.id);
      const cell = ws.getCell(gvcnRow, col);
      cell.value = {
        richText: [
          {
            text: `Lớp ${cls.name}\n`,
            font: { name: FONT_FAMILY, size: 8, bold: true, color: { argb: 'FF475569' } },
          },
          {
            text: hr ? hr.fullName : '—',
            font: { name: FONT_FAMILY, size: 8.5, bold: true, color: { argb: 'FF0F172A' } },
          },
        ],
      };
      cell.fill = solidFill(isAfternoon ? 'FFFFFBEB' : 'FFEFF6FF');
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.border = {
        top: BORDER_MED_HEADER,
        bottom: BORDER_MED_HEADER,
        left: isSplitCol ? BORDER_MED_SPLIT : cIdx === 0 ? BORDER_MED_HEADER : BORDER_THIN_GRID,
        right: isLastCol ? BORDER_MED_HEADER : BORDER_THIN_GRID,
      };
    });

    // 6. Italic Footer Contact Note
    const footerRow = curRow++;
    ws.getRow(footerRow).height = 20;
    ws.mergeCells(footerRow, 1, footerRow, totalCols);
    const fCell = ws.getCell(footerRow, 1);
    fCell.value = 'Nếu có vướng mắc gì về TKB, xin vui lòng liên hệ BGH để được giải quyết.';
    fCell.font = { name: FONT_FAMILY, size: 9.5, italic: true, bold: true, color: { argb: 'FF334155' } };
    fCell.alignment = { horizontal: 'left', vertical: 'middle' };
  };

  appendSessionSection('morning');
  curRow++; // clean blank separator row between Morning and Afternoon blocks
  appendSessionSection('afternoon');
}

/**
 * Sheets 2–5: Styled per-group Morning/Afternoon sheets (K6-K9 & K7-K8)
 */
function addSessionGroupSheet(
  wb: ExcelJS.Workbook,
  sheetName: string,
  session: 'morning' | 'afternoon',
  title: string,
  groupClasses: ClassRoom[],
  teachers: Teacher[],
  teacherMap: Map<string, Teacher>,
  slots: TimetableSlot[],
  config: ScheduleConfig
): void {
  const isAfternoon = session === 'afternoon';
  const numDays = config.includeSaturday ? 6 : 5;
  const sessionMeta = isAfternoon ? AFTERNOON_PERIOD_META : MORNING_PERIOD_META;
  const sessionLabel = isAfternoon ? 'BUỔI CHIỀU' : 'BUỔI SÁNG';
  const totalCols = 2 + groupClasses.length;

  const ws = wb.addWorksheet(sheetName, {
    views: [{ showGridLines: true }],
    pageSetup: {
      paperSize: 9,
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 1,
      margins: { left: 0.3, right: 0.3, top: 0.35, bottom: 0.35, header: 0.15, footer: 0.15 },
    },
  });

  ws.getColumn(1).width = 10;
  ws.getColumn(2).width = 7;
  for (let i = 0; i < groupClasses.length; i++) {
    ws.getColumn(3 + i).width = 18;
  }

  const slotLookup = new Map<string, TimetableSlot>();
  for (const s of slots) {
    slotLookup.set(`${s.classId}|${s.day}|${s.period}`, s);
  }
  const homeroomByClassId = new Map<string, Teacher>();
  for (const t of teachers) {
    if (t.homeroomClassId) homeroomByClassId.set(t.homeroomClassId, t);
  }

  // Row 1: School banner
  ws.mergeCells(1, 1, 1, totalCols);
  ws.getRow(1).height = 22;
  const r1 = ws.getCell(1, 1);
  r1.value = 'TRƯỜNG TH&THCS NGUYỄN ĐÌNH ANH';
  r1.fill = solidFill(isAfternoon ? 'FF92400E' : 'FF1E3A8A');
  r1.font = { name: FONT_FAMILY, size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
  r1.alignment = { horizontal: 'center', vertical: 'middle' };

  // Row 2: Main Title
  ws.mergeCells(2, 1, 2, totalCols);
  ws.getRow(2).height = 24;
  const r2 = ws.getCell(2, 1);
  r2.value = `${title} (${sessionLabel}) — ${config.semester.toUpperCase()} NĂM HỌC ${config.schoolYear}`;
  r2.fill = solidFill(isAfternoon ? 'FFFFFBEB' : 'FFEFF6FF');
  r2.font = {
    name: FONT_FAMILY,
    size: 11.5,
    bold: true,
    color: { argb: isAfternoon ? 'FF78350F' : 'FF1E3A8A' },
  };
  r2.alignment = { horizontal: 'center', vertical: 'middle' };

  // Row 3: Effective date & active constraints subtitle
  ws.mergeCells(3, 1, 3, totalCols);
  ws.getRow(3).height = 19;
  const r3 = ws.getCell(3, 1);
  r3.value = `${config.effectiveDate} (${sessionLabel}: Tiết 1–4, mỗi buổi tối đa 4 tiết · cả ngày tối đa ${
    config.maxPeriodsPerDay ?? 8
  } tiết${
    (config.maxPeriodsPerDay ?? 8) === 8 && (config.preferMaxSevenPeriodsPerDay ?? true)
      ? ' (ưu tiên ≤ 7 tiết)'
      : ''
  }${(config.noWednesdayAfternoon ?? true) ? ' · Nghỉ Chiều Thứ 4' : ''}${
    (config.noGrade9FridayAfternoon ?? true) ? ' · Khối 9 nghỉ Chiều T6 (PĐ/BD)' : ''
  }${(config.noGrade8FridayMorning ?? true) ? ' · Khối 8 nghỉ Sáng T6 (PĐ/BD)' : ''})`;
  r3.font = { name: FONT_FAMILY, size: 9, italic: true, color: { argb: 'FF475569' } };
  r3.alignment = { horizontal: 'center', vertical: 'middle' };

  ws.getRow(4).height = 8;

  // Row 5: Header
  const headerRow = 5;
  ws.getRow(headerRow).height = 24;
  const headers = ['Thứ', 'Tiết', ...groupClasses.map((c) => `Lớp ${c.name}`)];
  headers.forEach((h, i) => {
    const col = i + 1;
    const cell = ws.getCell(headerRow, col);
    cell.value = h;
    cell.fill = solidFill(isAfternoon ? 'FFFEF3C7' : 'FFE2E8F0');
    cell.font = {
      name: FONT_FAMILY,
      size: 10,
      bold: true,
      color: { argb: isAfternoon ? 'FF78350F' : 'FF0F172A' },
    };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = {
      top: BORDER_MED_HEADER,
      bottom: BORDER_MED_HEADER,
      left: col === 1 ? BORDER_MED_HEADER : col === 3 ? BORDER_MED_HEADER : BORDER_THIN_SLATE,
      right: col === totalCols ? BORDER_MED_HEADER : col === 2 ? BORDER_MED_HEADER : BORDER_THIN_SLATE,
    };
  });

  // Body rows
  const groupPeriodIndices = sessionMeta.map((m) => m.index);
  let curRow = 6;
  for (let d = 0; d < numDays; d++) {
    const startRow = curRow;
    const endRow = curRow + sessionMeta.length - 1;
    const mergedPdRuns = findMergedGradeBlockedRuns(
      groupClasses,
      -1,
      d,
      groupPeriodIndices,
      config,
      (cId, day, period) => slotLookup.has(`${cId}|${day}|${period}`)
    );
    const pdCoveredCols = new Set<number>();
    for (const run of mergedPdRuns) {
      for (let c = run.startIdx; c <= run.endIdx; c++) pdCoveredCols.add(c);
    }

    for (let idx = 0; idx < sessionMeta.length; idx++) {
      const meta = sessionMeta[idx];
      const p = meta.index;
      const r = curRow++;
      const isLastOfDay = idx === sessionMeta.length - 1;
      ws.getRow(r).height = 31;

      const pCell = ws.getCell(r, 2);
      pCell.value = meta.sessionPeriod;
      pCell.fill = solidFill(isAfternoon ? 'FFFFFBEB' : 'FFF8FAFC');
      pCell.font = {
        name: FONT_FAMILY,
        size: 9.5,
        bold: true,
        color: { argb: isAfternoon ? 'FF78350F' : 'FF334155' },
      };
      pCell.alignment = { horizontal: 'center', vertical: 'middle' };
      pCell.border = {
        top: idx === 0 ? BORDER_MED_DAY : BORDER_THIN_GRID,
        bottom: isLastOfDay ? BORDER_MED_DAY : BORDER_THIN_GRID,
        left: BORDER_THIN_SLATE,
        right: BORDER_MED_HEADER,
      };

      groupClasses.forEach((cls, cIdx) => {
        if (pdCoveredCols.has(cIdx)) return;
        const col = 3 + cIdx;
        const slot = slotLookup.get(`${cls.id}|${d}|${p}`);
        const blockedLbl = getBlockedClassSlotLabel(d, p, cls.grade, config);
        styleClassTimetableCell(
          ws.getCell(r, col),
          slot,
          teacherMap,
          blockedLbl,
          {
            top: idx === 0 && d === 0 ? BORDER_MED_HEADER : idx === 0 ? BORDER_MED_DAY : BORDER_THIN_GRID,
            bottom: isLastOfDay ? BORDER_MED_DAY : BORDER_THIN_GRID,
            left: cIdx === 0 ? BORDER_MED_HEADER : BORDER_THIN_GRID,
            right: col === totalCols ? BORDER_MED_HEADER : BORDER_THIN_GRID,
          },
          false
        );
      });
    }

    ws.mergeCells(startRow, 1, endRow, 1);
    const dCell = ws.getCell(startRow, 1);
    dCell.value = DAY_LABELS[d];
    dCell.font = {
      name: FONT_FAMILY,
      size: 10,
      bold: true,
      color: { argb: isAfternoon ? 'FF78350F' : 'FF0F172A' },
    };
    dCell.alignment = { horizontal: 'center', vertical: 'middle' };
    styleMergedRegion(ws, startRow, 1, endRow, 1, {
      fill: isAfternoon ? 'FFFFFBEB' : 'FFF8FAFC',
      top: d === 0 ? BORDER_MED_HEADER : BORDER_MED_DAY,
      bottom: BORDER_MED_DAY,
      left: BORDER_MED_HEADER,
      right: BORDER_THIN_SLATE,
    });

    for (const run of mergedPdRuns) {
      const c1 = 3 + run.startIdx;
      const c2 = 3 + run.endIdx;
      renderMergedPdBdExcelBox(ws, startRow, c1, endRow, c2, run.title, run.subtitle, {
        top: BORDER_MED_AMBER,
        bottom: BORDER_MED_DAY,
        left: run.startIdx === 0 ? BORDER_MED_HEADER : BORDER_MED_AMBER,
        right: c2 === totalCols ? BORDER_MED_HEADER : BORDER_MED_AMBER,
      });
    }
  }

  // GVCN Footer row at the very bottom
  const gvcnRow = curRow++;
  ws.getRow(gvcnRow).height = 30;
  ws.mergeCells(gvcnRow, 1, gvcnRow, 2);
  const gvcnLbl = ws.getCell(gvcnRow, 1);
  gvcnLbl.value = 'GVCN';
  gvcnLbl.font = {
    name: FONT_FAMILY,
    size: 9.5,
    bold: true,
    color: { argb: isAfternoon ? 'FF451A03' : 'FF172554' },
  };
  gvcnLbl.alignment = { horizontal: 'center', vertical: 'middle' };
  styleMergedRegion(ws, gvcnRow, 1, gvcnRow, 2, {
    fill: isAfternoon ? 'FFFEF3C7' : 'FFDBEAFE',
    top: BORDER_MED_HEADER,
    bottom: BORDER_MED_HEADER,
    left: BORDER_MED_HEADER,
    right: BORDER_MED_HEADER,
  });

  groupClasses.forEach((cls, cIdx) => {
    const col = 3 + cIdx;
    const hr = homeroomByClassId.get(cls.id);
    const cell = ws.getCell(gvcnRow, col);
    cell.value = {
      richText: [
        {
          text: `Lớp ${cls.name}\n`,
          font: { name: FONT_FAMILY, size: 8, bold: true, color: { argb: 'FF475569' } },
        },
        {
          text: hr ? hr.fullName : '—',
          font: { name: FONT_FAMILY, size: 9, bold: true, color: { argb: 'FF0F172A' } },
        },
      ],
    };
    cell.fill = solidFill(isAfternoon ? 'FFFFFBEB' : 'FFEFF6FF');
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = {
      top: BORDER_MED_HEADER,
      bottom: BORDER_MED_HEADER,
      left: cIdx === 0 ? BORDER_MED_HEADER : BORDER_THIN_GRID,
      right: col === totalCols ? BORDER_MED_HEADER : BORDER_THIN_GRID,
    };
  });

  // Notes & Signature
  curRow++;
  ws.mergeCells(curRow, 1, curRow, totalCols);
  ws.getRow(curRow).height = 20;
  const noteCell = ws.getCell(curRow, 1);
  noteCell.value = `Ghi chú: Ký hiệu "X" là tiết trống cuối buổi của lớp. Mỗi buổi tối đa 4 tiết, mỗi ngày tối đa ${
    config.maxPeriodsPerDay ?? 8
  } tiết${
    (config.maxPeriodsPerDay ?? 8) === 8 && (config.preferMaxSevenPeriodsPerDay ?? true)
      ? ' (ưu tiên ≤ 7 tiết/ngày)'
      : ''
  }.${(config.noWednesdayAfternoon ?? true) ? ' Chiều Thứ 4 không dạy theo quy định.' : ''}${
    (config.noGrade9FridayAfternoon ?? true)
      ? ' Khối 9 nghỉ Chiều Thứ 6 để phụ đạo và bồi dưỡng HSG.'
      : ''
  }${
    (config.noGrade8FridayMorning ?? true)
      ? ' Khối 8 nghỉ Sáng Thứ 6 để phụ đạo và bồi dưỡng HSG.'
      : ''
  }`;
  noteCell.font = { name: FONT_FAMILY, size: 8.5, italic: true, color: { argb: 'FF475569' } };
  noteCell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };

  curRow += 2;
  const sigStartCol = Math.max(3, totalCols - 1);
  ws.mergeCells(curRow, sigStartCol, curRow, totalCols);
  const sigCell = ws.getCell(curRow, sigStartCol);
  sigCell.value = 'HIỆU TRƯỞNG';
  sigCell.font = { name: FONT_FAMILY, size: 10, bold: true, color: { argb: 'FF0F172A' } };
  sigCell.alignment = { horizontal: 'center', vertical: 'middle' };
}

/**
 * Sheet 6: TKB_TungLop_HS — Student Handout Cards per Class matching the on-screen
 * "TKB từng lớp phát HS" view with exact subject colors and crisp framing.
 */
function addStudentPerClassSheet(
  wb: ExcelJS.Workbook,
  classes: ClassRoom[],
  teachers: Teacher[],
  teacherMap: Map<string, Teacher>,
  slots: TimetableSlot[],
  config: ScheduleConfig
): void {
  const numDays = config.includeSaturday ? 6 : 5;
  const totalCols = 1 + numDays;

  const ws = wb.addWorksheet('TKB_TungLop_HS', {
    views: [{ showGridLines: true }],
    pageSetup: {
      paperSize: 9,
      orientation: 'portrait',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.35, right: 0.35, top: 0.35, bottom: 0.35, header: 0.15, footer: 0.15 },
    },
  });

  ws.getColumn(1).width = 12;
  for (let d = 0; d < numDays; d++) {
    ws.getColumn(2 + d).width = 18;
  }

  const slotLookup = new Map<string, TimetableSlot>();
  for (const s of slots) {
    slotLookup.set(`${s.classId}|${s.day}|${s.period}`, s);
  }
  const homeroomByClassId = new Map<string, Teacher>();
  for (const t of teachers) {
    if (t.homeroomClassId) homeroomByClassId.set(t.homeroomClassId, t);
  }

  let curRow = 1;

  for (const cls of classes) {
    const hr = homeroomByClassId.get(cls.id);
    const totalClassPeriods = slots.filter(
      (s) => s.classId === cls.id && s.day < numDays
    ).length;

    // Class Card Banner
    const titleRow = curRow++;
    ws.getRow(titleRow).height = 24;
    ws.mergeCells(titleRow, 1, titleRow, totalCols);
    const tCell = ws.getCell(titleRow, 1);
    tCell.value = `THỜI KHÓA BIỂU LỚP ${cls.name}  •  TRƯỜNG TH&THCS NGUYỄN ĐÌNH ANH`;
    tCell.font = { name: FONT_FAMILY, size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    tCell.alignment = { horizontal: 'center', vertical: 'middle' };
    styleMergedRegion(ws, titleRow, 1, titleRow, totalCols, {
      fill: 'FF1E3A8A',
      top: BORDER_MED_HEADER,
      bottom: BORDER_THIN_SLATE,
      left: BORDER_MED_HEADER,
      right: BORDER_MED_HEADER,
    });

    // Sub-info bar
    const subRow = curRow++;
    ws.getRow(subRow).height = 19;
    ws.mergeCells(subRow, 1, subRow, totalCols);
    const sCell = ws.getCell(subRow, 1);
    sCell.value = `${config.semester} (${config.schoolYear})  ·  ${config.effectiveDate}  ·  GVCN: ${
      hr ? hr.fullName : '—'
    }  ·  Tổng: ${totalClassPeriods} tiết/tuần`;
    sCell.font = { name: FONT_FAMILY, size: 9, italic: true, color: { argb: 'FF1E3A8A' } };
    sCell.alignment = { horizontal: 'center', vertical: 'middle' };
    styleMergedRegion(ws, subRow, 1, subRow, totalCols, {
      fill: 'FFEFF6FF',
      top: BORDER_THIN_GRID,
      bottom: BORDER_MED_HEADER,
      left: BORDER_MED_HEADER,
      right: BORDER_MED_HEADER,
    });

    // Day Header Row
    const hdrRow = curRow++;
    ws.getRow(hdrRow).height = 22;
    const h0 = ws.getCell(hdrRow, 1);
    h0.value = 'Buổi / Tiết';
    h0.fill = solidFill('FFF1F5F9');
    h0.font = { name: FONT_FAMILY, size: 9.5, bold: true, color: { argb: 'FF0F172A' } };
    h0.alignment = { horizontal: 'center', vertical: 'middle' };
    h0.border = {
      top: BORDER_MED_HEADER,
      bottom: BORDER_MED_HEADER,
      left: BORDER_MED_HEADER,
      right: BORDER_MED_HEADER,
    };

    for (let d = 0; d < numDays; d++) {
      const col = 2 + d;
      const cell = ws.getCell(hdrRow, col);
      cell.value = DAY_LABELS[d];
      cell.fill = solidFill('FFF1F5F9');
      cell.font = { name: FONT_FAMILY, size: 10, bold: true, color: { argb: 'FF0F172A' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = {
        top: BORDER_MED_HEADER,
        bottom: BORDER_MED_HEADER,
        left: d === 0 ? BORDER_MED_HEADER : BORDER_THIN_GRID,
        right: col === totalCols ? BORDER_MED_HEADER : BORDER_THIN_GRID,
      };
    }

    for (const [isAfternoon, sessTitle, sessMeta] of [
      [false, 'BUỔI SÁNG', MORNING_PERIOD_META],
      [true, 'BUỔI CHIỀU', AFTERNOON_PERIOD_META],
    ] as const) {
      // Session divider banner
      const sessRow = curRow++;
      ws.getRow(sessRow).height = 18;
      ws.mergeCells(sessRow, 1, sessRow, totalCols);
      const sessCell = ws.getCell(sessRow, 1);
      sessCell.value = sessTitle;
      sessCell.font = {
        name: FONT_FAMILY,
        size: 9,
        bold: true,
        color: { argb: isAfternoon ? 'FF92400E' : 'FF1E40AF' },
      };
      sessCell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
      styleMergedRegion(ws, sessRow, 1, sessRow, totalCols, {
        fill: isAfternoon ? 'FFFEF3C7' : 'FFDBEAFE',
        top: BORDER_MED_DAY,
        bottom: BORDER_THIN_SLATE,
        left: BORDER_MED_HEADER,
        right: BORDER_MED_HEADER,
      });

      const sessStartRow = curRow;
      const mergedPdDays = new Set<number>();
      for (let d = 0; d < numDays; d++) {
        const allGradeBlocked = sessMeta.every(
          (m) =>
            !slotLookup.has(`${cls.id}|${d}|${m.index}`) &&
            isBlockedClassSlot(d, m.index, cls.grade, config) &&
            !isBlockedSchoolSlot(d, m.index, config)
        );
        if (allGradeBlocked) mergedPdDays.add(d);
      }

      sessMeta.forEach((meta, idx) => {
        const r = curRow++;
        const isLast = idx === sessMeta.length - 1;
        ws.getRow(r).height = 29;

        const pCell = ws.getCell(r, 1);
        pCell.value = `Tiết ${meta.sessionPeriod}`;
        pCell.fill = solidFill(isAfternoon ? 'FFFFFBEB' : 'FFF8FAFC');
        pCell.font = {
          name: FONT_FAMILY,
          size: 9.5,
          bold: true,
          color: { argb: isAfternoon ? 'FF78350F' : 'FF334155' },
        };
        pCell.alignment = { horizontal: 'center', vertical: 'middle' };
        pCell.border = {
          top: BORDER_THIN_GRID,
          bottom: isLast && isAfternoon ? BORDER_MED_HEADER : isLast ? BORDER_MED_DAY : BORDER_THIN_GRID,
          left: BORDER_MED_HEADER,
          right: BORDER_MED_HEADER,
        };

        for (let d = 0; d < numDays; d++) {
          if (mergedPdDays.has(d)) continue;
          const col = 2 + d;
          const slot = slotLookup.get(`${cls.id}|${d}|${meta.index}`);
          const blockedLbl = getBlockedClassSlotLabel(d, meta.index, cls.grade, config);
          styleClassTimetableCell(
            ws.getCell(r, col),
            slot,
            teacherMap,
            blockedLbl,
            {
              top: BORDER_THIN_GRID,
              bottom:
                isLast && isAfternoon
                  ? BORDER_MED_HEADER
                  : isLast
                    ? BORDER_MED_DAY
                    : BORDER_THIN_GRID,
              left: d === 0 ? BORDER_MED_HEADER : BORDER_THIN_GRID,
              right: col === totalCols ? BORDER_MED_HEADER : BORDER_THIN_GRID,
            },
            false
          );
        }
      });

      const sessEndRow = curRow - 1;
      for (const d of mergedPdDays) {
        const col = 2 + d;
        renderMergedPdBdExcelBox(
          ws,
          sessStartRow,
          col,
          sessEndRow,
          col,
          'PHỤ ĐẠO / BỒI DƯỠNG HSG',
          isAfternoon ? 'Chiều Thứ 6' : 'Sáng Thứ 6',
          {
            top: BORDER_MED_AMBER,
            bottom: isAfternoon ? BORDER_MED_HEADER : BORDER_MED_DAY,
            left: d === 0 ? BORDER_MED_HEADER : BORDER_MED_AMBER,
            right: col === totalCols ? BORDER_MED_HEADER : BORDER_MED_AMBER,
          }
        );
      }
    }

    curRow += 2; // spacing between class handout cards
  }
}

/**
 * Sheet 7: TKB_TungGiaoVien — Color-coded per-teacher Morning & Afternoon grids
 * matching the on-screen "Theo giáo viên" view.
 */
function addTeacherTimetablesSheet(
  wb: ExcelJS.Workbook,
  teachers: Teacher[],
  slots: TimetableSlot[],
  config: ScheduleConfig
): void {
  const numDays = config.includeSaturday ? 6 : 5;
  const totalCols = 1 + numDays;

  const ws = wb.addWorksheet('TKB_TungGiaoVien', {
    views: [{ showGridLines: true }],
    pageSetup: {
      paperSize: 9,
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.3, right: 0.3, top: 0.35, bottom: 0.35, header: 0.15, footer: 0.15 },
    },
  });

  ws.getColumn(1).width = 20;
  for (let d = 0; d < numDays; d++) {
    ws.getColumn(2 + d).width = 20;
  }

  // Title banner
  ws.mergeCells(1, 1, 1, totalCols);
  ws.getRow(1).height = 24;
  const r1 = ws.getCell(1, 1);
  r1.value = 'TRƯỜNG TH&THCS NGUYỄN ĐÌNH ANH — THỜI KHÓA BIỂU TỪNG GIÁO VIÊN (2 BUỔI / NGÀY)';
  r1.fill = solidFill('FF1E3A8A');
  r1.font = { name: FONT_FAMILY, size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
  r1.alignment = { horizontal: 'center', vertical: 'middle' };

  ws.mergeCells(2, 1, 2, totalCols);
  ws.getRow(2).height = 19;
  const r2 = ws.getCell(2, 1);
  r2.value = `${config.semester} — Năm học ${config.schoolYear} (${config.effectiveDate})`;
  r2.fill = solidFill('FFEFF6FF');
  r2.font = { name: FONT_FAMILY, size: 9.5, italic: true, color: { argb: 'FF1E3A8A' } };
  r2.alignment = { horizontal: 'center', vertical: 'middle' };

  const teacherSlotMap = new Map<string, TimetableSlot>();
  for (const s of slots) {
    if (s.teacherId && !s.isFlagSalute) {
      teacherSlotMap.set(`${s.teacherId}|${s.day}|${s.period}`, s);
    }
  }

  let curRow = 4;

  for (const t of teachers) {
    const gapInfo = analyzeTeacherGaps(t.id, slots, numDays, config.morningPeriods);
    const tSlots = slots.filter((s) => s.teacherId === t.id && !s.isFlagSalute && s.day < numDays);

    // Count active sessions
    const activeSessions = new Set<string>();
    for (const s of tSlots) {
      activeSessions.add(`${s.day}-${s.period < (config.morningPeriods || 4) ? 'm' : 'a'}`);
    }

    // Teacher info banner
    const infoRow = curRow++;
    ws.getRow(infoRow).height = 23;
    ws.mergeCells(infoRow, 1, infoRow, totalCols);
    const infoCell = ws.getCell(infoRow, 1);
    infoCell.value = `${t.id} — ${t.fullName} (${t.shortName})   |   Chuyên môn: ${t.department}   |   ${formatRoleSummary(t)}   |   Tổng: ${gapInfo.totalPeriods} tiết · ${activeSessions.size} buổi · ${gapInfo.totalGaps} lủng tiết`;
    infoCell.font = { name: FONT_FAMILY, size: 9.5, bold: true, color: { argb: 'FF0F172A' } };
    infoCell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
    styleMergedRegion(ws, infoRow, 1, infoRow, totalCols, {
      fill: 'FFE2E8F0',
      top: BORDER_MED_HEADER,
      bottom: BORDER_MED_HEADER,
      left: BORDER_MED_HEADER,
      right: BORDER_MED_HEADER,
    });

    for (const [isAfternoon, sessTitle, sessMeta] of [
      [false, 'BUỔI SÁNG (Tiết 1–4)', MORNING_PERIOD_META],
      [true, 'BUỔI CHIỀU (Tiết 1–4)', AFTERNOON_PERIOD_META],
    ] as const) {
      const hdrRow = curRow++;
      ws.getRow(hdrRow).height = 21;
      const h0 = ws.getCell(hdrRow, 1);
      h0.value = sessTitle;
      h0.fill = solidFill(isAfternoon ? 'FFFEF3C7' : 'FFDBEAFE');
      h0.font = {
        name: FONT_FAMILY,
        size: 9,
        bold: true,
        color: { argb: isAfternoon ? 'FF92400E' : 'FF1E3A8A' },
      };
      h0.alignment = { horizontal: 'center', vertical: 'middle' };
      h0.border = {
        top: isAfternoon ? BORDER_MED_DAY : BORDER_MED_HEADER,
        bottom: BORDER_THIN_SLATE,
        left: BORDER_MED_HEADER,
        right: BORDER_MED_HEADER,
      };

      for (let d = 0; d < numDays; d++) {
        const col = 2 + d;
        const dayTotal = tSlots.filter((s) => s.day === d).length;
        const cell = ws.getCell(hdrRow, col);
        cell.value = isAfternoon
          ? DAY_LABELS[d]
          : `${DAY_LABELS[d]} (${dayTotal}/${config.maxPeriodsPerDay ?? 8}t)`;
        cell.fill = solidFill(isAfternoon ? 'FFFFFBEB' : 'FFF1F5F9');
        cell.font = {
          name: FONT_FAMILY,
          size: 9.5,
          bold: true,
          color: { argb: isAfternoon ? 'FF78350F' : 'FF0F172A' },
        };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.border = {
          top: isAfternoon ? BORDER_MED_DAY : BORDER_MED_HEADER,
          bottom: BORDER_THIN_SLATE,
          left: d === 0 ? BORDER_MED_HEADER : BORDER_THIN_GRID,
          right: col === totalCols ? BORDER_MED_HEADER : BORDER_THIN_GRID,
        };
      }

      sessMeta.forEach((meta, idx) => {
        const p = meta.index;
        const r = curRow++;
        const isLast = idx === sessMeta.length - 1;
        ws.getRow(r).height = 28;

        const pCell = ws.getCell(r, 1);
        pCell.value = `Tiết ${meta.sessionPeriod}`;
        pCell.fill = solidFill(isAfternoon ? 'FFFFFBEB' : 'FFF8FAFC');
        pCell.font = {
          name: FONT_FAMILY,
          size: 9,
          bold: true,
          color: { argb: isAfternoon ? 'FF78350F' : 'FF334155' },
        };
        pCell.alignment = { horizontal: 'center', vertical: 'middle' };
        pCell.border = {
          top: BORDER_THIN_GRID,
          bottom:
            isLast && isAfternoon ? BORDER_MED_HEADER : isLast ? BORDER_MED_DAY : BORDER_THIN_GRID,
          left: BORDER_MED_HEADER,
          right: BORDER_MED_HEADER,
        };

        for (let d = 0; d < numDays; d++) {
          const col = 2 + d;
          const cell = ws.getCell(r, col);
          cell.border = {
            top: BORDER_THIN_GRID,
            bottom:
              isLast && isAfternoon
                ? BORDER_MED_HEADER
                : isLast
                  ? BORDER_MED_DAY
                  : BORDER_THIN_GRID,
            left: d === 0 ? BORDER_MED_HEADER : BORDER_THIN_GRID,
            right: col === totalCols ? BORDER_MED_HEADER : BORDER_THIN_GRID,
          };

          const s = teacherSlotMap.get(`${t.id}|${d}|${p}`);
          if (s) {
            const pal = getExcelSubjectPalette(s.subject);
            cell.value = {
              richText: [
                {
                  text: s.subject,
                  font: { name: FONT_FAMILY, size: 9.5, bold: true, color: { argb: pal.text } },
                },
                {
                  text: `\nLớp ${s.classId}${s.isFixed ? ' ★' : ''}`,
                  font: {
                    name: FONT_FAMILY,
                    size: 8.5,
                    bold: false,
                    color: { argb: s.isFixed ? 'FF3730A3' : 'FF334155' },
                  },
                },
              ],
            };
            cell.fill = solidFill(pal.bg);
            cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
          } else if (isBlockedSchoolSlot(d, p, config)) {
            cell.value = 'Nghỉ (Chiều T4)';
            cell.fill = solidFill('FFF1F5F9');
            cell.font = { name: FONT_FAMILY, size: 8.5, italic: true, color: { argb: 'FF64748B' } };
            cell.alignment = { horizontal: 'center', vertical: 'middle' };
          } else if (t.unavailableSlots.includes(slotKey(d, p))) {
            cell.value = 'Bận / Nghỉ';
            cell.fill = solidFill('FFFEE2E2'); // red-100
            cell.font = { name: FONT_FAMILY, size: 8.5, bold: true, color: { argb: 'FF991B1B' } };
            cell.alignment = { horizontal: 'center', vertical: 'middle' };
          } else if (gapInfo.gapKeys.has(slotKey(d, p))) {
            cell.value = 'Trống giữa buổi';
            cell.fill = solidFill('FFFEF3C7'); // amber-100
            cell.font = { name: FONT_FAMILY, size: 8.5, italic: true, color: { argb: 'FF92400E' } };
            cell.alignment = { horizontal: 'center', vertical: 'middle' };
          } else {
            cell.value = '—';
            cell.fill = solidFill('FFFFFFFF');
            cell.font = { name: FONT_FAMILY, size: 9, color: { argb: 'FFCBD5E1' } };
            cell.alignment = { horizontal: 'center', vertical: 'middle' };
          }
        }
      });
    }

    curRow += 2;
  }
}

/**
 * Sheet 8: Bang_DinhMuc_GioDay — Styled Quota Report with status colors & totals row.
 */
function addQuotaReportSheet(
  wb: ExcelJS.Workbook,
  teachers: Teacher[],
  assignments: TeachingAssignment[],
  config: ScheduleConfig
): void {
  const quotas = calculateAllQuotas(teachers, assignments);
  const totalCols = 13;

  const ws = wb.addWorksheet('Bang_DinhMuc_GioDay', {
    views: [{ state: 'frozen', ySplit: 4, showGridLines: true }],
    pageSetup: {
      paperSize: 9,
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.3, right: 0.3, top: 0.35, bottom: 0.35, header: 0.15, footer: 0.15 },
    },
  });

  const colWidths = [9, 24, 12, 14, 28, 13, 12, 14, 11, 24, 14, 11, 18];
  colWidths.forEach((w, idx) => {
    ws.getColumn(idx + 1).width = w;
  });

  ws.mergeCells(1, 1, 1, totalCols);
  ws.getRow(1).height = 24;
  const r1 = ws.getCell(1, 1);
  r1.value = 'BẢNG TỔNG HỢP ĐỊNH MỨC GIỜ DẠY GIÁO VIÊN — TRƯỜNG TH&THCS NGUYỄN ĐÌNH ANH';
  r1.fill = solidFill('FF1E3A8A');
  r1.font = { name: FONT_FAMILY, size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
  r1.alignment = { horizontal: 'center', vertical: 'middle' };

  ws.mergeCells(2, 1, 2, totalCols);
  ws.getRow(2).height = 19;
  const r2 = ws.getCell(2, 1);
  r2.value = `${config.semester} — Năm học ${config.schoolYear} (${config.effectiveDate})`;
  r2.fill = solidFill('FFEFF6FF');
  r2.font = { name: FONT_FAMILY, size: 9.5, italic: true, color: { argb: 'FF1E3A8A' } };
  r2.alignment = { horizontal: 'center', vertical: 'middle' };

  ws.getRow(3).height = 8;

  const headers = [
    'Mã GV',
    'Họ và tên',
    'Tên ngắn',
    'Chuyên môn',
    'Chức vụ / Kiêm nhiệm',
    'ĐM chuẩn',
    'Giảm trừ',
    'ĐM thực tế',
    'Tiết TKB',
    'Quy đổi tiết',
    'Tổng tính ĐM',
    'Chênh lệch',
    'Trạng thái',
  ];

  ws.getRow(4).height = 26;
  headers.forEach((h, i) => {
    const col = i + 1;
    const cell = ws.getCell(4, col);
    cell.value = h;
    cell.fill = solidFill('FFE2E8F0');
    cell.font = { name: FONT_FAMILY, size: 9.5, bold: true, color: { argb: 'FF0F172A' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = {
      top: BORDER_MED_HEADER,
      bottom: BORDER_MED_HEADER,
      left: col === 1 ? BORDER_MED_HEADER : BORDER_THIN_SLATE,
      right: col === totalCols ? BORDER_MED_HEADER : BORDER_THIN_SLATE,
    };
  });

  let curRow = 5;
  let sumBase = 0;
  let sumRed = 0;
  let sumEff = 0;
  let sumTeach = 0;
  let sumExtra = 0;
  let sumAssigned = 0;

  quotas.forEach((q, idx) => {
    const r = curRow++;
    ws.getRow(r).height = 22;
    const rowBg = idx % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF';

    sumBase += q.baseQuota;
    sumRed += q.totalReduction;
    sumEff += q.effectiveQuota;
    sumTeach += q.teachingPeriods;
    sumExtra += q.extraPeriods;
    sumAssigned += q.assignedPeriods;

    const statusLabel =
      q.status === 'over'
        ? `Vượt +${q.diff} tiết`
        : q.status === 'under'
          ? `Thiếu ${Math.abs(q.diff)} tiết`
          : 'Cân bằng';

    const vals: (string | number)[] = [
      q.teacher.id,
      q.teacher.fullName,
      q.teacher.shortName,
      q.teacher.department,
      formatRoleSummary(q.teacher),
      q.baseQuota,
      q.totalReduction,
      q.effectiveQuota,
      q.teachingPeriods,
      q.extraPeriods > 0 ? `+${q.extraPeriods} (${formatExtraDutiesSummary(q.teacher)})` : 0,
      q.assignedPeriods,
      q.diff,
      statusLabel,
    ];

    vals.forEach((val, i) => {
      const col = i + 1;
      const cell = ws.getCell(r, col);
      cell.value = val;
      cell.fill = solidFill(rowBg);
      cell.font = {
        name: FONT_FAMILY,
        size: 9.5,
        bold: col === 1 || col === 11,
        color: { argb: 'FF0F172A' },
      };
      cell.alignment = {
        horizontal: col === 2 || col === 5 || col === 10 ? 'left' : 'center',
        vertical: 'middle',
        wrapText: col === 5 || col === 10,
      };
      cell.border = {
        top: BORDER_THIN_GRID,
        bottom: BORDER_THIN_GRID,
        left: col === 1 ? BORDER_MED_HEADER : BORDER_THIN_GRID,
        right: col === totalCols ? BORDER_MED_HEADER : BORDER_THIN_GRID,
      };

      if (col === 12 || col === 13) {
        if (q.status === 'over') {
          cell.fill = solidFill('FFFEE2E2');
          cell.font = { name: FONT_FAMILY, size: 9.5, bold: true, color: { argb: 'FF991B1B' } };
        } else if (q.status === 'under') {
          cell.fill = solidFill('FFFEF3C7');
          cell.font = { name: FONT_FAMILY, size: 9.5, bold: true, color: { argb: 'FF92400E' } };
        } else {
          cell.fill = solidFill('FFDCFCE7');
          cell.font = { name: FONT_FAMILY, size: 9.5, bold: true, color: { argb: 'FF166534' } };
        }
      }
    });
  });

  // Summary Total Row
  const totRow = curRow;
  ws.getRow(totRow).height = 24;
  const totalDiff = sumAssigned - sumEff;
  const totVals: (string | number)[] = [
    '',
    `TỔNG CỘNG (${quotas.length} giáo viên)`,
    '',
    '',
    '',
    sumBase,
    sumRed,
    sumEff,
    sumTeach,
    sumExtra > 0 ? `+${sumExtra}` : 0,
    sumAssigned,
    totalDiff,
    totalDiff > 0
      ? `Tổng vượt +${totalDiff}`
      : totalDiff < 0
        ? `Tổng thiếu ${Math.abs(totalDiff)}`
        : 'Cân bằng',
  ];
  totVals.forEach((val, i) => {
    const col = i + 1;
    const cell = ws.getCell(totRow, col);
    cell.value = val;
    cell.fill = solidFill('FFE2E8F0');
    cell.font = { name: FONT_FAMILY, size: 9.5, bold: true, color: { argb: 'FF0F172A' } };
    cell.alignment = {
      horizontal: col === 2 ? 'left' : 'center',
      vertical: 'middle',
    };
    cell.border = {
      top: BORDER_MED_HEADER,
      bottom: BORDER_MED_HEADER,
      left: col === 1 ? BORDER_MED_HEADER : BORDER_THIN_SLATE,
      right: col === totalCols ? BORDER_MED_HEADER : BORDER_THIN_SLATE,
    };
  });
}

/**
 * Styled Teaching Assignments Sheet (PhanCong_GiangDay)
 * Grouped by teacher (1 row per teacher) with 8 official columns and A4 landscape print setup.
 */
function addTeachingAssignmentsSheet(
  wb: ExcelJS.Workbook,
  classes: ClassRoom[],
  teachers: Teacher[],
  assignments: TeachingAssignment[],
  config: ScheduleConfig
): void {
  const totalCols = 8;
  const ws = wb.addWorksheet('PhanCong_GiangDay', {
    views: [{ state: 'frozen', ySplit: 4, showGridLines: true }],
    pageSetup: {
      paperSize: 9,
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.3, right: 0.3, top: 0.35, bottom: 0.35, header: 0.15, footer: 0.15 },
    },
  });

  const colWidths = [6, 11, 24, 16, 46, 24, 28, 24];
  colWidths.forEach((w, idx) => {
    ws.getColumn(idx + 1).width = w;
  });

  ws.mergeCells(1, 1, 1, totalCols);
  ws.getRow(1).height = 24;
  const r1 = ws.getCell(1, 1);
  r1.value = 'BẢNG PHÂN CÔNG GIẢNG DẠY — TRƯỜNG TH&THCS NGUYỄN ĐÌNH ANH';
  r1.fill = solidFill('FF1E3A8A');
  r1.font = { name: FONT_FAMILY, size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
  r1.alignment = { horizontal: 'center', vertical: 'middle' };

  ws.mergeCells(2, 1, 2, totalCols);
  ws.getRow(2).height = 19;
  const r2 = ws.getCell(2, 1);
  r2.value = `${config.semester} — Năm học ${config.schoolYear} (${config.effectiveDate})`;
  r2.fill = solidFill('FFEFF6FF');
  r2.font = { name: FONT_FAMILY, size: 9.5, italic: true, color: { argb: 'FF1E3A8A' } };
  r2.alignment = { horizontal: 'center', vertical: 'middle' };

  ws.getRow(3).height = 8;

  const headers = [
    'STT',
    'Mã GV',
    'Họ và tên GV',
    'Chuyên môn',
    'Phân công công tác',
    'Bồi dưỡng - Phụ đạo',
    'Kiêm nhiệm - Chủ nhiệm',
    'Ghi chú',
  ];

  ws.getRow(4).height = 26;
  headers.forEach((h, i) => {
    const col = i + 1;
    const cell = ws.getCell(4, col);
    cell.value = h;
    cell.fill = solidFill('FFE2E8F0');
    cell.font = { name: FONT_FAMILY, size: 9.5, bold: true, color: { argb: 'FF0F172A' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = {
      top: BORDER_MED_HEADER,
      bottom: BORDER_MED_HEADER,
      left: col === 1 ? BORDER_MED_HEADER : BORDER_THIN_SLATE,
      right: col === totalCols ? BORDER_MED_HEADER : BORDER_THIN_SLATE,
    };
  });

  const classOrder = new Map(classes.map((c, idx) => [c.id, idx]));
  const subjectOrder = new Map<string, number>(SUBJECT_LIST.map((s, idx) => [s, idx]));

  const activeByTeacher = new Map<string, TeachingAssignment[]>();
  assignments.forEach((a) => {
    if (!isAssignmentActive(a)) return;
    const list = activeByTeacher.get(a.teacherId);
    if (list) {
      list.push(a);
    } else {
      activeByTeacher.set(a.teacherId, [a]);
    }
  });

  const estimateLines = (text: string, charsPerLine: number): number => {
    if (!text) return 1;
    return text
      .split('\n')
      .reduce((sum, seg) => sum + Math.max(1, Math.ceil(seg.length / charsPerLine)), 0);
  };

  let curRow = 5;
  let totalActiveAssignments = 0;
  let totalActivePeriods = 0;
  let teachersWithExtraDuties = 0;
  let teachersWithConcurrentRoles = 0;

  teachers.forEach((teacher, idx) => {
    const r = curRow++;
    const rowBg = idx % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF';
    const deptLower = teacher.department.trim().toLowerCase();

    const teacherAssignments = [...(activeByTeacher.get(teacher.id) ?? [])].sort((a, b) => {
      const aIsDept = a.subject.trim().toLowerCase() === deptLower ? 0 : 1;
      const bIsDept = b.subject.trim().toLowerCase() === deptLower ? 0 : 1;
      if (aIsDept !== bIsDept) return aIsDept - bIsDept;

      const sa = subjectOrder.get(a.subject) ?? 9999;
      const sb = subjectOrder.get(b.subject) ?? 9999;
      if (sa !== sb) return sa - sb;
      if (a.subject !== b.subject) return a.subject.localeCompare(b.subject, 'vi');

      const ca = classOrder.get(a.classId) ?? 9999;
      const cb = classOrder.get(b.classId) ?? 9999;
      if (ca !== cb) return ca - cb;
      return a.classId.localeCompare(b.classId, 'vi');
    });

    totalActiveAssignments += teacherAssignments.length;
    totalActivePeriods += teacherAssignments.reduce((sum, a) => sum + a.periodsPerWeek, 0);

    const assignmentsText = teacherAssignments
      .map((a) => `${a.subject} ${a.classId}`)
      .join(', ');

    const uniqueExtraDuties = Array.from(new Set(teacher.extraDuties ?? []));
    const extraDutiesText = uniqueExtraDuties
      .map((d) => EXTRA_DUTY_META[d]?.label ?? d)
      .join(', ');
    if (uniqueExtraDuties.length > 0) teachersWithExtraDuties++;

    const roleParts: string[] = [];
    if (teacher.baseRole !== 'teacher') {
      roleParts.push(BASE_ROLE_META[teacher.baseRole].label);
    }
    const homeroomClass = teacher.homeroomClassId;
    const uniqueRoles = Array.from(new Set(teacher.roles ?? []));
    uniqueRoles.forEach((role) => {
      if (role === 'homeroom') {
        roleParts.push(
          homeroomClass ? `GVCN ${homeroomClass}` : CONCURRENT_ROLE_META.homeroom.label
        );
      } else {
        roleParts.push(CONCURRENT_ROLE_META[role]?.label ?? role);
      }
    });
    const concurrentRolesText = roleParts.join(', ');
    if (roleParts.length > 0) teachersWithConcurrentRoles++;

    const noteText = (teacher.note ?? '').trim();

    const maxLines = Math.max(
      1,
      estimateLines(assignmentsText, 42),
      estimateLines(extraDutiesText, 21),
      estimateLines(concurrentRolesText, 25),
      estimateLines(noteText, 21)
    );
    ws.getRow(r).height = Math.max(22, maxLines * 15 + 7);

    const vals: (string | number)[] = [
      idx + 1,
      teacher.id,
      teacher.fullName,
      teacher.department,
      assignmentsText,
      extraDutiesText,
      concurrentRolesText,
      noteText,
    ];

    vals.forEach((val, i) => {
      const col = i + 1;
      const cell = ws.getCell(r, col);
      cell.value = val;
      cell.fill = solidFill(rowBg);
      cell.font = {
        name: FONT_FAMILY,
        size: 9.5,
        bold: col === 2 || col === 3,
        color: { argb: 'FF0F172A' },
      };
      cell.alignment = {
        horizontal: col === 1 || col === 2 || col === 4 ? 'center' : 'left',
        vertical: 'middle',
        wrapText: col >= 4,
      };
      cell.border = {
        top: BORDER_THIN_GRID,
        bottom: BORDER_THIN_GRID,
        left: col === 1 ? BORDER_MED_HEADER : BORDER_THIN_GRID,
        right: col === totalCols ? BORDER_MED_HEADER : BORDER_THIN_GRID,
      };
    });
  });

  // Summary Total Row
  const totRow = curRow;
  ws.getRow(totRow).height = 24;
  const totVals: (string | number)[] = [
    '',
    '',
    `TỔNG CỘNG: ${teachers.length} giáo viên`,
    `${classes.length} lớp`,
    `${totalActiveAssignments} phân công (${totalActivePeriods} tiết/tuần)`,
    teachersWithExtraDuties > 0 ? `${teachersWithExtraDuties} GV` : '',
    teachersWithConcurrentRoles > 0 ? `${teachersWithConcurrentRoles} GV` : '',
    '',
  ];

  totVals.forEach((val, i) => {
    const col = i + 1;
    const cell = ws.getCell(totRow, col);
    cell.value = val;
    cell.fill = solidFill('FFE2E8F0');
    cell.font = { name: FONT_FAMILY, size: 9.5, bold: true, color: { argb: 'FF0F172A' } };
    cell.alignment = {
      horizontal: col === 3 || col === 5 ? 'left' : 'center',
      vertical: 'middle',
      wrapText: true,
    };
    cell.border = {
      top: BORDER_MED_HEADER,
      bottom: BORDER_MED_HEADER,
      left: col === 1 ? BORDER_MED_HEADER : BORDER_THIN_SLATE,
      right: col === totalCols ? BORDER_MED_HEADER : BORDER_THIN_SLATE,
    };
  });
}

/**
 * Builds the complete styled ExcelJS Workbook (exported separately so automated tests
 * can inspect cell colors, fills, borders, merges, and richText directly).
 */
export function buildTimetableWorkbook(
  classes: ClassRoom[],
  teachers: Teacher[],
  assignments: TeachingAssignment[],
  slots: TimetableSlot[],
  config: ScheduleConfig
): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Hệ thống Xếp Thời Khóa Biểu — TH&THCS Nguyễn Đình Anh';
  wb.created = new Date();

  const teacherMap = new Map(teachers.map((t) => [t.id, t]));

  // Sheet 1: Official School Template (Sáng + Chiều, exact visual twin of screen)
  addOfficialMasterTemplateSheet(wb, classes, teachers, teacherMap, slots, config);

  const group69 = classes.filter((c) => c.grade === 6 || c.grade === 9);
  const group78 = classes.filter((c) => c.grade === 7 || c.grade === 8);

  if (group69.length > 0) {
    addSessionGroupSheet(
      wb,
      'TKB_Sang_K6_K9',
      'morning',
      'THỜI KHÓA BIỂU KHỐI 6 & KHỐI 9',
      group69,
      teachers,
      teacherMap,
      slots,
      config
    );
    addSessionGroupSheet(
      wb,
      'TKB_Chieu_K6_K9',
      'afternoon',
      'THỜI KHÓA BIỂU KHỐI 6 & KHỐI 9',
      group69,
      teachers,
      teacherMap,
      slots,
      config
    );
  }

  if (group78.length > 0) {
    addSessionGroupSheet(
      wb,
      'TKB_Sang_K7_K8',
      'morning',
      'THỜI KHÓA BIỂU KHỐI 7 & KHỐI 8',
      group78,
      teachers,
      teacherMap,
      slots,
      config
    );
    addSessionGroupSheet(
      wb,
      'TKB_Chieu_K7_K8',
      'afternoon',
      'THỜI KHÓA BIỂU KHỐI 7 & KHỐI 8',
      group78,
      teachers,
      teacherMap,
      slots,
      config
    );
  }

  // Per-class student handouts sheet
  if (classes.length > 0) {
    addStudentPerClassSheet(wb, classes, teachers, teacherMap, slots, config);
  }

  // Per-teacher schedules sheet
  addTeacherTimetablesSheet(wb, teachers, slots, config);

  // Quota report sheet
  addQuotaReportSheet(wb, teachers, assignments, config);

  // Teaching assignments sheet
  addTeachingAssignmentsSheet(wb, classes, teachers, assignments, config);

  return wb;
}

async function triggerExcelDownload(wb: ExcelJS.Workbook, fileName: string): Promise<void> {
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/**
 * Exports complete styled school timetable workbook (.xlsx) matching the on-screen
 * layout, subject colors, rich text, and borders:
 * - TKB_MauChuan (exact official Sáng + Chiều template with GVCN & Thứ 7 rows)
 * - TKB_Sang_K6_K9 & TKB_Chieu_K6_K9
 * - TKB_Sang_K7_K8 & TKB_Chieu_K7_K8
 * - TKB_TungLop_HS (per-class student handout cards)
 * - TKB_TungGiaoVien (split into Buổi Sáng & Buổi Chiều with subject colors)
 * - Bang_DinhMuc_GioDay (color-coded quota report)
 */
export async function exportTimetableToExcel(
  classes: ClassRoom[],
  teachers: Teacher[],
  assignments: TeachingAssignment[],
  slots: TimetableSlot[],
  config: ScheduleConfig
): Promise<void> {
  const wb = buildTimetableWorkbook(classes, teachers, assignments, slots, config);
  const safeYear = config.schoolYear.replace(/\s+/g, '');
  await triggerExcelDownload(wb, `TKB_TH_THCS_NguyenDinhAnh_${safeYear}.xlsx`);
}

/**
 * Exports a dedicated Teaching Assignments Excel workbook (.xlsx) containing:
 * - Sheet 1 (PhanCong_GiangDay): Color-coded, print-ready school assignment report with totals
 * - Sheet 2 (PhanCong): Clean data table with exact column headers for seamless round-trip re-import
 */
export async function exportAssignmentsToExcel(
  classes: ClassRoom[],
  teachers: Teacher[],
  assignments: TeachingAssignment[],
  config: ScheduleConfig
): Promise<void> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Hệ thống Xếp Thời Khóa Biểu — TH&THCS Nguyễn Đình Anh';
  wb.created = new Date();

  addTeachingAssignmentsSheet(wb, classes, teachers, assignments, config);

  const teacherMap = new Map(teachers.map((t) => [t.id, t]));
  styleSimpleDataTableSheet(
    wb,
    'PhanCong',
    ['MaPC', 'MaGV', 'HoTenGV', 'MonHoc', 'Lop', 'SoTietTuan', 'TietDoi', 'HoatDong'],
    assignments.map((a) => [
      a.id,
      a.teacherId,
      teacherMap.get(a.teacherId)?.fullName ?? '',
      a.subject,
      a.classId,
      a.periodsPerWeek,
      a.allowDoublePeriod ? 'Co' : 'Khong',
      isAssignmentActive(a) ? 'Co' : 'Khong',
    ]),
    [10, 10, 24, 14, 10, 12, 10, 12]
  );

  const safeYear = config.schoolYear.replace(/\s+/g, '');
  await triggerExcelDownload(wb, `PhanCongGiangDay_TH_THCS_NguyenDinhAnh_${safeYear}.xlsx`);
}

function styleSimpleDataTableSheet(
  wb: ExcelJS.Workbook,
  sheetName: string,
  headers: string[],
  rows: (string | number)[][],
  widths: number[]
): void {
  const ws = wb.addWorksheet(sheetName, {
    views: [{ state: 'frozen', ySplit: 1, showGridLines: true }],
  });
  widths.forEach((w, idx) => {
    ws.getColumn(idx + 1).width = w;
  });

  ws.getRow(1).height = 24;
  headers.forEach((h, i) => {
    const col = i + 1;
    const cell = ws.getCell(1, col);
    cell.value = h;
    cell.fill = solidFill('FF1E3A8A');
    cell.font = { name: FONT_FAMILY, size: 9.5, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = {
      top: BORDER_MED_HEADER,
      bottom: BORDER_MED_HEADER,
      left: col === 1 ? BORDER_MED_HEADER : BORDER_THIN_SLATE,
      right: col === headers.length ? BORDER_MED_HEADER : BORDER_THIN_SLATE,
    };
  });

  rows.forEach((rowVals, rIdx) => {
    const r = rIdx + 2;
    ws.getRow(r).height = 20;
    const bg = rIdx % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF';
    rowVals.forEach((val, cIdx) => {
      const col = cIdx + 1;
      const cell = ws.getCell(r, col);
      cell.value = val;
      cell.fill = solidFill(bg);
      cell.font = { name: FONT_FAMILY, size: 9.5, color: { argb: 'FF0F172A' } };
      cell.alignment = {
        horizontal: typeof val === 'number' || val === 'X' ? 'center' : 'left',
        vertical: 'middle',
      };
      cell.border = {
        top: BORDER_THIN_GRID,
        bottom: rIdx === rows.length - 1 ? BORDER_MED_HEADER : BORDER_THIN_GRID,
        left: col === 1 ? BORDER_MED_HEADER : BORDER_THIN_GRID,
        right: col === headers.length ? BORDER_MED_HEADER : BORDER_THIN_GRID,
      };
    });
  });
}

/**
 * Exports Input Data (Classes, Teachers, Assignments) to styled Excel (.xlsx)
 * while maintaining exact column headers for seamless round-trip import.
 */
export async function exportInputDataToExcel(
  classes: ClassRoom[],
  teachers: Teacher[],
  assignments: TeachingAssignment[]
): Promise<void> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Hệ thống Xếp Thời Khóa Biểu — TH&THCS Nguyễn Đình Anh';
  wb.created = new Date();

  // Sheet 1: Lop
  styleSimpleDataTableSheet(
    wb,
    'Lop',
    ['MaLop', 'TenLop', 'Khoi'],
    classes.map((c) => [c.id, c.name, c.grade]),
    [12, 12, 10]
  );

  // Sheet 2: GiaoVien
  styleSimpleDataTableSheet(
    wb,
    'GiaoVien',
    [
      'MaGV',
      'HoTen',
      'TenNgan',
      'TrinhDo',
      'ChuyenMon',
      'ChucVuChinh',
      'ToTruong',
      'ToPho',
      'GVCN_Lop',
      'ThuKyHD',
      'PhuTrachCNTT',
      'NuoiConDuoi12T',
      'BoiDuong',
      'PhuDao',
      'PhuTrachCLB',
      'DayTangCuong',
      'GhiChu',
      'TietBan',
      'SoBuoiToiDa',
    ],
    teachers.map((t) => [
      t.id,
      t.fullName,
      t.shortName,
      t.qualification ?? '',
      t.department,
      BASE_ROLE_META[t.baseRole].label,
      t.roles.includes('head_dept') ? 'X' : '',
      t.roles.includes('deputy_dept') ? 'X' : '',
      t.roles.includes('homeroom') ? t.homeroomClassId || 'X' : '',
      t.roles.includes('council_secretary') ? 'X' : '',
      t.roles.includes('it_coordinator') ? 'X' : '',
      t.roles.includes('nursing_infant') ? 'X' : '',
      (t.extraDuties ?? []).includes('enrichment') ? 'X' : '',
      (t.extraDuties ?? []).includes('tutoring') ? 'X' : '',
      (t.extraDuties ?? []).includes('club_advisor') ? 'X' : '',
      (t.extraDuties ?? []).includes('intensive_teaching') ? 'X' : '',
      t.note ?? '',
      t.unavailableSlots.join(','),
      t.maxSessionsPerWeek ?? '',
    ]),
    [10, 24, 14, 14, 14, 18, 10, 10, 12, 10, 14, 15, 11, 10, 13, 14, 24, 20, 13]
  );

  // Sheet 3: PhanCong
  const teacherMap = new Map(teachers.map((t) => [t.id, t]));
  styleSimpleDataTableSheet(
    wb,
    'PhanCong',
    ['MaPC', 'MaGV', 'HoTenGV', 'MonHoc', 'Lop', 'SoTietTuan', 'TietDoi', 'HoatDong'],
    assignments.map((a) => [
      a.id,
      a.teacherId,
      teacherMap.get(a.teacherId)?.fullName ?? '',
      a.subject,
      a.classId,
      a.periodsPerWeek,
      a.allowDoublePeriod ? 'Co' : 'Khong',
      isAssignmentActive(a) ? 'Co' : 'Khong',
    ]),
    [10, 10, 24, 14, 10, 12, 10, 12]
  );

  await triggerExcelDownload(wb, 'DuLieuDauVao_TKB_NguyenDinhAnh.xlsx');
}

export interface ImportedDataResult {
  classes?: ClassRoom[];
  teachers?: Teacher[];
  assignments?: TeachingAssignment[];
  summary: string[];
}

function normStr(val: unknown): string {
  return String(val ?? '').trim();
}

function isTruthyFlag(val: unknown): boolean {
  const s = normStr(val).toLowerCase();
  return s === 'x' || s === 'co' || s === 'có' || s === 'true' || s === '1' || s === 'yes';
}

function parseBaseRole(val: unknown): BaseRole {
  const s = normStr(val).toLowerCase();
  if (s.includes('phó') || s.includes('pho') || s === 'vice_principal') return 'vice_principal';
  if (s.includes('hiệu trưởng') || s.includes('hieu truong') || s === 'principal') return 'principal';
  if (
    s.includes('đội') ||
    s.includes('doi') ||
    s.includes('tpt') ||
    s === 'youth_union_leader'
  ) {
    return 'youth_union_leader';
  }
  return 'teacher';
}

/**
 * Parses an uploaded .xlsx or .csv file via SheetJS and extracts Classes, Teachers, and/or Assignments.
 */
export async function importInputDataFromFile(file: File): Promise<ImportedDataResult> {
  const buffer = await file.arrayBuffer();
  const wb = XLSX.read(buffer, { type: 'array' });

  const result: ImportedDataResult = { summary: [] };

  const parseClassesRows = (rows: Record<string, unknown>[]) => {
    const parsed: ClassRoom[] = [];
    for (const r of rows) {
      const name = normStr(r['TenLop'] ?? r['MaLop'] ?? r['Lop'] ?? r['Lớp']);
      if (!name) continue;
      const gradeNum = Number(r['Khoi'] ?? r['Khối'] ?? name.split('/')[0]);
      parsed.push({
        id: name,
        name,
        grade: Number.isFinite(gradeNum) && gradeNum > 0 ? gradeNum : 6,
      });
    }
    if (parsed.length > 0) {
      result.classes = parsed;
      result.summary.push(`Đã nhập ${parsed.length} lớp học`);
    }
  };

  const parseTeacherRows = (rows: Record<string, unknown>[]) => {
    const parsed: Teacher[] = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const id = normStr(r['MaGV'] ?? r['Mã GV']) || `GV${String(i + 1).padStart(2, '0')}`;
      const fullName = normStr(r['HoTen'] ?? r['Họ tên'] ?? r['Họ và tên']);
      if (!fullName) continue;
      const shortName =
        normStr(r['TenNgan'] ?? r['Tên ngắn'] ?? r['Tên ngắn trên TKB']) ||
        fullName.split(' ').slice(-1)[0];
      const qualification = normStr(r['TrinhDo'] ?? r['Trình độ']);
      const department = normStr(r['ChuyenMon'] ?? r['Chuyên môn']) || qualification || 'Toán';
      const note = normStr(r['GhiChu'] ?? r['Ghi chú']);
      const baseRole = parseBaseRole(r['ChucVuChinh'] ?? r['Chức vụ'] ?? r['Kiêm nhiệm / Chức vụ']);

      const roles: ConcurrentRole[] = [];
      if (isTruthyFlag(r['ToTruong'] ?? r['Tổ trưởng'])) roles.push('head_dept');
      if (isTruthyFlag(r['ToPho'] ?? r['Tổ phó'])) roles.push('deputy_dept');
      if (isTruthyFlag(r['ThuKyHD'] ?? r['TKHĐ'] ?? r['Thư ký hội đồng'])) {
        roles.push('council_secretary');
      }
      if (isTruthyFlag(r['PhuTrachCNTT'] ?? r['Phụ trách CNTT'] ?? r['PT CNTT'])) {
        roles.push('it_coordinator');
      }
      if (
        isTruthyFlag(
          r['NuoiConDuoi12T'] ??
            r['Nuôi con dưới 12 tháng'] ??
            r['Nuôi con <12T'] ??
            r['GV nữ nuôi con dưới 12 tháng tuổi']
        )
      ) {
        roles.push('nursing_infant');
      }

      const extraDuties: ExtraDuty[] = [];
      if (isTruthyFlag(r['BoiDuong'] ?? r['Bồi dưỡng'])) {
        extraDuties.push('enrichment');
      }
      if (isTruthyFlag(r['PhuDao'] ?? r['Phụ đạo'])) {
        extraDuties.push('tutoring');
      }
      if (
        isTruthyFlag(
          r['PhuTrachCLB'] ?? r['Phụ trách câu lạc bộ'] ?? r['Phụ trách CLB'] ?? r['PT CLB']
        )
      ) {
        extraDuties.push('club_advisor');
      }
      if (
        isTruthyFlag(
          r['DayTangCuong'] ?? r['Dạy tăng cường'] ?? r['Tăng cường'] ?? r['TangCuong']
        )
      ) {
        extraDuties.push('intensive_teaching');
      }

      const gvcnVal = normStr(r['GVCN_Lop'] ?? r['GVCN']);
      let homeroomClassId: string | undefined;
      if (gvcnVal && gvcnVal.toLowerCase() !== 'khong' && gvcnVal.toLowerCase() !== 'không') {
        roles.push('homeroom');
        if (!isTruthyFlag(gvcnVal)) {
          homeroomClassId = gvcnVal;
        }
      }

      const busyRaw = normStr(r['TietBan'] ?? r['Tiết bận']);
      const unavailableSlots = busyRaw
        ? busyRaw
            .split(/[,;\s]+/)
            .map((x) => x.trim())
            .filter((x) => /^\d-\d$/.test(x))
        : [];

      const maxSessRaw = Number(
        normStr(r['SoBuoiToiDa'] ?? r['Số buổi tối đa'] ?? r['SoBuoi'] ?? r['Số buổi']).replace(
          /[^\d]/g,
          ''
        )
      );
      const maxSessionsPerWeek =
        Number.isFinite(maxSessRaw) && maxSessRaw >= 4 && maxSessRaw <= 8
          ? maxSessRaw
          : undefined;

      parsed.push({
        id,
        fullName,
        shortName,
        qualification,
        department,
        baseRole,
        roles,
        extraDuties,
        homeroomClassId,
        note,
        unavailableSlots,
        maxSessionsPerWeek,
      });
    }
    if (parsed.length > 0) {
      result.teachers = parsed;
      result.summary.push(`Đã nhập ${parsed.length} giáo viên`);
    }
  };

  const parseAssignmentRows = (rows: Record<string, unknown>[]) => {
    const parsed: TeachingAssignment[] = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const teacherId = normStr(r['MaGV'] ?? r['Mã GV']);
      const subject = normStr(r['MonHoc'] ?? r['Môn học'] ?? r['Môn']);
      const classId = normStr(r['Lop'] ?? r['Lớp']);
      const periods = Number(r['SoTietTuan'] ?? r['Số tiết'] ?? r['SoTiet'] ?? 0);
      if (!teacherId || !subject || !classId || !Number.isFinite(periods) || periods <= 0) {
        continue;
      }
      const id = normStr(r['MaPC']) || `PC${String(i + 1).padStart(3, '0')}`;
      const allowDoublePeriod = isTruthyFlag(r['TietDoi'] ?? r['Tiết đôi']);
      const rawActive =
        r['HoatDong'] ?? r['Hoạt động'] ?? r['TrangThai'] ?? r['Trạng thái'];
      const isActive = normStr(rawActive) === '' ? true : isTruthyFlag(rawActive);
      parsed.push({
        id,
        teacherId,
        subject,
        classId,
        periodsPerWeek: Math.round(periods),
        allowDoublePeriod,
        isActive,
      });
    }
    if (parsed.length > 0) {
      result.assignments = parsed;
      result.summary.push(`Đã nhập ${parsed.length} dòng phân công giảng dạy`);
    }
  };

  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '' });
    if (rows.length === 0) continue;

    const lower = sheetName.toLowerCase();
    const keys = Object.keys(rows[0]);

    if (lower.includes('lop') || lower.includes('lớp') || keys.includes('TenLop') || keys.includes('MaLop')) {
      parseClassesRows(rows);
    } else if (
      lower.includes('giaovien') ||
      lower.includes('gv') ||
      keys.includes('HoTen') ||
      keys.includes('Họ tên')
    ) {
      parseTeacherRows(rows);
    } else if (
      lower.includes('phancong') ||
      lower.includes('pc') ||
      keys.includes('MonHoc') ||
      keys.includes('Môn học') ||
      keys.includes('SoTietTuan')
    ) {
      parseAssignmentRows(rows);
    }
  }

  return result;
}
