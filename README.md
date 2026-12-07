# GymGuide — Smart Fitness & Coaching Web API Platform

**GymGuide** is a full-stack **ASP.NET Core 10 Web API** application with a responsive, accessible **HTML5 / CSS3 / Vanilla JavaScript** frontend (`wwwroot/`). It calculates Body Mass Index (BMI), recommends personalized weekly workout courses, tracks weight progress with interactive charts, matches members with personal trainers in one click, and provides trainer coaching and gym administration dashboards.

- **Live Deployed System:** [https://gym-guide-50uy.onrender.com](https://gym-guide-50uy.onrender.com)
- **System Evaluation:** Evaluated with `artex.lol`

---

## 1. Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Backend API** | ASP.NET Core 10 Web API (`[ApiController]`, RESTful JSON endpoints) |
| **Frontend UI** | Static HTML5, CSS3, Bootstrap 5, Bootstrap Icons, Vanilla JS (`fetch` SPA), Chart.js |
| **ORM & Data** | Entity Framework Core 8 (`ApplicationDbContext` + `AuthDbContext`) |
| **Database** | PostgreSQL (Production on Render via `DATABASE_URL`) / SQLite (Local Development) / SQL Server |
| **Security** | ASP.NET Core Identity, Cookie Authentication, Data Protection API, 6-digit MFA for privileged users |
| **Performance** | Response Compression (HTTPS), Response Caching, `IMemoryCache`, `AsNoTracking()` queries |
| **Deployment** | Docker (`mcr.microsoft.com/dotnet/aspnet:10.0`) on Render |

---

## 2. System Architecture

```mermaid
flowchart TB
    Client["Browser / Mobile Client (wwwroot/index.html + app.js)"]
    MW["Middleware Pipeline: ForwardedHeaders, ResponseCompression, Auth, UserActivityMiddleware"]
    API["ASP.NET Core Web API Controllers (/api/public, /api/auth, /api/member, /api/trainer, /api/admin)"]
    SVC["Business Services (BmiService, RecommendationService, TrainerAssignmentService, WorkoutService)"]
    DB["Dual DbContext: AuthDbContext (Identity) + ApplicationDbContext (12 Domain Tables)"]
    PG["PostgreSQL (Render) / SQLite (Local)"]

    Client -->|"HTTPS / JSON (1 request per action)"| MW
    MW --> API
    API --> SVC
    SVC --> DB
    DB --> PG
```

---

## 3. Data Flow

```mermaid
sequenceDiagram
    actor User
    participant UI as Static Frontend (app.js)
    participant API as Web API Controller
    participant Svc as Business Service
    participant DB as EF Core / Database

    User->>UI: Clicks "Log Weight" or "Request Trainer"
    UI->>UI: Client-side validation & live preview
    UI->>API: Single HTTP JSON request (with encrypted auth + activity cookies)
    API->>Svc: Execute domain logic (e.g., CalculateBmi / RequestTrainerAsync)
    Svc->>DB: Save changes via ApplicationDbContext
    DB-->>Svc: Persisted entity
    Svc-->>API: Service result
    API-->>UI: JSON response + updated encrypted GymGuide.Activity cookie
    UI-->>User: Updated dashboard / chart
```

---

## 4. Use Case Diagram

```mermaid
flowchart LR
    Guest(["Visitor"])
    Member(["Member"])
    Trainer(["Trainer (MFA)"])
    Admin(["Admin (MFA)"])

    UC1["Explore Overview, Plans & Courses"]
    UC2["Register & Auto-Generate BMI Plan"]
    UC3["View Weekly Course & Log Session"]
    UC4["Track Weight & BMI Chart"]
    UC5["1-Click Request Personal Trainer"]
    UC6["View Assigned Clients & Adjust Plans"]
    UC7["Manage Trainers, Courses, Exercises & Plans"]
    UC8["Record Payments & View Financial Reports"]

    Guest --> UC1
    Guest --> UC2
    Member --> UC3
    Member --> UC4
    Member --> UC5
    Trainer --> UC6
    Admin --> UC7
    Admin --> UC8
```

---

## 5. Key Engineering & Security Features

- **Pure Web API Architecture:** All server logic is exposed via JSON REST endpoints (`/api/...`), cleanly separated from the static frontend in `wwwroot/`.
- **Multi-Factor Authentication (MFA) for Privileged Users:** Accounts in `Admin` or `Trainer` roles require a 6-digit one-time verification code (`POST /api/auth/verify-mfa`) after password verification.
- **No Exposed Access Levels:** Public pages, registration, and login forms never expose internal roles (`Admin`, `Trainer`) or demo credentials. Public registration creates standard `Member` accounts only.
- **Encryption & Activity Tracking:**
  - Passwords hashed with ASP.NET Identity PBKDF2.
  - Authentication uses `HttpOnly`, `SameSite=Lax` cookies with 8-hour sliding expiration and strict past/future time bounds.
  - `UserActivityMiddleware` tracks user actions in an encrypted `GymGuide.Activity` cookie using ASP.NET Core `IDataProtectionProvider`.
- **Landing Experience Before Sign-Up:** Visitors can explore gym features, membership plans, filterable training courses, and the BMI classification table before creating an account.
- **One Request Per Action & Client-Side Efficiency:** Course filtering, live BMI previews, workout day-tab switching, and plan price syncing run locally in JavaScript without calling the backend on every click.
- **Passive Mode When Sleeping:** No aggressive background polling timers; `/api/public/health` provides a lightweight passive health check.
- **Accessibility & Responsive Design:**
  - **Dark / Light Mode** toggle persisted in `localStorage`.
  - **Text Zoom** controls (`A-`, `A`, `A+`) and **High-Legibility Font** toggle (`Atkinson Hyperlegible`).
  - **Collapsible Left Sidebar** on desktop and slide-over drawer on mobile.
  - Responsive layout hides secondary/redundant columns on small screens.

---

## 6. Web API Endpoints & OpenAPI Reference

- **OpenAPI 3.0.3 Specification:** [`wwwroot/openapi.json`](wwwroot/openapi.json) (available live at `/openapi.json`)
- **Technical Report:** [`REPORT.md`](REPORT.md)
- **Load-Test Script & Results:** [`scripts/load_test.ps1`](scripts/load_test.ps1) & [`scripts/load_test_results.txt`](scripts/load_test_results.txt)

### Example Requests (Main Workflow)
```bash
# 1. Public overview
curl -s https://gym-guide-50uy.onrender.com/api/public/overview

# 2. Sign in (cookie stored in cookies.txt)
curl -i -c cookies.txt -X POST https://gym-guide-50uy.onrender.com/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"member@example.com","password":"YourPassword123","rememberMe":false}'

# 3. Get active workout course
curl -s -b cookies.txt https://gym-guide-50uy.onrender.com/api/member/my-course
```

| Area | Endpoint | Method | Auth | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| **Public** | `/api/public/health` | `GET` | Public | Passive health check |
| **Public** | `/api/public/overview` | `GET` | Public | Gym stats, plans & courses for visitors |
| **Auth** | `/api/auth/login` | `POST` | Public | Sign in (triggers MFA for privileged roles) |
| **Auth** | `/api/auth/verify-mfa` | `POST` | Public | Verify 6-digit MFA code |
| **Auth** | `/api/auth/register` | `POST` | Public | Register Member + BMI + auto-course |
| **Auth** | `/api/auth/me` | `GET` | Any | Current user & encrypted activity info |
| **Auth** | `/api/auth/logout` | `POST` | Any | Sign out & clear activity cookie |
| **Member** | `/api/member/profile` | `GET`, `PUT` | Member | View/update profile & recalculate BMI |
| **Member** | `/api/member/request-trainer` | `POST` | Member | 1-click personal trainer request |
| **Member** | `/api/member/weight-tracker` | `GET`, `POST` | Member | Weight history & log new weight |
| **Member** | `/api/member/my-course` | `GET` | Member | Active recommended course & weekly schedule |
| **Member** | `/api/member/complete-session` | `POST` | Member | Log today's workout session |
| **Trainer** | `/api/trainer/dashboard` | `GET` | Trainer/Admin | Assigned members & workload |
| **Trainer** | `/api/trainer/members/{id}` | `GET` | Trainer/Admin | Member details & weight logs |
| **Trainer** | `/api/trainer/adjust-course` | `POST` | Trainer/Admin | Adjust member's active workout course |
| **Admin** | `/api/admin/dashboard` | `GET` | Admin | KPIs, workloads, pending requests |
| **Admin** | `/api/admin/requests/{id}/resolve` | `POST` | Admin | Auto-assign pending trainer request |
| **Admin** | `/api/admin/trainers` | `GET`, `POST`, `PUT`, `DELETE` | Admin | Manage trainers & availability |
| **Admin** | `/api/admin/courses` | `GET`, `POST`, `PUT`, `DELETE` | Admin | Manage training courses |
| **Admin** | `/api/admin/exercises` | `GET`, `POST`, `PUT`, `DELETE` | Admin | Manage exercise library |
| **Admin** | `/api/admin/plans` | `GET`, `POST` | Admin | Manage membership plans |
| **Admin** | `/api/admin/payments` | `GET`, `POST` | Admin | Record & list payments |
| **Admin** | `/api/admin/reports` | `GET` | Admin | Revenue & trainer workload reports |

---

## 7. Running Locally & Running Tests

### Prerequisites
- [.NET 10 SDK](https://dotnet.microsoft.com/download)

### Run the Application (SQLite Local Dev)
```bash
dotnet run
```
Open `https://localhost:5001` or `http://localhost:5000` in your browser.

### Run the 17 Automated Unit Tests
```bash
dotnet run -- --test
```
Tests cover BMI boundary accuracy, course recommendations, workout session logging, trainer capacity/specialization matching, safe course replacement, and revenue calculations.
