document.addEventListener('DOMContentLoaded', () => {
    // DOM Elements
    const channelListEl = document.getElementById('channel-list');
    const searchInput = document.getElementById('search-input');
    const clearSearchBtn = document.getElementById('clear-search-btn');
    const categorySelect = document.getElementById('category-select');
    const totalChannelBadge = document.getElementById('total-channel-badge');
    const loadingSpinner = document.getElementById('loading-spinner');
    const noResultsEl = document.getElementById('no-results');

    // Tab buttons
    const tabAll = document.getElementById('tab-all');
    const tabFav = document.getElementById('tab-fav');
    const tabRecent = document.getElementById('tab-recent');
    const favCountEl = document.getElementById('fav-count');
    const resultInfoEl = document.getElementById('result-info');
    const noResultsText = document.getElementById('no-results-text');
    const channelListContainer = document.getElementById('channel-list-container');

    // Sidebar (mobile drawer) & Settings
    const sidebarOpenBtn = document.getElementById('sidebar-open-btn');
    const sidebarCloseBtn = document.getElementById('sidebar-close-btn');
    const sidebarBackdrop = document.getElementById('sidebar-backdrop');
    const settingsBtn = document.getElementById('settings-btn');
    const settingsPopover = document.getElementById('settings-popover');
    const bufferingOverlay = document.getElementById('buffering-overlay');
    const bufferingTitle = document.getElementById('buffering-title');
    const bufferingText = document.getElementById('buffering-text');
    const toastEl = document.getElementById('toast');
    const aspectLabel = document.getElementById('aspect-label');
    const searchHint = document.getElementById('search-hint');

    // Pagination
    const prevPageBtn = document.getElementById('prev-page-btn');
    const nextPageBtn = document.getElementById('next-page-btn');
    const pageInfoEl = document.getElementById('page-info');

    // Player Elements
    const videoPlayer = document.getElementById('video-player');
    const playerOverlay = document.getElementById('player-overlay');
    const errorOverlay = document.getElementById('error-overlay');
    const errorMessage = document.getElementById('error-message');
    const retryBtn = document.getElementById('retry-btn');
    const transcodeBtn = document.getElementById('transcode-btn');

    // Current Channel Header Elements
    const currentChannelName = document.getElementById('current-channel-name');
    const currentChannelGroup = document.getElementById('current-channel-group');
    const currentLogoBox = document.getElementById('current-logo-box');
    const favToggleBtn = document.getElementById('fav-toggle-btn');
    const proxyModeCheckbox = document.getElementById('proxy-mode-checkbox');

    // Navigation & Feature Buttons
    const prevChannelBtn = document.getElementById('prev-channel-btn');
    const nextChannelBtn = document.getElementById('next-channel-btn');
    const pipBtn = document.getElementById('pip-btn');
    const aspectBtn = document.getElementById('aspect-btn');
    const fullscreenBtn = document.getElementById('fullscreen-btn');
    const btnShortcuts = document.getElementById('btn-shortcuts');

    // Modal
    const shortcutsModal = document.getElementById('shortcuts-modal');
    const closeModalBtn = document.getElementById('close-modal-btn');

    // State Variables
    let state = {
        channels: [],
        currentChannel: null,
        currentChannelIndex: -1,
        page: 1,
        limit: 100,
        totalPages: 1,
        totalItems: 0,
        selectedGroup: 'HEPSİ',
        searchQuery: '',
        activeTab: 'all', // 'all', 'fav' or 'recent'
        favorites: readStoredList('iptv_favs'),
        recent: readStoredList('iptv_recent'),
        useProxy: true
    };

    const RECENT_LIMIT = 50;

    function readStoredList(key) {
        try {
            const list = JSON.parse(localStorage.getItem(key) || '[]');
            return Array.isArray(list) ? list : [];
        } catch (e) {
            return [];
        }
    }

    function writeStoredList(key, list) {
        try {
            localStorage.setItem(key, JSON.stringify(list));
        } catch (e) {}
    }

    let hlsPlayer = null;
    let mpegtsPlayer = null;

    // Initial Setup
    updateFavCount();
    initApp();

    async function initApp() {
        showLoading(true);
        await fetchServers();
        await fetchGroups();
        await loadChannels();
        showLoading(false);
        watchRefresh();
        // İlk açılış: henüz sunucu yoksa ekleme penceresini göster
        if (!servers.servers.length) serversModal.classList.remove('hidden');
    }

    // Sunucu (M3U kaynağı) seçimi
    const serverSelect = document.getElementById('server-select');
    const serverRefreshBtn = document.getElementById('server-refresh-btn');
    const serverManageBtn = document.getElementById('server-manage-btn');
    const serversModal = document.getElementById('servers-modal');
    const closeServersBtn = document.getElementById('close-servers-btn');
    const serverListEl = document.getElementById('server-list');
    const serverAddForm = document.getElementById('server-add-form');
    const serverNameInput = document.getElementById('server-name-input');
    const serverUrlInput = document.getElementById('server-url-input');
    const serverHostInput = document.getElementById('server-host-input');
    const serverUserInput = document.getElementById('server-user-input');
    const serverPassInput = document.getElementById('server-pass-input');
    const serverModeButtons = {
        link: document.getElementById('server-mode-link'),
        account: document.getElementById('server-mode-account')
    };
    const serverModeFields = {
        link: document.getElementById('server-fields-link'),
        account: document.getElementById('server-fields-account')
    };
    let serverAddMode = 'link';

    // Ekleme yöntemi: M3U linki ya da kullanıcı adı/şifre. Aynı anda yalnızca biri etkin olur;
    // gizlenen alanlar devre dışı bırakılır, böylece zorunlu alan denetimine ve gönderime girmez.
    function setServerAddMode(mode) {
        serverAddMode = mode;
        Object.keys(serverModeFields).forEach(key => {
            const active = key === mode;
            serverModeButtons[key].classList.toggle('active', active);
            serverModeButtons[key].setAttribute('aria-selected', String(active));
            serverModeFields[key].hidden = !active;
            serverModeFields[key].querySelectorAll('input').forEach(input => { input.disabled = !active; });
        });
    }
    serverModeButtons.link.addEventListener('click', () => setServerAddMode('link'));
    serverModeButtons.account.addEventListener('click', () => setServerAddMode('account'));

    // Kullanıcı adı/şifre ile girilen bilgiden sağlayıcının standart M3U adresini üretir.
    function buildAccountUrl() {
        let host = serverHostInput.value.trim();
        if (!/^https?:\/\//i.test(host)) host = 'http://' + host;
        const base = new URL(host);
        const params = new URLSearchParams({
            username: serverUserInput.value.trim(),
            password: serverPassInput.value,
            type: 'm3u_plus',
            output: 'mpegts'
        });
        return `${base.origin}/get.php?${params}`;
    }

    let servers = { active: null, servers: [] };
    let refreshWatchTimer = null;

    async function fetchServers() {
        try {
            const res = await fetch('/api/servers');
            servers = await res.json();
            renderServers();
        } catch (err) {
            console.error('Sunucular alınamadı:', err);
        }
    }

    function renderServers() {
        if (!servers.servers.length) {
            serverSelect.innerHTML = '<option value="">Sunucu yok</option>';
            serverListEl.innerHTML = `
                <div class="server-item">
                    <div class="server-item-text">
                        <span class="server-item-name">Henüz sunucu eklenmedi</span>
                        <span class="server-item-host">M3U linkinizi ya da sunucu adresi, kullanıcı adı ve şifrenizi aşağıya girin.</span>
                    </div>
                </div>`;
            return;
        }

        serverSelect.innerHTML = servers.servers.map(s =>
            `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}${s.host ? ' — ' + escapeHtml(s.host) : ''}</option>`
        ).join('');
        serverSelect.value = servers.active;

        serverListEl.innerHTML = servers.servers.map(s => `
            <div class="server-item">
                <div class="server-item-text">
                    <span class="server-item-name">${escapeHtml(s.name)}${s.id === servers.active ? '<span class="server-active-tag">AKTİF</span>' : ''}</span>
                    <span class="server-item-host">${escapeHtml(s.host)}${s.cached ? '' : ' · önbellek yok'}</span>
                </div>
                ${s.id === servers.active ? '' : `
                    <button class="icon-btn ghost" data-use="${escapeHtml(s.id)}" title="Bu sunucuya geç" aria-label="Bu sunucuya geç"><i class="fa-solid fa-plug"></i></button>
                    <button class="icon-btn ghost" data-delete="${escapeHtml(s.id)}" title="Sunucuyu sil" aria-label="Sunucuyu sil"><i class="fa-solid fa-trash"></i></button>`}
            </div>`).join('');
    }

    // Kanal listesini sıfırdan yükler (sunucu değişince / yenilenince)
    async function reloadChannelData() {
        state.selectedGroup = 'HEPSİ';
        state.page = 1;
        await fetchGroups();
        await loadChannels();
    }

    function setServerBusy(busy) {
        serverSelect.disabled = busy;
        serverRefreshBtn.disabled = busy;
        serverRefreshBtn.classList.toggle('spinning', busy);
    }

    async function switchServer(id) {
        if (id === servers.active) return;
        const target = servers.servers.find(s => s.id === id);
        setServerBusy(true);
        showLoading(true);
        totalChannelBadge.textContent = 'Yükleniyor...';
        try {
            const res = await fetch('/api/servers/active', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id })
            });
            const data = await res.json();
            await fetchServers();
            await reloadChannelData();
            if (data.ok) {
                showToast(`<i class="fa-solid fa-server"></i> ${escapeHtml(target ? target.name : id)} · ${data.totalChannels.toLocaleString('tr-TR')} kanal`);
            } else {
                showToast(`<i class="fa-solid fa-triangle-exclamation"></i> ${escapeHtml(data.error || 'Liste yüklenemedi')}`);
            }
        } catch (err) {
            showToast('<i class="fa-solid fa-triangle-exclamation"></i> Sunucu değiştirilemedi');
            serverSelect.value = servers.active;
        } finally {
            setServerBusy(false);
            showLoading(false);
            watchRefresh();
        }
    }

    // Önbellekten açılan listenin arka plandaki güncellemesi bitince listeyi tazele
    function watchRefresh() {
        clearTimeout(refreshWatchTimer);
        const startTotal = state.totalItems;
        const tick = async () => {
            try {
                const status = await (await fetch('/api/status')).json();
                if (status.isRefreshing) {
                    serverRefreshBtn.classList.add('spinning');
                    refreshWatchTimer = setTimeout(tick, 3000);
                    return;
                }
                serverRefreshBtn.classList.remove('spinning');
                fetchServers();
                if (status.totalChannels !== startTotal && state.activeTab === 'all' && !state.searchQuery) {
                    await reloadChannelData();
                }
            } catch (e) {}
        };
        tick();
    }

    serverSelect.addEventListener('change', (e) => switchServer(e.target.value));

    serverRefreshBtn.addEventListener('click', async () => {
        setServerBusy(true);
        showLoading(true);
        try {
            const data = await (await fetch('/api/servers/refresh', { method: 'POST' })).json();
            await fetchServers();
            await reloadChannelData();
            showToast(data.error
                ? `<i class="fa-solid fa-triangle-exclamation"></i> ${escapeHtml(data.error)}`
                : `<i class="fa-solid fa-rotate"></i> Liste güncellendi · ${data.totalChannels.toLocaleString('tr-TR')} kanal`);
        } catch (err) {
            showToast('<i class="fa-solid fa-triangle-exclamation"></i> Liste yenilenemedi');
        } finally {
            setServerBusy(false);
            showLoading(false);
        }
    });

    serverManageBtn.addEventListener('click', () => serversModal.classList.remove('hidden'));
    closeServersBtn.addEventListener('click', () => serversModal.classList.add('hidden'));
    serversModal.addEventListener('click', (e) => {
        if (e.target === serversModal) serversModal.classList.add('hidden');
    });

    serverListEl.addEventListener('click', async (e) => {
        const useBtn = e.target.closest('[data-use]');
        const deleteBtn = e.target.closest('[data-delete]');
        if (useBtn) {
            serversModal.classList.add('hidden');
            serverSelect.value = useBtn.dataset.use;
            switchServer(useBtn.dataset.use);
        } else if (deleteBtn) {
            const s = servers.servers.find(x => x.id === deleteBtn.dataset.delete);
            if (!s || !confirm(`"${s.name}" sunucusu silinsin mi?`)) return;
            const res = await fetch(`/api/servers/${encodeURIComponent(s.id)}`, { method: 'DELETE' });
            if (!res.ok) showToast(`<i class="fa-solid fa-triangle-exclamation"></i> ${escapeHtml((await res.json()).error || 'Silinemedi')}`);
            fetchServers();
        }
    });

    serverAddForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        // İlk sunucu eklenirken liste de indirilir; bu sırada yükleniyor göstergesi açık kalır
        const isFirst = servers.servers.length === 0;
        const submitBtn = serverAddForm.querySelector('button[type="submit"]');
        let url = serverUrlInput.value;
        if (serverAddMode === 'account') {
            try {
                url = buildAccountUrl();
            } catch (err) {
                showToast('<i class="fa-solid fa-triangle-exclamation"></i> Sunucu adresi geçersiz');
                return;
            }
        }
        submitBtn.disabled = true;
        if (isFirst) {
            serversModal.classList.add('hidden');
            showLoading(true);
            totalChannelBadge.textContent = 'Yükleniyor...';
        }
        try {
            const res = await fetch('/api/servers', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: serverNameInput.value, url })
            });
            const data = await res.json();
            if (!res.ok) {
                showToast(`<i class="fa-solid fa-triangle-exclamation"></i> ${escapeHtml(data.error || 'Eklenemedi')}`);
                if (isFirst) {
                    serversModal.classList.remove('hidden');
                    await reloadChannelData();
                }
                return;
            }
            serverNameInput.value = '';
            serverUrlInput.value = '';
            serverHostInput.value = '';
            serverUserInput.value = '';
            serverPassInput.value = '';
            await fetchServers();
            if (data.activated) {
                await reloadChannelData();
                showToast(`<i class="fa-solid fa-server"></i> ${escapeHtml(data.name)} · ${data.totalChannels.toLocaleString('tr-TR')} kanal`);
            } else {
                showToast(`<i class="fa-solid fa-plus"></i> ${escapeHtml(data.name)} eklendi`);
            }
        } catch (err) {
            showToast('<i class="fa-solid fa-triangle-exclamation"></i> Sunucu eklenemedi');
            if (isFirst) serversModal.classList.remove('hidden');
        } finally {
            submitBtn.disabled = false;
            if (isFirst) showLoading(false);
        }
    });

    // Fetch Groups from API
    async function fetchGroups() {
        try {
            const res = await fetch('/api/groups');
            const groups = await res.json();

            categorySelect.innerHTML = '<option value="HEPSİ">⭐ Tüm Kategoriler</option>';

            groups.forEach(g => {
                const option = document.createElement('option');
                option.value = g.name;
                option.textContent = `${g.name} (${g.count})`;
                categorySelect.appendChild(option);
            });
        } catch (err) {
            console.error('Kategoriler alınamadı:', err);
        }
    }

    // Load Channels from API or Favorites
    async function loadChannels() {
        showLoading(true);
        try {
            if (state.activeTab === 'fav' || state.activeTab === 'recent') {
                // Filter locally stored favorites / recently watched
                let localList = state.activeTab === 'fav' ? state.favorites : state.recent;
                if (state.selectedGroup && state.selectedGroup !== 'HEPSİ') {
                    localList = localList.filter(c => c.group === state.selectedGroup);
                }
                if (state.searchQuery) {
                    const q = state.searchQuery.toLowerCase();
                    localList = localList.filter(c => c.name.toLowerCase().includes(q) || c.group.toLowerCase().includes(q));
                }

                state.totalItems = localList.length;
                state.totalPages = Math.ceil(localList.length / state.limit) || 1;
                const start = (state.page - 1) * state.limit;
                state.channels = localList.slice(start, start + state.limit);
            } else {
                const params = new URLSearchParams({
                    group: state.selectedGroup,
                    search: state.searchQuery,
                    page: state.page,
                    limit: state.limit
                });

                const res = await fetch(`/api/channels?${params}`);
                const data = await res.json();

                state.channels = data.channels;
                state.totalPages = data.totalPages;
                state.totalItems = data.total;

                if (!state.searchQuery && state.selectedGroup === 'HEPSİ') {
                    totalChannelBadge.textContent = `${state.totalItems.toLocaleString('tr-TR')} içerik`;
                }
            }

            renderChannels();
            updatePaginationUI();
            updateResultInfo();
            channelListContainer.scrollTop = 0;
        } catch (err) {
            console.error('Kanallar yüklenemedi:', err);
        } finally {
            showLoading(false);
        }
    }

    // Render Channel Cards
    function renderChannels() {
        channelListEl.innerHTML = '';

        if (!state.channels || state.channels.length === 0) {
            if (state.activeTab === 'fav' && !state.searchQuery) {
                noResultsText.textContent = 'Henüz favori yok. Yıldıza tıklayarak ekleyebilirsiniz.';
            } else if (state.activeTab === 'recent' && !state.searchQuery) {
                noResultsText.textContent = 'Henüz bir şey izlemediniz.';
            } else {
                noResultsText.textContent = 'Sonuç bulunamadı.';
            }
            noResultsEl.classList.remove('hidden');
            return;
        }

        noResultsEl.classList.add('hidden');

        state.channels.forEach((channel, idx) => {
            const item = document.createElement('div');
            item.className = 'channel-item';
            item.tabIndex = 0;
            item.setAttribute('role', 'button');
            if (state.currentChannel && isSameChannel(state.currentChannel, channel)) {
                item.classList.add('active');
            }

            const isFav = isFavorite(channel);

            const initials = getInitials(channel.name);
            const typeInfo = getStreamTypeInfo(channel.url || '', channel.group);
            const typeChip = typeInfo.isMkv ? '<span class="type-chip mkv">MKV</span>' :
                (typeInfo.isVOD ? '<span class="type-chip vod">VOD</span>' : '');

            item.innerHTML = `
                <div class="channel-left">
                    <div class="channel-logo-wrapper">
                        ${channel.logo ?
                            `<img src="${escapeHtml(channel.logo)}" alt="" loading="lazy" onerror="this.style.display='none'; this.nextElementSibling.style.display='block';">
                             <span class="channel-logo-fallback" style="display:none">${escapeHtml(initials)}</span>` :
                            `<span class="channel-logo-fallback">${escapeHtml(initials)}</span>`
                        }
                        <div class="eq"><span></span><span></span><span></span></div>
                    </div>
                    <div class="channel-meta">
                        <div class="channel-name" title="${escapeHtml(channel.name)}">${escapeHtml(channel.name)}</div>
                        <div class="channel-group-name">${typeChip}<span>${escapeHtml(channel.group)}</span></div>
                    </div>
                </div>
                <button class="star-btn ${isFav ? 'fav' : ''}" title="Favorilere Ekle/Çıkar" aria-label="Favori">
                    <i class="fa-${isFav ? 'solid' : 'regular'} fa-star"></i>
                </button>
            `;

            item.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && e.target === item) {
                    e.preventDefault();
                    playChannel(channel, idx);
                }
            });

            // Click to Play
            item.addEventListener('click', (e) => {
                if (e.target.closest('.star-btn')) {
                    toggleFavorite(channel);
                    const starIcon = item.querySelector('.star-btn i');
                    const isNowFav = isFavorite(channel);
                    starIcon.className = `fa-${isNowFav ? 'solid' : 'regular'} fa-star`;
                    item.querySelector('.star-btn').classList.toggle('fav', isNowFav);
                    return;
                }
                playChannel(channel, idx);
            });

            channelListEl.appendChild(item);
        });
    }

    // Helper to determine stream format & type (MKV, HLS, MPEGTS, VOD)
    function getStreamTypeInfo(url, group = '') {
        let pathname = url.toLowerCase();
        try {
            pathname = new URL(url).pathname.toLowerCase();
        } catch (e) {
            // fallback
        }

        const urlLower = url.toLowerCase();
        const groupLower = (group || '').toLowerCase();

        const isMkv = pathname.endsWith('.mkv') || urlLower.includes('.mkv');
        const isMp4 = pathname.endsWith('.mp4') || urlLower.includes('.mp4');
        const isAvi = pathname.endsWith('.avi') || urlLower.includes('.avi');
        const isWebm = pathname.endsWith('.webm') || urlLower.includes('.webm');
        const isHls = pathname.endsWith('.m3u8') || urlLower.includes('.m3u8');
        const isTs = pathname.endsWith('.ts') || urlLower.includes('.ts');

        const isVodCategory = urlLower.includes('/series/') || 
                             urlLower.includes('/movie/') || 
                             groupLower.includes('vod') || 
                             groupLower.includes('netflix') || 
                             groupLower.includes('disney') || 
                             groupLower.includes('exxen') || 
                             groupLower.includes('prime') || 
                             groupLower.includes('sinema') || 
                             groupLower.includes('movie') || 
                             groupLower.includes('dizi') || 
                             groupLower.includes('film');

        const isVOD = isMkv || isMp4 || isAvi || isWebm || isVodCategory;

        let format = 'mpegts';
        if (isMkv) format = 'mkv';
        else if (isHls) format = 'hls';
        else if (isVOD) format = 'vod';
        else if (isTs) format = 'mpegts';

        return { format, isVOD, isMkv };
    }

    // Play Selected Channel
    function playChannel(channel, idx) {
        if (!channel) return;

        state.currentChannel = channel;
        state.currentChannelIndex = idx !== undefined ? idx : state.channels.findIndex(c => isSameChannel(c, channel));

        addToRecent(channel);
        closeSidebar();
        document.title = `${channel.name} · IPTV Player`;

        // Highlight active card
        document.querySelectorAll('.channel-item').forEach(el => el.classList.remove('active'));
        const activeItem = channelListEl.children[state.currentChannelIndex];
        if (activeItem) {
            activeItem.classList.add('active');
            activeItem.scrollIntoView({ block: 'nearest' });
        }

        // Update Top Header Info
        currentChannelName.textContent = channel.name;
        currentChannelGroup.textContent = channel.group;
        
        const isFav = isFavorite(channel);
        favToggleBtn.innerHTML = `<i class="fa-${isFav ? 'solid' : 'regular'} fa-star"></i>`;
        favToggleBtn.classList.toggle('fav', isFav);

        const initials = getInitials(channel.name);
        if (channel.logo) {
            currentLogoBox.innerHTML = `<img src="${escapeHtml(channel.logo)}" alt="logo" onerror="this.onerror=null; this.parentNode.innerHTML='<i class=\\'fa-solid fa-tv\\'></i>'">`;
        } else {
            currentLogoBox.innerHTML = `<span class="channel-logo-fallback">${escapeHtml(initials)}</span>`;
        }

        // Hide overlays
        playerOverlay.classList.add('hidden');
        errorOverlay.classList.add('hidden');
        showBuffering('Yayın açılıyor...', 'Bağlantı kuruluyor');

        // Check Stream Format & Initialize Player Engine
        const typeInfo = getStreamTypeInfo(channel.url, channel.group);

        // Determine Stream URL (Proxy or Direct) as full absolute URL for WebWorker compatibility
        // sid: hız göstergesi bu oynatmanın sunucu ölçümlerini okur; live=1: sunucu kopan canlı yayına yeniden bağlanır
        const sid = Math.random().toString(36).slice(2, 12);
        const proxyPath = `/api/proxy?url=${encodeURIComponent(channel.url)}&sid=${sid}${typeInfo.format === 'mpegts' ? '&live=1' : ''}`;
        const targetUrl = state.useProxy ?
            new URL(proxyPath, window.location.href).href :
            channel.url;

        destroyPlayers();
        resetSpeedStats(state.useProxy ? sid : null, !typeInfo.isVOD);

        console.log('Oynatılıyor:', channel.name, targetUrl);

        // Update Live / VOD badge UI
        const liveIndicatorEl = document.querySelector('.live-indicator');
        if (liveIndicatorEl) {
            if (typeInfo.isMkv) {
                liveIndicatorEl.innerHTML = `<i class="fa-solid fa-film"></i> MKV`;
                liveIndicatorEl.style.color = 'var(--mkv)';
                liveIndicatorEl.style.background = 'rgba(167, 139, 250, 0.12)';
            } else if (typeInfo.isVOD) {
                liveIndicatorEl.innerHTML = `<i class="fa-solid fa-film"></i> VOD`;
                liveIndicatorEl.style.color = 'var(--vod)';
                liveIndicatorEl.style.background = 'rgba(96, 165, 250, 0.12)';
            } else {
                liveIndicatorEl.innerHTML = `<span class="dot"></span> CANLI`;
                liveIndicatorEl.style.color = '';
                liveIndicatorEl.style.background = '';
            }
        }

        if (typeInfo.format === 'mkv' || typeInfo.format === 'vod') {
            // MKV / VOD Video (Movie / Series) - FFmpeg HLS VOD Conversion (-c:v copy -c:a copy -hls_time 10 -hls_playlist_type vod -f hls)
            startFFmpegTranscode(channel);
        } else if (typeInfo.format === 'hls' && Hls.isSupported()) {
            // HLS Stream
            playHlsStream(targetUrl);
        } else if (typeInfo.format === 'mpegts' && mpegts.isSupported()) {
            // MPEG-TS Stream (Standard IPTV Live Streams)
            liveRetryCount = 0;
            startMpegtsPlayer(targetUrl);
        } else {
            // Direct native HTML5 video (MKV / MP4 / VOD)
            playNativeVideo(targetUrl, typeInfo.format);
        }
    }

    // Canlı MPEG-TS oynatıcısı. Sunucu kopan sağlayıcı bağlantısını kendisi yeniler; oynatıcı yine de
    // ağ hatası, akışın bitmesi veya uzun takılmada kendini yeniden başlatır.
    const LIVE_MAX_CLIENT_RETRIES = 5;
    const LIVE_STALL_RECONNECT_MS = 12000;
    let liveRetryCount = 0;
    let liveRetryTimer = null;
    let currentLiveUrl = null;

    function startMpegtsPlayer(targetUrl) {
        currentLiveUrl = targetUrl;
        const bufferProfile = state.bufferMode || 'smooth';
        const mpegtsMediaConfig = {
            enableStashBuffer: true,
            stashInitialSize: bufferProfile === 'smooth' ? 512 * 1024 : (bufferProfile === 'balanced' ? 256 * 1024 : 64 * 1024),
            liveBufferLatencyChasing: bufferProfile === 'low',
            liveBufferLatencyMaxLatency: bufferProfile === 'smooth' ? 30 : 15,
            liveBufferLatencyMinRemain: 3,
            enableWorker: true,
            lazyLoad: false,
            autoCleanupSourceBuffer: true
        };

        const player = mpegts.createPlayer({
            type: 'mse',
            isLive: true,
            url: targetUrl
        }, mpegtsMediaConfig);
        mpegtsPlayer = player;

        player.attachMediaElement(videoPlayer);
        player.load();
        player.play().catch(err => {
            // Yeniden bağlanma/kanal değişimi bu oynatıcıyı kapattıysa reddedilen play() hata değildir
            if (mpegtsPlayer !== player || err.name === 'AbortError') return;
            console.log('MPEG-TS Autoplay uyarısı, direct video deneniyor:', err);
            playNativeVideo(targetUrl, 'mpegts');
        });

        player.on(mpegts.Events.ERROR, (errType, errDetail) => {
            if (mpegtsPlayer !== player) return;
            console.warn('MPEGTS Player Hatası:', errType, errDetail);
            // Ağ hatası: yeniden bağlan. Kodek/medya hatası: tarayıcı/FFmpeg yoluna düş
            if (errType === mpegts.ErrorTypes.NETWORK_ERROR) {
                reconnectLive('Bağlantı hatası');
            } else {
                playNativeVideo(targetUrl, 'mpegts');
            }
        });

        player.on(mpegts.Events.LOADING_COMPLETE, () => {
            if (mpegtsPlayer === player) reconnectLive('Yayın akışı kesildi');
        });

        player.on(mpegts.Events.STATISTICS_INFO, (info) => {
            speedStats.clientKBps = info.speed;
            speedStats.droppedFrames = info.droppedFrames;
            speedStats.decodedFrames = info.decodedFrames;
        });
    }

    function reconnectLive(reason) {
        if (!currentLiveUrl || liveRetryTimer) return;
        if (liveRetryCount >= LIVE_MAX_CLIENT_RETRIES) {
            showError(`Yayına yeniden bağlanılamadı (${reason}). Sağlayıcı bu kanalı şu an vermiyor olabilir.`);
            return;
        }

        liveRetryCount++;
        speedStats.clientReconnects++;
        const delay = Math.min(1000 * liveRetryCount, 4000);
        console.warn(`🔌 Canlı yayın yeniden başlatılıyor (${reason}), deneme ${liveRetryCount}/${LIVE_MAX_CLIENT_RETRIES}`);
        showBuffering('Yeniden bağlanılıyor...', `${reason} · deneme ${liveRetryCount}/${LIVE_MAX_CLIENT_RETRIES}`);

        const url = currentLiveUrl;
        if (mpegtsPlayer) {
            mpegtsPlayer.destroy();
            mpegtsPlayer = null;
        }
        liveRetryTimer = setTimeout(() => {
            liveRetryTimer = null;
            if (currentLiveUrl === url) startMpegtsPlayer(url);
        }, delay);
    }

    // Takılma bekçisi: oynatma ilerlemiyorsa tampondaki boşluğun üstünden atla, uzun sürerse yeniden bağlan
    let lastPlayhead = -1;
    let stallSince = 0;
    let smoothSince = 0;

    setInterval(() => {
        if (!mpegtsPlayer || !currentLiveUrl || liveRetryTimer || videoPlayer.paused) {
            stallSince = 0;
            return;
        }
        const now = Date.now();
        const t = videoPlayer.currentTime;

        if (t !== lastPlayhead) {
            lastPlayhead = t;
            stallSince = 0;
            if (!smoothSince) smoothSince = now;
            // 30 sn sorunsuz oynatma sonrası deneme hakkını yenile
            if (now - smoothSince > 30000) liveRetryCount = 0;
            return;
        }

        smoothSince = 0;
        if (!stallSince) stallSince = now;

        // Yeniden bağlanma sonrası zaman damgası atlamışsa tamponda ileride yeni bir aralık oluşur
        const b = videoPlayer.buffered;
        if (now - stallSince > 1500) {
            for (let i = 0; i < b.length; i++) {
                if (b.start(i) > t + 0.1 && b.end(i) - b.start(i) > 0.5) {
                    console.log(`⏭️ Tampondaki ${(b.start(i) - t).toFixed(1)} sn boşluk atlanıyor`);
                    videoPlayer.currentTime = b.start(i) + 0.1;
                    stallSince = 0;
                    return;
                }
            }
        }

        if (now - stallSince > LIVE_STALL_RECONNECT_MS) {
            stallSince = 0;
            reconnectLive(`Yayın ${LIVE_STALL_RECONNECT_MS / 1000} sn ilerlemedi`);
        }
    }, 1000);

    // Hız göstergesi: indirme hızı, yayının gerçek zamana oranı ve sunucunun sağlayıcıdan aldığı hız
    const speedTag = document.getElementById('speed-tag');
    const speedTagText = document.getElementById('speed-tag-text');
    const statsPanel = document.getElementById('stats-panel');
    const statsVerdict = document.getElementById('stats-verdict');
    const statsList = document.getElementById('stats-list');
    const statsCloseBtn = document.getElementById('stats-close-btn');
    const SPEED_WINDOW_MS = 10000;

    let speedStats = {};

    function resetSpeedStats(sid, isLive) {
        speedStats = {
            sid,
            isLive,
            startedAt: Date.now(),
            samples: [],          // { t, bufEnd, bytes }
            hlsBytes: 0,
            clientKBps: null,
            droppedFrames: 0,
            decodedFrames: 0,
            clientReconnects: 0,
            server: null
        };
        updateSpeedUI();
    }

    function formatBps(bps) {
        if (bps == null || !isFinite(bps)) return '–';
        if (bps >= 1e6) return `${(bps / 1e6).toFixed(1)} Mbps`;
        return `${Math.round(bps / 1e3)} kbps`;
    }

    function getBufferedEnd() {
        const b = videoPlayer.buffered;
        return b && b.length ? b.end(b.length - 1) : 0;
    }

    function computeSpeed() {
        const s = speedStats;
        const samples = s.samples;
        const first = samples[0];
        const last = samples[samples.length - 1];
        const spanSec = first && last ? (last.t - first.t) / 1000 : 0;

        // Tarayıcının indirme hızı: mpegts.js kendi ölçer; hls.js için parça baytlarından, diğerlerinde sunucu ölçümü
        let downloadBps = null;
        if (s.clientKBps != null && mpegtsPlayer) downloadBps = s.clientKBps * 1024 * 8;
        else if (hlsPlayer && spanSec >= 2) downloadBps = (last.bytes - first.bytes) * 8 / spanSec;
        else if (s.server && s.server.active) downloadBps = s.server.upstreamBps;

        // Gerçek zaman oranı: saniyede kaç saniyelik yayın indirildi (canlıda < 1 ise tampon erir)
        let ratio = null;
        if (s.isLive && spanSec >= 4) ratio = Math.max(0, (last.bufEnd - first.bufEnd) / spanSec);

        const bitrate = ratio && ratio > 0.3 && downloadBps ? downloadBps / ratio : null;
        return { downloadBps, ratio, bitrate, spanSec };
    }

    function getVerdict(m) {
        const server = speedStats.server;
        if (!state.currentChannel) return { level: '', text: 'Bir kanal seçin.' };
        if (!speedStats.isLive) return { level: '', text: 'Film/dizi: tampon önceden doldurulur, hız oranı ölçülmez.' };
        if (server && server.active && server.idleMs > 4000) {
            return { level: 'bad', text: `Sağlayıcıdan ${Math.round(server.idleMs / 1000)} sn'dir veri gelmiyor. Sunucu yeniden bağlanmayı deniyor.` };
        }
        if (m.ratio == null) return { level: '', text: 'Ölçülüyor...' };
        if (m.ratio >= 0.97) return { level: 'good', text: 'Bağlantı yayını rahatça taşıyor.' };

        const level = m.ratio >= 0.9 ? 'warn' : 'bad';
        if (server && server.backpressure > 0.2) {
            return { level, text: 'Bu cihazın bağlantısı yavaş: sunucu veriyi gönderemeyip bekletiyor. Daha düşük kaliteli (HD/SD) sürümü deneyin.' };
        }
        return { level, text: 'Sağlayıcı yayını gerçek zamandan yavaş gönderiyor. Başka sunucu veya kanalın HD/SD sürümünü deneyin.' };
    }

    function updateSpeedUI() {
        const m = computeSpeed();
        const verdict = getVerdict(m);
        const server = speedStats.server;

        speedTagText.textContent = state.currentChannel
            ? (m.ratio != null ? `${formatBps(m.downloadBps)} · ${m.ratio.toFixed(2)}x` : formatBps(m.downloadBps))
            : '– Mbps';
        speedTag.className = `speed-tag ${verdict.level}`;

        if (statsPanel.classList.contains('hidden')) return;

        statsVerdict.textContent = verdict.text;
        statsVerdict.className = `stats-verdict ${verdict.level}`;

        const reconnects = (server ? server.reconnects : 0) + (speedStats.clientReconnects || 0);
        const rows = [
            ['İndirme hızı', formatBps(m.downloadBps)],
            ['Yayın bit hızı (tahmini)', formatBps(m.bitrate)],
            ['Gerçek zaman oranı', m.ratio != null ? `${m.ratio.toFixed(2)}x` : '–'],
            ['Tampon', `${Math.max(0, getBufferedEnd() - videoPlayer.currentTime).toFixed(1)} sn`],
            ['Sağlayıcı → sunucu', server && server.active ? formatBps(server.upstreamBps) : '–'],
            ['Cihaz bekletmesi', server && server.active ? `%${Math.round(server.backpressure * 100)}` : '–'],
            ['Yeniden bağlanma', String(reconnects)],
            ['Düşen kare', speedStats.decodedFrames ? `${speedStats.droppedFrames} / ${speedStats.decodedFrames}` : '–'],
            ['Kaynak', server ? server.host : (state.useProxy ? '–' : 'doğrudan (proxy kapalı)')]
        ];
        statsList.innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd title="${escapeHtml(v)}">${escapeHtml(v)}</dd>`).join('');
    }

    let speedTick = 0;
    setInterval(() => {
        if (!state.currentChannel || !speedStats.startedAt) return;
        const now = Date.now();
        const s = speedStats;
        const bufEnd = getBufferedEnd();

        // Oynatıcı yeniden başlatıldıysa (tampon sıfırlandı) pencereyi baştan başlat
        const prev = s.samples[s.samples.length - 1];
        if (prev && bufEnd < prev.bufEnd - 1) s.samples = [];
        s.samples.push({ t: now, bufEnd, bytes: s.hlsBytes });
        while (s.samples.length > 2 && now - s.samples[0].t > SPEED_WINDOW_MS) s.samples.shift();

        if (s.sid && speedTick++ % 2 === 0) {
            const sid = s.sid;
            fetch(`/api/proxy/stats?sid=${sid}`)
                .then(r => r.json())
                .then(data => { if (speedStats.sid === sid && data.found) speedStats.server = data; })
                .catch(() => {});
        }
        updateSpeedUI();
    }, 1000);

    function toggleStatsPanel(force) {
        const show = force !== undefined ? force : statsPanel.classList.contains('hidden');
        statsPanel.classList.toggle('hidden', !show);
        try { localStorage.setItem('iptv_stats_panel', show ? '1' : '0'); } catch (e) {}
        updateSpeedUI();
    }

    speedTag.addEventListener('click', () => toggleStatsPanel());
    statsCloseBtn.addEventListener('click', () => toggleStatsPanel(false));
    try {
        if (localStorage.getItem('iptv_stats_panel') === '1') statsPanel.classList.remove('hidden');
    } catch (e) {}
    resetSpeedStats(null, false);

    // Live Buffer Health Monitor
    const bufferHealthEl = document.getElementById('buffer-health');
    const bufferModeSelect = document.getElementById('buffer-mode-select');

    if (bufferModeSelect) {
        bufferModeSelect.addEventListener('change', (e) => {
            state.bufferMode = e.target.value;
            console.log('Buffer modu değiştirildi:', state.bufferMode);
            if (state.currentChannel) {
                playChannel(state.currentChannel, state.currentChannelIndex);
            }
        });
    }

    setInterval(() => {
        if (!videoPlayer || videoPlayer.paused || !bufferHealthEl) return;
        try {
            if (videoPlayer.buffered && videoPlayer.buffered.length > 0) {
                const currentTime = videoPlayer.currentTime;
                let bufferedEnd = 0;
                for (let i = 0; i < videoPlayer.buffered.length; i++) {
                    if (videoPlayer.buffered.start(i) <= currentTime && currentTime <= videoPlayer.buffered.end(i)) {
                        bufferedEnd = videoPlayer.buffered.end(i);
                        break;
                    }
                }
                const bufferSeconds = Math.max(0, bufferedEnd - currentTime);
                bufferHealthEl.innerHTML = `<i class="fa-solid fa-database"></i> ${bufferSeconds.toFixed(1)} sn`;
                
                // Color coding for buffer health
                if (bufferSeconds > 5) {
                    bufferHealthEl.style.color = '#34d399'; // Green
                } else if (bufferSeconds > 2) {
                    bufferHealthEl.style.color = '#f59e0b'; // Yellow
                } else {
                    bufferHealthEl.style.color = '#ef4444'; // Red
                }
            } else {
                bufferHealthEl.innerHTML = `<i class="fa-solid fa-database"></i> 0.0 sn`;
            }
        } catch (e) {
            // ignore range error
        }
    }, 500);

    function playNativeVideo(src, format, isTranscodeAttempt = false) {
        playerOverlay.classList.add('hidden');
        errorOverlay.classList.add('hidden');

        videoPlayer.src = src;
        videoPlayer.play().catch(err => {
            console.error('Native video oynatılamadı:', err);
            if (!isTranscodeAttempt && state.currentChannel) {
                console.log('⚡ MKV/VOD doğrudan oynatılamadı. FFmpeg Remux otomatik başlatılıyor...');
                startFFmpegTranscode(state.currentChannel);
            } else {
                showError('Yayın yüklenemedi. Tarayıcınız bu video/ses kodeğini (ör. AC3/HEVC) desteklemiyor olabilir veya sunucu bağlantısı başarısız.');
            }
        });
    }

    videoPlayer.addEventListener('playing', () => {
        playerOverlay.classList.add('hidden');
        errorOverlay.classList.add('hidden');
        hideBuffering();
    });

    // Oynatma sırasında tampon boşalırsa kısa bir gösterge göster
    videoPlayer.addEventListener('waiting', () => {
        if (state.currentChannel && !videoPlayer.paused && errorOverlay.classList.contains('hidden')) {
            showBuffering('Arabelleğe alınıyor...', '');
        }
    });

    videoPlayer.addEventListener('error', (e) => {
        // Clear veya reset işlemlerindeki sahte error olaylarını yoksay
        if (!videoPlayer.src || videoPlayer.src === window.location.href) return;

        if (state.currentChannel && !videoPlayer.src.includes('/api/transcode')) {
            console.log('⚡ Native video hatası alındı. FFmpeg Remux otomatik başlatılıyor...');
            startFFmpegTranscode(state.currentChannel);
        } else if (state.currentChannel && videoPlayer.src.includes('/api/transcode')) {
            showError('FFmpeg Dönüştürme Hatası: Yayın akışı alınamadı veya sunucu bağlantısı kesildi.');
        }
    });

    // Tarayıcı HEVC (H.265) çözebiliyor mu? Chrome (donanım desteğiyle) çözer, Brave/Firefox çözemez.
    // Desteklemiyorsa sunucu HEVC kaynakları H.264'e dönüştürür.
    const supportsHevc = (() => {
        try {
            const ms = window.MediaSource || window.ManagedMediaSource;
            return !!ms && ['hvc1.2.4.L153.B0', 'hvc1.1.6.L153.B0'].every(c => ms.isTypeSupported(`video/mp4; codecs="${c}"`));
        } catch (e) {
            return false;
        }
    })();
    const hlsCodecParam = supportsHevc ? '' : '&h264=1';
    console.log(`HEVC desteği: ${supportsHevc ? 'var' : 'yok (H.264 dönüştürme kullanılacak)'}`);

    let currentHlsConvertUrl = null;
    let hlsKeepAliveTimer = null;

    function startHlsKeepAlive(targetUrl) {
        stopHlsKeepAlive(true);
        currentHlsConvertUrl = targetUrl;
        
        sendHlsKeepAlive(targetUrl);

        hlsKeepAliveTimer = setInterval(() => {
            if (currentHlsConvertUrl) {
                sendHlsKeepAlive(currentHlsConvertUrl);
            }
        }, 10000);
    }

    function sendHlsKeepAlive(targetUrl) {
        if (!targetUrl) return;
        fetch(`/api/hls/keepalive?url=${encodeURIComponent(targetUrl)}${hlsCodecParam}`)
            .catch(() => {});
    }

    function stopHlsKeepAlive(notifyServer = true) {
        if (hlsKeepAliveTimer) {
            clearInterval(hlsKeepAliveTimer);
            hlsKeepAliveTimer = null;
        }

        if (notifyServer && currentHlsConvertUrl) {
            const urlToStop = currentHlsConvertUrl;
            currentHlsConvertUrl = null;
            try {
                if (navigator.sendBeacon) {
                    navigator.sendBeacon(`/api/hls/stop?url=${encodeURIComponent(urlToStop)}${hlsCodecParam}`);
                } else {
                    fetch(`/api/hls/stop?url=${encodeURIComponent(urlToStop)}${hlsCodecParam}`, { method: 'POST', keepalive: true }).catch(() => {});
                }
            } catch (e) {}
        } else {
            currentHlsConvertUrl = null;
        }
    }

    window.addEventListener('beforeunload', () => {
        stopHlsKeepAlive(true);
    });

    function playHlsStream(hlsUrl) {
        destroyPlayers(false); // Player'ları sıfırla ama henüz keepalive'ı kapatma
        playerOverlay.classList.add('hidden');
        errorOverlay.classList.add('hidden');

        const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
        const bufferProfile = state.bufferMode || 'smooth';
        const hlsConfig = {
            enableWorker: true,
            lowLatencyMode: bufferProfile === 'low',
            // Tampon sınırlarını yükselterek ağdan ve diskten çok daha hızlı ve önden çekmesini sağla
            maxBufferLength: isMobile ? 60 : (bufferProfile === 'smooth' ? 180 : (bufferProfile === 'balanced' ? 90 : 30)),
            maxMaxBufferLength: isMobile ? 180 : (bufferProfile === 'smooth' ? 600 : (bufferProfile === 'balanced' ? 300 : 60)),
            maxBufferSize: isMobile ? 64 * 1024 * 1024 : (bufferProfile === 'smooth' ? 256 * 1024 * 1024 : 128 * 1024 * 1024),
            backBufferLength: 90,
            progressive: true,
            highBufferWatchdogPeriod: 1,
            nudgeOffset: 0.1,
            nudgeMaxRetry: 5,
            maxFragLookUpTolerance: 0.25,
            fragLoadingTimeOut: 30000,
            manifestLoadingTimeOut: 60000, // FFmpeg ilk segmenti üretene kadar /api/hls/convert bekletir
            levelLoadingTimeOut: 15000
        };

        hlsPlayer = new Hls(hlsConfig);
        hlsPlayer.loadSource(hlsUrl);
        hlsPlayer.attachMedia(videoPlayer);

        hlsPlayer.on(Hls.Events.FRAG_LOADED, (event, data) => {
            speedStats.hlsBytes += (data.frag && data.frag.stats && data.frag.stats.loaded) || 0;
        });

        hlsPlayer.on(Hls.Events.MANIFEST_PARSED, () => {
            videoPlayer.play().catch(err => console.log('HLS Autoplay engellendi:', err));
        });

        hlsPlayer.on(Hls.Events.ERROR, (event, data) => {
            if (data.fatal) {
                console.warn('HLS Hatası:', data.type, data.details);
                switch (data.type) {
                    case Hls.ErrorTypes.NETWORK_ERROR:
                        console.log('HLS Ağ hatası kurtarılıyor...');
                        hlsPlayer.startLoad();
                        break;
                    case Hls.ErrorTypes.MEDIA_ERROR:
                        console.log('HLS Medya hatası kurtarılıyor...');
                        hlsPlayer.recoverMediaError();
                        break;
                    default:
                        showError('HLS VOD akışı yüklenemedi: ' + data.details);
                        break;
                }
            }
        });
    }

    function startFFmpegTranscode(channel) {
        if (!channel) return;
        playerOverlay.classList.add('hidden');
        errorOverlay.classList.add('hidden');

        startHlsKeepAlive(channel.url);
        showBuffering('Video hazırlanıyor...', 'Film / dizi sunucuda dönüştürülüyor, bu işlem 10-20 sn sürebilir');

        const hlsConvertUrl = new URL(`/api/hls/convert?url=${encodeURIComponent(channel.url)}${hlsCodecParam}`, window.location.href).href;
        console.log('🚀 FFmpeg HLS VOD Akışı Oynatılıyor:', hlsConvertUrl);
        playHlsStream(hlsConvertUrl);
    }

    function tryDirectFallback(originalUrl) {
        if (state.useProxy) {
            console.log('Direct fallback deneniyor...');
            videoPlayer.src = originalUrl;
            videoPlayer.play().catch(err => showError('Yayın yüklenemedi: ' + err.message));
        } else {
            showError('Yayın yüklenemedi.');
        }
    }

    function destroyPlayers(stopKeepAlive = true) {
        if (stopKeepAlive) {
            stopHlsKeepAlive(true);
        }
        clearTimeout(liveRetryTimer);
        liveRetryTimer = null;
        currentLiveUrl = null;
        if (hlsPlayer) {
            hlsPlayer.destroy();
            hlsPlayer = null;
        }
        if (mpegtsPlayer) {
            mpegtsPlayer.destroy();
            mpegtsPlayer = null;
        }
        videoPlayer.pause();
        videoPlayer.removeAttribute('src');
        videoPlayer.load();
    }

    function showError(msg) {
        errorMessage.textContent = msg || 'Yayın sunucusuna bağlanılamadı.';
        hideBuffering();
        errorOverlay.classList.remove('hidden');
    }

    // Pagination Handlers
    prevPageBtn.addEventListener('click', () => {
        if (state.page > 1) {
            state.page--;
            loadChannels();
        }
    });

    nextPageBtn.addEventListener('click', () => {
        if (state.page < state.totalPages) {
            state.page++;
            loadChannels();
        }
    });

    function updatePaginationUI() {
        pageInfoEl.textContent = `${state.page} / ${state.totalPages}`;
        prevPageBtn.disabled = state.page <= 1;
        nextPageBtn.disabled = state.page >= state.totalPages;
    }

    // Search Handlers
    let searchDebounceTimer;
    searchInput.addEventListener('input', (e) => {
        const val = e.target.value.trim();
        state.searchQuery = val;
        clearSearchBtn.classList.toggle('hidden', val.length === 0);
        searchHint.classList.toggle('hidden', val.length > 0);

        clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(() => {
            state.page = 1;
            loadChannels();
        }, 300);
    });

    function clearSearch() {
        searchInput.value = '';
        state.searchQuery = '';
        clearSearchBtn.classList.add('hidden');
        searchHint.classList.remove('hidden');
        state.page = 1;
        loadChannels();
    }

    clearSearchBtn.addEventListener('click', () => {
        clearSearch();
        searchInput.focus();
    });

    searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            if (searchInput.value) clearSearch();
            else searchInput.blur();
        } else if (e.key === 'Enter' || e.key === 'ArrowDown') {
            // Arama sonuçlarındaki ilk öğeye geç
            const first = channelListEl.querySelector('.channel-item');
            if (first) {
                e.preventDefault();
                first.focus();
            }
        }
    });

    // Liste içinde yön tuşlarıyla gezinme
    channelListEl.addEventListener('keydown', (e) => {
        const item = e.target.closest('.channel-item');
        if (!item || e.target !== item) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            e.stopPropagation();
            const sibling = e.key === 'ArrowDown' ? item.nextElementSibling : item.previousElementSibling;
            if (sibling) sibling.focus();
            else if (e.key === 'ArrowUp') searchInput.focus();
        }
    });

    // Category Selector Handler
    categorySelect.addEventListener('change', (e) => {
        state.selectedGroup = e.target.value;
        state.page = 1;
        loadChannels();
    });

    // Tabs (Tümü / Favoriler / Son İzlenenler)
    const tabs = { all: tabAll, fav: tabFav, recent: tabRecent };

    function setActiveTab(tabName) {
        Object.entries(tabs).forEach(([name, btn]) => {
            btn.classList.toggle('active', name === tabName);
            btn.setAttribute('aria-selected', name === tabName);
        });
        state.activeTab = tabName;
        state.page = 1;
        loadChannels();
    }

    tabAll.addEventListener('click', () => setActiveTab('all'));
    tabFav.addEventListener('click', () => setActiveTab('fav'));
    tabRecent.addEventListener('click', () => setActiveTab('recent'));

    // Proxy Mode Checkbox
    proxyModeCheckbox.addEventListener('change', (e) => {
        state.useProxy = e.target.checked;
        if (state.currentChannel) {
            playChannel(state.currentChannel, state.currentChannelIndex);
        }
    });

    // Favorites Logic
    // Kanal id'leri M3U yeniden yüklenince değişebildiği için URL ile karşılaştır
    function isSameChannel(a, b) {
        return !!a && !!b && (a.url ? a.url === b.url : a.id === b.id);
    }

    function isFavorite(channel) {
        return state.favorites.some(f => isSameChannel(f, channel));
    }

    function addToRecent(channel) {
        const entry = { id: channel.id, name: channel.name, logo: channel.logo, group: channel.group, url: channel.url };
        state.recent = [entry, ...state.recent.filter(c => !isSameChannel(c, channel))].slice(0, RECENT_LIMIT);
        writeStoredList('iptv_recent', state.recent);
    }

    function toggleFavorite(channel) {
        if (isFavorite(channel)) {
            state.favorites = state.favorites.filter(f => !isSameChannel(f, channel));
            showToast('<i class="fa-regular fa-star"></i> Favorilerden çıkarıldı');
        } else {
            state.favorites.push(channel);
            showToast('<i class="fa-solid fa-star"></i> Favorilere eklendi');
        }
        writeStoredList('iptv_favs', state.favorites);
        updateFavCount();

        if (state.currentChannel && isSameChannel(state.currentChannel, channel)) {
            const isFav = isFavorite(channel);
            favToggleBtn.innerHTML = `<i class="fa-${isFav ? 'solid' : 'regular'} fa-star"></i>`;
            favToggleBtn.classList.toggle('fav', isFav);
        }

        if (state.activeTab === 'fav') {
            loadChannels();
        }
    }

    favToggleBtn.addEventListener('click', () => {
        if (state.currentChannel) {
            toggleFavorite(state.currentChannel);
            renderChannels();
        }
    });

    function updateFavCount() {
        favCountEl.textContent = state.favorites.length;
    }

    // Quick Channel Nav Buttons
    prevChannelBtn.addEventListener('click', playPrevChannel);
    nextChannelBtn.addEventListener('click', playNextChannel);

    function playPrevChannel() {
        if (state.channels.length === 0) return;
        let newIdx = state.currentChannelIndex - 1;
        if (newIdx < 0) newIdx = state.channels.length - 1;
        playChannel(state.channels[newIdx], newIdx);
    }

    function playNextChannel() {
        if (state.channels.length === 0) return;
        let newIdx = state.currentChannelIndex + 1;
        if (newIdx >= state.channels.length) newIdx = 0;
        playChannel(state.channels[newIdx], newIdx);
    }

    // Extra Player Controls
    async function togglePip() {
        try {
            if (document.pictureInPictureElement) {
                await document.exitPictureInPicture();
            } else if (document.pictureInPictureEnabled) {
                await videoPlayer.requestPictureInPicture();
            }
        } catch (err) {
            console.error('PiP hatası:', err);
        }
    }

    pipBtn.addEventListener('click', togglePip);

    const aspectModes = [
        { fit: 'contain', label: 'Sığdır' },
        { fit: 'cover', label: 'Doldur' },
        { fit: 'fill', label: 'Uzat' }
    ];
    let currentAspectIdx = 0;

    function cycleAspect() {
        currentAspectIdx = (currentAspectIdx + 1) % aspectModes.length;
        const mode = aspectModes[currentAspectIdx];
        videoPlayer.style.objectFit = mode.fit;
        aspectLabel.textContent = mode.label;
        showToast(`<i class="fa-solid fa-crop-simple"></i> Görüntü: ${mode.label}`);
    }

    aspectBtn.addEventListener('click', cycleAspect);

    fullscreenBtn.addEventListener('click', toggleFullscreen);

    function toggleFullscreen() {
        if (!document.fullscreenElement) {
            videoPlayer.parentElement.requestFullscreen().catch(err => console.error(err));
        } else {
            document.exitFullscreen();
        }
    }

    retryBtn.addEventListener('click', () => {
        if (state.currentChannel) {
            playChannel(state.currentChannel, state.currentChannelIndex);
        }
    });

    if (transcodeBtn) {
        transcodeBtn.addEventListener('click', () => {
            if (state.currentChannel) {
                startFFmpegTranscode(state.currentChannel, true);
            }
        });
    }

    // Keyboard Shortcuts
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            shortcutsModal.classList.add('hidden');
            serversModal.classList.add('hidden');
            closeSettings();
            closeSidebar();
        }

        if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        // Listede bir öğe odaklıyken Enter / yön tuşları listeye aittir
        if (document.activeElement.classList.contains('channel-item') && ['ArrowUp', 'ArrowDown', 'Enter'].includes(e.key)) return;

        switch (e.key) {
            case '/':
                e.preventDefault();
                openSidebar();
                searchInput.focus();
                searchInput.select();
                return;
            case '?':
                shortcutsModal.classList.remove('hidden');
                return;
            case 'p':
            case 'P':
                togglePip();
                return;
            case 'a':
            case 'A':
                cycleAspect();
                return;
            case 'i':
            case 'I':
                toggleStatsPanel();
                return;
        }

        switch (e.key) {
            case 'ArrowUp':
                e.preventDefault();
                playPrevChannel();
                break;
            case 'ArrowDown':
                e.preventDefault();
                playNextChannel();
                break;
            case 'ArrowRight':
                e.preventDefault();
                videoPlayer.currentTime = Math.min(videoPlayer.duration || Infinity, videoPlayer.currentTime + 10);
                break;
            case 'ArrowLeft':
                e.preventDefault();
                videoPlayer.currentTime = Math.max(0, videoPlayer.currentTime - 10);
                break;
            case ' ':
                e.preventDefault();
                if (videoPlayer.paused) videoPlayer.play();
                else videoPlayer.pause();
                break;
            case 'f':
            case 'F':
                toggleFullscreen();
                break;
            case 'm':
            case 'M':
                videoPlayer.muted = !videoPlayer.muted;
                break;
        }
    });

    // Shortcuts Modal Handlers
    btnShortcuts.addEventListener('click', () => shortcutsModal.classList.remove('hidden'));
    closeModalBtn.addEventListener('click', () => shortcutsModal.classList.add('hidden'));
    shortcutsModal.addEventListener('click', (e) => {
        if (e.target === shortcutsModal) shortcutsModal.classList.add('hidden');
    });

    // Sidebar drawer (mobil)
    const mobileQuery = window.matchMedia('(max-width: 900px)');

    function openSidebar() {
        if (mobileQuery.matches) document.body.classList.add('sidebar-open');
    }

    function closeSidebar() {
        document.body.classList.remove('sidebar-open');
    }

    sidebarOpenBtn.addEventListener('click', openSidebar);
    sidebarCloseBtn.addEventListener('click', closeSidebar);
    sidebarBackdrop.addEventListener('click', closeSidebar);

    // Settings popover
    function closeSettings() {
        settingsPopover.classList.add('hidden');
        settingsBtn.setAttribute('aria-expanded', 'false');
    }

    settingsBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const willOpen = settingsPopover.classList.contains('hidden');
        settingsPopover.classList.toggle('hidden', !willOpen);
        settingsBtn.setAttribute('aria-expanded', String(willOpen));
    });

    document.addEventListener('click', (e) => {
        if (!settingsPopover.classList.contains('hidden') && !e.target.closest('.settings-anchor')) {
            closeSettings();
        }
    });

    // Utility Helpers
    function showBuffering(title, text) {
        bufferingTitle.textContent = title;
        bufferingText.textContent = text || '';
        bufferingText.classList.toggle('hidden', !text);
        bufferingOverlay.classList.remove('hidden');
    }

    function hideBuffering() {
        bufferingOverlay.classList.add('hidden');
    }

    let toastTimer;
    function showToast(html) {
        toastEl.innerHTML = html;
        toastEl.classList.remove('hidden');
        // Animasyonu yeniden başlat
        toastEl.style.animation = 'none';
        void toastEl.offsetWidth;
        toastEl.style.animation = '';
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 1800);
    }

    function updateResultInfo() {
        const total = state.totalItems.toLocaleString('tr-TR');
        const label = state.activeTab === 'fav' ? 'favori' : (state.activeTab === 'recent' ? 'son izlenen' : 'sonuç');
        resultInfoEl.textContent = state.totalItems > 0 ? `${total} ${label}` : '';
    }

    function showLoading(show) {
        loadingSpinner.classList.toggle('hidden', !show);
    }

    function getInitials(name) {
        if (!name) return 'TV';
        const cleaned = name.replace(/TR:|HD|FHD|1080p|4K|720p/gi, '').trim();
        return cleaned.substring(0, 2).toUpperCase() || 'TV';
    }

    function escapeHtml(str) {
        if (!str) return '';
        return str.replace(/[&<>"']/g, match => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        }[match]));
    }
});
