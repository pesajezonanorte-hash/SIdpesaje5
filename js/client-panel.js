// js/client-panel.js — SPA Client Portal (full rewrite)

import {
    auth, googleProvider, signInWithPopup, signOut, onAuthStateChanged,
    db, collection, getDocs, query, where
} from './firebase-config.js';

import { upsertCliente } from './services.js';
import {
    createRequest, requestReschedule, cancelRequest,
    listenClientRequests, listenAgendaByDate, isBusinessDay
} from './request-service.js';
import { sendMessage, listenMessages, markAsRead, listenUnreadCount } from './chat-service.js';

// ── Constants ────────────────────────────────────────────────────────────────
const ADMIN_EMAIL = 'pesaje.zonanorte@gmail.com';
const DAY_NAMES   = ['Dom','Lun','Mar','Mié','Jue','Vie','Sáb'];

// ── State ────────────────────────────────────────────────────────────────────
let currentUser         = null;
let unsubRequests       = null;
let unsubChat           = null;
let allClientRequests   = [];
let activeChatRequestId = null;
let rescheduleTargetId  = null;
let unreadUnsubs        = new Map();
let agendaUnsubs        = [];
let agendaWeekOffset    = 0;

// ── Scheduler state
let schedulerCalMonth   = null;
let schedulerSelectedDate = null;
let schedulerSelectedTime = null;

const TIME_SLOTS  = ['08:00','09:00','10:00','11:00','12:00','13:00','14:00','15:00','16:00','17:00'];
const CAL_MONTHS  = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];

// ── App root ─────────────────────────────────────────────────────────────────
function getApp() { return document.getElementById('app'); }

function showApp() {
    const app = getApp();
    if (!app) return;
    app.style.display = 'flex';
    document.body.style.overflow = 'hidden';
    const nav = document.getElementById('navbar');
    if (nav) nav.style.display = 'none';
}

function hideApp() {
    const app = getApp();
    if (!app) return;
    app.style.display = 'none';
    document.body.style.overflow = '';
    const nav = document.getElementById('navbar');
    if (nav) nav.style.display = '';
}

// ── Teardown subscriptions ────────────────────────────────────────────────────
function teardown() {
    if (unsubRequests) { unsubRequests(); unsubRequests = null; }
    if (unsubChat)     { unsubChat();     unsubChat     = null; }
    unreadUnsubs.forEach(u => u()); unreadUnsubs.clear();
    agendaUnsubs.forEach(u => u()); agendaUnsubs = [];
    allClientRequests   = [];
    activeChatRequestId = null;
    rescheduleTargetId  = null;
}

// ── Main controller ───────────────────────────────────────────────────────────
onAuthStateChanged(auth, (user) => {
    teardown();
    currentUser = user;
    if (user) {
        showApp();
        renderDashboard(user);
    } else {
        // Keep app visible only if it was showing login
        const app = getApp();
        if (app && app.style.display === 'flex') {
            renderLogin();
        } else {
            hideApp();
        }
    }
});

// Trigger for the landing page CTA button
window.abrirPortalClientes = function () {
    showApp();
    if (!currentUser) renderLogin();
};

// ══════════════════════════════════════════════════════════════════════════════
// renderLogin
// ══════════════════════════════════════════════════════════════════════════════
function renderLogin() {
    const app = getApp();
    if (!app) return;

    app.innerHTML = `
    <div class="spa-login">
        <button class="spa-login__close" id="btnCerrarLogin" title="Cerrar">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>
        </button>
        <div class="spa-login__card">
            <div class="spa-login__logo">
                <img src="logo.png" alt="SIDP" style="height:44px;object-fit:contain;">
            </div>
            <div class="spa-login__icon">
                <svg width="40" height="40" viewBox="0 0 24 24" fill="none">
                    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" stroke="var(--primary,#CC0000)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
                    <path d="M9 12l2 2 4-4" stroke="var(--primary,#CC0000)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
            </div>
            <h3>Portal de Clientes</h3>
            <p>Identifícate con Google para acceder a tus solicitudes, agenda y mensajes.</p>
            <button type="button" id="googleLoginBtn" class="btn-google-auth">
                ${googleSVG()} Continuar con Google
            </button>
        </div>
    </div>`;

    document.getElementById('btnCerrarLogin').addEventListener('click', () => hideApp());

    document.getElementById('googleLoginBtn').addEventListener('click', async () => {
        const btn = document.getElementById('googleLoginBtn');
        if (!btn) return;
        btn.disabled = true;
        btn.innerHTML = `<span style="opacity:.6">Conectando...</span>`;
        try {
            await signInWithPopup(auth, googleProvider);
            // onAuthStateChanged fires → renderDashboard called automatically
        } catch (err) {
            console.error('Login error:', err);
            const b = document.getElementById('googleLoginBtn');
            if (b) { b.disabled = false; b.innerHTML = `${googleSVG()} Continuar con Google`; }
        }
    });
}

// ══════════════════════════════════════════════════════════════════════════════
// renderDashboard
// ══════════════════════════════════════════════════════════════════════════════
function renderDashboard(user) {
    const app = getApp();
    if (!app) return;

    const isAdmin = user.email === ADMIN_EMAIL;
    const photo   = escapeHtml(user.photoURL || '');
    const name    = escapeHtml(user.displayName || 'Usuario');
    const email   = escapeHtml(user.email || '');

    const navAdmin = `
        <button class="saas-nav-item active" data-view="agenda">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
            Agenda
        </button>
        <a href="admin.html" class="saas-nav-item" style="text-decoration:none;">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>
            Panel Completo
        </a>`;

    const navClient = `
        <button class="saas-nav-item active" data-view="solicitudes">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
            Mis Solicitudes
        </button>`;

    app.innerHTML = `
    <div class="saas-dashboard">
        <aside class="saas-sidebar">
            <div class="saas-sidebar__header">
                <img src="logo.png" alt="SIDP" class="saas-sidebar__logo">
                ${isAdmin ? '<span class="saas-admin-badge">Admin</span>' : ''}
            </div>
            ${!isAdmin ? `
            <div class="saas-sidebar__action">
                <button id="btnNuevaSolicitud" class="btn btn--primary btn--full">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                    Nueva Solicitud
                </button>
            </div>` : ''}
            <nav class="saas-sidebar__nav">
                ${isAdmin ? navAdmin : navClient}
            </nav>
            <div class="saas-sidebar__footer">
                <div class="auth-user-bar">
                    ${photo
                        ? `<img src="${photo}" alt="" class="auth-user-bar__photo">`
                        : `<div class="auth-user-bar__photo auth-user-bar__photo--placeholder">${name[0]}</div>`
                    }
                    <div class="auth-user-bar__info">
                        <span class="auth-user-bar__name">${name}</span>
                        <span class="auth-user-bar__email" style="${isAdmin ? 'color:var(--primary,#CC0000);' : ''}">${isAdmin ? '● Admin' : email}</span>
                    </div>
                    <button id="logoutBtn" class="auth-user-bar__logout" title="Cerrar sesión">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
                    </button>
                </div>
            </div>
        </aside>
        <main class="saas-main">
            <div id="view" class="saas-view"></div>
        </main>
    </div>`;

    document.getElementById('logoutBtn').addEventListener('click', () => signOut(auth));

    app.querySelectorAll('.saas-nav-item[data-view]').forEach(btn => {
        btn.addEventListener('click', () => {
            app.querySelectorAll('.saas-nav-item[data-view]').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            switchView(btn.dataset.view, user);
        });
    });

    const btnNueva = document.getElementById('btnNuevaSolicitud');
    if (btnNueva) {
        btnNueva.addEventListener('click', () => switchView('nueva-solicitud', user));
    }

    if (isAdmin) {
        renderAgenda(user);
    } else {
        upsertCliente(user).catch(e => console.error('upsertCliente:', e));
        renderSolicitudes(user);
    }
}

function switchView(viewName, user) {
    if (unsubChat) { unsubChat(); unsubChat = null; }
    agendaUnsubs.forEach(u => u()); agendaUnsubs = [];
    activeChatRequestId = null;

    switch (viewName) {
        case 'agenda':           renderAgenda(user);          break;
        case 'solicitudes':      renderSolicitudes(user);     break;
        case 'nueva-solicitud':  renderNuevaSolicitud(user);  break;
    }
}

// ══════════════════════════════════════════════════════════════════════════════
// renderAgenda(user)
// ══════════════════════════════════════════════════════════════════════════════
function renderAgenda(user) {
    const view = document.getElementById('view');
    if (!view) return;

    const days      = getWeekDays(agendaWeekOffset);
    const weekLabel = weekRangeLabel(days);

    view.innerHTML = `
    <div class="saas-view-inner agenda-view">
        <div class="saas-view-header">
            <h3>Agenda de Servicios</h3>
            <div class="agenda-week-nav">
                <button id="agendaPrev" class="btn-icon">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>
                </button>
                <span id="agendaWeekLabel" class="agenda-week-label">${weekLabel}</span>
                <button id="agendaNext" class="btn-icon">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg>
                </button>
                <button id="agendaToday" class="btn-icon agenda-today-btn">Hoy</button>
            </div>
        </div>
        <div id="agendaGrid" class="agenda-grid">
            ${buildAgendaGrid(days)}
        </div>
    </div>`;

    document.getElementById('agendaPrev').addEventListener('click', () => { agendaWeekOffset--; refreshAgendaView(); });
    document.getElementById('agendaNext').addEventListener('click', () => { agendaWeekOffset++; refreshAgendaView(); });
    document.getElementById('agendaToday').addEventListener('click', () => { agendaWeekOffset = 0; refreshAgendaView(); });

    loadAgendaListeners();
}

function buildAgendaGrid(days) {
    return days.map(d => `
    <div class="agenda-col">
        <div class="agenda-col__head">
            <div class="agenda-col__day">${DAY_NAMES[d.getDay()]}</div>
            <div class="agenda-col__date${isToday(d) ? ' agenda-col__date--today' : ''}">${d.getDate()}</div>
        </div>
        <div class="agenda-col__body" id="agendaDay-${toDateStr(d)}">
            <div class="agenda-slot-empty">Sin citas</div>
        </div>
    </div>`).join('');
}

function refreshAgendaView() {
    agendaUnsubs.forEach(u => u()); agendaUnsubs = [];
    const days = getWeekDays(agendaWeekOffset);
    const label = document.getElementById('agendaWeekLabel');
    if (label) label.textContent = weekRangeLabel(days);
    const grid = document.getElementById('agendaGrid');
    if (grid) grid.innerHTML = buildAgendaGrid(days);
    loadAgendaListeners();
}

function loadAgendaListeners() {
    getWeekDays(agendaWeekOffset).forEach(d => {
        const ds  = toDateStr(d);
        const el  = document.getElementById(`agendaDay-${ds}`);
        if (!el) return;
        const unsub = listenAgendaByDate(ds, (reqs) => renderAgendaDay(el, reqs));
        agendaUnsubs.push(unsub);
    });
}

function renderAgendaDay(container, requests) {
    if (!container) return;
    const STATUS_COLORS = {
        pending:            '#F59E0B',
        confirmed:          '#10B981',
        completed:          '#6B7280',
        reschedule_pending: '#3B82F6',
        cancelled:          '#EF4444'
    };
    if (!requests.length) {
        container.innerHTML = '<div class="agenda-slot-empty">Sin citas</div>';
        return;
    }
    container.innerHTML = requests.map(r => `
        <div class="agenda-slot" style="border-left-color:${STATUS_COLORS[r.status] || '#6B7280'}">
            ${r.time ? `<span class="agenda-slot__time">${r.time}</span>` : ''}
            <span class="agenda-slot__name">${escapeHtml(r.clientName || r.clientEmail)}</span>
            <span class="agenda-slot__type">${escapeHtml(r.serviceType || 'Servicio')}</span>
            ${r.description ? `<p class="agenda-slot__desc">${escapeHtml(r.description)}</p>` : ''}
        </div>`).join('');
}

// ══════════════════════════════════════════════════════════════════════════════
// renderSolicitudes(user)
// ══════════════════════════════════════════════════════════════════════════════
function renderSolicitudes(user) {
    const view = document.getElementById('view');
    if (!view) return;

    view.innerHTML = `
    <div class="saas-view-inner">
        <div class="saas-view-header">
            <h3>Mis Solicitudes</h3>
        </div>
        <div id="clientRequestList" class="client-request-list">
            <div class="client-empty">Cargando...</div>
        </div>
    </div>`;

    if (unsubRequests) { unsubRequests(); unsubRequests = null; }
    unsubRequests = listenClientRequests(user.email, (requests) => {
        allClientRequests = requests;
        renderRequestList();
    });
}

function renderRequestList() {
    clearUnreadListeners();
    const listEl = document.getElementById('clientRequestList');
    if (!listEl) return;

    if (!allClientRequests.length) {
        listEl.innerHTML = '<div class="client-empty">Sin solicitudes aún. Usa "Nueva Solicitud" para comenzar.</div>';
        return;
    }

    listEl.innerHTML = allClientRequests.map(r => buildRequestCard(r)).join('');

    listEl.querySelectorAll('.btn-chat-open').forEach(btn =>
        btn.addEventListener('click', () => openChat(btn.dataset.id, btn.dataset.chatid)));
    listEl.querySelectorAll('.btn-reschedule').forEach(btn =>
        btn.addEventListener('click', () => openRescheduleModal(btn.dataset.id)));
    listEl.querySelectorAll('.btn-client-cancel').forEach(btn =>
        btn.addEventListener('click', () => handleClientCancel(btn.dataset.id)));

    subscribeUnreadBadges(allClientRequests);
}

// ══════════════════════════════════════════════════════════════════════════════
// Scheduler — visual calendar + Firestore-aware time slots
// ══════════════════════════════════════════════════════════════════════════════
function renderSchedulerCalendar() {
    const calEl = document.getElementById('schedulerCal');
    if (!calEl || !schedulerCalMonth) return;

    const year  = schedulerCalMonth.getFullYear();
    const month = schedulerCalMonth.getMonth();
    const todayStr = toDateStr(new Date());

    const firstDow = new Date(year, month, 1).getDay();
    const offset   = firstDow === 0 ? 6 : firstDow - 1;
    const daysInMonth = new Date(year, month + 1, 0).getDate();

    const cells = [];
    for (let i = 0; i < offset; i++) cells.push('<div class="cal-day cal-day--empty"></div>');
    for (let d = 1; d <= daysInMonth; d++) {
        const dow     = new Date(year, month, d).getDay();
        const dateStr = `${year}-${String(month + 1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
        const disabled = dow === 0 || dow === 6 || dateStr < todayStr;
        const cls = [
            'cal-day',
            disabled ? 'cal-day--disabled' : 'cal-day--available',
            dateStr === todayStr ? 'cal-day--today' : '',
            dateStr === schedulerSelectedDate ? 'cal-day--selected' : '',
        ].filter(Boolean).join(' ');
        cells.push(`<div class="${cls}"${!disabled ? ` data-date="${dateStr}"` : ''}>${d}</div>`);
    }

    calEl.innerHTML = `
    <div class="cal-header">
        <button class="btn-icon" id="calPrev">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="15 18 9 12 15 6"/></svg>
        </button>
        <span class="cal-month-label">${CAL_MONTHS[month]} ${year}</span>
        <button class="btn-icon" id="calNext">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"/></svg>
        </button>
    </div>
    <div class="cal-weekdays"><div>L</div><div>M</div><div>X</div><div>J</div><div>V</div><div>S</div><div>D</div></div>
    <div class="cal-grid">${cells.join('')}</div>`;

    calEl.querySelector('#calPrev').addEventListener('click', () => {
        schedulerCalMonth.setMonth(schedulerCalMonth.getMonth() - 1);
        renderSchedulerCalendar();
    });
    calEl.querySelector('#calNext').addEventListener('click', () => {
        schedulerCalMonth.setMonth(schedulerCalMonth.getMonth() + 1);
        renderSchedulerCalendar();
    });
    calEl.querySelectorAll('.cal-day--available').forEach(cell => {
        cell.addEventListener('click', () => {
            schedulerSelectedDate = cell.dataset.date;
            schedulerSelectedTime = null;
            renderSchedulerCalendar();
            loadAndRenderSlots(schedulerSelectedDate);
            updateSchedulerSubmit();
        });
    });
}

async function loadAndRenderSlots(dateStr) {
    const slotsEl    = document.getElementById('schedulerSlots');
    const slotsLabel = document.getElementById('slotsLabel');
    if (!slotsEl) return;
    if (slotsLabel) slotsLabel.style.visibility = 'visible';
    slotsEl.innerHTML = '<div class="slots-loading">Consultando disponibilidad…</div>';
    let occupied = [];
    try {
        const q    = query(collection(db, 'requests'), where('date', '==', dateStr), where('type', '==', 'service'));
        const snap = await getDocs(q);
        occupied   = snap.docs
            .filter(d => { const s = d.data().status; return s !== 'cancelled' && s !== 'completed'; })
            .map(d => d.data().time).filter(Boolean);
    } catch (e) { console.error('loadAndRenderSlots:', e); }
    renderTimeSlots(occupied);
}

function renderTimeSlots(occupied) {
    const slotsEl = document.getElementById('schedulerSlots');
    if (!slotsEl) return;
    const avail = TIME_SLOTS.filter(t => !occupied.includes(t)).length;
    slotsEl.innerHTML = `
    <div class="slots-available-count">${avail} horario${avail !== 1 ? 's' : ''} libre${avail !== 1 ? 's' : ''}</div>
    <div class="time-slot-grid">
        ${TIME_SLOTS.map(t => {
            const isOcc = occupied.includes(t);
            const isSel = schedulerSelectedTime === t;
            return `<button class="time-slot${isOcc ? ' time-slot--occupied' : ' time-slot--available'}${isSel ? ' time-slot--selected' : ''}"
                ${isOcc ? 'disabled' : ''} data-time="${t}">
                ${t}${isOcc ? '<span class="slot-occ-label">Ocupado</span>' : ''}
            </button>`;
        }).join('')}
    </div>`;
    slotsEl.querySelectorAll('.time-slot--available').forEach(btn => {
        btn.addEventListener('click', () => {
            schedulerSelectedTime = btn.dataset.time;
            renderTimeSlots(occupied);
            updateSchedulerSubmit();
        });
    });
}

function updateSchedulerSubmit() {
    const submitEl  = document.getElementById('schedulerSubmit');
    const summaryEl = document.getElementById('schedulerSummary');
    if (!submitEl) return;
    if (schedulerSelectedDate && schedulerSelectedTime) {
        submitEl.style.display = 'flex';
        if (summaryEl) summaryEl.innerHTML = `
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
            ${formatDateES(schedulerSelectedDate)} &nbsp;·&nbsp; <strong>${schedulerSelectedTime} hrs</strong>`;
    } else {
        submitEl.style.display = 'none';
    }
}

// ══════════════════════════════════════════════════════════════════════════════
// renderNuevaSolicitud(user)
// ══════════════════════════════════════════════════════════════════════════════
function renderNuevaSolicitud(user) {
    const view = document.getElementById('view');
    if (!view) return;

    // Reset scheduler on every entry
    schedulerCalMonth     = new Date(); schedulerCalMonth.setDate(1);
    schedulerSelectedDate = null;
    schedulerSelectedTime = null;

    getApp()?.querySelectorAll('.saas-nav-item[data-view]').forEach(b => b.classList.remove('active'));

    view.innerHTML = `
    <div class="saas-view-inner nueva-sol-view">
        <div class="saas-view-header">
            <button id="btnBackToSolicitudes" class="btn-back-nav">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>
                Mis Solicitudes
            </button>
            <h3>Nueva Solicitud</h3>
        </div>

        <div id="selectorTipo" class="solicitud-tipo-grid">
            <button class="solicitud-tipo-card" id="btnTipoMensaje">
                <span class="solicitud-tipo-card__icon">
                    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
                </span>
                <span class="solicitud-tipo-card__label">Enviar Mensaje</span>
                <span class="solicitud-tipo-card__desc">Consulta o requerimiento</span>
            </button>
            <button class="solicitud-tipo-card" id="btnTipoServicio">
                <span class="solicitud-tipo-card__icon">
                    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
                </span>
                <span class="solicitud-tipo-card__label">Agendar Servicio</span>
                <span class="solicitud-tipo-card__desc">Técnico, reunión, requerimiento</span>
            </button>
        </div>

        <div id="formMensaje" style="display:none;" class="solicitud-form-wrap">
            <button type="button" class="btn-back-form" id="btnBackMensaje">← Volver</button>
            <form id="mensajeForm" class="convert-form">
                <div class="form__group">
                    <label class="form__label">Describe tu consulta o requerimiento</label>
                    <textarea id="msgDesc" class="form__input form__textarea" placeholder="Escribe aquí tu mensaje..." required rows="5"></textarea>
                </div>
                <div id="mensajeError" class="convert-error" style="display:none;"></div>
                <button type="submit" id="submitMensajeBtn" class="btn btn--primary btn--full" style="margin-top:1rem;">Enviar Mensaje</button>
            </form>
        </div>

        <div id="formServicio" style="display:none;" class="solicitud-form-wrap solicitud-form-wrap--wide">
            <button type="button" class="btn-back-form" id="btnBackServicio">← Volver</button>

            <div class="form__group">
                <label class="form__label">Tipo de Servicio</label>
                <select id="svcTipoInline" class="form__input form__select">
                    <option value="servicio">🔧 Servicio Técnico</option>
                    <option value="reunion">🤝 Reunión</option>
                    <option value="requerimiento">📋 Requerimiento</option>
                </select>
            </div>

            <div class="scheduler">
                <div class="scheduler-col">
                    <div class="scheduler-col-label">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
                        Fecha
                    </div>
                    <div id="schedulerCal" class="scheduler-cal"></div>
                </div>
                <div class="scheduler-col">
                    <div class="scheduler-col-label" id="slotsLabel" style="visibility:hidden;">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                        Horarios disponibles
                    </div>
                    <div id="schedulerSlots"><p class="scheduler-hint">← Selecciona una fecha</p></div>
                </div>
            </div>

            <div id="schedulerSubmit" class="scheduler-submit" style="display:none;">
                <div class="scheduler-summary" id="schedulerSummary"></div>
                <div class="form__group">
                    <label class="form__label">Descripción del Servicio *</label>
                    <textarea id="svcDescInline" class="form__input form__textarea" placeholder="Describe el servicio que necesitas..." rows="3"></textarea>
                </div>
                <div id="servicioError" class="convert-error" style="display:none;"></div>
                <button type="button" id="submitServicioBtn" class="btn btn--primary btn--full" style="margin-top:0.75rem;">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
                    Confirmar Agendamiento
                </button>
            </div>
        </div>
    </div>`;

    document.getElementById('btnBackToSolicitudes').addEventListener('click', () => {
        getApp()?.querySelector('.saas-nav-item[data-view="solicitudes"]')?.classList.add('active');
        switchView('solicitudes', user);
    });

    document.getElementById('btnTipoMensaje').addEventListener('click', () => {
        document.getElementById('selectorTipo').style.display = 'none';
        document.getElementById('formMensaje').style.display  = 'block';
        document.getElementById('msgDesc').focus();
    });
    document.getElementById('btnTipoServicio').addEventListener('click', () => {
        document.getElementById('selectorTipo').style.display = 'none';
        document.getElementById('formServicio').style.display = 'block';
        renderSchedulerCalendar();
    });

    document.getElementById('btnBackMensaje').addEventListener('click', () => {
        document.getElementById('formMensaje').style.display  = 'none';
        document.getElementById('selectorTipo').style.display = 'grid';
    });
    document.getElementById('btnBackServicio').addEventListener('click', () => {
        document.getElementById('formServicio').style.display = 'none';
        document.getElementById('selectorTipo').style.display = 'grid';
        schedulerSelectedDate = null;
        schedulerSelectedTime = null;
    });

    document.getElementById('mensajeForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const desc = document.getElementById('msgDesc').value.trim();
        const err  = document.getElementById('mensajeError');
        if (!desc) return;
        const btn = document.getElementById('submitMensajeBtn');
        btn.disabled = true; btn.textContent = 'Enviando...';
        try {
            await createRequest({
                type: 'message', clientId: user.uid,
                clientName: user.displayName || 'Usuario',
                clientEmail: user.email, description: desc, createdBy: user.uid
            });
            getApp()?.querySelector('.saas-nav-item[data-view="solicitudes"]')?.classList.add('active');
            switchView('solicitudes', user);
        } catch (error) {
            err.textContent = error.message; err.style.display = 'block';
            btn.disabled = false; btn.textContent = 'Enviar Mensaje';
        }
    });

    document.getElementById('submitServicioBtn').addEventListener('click', async () => {
        const err  = document.getElementById('servicioError');
        const desc = document.getElementById('svcDescInline').value.trim();
        if (!schedulerSelectedDate || !schedulerSelectedTime) {
            err.textContent = 'Selecciona una fecha y hora.'; err.style.display = 'block'; return;
        }
        if (!desc) {
            err.textContent = 'Describe el servicio requerido.'; err.style.display = 'block'; return;
        }
        err.style.display = 'none';
        const type = document.getElementById('svcTipoInline').value;
        const btn  = document.getElementById('submitServicioBtn');
        btn.disabled = true; btn.innerHTML = 'Agendando...';
        try {
            await createRequest({
                type: 'service', serviceType: type, clientId: user.uid,
                clientName: user.displayName || 'Usuario',
                clientEmail: user.email, date: schedulerSelectedDate,
                time: schedulerSelectedTime, description: desc, createdBy: user.uid
            });
            getApp()?.querySelector('.saas-nav-item[data-view="solicitudes"]')?.classList.add('active');
            switchView('solicitudes', user);
        } catch (error) {
            err.textContent = error.message; err.style.display = 'block';
            btn.disabled = false;
            btn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg> Confirmar Agendamiento`;
        }
    });
}

// ══════════════════════════════════════════════════════════════════════════════
// Chat (inline panel)
// ══════════════════════════════════════════════════════════════════════════════
function openChat(requestId, chatId) {
    activeChatRequestId = requestId;
    if (unsubChat) { unsubChat(); unsubChat = null; }

    document.getElementById('chatPanel')?.remove();

    const req   = allClientRequests.find(r => r.id === requestId);
    const view  = document.getElementById('view');
    if (!view) return;

    const panel = document.createElement('div');
    panel.id    = 'chatPanel';
    panel.className = 'chat-panel';
    panel.innerHTML = `
        <div class="chat-panel__header">
            <span>Chat — ${escapeHtml((req?.description || 'Solicitud').substring(0, 45))}${(req?.description || '').length > 45 ? '…' : ''}</span>
            <button id="closeChatPanel" class="btn-icon" title="Cerrar">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6L6 18M6 6l12 12"/></svg>
            </button>
        </div>
        <div class="chat-panel__messages" id="chatMessages">
            <div class="chat-loading">Cargando...</div>
        </div>
        <div class="chat-panel__input-area">
            <input id="chatInput" type="text" class="chat-drawer__input" placeholder="Escribe aquí..." autocomplete="off">
            <button id="chatSendBtn" class="chat-drawer__send" aria-label="Enviar">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z"/></svg>
            </button>
        </div>`;

    view.appendChild(panel);

    document.getElementById('closeChatPanel').addEventListener('click', () => {
        panel.remove();
        if (unsubChat) { unsubChat(); unsubChat = null; }
        activeChatRequestId = null;
    });

    document.getElementById('chatSendBtn').addEventListener('click', sendChatMsg);
    document.getElementById('chatInput').addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChatMsg(); }
    });
    document.getElementById('chatInput').focus();

    if (currentUser) markAsRead(chatId, currentUser.uid);

    unsubChat = listenMessages(chatId, (msgs) => {
        const el = document.getElementById('chatMessages');
        if (el) renderChatMessages(msgs, el);
        if (currentUser) markAsRead(chatId, currentUser.uid);
        const badge = document.getElementById(`unread-${requestId}`);
        if (badge) badge.style.display = 'none';
    });
}

async function sendChatMsg() {
    const inputEl = document.getElementById('chatInput');
    const text    = inputEl?.value.trim();
    if (!text || !currentUser || !activeChatRequestId) return;
    const req = allClientRequests.find(r => r.id === activeChatRequestId);
    if (!req?.chatId) return;
    inputEl.value = '';
    try {
        await sendMessage(req.chatId, {
            senderId: currentUser.uid, senderName: currentUser.displayName || 'Usuario', text
        });
    } catch (err) { console.error('sendMessage:', err); }
}

function renderChatMessages(messages, container) {
    if (!messages.length) {
        container.innerHTML = '<div class="chat-empty">Sin mensajes aún. Escribe el primero.</div>';
        return;
    }
    container.innerHTML = messages.map(m => {
        const isMe = m.senderId === currentUser?.uid;
        const time = m.timestamp?.toDate?.()?.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' }) || '';
        return `
        <div class="chat-msg ${isMe ? 'chat-msg--me' : 'chat-msg--other'}">
            ${!isMe ? `<span class="chat-msg__sender">${escapeHtml(m.senderName)}</span>` : ''}
            <div class="chat-msg__bubble">${escapeHtml(m.text)}</div>
            <span class="chat-msg__time">${time}</span>
        </div>`;
    }).join('');
    container.scrollTop = container.scrollHeight;
}

// ══════════════════════════════════════════════════════════════════════════════
// Request card builder
// ══════════════════════════════════════════════════════════════════════════════
function buildRequestCard(r) {
    const STATUS_MAP = {
        pending:            { label: 'Pendiente',       cls: 'pending'    },
        confirmed:          { label: 'Confirmado',      cls: 'confirmed'  },
        reschedule_pending: { label: 'Reagendamiento',  cls: 'reschedule' },
        cancelled:          { label: 'Cancelado',       cls: 'cancelled'  },
        completed:          { label: 'Completado',      cls: 'completed'  }
    };
    const TYPE_LABEL = {
        message:       'Mensaje',
        servicio:      'Servicio Técnico',
        reunion:       'Reunión',
        requerimiento: 'Requerimiento'
    };

    const st        = STATUS_MAP[r.status] || STATUS_MAP.pending;
    const typeKey   = r.type === 'service' ? (r.serviceType || 'servicio') : 'message';
    const typeLabel = TYPE_LABEL[typeKey] || 'Solicitud';
    const dateStr   = r.date ? formatDateES(r.date) : '';
    const created   = r.createdAt?.toDate?.()?.toLocaleDateString('es-CO', {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
    }) || '';

    const canReschedule = r.type === 'service' && !['cancelled','completed','reschedule_pending'].includes(r.status);
    const canCancel     = !['cancelled','completed'].includes(r.status);

    return `
    <div class="client-request-card client-request-card--${typeKey}">
        <div class="client-request-card__header">
            <span class="client-request-type">${typeLabel}</span>
            <span class="client-request-status client-request-status--${st.cls}">${st.label}</span>
        </div>
        ${r.type === 'service' && r.date ? `<div class="client-request-card__schedule">${dateStr}${r.time ? ' · ' + r.time : ''}</div>` : ''}
        <p class="client-request-card__desc">${escapeHtml(r.description)}</p>
        ${r.rescheduleRequest ? `<div class="client-request-card__reschedule">Propuesta: ${formatDateES(r.rescheduleRequest.date)} a las ${r.rescheduleRequest.time}${r.rescheduleRequest.reason ? ` — "${escapeHtml(r.rescheduleRequest.reason)}"` : ''}</div>` : ''}
        ${r.cancelNote ? `<div class="client-request-card__cancel-note">Nota: ${escapeHtml(r.cancelNote)}</div>` : ''}
        <div class="client-request-card__meta">${created}</div>
        <div class="client-request-card__actions">
            <button class="admin-action-btn admin-action-btn--chat btn-chat-open" data-id="${r.id}" data-chatid="${r.chatId}">
                Chat <span id="unread-${r.id}" class="unread-badge" style="display:none;"></span>
            </button>
            ${canReschedule ? `<button class="admin-action-btn btn-reschedule" data-id="${r.id}">Reagendar</button>` : ''}
            ${canCancel ? `<button class="admin-action-btn admin-action-btn--cancel btn-client-cancel" data-id="${r.id}">Cancelar</button>` : ''}
        </div>
    </div>`;
}

// ══════════════════════════════════════════════════════════════════════════════
// Reschedule modal (static HTML in index.html)
// ══════════════════════════════════════════════════════════════════════════════
function openRescheduleModal(requestId) {
    rescheduleTargetId = requestId;
    const modal = document.getElementById('rescheduleModal');
    if (!modal) return;
    document.getElementById('rescDate').value    = '';
    document.getElementById('rescTime').value    = '';
    document.getElementById('rescReason').value  = '';
    document.getElementById('rescheduleError').style.display = 'none';
    modal.style.display = 'flex';
}

function closeRescheduleModal() {
    const modal = document.getElementById('rescheduleModal');
    if (modal) modal.style.display = 'none';
}

document.getElementById('closeRescheduleModal')?.addEventListener('click', closeRescheduleModal);
document.getElementById('rescheduleModalOverlay')?.addEventListener('click', closeRescheduleModal);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeRescheduleModal(); });

document.getElementById('rescheduleForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!currentUser || !rescheduleTargetId) return;
    const err    = document.getElementById('rescheduleError');
    const date   = document.getElementById('rescDate').value;
    const time   = document.getElementById('rescTime').value;
    const reason = document.getElementById('rescReason').value.trim();
    if (!date || !time) { err.textContent = 'Completa fecha y hora.'; err.style.display = 'block'; return; }
    const btn = document.getElementById('submitRescheduleBtn');
    btn.disabled = true; btn.textContent = 'Solicitando...';
    try {
        await requestReschedule(rescheduleTargetId, { date, time, reason }, currentUser.uid);
        closeRescheduleModal();
    } catch (err2) {
        err.textContent = err2.message; err.style.display = 'block';
    } finally {
        btn.disabled = false; btn.textContent = 'Solicitar Reagendamiento';
    }
});

// ══════════════════════════════════════════════════════════════════════════════
// Unread badges
// ══════════════════════════════════════════════════════════════════════════════
function subscribeUnreadBadges(requests) {
    requests.forEach(r => {
        if (!r.chatId || !currentUser) return;
        const unsub = listenUnreadCount(r.chatId, currentUser.uid, (count) => {
            const badge = document.getElementById(`unread-${r.id}`);
            if (!badge) return;
            badge.textContent   = count;
            badge.style.display = count > 0 ? 'inline-flex' : 'none';
        });
        unreadUnsubs.set(r.id, unsub);
    });
}

function clearUnreadListeners() { unreadUnsubs.forEach(u => u()); unreadUnsubs.clear(); }

async function handleClientCancel(requestId) {
    if (!confirm('¿Confirmar cancelación de esta solicitud?')) return;
    try { await cancelRequest(requestId, currentUser.uid); }
    catch (err) { alert(err.message); }
}

// ══════════════════════════════════════════════════════════════════════════════
// Helpers
// ══════════════════════════════════════════════════════════════════════════════
function getWeekDays(offset = 0) {
    const now    = new Date();
    const day    = now.getDay();
    const monday = new Date(now);
    monday.setDate(now.getDate() - (day === 0 ? 6 : day - 1) + offset * 7);
    return [0,1,2,3,4].map(i => { const d = new Date(monday); d.setDate(monday.getDate() + i); return d; });
}

function toDateStr(d) { return d.toISOString().slice(0, 10); }

function isToday(d) {
    const n = new Date();
    return d.getDate() === n.getDate() && d.getMonth() === n.getMonth() && d.getFullYear() === n.getFullYear();
}

function weekRangeLabel(days) {
    const opts = { day: 'numeric', month: 'short' };
    return `${days[0].toLocaleDateString('es-CO', opts)} – ${days[4].toLocaleDateString('es-CO', opts)}`;
}

function escapeHtml(unsafe) {
    return (unsafe || '').toString()
        .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
        .replace(/"/g,'&quot;').replace(/'/g,'&#039;');
}

function formatDateES(dateStr) {
    if (!dateStr) return '';
    const d = new Date(dateStr + 'T12:00:00');
    return d.toLocaleDateString('es-CO', { weekday: 'short', day: 'numeric', month: 'short' });
}

function googleSVG() {
    return `<svg width="20" height="20" viewBox="0 0 24 24"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>`;
}
