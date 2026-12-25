import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  MailCheck,
  Pencil,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unlock,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  AccountRole,
  AccountStatus,
  adminCreateManagedAccount,
  adminDeleteManagedAccount,
  adminSendPasswordReset,
  adminUpdateManagedAccount,
  BLUEPRINT_LIMITS,
  ensureAdminDirectoryEntry,
  FIREBASE_PROJECT_ID,
  isBootstrappedAdminEmail,
  listManagedAccounts,
  ManagedAccountRecord,
  syncAllowedEmailsForDirectory,
} from '../firebase';
import { AuthActionResult, mapFirebaseAuthError } from '../context/AuthContext';

interface AccountsAdminViewProps {
  currentUser: User;
  isEmailVerified: boolean;
  onNotify: (msg: string) => void;
  onResendVerification: () => Promise<AuthActionResult>;
  onRefreshUser: () => Promise<boolean>;
}

type AccountFilter = 'all' | 'active' | 'disabled' | 'admin';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function generateSecurePassword(length = 12): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '@#$%&*!?';
  const all = upper + lower + digits + symbols;
  const randomBytes = new Uint32Array(length);
  crypto.getRandomValues(randomBytes);

  const chars: string[] = [
    upper[randomBytes[0] % upper.length],
    lower[randomBytes[1] % lower.length],
    digits[randomBytes[2] % digits.length],
    symbols[randomBytes[3] % symbols.length],
  ];
  for (let i = 4; i < length; i++) {
    chars.push(all[randomBytes[i] % all.length]);
  }
  // Fisher-Yates shuffle using crypto values
  const shuffleBytes = new Uint32Array(chars.length);
  crypto.getRandomValues(shuffleBytes);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = shuffleBytes[i] % (i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join('');
}

function formatDateVi(ms: number): string {
  try {
    return new Date(ms).toLocaleDateString('vi-VN', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  } catch {
    return '—';
  }
}

export const AccountsAdminView: React.FC<AccountsAdminViewProps> = ({
  currentUser,
  isEmailVerified,
  onNotify,
  onResendVerification,
  onRefreshUser,
}) => {
  const [accounts, setAccounts] = useState<ManagedAccountRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [verifyingAction, setVerifyingAction] = useState<boolean>(false);

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [filterMode, setFilterMode] = useState<AccountFilter>('all');

  // Create modal state
  const [showCreateModal, setShowCreateModal] = useState<boolean>(false);
  const [createAuthMode, setCreateAuthMode] = useState<'password' | 'google_only'>('password');
  const [createName, setCreateName] = useState<string>('');
  const [createEmail, setCreateEmail] = useState<string>('');
  const [createPassword, setCreatePassword] = useState<string>('');
  const [showCreatePassword, setShowCreatePassword] = useState<boolean>(false);
  const [createRole, setCreateRole] = useState<AccountRole>('user');
  const [createNote, setCreateNote] = useState<string>('');
  const [createSubmitting, setCreateSubmitting] = useState<boolean>(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createErrorCode, setCreateErrorCode] = useState<string | null>(null);

  // Transient newly created credentials banner (memory-only, never persisted)
  const [createdReceipt, setCreatedReceipt] = useState<{
    displayName: string;
    email: string;
    password: string;
    role: AccountRole;
  } | null>(null);
  const [copiedReceipt, setCopiedReceipt] = useState<boolean>(false);

  // Edit modal state
  const [editingAccount, setEditingAccount] = useState<ManagedAccountRecord | null>(null);
  const [editName, setEditName] = useState<string>('');
  const [editRole, setEditRole] = useState<AccountRole>('user');
  const [editNote, setEditNote] = useState<string>('');
  const [editSubmitting, setEditSubmitting] = useState<boolean>(false);
  const [editError, setEditError] = useState<string | null>(null);

  // Row action states
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [confirmDeleteUid, setConfirmDeleteUid] = useState<string | null>(null);

  const fetchAccounts = useCallback(async () => {
    if (!isEmailVerified) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      await ensureAdminDirectoryEntry(currentUser);
      const list = await listManagedAccounts();
      setAccounts(list);
      // Sync existing directory accounts into /allowedEmails so Google login works seamlessly
      void syncAllowedEmailsForDirectory(currentUser.uid, list);
    } catch (err) {
      console.error('Failed to load managed accounts:', err);
      setLoadError(
        'Không thể tải danh sách tài khoản từ hệ thống. Vui lòng kiểm tra quyền quản trị hoặc thử tải lại.'
      );
    } finally {
      setLoading(false);
    }
  }, [currentUser, isEmailVerified]);

  useEffect(() => {
    void fetchAccounts();
  }, [fetchAccounts]);

  const stats = useMemo(() => {
    const total = accounts.length;
    const active = accounts.filter((a) => a.status === 'active').length;
    const disabled = accounts.filter((a) => a.status === 'disabled').length;
    const admins = accounts.filter((a) => a.role === 'admin').length;
    return { total, active, disabled, admins };
  }, [accounts]);

  const filteredAccounts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return accounts.filter((acc) => {
      if (filterMode === 'active' && acc.status !== 'active') return false;
      if (filterMode === 'disabled' && acc.status !== 'disabled') return false;
      if (filterMode === 'admin' && acc.role !== 'admin') return false;
      if (!q) return true;
      return (
        acc.displayName.toLowerCase().includes(q) ||
        acc.email.toLowerCase().includes(q) ||
        acc.note.toLowerCase().includes(q)
      );
    });
  }, [accounts, filterMode, searchQuery]);

  const resetCreateForm = () => {
    setCreateAuthMode('password');
    setCreateName('');
    setCreateEmail('');
    setCreatePassword('');
    setShowCreatePassword(false);
    setCreateRole('user');
    setCreateNote('');
    setCreateError(null);
    setCreateErrorCode(null);
  };

  const handleOpenCreateModal = () => {
    resetCreateForm();
    setShowCreateModal(true);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    setCreateErrorCode(null);

    const trimmedName = createName.trim();
    const trimmedEmail = createEmail.trim().toLowerCase();

    if (!trimmedName || trimmedName.length > BLUEPRINT_LIMITS.DISPLAY_NAME_MAX_LEN) {
      setCreateError('Vui lòng nhập họ và tên hợp lệ (tối đa 80 ký tự).');
      return;
    }
    if (!EMAIL_REGEX.test(trimmedEmail) || trimmedEmail.length > BLUEPRINT_LIMITS.EMAIL_MAX_LEN) {
      setCreateError('Địa chỉ email không đúng định dạng.');
      return;
    }
    if (createAuthMode === 'password' && createPassword.length < 6) {
      setCreateError('Mật khẩu ban đầu phải có tối thiểu 6 ký tự.');
      return;
    }

    setCreateSubmitting(true);
    try {
      const created = await adminCreateManagedAccount(currentUser, {
        displayName: trimmedName,
        email: trimmedEmail,
        password: createAuthMode === 'password' ? createPassword : undefined,
        authMode: createAuthMode,
        role: createRole,
        note: createNote,
      });
      setAccounts((prev) => {
        const next = [created, ...prev.filter((item) => item.uid !== created.uid)];
        return next.sort((a, b) => {
          if (a.role !== b.role) return a.role === 'admin' ? -1 : 1;
          return b.createdAtMs - a.createdAtMs;
        });
      });
      if (createAuthMode === 'password') {
        setCreatedReceipt({
          displayName: created.displayName,
          email: created.email,
          password: createPassword,
          role: created.role,
        });
        setCopiedReceipt(false);
      }
      setShowCreateModal(false);
      resetCreateForm();
      onNotify(
        createAuthMode === 'google_only'
          ? `Đã cấp quyền đăng nhập bằng Google cho ${created.email}.`
          : `Đã tạo tài khoản ${created.email} thành công và gửi email xác minh.`
      );
    } catch (err) {
      const mapped = mapFirebaseAuthError(err);
      setCreateErrorCode(mapped.code || null);
      if (mapped.code) {
        setCreateError(mapped.message);
      } else {
        setCreateError(
          err instanceof Error && err.message && !err.message.startsWith('{')
            ? err.message
            : 'Không thể tạo tài khoản mới. Vui lòng kiểm tra lại thông tin.'
        );
      }
    } finally {
      setCreateSubmitting(false);
    }
  };

  const handleOpenEditModal = (acc: ManagedAccountRecord) => {
    setEditingAccount(acc);
    setEditName(acc.displayName);
    setEditRole(acc.role);
    setEditNote(acc.note);
    setEditError(null);
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAccount) return;
    setEditError(null);

    const trimmedName = editName.trim();
    if (!trimmedName || trimmedName.length > BLUEPRINT_LIMITS.DISPLAY_NAME_MAX_LEN) {
      setEditError('Họ và tên không được để trống (tối đa 80 ký tự).');
      return;
    }
    const isSelf = editingAccount.uid === currentUser.uid;
    const nextRole: AccountRole = isSelf ? editingAccount.role : editRole;

    setEditSubmitting(true);
    try {
      await adminUpdateManagedAccount(currentUser.uid, editingAccount, {
        displayName: trimmedName,
        role: nextRole,
        note: editNote,
      });
      setAccounts((prev) =>
        prev
          .map((item) =>
            item.uid === editingAccount.uid
              ? {
                  ...item,
                  displayName: trimmedName,
                  role: nextRole,
                  note: editNote.trim().slice(0, BLUEPRINT_LIMITS.NOTE_MAX_LEN),
                  updatedAtMs: Date.now(),
                }
              : item
          )
          .sort((a, b) => {
            if (a.role !== b.role) return a.role === 'admin' ? -1 : 1;
            return b.createdAtMs - a.createdAtMs;
          })
      );
      setEditingAccount(null);
      onNotify(`Đã cập nhật thông tin tài khoản ${editingAccount.email}.`);
    } catch (err) {
      setEditError(
        err instanceof Error && !err.message.startsWith('{')
          ? err.message
          : 'Không thể lưu thay đổi tài khoản. Vui lòng thử lại.'
      );
    } finally {
      setEditSubmitting(false);
    }
  };

  const handleToggleStatus = async (acc: ManagedAccountRecord) => {
    if (acc.uid === currentUser.uid) return;
    const nextStatus: AccountStatus = acc.status === 'active' ? 'disabled' : 'active';
    setBusyUid(acc.uid);
    try {
      await adminUpdateManagedAccount(currentUser.uid, acc, { status: nextStatus });
      setAccounts((prev) =>
        prev.map((item) =>
          item.uid === acc.uid
            ? { ...item, status: nextStatus, updatedAtMs: Date.now() }
            : item
        )
      );
      onNotify(
        nextStatus === 'disabled'
          ? `Đã tạm khóa quyền truy cập của ${acc.email}.`
          : `Đã mở khóa tài khoản ${acc.email}.`
      );
    } catch (err) {
      console.error('Toggle status failed:', err);
      onNotify('Không thể cập nhật trạng thái tài khoản. Vui lòng thử lại.');
    } finally {
      setBusyUid(null);
    }
  };

  const handleSendPasswordReset = async (acc: ManagedAccountRecord) => {
    setBusyUid(acc.uid);
    try {
      await adminSendPasswordReset(acc.email);
      onNotify(`Đã gửi email đặt lại mật khẩu tới ${acc.email}.`);
    } catch (err) {
      const mapped = mapFirebaseAuthError(err);
      onNotify(mapped.message || 'Không thể gửi email đặt lại mật khẩu.');
    } finally {
      setBusyUid(null);
    }
  };

  const handleDeleteAccount = async (acc: ManagedAccountRecord) => {
    if (acc.uid === currentUser.uid) return;
    setBusyUid(acc.uid);
    try {
      await adminDeleteManagedAccount(currentUser.uid, acc.uid, acc.email);
      setAccounts((prev) => prev.filter((item) => item.uid !== acc.uid));
      setConfirmDeleteUid(null);
      onNotify(`Đã xóa tài khoản ${acc.email} và thu hồi quyền đăng nhập Google.`);
    } catch (err) {
      console.error('Delete account failed:', err);
      onNotify('Không thể xóa tài khoản. Vui lòng thử lại.');
    } finally {
      setBusyUid(null);
    }
  };

  const handleCopyReceipt = async () => {
    if (!createdReceipt) return;
    const text = `Thông tin đăng nhập Hệ thống Xếp Thời Khóa Biểu:\nHọ tên: ${createdReceipt.displayName}\nEmail: ${createdReceipt.email}\nMật khẩu tạm thời: ${createdReceipt.password}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedReceipt(true);
      onNotify('Đã sao chép thông tin đăng nhập vào bộ nhớ tạm.');
    } catch {
      onNotify('Không thể tự động sao chép. Vui lòng bôi đen để sao chép thủ công.');
    }
  };

  // Gate unverified admin accounts before querying admin Firestore collections
  if (!isEmailVerified) {
    return (
      <div className="max-w-2xl mx-auto py-8">
        <div className="bg-white border border-amber-200 rounded-lg p-6 shadow-xs space-y-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-lg bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center shrink-0">
              <MailCheck className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <h2 className="text-base font-bold text-slate-900">
                Xác minh email quản trị để mở khóa Quản lý tài khoản
              </h2>
              <p className="text-xs text-slate-600 leading-relaxed">
                Tài khoản quản trị <strong className="text-slate-900">{currentUser.email}</strong>{' '}
                cần hoàn tất xác minh email trước khi truy cập danh sách tài khoản, tạo mới hoặc
                phân quyền người dùng.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-2">
            <button
              type="button"
              disabled={verifyingAction}
              onClick={async () => {
                setVerifyingAction(true);
                const res = await onResendVerification();
                setVerifyingAction(false);
                onNotify(res.message || res.error || 'Đã gửi email xác minh.');
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-60"
            >
              Gửi email xác minh
            </button>
            <button
              type="button"
              disabled={verifyingAction}
              onClick={async () => {
                setVerifyingAction(true);
                const verified = await onRefreshUser();
                setVerifyingAction(false);
                onNotify(
                  verified
                    ? 'Email quản trị đã được xác minh! Đang tải danh sách tài khoản...'
                    : 'Email chưa được xác minh. Vui lòng mở hộp thư và nhấn vào liên kết xác minh.'
                );
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-blue-800 text-white hover:bg-blue-900 transition-colors cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Tôi đã xác minh — Kiểm tra lại
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-slate-900 tracking-tight">
            Quản lý tài khoản hệ thống
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Tạo tài khoản cho giáo viên/cán bộ, phân quyền quản trị, gửi đặt lại mật khẩu và tạm
            khóa quyền truy cập khi cần.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void fetchAccounts()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Tải lại
          </button>
          <button
            type="button"
            onClick={handleOpenCreateModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-800 rounded-md hover:bg-blue-900 transition-colors cursor-pointer"
          >
            <UserPlus className="w-3.5 h-3.5" />
            Tạo tài khoản mới
          </button>
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
          <div className="text-[11px] font-medium text-slate-500">Tổng tài khoản</div>
          <div className="text-2xl font-bold font-mono text-slate-900 mt-1">{stats.total}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
          <div className="text-[11px] font-medium text-slate-500">Đang hoạt động</div>
          <div className="text-2xl font-bold font-mono text-emerald-700 mt-1">{stats.active}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
          <div className="text-[11px] font-medium text-slate-500">Đã tạm khóa</div>
          <div className="text-2xl font-bold font-mono text-amber-700 mt-1">{stats.disabled}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
          <div className="text-[11px] font-medium text-slate-500">Quản trị viên</div>
          <div className="text-2xl font-bold font-mono text-blue-800 mt-1">{stats.admins}</div>
        </div>
      </div>

      {/* Transient Newly Created Credentials Card */}
      {createdReceipt && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-4 space-y-2.5">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-xs font-bold text-emerald-950">
                Tài khoản mới đã sẵn sàng — Lưu lại mật khẩu tạm thời để bàn giao
              </div>
              <div className="text-[11px] text-emerald-800">
                Thông tin mật khẩu chỉ hiển thị một lần này và không lưu trữ lại trong cơ sở dữ
                liệu. Hệ thống cũng đã gửi liên kết xác minh tới email người dùng.
              </div>
            </div>
            <button
              type="button"
              onClick={() => setCreatedReceipt(null)}
              aria-label="Đóng thông báo mật khẩu"
              className="p-1 text-emerald-700 hover:text-emerald-950 rounded cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-emerald-200 rounded-md px-3.5 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
              <div>
                <span className="text-slate-500">Họ tên: </span>
                <span className="font-semibold text-slate-900">{createdReceipt.displayName}</span>
              </div>
              <div>
                <span className="text-slate-500">Email: </span>
                <span className="font-mono font-semibold text-slate-900">
                  {createdReceipt.email}
                </span>
              </div>
              <div>
                <span className="text-slate-500">Mật khẩu tạm: </span>
                <span className="font-mono font-bold text-blue-900">
                  {createdReceipt.password}
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleCopyReceipt()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 transition-colors cursor-pointer"
            >
              {copiedReceipt ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedReceipt ? 'Đã sao chép' : 'Sao chép thông tin'}
            </button>
          </div>
        </div>
      )}

      {/* Search & Filter Toolbar */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[220px] max-w-sm">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Tìm theo họ tên, email hoặc ghi chú..."
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md focus:bg-white focus:outline-none focus:border-blue-600"
            />
          </div>
          <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-md text-xs">
            {(
              [
                { id: 'all', label: `Tất cả (${stats.total})` },
                { id: 'active', label: `Hoạt động (${stats.active})` },
                { id: 'disabled', label: `Đã khóa (${stats.disabled})` },
                { id: 'admin', label: `Quản trị (${stats.admins})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterMode(tab.id)}
                className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                  filterMode === tab.id
                    ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Table Content */}
        {loadError ? (
          <div className="p-8 text-center space-y-3">
            <p className="text-xs text-red-700 font-medium">{loadError}</p>
            <button
              type="button"
              onClick={() => void fetchAccounts()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-white border border-slate-300 rounded-md text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Thử lại
            </button>
          </div>
        ) : loading ? (
          <div className="p-10 text-center space-y-2">
            <div className="w-6 h-6 border-2 border-blue-700 border-t-transparent rounded-full animate-spin mx-auto" />
            <p className="text-xs text-slate-500">Đang tải danh sách tài khoản...</p>
          </div>
        ) : filteredAccounts.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Users className="w-7 h-7 text-slate-300 mx-auto" />
            <p className="text-xs font-medium text-slate-600">
              Không tìm thấy tài khoản nào phù hợp.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                  <th className="py-2.5 px-4">Tài khoản</th>
                  <th className="py-2.5 px-3">Vai trò</th>
                  <th className="py-2.5 px-3">Trạng thái</th>
                  <th className="py-2.5 px-3">Ghi chú</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Ngày tạo</th>
                  <th className="py-2.5 px-4 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredAccounts.map((acc) => {
                  const isSelf = acc.uid === currentUser.uid;
                  const isProtectedRoot = isBootstrappedAdminEmail(acc.email);
                  const isBusy = busyUid === acc.uid;
                  const isConfirmingDelete = confirmDeleteUid === acc.uid;

                  return (
                    <tr key={acc.uid} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2.5 min-w-[200px]">
                          <div
                            className={`w-8 h-8 rounded-full font-bold text-xs flex items-center justify-center shrink-0 uppercase ${
                              acc.role === 'admin'
                                ? 'bg-blue-100 text-blue-800'
                                : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {(acc.displayName || acc.email || 'U').charAt(0)}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="font-semibold text-slate-900 truncate">
                                {acc.displayName || 'Chưa đặt tên'}
                              </span>
                              {isSelf && (
                                <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-blue-50 text-blue-800 border border-blue-200">
                                  Đang đăng nhập
                                </span>
                              )}
                              {acc.uid.startsWith('google_') && (
                                <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                                  Google
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] font-mono text-slate-500 truncate">
                              {acc.email}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        {acc.role === 'admin' ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-800 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded">
                            <ShieldCheck className="w-3 h-3" />
                            Quản trị viên
                          </span>
                        ) : (
                          <span className="inline-flex items-center text-[11px] font-medium text-slate-700 bg-slate-100 px-2 py-0.5 rounded">
                            Người dùng
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        {acc.status === 'active' ? (
                          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-600" />
                            Hoạt động
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-800">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-600" />
                            Đã tạm khóa
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-slate-600 max-w-[220px]">
                        <div className="truncate" title={acc.note}>
                          {acc.note || <span className="text-slate-400">—</span>}
                        </div>
                      </td>
                      <td className="py-3 px-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                        {formatDateVi(acc.createdAtMs)}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        {isConfirmingDelete ? (
                          <div className="inline-flex items-center gap-1.5">
                            <span className="text-[11px] text-red-700 font-medium mr-1">
                              Xóa khỏi danh sách?
                            </span>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDeleteAccount(acc)}
                              className="px-2 py-1 text-[11px] font-semibold rounded bg-red-600 text-white hover:bg-red-700 cursor-pointer disabled:opacity-60"
                            >
                              Xác nhận
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmDeleteUid(null)}
                              className="px-2 py-1 text-[11px] font-medium rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                            >
                              Hủy
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleOpenEditModal(acc)}
                              title="Chỉnh sửa thông tin & vai trò"
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 rounded border border-slate-200 cursor-pointer disabled:opacity-50"
                            >
                              <Pencil className="w-3 h-3" />
                              Sửa
                            </button>
                            {!acc.uid.startsWith('google_') && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleSendPasswordReset(acc)}
                                title="Gửi email đặt lại mật khẩu"
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 rounded border border-slate-200 cursor-pointer disabled:opacity-50"
                              >
                                <KeyRound className="w-3 h-3" />
                                Đặt lại MK
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isBusy || isSelf || isProtectedRoot}
                              onClick={() => void handleToggleStatus(acc)}
                              title={
                                isSelf || isProtectedRoot
                                  ? 'Không thể khóa tài khoản quản trị mặc định hoặc đang đăng nhập'
                                  : acc.status === 'active'
                                    ? 'Tạm khóa quyền truy cập tài khoản này'
                                    : 'Mở khóa quyền truy cập tài khoản này'
                              }
                              className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                                acc.status === 'active'
                                  ? 'text-amber-800 border-amber-200 hover:bg-amber-50'
                                  : 'text-emerald-800 border-emerald-200 hover:bg-emerald-50'
                              }`}
                            >
                              {acc.status === 'active' ? (
                                <>
                                  <Lock className="w-3 h-3" />
                                  Khóa
                                </>
                              ) : (
                                <>
                                  <Unlock className="w-3 h-3" />
                                  Mở khóa
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy || isSelf || isProtectedRoot}
                              onClick={() => setConfirmDeleteUid(acc.uid)}
                              title={
                                isSelf || isProtectedRoot
                                  ? 'Không thể xóa tài khoản quản trị mặc định hoặc đang đăng nhập'
                                  : 'Xóa tài khoản khỏi danh sách quản lý'
                              }
                              className="p-1.5 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded border border-slate-200 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Concise Security Note */}
      <div className="text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2 px-1">
        <span>
          Lưu ý: Chỉ các email có trong danh sách này (trạng thái Hoạt động) mới được phép đăng
          nhập bằng Google. Nút <strong>Khóa</strong> sẽ chặn ngay quyền truy cập; nút{' '}
          <strong>Xóa</strong> gỡ tài khoản khỏi danh sách được cấp và thu hồi quyền Google/Admin.
        </span>
      </div>

      {/* Create Account Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <UserPlus className="w-4 h-4 text-blue-800" />
                <h3 className="text-sm font-bold text-slate-900">Tạo tài khoản mới</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} className="p-5 space-y-3.5">
              {createError && (
                <div className="p-3 rounded-md bg-red-50 border border-red-200 text-xs text-red-800 space-y-1.5">
                  <p>{createError}</p>
                  {createErrorCode === 'auth/operation-not-allowed' && (
                    <a
                      href={`https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}/authentication/providers`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-block font-semibold text-blue-800 underline hover:text-blue-950"
                    >
                      Mở Firebase Console để bật Email/Password Sign-in →
                    </a>
                  )}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Hình thức cấp tài khoản
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setCreateAuthMode('password')}
                    className={`px-3 py-2 text-left rounded-md border text-xs transition-colors cursor-pointer ${
                      createAuthMode === 'password'
                        ? 'bg-blue-50 border-blue-600 text-blue-900 font-semibold'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <div>Email &amp; Mật khẩu</div>
                    <div className="text-[10px] font-normal text-slate-500 mt-0.5">
                      Dùng mật khẩu &amp; Google
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCreateAuthMode('google_only')}
                    className={`px-3 py-2 text-left rounded-md border text-xs transition-colors cursor-pointer ${
                      createAuthMode === 'google_only'
                        ? 'bg-blue-50 border-blue-600 text-blue-900 font-semibold'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <div>Chỉ đăng nhập Google</div>
                    <div className="text-[10px] font-normal text-slate-500 mt-0.5">
                      Cấp quyền theo Gmail
                    </div>
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Họ và tên <span className="text-red-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  maxLength={BLUEPRINT_LIMITS.DISPLAY_NAME_MAX_LEN}
                  value={createName}
                  onChange={(e) => setCreateName(e.target.value)}
                  placeholder="Ví dụ: Nguyễn Văn An"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-blue-700"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Email đăng nhập <span className="text-red-600">*</span>
                </label>
                <input
                  type="email"
                  required
                  maxLength={BLUEPRINT_LIMITS.EMAIL_MAX_LEN}
                  value={createEmail}
                  onChange={(e) => setCreateEmail(e.target.value)}
                  placeholder={
                    createAuthMode === 'google_only'
                      ? 'giaovien@gmail.com'
                      : 'giaovien@school.edu.vn'
                  }
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-blue-700"
                />
              </div>

              {createAuthMode === 'password' && (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-semibold text-slate-700">
                      Mật khẩu ban đầu <span className="text-red-600">*</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setCreatePassword(generateSecurePassword(12));
                        setShowCreatePassword(true);
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-800 hover:text-blue-950 cursor-pointer"
                    >
                      <Sparkles className="w-3 h-3" />
                      Tạo mật khẩu mạnh
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      type={showCreatePassword ? 'text' : 'password'}
                      required
                      minLength={6}
                      value={createPassword}
                      onChange={(e) => setCreatePassword(e.target.value)}
                      placeholder="Tối thiểu 6 ký tự"
                      className="w-full pl-3 pr-9 py-2 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:border-blue-700"
                    />
                    <button
                      type="button"
                      onClick={() => setShowCreatePassword((v) => !v)}
                      aria-label={showCreatePassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      {showCreatePassword ? (
                        <EyeOff className="w-3.5 h-3.5" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Vai trò</label>
                <select
                  value={createRole}
                  onChange={(e) => setCreateRole(e.target.value as AccountRole)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-700"
                >
                  <option value="user">Người dùng (Giáo viên / Cán bộ)</option>
                  <option value="admin">Quản trị viên (Toàn quyền quản lý tài khoản)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Ghi chú (tùy chọn)
                </label>
                <input
                  type="text"
                  maxLength={BLUEPRINT_LIMITS.NOTE_MAX_LEN}
                  value={createNote}
                  onChange={(e) => setCreateNote(e.target.value)}
                  placeholder="Ví dụ: Tổ trưởng chuyên môn Toán - Tin"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-blue-700"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={createSubmitting}
                  onClick={() => setShowCreateModal(false)}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={createSubmitting}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-800 rounded-md hover:bg-blue-900 cursor-pointer disabled:opacity-60"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  {createSubmitting ? 'Đang tạo tài khoản...' : 'Tạo tài khoản'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Account Modal */}
      {editingAccount && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Pencil className="w-4 h-4 text-blue-800" />
                <h3 className="text-sm font-bold text-slate-900">Chỉnh sửa tài khoản</h3>
              </div>
              <button
                type="button"
                onClick={() => setEditingAccount(null)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleEditSubmit} className="p-5 space-y-3.5">
              {editError && (
                <div className="p-3 rounded-md bg-red-50 border border-red-200 text-xs text-red-800">
                  {editError}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Email</label>
                <input
                  type="email"
                  disabled
                  value={editingAccount.email}
                  className="w-full px-3 py-2 text-xs font-mono bg-slate-100 text-slate-500 border border-slate-200 rounded-md"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Họ và tên <span className="text-red-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  maxLength={BLUEPRINT_LIMITS.DISPLAY_NAME_MAX_LEN}
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-blue-700"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Vai trò</label>
                <select
                  value={editRole}
                  disabled={
                    editingAccount.uid === currentUser.uid ||
                    isBootstrappedAdminEmail(editingAccount.email)
                  }
                  onChange={(e) => setEditRole(e.target.value as AccountRole)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-700 disabled:bg-slate-100 disabled:text-slate-500"
                >
                  <option value="user">Người dùng (Giáo viên / Cán bộ)</option>
                  <option value="admin">Quản trị viên (Toàn quyền quản lý tài khoản)</option>
                </select>
                {(editingAccount.uid === currentUser.uid ||
                  isBootstrappedAdminEmail(editingAccount.email)) && (
                  <p className="text-[11px] text-slate-500 mt-1">
                    Không thể hạ quyền tài khoản quản trị mặc định hoặc đang đăng nhập.
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Ghi chú</label>
                <input
                  type="text"
                  maxLength={BLUEPRINT_LIMITS.NOTE_MAX_LEN}
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                  placeholder="Chức vụ hoặc ghi chú nội bộ"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-blue-700"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={editSubmitting}
                  onClick={() => setEditingAccount(null)}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={editSubmitting}
                  className="px-4 py-2 text-xs font-semibold text-white bg-blue-800 rounded-md hover:bg-blue-900 cursor-pointer disabled:opacity-60"
                >
                  {editSubmitting ? 'Đang lưu...' : 'Lưu thay đổi'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
