# Admin account setup

The application has one Admin account. Configure `ADMIN_EMAIL` and
`ADMIN_PASSWORD` in the server's deployment environment before provisioning.
Use a unique, strong password before production deployment. Do not put either
value in source control, frontend environment variables, or logs.

Run the one-time/idempotent setup command from the server project directory:

```powershell
npm run provision:admin
```

The command uses Better Auth's email signup flow to hash the password and
stores the linked application profile in the existing `users` collection.
Better Auth records remain in the separate `MentorLagbeAuth` database. Running
the command again will verify the existing Admin account rather than create a
second one. Public registration continues to permit only Student and Tutor
roles.

Changing the configured password after provisioning does not reset an existing
Better Auth password; use Better Auth's supported password recovery/update flow
for an already-created account. The setup command never prints the configured
credentials.
