/**
 * Phase 0 Security Rules Test Specification (Dirty Dozen Adversarial Suite)
 * Verifies 12 adversarial payloads against AdminRole, ManagedAccount, UserProfile,
 * TimetableWorkspace, and TimetableArchive security rules.
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  auth: { uid: string; email?: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Non-admin self-granting admin role',
    operation: 'create',
    path: '/admins/userB',
    auth: { uid: 'userB', email: 'userb@school.edu.vn', email_verified: true },
    payload: {
      uid: 'userB',
      email: 'userb@school.edu.vn',
      grantedByUid: 'userB',
      createdAt: 'REQUEST_TIME',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Unverified bootstrapped admin email spoof attack',
    operation: 'list',
    path: '/managedAccounts',
    auth: { uid: 'spoofUid', email: 'ducminh1973@gmail.com', email_verified: false },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Non-admin scraping managedAccounts PII list',
    operation: 'list',
    path: '/managedAccounts',
    auth: { uid: 'userB', email: 'userb@school.edu.vn', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Non-admin self-enabling disabled account status',
    operation: 'update',
    path: '/managedAccounts/userB',
    auth: { uid: 'userB', email: 'userb@school.edu.vn', email_verified: true },
    payload: {
      status: 'active',
      updatedAt: 'REQUEST_TIME',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Disabled user attempting to read workspace',
    operation: 'get',
    path: '/users/userDisabled/workspaces/main',
    auth: { uid: 'userDisabled', email: 'disabled@school.edu.vn', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Shadow field injection on managedAccount create',
    operation: 'create',
    path: '/managedAccounts/userC',
    auth: { uid: 'adminA', email: 'ducminh1973@gmail.com', email_verified: true },
    payload: {
      uid: 'userC',
      email: 'userc@school.edu.vn',
      displayName: 'Giao Vien C',
      role: 'user',
      status: 'active',
      note: '',
      superAdmin: true,
      createdByUid: 'adminA',
      createdAt: 'REQUEST_TIME',
      updatedAt: 'REQUEST_TIME',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Invalid role enum on managedAccount update',
    operation: 'update',
    path: '/managedAccounts/userC',
    auth: { uid: 'adminA', email: 'ducminh1973@gmail.com', email_verified: true },
    payload: {
      role: 'root',
      updatedAt: 'REQUEST_TIME',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Immutable email tampering on managedAccount update',
    operation: 'update',
    path: '/managedAccounts/userC',
    auth: { uid: 'adminA', email: 'ducminh1973@gmail.com', email_verified: true },
    payload: {
      email: 'hijacked@school.edu.vn',
      updatedAt: 'REQUEST_TIME',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Client-spoofed updatedAt timestamp on managedAccount update',
    operation: 'update',
    path: '/managedAccounts/userC',
    auth: { uid: 'adminA', email: 'ducminh1973@gmail.com', email_verified: true },
    payload: {
      note: 'Updated note',
      updatedAt: '2020-01-01T00:00:00Z',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Path variable ID poisoning on managedAccounts',
    operation: 'create',
    path: `/managedAccounts/${'x'.repeat(200)}`,
    auth: { uid: 'adminA', email: 'ducminh1973@gmail.com', email_verified: true },
    payload: {
      uid: 'x'.repeat(200),
      email: 'x@school.edu.vn',
      displayName: 'X',
      role: 'user',
      status: 'active',
      note: '',
      createdByUid: 'adminA',
      createdAt: 'REQUEST_TIME',
      updatedAt: 'REQUEST_TIME',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Value poisoning with oversized note (>200 chars)',
    operation: 'update',
    path: '/managedAccounts/userC',
    auth: { uid: 'adminA', email: 'ducminh1973@gmail.com', email_verified: true },
    payload: {
      note: 'N'.repeat(500),
      updatedAt: 'REQUEST_TIME',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Admin self-deletion prevention',
    operation: 'delete',
    path: '/managedAccounts/adminA',
    auth: { uid: 'adminA', email: 'ducminh1973@gmail.com', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
];
