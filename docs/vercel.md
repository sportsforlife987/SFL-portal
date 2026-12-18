# Deploy SFL-portal on Vercel

## Import the repository

1. Sign in to the Sports For Life Vercel team that is approved for business use.
2. In Vercel, choose **Add New → Project**. Connect the GitHub account `sportsforlife987` and give the Vercel GitHub app access to the private `SFL-portal` repository.
3. Select `sportsforlife987/SFL-portal` and import `main`. Keep the repository root as the root directory. Keep **Other** as the framework and leave build and output overrides alone. The repository's `vercel.json` serves the frontend and configures the API.

## Add production settings

Connect a dedicated PostgreSQL database, such as Neon from the Vercel Marketplace. The portal creates its attendance table on first use. Use a pooled, TLS-enabled connection string with the schema privileges needed to create the attendance table. Put the settings below in Vercel's **Project → Settings → Environment Variables** for **Production** only.

| Name | Value |
| --- | --- |
| `DATABASE_URL` | Pooled PostgreSQL connection string. Use the integration-generated value if it already supplies this name. |
| `MANAGER_EMAIL` | `roopesh.kumar@sportsforlife.in`. This is the manager sign-in alias and is independent of the recipient for alerts. |
| `MANAGER_PASSWORD` | A new password of at least 12 characters for the manager. This is read only when the hosted attendance state is first created. |
| `CRON_SECRET` | A new random secret of at least 16 characters for the mail endpoint. Use the same value in GitHub Actions. |

Deploy or redeploy after saving the variables. The hosted database starts empty. The Windows SQLite file and existing accounts are not copied over. Keep the local database intact if you need its records for a later migration.

## Enable email

After confirming that the portal works, enable Gmail by adding the following Production variables and redeploying.

- `ATTENDANCE_MAIL_PROVIDER=gmail`
- Production sends admin alerts and reports to Roopesh with Aditya copied. Employee-only notices go to the employee. The local server redirects all outgoing email to Aditya alone, including queued messages. These routes override admin recipient environment variables.
- `ATTENDANCE_ADMIN_EMAIL=roopesh.kumar@sportsforlife.in`
- `ATTENDANCE_MAIL_FROM=sportsforlife987@gmail.com`
- `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, and `GMAIL_REFRESH_TOKEN`

Use a fresh OAuth grant and rotated credentials for production. The app attempts delivery after successful portal actions. The weekly report becomes due at **9:00 AM IST on Sunday** and covers the previous Sunday–Saturday. When email is first enabled, the latest due period can be queued from the attendance records available in the hosted database.

## Enable scheduled email processing in GitHub

In `sportsforlife987/SFL-portal`, open **Settings → Secrets and variables → Actions** and add two repository secrets.

| Name | Value |
| --- | --- |
| `APP_URL` | The hosted production HTTPS URL, with no path. |
| `CRON_SECRET` | The same secret set in Vercel. |

The **Process attendance email queue** workflow calls the production endpoint every five minutes from 09:30 to 20:25 IST and every 30 minutes otherwise. GitHub may delay a scheduled run. Keep the repository private and monitor Actions minutes on the account. Start it manually once under **Actions → Process attendance email queue → Run workflow** after the hosted app and production Gmail settings are ready.

## Verify the hosted portal

Open the generated HTTPS URL. Sign in with `roopesh.kumar@sportsforlife.in` and the manager password. Verify a test agent approval and check-in, and confirm that the test entry survives a redeploy. With Gmail enabled, submit a test emergency request and confirm that it arrives in Roopesh's inbox. Check the scheduled task's result in GitHub Actions. Leave the live team on its existing workflow until the hosted checks pass.
