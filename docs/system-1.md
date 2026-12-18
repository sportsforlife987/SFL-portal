# SFL-portal attendance portal

SFL-portal runs the pre-sales attendance workflow for Mumbai and Pune. All shifts, report dates, and roster dates use India time.

## Start locally

Install Node.js 24 or later. From the project root in PowerShell, set a private initial manager password of at least 12 characters and start the portal.

```powershell
$env:MANAGER_PASSWORD = Read-Host 'Initial manager password' -MaskInput
npm start
```

Open http://127.0.0.1:3000 and sign in as `manager` with that password. On later starts, run `npm start`. The password setting initializes a fresh database only. Attendance, accounts, and sessions persist in `backend/data/system1.sqlite`. Run `npm test` to check the attendance rules.

## Use the portal

- Removing an agent ends their sessions. The same work email can be used again through registration or manager account creation, including for accounts removed before this update. Self-registration still needs approval. Reports retain the former account separately, and the new account starts without prior attendance or policy acknowledgement.

- New agents register with their `@sportsforlife.in` work email and a portal password. The request appears under **Pending registrations** on the admin dashboard. Roopesh confirms the address belongs to the agent before selecting **Approve**. The agent then signs in with their work email and portal password. Manager-created agents also use a work email and can sign in immediately.
- Existing accounts and management reporting usernames continue to work. Sign-in ignores capitalization and extra spaces in existing usernames. Roopesh confirms ownership manually before approval. The Gmail provider can send an approval confirmation afterward.
- New account passwords must contain at least 8 characters. Letters, numbers, and symbols are allowed.
- The manager can also create individual agent and read-only management reporting accounts, record rostered days off, enter approved leave, and assign lunch start times.
- To schedule a week, use **Set weekly roster** and select the agent's day off. The portal schedules the other days from Sunday through Saturday and preserves approved leave. Use **Working day** for individual dates. A scheduled workday with no shift login is flagged as **Missed attendance** after midnight India time. A manager can excuse the flag or correct the attendance record through the existing review workflow.
- Agents acknowledge the policy, log in for their shift, record breaks, and log out. Signing out of the portal is a separate action from a shift logout.
- On their first visit each India-time workday, agents choose **Office** or **Work from home** before logging in for their shift. The choice appears in attendance reports. Office shift login requires a recorded point within 100 m of Rustomjee Central Park. Office shift logout can be recorded from anywhere. Home labels the shift’s recorded points and has no radius requirement.
- Shift login and logout require browser location permission. Attendance records show the nearest configured landmark within its radius, the address, the estimated GPS accuracy, and a map link to the recorded point. A saved point outside the configured locations remains clickable. Historical or manually corrected events can show location as unavailable. Browser geolocation works on localhost or HTTPS.
- Configure additional named sites and their individual matching radii in `backend/src/config/attendance-sites.json`, then restart the server. Rustomjee Central Park in Chakala, Andheri East, is configured with a 100 m radius. The displayed distance is from the recorded point to the landmark. GPS accuracy remains separate from the matching radius.
- A compliant logout requires both 7:00 PM or later and at least 8 productive hours. The portal records the actual logout and flags a policy breach when either condition falls short.
- During an active shift, an agent who needs to leave early can send one **Emergency logout** request with a brief reason. Roopesh can approve or decline it from the manager dashboard. The agent records the actual shift logout as usual. Approval excuses the early logout and short productive time flags for that shift, while the recorded time and any unrelated flags remain available for review.
- Open dashboards check for requests and decisions every five seconds while visible. Emergency requests alert Roopesh in the dashboard and also queue an email when admin email is configured. The email directs Roopesh to review the request inside the portal.
- Under **Attendance correction**, agents can submit today's actual shift and break times and a reason. Managers can approve or decline the proposed correction. Approval retains the previous entry and applies the correction. If attendance changes while the request is pending, review the latest entry before accepting a correction.
- In **Attendance report**, managers and management can export the previous Sunday–Saturday week or calendar month as a per-agent CSV. It includes productive minutes from completed shifts, missed scheduled shifts, approvals, and recorded actions.
- Agents can select **Enable inactivity tracking** in Chrome on localhost or HTTPS and grant idle detection permission. After five minutes without keyboard or mouse activity, **Screen inactivity** starts its own timer and stops when activity returns. It is deducted from productive time and displayed separately from manual breaks. Only manual breaks use the 60-minute break allowance. Activity in other apps can register while the portal tab remains open in the background. Once enabled during a shift, a tab closure or interrupted connection is shown as an untracked interval and excluded from productive time. The portal counts overlapping manual break time only once.
- Managers can enter approvals, recorded findings, corrections, and notes about disciplinary actions. Agents can see the review attached to their records. Use the daily, previous-week, previous-month, or custom report ranges for reviews.
- Set the trial and go-live dates in the manager view. Before go-live, the report displays flags without counting them toward escalation.
- Monthly escalation counts policy incidents. A short shift that also generates early logout counts as one logout incident, and a false or proxy entry has a minimum escalation of step 3. Managers handle communication and disciplinary action.
- The manager reviews supporting WhatsApp and LeadSquared activity outside the portal and records the outcome in the attendance record. For a correction, enter the same-day report time, revised shift and break times, and a note. The original entry is retained.

## Run for the team

The default server address is local to this computer. A shared deployment needs a host and HTTPS for the Mumbai and Pune teams. The server accepts `HOST`, `PORT`, and `ATTENDANCE_DB` settings. Use `SECURE_COOKIES=1` when serving through HTTPS.

## Send attendance emails from Google Workspace

### Portal activity review

During a working shift, the focused portal tab checks for repeated keydown signals, regularly spaced clicks and rhythmic pointer reversals. It excludes editable fields. Browser-level idle detection is independent and may still classify repeated input as active. The portal does not inspect other apps, record key identities or capture screenshots. It reports a category and random episode ID, with no raw input history.

After 15 minutes of sustained signals, the server adds a review and queues one alert for the configured admin and copy recipient. A break, changed episode or gap over 40 seconds restarts timing. This is a prompt for human review, not a determination of misconduct. Hours, idle time and attendance penalties are unchanged. Employees can submit a one-time explanation in Activity review or for previous days in Attendance history. Only the employee and manager can see that explanation.

Office check-in requires a point within 100 m of Rustomjee Central Park. Office checkout checks the same radius. A failed check is shown to the agent and flagged for manager review. If location access fails, the employee can confirm an unverified office checkout. Home shifts retain their existing location rules.

Agents can submit one same-day explanation after a late login. Managers see the explanation and timing flags in Overview and Reports. An explanation does not approve an exception.

The portal uses a random browser profile ID to warn the agent and admins about another sign-in while a session is active. Separate browsers, private windows and cleared storage can look like different devices. This does not identify physical hardware.

Agents receive a warning at 50 cumulative break minutes. From 6 PM until 7:15 PM IST, an open shift below eight productive hours triggers one remaining-time email. Open-shift reminders start at 7:15 PM IST. The following day, unresolved missed logouts notify the agent and admins. Agent emails require Gmail and an approved work address.

The first mail check from 9 PM to midnight IST queues a daily team snapshot for the configured admin recipients. Open shifts have provisional totals. The local server must be running or the hosted mail schedule must run during that window.

The manager overview refreshes every five seconds while visible. Average productive time includes all shifts started today, including completed shifts. Expand Timeline beside a date in the attendance report for login, breaks, recorded screen inactivity, tracking interruptions and logout.

With either mail provider enabled, SFL-portal queues a weekly attendance summary for the configured admin every Sunday at 9:00 AM IST. It covers the previous seven completed days, Sunday through Saturday. The email lists each approved agent’s completed shifts, productive time from those shifts, missed attendance, incomplete shifts, late logins, and approved leave. If the server is offline at the scheduled time, it queues the latest due summary when it starts again. It does not replay older missed weeks.

Use the dedicated Sports For Life Google Workspace mailbox as the sender. Roopesh receives admin alerts at his Outlook address. Approved agents with `@sportsforlife.in` accounts receive registration approvals and decisions on emergency logout and attendance correction requests. Emails about decisions omit the request reason. Gmail delivery uses OAuth with only the `https://www.googleapis.com/auth/gmail.send` scope.

1. In the company Google Cloud project, enable the Gmail API. Configure the OAuth audience for the company organization if the project is under Google Workspace. Create a **Web application** OAuth client and add `https://developers.google.com/oauthplayground` as an authorized redirect URI if using OAuth Playground for setup.
2. In [OAuth Playground](https://developers.google.com/oauthplayground), turn on **Use your own OAuth credentials** and enter the client ID and secret. Select the Gmail send scope and authorize while signed in as the dedicated sender mailbox. Exchange the authorization code and copy the refresh token directly to the server's local configuration.
3. Set these values in `.env.local` beside `Start-System-1.cmd`. Use the actual sender mailbox and keep the OAuth credentials on the server.

```dotenv
ATTENDANCE_MAIL_PROVIDER=gmail
ATTENDANCE_ADMIN_EMAIL=roopesh.kumar@sportsforlife.in
ATTENDANCE_MAIL_FROM=your-dedicated-mailbox@sportsforlife.in
GMAIL_CLIENT_ID=your-oauth-client-id
GMAIL_CLIENT_SECRET=your-oauth-client-secret
GMAIL_REFRESH_TOKEN=your-oauth-refresh-token
```

4. Restart the portal. Look for `Attendance email provider: gmail` in `backend/data/local-start.log`. For an end-to-end test, submit an emergency logout request from a designated test agent and confirm that Roopesh receives the alert. Use the test agent's work mailbox to confirm receipt of the decision.

## Send admin alerts with Resend

Set the following values in `.env.local` in the project root, or as server environment variables. Use a sender address on a domain verified with Resend.

```dotenv
ATTENDANCE_ADMIN_EMAIL=admin@example.com
ATTENDANCE_MAIL_FROM=attendance@example.com
RESEND_API_KEY=your-resend-api-key
```

Restart SFL-portal after saving the settings. Only the configured admin address receives these emails.

- **New agent registration** identifies the applicant awaiting approval.
- **Shift login** includes the agent's details and login time in IST. Logins after 10:10 AM IST generate one **Late shift login** email instead.
- **Screen idle time** triggers separate alerts after 30 and 60 cumulative minutes per shift, excluding recorded breaks. Each threshold triggers once.
- **Late login reason** sends the agent's explanation to the configured admin recipients when submitted.
- **Break started** and **Break ended** include the break type, IST times and running total. The end notice includes the duration.
- **Shift logout and daily summary** includes login and logout times, elapsed and productive time, individual and total breaks, screen inactivity, tracking gaps and any submitted late reason. Unavailable tracking is marked as such. The summary requires a recorded shift logout.
- **Break limit exceeded** is sent once per shift when total break time goes over 60 minutes, including an active break. The admin report displays a red label in the Breaks column.
- **Emergency logout request** directs the admin to the portal to review the request.

Portal sign-in and attendance corrections do not generate emails. Earlier shifts are not emailed when the feature is enabled. A break that is still in progress can trigger an alert after enabling the feature.

Attendance saves even when email delivery fails. SFL-portal retries for up to 23 hours from the first attempt and logs failures in `backend/data/local-start-error.log` when started with the Windows launcher.
### Office network checks

Set optional server variables in `.env.local`. Use comma-separated IP addresses or CIDRs from IT for the first two settings. Use only exact, dedicated reverse-proxy peer IPs in the third setting.

```dotenv
ATTENDANCE_OFFICE_NETWORKS=
ATTENDANCE_VPN_NETWORKS=
ATTENDANCE_TRUSTED_PROXIES=
```

Use office-only egress ranges for `ATTENDANCE_OFFICE_NETWORKS`. Exclude egress shared with remote users. Maintain `ATTENDANCE_VPN_NETWORKS` with known VPN or proxy egress ranges and restart SFL-portal after changes. If deployed behind a configured reverse proxy, it must overwrite `X-Real-IP` with the actual client IP and the app should only be reachable through that proxy. The server ignores forwarded addresses from other peers.

Office check-ins still require the location check. A VPN or proxy match is visible to the manager as **Needs review**, takes precedence over an office network match, and does not affect the shift or its totals. Work-from-home check-ins are excluded from network checks. Loopback and unmatched connections show **Office network unverified**. SFL-portal stores only the result and uses no external IP lookup.


## Smart attendance and team overview

New shift logins use merged time intervals. Confirmed separation over 15 m for five continuous minutes counts from the first qualifying reading through the latest confirmed reading. The CSV shows total distance-away minutes and the additional deduction after overlaps. Shifts started before this change retain their original calculation. A one-time explanation adds context for the manager and does not change totals.

The overview reports WFH shifts started today, confirmed time away and paired devices without fresh readings during working time. These indicators can overlap shift statuses. Disconnected means the portal lacks a fresh pair of readings for 45 seconds, including when location sharing is stopped. It cannot establish the cause. Phone battery requires an updated Android SFL Shift build. Older clients show unavailable.

Hourly availability divides productive minutes by elapsed minutes in each IST hour. For example, two agents working half an hour each contribute one available agent for a full hour. The 7- and 30-day charts average productive time across completed shifts for each date.

Rostered working days trigger a reminder between 09:50 and 10:00 IST and a missing-login alert from 10:10 until 19:00. Lunch reminders start 35 minutes into a 40-minute lunch. New shifts also trigger an eight-hour milestone. Confirmed Bluetooth loss and the start of a separation timer generate employee alerts. Managers receive alerts for three pairing requests or failed codes in a 15-minute window and 15 continuous minutes of confirmed separation without an explanation. These alerts call for review.

Dashboard notices require an open, refreshed dashboard. Employee email requires Gmail and an approved work address. Scheduled mail depends on the server or hosted job and can arrive late. The hosted daytime schedule runs more frequently and consumes additional GitHub Actions minutes.

## Security update 1.4

Existing manager sessions require a fresh sign-in. The first manager sign-in after upgrade requires the manager password and authenticator enrollment. Complete it promptly on a trusted computer. Add the displayed key manually to a time-based authenticator, enter the six-digit code and save all eight recovery codes privately. A recovery code can replace the authenticator code once, together with the password. Five incorrect verification attempts pause verification for 15 minutes. The local and production databases have separate enrollments. No authenticator seed or recovery code should be shared.

Open Pair devices and confirm consent to obtain an eight-digit code for that account. It expires after ten minutes or five wrong attempts. A new request invalidates the previous code. Old shared codes no longer work. The manager can use Security to revoke a device or cancel pending pairing. This stops the phone credential and closes other sessions. The user must sign in again to pair a replacement. Security displays the latest 150 audit events from a maximum of 5,000. The log is stored with portal state, not in a separate tamper-resistant archive.

Local APK downloads require TLS on port 3080. The native Android app trusts the laptop certificate for phone requests on port 3443. If Android's browser does not already trust that certificate, transfer the signed local APK by USB. Avoid overriding browser certificate warnings. Rebuild for a changed LAN address or certificate. The portal itself remains bound to loopback.

### Offline advisory check

Download the complete npm dataset from https://osv-vulnerabilities.storage.googleapis.com/npm/all.zip to backend/data/npm-osv.zip. Keep all package metadata local. From the project root run python scripts/filter-osv.py and node scripts/offline-audit.cjs with the existing local semver library. The check compares lockfile versions against non-withdrawn npm advisory ranges. A nonzero exit code indicates findings or a failed scan. The archived Expo project has release guards for its unresolved advisories. The native APK uses the Android SDK and does not bundle Expo.
