# Agent context (living)

**Purpose:** Single source of truth so any agent (or human) can pick up this repo without chat history.

**Rule (SunVeda, all projects):** Update this file **at least once per active workday** while the project is the focus, and **immediately** on any major direction change (scope, stack, blockers, live URL, merge policy). Prefer a short dated entry at the top of Status over rewriting the whole file.

Do not put secrets here. Env var *names* and where they live are fine. Never put biometric samples, embeddings, or consent artifacts in git.

---

## What this product is

**Familiar** — private SunVeda app that helps kids learn from faces and voices they trust. Ingests videos and re-renders them so a **registered, consented parent** appears and speaks (voice conversion + face/identity swap) instead of the original presenter.

Repo: https://github.com/sunveda/familiar

## Owner / bots

- Product owner: Sarveshwar Singh (SunVeda)
- Specialist bot: **Familiar**
- Standards: **Chief of Engineering**
- Coordination: **Chief of Staff**

## Stack (locked / scaffold)

- TypeScript monorepo (`apps/` ingest · convert · review-api placeholders; `packages/shared` types)
- Docs-first: consent, guardian flow, threat model, auth/tenancy stubs
- **No ML conversion** in tree yet — convert path is job-queue stubs only
- **Auth:** stub tenancy only (`docs/auth-tenancy.md`). Production IdP / OIDC / JWT **blocked**
- Safety rails required: consent records, enrollment scope, fail-closed family checks — see README + CONTRIBUTING

## Current status (2026-12-31)

- After [#297](https://github.com/sunveda/familiar/pull/297), guardians can [filter linked enrollments by warning](web-client.md#review-linked-enrollment-warnings). Counts overlap by reason. Withdrawal and cleanup permissions are unchanged.

- After [#296](https://github.com/sunveda/familiar/pull/296), guardians can filter a current receipt by displayed enrollment status. Active and pending counts exclude unverified records. Withdrawal still covers the entire receipt.

- After [#295](https://github.com/sunveda/familiar/pull/295), guardians can compare affected enrollment types before withdrawing consent in the local demo. Counts are advisory. Withdrawal still checks current records independently.

- After [#294](https://github.com/sunveda/familiar/pull/294), readers can step between matching UTC days for the same approved source inside the original range. Dates are recalculated from eligible catalog metadata.

- After [#293](https://github.com/sunveda/familiar/pull/293), each UTC daily count can open the matching approvals for that source. Returning restores the grouped search and focus. This uses only loaded catalog metadata.

- After [#292](https://github.com/sunveda/familiar/pull/292), grouped results can show approval counts on each matching UTC date. This uses only the filtered catalog. Lowering the minimum to two returns focus to the date toggle when the selector disappears.

- After [#291](https://github.com/sunveda/familiar/pull/291), guardians can narrow grouped approvals by the number of distinct UTC dates with at least one matching approval. This uses the loaded family catalog.

- After [#290](https://github.com/sunveda/familiar/pull/290), grouped approval searches can show sources with matches on different UTC dates. The web client shows the earliest and latest matching dates using the current family catalog.

- After [#289](https://github.com/sunveda/familiar/pull/289), parents can rank grouped sources by the number of matching approvals. The web client uses the loaded family catalog and preserves the selected order when returning from a group.

- After [#288](https://github.com/sunveda/familiar/pull/288), [approval search](web-client.md) can require two matches for one source within the current filters. Counts use the eligible family catalog and update on refresh.

## 2026-12-30

- After [#287](https://github.com/sunveda/familiar/pull/287), [expanded approvals](web-client.md) can return to the prior source grouping. The browser reapplies the current filters to the eligible catalog.

- After [#286](https://github.com/sunveda/familiar/pull/286), [grouped approval search](web-client.md) can show all filtered matches for one exact source, including tied approvals, using the current eligible catalog.

- After [#285](https://github.com/sunveda/familiar/pull/285), [approved lesson search](web-client.md) can compare the earliest and latest matching approvals of an exact source from either grouped view.
- After [#284](https://github.com/sunveda/familiar/pull/284), the [approved lesson search](web-client.md) can show the oldest match per exact source within the current filters. Comparing approvals still checks every eligible version of that source.
- After [#283](https://github.com/sunveda/familiar/pull/283), [full review lists](web-client.md#find-jobs-for-one-source-or-enrollment) can filter by a minimum UTC calendar day gap. Both date lists and range previews use the same threshold.
- After [#282](https://github.com/sunveda/familiar/pull/282), guardians can [sort a complete review list by the gap between UTC dates](web-client.md#find-jobs-for-one-source-or-enrollment). Ties use the latest selected timestamp and then job ID.
- After [#281](https://github.com/sunveda/familiar/pull/281), guardians can [compare request and update days](web-client.md#find-jobs-for-one-source-or-enrollment) before choosing a date range. Full lists use the UTC days of both timestamps and keep the choice when switching date fields.

- After [#280](https://github.com/sunveda/familiar/pull/280), [UTC comparisons](web-client.md#find-jobs-for-one-source-or-enrollment) count distinct jobs across the two filtered lists, including previews for wider dates and the original range. Each shared job counts once.

- After [#279](https://github.com/sunveda/familiar/pull/279), guardians can [continue from the last unique job](web-client.md#find-jobs-for-one-source-or-enrollment) directly to the first difference in the other date list. The selected filters and sort direction stay in place.
- After [#278](https://github.com/sunveda/familiar/pull/278), guardians can [hide jobs shared by both date lists](web-client.md#find-jobs-for-one-source-or-enrollment) while comparing requests with updates. The comparison totals still include shared jobs.
- After [#277](https://github.com/sunveda/familiar/pull/277), guardians can [expand both UTC boundaries](web-client.md#find-jobs-for-one-source-or-enrollment) in one step when the two filtered lists have earlier and later dates. The preview includes intervening jobs. Restoring the original range works across lists.

- After [#276](https://github.com/sunveda/familiar/pull/276), guardians can [follow a job between UTC date lists](web-client.md#find-jobs-for-one-source-or-enrollment). The job must match both filtered lists. Switching keeps focus on that job even when its position changes. This uses the loaded metadata only.
- After [#275](https://github.com/sunveda/familiar/pull/275), guardians can [preview one job’s date change](web-client.md#find-jobs-for-one-source-or-enrollment) on demand. Opening a preview keeps the dates and selection in place and uses the loaded history.

- After [#274](https://github.com/sunveda/familiar/pull/274), guardians can [preview restored date results](web-client.md#find-jobs-for-one-source-or-enrollment) using the current filters. Counts update after a search change without another read.

- After [#273](https://github.com/sunveda/familiar/pull/273), guardians can [preview both list counts](web-client.md#find-jobs-for-one-source-or-enrollment) before expanding the UTC range. The preview uses the loaded jobs, active filters and catalog groups.

- After [#272](https://github.com/sunveda/familiar/pull/272), guardians can [include several earlier or later days](web-client.md#find-jobs-for-one-source-or-enrollment) from the current results at once. The date comparison counts distinct UTC days, respects filters and keeps the original range available.

- After [#271](https://github.com/sunveda/familiar/pull/271), guardians can [restore the original UTC dates](web-client.md#find-jobs-for-one-source-or-enrollment) after adding several job days across both lists. The page retains just one original range locally.

- After [#270](https://github.com/sunveda/familiar/pull/270), a guardian can [extend a UTC range](web-client.md#find-jobs-for-one-source-or-enrollment) to include the other timestamp of one job, keeping focus and the other filters. This uses the current family results locally.

- After [#269](https://github.com/sunveda/familiar/pull/269), [date comparisons](web-client.md#find-jobs-for-one-source-or-enrollment) explain whether the other timestamp is outside the UTC range or the matching approval for that source is missing under the other date filter.

- After [#268](https://github.com/sunveda/familiar/pull/268), a [date comparison](web-client.md#find-jobs-for-one-source-or-enrollment) can jump directly to the first job unique to the other list even when the current list is empty. The destination uses its own date ordering and catalog grouping.

- After [#267](https://github.com/sunveda/familiar/pull/267), guardians can jump between [jobs unique to one date list](web-client.md#find-jobs-for-one-source-or-enrollment) in display order. Focus moves without opening details or changing any decision.

- After [#266](https://github.com/sunveda/familiar/pull/266), [review rows](web-client.md#find-jobs-for-one-source-or-enrollment) identify which jobs appear in both date lists and which appear in just one. The same filtered job IDs drive the counts and row labels.

- After [#265](https://github.com/sunveda/familiar/pull/265), full review lists show how many jobs were requested, updated or present in both lists for the same UTC range. Guardians can switch lists even when the current one is empty.

- After [#264](https://github.com/sunveda/familiar/pull/264), guardians can filter and sort full review lists by the original request or the most recent status change. Switching between the two keeps the UTC bounds and uses only the jobs already loaded.

- After [#263](https://github.com/sunveda/familiar/pull/263), [family progress](web-client.md#check-family-review-progress) flags incomplete stop counts even when the total stayed the same. The comparison still reports every change it can verify.

- After [#262](https://github.com/sunveda/familiar/pull/262), [family progress](web-client.md#check-family-review-progress) separates failed and cancelled conversions when the local API reports that breakdown. Each shortcut checks the current list.

- After [#261](https://github.com/sunveda/familiar/pull/261), guardians can widen a [history search](web-client.md) by clearing just the source and enrollment, even when a pair returns no matches.

- After [#260](https://github.com/sunveda/familiar/pull/260), [past decisions](web-client.md) can show approvals and rejections together for one source and enrollment in the filtered family history.

- After [#259](https://github.com/sunveda/familiar/pull/259), [review history](web-client.md) can switch between decisions and stopped conversions for the same source and enrollment, preserving requester and dates.

- After [#258](https://github.com/sunveda/familiar/pull/258), [stopped conversion history](web-client.md) can compare repeated stops for the same source and enrollment within the filtered family list.

- After [#257](https://github.com/sunveda/familiar/pull/257), [stopped conversion history](web-client.md) filters cancellations by recorded reason and counts matches under the current filters. Unknown codes stay private. No additional API requests.

- After [#256](https://github.com/sunveda/familiar/pull/256), [guardian previews](web-client.md) can compare queued, running and review-ready counts before withdrawing consent or removing one enrollment. Only the final action changes the synthetic jobs.

- After [#255](https://github.com/sunveda/familiar/pull/255), [enrollment removal](web-client.md#revoke-one-enrollment) can show the conversions cancelled by that request and compare the last visible estimate. Cleanup retries report only their own cancellations.

- After [#254](https://github.com/sunveda/familiar/pull/254), guardians can [compare enrollment removal results](web-client.md#revoke-one-enrollment) with the last visible lesson estimate. A cleanup retry discards the earlier estimate.

- After [#253](https://github.com/sunveda/familiar/pull/253), guardians can hide empty lists on [Home](web-client.md). Unknown counts remain accessible. The changed-count view still includes newly empty lists.

- After [#252](https://github.com/sunveda/familiar/pull/252), [job activity](web-client.md#inspect-recorded-job-activity) points out adjacent records with equal or decreasing times. Receipt checks and API order stay unchanged.

- After [#251](https://github.com/sunveda/familiar/pull/251), guardians can [find recorded events](web-client.md#inspect-recorded-job-activity) by UTC date across all types or within a selected type. Dates stay local to the open history. Receipt matching and visibility still use the complete list.

- After [#250](https://github.com/sunveda/familiar/pull/250), [job activity](web-client.md#inspect-recorded-job-activity) can return focus to the exact shortcut or cleared search field that opened a record. Returning makes no request. The return position expires with the open history.

- After [#249](https://github.com/sunveda/familiar/pull/249), guardians can [browse recorded activity by event type](web-client.md#inspect-recorded-job-activity). The local index uses full history positions and clears when the history is refreshed or closed.

- After [#248](https://github.com/sunveda/familiar/pull/248), guardians can [compare every differing position](web-client.md) in two activity reads and jump to the current entry. Only positions and changed field names remain from the comparison. No new requests, receipts or media.

- After [#247](https://github.com/sunveda/familiar/pull/247), [job activity](web-client.md#inspect-recorded-job-activity) marks all entries that share an event ID. Guardians can inspect each position locally. This does not establish a receipt match.

- After [#246](https://github.com/sunveda/familiar/pull/246), guardians can [find one event by ID](web-client.md#inspect-recorded-job-activity) within the open job activity. The search stays local to the list and never resolves a duplicate ID by guessing.

- After [#245](https://github.com/sunveda/familiar/pull/245), [job activity](web-client.md#inspect-recorded-job-activity) identifies the first differing position after refresh. Shorter histories and duplicate IDs get separate messages. Comparison uses the loaded records only.

- After [#244](https://github.com/sunveda/familiar/pull/244), the [family progress check](web-client.md#check-family-review-progress) keeps keyboard focus during a read. Repeated activation waits for the current read to finish. No change to visibility or clearing behavior.

- After [#243](https://github.com/sunveda/familiar/pull/243), [job activity](web-client.md#inspect-recorded-job-activity) lets guardians reach the first added entry and return to the refresh control by keyboard. Navigation stays within the loaded records.

- After [#242](https://github.com/sunveda/familiar/pull/242), [job activity](web-client.md#inspect-recorded-job-activity) can refresh in place. Only an unchanged prefix with distinct event IDs gets added-record labels. No catalog or permission changes.

- After [#241](https://github.com/sunveda/familiar/pull/241), narrow screens stack guardian record values below their labels. This keeps job details, receipt dates and impact counts readable with enlarged text.

- After [#240](https://github.com/sunveda/familiar/pull/240), [job activity](web-client.md#inspect-recorded-job-activity) links a matched decision and a verified later hide to their positions in the loaded history. No extra requests or changes to catalog access.

- After [#239](https://github.com/sunveda/familiar/pull/239), [family progress](web-client.md#check-family-review-progress) compares suspension notices separately from counts. A missing notice never grants permission. Returning from a decision restores focus with the refreshed row unless the guardian has moved on.

- After [#238](https://github.com/sunveda/familiar/pull/238), carry the Prettier 3.10.1 update from [#35](https://github.com/sunveda/familiar/pull/35) onto the current workspace lockfile. Keep the existing TypeScript and Node definitions. No runtime or consent changes.

- After [#237](https://github.com/sunveda/familiar/pull/237), [family progress](web-client.md#check-family-review-progress) names which summary lacked the rejection and missing-approval split, including when other totals changed. No additional reads or persistence.

- After [#236](https://github.com/sunveda/familiar/pull/236), guardians can [choose a comparison by job and time](web-client.md#compare-two-approvals) from the same source. Switching uses the loaded catalog and clears earlier decision results.

- After [#235](https://github.com/sunveda/familiar/pull/235), [approval comparisons](web-client.md#compare-two-approvals) identify your own conversion requests. A single match can receive keyboard focus without another read or disclosure of guardian IDs.

- After [#234](https://github.com/sunveda/familiar/pull/234), [Lesson sources](web-client.md#register-and-stage-a-lesson-source) can locate a pending draft without a service request. The shortcut preserves retry keys and family history counts.

- After [#233](https://github.com/sunveda/familiar/pull/233), [unconfirmed registrations](web-client.md#register-and-stage-a-lesson-source) can be narrowed to one exact reference before a receipt check. Changing the match mode retires an in-flight check.

- After [#232](https://github.com/sunveda/familiar/pull/232), guardians can [navigate receipt results](web-client.md#register-and-stage-a-lesson-source) by status without network reads or confirming a registration.

- After [#231](https://github.com/sunveda/familiar/pull/231), a stopped [receipt check](web-client.md#register-and-stage-a-lesson-source) can resume at the first unverified reference while the visible list and original retry keys remain unchanged.

- After [#230](https://github.com/sunveda/familiar/pull/230), [visible unconfirmed lessons](web-client.md#register-and-stage-a-lesson-source) support a read-only receipt check. Only individual confirmation clears a retry key.

- After [#229](https://github.com/sunveda/familiar/pull/229), [unconfirmed registrations](web-client.md#register-and-stage-a-lesson-source) can be searched locally before or after checking family history. Registration keys and drafts stay unchanged.

- After [#228](https://github.com/sunveda/familiar/pull/228), [Dev settings](web-client.md#register-and-stage-a-lesson-source) warns before changing sessions with unresolved registrations. A blocked save leaves the current guardian and retry keys intact.

- After [#227](https://github.com/sunveda/familiar/pull/227), [unconfirmed registrations](web-client.md#register-and-stage-a-lesson-source) can look up one original receipt without replacing a different draft or retrying registration.

- After [#226](https://github.com/sunveda/familiar/pull/226), [staged lessons](web-client.md#queue-a-staged-lesson) flag unconfirmed conversions saved in this tab. When this tab cannot keep the request, the form prompts the guardian to check the receipt before leaving. Lookup remains manual.

- After [#225](https://github.com/sunveda/familiar/pull/225), [profile selection](web-client.md#queue-a-staged-lesson) supports an explicit refresh of the guardian’s eligible enrollments without submitting a job.

- [Approved lesson search](web-client.md) now compares consecutive full lists on manual refresh and marks newly listed approvals. Removed lessons appear only as a count.

- After [#223](https://github.com/sunveda/familiar/pull/223), [single-enrollment confirmations](web-client.md#inspect-consent-and-linked-enrollments) show how many approved lessons actually left the family list during revocation or deletion. An unavailable count leaves the confirmation intact.

- After [#222](https://github.com/sunveda/familiar/pull/222), the [single-enrollment prompt](web-client.md#inspect-consent-and-linked-enrollments) compares successive lesson and conversion estimates before revocation or deletion. Failed checks clear both estimates.

- After [#221](https://github.com/sunveda/familiar/pull/221), [withdrawal confirmations](web-client.md#inspect-consent-and-linked-enrollments) can report the number of approved lessons removed from the family list. The preview remains optional.

- After [#220](https://github.com/sunveda/familiar/pull/220), [Home progress](web-client.md#check-family-review-progress) opens rejected decisions directly. Older summaries with an incomplete breakdown show a manual check without a guessed count.

- After [#219](https://github.com/sunveda/familiar/pull/219), [Home progress](web-client.md#check-family-review-progress) shows the last two checks side by side on request. The comparison clears with the summary and never counts an unavailable catalog check as zero.

## Current status (2026-12-28)

- After [#218](https://github.com/sunveda/familiar/pull/218), [progress totals](api-contracts.md) include the unlisted count only on request. Older clients retain their strict response shape. The new client still supports older servers.

- After [#217](https://github.com/sunveda/familiar/pull/217), [Home progress](web-client.md#check-family-review-progress) counts approvals missing from the catalog separately from rejections. Older summaries retain the manual check.

- After [#216](https://github.com/sunveda/familiar/pull/216), [Home progress](web-client.md#check-family-review-progress) can show just the lists with changed counts, including decreases to zero. Filtering is local and resets with the next check.

- After [#215](https://github.com/sunveda/familiar/pull/215), [demo receipt warnings](web-client.md#start-a-pending-demo-enrollment) identify the previous policy or grant time and distinguish added and missing purposes for starts and sample activations.

- After [#214](https://github.com/sunveda/familiar/pull/214), [demo enrollment](web-client.md#start-a-pending-demo-enrollment) rechecks the selected grant before confirming the link. A change keeps removal available and pauses new starts and sample activation until refresh.

- After [#213](https://github.com/sunveda/familiar/pull/213), [sample activation](web-client.md#activate-a-synthetic-sample) checks that the latest receipt still matches the selected grant before showing success. A changed grant prompts review without another write.
- After [#212](https://github.com/sunveda/familiar/pull/212), [linked enrollment warnings](web-client.md#review-linked-enrollment-warnings) flag active or pending records that conflict with a withdrawal or lack required scopes. Cleanup stays available.
- After [#211](https://github.com/sunveda/familiar/pull/211), [past decisions](web-client.md#inspect-a-decision) can isolate repeated approvals for a single unlisted source within the active filters. This uses the existing checked snapshot.
- After [#210](https://github.com/sunveda/familiar/pull/210), [past decisions](web-client.md#inspect-a-decision) can filter missing approvals to sources with no listed lesson anywhere in the last verified family catalog. A listing outside the current filters still counts.

- After [#209](https://github.com/sunveda/familiar/pull/209), the [past decision results](web-client.md#inspect-a-decision) identify the active catalog group and any exact source in the focused heading, even when both groups have the same number of approvals.

- After [#208](https://github.com/sunveda/familiar/pull/208), [past decisions](web-client.md#inspect-a-decision) can jump to approvals for one exact source in the opposite catalog group and clear just that source filter. Reuses verified metadata.

- After [#207](https://github.com/sunveda/familiar/pull/207), [past decisions](web-client.md#inspect-a-decision) can isolate exact source references with both listed and absent approvals. All active filters apply to both groups. Local metadata only.

- After [#206](https://github.com/sunveda/familiar/pull/206), [catalog comparisons](web-client.md#inspect-a-decision) show how many approvals match the other listing status. Switch groups without losing the current filters or reloading the catalog. Local metadata only.

- After [#205](https://github.com/sunveda/familiar/pull/205), [catalog comparison](web-client.md#inspect-a-decision) supports stepping through matching approvals in the last checked order. Each selection reads the decision again. Returning to the list refreshes membership. Synthetic metadata only.

- After [#204](https://github.com/sunveda/familiar/pull/204), [Home progress](web-client.md#check-family-review-progress) can open a fresh comparison of past approvals with the catalog. Rejections also count as decisions, so the shortcut shows no inferred total. Local metadata only.

- After [#203](https://github.com/sunveda/familiar/pull/203), [job activity](web-client.md#inspect-recorded-job-activity) can distinguish a later recorded hide from an ambiguous sequence after an approval. Uses the existing read only. No actor or current eligibility is inferred.

- After [#202](https://github.com/sunveda/familiar/pull/202), opening a [filtered approval](web-client.md#inspect-a-decision) highlights a listing change since the full catalog check. An unavailable status stays unknown. A different decision invalidates the comparison. No extra requests or writes.

- After [#201](https://github.com/sunveda/familiar/pull/201), [past decisions](web-client.md#inspect-a-decision) can filter approval history against the complete family catalog. Contradictory records withhold the filtered results. No new write or media requests.

- After [#200](https://github.com/sunveda/familiar/pull/200), an [unconfirmed hide](web-client.md#hide-one-lesson) offers a read-only listing check even if the catalog refresh failed. Only an exact decision can report listing status. A conflicting list is withheld.

- After [#199](https://github.com/sunveda/familiar/pull/199), [hide confirmation](web-client.md#hide-one-lesson) can check whether the current guardian requested that approval. The optional check blocks confirmation while pending or unverified and displays no extra identifiers.

- After [#198](https://github.com/sunveda/familiar/pull/198), the [two-approval view](web-client.md#compare-two-approvals) can compare current enrollment and requester matches. Both decisions must still match their selected approvals and be listed. No additional identifiers are displayed.

- After [#197](https://github.com/sunveda/familiar/pull/197), guardians can [step through matching approvals](web-client.md#compare-two-approvals) while keeping one fixed. A changed or missing selection stops navigation until the guardian chooses again.

- After [#196](https://github.com/sunveda/familiar/pull/196), [two-approval comparison](web-client.md#compare-two-approvals) keeps exact selections in memory across a decision visit. Refreshing a changed pair shows the full source history still eligible. The starting row has a keyboard jump.

- After [#195](https://github.com/sunveda/familiar/pull/195), the [family catalog comparison](web-client.md#hide-one-lesson) identifies the original approval by job, source and timestamp. A refresh can leave other approvals visible without relabeling one of them as the original.

- After [#194](https://github.com/sunveda/familiar/pull/194), guardians can [check other approvals](web-client.md#hide-one-lesson) for the exact source before hiding a lesson. Opening that check cancels the pending action.

- After [#193](https://github.com/sunveda/familiar/pull/193), [Home progress](web-client.md#check-family-review-progress) counts repeated eligible sources in OpenAPI 1.24. The shortcut opens a fresh catalog with one row per repeated reference.

- After [#192](https://github.com/sunveda/familiar/pull/192), [approved lesson search](web-client.md) supports exact source selection and clearing all filters locally. A missing selection stays filtered after a refresh.

- After [#191](https://github.com/sunveda/familiar/pull/191), [approved lesson search](web-client.md) can show the newest matching approval per exact source. Comparison still shows all eligible approvals and keeps the selected view on return.

- After [#190](https://github.com/sunveda/familiar/pull/190), the [review lists](web-client.md) show a local count and shortcut for the current guardian’s own requests. The count respects the other filters and uses the existing exact requester selection.

- After [#189](https://github.com/sunveda/familiar/pull/189), the [local review queue](web-client.md#check-a-changed-job) can open the next matching lesson after a verified cancellation. Each lesson requires a fresh read and its own confirmation.

- After [#188](https://github.com/sunveda/familiar/pull/188), [Home progress](web-client.md#check-family-review-progress) shows the requesting guardian’s cancellation-only count and opens the filtered queue. API 1.23 omits this field at zero.

- After [#187](https://github.com/sunveda/familiar/pull/187), [queued lessons](web-client.md#prepare-a-queued-lesson-for-review) can be filtered by available action. Home opens only lessons ready for preparation. Requesters can switch to cancellation-only entries.

- After [#186](https://github.com/sunveda/familiar/pull/186), [queued lessons](web-client.md#prepare-a-queued-lesson-for-review) keep requester cancellation available when preparation is blocked. OpenAPI 1.22 separates that state from readiness.

- After [#185](https://github.com/sunveda/familiar/pull/185), pending reviews expose `approvalSuspended` under OpenAPI 1.21. A fresh detail read hides approval while preserving confirmed rejection and server-side checks.

- After [#184](https://github.com/sunveda/familiar/pull/184), the [Home progress check](web-client.md#check-family-review-progress) explains a family suspension and lists actions still available. OpenAPI 1.20 adds the optional suspension flag.

- After [#183](https://github.com/sunveda/familiar/pull/183), the review demo has an opt-in [operator suspension exercise](../apps/review-api/README.md#suspend-the-demo-family). Local suspension blocks new work and hides approvals while preserving guardian withdrawal and removal controls.

- After [#182](https://github.com/sunveda/familiar/pull/182), guardians can [check affected lessons](web-client.md#revoke-one-enrollment) before revoking or deleting one enrollment. The read is optional and excludes sibling enrollments.

- After [#181](https://github.com/sunveda/familiar/pull/181), cancelling a queued lesson or withdrawing consent [interrupts active local workers](../apps/review-api/README.md#local-preparation-worker). An interrupted attempt cannot publish even if its records are restored.

- After [#180](https://github.com/sunveda/familiar/pull/180), guardians can [hide one approved lesson](web-client.md#hide-one-lesson) in the local catalog. The original decision and consent remain intact.

- After [#179](https://github.com/sunveda/familiar/pull/179), the review demo can keep a [private event sequence](audit.md#local-demo-history) across restarts. It never restores a decision or consent.

- After [#178](https://github.com/sunveda/familiar/pull/178), the [local queue](api-contracts.md#queue-a-conversion-from-a-staged-source) admits ten new lessons per family per rolling minute. The service checks consent first, preserves existing receipts and gives a retry delay. The limit resets on restart.

- After [#177](https://github.com/sunveda/familiar/pull/177), the requesting guardian can [cancel one queued lesson](web-client.md#prepare-a-queued-lesson-for-review). This stops publication even during mock preparation and leaves consent, enrollment and other lessons alone. The local audit records one cancellation across retries. Identity remains a stub.

- After [#176](https://github.com/sunveda/familiar/pull/176), the [local review demo](../apps/review-api/README.md#local-preparation-worker) rechecks the guardian’s permission at each Python mock stage and before publication. Python 3.11+ is needed for preparation. No media or persistent state.

- After [#175](https://github.com/sunveda/familiar/pull/175), [parent suggestions](web-client.md#queue-a-staged-lesson) apply the conversion gate before showing the guardian’s own IDs. Choosing an ID fills the form. Queueing remains a separate request with a new consent check.

- After [#174](https://github.com/sunveda/familiar/pull/174), filtered receipts show the visible count against all linked enrollments. Guardians can [clear every enrollment filter](web-client.md#inspect-consent-and-linked-enrollments) locally in one step.

- After [#173](https://github.com/sunveda/familiar/pull/173), an [open receipt](web-client.md#inspect-consent-and-linked-enrollments) clears on departure and rechecks ownership and linked enrollments on return. Confirmation prompts, pending writes and their outcomes retain their own recovery behavior.

- After [#172](https://github.com/sunveda/familiar/pull/172), guardians can [review linked enrollment warnings](web-client.md#review-linked-enrollment-warnings) across an entire receipt and then resume their previous filters. The view uses existing metadata only.

- After [#171](https://github.com/sunveda/familiar/pull/171), [consent history](web-client.md#inspect-consent-and-linked-enrollments) opens an owned receipt by exact ID from any page. Returning restores the filter, cursor and keyboard focus. Hiding the list clears an unsubmitted ID.

- After [#170](https://github.com/sunveda/familiar/pull/170), guardians can [reload an unavailable policy](web-client.md#grant-consent-in-the-local-demo) before selecting purposes. Pending or partial grant replies keep the original selection and retry key.

- After [#169](https://github.com/sunveda/familiar/pull/169), [consent history](web-client.md#inspect-consent-and-linked-enrollments) rejects incomplete responses and withdrawal dates before grant. A withdrawal response must confirm the selected grant time, policy and scopes.

- After [#168](https://github.com/sunveda/familiar/pull/168), [consent history](web-client.md#inspect-consent-and-linked-enrollments) clears receipt rows while hidden and rechecks the same page and status on return. Earlier responses cannot replace the current list or restore rows after an error.

- After [#167](https://github.com/sunveda/familiar/pull/167), [Home](web-client.md#check-family-review-progress) clears the family summary when the tab is hidden or the page is suspended. Delayed responses cannot reopen it. Returning waits for an explicit check and starts a new comparison.

- After [#166](https://github.com/sunveda/familiar/pull/166), [review queues and histories](web-client.md#review-a-synthetic-job) clear loaded rows when hidden and recheck the same list when visible. Late replies cannot restore earlier job metadata. Local filters, sort and pending page survive the recheck.

- After [#165](https://github.com/sunveda/familiar/pull/165), [complete review lists](web-client.md#find-jobs-for-one-source-or-enrollment) show how many jobs match and let guardians skip the filters or return to them. These controls operate on the loaded family metadata only.

- After [#164](https://github.com/sunveda/familiar/pull/164), [full review lists](web-client.md#find-jobs-for-one-source-or-enrollment) can show the oldest or newest requests and status updates first. Pending decisions use the next filtered job in the chosen order. The paged queue retains server ordering.

- After [#163](https://github.com/sunveda/familiar/pull/163), guardians can [clear all review filters](web-client.md#review-a-synthetic-job) in one action, including an invalid date range or a previously selected requester who no longer has a matching job. This stays in the current list and makes no network requests.

- After [#162](https://github.com/sunveda/familiar/pull/162), guardians can [filter reviews by requester](web-client.md#review-a-synthetic-job) alongside enrollment and source. The selection applies to Open next match and stays local.

- After [#161](https://github.com/sunveda/familiar/pull/161), the [demo preparation step](api-contracts.md#prepare-a-queued-lesson-for-guardian-review) checks the original lesson’s creation time and requester alongside its source and enrollment. An unexpected receipt requires a fresh status check.

- After [#160](https://github.com/sunveda/familiar/pull/160), the final [guardian check](guardian-flow.md#review-guardian-only) shows the source, enrollment, requester and timestamps for the job the guardian reviewed. Cancelling restores keyboard focus without sending a decision.

- After [#159](https://github.com/sunveda/familiar/pull/159), the demo checks the reviewed job before recording approval or rejection. If the lesson or enrollment changed, return to the queue and review it again. The original receipt remains available on an exact retry.

- After [#158](https://github.com/sunveda/familiar/pull/158), a changed lesson closes its profile form and offers a new source read. A failed read keeps the action blocked. A successful read still requires the guardian to choose again.

- After [#157](https://github.com/sunveda/familiar/pull/157), the demo checks the selected lesson reference and registrant against the current ingest row before queueing. A changed lesson requires a fresh selection. The web client checks the original selection on receipt lookup too.
- After [#156](https://github.com/sunveda/familiar/pull/156), interrupted conversions reopen only for the original lesson reference and registrant within the same guardian context. Older attempts without that information prompt a review queue check.
- After [#155](https://github.com/sunveda/familiar/pull/155), a conversion receipt received while its source row is filtered out or refreshing stays recoverable. Showing the row again preserves focus in the active filter.
- After [#154](https://github.com/sunveda/familiar/pull/154), **Find conversion receipt** reads the original queue receipt with the same family, guardian, source and retry key. A missing or mismatched result preserves the pending request. The receipt records the original submission only.

- After [#153](https://github.com/sunveda/familiar/pull/153), the review queue can match an exact source reference together with an enrollment. Refresh preserves a missing reference and shows no matches. Opening a job still checks the current source before preview.

- After [#152](https://github.com/sunveda/familiar/pull/152), **Compare** opens all currently eligible approvals with the same reference. Returning restores the prior search. A fresh read removes ineligible rows and can leave the comparison empty.

- After [#151](https://github.com/sunveda/familiar/pull/151), guardians can filter approved lessons by repeated source reference. Counts use the current eligible catalog and refresh on return. Separate decisions stay separate. This remains a local metadata demo.

- After [#150](https://github.com/sunveda/familiar/pull/150), the local source form holds a registration or lookup receipt received in a hidden tab until the guardian returns. Leaving the form keeps the original retry key available for recovery in the same settings session.

- After [#149](https://github.com/sunveda/familiar/pull/149), **Find original receipt** checks an interrupted registration with its existing key in the local demo. A miss leaves the retry available. Chromium and WebKit both recovered a lost response from the loopback ingest service with one registration and one receipt read.

- After [#148](https://github.com/sunveda/familiar/pull/148), leaving the local lesson conversion form in another tab clears an unsent parent choice. Returning refreshes suggestions. A submitted request keeps its target and retry key until a visible receipt or a definite refusal. English Chromium and Japanese WebKit checks used synthetic responses at 320 px.

## Current status (2026-12-27)

- After [#147](https://github.com/sunveda/familiar/pull/147), leaving an individual activation, revocation or deletion prompt in the local demo requires a fresh receipt. An incomplete cleanup stays visible. Returning never resends an action. The English and Japanese demo checks covered Chromium and WebKit at 320 px.

- After [#146](https://github.com/sunveda/familiar/pull/146), leaving the pending enrollment prompt clears an unsent confirmation. Refresh the receipt before starting again. A recorded creation must agree with the linked enrollment’s type, timestamps and lifecycle. Recovery after a validated response only rereads the receipt and list.

- After [#145](https://github.com/sunveda/familiar/pull/145), leaving the local withdrawal prompt clears the estimate. Returning never triggers a read or a withdrawal. Guardians can check again or confirm without an estimate.

- After [#144](https://github.com/sunveda/familiar/pull/144), the demo consent form clears unsent selections on tab departure and reads the current policy on return. A submitted request keeps its original retry key and purposes until the guardian leaves the form.

- After [#143](https://github.com/sunveda/familiar/pull/143), leaving the review tab clears unsubmitted choices. Returning checks the job, preview eligibility and any known decision receipt. A pending submission finishes before that check and is never resent automatically.

- After [#142](https://github.com/sunveda/familiar/pull/142), switching away from the local approved catalog clears its rows. Returning rechecks current eligibility on the same page or search. Late responses from before the switch are ignored.

- After [#141](https://github.com/sunveda/familiar/pull/141), returning from a decision checks the source and exact approval time before restoring focus. A reused job ID with conflicting metadata hides the catalog response until a successful retry or a new selection.

- Building on [#140](https://github.com/sunveda/familiar/pull/140), guardians can check the current catalog listing immediately after approval. A read must match the verified approval time and audit ID before the client shows the result. This check only reads local demo metadata.

- Building on [#139](https://github.com/sunveda/familiar/pull/139), the local web client submits approval and rejection to family-scoped v1 routes. OpenAPI 1.16.0 requires a retry key. The original routes share the same in-memory decision receipts.

- Building on [#138](https://github.com/sunveda/familiar/pull/138), the web client flags incomplete or contradictory removal records on pending and active enrollments. Cleanup preserves any existing revocation time.

- Building on [#137](https://github.com/sunveda/familiar/pull/137), activation, conversion and approved lesson access require explicit null values for the enrollment's revocation and deletion timestamps. Guardians can still revoke or delete inconsistent records.

- Building on [#136](https://github.com/sunveda/familiar/pull/136), the web client flags enrollment dates recorded out of order and checks chronology on action receipts and subsequent reads. Removal remains available.

- Building on [#135](https://github.com/sunveda/familiar/pull/135), guardians can see the original enrollment revocation time during deletion and after refresh. The client checks that known instant against both the deletion receipt and the follow-up read.

- [Draft #135](https://github.com/sunveda/familiar/pull/135) shows recorded creation times before guardian actions. A known creation time must match the confirmation and subsequent read, including subsecond precision.

- [Draft #135](https://github.com/sunveda/familiar/pull/135) lets guardians filter linked enrollments by recorded type within a deletion status. This local view leaves receipt-wide withdrawal unchanged.

- [Draft #135](https://github.com/sunveda/familiar/pull/135) also checks the selected enrollment type on revocation and deletion responses and the follow-up list. Conflicts prompt a read-only refresh. Cleanup retries show the original selection.

- Building on [#133](https://github.com/sunveda/familiar/pull/133), guardians now see the recorded enrollment type in the list and before activation, revocation or deletion. An unknown type stays unknown. This uses the existing local metadata only.

- [Draft #133](https://github.com/sunveda/familiar/pull/133) requires a verified HTTP 200 withdrawal receipt. A 202 response leaves the outcome unknown and offers a read-only refresh.

- [Draft #133](https://github.com/sunveda/familiar/pull/133) shows the last visible estimate beside a different confirmed count for enrollments or conversions. Pending, failed or cancelled previews cannot supply estimates. A lesson count is never inferred from withdrawal. No change to the request or service.

- [Draft PR #133](https://github.com/sunveda/familiar/pull/133) lets a guardian check the current counts before withdrawing a local consent receipt and see how many enrollments and conversions the confirmed request changed. Repeated checks show previous values for changed counts. A verified receipt still allows withdrawal if the enrollment list fails to load. Enrollment actions stay hidden until a successful refresh. On withdrawn receipts the guardian can filter linked enrollments by deletion status. If the reloaded list conflicts with a confirmed deletion or revocation time, the original confirmation stays visible with a read-only refresh option. The review demo still uses synthetic records and stub identity headers.

- [Draft PR #132](https://github.com/sunveda/familiar/pull/132) validates external references and filters exact family matches by status and guardian. One read now checks all interrupted references and refreshes active search results without changing filters, the draft or retry keys. Matches leave each request unconfirmed. Mixed results now show counts by status for you and for other guardians without a second read. Home shows a tab-local count. Filter by status or see which references were registered by you alone, other guardians alone, both or neither. Consecutive checks compare counts in memory. If a focused action disappears, focus follows the same lesson or the results heading.
- [Draft PR #131](https://github.com/sunveda/familiar/pull/131) shows exact registration counts by status and lets a guardian find staged family matches without registering the lesson again. Returning from Review restores the matching checked reference and refreshes family counts. Interrupted registrations keep their retry key across navigation within the same settings session.

- [Draft PR #130](https://github.com/sunveda/familiar/pull/130) checks an exact lesson reference across family registrations before saving. The check sends no typed reference and writes nothing. Older pages reject repeated registration IDs from any preceding page.

- [Draft PR #129](https://github.com/sunveda/familiar/pull/129) distinguishes the current guardian’s registrations in family search and checks the original registering guardian before accepting a staging receipt.

- [Draft PR #128](https://github.com/sunveda/familiar/pull/128) lets guardians find repeated lesson references across all registration statuses. Jobs remain separate and the filter stays in memory.

- [Draft PR #127](https://github.com/sunveda/familiar/pull/127) searches all family lesson registrations by reference or job ID. Search stays in memory and refuses incomplete lists.

- [Draft PR #126](https://github.com/sunveda/familiar/pull/126) keeps the original lesson timestamp and shows the matching UTC date when the two calendar days differ in review queues and approved lessons.

- [Draft PR #125](https://github.com/sunveda/familiar/pull/125) filters pending searches and queued demo lessons by the original request date in UTC. The next review stays inside the selected dates. Filters stay in the tab.

- [Draft PR #124](https://github.com/sunveda/familiar/pull/124) integrates [#88](https://github.com/sunveda/familiar/pull/88) with the latest guardian review and conversion checks. The TypeScript compiler moves from 5.9.3 to 7.0.2. Existing application package versions stay locked. The storage path tests now use temporary Git worktrees so they also run from a source archive.

- [Draft PR #123](https://github.com/sunveda/familiar/pull/123) rechecks the selected lesson, job status and consent after a worker policy callback. Cancellation and withdrawal stop the pending mock stage. No media is processed.

- [Draft PR #122](https://github.com/sunveda/familiar/pull/122) checks the recorded guardian and status change before showing a decision ID. Conflicting outcomes at the same instant withhold the receipt and lesson even when the time zones differ. Guardians can recheck a missing receipt without resending a decision.

- [Draft PR #121](https://github.com/sunveda/familiar/pull/121) matches a guardian decision receipt to one activity entry. A missing or ambiguous record offers a read-only retry. The local demo still serves no media.

- [Draft PR #120](https://github.com/sunveda/familiar/pull/120) checks links from conversion receipts and approved lessons before showing a job. The source, confirmed target and requester or approval time must still match.

- [Draft PR #119](https://github.com/sunveda/familiar/pull/119) checks the selected job against fresh details and decision receipts. A changed lesson or enrollment blocks the preview or receipt even without a search filter.

- [Draft PR #118](https://github.com/sunveda/familiar/pull/118) adds an exact enrollment filter to guardian job searches. A changed target blocks the preview and actions. A refresh keeps the chosen ID even when no matches remain.

- [Draft PR #117](https://github.com/sunveda/familiar/pull/117) lets guardians open the next pending lesson on the page or in the filtered results after a recorded decision. Each lesson gets a fresh status and preview check.

- [Draft PR #116](https://github.com/sunveda/familiar/pull/116) adds inclusive UTC filters for the last status update in past decisions and stopped conversions. Date, outcome and text filters stay in this tab.

- [Draft PR #115](https://github.com/sunveda/familiar/pull/115) lets guardians narrow approved lesson searches by inclusive UTC approval dates. The filters stay on this device and clear when search closes.

- [Draft PR #114](https://github.com/sunveda/familiar/pull/114) adds an on-demand family review summary. Guardians can open each list from Home. The summary shows local receipt time. Hiding it clears the comparison and ignores late responses. Past decisions stay visible after consent changes. The eligible lesson count reflects current consent. Stopped conversions open their read-only history. Refresh announces count changes and resets the comparison after a failed read. Opening an approved decision now checks current catalog membership separately.

- [Draft PR #113](https://github.com/sunveda/familiar/pull/113) lets guardians search all currently eligible approved lessons locally, then return to the same catalog page.

- [Draft PR #112](https://github.com/sunveda/familiar/pull/112) keeps the original lesson, requester, enrollment, guardian and consent receipt fixed through both mock stages and handoff to review.
- [Draft PR #111](https://github.com/sunveda/familiar/pull/111) binds staged lessons to the original consent and guardian. Approval rechecks the selection. A different lesson or replacement receipt cannot inherit the earlier approval.

- [Draft PR #110](https://github.com/sunveda/familiar/pull/110) brings [#48](https://github.com/sunveda/familiar/pull/48) into the current queue, ingest handoff and locked worker transitions. The consent signer must be the enrolled guardian. Another guardian in the family can still request that enrollment.

- [Draft PR #109](https://github.com/sunveda/familiar/pull/109) lets guardians search all pending reviews locally. Opening a result reads its current status. Closing search reloads the original queue page.

- [Draft PR #108](https://github.com/sunveda/familiar/pull/108) lets guardians filter the full family lesson history by queued, staged or failed status. The ingest stub applies the filter within the family before limiting results, using the paging work from [draft #69](https://github.com/sunveda/familiar/pull/69). Returning from Review keeps the filter and page. The demo processes metadata only.

- [Draft PR #107](https://github.com/sunveda/familiar/pull/107) checks the order of consent receipts across pages and withholds a page that repeats a prior receipt, even if its grant time changed.

- [Draft PR #106](https://github.com/sunveda/familiar/pull/106) lets guardians search eligible queued lessons by job ID, source reference or enrollment ID. Returning from a job keeps the search and checks current eligibility again.

- [Draft PR #105](https://github.com/sunveda/familiar/pull/105) withholds an approved lessons page if a job repeats from an earlier page, including after a refresh or a return from a decision.

- [Draft PR #104](https://github.com/sunveda/familiar/pull/104) lets guardians refresh an older approved lessons page in place. The catalog hides previous results during the eligibility check and offers a separate return to the newest approvals.

- [Draft PR #103](https://github.com/sunveda/familiar/pull/103) lets guardians return directly from the third or any older page to a refreshed list of the newest family sources. The first page becomes the new starting point for browsing.

- Guardians who open a conversion job from a lesson source receipt can return to the original page of family sources. The list refreshes and focuses the matching source when available.

- Guardians can search stopped conversions by the recorded cancellation reason shown in their selected language. Job, source and enrollment references keep their existing matching rules. [Cancellation reason search](https://github.com/sunveda/familiar/pull/101)

- Guardians can filter past decisions by approval or rejection. Both history views support a local search by job ID, source reference or target enrollment ID within the selected outcome. Past decisions and stopped conversions show the lesson source when recorded and the latest status changes first. The stopped list shows a recorded consent withdrawal, enrollment revocation or deletion request beside the affected job. Opening a history entry shows the latest status timestamp from the job detail. Retrying a failed return restores focus to the same job when the outcome filter is unchanged. [Draft PR #100](https://github.com/sunveda/familiar/pull/100)

- Guardians can filter stopped conversions by outcome and retain that filter when returning from a job. [Draft PR #99](https://github.com/sunveda/familiar/pull/99)

- Guardians can reopen failed and cancelled conversions, read their recorded status time and inspect related job activity. The stopped conversion view shows the recorded reason for a consent withdrawal, enrollment revocation or enrollment deletion request. [Draft PR #98](https://github.com/sunveda/familiar/pull/98)

- The pending review queue withholds a page that repeats a job from an earlier page. Guardians can retry that page or go back to reload the current queue. [Draft PR #97](https://github.com/sunveda/familiar/pull/97)

- Returning from a job detail focuses the queue filter while Familiar reloads that page. Focus returns to the job if it is still listed and the guardian has kept focus on the filter. [Draft PR #96](https://github.com/sunveda/familiar/pull/96)

- Guardians can retry an interrupted page of the pending review queue in English or Japanese. If the cursor has expired, the page points to the previous reviews or the start of the queue. [Draft PR #95](https://github.com/sunveda/familiar/pull/95)

- The approved-lessons catalog checks older pages against the last approval on the preceding page, including when a guardian retries or returns from a review decision. [Draft PR #94](https://github.com/sunveda/familiar/pull/94)

- The guardian web client checks that each approved-lessons response follows the service’s newest-first order, including leap seconds and equal instants. [Draft PR #93](https://github.com/sunveda/familiar/pull/93)

- Returning from a review decision places keyboard focus on the same lesson after the catalog rechecks its approval, including when the guardian retries an interrupted return. [Draft PR #92](https://github.com/sunveda/familiar/pull/92)

- The guardian web, review API and shared workspaces use TypeScript 7.0.2 together. The combined lockfile includes the guardian app from [#87](https://github.com/sunveda/familiar/pull/87) and the compiler from [#7](https://github.com/sunveda/familiar/pull/7).

- Consent history preserves chronological order across sub-millisecond grants and leap seconds when paging. From page three onward, guardians can return to the newest matching receipts in one step. Moving to older, newer or newest receipts returns keyboard focus to the selected status filter. If the remaining active receipts are withdrawn while browsing, the empty page now points to the absence of older receipts. An invalid receipt cursor directs the guardian back to a newer page. An unreadable receipt list offers a retry on the same page. The history labels the grant time and shows the withdrawal time for withdrawn receipts in both languages. [Draft PR #87](https://github.com/sunveda/familiar/pull/87)

- Opening a guardian receipt moves keyboard focus to Back to receipts. Returning focuses the status filter on the same history page. [Draft PR #89](https://github.com/sunveda/familiar/pull/89)

- Leaving an unsubmitted grant returns to the same consent history page. After attempting a grant, guardians can check the newest receipts across statuses. [Draft PR #86](https://github.com/sunveda/familiar/pull/86) Returning from the form focuses the receipt status filter. [Draft PR #90](https://github.com/sunveda/familiar/pull/90)

- [Draft PR #85](https://github.com/sunveda/familiar/pull/85) checks consent history page boundaries before displaying a guardian’s receipts. Refresh retries the current page.

- Guardians can filter consent history by active or withdrawn status across pages. [Draft PR #84](https://github.com/sunveda/familiar/pull/84)

- Returning from an approved lesson’s decision reloads the same catalog page and checks eligibility again. [Draft PR #83](https://github.com/sunveda/familiar/pull/83)

- Guardians can retry the same older approved-lessons page after a connection or service error. The catalog also rejects a short page that advertises another page, or a lesson with a local source path. Refresh returns to the newest approvals. [Draft PR #91](https://github.com/sunveda/familiar/pull/91)

- Keyboard navigation now focuses the selected guardian page. The skip link and main landmark use the active language, including after reload. [Draft PR #82](https://github.com/sunveda/familiar/pull/82)

- The guardian review page checks the decision job and its audit event before showing confirmation. An unverified response offers a fresh job read. [Draft PR #81](https://github.com/sunveda/familiar/pull/81)

- The guardian web queue pages through pending reviews, retains the current page when returning from a job, and starts from the first page on refresh. [Draft PR #80](https://github.com/sunveda/familiar/pull/80)

- [Draft PR #79](https://github.com/sunveda/familiar/pull/79) checks the selected job’s preview through the [family-scoped preview endpoint](api-contracts.md#check-a-guardian-job-preview). The local service returns its synthetic receipt after checking ownership.

- [Draft PR #78](https://github.com/sunveda/familiar/pull/78) opens the selected review job through its family-scoped v1 detail route. Guardians can reopen the recorded decision ID for an approved or rejected job. [Job detail API](api-contracts.md#read-one-guardian-job)

- [Draft PR #77](https://github.com/sunveda/familiar/pull/77) moves guardian Review to the versioned family jobs list. API clients can read the entire queue or page through its current statuses. [Guardian queue API](api-contracts.md#paging-the-guardian-queue)

- [Draft PR #76](https://github.com/sunveda/familiar/pull/76) lets guardians browse approved lessons a page at a time. Each page checks current consent and enrollment. The original unpaged catalog call remains available.

- [Draft PR #75](https://github.com/sunveda/familiar/pull/75) orders catalog approvals across a leap second while preserving each recorded timestamp. Equivalent offsets share the same position in time, with job ID breaking ties. [Approved lesson catalog contract](api-contracts.md#read-the-approved-lesson-catalog).

## Earlier status (2026-11-30)

- [Draft PR #73](https://github.com/sunveda/familiar/pull/73) lets a guardian open the recorded conversion and review activity for one family job. Each entry shows the event ID, kind and time from the local review service. [Inspect a job’s activity](web-client.md#inspect-recorded-job-activity).

- [Draft PR #72](https://github.com/sunveda/familiar/pull/72) lets guardians open a lesson’s current review record from its catalog row. They can inspect the decision audit ID and return to a freshly loaded catalog. [Inspect approved lessons](web-client.md#inspect-approved-lessons).

- [Draft PR #71](https://github.com/sunveda/familiar/pull/71) adds a guardian catalog of approved synthetic lessons. Each read checks current consent and enrollment. Playback remains unavailable.

- [Draft PR #70](https://github.com/sunveda/familiar/pull/70) lets guardians browse newer and older lesson sources. The web client supports both the paged ingest service and earlier local demos.

- [Draft PR #68](https://github.com/sunveda/familiar/pull/68) connects a queued lesson’s receipt to its current job in Review. The guardian can check the source, enrollment and status before choosing whether to prepare the demo.

- [Draft PR #67](https://github.com/sunveda/familiar/pull/67) lets a guardian prepare a queued synthetic lesson and review it under the same job ID. The local service checks the selected parent’s current consent before preparing the lesson. [Walk through the demo](web-client.md#prepare-a-queued-lesson-for-review).

- [Draft PR #66](https://github.com/sunveda/familiar/pull/66) lets a guardian queue a staged lesson for an explicitly selected enrollment. The local review service checks current consent and owns the queued job, so enrollment revocation and consent withdrawal also cancel it. [Try the handoff](web-client.md#queue-a-staged-lesson).

- [Draft PR #65](https://github.com/sunveda/familiar/pull/65) connects the bilingual guardian web client to the local Python ingest service. Families can register a lesson reference, recover its receipt and stage it for later use.

- [Draft PR #64](https://github.com/sunveda/familiar/pull/64) lets guardians [activate a pending demo enrollment](web-client.md#activate-a-synthetic-sample) from its consent receipt and check the latest status after a lost response.

- [PR #63](https://github.com/sunveda/familiar/pull/63) lets a guardian [delete a linked demo enrollment](web-client.md#delete-one-enrollment), retry incomplete sample cleanup, and recover the original deletion time from the receipt.

- [PR #62](https://github.com/sunveda/familiar/pull/62) connects the local web receipt to [individual enrollment revocation](web-client.md#revoke-one-enrollment). Guardians can check the selected ID and recover its current status after a lost response.

- [PR #61](https://github.com/sunveda/familiar/pull/61) connects the [web receipt](web-client.md#start-a-pending-demo-enrollment) to pending voice-and-face enrollment. The guardian confirms the receipt, can recover an uncertain attempt, and sees its current linked metadata. No capture is performed.

- [PR #60](https://github.com/sunveda/familiar/pull/60) lets guardians [record an explicitly scoped demo grant](web-client.md#grant-consent-in-the-local-demo) from the consent screen. A lost response can be retried with the same selection and key.

- [PR #59](https://github.com/sunveda/familiar/pull/59) adds confirmed consent withdrawal to the [local web client](web-client.md#inspect-consent-and-linked-enrollments). A guardian can check the returned receipt and updated enrollment statuses, including after a lost response.

- [PR #58](https://github.com/sunveda/familiar/pull/58) connects the [web consent receipt history](web-client.md#inspect-consent-and-linked-enrollments) to the versioned guardian API. The guardian can page through receipts and inspect linked enrollment statuses after withdrawal.

- [PR #57](https://github.com/sunveda/familiar/pull/57) lets guardians inspect enrollments linked to a specific consent receipt before and after withdrawal through the [local API](api-contracts.md).

- [PR #56](https://github.com/sunveda/familiar/pull/56) lets a guardian activate a pending enrollment in the loopback demo using a fixed synthetic sample. Activation checks the current receipt, and retries reuse the stored sample.

- [PR #55](https://github.com/sunveda/familiar/pull/55) connects the versioned guardian deletion route to the sample cleanup from [#47](https://github.com/sunveda/familiar/pull/47). An interrupted cleanup can be retried, and the original deletion time can be recovered.

- [PR #54](https://github.com/sunveda/familiar/pull/54) lets a guardian revoke one enrollment and cancels its unfinished conversions in the local review store. Sibling enrollments can continue using the same receipt.

- [PR #53](https://github.com/sunveda/familiar/pull/53) adds keyed enrollment creation to the versioned local API. A guardian can start from a scoped consent receipt and recover the current status after a lost response.

- [PR #52](https://github.com/sunveda/familiar/pull/52) publishes the guardian's enrollment list and status detail in the local versioned API. Both reads use the same metadata view as the unversioned family list. Withdrawing consent changes the status visible on the next read.

- [PR #49](https://github.com/sunveda/familiar/pull/49) extends the local guardian [OpenAPI contract](../api/openapi.json) with keyed consent grants and withdrawal of the acting guardian’s own receipt. Withdrawal cancels unfinished local conversions bound to the receipt.

- [PR #47](https://github.com/sunveda/familiar/pull/47) connects guardian enrollment deletion to the sample store. A storage failure leaves the enrollment revoked and its reference available for retry. The runnable demo uses synthetic bytes.

- [PR #46](https://github.com/sunveda/familiar/pull/46) publishes the first [OpenAPI client contract](../api/openapi.json) for versioned local guardian consent reads. HTTP conformance tests cover policy, receipt history, individual receipts and ownership checks.

- [PR #45](https://github.com/sunveda/familiar/pull/45) adds a guardian’s paginated consent history to the local review API, including active and withdrawn receipts.

- [PR #44](https://github.com/sunveda/familiar/pull/44) lets guardians start a pending local enrollment from their own consent receipt. Keyed retries return the current record. Capture and activation remain planned.

- [PR #43](https://github.com/sunveda/familiar/pull/43) adds an owner-scoped enrollment list to the local guardian review API. It reflects revocation and deletion and exposes only lifecycle metadata.

- [PR #42](https://github.com/sunveda/familiar/pull/42) lets the granting guardian reopen a [local consent receipt](consent.md) by ID and see its current withdrawal time.

- [PR #41](https://github.com/sunveda/familiar/pull/41) records explicit, scoped [synthetic guardian consent](consent.md) through the local API. A keyed retry returns the current receipt, including any withdrawal.

- [PR #40](https://github.com/sunveda/familiar/pull/40) rechecks current consent when the Python convert service starts a job and before its results enter guardian review. The worker reads consent from its local store. Cross-process withdrawal delivery remains open.

- [PR #39](https://github.com/sunveda/familiar/pull/39) adds consent withdrawal to the local guardian demo. Withdrawing cancels affected unfinished conversions in the same review store, including jobs awaiting a decision. Independent workers still need a shared consent store or withdrawal transport.

- [PR #38](https://github.com/sunveda/familiar/pull/38) lets guardians open and decide queued jobs with encoded identifiers, including Unicode and embedded slashes.

- The owner resumed specification-driven development and placed Familiar third, after Taxable and Health App. Use synthetic fixtures where an integration is blocked. CoE review and CoS merge responsibilities are described in the [development guide](development.md).
- [PR #36](https://github.com/sunveda/familiar/pull/36) adds process-lifetime retry receipts for synthetic guardian approvals and rejections.

- The [local review demo](../apps/review-api/README.md#run-after-npm-install-at-repo-root) starts the existing guardian router with a synthetic job. Restarting resets the review. The live identity and media integrations still require their documented prerequisites.

- [PR #37](https://github.com/sunveda/familiar/pull/37) adds a paged guardian job queue. A client can filter for jobs awaiting review and continue after deciding a job.
- [PR #51](https://github.com/sunveda/familiar/pull/51) lets a guardian reopen past approvals and rejections from the [web review screen](web-client.md#review-a-synthetic-job) and recover the recorded audit ID while the local service is running.

- [PR #50](https://github.com/sunveda/familiar/pull/50) connects the [web guardian review queue](web-client.md#review-a-synthetic-job) to the local synthetic API. Guardians inspect an enrollment, confirm a demo decision and see its recorded status and audit ID.

## Earlier status (2026-09-15)

### `main` (approx.)

- Foundation scaffold + safety docs
- Stub auth-tenancy (PR #10 era) — mode stub only; `assertSameFamily` fail-closed; production auth blocked
- Convert job queue API stubs (PR #11 era) — explicit `targetEnrollmentId` + `convertJobMayRun`; no ML
- Enrollment / guardian flow stubs and ingest staging stubs previously merged
- AuditEvent persistence agent was **canceled** during JKK pivot — do not relaunch without CoS

### September hold (historical)

- **No new feature PRs** while Familiar is held
- Allowed: `docs/CONTEXT.md` refresh, trivial docs/AGENTS hygiene, security fixes if owner asks
- Open drafts (if any) stay unmerged unless CoS resumes the track

## Blockers before real conversion

1. Production auth / IdP (not stub)
2. Real enrollment store + consent ledger (not scaffold-only)
3. ML / media pipeline with consent-gated inference only
4. AuditEvent persistence (metadata only — no biometric store in git)
5. CoE review of the production integration track

## Non-goals / constraints

- No deepfakes of celebrities/strangers; no public face/voice marketplace
- No unsupervised kid accounts without a guardian
- No training on kids’ faces for public models
- Secrets and biometric embeddings never in git

## Related docs

- [docs/README.md](README.md)
- [architecture.md](architecture.md)
- [consent.md](consent.md) / [consent-gate.md](consent-gate.md)
- [guardian-flow.md](guardian-flow.md)
- [auth-tenancy.md](auth-tenancy.md)
- [threat-model.md](threat-model.md)
- [audit.md](audit.md)
- Root [AGENTS.md](../AGENTS.md)
