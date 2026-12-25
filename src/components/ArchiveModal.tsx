import React, { useRef, useState } from 'react';
import {
  Archive,
  Check,
  CheckCircle2,
  Download,
  Edit3,
  FolderOpen,
  Lock,
  Save,
  Trash2,
  Unlock,
  Upload,
  X,
  AlertTriangle,
} from 'lucide-react';
import {
  SavedTimetableSnapshot,
  ScheduleConfig,
  ScheduleMetrics,
} from '../types/schedule';

interface ArchiveModalProps {
  archives: SavedTimetableSnapshot[];
  activeArchiveId: string | null;
  currentConfig: ScheduleConfig;
  currentMetrics: ScheduleMetrics | null;
  currentSlotCount: number;
  currentConflictCount: number;
  currentTotalGaps: number;
  isScheduleLocked: boolean;
  onSaveSnapshot: (payload: {
    name: string;
    note: string;
    lockArchive: boolean;
    lockCurrentSchedule: boolean;
  }) => void;
  onRestoreSnapshot: (snapshot: SavedTimetableSnapshot) => void;
  onToggleArchiveLock: (id: string) => void;
  onRenameArchive: (id: string, nextName: string, nextNote: string) => void;
  onDeleteArchive: (id: string) => void;
  onImportSnapshot: (snapshot: SavedTimetableSnapshot) => void;
  onClose: () => void;
}

function formatDateTimeVi(iso: string): string {
  try {
    const d = new Date(iso);
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    const hh = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
  } catch {
    return iso;
  }
}

export const ArchiveModal: React.FC<ArchiveModalProps> = ({
  archives,
  activeArchiveId,
  currentConfig,
  currentMetrics,
  currentSlotCount,
  currentConflictCount,
  currentTotalGaps,
  isScheduleLocked,
  onSaveSnapshot,
  onRestoreSnapshot,
  onToggleArchiveLock,
  onRenameArchive,
  onDeleteArchive,
  onImportSnapshot,
  onClose,
}) => {
  const defaultTitle = `TKB ${currentConfig.semester} — ${currentConfig.effectiveDate}`;
  const [name, setName] = useState(defaultTitle);
  const [note, setNote] = useState('');
  const [lockArchive, setLockArchive] = useState(true);
  const [lockCurrentSchedule, setLockCurrentSchedule] = useState(isScheduleLocked);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editNote, setEditNote] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleSaveSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setFeedback({ type: 'error', text: 'Vui lòng nhập tên bản lưu trữ thời khóa biểu.' });
      return;
    }
    onSaveSnapshot({
      name: trimmed,
      note: note.trim(),
      lockArchive,
      lockCurrentSchedule,
    });
    setNote('');
    setFeedback({
      type: 'success',
      text: `Đã lưu trữ thành công "${trimmed}"${lockCurrentSchedule ? ' và khóa cố định TKB hiện tại' : ''}.`,
    });
  };

  const handleExportJson = (snap: SavedTimetableSnapshot) => {
    const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeName = snap.name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .slice(0, 48);
    a.href = url;
    a.download = `${safeName || 'TKB_Archive'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Partial<SavedTimetableSnapshot>;
      if (!parsed || !Array.isArray(parsed.slots) || !parsed.config) {
        setFeedback({
          type: 'error',
          text: 'Tệp JSON không đúng định dạng bản lưu trữ Thời khóa biểu.',
        });
        return;
      }
      const imported: SavedTimetableSnapshot = {
        id: `snap-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: parsed.name?.trim() || file.name.replace(/\.json$/i, ''),
        note: parsed.note ?? 'Nhập từ tệp sao lưu JSON',
        savedAt: parsed.savedAt ?? new Date().toISOString(),
        locked: Boolean(parsed.locked),
        effectiveDate: parsed.effectiveDate ?? parsed.config.effectiveDate ?? '',
        semester: parsed.semester ?? parsed.config.semester ?? '',
        schoolYear: parsed.schoolYear ?? parsed.config.schoolYear ?? '',
        config: parsed.config,
        slots: parsed.slots,
        metrics: parsed.metrics ?? null,
        unplaced: parsed.unplaced ?? [],
        stats: parsed.stats ?? {
          totalPlaced: parsed.slots.length,
          totalRequired: parsed.metrics?.totalRequired ?? parsed.slots.length,
          conflictCount: 0,
          totalGaps: parsed.metrics?.totalTeacherGaps ?? 0,
          classCount: new Set(parsed.slots.map((s) => s.classId)).size,
          teacherCount: new Set(parsed.slots.map((s) => s.teacherId).filter(Boolean)).size,
        },
      };
      onImportSnapshot(imported);
      setFeedback({
        type: 'success',
        text: `Đã nhập bản lưu trữ "${imported.name}" vào kho lưu trữ.`,
      });
    } catch {
      setFeedback({
        type: 'error',
        text: 'Không thể đọc tệp JSON. Vui lòng kiểm tra lại tệp sao lưu.',
      });
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <div
      className="no-print fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-3 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white border border-slate-200 rounded-lg max-w-3xl w-full max-h-[92vh] shadow-xl flex flex-col overflow-hidden">
        {/* Sticky Header */}
        <div className="shrink-0 px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Archive className="w-4 h-4 text-blue-800 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-slate-900 truncate">
                Lưu trữ &amp; Quản lý các phiên bản Thời khóa biểu
              </h2>
              <p className="text-[11px] text-slate-500">
                Lưu lại các bản TKB chính thức hoặc phương án dự phòng để mở lại, đối chiếu hoặc sao lưu
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 h-8 px-2.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              Nhập .json
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleImportJson}
              className="hidden"
            />
            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng kho lưu trữ"
              className="p-1.5 text-slate-400 hover:text-slate-800 hover:bg-slate-200/70 rounded-md cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {feedback && (
            <div
              className={`rounded-md px-3.5 py-2.5 text-xs flex items-center justify-between gap-2 border ${
                feedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              <div className="flex items-center gap-2">
                {feedback.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-red-700 shrink-0" />
                )}
                <span>{feedback.text}</span>
              </div>
              <button
                type="button"
                onClick={() => setFeedback(null)}
                className="font-semibold hover:underline shrink-0 cursor-pointer"
              >
                Đóng
              </button>
            </div>
          )}

          {/* Save Current Timetable Form */}
          <form
            onSubmit={handleSaveSubmit}
            className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wide">
                Lưu bản Thời khóa biểu hiện tại
              </h3>
              <span className="text-[11px] font-mono text-slate-600 tabular-nums">
                {currentMetrics
                  ? `${currentMetrics.totalPlaced}/${currentMetrics.totalRequired}`
                  : currentSlotCount}{' '}
                tiết ·{' '}
                <strong
                  className={currentConflictCount === 0 ? 'text-emerald-700' : 'text-red-700'}
                >
                  {currentConflictCount} xung đột
                </strong>{' '}
                · {currentTotalGaps} lủng tiết
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Tên phiên bản lưu trữ
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="VD: TKB Chính thức — Áp dụng từ 14/12/2026"
                  className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Ghi chú (tùy chọn)
                </label>
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="VD: Đã duyệt BGH, nghỉ Chiều T4, GVCN dạy Sáng T2"
                  className="w-full h-9 px-3 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-4">
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={lockArchive}
                    onChange={(e) => setLockArchive(e.target.checked)}
                    className="rounded border-slate-300 text-blue-700"
                  />
                  <span>Khóa bảo vệ bản lưu (chống xóa nhầm)</span>
                </label>
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={lockCurrentSchedule}
                    onChange={(e) => setLockCurrentSchedule(e.target.checked)}
                    className="rounded border-slate-300 text-blue-700"
                  />
                  <span>Khóa cố định TKB đang hiển thị</span>
                </label>
              </div>

              <button
                type="submit"
                className="inline-flex items-center gap-1.5 h-9 px-4 text-xs font-semibold text-white bg-blue-800 rounded-md hover:bg-blue-900 transition-colors cursor-pointer shrink-0"
              >
                <Save className="w-3.5 h-3.5" />
                Lưu vào kho lưu trữ
              </button>
            </div>
          </form>

          {/* Saved Snapshots List */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wide">
                Danh sách đã lưu trữ ({archives.length})
              </h3>
              <span className="text-[11px] text-slate-500">
                Các bản lưu được giữ nguyên ngay cả khi xếp lại TKB mới
              </span>
            </div>

            {archives.length === 0 ? (
              <div className="border border-dashed border-slate-300 rounded-lg p-8 text-center text-xs text-slate-500">
                Chưa có bản thời khóa biểu nào được lưu trữ. Hãy đặt tên ở khung phía trên và bấm{' '}
                <strong>Lưu vào kho lưu trữ</strong> để chốt phương án hiện tại.
              </div>
            ) : (
              <div className="space-y-2.5">
                {archives.map((snap) => {
                  const isActive = activeArchiveId === snap.id;
                  const isEditing = editingId === snap.id;
                  const isConfirmingDel = confirmDeleteId === snap.id;

                  return (
                    <div
                      key={snap.id}
                      className={`border rounded-lg p-3.5 transition-colors ${
                        isActive
                          ? 'bg-blue-50/40 border-blue-300'
                          : 'bg-white border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      {isEditing ? (
                        <div className="space-y-2.5">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <input
                              type="text"
                              value={editName}
                              onChange={(e) => setEditName(e.target.value)}
                              className="h-8 px-2.5 text-xs border border-slate-300 rounded-md bg-white"
                              placeholder="Tên bản lưu trữ"
                            />
                            <input
                              type="text"
                              value={editNote}
                              onChange={(e) => setEditNote(e.target.value)}
                              className="h-8 px-2.5 text-xs border border-slate-300 rounded-md bg-white"
                              placeholder="Ghi chú"
                            />
                          </div>
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="px-2.5 py-1 text-xs text-slate-600 bg-white border border-slate-300 rounded cursor-pointer"
                            >
                              Hủy
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                if (editName.trim()) {
                                  onRenameArchive(snap.id, editName.trim(), editNote.trim());
                                  setEditingId(null);
                                }
                              }}
                              className="inline-flex items-center gap-1 px-3 py-1 text-xs font-semibold text-white bg-blue-800 rounded hover:bg-blue-900 cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                              Lưu tên
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs font-bold text-slate-950 truncate">
                                {snap.name}
                              </span>
                              {snap.locked && (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-semibold bg-amber-100 text-amber-900 border border-amber-200 rounded">
                                  <Lock className="w-2.5 h-2.5" />
                                  Đã khóa
                                </span>
                              )}
                              {isActive && (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-semibold bg-blue-100 text-blue-900 border border-blue-200 rounded">
                                  Đang mở
                                </span>
                              )}
                            </div>

                            {snap.note && (
                              <p className="text-[11px] text-slate-600">{snap.note}</p>
                            )}

                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-500 font-mono tabular-nums">
                              <span>Lưu lúc {formatDateTimeVi(snap.savedAt)}</span>
                              <span aria-hidden="true">·</span>
                              <span>
                                {snap.stats.totalPlaced}/{snap.stats.totalRequired} tiết
                              </span>
                              <span aria-hidden="true">·</span>
                              <span
                                className={
                                  snap.stats.conflictCount === 0
                                    ? 'text-emerald-700 font-semibold'
                                    : 'text-red-700 font-semibold'
                                }
                              >
                                {snap.stats.conflictCount} xung đột
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>{snap.stats.totalGaps} lủng tiết</span>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                onRestoreSnapshot(snap);
                                onClose();
                              }}
                              className="inline-flex items-center gap-1 h-7 px-2.5 text-[11px] font-semibold text-white bg-blue-800 hover:bg-blue-900 rounded cursor-pointer"
                            >
                              <FolderOpen className="w-3 h-3" />
                              Mở TKB này
                            </button>
                            <button
                              type="button"
                              onClick={() => onToggleArchiveLock(snap.id)}
                              title={
                                snap.locked
                                  ? 'Mở khóa bản lưu trữ này'
                                  : 'Khóa bản lưu trữ để chống xóa nhầm'
                              }
                              className={`inline-flex items-center gap-1 h-7 px-2 text-[11px] font-medium rounded border cursor-pointer ${
                                snap.locked
                                  ? 'bg-amber-50 border-amber-200 text-amber-800 hover:bg-amber-100'
                                  : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                              }`}
                            >
                              {snap.locked ? (
                                <Unlock className="w-3 h-3" />
                              ) : (
                                <Lock className="w-3 h-3" />
                              )}
                              {snap.locked ? 'Mở khóa' : 'Khóa'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingId(snap.id);
                                setEditName(snap.name);
                                setEditNote(snap.note ?? '');
                                setConfirmDeleteId(null);
                              }}
                              title="Đổi tên / ghi chú"
                              className="p-1.5 text-slate-500 hover:text-blue-800 hover:bg-blue-50 rounded cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleExportJson(snap)}
                              title="Tải tệp sao lưu (.json)"
                              className="p-1.5 text-slate-500 hover:text-emerald-800 hover:bg-emerald-50 rounded cursor-pointer"
                            >
                              <Download className="w-3.5 h-3.5" />
                            </button>
                            {!snap.locked &&
                              (isConfirmingDel ? (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onDeleteArchive(snap.id);
                                      setConfirmDeleteId(null);
                                    }}
                                    className="px-2 py-1 text-[11px] font-semibold text-white bg-red-700 hover:bg-red-800 rounded cursor-pointer"
                                  >
                                    Xóa
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="px-2 py-1 text-[11px] text-slate-600 bg-white border border-slate-300 rounded cursor-pointer"
                                  >
                                    Hủy
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(snap.id)}
                                  title="Xóa bản lưu trữ"
                                  className="p-1.5 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="shrink-0 px-5 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
          >
            Đóng
          </button>
        </div>
      </div>
    </div>
  );
};
