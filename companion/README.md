# SFL Shift 1.4

Build the native Android release from the project root with Windows PowerShell using the signing account. Run `powershell.exe -NoProfile -File companion/shift-android/build.ps1 <private IPv4>`. The release password is encrypted with Windows CurrentUser DPAPI under LocalAppData/SFL-Shift/Signing. Preserve the account profile and securely back up the signing material separately. Both APKs must match the previous signing certificate. The local installer uses a private TLS certificate. Transfer the signed local APK by USB when the phone does not already trust the certificate. Never bypass a certificate warning.

## Archived Expo prototype

The historical instructions below apply only to the prototype. Its cloud build is blocked pending dependency upgrades. Use the native build above for releases.

The installation QR code opens the attendance website. The separate native companion needs a signed build for background location. Expo Go cannot test this feature. The proposed app identifiers in app.json need confirmation before registering them.

## Build and distribution

Use an approved staging HTTPS deployment of the matching portal and change the URL in index.js to that deployment for the pilot. The default points at production, where the new routes are not yet deployed. Use a test account and a test database. Do not send live employee locations to a preview environment.

Run npm ci in companion. With the team Expo account, run npx eas-cli login and npx eas-cli init. Register test iPhones with npx eas-cli device:create using the team Apple Developer account. Build with npx eas-cli build --profile preview --platform all. Install the signed APK and registered iPhone build on physical phones. Keep signing credentials outside the repository.

## Acceptance checks

1. Sign in as an agent and start a working shift. On the laptop choose Pair phone. Use the single-use code within two minutes. Grant precise and background location on the phone. Verify the sharing indicator and Stop sharing control.
2. Leave the laptop portal visible. With devices together for six minutes check for false flags. Lock the phone and walk well beyond 15 m. Check both dashboards after five minutes, then return. Confirm that a single review shows start and last confirmed time and only the portion outside breaks, tracking gaps and screen inactivity reduces productive time on new shifts. Test mode never changes attendance.
3. Test 4 minutes 59 seconds, a return inside the boundary, a 46-second reporting gap, poor accuracy, a hidden laptop tab, lost network, break, logout and revoked permissions. Verify no unsupported time is counted. A break or logout revokes pairing. A phone learns of revocation on its next successful request. Stop sharing manually on the phone when offline.
4. Repeat on Android and iPhone indoors and outdoors. Background delivery is controlled by the OS. If samples are sparse or inaccurate, a review may never trigger. Do not use this as proof of absence.

The server compares distance minus both reported accuracy radii against 15 m. It requires five minutes of qualifying samples, at most 45 seconds apart. Latest laptop coordinates are stored in the session and cleared on normal stop, break or logout. Abandoned sessions can retain a last fix until cleanup. Phone coordinates are processed in memory. Attendance reviews keep times. Confirm employee notice, access and retention requirements before rollout.
