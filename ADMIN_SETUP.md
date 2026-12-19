# Admin account setup

The application has one Admin account. Configure `ADMIN_EMAIL` and
`ADMIN_PASSWORD` in the server's deployment environment before provisioning.
Use a unique, strong password before production deployment. Do not put either
value in source control, frontend environment variables, or logs.

Run the one-time/idempotent setup command from the server project directory:

```powershell
npm run provision:admin
```

For a new Admin, the command uses Better Auth's email signup flow to hash the
password and stores the linked application profile in the existing `users`
collection. Better Auth records remain in the separate `MentorLagbeAuth`
database.

If the single Admin profile already exists and its email and Better Auth user
match `ADMIN_EMAIL`, the command resets that account's credential password with
Better Auth's configured password hasher. It does not change the Admin email or
role, create another Admin, or delete records. If the configured email belongs
to a Student or Tutor, or does not match the existing Admin profile, the
command stops without modifying another account. Public registration continues
to permit only Student and Tutor roles.

Run this command explicitly after changing `ADMIN_PASSWORD` to synchronize an
existing Admin password. The command never prints the configured credentials.
The running API process keeps the environment it loaded at startup; after
changing `.env`, restart the API manually when appropriate so it uses the same
configuration as the provisioning command.
