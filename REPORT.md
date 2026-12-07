# GymGuide — Technical Report (INSY 8411)

## 1. Problem & Scope
GymGuide is a fitness and personal coaching management platform built with an **ASP.NET Core 10 Web API** backend and a **Vanilla JS Single-Page Application (SPA)** frontend. It supports three access levels (**Member**, **Trainer**, **Admin**), BMI-based course recommendations, workout session logging, 1-click trainer assignment, and MTN MoMo Collections payments.

---

## 2. System Architecture & Data Model
- **Backend:** Pure REST Web API (`Controllers/`) using Entity Framework Core 8 with dual contexts:
  - `AuthDbContext` — ASP.NET Core Identity (`AspNetUsers`, `AspNetRoles`, `AspNetUserTokens`, etc.)
  - `ApplicationDbContext` — 12 domain tables: `Users`, `Members`, `Trainers`, `MembershipPlans`, `TrainingCourses`, `Exercises`, `CourseExercises`, `MemberCourses`, `SessionLogs`, `WeightLogs`, `TrainerRequests`, `Payments`.
- **Services Layer:** `BmiService`, `RecommendationService`, `WorkoutService`, `TrainerAssignmentService`, `MomoPaymentService`.
- **Frontend:** Static SPA in `wwwroot/` (`index.html`, `css/site.css`, `js/app.js`) communicating exclusively via `fetch()` JSON calls.
- **Database Providers:** SQLite (`GymGuide.db`) for local development; PostgreSQL (`DATABASE_URL`) on Render production.

---

## 3. Security Risks & Controls
| Risk | Control Implemented | Verification |
| :--- | :--- | :--- |
| **Unauthorized API access** | Cookie-based ASP.NET Identity (`HttpOnly`, `SameSite=Lax`, `SecurePolicy=SameAsRequest`) returning `401` JSON instead of HTML redirects. | Verified via `[Authorize]` & unit tests. |
| **Privilege escalation / broken access control** | Role-based `[Authorize(Roles = ...)]` on `MemberApiController`, `TrainerApiController`, `AdminApiController`, plus ownership check in `TrainerAssignmentService.AdjustWorkoutPlanAsync`. | Automated unit tests in `Tests/UnitTestsRunner.cs` (`22/22 PASSED`). |
| **Compromised privileged credentials** | **TOTP Authenticator-based MFA** (`UserManager.VerifyTwoFactorTokenAsync`) enforced for `Admin` and `Trainer` accounts (QR enrollment on first login). | Verified in `AuthController.Login` & `VerifyMfa`. |
| **Brute-force / large payload abuse** | Fixed-window **Rate Limiter** (`10 req/min` per IP on `/api/auth/login` & `/api/auth/verify-mfa`, returning `429`) and **1 MB** `MaxRequestBodySize`. | Configured in `Program.cs`. |
| **Secret leakage** | MTN MoMo keys and DB credentials stored in `.env` (git-ignored) locally and Render Environment Variables in production. | Verified via `git status` (`.env` excluded). |
| **Invalid / boundary dates** | `[ValidDateOfBirth]` (1900-01-01 to 13+ years ago) and `[ValidOperationalDate]` block impossible past/far-future dates. | Automated unit tests in `Tests/UnitTestsRunner.cs`. |
| **Information disclosure in errors** | Global exception handler returns generic JSON `{ message }` in production without stack traces. | Configured in `Program.cs`. |

---

## 4. Performance Findings & Load-Test Results

### Load-Test Script & Environment
- **Script:** [`scripts/load_test.ps1`](scripts/load_test.ps1)
- **Target:** `https://gym-guide-50uy.onrender.com/api/public/overview` (live Render PostgreSQL deployment)
- **Workload:** 60 requests, concurrency = 6, duration = 16.66 s
- **Measured Results** (saved in [`scripts/load_test_results.txt`](scripts/load_test_results.txt)):
  - **Requests/sec:** `3.6 req/s`
  - **Avg Latency:** `1657.29 ms`
  - **p50 Latency:** `1431.88 ms`
  - **p95 Latency:** `3519.02 ms`
  - **Error Rate:** `0%` (0 errors out of 60)

### Bottleneck Analysis, Optimizations & Trade-Offs
1. **Identified Bottlenecks:**
   - Repeated full-page API fetches when switching between SPA tabs.
   - Uncached database joins on `TrainingCourses -> CourseExercises -> Exercises` and large JSON payloads.
2. **Optimizations Implemented:**
   - **Backend:** `AsNoTracking()` on read queries, server-side `.Select()` projections, `ResponseCompression` (HTTPS), and `[ResponseCache(Duration = 60)]` on `/api/public/overview`.
   - **Frontend:** Client-side `state.cache` + `inFlight` promise deduplication in `wwwroot/js/app.js` (eliminates duplicate GET calls when navigating between tabs; invalidated only on mutations) + local filtering/BMI preview with zero backend calls.
3. **Limitations & Trade-Offs:**
   - Render's free tier introduces network/cold-start latency (~1.4s–3.5s); 60-second response caching trades immediate visibility of newly added courses on the public landing page for significantly lower DB load.
