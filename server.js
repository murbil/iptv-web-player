const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { URL } = require('url');
const { spawn } = require('child_process');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Yazılabilir veri klasörü: sunucu listesi, M3U önbelleği ve HLS önbelleği burada durur.
// Masaüstü başlatıcısı IPTV_DATA_DIR verir (kod güncellenirken veri korunur); yoksa proje klasörü kullanılır.
const DATA_DIR = process.env.IPTV_DATA_DIR || __dirname;
fs.mkdirSync(DATA_DIR, { recursive: true });

// Sunucu (M3U kaynağı) listesi servers.json içinde tutulur: { active, servers: [{ id, name, url }] }
// Bu dosya kullanıcıya özeldir (adreslerde hesap bilgisi bulunur) ve depoya eklenmez.
// Dosya yoksa uygulama boş listeyle açılır; kullanıcı arayüzden kendi sunucusunu ekler.
const SERVERS_PATH = path.join(DATA_DIR, 'servers.json');

function readServersConfig() {
    try {
        const cfg = JSON.parse(fs.readFileSync(SERVERS_PATH, 'utf-8'));
        if (Array.isArray(cfg.servers)) return { active: cfg.active || null, servers: cfg.servers };
    } catch (e) {}
    return { active: null, servers: [] };
}

function writeServersConfig() {
    fs.writeFileSync(SERVERS_PATH, JSON.stringify(serversConfig, null, 2), 'utf-8');
}

function getActiveServer() {
    return serversConfig.servers.find(s => s.id === serversConfig.active) || serversConfig.servers[0];
}

function getCachePath(server) {
    return path.join(DATA_DIR, `tv_channels_${server.id}.m3u`);
}

function publicServerInfo(server) {
    let host = '';
    try { host = new URL(server.url).host; } catch (e) {}
    return { id: server.id, name: server.name, host, cached: fs.existsSync(getCachePath(server)) };
}

let serversConfig = readServersConfig();

let channels = [];
let groupsMap = new Map();
let isLoaded = false;
let loadError = null;
let isRefreshing = false;
let loadToken = 0; // Sunucu değişince eski indirmelerin sonucunu yok saymak için

// Remote M3U Fetcher with HTTP/HTTPS redirect support
function fetchRemoteM3U(targetUrl, maxRedirects = 5) {
    return new Promise((resolve, reject) => {
        if (maxRedirects <= 0) return reject(new Error('Çok fazla yönlendirme'));

        const parsed = new URL(targetUrl);
        const client = parsed.protocol === 'https:' ? https : http;

        const req = client.get(targetUrl, {
            headers: {
                'User-Agent': 'VLC/3.0.18',
                'Accept': '*/*'
            }
        }, (res) => {
            if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
                let redirectUrl = res.headers.location;
                if (redirectUrl.startsWith('/')) {
                    redirectUrl = `${parsed.protocol}//${parsed.host}${redirectUrl}`;
                }
                return fetchRemoteM3U(redirectUrl, maxRedirects - 1).then(resolve).catch(reject);
            }

            if (res.statusCode !== 200) {
                return reject(new Error(`HTTP ${res.statusCode}`));
            }

            let data = '';
            res.setEncoding('utf-8');
            res.on('data', chunk => data += chunk);
            res.on('end', () => resolve(data));
        });

        req.on('error', reject);
        req.setTimeout(45000, () => {
            req.destroy();
            reject(new Error('Zaman aşımı (45s)'));
        });
    });
}

function parseM3UContent(fileContent) {
    console.time('⚡ M3U Parsing');
    try {
        const lines = fileContent.split(/\r?\n/);
        
        channels = [];
        groupsMap = new Map();
        
        let currentItem = null;
        let idCounter = 1;

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (!line) continue;

            if (line.startsWith('#EXTINF:')) {
                currentItem = {
                    id: idCounter++,
                    name: 'Bilinmeyen Kanal',
                    logo: '',
                    group: 'Genel',
                    tvgId: ''
                };

                const groupMatch = line.match(/group-title="([^"]*)"/i);
                if (groupMatch && groupMatch[1]) {
                    currentItem.group = groupMatch[1].trim();
                }

                const logoMatch = line.match(/tvg-logo="([^"]*)"/i);
                if (logoMatch && logoMatch[1]) {
                    currentItem.logo = logoMatch[1].trim();
                }

                const commaIdx = line.indexOf(',');
                if (commaIdx !== -1) {
                    currentItem.name = line.substring(commaIdx + 1).trim();
                } else {
                    const nameMatch = line.match(/tvg-name="([^"]*)"/i);
                    if (nameMatch && nameMatch[1]) {
                        currentItem.name = nameMatch[1].trim();
                    }
                }
            } else if (!line.startsWith('#') && currentItem) {
                currentItem.url = line;
                channels.push(currentItem);

                const grp = currentItem.group || 'Genel';
                groupsMap.set(grp, (groupsMap.get(grp) || 0) + 1);

                currentItem = null;
            }
        }

        isLoaded = true;
        loadError = null;
        console.timeEnd('⚡ M3U Parsing');
        console.log(`✅ Toplam ${channels.length} kanal ve ${groupsMap.size} kategori yüklendi.`);
    } catch (err) {
        loadError = 'M3U ayrıştırma hatası: ' + err.message;
        console.error(loadError);
    }
}

// Yerel önbelleği hemen yükler, uzak listeyi arka planda indirir.
// Önbellek yoksa dönen promise uzak indirme bitene kadar bekler.
function loadAndParseM3U(forceRemote = false) {
    const server = getActiveServer();
    const token = ++loadToken;
    if (!server) {
        // Henüz sunucu eklenmemiş: boş listeyle bekle
        channels = [];
        groupsMap = new Map();
        isLoaded = false;
        isRefreshing = false;
        loadError = null;
        return Promise.resolve();
    }
    const cachePath = getCachePath(server);
    let hasCache = false;

    if (!forceRemote && fs.existsSync(cachePath)) {
        console.log(`📄 [${server.name}] Yerel M3U önbellek dosyası okunuyor...`);
        parseM3UContent(fs.readFileSync(cachePath, 'utf-8'));
        hasCache = true;
    } else if (!forceRemote) {
        // Önbellek yoksa önceki sunucunun kanalları gösterilmesin
        channels = [];
        groupsMap = new Map();
        isLoaded = false;
    }

    isRefreshing = true;
    console.log(`🌐 [${server.name}] Uzak M3U Listesi İndiriliyor: ${server.url}`);
    const remote = fetchRemoteM3U(server.url).then(m3uContent => {
        if (token !== loadToken) return;
        if (m3uContent && m3uContent.includes('#EXTINF')) {
            fs.writeFileSync(cachePath, m3uContent, 'utf-8');
            console.log(`✅ Uzak M3U indirildi ve yerel önbellek dosyasına yazıldı (${(m3uContent.length / 1024 / 1024).toFixed(2)} MB).`);
            parseM3UContent(m3uContent);
        } else {
            console.warn('⚠️ Uzak M3U verisi geçersiz, mevcut liste kullanılmaya devam ediliyor.');
            if (!isLoaded) loadError = `${server.name}: sunucu geçerli bir M3U listesi döndürmedi.`;
        }
    }).catch(err => {
        if (token !== loadToken) return;
        console.warn(`⚠️ Uzak M3U indirilemedi (${err.message}). ${isLoaded ? 'Mevcut liste kullanılıyor.' : ''}`);
        if (!isLoaded) loadError = `${server.name}: liste indirilemedi (${err.message}).`;
    }).finally(() => {
        if (token === loadToken) isRefreshing = false;
    });

    return hasCache ? Promise.resolve() : remote;
}

// Initial load
loadAndParseM3U();

// API Endpoints
app.get('/api/status', (req, res) => {
    res.json({
        isLoaded,
        isRefreshing,
        activeServer: serversConfig.active,
        hasServers: serversConfig.servers.length > 0,
        totalChannels: channels.length,
        totalGroups: groupsMap.size,
        error: loadError
    });
});

app.get('/api/servers', (req, res) => {
    const active = getActiveServer();
    res.json({
        active: active ? active.id : null,
        servers: serversConfig.servers.map(publicServerInfo)
    });
});

app.post('/api/servers/active', async (req, res) => {
    const { id } = req.body || {};
    if (!serversConfig.servers.some(s => s.id === id)) {
        return res.status(404).json({ error: 'Sunucu bulunamadı' });
    }
    serversConfig.active = id;
    writeServersConfig();
    await loadAndParseM3U();
    res.json({ ok: isLoaded, active: id, totalChannels: channels.length, error: isLoaded ? null : loadError });
});

app.post('/api/servers/refresh', async (req, res) => {
    if (!getActiveServer()) {
        return res.status(400).json({ ok: false, totalChannels: 0, error: 'Önce bir sunucu ekleyin' });
    }
    await loadAndParseM3U(true);
    res.json({ ok: isLoaded, totalChannels: channels.length, error: loadError });
});

app.post('/api/servers', async (req, res) => {
    const name = String((req.body || {}).name || '').trim();
    const url = String((req.body || {}).url || '').trim();
    try {
        const parsed = new URL(url);
        if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error();
    } catch (e) {
        return res.status(400).json({ error: 'Geçerli bir http(s) M3U adresi girin' });
    }
    const base = (name || new URL(url).hostname).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'sunucu';
    let id = base;
    for (let n = 2; serversConfig.servers.some(s => s.id === id); n++) id = `${base}-${n}`;

    const server = { id, name: name || new URL(url).hostname, url };
    const isFirst = !getActiveServer();
    serversConfig.servers.push(server);

    if (!isFirst) {
        writeServersConfig();
        return res.json(publicServerInfo(server));
    }

    // İlk sunucu: hemen etkinleştir ve listeyi yükle. Yüklenemezse sunucu eklenmez,
    // böylece yanlış yazılmış bir adres silinemeyen "aktif" sunucu olarak kalmaz.
    serversConfig.active = id;
    await loadAndParseM3U();
    if (!isLoaded) {
        const error = loadError || 'Liste yüklenemedi';
        serversConfig.servers = serversConfig.servers.filter(s => s.id !== id);
        serversConfig.active = null;
        await loadAndParseM3U();
        return res.status(400).json({ error: `${error} Adresi kontrol edip yeniden deneyin.` });
    }
    writeServersConfig();
    res.json({ ...publicServerInfo(server), activated: true, totalChannels: channels.length });
});

app.delete('/api/servers/:id', (req, res) => {
    const { id } = req.params;
    if (id === serversConfig.active) {
        return res.status(400).json({ error: 'Aktif sunucu silinemez' });
    }
    const server = serversConfig.servers.find(s => s.id === id);
    if (!server) return res.status(404).json({ error: 'Sunucu bulunamadı' });

    serversConfig.servers = serversConfig.servers.filter(s => s.id !== id);
    writeServersConfig();
    fs.rm(getCachePath(server), { force: true }, () => {});
    res.json({ ok: true });
});

app.get('/api/groups', (req, res) => {
    const groupsList = Array.from(groupsMap.entries()).map(([name, count]) => ({
        name,
        count
    })).sort((a, b) => b.count - a.count);

    res.json(groupsList);
});

app.get('/api/channels', (req, res) => {
    let { group, search, page, limit } = req.query;

    page = parseInt(page) || 1;
    limit = parseInt(limit) || 100;
    if (limit > 2000) limit = 2000; // max cap for performance

    let filtered = channels;

    if (group && group !== 'HEPSİ') {
        filtered = filtered.filter(c => c.group === group);
    }

    if (search) {
        const query = search.toLowerCase();
        filtered = filtered.filter(c => 
            c.name.toLowerCase().includes(query) || 
            c.group.toLowerCase().includes(query)
        );
    }

    const total = filtered.length;
    const totalPages = Math.ceil(total / limit) || 1;
    const startIndex = (page - 1) * limit;
    const paginatedItems = filtered.slice(startIndex, startIndex + limit);

    res.json({
        total,
        page,
        limit,
        totalPages,
        channels: paginatedItems
    });
});

// Video Stream Proxy to bypass CORS, Mixed Content & 302 Redirect issues
// Canlı yayınlarda (live=1) sağlayıcı bağlantısı koparsa veya veri kesilirse, izleyici bağlantısı açık
// tutularak sağlayıcıya yeniden bağlanılır; oynatıcı yayının koptuğunu fark etmez.
const LIVE_IDLE_TIMEOUT_MS = 10000;   // Bu süre veri gelmezse bağlantı yenilenir
const LIVE_MAX_FAILURES = 6;          // Art arda başarısız yeniden bağlanma sınırı
const LIVE_STABLE_MS = 5000;          // Bu kadar sorunsuz akıştan sonra hata sayacı sıfırlanır

const proxyStats = new Map(); // sid -> { host, live, bytes, startedAt, lastDataAt, pausedMs, pausedSince, reconnects, closedAt }

function scheduleLiveReconnect(ctx, reason) {
    if (ctx.closed || ctx.reconnecting) return;
    ctx.upstreamRes = null;
    if (ctx.upstreamReq) ctx.upstreamReq.destroy();

    ctx.failures++;
    if (ctx.failures > LIVE_MAX_FAILURES) {
        console.warn(`❌ Canlı yayına ${LIVE_MAX_FAILURES} denemede bağlanılamadı (${reason}), vazgeçiliyor.`);
        ctx.res.end();
        return;
    }

    ctx.reconnecting = true;
    ctx.stats.reconnects++;
    const delay = Math.min(500 * (ctx.failures - 1), 3000); // ilk deneme beklemeden
    console.warn(`⚠️ Canlı yayın koptu (${reason}), ${delay} ms sonra yeniden bağlanılıyor (${ctx.failures}/${LIVE_MAX_FAILURES})`);
    setTimeout(() => {
        ctx.reconnecting = false;
        if (!ctx.closed) proxyStream(ctx.originalUrl, ctx.req, ctx.res, 5, ctx);
    }, delay);
}

// MPEG-TS paket hizalama: canlı akışta bağlantı paket ortasında koparsa yarım paket sonraki bağlantının
// verisini kaydırır ve oynatıcı senkronu kaybeder. Bu yüzden yalnızca tam 188 baytlık paketler iletilir,
// her yeni bağlantıda da ardışık 0x47 senkron baytları aranarak paket başından başlanır.
const TS_PACKET_SIZE = 188;
const TS_SYNC_SEARCH_LIMIT = 64 * 1024; // Bu kadar veride senkron bulunamazsa akış TS değildir, olduğu gibi iletilir

function findTsSync(buf) {
    for (let i = 0; i + TS_PACKET_SIZE * 2 < buf.length; i++) {
        if (buf[i] === 0x47 && buf[i + TS_PACKET_SIZE] === 0x47 && buf[i + TS_PACKET_SIZE * 2] === 0x47) return i;
    }
    return -1;
}

function createTsAligner() {
    let pending = Buffer.alloc(0);
    let synced = false;
    const align = (chunk) => {
        if (align.passthrough) return chunk;
        pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
        if (!synced) {
            const offset = findTsSync(pending);
            if (offset < 0) {
                if (pending.length > TS_SYNC_SEARCH_LIMIT) {
                    align.passthrough = true;
                    const all = pending;
                    pending = Buffer.alloc(0);
                    return all;
                }
                return null;
            }
            pending = pending.subarray(offset);
            synced = true;
        }
        const usable = pending.length - (pending.length % TS_PACKET_SIZE);
        if (!usable) return null;
        const out = pending.subarray(0, usable);
        pending = pending.subarray(usable);
        return out;
    };
    align.passthrough = false;
    return align;
}

// Tekrarlanan veriyi ayıkla: sağlayıcı her yeni bağlantıda birkaç saniye geriden başlar. Bu kısım oynatıcıya
// tekrar gönderilirse tampondaki oynatılmamış verinin üstüne yazılır ve yayın takılır. Her PID için son
// iletilen PES'in zaman damgası (DTS, yoksa PTS) tutulur; yeni bağlantıda bunu geçmeyen PES'ler atlanır.
const PTS_MAX_REWIND = 30 * 90000; // 30 sn'den fazla geri giden damga: sağlayıcı yeniden başlamış, atlama

function readPesTimestamp(pkt) {
    if (!(pkt[1] & 0x40)) return null; // payload_unit_start_indicator yok
    const afc = (pkt[3] >> 4) & 0x03;
    if (!(afc & 0x01)) return null;    // payload yok
    const p = afc === 0x03 ? 5 + pkt[4] : 4;
    if (p + 14 > TS_PACKET_SIZE || pkt[p] !== 0 || pkt[p + 1] !== 0 || pkt[p + 2] !== 1) return null;
    if ((pkt[p + 6] & 0xC0) !== 0x80) return null; // PES başlık uzantısı yok
    const flags = pkt[p + 7] >> 6;
    if (!(flags & 0x02)) return null;
    const o = flags === 0x03 && p + 19 <= TS_PACKET_SIZE ? p + 14 : p + 9; // DTS varsa onu kullan (B-kareleri için)
    return ((pkt[o] >> 1) & 0x07) * 1073741824 + pkt[o + 1] * 4194304 + (pkt[o + 2] >> 1) * 32768 + pkt[o + 3] * 128 + (pkt[o + 4] >> 1);
}

function createTsDeduper(lastTs) {
    const dropping = new Map(); // pid -> şu anki PES atlanıyor mu
    return (buf) => {
        const kept = [];
        for (let i = 0; i < buf.length; i += TS_PACKET_SIZE) {
            const pkt = buf.subarray(i, i + TS_PACKET_SIZE);
            const pid = ((pkt[1] & 0x1F) << 8) | pkt[2];
            const ts = readPesTimestamp(pkt);
            if (ts !== null) {
                const last = lastTs.get(pid);
                const drop = last !== undefined && ts <= last && last - ts < PTS_MAX_REWIND;
                dropping.set(pid, drop);
                if (!drop) lastTs.set(pid, ts);
            }
            if (!dropping.get(pid)) kept.push(pkt);
        }
        return kept.length === buf.length / TS_PACKET_SIZE ? buf : Buffer.concat(kept);
    };
}

function pumpUpstream(proxyRes, res, ctx) {
    const stats = ctx.stats;
    const connectedAt = Date.now();
    const align = ctx.live ? createTsAligner() : null;
    const dedupe = ctx.live ? createTsDeduper(ctx.lastTs) : null;
    ctx.upstreamRes = proxyRes;

    proxyRes.on('data', (data) => {
        stats.bytes += data.length;
        stats.lastDataAt = Date.now();
        if (stats.lastDataAt - connectedAt > LIVE_STABLE_MS) ctx.failures = 0;

        let chunk = align ? align(data) : data;
        if (chunk && chunk.length && dedupe && !align.passthrough) chunk = dedupe(chunk);
        if (!chunk || !chunk.length) return;

        if (!res.write(chunk)) {
            // İzleyici veriyi yetiştiremiyor (yavaş cihaz bağlantısı): sağlayıcıdan okumayı beklet
            proxyRes.pause();
            stats.pausedSince = Date.now();
            res.once('drain', () => {
                stats.pausedMs += Date.now() - stats.pausedSince;
                stats.pausedSince = 0;
                proxyRes.resume();
            });
        }
    });

    proxyRes.on('end', () => {
        if (ctx.closed || ctx.upstreamRes !== proxyRes) return;
        if (ctx.live) scheduleLiveReconnect(ctx, 'sağlayıcı yayını kapattı');
        else res.end();
    });

    proxyRes.on('error', (err) => {
        if (ctx.closed || ctx.upstreamRes !== proxyRes) return;
        if (ctx.live) scheduleLiveReconnect(ctx, err.message);
        else res.destroy(err);
    });
}

function proxyStream(targetUrl, req, res, maxRedirects, ctx) {
    if (maxRedirects <= 0) {
        if (ctx.live && res.headersSent) return scheduleLiveReconnect(ctx, 'çok fazla yönlendirme');
        if (!res.headersSent) res.status(508).send('Çok fazla yönlendirme');
        return;
    }

    try {
        const parsedUrl = new URL(targetUrl);
        const client = parsedUrl.protocol === 'https:' ? https : http;

        const reqHeaders = {
            'User-Agent': 'VLC/3.0.18',
            'Accept': '*/*',
            'Connection': 'keep-alive'
        };

        if (req.headers.range && !ctx.live) {
            reqHeaders['Range'] = req.headers.range;
        }

        ctx.stats.lastDataAt = Date.now(); // bağlantı kurulumu da boşta kalma süresine dahil
        const proxyReq = client.request(targetUrl, {
            method: req.method,
            headers: reqHeaders,
            highWaterMark: 1024 * 1024
        }, (proxyRes) => {
            if (ctx.closed || ctx.upstreamReq !== proxyReq) {
                proxyRes.destroy();
                return;
            }

            // Handle HTTP Redirects (301, 302, 303, 307, 308)
            if ([301, 302, 303, 307, 308].includes(proxyRes.statusCode) && proxyRes.headers.location) {
                proxyRes.resume();
                let redirectUrl = proxyRes.headers.location;
                if (redirectUrl.startsWith('/')) {
                    redirectUrl = `${parsedUrl.protocol}//${parsedUrl.host}${redirectUrl}`;
                }
                return proxyStream(redirectUrl, req, res, maxRedirects - 1, ctx);
            }

            if (res.headersSent) {
                // Yeniden bağlanma: başlıklar zaten gönderildi, aynı yanıta veri yazmaya devam et
                if (proxyRes.statusCode !== 200) {
                    proxyRes.resume();
                    return scheduleLiveReconnect(ctx, `HTTP ${proxyRes.statusCode}`);
                }
                console.log(`🔌 Canlı yayına yeniden bağlanıldı (toplam ${ctx.stats.reconnects} kez)`);
                return pumpUpstream(proxyRes, res, ctx);
            }

            // Content-Type tespiti (MKV, MP4, HLS, TS vb.)
            let contentType = proxyRes.headers['content-type'];
            const urlPath = parsedUrl.pathname.toLowerCase();
            const targetLower = targetUrl.toLowerCase();

            if (!contentType || contentType === 'application/octet-stream' || contentType === 'text/plain' || contentType === 'binary/octet-stream') {
                if (urlPath.endsWith('.mkv') || targetLower.includes('.mkv')) {
                    contentType = 'video/x-matroska';
                } else if (urlPath.endsWith('.m3u8') || targetLower.includes('.m3u8')) {
                    contentType = 'application/x-mpegURL';
                } else if (urlPath.endsWith('.ts') || targetLower.includes('.ts')) {
                    contentType = 'video/mp2t';
                } else if (urlPath.endsWith('.webm') || targetLower.includes('.webm')) {
                    contentType = 'video/webm';
                } else {
                    contentType = 'video/mp4';
                }
            }

            // Sadece başarılı bir canlı akış yeniden bağlanabilir; diğerleri normal proxy gibi davranır
            if (proxyRes.statusCode !== 200) ctx.live = false;

            const responseHeaders = {
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
                'Access-Control-Allow-Headers': '*',
                'Content-Type': contentType,
                'Cache-Control': 'no-cache, no-store, must-revalidate',
                'Pragma': 'no-cache',
                'Expires': '0',
                'X-Content-Type-Options': 'nosniff'
            };

            // Canlı akışta uzunluk bilgisi verilmez; yeniden bağlanınca veri kesintisiz devam eder
            if (!ctx.live) {
                responseHeaders['Accept-Ranges'] = 'bytes';
                if (proxyRes.headers['content-range']) {
                    responseHeaders['Content-Range'] = proxyRes.headers['content-range'];
                }
                if (proxyRes.headers['content-length']) {
                    responseHeaders['Content-Length'] = proxyRes.headers['content-length'];
                }
            }

            res.writeHead(proxyRes.statusCode, responseHeaders);

            if (typeof res.flushHeaders === 'function') {
                res.flushHeaders();
            }

            pumpUpstream(proxyRes, res, ctx);
        });
        ctx.upstreamReq = proxyReq;

        proxyReq.on('error', (err) => {
            if (ctx.closed || ctx.upstreamReq !== proxyReq) return;
            if (ctx.live && res.headersSent) return scheduleLiveReconnect(ctx, err.message);
            console.error('Proxy Hatası:', err.message);
            if (!res.headersSent) {
                res.status(502).send('Yayın sunucusuna bağlanılamadı: ' + err.message);
            }
        });

        proxyReq.end();
    } catch (err) {
        if (!res.headersSent) res.status(400).send('Geçersiz URL: ' + err.message);
    }
}

app.get('/api/proxy', (req, res) => {
    const targetUrl = req.query.url;
    if (!targetUrl) {
        return res.status(400).send('URL parametresi gerekli');
    }

    let host = '';
    try { host = new URL(targetUrl).host; } catch (e) {}

    const sid = typeof req.query.sid === 'string' ? req.query.sid.slice(0, 64) : '';
    const prevStats = sid ? proxyStats.get(sid) : null; // oynatıcı aynı oturumla yeniden bağlandıysa sayaç korunur
    const stats = {
        host,
        live: req.query.live === '1',
        bytes: 0,
        startedAt: Date.now(),
        lastDataAt: Date.now(),
        pausedMs: 0,
        pausedSince: 0,
        reconnects: prevStats ? prevStats.reconnects : 0,
        closedAt: 0
    };
    if (sid) proxyStats.set(sid, stats);

    const ctx = {
        originalUrl: targetUrl,
        req,
        res,
        live: stats.live,
        stats,
        closed: false,
        reconnecting: false,
        failures: 0,
        lastTs: new Map(), // PID -> son iletilen zaman damgası (yeniden bağlanmada tekrarları ayıklamak için)
        upstreamReq: null,
        upstreamRes: null
    };

    // Takılan canlı bağlantıyı yenile; izleyicinin yavaşlığından kaynaklanan beklemeyi sayma
    const idleTimer = ctx.live ? setInterval(() => {
        if (ctx.reconnecting || stats.pausedSince) return;
        if (Date.now() - stats.lastDataAt > LIVE_IDLE_TIMEOUT_MS) {
            scheduleLiveReconnect(ctx, `${LIVE_IDLE_TIMEOUT_MS / 1000} sn veri gelmedi`);
        }
    }, 2000) : null;

    // İzleyici ayrılınca sağlayıcı bağlantısını da kapat (tek bağlantı izinli hesaplarda bağlantı sızıntısını önler)
    res.on('close', () => {
        ctx.closed = true;
        clearInterval(idleTimer);
        stats.closedAt = Date.now();
        if (ctx.upstreamReq) ctx.upstreamReq.destroy();
    });

    proxyStream(targetUrl, req, res, 5, ctx);
});

// Hız göstergesi: istemci kendi akışının (sid) sunucu tarafı ölçümlerini buradan okur
app.get('/api/proxy/stats', (req, res) => {
    const stats = proxyStats.get(String(req.query.sid || ''));
    if (!stats) return res.json({ found: false });

    const now = Date.now();
    const prev = stats.lastQuery || { t: stats.startedAt, bytes: 0, pausedMs: 0 };
    const elapsed = Math.max(1, now - prev.t);
    const pausedMs = stats.pausedMs + (stats.pausedSince ? now - stats.pausedSince : 0);
    stats.lastQuery = { t: now, bytes: stats.bytes, pausedMs };

    res.json({
        found: true,
        active: !stats.closedAt,
        host: stats.host,
        live: stats.live,
        upstreamBps: Math.round((stats.bytes - prev.bytes) * 8 * 1000 / elapsed),
        backpressure: Math.min(1, (pausedMs - prev.pausedMs) / elapsed),
        reconnects: stats.reconnects,
        idleMs: stats.closedAt ? 0 : now - stats.lastDataAt
    });
});

// Kapanmış akışların istatistiklerini bir dakika sonra sil
setInterval(() => {
    const now = Date.now();
    for (const [sid, stats] of proxyStats.entries()) {
        if (stats.closedAt && now - stats.closedAt > 60000) proxyStats.delete(sid);
    }
}, 30000);

// Sağlayıcı bağlantısı koptuğunda/takıldığında FFmpeg'in vazgeçmeden yeniden bağlanması için ortak giriş ayarları
const FFMPEG_RECONNECT_ARGS = [
    '-reconnect', '1',
    '-reconnect_streamed', '1',
    '-reconnect_on_network_error', '1',
    '-reconnect_on_http_error', '4xx,5xx',
    '-reconnect_delay_max', '10',
    '-rw_timeout', '15000000' // 15 sn veri gelmezse bağlantıyı yenile (mikrosaniye)
];

// FFmpeg Remux / Transcode Stream (For MKV & Incompatible Codecs)
function transcodeMkvStream(targetUrl, req, res, forceReencode = false) {
    console.log(`🎬 FFmpeg Remux/Transcode başlatılıyor (${forceReencode ? 'Full Transcode' : 'Stream Remux'}): ${targetUrl}`);

    res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Connection': 'keep-alive'
    });

    const vCodecArgs = forceReencode ? 
        ['-c:v', 'h264_mf', '-b:v', '4M'] : 
        ['-c:v', 'copy'];

    const ffmpegArgs = [
        '-hide_banner',
        '-loglevel', 'error',
        '-probesize', '1M',
        '-analyzeduration', '1000000',
        '-fflags', '+nobuffer+flush_packets+discardcorrupt',
        '-flags', '+low_delay',
        '-user_agent', 'VLC/3.0.18',
        ...FFMPEG_RECONNECT_ARGS,
        '-i', targetUrl,
        ...vCodecArgs,
        '-c:a', 'aac',
        '-b:a', '128k',
        '-ac', '2',
        '-f', 'mp4',
        '-movflags', 'frag_keyframe+empty_moov+default_base_moof+omit_tfhd_offset',
        'pipe:1'
    ];

    const ffmpegProcess = spawn('ffmpeg', ffmpegArgs);

    ffmpegProcess.stdout.pipe(res);

    ffmpegProcess.stderr.on('data', (data) => {
        const msg = data.toString().trim();
        // HEVC başlangıç keyframe arama loglarını filtrele
        if (msg && !msg.includes('Could not find ref with POC')) {
            console.warn('FFmpeg Bilgisi:', msg);
        }
    });

    ffmpegProcess.on('error', (err) => {
        console.error('FFmpeg çalıştırma hatası:', err.message);
        if (!res.headersSent) {
            res.status(500).send('FFmpeg çalıştırılamadı: ' + err.message);
        }
    });

    req.on('close', () => {
        console.log('Client bağlantısı kesildi, FFmpeg işlemi sonlandırılıyor.');
        ffmpegProcess.kill('SIGKILL');
    });
}

app.get('/api/transcode', (req, res) => {
    const targetUrl = req.query.url;
    const forceReencode = req.query.reencode === 'true';
    if (!targetUrl) {
        return res.status(400).send('URL parametresi gerekli');
    }
    transcodeMkvStream(targetUrl, req, res, forceReencode);
});

// Süreç koruma (Windows dosya kilitlenme hatalarında çökmeyi engeller)
process.on('uncaughtException', (err) => {
    console.error('⚠️ Sunucu Uyarısı (uncaughtException):', err.message);
});
process.on('unhandledRejection', (reason) => {
    console.error('⚠️ Sunucu Uyarısı (unhandledRejection):', reason);
});

// Smart HLS Cache & Auto-Cleanup Storage System
const HLS_CACHE_DIR = path.join(DATA_DIR, 'hls_cache');
const HLS_INACTIVE_TIMEOUT_MS = 10 * 60 * 1000; // 10 dakika inaktivite toleransı (aktif izlemede heartbeat ile asla silinmez)

// Sunucu başladığında eski geçici dosyaları temizle (Disk şişmesini engeller)
function initializeHlsCache() {
    try {
        if (fs.existsSync(HLS_CACHE_DIR)) {
            fs.rmSync(HLS_CACHE_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
        }
        fs.mkdirSync(HLS_CACHE_DIR, { recursive: true });
        console.log('🧹 HLS önbellek klasörü sıfırlandı ve temizlendi.');
    } catch (e) {
        console.error('Önbellek sıfırlama hatası:', e.message);
    }
}
initializeHlsCache();

function safeDeleteDir(dirPath) {
    try {
        if (fs.existsSync(dirPath)) {
            fs.rmSync(dirPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
        }
    } catch (e) {
        console.warn('Klasör silme uyarısı:', e.message);
    }
}

const activeHlsProcesses = new Map(); // streamId -> { streamId, url, proc, lastAccess, dir, isComplete }

// h264 modu: HEVC desteklemeyen tarayıcılar (ör. Brave) için ayrı, H.264'e dönüştürülmüş önbellek
function getHlsStreamId(url, forceH264 = false) {
    return crypto.createHash('md5').update(forceH264 ? `${url}|h264` : url).digest('hex');
}

// Kullanılabilir H.264 encoder'ı tespit et (NVIDIA NVENC varsa GPU, yoksa libx264)
function detectH264Encoder() {
    const { spawnSync } = require('child_process');
    try {
        const test = spawnSync('ffmpeg', [
            '-hide_banner', '-loglevel', 'error',
            '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=25', '-t', '1',
            '-pix_fmt', 'yuv420p', '-c:v', 'h264_nvenc', '-f', 'null', '-'
        ], { timeout: 15000 });
        if (test.status === 0) return 'h264_nvenc';
    } catch (e) {}
    return 'libx264';
}
const H264_ENCODER = detectH264Encoder();
console.log(`🎞️ HEVC → H.264 dönüştürme encoder'ı: ${H264_ENCODER}`);

function getH264VideoArgs() {
    const common = ['-pix_fmt', 'yuv420p', '-profile:v', 'high', '-force_key_frames', 'expr:gte(t,n_forced*4)'];
    if (H264_ENCODER === 'h264_nvenc') {
        return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '23', '-b:v', '0', '-forced-idr', '1', ...common];
    }
    return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', ...common];
}

// Kaynağın video kodeğini öğren (IPTV sağlayıcısı eşzamanlı bağlantıyı kestiği için ffmpeg'den ÖNCE çalışır)
function probeVideoCodec(targetUrl) {
    return new Promise((resolve) => {
        const proc = spawn('ffprobe', [
            '-v', 'error',
            '-user_agent', 'VLC/3.0.18',
            '-rw_timeout', '15000000',
            '-probesize', '1M',
            '-analyzeduration', '1000000',
            '-select_streams', 'v:0',
            '-show_entries', 'stream=codec_name',
            '-of', 'default=nw=1:nk=1',
            targetUrl
        ]);
        let out = '';
        const timer = setTimeout(() => proc.kill('SIGKILL'), 15000);
        proc.stdout.on('data', d => out += d.toString());
        proc.on('close', () => {
            clearTimeout(timer);
            resolve(out.trim().split(/\r?\n/)[0] || null);
        });
        proc.on('error', () => {
            clearTimeout(timer);
            resolve(null);
        });
    });
}

function cleanupHlsStream(streamId) {
    const data = activeHlsProcesses.get(streamId);
    if (!data) return;
    activeHlsProcesses.delete(streamId);
    console.log(`🧹 HLS akışı ve disk önbelleği temizleniyor (${streamId})`);
    try {
        if (data.proc && !data.proc.killed) {
            data.proc.kill('SIGKILL');
        }
    } catch (err) {
        console.error('İşlem durdurma hatası:', err.message);
    }
    setTimeout(() => safeDeleteDir(data.dir), 1000);
}

// Akıllı Garbage Collector: Sadece uzun süre erişim veya heartbeat almayan gerçekten inaktif akışları temizler
setInterval(() => {
    const now = Date.now();
    for (const [streamId, data] of activeHlsProcesses.entries()) {
        if (now - data.lastAccess > HLS_INACTIVE_TIMEOUT_MS) {
            console.log(`⏰ Zaman aşımı: İnaktif HLS akışı temizleniyor (${streamId})`);
            cleanupHlsStream(streamId);
        }
    }
}, 30000);

// Heartbeat / Keep-Alive API: İstemci video izlerken veya duraklatılmışken bu endpoint'e düzenli ping atar
app.all('/api/hls/keepalive', (req, res) => {
    const targetUrl = req.query.url || req.body?.url;
    const streamId = req.query.streamId || (targetUrl ? getHlsStreamId(targetUrl, req.query.h264 === '1') : null);

    if (!streamId) {
        return res.status(400).json({ error: 'streamId veya url parametresi gerekli' });
    }

    const data = activeHlsProcesses.get(streamId);
    if (data) {
        data.lastAccess = Date.now();
        return res.json({ success: true, streamId, active: true, isComplete: !!data.isComplete });
    }

    res.json({ success: false, streamId, active: false });
});

// Explicit Stop API: Kullanıcı kanal değiştirdiğinde veya oynatıcıyı kapattığında eski akışı güvenle temizler
app.all('/api/hls/stop', (req, res) => {
    const targetUrl = req.query.url || req.body?.url;
    const streamId = req.query.streamId || (targetUrl ? getHlsStreamId(targetUrl, req.query.h264 === '1') : null);

    if (streamId && activeHlsProcesses.has(streamId)) {
        console.log(`🛑 İstemci akışı durdurdu, temizleniyor: ${streamId}`);
        cleanupHlsStream(streamId);
        return res.json({ success: true, message: 'Akış durduruldu ve temizlendi.' });
    }

    res.json({ success: true, message: 'Aktif akış bulunamadı veya zaten sonlandırılmış.' });
});

app.get('/api/hls/convert', (req, res) => {
    const targetUrl = req.query.url;
    if (!targetUrl) return res.status(400).send('URL parametresi gerekli');

    const forceH264 = req.query.h264 === '1';
    const streamId = getHlsStreamId(targetUrl, forceH264);
    const streamDir = path.join(HLS_CACHE_DIR, streamId);
    const playlistPath = path.join(streamDir, 'playlist.m3u8');
    const segmentPattern = path.join(streamDir, 'segment_%05d.ts');
    const firstSegment = path.join(streamDir, 'segment_00000.ts');

    if (!fs.existsSync(streamDir)) {
        fs.mkdirSync(streamDir, { recursive: true });
    }

    let streamData = activeHlsProcesses.get(streamId);

    if (streamData) {
        streamData.lastAccess = Date.now();
    } else {
        const isAlreadyConverted = fs.existsSync(playlistPath) && fs.existsSync(firstSegment);

        if (isAlreadyConverted) {
            console.log(`♻️ Mevcut HLS önbelleği kullanılıyor (${streamId}): ${targetUrl}`);
            activeHlsProcesses.set(streamId, {
                streamId,
                url: targetUrl,
                proc: null,
                lastAccess: Date.now(),
                dir: streamDir,
                isComplete: true
            });
            return res.redirect(`/api/hls/cache/${streamId}/playlist.m3u8`);
        }

        streamData = {
            streamId,
            url: targetUrl,
            proc: null,
            lastAccess: Date.now(),
            dir: streamDir,
            isComplete: false
        };
        activeHlsProcesses.set(streamId, streamData);

        const startFfmpeg = (videoArgs) => {
            // Probe sırasında akış durdurulduysa ffmpeg başlatma
            if (activeHlsProcesses.get(streamId) !== streamData) return;
            console.log(`🚀 FFmpeg HLS Yüksek Hızlı Önbelleğe Alma Başlatılıyor (${streamId}, video: ${videoArgs[1]}): ${targetUrl}`);

            const ffmpegArgs = [
                '-y',
                '-hide_banner',
                '-loglevel', 'error',
                '-threads', '0',
                '-probesize', '1M',
                '-analyzeduration', '1000000',
                '-fflags', '+nobuffer+fastseek+genpts',
                '-user_agent', 'VLC/3.0.18',
                ...FFMPEG_RECONNECT_ARGS,
                '-i', targetUrl,
                ...videoArgs,
                '-c:a', 'aac',
                '-b:a', '128k',
                '-ac', '2',
                '-sn',
                '-dn',
                '-hls_time', '4',
                '-hls_list_size', '0',
                '-hls_flags', 'independent_segments+temp_file',
                '-flush_packets', '0',
                '-hls_playlist_type', 'event',
                '-hls_segment_filename', segmentPattern,
                '-f', 'hls',
                playlistPath
            ];

            const ffmpegProc = spawn('ffmpeg', ffmpegArgs);
            streamData.proc = ffmpegProc;

            ffmpegProc.stderr.on('data', data => {
                const msg = data.toString().trim();
                if (msg && !msg.includes('Could not find ref with POC')) {
                    console.warn('FFmpeg HLS:', msg);
                }
            });

            ffmpegProc.on('exit', (code) => {
                console.log(`✅ HLS Dönüştürme işlemi tamamlandı (${streamId}), Çıkış Kodu: ${code}`);
                if (activeHlsProcesses.has(streamId)) {
                    const currentData = activeHlsProcesses.get(streamId);
                    currentData.proc = null;
                    currentData.isComplete = (code === 0);
                    currentData.lastAccess = Date.now();
                }
            });

            ffmpegProc.on('error', (err) => {
                console.error(`❌ FFmpeg HLS Hatası (${streamId}):`, err.message);
                cleanupHlsStream(streamId);
            });
        };

        if (forceH264) {
            // Tarayıcı HEVC çözemiyor: kaynak H.264 ise kopyala, değilse (HEVC vb.) H.264'e dönüştür
            probeVideoCodec(targetUrl).then(codec => {
                console.log(`🔎 Kaynak video kodeği: ${codec || 'bilinmiyor'} (${streamId})`);
                startFfmpeg(codec === 'h264' ? ['-c:v', 'copy'] : getH264VideoArgs());
            });
        } else {
            startFfmpeg(['-c:v', 'copy']);
        }
    }

    let attempts = 0;
    const maxAttempts = 600; // 60 sn (probe + H.264 dönüştürme başlangıcı için)
    const checkInterval = setInterval(() => {
        attempts++;
        if (fs.existsSync(playlistPath) && fs.existsSync(firstSegment)) {
            clearInterval(checkInterval);
            if (streamData) streamData.lastAccess = Date.now();
            return res.redirect(`/api/hls/cache/${streamId}/playlist.m3u8`);
        }

        if (attempts >= maxAttempts) {
            clearInterval(checkInterval);
            if (!res.headersSent) {
                res.status(504).send('HLS playlist oluşturma zaman aşımı.');
            }
        }
    }, 100);
});

// HLS Önbellek Dosyaları Servisi ve Akıllı Mobil Önbellek Yönetimi
app.use('/api/hls/cache', (req, res, next) => {
    const parts = req.path.split('/').filter(Boolean);
    if (parts.length > 0) {
        const streamId = parts[0];
        if (activeHlsProcesses.has(streamId)) {
            activeHlsProcesses.get(streamId).lastAccess = Date.now();
        }
    }
    next();
}, express.static(HLS_CACHE_DIR, {
    setHeaders: (res, filePath) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        if (filePath.endsWith('.m3u8')) {
            res.setHeader('Content-Type', 'application/x-mpegURL');
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        } else if (filePath.endsWith('.ts')) {
            res.setHeader('Content-Type', 'video/mp2t');
            res.setHeader('Cache-Control', 'public, max-age=86400');
        }
    }
}));

// Start server with fallback port handling
function startServer(port) {
    const server = app.listen(port, () => {
        console.log(`\n==================================================`);
        console.log(`🚀 IPTV Web Player Yayında!`);
        console.log(`👉 Adres: http://localhost:${port}`);
        console.log(`==================================================\n`);
    });

    server.on('error', (err) => {
        if (err.code === 'EADDRINUSE') {
            console.warn(`⚠️ Port ${port} dolu, port ${port + 1} deneniyor...`);
            startServer(port + 1);
        } else {
            console.error('Server başlatma hatası:', err);
        }
    });
}

startServer(PORT);

