import { jsPDF } from 'jspdf';
import {
  AFTERNOON_PERIOD_META,
  ClassRoom,
  DAY_LABELS,
  findMergedGradeBlockedRuns,
  formatHomeroomShortUpper,
  getBlockedClassSlotLabel,
  getOrderedTemplateHalves,
  isBlockedClassSlot,
  isBlockedSchoolSlot,
  MORNING_PERIOD_META,
  ScheduleConfig,
  slotKey,
  Teacher,
  TimetableSlot,
} from '../types/schedule';
import { analyzeTeacherGaps } from '../engine/conflicts';
import { formatRoleSummary } from './quota';

export type PrintScope =
  | 'school_both'
  | 'school_morning'
  | 'school_afternoon'
  | 'teachers'
  | 'student_slips';

export type StudentCardsPerPage = 1 | 2 | 4;

export interface StudentSlipPrintOptions {
  /** 'ALL' for all classes or a specific classId (e.g. '6/1') */
  classId: string;
  /** 1 = full A4 poster, 2 = 2x A5 per A4, 4 = 4x slips per A4 for cutting */
  cardsPerPage: StudentCardsPerPage;
  showTeacherName: boolean;
  studentNote: string;
}

export const DEFAULT_STUDENT_NOTE =
  'Học sinh mang đầy đủ sách vở, đồng phục đúng quy định. Chiều Thứ 4 nghỉ học.';

interface HexColorPair {
  bg: string;
  text: string;
}

const SUBJECT_HEX_COLORS: Record<string, HexColorPair> = {
  'Chào Cờ': { bg: '#e0e7ff', text: '#1e1b4b' },
  'Toán': { bg: '#dbeafe', text: '#172554' },
  'Ngữ văn': { bg: '#ffe4e6', text: '#4c0519' },
  'Tiếng Anh': { bg: '#f3e8ff', text: '#3b0764' },
  'KHTN (L)': { bg: '#cffafe', text: '#083344' },
  'KHTN (H)': { bg: '#ccfbf1', text: '#042f2e' },
  'KHTN (S)': { bg: '#d1fae5', text: '#022c22' },
  'LS&ĐL (S)': { bg: '#fef3c7', text: '#451a03' },
  'LS&ĐL (Đ)': { bg: '#ffedd5', text: '#431407' },
  'GDCD': { bg: '#ecfccb', text: '#1a2e05' },
  'Tin học': { bg: '#e0f2fe', text: '#082f49' },
  'AI': { bg: '#ede9fe', text: '#2e1065' },
  'Công nghệ': { bg: '#e2e8f0', text: '#0f172a' },
  'GDTC': { bg: '#dcfce7', text: '#052e16' },
  'Âm nhạc': { bg: '#fae8ff', text: '#4a044e' },
  'Mĩ thuật': { bg: '#fce7f3', text: '#500724' },
  'HĐTN': { bg: '#fef9c3', text: '#422006' },
  'GDĐP': { bg: '#e7e5e4', text: '#1c1917' },
};

const FONT_STACK = '"Plus Jakarta Sans", "Segoe UI", Arial, sans-serif';
const PAGE_W = 2480; // ~212 DPI for 297mm A4 landscape
const PAGE_H = 1754; // ~212 DPI for 210mm A4 landscape
const MARGIN = 68;

function createPageCanvas(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = PAGE_W;
  canvas.height = PAGE_H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, PAGE_W, PAGE_H);
  return { canvas, ctx };
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(s + '…').width > maxWidth) {
    s = s.slice(0, -1);
  }
  return s + '…';
}

function drawCenteredText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  w: number,
  h: number,
  padX = 6
) {
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const safe = fitText(ctx, text, Math.max(10, w - padX * 2));
  ctx.fillText(safe, x + w / 2, y + h / 2);
}

function drawRectFill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string
) {
  ctx.fillStyle = fill;
  ctx.fillRect(x, y, w, h);
}

function drawLine(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: string,
  width: number
) {
  ctx.beginPath();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function renderOfficialSessionPage(
  session: 'morning' | 'afternoon',
  classes: ClassRoom[],
  teachers: Teacher[],
  slots: TimetableSlot[],
  config: ScheduleConfig,
  printInColor: boolean
): HTMLCanvasElement {
  const { canvas, ctx } = createPageCanvas();
  const numDays = config.includeSaturday ? 6 : 5;
  const sessionMeta = session === 'morning' ? MORNING_PERIOD_META : AFTERNOON_PERIOD_META;
  const isAfternoon = session === 'afternoon';
  const sessionTag = isAfternoon ? 'THỜI KHÓA BIỂU (CHIỀU)' : 'THỜI KHÓA BIỂU (SÁNG)';

  const halves = getOrderedTemplateHalves(classes, session);
  const hasTwoHalves = halves.right.length > 0;
  const orderedClasses = [...halves.left, ...halves.right];
  const rightStartIdx = halves.left.length;

  const teacherMap = new Map(teachers.map((t) => [t.id, t]));
  const homeroomByClassId = new Map<string, Teacher>();
  for (const t of teachers) {
    if (t.homeroomClassId) homeroomByClassId.set(t.homeroomClassId, t);
  }
  const slotMap = new Map<string, TimetableSlot>();
  for (const s of slots) {
    slotMap.set(`${s.classId}|${s.day}|${s.period}`, s);
  }

  const noWedPm = config.noWednesdayAfternoon ?? true;
  const hasAnyWedPmSlot =
    isAfternoon &&
    orderedClasses.some((cls) =>
      sessionMeta.some((meta) => slotMap.has(`${cls.id}|2|${meta.index}`))
    );
  const showMergedWedPm = isAfternoon && noWedPm && !hasAnyWedPmSlot;

  const tableX = MARGIN;
  const tableY = MARGIN;
  const tableW = PAGE_W - MARGIN * 2;
  const footerH = 44;
  const availTableH = PAGE_H - MARGIN * 2 - footerH;

  // Compact Thứ & Tiết columns matching the official template
  const colThuW = 54;
  const colTietW = 48;
  const classColW = (tableW - colThuW - colTietW) / Math.max(1, orderedClasses.length);

  const bannerH = 54;
  const headerH = 46;
  const gvcnH = 58;
  const satRows = !config.includeSaturday ? 4 : 0;
  const satRowH = satRows > 0 ? 34 : 0;
  const teachingRows = numDays * sessionMeta.length;
  const periodRowH = Math.floor(
    (availTableH - bannerH - headerH - gvcnH - satRows * satRowH) / Math.max(1, teachingRows)
  );
  const tableH = bannerH + headerH + teachingRows * periodRowH + gvcnH + satRows * satRowH;

  const colX = (cIdx: number) => tableX + colThuW + colTietW + cIdx * classColW;
  const splitX = hasTwoHalves ? colX(rightStartIdx) : -1;

  // 1. Top Banner Row (repeated over Left & Right halves)
  drawRectFill(
    ctx,
    tableX,
    tableY,
    colThuW + colTietW,
    bannerH,
    isAfternoon ? '#fffbeb' : '#eff6ff'
  );
  ctx.fillStyle = isAfternoon ? '#78350f' : '#1e3a8a';
  ctx.font = `700 20px ${FONT_STACK}`;
  drawCenteredText(
    ctx,
    isAfternoon ? 'CHIỀU' : 'SÁNG',
    tableX,
    tableY,
    colThuW + colTietW,
    bannerH,
    2
  );

  const drawHalfBanner = (startX: number, width: number) => {
    drawRectFill(ctx, startX, tableY, width, bannerH, '#ffffff');
    ctx.fillStyle = '#020617';
    ctx.font = `700 21px ${FONT_STACK}`;
    ctx.textBaseline = 'middle';

    ctx.textAlign = 'left';
    ctx.fillText('TRƯỜNG TH&THCS NGUYỄN ĐÌNH ANH', startX + 14, tableY + bannerH / 2);

    ctx.textAlign = 'center';
    ctx.fillText(sessionTag, startX + width / 2 + 12, tableY + bannerH / 2);

    ctx.textAlign = 'right';
    ctx.font = `600 19px ${FONT_STACK}`;
    ctx.fillText(config.effectiveDate, startX + width - 14, tableY + bannerH / 2);
  };

  drawHalfBanner(tableX + colThuW + colTietW, halves.left.length * classColW);
  if (hasTwoHalves) {
    drawHalfBanner(splitX, halves.right.length * classColW);
  }

  // 2. Column Header Row: Thứ | Tiết | Classes
  const hdrY = tableY + bannerH;
  drawRectFill(ctx, tableX, hdrY, tableW, headerH, '#f1f5f9');
  ctx.fillStyle = '#0f172a';
  ctx.font = `700 17px ${FONT_STACK}`;
  drawCenteredText(ctx, 'Thứ', tableX, hdrY, colThuW, headerH, 2);
  drawCenteredText(ctx, 'Tiết', tableX + colThuW, hdrY, colTietW, headerH, 2);

  ctx.font = `700 22px ${FONT_STACK}`;
  orderedClasses.forEach((cls, cIdx) => {
    drawCenteredText(ctx, cls.name, colX(cIdx), hdrY, classColW, headerH, 4);
  });

  // 3. Teaching Rows
  const sessionPeriodIndices = sessionMeta.map((m) => m.index);
  const mergedPdBoxes: {
    x: number;
    y: number;
    w: number;
    h: number;
    title: string;
    subtitle: string;
  }[] = [];

  let curY = hdrY + headerH;
  for (let day = 0; day < numDays; day++) {
    const dayStartY = curY;
    const dayH = sessionMeta.length * periodRowH;

    // Day merged cell (Thứ 2..7)
    drawRectFill(
      ctx,
      tableX,
      dayStartY,
      colThuW,
      dayH,
      isAfternoon ? '#fffbeb' : '#f8fafc'
    );
    ctx.fillStyle = '#0f172a';
    ctx.font = `700 24px ${FONT_STACK}`;
    drawCenteredText(ctx, String(day + 2), tableX, dayStartY, colThuW, dayH, 2);

    const isWedPmMerged = showMergedWedPm && day === 2;
    const mergedPdRuns = isWedPmMerged
      ? []
      : findMergedGradeBlockedRuns(
          orderedClasses,
          hasTwoHalves ? rightStartIdx : -1,
          day,
          sessionPeriodIndices,
          config,
          (cId, d, p) => slotMap.has(`${cId}|${d}|${p}`)
        );
    const pdCoveredCols = new Set<number>();
    for (const run of mergedPdRuns) {
      for (let c = run.startIdx; c <= run.endIdx; c++) pdCoveredCols.add(c);
      mergedPdBoxes.push({
        x: colX(run.startIdx),
        y: dayStartY,
        w: (run.endIdx - run.startIdx + 1) * classColW,
        h: dayH,
        title: run.title,
        subtitle: run.subtitle,
      });
    }

    for (let idx = 0; idx < sessionMeta.length; idx++) {
      const meta = sessionMeta[idx];
      const rowY = dayStartY + idx * periodRowH;
      const period = meta.index;

      // Tiết number cell
      drawRectFill(ctx, tableX + colThuW, rowY, colTietW, periodRowH, '#f8fafc');
      ctx.fillStyle = '#334155';
      ctx.font = `600 20px ${FONT_STACK}`;
      drawCenteredText(ctx, String(meta.sessionPeriod), tableX + colThuW, rowY, colTietW, periodRowH, 2);

      if (!isWedPmMerged) {
        orderedClasses.forEach((cls, cIdx) => {
          if (pdCoveredCols.has(cIdx)) return;
          const cx = colX(cIdx);
          const s = slotMap.get(`${cls.id}|${day}|${period}`);
          const t = s?.teacherId ? teacherMap.get(s.teacherId) : undefined;
          const isBlocked = isBlockedClassSlot(day, period, cls.grade, config);
          const isGradeBlockedFri = isBlocked && !isBlockedSchoolSlot(day, period, config);
          const blockedLabel = getBlockedClassSlotLabel(day, period, cls.grade, config);
          const colors = s ? SUBJECT_HEX_COLORS[s.subject] : undefined;

          const bgHex =
            s && printInColor && colors
              ? colors.bg
              : !s && isBlocked
                ? isGradeBlockedFri && printInColor
                  ? '#fffbeb'
                  : '#f1f5f9'
                : '#ffffff';
          drawRectFill(ctx, cx, rowY, classColW, periodRowH, bgHex);

          if (s) {
            if (s.isFlagSalute) {
              ctx.fillStyle = printInColor ? '#1e1b4b' : '#0f172a';
              ctx.font = `700 21px ${FONT_STACK}`;
              drawCenteredText(ctx, 'Chào Cờ', cx, rowY, classColW, periodRowH, 6);
            } else {
              ctx.fillStyle = printInColor && colors ? colors.text : '#020617';
              ctx.font = `700 20px ${FONT_STACK}`;
              drawCenteredText(
                ctx,
                s.subject,
                cx,
                rowY + 2,
                classColW,
                periodRowH * 0.56,
                6
              );

              ctx.fillStyle = '#334155';
              ctx.font = `500 17px ${FONT_STACK}`;
              drawCenteredText(
                ctx,
                t?.shortName ?? s.teacherId ?? '',
                cx,
                rowY + periodRowH * 0.5,
                classColW,
                periodRowH * 0.46,
                6
              );
            }
          } else if (isBlocked) {
            ctx.fillStyle = isGradeBlockedFri ? '#92400e' : '#94a3b8';
            ctx.font = isGradeBlockedFri
              ? `italic 600 16px ${FONT_STACK}`
              : `italic 17px ${FONT_STACK}`;
            drawCenteredText(
              ctx,
              isGradeBlockedFri ? blockedLabel ?? 'PĐ/BD' : 'Nghỉ',
              cx,
              rowY,
              classColW,
              periodRowH,
              4
            );
          } else {
            ctx.fillStyle = '#94a3b8';
            ctx.font = `500 19px ${FONT_STACK}`;
            drawCenteredText(ctx, 'X', cx, rowY, classColW, periodRowH, 4);
          }
        });
      }

      // Thin row separator inside day
      if (idx < sessionMeta.length - 1) {
        drawLine(
          ctx,
          tableX + colThuW,
          rowY + periodRowH,
          isWedPmMerged ? tableX + colThuW + colTietW : tableX + tableW,
          rowY + periodRowH,
          '#94a3b8',
          1.2
        );
      }
    }

    if (isWedPmMerged) {
      const leftX = tableX + colThuW + colTietW;
      const leftW = halves.left.length * classColW;
      drawRectFill(ctx, leftX, dayStartY, leftW, dayH, '#f1f5f9');
      ctx.fillStyle = '#475569';
      ctx.font = `700 24px ${FONT_STACK}`;
      drawCenteredText(ctx, 'NGHỈ DẠY CHIỀU THỨ TƯ', leftX, dayStartY, leftW, dayH, 16);

      if (hasTwoHalves) {
        const rightW = halves.right.length * classColW;
        drawRectFill(ctx, splitX, dayStartY, rightW, dayH, '#f1f5f9');
        drawCenteredText(ctx, 'NGHỈ DẠY CHIỀU THỨ TƯ', splitX, dayStartY, rightW, dayH, 16);
      }
    }

    // Thick day bottom border
    drawLine(ctx, tableX, dayStartY + dayH, tableX + tableW, dayStartY + dayH, '#0f172a', 2.8);
    curY += dayH;
  }

  const daysEndY = curY;

  // 4. Saturday (Thứ 7) Banner Row when Saturday classes are OFF
  if (satRows > 0) {
    const satY = curY;
    const satH = satRows * satRowH;
    drawRectFill(ctx, tableX, satY, colThuW, satH, '#f8fafc');
    ctx.fillStyle = '#0f172a';
    ctx.font = `700 22px ${FONT_STACK}`;
    drawCenteredText(ctx, '7', tableX, satY, colThuW, satH, 2);

    for (let i = 0; i < satRows; i++) {
      const ry = satY + i * satRowH;
      drawRectFill(ctx, tableX + colThuW, ry, colTietW, satRowH, '#f8fafc');
      ctx.fillStyle = '#475569';
      ctx.font = `600 17px ${FONT_STACK}`;
      drawCenteredText(ctx, String(i + 1), tableX + colThuW, ry, colTietW, satRowH, 2);
      if (i < satRows - 1) {
        drawLine(
          ctx,
          tableX + colThuW,
          ry + satRowH,
          tableX + colThuW + colTietW,
          ry + satRowH,
          '#cbd5e1',
          1.2
        );
      }
    }

    const satMsg = 'BỒI DƯỠNG HỌC SINH GIỎI, SINH HOẠT CÁC CLB - CÁC HOẠT ĐỘNG KHÁC';
    const leftX = tableX + colThuW + colTietW;
    const leftW = halves.left.length * classColW;
    drawRectFill(ctx, leftX, satY, leftW, satH, '#ffffff');
    ctx.fillStyle = '#020617';
    ctx.font = `700 20px ${FONT_STACK}`;
    drawCenteredText(ctx, satMsg, leftX, satY, leftW, satH, 16);

    if (hasTwoHalves) {
      const rightW = halves.right.length * classColW;
      drawRectFill(ctx, splitX, satY, rightW, satH, '#ffffff');
      drawCenteredText(ctx, satMsg, splitX, satY, rightW, satH, 16);
    }

    drawLine(ctx, tableX, satY + satH, tableX + tableW, satY + satH, '#0f172a', 2.8);
    curY += satH;
  }

  // 5. Official GVCN Row at the very bottom of both Morning & Afternoon pages
  const gvcnY = curY;
  drawRectFill(
    ctx,
    tableX,
    gvcnY,
    colThuW + colTietW,
    gvcnH,
    printInColor ? (isAfternoon ? '#fef3c7' : '#dbeafe') : '#e2e8f0'
  );
  drawRectFill(
    ctx,
    tableX + colThuW + colTietW,
    gvcnY,
    tableW - colThuW - colTietW,
    gvcnH,
    printInColor ? (isAfternoon ? '#fffbeb' : '#eff6ff') : '#f1f5f9'
  );
  ctx.fillStyle = printInColor ? (isAfternoon ? '#451a03' : '#172554') : '#020617';
  ctx.font = `800 19px ${FONT_STACK}`;
  drawCenteredText(ctx, 'GVCN', tableX, gvcnY, colThuW + colTietW, gvcnH, 2);

  orderedClasses.forEach((cls, cIdx) => {
    const hr = homeroomByClassId.get(cls.id);
    const cx = colX(cIdx);
    ctx.fillStyle = '#475569';
    ctx.font = `700 14px ${FONT_STACK}`;
    drawCenteredText(ctx, `Lớp ${cls.name}`, cx, gvcnY + 2, classColW, gvcnH * 0.38, 4);

    ctx.fillStyle = '#020617';
    ctx.font = `700 16px ${FONT_STACK}`;
    drawCenteredText(
      ctx,
      hr ? hr.fullName : '—',
      cx,
      gvcnY + gvcnH * 0.38,
      classColW,
      gvcnH * 0.58,
      4
    );
  });
  curY += gvcnH;

  // 6. Vertical Grid Lines + Outer Frame
  // Horizontal header separators
  drawLine(ctx, tableX, hdrY, tableX + tableW, hdrY, '#0f172a', 2.8);
  drawLine(ctx, tableX, hdrY + headerH, tableX + tableW, hdrY + headerH, '#0f172a', 2.8);

  // Vertical line between Thứ and Tiết (starts below banner, stops at top of merged GVCN cell)
  drawLine(ctx, tableX + colThuW, hdrY, tableX + colThuW, gvcnY, '#334155', 1.5);
  // Vertical line after Tiết
  drawLine(ctx, tableX + colThuW + colTietW, tableY, tableX + colThuW + colTietW, tableY + tableH, '#0f172a', 2.6);

  // Vertical class column dividers (skipping merged Wed PM and Sat banner, restoring on bottom GVCN row)
  for (let cIdx = 1; cIdx < orderedClasses.length; cIdx++) {
    const x = colX(cIdx);
    const isSplit = hasTwoHalves && cIdx === rightStartIdx;
    if (isSplit) {
      drawLine(ctx, x, tableY, x, tableY + tableH, '#020617', 4.0);
    } else {
      if (showMergedWedPm && numDays > 2) {
        const wedTop = hdrY + headerH + 2 * sessionMeta.length * periodRowH;
        const wedBot = wedTop + sessionMeta.length * periodRowH;
        drawLine(ctx, x, hdrY, x, wedTop, '#64748b', 1.2);
        drawLine(ctx, x, wedBot, x, daysEndY, '#64748b', 1.2);
      } else {
        drawLine(ctx, x, hdrY, x, daysEndY, '#64748b', 1.2);
      }
      // Vertical divider inside the bottom GVCN row
      drawLine(ctx, x, gvcnY, x, gvcnY + gvcnH, '#64748b', 1.2);
    }
  }

  // Paint merged PĐ/BD framed boxes cleanly on top of internal grid lines
  for (const box of mergedPdBoxes) {
    drawRectFill(ctx, box.x + 1, box.y + 1, box.w - 2, box.h - 2, printInColor ? '#fffbeb' : '#f8fafc');
    const pad = 10;
    drawRectFill(
      ctx,
      box.x + pad,
      box.y + pad,
      box.w - pad * 2,
      box.h - pad * 2,
      printInColor ? '#fef3c7' : '#f1f5f9'
    );
    ctx.strokeStyle = printInColor ? '#d97706' : '#475569';
    ctx.lineWidth = 3;
    ctx.strokeRect(box.x + pad, box.y + pad, box.w - pad * 2, box.h - pad * 2);

    ctx.fillStyle = printInColor ? '#78350f' : '#0f172a';
    ctx.font = `800 21px ${FONT_STACK}`;
    drawCenteredText(ctx, box.title, box.x + pad, box.y + pad, box.w - pad * 2, (box.h - pad * 2) * 0.62, 12);

    ctx.fillStyle = printInColor ? '#92400e' : '#475569';
    ctx.font = `italic 600 17px ${FONT_STACK}`;
    drawCenteredText(
      ctx,
      `(${box.subtitle})`,
      box.x + pad,
      box.y + pad + (box.h - pad * 2) * 0.5,
      box.w - pad * 2,
      (box.h - pad * 2) * 0.44,
      12
    );
  }

  // Re-stroke center split line & outer thick border so structural frame stays razor-sharp
  if (hasTwoHalves) {
    drawLine(ctx, splitX, tableY, splitX, tableY + tableH, '#020617', 4.0);
  }
  ctx.strokeStyle = '#020617';
  ctx.lineWidth = 3.5;
  ctx.strokeRect(tableX, tableY, tableW, tableH);

  // 7. Italic Footer Note
  ctx.fillStyle = '#0f172a';
  ctx.font = `italic 600 20px ${FONT_STACK}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(
    'Nếu có vướng mắc gì về TKB, xin vui lòng liên hệ BGH để được giải quyết.',
    tableX + 36,
    tableY + tableH + 14
  );

  return canvas;
}

function renderTeacherSlipsPage(
  pageTeachers: Teacher[],
  slots: TimetableSlot[],
  config: ScheduleConfig
): HTMLCanvasElement {
  const { canvas, ctx } = createPageCanvas();
  const numDays = config.includeSaturday ? 6 : 5;
  const cols = 2;
  const rows = 2;
  const gapX = 48;
  const gapY = 40;
  const cardW = (PAGE_W - MARGIN * 2 - gapX) / cols;
  const cardH = (PAGE_H - MARGIN * 2 - gapY) / rows;

  pageTeachers.forEach((t, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = MARGIN + col * (cardW + gapX);
    const y = MARGIN + row * (cardH + gapY);

    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 2;
    ctx.strokeRect(x, y, cardW, cardH);

    const gapInfo = analyzeTeacherGaps(t.id, slots, numDays, config.morningPeriods);
    const tSlotMap = new Map<string, TimetableSlot>();
    for (const s of slots) {
      if (s.teacherId === t.id && !s.isFlagSalute) {
        tSlotMap.set(slotKey(s.day, s.period), s);
      }
    }

    // Header
    const pad = 22;
    ctx.fillStyle = '#020617';
    ctx.font = `700 24px ${FONT_STACK}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(
      fitText(ctx, `${t.id} — ${t.fullName} (${t.shortName})`, cardW - 220),
      x + pad,
      y + 18
    );

    ctx.fillStyle = '#475569';
    ctx.font = `500 18px ${FONT_STACK}`;
    ctx.fillText(
      fitText(ctx, `${t.department} · ${formatRoleSummary(t)}`, cardW - 220),
      x + pad,
      y + 50
    );

    ctx.textAlign = 'right';
    ctx.fillStyle = '#1e293b';
    ctx.font = `600 18px ${FONT_STACK}`;
    ctx.fillText(`${gapInfo.totalPeriods} tiết/tuần`, x + cardW - pad, y + 20);
    ctx.fillText(`${gapInfo.totalGaps} lủng tiết · ${gapInfo.teachingSessions} buổi`, x + cardW - pad, y + 48);

    drawLine(ctx, x + pad, y + 82, x + cardW - pad, y + 82, '#cbd5e1', 1.5);

    const sessions: readonly [string, typeof MORNING_PERIOD_META][] = [
      ['Buổi Sáng (Tiết 1 – 4)', MORNING_PERIOD_META],
      ['Buổi Chiều (Tiết 1 – 4)', AFTERNOON_PERIOD_META],
    ];

    let curY = y + 96;
    const innerW = cardW - pad * 2;
    const tietW = 68;
    const dayW = (innerW - tietW) / numDays;
    const hdrH = 38;
    const rH = 54;

    sessions.forEach(([sessTitle, metaList]) => {
      ctx.fillStyle = '#1e293b';
      ctx.font = `700 19px ${FONT_STACK}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(sessTitle, x + pad, curY);
      curY += 28;

      const tX = x + pad;
      const tY = curY;

      drawRectFill(ctx, tX, tY, innerW, hdrH, '#f1f5f9');
      ctx.fillStyle = '#0f172a';
      ctx.font = `700 17px ${FONT_STACK}`;
      drawCenteredText(ctx, 'Tiết', tX, tY, tietW, hdrH, 2);
      for (let d = 0; d < numDays; d++) {
        drawCenteredText(ctx, DAY_LABELS[d], tX + tietW + d * dayW, tY, dayW, hdrH, 4);
      }

      metaList.forEach((meta, mIdx) => {
        const ry = tY + hdrH + mIdx * rH;
        drawRectFill(ctx, tX, ry, tietW, rH, '#f8fafc');
        ctx.fillStyle = '#334155';
        ctx.font = `600 18px ${FONT_STACK}`;
        drawCenteredText(ctx, String(meta.sessionPeriod), tX, ry, tietW, rH, 2);

        for (let d = 0; d < numDays; d++) {
          const cx = tX + tietW + d * dayW;
          const s = tSlotMap.get(slotKey(d, meta.index));
          const isBusy = t.unavailableSlots.includes(slotKey(d, meta.index));
          const isBlocked = isBlockedSchoolSlot(d, meta.index, config);

          if (!s && isBlocked) {
            drawRectFill(ctx, cx, ry, dayW, rH, '#f1f5f9');
          }

          if (s) {
            ctx.fillStyle = '#020617';
            ctx.font = `700 17px ${FONT_STACK}`;
            drawCenteredText(ctx, `${s.classId} (${s.subject})`, cx, ry, dayW, rH, 4);
          } else if (isBlocked) {
            ctx.fillStyle = '#94a3b8';
            ctx.font = `italic 16px ${FONT_STACK}`;
            drawCenteredText(ctx, 'Nghỉ', cx, ry, dayW, rH, 4);
          } else if (isBusy) {
            ctx.fillStyle = '#64748b';
            ctx.font = `italic 16px ${FONT_STACK}`;
            drawCenteredText(ctx, 'Bận', cx, ry, dayW, rH, 4);
          } else {
            ctx.fillStyle = '#cbd5e1';
            ctx.font = `500 17px ${FONT_STACK}`;
            drawCenteredText(ctx, '-', cx, ry, dayW, rH, 4);
          }
        }
      });

      const subH = hdrH + metaList.length * rH;
      // Grid lines
      for (let i = 0; i <= metaList.length; i++) {
        const ly = tY + hdrH + i * rH;
        drawLine(ctx, tX, ly, tX + innerW, ly, '#94a3b8', 1.2);
      }
      drawLine(ctx, tX + tietW, tY, tX + tietW, tY + subH, '#94a3b8', 1.2);
      for (let d = 1; d < numDays; d++) {
        const lx = tX + tietW + d * dayW;
        drawLine(ctx, lx, tY, lx, tY + subH, '#94a3b8', 1.2);
      }
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(tX, tY, innerW, subH);

      curY += subH + 18;
    });
  });

  return canvas;
}

function drawStudentSlipCard(
  ctx: CanvasRenderingContext2D,
  cls: ClassRoom,
  homeroomTeacher: Teacher | undefined,
  teacherMap: Map<string, Teacher>,
  slotMap: Map<string, TimetableSlot>,
  config: ScheduleConfig,
  printInColor: boolean,
  showTeacherName: boolean,
  studentNote: string,
  x: number,
  y: number,
  w: number,
  h: number,
  cardsPerPage: StudentCardsPerPage
) {
  const numDays = config.includeSaturday ? 6 : 5;
  const isCompact = cardsPerPage === 4;
  const isPoster = cardsPerPage === 1;
  const pad = isPoster ? 38 : isCompact ? 18 : 26;

  // Card outer frame
  drawRectFill(ctx, x, y, w, h, '#ffffff');
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = isPoster ? 3 : 2;
  ctx.strokeRect(x, y, w, h);

  // Header band
  const headerH = isPoster ? 148 : isCompact ? 96 : 126;
  drawRectFill(ctx, x + 2, y + 2, w - 4, headerH - 2, printInColor ? '#eff6ff' : '#f8fafc');
  drawLine(ctx, x, y + headerH, x + w, y + headerH, '#0f172a', isPoster ? 2.5 : 1.8);

  // School name (left) & Effective date (right)
  ctx.fillStyle = '#1e3a8a';
  ctx.font = `700 ${isPoster ? 26 : isCompact ? 16 : 20}px ${FONT_STACK}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('TRƯỜNG TH&THCS NGUYỄN ĐÌNH ANH', x + pad, y + (isPoster ? 18 : isCompact ? 10 : 14));

  ctx.fillStyle = '#334155';
  ctx.font = `600 ${isPoster ? 22 : isCompact ? 14 : 17}px ${FONT_STACK}`;
  ctx.textAlign = 'right';
  ctx.fillText(
    `${config.semester} · ${config.schoolYear} · ${config.effectiveDate}`,
    x + w - pad,
    y + (isPoster ? 20 : isCompact ? 11 : 15)
  );

  // Center Class Title
  ctx.fillStyle = '#020617';
  ctx.font = `800 ${isPoster ? 42 : isCompact ? 24 : 32}px ${FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.fillText(
    `THỜI KHÓA BIỂU LỚP ${cls.name.toUpperCase()}`,
    x + w / 2,
    y + (isPoster ? 56 : isCompact ? 34 : 46)
  );

  // Sub-line: GVCN + Class count
  const totalClassPeriods = Array.from(slotMap.keys()).filter((k) =>
    k.startsWith(`${cls.id}|`)
  ).length;
  const gvcnText = homeroomTeacher
    ? `GVCN: ${homeroomTeacher.fullName} (${homeroomTeacher.shortName})`
    : 'GVCN: Chưa phân công';
  ctx.fillStyle = '#1e293b';
  ctx.font = `600 ${isPoster ? 23 : isCompact ? 15 : 18}px ${FONT_STACK}`;
  ctx.fillText(
    `${gvcnText}   ·   Tổng: ${totalClassPeriods} tiết/tuần`,
    x + w / 2,
    y + (isPoster ? 108 : isCompact ? 67 : 88)
  );

  // Main timetable grid
  const noteH = studentNote.trim() ? (isPoster ? 52 : isCompact ? 32 : 42) : 14;
  const tableX = x + pad;
  const tableY = y + headerH + (isPoster ? 22 : isCompact ? 10 : 16);
  const tableW = w - pad * 2;
  const tableH = h - headerH - noteH - (isPoster ? 38 : isCompact ? 18 : 28);

  const colBuoiW = isPoster ? 120 : isCompact ? 68 : 88;
  const colTietW = isPoster ? 92 : isCompact ? 50 : 68;
  const dayColW = (tableW - colBuoiW - colTietW) / numDays;

  const colHdrH = isPoster ? 60 : isCompact ? 34 : 46;
  const dividerH = isPoster ? 16 : isCompact ? 8 : 12;
  const totalPeriodRows = MORNING_PERIOD_META.length + AFTERNOON_PERIOD_META.length; // 8
  const rowH = (tableH - colHdrH - dividerH) / totalPeriodRows;

  // Table header row
  drawRectFill(ctx, tableX, tableY, tableW, colHdrH, '#e2e8f0');
  ctx.fillStyle = '#0f172a';
  ctx.font = `700 ${isPoster ? 24 : isCompact ? 15 : 19}px ${FONT_STACK}`;
  drawCenteredText(ctx, 'Buổi', tableX, tableY, colBuoiW, colHdrH, 4);
  drawCenteredText(ctx, 'Tiết', tableX + colBuoiW, tableY, colTietW, colHdrH, 4);
  for (let d = 0; d < numDays; d++) {
    drawCenteredText(
      ctx,
      DAY_LABELS[d],
      tableX + colBuoiW + colTietW + d * dayColW,
      tableY,
      dayColW,
      colHdrH,
      4
    );
  }
  drawLine(ctx, tableX, tableY + colHdrH, tableX + tableW, tableY + colHdrH, '#0f172a', 2.2);

  const renderSessionBlock = (
    sessLabel: string,
    metaList: typeof MORNING_PERIOD_META,
    startY: number,
    isAfternoon: boolean
  ) => {
    const blockH = metaList.length * rowH;

    // Merged Buổi cell
    drawRectFill(
      ctx,
      tableX,
      startY,
      colBuoiW,
      blockH,
      isAfternoon ? '#fffbeb' : '#eff6ff'
    );
    ctx.fillStyle = isAfternoon ? '#92400e' : '#1e3a8a';
    ctx.font = `800 ${isPoster ? 25 : isCompact ? 15 : 19}px ${FONT_STACK}`;
    drawCenteredText(ctx, sessLabel, tableX, startY, colBuoiW, blockH, 4);

    const mergedPdDays = new Set<number>();
    for (let d = 0; d < numDays; d++) {
      const allGradeBlocked = metaList.every(
        (m) =>
          !slotMap.has(`${cls.id}|${d}|${m.index}`) &&
          isBlockedClassSlot(d, m.index, cls.grade, config) &&
          !isBlockedSchoolSlot(d, m.index, config)
      );
      if (allGradeBlocked) mergedPdDays.add(d);
    }

    metaList.forEach((meta, mIdx) => {
      const ry = startY + mIdx * rowH;

      // Tiết cell
      drawRectFill(ctx, tableX + colBuoiW, ry, colTietW, rowH, '#f8fafc');
      ctx.fillStyle = '#334155';
      ctx.font = `700 ${isPoster ? 23 : isCompact ? 15 : 18}px ${FONT_STACK}`;
      drawCenteredText(
        ctx,
        String(meta.sessionPeriod),
        tableX + colBuoiW,
        ry,
        colTietW,
        rowH,
        4
      );

      for (let d = 0; d < numDays; d++) {
        if (mergedPdDays.has(d)) continue;
        const cx = tableX + colBuoiW + colTietW + d * dayColW;
        const s = slotMap.get(`${cls.id}|${d}|${meta.index}`);
        const isBlocked = isBlockedClassSlot(d, meta.index, cls.grade, config);
        const isGradeBlockedFri = isBlocked && !isBlockedSchoolSlot(d, meta.index, config);
        const colors = s ? SUBJECT_HEX_COLORS[s.subject] : undefined;

        const bgHex =
          s && printInColor && colors
            ? colors.bg
            : !s && isBlocked
              ? isGradeBlockedFri && printInColor
                ? '#fffbeb'
                : '#f1f5f9'
              : '#ffffff';
        drawRectFill(ctx, cx, ry, dayColW, rowH, bgHex);

        if (s) {
          if (s.isFlagSalute) {
            ctx.fillStyle = printInColor ? '#1e1b4b' : '#0f172a';
            ctx.font = `700 ${isPoster ? 26 : isCompact ? 15 : 20}px ${FONT_STACK}`;
            drawCenteredText(ctx, 'Chào Cờ', cx, ry, dayColW, rowH, 6);
          } else {
            const t = s.teacherId ? teacherMap.get(s.teacherId) : undefined;
            ctx.fillStyle = printInColor && colors ? colors.text : '#020617';
            if (showTeacherName && t) {
              ctx.font = `700 ${isPoster ? 25 : isCompact ? 15 : 19}px ${FONT_STACK}`;
              drawCenteredText(ctx, s.subject, cx, ry + 2, dayColW, rowH * 0.56, 6);
              ctx.fillStyle = '#475569';
              ctx.font = `500 ${isPoster ? 19 : isCompact ? 12 : 15}px ${FONT_STACK}`;
              drawCenteredText(
                ctx,
                t.shortName,
                cx,
                ry + rowH * 0.52,
                dayColW,
                rowH * 0.44,
                6
              );
            } else {
              ctx.font = `700 ${isPoster ? 27 : isCompact ? 16 : 21}px ${FONT_STACK}`;
              drawCenteredText(ctx, s.subject, cx, ry, dayColW, rowH, 6);
            }
          }
        } else if (isBlocked) {
          ctx.fillStyle = isGradeBlockedFri ? '#92400e' : '#64748b';
          ctx.font = `italic 600 ${isPoster ? 20 : isCompact ? 12 : 15}px ${FONT_STACK}`;
          drawCenteredText(
            ctx,
            isGradeBlockedFri ? 'PĐ / BD HSG' : 'Nghỉ',
            cx,
            ry,
            dayColW,
            rowH,
            4
          );
        } else {
          ctx.fillStyle = '#cbd5e1';
          ctx.font = `500 ${isPoster ? 22 : isCompact ? 14 : 17}px ${FONT_STACK}`;
          drawCenteredText(ctx, '—', cx, ry, dayColW, rowH, 4);
        }
      }

      if (mIdx < metaList.length - 1) {
        drawLine(
          ctx,
          tableX + colBuoiW,
          ry + rowH,
          tableX + tableW,
          ry + rowH,
          '#94a3b8',
          1.2
        );
      }
    });

    // Paint merged vertical PĐ/BD framed boxes cleanly over this session
    for (const d of mergedPdDays) {
      const cx = tableX + colBuoiW + colTietW + d * dayColW;
      const pad = isPoster ? 8 : isCompact ? 3 : 5;
      drawRectFill(ctx, cx + 1, startY + 1, dayColW - 2, blockH - 2, printInColor ? '#fffbeb' : '#f8fafc');
      drawRectFill(
        ctx,
        cx + pad,
        startY + pad,
        dayColW - pad * 2,
        blockH - pad * 2,
        printInColor ? '#fef3c7' : '#f1f5f9'
      );
      ctx.strokeStyle = printInColor ? '#d97706' : '#475569';
      ctx.lineWidth = isPoster ? 2.5 : 1.8;
      ctx.strokeRect(cx + pad, startY + pad, dayColW - pad * 2, blockH - pad * 2);

      ctx.fillStyle = printInColor ? '#78350f' : '#0f172a';
      ctx.font = `800 ${isPoster ? 22 : isCompact ? 12 : 16}px ${FONT_STACK}`;
      drawCenteredText(
        ctx,
        'PHỤ ĐẠO /',
        cx + pad,
        startY + pad + (blockH - pad * 2) * 0.14,
        dayColW - pad * 2,
        (blockH - pad * 2) * 0.28,
        6
      );
      drawCenteredText(
        ctx,
        'BD HSG',
        cx + pad,
        startY + pad + (blockH - pad * 2) * 0.38,
        dayColW - pad * 2,
        (blockH - pad * 2) * 0.28,
        6
      );
      ctx.fillStyle = printInColor ? '#92400e' : '#475569';
      ctx.font = `italic 600 ${isPoster ? 17 : isCompact ? 10 : 13}px ${FONT_STACK}`;
      drawCenteredText(
        ctx,
        isAfternoon ? '(Chiều T6)' : '(Sáng T6)',
        cx + pad,
        startY + pad + (blockH - pad * 2) * 0.64,
        dayColW - pad * 2,
        (blockH - pad * 2) * 0.26,
        6
      );
    }
  };

  const morningY = tableY + colHdrH;
  const morningH = MORNING_PERIOD_META.length * rowH;
  renderSessionBlock('SÁNG', MORNING_PERIOD_META, morningY, false);

  // Midday divider bar
  const divY = morningY + morningH;
  drawRectFill(ctx, tableX, divY, tableW, dividerH, '#e2e8f0');
  drawLine(ctx, tableX, divY, tableX + tableW, divY, '#0f172a', 2);
  drawLine(ctx, tableX, divY + dividerH, tableX + tableW, divY + dividerH, '#0f172a', 2);

  const afternoonY = divY + dividerH;
  renderSessionBlock('CHIỀU', AFTERNOON_PERIOD_META, afternoonY, true);

  // Vertical dividers
  const gridBottomY = afternoonY + AFTERNOON_PERIOD_META.length * rowH;
  drawLine(ctx, tableX + colBuoiW, tableY, tableX + colBuoiW, gridBottomY, '#334155', 1.6);
  drawLine(
    ctx,
    tableX + colBuoiW + colTietW,
    tableY,
    tableX + colBuoiW + colTietW,
    gridBottomY,
    '#0f172a',
    2
  );
  for (let d = 1; d < numDays; d++) {
    const lx = tableX + colBuoiW + colTietW + d * dayColW;
    drawLine(ctx, lx, tableY, lx, morningY + morningH, '#64748b', 1.2);
    drawLine(ctx, lx, afternoonY, lx, gridBottomY, '#64748b', 1.2);
  }

  // Outer table border
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = isPoster ? 2.8 : 2;
  ctx.strokeRect(tableX, tableY, tableW, gridBottomY - tableY);

  // Footer note
  if (studentNote.trim()) {
    ctx.fillStyle = '#334155';
    ctx.font = `italic 600 ${isPoster ? 22 : isCompact ? 13 : 16}px ${FONT_STACK}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const noteText = fitText(ctx, `Lưu ý: ${studentNote.trim()}`, tableW);
    ctx.fillText(noteText, tableX, gridBottomY + noteH / 2 + (isPoster ? 4 : 2));
  }
}

function renderStudentSlipsPage(
  pageClasses: ClassRoom[],
  teachers: Teacher[],
  slots: TimetableSlot[],
  config: ScheduleConfig,
  printInColor: boolean,
  options: StudentSlipPrintOptions
): HTMLCanvasElement {
  const { canvas, ctx } = createPageCanvas();
  const teacherMap = new Map(teachers.map((t) => [t.id, t]));
  const homeroomByClassId = new Map<string, Teacher>();
  for (const t of teachers) {
    if (t.homeroomClassId) homeroomByClassId.set(t.homeroomClassId, t);
  }
  const slotMap = new Map<string, TimetableSlot>();
  for (const s of slots) {
    slotMap.set(`${s.classId}|${s.day}|${s.period}`, s);
  }

  const { cardsPerPage, showTeacherName, studentNote } = options;
  const cols = cardsPerPage === 1 ? 1 : 2;
  const rows = cardsPerPage === 4 ? 2 : 1;
  const gapX = cardsPerPage === 1 ? 0 : 48;
  const gapY = cardsPerPage === 4 ? 44 : 0;
  const margin = cardsPerPage === 4 ? 54 : MARGIN;
  const cardW = (PAGE_W - margin * 2 - gapX * (cols - 1)) / cols;
  const cardH = (PAGE_H - margin * 2 - gapY * (rows - 1)) / rows;

  pageClasses.forEach((cls, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = margin + col * (cardW + gapX);
    const y = margin + row * (cardH + gapY);

    drawStudentSlipCard(
      ctx,
      cls,
      homeroomByClassId.get(cls.id),
      teacherMap,
      slotMap,
      config,
      printInColor,
      showTeacherName,
      studentNote,
      x,
      y,
      cardW,
      cardH,
      cardsPerPage
    );
  });

  // Draw dashed scissor cut lines between slips for 2-up / 4-up handouts
  if (cardsPerPage >= 2) {
    ctx.save();
    ctx.setLineDash([12, 10]);
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1.8;

    const midX = PAGE_W / 2;
    ctx.beginPath();
    ctx.moveTo(midX, 24);
    ctx.lineTo(midX, PAGE_H - 24);
    ctx.stroke();

    if (cardsPerPage === 4) {
      const midY = PAGE_H / 2;
      ctx.beginPath();
      ctx.moveTo(24, midY);
      ctx.lineTo(PAGE_W - 24, midY);
      ctx.stroke();
    }
    ctx.restore();
  }

  return canvas;
}

export function exportTimetableToPdf(
  scope: PrintScope,
  classes: ClassRoom[],
  teachers: Teacher[],
  slots: TimetableSlot[],
  config: ScheduleConfig,
  printInColor: boolean,
  studentOptions?: StudentSlipPrintOptions
): string {
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pages: HTMLCanvasElement[] = [];

  if (scope === 'school_both') {
    pages.push(renderOfficialSessionPage('morning', classes, teachers, slots, config, printInColor));
    pages.push(renderOfficialSessionPage('afternoon', classes, teachers, slots, config, printInColor));
  } else if (scope === 'school_morning') {
    pages.push(renderOfficialSessionPage('morning', classes, teachers, slots, config, printInColor));
  } else if (scope === 'school_afternoon') {
    pages.push(renderOfficialSessionPage('afternoon', classes, teachers, slots, config, printInColor));
  } else if (scope === 'teachers') {
    for (let i = 0; i < teachers.length; i += 4) {
      pages.push(renderTeacherSlipsPage(teachers.slice(i, i + 4), slots, config));
    }
  } else if (scope === 'student_slips') {
    const opts: StudentSlipPrintOptions = studentOptions ?? {
      classId: 'ALL',
      cardsPerPage: 4,
      showTeacherName: true,
      studentNote: DEFAULT_STUDENT_NOTE,
    };
    const cardsPerPage = opts.cardsPerPage;
    if (opts.classId !== 'ALL') {
      const target = classes.find((c) => c.id === opts.classId) ?? classes[0];
      if (target) {
        // Repeat the same class cardsPerPage times on 1 A4 sheet so teachers can cut & distribute!
        const copies = Array.from({ length: cardsPerPage }, () => target);
        pages.push(
          renderStudentSlipsPage(copies, teachers, slots, config, printInColor, opts)
        );
      }
    } else {
      for (let i = 0; i < classes.length; i += cardsPerPage) {
        pages.push(
          renderStudentSlipsPage(
            classes.slice(i, i + cardsPerPage),
            teachers,
            slots,
            config,
            printInColor,
            opts
          )
        );
      }
    }
  }

  pages.forEach((canvas, idx) => {
    if (idx > 0) doc.addPage('a4', 'landscape');
    const imgData = canvas.toDataURL('image/png');
    doc.addImage(imgData, 'PNG', 0, 0, 297, 210, undefined, 'FAST');
  });

  let suffix = 'Ca2Buoi';
  if (scope === 'school_morning') suffix = 'BuoiSang';
  else if (scope === 'school_afternoon') suffix = 'BuoiChieu';
  else if (scope === 'teachers') suffix = 'PhieuGiaoVien';
  else if (scope === 'student_slips') {
    const opts = studentOptions;
    const classPart =
      opts && opts.classId !== 'ALL'
        ? `Lop_${opts.classId.replace(/[/\\]/g, '-')}`
        : 'TatCaLop';
    const layoutPart = `${opts?.cardsPerPage ?? 4}phieu`;
    suffix = `HocSinh_${classPart}_${layoutPart}`;
  }

  const fileName = `TKB_NguyenDinhAnh_${suffix}.pdf`;
  doc.save(fileName);
  return fileName;
}
