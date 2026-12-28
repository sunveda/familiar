# Web client (`apps/web`)

Status: **reference client with a synthetic guardian review queue**. React 19 + Vite + TypeScript (strict), exact-pinned deps, Vitest + Testing Library. Implements the web column of [clients.md](./clients.md) against the routes in [api-contracts.md](./api-contracts.md).

## Hard rules (enforced in code and tests)

- **The consent gate stays server-side.** The UI never decides whether a conversion may run; it shows what the server returns and surfaces refusals.
- **Stub auth only.** A dev-only settings screen stores a base URL, `x-family-id` and `x-guardian-id` in `localStorage`. These are not credentials. A permanent banner says so. No secrets or tokens are stored. Real auth is blocked ([auth-tenancy.md](./auth-tenancy.md)).
- **No capture.** There is no `getUserMedia` and no file upload in this phase. Real enrollment capture is gated on the legal checklist ([consent.md](./consent.md)).
- **No fabricated media.** Preview/media routes answer `501` after auth; the UI says preview is not available.
- **Kids are never enrollment targets** and are never offered in any picker.

## Layout

```
apps/web/
  src/api/types.ts     wire types (local copy, no Node-only imports)
  src/api/client.ts    typed review-api client, ApiError, fail-closed on missing ids
  src/api/settings.ts  dev-only stub settings (localStorage)
  src/i18n/            en + ja catalogs; test enforces identical keys/placeholders
  src/pages/           pages; add to registry.tsx to appear in the nav
  src/App.tsx          shell: stub banner, nav landmark, language switch, skip link
```

## Commands

```bash
npm run dev -w @familiar/web        # Vite dev server
npm run test -w @familiar/web       # Vitest (jsdom)
npm run build -w @familiar/web      # typecheck + production build
```

## Review a synthetic job

Review lists and approved lessons preserve the timestamp as recorded. When its calendar date differs from the UTC date used by the filters, the row shows both. For example, a request at `2026-11-29T08:59:59+09:00` matches November 28 in UTC. The date comes from the same minute used to filter the list, including when the timestamp contains a leap second. No extra request is made.

Run `npm run start -w @familiar/review-api` in one terminal and `npm run dev -w @familiar/web` in another. Open the Vite URL. In **Dev settings**, keep `/api` and enter `demo-family` and `demo-guardian`. The dev server forwards API requests to the loopback review service on port 3000. Set `REVIEW_API_PORT` in both terminals to choose another port.

Open **Review**, choose `demo-job`, and inspect its target enrollment and source reference. The local backend provides metadata and reports that playback is unavailable. Choose a demo approval or rejection, then confirm or cancel. A confirmed decision shows the server's new status and audit ID after the client verifies the job and the audit event against the active family, deciding guardian and requested action. If verification or the request fails, use **Refresh status** to read the recorded outcome before making another decision. Return to the queue to reload pending jobs. Select **Past decisions** to reopen approvals and rejections, including after a browser reload. Job details show the original audit ID when the local API has the matching record. History is read-only. Restarting the demo API resets its synthetic state.

The client sends the confirmed decision to the [versioned family route](api-contracts.md#retrying-a-guardian-decision) with a retry key. If a response is lost, **Refresh status** reads the decision and its audit ID without another write. If the server still shows a pending review, confirming the same choice while the job remains open reuses the original key. The current approved lessons list determines whether the lesson is still eligible. Leaving the job or reloading the page discards the in-memory key.

When a review list leaves the screen because the tab is hidden or the page is suspended, the browser discards the loaded rows. Returning checks the same pending page, full search, queued lessons or history again. Your filter choices, search text and order stay in the tab. A failed check leaves the list empty until another successful read. Returning does not open a job, fetch a preview or submit a decision. Use **Refresh status** for changes made elsewhere while the tab remains visible.

Leaving the browser tab clears the open job details and cancels an unsubmitted choice. When you return, the client reads the same job and checks preview availability again before offering a new decision. A confirmed request already in progress can finish. The client waits for that request before checking its receipt and never sends the decision again automatically. If the verified decision, timestamp or audit ID changes, the client withholds the result.

After approving a demo conversion, choose **Check catalog status** to see whether the lesson appears in the approved catalog. An approval receipt alone cannot establish its current listing. **Check catalog status again** can show a change after consent withdrawal. Both buttons read the job without resending a decision or requesting a preview. While this detail view remains open, each check must match the verified approval’s audit ID and time as well as the original job. A conflicting response hides the listing and the next-review shortcut. Use **Refresh status** to read again or return to the list to make a fresh selection.

In **Awaiting review**, choose **Search all pending reviews** to search beyond the current page. The browser loads the family job list once and keeps only entries waiting for review. Type part of a job ID, source reference or enrollment ID. Matching is case-sensitive. Search text stays local. **Refresh status** and returning from a job both reload the list, so completed reviews drop out of the results. Choose **Close search and return to page** to reopen your original queue page. Switching views clears the search.

After an approval or rejection with an audit receipt, choose **Open next review on this page** or **Open next match**. The button shows the next job ID from the list you opened. It stays hidden at the end of the page or search. Use **Back to queue** to reload the list or change pages. Opening the next entry reads its current status. A cancelled lesson has no decision controls. Each pending lesson requires a fresh preview check, choice and confirmation. Nothing carries over from the previous decision.

The **Show jobs** selector switches between **Awaiting review**, **Queued lessons**, **Past decisions** and **Stopped conversions**. In **Past decisions**, filter by approval or rejection. Returning from a job keeps the selected outcome filter. If reloading **Past decisions** or **Stopped conversions** fails, **Refresh status** restores keyboard focus to the job once it is visible again. Changing the outcome filter cancels that focus change. Both history lists identify the lesson by its recorded source reference when available. In either history view, enter part of a job ID, source reference or target enrollment ID to narrow the selected outcome. To find decisions or stopped conversions for one enrollment, paste its ID from the history list. Matching is case-sensitive. Returning from a job or refreshing the list keeps the search. Changing views clears it. Opening a history entry reads its latest status update time from the job record, including its original precision and UTC offset. Past decisions and stopped conversions show their most recently updated jobs first and preserve the recorded time and UTC offset. Awaiting review reads up to 25 pending jobs at a time. Use **Next reviews** or **Previous reviews** to move through the queue. If a later page fails to load because of a temporary connection or service error, **Retry this page** reads it again and returns focus to **Show jobs**. If the service no longer recognizes the page, use **Previous reviews** or **Refresh status**. Returning from a job reloads the same page. **Refresh status** in the queue starts again from the first page. Queued lessons and past decisions still use the complete family queue. Selecting a job or choosing **Refresh status** in its detail reads that job through the active family’s versioned detail route. [Guardian queue API](./api-contracts.md#paging-the-guardian-queue) · [Job detail API](./api-contracts.md#read-one-guardian-job)

In **Past decisions** and **Stopped conversions**, use **Updated from (UTC)** and **Updated through (UTC)** to filter by the last status update. Both dates are inclusive. Enter just one date for an open-ended range. An offset timestamp may fall on another day in UTC. A reversed range hides results until corrected. These filters run in this tab and work together with the outcome and search text. Returning from a job reloads the list and keeps your filters. **Clear dates** preserves the other filters. Switching lists clears all three.

After a confirmed cancellation in **Queued lessons**, the client reads the cancelled job again. If it matches the receipt, **Open next queued lesson** opens the next visible row in the current sort and filters. The client checks that lesson again. You must confirm any new cancellation separately. The shortcut ends at the last match.

### Check a changed job

Opening a queue row or the next review checks the family, job ID, kind, lesson source, enrollment, requesting guardian and creation time against fresh details. A status change is expected. If the details describe a different job, the browser withholds the preview and controls.

From **Lesson sources**, opening a conversion receipt checks the staged lesson reference, target enrollment and requesting guardian before showing the job. From **Approved lessons**, opening a decision checks the lesson reference and, while still approved, the exact approval time. A changed status remains read-only in this view. Both paths check for a conversion and retain the verified identity across status refreshes. Return to the original list to make a fresh selection.

If a decision response describes a different job, the browser hides the receipt and next button. The request may already have reached the service. Return to the list and check the current status before deciding again.

### Find jobs for one source or enrollment

In a full list, **Jump to results** after **Show jobs** moves focus to the count of matching jobs. The total covers the selected list before filters. Press Tab for the first matching job or Shift+Tab for **Back to filters**. Returning keeps your search, order and filter choices. Neither shortcut opens a job or requests a preview. The paginated pending queue omits these shortcuts because only one page is loaded.

Choose **Exact source reference** in the full pending search, queued lessons or either history list. For example, selecting `library:sample` excludes `library:sample-2` and `library:Sample`. To narrow the list to one parent enrollment as well, set both selectors. **Open next match** uses the same filters. If the last matching row disappears on refresh, choose **All references** to see other sources. Switching queues or closing the pending search resets the selection.

In the full pending search and queued lessons, choose **Oldest first** to start with the earliest request or **Newest first** to check recent requests. **Original order** restores the order received from the service. Past decisions and stopped conversions sort by the last status update and start with the newest. Equal instants use ascending job ID in either direction. Sorting stays local, including for **Open next match**. Returning from a job or clearing filters keeps the selected order. Switching queues or closing pending search restores the default.

Choose **Clear all filters** to restore the full list and return focus to the search box. This clears the text, requester, enrollment, source, dates and any outcome selection without fetching jobs again. In pending reviews, this keeps the full search open. Use **Close search and return to page** to go back to your saved page.

Use **Only lessons I requested** in the full pending search, queued lessons, past decisions or stopped conversions. The count reflects your requests after all other filters except requester. Selecting it replaces the requester with your exact guardian ID. Clearing it shows all requesters while keeping your search. This local filter does not grant access or change the actions available on any lesson.

Choose **Exact requesting guardian ID** to see who requested a lesson in the full pending search, queued lessons, past decisions or stopped conversions. The requester can differ from the enrolled parent. For example, selecting `guardian` excludes `Guardian` and `guardian-2`. This filter combines with the exact source and enrollment, text, date and outcome filters. **Open next match** stays within the selection. After a refresh with no matches, choose **All requesting guardians** to widen it. Changing queues or closing the pending search clears the filter. The browser keeps this selection local.

Use **Exact enrollment ID** in **Search all pending reviews**, **Queued lessons**, **Past decisions** or **Stopped conversions**. The selector uses complete IDs from the current family list. Selecting `enrollment-1` excludes `enrollment-10` even when both match the text search. Date, outcome and text filters still apply. Jobs with no target appear only under **All enrollments**.

The filter stays on this device and applies to **Open next match**. Opening a job checks its current enrollment again before showing details or requesting a preview. If the target changed, return to the list. A refresh with no matching jobs keeps your selection. Choose **All enrollments** to widen the list. Changing queues or closing the pending search resets the selection.

## Inspect consent and linked enrollments

If you have a receipt ID, paste it into **Exact receipt ID** and press Enter or select **Open by ID**. This checks your receipt and its linked enrollments directly, including receipts outside the current status filter. No request is sent as you type. The ID is cleared when the list is hidden. **Back to receipts** restores the filtered page and returns focus to the empty lookup field. A missing or inaccessible receipt offers no enrollment or withdrawal controls.

History requires HTTP 200. A withdrawal before the grant invalidates the entire page or receipt, even a difference of one microsecond. Equal instants are allowed across time zones. A successful withdrawal must also return the selected grant instant, policy version and scopes, in any order. If the confirmation conflicts, the outcome stays unknown. Refresh to check the receipt before taking further action. The client never repeats the write automatically.

When the receipt list is open, hiding the tab or suspending the page clears the displayed receipts and dates. Returning checks the same page with the same status filter. If the read fails, the list stays empty. Choose **Refresh** to retry or use the page controls to return to newer receipts. This check does not open a receipt, request linked enrollments or change consent.

When reading a single receipt, hiding the page also clears the displayed receipt, linked enrollments and action buttons. Returning checks the same receipt ID and its linked list once. Outdated responses cannot restore the previous details. If ownership cannot be verified, the receipt stays closed. A failed linked-list read clears its rows. Use **Refresh** to try again. The view keeps its local filter choices. Confirmation prompts, pending changes and their outcome screens retain their separate recovery steps. Returning to the page never submits a request to change consent.

#### Review linked enrollment warnings

Choose **Show all enrollments with warnings** to inspect unknown types, unverified statuses and conflicting dates in one list. The count covers the entire receipt and counts each enrollment once. The type and deletion filters pause until you clear the checkbox. If a refreshed list resolves the last warning, clear the checkbox to return to the filtered list. The control never changes permissions or sends a request. Withdrawing consent still affects the entire receipt.

Each linked enrollment shows its recorded type alongside its ID and status. Check the same type in the confirmation before activating a sample, revoking an enrollment or deleting one. **Unknown** means the response omitted the type or returned an unsupported value. The list does not infer a type from the receipt’s permissions. The label describes the enrollment and cannot establish whether a sample was stored.

When a linked enrollment includes a valid creation time, the list, confirmation and cleanup retry show the recorded timestamp with its original offset. Check it when several enrollments have the same type. A confirmation or follow-up list must match the selected ID and any known creation time, including fractional seconds. Equivalent time zones are accepted. An inconsistent response leaves the outcome unknown. If only the follow-up list conflicts, the confirmation remains visible and you can refresh without resubmitting. Older list entries without a usable creation time remain accessible.

A revoked enrollment shows **Revoked on** when the service supplies a valid time. The deletion prompt and any cleanup retry repeat it. Both the deletion response and the follow-up list must preserve the recorded instant. A missing or different time follows the same recovery steps as a creation time conflict. After deletion the row retains the separate revocation and deletion dates. When deletion also revoked the enrollment at the same instant, the row displays the deletion time once. Older entries without a recorded revocation time can still be deleted.

**Enrollment status unverified** replaces the pending or active label when the list lacks an explicit empty revocation or deletion field or reports a revocation. The warning appears on the row and in the removal prompt. A conflicting timestamp stays hidden until the status confirms revocation or deletion. The client withholds activation and its success message on that row. Use **Refresh** to read the receipt again. Revoke and delete remain available. An inconsistent deletion timestamp can still cause the service response to fail list validation.

If the recorded dates are out of order, the list and any affected deletion prompt flag the conflict. You can still request removal. The client checks the order of known creation, revocation and deletion times before confirming the response or accepting the refreshed row. Equal times are valid. An inconsistent response leaves the outcome unconfirmed. An inconsistent follow-up read keeps the original confirmation visible. Use **Refresh** to recheck the record without sending the action again.

For a receipt with multiple enrollments, use **Filter by enrollment type** to see voice only, face only, both together or entries whose type is unknown. On a withdrawn receipt the type counts apply within the selected deletion status. Deletion status counts always cover the whole receipt. The filters run locally. While filters are active the count shows how many enrollments you see out of the entire receipt, including after a return to the tab. **Clear enrollment filters** restores all rows, clears the warning, deletion and type filters together and moves focus to **Linked enrollments** without another request. Cancelling an individual action keeps your selection. Withdrawing consent applies to the whole receipt, including hidden entries. A confirmed withdrawal or a newly returned enrollment resets the type filter.

When you select a known type, the revocation or deletion response must return that type. A missing or different type leaves the outcome unconfirmed. If the response matches but the updated list disagrees, the confirmation time stays visible and the inconsistent list is withheld. Choose **Refresh** to read the current receipt without repeating the action. The cleanup retry button also identifies the original selection. Older records with an unknown type can still be revoked or deleted.

**Check again** shows the previous value beneath each changed count. If all three counts match the previous check, the preview says so. Equal totals can still refer to different lessons or enrollments. The comparison uses only the last two successful reads in this prompt. A failed read or closing the prompt clears the comparison.

If the receipt is verified but the linked list is unavailable or incomplete, you can still withdraw active consent. **Refresh** to try loading the list again. Enrollment actions and counts stay hidden until a complete list is available. If access is denied or the receipt cannot be verified, no withdrawal action appears.

After choosing **Withdraw consent**, select **Check what would change** to see how many enrollments, unfinished conversions and approved lessons are affected. **Check again** refreshes the counts. This check is optional. A failed refresh clears earlier results. Switching away clears the counts and discards pending estimates. On return, choose **Check again** to start a new comparison or confirm without an estimate. Returning alone sends no request. **Cancel** discards the preview and returns focus to **Withdraw consent**. Only **Confirm withdrawal** sends the withdrawal request.

On successful withdrawal, the confirmation shows the counts of enrollments revoked and conversions cancelled by that request. If a count differs from the last visible estimate, the receipt shows that estimate below the confirmed number. A pending, failed or cancelled check leaves no estimate. An unavailable summary never invalidates a confirmed receipt. Refreshing the receipt discards the summary and estimates. No lesson removal count is inferred from the earlier preview.

Only a verified HTTP 200 withdrawal receipt confirms completion. If the service accepts the request but does not confirm completion, use **Refresh** to check the recorded status before trying again. This read does not repeat the withdrawal.

On a withdrawn receipt, **Filter by deletion status** shows all linked enrollments, those not deleted, or those marked as deleted. The counts describe the latest complete enrollment list. They do not establish whether a sample was stored. Switching views sends no requests. **Delete enrollment** still requires its own confirmation. Cancelling preserves your filter. After a confirmed deletion, the refreshed counts reflect the returned list. **Refresh** resets the filter to all enrollments.

With the local demo settings above, open **Consent & enrollment** and select `demo-consent`. Its details show the policy version, consent date, agreed purposes and current statuses of linked enrollments. The seeded receipt links to `demo-enrollment`. Choose **Withdraw consent** to review the effect on that receipt, then cancel or choose **Confirm withdrawal**. The local service revokes linked enrollments and cancels their unfinished conversions. The client shows the returned withdrawal time and reads the updated enrollment statuses. If the response is lost, use **Refresh** to check the receipt before trying again. **Older receipts** and **Newer receipts** move through the guardian’s history ten receipts at a time. The Japanese view is available in the language selector.

History lists the newest grants first, with receipt IDs in ascending order for equal grant times. A page that repeats an earlier receipt or breaks this order stays hidden. Use **Refresh** to read that page again, or go back to newer receipts. Changing the status filter starts a new history.

### Revoke one enrollment

Before confirming revocation or deletion, choose **Check affected lessons** for counts of unfinished conversions to cancel and approved lessons to hide. This optional check covers only the selected enrollment. **Check again** refreshes the counts. Confirm or cancel at any time, including while the read is pending or unavailable. Leaving the tab closes the prompt and clears the counts.

After revocation or deletion, the updated list must match the confirmed time, even for fractions of a second. Equivalent time zones are accepted. If the times disagree or the list is unavailable, the original confirmation stays on screen. Choose **Refresh** to read the latest receipt without sending the action again.

Open the consent receipt and choose **Revoke enrollment** beside the pending or active enrollment you want to stop. Check its ID, then cancel or choose **Confirm enrollment revocation**. The local service cancels unfinished conversions for this enrollment. The receipt and sibling enrollments keep their current status. A confirmed response shows the original revocation time and reloads the receipt with the latest enrollment statuses. If the confirmation or the follow-up read is interrupted, use **Refresh** to check the receipt.

### Delete one enrollment

Open a consent receipt and choose **Delete enrollment** beside the selected enrollment. Check its ID and choose **Confirm enrollment deletion** to remove the stored sample and cancel unfinished conversions that use it. Deletion is also available after revoking an enrollment or withdrawing its consent. A successful response shows the deletion time. If the service reports incomplete sample cleanup, choose **Retry cleanup** for that enrollment. If the response is lost, **Refresh** reads the linked enrollments and shows the recorded deletion time when cleanup succeeded.

### Grant consent in the local demo

If the policy is unavailable, use **Reload consent policy** to read the policy again without leaving the form. A complete HTTP 200 response is required before any choices appear. This control never submits a grant. After submission, a pending or partial response leaves the outcome unknown. Only **Retry this selection** can resubmit the original request with its original key. A new HTTP 201 grant must be active. An HTTP 200 replay may show that the earlier grant has since been withdrawn.

Use **Receipt status** to show active or withdrawn receipts across the full history. Changing the status starts at the newest matching receipts. Returning from receipt details retains the filter and reads that page again. Leaving a new consent form before submission also restores the filtered page. After a grant attempt, returning to history shows the newest receipts across all statuses so the guardian can check the outcome.

Choose **New demo consent** to read the version and wording returned by the local policy service. Select each purpose individually, affirm the selection and choose **Record my demo consent**. Editing a purpose clears the affirmation. A successful response shows the receipt ID and its current status. **Open receipt details** loads its linked enrollments and withdrawal action.

Switching away from this tab before sending clears the selected purposes and agreement. On return, the form fetches the current policy and requires a new selection and agreement, even when the version stayed the same. If the policy cannot load, the form stays closed. A tab switch never submits consent or retries a request.

If the response is lost, **Retry this selection** submits the same purposes and request key while the form remains open. If you leave the form, check your receipt history before making another grant. The Japanese interface displays the service's original English policy text alongside the Japanese purpose labels.

## Accessibility and i18n

Landmarks (`banner` note, `nav`, `main`), skip link, labelled inputs, 44px targets, visible focus, `role=status` live regions, responsive layout. Strings live in `src/i18n/messages.ts` (English and Japanese). Japanese strings are a first scaffold and need a native review.

## Slices

1. Scaffold, typed client, dev settings, shell (this doc's baseline).
2. Guardian queue, job details and confirmed demo decisions.
3. Consent and enrollment UI.
4. Lesson source registration, staging and conversion queueing with an explicit parent enrollment.
5. Preparing a queued synthetic lesson for guardian review.

### Start a pending demo enrollment

In **Consent & enrollment**, open an active receipt that includes both voice and face enrollment. Choose **Start demo enrollment**, review the receipt ID, and confirm. The demo service creates a pending metadata record. The receipt shows the returned enrollment after checking its linked list. It collects no media. Additional inference or preview purposes are separate selections.

Leaving the tab before confirming dismisses the unsent request. Choose **Refresh** to reload the receipt and linked enrollments. A withdrawn receipt no longer offers a start. Switching tabs never submits or retries a request.

Once the service confirms a creation, the linked row must match its ID, modality and creation instant, including fractional seconds. Equivalent time zone offsets are accepted. A later state is allowed if its recorded revocation and deletion times are consistent. A conflicting row leaves the result unconfirmed. This check applies to the new enrollment and leaves removal available for older records.

If the result is uncertain, **Retry the same enrollment** reuses the original request key. Once the service has returned the enrollment ID, retry only reloads the receipt and linked list. If you leave the screen or reload the browser, reopen the receipt and check its linked enrollments before starting another. A withdrawal in another tab takes effect on the service and is reflected when the receipt is refreshed.

### Activate a synthetic sample

Open the consent receipt, choose **Activate sample enrollment** beside a pending enrollment and check its ID. **Confirm sample activation** asks the local service to check consent again and store a fixed test marker. The browser sends an empty request body. It never opens a camera, microphone or file picker.

After confirmation, the client reloads the receipt and its enrollments. If the response was interrupted, choose **Refresh** to read the current status before trying again. A later withdrawal or deletion appears in that read. The review queue and any child-facing release still require their own decisions.

### Register and stage a lesson source

Run the Python ingest service from the repository root with `PYTHONPATH=apps/ingest/src python3 -m familiar_ingest` and start the web dev server with `npm run dev -w @familiar/web`. The Vite proxy sends `/ingest-api` to the loopback ingest service on port 8002. Set `FAMILIAR_INGEST_PORT` in the ingest, review and web processes to use another port. The Review API base URL in Dev settings applies to consent, conversion queueing and review.

Enter synthetic family and guardian IDs in **Dev settings**, then open **Lesson sources**. Enter `library:demo/lesson-1` and choose **Register source**. The form checks the reference locally before search or registration. File URLs, local paths and unsupported schemes stay on this device. Use a synthetic external reference without credentials. The queued job shows its reference and ID. Choose **Stage** beside the job to mark it staged. The service records metadata only. Choosing a parent profile, queuing conversion and reviewing the result are separate steps.

Home shows **Review unconfirmed registrations in this tab** when a registration has no confirmed receipt. The count comes from the current settings session. Home does not read or display lesson references. Choosing the shortcut opens the unconfirmed list after the first page of lesson sources loads successfully. It leaves the registration field blank. Opening **Lesson sources** normally keeps the panel closed. Changing the family, guardian or service address clears this reminder and its retry keys.

**Check all unconfirmed references** compares each interrupted reference with one complete read of the family history, regardless of the current filters or page. If a family search is open, its results and the panel refresh from the same complete list. Search filters and the registration draft stay in place. When a focused action disappears, focus returns to its lesson if the same registration remains visible, or to **Family sources** if it leaves the list. Moving to another control during the check keeps focus there. The paged view retains its rows and cursor. A failed read or closing the panel before a response arrives leaves the displayed list unchanged. The summary counts distinct references. Each row counts exact registrations by you and by other guardians. When both groups appear across multiple statuses, expand **Matches by status and guardian** to check whose registrations are queued, staged or failed. Only nonzero counts appear. Opening the breakdown leaves the draft and retry keys unchanged and sends no request. Choose **Only you**, **Only other guardians**, **You and other guardians** or **No exact match** to see who has registered the exact reference. Each reference counts once across these four groups, even if several guardians registered it repeatedly. You can also filter by queued, staged or failed. A reference may appear under several statuses. A second complete check lets you filter to **Changed counts** and compare each status for you and for other guardians. Equal counts can hide individual job changes. A failed check or closing the panel clears the comparison. These filters work locally. A match cannot confirm which request succeeded. No draft, retry key or reference is sent in the check. Closing the panel clears the counts. An incomplete or failed read hides earlier counts and leaves every retry available.

When a registration or receipt lookup succeeds while the tab is hidden, the form waits for your return to show the receipt and refresh the list. Returning does not repeat the request. Leaving the form before returning keeps the original registration available for lookup in the same settings session.

If the registration field matches an unconfirmed request, choose **Find original receipt** to read it using the original key. This works immediately after an interrupted submission. The lookup sends no lesson reference and creates no job. It confirms only the matching source reference, family and guardian. A missing receipt may mean the request is still processing or the demo service restarted. The retry remains available.

After an uncertain response, choose **Refresh** to reload the current page. After a successful read, open **Unconfirmed registrations** to see interrupted requests from this settings session. If a different draft is in the registration field, **Find … in family history** opens the exact search and preserves the draft. Results alone cannot confirm the interrupted request. **Register source** always uses the registration field. To retry the interrupted request, clear the different draft and open **Unconfirmed registrations** again. Choosing **Check** fills the field and checks all family registrations without sending the reference or retrying the write. A matching family record may be from a different request. Use **Register source** to ask for the original receipt. You can also re-enter the reference manually. The notice above the field tells you when **Register source** will reuse a pending request, even if another lesson was registered in between. This also covers a receipt that arrived after you left. No retry happens automatically. The app keeps pending references and request keys in memory until confirmation, a settings change or a full reload. After changing settings or reloading, check existing registrations before trying again. Restarting the ingest service clears its demo history.

### Browse a family's source history

Choose **Search all sources** from any page to read the complete list for the current family, newest registrations first. Search by part of a source reference or job ID. Matching is case-sensitive and trims surrounding spaces. The query stays in memory and combines with **Source status**. The result count uses the selected status as its total. Changing the status returns the page history to the newest registrations. Closing search reads the original page again if the status stayed the same, including after guardian-only shortcuts. When a typed reference check interrupts a search, **Back to previous search** restores the original query and filters and refreshes the list. Checking the draft again keeps that return path. It stays on the Sources page and expires on navigation to Review.

Before registering a source, enter an external reference and choose **Check existing registrations**. This reads all current family registrations, clears status and guardian filters, and compares the trimmed reference on this device. Case, punctuation and suffixes matter. The check does not send the typed reference or register anything. It shows the total and counts for queued, staged and failed matches beside the input. Choose **Show queued family matches**, **Show staged family matches** or **Show failed family matches** to clear the guardian and repetition filters and reload the selected status for that exact reference. The check also counts your registrations and those of other guardians across all statuses. **Show my matches** and **Show matches from other guardians** refresh the same exact reference across all statuses and clear the repetition filter. When both groups and multiple statuses are present, expand **Matches by status and guardian**. Choose a count to refresh just that combination, such as staged lessons you registered. The current combination stays visible with its button disabled. These counts describe who registered the source. They do not establish consent or enrollment. The form offers only groups with results and hides the group already shown in full. These buttons never stage a lesson or retry a failed job. This keeps the draft intact and leaves profile selection and registration to the guardian. Changing that input hides the count until the search matches it again. A count of zero describes the last successful read only. Use **Register source** separately to save.

In search, **Match by** switches between **Exact source reference** and partial matching. Exact mode ignores job IDs. This choice follows you back from review and resets on closing search.

In **Search all sources**, use **Registered by** to narrow the list to your registrations or other guardians in this family. The labels compare the registering guardian with the current stub settings. They expose no additional guardian IDs and grant no permissions. A guardian who chooses a parent profile for a conversion can differ from the original registrant. The staging receipt must preserve the original guardian, reference and job ID. If these change, refresh before taking another action.

Select **Repeated references only** under **Registration history** to find a lesson that may already have been registered. The count beside each repeated reference covers all statuses in the family, including registrations outside the selected status. References must match exactly, including case. Use a job ID to narrow the results to one registration. Choose **Show all registrations for this reference** beside a repeated result to refresh the family list and show exact matches across guardians and statuses. This clears the search filters and keeps any separate draft in the registration field. The shortcut disappears when the full exact search is active. **Back to previous search** restores the most recent query, filters and page history in this view. It refreshes the family list and returns keyboard focus to the original registration if it still matches, otherwise to the list heading. If you queue a conversion from these results and open its receipt in Review, choose **Back to lesson source**, then **Back to previous search** to return to the registration you started from. This route keeps only search context in memory for the current family and guardian. A separate draft stays out of Review. Closing search, starting a separate reference check, confirming registration, changing settings or using the main navigation clears this return option. Each job keeps its own status, actions and review path. A repeated reference does not prove the underlying media is identical. The filter stays local and returns with you from Review.

A partial response, duplicate job IDs or a family mismatch blocks the results. Refresh to try again. A registration returns to the newest page. A conversion receipt opened from search carries the query back from Review within the same settings. No search text is sent to either service. If the registration field also matched the opened source exactly, **Back to lesson source** restores the trimmed reference and shows counts from the fresh family read. This uses the reference already on the receipt within the same guardian session. A search alone, an unrelated draft or an unresolved registration attempt cannot populate the field on return.

Open **Lesson sources** to see the ten most recent family registrations. Choose **Older sources** to continue and **Newer sources** to return a page. From page three onward, choose **Back to newest sources** to fetch the latest family registrations in one step. The list heading receives focus. With all statuses selected, staging updates the lesson in place. Registering a new source returns you to the newest page and shows the confirmed job ID. If a later registration pushes that source beyond the first ten, its receipt still offers the next action for that source.

Choose **Source status** to see only **Queued**, **Staged** or **Failed** registrations across the family history. Changing the filter starts at the newest matches. Returning from Review keeps the same filter and page. Staging a queued source refreshes the filtered page and leaves the confirmed receipt above the list, where you can still choose a parent profile. Choose **All statuses** to clear the filter.

A registration ID can occur only once as you page through the list. If an older page repeats any ID from a previous page, the client hides the entire response and disables staging and registration until a successful read. Distinct IDs with the same source reference are valid. A full family search includes the earlier pages by design. Going back to a newer page drops the history for the pages you left.

**Refresh** retries the page you were reading. If the ingest service restarted and no longer recognizes that page, choose **Back to newest sources** to load the current history. The newer ingest service supplies ten rows per request. With an older service, the client reads the family list and displays it locally in the same newest-first pages. [Ingest paging API in PR #69](https://github.com/sunveda/familiar/pull/69).

During [family suspension](../apps/review-api/README.md#suspend-the-demo-family), reopening a pending review shows why approval is unavailable. The guardian can still inspect the job and confirm rejection after the usual preview checks. If suspension starts while a review is already open, the service refuses approval. Refresh the detail to see the current actions.

### Recheck a changed review

When you confirm a demo approval or rejection, the web client sends a fingerprint of the job you reviewed. If the service reports a different version, return to the queue, open the job and check the lesson and enrollment again. A changed job does not receive the earlier choice. This check compares synthetic metadata only.

### Queue a staged lesson

Start the loopback review service with `npm run start -w @familiar/review-api` alongside the ingest and web servers. Use `demo-family` and `demo-guardian` to try the seeded active enrollment. In **Lesson sources**, stage a synthetic library reference, choose **Choose parent profile**, then select or enter the target enrollment ID and choose **Queue demo conversion**. For the seeded family, use `demo-enrollment`. Each lesson requires an explicit choice.

Open **My eligible enrollments** to see your own IDs with active permission for family lesson conversion. Choosing **Use enrollment** fills the field without sending anything. Select **Queue demo conversion** separately. A verified empty list and a failed check have different messages. You may also enter a known ID for another parent in this family. The service checks the selected enrollment and consent again at submission.

Leaving the tab clears an unsent profile choice. When you return, check the updated suggestions and choose a profile again. A submitted request keeps its original target and retry key until the result is known. Returning never sends another request to queue a conversion. A receipt that arrives while the tab is hidden, the list is refreshing or a filter hides the lesson stays recoverable until the row is visible again. Clear the filter to see the receipt. If the form has closed, reopen the source and choose **Find conversion receipt**.

The form sends a fingerprint of the lesson ID, reference and registering guardian with the selected enrollment. The service checks the current ingest record before queueing. If the lesson changed, refresh the list and check the lesson before choosing a parent again. The client also checks the fingerprint on both new and recovered receipts. A receipt from an older server without that information cannot confirm this selection. Check the queue before starting another submission.

If the service reports a changed lesson, the profile form closes. Choose **Refresh lesson sources** to reload the current list. Check the new reference and registrant before choosing a parent again. If that read fails, the list stays hidden. Use **Refresh** above the list to try again. Refreshing does not submit a conversion.

Pending conversion attempts belong to the current review service, family, guardian, source ID, exact lesson reference and registering guardian. If a different lesson reuses an ID, choose a profile afresh. Returning to the original row can still recover its receipt. The tab uses a SHA-256 digest of those fields for matching so the storage key does not contain the lesson URL. This does not prove the source is authentic. The retry key and selected enrollment ID remain in tab storage until resolved.

If an older attempt lacks the lesson details, check the review queue before submitting again. The form will not reuse that attempt. Open the demo on localhost or HTTPS for browser support.

If the response is interrupted, reopen the source in the same tab and choose **Find conversion receipt**. This checks the original request without queueing a job. A missing receipt can mean the submission is still in progress or the demo service restarted. Check again or choose **Retry the same request** to send the original selection again. After a restart the service may create a new job, so check the queue before resending.

Open the job to check its current status. The receipt shows only the original submission. The receipt identifies the queued job, source job and target enrollment. The review service checks the staged source with ingest and reads the current consent itself. Withdrawal or enrollment revocation cancels unfinished jobs.

### Prepare a queued lesson for review

Under **Review → Queued lessons**, search by part of the job ID, source reference or target enrollment ID. Matches are case-sensitive. The search runs locally across the eligible jobs already loaded for your family. Returning from a job keeps your search and reloads the queue. A newly cancelled job disappears. Switching lists clears the search.

[Queue a staged lesson](#queue-a-staged-lesson) and choose **Open job in Review** on the receipt. Review opens that conversion job and reads its current status. If the enrollment was revoked after queueing, the job shows **Cancelled**. For a queued job, check the source and target enrollment, then choose **Prepare demo for review**. The review service verifies the parent’s current enrollment and consent. The same lesson opens in **Awaiting review** with metadata for a demo decision. Audio and video playback are unavailable.

If the family has queued ten new lessons within a minute, wait for the number of seconds shown before submitting again. An earlier request with an uncertain outcome keeps its original key. Check the receipt or retry that same request. The client never resubmits automatically.

Use **Available action** in **Queued lessons** to separate **Ready to prepare** from **Cancellation only**. The Home progress count opens the ready filter. Opening the queue from **Show jobs** or clearing filters shows both groups. Only your own blocked lessons appear in the cancellation group. This filter works with search, dates and exact matches. It stays selected when returning from a lesson. Opening a lesson rechecks the available actions.

If preparation becomes unavailable, including during family suspension, the requesting guardian can still open **Review → Queued lessons** and cancel a queued lesson. These entries do not increase the **Ready to prepare** count. Only a source-backed queued job with its original identity can carry this marker. Other guardians cannot cancel it. The service checks the requester and current job again on submission.

If you queued the lesson, choose **Cancel queued lesson** and confirm with **Yes, cancel this lesson**. Choose **Keep in queue** to back out. Cancellation is final and affects only that job. Look under **Stopped conversions** for the reason. Once the lesson reaches review, the cancellation option disappears.

Choose **Back to lesson source** to reopen the same page of family sources. The app reads that page again and focuses the original source. If the source has moved or its reference has changed, focus goes to the family sources heading. Use **Back to queue** to see the other queued lessons. After leaving the page or reloading the app, open **Review**, choose **Queued lessons**, and select a job to resume.

For a worker error, check that the review service can run `python3` (3.11 or later). After an interrupted request or worker error, choose **Refresh status**. If the lesson is awaiting review, continue with the existing demo approval or rejection controls. If it is still queued and preparation is available, try again. Withdrawing consent or revoking the enrollment cancels unfinished lessons. The original job ID lets the guardian follow the change without queuing a second conversion.

### Check family review progress

If **Past decisions** exceeds **Eligible approved lessons**, choose **Check for approvals missing from the catalog**. Some or all of the difference may be rejections. The button opens **Past decisions** with **Approved but absent from catalog** selected and reads the jobs and current catalog again. Only approved jobs absent from that checked list appear. A failed comparison leaves the result unknown. Return Home and check progress again to refresh the shortcut.

**Sources approved more than once** counts each exact source reference once if at least two of its approvals are currently eligible. Select it to check eligibility again and see the newest approval for each repeated reference. The list can change between checks. Choose **Compare** to see all eligible approvals for that reference. The shortcut disappears when no source qualifies. The summary contains counts only.

**My lessons with cancellation only** appears when you requested a queued lesson that cannot currently be prepared. It opens **Queued lessons** with the **Cancellation only** filter. The count excludes other guardians’ requests and lessons that can still be prepared. Refresh after cancelling the last one to see the decrease and remove the shortcut. The summary does not include lesson IDs.

On **Home**, choose **Check family progress** to see how many queued demo lessons can be prepared, jobs await review and approved lessons remain eligible. Choose **Past decisions** to review approvals and rejections. The history includes previous approvals that no longer qualify for the catalog. After consent withdrawal, refresh to check the current eligible count. Choose **Stopped conversions** to see failed or cancelled conversions in the read-only history. Failed imports are excluded. Each count opens its current list. The timestamp shows when your device received the summary in local time. **Hide summary** clears the displayed counts, time and comparison, even during a refresh. A late response cannot reopen it. Keyboard focus returns to **Check family progress**. Hiding the summary leaves lessons, decisions and consent unchanged. **Refresh** hides old counts while checking. After two consecutive successful checks, Home reports which counts rose or fell and by how much. Unchanged totals can still refer to different lessons. A failed check clears the comparison. No counts are stored on the device after leaving Home. Switching tabs or suspending the page also clears the summary, including any comparison or pending check. Returning leaves it hidden. Choose **Check family progress** to start a new comparison. Home only requests the summary when you ask. Leaving the page discards it. A decision, consent withdrawal or enrollment change can affect the next read.

During [demo family suspension](../apps/review-api/README.md#suspend-the-demo-family), check or refresh progress to see why preparation and eligible approvals both count zero. The notice appears even if the counts stay unchanged. The pending queue, recorded decisions and removal controls remain available. Hiding the summary clears the notice. This snapshot does not update other open screens.

### Inspect approved lessons

In the loopback demo, use **Review** to approve a prepared synthetic lesson. Open **Approved lessons** to see its source reference, job ID and approval time. The newest approval appears first, and each row displays its recorded time with the original offset and precision. Rejected lessons and lessons still awaiting review stay in their respective review lists. The catalog shows up to 25 lessons per page. Choose **Older lessons** for the next page and **Newer lessons** to go back. Each page checks current eligibility. On older pages, choose **Refresh this page** to recheck the current lessons without losing your place. The list clears while the request runs. You can refresh even an empty page. Choose **Back to newest lessons** to start again at the latest approvals, including when a saved page is unavailable. A withdrawn consent or revoked enrollment removes a lesson from the catalog while preserving its past review decision.

If you hide the tab or leave the page, the catalog clears its results. When the page becomes visible again, it checks eligibility again on the same page or search, preserving your filters. A failed check leaves the table hidden until a successful retry. For changes made elsewhere while the page stays visible, use **Refresh** or **Refresh this page**. This local demo does not stream updates.

Choose **Search all approved lessons** on any page to load the family's currently eligible lesson metadata. Type part of a job ID or source reference. Matching is case-sensitive and ignores leading and trailing spaces. Use **Approved from (UTC)** or **Approved through (UTC)** for one side of a date range. Both days are included. Choose the same day twice to see one UTC date. Timestamps with an offset may belong to a different UTC day than their displayed local date. A reversed range hides the matches until corrected. **Clear dates** keeps the text query. Text and date filters stay in memory in this tab. Editing them makes no requests. **Refresh** and returning from a decision both reload eligibility while keeping your search. Choose **Close search and return to page** to clear the query and reload your original page.

Use **Exact source reference** to choose one case-sensitive reference from the eligible lessons. The list includes references outside the current text and date filters. If your selection disappears after a refresh, the search stays empty until you change the selection or it becomes eligible again. **Clear all filters** returns focus to search and shows all eligible approvals without reloading.

Choose **Newest match per source** to see one row per exact reference in the full search. The catalog applies the text and UTC date filters first, so an older approval can appear when the newest one falls outside the filter. **Compare** still opens all eligible approvals for that source. **Back to my filters** restores your view. Choose **All matching approvals** to return to separate rows.

Choose **Only sources approved more than once** in the full search to compare decisions for the same reference. The count includes every currently eligible approval with that exact, case-sensitive reference, even when the text or UTC date filters hide other rows. Two references that point to the same content can still differ. A repeated reference alone does not establish that the lessons are identical. Returning from a decision or a hidden tab rechecks eligibility before showing counts again.

Choose **Compare** under a repeated reference to see all its currently listed approvals regardless of the active job text or dates. Related job IDs and similar reference prefixes do not qualify. Opening a decision and returning keeps the comparison and rechecks eligibility. Use **Back to my filters** to restore the original search on that refreshed list. Comparing uses the loaded metadata and never opens media.

### Compare two approvals

In a source comparison, **Go to starting approval** moves keyboard focus to the marked row. The position counts only the rows currently shown, newest first. With three or more matches, choose **Compare these two** on another row to keep just it and the starting approval. The order stays the same. **Return to source comparison** shows all approvals for the reference. **Back to my filters** restores your previous search.

Use **Previous match** and **Next match** to change the other approval while keeping the starting row. The position counts only the alternatives for the same reference, in catalog order. The buttons stop at either end. Changing the match uses the loaded list and keeps keyboard focus on the button.

Opening a decision and returning checks both approvals again. If either job, reference or approval time changes, the page shows the remaining source matches and explains the missing selection. Use **Clear pair selection** before choosing another. The page never substitutes a different approval. Choosing the pair and jumping to the original row are local actions.

When two approvals are displayed, choose **Compare enrollment and requester** to read both current decisions. The result says whether the same enrollment was used and whether the same guardian requested both conversions. Requester and approver can be different people. Matching enrollment IDs alone cannot establish identical media or current consent. These are separate reads, so each reflects its own check time.

The page withholds both comparisons if either decision is missing, no longer listed, or inconsistent with the selected approval. Use **Check both again** to retry. Refreshing, switching pairs, leaving the tab or beginning a hide confirmation clears the result. The comparison displays no additional IDs and never requests media.

### Hide one lesson

**Comparison started here** identifies the approval that opened the comparison, even when it is older than the first row. The marker requires the same job ID, exact source and approval time. If a refresh no longer returns that approval but other matches remain, the comparison warns you without repeating the old details. Returning to filters clears the marker.

In **Approved lessons**, choose **Hide lesson** for the job you want to remove. Check the source reference, job ID and approval time. **Keep listed** cancels without sending anything. Leaving the tab clears an unsubmitted choice.

Choose **Did I request this lesson?** to check the current decision before hiding an approval. This optional read shows whether you or another guardian requested the lesson. It never names the other guardian. While checking or if the service cannot verify the same listed approval, the hide button is disabled. Choose **Check requester again** to retry. Leaving the confirmation clears the result. The check does not change who may hide a lesson.

Before confirming, choose **Keep listed and check this source** to cancel and inspect the exact source. From a single page this reads the full eligible catalog again. **Close search and return to page** reloads your original page. In full search the confirmation shows how many other approvals had the same reference at the last check, including matches outside your filters. If there are other matches, the shortcut opens their comparison locally. **Back to my filters** restores your search. While already comparing, use **Keep listed** to return. A new hide always requires choosing the lesson again.

**Yes, hide this lesson** removes this approval from the family list for the rest of the demo session. Any same-family guardian in this synthetic demo can do this. The catalog refreshes after the request. If the service cannot confirm the change, choose **Check listing** for that job. This reads the exact decision again without repeating the hide request. A lesson can leave the catalog for other reasons, including consent changes. Absence alone cannot confirm who hid it. A contradictory page is withheld until refresh. The check also works after a failed list reload, and leaving the tab clears it. Other approvals for the same source remain eligible. You can still find the original decision and removal event under **Past decisions**. This action leaves enrollment and consent unchanged. There is no undo in the demo.

### Inspect a decision

In **Past decisions**, use **Review decision** to choose **Approved and listed** or **Approved but absent from catalog**. The first choice of either filter reads the full catalog. Switching between the two uses that same comparison. Search, requester, source, enrollment and date filters still apply. The comparison covers approved conversions only. Rejections stay in their own filter.

Each listed lesson must match a historical approval by job ID, source and recorded time. If the catalog cannot be read or a record disagrees, the filtered results stay hidden. **Refresh status** reads both lists again. Returning from a decision or a hidden tab also refreshes both lists. A missing lesson can reflect a consent change or a hide request. The comparison cannot identify the cause or who made the change.

If matching approvals exist in the other group, **Show listed approvals** or **Show approvals missing from catalog** gives their count beside the results. Use this even when the current group is empty. It keeps search, requester, source, enrollment, dates and sort order and moves focus to the result count. Both groups use the same verified snapshot. Refresh both lists to check for changes.

In **Approved but absent from catalog**, choose **Only sources with no lesson in the full catalog** to find approvals whose exact source has no listed lesson. The count is the number of distinct matching references. A listing for another requester, enrollment or date still counts, even when your filters hide it. Clear the checkbox before choosing another source group. The last catalog check cannot tell you why a lesson is missing.

When an unlisted source has multiple matching approvals, choose **Show approvals for this source** on a row to see them together. The count includes that row and respects the current filters. **Clear source filter** restores the other matching sources. Neither action reloads the catalog or changes approval status.

Choose **Only sources with both listed and missing approvals** to find a lesson reference with at least one approval in each group. The count is the number of distinct references, compared exactly and case-sensitively. Search, requester, enrollment, source and date filters apply to both groups. If the count drops to zero, clear the checkbox or widen the filters. Switching groups preserves the checkbox. Leaving both catalog filters clears it. This checks the last verified catalog and does not identify why a lesson is absent.

When an approval has matches in the other group, choose **Listed for this source** or **Missing for this source** in its row. The count includes only matching approvals for that exact reference. This sets **Exact source reference**, switches groups and focuses the results. The results heading includes the group and selected source so you can tell which group is open even when the counts match. Use the group switch to compare the same reference in the original group. **Clear source filter** broadens the current group without clearing search, requester, dates, enrollment or the shared-source checkbox. Opening a job still reads its current decision.

With more than one result, use **Previous approval** and **Next approval** to inspect the matching decisions in order. The position refers to the last filtered list, even if the current listing has changed. Each step checks the selected job again. A changed lesson or decision stops navigation. Choose **Back to past decisions** to check the whole list again.

Open a result from either catalog filter to compare its listing with a fresh decision read. If membership differs from the filter, the detail calls out the change and shows the latest observation. Checking again keeps the selected snapshot as the reference until you go back. A response without listing status leaves membership unknown. A different decision or approval time stops the comparison. Returning to the list refreshes the filters and may remove that row.

Select the **Job ID** in an approved lesson’s row to open its decision in **Review**. Review reads the current record for that ID and family, showing the job’s status, target enrollment, source reference and decision audit ID when available. This detail is read-only, including when the job’s status has changed since the catalog loaded. If the read fails, choose **Refresh status** to retry.

An approved conversion shows whether the lesson was listed at the last check. **Check catalog status again** reloads the decision and checks membership without playing media or changing the decision. An absent lesson can still have a recorded approval. Older services that omit this status make no membership claim.

Choose **Back to approved lessons** to reload the catalog page where you opened the decision. The server checks eligibility again. If the job ID reappears with a different source reference or recorded approval time, the client hides the response and offers a retry. This check runs before local search filters. When the same approval is still listed, keyboard focus returns to its review button unless you have already moved to another control. If the return request fails, retrying the same page restores focus once the lesson is verified. Choosing another page cancels the pending focus change. If the approval is gone, focus stays on the catalog heading. Use **Newer lessons** to go back one page or **Back to newest lessons** to start with the newest approvals. If consent was withdrawn while the detail was open, the historical decision can still be inspected under **Review** → **Past decisions**. The refreshed catalog omits that lesson.

The web client checks the order within each catalog response. If an older page repeats a job from any preceding page, the catalog hides the entire response and offers **Retry this page**. Returning to a newer page drops the history of pages you left. When opening an older page, it checks that the first approval follows the last approval on the preceding page. Retrying the same page and returning from a decision repeat this check. It shows a read error if approvals are out of chronological order or if equal instants have job IDs in the wrong order. A valid response preserves the recorded times and their original UTC offsets.

The catalog is a guardian view of synthetic lesson metadata. Playback, child accounts and delivery to a child remain unavailable.

### Inspect a failed or cancelled conversion

In **Review**, choose **Stopped conversions** to see failed and cancelled conversion jobs for the current family. Use **Conversion outcome** to show only failed or cancelled jobs. Search by a word from the displayed cancellation reason, such as “withdrawn” in English or “撤回” in Japanese. The search respects the selected outcome. Returning from a job keeps your selection and reloads the list. Open a job to read its latest status, source, target enrollment and status update time. The list and detail show a cancellation reason when the service identifies a consent withdrawal, enrollment revocation or enrollment deletion request. Choose **Show job activity** to inspect any recorded conversion or review events. **Back to stopped conversions** reloads the list. This view is read-only.

### Inspect recorded job activity

Open a job in **Review**, including one in **Past decisions** or **Approved lessons**. Choose **Show job activity** to read the conversion and review events recorded for that job in this family. Each entry shows its event ID, kind and time, in the order the local service recorded it. To try this with the seeded demo, approve or reject `demo-job`, reopen it from **Past decisions**, and inspect the recorded decision.

An empty list means the service has no qualifying events for that job. If the read fails, choose **Retry activity**. An older review service may report that activity is unavailable. **Hide job activity** closes the list. Opening it again reads the current records.

After matching an approval receipt, the activity view marks **Hide recorded after this approval** only for one distinct hide event after the sole decision in both record order and time. Ties, reversed order, a reused event ID, multiple hides or another decision leave the sequence unverified. Use **Retry activity** to reload the history. If the response includes no hide event, the view says so. None of these observations identifies the person responsible or establishes current catalog membership. Check catalog status separately.

When the job has a decision receipt, **Matches decision receipt** identifies the entry with its exact audit ID, decision and recorded timestamp. A reused ID, competing decision at that time or missing match shows a warning and offers **Retry activity**. Every returned entry stays in recorded order. Retrying only reads activity. It leaves the decision, consent and catalog eligibility unchanged.
