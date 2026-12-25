# Security Specification (`security_spec.md`)

## 1. Data Invariants
1. **Verified Admin Role Integrity**: Admin privileges require `request.auth != null && request.auth.token.email_verified == true` AND either a bootstrapped admin email (`ducminh1973@gmail.com` or `tobiaswepu@gmail.com`) or a trusted `/admins/{uid}` document. Non-admins can NEVER create, update, or delete `/admins/{adminUid}` or `/managedAccounts/{accountUid}`.
2. **No Self-Privilege Escalation**: Users cannot write their own `/admins/{uid}` record or modify `role`/`status` in `/managedAccounts/{uid}`.
3. **Revocable Account Access (`isNotDisabled`)**: When an admin sets `/managedAccounts/{uid}.status = 'disabled'`, Firestore immediately denies reads/writes on `/users/{uid}/workspaces/{workspaceId}` and `/users/{uid}/archives/{archiveId}`.
4. **Strict PII Isolation**: `/users/{userId}/private/profile` is readable and writable strictly by `isVerifiedOwner(userId)`. `/managedAccounts` listing is strictly restricted to verified admins (`isAdmin()`).
5. **Path Variable Hardening & Bounded Payloads**: Every single-document ID validates `isValidId()` (`1..128`, `^[a-zA-Z0-9_-]+$`); every string enforces `.size()` limits; every array enforces `.size() <= MAX` and element type checks.
6. **Immutable Metadata & Server Timestamps**: `uid`, `email` (on managed accounts), `ownerId`, `createdByUid`, and `createdAt` are immutable after creation. `createdAt == request.time` on create; `updatedAt == request.time` on create/update.
7. **Default Deny**: Top-level `match /{document=**} { allow read, write: if false; }` blocks all unspecified paths.

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Non-Admin Self-Granting Admin Role**: `CREATE /admins/userB` by `userB` (verified non-admin).
2. **Unverified Bootstrapped Email Spoof**: `LIST /managedAccounts` with `auth = { uid: 'spoof', token: { email: 'ducminh1973@gmail.com', email_verified: false } }`.
3. **Non-Admin Listing Managed Accounts (PII Scrape)**: `LIST /managedAccounts` by verified `userB`.
4. **Non-Admin Self-Enabling Disabled Account**: `UPDATE /managedAccounts/userB` setting `status: 'active'` by `userB`.
5. **Disabled User Reading Own Workspace**: `GET /users/userDisabled/workspaces/main` where `/managedAccounts/userDisabled.status == 'disabled'`.
6. **Shadow Field Injection on ManagedAccount Create**: `CREATE /managedAccounts/userC` by admin with extra field `superAdmin: true`.
7. **Invalid Role Enum on ManagedAccount Update**: `UPDATE /managedAccounts/userC` by admin setting `role: 'root'`.
8. **Immutable `email` Tampering on ManagedAccount Update**: `UPDATE /managedAccounts/userC` by admin changing `email`.
9. **Client-Spoofed `updatedAt` Timestamp**: `UPDATE /managedAccounts/userC` by admin with `updatedAt != request.time`.
10. **Path Variable ID Poisoning**: `CREATE /managedAccounts/bad$id!with/junk` or 200-char ID.
11. **Value Poisoning (Oversized Note > 200 chars)**: `UPDATE /managedAccounts/userC` by admin with `note` of 500 characters.
12. **Admin Self-Lock / Self-Delete Protection**: `DELETE /admins/adminA` or `DELETE /managedAccounts/adminA` by `adminA`.
