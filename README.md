# MentorLagbe

## Smart Tuition & Mentorship Platform API

Express and MongoDB API for students, tutors, and administrators in the MentorLagbe marketplace.

## Quick links

| Resource | Link |
|---|---|
| Live Site | <!-- LIVE_CLIENT_URL --> https://YOUR-CLIENT-LINK.vercel.app |
| Server API | <!-- LIVE_SERVER_URL --> https://YOUR-SERVER-LINK.vercel.app |
| Client Repository | https://github.com/maimunaemu/mentorlagbe-client |
| Server Repository | https://github.com/maimunaemu/mentorlagbe-server |

## Test accounts

Use the same grader accounts documented in the client README.

| Account | Email | Password |
|---|---|---|
| Admin | ad@gmail.com | <!-- ADD_ADMIN_PASSWORD --> YOUR_ADMIN_PASSWORD |
| Tutor | <!-- ADD_TUTOR_EMAIL --> YOUR_TUTOR_EMAIL | <!-- ADD_TUTOR_PASSWORD --> YOUR_TUTOR_PASSWORD |
| Student | <!-- ADD_STUDENT_EMAIL --> YOUR_STUDENT_EMAIL | <!-- ADD_STUDENT_PASSWORD --> YOUR_STUDENT_PASSWORD |

Stripe runs in test mode. Use card 4242 4242 4242 4242, any future expiry, and any CVC.

## Key features

- Better Auth accounts, Google provider configuration, JWT/JWKS verification, and role authorization.
- Public tuition search, filters, pagination, and details.
- Student applications and saved tuition bookmarks.
- Tutor tuition CRUD and applicant status management.
- Admin statistics, users, moderation, and payment reporting.
- ImgBB uploads, Stripe Checkout, payment verification, and signed webhooks.

## Tech stack and packages

| Area | Technology |
|---|---|
| Runtime/API | Node.js, Express.js |
| Database | MongoDB official driver |
| Authentication | Better Auth, MongoDB adapter, jose |
| Payments | Stripe |
| Uploads | Multer, ImgBB |
| Deployment | Vercel-ready Express handler |

### Dependencies

| Package | Version | Purpose |
|---|---|---|
| @better-auth/mongo-adapter | ^1.7.29 | Better Auth MongoDB adapter |
| better-auth | ^1.7.29 | Authentication |
| cors | ^2.8.6 | Credentialed CORS |
| dotenv | ^18.0.10 | Environment configuration |
| express | ^5.3.0 | API framework |
| jose | ^6.2.19 | JWT/JWKS verification |
| mongodb | ^7.10.0 | MongoDB driver |
| multer | ^2.5.0 | Multipart uploads |
| stripe | ^23.4.0 | Stripe API |

### Dev dependencies

| Package | Version | Purpose |
|---|---|---|
| nodemon | ^3.1.14 | Development reloads |

## Environment variables

| Name | Description |
|---|---|
| MONGODB_URI | MongoDB connection string |
| BETTER_AUTH_URL | Public Better Auth/API origin |
| BETTER_AUTH_SECRET | Better Auth secret |
| CLIENT_URL | Trusted client origin(s) |
| FRONTEND_URL | Legacy client-origin fallback |
| GOOGLE_CLIENT_ID | Google OAuth client ID |
| GOOGLE_CLIENT_SECRET | Google OAuth client secret |
| IMGBB_API_KEY | ImgBB upload key |
| STRIPE_SECRET_KEY | Stripe server key |
| STRIPE_WEBHOOK_SECRET | Stripe webhook secret |
| ADMIN_EMAIL | Provisioned Admin email |
| ADMIN_PASSWORD | Provisioned Admin password |
| PORT | Local HTTP port |
| NODE_ENV | Runtime environment |

Keep all values in environment configuration and never commit secrets.

## Setup and scripts

Requires Node.js 20+, MongoDB access, and optionally the Stripe CLI.

    git clone https://github.com/maimunaemu/mentorlagbe-server.git
    cd mentorlagbe-server
    npm install
    npm run dev

| Script | Purpose |
|---|---|
| npm run dev | Run with nodemon |
| npm start | Run the server |
| npm test | Run Node tests |
| npm run seed | Insert demo data |
| npm run provision:admin | Provision the single Admin |

## Database design

The application database is `MentorLagbe` and contains exactly four collections:

| Collection | Key fields and relationship |
|---|---|
| users | authUserId, name, email, role, plan, phone, bio, image |
| tuitions | title, subject, classLevel, mode, location, fee, tutor identity, approvalStatus, isActive |
| applications | tuition/student/tutor identity, contact details, schedule, note, status |
| payments | user identity, role, plan, whole-unit amount, currency, transaction ID, Stripe session, status, paidAt |

Better Auth collections remain in the separate `MentorLagbeAuth` database. Applications connect students to tuitions; payments connect successful Stripe sessions to profiles.

## Authentication and authorization

The server uses Better Auth with the MongoDB adapter. `createAuthMiddleware` verifies JWTs against the Better Auth JWKS endpoint using `jose`; `requireRole` and route-specific Student, Tutor, and Admin checks protect operations. Public Admin signup is blocked and the Admin is provisioned separately.

## API endpoints

| Area | Method and path | Role | Purpose |
|---|---|---|---|
| Auth | * /api/auth/* | Public/authenticated | Better Auth, Google, sessions, JWKS |
| Auth | GET /api/auth/config | Public | Google availability |
| Tuitions | GET /api/tuitions, GET /api/tuitions/:id | Public | Browse and details |
| Tuitions | POST /api/tuitions, GET /api/tuitions/my | Tutor | Create and list own posts |
| Tuitions | PATCH/PUT/DELETE /api/tuitions/:id | Tutor | Manage own posts |
| Tuitions | GET/PATCH /api/tuitions/admin/* | Admin | Moderate posts |
| Applications | POST /api/applications | Student | Apply |
| Applications | GET /api/applications/my, GET /check/:tuitionId, DELETE /:id | Student | Read/cancel applications |
| Applications | GET /api/applications/tutor, PATCH /:id/status | Tutor | Manage applicants |
| Bookmarks | GET/POST/DELETE /api/bookmarks[/:tuitionId] | Student | Manage saved tuitions |
| Profile | GET/PATCH /api/users/me | Authenticated | Read/update profile |
| Uploads | POST /api/uploads/image | Authenticated | ImgBB upload |
| Payments | POST /api/payments/checkout, GET /verify | Student/Tutor | Checkout and verification |
| Payments | POST /api/payments/webhook | Stripe | Signed webhook fulfillment |
| Admin | GET /api/admin/stats, /users, /tuitions, /payments | Admin | Administration |
| Admin | PATCH /api/admin/users/:id/role | Admin | Role management |

## Stripe webhook

    stripe listen --events checkout.session.completed --forward-to localhost:5000/api/payments/webhook

The webhook is mounted before JSON parsing so Stripe signature verification receives the raw body.

## Seeding

Run `npm run seed` to insert fake demo users and realistic tuition/application data. Demo emails are fake. Run `npm run provision:admin` for the single configured Admin.

## Security

Keep credentials in environment variables, enforce role checks on protected routes, maintain one Admin account, and verify Stripe webhook signatures before fulfillment.

## Testing

Run `npm test`. The repository contains 11 Node test files.

## Author

Built by [maimunaemu](https://github.com/maimunaemu).
