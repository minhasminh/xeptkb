import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  LogIn,
  Mail,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { BLUEPRINT_LIMITS, FIREBASE_PROJECT_ID } from '../firebase';

type AuthMode = 'login' | 'reset';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const AuthScreen: React.FC = () => {
  const { signInWithEmail, signInWithGoogle, resetPassword, authError, clearAuthError } = useAuth();
  const [mode, setMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showProviderSetupGuide, setShowProviderSetupGuide] = useState(false);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const firebaseAuthConsoleUrl = `https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}/authentication/providers`;
  const displayedError = errorMsg || authError;

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setErrorMsg(null);
    clearAuthError();
    setInfoMsg(null);
    setShowProviderSetupGuide(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    setShowProviderSetupGuide(false);

    const trimmedEmail = email.trim();
    if (!EMAIL_REGEX.test(trimmedEmail) || trimmedEmail.length > BLUEPRINT_LIMITS.EMAIL_MAX_LEN) {
      setErrorMsg('Vui lòng nhập địa chỉ email hợp lệ.');
      return;
    }

    if (mode === 'reset') {
      setSubmitting(true);
      const res = await resetPassword(trimmedEmail);
      setSubmitting(false);
      if (res.ok) {
        setInfoMsg(res.message || 'Đã gửi email đặt lại mật khẩu.');
      } else {
        setErrorMsg(res.error || 'Không thể gửi email đặt lại mật khẩu.');
        if (res.code === 'auth/operation-not-allowed') setShowProviderSetupGuide(true);
      }
      return;
    }

    if (password.length < 6) {
      setErrorMsg('Mật khẩu phải có ít nhất 6 ký tự.');
      return;
    }

    setSubmitting(true);
    const res = await signInWithEmail(trimmedEmail, password);
    setSubmitting(false);
    if (!res.ok) {
      setErrorMsg(res.error || 'Đăng nhập thất bại.');
      if (res.code === 'auth/operation-not-allowed') setShowProviderSetupGuide(true);
    }
  };

  const handleGoogleSignIn = async () => {
    setErrorMsg(null);
    clearAuthError();
    setInfoMsg(null);
    setShowProviderSetupGuide(false);
    setSubmitting(true);
    const res = await signInWithGoogle();
    setSubmitting(false);
    if (!res.ok) {
      setErrorMsg(res.error || 'Đăng nhập bằng Google thất bại.');
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center items-center px-4 py-8">
      <div className="w-full max-w-md">
        {/* School Identity Header */}
        <div className="text-center mb-6">
          <img
            src="/assets/aistudio/Logo_TH-THCS_NDA_83dbe655.png"
            alt="Logo Trường TH&THCS Nguyễn Đình Anh"
            className="w-20 h-20 object-contain mx-auto mb-3 drop-shadow-sm"
          />
          <p className="text-xs font-normal text-slate-500">
            Trường TH&amp;THCS Nguyễn Đình Anh
          </p>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight mt-1">
            Hệ thống xếp thời khóa biểu
          </h1>
        </div>

        {/* Auth Card */}
        <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
          {/* Header Bar */}
          {mode === 'login' ? (
            <div className="px-6 py-3.5 border-b border-slate-200 bg-slate-50/70 flex items-center gap-1.5">
              <LogIn className="w-3.5 h-3.5 text-blue-700" />
              <span className="text-xs font-semibold text-slate-800">Đăng nhập hệ thống</span>
            </div>
          ) : (
            <div className="px-6 py-3.5 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-blue-700" />
                Khôi phục mật khẩu
              </span>
              <button
                type="button"
                onClick={() => switchMode('login')}
                className="text-xs font-semibold text-blue-700 hover:text-blue-800 cursor-pointer"
              >
                Quay lại đăng nhập
              </button>
            </div>
          )}

          <div className="p-6 space-y-4">
            {displayedError && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                <span>{displayedError}</span>
              </div>
            )}

            {showProviderSetupGuide && (
              <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-950 text-xs space-y-2">
                <div className="font-semibold text-amber-900">
                  Hướng dẫn bật đăng nhập Email/Mật khẩu trên Firebase Console:
                </div>
                <ol className="list-decimal pl-4 space-y-1 text-[11px] leading-relaxed text-amber-900">
                  <li>
                    Mở trang <strong>Authentication → Sign-in method</strong> của dự án Firebase.
                  </li>
                  <li>
                    Nhấn <strong>Add new provider</strong> và chọn <strong>Email/Password</strong>.
                  </li>
                  <li>
                    Bật công tắc <strong>Enable</strong> rồi nhấn <strong>Save</strong>, sau đó quay
                    lại đăng nhập.
                  </li>
                </ol>
                <a
                  href={firebaseAuthConsoleUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 hover:text-blue-900 underline underline-offset-2"
                >
                  Mở Firebase Console (Sign-in method)
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            )}

            {infoMsg && (
              <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                <span>{infoMsg}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-3.5">

              <div>
                <label
                  htmlFor="auth-email"
                  className="block text-xs font-semibold text-slate-700 mb-1"
                >
                  Tài khoản (Email)
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="auth-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    maxLength={BLUEPRINT_LIMITS.EMAIL_MAX_LEN}
                    required
                    placeholder="ten.giaovien@truong.edu.vn"
                    className="w-full h-10 pl-9 pr-3 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
              </div>

              {mode !== 'reset' && (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label
                      htmlFor="auth-password"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Mật khẩu
                    </label>
                    {mode === 'login' && (
                      <button
                        type="button"
                        onClick={() => switchMode('reset')}
                        className="text-[11px] font-semibold text-blue-700 hover:text-blue-800 cursor-pointer"
                      >
                        Quên mật khẩu?
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="auth-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      minLength={6}
                      required
                      placeholder="Nhập mật khẩu"
                      className="w-full h-10 pl-9 pr-10 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
                    >
                      {showPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-10 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-sm font-semibold transition-colors flex items-center justify-center gap-2 cursor-pointer"
              >
                {submitting ? (
                  'Đang xử lý...'
                ) : mode === 'login' ? (
                  <>
                    <LogIn className="w-4 h-4" />
                    Đăng nhập
                  </>
                ) : (
                  <>
                    <KeyRound className="w-4 h-4" />
                    Gửi email đặt lại mật khẩu
                  </>
                )}
              </button>
            </form>

            {mode !== 'reset' && (
              <>
                <div className="relative flex items-center py-1">
                  <div className="flex-grow border-t border-slate-200" />
                  <span className="shrink-0 mx-3 text-[11px] font-medium text-slate-400">
                    hoặc
                  </span>
                  <div className="flex-grow border-t border-slate-200" />
                </div>

                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleGoogleSignIn}
                  className="w-full h-10 px-4 rounded-lg bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-semibold transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#4285F4"
                      d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47a5.53 5.53 0 0 1-2.4 3.63v3h3.88c2.27-2.09 3.54-5.17 3.54-8.87Z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 24c3.24 0 5.95-1.07 7.94-2.9l-3.88-3c-1.07.72-2.44 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.28v3.1A12 12 0 0 0 12 24Z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.28 14.3a7.18 7.18 0 0 1 0-4.6V6.6H1.28a12 12 0 0 0 0 10.8l4-3.1Z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12 4.75c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.28 6.6l4 3.1c.95-2.84 3.6-4.95 6.72-4.95Z"
                    />
                  </svg>
                  Đăng nhập nhanh bằng Google
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
