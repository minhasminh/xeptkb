import React, { createContext, useContext, useEffect, useState } from 'react';
import {
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';
import {
  auth,
  BLUEPRINT_LIMITS,
  checkUserAccessState,
  ensureFreshVerifiedToken,
  googleProvider,
  syncUserProfile,
} from '../firebase';

export interface AuthActionResult {
  ok: boolean;
  error?: string;
  code?: string;
  message?: string;
}

interface AuthContextValue {
  user: User | null;
  authReady: boolean;
  isEmailVerified: boolean;
  isAdmin: boolean;
  isAccountDisabled: boolean;
  authError: string | null;
  clearAuthError: () => void;
  signInWithEmail: (email: string, password: string) => Promise<AuthActionResult>;
  signInWithGoogle: () => Promise<AuthActionResult>;
  resetPassword: (email: string) => Promise<AuthActionResult>;
  resendVerificationEmail: () => Promise<AuthActionResult>;
  refreshUser: () => Promise<boolean>;
  logout: () => Promise<void>;
}

const UNPROVISIONED_GOOGLE_MESSAGE =
  'Tài khoản Google này chưa được Quản trị viên cấp quyền truy cập hệ thống. Vui lòng liên hệ Quản trị viên trường TH&THCS Nguyễn Đình Anh.';

const AuthContext = createContext<AuthContextValue | null>(null);

export function mapFirebaseAuthError(error: unknown): { code: string; message: string } {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code ?? '')
      : '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return {
        code,
        message: 'Tài khoản email hoặc mật khẩu không chính xác. Vui lòng kiểm tra lại.',
      };
    case 'auth/invalid-email':
      return {
        code,
        message: 'Địa chỉ email không đúng định dạng.',
      };
    case 'auth/email-already-in-use':
      return {
        code,
        message: 'Email này đã tồn tại trong hệ thống.',
      };
    case 'auth/weak-password':
      return {
        code,
        message: 'Mật khẩu quá yếu. Vui lòng dùng ít nhất 6 ký tự.',
      };
    case 'auth/too-many-requests':
      return {
        code,
        message: 'Bạn đã thao tác quá nhiều lần. Vui lòng đợi một lát rồi thử lại.',
      };
    case 'auth/network-request-failed':
      return {
        code,
        message: 'Không thể kết nối máy chủ xác thực. Vui lòng kiểm tra kết nối mạng.',
      };
    case 'auth/popup-closed-by-user':
      return {
        code,
        message: 'Cửa sổ đăng nhập Google đã bị đóng trước khi hoàn tất.',
      };
    case 'auth/operation-not-allowed':
      return {
        code,
        message:
          'Phương thức đăng nhập bằng Email & Mật khẩu chưa được bật trong Firebase Console. Xem hướng dẫn bật bên dưới hoặc đăng nhập nhanh bằng Google.',
      };
    default:
      return {
        code,
        message: 'Không thể xác thực tài khoản. Vui lòng thử lại sau.',
      };
  }
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isEmailVerified, setIsEmailVerified] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [isAccountDisabled, setIsAccountDisabled] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const clearAuthError = () => setAuthError(null);

  const evaluateUserAccess = async (
    nextUser: User | null,
    tokenVerified: boolean
  ): Promise<{ isAdmin: boolean; isDisabled: boolean; isProvisioned: boolean }> => {
    if (!nextUser) {
      setIsAdmin(false);
      setIsAccountDisabled(false);
      return { isAdmin: false, isDisabled: false, isProvisioned: false };
    }
    try {
      const state = await checkUserAccessState(nextUser, tokenVerified);
      setIsAdmin(state.isAdmin);
      setIsAccountDisabled(state.isDisabled);
      return state;
    } catch {
      setIsAdmin(false);
      setIsAccountDisabled(false);
      return { isAdmin: false, isDisabled: false, isProvisioned: false };
    }
  };

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      if (!nextUser) {
        setUser(null);
        setIsEmailVerified(false);
        setIsAdmin(false);
        setIsAccountDisabled(false);
        setAuthReady(true);
        return;
      }
      // Refresh ID token JWT if user verified email since token was issued
      const tokenVerified = await ensureFreshVerifiedToken(nextUser);
      const state = await evaluateUserAccess(nextUser, tokenVerified);

      // Block unprovisioned Google accounts before mounting the workspace
      if (!state.isProvisioned) {
        setUser(null);
        setIsEmailVerified(false);
        setIsAdmin(false);
        setIsAccountDisabled(false);
        setAuthError(UNPROVISIONED_GOOGLE_MESSAGE);
        setAuthReady(true);
        await signOut(auth).catch(() => {});
        return;
      }

      setAuthError(null);
      setUser(nextUser);
      setIsEmailVerified(tokenVerified);
      setAuthReady(true);
      if (tokenVerified && !state.isDisabled) {
        void syncUserProfile(nextUser).catch((err) => {
          console.error('Failed to sync user profile:', err);
        });
      }
    });
    return unsubscribe;
  }, []);

  const signInWithEmail = async (email: string, password: string): Promise<AuthActionResult> => {
    const normalizedEmail = email.trim().slice(0, BLUEPRINT_LIMITS.EMAIL_MAX_LEN);
    setAuthError(null);
    try {
      await signInWithEmailAndPassword(auth, normalizedEmail, password);
      return { ok: true };
    } catch (error) {
      const mapped = mapFirebaseAuthError(error);
      return { ok: false, code: mapped.code, error: mapped.message };
    }
  };

  const signInWithGoogle = async (): Promise<AuthActionResult> => {
    setAuthError(null);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      const tokenVerified = await ensureFreshVerifiedToken(cred.user);
      const state = await checkUserAccessState(cred.user, tokenVerified);
      if (!state.isProvisioned) {
        await signOut(auth).catch(() => {});
        setAuthError(UNPROVISIONED_GOOGLE_MESSAGE);
        return {
          ok: false,
          code: 'auth/account-not-provisioned',
          error: UNPROVISIONED_GOOGLE_MESSAGE,
        };
      }
      return { ok: true };
    } catch (error) {
      const mapped = mapFirebaseAuthError(error);
      return { ok: false, code: mapped.code, error: mapped.message };
    }
  };

  const resetPassword = async (email: string): Promise<AuthActionResult> => {
    const normalizedEmail = email.trim().slice(0, BLUEPRINT_LIMITS.EMAIL_MAX_LEN);
    try {
      await sendPasswordResetEmail(auth, normalizedEmail);
      return {
        ok: true,
        message: `Đã gửi liên kết đặt lại mật khẩu đến ${normalizedEmail}. Vui lòng kiểm tra hộp thư.`,
      };
    } catch (error) {
      const mapped = mapFirebaseAuthError(error);
      return { ok: false, code: mapped.code, error: mapped.message };
    }
  };

  const resendVerificationEmail = async (): Promise<AuthActionResult> => {
    if (!auth.currentUser) {
      return { ok: false, error: 'Chưa có tài khoản đăng nhập.' };
    }
    try {
      await sendEmailVerification(auth.currentUser);
      return {
        ok: true,
        message: 'Đã gửi lại email xác minh. Vui lòng kiểm tra cả mục Thư rác (Spam).',
      };
    } catch (error) {
      const mapped = mapFirebaseAuthError(error);
      return { ok: false, code: mapped.code, error: mapped.message };
    }
  };

  const refreshUser = async (): Promise<boolean> => {
    const current = auth.currentUser;
    if (!current) return false;
    await current.reload();
    if (!current.emailVerified) {
      setIsEmailVerified(false);
      return false;
    }
    // Force-refresh ID token JWT so Firestore rules receive email_verified == true
    await current.getIdToken(true);
    const tokenResult = await current.getIdTokenResult();
    const verified = tokenResult.claims.email_verified === true;
    setUser(current);
    setIsEmailVerified(verified);
    if (verified) {
      await evaluateUserAccess(current, true);
      void syncUserProfile(current).catch((err) => {
        console.error('Failed to sync profile after verification:', err);
      });
      return true;
    }
    return false;
  };

  const logout = async (): Promise<void> => {
    setAuthError(null);
    await signOut(auth);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        authReady,
        isEmailVerified,
        isAdmin,
        isAccountDisabled,
        authError,
        clearAuthError,
        signInWithEmail,
        signInWithGoogle,
        resetPassword,
        resendVerificationEmail,
        refreshUser,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
