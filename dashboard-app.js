(function () {
    if (window.__abroadlyDashboardAppLoaded) return;
    window.__abroadlyDashboardAppLoaded = true;

    const role = document.body.dataset.dashboardRole;
    if (!role) return;

    const isMentor = role === 'mentor';
    const legacyToast = typeof window.showToast === 'function' ? window.showToast.bind(window) : null;
    const state = {
        token: localStorage.getItem('abroadly_token') || '',
        user: null,
        activePage: 'home',
        bookingTab: 'upcoming',
        quickMonth: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
        notifications: [],
        notificationsUnread: 0,
        messagesUnread: 0,
        calendarEvents: [],
        mentors: [],
        groupSessions: [],
        mentorGroupSessions: [],
        conversations: [],
        currentChatUserId: '',
        currentChatUser: null,
        threadMessages: [],
        socket: null,
        financeSummary: null,
        pendingCallType: 'video',
        miniChatOpen: true
    };

    try {
        state.user = JSON.parse(localStorage.getItem('abroadly_user') || 'null');
    } catch (error) {
        state.user = null;
    }

    const $ = (selector, root = document) => root.querySelector(selector);
    const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

    function escapeHtml(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function formatMoney(value) {
        return `${Number(value || 0).toLocaleString('fr-DZ')} DZD`;
    }

    function formatDateTime(value) {
        if (!value) return 'Not scheduled';
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return 'Not scheduled';
        return date.toLocaleString([], {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
        });
    }

    function formatRelativeTime(value) {
        if (!value) return 'Just now';
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return 'Just now';
        const diffMs = Date.now() - date.getTime();
        const diffMinutes = Math.max(0, Math.round(diffMs / 60000));
        if (diffMinutes < 1) return 'Just now';
        if (diffMinutes < 60) return `${diffMinutes}m ago`;
        const diffHours = Math.round(diffMinutes / 60);
        if (diffHours < 24) return `${diffHours}h ago`;
        const diffDays = Math.round(diffHours / 24);
        if (diffDays < 7) return `${diffDays}d ago`;
        return date.toLocaleDateString();
    }

    function truncateText(value, maxLength = 96) {
        const text = String(value || '').trim();
        if (text.length <= maxLength) return text;
        return `${text.slice(0, maxLength - 1).trimEnd()}...`;
    }

    function getChatRoleCode(user) {
        return user?.role === 'mentor' ? 'M' : 'U';
    }

    function getChatDisplayName(user) {
        if (!user) return 'User';
        return user.role === 'mentor' ? (user.name || 'Mentor') : 'User';
    }

    function getChatDisplayLabel(user) {
        return `${getChatRoleCode(user)} | ${getChatDisplayName(user)}`;
    }

    function eventTypeLabel(event) {
        return event?.sessionType === 'group' ? 'Group session' : 'Private session';
    }

    function eventSourceLabel(event) {
        if (event?.sourceType === 'booking') return 'Booking';
        if (event?.sourceType === 'groupSession') return 'Published group';
        return 'Manual';
    }

    function sourceDeleteLabel(event) {
        if (event?.sourceType === 'booking') return 'Cancel';
        if (event?.sourceType === 'groupSession') return isMentor && event?.sourceType === 'groupSession' ? 'Cancel session' : 'Leave';
        return 'Delete';
    }

    function buildAvatarUrl(name) {
        return `https://ui-avatars.com/api/?name=${encodeURIComponent(name || 'U')}&background=random&color=fff&size=150`;
    }

    function getAvatar(user) {
        return user?.avatar || buildAvatarUrl(user?.name || 'User');
    }

    function getLocalDateParts(value) {
        const date = value ? new Date(value) : new Date();
        if (Number.isNaN(date.getTime())) return { date: '', time: '' };
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        const hour = String(date.getHours()).padStart(2, '0');
        const minute = String(date.getMinutes()).padStart(2, '0');
        return {
            date: `${year}-${month}-${day}`,
            time: `${hour}:${minute}`
        };
    }

    function getHeaderActions() {
        const header = document.querySelector('main header');
        return header ? header.querySelector('div.flex.items-center.gap-4:not(.flex-1)') : null;
    }

    function getMainWrapper() {
        return document.querySelector('main .p-8.max-w-7xl.mx-auto');
    }

    function notify(message, iconName = 'info') {
        if (legacyToast) {
            legacyToast(message, iconName);
            return;
        }
        window.alert(message);
    }

    async function api(path, options = {}) {
        const request = {
            method: options.method || 'GET',
            headers: { ...(options.headers || {}) }
        };

        if (state.token && !request.headers.Authorization) {
            request.headers.Authorization = 'Bearer ' + state.token;
        }

        if (options.body !== undefined) {
            if (options.body instanceof FormData) {
                request.body = options.body;
            } else if (typeof options.body === 'string') {
                request.body = options.body;
            } else {
                request.headers['Content-Type'] = request.headers['Content-Type'] || 'application/json';
                request.body = JSON.stringify(options.body);
            }
        }

        const response = await fetch(path, request);
        const text = await response.text();
        let data = null;

        if (text) {
            try {
                data = JSON.parse(text);
            } catch (error) {
                data = text;
            }
        }

        if (!response.ok) {
            const message = data?.error || data?.message || (typeof data === 'string' ? data : 'Request failed.');
            throw new Error(message);
        }

        return data;
    }

    function ensureInjectedStyles() {
        if ($('#abroadly-dashboard-runtime-style')) return;
        const style = document.createElement('style');
        style.id = 'abroadly-dashboard-runtime-style';
        style.textContent = `
            .db-card {
                background: #131A2A;
                border: 1px solid rgba(255,255,255,0.10);
                border-radius: 18px;
                padding: 1.25rem;
            }
            .db-card-soft {
                background: rgba(19, 26, 42, 0.78);
                border: 1px solid rgba(255,255,255,0.08);
                border-radius: 18px;
                padding: 1.1rem;
            }
            .db-badge {
                display: inline-flex;
                align-items: center;
                gap: 0.35rem;
                padding: 0.3rem 0.75rem;
                border-radius: 999px;
                font-size: 0.72rem;
                font-weight: 700;
                border: 1px solid transparent;
            }
            .db-badge-private {
                background: rgba(245,201,122,0.12);
                color: #F5C97A;
                border-color: rgba(245,201,122,0.20);
            }
            .db-badge-group {
                background: rgba(34,197,94,0.12);
                color: #4ade80;
                border-color: rgba(34,197,94,0.20);
            }
            .db-badge-source {
                background: rgba(255,255,255,0.06);
                color: #d1d5db;
                border-color: rgba(255,255,255,0.08);
            }
            .db-modal-shell {
                position: fixed;
                inset: 0;
                z-index: 1200;
                background: rgba(11,15,25,0.85);
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 1rem;
                backdrop-filter: blur(10px);
            }
            .db-modal-card {
                width: 100%;
                max-width: 540px;
                background: #131A2A;
                border: 1px solid rgba(255,255,255,0.10);
                border-radius: 22px;
                padding: 1.5rem;
                box-shadow: 0 30px 80px rgba(0,0,0,0.45);
            }
            .db-input, .db-select, .db-textarea {
                width: 100%;
                background: #0B0F19;
                color: white;
                border: 1px solid rgba(255,255,255,0.10);
                border-radius: 14px;
                padding: 0.85rem 0.95rem;
                font-size: 0.92rem;
                outline: none;
            }
            .db-input:focus, .db-select:focus, .db-textarea:focus {
                border-color: rgba(245,201,122,0.55);
                box-shadow: 0 0 0 3px rgba(245,201,122,0.10);
            }
            .db-button-secondary {
                background: rgba(255,255,255,0.06);
                color: white;
                border: 1px solid rgba(255,255,255,0.08);
                border-radius: 14px;
                padding: 0.75rem 1rem;
                font-weight: 700;
            }
            .db-button-danger {
                background: rgba(239,68,68,0.12);
                color: #fca5a5;
                border: 1px solid rgba(239,68,68,0.18);
                border-radius: 14px;
                padding: 0.75rem 1rem;
                font-weight: 700;
            }
            .db-notification-row {
                display: flex;
                gap: 1rem;
                padding: 1rem;
                border-radius: 18px;
                border: 1px solid rgba(255,255,255,0.08);
                background: #131A2A;
            }
            .db-notification-row.notification-clickable {
                cursor: pointer;
                transition: border-color 0.2s ease, transform 0.2s ease;
            }
            .db-notification-row.notification-clickable:hover {
                border-color: rgba(245,201,122,0.24);
                transform: translateY(-1px);
            }
            .db-notification-row.unread {
                border-color: rgba(245,201,122,0.24);
                box-shadow: 0 0 0 1px rgba(245,201,122,0.08) inset;
            }
            .db-mini-chat {
                position: fixed;
                right: 1.5rem;
                bottom: 5.5rem;
                width: min(390px, calc(100vw - 1.5rem));
                height: 540px;
                z-index: 1000;
                background: rgba(11,15,25,0.96);
                border: 1px solid rgba(255,255,255,0.10);
                border-radius: 22px;
                box-shadow: 0 30px 80px rgba(0,0,0,0.45);
                overflow: hidden;
                display: flex;
                flex-direction: column;
            }
            .db-mini-chat .db-mini-body {
                display: grid;
                grid-template-columns: 150px 1fr;
                min-height: 0;
                flex: 1;
            }
            .db-conversation-item {
                display: flex;
                align-items: center;
                gap: 0.75rem;
                width: 100%;
                padding: 0.85rem 0.9rem;
                background: transparent;
                border: none;
                color: white;
                text-align: left;
                cursor: pointer;
                border-bottom: 1px solid rgba(255,255,255,0.05);
            }
            .db-conversation-item.active {
                background: rgba(245,201,122,0.10);
            }
            .db-conversation-meta {
                display: flex;
                align-items: center;
                gap: 0.5rem;
                flex-wrap: wrap;
            }
            .db-conversation-role {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 1.35rem;
                height: 1.35rem;
                border-radius: 999px;
                background: rgba(245,201,122,0.16);
                color: #F5C97A;
                font-size: 0.72rem;
                font-weight: 800;
                border: 1px solid rgba(245,201,122,0.25);
            }
            .db-conversation-preview {
                color: #9ca3af;
                font-size: 0.76rem;
                line-height: 1.35;
                margin-top: 0.2rem;
            }
            .db-unread-pill {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                min-width: 1.35rem;
                height: 1.35rem;
                padding: 0 0.35rem;
                border-radius: 999px;
                background: #F5C97A;
                color: #0B0F19;
                font-size: 0.72rem;
                font-weight: 800;
            }
            .db-message-bubble {
                max-width: 78%;
                padding: 0.8rem 0.95rem;
                border-radius: 16px;
                font-size: 0.92rem;
                line-height: 1.45;
            }
            .db-message-line {
                display: flex;
                align-items: center;
                gap: 0.45rem;
                margin-bottom: 0.4rem;
                font-size: 0.72rem;
                font-weight: 700;
                letter-spacing: 0.02em;
            }
            .db-message-sender {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 1.25rem;
                height: 1.25rem;
                border-radius: 999px;
                border: 1px solid rgba(255,255,255,0.08);
                background: rgba(255,255,255,0.06);
            }
            .db-message-me {
                background: #F5C97A;
                color: #0B0F19;
                border-bottom-right-radius: 6px;
            }
            .db-message-them {
                background: #1A233A;
                color: #f3f4f6;
                border: 1px solid rgba(255,255,255,0.06);
                border-bottom-left-radius: 6px;
            }
            .db-day-grid {
                display: grid;
                grid-template-columns: repeat(7, minmax(0, 1fr));
                gap: 0.45rem;
            }
            .db-day-cell {
                min-height: 58px;
                padding: 0.55rem;
                border-radius: 14px;
                background: rgba(255,255,255,0.03);
                border: 1px solid rgba(255,255,255,0.04);
                display: flex;
                flex-direction: column;
                justify-content: space-between;
            }
            .db-day-cell.today {
                border-color: rgba(245,201,122,0.35);
                background: rgba(245,201,122,0.07);
            }
            .db-day-dots {
                display: flex;
                gap: 0.3rem;
                align-items: center;
                flex-wrap: wrap;
            }
            .db-day-dot {
                width: 8px;
                height: 8px;
                border-radius: 999px;
                display: inline-block;
            }
            .db-dot-private {
                background: #F5C97A;
            }
            .db-dot-group {
                background: #4ade80;
            }
            .db-empty-state {
                color: #9ca3af;
                font-size: 0.88rem;
                padding: 1rem;
                border-radius: 16px;
                background: rgba(255,255,255,0.03);
                border: 1px dashed rgba(255,255,255,0.08);
            }
            #mini-chat-form {
                display: grid;
                grid-template-columns: minmax(0, 1fr) auto;
                align-items: stretch;
            }
            #mini-chat-input,
            #chat-input-field {
                width: 100%;
                min-width: 0;
            }
            @media (max-width: 900px) {
                .db-mini-chat {
                    right: 0.75rem;
                    left: 0.75rem;
                    width: auto;
                    bottom: 5rem;
                    height: min(70vh, 540px);
                }
                .db-mini-chat .db-mini-body {
                    grid-template-columns: 1fr;
                }
                .db-mini-chat .db-mini-conversations {
                    max-height: 180px;
                    border-bottom: 1px solid rgba(255,255,255,0.06);
                }
            }
        `;
        document.head.appendChild(style);
    }

    function ensureNotificationsPage() {
        if ($('#page-notifications')) return;
        const wrapper = getMainWrapper();
        if (!wrapper) return;
        const page = document.createElement('div');
        page.id = 'page-notifications';
        page.className = 'page-content hidden fade-in max-w-4xl';
        wrapper.appendChild(page);
    }

    function ensureNotificationsNav() {
        if ($('#nav-notifications')) return;
        const messagesButton = $('#nav-messages');
        if (!messagesButton || !messagesButton.parentElement) return;
        const button = document.createElement('button');
        button.id = 'nav-notifications';
        button.className = 'sidebar-item w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-gray-400';
        button.innerHTML = `
            <i data-lucide="bell" class="w-5 h-5"></i>
            Notifications
            <span id="nav-notifications-unread" class="ml-auto hidden bg-[#F5C97A] text-[#0B0F19] text-[10px] font-bold px-1.5 py-0.5 rounded min-w-[1.25rem] text-center">0</span>
        `;
        messagesButton.parentElement.insertBefore(button, $('#nav-bookings') || messagesButton.nextSibling);
        button.addEventListener('click', () => showPage('notifications'));
    }

    function ensureHeaderNotificationButton() {
        const actions = getHeaderActions();
        if (!actions) return;
        const button = $('#header-notifications-btn') || actions.querySelector('button i[data-lucide="bell"]')?.closest('button');
        if (button) {
            button.remove();
        }
    }

    function ensureMiniChatShell() {
        if ($('#mini-chat-popup')) return;
        const popup = document.createElement('div');
        popup.id = 'mini-chat-popup';
        popup.className = 'db-mini-chat hidden';
        popup.innerHTML = `
            <div class="px-4 py-3 border-b border-white/10 flex items-center justify-between">
                <div>
                    <div class="text-sm font-bold text-white">Mini chat</div>
                    <div class="text-xs text-gray-400">Desktop popup messaging</div>
                </div>
                <button type="button" id="mini-chat-close" class="db-button-secondary !p-2">
                    <i data-lucide="x" class="w-4 h-4"></i>
                </button>
            </div>
            <div class="db-mini-body min-h-0">
                <div class="db-mini-conversations overflow-y-auto custom-scroll border-r border-white/10 bg-[#0B0F19]">
                    <div id="mini-chat-conversations" class="text-sm text-gray-400 p-3">Loading chats...</div>
                </div>
                <div class="flex flex-col min-h-0">
                    <div id="mini-chat-thread-header" class="px-4 py-3 border-b border-white/10 text-sm text-gray-400">
                        Select a conversation
                    </div>
                    <div id="mini-chat-messages" class="flex-1 overflow-y-auto custom-scroll p-4 space-y-4">
                        <div class="text-sm text-gray-500">Open a chat to send messages.</div>
                    </div>
                    <form id="mini-chat-form" class="p-3 border-t border-white/10 flex items-center gap-2">
                        <input id="mini-chat-input" class="db-input" placeholder="Type a message..." autocomplete="off">
                        <button type="submit" class="btn-gold rounded-xl px-4 py-3 text-sm font-bold">Send</button>
                    </form>
                </div>
            </div>
        `;
        document.body.appendChild(popup);
        $('#mini-chat-close')?.addEventListener('click', toggleMiniChat);
        $('#mini-chat-form')?.addEventListener('submit', async function (event) {
            event.preventDefault();
            const input = $('#mini-chat-input');
            const message = input?.value.trim();
            if (!message) return;
            await sendMessage(message);
            if (input) input.value = '';
        });
    }

    function ensureHomeWidgets() {
        const page = $('#page-home');
        if (!page || $('#dashboard-home-widgets')) return;

        const wrapper = document.createElement('div');
        wrapper.id = 'dashboard-home-widgets';
        wrapper.className = 'grid grid-cols-1 xl:grid-cols-2 gap-6 mt-8 mb-8';
        wrapper.innerHTML = `
            <section class="db-card">
                <div class="flex items-start justify-between gap-4 mb-4">
                    <div>
                        <h2 class="text-lg font-bold text-white mb-1">Home calendar</h2>
                        <p class="text-sm text-gray-400">Quick visual view of private and group sessions.</p>
                    </div>
                    <div class="text-xs text-gray-400 space-y-1">
                        <div class="flex items-center gap-2"><span class="db-day-dot db-dot-private"></span> Private</div>
                        <div class="flex items-center gap-2"><span class="db-day-dot db-dot-group"></span> Group</div>
                    </div>
                </div>
                <div id="home-quick-calendar"></div>
            </section>
            <section class="db-card">
                <div class="mb-4">
                    <h2 class="text-lg font-bold text-white mb-1">Profile basics</h2>
                    <p class="text-sm text-gray-400">Save your country and spoken language to your database profile.</p>
                </div>
                <form id="profile-basics-form" class="space-y-3">
                    <div>
                        <label class="text-xs text-gray-400 block mb-2">Country</label>
                        <input id="profile-country-input" class="db-input" placeholder="e.g. Algeria">
                    </div>
                    <div>
                        <label class="text-xs text-gray-400 block mb-2">Spoken language</label>
                        <input id="profile-language-input" class="db-input" placeholder="e.g. Arabic">
                    </div>
                    ${isMentor ? `
                    <div>
                        <label class="text-xs text-gray-400 block mb-2">Specialty</label>
                        <input id="profile-specialty-input" class="db-input" placeholder="e.g. Computer Science">
                    </div>` : ''}
                    <button type="submit" class="btn-gold rounded-xl px-5 py-3 text-sm font-bold">Save profile basics</button>
                </form>
            </section>
        `;

        const target = page.children[1] || null;
        page.insertBefore(wrapper, target);
        $('#profile-basics-form')?.addEventListener('submit', saveProfileBasics);
    }

    function fixBrandRouting() {
        const brand = document.querySelector('aside > div.p-6.flex.items-center.gap-3');
        if (!brand) return;
        brand.setAttribute('title', 'Go to landing page');
        brand.onclick = function () {
            window.location.href = 'landingpage.html';
        };
    }

    function cleanupExploreFilters() {
        ['filter-country', 'filter-specialty', 'filter-language'].forEach((id) => {
            const element = document.getElementById(id);
            const box = element ? element.closest('div.relative') : null;
            if (box) box.remove();
        });

        const search = $('#search-mentor-name');
        if (search) {
            search.placeholder = 'Search by name, country, language, or specialty';
            search.oninput = debounce(() => loadMentors(search.value), 250);
            search.onkeyup = null;
        }
    }

    function patchHeaderButtons() {
        const actions = getHeaderActions();
        if (!actions) return;

        const messageButton = actions.querySelector('button i[data-lucide="message-square"]')?.closest('button');
        if (messageButton) {
            messageButton.id = 'header-messages-btn';
            messageButton.onclick = function () {
                showPage('messages');
                loadConversations();
            };
        }

        const primaryButton = Array.from(actions.querySelectorAll('button')).find((button) => {
            const label = button.textContent.replace(/\s+/g, ' ').trim().toLowerCase();
            return label.includes('book session') || label.includes('group sessions');
        });

        if (primaryButton) {
            primaryButton.id = 'header-primary-action-btn';
            if (isMentor) {
                primaryButton.innerHTML = `
                    <i data-lucide="users" class="w-4 h-4"></i>
                    Group Sessions
                `;
                primaryButton.onclick = function () {
                    showPage('settings');
                    $('#g-title')?.focus();
                };
            } else {
                primaryButton.innerHTML = `
                    <i data-lucide="plus" class="w-4 h-4"></i>
                    Book Session
                `;
                primaryButton.onclick = function () {
                    showPage('explore');
                    $('#search-mentor-name')?.focus();
                    loadMentors($('#search-mentor-name')?.value || '');
                };
            }
        }

        const searchInput = document.querySelector('main header input[type="text"]');
        if (searchInput) {
            searchInput.id = 'dashboard-header-search';
            searchInput.addEventListener('keydown', function (event) {
                if (event.key !== 'Enter') return;
                const value = searchInput.value.trim();
                showPage('explore');
                const exploreSearch = $('#search-mentor-name');
                if (exploreSearch) {
                    exploreSearch.value = value;
                }
                loadMentors(value);
            });
        }
    }

    function patchFloatingChatButton() {
        const button = document.querySelector('button.fixed.bottom-6.right-6');
        if (!button) return;
        button.id = 'floating-chat-btn';
        button.onclick = function (event) {
            if (event) event.preventDefault();
            toggleMiniChat();
        };
    }

    function patchTextBug() {
        $$('body *').forEach((element) => {
            if (element.children.length > 0) return;
            if (!element.textContent || !element.textContent.includes('1:1')) return;
            element.textContent = element.textContent
                .replace(/1:1 sessions/gi, 'Private sessions')
                .replace(/1:1 session/gi, 'Private session')
                .replace(/\b1:1\b/gi, 'Private');
        });
    }

    function configureRoleSpecificLayout() {
        if (!isMentor) return;

        $('#nav-explore')?.remove();
        $('#page-explore')?.remove();
        const headerButton = $('#header-primary-action-btn');
        if (headerButton) {
            headerButton.innerHTML = `
                <i data-lucide="users" class="w-4 h-4"></i>
                Group Sessions
            `;
            headerButton.onclick = function () {
                showPage('settings');
            };
        }
    }

    async function handleAvatarUpload(event) {
        const file = event?.target?.files?.[0];
        if (!file) return;
        if (file.size > 2 * 1024 * 1024) {
            notify('Please choose an image smaller than 2 MB.', 'alert-circle');
            return;
        }

        const reader = new FileReader();
        reader.onload = async function (loadEvent) {
            try {
                const avatar = String(loadEvent?.target?.result || '');
                if (!avatar) return;
                const payload = await api('/api/user/avatar', {
                    method: 'POST',
                    body: { avatar }
                });
                state.user = {
                    ...(state.user || {}),
                    avatar: payload.avatar || avatar
                };
                if (window.AbroadlyAuth?.saveSession && state.user) {
                    window.AbroadlyAuth.saveSession(state.token, state.user);
                }
                updateSidebar();
                notify('Profile photo updated.', 'check-circle');
            } catch (error) {
                notify(error.message, 'alert-circle');
            } finally {
                if (event?.target) event.target.value = '';
            }
        };
        reader.readAsDataURL(file);
    }

    function bindSuggestionToggles() {
        $$('.suggestion-toggle').forEach((button) => {
            if (button.dataset.bound === 'true') return;
            button.dataset.bound = 'true';
            button.addEventListener('click', function () {
                const panelId = `suggestion-${button.getAttribute('data-suggestion')}`;
                const panel = document.getElementById(panelId);
                const isOpen = panel && !panel.classList.contains('hidden');
                $$('[id^="suggestion-"]').forEach((item) => {
                    if (item.classList) item.classList.add('hidden');
                });
                $$('.suggestion-chev').forEach((icon) => icon.classList.remove('rotate-180'));
                if (!panel) return;
                if (!isOpen) {
                    panel.classList.remove('hidden');
                    button.querySelector('.suggestion-chev')?.classList.add('rotate-180');
                }
            });
        });
    }

    function closeModal() {
        $('#dashboard-runtime-modal')?.remove();
    }

    function openModal(title, contentHtml) {
        closeModal();
        const shell = document.createElement('div');
        shell.id = 'dashboard-runtime-modal';
        shell.className = 'db-modal-shell';
        shell.innerHTML = `
            <div class="db-modal-card">
                <div class="flex items-start justify-between gap-4 mb-5">
                    <div>
                        <h3 class="text-lg font-bold text-white mb-1">${escapeHtml(title)}</h3>
                        <p class="text-sm text-gray-400">Saved directly to the database.</p>
                    </div>
                    <button type="button" id="dashboard-runtime-modal-close" class="db-button-secondary !p-2">
                        <i data-lucide="x" class="w-4 h-4"></i>
                    </button>
                </div>
                ${contentHtml}
            </div>
        `;
        document.body.appendChild(shell);
        shell.addEventListener('click', function (event) {
            if (event.target === shell) closeModal();
        });
        $('#dashboard-runtime-modal-close')?.addEventListener('click', closeModal);
        if (window.lucide) window.lucide.createIcons();
    }

    function updateBadge(id, count) {
        const badge = document.getElementById(id);
        if (!badge) return;
        if (count > 0) {
            badge.textContent = count > 9 ? '9+' : String(count);
            badge.classList.remove('hidden');
        } else {
            badge.classList.add('hidden');
        }
    }

    function updateSidebar() {
        if (!state.user) return;
        const sidebarName = $('#sidebar-name');
        const sidebarRole = $('#sidebar-role');
        const sidebarAvatar = $('#sidebar-avatar');
        if (sidebarName) sidebarName.textContent = state.user.name || 'Unknown';
        if (sidebarRole) sidebarRole.textContent = isMentor ? 'Verified Mentor' : 'Student';
        if (sidebarAvatar) sidebarAvatar.src = getAvatar(state.user);

        window.currentUser = state.user;
        window.token = state.token;
    }

    function fillProfileInputs() {
        $('#profile-country-input') && ($('#profile-country-input').value = state.user?.country || '');
        $('#profile-language-input') && ($('#profile-language-input').value = state.user?.spokenLanguage || '');
        $('#profile-specialty-input') && ($('#profile-specialty-input').value = state.user?.specialty || '');

        const mentorHourly = $('#mentor-hourly-input');
        if (mentorHourly && isMentor) {
            mentorHourly.value = state.user?.hourlyRate != null ? state.user.hourlyRate : '';
        }
    }

    async function refreshCurrentUser() {
        const user = await api('/api/user/profile');
        state.user = user;
        if (window.AbroadlyAuth?.saveSession) {
            window.AbroadlyAuth.saveSession(state.token, user);
        } else {
            localStorage.setItem('abroadly_user', JSON.stringify(user));
        }
        updateSidebar();
        fillProfileInputs();
        return user;
    }

    async function saveProfileBasics(event) {
        event.preventDefault();
        try {
            const payload = {
                country: $('#profile-country-input')?.value.trim() || '',
                spokenLanguage: $('#profile-language-input')?.value.trim() || ''
            };
            if (isMentor) {
                payload.specialty = $('#profile-specialty-input')?.value.trim() || '';
                payload.languages = payload.spokenLanguage ? [payload.spokenLanguage] : [];
            }
            const result = await api('/api/user/profile', {
                method: 'PUT',
                body: payload
            });
            state.user = result.user;
            if (window.AbroadlyAuth?.saveSession) {
                window.AbroadlyAuth.saveSession(state.token, state.user);
            }
            updateSidebar();
            fillProfileInputs();
            notify('Profile updated successfully.', 'check-circle');
            await loadMentors($('#search-mentor-name')?.value || '');
        } catch (error) {
            notify(error.message, 'alert-circle');
        }
    }

    function setActiveNav(pageName) {
        $$('.sidebar-item').forEach((item) => item.classList.remove('active'));
        $(`#nav-${pageName}`)?.classList.add('active');
    }

    function showPage(pageName) {
        if (isMentor && pageName === 'explore') {
            pageName = 'settings';
        }
        state.activePage = pageName;
        $$('.page-content').forEach((page) => page.classList.add('hidden'));
        $(`#page-${pageName}`)?.classList.remove('hidden');
        setActiveNav(pageName);
        $('#more-menu')?.classList.add('hidden');

        if (pageName === 'explore') {
            loadMentors($('#search-mentor-name')?.value || '');
            if (!isMentor) loadPublicGroupSessions();
        }
        if (pageName === 'notifications') loadNotifications();
        if (pageName === 'messages') loadConversations();
        if (pageName === 'bookings') loadBookings();
        if (pageName === 'calendar') loadCalendar();
        if (pageName === 'earnings') loadWalletAndEarnings();
        if (pageName === 'settings' && isMentor) loadMentorSettings();

        if (window.lucide) setTimeout(() => window.lucide.createIcons(), 10);
    }

    function switchExploreTab(tabName) {
        const mentorsPanel = $('#explore-mentors-panel');
        const groupsPanel = $('#explore-groups-panel');
        const mentorsTab = $('#explore-tab-mentors');
        const groupsTab = $('#explore-tab-groups');
        if (!mentorsPanel || !groupsPanel || !mentorsTab || !groupsTab) return;

        const showGroups = tabName === 'groups';
        mentorsPanel.classList.toggle('hidden', showGroups);
        groupsPanel.classList.toggle('hidden', !showGroups);
        mentorsTab.classList.toggle('tab-active', !showGroups);
        mentorsTab.classList.toggle('text-gray-500', showGroups);
        groupsTab.classList.toggle('tab-active', showGroups);
        groupsTab.classList.toggle('text-gray-500', !showGroups);

        if (showGroups && !isMentor) {
            loadPublicGroupSessions();
        }
    }

    function toggleMoreMenu() {
        $('#more-menu')?.classList.toggle('hidden');
    }

    function logout() {
        if (window.AbroadlyAuth?.clearSession) {
            window.AbroadlyAuth.clearSession();
        } else {
            localStorage.removeItem('abroadly_token');
            localStorage.removeItem('abroadly_user');
        }
        window.location.href = 'login.html';
    }

    function renderQuickCalendar() {
        const container = $('#home-quick-calendar');
        if (!container) return;

        const baseDate = state.quickMonth;
        const year = baseDate.getFullYear();
        const month = baseDate.getMonth();
        const monthLabel = baseDate.toLocaleDateString([], { month: 'long', year: 'numeric' });
        const firstDay = new Date(year, month, 1).getDay();
        const totalDays = new Date(year, month + 1, 0).getDate();
        const dayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const today = new Date();

        const dayMap = new Map();
        state.calendarEvents.forEach((event) => {
            const date = new Date(event.scheduledAt || event.when);
            if (Number.isNaN(date.getTime())) return;
            if (date.getFullYear() !== year || date.getMonth() !== month) return;
            const key = date.getDate();
            if (!dayMap.has(key)) dayMap.set(key, new Set());
            dayMap.get(key).add(event.sessionType === 'group' ? 'group' : 'private');
        });

        let html = `
            <div class="flex items-center justify-between mb-4">
                <button type="button" class="db-button-secondary !py-2 !px-3" onclick="AbroadlyDashboard.changeQuickMonth(-1)">
                    <i data-lucide="chevron-left" class="w-4 h-4"></i>
                </button>
                <div class="text-sm font-semibold text-white">${escapeHtml(monthLabel)}</div>
                <button type="button" class="db-button-secondary !py-2 !px-3" onclick="AbroadlyDashboard.changeQuickMonth(1)">
                    <i data-lucide="chevron-right" class="w-4 h-4"></i>
                </button>
            </div>
            <div class="db-day-grid text-[11px] text-gray-500 mb-2">
        `;

        dayLabels.forEach((label) => {
            html += `<div class="text-center uppercase tracking-wide">${label}</div>`;
        });
        html += '</div><div class="db-day-grid">';

        for (let i = 0; i < firstDay; i += 1) {
            html += '<div class="db-day-cell opacity-0 pointer-events-none"></div>';
        }

        for (let day = 1; day <= totalDays; day += 1) {
            const isToday = today.getFullYear() === year && today.getMonth() === month && today.getDate() === day;
            const types = Array.from(dayMap.get(day) || []);
            html += `
                <div class="db-day-cell ${isToday ? 'today' : ''}">
                    <div class="text-sm ${isToday ? 'text-[#F5C97A] font-bold' : 'text-white'}">${day}</div>
                    <div class="db-day-dots">
                        ${types.includes('private') ? '<span class="db-day-dot db-dot-private"></span>' : ''}
                        ${types.includes('group') ? '<span class="db-day-dot db-dot-group"></span>' : ''}
                    </div>
                </div>
            `;
        }

        html += '</div>';
        container.innerHTML = html;
    }

    async function loadUnreadCounts() {
        try {
            const [messageCount, notificationCount] = await Promise.all([
                api('/api/messages/unread-count'),
                api('/api/notifications/unread-count')
            ]);
            state.messagesUnread = Number(messageCount?.unread || 0);
            state.notificationsUnread = Number(notificationCount?.unread || 0);
            updateBadge('nav-msg-unread', state.messagesUnread);
            updateBadge('header-msg-unread', state.messagesUnread);
            updateBadge('nav-notifications-unread', state.notificationsUnread);
            updateBadge('header-notifications-unread', state.notificationsUnread);
        } catch (error) {
            console.error(error);
        }
    }

    function renderNotificationsPage() {
        const page = $('#page-notifications');
        if (!page) return;

        const rows = state.notifications.map((notification) => {
            const unreadClass = notification.isRead ? '' : 'unread';
            const icon = notification.type === 'message' ? 'message-square' : 'shield-alert';
            const typeLabel = notification.type === 'message' ? 'Message' : 'Admin';
            const preview = truncateText(notification.body || 'Open to read the full notification.', 140);
            return `
                <div class="db-notification-row notification-clickable ${unreadClass}" onclick="AbroadlyDashboard.openNotificationDetails('${escapeHtml(notification._id)}')">
                    <div class="w-11 h-11 rounded-full bg-white/5 border border-white/10 flex items-center justify-center shrink-0">
                        <i data-lucide="${icon}" class="w-5 h-5 text-[#F5C97A]"></i>
                    </div>
                    <div class="flex-1 min-w-0">
                        <div class="flex flex-wrap items-center justify-between gap-3 mb-2">
                            <div class="flex items-center gap-2">
                                <h3 class="text-white font-semibold">${escapeHtml(notification.title)}</h3>
                                <span class="db-badge ${notification.type === 'message' ? 'db-badge-private' : 'db-badge-source'}">${typeLabel}</span>
                            </div>
                            <span class="text-xs text-gray-500">${escapeHtml(formatRelativeTime(notification.createdAt))}</span>
                        </div>
                        <p class="text-sm text-gray-300 leading-relaxed mb-3">${escapeHtml(preview)}</p>
                        <div class="flex flex-wrap items-center gap-3 text-xs text-gray-500">
                            <span>Preview available</span>
                            ${!notification.isRead ? '<span class="db-badge db-badge-private">Unread</span>' : ''}
                        </div>
                    </div>
                </div>
            `;
        }).join('');

        page.innerHTML = `
            <div class="flex flex-wrap items-center justify-between gap-4 mb-6">
                <div>
                    <h1 class="text-2xl font-bold text-white mb-1">Notifications</h1>
                    <p class="text-sm text-gray-400">Only message alerts and admin updates are stored here.</p>
                </div>
                <button type="button" class="btn-gold rounded-xl px-5 py-3 text-sm font-bold" onclick="AbroadlyDashboard.markAllNotificationsRead()">Mark all as read</button>
            </div>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
                <div class="db-card-soft">
                    <div class="text-sm text-gray-400 mb-1">Unread</div>
                    <div class="text-3xl font-bold text-white">${state.notificationsUnread}</div>
                </div>
                <div class="db-card-soft">
                    <div class="text-sm text-gray-400 mb-1">Stored alerts</div>
                    <div class="text-3xl font-bold text-white">${state.notifications.length}</div>
                </div>
            </div>
            <div class="space-y-4">
                ${rows || '<div class="db-card text-sm text-gray-400">No notifications yet. New accounts start empty until a message arrives or an admin sends an update.</div>'}
            </div>
        `;
    }

    async function loadNotifications() {
        try {
            const payload = await api('/api/notifications');
            state.notifications = payload?.notifications || [];
            state.notificationsUnread = state.notifications.filter((notification) => !notification.isRead).length;
            renderNotificationsPage();
            updateBadge('nav-notifications-unread', state.notificationsUnread);
            updateBadge('header-notifications-unread', state.notificationsUnread);
            if (window.lucide) window.lucide.createIcons();
        } catch (error) {
            const page = $('#page-notifications');
            if (page) {
                page.innerHTML = `<div class="db-card text-red-300">${escapeHtml(error.message)}</div>`;
            }
        }
    }

    async function openNotificationDetails(notificationId) {
        const notification = state.notifications.find((item) => String(item._id) === String(notificationId));
        if (!notification) return;

        if (!notification.isRead) {
            try {
                await api(`/api/notifications/${notification._id}/read`, { method: 'PUT' });
                notification.isRead = true;
                state.notificationsUnread = Math.max(0, state.notificationsUnread - 1);
                updateBadge('nav-notifications-unread', state.notificationsUnread);
                updateBadge('header-notifications-unread', state.notificationsUnread);
            } catch (error) {
                notify(error.message, 'alert-circle');
            }
        }

        const actionButton = notification.type === 'message' && notification.metadata?.otherUserId
            ? `<button type="button" class="btn-gold rounded-xl px-5 py-3 text-sm font-bold" onclick="AbroadlyDashboard.openNotificationChat('${escapeHtml(notification.metadata.otherUserId)}', '${escapeHtml(notification.metadata.senderName || 'User')}'); AbroadlyDashboard.closeModal();">Open chat</button>`
            : '';

        openModal(notification.title || 'Notification', `
            <div class="space-y-4">
                <div class="flex flex-wrap items-center gap-3 text-xs text-gray-400">
                    <span class="db-badge ${notification.type === 'message' ? 'db-badge-private' : 'db-badge-source'}">${escapeHtml(notification.type === 'message' ? 'Message' : 'Admin')}</span>
                    <span>${escapeHtml(formatDateTime(notification.createdAt))}</span>
                </div>
                <div class="db-card-soft text-sm text-gray-200 leading-relaxed whitespace-pre-wrap">${escapeHtml(notification.body || 'No content provided.')}</div>
                <div class="flex flex-wrap justify-end gap-3">
                    <button type="button" class="db-button-secondary" onclick="AbroadlyDashboard.closeModal()">Close</button>
                    ${actionButton}
                </div>
            </div>
        `);
        renderNotificationsPage();
        if (window.lucide) window.lucide.createIcons();
    }

    async function markNotificationRead(notificationId) {
        try {
            await api(`/api/notifications/${notificationId}/read`, { method: 'PUT' });
            await loadNotifications();
            await loadUnreadCounts();
        } catch (error) {
            notify(error.message, 'alert-circle');
        }
    }

    async function markAllNotificationsRead() {
        try {
            await api('/api/notifications/mark-all-read', { method: 'PUT' });
            await loadNotifications();
            await loadUnreadCounts();
            notify('All notifications marked as read.', 'check-circle');
        } catch (error) {
            notify(error.message, 'alert-circle');
        }
    }

    async function loadCalendar() {
        try {
            const payload = await api('/api/calendar/me');
            state.calendarEvents = (payload?.events || []).slice().sort((a, b) => new Date(a.scheduledAt) - new Date(b.scheduledAt));
            renderQuickCalendar();
            renderCalendarPage();
        } catch (error) {
            const page = $('#page-calendar');
            if (page) {
                page.innerHTML = `<div class="db-card text-red-300">${escapeHtml(error.message)}</div>`;
            }
        }
    }

    function renderCalendarPage() {
        const page = $('#page-calendar');
        if (!page) return;

        const rows = state.calendarEvents.map((event) => {
            const badgeClass = event.sessionType === 'group' ? 'db-badge-group' : 'db-badge-private';
            const counterpart = event.counterpartName ? `<div class="text-sm text-gray-400 mt-1">With ${escapeHtml(event.counterpartName)}</div>` : '';
            const notes = event.notes ? `<div class="text-sm text-gray-400 mt-3">${escapeHtml(event.notes)}</div>` : '';
            return `
                <div class="db-card">
                    <div class="flex flex-wrap items-start justify-between gap-4">
                        <div class="min-w-0">
                            <div class="flex flex-wrap items-center gap-2 mb-2">
                                <span class="db-badge ${badgeClass}">${escapeHtml(eventTypeLabel(event))}</span>
                                <span class="db-badge db-badge-source">${escapeHtml(eventSourceLabel(event))}</span>
                            </div>
                            <h3 class="text-white font-bold text-lg">${escapeHtml(event.title)}</h3>
                            <div class="text-sm text-gray-300 mt-2">${escapeHtml(formatDateTime(event.scheduledAt))}</div>
                            <div class="text-sm text-gray-500 mt-1">${Number(event.durationMinutes || 45)} minutes</div>
                            ${counterpart}
                            ${notes}
                        </div>
                        <div class="flex flex-wrap gap-2 shrink-0">
                            <button type="button" class="db-button-secondary" onclick="AbroadlyDashboard.openCalendarEditor('${escapeHtml(event._id)}')">Edit</button>
                            <button type="button" class="db-button-danger" onclick="AbroadlyDashboard.deleteCalendarEvent('${escapeHtml(event._id)}')">${escapeHtml(sourceDeleteLabel(event))}</button>
                        </div>
                    </div>
                </div>
            `;
        }).join('');

        page.innerHTML = `
            <div class="flex flex-wrap items-center justify-between gap-4 mb-6">
                <div>
                    <h1 class="text-2xl font-bold text-white mb-1">Editable calendar</h1>
                    <p class="text-sm text-gray-400">Add manual sessions, edit timings, rename items, or cancel linked bookings and group sessions.</p>
                </div>
                <button type="button" class="btn-gold rounded-xl px-5 py-3 text-sm font-bold" onclick="AbroadlyDashboard.openCalendarEditor()">Add session</button>
            </div>
            <div class="flex flex-wrap gap-3 mb-6 text-xs text-gray-400">
                <span class="db-badge db-badge-private">Private session</span>
                <span class="db-badge db-badge-group">Group session</span>
                <span class="db-badge db-badge-source">Manual, booking, and published group sources</span>
            </div>
            <div class="space-y-4">
                ${rows || '<div class="db-card text-sm text-gray-400">No calendar items yet. Book a session, join a group, or add a manual event.</div>'}
            </div>
        `;
    }

    function openCalendarEditor(eventId) {
        const event = state.calendarEvents.find((item) => String(item._id) === String(eventId));
        const parts = getLocalDateParts(event?.scheduledAt || new Date(Date.now() + 86400000));
        const typeLocked = event && event.sourceType !== 'manual';
        const isExisting = Boolean(event);

        openModal(isExisting ? 'Edit calendar item' : 'Add calendar item', `
            <form id="calendar-editor-form" class="space-y-4">
                <div>
                    <label class="text-xs text-gray-400 block mb-2">Title</label>
                    <input id="calendar-editor-title" class="db-input" value="${escapeHtml(event?.title || '')}" required>
                </div>
                <div>
                    <label class="text-xs text-gray-400 block mb-2">Type</label>
                    <select id="calendar-editor-type" class="db-select" ${typeLocked ? 'disabled' : ''}>
                        <option value="private" ${event?.sessionType !== 'group' ? 'selected' : ''}>Private session</option>
                        <option value="group" ${event?.sessionType === 'group' ? 'selected' : ''}>Group session</option>
                    </select>
                    ${typeLocked ? '<p class="text-xs text-gray-500 mt-2">Linked session types are controlled by the original booking or group session.</p>' : ''}
                </div>
                <div class="grid grid-cols-2 gap-4">
                    <div>
                        <label class="text-xs text-gray-400 block mb-2">Date</label>
                        <input id="calendar-editor-date" type="date" class="db-input" value="${escapeHtml(parts.date)}" required>
                    </div>
                    <div>
                        <label class="text-xs text-gray-400 block mb-2">Time</label>
                        <input id="calendar-editor-time" type="time" class="db-input" value="${escapeHtml(parts.time)}" required>
                    </div>
                </div>
                <div>
                    <label class="text-xs text-gray-400 block mb-2">Duration (minutes)</label>
                    <input id="calendar-editor-duration" type="number" min="15" max="480" class="db-input" value="${Number(event?.durationMinutes || 45)}">
                </div>
                <div>
                    <label class="text-xs text-gray-400 block mb-2">Notes</label>
                    <textarea id="calendar-editor-notes" rows="4" class="db-textarea">${escapeHtml(event?.notes || '')}</textarea>
                </div>
                <div class="flex gap-3 justify-end">
                    <button type="button" class="db-button-secondary" onclick="AbroadlyDashboard.closeModal()">Cancel</button>
                    <button type="submit" class="btn-gold rounded-xl px-5 py-3 text-sm font-bold">${isExisting ? 'Save changes' : 'Create session'}</button>
                </div>
            </form>
        `);

        $('#calendar-editor-form')?.addEventListener('submit', async function (submitEvent) {
            submitEvent.preventDefault();
            const payload = {
                title: $('#calendar-editor-title')?.value.trim() || '',
                sessionType: $('#calendar-editor-type')?.value || 'private',
                date: $('#calendar-editor-date')?.value,
                time: $('#calendar-editor-time')?.value,
                durationMinutes: Number($('#calendar-editor-duration')?.value || 45),
                notes: $('#calendar-editor-notes')?.value.trim() || ''
            };

            try {
                if (isExisting) {
                    await api(`/api/calendar/events/${event._id}`, {
                        method: 'PUT',
                        body: payload
                    });
                    notify('Calendar item updated.', 'check-circle');
                } else {
                    await api('/api/calendar/events', {
                        method: 'POST',
                        body: payload
                    });
                    notify('Calendar item created.', 'check-circle');
                }
                closeModal();
                await loadCalendar();
                await loadBookings();
            } catch (error) {
                notify(error.message, 'alert-circle');
            }
        });
    }

    async function performCalendarDeletion(eventId) {
        try {
            closeModal();
            await api(`/api/calendar/events/${eventId}`, { method: 'DELETE' });
            notify('Calendar updated.', 'check-circle');
            await Promise.all([loadCalendar(), loadBookings(), loadPublicGroupSessions(), loadMentorGroupSessions()]);
        } catch (error) {
            notify(error.message, 'alert-circle');
        }
    }

    async function deleteCalendarEvent(eventId) {
        const event = state.calendarEvents.find((item) => String(item._id) === String(eventId));
        if (!event) return;
        openModal('Delete session', `
            <div class="space-y-4">
                <p class="text-sm text-gray-300 leading-relaxed">هل تريد حذف هذه الجلسة؟</p>
                <div class="db-card-soft">
                    <div class="text-white font-semibold">${escapeHtml(event.title || 'Session')}</div>
                    <div class="text-sm text-gray-400 mt-2">${escapeHtml(formatDateTime(event.scheduledAt))}</div>
                </div>
                <div class="flex justify-end gap-3">
                    <button type="button" class="db-button-secondary" onclick="AbroadlyDashboard.closeModal()">Cancel</button>
                    <button type="button" class="db-button-danger" onclick="AbroadlyDashboard.confirmCalendarDeletion('${escapeHtml(eventId)}')">Delete now</button>
                </div>
            </div>
        `);
    }

    async function loadMentors(search = '') {
        const container = $('#dashboard-mentors-grid');
        if (!container) return;
        container.innerHTML = `
            <div class="col-span-full text-center py-10 text-gray-400">
                <div class="animate-spin inline-block w-8 h-8 border-[3px] border-current border-t-transparent text-[#F5C97A] rounded-full" role="status" aria-label="loading"></div>
                <p class="mt-4">Loading mentors from the database...</p>
            </div>
        `;

        try {
            const url = new URL('/api/mentors', window.location.origin);
            if (search) url.searchParams.set('search', search);
            state.mentors = await api(url.toString(), { headers: {} });

            if (!state.mentors.length) {
                container.innerHTML = '<div class="col-span-full db-card text-center text-sm text-gray-400">No mentors matched your search.</div>';
                return;
            }

            container.innerHTML = state.mentors.map((mentor) => {
                const languages = mentor.languages?.length ? mentor.languages.join(', ') : (mentor.spokenLanguage || 'Not set');
                const pricing = mentor.sessionPricing || {};
                const priceLabel = Number(pricing.amountUSD || 0) > 0
                    ? `$${Number(pricing.amountUSD).toFixed(2)} / ${Number(pricing.durationMinutes || 60)} min`
                    : formatMoney(mentor.hourlyRate || pricing.amountDZD || 0);
                const priceHint = Number(pricing.amountDZD || mentor.hourlyRate || 0) > 0 && Number(pricing.amountUSD || 0) > 0
                    ? `${formatMoney(pricing.amountDZD || mentor.hourlyRate || 0)} charged to the wallet`
                    : '';
                const button = isMentor
                    ? `<a href="mentors.html" class="btn-gold rounded-xl px-4 py-3 text-sm font-bold inline-flex items-center justify-center">Open mentors page</a>`
                    : `<button type="button" class="btn-gold rounded-xl px-4 py-3 text-sm font-bold" onclick="AbroadlyDashboard.bookMentorSession('${escapeHtml(mentor._id)}')">Book session</button>`;
                return `
                    <div class="mentor-card bg-[#131A2A] border border-white/10 rounded-2xl overflow-hidden">
                        <div class="h-28 bg-gradient-to-r from-[#1A233A] to-[#0B0F19]"></div>
                        <div class="px-5 pb-5 -mt-10 relative">
                            <img src="${escapeHtml(getAvatar(mentor))}" alt="${escapeHtml(mentor.name)}" class="w-20 h-20 rounded-2xl border-4 border-[#131A2A] object-cover">
                            <div class="mt-4">
                                <div class="flex items-center justify-between gap-3 mb-1">
                                    <h3 class="text-white font-bold text-lg">${escapeHtml(mentor.name)}</h3>
                                    <span class="db-badge db-badge-private">${escapeHtml(priceLabel)}</span>
                                </div>
                                <p class="text-sm text-[#F5C97A] font-medium mb-3">${escapeHtml(mentor.specialty || 'General guidance')}</p>
                                <div class="space-y-2 text-sm text-gray-300">
                                    <div><span class="text-gray-500">Country:</span> ${escapeHtml(mentor.country || 'Not set')}</div>
                                    <div><span class="text-gray-500">Language:</span> ${escapeHtml(languages)}</div>
                                    <div><span class="text-gray-500">Availability:</span> ${escapeHtml(mentor.availabilitySummary || 'Not set')}</div>
                                    ${priceHint ? `<div><span class="text-gray-500">Wallet charge:</span> ${escapeHtml(priceHint)}</div>` : ''}
                                </div>
                                <div class="mt-4">${button}</div>
                            </div>
                        </div>
                    </div>
                `;
            }).join('');
            if (window.lucide) window.lucide.createIcons();
        } catch (error) {
            container.innerHTML = `<div class="col-span-full db-card text-red-300 text-center">${escapeHtml(error.message)}</div>`;
        }
    }

    function openBookingModalForMentor(mentorId) {
        const mentor = state.mentors.find((item) => String(item._id) === String(mentorId));
        if (!mentor) {
            notify('Mentor details not loaded yet.', 'alert-circle');
            return;
        }

        const tomorrow = new Date(Date.now() + 86400000);
        const parts = getLocalDateParts(tomorrow);
        const pricing = mentor.sessionPricing || {};
        const sessionPriceLabel = Number(pricing.amountUSD || 0) > 0
            ? `$${Number(pricing.amountUSD).toFixed(2)} / ${Number(pricing.durationMinutes || 60)} min`
            : formatMoney(mentor.hourlyRate || pricing.amountDZD || 0);
        openModal(`Book ${mentor.name}`, `
            <form id="booking-flow-form" class="space-y-4">
                <div class="db-card-soft">
                    <div class="flex items-center justify-between gap-3">
                        <div>
                            <div class="text-white font-bold">${escapeHtml(mentor.name)}</div>
                            <div class="text-sm text-gray-400">${escapeHtml(mentor.specialty || 'General guidance')}</div>
                        </div>
                        <div class="db-badge db-badge-private">${escapeHtml(sessionPriceLabel)}</div>
                    </div>
                </div>
                <div>
                    <label class="text-xs text-gray-400 block mb-2">Session title</label>
                    <input id="booking-title" class="db-input" value="${escapeHtml(`Session with ${mentor.name}`)}" required>
                </div>
                <div class="grid grid-cols-2 gap-4">
                    <div>
                        <label class="text-xs text-gray-400 block mb-2">Date</label>
                        <input id="booking-date" type="date" class="db-input" value="${escapeHtml(parts.date)}" required>
                    </div>
                    <div>
                        <label class="text-xs text-gray-400 block mb-2">Time</label>
                        <input id="booking-time" type="time" class="db-input" value="${escapeHtml(parts.time)}" required>
                    </div>
                </div>
                <div class="grid grid-cols-2 gap-4">
                    <div>
                        <label class="text-xs text-gray-400 block mb-2">Duration</label>
                        <select id="booking-duration" class="db-select">
                            <option value="30" ${Number(pricing.durationMinutes || 45) === 30 ? 'selected' : ''}>30 minutes</option>
                            <option value="45" ${Number(pricing.durationMinutes || 45) === 45 ? 'selected' : ''}>45 minutes</option>
                            <option value="60" ${Number(pricing.durationMinutes || 45) === 60 ? 'selected' : ''}>60 minutes</option>
                        </select>
                    </div>
                    <div>
                        <label class="text-xs text-gray-400 block mb-2">Meeting mode</label>
                        <select id="booking-mode" class="db-select">
                            <option value="video" selected>Video</option>
                            <option value="audio">Audio</option>
                        </select>
                    </div>
                </div>
                <div>
                    <label class="text-xs text-gray-400 block mb-2">Notes</label>
                    <textarea id="booking-notes" rows="4" class="db-textarea" placeholder="Tell the mentor what you need help with."></textarea>
                </div>
                <div class="flex gap-3 justify-end">
                    <button type="button" class="db-button-secondary" onclick="AbroadlyDashboard.closeModal()">Cancel</button>
                    <button type="submit" class="btn-gold rounded-xl px-5 py-3 text-sm font-bold">Confirm booking</button>
                </div>
            </form>
        `);

        $('#booking-flow-form')?.addEventListener('submit', async function (event) {
            event.preventDefault();
            try {
                await api('/api/user/book', {
                    method: 'POST',
                    body: {
                        mentorId: mentor._id,
                        title: $('#booking-title')?.value.trim() || `Session with ${mentor.name}`,
                        goalType: mentor.specialty || 'General Guidance',
                        meetingMode: $('#booking-mode')?.value || 'video',
                        date: $('#booking-date')?.value,
                        time: $('#booking-time')?.value,
                        durationMinutes: Number($('#booking-duration')?.value || 45),
                        notes: $('#booking-notes')?.value.trim() || ''
                    }
                });
                closeModal();
                notify('Session booked successfully and saved to the database.', 'check-circle');
                await Promise.all([loadBookings(), loadCalendar(), loadWalletAndEarnings()]);
                showPage('bookings');
                switchBookingTab('pending');
            } catch (error) {
                notify(error.message, 'alert-circle');
            }
        });
    }

    function renderBookingCard(booking) {
        const otherUser = isMentor ? booking.student : booking.mentor;
        const otherName = otherUser?.name || (isMentor ? 'Student' : 'Mentor');
        const otherAvatar = getAvatar(otherUser);
        const status = booking.status || 'pending';
        const statusClassMap = {
            pending: 'db-badge db-badge-private',
            accepted: 'db-badge db-badge-group',
            waitlist: 'db-badge db-badge-source',
            completed: 'db-badge db-badge-source',
            rejected: 'db-badge db-badge-source',
            cancelled: 'db-badge db-badge-source'
        };

        let actions = `
            <button type="button" class="db-button-secondary" onclick="AbroadlyDashboard.openConversationFromBooking('${escapeHtml(otherUser?._id || '')}', '${escapeHtml(otherName)}')">Message</button>
        `;

        if (isMentor && status === 'pending') {
            actions = `
                <button type="button" class="btn-gold rounded-xl px-4 py-3 text-sm font-bold" onclick="AbroadlyDashboard.updateBookingStatus('${escapeHtml(booking._id)}', 'accepted')">Accept</button>
                <button type="button" class="db-button-secondary" onclick="AbroadlyDashboard.updateBookingStatus('${escapeHtml(booking._id)}', 'waitlist')">Waitlist</button>
                <button type="button" class="db-button-danger" onclick="AbroadlyDashboard.updateBookingStatus('${escapeHtml(booking._id)}', 'rejected')">Reject</button>
            `;
        } else if (isMentor && (status === 'accepted' || status === 'waitlist')) {
            actions = `
                <button type="button" class="db-button-secondary" onclick="AbroadlyDashboard.openBookingEditor('${escapeHtml(booking._id)}')">Edit</button>
                <button type="button" class="btn-gold rounded-xl px-4 py-3 text-sm font-bold" onclick="AbroadlyDashboard.updateBookingStatus('${escapeHtml(booking._id)}', 'completed')">Mark complete</button>
                <button type="button" class="db-button-danger" onclick="AbroadlyDashboard.updateBookingStatus('${escapeHtml(booking._id)}', 'cancelled')">Cancel</button>
            `;
        } else if (!isMentor && ['pending', 'accepted', 'waitlist'].includes(status)) {
            actions = `
                <button type="button" class="db-button-secondary" onclick="AbroadlyDashboard.openBookingEditor('${escapeHtml(booking._id)}')">Edit</button>
                <button type="button" class="db-button-danger" onclick="AbroadlyDashboard.updateBookingStatus('${escapeHtml(booking._id)}', 'cancelled')">Cancel</button>
                <button type="button" class="db-button-secondary" onclick="AbroadlyDashboard.openConversationFromBooking('${escapeHtml(otherUser?._id || '')}', '${escapeHtml(otherName)}')">Message</button>
            `;
        }

        return `
            <div class="db-card">
                <div class="flex flex-wrap items-start justify-between gap-4">
                    <div class="flex items-start gap-4 min-w-0">
                        <img src="${escapeHtml(otherAvatar)}" alt="${escapeHtml(otherName)}" class="w-14 h-14 rounded-2xl object-cover border border-white/10">
                        <div class="min-w-0">
                            <div class="flex flex-wrap items-center gap-2 mb-2">
                                <h3 class="text-white font-bold text-lg">${escapeHtml(booking.title || 'Session')}</h3>
                                <span class="${statusClassMap[status] || 'db-badge db-badge-source'}">${escapeHtml(status)}</span>
                            </div>
                            <div class="text-sm text-gray-300">With ${escapeHtml(otherName)}</div>
                            <div class="text-sm text-gray-400 mt-1">${escapeHtml(formatDateTime(booking.scheduledAt))}</div>
                            <div class="text-sm text-gray-500 mt-1">${Number(booking.durationMinutes || 45)} minutes</div>
                        </div>
                    </div>
                    <div class="flex flex-wrap gap-2">${actions}</div>
                </div>
            </div>
        `;
    }

    async function loadBookings() {
        try {
            const payload = await api('/api/bookings/me');
            state.bookings = payload || {};
            ['upcoming', 'pending', 'waitlist', 'history'].forEach((tab) => {
                const container = $(`#booking-content-${tab}`);
                if (!container) return;
                const list = Array.isArray(state.bookings[tab]) ? state.bookings[tab] : [];
                if (!list.length) {
                    container.innerHTML = `<div class="db-card text-sm text-gray-400">No ${tab} bookings yet.</div>`;
                    return;
                }
                container.innerHTML = `<div class="space-y-4">${list.map(renderBookingCard).join('')}</div>`;
            });
            switchBookingTab(state.bookingTab || 'upcoming');
        } catch (error) {
            const current = $(`#booking-content-${state.bookingTab || 'upcoming'}`);
            if (current) current.innerHTML = `<div class="db-card text-red-300">${escapeHtml(error.message)}</div>`;
        }
    }

    function switchBookingTab(tab) {
        state.bookingTab = tab;
        $$('.booking-content').forEach((element) => element.classList.add('hidden'));
        $$('[id^="booking-tab-"]').forEach((element) => {
            element.classList.remove('tab-active');
            element.classList.add('text-gray-500');
        });
        $(`#booking-content-${tab}`)?.classList.remove('hidden');
        const tabButton = $(`#booking-tab-${tab}`);
        if (tabButton) {
            tabButton.classList.add('tab-active');
            tabButton.classList.remove('text-gray-500');
        }
    }

    function getBookingById(bookingId) {
        const tabs = ['upcoming', 'pending', 'waitlist', 'history'];
        for (const tab of tabs) {
            const found = (state.bookings?.[tab] || []).find((booking) => String(booking._id) === String(bookingId));
            if (found) return found;
        }
        return null;
    }

    function openBookingEditor(bookingId) {
        const booking = getBookingById(bookingId);
        if (!booking) return;
        const parts = getLocalDateParts(booking.scheduledAt || new Date(Date.now() + 86400000));
        openModal('Edit booking', `
            <form id="booking-editor-form" class="space-y-4">
                <div>
                    <label class="text-xs text-gray-400 block mb-2">Title</label>
                    <input id="booking-editor-title" class="db-input" value="${escapeHtml(booking.title || '')}" required>
                </div>
                <div class="grid grid-cols-2 gap-4">
                    <div>
                        <label class="text-xs text-gray-400 block mb-2">Date</label>
                        <input id="booking-editor-date" type="date" class="db-input" value="${escapeHtml(parts.date)}" required>
                    </div>
                    <div>
                        <label class="text-xs text-gray-400 block mb-2">Time</label>
                        <input id="booking-editor-time" type="time" class="db-input" value="${escapeHtml(parts.time)}" required>
                    </div>
                </div>
                <div>
                    <label class="text-xs text-gray-400 block mb-2">Duration (minutes)</label>
                    <input id="booking-editor-duration" type="number" min="15" max="180" class="db-input" value="${Number(booking.durationMinutes || 45)}">
                </div>
                <div class="flex gap-3 justify-end">
                    <button type="button" class="db-button-secondary" onclick="AbroadlyDashboard.closeModal()">Cancel</button>
                    <button type="submit" class="btn-gold rounded-xl px-5 py-3 text-sm font-bold">Save booking</button>
                </div>
            </form>
        `);

        $('#booking-editor-form')?.addEventListener('submit', async function (event) {
            event.preventDefault();
            try {
                await api(`/api/bookings/${booking._id}/details`, {
                    method: 'PUT',
                    body: {
                        title: $('#booking-editor-title')?.value.trim() || booking.title,
                        date: $('#booking-editor-date')?.value,
                        time: $('#booking-editor-time')?.value,
                        durationMinutes: Number($('#booking-editor-duration')?.value || booking.durationMinutes || 45)
                    }
                });
                closeModal();
                notify('Booking updated.', 'check-circle');
                await Promise.all([loadBookings(), loadCalendar()]);
            } catch (error) {
                notify(error.message, 'alert-circle');
            }
        });
    }

    async function updateBookingStatus(bookingId, status) {
        try {
            await api(`/api/bookings/${bookingId}/status`, {
                method: 'PUT',
                body: { status }
            });
            notify('Booking updated.', 'check-circle');
            await Promise.all([loadBookings(), loadCalendar(), loadWalletAndEarnings()]);
        } catch (error) {
            notify(error.message, 'alert-circle');
        }
    }

    async function loadPublicGroupSessions() {
        const container = $('#group-sessions-list');
        if (!container || isMentor) return;

        container.innerHTML = '<div class="db-card text-sm text-gray-400">Loading group sessions...</div>';
        try {
            state.groupSessions = await api('/api/group-sessions', { headers: {} });
            if (!state.groupSessions.length) {
                container.innerHTML = '<div class="db-card text-sm text-gray-400">No group sessions are open right now.</div>';
                return;
            }
            container.innerHTML = state.groupSessions.map((session) => {
                const mentor = session.mentor || {};
                const seatsTaken = Array.isArray(session.participants) ? session.participants.length : 0;
                const full = session.status === 'full' || seatsTaken >= Number(session.maxSpots || 0);
                return `
                    <div class="db-card">
                        <div class="flex flex-wrap items-start justify-between gap-4">
                            <div class="min-w-0">
                                <div class="flex items-center gap-2 mb-2">
                                    <span class="db-badge db-badge-group">Group session</span>
                                    <span class="db-badge db-badge-source">${seatsTaken}/${Number(session.maxSpots || 0)} seats</span>
                                </div>
                                <h3 class="text-white font-bold text-lg">${escapeHtml(session.title || 'Group session')}</h3>
                                <div class="text-sm text-gray-300 mt-2">Host: ${escapeHtml(mentor.name || 'Mentor')}</div>
                                <div class="text-sm text-gray-400 mt-1">${escapeHtml(formatDateTime(session.scheduledAt))}</div>
                            </div>
                            <button type="button" class="${full ? 'db-button-secondary' : 'btn-gold rounded-xl px-4 py-3 text-sm font-bold'}" ${full ? 'disabled' : `onclick="AbroadlyDashboard.joinGroupSession('${escapeHtml(session._id)}')"`}>
                                ${full ? 'Full' : 'Join'}
                            </button>
                        </div>
                    </div>
                `;
            }).join('');
        } catch (error) {
            container.innerHTML = `<div class="db-card text-red-300">${escapeHtml(error.message)}</div>`;
        }
    }

    async function joinGroupSession(sessionId) {
        try {
            await api(`/api/group-sessions/${sessionId}/join`, { method: 'POST' });
            notify('Group session joined successfully.', 'check-circle');
            await Promise.all([loadPublicGroupSessions(), loadCalendar()]);
        } catch (error) {
            notify(error.message, 'alert-circle');
        }
    }

    async function saveMentorHourlyRate() {
        const usdInput = $('#mentor-session-usd');
        const durationInput = $('#mentor-session-duration');
        if (!usdInput || !durationInput) return;

        const amountUSD = Number(usdInput.value || 0);
        const durationMinutes = Number(durationInput.value || 60);
        if (amountUSD <= 0) {
            notify('Enter a valid USD session price.', 'alert-circle');
            return;
        }

        try {
            const payload = await api('/api/mentor/update-price', {
                method: 'PUT',
                body: {
                    amountUSD,
                    durationMinutes
                }
            });
            state.user = payload.user || state.user;
            if (window.AbroadlyAuth?.saveSession && state.user) {
                window.AbroadlyAuth.saveSession(state.token, state.user);
            }
            fillProfileInputs();
            loadMentorSettings();
            notify('Session pricing updated.', 'check-circle');
            await loadMentors($('#search-mentor-name')?.value || '');
        } catch (error) {
            notify(error.message, 'alert-circle');
        }
    }

    async function saveMentorPaymentProfile() {
        try {
            const paymentProfile = {
                payoutMethod: $('#mentor-payout-method')?.value || 'baridimob',
                baridiMobNumber: $('#mentor-baridimob-number')?.value.trim() || '',
                ccpNumber: $('#mentor-ccp-number')?.value.trim() || ''
            };
            const payload = await api('/api/mentor/profile', {
                method: 'PUT',
                body: { paymentProfile }
            });
            state.user = payload.user || state.user;
            if (window.AbroadlyAuth?.saveSession && state.user) {
                window.AbroadlyAuth.saveSession(state.token, state.user);
            }
            notify('Payout profile saved.', 'check-circle');
            loadMentorSettings();
        } catch (error) {
            notify(error.message, 'alert-circle');
        }
    }

    async function mentorCreateGroup(event) {
        if (event) event.preventDefault();
        try {
            await api('/api/mentor/group-sessions', {
                method: 'POST',
                body: {
                    title: $('#g-title')?.value.trim() || '',
                    scheduledAt: new Date(`${$('#g-when')?.value}:00`).toISOString(),
                    maxSpots: Number($('#g-seats')?.value || 8),
                    durationMinutes: Number($('#g-dur')?.value || 60),
                    goalType: 'Group session'
                }
            });
            notify('Group session created.', 'check-circle');
            ['g-title', 'g-when'].forEach((id) => {
                const field = document.getElementById(id);
                if (field) field.value = '';
            });
            await Promise.all([loadMentorGroupSessions(), loadCalendar()]);
        } catch (error) {
            notify(error.message, 'alert-circle');
        }
    }

    async function loadMentorGroupSessions() {
        const container = $('#mentor-group-list');
        if (!container || !isMentor) return;
        container.innerHTML = '<div class="db-card text-sm text-gray-400">Loading group sessions...</div>';
        try {
            state.mentorGroupSessions = await api('/api/mentor/group-sessions');
            if (!state.mentorGroupSessions.length) {
                container.innerHTML = '<div class="db-card text-sm text-gray-400">No published group sessions yet.</div>';
                return;
            }
            container.innerHTML = state.mentorGroupSessions.map((session) => {
                const participantCount = Array.isArray(session.participants) ? session.participants.length : 0;
                return `
                    <div class="db-card">
                        <div class="flex flex-wrap items-start justify-between gap-4">
                            <div>
                                <div class="flex items-center gap-2 mb-2">
                                    <span class="db-badge db-badge-group">Group session</span>
                                    <span class="db-badge db-badge-source">${participantCount}/${Number(session.maxSpots || 0)} seats</span>
                                </div>
                                <h3 class="text-white font-bold">${escapeHtml(session.title || 'Group session')}</h3>
                                <div class="text-sm text-gray-400 mt-1">${escapeHtml(formatDateTime(session.scheduledAt))}</div>
                                <div class="text-sm text-gray-500 mt-1">${Number(session.durationMinutes || 60)} minutes</div>
                            </div>
                            <div class="flex flex-wrap gap-2">
                                <button type="button" class="db-button-secondary" onclick="AbroadlyDashboard.editMentorGroup('${escapeHtml(session._id)}')">Edit</button>
                                <button type="button" class="db-button-danger" onclick="AbroadlyDashboard.deleteMentorGroup('${escapeHtml(session._id)}')">Cancel</button>
                            </div>
                        </div>
                    </div>
                `;
            }).join('');
        } catch (error) {
            container.innerHTML = `<div class="db-card text-red-300">${escapeHtml(error.message)}</div>`;
        }
    }

    function editMentorGroup(sessionId) {
        const session = state.mentorGroupSessions.find((item) => String(item._id) === String(sessionId));
        if (!session) return;
        const parts = getLocalDateParts(session.scheduledAt);
        openModal('Edit group session', `
            <form id="mentor-group-editor-form" class="space-y-4">
                <div>
                    <label class="text-xs text-gray-400 block mb-2">Title</label>
                    <input id="mentor-group-editor-title" class="db-input" value="${escapeHtml(session.title || '')}" required>
                </div>
                <div class="grid grid-cols-2 gap-4">
                    <div>
                        <label class="text-xs text-gray-400 block mb-2">Date</label>
                        <input id="mentor-group-editor-date" type="date" class="db-input" value="${escapeHtml(parts.date)}" required>
                    </div>
                    <div>
                        <label class="text-xs text-gray-400 block mb-2">Time</label>
                        <input id="mentor-group-editor-time" type="time" class="db-input" value="${escapeHtml(parts.time)}" required>
                    </div>
                </div>
                <div class="grid grid-cols-2 gap-4">
                    <div>
                        <label class="text-xs text-gray-400 block mb-2">Seats</label>
                        <input id="mentor-group-editor-seats" type="number" min="2" max="50" class="db-input" value="${Number(session.maxSpots || 8)}">
                    </div>
                    <div>
                        <label class="text-xs text-gray-400 block mb-2">Duration</label>
                        <input id="mentor-group-editor-duration" type="number" min="15" max="180" class="db-input" value="${Number(session.durationMinutes || 60)}">
                    </div>
                </div>
                <div class="flex gap-3 justify-end">
                    <button type="button" class="db-button-secondary" onclick="AbroadlyDashboard.closeModal()">Cancel</button>
                    <button type="submit" class="btn-gold rounded-xl px-5 py-3 text-sm font-bold">Save group session</button>
                </div>
            </form>
        `);

        $('#mentor-group-editor-form')?.addEventListener('submit', async function (event) {
            event.preventDefault();
            try {
                await api(`/api/mentor/group-sessions/${session._id}`, {
                    method: 'PUT',
                    body: {
                        title: $('#mentor-group-editor-title')?.value.trim() || session.title,
                        date: $('#mentor-group-editor-date')?.value,
                        time: $('#mentor-group-editor-time')?.value,
                        maxSpots: Number($('#mentor-group-editor-seats')?.value || session.maxSpots || 8),
                        durationMinutes: Number($('#mentor-group-editor-duration')?.value || session.durationMinutes || 60)
                    }
                });
                closeModal();
                notify('Group session updated.', 'check-circle');
                await Promise.all([loadMentorGroupSessions(), loadCalendar(), loadPublicGroupSessions()]);
            } catch (error) {
                notify(error.message, 'alert-circle');
            }
        });
    }

    async function deleteMentorGroup(sessionId) {
        if (!window.confirm('Cancel this group session?')) return;
        try {
            await api(`/api/mentor/group-sessions/${sessionId}`, { method: 'DELETE' });
            notify('Group session cancelled.', 'check-circle');
            await Promise.all([loadMentorGroupSessions(), loadCalendar(), loadPublicGroupSessions()]);
        } catch (error) {
            notify(error.message, 'alert-circle');
        }
    }

    async function loadWalletAndEarnings() {
        try {
            const summary = await api('/api/finance/summary');
            state.financeSummary = summary;
            state.user = summary?.user || state.user;
            if (window.AbroadlyAuth?.saveSession && state.user) {
                window.AbroadlyAuth.saveSession(state.token, state.user);
            }
            updateSidebar();
            fillProfileInputs();
            if (isMentor) {
                renderMentorEarnings(summary);
            } else {
                renderStudentWallet(summary);
            }
        } catch (error) {
            console.error(error);
        }
    }

    function renderStudentWallet(summary) {
        const page = $('#page-earnings');
        if (!page) return;

        const user = summary?.user || state.user || {};
        const payments = Array.isArray(summary?.payments) ? summary.payments : [];
        const topupsTotal = payments
            .filter((payment) => payment.type === 'wallet_topup' && payment.status === 'completed')
            .reduce((sum, payment) => sum + Number(payment.amountDZD || 0), 0);
        const spendingTotal = payments
            .filter((payment) => ['booking_escrow', 'call_payment'].includes(payment.type))
            .reduce((sum, payment) => sum + Number(payment.amountDZD || 0), 0);
        const exchangeRate = summary?.exchangeRate?.rate
            ? `1 USD = ${Number(summary.exchangeRate.rate).toLocaleString('fr-DZ', { maximumFractionDigits: 2 })} DZD`
            : 'Live USD/DZD rate unavailable right now';

        const paymentRows = payments.length ? payments.map((payment) => {
            const statusColor = payment.status === 'completed' || payment.status === 'released'
                ? 'text-green-400'
                : payment.status === 'escrow_hold'
                    ? 'text-yellow-400'
                    : 'text-gray-400';
            const direction = payment.type === 'wallet_topup' ? '+' : '-';
            return `
                <tr class="border-b border-white/5">
                    <td class="px-4 py-4 text-gray-400">${escapeHtml(formatDateTime(payment.createdAt))}</td>
                    <td class="px-4 py-4 text-white">${escapeHtml(payment.reference || payment.type)}</td>
                    <td class="px-4 py-4 text-gray-300">${escapeHtml(String(payment.method || 'manual').toUpperCase())}</td>
                    <td class="px-4 py-4 font-semibold ${payment.type === 'wallet_topup' ? 'text-green-400' : 'text-red-300'}">${direction}${escapeHtml(formatMoney(payment.amountDZD || 0))}</td>
                    <td class="px-4 py-4 ${statusColor} capitalize">${escapeHtml(payment.status || 'pending')}</td>
                </tr>
            `;
        }).join('') : '<tr><td colspan="5" class="px-4 py-8 text-center text-gray-500">No payment activity yet.</td></tr>';

        page.innerHTML = `
            <div class="flex flex-wrap items-center justify-between gap-4 mb-6">
                <div>
                    <h1 class="text-2xl font-bold text-white mb-1">Wallet and payments</h1>
                    <p class="text-sm text-gray-400">Every value on this page is loaded live from your database profile and payment ledger.</p>
                </div>
                <button type="button" class="btn-gold rounded-xl px-5 py-3 text-sm font-bold" onclick="AbroadlyDashboard.openTopupModal()">Add funds</button>
            </div>
            <div class="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-8">
                <div class="lg:col-span-2 db-card">
                    <div class="text-sm text-gray-400 mb-2">Current balance</div>
                    <div class="text-5xl font-bold text-white mb-3">${escapeHtml(formatMoney(user.walletBalance || 0))}</div>
                    <div class="text-sm text-gray-500">${escapeHtml(exchangeRate)}</div>
                </div>
                <div class="db-card">
                    <div class="text-sm text-gray-400 mb-2">Total top-ups</div>
                    <div class="text-3xl font-bold text-white mb-4">${escapeHtml(formatMoney(topupsTotal))}</div>
                    <div class="text-sm text-gray-500">Approved wallet funding records.</div>
                </div>
                <div class="db-card">
                    <div class="text-sm text-gray-400 mb-2">Total session spending</div>
                    <div class="text-3xl font-bold text-white mb-4">${escapeHtml(formatMoney(spendingTotal))}</div>
                    <div class="text-sm text-gray-500">Bookings and live-call charges.</div>
                </div>
                <div class="db-card">
                    <div class="text-sm text-gray-400 mb-2">Preferred top-up method</div>
                    <div class="text-2xl font-bold text-white mb-4">${escapeHtml(String(user.paymentProfile?.preferredTopupMethod || 'baridimob').toUpperCase())}</div>
                    <div class="text-sm text-gray-500">BaridiMob and CCP top-ups require a real transfer reference.</div>
                </div>
            </div>
            <div class="db-card overflow-x-auto">
                <div class="flex items-center justify-between gap-4 mb-4">
                    <div>
                        <h2 class="text-lg font-bold text-white">Payment history</h2>
                        <p class="text-sm text-gray-500">Top-ups, bookings, and call transactions.</p>
                    </div>
                    <span class="text-sm text-gray-500">${payments.length} records</span>
                </div>
                <table class="w-full text-sm">
                    <thead class="text-left text-gray-500">
                        <tr>
                            <th class="px-4 py-3">Date</th>
                            <th class="px-4 py-3">Reference</th>
                            <th class="px-4 py-3">Method</th>
                            <th class="px-4 py-3">Amount</th>
                            <th class="px-4 py-3">Status</th>
                        </tr>
                    </thead>
                    <tbody>${paymentRows}</tbody>
                </table>
            </div>
        `;
    }

    function renderMentorEarnings(summary) {
        const page = $('#page-earnings');
        if (!page) return;
        const user = summary?.user || state.user || {};
        const payments = Array.isArray(summary?.payments) ? summary.payments : [];
        const recentRows = payments.length ? payments.map((payment) => `
            <tr class="border-b border-white/5">
                <td class="px-4 py-4 text-gray-400">${escapeHtml(formatDateTime(payment.createdAt))}</td>
                <td class="px-4 py-4 text-white">${escapeHtml(payment.booking?.title || payment.reference || payment.type)}</td>
                <td class="px-4 py-4 ${payment.status === 'released' || payment.status === 'completed' ? 'text-green-400' : payment.status === 'escrow_hold' ? 'text-yellow-400' : 'text-gray-400'} font-semibold">${escapeHtml(formatMoney(payment.mentorNetAmountDZD || payment.amountDZD || 0))}</td>
                <td class="px-4 py-4 text-gray-400 capitalize">${escapeHtml(payment.status || 'pending')}</td>
            </tr>
        `).join('') : '<tr><td colspan="4" class="px-4 py-8 text-center text-gray-500">No payment activity yet.</td></tr>';

        page.innerHTML = `
            <div class="flex flex-wrap items-center justify-between gap-4 mb-6">
                <div>
                    <h1 class="text-2xl font-bold text-white mb-1">Earnings and wallet</h1>
                    <p class="text-sm text-gray-400">All values below are computed from released and pending payment records in the database.</p>
                </div>
            </div>
            <div class="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-8">
                <div class="lg:col-span-2 db-card">
                    <div class="text-sm text-gray-400 mb-2">Available balance</div>
                    <div class="text-5xl font-bold text-white mb-3">${escapeHtml(formatMoney(user.walletBalance || 0))}</div>
                    <div class="text-sm text-gray-500">This reflects your current wallet balance.</div>
                </div>
                <div class="db-card">
                    <div class="text-sm text-gray-400 mb-2">Total income</div>
                    <div class="text-3xl font-bold text-white mb-4">${escapeHtml(formatMoney(summary?.metrics?.totalIncomeDZD || 0))}</div>
                    <div class="text-sm text-gray-500">Released to your mentor balance.</div>
                </div>
                <div class="db-card">
                    <div class="text-sm text-gray-400 mb-2">Session revenue</div>
                    <div class="text-3xl font-bold text-white mb-4">${escapeHtml(formatMoney(summary?.metrics?.sessionsRevenueDZD || 0))}</div>
                    <div class="text-sm text-gray-500">Private sessions and call payments only.</div>
                </div>
                <div class="db-card">
                    <div class="text-sm text-gray-400 mb-2">Pending clearance</div>
                    <div class="text-3xl font-bold text-white mb-4">${escapeHtml(formatMoney(summary?.metrics?.pendingClearanceDZD || 0))}</div>
                    <div class="text-sm text-gray-500">Escrow funds waiting for release.</div>
                </div>
            </div>
            <div class="db-card overflow-x-auto">
                <div class="flex items-center justify-between gap-4 mb-4">
                    <div>
                        <h2 class="text-lg font-bold text-white">Revenue timeline</h2>
                        <p class="text-sm text-gray-500">Each row comes directly from a payment record.</p>
                    </div>
                    <span class="text-sm text-gray-500">${payments.length} records</span>
                </div>
                <table class="w-full text-sm">
                    <thead class="text-left text-gray-500">
                        <tr>
                            <th class="px-4 py-3">Date</th>
                            <th class="px-4 py-3">Source</th>
                            <th class="px-4 py-3">Amount</th>
                            <th class="px-4 py-3">Status</th>
                        </tr>
                    </thead>
                    <tbody>${recentRows}</tbody>
                </table>
            </div>
        `;
    }

    function openTopupModal() {
        if ($('#topup-method') && state.user?.paymentProfile?.preferredTopupMethod) {
            $('#topup-method').value = state.user.paymentProfile.preferredTopupMethod;
        }
        updateTopupReferenceField();
        $('#topup-modal')?.classList.remove('hidden');
    }

    function closeTopupModal() {
        $('#topup-modal')?.classList.add('hidden');
    }

    function closeCallPaymentModal() {
        $('#pay-call-modal')?.classList.add('hidden');
    }

    function updateTopupReferenceField() {
        const method = $('#topup-method')?.value || 'baridimob';
        const input = $('#topup-transaction-id');
        if (!input) return;
        if (method === 'card') {
            input.value = '';
            input.disabled = true;
            input.placeholder = 'Reference is generated automatically after card checkout';
            return;
        }
        input.disabled = false;
        input.placeholder = method === 'baridimob'
            ? 'BaridiMob transaction reference'
            : method === 'ccp'
                ? 'CCP payment reference'
                : 'Payment transaction reference';
    }

    async function processTopup(event) {
        if (event) event.preventDefault();
        const amount = Number($('#topup-amount')?.value || 0);
        const method = $('#topup-method')?.value || 'baridimob';
        const providerTransactionId = $('#topup-transaction-id')?.value.trim() || '';

        if (amount <= 0) {
            notify('Please enter a valid top-up amount.', 'alert-circle');
            return;
        }

        try {
            if (method === 'card') {
                const checkout = await api('/api/payments/stripe/create-checkout-session', {
                    method: 'POST',
                    body: { amount }
                });
                if (!checkout?.checkoutUrl) {
                    throw new Error('Unable to start card checkout.');
                }
                window.location.href = checkout.checkoutUrl;
                return;
            }

            if (!providerTransactionId) {
                notify('Enter the real payment reference for this transfer.', 'alert-circle');
                return;
            }

            await api('/api/user/wallet/add', {
                method: 'POST',
                body: {
                    amount,
                    method,
                    provider: 'manual_reference',
                    providerTransactionId
                }
            });
            await api('/api/user/profile', {
                method: 'PUT',
                body: {
                    paymentProfile: {
                        ...(state.user?.paymentProfile || {}),
                        preferredTopupMethod: method
                    }
                }
            }).catch(() => null);
            closeTopupModal();
            notify('Wallet funded successfully.', 'check-circle');
            await loadWalletAndEarnings();
        } catch (error) {
            notify(error.message, 'alert-circle');
        }
    }

    async function findMentorById(mentorId) {
        const existing = state.mentors.find((mentor) => String(mentor._id) === String(mentorId));
        if (existing) return existing;
        const mentors = await api('/api/mentors', { headers: {} });
        state.mentors = Array.isArray(mentors) ? mentors : [];
        return state.mentors.find((mentor) => String(mentor._id) === String(mentorId)) || null;
    }

    async function requestCallPayment(type = 'video') {
        if (!state.currentChatUserId) {
            notify('Select a conversation first.', 'alert-circle');
            return;
        }

        state.pendingCallType = type;
        const mentor = await findMentorById(state.currentChatUserId);
        if (!mentor) {
            notify('Could not load mentor pricing.', 'alert-circle');
            return;
        }

        const pricing = mentor.sessionPricing || {};
        const amountDZD = Number(pricing.amountDZD || mentor.hourlyRate || 0);
        const amountUSD = Number(pricing.amountUSD || 0);
        if (amountDZD <= 0) {
            notify('This mentor has not set a session price yet.', 'alert-circle');
            return;
        }
        $('#modal-mentor-price') && ($('#modal-mentor-price').textContent = amountUSD > 0
            ? `$${amountUSD.toFixed(2)} / ${Number(pricing.durationMinutes || 60)} min`
            : formatMoney(amountDZD));

        $('#modal-wallet-warning')?.classList.toggle('hidden', Number(state.user?.walletBalance || 0) >= amountDZD);
        $('#pay-call-modal')?.classList.remove('hidden');
    }

    async function processCallPaymentFor(type = 'video') {
        state.pendingCallType = type;
        if (!state.currentChatUserId) {
            notify('Select a mentor first.', 'alert-circle');
            return;
        }

        try {
            const payload = await api('/api/user/pay-call', {
                method: 'POST',
                body: { mentorId: state.currentChatUserId }
            });
            closeCallPaymentModal();
            notify('Payment successful. Starting the session.', 'check-circle');
            await loadWalletAndEarnings();
            if (typeof window.startCall === 'function') {
                window.startCall(state.pendingCallType || type);
            }
        } catch (error) {
            notify(error.message, 'alert-circle');
            if ((error.message || '').toLowerCase().includes('insufficient')) {
                closeCallPaymentModal();
                openTopupModal();
            }
        }
    }

    async function handleStripeReturnIfNeeded() {
        const params = new URLSearchParams(window.location.search);
        const sessionId = params.get('session_id');
        if (!sessionId || params.get('payment_success') !== '1') return;

        try {
            const payload = await api(`/api/payments/stripe/confirm-session/${encodeURIComponent(sessionId)}`);
            if (payload?.status === 'paid') {
                notify('Card payment confirmed and wallet updated.', 'check-circle');
                await loadWalletAndEarnings();
            }
        } catch (error) {
            notify(error.message, 'alert-circle');
        } finally {
            window.history.replaceState({}, document.title, `${window.location.origin}${window.location.pathname}`);
        }
    }

    function renderConversations(targetSelector, compact = false) {
        const container = $(targetSelector);
        if (!container) return;
        if (!state.conversations.length) {
            container.innerHTML = '<div class="db-empty-state">No conversations yet.</div>';
            return;
        }
        container.innerHTML = state.conversations.map((contact) => {
            const active = String(contact._id) === String(state.currentChatUserId) ? 'active' : '';
            const avatar = getAvatar(contact);
            const displayName = getChatDisplayName(contact);
            const roleCode = getChatRoleCode(contact);
            const preview = contact.lastMessage
                ? truncateText(contact.lastMessage, compact ? 56 : 92)
                : (contact.role === 'mentor' ? 'Start your conversation with this mentor.' : 'Open the thread to reply.');
            return `
                <button type="button" class="db-conversation-item ${active}" onclick="AbroadlyDashboard.openConversation('${escapeHtml(contact._id)}')">
                    <img src="${escapeHtml(avatar)}" alt="${escapeHtml(contact.name || 'User')}" class="w-10 h-10 rounded-full object-cover border border-white/10">
                    <div class="min-w-0 ${compact ? '' : 'flex-1'}">
                        <div class="db-conversation-meta">
                            <span class="db-conversation-role">${escapeHtml(roleCode)}</span>
                            <div class="text-sm font-semibold text-white truncate">${escapeHtml(displayName)}</div>
                            ${contact.unreadCount ? `<span class="db-unread-pill">${contact.unreadCount > 9 ? '9+' : contact.unreadCount}</span>` : ''}
                        </div>
                        <div class="db-conversation-preview truncate">${escapeHtml(preview)}</div>
                    </div>
                </button>
            `;
        }).join('');
    }

    function renderThreadMessages() {
        const fullContainer = $('#chat-messages-container');
        const miniContainer = $('#mini-chat-messages');
        const placeholders = !state.currentChatUserId
            ? '<div class="db-empty-state">Select a conversation to start messaging.</div>'
            : '<div class="db-empty-state">No messages yet.</div>';

        const html = state.threadMessages.length ? state.threadMessages.map((message) => {
            const mine = String(message.sender) === String(state.user?._id);
            const senderUser = mine ? state.user : state.currentChatUser;
            return `
                <div class="flex ${mine ? 'justify-end' : 'justify-start'}">
                    <div>
                        <div class="db-message-line ${mine ? 'justify-end text-[#F5C97A]' : 'text-gray-400'}">
                            <span class="db-message-sender">${escapeHtml(getChatRoleCode(senderUser))}</span>
                            <span>${escapeHtml(getChatDisplayName(senderUser))}</span>
                        </div>
                        <div class="db-message-bubble ${mine ? 'db-message-me' : 'db-message-them'}">${escapeHtml(message.content || '')}</div>
                        <div class="text-[11px] text-gray-500 mt-1 ${mine ? 'text-right' : ''}">${escapeHtml(formatRelativeTime(message.timestamp))}</div>
                    </div>
                </div>
            `;
        }).join('') : placeholders;

        if (fullContainer) fullContainer.innerHTML = html;
        if (miniContainer) miniContainer.innerHTML = html;

        const fullHeader = $('#chat-header');
        const fullName = $('#active-chat-name');
        const fullAvatar = $('#active-chat-avatar');
        const miniHeader = $('#mini-chat-thread-header');

        if (state.currentChatUser) {
            if (fullHeader) fullHeader.classList.remove('hidden');
            if (fullName) fullName.textContent = getChatDisplayLabel(state.currentChatUser);
            if (fullAvatar) fullAvatar.src = getAvatar(state.currentChatUser);
            if (miniHeader) miniHeader.innerHTML = `<div class="font-semibold text-white">${escapeHtml(getChatDisplayLabel(state.currentChatUser))}</div><div class="text-xs text-gray-400 capitalize">${escapeHtml(state.currentChatUser.role === 'mentor' ? 'Mentor account' : 'User account')}</div>`;
        } else {
            if (fullHeader) fullHeader.classList.add('hidden');
            if (miniHeader) miniHeader.textContent = 'Select a conversation';
        }

        if (fullContainer) fullContainer.scrollTop = fullContainer.scrollHeight;
        if (miniContainer) miniContainer.scrollTop = miniContainer.scrollHeight;
    }

    async function loadConversations() {
        try {
            state.conversations = await api('/api/messages/conversations');
            state.conversations.sort((left, right) => {
                if ((right.unreadCount || 0) !== (left.unreadCount || 0)) {
                    return (right.unreadCount || 0) - (left.unreadCount || 0);
                }
                return new Date(right.lastMessageAt || 0) - new Date(left.lastMessageAt || 0);
            });
            renderConversations('#chat-contacts-list');
            renderConversations('#mini-chat-conversations', true);
            if (state.currentChatUserId) {
                const current = state.conversations.find((contact) => String(contact._id) === String(state.currentChatUserId));
                if (current) state.currentChatUser = current;
            }
            renderThreadMessages();
        } catch (error) {
            $('#chat-contacts-list') && ($('#chat-contacts-list').innerHTML = `<div class="p-4 text-red-300 text-sm">${escapeHtml(error.message)}</div>`);
            $('#mini-chat-conversations') && ($('#mini-chat-conversations').innerHTML = `<div class="p-4 text-red-300 text-sm">${escapeHtml(error.message)}</div>`);
        }
    }

    async function openConversation(contactId, fallbackName = 'User') {
        state.currentChatUserId = contactId;
        state.currentChatUser = state.conversations.find((contact) => String(contact._id) === String(contactId)) || {
            _id: contactId,
            name: fallbackName,
            role: isMentor ? 'student' : 'mentor',
            avatar: buildAvatarUrl(fallbackName)
        };
        if (!state.conversations.some((contact) => String(contact._id) === String(contactId))) {
            state.conversations.unshift(state.currentChatUser);
        }
        renderConversations('#chat-contacts-list');
        renderConversations('#mini-chat-conversations', true);
        await loadMessages();
    }

    async function loadMessages() {
        if (!state.currentChatUserId) {
            state.threadMessages = [];
            renderThreadMessages();
            return;
        }
        try {
            state.threadMessages = await api(`/api/messages/${state.currentChatUserId}`);
            state.conversations = state.conversations.map((contact) => String(contact._id) === String(state.currentChatUserId)
                ? { ...contact, unreadCount: 0 }
                : contact);
            renderThreadMessages();
            await Promise.all([loadNotifications(), loadUnreadCounts()]);
        } catch (error) {
            notify(error.message, 'alert-circle');
        }
    }

    async function sendMessage(messageText) {
        if (!state.currentChatUserId) {
            notify('Select a conversation first.', 'alert-circle');
            return;
        }
        try {
            await api('/api/messages', {
                method: 'POST',
                body: {
                    receiverId: state.currentChatUserId,
                    content: messageText
                }
            });
            await Promise.all([loadMessages(), loadConversations(), loadUnreadCounts(), loadNotifications()]);
        } catch (error) {
            notify(error.message, 'alert-circle');
        }
    }

    function setMiniChatOpen(open) {
        const popup = $('#mini-chat-popup');
        if (!popup) return;
        state.miniChatOpen = Boolean(open);
        popup.classList.toggle('hidden', !state.miniChatOpen);
        if (state.miniChatOpen) {
            loadConversations();
        }
    }

    function toggleMiniChat() {
        setMiniChatOpen(!state.miniChatOpen);
    }

    function setupSocket() {
        if (!window.io) return;
        if (state.socket) return;
        state.socket = window.io({ path: '/socket.io' });
        state.socket.on('connect', function () {
            if (state.token) state.socket.emit('register', state.token);
        });
        state.socket.on('chat-message', function (message) {
            const matchesThread = state.currentChatUserId && (
                (String(message.sender) === String(state.currentChatUserId) && String(message.receiver) === String(state.user?._id)) ||
                (String(message.receiver) === String(state.currentChatUserId) && String(message.sender) === String(state.user?._id))
            );
            Promise.all([loadUnreadCounts(), loadConversations(), loadNotifications()]);
            if (matchesThread) {
                loadMessages();
            }
        });
        state.socket.on('dashboard-refresh', function () {
            Promise.all([
                loadUnreadCounts(),
                loadNotifications(),
                loadCalendar(),
                loadBookings(),
                loadWalletAndEarnings(),
                isMentor ? loadMentorGroupSessions() : loadPublicGroupSessions()
            ]);
        });
    }

    async function openNotificationChat(userId, senderName) {
        await openConversation(userId, senderName || 'User');
        showPage('messages');
    }

    async function openConversationFromBooking(userId, userName) {
        if (!userId) return;
        await openConversation(userId, userName || 'User');
        showPage('messages');
    }

    function loadMentorSettings() {
        const page = $('#page-settings');
        if (!page) return;
        const pricing = state.user?.sessionPricing || {};
        const paymentProfile = state.user?.paymentProfile || {};
        const usdValue = Number(pricing.amountUSD || 0) > 0 ? Number(pricing.amountUSD).toFixed(2) : '';
        const dzdPreview = Number(pricing.amountDZD || state.user?.hourlyRate || 0) > 0
            ? formatMoney(pricing.amountDZD || state.user?.hourlyRate || 0)
            : 'Awaiting a live exchange rate';

        page.innerHTML = `
            <div class="space-y-8">
                <div>
                    <h1 class="text-2xl font-bold text-white mb-2">Session pricing and group sessions</h1>
                    <p class="text-sm text-gray-400">Set your 1:1 session price in USD, store the duration, and keep your payout details in the database.</p>
                </div>
                <section class="db-card">
                    <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div>
                            <label class="text-xs text-gray-400 block mb-2">Price (USD)</label>
                            <input id="mentor-session-usd" type="number" min="1" step="0.5" class="db-input" value="${escapeHtml(usdValue)}" placeholder="e.g. 15">
                        </div>
                        <div>
                            <label class="text-xs text-gray-400 block mb-2">Duration (minutes)</label>
                            <input id="mentor-session-duration" type="number" min="15" max="240" step="15" class="db-input" value="${Number(pricing.durationMinutes || 60)}">
                        </div>
                        <div>
                            <label class="text-xs text-gray-400 block mb-2">Current DZD charge</label>
                            <div class="db-card-soft h-full flex items-center text-white font-semibold">${escapeHtml(dzdPreview)}</div>
                        </div>
                    </div>
                    <div class="text-xs text-gray-500 mt-4">Pricing is converted with the latest USD to DZD rate available to the server and saved to the database.</div>
                    <div class="flex justify-end mt-5">
                        <button type="button" class="btn-gold rounded-xl px-5 py-3 text-sm font-bold" onclick="AbroadlyDashboard.saveMentorHourlyRate()">Save session pricing</button>
                    </div>
                </section>
                <section class="db-card">
                    <div class="flex items-center justify-between gap-4 mb-4">
                        <div>
                            <h2 class="text-lg font-bold text-white">Payout profile</h2>
                            <p class="text-sm text-gray-400">Students can top up with BaridiMob or CCP references, and you can keep your payout destination here.</p>
                        </div>
                    </div>
                    <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div>
                            <label class="text-xs text-gray-400 block mb-2">Payout method</label>
                            <select id="mentor-payout-method" class="db-select">
                                <option value="baridimob" ${paymentProfile.payoutMethod === 'baridimob' ? 'selected' : ''}>BaridiMob</option>
                                <option value="ccp" ${paymentProfile.payoutMethod === 'ccp' ? 'selected' : ''}>CCP</option>
                                <option value="bank_transfer" ${paymentProfile.payoutMethod === 'bank_transfer' ? 'selected' : ''}>Bank transfer</option>
                                <option value="paypal" ${paymentProfile.payoutMethod === 'paypal' ? 'selected' : ''}>PayPal</option>
                            </select>
                        </div>
                        <div>
                            <label class="text-xs text-gray-400 block mb-2">BaridiMob number</label>
                            <input id="mentor-baridimob-number" class="db-input" value="${escapeHtml(paymentProfile.baridiMobNumber || '')}" placeholder="BaridiMob account number">
                        </div>
                        <div>
                            <label class="text-xs text-gray-400 block mb-2">CCP number</label>
                            <input id="mentor-ccp-number" class="db-input" value="${escapeHtml(paymentProfile.ccpNumber || '')}" placeholder="CCP account number">
                        </div>
                    </div>
                    <div class="flex justify-end mt-5">
                        <button type="button" class="db-button-secondary" onclick="AbroadlyDashboard.saveMentorPaymentProfile()">Save payout profile</button>
                    </div>
                </section>
                <section class="db-card">
                    <div class="flex items-center justify-between gap-4 mb-5">
                        <div>
                            <h2 class="text-lg font-bold text-white">Create group session</h2>
                            <p class="text-sm text-gray-400">Publish one shared session in the database so multiple students can join it in real time.</p>
                        </div>
                    </div>
                    <form id="mentor-group-create-form" class="space-y-4">
                        <div>
                            <label class="text-xs text-gray-400 block mb-2">Title</label>
                            <input id="g-title" class="db-input" required placeholder="e.g. Visa Q&A for Germany">
                        </div>
                        <div>
                            <label class="text-xs text-gray-400 block mb-2">Date and time</label>
                            <input id="g-when" type="datetime-local" class="db-input" required>
                        </div>
                        <div class="grid grid-cols-2 gap-4">
                            <div>
                                <label class="text-xs text-gray-400 block mb-2">Seats</label>
                                <input id="g-seats" type="number" min="2" max="50" class="db-input" value="8">
                            </div>
                            <div>
                                <label class="text-xs text-gray-400 block mb-2">Duration</label>
                                <input id="g-dur" type="number" min="15" max="180" class="db-input" value="60">
                            </div>
                        </div>
                        <div class="flex justify-end">
                            <button type="submit" class="btn-gold rounded-xl px-5 py-3 text-sm font-bold">Publish group session</button>
                        </div>
                    </form>
                </section>
                <section class="db-card">
                    <div class="flex items-center justify-between gap-4 mb-4">
                        <div>
                            <h2 class="text-lg font-bold text-white">Your group sessions</h2>
                            <p class="text-sm text-gray-400">These entries are loaded directly from the database.</p>
                        </div>
                    </div>
                    <div id="mentor-group-list" class="space-y-3 text-sm text-gray-400">Loading group sessions...</div>
                </section>
            </div>
        `;

        $('#mentor-group-create-form')?.addEventListener('submit', mentorCreateGroup);
        loadMentorGroupSessions();
        if (window.lucide) window.lucide.createIcons();
    }

    function changeQuickMonth(step) {
        state.quickMonth = new Date(state.quickMonth.getFullYear(), state.quickMonth.getMonth() + step, 1);
        renderQuickCalendar();
    }

    function debounce(fn, wait) {
        let timer = null;
        return function (...args) {
            clearTimeout(timer);
            timer = setTimeout(() => fn.apply(this, args), wait);
        };
    }

    async function bootstrap() {
        ensureInjectedStyles();

        const session = await window.AbroadlyAuth.ensureSession();
        if (!session) {
            window.location.href = 'login.html';
            return;
        }

        state.token = session.token;
        state.user = session.user;

        if ((isMentor && session.user.role !== 'mentor') || (!isMentor && session.user.role !== 'student')) {
            window.location.href = window.AbroadlyAuth.getDashboardPath(session.user.role);
            return;
        }

        document.getElementById('dashboard-view')?.classList.remove('hidden');

        ensureNotificationsPage();
        ensureNotificationsNav();
        ensureHeaderNotificationButton();
        ensureMiniChatShell();
        ensureHomeWidgets();
        fixBrandRouting();
        cleanupExploreFilters();
        patchHeaderButtons();
        patchFloatingChatButton();
        patchTextBug();
        configureRoleSpecificLayout();
        bindSuggestionToggles();
        updateSidebar();
        fillProfileInputs();
        setupSocket();
        updateTopupReferenceField();
        $('#topup-method')?.addEventListener('change', updateTopupReferenceField);

        exposeGlobals();

        await Promise.all([
            loadUnreadCounts(),
            loadNotifications(),
            loadCalendar(),
            loadBookings(),
            loadMentors($('#search-mentor-name')?.value || ''),
            loadConversations(),
            loadWalletAndEarnings(),
            isMentor ? loadMentorGroupSessions() : loadPublicGroupSessions()
        ]);

        if (state.conversations.length && !state.currentChatUserId) {
            await openConversation(state.conversations[0]._id, state.conversations[0].name || 'User');
        }

        setMiniChatOpen(true);
        await handleStripeReturnIfNeeded();

        showPage('home');

        setInterval(() => {
            refreshCurrentUser();
            loadUnreadCounts();
            loadNotifications();
            loadConversations();
        }, 25000);

        if (window.lucide) window.lucide.createIcons();
    }

    function exposeGlobals() {
        window.showPage = showPage;
        window.toggleMoreMenu = toggleMoreMenu;
        window.logout = logout;
        window.switchBookingTab = switchBookingTab;
        window.fetchDashboardMentors = function () { return loadMentors($('#search-mentor-name')?.value || ''); };
        window.filterMentorsByName = function () { return loadMentors($('#search-mentor-name')?.value || ''); };
        window.loadExploreMentors = function () { return loadMentors($('#search-mentor-name')?.value || ''); };
        window.loadGroupSessionsUser = loadPublicGroupSessions;
        window.joinGroupSession = joinGroupSession;
        window.bookMentorSession = openBookingModalForMentor;
        window.loadUserCalendar = loadCalendar;
        window.loadMentorCalendarView = loadCalendar;
        window.switchExploreTab = switchExploreTab;
        window.loadChatContacts = loadConversations;
        window.loadChatMessages = loadMessages;
        window.sendChatMessage = async function () {
            const input = $('#chat-input-field');
            const value = input?.value.trim();
            if (!value) return;
            await sendMessage(value);
            if (input) input.value = '';
        };
        window.refreshMessageUnread = loadUnreadCounts;
        window.refreshMentorUnread = loadUnreadCounts;
        window.syncUserProfile = refreshCurrentUser;
        window.refreshImpactData = loadWalletAndEarnings;
        window.loadUserWallet = loadWalletAndEarnings;
        window.saveMentorHourlyRate = saveMentorHourlyRate;
        window.mentorCreateGroup = mentorCreateGroup;
        window.loadMentorGroupList = loadMentorGroupSessions;
        window.initMentorSettings = loadMentorSettings;
        window.handleEditAvatar = handleAvatarUpload;
        window.requestCallPayment = requestCallPayment;
        window.processCallPaymentFor = processCallPaymentFor;
        window.processTopup = processTopup;

        window.AbroadlyDashboard = {
            changeQuickMonth,
            openCalendarEditor,
            deleteCalendarEvent,
            confirmCalendarDeletion: performCalendarDeletion,
            markNotificationRead,
            markAllNotificationsRead,
            openNotificationDetails,
            openNotificationChat,
            closeModal,
            bookMentorSession: openBookingModalForMentor,
            updateBookingStatus,
            openBookingEditor,
            openConversation,
            openConversationFromBooking,
            joinGroupSession,
            editMentorGroup,
            deleteMentorGroup,
            saveMentorHourlyRate,
            saveMentorPaymentProfile,
            openTopupModal
        };
    }

    exposeGlobals();

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bootstrap);
    } else {
        bootstrap();
    }
})();
