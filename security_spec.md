# JARVIS Security Specification (Phase 0)

## Data Invariants
1. Every document across all collections belongs strictly to a single authenticated, email-verified user (`ownerId == request.auth.uid`, or `uid == userId == request.auth.uid` for `/users/{userId}`).
2. Subcollection `/conversations/{conversationId}/messages/{messageId}` enforces the Master Gate: the parent conversation document must exist and be owned by `request.auth.uid`.
3. Every string and array has strict upper size bounds; document IDs match `^[a-zA-Z0-9_\-]+$` (<= 128 chars).
4. Timestamps (`createdAt`, `updatedAt`) must equal `request.time` on write; `createdAt` and `ownerId` are immutable after creation.
5. Terminal task states (`completed`, `rejected`) lock further updates to prevent retrospective state tampering.
6. All `allow list` rules evaluate `resource.data.ownerId == request.auth.uid` (never delegating filtering solely to the client).

## Adversarial Test Payloads ("Dirty Dozen")
1. **Unauthenticated read/write**: `auth = null` attempting `get(/memories/m1)` -> `PERMISSION_DENIED`.
2. **Unverified email write**: `auth = { uid: 'u1', token: { email_verified: false } }` creating a memory -> `PERMISSION_DENIED`.
3. **Cross-tenant read**: `u2` attempting `get(/users/u1)` or `get(/memories/m1)` owned by `u1` -> `PERMISSION_DENIED`.
4. **Cross-tenant list scraping**: `u2` querying `/tasks` without `where('ownerId', '==', 'u2')` -> `PERMISSION_DENIED`.
5. **Identity spoofing on create**: `u1` creating `/tasks/t1` with `ownerId: 'u2'` -> `PERMISSION_DENIED`.
6. **Owner mutation on update**: `u1` updating `/tasks/t1` to change `ownerId` to `'u2'` -> `PERMISSION_DENIED`.
7. **Shadow / ghost field injection**: `u1` creating `/users/u1` with `{ ...valid, isAdmin: true }` -> `PERMISSION_DENIED` (`hasOnly` blocks unknown keys).
8. **ID poisoning**: `u1` creating `/memories/${'a'.repeat(200)}` or `/memories/bad$id` -> `PERMISSION_DENIED`.
9. **Denial-of-wallet oversized string**: `u1` creating `/memories/m1` with `content` > 1000 chars -> `PERMISSION_DENIED`.
10. **Unbounded array injection**: `u1` creating `/tasks/t1` with `steps` array of 25 items (> 10 limit) -> `PERMISSION_DENIED`.
11. **Backdated/forged timestamp**: `u1` creating `/activities/a1` with `createdAt: new Date(0)` instead of `serverTimestamp()` -> `PERMISSION_DENIED`.
12. **Terminal state tampering**: `u1` updating `/tasks/t1` after `status == 'completed'` back to `'pending'` -> `PERMISSION_DENIED`.
