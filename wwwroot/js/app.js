/**
 * GymGuide SPA Frontend (Pure Web API Client)
 * - Uses fetch() against /api/* endpoints
 * - Client-side caching & filtering to avoid redundant backend calls
 * - Passive mode: no background polling when idle or hidden
 * - Accessibility: Dark mode, text zoom, high-legibility font, collapsible left sidebar
 */
const App = (() => {
    const state = {
        user: null,
        activity: null,
        overview: null,
        cache: {},
        inFlight: {},
        zoom: parseInt(localStorage.getItem('gg_zoom') || '100', 10),
        theme: localStorage.getItem('gg_theme') || 'light',
        accessibleFont: localStorage.getItem('gg_font') === '1',
        sidebarCollapsed: localStorage.getItem('gg_sidebar_collapsed') === '1',
        mfaChallengeToken: null,
        weightChart: null,
        currentView: 'home'
    };

    // ── Initialization & Accessibility ────────────────────────────────────────
    async function init() {
        applyAccessibility();
        document.getElementById('btnSidebarToggle').addEventListener('click', toggleSidebar);

        // Passive visibility listener (no background polling)
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') {
                // System remains passive when tab is hidden/sleeping
            }
        });

        await refreshSession();

        const hash = (window.location.hash || '#home').replace('#', '');
        if (state.user) {
            const defaultView = state.user.role === 'Admin' ? 'admin-dashboard'
                : state.user.role === 'Trainer' ? 'trainer-dashboard'
                : 'member-course';
            await navigate(hash && hash !== 'home' && hash !== 'login' && hash !== 'register' ? hash : defaultView);
        } else {
            await navigate(hash || 'home');
        }
    }

    function applyAccessibility() {
        document.documentElement.setAttribute('data-theme', state.theme);
        document.documentElement.style.fontSize = `${state.zoom}%`;
        document.body.classList.toggle('font-accessible', state.accessibleFont);

        const themeIcon = document.querySelector('#btnThemeToggle i');
        if (themeIcon) {
            themeIcon.className = state.theme === 'dark' ? 'bi bi-sun-fill' : 'bi bi-moon-stars-fill';
        }
        const fontBtn = document.getElementById('btnFontToggle');
        if (fontBtn) fontBtn.classList.toggle('active', state.accessibleFont);

        const sidebar = document.getElementById('leftSidebar');
        if (sidebar) sidebar.classList.toggle('collapsed', state.sidebarCollapsed);
    }

    function toggleTheme() {
        state.theme = state.theme === 'dark' ? 'light' : 'dark';
        localStorage.setItem('gg_theme', state.theme);
        applyAccessibility();
    }

    function adjustZoom(delta) {
        state.zoom = delta === 0 ? 100 : Math.min(130, Math.max(85, state.zoom + delta));
        localStorage.setItem('gg_zoom', String(state.zoom));
        applyAccessibility();
    }

    function toggleAccessibleFont() {
        state.accessibleFont = !state.accessibleFont;
        localStorage.setItem('gg_font', state.accessibleFont ? '1' : '0');
        applyAccessibility();
    }

    function toggleSidebar() {
        const sidebar = document.getElementById('leftSidebar');
        if (window.innerWidth <= 768) {
            sidebar.classList.toggle('mobile-open');
        } else {
            toggleSidebarCollapse();
        }
    }

    function toggleSidebarCollapse() {
        state.sidebarCollapsed = !state.sidebarCollapsed;
        localStorage.setItem('gg_sidebar_collapsed', state.sidebarCollapsed ? '1' : '0');
        const sidebar = document.getElementById('leftSidebar');
        sidebar.classList.toggle('collapsed', state.sidebarCollapsed);
        const icon = document.getElementById('sidebarCollapseIcon');
        if (icon) {
            icon.className = state.sidebarCollapsed ? 'bi bi-chevron-bar-right' : 'bi bi-chevron-bar-left';
        }
    }

    // ── API Helper & Client-Side Cache (No Duplicate Backend Calls) ──────────
    async function getCached(key, url) {
        if (Object.prototype.hasOwnProperty.call(state.cache, key)) {
            return state.cache[key];
        }
        if (state.inFlight[key]) {
            return state.inFlight[key];
        }
        state.inFlight[key] = api(url)
            .then(data => {
                state.cache[key] = data;
                return data;
            })
            .finally(() => {
                delete state.inFlight[key];
            });
        return state.inFlight[key];
    }

    function invalidateCache(...keys) {
        if (!keys.length) {
            state.cache = {};
            return;
        }
        keys.forEach(prefix => {
            Object.keys(state.cache).forEach(k => {
                if (k === prefix || k.startsWith(`${prefix}:`)) {
                    delete state.cache[k];
                }
            });
        });
    }

    function maxBirthDateStr(minAgeYears = 13) {
        const d = new Date();
        d.setFullYear(d.getFullYear() - minAgeYears);
        return d.toISOString().split('T')[0];
    }

    function validateDobClient(dobStr) {
        if (!dobStr) return null;
        const maxStr = maxBirthDateStr(13);
        const todayStr = new Date().toISOString().split('T')[0];
        if (dobStr > todayStr) return 'Date of birth cannot be in the future.';
        if (dobStr > maxStr) return 'Member must be at least 13 years old.';
        if (dobStr < '1900-01-01') return 'Date of birth cannot be earlier than 1900-01-01.';
        return null;
    }

    async function api(url, options = {}) {
        const res = await fetch(url, {
            credentials: 'same-origin',
            headers: {
                'Content-Type': 'application/json',
                ...(options.headers || {})
            },
            ...options
        });

        let data = null;
        const contentType = res.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
            data = await res.json();
        }

        if (!res.ok) {
            if (res.status === 401) {
                state.user = null;
                updateShell();
            }
            const err = new Error(data?.message || `Request failed (${res.status})`);
            err.status = res.status;
            err.data = data;
            throw err;
        }
        return data;
    }

    function showAlert(message, type = 'success') {
        const el = document.getElementById('alertContainer');
        el.innerHTML = `
            <div class="alert alert-${type} alert-dismissible fade show shadow-sm" role="alert">
                <i class="bi ${type === 'success' ? 'bi-check-circle-fill' : type === 'danger' ? 'bi-exclamation-triangle-fill' : 'bi-info-circle-fill'} me-2"></i>
                ${escapeHtml(message)}
                <button type="button" class="btn-close" data-bs-dismiss="alert" aria-label="Close"></button>
            </div>`;
    }

    function clearAlert() {
        document.getElementById('alertContainer').innerHTML = '';
    }

    function escapeHtml(str) {
        if (str === null || str === undefined) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    // ── Session & Navigation ──────────────────────────────────────────────────
    async function refreshSession() {
        try {
            const res = await api('/api/auth/me');
            state.user = res.authenticated ? res.user : null;
            state.activity = res.activity || null;
        } catch {
            state.user = null;
            state.activity = null;
        }
        updateShell();
    }

    function updateShell() {
        const sidebar = document.getElementById('leftSidebar');
        const btnToggle = document.getElementById('btnSidebarToggle');
        const topAuth = document.getElementById('topAuthArea');
        const nav = document.getElementById('sidebarNav');

        if (!state.user) {
            sidebar.classList.add('d-none');
            btnToggle.classList.add('d-none');
            topAuth.innerHTML = `
                <button type="button" class="btn btn-sm btn-outline-light" onclick="App.navigate('login')">Sign In</button>
                <button type="button" class="btn btn-sm btn-gym" onclick="App.navigate('register')">Get Started</button>
            `;
            return;
        }

        sidebar.classList.remove('d-none');
        btnToggle.classList.remove('d-none');
        document.getElementById('sidebarUserName').textContent = state.user.fullName || state.user.email;

        topAuth.innerHTML = `
            <span class="badge bg-warning text-dark hide-on-mobile">${escapeHtml(state.user.fullName)}</span>
            <button type="button" class="btn btn-sm btn-outline-danger hide-on-mobile" onclick="App.logout()">
                <i class="bi bi-box-arrow-right"></i> Sign Out
            </button>
        `;

        const role = state.user.role;
        let items = [];
        if (role === 'Member') {
            items = [
                { id: 'member-course', icon: 'bi-calendar2-check', label: 'My Course' },
                { id: 'member-weight', icon: 'bi-graph-up-arrow', label: 'Weight & BMI' },
                { id: 'member-payments', icon: 'bi-credit-card-fill', label: 'Payments & Plans' },
                { id: 'member-profile', icon: 'bi-person-badge', label: 'My Profile' },
                { id: 'home', icon: 'bi-compass', label: 'Explore Gym' }
            ];
        } else if (role === 'Trainer') {
            items = [
                { id: 'trainer-dashboard', icon: 'bi-people-fill', label: 'My Clients' },
                { id: 'home', icon: 'bi-compass', label: 'Gym Overview' }
            ];
        } else if (role === 'Admin') {
            items = [
                { id: 'admin-dashboard', icon: 'bi-speedometer2', label: 'Dashboard' },
                { id: 'admin-trainers', icon: 'bi-person-workspace', label: 'Trainers' },
                { id: 'admin-courses', icon: 'bi-journal-richtext', label: 'Courses' },
                { id: 'admin-exercises', icon: 'bi-activity', label: 'Exercises' },
                { id: 'admin-plans', icon: 'bi-card-checklist', label: 'Plans' },
                { id: 'admin-payments', icon: 'bi-credit-card', label: 'Payments' },
                { id: 'admin-reports', icon: 'bi-bar-chart-line', label: 'Reports' },
                { id: 'trainer-dashboard', icon: 'bi-people', label: 'Trainer View' }
            ];
        }

        nav.innerHTML = `<div class="sidebar-section-title">Quick Access</div>` +
            items.map(item => `
                <a class="nav-link ${state.currentView === item.id ? 'active' : ''}" onclick="App.navigate('${item.id}'); return false;">
                    <i class="bi ${item.icon}"></i>
                    <span class="nav-label">${item.label}</span>
                </a>
            `).join('');
    }

    async function navigate(view, param = null) {
        clearAlert();
        state.currentView = view;
        window.location.hash = view;
        updateShell();

        const sidebar = document.getElementById('leftSidebar');
        if (sidebar) sidebar.classList.remove('mobile-open');

        const container = document.getElementById('appView');
        container.innerHTML = `<div class="text-center py-5"><div class="spinner-border text-warning"></div></div>`;

        try {
            switch (view) {
                case 'home': await renderHome(container); break;
                case 'login': renderLogin(container); break;
                case 'register': renderRegister(container); break;
                case 'member-course': await renderMemberCourse(container); break;
                case 'member-weight': await renderMemberWeight(container); break;
                case 'member-payments': await renderMemberPayments(container); break;
                case 'member-profile': await renderMemberProfile(container); break;
                case 'trainer-dashboard': await renderTrainerDashboard(container); break;
                case 'trainer-member': await renderTrainerMemberDetails(container, param); break;
                case 'admin-dashboard': await renderAdminDashboard(container); break;
                case 'admin-trainers': await renderAdminTrainers(container); break;
                case 'admin-courses': await renderAdminCourses(container); break;
                case 'admin-exercises': await renderAdminExercises(container); break;
                case 'admin-plans': await renderAdminPlans(container); break;
                case 'admin-payments': await renderAdminPayments(container); break;
                case 'admin-reports': await renderAdminReports(container); break;
                default: await renderHome(container); break;
            }
        } catch (err) {
            if (err.status === 401) {
                renderLogin(container);
                showAlert('Please sign in to continue.', 'warning');
            } else {
                container.innerHTML = `<div class="alert alert-danger">${escapeHtml(err.message)}</div>`;
            }
        }
    }

    // ── Public Landing Page (Explains System Before Sign-Up) ──────────────────
    async function renderHome(container) {
        if (!state.overview) {
            state.overview = await getCached('overview', '/api/public/overview');
        }
        const { stats, plans, courses } = state.overview;

        container.innerHTML = `
            <section class="hero-section p-4 p-md-5 mb-4">
                <div class="row align-items-center">
                    <div class="col-lg-8">
                        <span class="badge bg-warning text-dark mb-3 px-3 py-2 fw-bold">SMART FITNESS &amp; COACHING</span>
                        <h1 class="display-5 fw-bold mb-3">Train Smarter with Personalized BMI &amp; Workout Guidance</h1>
                        <p class="lead text-light opacity-75 mb-4">
                            GymGuide analyzes your Body Mass Index (BMI) and fitness goal to match you with structured weekly workout programs, weight progress charts, and certified personal trainers.
                        </p>
                        <div class="d-flex gap-3 flex-wrap">
                            ${state.user
            ? `<button class="btn btn-gym btn-lg px-4" onclick="App.navigate('${state.user.role === 'Admin' ? 'admin-dashboard' : state.user.role === 'Trainer' ? 'trainer-dashboard' : 'member-course'}')"><i class="bi bi-speedometer2 me-2"></i>Open My Dashboard</button>`
            : `<button class="btn btn-gym btn-lg px-4" onclick="App.navigate('register')"><i class="bi bi-person-plus me-2"></i>Create Member Account</button>
                                   <button class="btn btn-outline-light btn-lg px-4" onclick="App.navigate('login')"><i class="bi bi-box-arrow-in-right me-2"></i>Sign In</button>`
                            }
                        </div>
                    </div>
                </div>
            </section>

            <div id="section-features" class="row g-4 mb-4">
                <div class="col-md-4">
                    <div class="card-fitness p-4 h-100">
                        <div class="text-warning fs-2 mb-2"><i class="bi bi-calculator-fill"></i></div>
                        <h5>Automatic BMI Analysis</h5>
                        <p class="text-muted mb-0">Instant BMI calculation and classification (Underweight, Normal, Overweight, Obese) paired with historical weight tracking.</p>
                    </div>
                </div>
                <div class="col-md-4">
                    <div class="card-fitness p-4 h-100">
                        <div class="text-warning fs-2 mb-2"><i class="bi bi-calendar-week-fill"></i></div>
                        <h5>Tailored Weekly Courses</h5>
                        <p class="text-muted mb-0">Day-by-day exercise routines matched to your fitness goal and BMI category, with 1-click daily session logging.</p>
                    </div>
                </div>
                <div class="col-md-4">
                    <div class="card-fitness p-4 h-100">
                        <div class="text-warning fs-2 mb-2"><i class="bi bi-person-check-fill"></i></div>
                        <h5>1-Click Trainer Matching</h5>
                        <p class="text-muted mb-0">Request a personal trainer anytime with a single button and get matched automatically based on coach availability.</p>
                    </div>
                </div>
            </div>

            <!-- Filterable Training Programs with Quick-Link Tabs (Client-side: zero backend calls) -->
            <div id="section-programs" class="card-fitness p-4 mb-4">
                <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
                    <div>
                        <h4 class="mb-0">Explore Training Programs</h4>
                        <small class="text-muted">Quick links &amp; instant local filtering</small>
                    </div>
                    <select id="filterLevel" class="form-select form-select-sm w-auto" onchange="App.filterPublicCourses()">
                        <option value="">All Levels</option>
                        <option value="Beginner">Beginner</option>
                        <option value="Intermediate">Intermediate</option>
                        <option value="Advanced">Advanced</option>
                    </select>
                </div>
                <ul class="nav nav-pills gap-2 mb-3" id="programQuickTabs">
                    <li class="nav-item"><button type="button" class="nav-link active py-1 px-3" data-goal="" onclick="App.setGoalTab(this, '')">All Programs</button></li>
                    <li class="nav-item"><button type="button" class="nav-link py-1 px-3" data-goal="Lose weight" onclick="App.setGoalTab(this, 'Lose weight')">Lose weight</button></li>
                    <li class="nav-item"><button type="button" class="nav-link py-1 px-3" data-goal="Build muscle" onclick="App.setGoalTab(this, 'Build muscle')">Build muscle</button></li>
                    <li class="nav-item"><button type="button" class="nav-link py-1 px-3" data-goal="Stay fit" onclick="App.setGoalTab(this, 'Stay fit')">Stay fit</button></li>
                    <li class="nav-item"><button type="button" class="nav-link py-1 px-3" onclick="App.scrollToSection('section-plans')"><i class="bi bi-card-checklist me-1"></i>Membership Plans</button></li>
                    <li class="nav-item"><button type="button" class="nav-link py-1 px-3" onclick="App.scrollToSection('section-bmi')"><i class="bi bi-calculator me-1"></i>BMI Guide</button></li>
                </ul>
                <input type="hidden" id="filterGoal" value="" />
                <div id="publicCoursesGrid" class="row g-3"></div>
            </div>

            <!-- Membership Plans & BMI Reference -->
            <div class="row g-4">
                <div id="section-plans" class="col-lg-6">
                    <div class="card-fitness p-4 h-100">
                        <h4 class="mb-3">Membership Plans</h4>
                        <div class="row g-3">
                            ${plans.map(p => `
                                <div class="col-sm-6">
                                    <div class="border rounded-3 p-3 h-100">
                                        <div class="d-flex justify-content-between align-items-center mb-1">
                                            <strong>${escapeHtml(p.name)}</strong>
                                            <span class="badge bg-warning text-dark">$${p.price}</span>
                                        </div>
                                        <small class="text-muted d-block mb-1">${p.durationMonths} Month(s)</small>
                                        <small class="text-muted">${p.includesTrainer ? 'Includes Personal Trainer' : 'Self-Guided Fitness Access'}</small>
                                    </div>
                                </div>
                            `).join('')}
                        </div>
                    </div>
                </div>
                <div id="section-bmi" class="col-lg-6">
                    <div class="card-fitness p-4 h-100">
                        <h4 class="mb-3">BMI Classification Guide</h4>
                        <div class="table-responsive">
                            <table class="table table-sm align-middle mb-0">
                                <thead class="table-light">
                                    <tr><th>Category</th><th>BMI Range</th><th class="hide-on-mobile">Recommended Focus</th></tr>
                                </thead>
                                <tbody>
                                    <tr><td><span class="badge bg-info text-dark">Underweight</span></td><td>&lt; 18.5</td><td class="hide-on-mobile">Strength &amp; Lean Mass</td></tr>
                                    <tr><td><span class="badge bg-success">Normal</span></td><td>18.5 – 24.9</td><td class="hide-on-mobile">Maintenance &amp; Conditioning</td></tr>
                                    <tr><td><span class="badge bg-warning text-dark">Overweight</span></td><td>25.0 – 29.9</td><td class="hide-on-mobile">Fat Burn &amp; Cardio</td></tr>
                                    <tr><td><span class="badge bg-danger">Obese</span></td><td>&ge; 30.0</td><td class="hide-on-mobile">Low-Impact Weight Loss</td></tr>
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            </div>
        `;

        filterPublicCourses();
    }

    function scrollToSection(id) {
        const el = document.getElementById(id);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    function setGoalTab(btn, goal) {
        document.querySelectorAll('#programQuickTabs .nav-link').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const input = document.getElementById('filterGoal');
        if (input) input.value = goal;
        filterPublicCourses();
    }

    function filterPublicCourses() {
        const grid = document.getElementById('publicCoursesGrid');
        if (!grid || !state.overview) return;

        const goal = document.getElementById('filterGoal')?.value || '';
        const level = document.getElementById('filterLevel')?.value || '';

        const filtered = state.overview.courses.filter(c =>
            (!goal || c.goal === goal) && (!level || c.level === level)
        );

        if (!filtered.length) {
            grid.innerHTML = `<div class="col-12 text-muted">No courses match the selected filters.</div>`;
            return;
        }

        grid.innerHTML = filtered.map(c => `
            <div class="col-md-4">
                <div class="card-fitness p-3 h-100 d-flex flex-column justify-content-between" role="button" tabindex="0"
                     onclick="App.openCourseDetails(${c.courseId})"
                     onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();App.openCourseDetails(${c.courseId});}">
                    <div>
                        <div class="d-flex justify-content-between align-items-start mb-2">
                            <h6 class="mb-0">${escapeHtml(c.name)}</h6>
                            <span class="badge bg-secondary">${escapeHtml(c.level)}</span>
                        </div>
                        <p class="small text-muted mb-2">${escapeHtml(c.description || '')}</p>
                    </div>
                    <div class="d-flex justify-content-between align-items-center flex-wrap gap-2 mt-2">
                        <div class="d-flex gap-1 flex-wrap">
                            <span class="badge bg-warning text-dark">${escapeHtml(c.goal)}</span>
                            <span class="badge bg-light text-dark border">${c.durationWeeks} weeks</span>
                        </div>
                        <span class="small fw-semibold text-warning">View Plan <i class="bi bi-arrow-right"></i></span>
                    </div>
                </div>
            </div>
        `).join('');
    }

    function openCourseDetails(courseId) {
        const course = state.overview?.courses?.find(c => c.courseId === courseId);
        if (!course) return;

        let modalEl = document.getElementById('courseDetailModal');
        if (!modalEl) {
            modalEl = document.createElement('div');
            modalEl.id = 'courseDetailModal';
            modalEl.className = 'modal fade';
            modalEl.tabIndex = -1;
            modalEl.setAttribute('aria-hidden', 'true');
            document.body.appendChild(modalEl);
        }

        const dayOrder = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
        const grouped = {};
        (course.exercises || []).forEach(ex => {
            const d = ex.day || 'General';
            if (!grouped[d]) grouped[d] = [];
            grouped[d].push(ex);
        });
        const sortedDays = Object.keys(grouped).sort((a, b) => {
            const ia = dayOrder.indexOf(a);
            const ib = dayOrder.indexOf(b);
            return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
        });

        const scheduleHtml = sortedDays.length === 0
            ? `<p class="text-muted mb-0">Exercise schedule will be personalized upon enrollment.</p>`
            : sortedDays.map(day => `
                <div class="mb-3">
                    <h6 class="fw-bold text-warning mb-2">${escapeHtml(day)}</h6>
                    <div class="table-responsive">
                        <table class="table table-sm align-middle mb-0">
                            <thead class="table-light">
                                <tr><th>Exercise</th><th>Muscle</th><th>Sets</th><th>Reps / Time</th></tr>
                            </thead>
                            <tbody>
                                ${grouped[day].map(ex => `
                                    <tr>
                                        <td><strong>${escapeHtml(ex.name)}</strong></td>
                                        <td><span class="badge bg-secondary">${escapeHtml(ex.muscleGroup || '-')}</span></td>
                                        <td>${ex.sets ?? '-'}</td>
                                        <td>${ex.reps ? `${ex.reps} reps` : ex.durationMinutes ? `${ex.durationMinutes} min` : '-'}</td>
                                    </tr>
                                `).join('')}
                            </tbody>
                        </table>
                    </div>
                </div>
            `).join('');

        modalEl.innerHTML = `
            <div class="modal-dialog modal-lg modal-dialog-scrollable">
                <div class="modal-content">
                    <div class="modal-header">
                        <div>
                            <h5 class="modal-title mb-1">${escapeHtml(course.name)}</h5>
                            <div class="d-flex gap-2 flex-wrap">
                                <span class="badge bg-warning text-dark">${escapeHtml(course.goal)}</span>
                                <span class="badge bg-secondary">${escapeHtml(course.level)}</span>
                                <span class="badge bg-info text-dark">${escapeHtml(course.bmiCategory || 'All BMI')}</span>
                                <span class="badge bg-light text-dark border">${course.durationWeeks} weeks</span>
                            </div>
                        </div>
                        <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button>
                    </div>
                    <div class="modal-body">
                        <p class="text-muted">${escapeHtml(course.description || '')}</p>
                        <hr />
                        <h6 class="fw-bold mb-3">Weekly Exercise Schedule</h6>
                        ${scheduleHtml}
                    </div>
                    <div class="modal-footer">
                        <button type="button" class="btn btn-outline-secondary" data-bs-dismiss="modal">Close</button>
                        ${state.user
                            ? `<button type="button" class="btn btn-gym" data-bs-dismiss="modal" onclick="App.navigate('${state.user.role === 'Member' ? 'member-course' : 'home'}')">Go to My Course</button>`
                            : `<button type="button" class="btn btn-gym" data-bs-dismiss="modal" onclick="App.navigate('register')">Start This Program</button>`
                        }
                    </div>
                </div>
            </div>
        `;

        bootstrap.Modal.getOrCreateInstance(modalEl).show();
    }

    // ── Authentication (Unified Login + MFA for Privileged Accounts) ──────────
    function renderLogin(container) {
        state.mfaChallengeToken = null;
        container.innerHTML = `
            <div class="row justify-content-center py-4">
                <div class="col-md-5 col-lg-4">
                    <div class="card-fitness p-4">
                        <h3 class="mb-1 text-center">Sign In</h3>
                        <p class="text-muted text-center small mb-4">Access your GymGuide account</p>

                        <form id="loginForm" onsubmit="App.submitLogin(event)">
                            <div class="mb-3">
                                <label class="form-label fw-semibold" for="loginEmail">Email Address</label>
                                <input type="email" id="loginEmail" class="form-control" required autocomplete="email" />
                            </div>
                            <div class="mb-3">
                                <label class="form-label fw-semibold" for="loginPassword">Password</label>
                                <input type="password" id="loginPassword" class="form-control" required autocomplete="current-password" />
                            </div>
                            <div class="form-check mb-3">
                                <input class="form-check-input" type="checkbox" id="loginRemember" />
                                <label class="form-check-label small" for="loginRemember">Keep me signed in</label>
                            </div>
                            <button type="submit" class="btn btn-gym w-100 py-2">Sign In</button>
                        </form>

                        <form id="mfaForm" class="d-none" onsubmit="App.submitMfa(event)">
                            <div class="alert alert-info small" id="mfaInfo"></div>
                            <div id="mfaEnrollBox" class="d-none text-center mb-3">
                                <img id="mfaQrImg" alt="Authenticator QR Code" class="border rounded p-2 bg-white mb-2" width="180" height="180" />
                                <div class="small text-muted">Manual key: <code id="mfaManualKey"></code></div>
                            </div>
                            <div class="mb-3">
                                <label class="form-label fw-semibold" for="mfaCode">6-Digit Authenticator Code</label>
                                <input type="text" id="mfaCode" class="form-control text-center fs-5 fw-bold" maxlength="6" required autocomplete="one-time-code" />
                            </div>
                            <button type="submit" class="btn btn-gym w-100 py-2">Verify &amp; Continue</button>
                        </form>

                        <div class="text-center mt-3">
                            <small class="text-muted">New to GymGuide?
                                <a href="#register" onclick="App.navigate('register'); return false;">Create an account</a>
                            </small>
                        </div>
                    </div>
                </div>
            </div>
        `;
    }

    async function submitLogin(e) {
        e.preventDefault();
        clearAlert();
        try {
            const res = await api('/api/auth/login', {
                method: 'POST',
                body: JSON.stringify({
                    email: document.getElementById('loginEmail').value,
                    password: document.getElementById('loginPassword').value,
                    rememberMe: document.getElementById('loginRemember').checked
                })
            });

            if (res.requiresMfa) {
                state.mfaChallengeToken = res.challengeToken;
                document.getElementById('loginForm').classList.add('d-none');
                document.getElementById('mfaForm').classList.remove('d-none');
                document.getElementById('mfaInfo').textContent = res.message || 'Enter the 6-digit code from your Authenticator app.';
                const enrollBox = document.getElementById('mfaEnrollBox');
                if (res.requiresEnrollment && res.otpauthUri) {
                    enrollBox.classList.remove('d-none');
                    document.getElementById('mfaQrImg').src = `https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(res.otpauthUri)}`;
                    document.getElementById('mfaManualKey').textContent = res.manualKey || '';
                } else {
                    enrollBox.classList.add('d-none');
                }
                return;
            }

            await completeSignIn(res);
        } catch (err) {
            showAlert(err.message, 'danger');
        }
    }

    async function submitMfa(e) {
        e.preventDefault();
        clearAlert();
        try {
            const res = await api('/api/auth/verify-mfa', {
                method: 'POST',
                body: JSON.stringify({
                    challengeToken: state.mfaChallengeToken,
                    code: document.getElementById('mfaCode').value
                })
            });
            await completeSignIn(res);
        } catch (err) {
            showAlert(err.message, 'danger');
        }
    }

    async function completeSignIn(userPayload) {
        state.user = userPayload;
        invalidateCache();
        updateShell();
        const target = userPayload.role === 'Admin' ? 'admin-dashboard'
            : userPayload.role === 'Trainer' ? 'trainer-dashboard'
            : 'member-course';
        await navigate(target);
    }

    function renderRegister(container) {
        container.innerHTML = `
            <div class="row justify-content-center py-3">
                <div class="col-md-8 col-lg-6">
                    <div class="card-fitness p-4">
                        <h3 class="mb-1">Create Member Account</h3>
                        <p class="text-muted small mb-4">Enter your details to get your personalized BMI &amp; workout plan.</p>
                        <form onsubmit="App.submitRegister(event)">
                            <div class="row g-3">
                                <div class="col-md-6">
                                    <label class="form-label fw-semibold">Full Name</label>
                                    <input type="text" id="regName" class="form-control" required />
                                </div>
                                <div class="col-md-6">
                                    <label class="form-label fw-semibold">Email Address</label>
                                    <input type="email" id="regEmail" class="form-control" required />
                                </div>
                                <div class="col-md-6">
                                    <label class="form-label fw-semibold">Phone Number</label>
                                    <input type="text" id="regPhone" class="form-control" />
                                </div>
                                <div class="col-md-3">
                                    <label class="form-label fw-semibold">Date of Birth</label>
                                    <input type="date" id="regDob" class="form-control" min="1900-01-01" max="${maxBirthDateStr(13)}" />
                                </div>
                                <div class="col-md-3">
                                    <label class="form-label fw-semibold">Gender</label>
                                    <select id="regGender" class="form-select">
                                        <option value="Male">Male</option>
                                        <option value="Female">Female</option>
                                    </select>
                                </div>
                                <div class="col-md-4">
                                    <label class="form-label fw-semibold">Height (cm)</label>
                                    <input type="number" step="0.1" id="regHeight" class="form-control" value="170" required oninput="App.previewRegisterBmi()" />
                                </div>
                                <div class="col-md-4">
                                    <label class="form-label fw-semibold">Weight (kg)</label>
                                    <input type="number" step="0.1" id="regWeight" class="form-control" value="70" required oninput="App.previewRegisterBmi()" />
                                </div>
                                <div class="col-md-4">
                                    <label class="form-label fw-semibold">Fitness Goal</label>
                                    <select id="regGoal" class="form-select">
                                        <option value="Stay fit">Stay fit</option>
                                        <option value="Weight loss">Weight loss</option>
                                        <option value="Muscle gain">Muscle gain</option>
                                    </select>
                                </div>
                                <div class="col-12">
                                    <div class="alert alert-light border small mb-0" id="regBmiPreview">Live BMI Preview: 24.2 (Normal)</div>
                                </div>
                                <div class="col-md-6">
                                    <label class="form-label fw-semibold">Password</label>
                                    <input type="password" id="regPassword" class="form-control" minlength="6" required />
                                </div>
                                <div class="col-md-6">
                                    <label class="form-label fw-semibold">Confirm Password</label>
                                    <input type="password" id="regConfirm" class="form-control" minlength="6" required />
                                </div>
                            </div>
                            <button type="submit" class="btn btn-gym w-100 py-2 mt-4">Create Account &amp; Generate Plan</button>
                        </form>
                    </div>
                </div>
            </div>
        `;
        previewRegisterBmi();
    }

    function previewRegisterBmi() {
        const h = parseFloat(document.getElementById('regHeight')?.value || '0');
        const w = parseFloat(document.getElementById('regWeight')?.value || '0');
        const box = document.getElementById('regBmiPreview');
        if (!box || h <= 0 || w <= 0) return;
        const bmi = Math.round((w / ((h / 100) ** 2)) * 10) / 10;
        const cat = bmi < 18.5 ? 'Underweight' : bmi <= 24.9 ? 'Normal' : bmi <= 29.9 ? 'Overweight' : 'Obese';
        box.innerHTML = `Live BMI Preview: <strong>${bmi}</strong> (${cat})`;
    }

    async function submitRegister(e) {
        e.preventDefault();
        clearAlert();
        const dobVal = document.getElementById('regDob')?.value || '';
        const dobErr = validateDobClient(dobVal);
        if (dobErr) {
            showAlert(dobErr, 'danger');
            return;
        }
        try {
            const res = await api('/api/auth/register', {
                method: 'POST',
                body: JSON.stringify({
                    fullName: document.getElementById('regName').value,
                    email: document.getElementById('regEmail').value,
                    phoneNumber: document.getElementById('regPhone').value,
                    dateOfBirth: dobVal || null,
                    gender: document.getElementById('regGender').value,
                    heightCm: parseFloat(document.getElementById('regHeight').value),
                    initialWeightKg: parseFloat(document.getElementById('regWeight').value),
                    goal: document.getElementById('regGoal').value,
                    password: document.getElementById('regPassword').value,
                    confirmPassword: document.getElementById('regConfirm').value
                })
            });
            await completeSignIn(res);
            showAlert('Welcome to GymGuide! Your profile and workout plan are ready.');
        } catch (err) {
            showAlert(err.message, 'danger');
        }
    }

    async function logout() {
        await api('/api/auth/logout', { method: 'POST' });
        state.user = null;
        state.activity = null;
        state.inFlight = {};
        invalidateCache();
        updateShell();
        await navigate('home');
    }

    // ── Member Views ──────────────────────────────────────────────────────────
    async function renderMemberCourse(container) {
        const data = await getCached('member-course', '/api/member/my-course');
        if (!data.hasCourse) {
            container.innerHTML = `
                <div class="card-fitness p-4 text-center">
                    <h4>No Active Workout Course Yet</h4>
                    <p class="text-muted">${escapeHtml(data.message)}</p>
                    <button class="btn btn-gym" onclick="App.navigate('member-profile')">Complete My Profile</button>
                </div>`;
            return;
        }

        const days = data.schedule || [];
        container.innerHTML = `
            <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-4">
                <div>
                    <h2 class="mb-1">${escapeHtml(data.courseName)}</h2>
                    <span class="badge bg-warning text-dark me-1">${escapeHtml(data.goal)}</span>
                    <span class="badge bg-secondary me-1">${escapeHtml(data.level)}</span>
                    <span class="badge bg-info text-dark">${data.durationWeeks} Weeks</span>
                </div>
                <div class="d-flex gap-2">
                    <button class="btn btn-outline-primary btn-sm" onclick="App.requestTrainerOneClick()">
                        <i class="bi bi-person-plus-fill me-1"></i>Request Personal Trainer
                    </button>
                    <button class="btn ${data.completedToday ? 'btn-success disabled' : 'btn-gym'}" onclick="App.completeSession(${data.memberCourseId})">
                        <i class="bi bi-check2-circle me-1"></i>${data.completedToday ? 'Completed Today' : 'Complete Today\'s Session'}
                    </button>
                </div>
            </div>

            <div class="row g-3 mb-4">
                <div class="col-md-4"><div class="stat-card"><div class="stat-number">${data.completedSessionsCount}</div><div class="stat-label">Sessions Completed</div></div></div>
                <div class="col-md-4"><div class="stat-card"><div class="stat-number">${escapeHtml(data.bmiCategory)}</div><div class="stat-label">Target BMI Tier</div></div></div>
                <div class="col-md-4"><div class="stat-card"><div class="stat-number">${data.status}</div><div class="stat-label">Course Status</div></div></div>
            </div>

            <div class="card-fitness p-4">
                <h5 class="mb-3">Weekly Schedule</h5>
                <ul class="nav nav-pills mb-3 gap-1" id="dayTabs">
                    ${days.map((d, idx) => `
                        <li class="nav-item">
                            <button type="button" class="nav-link ${idx === 0 ? 'active' : ''}" onclick="App.switchDayTab(${idx})">${escapeHtml(d.day)}</button>
                        </li>
                    `).join('')}
                </ul>
                <div id="dayExercisesContainer"></div>
            </div>
        `;

        window._courseDays = days;
        if (days.length > 0) switchDayTab(0);
    }

    function switchDayTab(index) {
        const tabs = document.querySelectorAll('#dayTabs .nav-link');
        tabs.forEach((t, i) => t.classList.toggle('active', i === index));
        const day = (window._courseDays || [])[index];
        const target = document.getElementById('dayExercisesContainer');
        if (!day || !target) return;

        target.innerHTML = `
            <div class="table-responsive">
                <table class="table align-middle mb-0">
                    <thead class="table-light"><tr><th>Exercise</th><th>Muscle Group</th><th>Sets</th><th>Reps / Duration</th></tr></thead>
                    <tbody>
                        ${day.exercises.map(ex => `
                            <tr>
                                <td><strong>${escapeHtml(ex.name)}</strong><div class="small text-muted hide-on-mobile">${escapeHtml(ex.description)}</div></td>
                                <td><span class="badge bg-secondary">${escapeHtml(ex.muscleGroup)}</span></td>
                                <td>${ex.sets ?? '-'}</td>
                                <td>${ex.reps ? `${ex.reps} reps` : ex.durationMinutes ? `${ex.durationMinutes} min` : '-'}</td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </div>`;
    }

    async function completeSession(memberCourseId) {
        try {
            const res = await api('/api/member/complete-session', {
                method: 'POST',
                body: JSON.stringify({ memberCourseId })
            });
            invalidateCache('member-course');
            showAlert(res.message, res.logged ? 'success' : 'info');
            await renderMemberCourse(document.getElementById('appView'));
        } catch (err) {
            showAlert(err.message, 'danger');
        }
    }

    async function renderMemberWeight(container) {
        const data = await getCached('member-weight', '/api/member/weight-tracker');
        container.innerHTML = `
            <h2 class="mb-4">Weight &amp; BMI Tracker</h2>
            <div class="row g-4">
                <div class="col-lg-4">
                    <div class="card-fitness p-4">
                        <h5>Log New Weight</h5>
                        <p class="small text-muted">Current BMI: <strong>${data.currentBmi}</strong> (${escapeHtml(data.currentBmiCategory)})</p>
                        <form onsubmit="App.submitWeight(event)">
                            <div class="mb-3">
                                <label class="form-label fw-semibold">Weight (kg)</label>
                                <input type="number" step="0.1" id="newWeightInput" class="form-control" value="${data.currentWeightKg}" required />
                            </div>
                            <button type="submit" class="btn btn-gym w-100">Log Weight &amp; Update BMI</button>
                        </form>
                    </div>
                </div>
                <div class="col-lg-8">
                    <div class="card-fitness p-4 mb-4">
                        <h5>Progress Chart</h5>
                        <canvas id="weightChartCanvas" height="120"></canvas>
                    </div>
                    <div class="card-fitness p-4">
                        <h5>Weight History</h5>
                        <div class="table-responsive">
                            <table class="table table-sm align-middle mb-0">
                                <thead class="table-light"><tr><th>Date</th><th>Weight</th><th>BMI</th><th>Category</th></tr></thead>
                                <tbody>
                                    ${data.logs.map(l => `
                                        <tr>
                                            <td>${new Date(l.loggedAt).toLocaleDateString()}</td>
                                            <td><strong>${l.weightKg} kg</strong></td>
                                            <td>${l.bmi}</td>
                                            <td><span class="badge bg-warning text-dark">${escapeHtml(l.bmiCategory)}</span></td>
                                        </tr>
                                    `).join('')}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            </div>
        `;

        const chronological = [...data.logs].reverse();
        const ctx = document.getElementById('weightChartCanvas');
        if (ctx && typeof Chart !== 'undefined') {
            if (state.weightChart) state.weightChart.destroy();
            state.weightChart = new Chart(ctx, {
                type: 'line',
                data: {
                    labels: chronological.map(l => new Date(l.loggedAt).toLocaleDateString()),
                    datasets: [{
                        label: 'Weight (kg)',
                        data: chronological.map(l => l.weightKg),
                        borderColor: '#f59e0b',
                        backgroundColor: 'rgba(245, 158, 11, 0.15)',
                        tension: 0.3,
                        fill: true
                    }]
                }
            });
        }
    }

    async function submitWeight(e) {
        e.preventDefault();
        try {
            const res = await api('/api/member/weight-tracker', {
                method: 'POST',
                body: JSON.stringify({ weightKg: parseFloat(document.getElementById('newWeightInput').value) })
            });
            invalidateCache('member-weight', 'member-profile');
            showAlert(res.message);
            await renderMemberWeight(document.getElementById('appView'));
        } catch (err) {
            showAlert(err.message, 'danger');
        }
    }

    async function renderMemberProfile(container) {
        const p = await getCached('member-profile', '/api/member/profile');
        container.innerHTML = `
            <h2 class="mb-4">My Profile &amp; Coaching</h2>
            <div class="row g-4">
                <div class="col-lg-7">
                    <div class="card-fitness p-4">
                        <h5 class="mb-3">Body Details &amp; Goal</h5>
                        <form onsubmit="App.submitMemberProfile(event)">
                            <div class="row g-3">
                                <div class="col-md-6">
                                    <label class="form-label">Full Name</label>
                                    <input class="form-control" value="${escapeHtml(p.fullName)}" disabled />
                                </div>
                                <div class="col-md-6">
                                    <label class="form-label">Email</label>
                                    <input class="form-control" value="${escapeHtml(p.email)}" disabled />
                                </div>
                                <div class="col-md-6">
                                    <label class="form-label">Date of Birth</label>
                                    <input type="date" id="profDob" class="form-control" value="${p.dateOfBirth || ''}" min="1900-01-01" max="${maxBirthDateStr(13)}" />
                                </div>
                                <div class="col-md-6">
                                    <label class="form-label">Height (cm)</label>
                                    <input type="number" step="0.1" id="profHeight" class="form-control" value="${p.heightCm || 170}" required />
                                </div>
                                <div class="col-md-6">
                                    <label class="form-label">Gender</label>
                                    <select id="profGender" class="form-select">
                                        <option value="Male" ${p.gender === 'Male' ? 'selected' : ''}>Male</option>
                                        <option value="Female" ${p.gender === 'Female' ? 'selected' : ''}>Female</option>
                                    </select>
                                </div>
                                <div class="col-md-6">
                                    <label class="form-label">Goal</label>
                                    <select id="profGoal" class="form-select">
                                        <option value="Stay fit" ${p.goal === 'Stay fit' ? 'selected' : ''}>Stay fit</option>
                                        <option value="Weight loss" ${p.goal === 'Weight loss' ? 'selected' : ''}>Weight loss</option>
                                        <option value="Muscle gain" ${p.goal === 'Muscle gain' ? 'selected' : ''}>Muscle gain</option>
                                    </select>
                                </div>
                            </div>
                            <button type="submit" class="btn btn-gym mt-3">Save Profile</button>
                        </form>
                    </div>
                </div>
                <div class="col-lg-5">
                    <div class="card-fitness p-4">
                        <h5 class="mb-3">Personal Trainer Service</h5>
                        ${p.assignedTrainerName
                            ? `<div class="alert alert-success mb-3"><strong>Assigned Trainer:</strong> ${escapeHtml(p.assignedTrainerName)}<br/><small>Specialization: ${escapeHtml(p.assignedTrainerSpecialization || 'General Fitness')}</small></div>`
                            : `<p class="text-muted">Need 1-on-1 guidance? Request a trainer with a single click.</p>
                               <button type="button" class="btn btn-gym w-100" onclick="App.requestTrainerOneClick()">
                                   <i class="bi bi-person-plus-fill me-2"></i>Request Personal Trainer
                               </button>`
                        }
                        <hr />
                        <div class="small text-muted">
                            Latest Weight: <strong>${p.latestWeightKg} kg</strong> | BMI: <strong>${p.latestBmi}</strong> (${escapeHtml(p.latestBmiCategory)})
                        </div>
                    </div>
                </div>
            </div>
        `;
    }

    async function submitMemberProfile(e) {
        e.preventDefault();
        const dobVal = document.getElementById('profDob')?.value || '';
        const dobErr = validateDobClient(dobVal);
        if (dobErr) {
            showAlert(dobErr, 'danger');
            return;
        }
        try {
            const res = await api('/api/member/profile', {
                method: 'PUT',
                body: JSON.stringify({
                    dateOfBirth: dobVal || null,
                    heightCm: parseFloat(document.getElementById('profHeight').value),
                    gender: document.getElementById('profGender').value,
                    goal: document.getElementById('profGoal').value
                })
            });
            invalidateCache('member-profile', 'member-weight');
            showAlert(res.message);
            await renderMemberProfile(document.getElementById('appView'));
        } catch (err) {
            showAlert(err.message, 'danger');
        }
    }

    async function requestTrainerOneClick() {
        try {
            const res = await api('/api/member/request-trainer', { method: 'POST' });
            invalidateCache('member-profile');
            showAlert(res.message, res.success ? 'success' : 'warning');
            if (state.currentView === 'member-profile') {
                await renderMemberProfile(document.getElementById('appView'));
            }
        } catch (err) {
            showAlert(err.message, 'danger');
        }
    }

    async function renderMemberPayments(container) {
        if (state.cache['member-payments']?.payments?.some(p => p.status === 'Pending')) {
            invalidateCache('member-payments');
        }
        const data = await getCached('member-payments', '/api/member/payments');
        window._memberPlans = data.plans || [];
        window._memberCurrency = data.currency || 'EUR';

        const statusBadge = (status) => {
            if (status === 'Completed') return '<span class="badge bg-success">Completed</span>';
            if (status === 'Pending') return '<span class="badge bg-warning text-dark">Pending</span>';
            return '<span class="badge bg-danger">Failed</span>';
        };

        container.innerHTML = `
            <h2 class="mb-4">Membership Plans &amp; MTN MoMo Payment</h2>
            <div class="row g-4">
                <div class="col-lg-5">
                    <div class="card-fitness p-4">
                        <div class="d-flex justify-content-between align-items-center mb-3">
                            <h5 class="mb-0">Pay with MTN MoMo</h5>
                            <span class="badge bg-warning text-dark">Auto-Verified</span>
                        </div>
                        <p class="small text-muted mb-3">
                            Choose a membership plan and enter your Mobile Money number. Payment confirmation is verified automatically in one step.
                        </p>
                        <form onsubmit="App.submitMomoPayment(event)">
                            <div class="mb-3">
                                <label class="form-label fw-semibold" for="momoPlanId">Membership Plan</label>
                                <select id="momoPlanId" class="form-select" onchange="App.syncMemberPlanSummary()" required>
                                    ${(data.plans || []).map(p => `
                                        <option value="${p.planId}">
                                            ${escapeHtml(p.name)} — ${p.price} ${escapeHtml(data.currency)} (${p.durationMonths} mo)
                                        </option>
                                    `).join('')}
                                </select>
                            </div>
                            <div id="momoPlanSummary" class="alert alert-light border small py-2 mb-3"></div>
                            <div class="mb-3">
                                <label class="form-label fw-semibold" for="momoPhone">MTN MoMo Phone Number</label>
                                <input type="tel" id="momoPhone" class="form-control" value="${escapeHtml(data.defaultPhone || '')}"
                                       placeholder="e.g. 250788123456 or 0788123456" required />
                            </div>
                            <button type="submit" id="btnPayMomo" class="btn btn-gym w-100 py-2">
                                <i class="bi bi-phone-fill me-2"></i>Pay Now with MTN MoMo
                            </button>
                        </form>
                    </div>
                </div>
                <div class="col-lg-7">
                    <div class="card-fitness p-4 h-100">
                        <h5 class="mb-3">My Payment History</h5>
                        <div class="table-responsive">
                            <table class="table table-sm align-middle mb-0">
                                <thead class="table-light">
                                    <tr><th>Plan</th><th>Amount</th><th>Status</th><th class="hide-on-mobile">Date</th></tr>
                                </thead>
                                <tbody>
                                    ${(data.payments || []).map(p => `
                                        <tr>
                                            <td>
                                                <strong>${escapeHtml(p.planName)}</strong>
                                                <div class="small text-muted hide-on-mobile">${escapeHtml(p.method)}</div>
                                            </td>
                                            <td><strong>${p.amount} ${escapeHtml(data.currency)}</strong></td>
                                            <td>${statusBadge(p.status)}</td>
                                            <td class="hide-on-mobile">${new Date(p.paidAt).toLocaleDateString()}</td>
                                        </tr>
                                    `).join('') || '<tr><td colspan="4" class="text-muted text-center py-3">No payments recorded yet.</td></tr>'}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            </div>
        `;
        syncMemberPlanSummary();
    }

    function syncMemberPlanSummary() {
        const select = document.getElementById('momoPlanId');
        const box = document.getElementById('momoPlanSummary');
        if (!select || !box) return;
        const planId = parseInt(select.value, 10);
        const plan = (window._memberPlans || []).find(p => p.planId === planId);
        if (!plan) return;
        box.innerHTML = `Total: <strong>${plan.price} ${escapeHtml(window._memberCurrency || 'EUR')}</strong> &bull; ${plan.durationMonths} month(s) &bull; ${plan.includesTrainer ? 'Includes Personal Trainer' : 'Self-Guided Plan'}`;
    }

    async function submitMomoPayment(e) {
        e.preventDefault();
        clearAlert();
        const btn = document.getElementById('btnPayMomo');
        const originalHtml = btn ? btn.innerHTML : '';
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = `<span class="spinner-border spinner-border-sm me-2"></span>Processing &amp; Verifying...`;
        }

        try {
            const res = await api('/api/member/pay-momo', {
                method: 'POST',
                body: JSON.stringify({
                    planId: parseInt(document.getElementById('momoPlanId').value, 10),
                    phoneNumber: document.getElementById('momoPhone').value
                })
            });
            invalidateCache('member-payments');
            showAlert(res.message, res.status === 'Completed' ? 'success' : 'info');
            await renderMemberPayments(document.getElementById('appView'));
        } catch (err) {
            invalidateCache('member-payments');
            showAlert(err.message, 'danger');
            await renderMemberPayments(document.getElementById('appView'));
        } finally {
            if (btn && document.body.contains(btn)) {
                btn.disabled = false;
                btn.innerHTML = originalHtml;
            }
        }
    }

    // ── Trainer Views ─────────────────────────────────────────────────────────
    async function renderTrainerDashboard(container) {
        const data = await getCached('trainer-dashboard', '/api/trainer/dashboard');
        if (!data.trainer) {
            container.innerHTML = `<div class="alert alert-info">No trainer profile found.</div>`;
            return;
        }

        container.innerHTML = `
            <div class="d-flex justify-content-between align-items-center mb-4">
                <div>
                    <h2 class="mb-0">Trainer Dashboard</h2>
                    <small class="text-muted">${escapeHtml(data.trainer.fullName)} — ${escapeHtml(data.trainer.specialization)}</small>
                </div>
                <span class="badge bg-warning text-dark fs-6">${data.assignedMembers.length} / ${data.trainer.maxClients} Clients</span>
            </div>
            <div class="card-fitness p-4">
                <div class="table-responsive">
                    <table class="table align-middle mb-0">
                        <thead class="table-light">
                            <tr><th>Member</th><th>Goal</th><th>BMI</th><th>Active Course</th><th class="hide-on-mobile">Sessions</th><th></th></tr>
                        </thead>
                        <tbody>
                            ${data.assignedMembers.map(m => `
                                <tr>
                                    <td><strong>${escapeHtml(m.fullName)}</strong><div class="small text-muted hide-on-mobile">${escapeHtml(m.email)}</div></td>
                                    <td>${escapeHtml(m.goal)}</td>
                                    <td>${m.latestBmi} <span class="badge bg-secondary">${escapeHtml(m.latestBmiCategory)}</span></td>
                                    <td>${escapeHtml(m.activeCourseName)}</td>
                                    <td class="hide-on-mobile">${m.completedSessionsCount}</td>
                                    <td><button class="btn btn-sm btn-gym" onclick="App.navigate('trainer-member', ${m.memberId})">Details</button></td>
                                </tr>
                            `).join('') || '<tr><td colspan="6" class="text-muted text-center">No assigned members yet.</td></tr>'}
                        </tbody>
                    </table>
                </div>
            </div>
        `;
    }

    async function renderTrainerMemberDetails(container, memberId) {
        const data = await getCached(`trainer-member:${memberId}`, `/api/trainer/members/${memberId}`);
        container.innerHTML = `
            <button class="btn btn-sm btn-outline-secondary mb-3" onclick="App.navigate('trainer-dashboard')">&larr; Back to Clients</button>
            <div class="row g-4">
                <div class="col-lg-5">
                    <div class="card-fitness p-4">
                        <h4>${escapeHtml(data.member.fullName)}</h4>
                        <p class="text-muted mb-2">${escapeHtml(data.member.email)}</p>
                        <p>Goal: <strong>${escapeHtml(data.member.goal)}</strong> | Height: <strong>${data.member.heightCm || '-'} cm</strong></p>
                        <hr />
                        <h6>Adjust Workout Plan</h6>
                        <form onsubmit="App.submitAdjustCourse(event, ${data.member.memberId})">
                            <select id="adjustCourseId" class="form-select mb-3">
                                ${data.availableCourses.map(c => `
                                    <option value="${c.courseId}" ${data.activeCourse?.courseId === c.courseId ? 'selected' : ''}>
                                        ${escapeHtml(c.name)} (${escapeHtml(c.level)})
                                    </option>
                                `).join('')}
                            </select>
                            <button type="submit" class="btn btn-gym w-100">Assign Selected Course</button>
                        </form>
                    </div>
                </div>
                <div class="col-lg-7">
                    <div class="card-fitness p-4">
                        <h5>Weight History</h5>
                        <table class="table table-sm mb-0">
                            <thead class="table-light"><tr><th>Date</th><th>Weight</th><th>BMI</th><th>Category</th></tr></thead>
                            <tbody>
                                ${data.weightHistory.map(w => `
                                    <tr>
                                        <td>${new Date(w.loggedAt).toLocaleDateString()}</td>
                                        <td>${w.weightKg} kg</td>
                                        <td>${w.bmi}</td>
                                        <td>${escapeHtml(w.bmiCategory)}</td>
                                    </tr>
                                `).join('')}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>
        `;
    }

    async function submitAdjustCourse(e, memberId) {
        e.preventDefault();
        try {
            const res = await api('/api/trainer/adjust-course', {
                method: 'POST',
                body: JSON.stringify({
                    memberId,
                    newCourseId: parseInt(document.getElementById('adjustCourseId').value, 10)
                })
            });
            showAlert(res.message);
            invalidateCache(`trainer-member:${memberId}`, 'trainer-dashboard');
            await renderTrainerMemberDetails(document.getElementById('appView'), memberId);
        } catch (err) {
            showAlert(err.message, 'danger');
        }
    }

    // ── Admin Views ───────────────────────────────────────────────────────────
    async function renderAdminDashboard(container) {
        const d = await getCached('admin-dashboard', '/api/admin/dashboard');
        container.innerHTML = `
            <h2 class="mb-4">Admin Operations Dashboard</h2>
            <div class="row g-3 mb-4">
                <div class="col-6 col-md-3"><div class="stat-card"><div class="stat-number">${d.totalMembers}</div><div class="stat-label">Members</div></div></div>
                <div class="col-6 col-md-3"><div class="stat-card"><div class="stat-number">${d.totalTrainers}</div><div class="stat-label">Trainers</div></div></div>
                <div class="col-6 col-md-3"><div class="stat-card"><div class="stat-number">${d.totalCourses}</div><div class="stat-label">Courses</div></div></div>
                <div class="col-6 col-md-3"><div class="stat-card"><div class="stat-number">$${d.totalRevenue}</div><div class="stat-label">Revenue</div></div></div>
            </div>

            <div class="row g-4">
                <div class="col-lg-6">
                    <div class="card-fitness p-4 h-100">
                        <h5 class="mb-3">Pending Trainer Requests</h5>
                        ${d.pendingRequests.length === 0
                            ? `<p class="text-muted mb-0">No pending requests.</p>`
                            : d.pendingRequests.map(r => `
                                <div class="d-flex justify-content-between align-items-center border-bottom py-2">
                                    <div><strong>${escapeHtml(r.memberName)}</strong><div class="small text-muted">${new Date(r.requestedAt).toLocaleDateString()}</div></div>
                                    <button class="btn btn-sm btn-gym" onclick="App.resolveTrainerRequest(${r.requestId})">Auto-Assign</button>
                                </div>
                            `).join('')}
                    </div>
                </div>
                <div class="col-lg-6">
                    <div class="card-fitness p-4 h-100">
                        <h5 class="mb-3">Recent Payments</h5>
                        <div class="table-responsive">
                            <table class="table table-sm mb-0">
                                <thead class="table-light"><tr><th>Member</th><th>Plan</th><th>Amount</th></tr></thead>
                                <tbody>
                                    ${d.recentPayments.map(p => `
                                        <tr><td>${escapeHtml(p.memberName)}</td><td>${escapeHtml(p.planName)}</td><td>$${p.amount}</td></tr>
                                    `).join('')}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            </div>
        `;
    }

    async function resolveTrainerRequest(requestId) {
        try {
            const res = await api(`/api/admin/requests/${requestId}/resolve`, { method: 'POST' });
            invalidateCache('admin-dashboard', 'admin-trainers', 'admin-reports');
            showAlert(res.message, res.success ? 'success' : 'warning');
            await renderAdminDashboard(document.getElementById('appView'));
        } catch (err) {
            showAlert(err.message, 'danger');
        }
    }

    async function renderAdminTrainers(container) {
        const list = await getCached('admin-trainers', '/api/admin/trainers');
        container.innerHTML = `
            <div class="d-flex justify-content-between align-items-center mb-4">
                <h2 class="mb-0">Manage Trainers</h2>
            </div>
            <div class="row g-4">
                <div class="col-lg-4">
                    <div class="card-fitness p-4">
                        <h5>Add Trainer</h5>
                        <form onsubmit="App.submitCreateTrainer(event)">
                            <input id="trName" class="form-control mb-2" placeholder="Full Name" required />
                            <input id="trEmail" type="email" class="form-control mb-2" placeholder="Email" required />
                            <input id="trPhone" class="form-control mb-2" placeholder="Phone" />
                            <input id="trPass" type="password" class="form-control mb-2" placeholder="Password (min 6 chars)" minlength="6" required />
                            <select id="trSpec" class="form-select mb-2">
                                <option value="Stay fit">Stay fit</option>
                                <option value="Weight loss">Weight loss</option>
                                <option value="Muscle gain">Muscle gain</option>
                            </select>
                            <input id="trMax" type="number" class="form-control mb-3" value="5" min="1" max="50" required />
                            <button type="submit" class="btn btn-gym w-100">Add Trainer</button>
                        </form>
                    </div>
                </div>
                <div class="col-lg-8">
                    <div class="card-fitness p-4">
                        <div class="table-responsive">
                            <table class="table align-middle mb-0">
                                <thead class="table-light"><tr><th>Name</th><th>Specialization</th><th>Clients</th><th>Status</th><th></th></tr></thead>
                                <tbody>
                                    ${list.map(t => `
                                        <tr>
                                            <td><strong>${escapeHtml(t.fullName)}</strong><div class="small text-muted hide-on-mobile">${escapeHtml(t.email)}</div></td>
                                            <td>${escapeHtml(t.specialization)}</td>
                                            <td>${t.currentClients} / ${t.maxClients}</td>
                                            <td>
                                                <button class="btn btn-sm ${t.isAvailable ? 'btn-success' : 'btn-secondary'}" onclick="App.toggleTrainerAvail(${t.trainerId})">
                                                    ${t.isAvailable ? 'Available' : 'Unavailable'}
                                                </button>
                                            </td>
                                            <td><button class="btn btn-sm btn-outline-danger" onclick="App.deleteTrainer(${t.trainerId})"><i class="bi bi-trash"></i></button></td>
                                        </tr>
                                    `).join('')}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            </div>
        `;
    }

    async function submitCreateTrainer(e) {
        e.preventDefault();
        try {
            const res = await api('/api/admin/trainers', {
                method: 'POST',
                body: JSON.stringify({
                    fullName: document.getElementById('trName').value,
                    email: document.getElementById('trEmail').value,
                    phoneNumber: document.getElementById('trPhone').value,
                    password: document.getElementById('trPass').value,
                    specialization: document.getElementById('trSpec').value,
                    maxClients: parseInt(document.getElementById('trMax').value, 10),
                    isAvailable: true
                })
            });
            invalidateCache('admin-trainers', 'admin-dashboard', 'admin-reports');
            state.overview = null;
            invalidateCache('overview');
            showAlert(res.message);
            await renderAdminTrainers(document.getElementById('appView'));
        } catch (err) {
            showAlert(err.message, 'danger');
        }
    }

    async function toggleTrainerAvail(id) {
        const res = await api(`/api/admin/trainers/${id}/toggle-availability`, { method: 'POST' });
        invalidateCache('admin-trainers', 'admin-dashboard', 'admin-reports');
        state.overview = null;
        invalidateCache('overview');
        showAlert(res.message);
        await renderAdminTrainers(document.getElementById('appView'));
    }

    async function deleteTrainer(id) {
        const res = await api(`/api/admin/trainers/${id}`, { method: 'DELETE' });
        invalidateCache('admin-trainers', 'admin-dashboard', 'admin-reports');
        state.overview = null;
        invalidateCache('overview');
        showAlert(res.message);
        await renderAdminTrainers(document.getElementById('appView'));
    }

    async function renderAdminCourses(container) {
        const list = await getCached('admin-courses', '/api/admin/courses');
        container.innerHTML = `
            <h2 class="mb-4">Manage Courses</h2>
            <div class="row g-4">
                <div class="col-lg-4">
                    <div class="card-fitness p-4">
                        <h5>Create Course</h5>
                        <form onsubmit="App.submitCreateCourse(event)">
                            <input id="crName" class="form-control mb-2" placeholder="Course Name" required />
                            <textarea id="crDesc" class="form-control mb-2" placeholder="Description"></textarea>
                            <input id="crWeeks" type="number" class="form-control mb-2" value="8" min="1" required />
                            <select id="crLevel" class="form-select mb-2"><option>Beginner</option><option>Intermediate</option><option>Advanced</option></select>
                            <select id="crGoal" class="form-select mb-2"><option>Stay fit</option><option>Weight loss</option><option>Muscle gain</option></select>
                            <select id="crBmi" class="form-select mb-3"><option>Normal</option><option>Underweight</option><option>Overweight</option><option>Obese</option></select>
                            <button type="submit" class="btn btn-gym w-100">Create Course</button>
                        </form>
                    </div>
                </div>
                <div class="col-lg-8">
                    <div class="card-fitness p-4">
                        <table class="table align-middle mb-0">
                            <thead class="table-light"><tr><th>Name</th><th>Goal</th><th>Level</th><th>BMI Tier</th><th></th></tr></thead>
                            <tbody>
                                ${list.map(c => `
                                    <tr>
                                        <td><strong>${escapeHtml(c.name)}</strong></td>
                                        <td>${escapeHtml(c.goal)}</td>
                                        <td>${escapeHtml(c.level)}</td>
                                        <td>${escapeHtml(c.bmiCategory)}</td>
                                        <td><button class="btn btn-sm btn-outline-danger" onclick="App.deleteCourse(${c.courseId})"><i class="bi bi-trash"></i></button></td>
                                    </tr>
                                `).join('')}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>
        `;
    }

    async function submitCreateCourse(e) {
        e.preventDefault();
        const res = await api('/api/admin/courses', {
            method: 'POST',
            body: JSON.stringify({
                name: document.getElementById('crName').value,
                description: document.getElementById('crDesc').value,
                durationWeeks: parseInt(document.getElementById('crWeeks').value, 10),
                level: document.getElementById('crLevel').value,
                goal: document.getElementById('crGoal').value,
                bmicategory: document.getElementById('crBmi').value
            })
        });
        invalidateCache('admin-courses', 'admin-dashboard');
        state.overview = null;
        invalidateCache('overview');
        showAlert(res.message);
        await renderAdminCourses(document.getElementById('appView'));
    }

    async function deleteCourse(id) {
        const res = await api(`/api/admin/courses/${id}`, { method: 'DELETE' });
        invalidateCache('admin-courses', 'admin-dashboard');
        state.overview = null;
        invalidateCache('overview');
        showAlert(res.message);
        await renderAdminCourses(document.getElementById('appView'));
    }

    async function renderAdminExercises(container) {
        const list = await getCached('admin-exercises', '/api/admin/exercises');
        container.innerHTML = `
            <h2 class="mb-4">Manage Exercises</h2>
            <div class="row g-4">
                <div class="col-lg-4">
                    <div class="card-fitness p-4">
                        <h5>Add Exercise</h5>
                        <form onsubmit="App.submitCreateExercise(event)">
                            <input id="exName" class="form-control mb-2" placeholder="Exercise Name" required />
                            <input id="exMuscle" class="form-control mb-2" placeholder="Muscle Group" required />
                            <textarea id="exDesc" class="form-control mb-3" placeholder="Description"></textarea>
                            <button type="submit" class="btn btn-gym w-100">Add Exercise</button>
                        </form>
                    </div>
                </div>
                <div class="col-lg-8">
                    <div class="card-fitness p-4">
                        <table class="table align-middle mb-0">
                            <thead class="table-light"><tr><th>Name</th><th>Muscle Group</th><th></th></tr></thead>
                            <tbody>
                                ${list.map(ex => `
                                    <tr>
                                        <td><strong>${escapeHtml(ex.name)}</strong><div class="small text-muted hide-on-mobile">${escapeHtml(ex.description || '')}</div></td>
                                        <td>${escapeHtml(ex.muscleGroup)}</td>
                                        <td><button class="btn btn-sm btn-outline-danger" onclick="App.deleteExercise(${ex.exerciseId})"><i class="bi bi-trash"></i></button></td>
                                    </tr>
                                `).join('')}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>
        `;
    }

    async function submitCreateExercise(e) {
        e.preventDefault();
        const res = await api('/api/admin/exercises', {
            method: 'POST',
            body: JSON.stringify({
                name: document.getElementById('exName').value,
                muscleGroup: document.getElementById('exMuscle').value,
                description: document.getElementById('exDesc').value
            })
        });
        invalidateCache('admin-exercises');
        showAlert(res.message);
        await renderAdminExercises(document.getElementById('appView'));
    }

    async function deleteExercise(id) {
        const res = await api(`/api/admin/exercises/${id}`, { method: 'DELETE' });
        invalidateCache('admin-exercises');
        showAlert(res.message);
        await renderAdminExercises(document.getElementById('appView'));
    }

    async function renderAdminPlans(container) {
        const list = await getCached('admin-plans', '/api/admin/plans');
        container.innerHTML = `
            <h2 class="mb-4">Membership Plans</h2>
            <div class="row g-4">
                <div class="col-lg-4">
                    <div class="card-fitness p-4">
                        <h5>Add Plan</h5>
                        <form onsubmit="App.submitCreatePlan(event)">
                            <input id="plName" class="form-control mb-2" placeholder="Plan Name" required />
                            <input id="plMonths" type="number" class="form-control mb-2" value="1" min="1" required />
                            <input id="plPrice" type="number" step="0.01" class="form-control mb-2" value="30" required />
                            <div class="form-check mb-3">
                                <input id="plTrainer" type="checkbox" class="form-check-input" />
                                <label class="form-check-label" for="plTrainer">Includes Personal Trainer</label>
                            </div>
                            <button type="submit" class="btn btn-gym w-100">Create Plan</button>
                        </form>
                    </div>
                </div>
                <div class="col-lg-8">
                    <div class="card-fitness p-4">
                        <table class="table align-middle mb-0">
                            <thead class="table-light"><tr><th>Plan</th><th>Duration</th><th>Price</th><th>Trainer</th></tr></thead>
                            <tbody>
                                ${list.map(p => `<tr><td><strong>${escapeHtml(p.name)}</strong></td><td>${p.durationMonths} mo</td><td>$${p.price}</td><td>${p.includesTrainer ? 'Yes' : 'No'}</td></tr>`).join('')}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>
        `;
    }

    async function submitCreatePlan(e) {
        e.preventDefault();
        const res = await api('/api/admin/plans', {
            method: 'POST',
            body: JSON.stringify({
                name: document.getElementById('plName').value,
                durationMonths: parseInt(document.getElementById('plMonths').value, 10),
                price: parseFloat(document.getElementById('plPrice').value),
                includesTrainer: document.getElementById('plTrainer').checked
            })
        });
        invalidateCache('admin-plans', 'admin-payments');
        state.overview = null;
        invalidateCache('overview');
        showAlert(res.message);
        await renderAdminPlans(document.getElementById('appView'));
    }

    async function renderAdminPayments(container) {
        const data = await getCached('admin-payments', '/api/admin/payments');
        window._adminPlans = data.plans;
        container.innerHTML = `
            <h2 class="mb-4">Payments</h2>
            <div class="row g-4">
                <div class="col-lg-4">
                    <div class="card-fitness p-4">
                        <h5>Record Payment</h5>
                        <form onsubmit="App.submitCreatePayment(event)">
                            <select id="payMember" class="form-select mb-2" required>
                                ${data.members.map(m => `<option value="${m.memberId}">${escapeHtml(m.display)}</option>`).join('')}
                            </select>
                            <select id="payPlan" class="form-select mb-2" onchange="App.syncPlanPrice()" required>
                                ${data.plans.map(p => `<option value="${p.planId}">${escapeHtml(p.name)} ($${p.price})</option>`).join('')}
                            </select>
                            <input id="payAmount" type="number" step="0.01" class="form-control mb-2" value="${data.plans[0]?.price || 30}" required />
                            <select id="payMethod" class="form-select mb-3"><option>Cash</option><option>Mobile Money</option><option>Card</option></select>
                            <button type="submit" class="btn btn-gym w-100">Record Payment</button>
                        </form>
                    </div>
                </div>
                <div class="col-lg-8">
                    <div class="card-fitness p-4">
                        <table class="table align-middle mb-0">
                            <thead class="table-light"><tr><th>Member</th><th>Plan</th><th>Amount</th><th>Status</th><th class="hide-on-mobile">Method</th><th class="hide-on-mobile">Date</th></tr></thead>
                            <tbody>
                                ${data.payments.map(p => `
                                    <tr>
                                        <td>${escapeHtml(p.memberName)}</td>
                                        <td>${escapeHtml(p.planName)}</td>
                                        <td><strong>$${p.amount}</strong></td>
                                        <td><span class="badge ${p.status === 'Completed' ? 'bg-success' : p.status === 'Pending' ? 'bg-warning text-dark' : 'bg-danger'}">${escapeHtml(p.status || 'Completed')}</span></td>
                                        <td class="hide-on-mobile">${escapeHtml(p.method)}</td>
                                        <td class="hide-on-mobile">${new Date(p.paidAt).toLocaleDateString()}</td>
                                    </tr>
                                `).join('')}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>
        `;
    }

    function syncPlanPrice() {
        const planId = parseInt(document.getElementById('payPlan').value, 10);
        const plan = (window._adminPlans || []).find(p => p.planId === planId);
        if (plan) document.getElementById('payAmount').value = plan.price;
    }

    async function submitCreatePayment(e) {
        e.preventDefault();
        const res = await api('/api/admin/payments', {
            method: 'POST',
            body: JSON.stringify({
                memberId: parseInt(document.getElementById('payMember').value, 10),
                planId: parseInt(document.getElementById('payPlan').value, 10),
                amount: parseFloat(document.getElementById('payAmount').value),
                method: document.getElementById('payMethod').value
            })
        });
        invalidateCache('admin-payments', 'admin-dashboard', 'admin-reports');
        showAlert(res.message);
        await renderAdminPayments(document.getElementById('appView'));
    }

    async function renderAdminReports(container) {
        const r = await getCached('admin-reports', '/api/admin/reports');
        container.innerHTML = `
            <h2 class="mb-4">Financial &amp; Operations Reports</h2>
            <div class="row g-4">
                <div class="col-lg-6">
                    <div class="card-fitness p-4 h-100">
                        <h5>Revenue by Plan (Total: $${r.totalRevenue})</h5>
                        <table class="table table-sm mb-0">
                            <thead class="table-light"><tr><th>Plan</th><th>Payments</th><th>Total</th></tr></thead>
                            <tbody>
                                ${r.revenuesByPlan.map(p => `<tr><td>${escapeHtml(p.planName)}</td><td>${p.totalPaymentsCount}</td><td>$${p.totalAmount}</td></tr>`).join('')}
                            </tbody>
                        </table>
                    </div>
                </div>
                <div class="col-lg-6">
                    <div class="card-fitness p-4 h-100">
                        <h5>Trainer Workload</h5>
                        <table class="table table-sm mb-0">
                            <thead class="table-light"><tr><th>Trainer</th><th>Clients</th><th>Load</th></tr></thead>
                            <tbody>
                                ${r.trainerWorkloads.map(t => `<tr><td>${escapeHtml(t.trainerName)}</td><td>${t.currentClients}/${t.maxClients}</td><td>${t.workloadPercentage}%</td></tr>`).join('')}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>
        `;
    }

    return {
        init,
        navigate,
        toggleTheme,
        adjustZoom,
        toggleAccessibleFont,
        toggleSidebarCollapse,
        scrollToSection,
        setGoalTab,
        filterPublicCourses,
        openCourseDetails,
        submitLogin,
        submitMfa,
        previewRegisterBmi,
        submitRegister,
        logout,
        switchDayTab,
        completeSession,
        submitWeight,
        submitMemberProfile,
        requestTrainerOneClick,
        syncMemberPlanSummary,
        submitMomoPayment,
        submitAdjustCourse,
        resolveTrainerRequest,
        submitCreateTrainer,
        toggleTrainerAvail,
        deleteTrainer,
        submitCreateCourse,
        deleteCourse,
        submitCreateExercise,
        deleteExercise,
        submitCreatePlan,
        syncPlanPrice,
        submitCreatePayment
    };
})();

document.addEventListener('DOMContentLoaded', App.init);
