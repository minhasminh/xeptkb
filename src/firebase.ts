import { getApps, initializeApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  sendEmailVerification,
  sendPasswordResetEmail,
  signOut,
  updateProfile,
  User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  initializeFirestore,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import {
  ClassRoom,
  SavedTimetableSnapshot,
  ScheduleConfig,
  Teacher,
  TeachingAssignment,
  TimetableSlot,
} from './types/schedule';

const app = getApps().find((a) => a.name === '[DEFAULT]') ?? initializeApp(firebaseConfig);
export const db = (() => {
  try {
    return initializeFirestore(
      app,
      { experimentalAutoDetectLongPolling: true },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
})();
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

export const BOOTSTRAPPED_ADMIN_EMAILS = [
  'ducminh1973@gmail.com',
  'tobiaswepu@gmail.com',
] as const;

export function isBootstrappedAdminEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const norm = email.trim().toLowerCase();
  return BOOTSTRAPPED_ADMIN_EMAILS.some((adminEmail) => adminEmail === norm);
}

/**
 * Deterministic sanitized document ID derived from a lowercase email address.
 * Synchronized verbatim with emailToKey() in firestore.rules.
 */
export function emailToKey(email: string): string {
  return email
    .trim()
    .toLowerCase()
    .replace(/@/g, '__at__')
    .replace(/\./g, '__dot__')
    .replace(/[^a-z0-9_-]/g, '_');
}

/**
 * Ensures the Firebase ID token (JWT) sent to Firestore carries the latest
 * `email_verified: true` claim. Calling `user.reload()` alone only updates the
 * client User object and leaves the cached JWT stale for up to 1 hour.
 */
export async function ensureFreshVerifiedToken(user?: User | null): Promise<boolean> {
  const targetUser = auth.currentUser ?? user;
  if (!targetUser) return false;
  try {
    const currentResult = await targetUser.getIdTokenResult();
    if (currentResult.claims.email_verified === true) {
      return true;
    }
    await targetUser.reload();
    if (!targetUser.emailVerified) {
      return false;
    }
    await targetUser.getIdToken(true);
    const refreshedResult = await targetUser.getIdTokenResult();
    return refreshedResult.claims.email_verified === true;
  } catch (err) {
    console.error('Failed to refresh Firebase ID token:', err);
    return false;
  }
}

// Blueprint-aligned validation constants (synchronized with firebase-blueprint.json)
export const BLUEPRINT_LIMITS = {
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
  ID_MAX_LEN: 128,
  EMAIL_MAX_LEN: 254,
  DISPLAY_NAME_MAX_LEN: 80,
  NOTE_MAX_LEN: 200,
  ARCHIVE_NAME_MAX_LEN: 160,
  SHORT_META_MAX_LEN: 64,
  EFFECTIVE_DATE_MAX_LEN: 100,
  MAX_CLASSES: 60,
  MAX_TEACHERS: 150,
  MAX_ASSIGNMENTS: 500,
  MAX_SLOTS: 2500,
} as const;

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

function clampString(val: string | null | undefined, fallback: string, maxLen: number): string {
  const trimmed = (val ?? '').trim();
  const base = trimmed.length > 0 ? trimmed : fallback;
  return base.slice(0, maxLen);
}

function sanitizeId(rawId: string): string {
  const cleaned = rawId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, BLUEPRINT_LIMITS.ID_MAX_LEN);
  return cleaned.length > 0 ? cleaned : `id_${Date.now()}`;
}

export interface CloudWorkspaceData {
  classes: ClassRoom[];
  teachers: Teacher[];
  assignments: TeachingAssignment[];
  slots: TimetableSlot[];
  config: ScheduleConfig;
  isScheduleLocked: boolean;
}

export async function syncUserProfile(user: User): Promise<void> {
  if (!user.emailVerified || !user.email) return;
  const profilePath = `users/${user.uid}/private/profile`;
  const ref = doc(db, 'users', user.uid, 'private', 'profile');
  const displayName = clampString(
    user.displayName || user.email.split('@')[0],
    'Người dùng',
    BLUEPRINT_LIMITS.DISPLAY_NAME_MAX_LEN
  );
  const email = clampString(user.email, 'user@school.edu.vn', BLUEPRINT_LIMITS.EMAIL_MAX_LEN);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        email,
        displayName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const data = snap.data();
      if (data.displayName !== displayName || data.email !== email) {
        await updateDoc(ref, {
          email,
          displayName,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, profilePath);
  }
}

export async function loadCloudWorkspace(uid: string): Promise<CloudWorkspaceData | null> {
  const path = `users/${uid}/workspaces/main`;
  const ref = doc(db, 'users', uid, 'workspaces', 'main');
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) return null;
    const data = snap.data();
    if (
      !Array.isArray(data.classes) ||
      !Array.isArray(data.teachers) ||
      !Array.isArray(data.assignments) ||
      !Array.isArray(data.slots) ||
      !data.config
    ) {
      return null;
    }
    return {
      classes: data.classes as ClassRoom[],
      teachers: data.teachers as Teacher[],
      assignments: data.assignments as TeachingAssignment[],
      slots: data.slots as TimetableSlot[],
      config: data.config as ScheduleConfig,
      isScheduleLocked: Boolean(data.isScheduleLocked),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveCloudWorkspace(
  uid: string,
  payload: CloudWorkspaceData,
  existsAlready: boolean
): Promise<void> {
  const path = `users/${uid}/workspaces/main`;
  const ref = doc(db, 'users', uid, 'workspaces', 'main');
  const sanitized = {
    classes: stripUndefinedDeep(payload.classes.slice(0, BLUEPRINT_LIMITS.MAX_CLASSES)),
    teachers: stripUndefinedDeep(payload.teachers.slice(0, BLUEPRINT_LIMITS.MAX_TEACHERS)),
    assignments: stripUndefinedDeep(payload.assignments.slice(0, BLUEPRINT_LIMITS.MAX_ASSIGNMENTS)),
    slots: stripUndefinedDeep(payload.slots.slice(0, BLUEPRINT_LIMITS.MAX_SLOTS)),
    config: stripUndefinedDeep(payload.config),
    isScheduleLocked: Boolean(payload.isScheduleLocked),
  };

  try {
    if (existsAlready) {
      await updateDoc(ref, {
        ...sanitized,
        updatedAt: serverTimestamp(),
      });
    } else {
      const snap = await getDoc(ref);
      if (snap.exists()) {
        await updateDoc(ref, {
          ...sanitized,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, {
          ownerId: uid,
          ...sanitized,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function loadCloudArchives(uid: string): Promise<SavedTimetableSnapshot[]> {
  const path = `users/${uid}/archives`;
  try {
    const q = query(
      collection(db, 'users', uid, 'archives'),
      where('ownerId', '==', uid),
      limit(25)
    );
    const snap = await getDocs(q);
    const items: SavedTimetableSnapshot[] = snap.docs.map((d) => {
      const data = d.data();
      const loadedSlots = (data.slots as TimetableSlot[]) || [];
      const loadedClasses = (data.classes as ClassRoom[]) || [];
      const loadedTeachers = (data.teachers as Teacher[]) || [];
      return {
        id: String(data.id || d.id),
        name: String(data.name || 'Bản lưu TKB'),
        savedAt: String(data.savedAt || new Date().toISOString()),
        locked: Boolean(data.isScheduleLocked),
        semester: String(data.semester || ''),
        schoolYear: String(data.schoolYear || ''),
        effectiveDate: String(data.effectiveDate || ''),
        config: data.config as ScheduleConfig,
        slots: loadedSlots,
        metrics: null,
        unplaced: [],
        stats: {
          totalPlaced: loadedSlots.length,
          totalRequired: loadedSlots.length + Number(data.unplacedCount || 0),
          conflictCount: Number(data.conflictCount || 0),
          totalGaps: 0,
          classCount: loadedClasses.length,
          teacherCount: loadedTeachers.length,
        },
      };
    });
    return items.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveCloudArchive(
  uid: string,
  archive: SavedTimetableSnapshot,
  classes: ClassRoom[],
  teachers: Teacher[],
  assignments: TeachingAssignment[]
): Promise<void> {
  const safeId = sanitizeId(archive.id);
  const path = `users/${uid}/archives/${safeId}`;
  const ref = doc(db, 'users', uid, 'archives', safeId);
  try {
    await setDoc(ref, {
      id: safeId,
      ownerId: uid,
      name: clampString(archive.name, 'Bản lưu TKB', BLUEPRINT_LIMITS.ARCHIVE_NAME_MAX_LEN),
      savedAt: clampString(
        archive.savedAt,
        new Date().toISOString(),
        BLUEPRINT_LIMITS.SHORT_META_MAX_LEN
      ),
      semester: clampString(archive.semester, 'Học kỳ I', BLUEPRINT_LIMITS.SHORT_META_MAX_LEN),
      schoolYear: clampString(
        archive.schoolYear,
        '2026 - 2027',
        BLUEPRINT_LIMITS.SHORT_META_MAX_LEN
      ),
      effectiveDate: clampString(
        archive.effectiveDate,
        'Áp dụng ngay',
        BLUEPRINT_LIMITS.EFFECTIVE_DATE_MAX_LEN
      ),
      conflictCount: Math.max(
        0,
        Math.min(10000, Math.round(archive.stats?.conflictCount || 0))
      ),
      unplacedCount: Math.max(0, Math.min(10000, Math.round(archive.unplaced?.length || 0))),
      classes: stripUndefinedDeep(classes.slice(0, BLUEPRINT_LIMITS.MAX_CLASSES)),
      teachers: stripUndefinedDeep(teachers.slice(0, BLUEPRINT_LIMITS.MAX_TEACHERS)),
      assignments: stripUndefinedDeep(assignments.slice(0, BLUEPRINT_LIMITS.MAX_ASSIGNMENTS)),
      slots: stripUndefinedDeep(archive.slots.slice(0, BLUEPRINT_LIMITS.MAX_SLOTS)),
      config: stripUndefinedDeep(archive.config),
      isScheduleLocked: Boolean(archive.locked),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function renameCloudArchive(
  uid: string,
  archiveId: string,
  newName: string
): Promise<void> {
  const safeId = sanitizeId(archiveId);
  const path = `users/${uid}/archives/${safeId}`;
  const ref = doc(db, 'users', uid, 'archives', safeId);
  try {
    await updateDoc(ref, {
      name: clampString(newName, 'Bản lưu TKB', BLUEPRINT_LIMITS.ARCHIVE_NAME_MAX_LEN),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteCloudArchive(uid: string, archiveId: string): Promise<void> {
  const safeId = sanitizeId(archiveId);
  const path = `users/${uid}/archives/${safeId}`;
  const ref = doc(db, 'users', uid, 'archives', safeId);
  try {
    await deleteDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export type AccountRole = 'admin' | 'user';
export type AccountStatus = 'active' | 'disabled';

export interface ManagedAccountRecord {
  uid: string;
  email: string;
  displayName: string;
  role: AccountRole;
  status: AccountStatus;
  note: string;
  createdByUid: string;
  createdAtMs: number;
  updatedAtMs: number;
}

function getSecondaryAuth() {
  const existingApp = getApps().find((a) => a.name === 'admin-user-creator');
  const secondaryApp = existingApp ?? initializeApp(firebaseConfig, 'admin-user-creator');
  return getAuth(secondaryApp);
}

function timestampToMs(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (typeof val === 'object' && val !== null && 'toMillis' in val) {
    const fn = (val as { toMillis?: () => number }).toMillis;
    if (typeof fn === 'function') return fn();
  }
  return Date.now();
}

export async function checkUserAccessState(
  user: User,
  tokenVerified?: boolean
): Promise<{ isAdmin: boolean; isDisabled: boolean; isProvisioned: boolean }> {
  const bootstrapped = isBootstrappedAdminEmail(user.email);
  const verified = tokenVerified ?? user.emailVerified;

  let isGoogleSignIn = user.providerData.some((p) => p.providerId === 'google.com');
  try {
    const tokenResult = await user.getIdTokenResult();
    if (tokenResult.signInProvider) {
      isGoogleSignIn = tokenResult.signInProvider === 'google.com';
    }
  } catch {
    // Fallback to providerData check above
  }

  if (bootstrapped) {
    return { isAdmin: true, isDisabled: false, isProvisioned: true };
  }

  if (!verified) {
    return { isAdmin: false, isDisabled: false, isProvisioned: !isGoogleSignIn };
  }

  let isAdmin = false;
  let isDisabled = false;
  let isProvisioned = !isGoogleSignIn;

  try {
    const adminSnap = await getDoc(doc(db, 'admins', user.uid));
    if (adminSnap.exists()) {
      isAdmin = true;
      isProvisioned = true;
    }
  } catch {
    // Non-admin check falls back safely
  }

  try {
    const accountSnap = await getDoc(doc(db, 'managedAccounts', user.uid));
    if (accountSnap.exists()) {
      isProvisioned = true;
      const data = accountSnap.data();
      if (data.status === 'disabled') {
        isDisabled = true;
      }
    }
  } catch {
    // Ignore if doc does not exist
  }

  if (user.email) {
    const cleanEmail = user.email.trim().toLowerCase();
    const key = emailToKey(cleanEmail);
    if (key.length >= 1 && key.length <= BLUEPRINT_LIMITS.ID_MAX_LEN) {
      try {
        const allowSnap = await getDoc(doc(db, 'allowedEmails', key));
        if (allowSnap.exists()) {
          const data = allowSnap.data();
          if (String(data.email || '').toLowerCase() === cleanEmail) {
            isProvisioned = true;
            if (data.status === 'disabled') {
              isDisabled = true;
            } else if (data.role === 'admin') {
              isAdmin = true;
            }
          }
        }
      } catch {
        // Ignore if email is not in allowlist
      }
    }
  }

  if (isDisabled) {
    isAdmin = false;
  }

  return { isAdmin, isDisabled, isProvisioned };
}

async function upsertAllowedEmailDoc(
  adminUid: string,
  email: string,
  role: AccountRole,
  status: AccountStatus
): Promise<void> {
  const cleanEmail = email.trim().toLowerCase().slice(0, BLUEPRINT_LIMITS.EMAIL_MAX_LEN);
  const key = emailToKey(cleanEmail);
  if (key.length < 1 || key.length > BLUEPRINT_LIMITS.ID_MAX_LEN) return;
  const path = `allowedEmails/${key}`;
  const ref = doc(db, 'allowedEmails', key);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        emailKey: key,
        email: cleanEmail,
        role,
        status,
        grantedByUid: adminUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const data = snap.data();
      if (data.role !== role || data.status !== status) {
        await updateDoc(ref, {
          role,
          status,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function syncAllowedEmailsForDirectory(
  adminUid: string,
  accounts: ManagedAccountRecord[]
): Promise<void> {
  for (const acc of accounts) {
    if (!acc.email) continue;
    try {
      await upsertAllowedEmailDoc(adminUid, acc.email, acc.role, acc.status);
    } catch {
      // Non-fatal background backfill for legacy accounts
    }
  }
}

export async function ensureAdminDirectoryEntry(adminUser: User): Promise<void> {
  if (!adminUser.email) return;
  const tokenReady = await ensureFreshVerifiedToken(adminUser);
  if (!tokenReady) return;
  const cleanEmail = clampString(
    adminUser.email.toLowerCase(),
    'admin@school.edu.vn',
    BLUEPRINT_LIMITS.EMAIL_MAX_LEN
  );
  const path = `managedAccounts/${adminUser.uid}`;
  const ref = doc(db, 'managedAccounts', adminUser.uid);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: adminUser.uid,
        email: cleanEmail,
        displayName: clampString(
          adminUser.displayName || cleanEmail.split('@')[0],
          'Quản trị viên',
          BLUEPRINT_LIMITS.DISPLAY_NAME_MAX_LEN
        ),
        role: 'admin',
        status: 'active',
        note: 'Tài khoản Quản trị hệ thống',
        createdByUid: adminUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }

  try {
    await upsertAllowedEmailDoc(adminUser.uid, cleanEmail, 'admin', 'active');
  } catch {
    // Non-fatal for bootstrapped admin
  }
}

export async function listManagedAccounts(): Promise<ManagedAccountRecord[]> {
  const path = 'managedAccounts';
  try {
    const q = query(
      collection(db, 'managedAccounts'),
      where('role', 'in', ['admin', 'user']),
      limit(200)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          uid: String(data.uid || d.id),
          email: String(data.email || ''),
          displayName: String(data.displayName || ''),
          role: (data.role === 'admin' ? 'admin' : 'user') as AccountRole,
          status: (data.status === 'disabled' ? 'disabled' : 'active') as AccountStatus,
          note: String(data.note || ''),
          createdByUid: String(data.createdByUid || ''),
          createdAtMs: timestampToMs(data.createdAt),
          updatedAtMs: timestampToMs(data.updatedAt),
        };
      })
      .sort((a, b) => {
        if (a.role !== b.role) return a.role === 'admin' ? -1 : 1;
        return b.createdAtMs - a.createdAtMs;
      });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function adminCreateManagedAccount(
  adminUser: User,
  input: {
    displayName: string;
    email: string;
    password?: string;
    authMode?: 'password' | 'google_only';
    role: AccountRole;
    note: string;
  }
): Promise<ManagedAccountRecord> {
  const cleanName = clampString(
    input.displayName,
    'Giáo viên',
    BLUEPRINT_LIMITS.DISPLAY_NAME_MAX_LEN
  );
  const cleanEmail = clampString(input.email.toLowerCase(), '', BLUEPRINT_LIMITS.EMAIL_MAX_LEN);
  const cleanNote = input.note.trim().slice(0, BLUEPRINT_LIMITS.NOTE_MAX_LEN);
  const authMode = input.authMode ?? 'password';
  const key = emailToKey(cleanEmail);

  if (key.length < 1 || key.length > BLUEPRINT_LIMITS.ID_MAX_LEN) {
    throw new Error('Địa chỉ email quá dài hoặc không hợp lệ.');
  }

  const tokenReady = await ensureFreshVerifiedToken(adminUser);
  if (!tokenReady) {
    throw new Error(
      'Phiên xác minh email quản trị chưa được làm mới. Vui lòng nhấn "Tải lại" hoặc đăng nhập lại.'
    );
  }

  let newUid: string;
  if (authMode === 'google_only') {
    const existingAllowSnap = await getDoc(doc(db, 'allowedEmails', key));
    if (existingAllowSnap.exists()) {
      throw new Error('Email này đã được cấp quyền trong hệ thống.');
    }
    const syntheticId = `google_${key}`.slice(0, BLUEPRINT_LIMITS.ID_MAX_LEN);
    newUid = syntheticId;
  } else {
    if (!input.password || input.password.length < 6) {
      throw new Error('Mật khẩu ban đầu phải có tối thiểu 6 ký tự.');
    }
    // Create Firebase Auth account on isolated secondary app so admin session stays intact
    const secondaryAuth = getSecondaryAuth();
    const cred = await createUserWithEmailAndPassword(secondaryAuth, cleanEmail, input.password);
    newUid = cred.user.uid;
    try {
      await updateProfile(cred.user, { displayName: cleanName });
      try {
        await sendEmailVerification(cred.user);
      } catch (verifyErr) {
        console.warn('Verification email could not be sent automatically:', verifyErr);
      }
    } finally {
      await signOut(secondaryAuth);
    }
  }

  const accountPath = `managedAccounts/${newUid}`;
  try {
    await setDoc(doc(db, 'managedAccounts', newUid), {
      uid: newUid,
      email: cleanEmail,
      displayName: cleanName,
      role: input.role,
      status: 'active',
      note: cleanNote,
      createdByUid: adminUser.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, accountPath);
  }

  // Provision email in /allowedEmails so Google Sign-In is immediately authorized
  await upsertAllowedEmailDoc(adminUser.uid, cleanEmail, input.role, 'active');

  if (input.role === 'admin' && authMode === 'password') {
    const adminPath = `admins/${newUid}`;
    try {
      await setDoc(doc(db, 'admins', newUid), {
        uid: newUid,
        email: cleanEmail,
        grantedByUid: adminUser.uid,
        createdAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, adminPath);
    }
  }

  const now = Date.now();
  return {
    uid: newUid,
    email: cleanEmail,
    displayName: cleanName,
    role: input.role,
    status: 'active',
    note: cleanNote,
    createdByUid: adminUser.uid,
    createdAtMs: now,
    updatedAtMs: now,
  };
}

export async function adminUpdateManagedAccount(
  adminUid: string,
  target: ManagedAccountRecord,
  updates: {
    displayName?: string;
    role?: AccountRole;
    status?: AccountStatus;
    note?: string;
  }
): Promise<void> {
  const path = `managedAccounts/${target.uid}`;
  const payload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (updates.displayName !== undefined) {
    payload.displayName = clampString(
      updates.displayName,
      target.displayName || 'Người dùng',
      BLUEPRINT_LIMITS.DISPLAY_NAME_MAX_LEN
    );
  }
  if (updates.note !== undefined) {
    payload.note = updates.note.trim().slice(0, BLUEPRINT_LIMITS.NOTE_MAX_LEN);
  }
  if (updates.role !== undefined) {
    payload.role = updates.role;
  }
  if (updates.status !== undefined) {
    if (target.uid === adminUid && updates.status === 'disabled') {
      throw new Error('Không thể tự khóa tài khoản quản trị đang đăng nhập.');
    }
    payload.status = updates.status;
  }

  try {
    await updateDoc(doc(db, 'managedAccounts', target.uid), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }

  const nextRole = updates.role ?? target.role;
  const nextStatus = updates.status ?? target.status;
  if (target.email && (updates.role !== undefined || updates.status !== undefined)) {
    await upsertAllowedEmailDoc(adminUid, target.email, nextRole, nextStatus);
  }

  if (
    updates.role !== undefined &&
    updates.role !== target.role &&
    !target.uid.startsWith('google_')
  ) {
    const adminRef = doc(db, 'admins', target.uid);
    const adminPath = `admins/${target.uid}`;
    if (updates.role === 'admin') {
      try {
        await setDoc(adminRef, {
          uid: target.uid,
          email: clampString(target.email, 'admin@school.edu.vn', BLUEPRINT_LIMITS.EMAIL_MAX_LEN),
          grantedByUid: adminUid,
          createdAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, adminPath);
      }
    } else if (target.uid !== adminUid) {
      try {
        await deleteDoc(adminRef);
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, adminPath);
      }
    }
  }
}

export async function adminDeleteManagedAccount(
  adminUid: string,
  targetUid: string,
  targetEmail?: string
): Promise<void> {
  if (targetUid === adminUid) {
    throw new Error('Không thể tự xóa tài khoản quản trị đang đăng nhập.');
  }
  const accountPath = `managedAccounts/${targetUid}`;
  try {
    await deleteDoc(doc(db, 'managedAccounts', targetUid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, accountPath);
  }

  if (targetEmail) {
    const key = emailToKey(targetEmail);
    if (key.length >= 1 && key.length <= BLUEPRINT_LIMITS.ID_MAX_LEN) {
      const allowPath = `allowedEmails/${key}`;
      try {
        const allowSnap = await getDoc(doc(db, 'allowedEmails', key));
        if (allowSnap.exists()) {
          await deleteDoc(doc(db, 'allowedEmails', key));
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, allowPath);
      }
    }
  }

  try {
    const adminSnap = await getDoc(doc(db, 'admins', targetUid));
    if (adminSnap.exists()) {
      await deleteDoc(doc(db, 'admins', targetUid));
    }
  } catch {
    // Ignore if target was not in /admins
  }
}

export async function adminSendPasswordReset(email: string): Promise<void> {
  const cleanEmail = email.trim().slice(0, BLUEPRINT_LIMITS.EMAIL_MAX_LEN);
  await sendPasswordResetEmail(auth, cleanEmail);
}
