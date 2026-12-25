import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Download,
  Search,
} from 'lucide-react';
import {
  QuotaSummary,
  Teacher,
  TeachingAssignment,
} from '../types/schedule';
import {
  calculateAllQuotas,
  formatExtraDutiesSummary,
  formatRoleSummary,
} from '../utils/quota';

type StatusFilter = 'all' | 'over' | 'under' | 'balanced';

interface QuotaViewProps {
  teachers: Teacher[];
  assignments: TeachingAssignment[];
  onExportExcel: () => void;
  onJumpToTeacher?: (teacherId: string) => void;
}

export const QuotaView: React.FC<QuotaViewProps> = ({
  teachers,
  assignments,
  onExportExcel,
  onJumpToTeacher,
}) => {
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');

  const quotas = useMemo(
    () => calculateAllQuotas(teachers, assignments),
    [teachers, assignments]
  );

  const stats = useMemo(() => {
    let over = 0;
    let under = 0;
    let balanced = 0;
    let totalEffective = 0;
    let totalAssigned = 0;
    for (const q of quotas) {
      if (q.status === 'over') over++;
      else if (q.status === 'under') under++;
      else balanced++;
      totalEffective += q.effectiveQuota;
      totalAssigned += q.assignedPeriods;
    }
    return { over, under, balanced, totalEffective, totalAssigned };
  }, [quotas]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return quotas.filter((item) => {
      if (filter !== 'all' && item.status !== filter) return false;
      if (!q) return true;
      return (
        item.teacher.id.toLowerCase().includes(q) ||
        item.teacher.fullName.toLowerCase().includes(q) ||
        item.teacher.shortName.toLowerCase().includes(q) ||
        item.teacher.department.toLowerCase().includes(q) ||
        (item.teacher.qualification ?? '').toLowerCase().includes(q) ||
        (item.teacher.note ?? '').toLowerCase().includes(q) ||
        formatRoleSummary(item.teacher).toLowerCase().includes(q) ||
        formatExtraDutiesSummary(item.teacher).toLowerCase().includes(q)
      );
    });
  }, [quotas, filter, search]);

  const renderStatusCell = (q: QuotaSummary) => {
    if (q.status === 'over') {
      return (
        <span className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-red-700 bg-red-50 border border-red-200 px-2 py-0.5 rounded">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          Vượt +{q.diff} tiết
        </span>
      );
    }
    if (q.status === 'under') {
      return (
        <span className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          Thiếu {Math.abs(q.diff)} tiết
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        Cân bằng (0)
      </span>
    );
  };

  return (
    <div className="space-y-4">
      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">Tổng số giáo viên</div>
          <div className="mt-1 flex items-baseline justify-between">
            <span className="font-mono text-2xl font-bold text-slate-900 tabular-nums">
              {teachers.length}
            </span>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              {stats.totalAssigned}/{stats.totalEffective} tiết
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">Cân bằng định mức</div>
          <div className="mt-1 flex items-baseline justify-between">
            <span className="font-mono text-2xl font-bold text-emerald-700 tabular-nums">
              {stats.balanced}
            </span>
            <span className="text-xs text-emerald-700 font-medium">Đủ tiết chuẩn</span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">Vượt định mức</div>
          <div className="mt-1 flex items-baseline justify-between">
            <span className="font-mono text-2xl font-bold text-red-700 tabular-nums">
              {stats.over}
            </span>
            <span className="text-xs text-red-700 font-medium">Cần lưu ý vượt giờ</span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">Thiếu định mức</div>
          <div className="mt-1 flex items-baseline justify-between">
            <span className="font-mono text-2xl font-bold text-amber-700 tabular-nums">
              {stats.under}
            </span>
            <span className="text-xs text-amber-700 font-medium">Còn dư giờ phân công</span>
          </div>
        </div>
      </div>

      {/* Formula Reference Bar */}
      <div className="bg-white border border-slate-200 rounded-lg px-4 py-3 text-xs text-slate-600 flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <span className="font-semibold text-slate-900">Quy tắc tính tự động:</span>
        <span>
          Chuẩn GV: <strong className="font-mono text-slate-900">20</strong> tiết
        </span>
        <span aria-hidden="true" className="text-slate-300">·</span>
        <span>
          Hiệu trưởng: <strong className="font-mono text-slate-900">2</strong> tiết
        </span>
        <span aria-hidden="true" className="text-slate-300">·</span>
        <span>
          Phó Hiệu trưởng: <strong className="font-mono text-slate-900">3</strong> tiết
        </span>
        <span aria-hidden="true" className="text-slate-300">·</span>
        <span>
          Phụ trách Đội: <strong className="font-mono text-slate-900">12</strong> tiết
        </span>
        <span aria-hidden="true" className="text-slate-300">·</span>
        <span>
          Giảm trừ cộng dồn: Tổ trưởng <strong className="font-mono text-slate-900">-3</strong>, Tổ phó{' '}
          <strong className="font-mono text-slate-900">-1</strong>, GVCN{' '}
          <strong className="font-mono text-slate-900">-4</strong>, TKHĐ{' '}
          <strong className="font-mono text-slate-900">-3</strong>, Phụ trách CNTT{' '}
          <strong className="font-mono text-slate-900">-3</strong>, GV nữ nuôi con dưới 12 tháng tuổi{' '}
          <strong className="font-mono text-slate-900">-3</strong>
        </span>
        <span aria-hidden="true" className="text-slate-300">·</span>
        <span>
          Quy đổi tiết dạy: Bồi dưỡng <strong className="font-mono text-slate-900">+2</strong>, Phụ đạo{' '}
          <strong className="font-mono text-slate-900">+2</strong>, Phụ trách CLB{' '}
          <strong className="font-mono text-slate-900">+2</strong>, Dạy tăng cường{' '}
          <strong className="font-mono text-slate-900">+4</strong>
        </span>
      </div>

      {/* Filter & Search Bar */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {(
              [
                ['all', `Tất cả (${quotas.length})`],
                ['over', `Vượt tiết (${stats.over})`],
                ['under', `Thiếu tiết (${stats.under})`],
                ['balanced', `Cân bằng (${stats.balanced})`],
              ] as [StatusFilter, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  filter === key
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Tìm mã GV, họ tên, chức vụ..."
                className="h-8 pl-8 pr-3 text-xs border border-slate-200 rounded-md w-60 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>
            <button
              type="button"
              onClick={onExportExcel}
              className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              Xuất bảng định mức
            </button>
          </div>
        </div>

        {/* Quota Audit Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                <th className="py-2.5 px-3 w-20">Mã GV</th>
                <th className="py-2.5 px-3">Họ và tên</th>
                <th className="py-2.5 px-3">Trình độ</th>
                <th className="py-2.5 px-3">Kiêm nhiệm / Chức vụ</th>
                <th className="py-2.5 px-3 text-right">ĐM chuẩn</th>
                <th className="py-2.5 px-3 text-right">Giảm trừ</th>
                <th className="py-2.5 px-3 text-right">ĐM thực tế</th>
                <th className="py-2.5 px-3 text-right">Tổng tiết tính ĐM</th>
                <th className="py-2.5 px-3 text-right">Chênh lệch</th>
                <th className="py-2.5 px-3">Ghi chú</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-10 text-center text-slate-500">
                    Không tìm thấy giáo viên phù hợp với bộ lọc hiện tại.
                  </td>
                </tr>
              ) : (
                filtered.map((q) => (
                  <tr
                    key={q.teacher.id}
                    onClick={() => onJumpToTeacher?.(q.teacher.id)}
                    className={`hover:bg-slate-50 transition-colors ${
                      onJumpToTeacher ? 'cursor-pointer' : ''
                    } ${q.status === 'over' ? 'bg-red-50/25' : ''}`}
                  >
                    <td className="py-2.5 px-3 font-mono font-semibold text-slate-600">
                      {q.teacher.id}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-slate-900">
                        {q.teacher.fullName}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        TKB: {q.teacher.shortName}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                      {q.teacher.qualification || q.teacher.department}
                    </td>
                    <td className="py-2.5 px-3 text-slate-700">
                      <div>{formatRoleSummary(q.teacher)}</div>
                      {q.reductions.length > 0 && (
                        <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                          {q.reductions.map((r) => `${r.label} (-${r.amount})`).join(' + ')}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                      {q.baseQuota}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                      {q.totalReduction > 0 ? `-${q.totalReduction}` : '0'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-slate-900">
                      {q.effectiveQuota}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-blue-900">
                      <div>{q.assignedPeriods}</div>
                      {q.extraPeriods > 0 && (
                        <div className="text-[10.5px] font-normal text-slate-500 whitespace-nowrap">
                          TKB {q.teachingPeriods} +{' '}
                          {q.extraDuties.map((d) => `${d.label} (+${d.periods})`).join(' + ')}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right">{renderStatusCell(q)}</td>
                    <td className="py-2.5 px-3 text-slate-600 max-w-[190px]">
                      {q.teacher.note || '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
