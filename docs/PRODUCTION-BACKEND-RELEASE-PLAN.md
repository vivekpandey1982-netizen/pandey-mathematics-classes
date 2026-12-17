# PMC Production Backend Release Plan

Status: **PREPARATION ONLY — NOT APPROVED FOR PRODUCTION EXECUTION**

Target Firebase project: `pandey-mathematics-classes`  
Region: `asia-south2`  
Runtime: Node.js 22  
Release source: `release/pmc-production-reconciliation-v1`  
Companion website release: PR29, pending separate owner approval.

## Safety boundary

This document and the companion `firebase.production.deploy.json` are release preparation artifacts only. Creating them does not deploy or authorize deployment. Do not run Firebase deployment commands until the owner explicitly approves the exact production operation.

Never print, copy into logs, or request secret values. Do not migrate, overwrite, delete, or bulk-edit Firestore documents as part of this release.

## Verified starting point

- Production currently has 14 Functions in `asia-south2`, Node.js 22.
- Staging has 33 Functions. All 14 production function names exist in staging; staging has 19 additional functions.
- Ten of the 14 shared Functions have newer implementations in the release source; four were identical in the source comparison.
- The staging backend workflow deploys only to `pmc-staging-2014`; it is not a production deployment workflow.
- Production Firestore rules are older than the release rules.
- The release defines four composite indexes; production was observed without the newer required composite indexes.
- Razorpay source explicitly enforces Test Mode. Live payments are out of scope.

## Function deployment manifest

### Existing production Functions — update from the reviewed release source

The names below already exist in production. Deploying the release source updates their implementations; preserve their public names and region.

1. `adminApplyExamAnswerKeyCorrection`
2. `adminGetExam`
3. `adminGetExamAttemptAudit`
4. `adminListExamStudents`
5. `adminPreviewExamAnswerKeyCorrection`
6. `adminRegradeExamAttempt`
7. `adminSaveExam`
8. `adminSetExamAvailability`
9. `adminSetStudentLifecycle`
10. `getActiveExamSession`
11. `getAvailableSecureExams`
12. `saveExamProgress`
13. `startExam`
14. `submitExam`

### New production Functions — create from the reviewed release source

1. `adminGrantCommercialEntitlement`
2. `adminListCommercialEntitlements`
3. `adminListTestSeries`
4. `adminListTestSeriesExams`
5. `adminReleaseExamAnswers`
6. `adminRestoreCommercialEntitlement`
7. `adminRevokeCommercialEntitlement`
8. `adminSaveTestSeries`
9. `completeCommercialStudentRegistration`
10. `createRazorpayOrder`
11. `getCommercialStudentProfile`
12. `getMyCommercialExamHistory`
13. `getMyCommercialTestSeries`
14. `getMyExamAttemptResult`
15. `getMyPmcExamHistory`
16. `getMyTestSeries`
17. `getPublicTestSeries`
18. `razorpayWebhook`
19. `verifyRazorpayPayment`

Expected final inventory: **33 Functions**. Before deployment, compare the live inventory again; do not delete any unexpected production Function. Check all three Razorpay secret resources and function service-account access by metadata only, without displaying values.

## Firestore index manifest

The release source contains these four composite indexes:

| Collection | Fields, in order |
|---|---|
| `quizzes` | `targetClass ASC`, `active ASC`, `quizMode ASC` |
| `exams` | `targetClass ASC`, `status ASC` |
| `commercialEntitlements` | `uid ASC`, `status ASC` |
| `examSessions` | `studentUid ASC`, `status ASC` |

Create missing indexes only. Wait for each new index to reach `READY` before moving to dependent query validation. Do not remove existing indexes as part of this release.

## Required release order

1. **Freeze and snapshot:** record current production Function names/configuration, current published Firestore ruleset ID, index inventory, and Cloudflare production commit. Confirm a recoverable Firestore backup/snapshot and an agreed recovery owner before any write operation.
2. **Preflight:** confirm the exact project ID is `pandey-mathematics-classes`, region is `asia-south2`, runtime is Node.js 22, source commit is the approved release commit, and credentials are least-privilege. Stop on any mismatch.
3. **Indexes:** add the four release indexes that are missing; wait for `READY`; verify representative queries.
4. **Functions:** deploy the reviewed 33-function source. Confirm all 14 existing names remain present and 19 new names appear. Confirm region/runtime, callable health, secret bindings, and logs without exposing secret values. Do not delete unlisted functions.
5. **Website:** only after Functions are healthy, release the compatible website through the separately approved PR29 → `cloudflare-preview` process. Confirm the built client points to production Firebase.
6. **Rules:** after the compatible website is live and callable checks pass, publish the stricter release rules. This ordering avoids breaking an older student client that still reads its own raw `examAttempts` document. Immediately verify approved PMC student access, admin access, commercial profile ownership, and denial of direct student raw-attempt reads.
7. **Post-release:** verify student login, resources, practice quizzes, exam discovery, active session resume/save/submit, PMC history and detailed review, commercial catalogue/entitlements/history, admin CBT operations, and audit records using designated test accounts. Confirm existing student records and submitted attempts remain intact.

Do not combine the website merge with a Firebase deployment unless the owner approves each action explicitly.

## Rollback and stop conditions

- Stop if project ID, source SHA, region, runtime, secret bindings, or expected Function inventory differs from the approved manifest.
- Stop if any required index fails or remains building beyond the agreed window.
- Stop if callable health checks fail, existing student history is inaccessible, or a security rule blocks an intended authorized workflow.
- Function rollback requires a known-good source revision and redeployment plan; do not delete Functions to roll back.
- Rules rollback must use the recorded prior published ruleset/source and be explicitly approved. Reverting to older rules can re-open direct raw-attempt access, so treat it as a security exception, not an automatic response.
- Index rollback is not part of the immediate release; do not remove indexes during incident response.
- No Firestore data migration is currently specified or authorized.

## Explicitly out of scope

- Production Hosting deployment.
- Firestore data copy/migration or destructive cleanup.
- Razorpay Live Mode or live payment credentials.
- Changes to `main` or `cloudflare-preview` without separate explicit approval.
- Any production Firebase or Cloudflare action without separate explicit approval.

## Approval record

No production execution is authorized by this plan. Before execution, obtain explicit approval for the exact target project, source commit, operation set, and release window.
