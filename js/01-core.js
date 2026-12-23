// Module 01: Core Config, State, IndexedDB Offline Cache & Sync Queue (v42.3-20261223)
    // =========================================================================
    // ★ 층별 독립 설정 ★
    // =========================================================================
    const FLOOR_CONFIG = {
      '1F': {
        name: '1층',
        label: '1F',
        accent: '#0284c7',
        sample: 'B11-00-09',
        defaultZones: [
          'B01','B02','B03','B04','B05','B06',
          'B07','B08','B09','B10','B11'
        ],
        ranges: [
          { key: 'ALL', label: '전체', test: () => true },
          { key: 'B1-6', label: 'B01~06', test: z => /^B0?[1-6]$/.test(z) },
          { key: 'B7-11', label: 'B07~11', test: z => /^B(0?[7-9]|1[0-1])$/.test(z) }
        ],
        tiers: ['00','01','02','03','04','05']
      },
      '2F': {
        name: '2층',
        label: '2F',
        accent: '#7c3aed',
        sample: 'B01-01-01',
        defaultZones: [
          'B01','B02','B03','B04','B05','B06','B07','B08','B09','B10','B11','B12',
          'C01','C02','C03','C04','C05','C06'
        ],
        ranges: [
          { key: 'ALL', label: '전체', test: () => true }
        ],
        tiers: ['01','02','03','04','05','06','07']
      },
      '3F': {
        name: '3층',
        label: '3F',
        accent: '#2563eb',
        sample: 'G01-12-04',
        defaultZones: Array.from({ length: 33 }, (_, i) => 'G' + String(i + 1).padStart(2, '0')),
        ranges: [
          { key: 'ALL', label: '전체', test: () => true },
          { key: '1-11', label: 'G01~11', test: z => { const m = z.match(/^G(\d+)$/); return !!(m && +m[1] >= 1 && +m[1] <= 11); } },
          { key: '12-22', label: 'G12~22', test: z => { const m = z.match(/^G(\d+)$/); return !!(m && +m[1] >= 12 && +m[1] <= 22); } },
          { key: '23-33', label: 'G23~33', test: z => { const m = z.match(/^G(\d+)$/); return !!(m && +m[1] >= 23 && +m[1] <= 33); } }
        ],
        tiers: ['01','02','03','04','05','06','07']
      }
    };

    const LOCATION_REGEX = /^(?:(B?\d+F)-([A-Z0-9]+)(?:-[A-Z0-9]+){0,2}|[A-Z]{1,3}\d*-[A-Z0-9]{1,4}-[A-Z0-9]{1,4}|(?:EVENT|RHA|RHB|RHC|DK|LOCK|WIGGLE)-[A-Z0-9]+|TEMP\d{1,4})$/i;
    const FLOOR_PREFIX_REGEX = /^(B?\d+F)-/i;

    const QUEUE_STORAGE_KEY = 'wms_bg_sync_queue_v1';
    const CAM_ID_KEY = 'wms_preferred_cam_id_v1';
    const CAM_LABEL_KEY = 'wms_preferred_cam_label_v1';
    const FLOOR_STORAGE_KEY = 'wms_selected_floor_v2';
    const FLOW_ORDER_STORAGE_KEY = 'wms_audit_flow_order_v1';
    const BT_SCANNER_STORAGE_KEY = 'wms_bt_scanner_enabled_v1';

    let auditFlowOrder = 'tier'; // 'tier'(단수우선: 01단→02단, 실사지 동일) | 'bay'(열우선: 01열→02열)
    let btScannerEnabled = true; // 블루투스·PDA 바코드 스캐너 직결 모드

    let isCameraDrawerOpen = false;
    let scanMode = 'auto'; // 'auto' | 'empty' | 'audit'
    let listRenderLimit = 120;
    let activeEngine = null;
    let nativeStream = null;
    let nativeTrack = null;
    let nativeDetector = null;
    let nativeLoopTimer = null;
    let isDetecting = false;

    let html5QrCode = null;
    let isScanning = false;
    let isModalOpen = false;
    let scanTargetMode = 'location'; // 'location' | 'physical'
    let auditPalletIndex = new Map();
    let auditBarcodeIndex = new Map();
    let auditSkuCatalog = [];
    let currentFoundItems = [];
    let isTorchOn = false;
    let zoomSteps = [1.0, 1.5, 2.0, 3.0];
    let currentZoomIdx = 0;
    let rearCameras = [];
    let currentCamIdx = 0;
    let audioCtx = null;

    // 백그라운드 저장 대기열
    let syncQueue = [];
    let isQueueProcessing = false;
    let syncDoneHideTimer = null;

    // 빈자리 데이터
    let recentItems = [];
    let serverData = [];
    let serverFloorCounts = null;
    let allData = [];
    let wmsMasterEmptyByFloor = { '1F': [], '2F': [], '3F': [] };
    let wmsAllocByLocMap = new Map(); // FR_LOC -> { loc, toLoc, skuId, skuName, qty, reason, palletId, workDt, count }
    const PC_SYNC_META_KEY = 'wms_pc_sync_meta_v1';
    const PC_SYNC_WARN_MIN = 30;
    const PC_SYNC_DANGER_MIN = 60;
    const STALE_RESERVE_MS = 2 * 60 * 60 * 1000; // 2시간 이상 장기 선점 경고
    let pcSyncMeta = null; // { syncStr, histStr, syncMs, histMs, host, summary, mode }

    function parsePcDtToMs(dtStr) {
      const s = String(dtStr || '').trim();
      const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
      if (!m) return 0;
      const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
      return isNaN(d.getTime()) ? 0 : d.getTime();
    }

    function loadSavedPcSyncMeta() {
      try {
        const raw = localStorage.getItem(PC_SYNC_META_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && (parsed.syncMs || parsed.syncStr)) pcSyncMeta = parsed;
        }
      } catch (e) {}
      renderPcSyncBadge();
    }

    function formatShortHHMM(dtStr, ms) {
      const s = String(dtStr || '').trim();
      const m = s.match(/(\d{2}):(\d{2})/);
      if (m) return `${m[1]}:${m[2]}`;
      if (ms > 0) {
        const d = new Date(ms);
        return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      }
      return '';
    }

    function formatElapsedKor(diffMin) {
      if (diffMin < 1) return '방금 전';
      if (diffMin < 60) return `${diffMin}분 전`;
      const h = Math.floor(diffMin / 60);
      const m = diffMin % 60;
      return m > 0 ? `${h}시간 ${m}분 전` : `${h}시간 전`;
    }

    function renderPcSyncBadge() {
      const el = document.getElementById('pcSyncBadge');
      if (!el) return;
      if (!pcSyncMeta || (!pcSyncMeta.syncMs && !pcSyncMeta.syncStr)) {
        el.className = 'pc-sync-pill';
        el.textContent = 'ℹ️ PC 동기화 시각 대기 (2_sheet v2.6 실행 후 표시)';
        return;
      }

      const syncMs = pcSyncMeta.syncMs || parsePcDtToMs(pcSyncMeta.syncStr);
      const syncHHMM = formatShortHHMM(pcSyncMeta.syncStr, syncMs);
      const histHHMM = formatShortHHMM(pcSyncMeta.histStr, pcSyncMeta.histMs);
      const histPart = histHHMM ? ` · 30일이력 ${histHHMM}` : '';

      if (!syncMs) {
        el.className = 'pc-sync-pill st-ok';
        el.textContent = `🟢 PC 동기화 ${syncHHMM || pcSyncMeta.syncStr}${histPart}`;
        return;
      }

      const diffMin = Math.max(0, Math.floor((Date.now() - syncMs) / 60000));
      const agoTxt = formatElapsedKor(diffMin);

      if (diffMin >= PC_SYNC_DANGER_MIN) {
        el.className = 'pc-sync-pill st-danger';
        el.textContent = `🔴 PC 동기화 중단 의심 ${syncHHMM} (${agoTxt})${histPart}`;
      } else if (diffMin >= PC_SYNC_WARN_MIN) {
        el.className = 'pc-sync-pill st-warn';
        el.textContent = `🟠 PC 동기화 지연 ${syncHHMM} (${agoTxt}) · PC 확인${histPart}`;
      } else {
        el.className = 'pc-sync-pill st-ok';
        el.textContent = `🟢 PC ${syncHHMM} 동기화 (${agoTxt})${histPart}`;
      }
    }

    function hydrateAllocRows(allocRows) {
      wmsAllocByLocMap = new Map();
      if (!Array.isArray(allocRows)) return;
      allocRows.forEach(r => {
        // r: [frLoc, toLoc, skuId, skuName, moveQty, confQty, rmk, palletNo, workDt, stat]
        const loc = String(r[0] || '').trim().toUpperCase();
        if (!loc) return;
        if (loc === '__SYNC_META__') {
          const syncStr = String(r[1] || r[8] || '').trim();
          const histStr = String(r[2] || '').trim();
          const host = String(r[3] || '').trim();
          const rawSyncMs = Number(r[4]) || 0;
          const rawHistMs = Number(r[5]) || 0;
          const syncMs = rawSyncMs > 1000000000000 ? rawSyncMs : parsePcDtToMs(syncStr);
          const histMs = rawHistMs > 1000000000000 ? rawHistMs : parsePcDtToMs(histStr);
          pcSyncMeta = {
            syncStr: syncStr,
            histStr: histStr,
            syncMs: syncMs,
            histMs: histMs,
            host: host,
            summary: String(r[6] || '').trim(),
            mode: String(r[7] || '').trim()
          };
          try { localStorage.setItem(PC_SYNC_META_KEY, JSON.stringify(pcSyncMeta)); } catch (e) {}
          renderPcSyncBadge();
          return;
        }
        const toLoc = String(r[1] || '').trim();
        const skuId = String(r[2] || '').trim();
        const skuName = String(r[3] || '').trim();
        const moveQty = Number(r[4]) || 0;
        const confQty = Number(r[5]) || 0;
        const qty = moveQty > 0 ? moveQty : confQty;
        const reason = String(r[6] || '').trim();
        const palletId = String(r[7] || '').trim();
        const workDt = String(r[8] || '').trim();

        if (!wmsAllocByLocMap.has(loc)) {
          wmsAllocByLocMap.set(loc, {
            loc: loc,
            toLoc: toLoc,
            skuId: skuId,
            skuName: skuName,
            qty: qty,
            reason: reason,
            palletId: palletId,
            workDt: workDt,
            count: 1,
            reasons: reason ? [reason] : [],
            skus: skuId ? [`[${skuId}] ${skuName}`] : []
          });
        } else {
          const cur = wmsAllocByLocMap.get(loc);
          cur.qty += qty;
          cur.count += 1;
          if (reason && !cur.reasons.includes(reason)) {
            cur.reasons.push(reason);
            cur.reason = cur.reasons.join(', ');
          }
          const skuLabel = skuId ? `[${skuId}] ${skuName}` : skuName;
          if (skuLabel && !cur.skus.includes(skuLabel)) {
            cur.skus.push(skuLabel);
          }
        }
      });
    }

    // 재고조사 데이터 (전산재고 + 실사결과)
    let auditSysRows = []; // [{ rowKey, loc, zone, skuId, skuName, barcode, lot, palletId, expDate, status, packQty, sysQty, availQty, unavailQty, seller }]
    let auditResultsMap = new Map(); // rowKey -> { rowKey, loc, skuId, skuName, lot, expDate, packQty, sysQty, actualQty, diffQty, judge, worker, memo, isExtra, ts }
    let auditLoadedFloor = '';
    let auditSelectedZones = new Set();
    let auditZoneRange = 'ALL';
    let auditZonePanelOpen = true;
    let auditFilter = 'ALL'; // 'ALL' | 'TODO' | 'DIFF' | 'MATCH'
    let auditSearchQuery = '';
    let currentAuditLoc = '';
    let currentAuditModalRows = [];

    // 현재 선택된 층
    let selectedFloor = '3F';
    let selectedZones = new Set();
    let selectedTiers = new Set();
    let multiZoneMode = false;
    let onlyNonEmptyZones = false;
    let zoneRange = 'ALL';
    let zonePanelOpen = true;
    let statusFilter = 'ALL';
    let searchQuery = '';
    let lastRawScanCode = '';
    let lastAutoPrefixed = false;

    let _builtIn1FCellsCache = null;
    function getBuiltIn1FCells() {
      if (_builtIn1FCellsCache) return _builtIn1FCellsCache;
      const list = [];
      for (let z = 1; z <= 11; z++) {
        const zStr = 'B' + String(z).padStart(2, '0');
        for (let t = 0; t <= 5; t++) {
          const tStr = String(t).padStart(2, '0');
          for (let c = 1; c <= 60; c++) {
            const cStr = String(c).padStart(2, '0');
            list.push(`1F-${zStr}-${tStr}-${cStr}`);
          }
        }
      }
      _builtIn1FCellsCache = list;
      return list;
    }

    function normalize1FCellCode(rawNoFloor) {
      const m = String(rawNoFloor || '').trim().toUpperCase().match(/^B(\d{1,2})-(\d{1,2})-(\d{1,2})$/);
      if (!m) return String(rawNoFloor || '').trim().toUpperCase();
      return `B${String(parseInt(m[1], 10)).padStart(2, '0')}-${String(parseInt(m[2], 10)).padStart(2, '0')}-${String(parseInt(m[3], 10)).padStart(2, '0')}`;
    }

    function attachFloorIfMissing(rawCode, fallbackFloor) {
      const clean = String(rawCode || '').trim().toUpperCase();
      if (!clean) return { code: '', autoAdded: false };
      if (FLOOR_PREFIX_REGEX.test(clean)) {
        if (clean.startsWith('1F-')) {
          return { code: `1F-${normalize1FCellCode(clean.slice(3))}`, autoAdded: false };
        }
        return { code: clean, autoAdded: false };
      }
      const fl = (fallbackFloor && FLOOR_CONFIG[fallbackFloor]) ? fallbackFloor : selectedFloor;
      if (fl === '1F') {
        return { code: `1F-${normalize1FCellCode(clean)}`, autoAdded: true };
      }
      return { code: `${fl}-${clean}`, autoAdded: true };
    }

    function parseCodeParts(code, fallbackFloor) {
      const clean = String(code || '').trim().toUpperCase();
      const parts = clean.split('-');
      const hasFloorToken = /^(B?\d+F)$/i.test(parts[0] || '');

      const floor = hasFloorToken ? parts[0] : (fallbackFloor || '');
      const rest = hasFloorToken ? parts.slice(1) : parts;

      let zone = '';
      let bay = '';
      let level = '';

      if (rest.length >= 3) {
        zone = rest[0] || '';
        // v41.4: 1층 B01~B11 선반 체계 = 구역(B01~B11) - 단(01~05) - 셀번호(01~60)
        if (floor === '1F' && /^B\d+$/i.test(zone)) {
          level = rest[1] || '';
          bay = rest[2] || '';
        } else {
          bay = rest[1] || '';
          level = rest[2] || '';
        }
      } else if (rest.length === 2) {
        zone = rest[0] || '';
        bay = rest[1] || '';
      } else if (rest.length === 1) {
        const m = (rest[0] || '').match(/^([A-Z]+)(\d+)$/);
        if (m) {
          zone = m[1];
          bay = m[2];
        } else {
          zone = rest[0] || '';
        }
      }
      return { floor, zone, bay, level };
    }

    function normalizeZone(zRaw) {
      const s = String(zRaw || '').trim().toUpperCase();
      const m = s.match(/^([A-Z]{1,2})(\d+)$/);
      if (m) {
        return m[1] + String(parseInt(m[2], 10)).padStart(2, '0');
      }
      return s;
    }

    function compareZoneCodes(a, b) {
      const ma = String(a).match(/^([A-Z]{1,2})(\d+)$/);
      const mb = String(b).match(/^([A-Z]{1,2})(\d+)$/);
      if (ma && mb) {
        if (ma[1] !== mb[1]) return ma[1].localeCompare(mb[1]);
        return parseInt(ma[2], 10) - parseInt(mb[2], 10);
      }
      if (ma) return -1;
      if (mb) return 1;
      return String(a).localeCompare(String(b));
    }

    function escapeHtml(str) {
      return String(str == null ? '' : str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function showError(msg) {
      const box = document.getElementById('errorBox');
      if (!box) return;
      box.innerHTML = '⚠️ ' + msg;
      box.style.display = 'block';
    }

    function clearError() {
      const box = document.getElementById('errorBox');
      if (box) box.style.display = 'none';
    }

    window.onerror = function(message, source, lineno) {
      const srcFile = source ? String(source).split('/').pop().split('?')[0] : '';
      showError('화면 오류(' + (srcFile ? srcFile + ':' : '') + lineno + '줄): ' + message);
    };

    // ================= 스마트폰 내장 IndexedDB 오프라인 전산재고 캐시 =================
    const CUSTOM_2F_ZONES_KEY = 'wms_custom_2f_zones_v1';

    function loadCustom2FZones() {
      try {
        const raw = localStorage.getItem(CUSTOM_2F_ZONES_KEY);
        if (raw) {
          const arr = JSON.parse(raw);
          if (Array.isArray(arr) && arr.length > 0) {
            FLOOR_CONFIG['2F'].defaultZones = arr;
          }
        }
      } catch (e) {}
    }

    function expandZoneRangeSpec(specText) {
      const tokens = String(specText || '').toUpperCase().split(/[\s,;]+/).filter(Boolean);
      const out = [];
      tokens.forEach(tok => {
        const rangeMatch = tok.match(/^([A-Z]{1,2})0*(\d+)[~-]0*(\d+)$/);
        if (rangeMatch) {
          const prefix = rangeMatch[1];
          const start = parseInt(rangeMatch[2], 10);
          const end = parseInt(rangeMatch[3], 10);
          const step = start <= end ? 1 : -1;
          for (let n = start; step > 0 ? n <= end : n >= end; n += step) {
            out.push(prefix + String(n).padStart(2, '0'));
          }
        } else {
          out.push(normalizeZone(tok));
        }
      });
      return Array.from(new Set(out)).sort(compareZoneCodes);
    }

    function promptConfigure2FZones() {
      const current = (FLOOR_CONFIG['2F'].defaultZones || []).join(', ');
      const input = prompt(
        '2층 구역 코드를 입력하세요.\n예시 1: B01~B20\n예시 2: B01~B12, C01~C06, EVENT',
        current
      );
      if (input === null) return;
      const parsed = expandZoneRangeSpec(input);
      if (parsed.length === 0) {
        showToast('유효한 구역 코드를 입력해 주세요.');
        return;
      }
      FLOOR_CONFIG['2F'].defaultZones = parsed;
      try { localStorage.setItem(CUSTOM_2F_ZONES_KEY, JSON.stringify(parsed)); } catch (e) {}
      renderZonePanel();
      renderList();
      showToast(`✅ 2층 구역 ${parsed.length}개 설정 완료!`);
    }

    const AuditCacheDB = {
      _dbPromise: null,
      open() {
        if (this._dbPromise) return this._dbPromise;
        this._dbPromise = new Promise((resolve) => {
          if (!('indexedDB' in window)) { resolve(null); return; }
          try {
            const req = indexedDB.open('WmsAuditOfflineDB_v1', 1);
            req.onupgradeneeded = (e) => {
              const db = e.target.result;
              if (!db.objectStoreNames.contains('floorStore')) {
                db.createObjectStore('floorStore', { keyPath: 'floor' });
              }
            };
            req.onsuccess = (e) => resolve(e.target.result);
            req.onerror = () => resolve(null);
          } catch (e) {
            resolve(null);
          }
        });
        return this._dbPromise;
      },
      async save(floor, rawSysRows, resultsArray, locDatesObj, putawaysArr, locLastActObj, exclusionsArr, islandObj) {
        const db = await this.open();
        if (!db) return;
        return new Promise((resolve) => {
          try {
            const tx = db.transaction('floorStore', 'readwrite');
            tx.objectStore('floorStore').put({
              floor: floor,
              rawSysRows: rawSysRows,
              resultsArray: resultsArray,
              locDates: locDatesObj || {},
              putaways: Array.isArray(putawaysArr) ? putawaysArr : [],
              locLastAct: locLastActObj || {},
              exclusions: Array.isArray(exclusionsArr) ? exclusionsArr : [],
              islandEmpties: islandObj || {},
              savedAt: Date.now()
            });
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
          } catch (e) {
            resolve(false);
          }
        });
      },
      async load(floor) {
        const db = await this.open();
        if (!db) return null;
        return new Promise((resolve) => {
          try {
            const tx = db.transaction('floorStore', 'readonly');
            const req = tx.objectStore('floorStore').get(floor);
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => resolve(null);
          } catch (e) {
            resolve(null);
          }
        });
      }
    };

    let auditSysByLocMap = new Map(); // loc -> { totalQty, availQty, unavailQty, allocQty, holdQty, skuCount, firstSkuName, hasHoldStatus, holdStatusLabel, minExpYmd, minDaysToExp, isExpiringSoon, isExpired }

    const EXPIRING_SOON_DAYS = 180; // 유통기한 임박 기준: 6개월(180일) 이내

    function normalizeTier(lvRaw) {
      const s = String(lvRaw || '').trim().toUpperCase();
      if (!s) return '';
      if (/^\d+$/.test(s)) return s.padStart(2, '0');
      return s;
    }

    function isAbnormalStockStatus(stRaw) {
      const s = String(stRaw || '').trim();
      if (!s || s === '정상' || s === '1' || s === '-') return false;
      return true;
    }

    function formatHoldStatusLabel(stRaw) {
      const s = String(stRaw || '').trim();
      if (s === '2') return '보류(2)';
      if (s === '3') return '불량(3)';
      if (s === '4') return '파손(4)';
      return s || '이상';
    }

    function parseExpiryInfo(expRaw, todayMs) {
      const s = String(expRaw || '').trim();
      if (!s || s === '-' || s === '0' || s.toUpperCase() === 'NAN') return null;
      let y = 0, m = 0, d = 0;
      let match = s.match(/^(\d{4})[-./]?(\d{2})[-./]?(\d{2})/);
      if (match) {
        y = parseInt(match[1], 10);
        m = parseInt(match[2], 10);
        d = parseInt(match[3], 10);
      } else {
        match = s.match(/^(\d{2})[-./](\d{2})[-./](20\d{2})$/);
        if (match) {
          d = parseInt(match[1], 10);
          m = parseInt(match[2], 10);
          y = parseInt(match[3], 10);
        }
      }
      if (y < 2000 || y > 2099 || m < 1 || m > 12 || d < 1 || d > 31) return null;
      const expDate = new Date(y, m - 1, d);
      if (isNaN(expDate.getTime())) return null;
      const daysLeft = Math.floor((expDate.getTime() - todayMs) / 86400000);
      const ymd = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      return {
        ymd: ymd,
        daysLeft: daysLeft,
        isExpiringSoon: (daysLeft <= EXPIRING_SOON_DAYS),
        isExpired: (daysLeft < 0)
      };
    }

    function hydrateAuditSysRows(rawRows, reqFloor) {
      auditSysByLocMap = new Map();
      const now = new Date();
      const todayMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

      const rows = (Array.isArray(rawRows) ? rawRows : []).map((r, idx) => {
        const loc = String(r[0] || '').trim().toUpperCase();
        const parsed = parseCodeParts(loc, reqFloor);
        const skuId = String(r[1] || '').trim();
        const skuName = String(r[2] || '').trim();
        const lot = String(r[4] || '').trim();
        const rawExp = String(r[6] || '').trim();
        const expInfo = parseExpiryInfo(rawExp, todayMs);
        const rawStatus = String(r[7] || '정상').trim();
        const abnormal = isAbnormalStockStatus(rawStatus);
        const displayStatus = abnormal ? formatHoldStatusLabel(rawStatus) : '정상';

        const sysQty = Number(r[9]) || 0;
        const availQty = (r[10] !== undefined && r[10] !== '') ? (Number(r[10]) || 0) : sysQty;
        const unavailQty = Number(r[11]) || 0;
        const rawAllocQty = (r[13] !== undefined && r[13] !== '') ? (Number(r[13]) || 0) : Math.max(0, sysQty - availQty);
        // v42.2: 보류·불량·파손(abnormal) 자체의 비가용 수량은 '할당'으로 오집계하지 않고 '보류·이상'으로 분리
        const allocQty = abnormal ? 0 : rawAllocQty;
        const holdQty = abnormal ? 0 : Math.max(unavailQty, allocQty);
        const isAllocated = abnormal ? false : ((typeof r[14] === 'boolean') ? r[14] : (holdQty > 0));

        if (loc) {
          if (!auditSysByLocMap.has(loc)) {
            auditSysByLocMap.set(loc, {
              totalQty: 0,
              availQty: 0,
              unavailQty: 0,
              allocQty: 0,
              holdQty: 0,
              skuCount: 0,
              firstSkuName: skuName || skuId,
              hasHoldStatus: false,
              holdStatusLabel: '',
              minExpYmd: '',
              minDaysToExp: null,
              isExpiringSoon: false,
              isExpired: false,
              searchParts: []
            });
          }
          const info = auditSysByLocMap.get(loc);
          info.totalQty += sysQty;
          info.searchParts.push(`${skuId} ${skuName} ${String(r[3] || '').trim()} ${lot} ${String(r[5] || '').trim()}`);
          info.availQty += availQty;
          info.unavailQty += unavailQty;
          info.allocQty += allocQty;
          info.holdQty += holdQty;
          info.skuCount += 1;
          if (abnormal && sysQty > 0) {
            info.hasHoldStatus = true;
            if (!info.holdStatusLabel) info.holdStatusLabel = displayStatus;
          }
          if (expInfo && sysQty > 0) {
            if (info.minDaysToExp === null || expInfo.daysLeft < info.minDaysToExp) {
              info.minDaysToExp = expInfo.daysLeft;
              info.minExpYmd = expInfo.ymd;
            }
            if (expInfo.isExpiringSoon) info.isExpiringSoon = true;
            if (expInfo.isExpired) info.isExpired = true;
          }
        }

        return {
          rowKey: `${loc}|${skuId}|${lot}|${idx}`,
          loc: loc,
          zone: normalizeZone(parsed.zone),
          bay: parsed.bay,
          level: parsed.level,
          skuId: skuId,
          skuName: skuName,
          barcode: String(r[3] || '').trim(),
          lot: lot,
          palletId: String(r[5] || '').trim(),
          expDate: expInfo ? expInfo.ymd : rawExp,
          daysToExp: expInfo ? expInfo.daysLeft : null,
          isExpiringSoon: expInfo ? expInfo.isExpiringSoon : false,
          isExpired: expInfo ? expInfo.isExpired : false,
          status: displayStatus,
          isHoldStatus: abnormal,
          packQty: Number(r[8]) || 1,
          sysQty: sysQty,
          availQty: availQty,
          unavailQty: unavailQty,
          allocQty: allocQty,
          holdQty: holdQty,
          isAllocated: isAllocated,
          seller: String(r[12] || '').trim()
        };
      });
      return rows;
    }


    async function preloadAuditCacheForFloor(floor) {
      const cached = await AuditCacheDB.load(floor);
      if (!cached || floor !== selectedFloor) return false;
      locPutawayDateMap = (cached.locDates && typeof cached.locDates === 'object') ? cached.locDates : {};
      locLastActMap = (cached.locLastAct && typeof cached.locLastAct === 'object') ? cached.locLastAct : {};
      if (Array.isArray(cached.exclusions) && cached.exclusions.length > 0) hydrateExclusionsList(cached.exclusions);
      wmsIslandEmptiesMap = (cached.islandEmpties && typeof cached.islandEmpties === 'object') ? cached.islandEmpties : {};
      putawayTrackRows = hydratePutawayRows(cached.putaways || []);
      auditSysRows = hydrateAuditSysRows(cached.rawSysRows, floor);
      auditResultsMap = new Map();
      (cached.resultsArray || []).forEach(item => {
        if (item && item.rowKey) {
          if (item.judge === '삭제') return;
          const rkStr = String(item.rowKey);
          if (!item.isExtra && (rkStr.includes('|EXTRA|') || item.type === '1층실사' || item.type === '전산외발견' || item.judge === '전산외' || item.judge === '실사완료')) {
            item.isExtra = true;
          }
          auditResultsMap.set(rkStr, item);
        }
      });
      buildAuditLookupIndexes();
      const dt = new Date(cached.savedAt || Date.now());
      const hhmm = String(dt.getHours()).padStart(2, '0') + ':' + String(dt.getMinutes()).padStart(2, '0');
      const syncEl = document.getElementById('auditSyncInfo');
      if (syncEl) syncEl.textContent = `📱 폰 캐시 ${auditSysRows.length.toLocaleString()}건 (${hhmm})`;
      rebuildMergedData();
      return true;
    }

    window.addEventListener('DOMContentLoaded', function() {
      const savedWorker = localStorage.getItem('wms_worker_name');
      if (savedWorker) document.getElementById('workerName').value = savedWorker;

      const savedFloor = localStorage.getItem(FLOOR_STORAGE_KEY);
      if (savedFloor && FLOOR_CONFIG[savedFloor]) {
        selectedFloor = savedFloor;
      }

      try {
        const savedFlow = localStorage.getItem(FLOW_ORDER_STORAGE_KEY);
        if (savedFlow === 'tier' || savedFlow === 'bay') auditFlowOrder = savedFlow;
        const savedBt = localStorage.getItem(BT_SCANNER_STORAGE_KEY);
        if (savedBt === '0') btScannerEnabled = false;
      } catch (e) {}
      syncFlowOrderUI();
      syncBtScannerUI();
      initBtScannerListener();
      initFullscreenAndPwa();
      initInboundModule();

      loadCustom2FZones();
      loadSavedPcSyncMeta();
      syncFloorUI();
      restoreQueueFromStorage();
      renderZonePanel();
      preloadAuditCacheForFloor(selectedFloor);
      loadList();
      if (syncQueue.length > 0) {
        processSyncQueue();
      }
      startMultiWorkerAutoSync();
    });

    function selectFloor(floor) {
      if (!FLOOR_CONFIG[floor]) return;
      if (selectedFloor === floor) return;

      selectedFloor = floor;
      try { localStorage.setItem(FLOOR_STORAGE_KEY, floor); } catch (e) {}

      selectedZones.clear();
      selectedTiers.clear();
      mapSelectedCodes.clear();
      activeMapZone = '';
      mapGridScrollByKey = {};
      lastRenderedMapKey = '';
      const rmBoxClr = document.getElementById('rackMapContainer');
      if (rmBoxClr) rmBoxClr._lastMapHtml = '';
      zoneRange = 'ALL';
      searchQuery = '';
      listRenderLimit = 120;
      const searchEl = document.getElementById('listSearchInput');
      if (searchEl) searchEl.value = '';
      const chkAllEl = document.getElementById('chkAll');
      if (chkAllEl) chkAllEl.checked = false;

      syncFloorUI();
      serverData = [];
      auditSysRows = [];
      auditSysByLocMap = new Map();
      auditResultsMap = new Map();
      auditLoadedFloor = '';
      rebuildMergedData();

      preloadAuditCacheForFloor(floor).then(() => {
        loadList();
      });

      showToast(`${FLOOR_CONFIG[floor].name} (${floor}) 화면으로 전환되었습니다.`);
    }

    function syncFloorUI() {
      const cfg = FLOOR_CONFIG[selectedFloor] || FLOOR_CONFIG['3F'];
      document.documentElement.style.setProperty('--floor-accent', cfg.accent);

      document.querySelectorAll('#floorTopTabs .floor-top-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.floor === selectedFloor);
      });

      const hintEl = document.getElementById('pillPrefixHint');
      if (hintEl) hintEl.innerHTML = `층 생략 시 <strong>${cfg.label}-</strong> 자동 부착`;

      const titleEl = document.getElementById('zoneTitleLabel');
      if (titleEl) titleEl.textContent = `📍 ${cfg.label} 구역:`;

      const headerTitle = document.getElementById('unifiedHeaderTitle');
      if (headerTitle) headerTitle.textContent = `📦 ${cfg.label} 통합 현황`;

      const searchEl = document.getElementById('listSearchInput');
      if (searchEl) searchEl.placeholder = `SKU·상품명·제품LOT(PLT)·로케이션 검색 (예: GLMX124 / ${cfg.sample})`;

      const is2F = (selectedFloor === '2F');
      const btn2fList = document.getElementById('btnConfig2FZones');
      if (btn2fList) btn2fList.style.display = is2F ? 'inline-block' : 'none';

      renderTierFilterBar();
      syncCameraHeaderBtn();
    }

    function syncCameraHeaderBtn() {
      const hdrBtn = document.getElementById('btnHeaderCamToggle');
      if (!hdrBtn) return;
      if (isCameraDrawerOpen) {
        hdrBtn.textContent = isScanning ? '⏹ 스캔 끄기' : '📷 서랍 닫기';
        hdrBtn.classList.add('open');
      } else {
        hdrBtn.textContent = '📷 스캔 켜기';
        hdrBtn.classList.remove('open');
      }
    }

    async function toggleCameraDrawer() {
      if (isCameraDrawerOpen) {
        await closeCameraDrawer();
      } else {
        await openCameraDrawer();
      }
    }

    async function openCameraDrawer() {
      isCameraDrawerOpen = true;
      const drawer = document.getElementById('cameraDrawer');
      if (drawer) drawer.classList.add('open');
      syncCameraHeaderBtn();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      clearError();
      initAudio();
      if (!isScanning) {
        await startCamera();
      }
      syncCameraHeaderBtn();
    }

    async function closeCameraDrawer() {
      isCameraDrawerOpen = false;
      const drawer = document.getElementById('cameraDrawer');
      if (drawer) drawer.classList.remove('open');
      if (isScanning && scanTargetMode !== 'physical') {
        await stopCamera();
      }
      syncCameraHeaderBtn();
    }

    function setScanMode(mode) {
      scanMode = mode;
      document.querySelectorAll('#scanModeSeg .seg-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.sm === mode);
      });
      if (isScanning) {
        if (mode === 'auto') updateHud('자동판별: 재고 있으면 실사, 비면 빈자리 등록');
        else if (mode === 'empty') updateHud('빈자리등록 모드: 바코드 스캔 시 빈자리 등록창');
        else if (mode === 'item') updateHud('품목·PLT 추적: 상품바코드 · 파렛트ID · 랙 스캔');
        else updateHud('재고조사 모드: 바코드 스캔 시 전산재고 대조창');
      }
    }

    async function openItemScanFromSearch() {
      setScanMode('item');
      if (!isCameraDrawerOpen) {
        await openCameraDrawer();
      } else {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        if (!isScanning) await startCamera();
      }
      updateHud('품목·PLT 추적: 상품바코드 또는 파렛트ID를 비추세요');
    }

    function saveWorker() {
      localStorage.setItem('wms_worker_name', document.getElementById('workerName').value.trim());
    }

    function savePreferredCamera(deviceId, label) {
      try {
        if (deviceId) localStorage.setItem(CAM_ID_KEY, deviceId);
        if (label) localStorage.setItem(CAM_LABEL_KEY, label);
      } catch (e) {}
    }

    function clearPreferredCamera() {
      try {
        localStorage.removeItem(CAM_ID_KEY);
        localStorage.removeItem(CAM_LABEL_KEY);
      } catch (e) {}
    }

    function initAudio() {
      try {
        if (!audioCtx) {
          const AC = window.AudioContext || window.webkitAudioContext;
          if (AC) audioCtx = new AC();
        }
        if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
      } catch (e) {}
    }

    function playBeep(freq, duration) {
      try {
        if (!audioCtx) return;
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq || 1350;
        gain.gain.value = 0.12;
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start();
        osc.stop(audioCtx.currentTime + (duration || 0.08));
      } catch (e) {}
    }

    // ================= 백그라운드 대기열 (0초 체감 저장) =================
    function persistQueue() {
      try {
        localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(syncQueue));
      } catch (e) {}
    }

    function restoreQueueFromStorage() {
      try {
        const raw = localStorage.getItem(QUEUE_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            syncQueue = parsed.map(t => (t.status === 'sending' ? Object.assign({}, t, { status: 'pending' }) : t));
          }
        }
      } catch (e) {
        syncQueue = [];
      }
      updateSyncBar();
    }

    function updateSyncBar(showDoneBriefly) {
      const bar = document.getElementById('syncBar');
      const txt = document.getElementById('syncText');
      const retryBtn = document.getElementById('syncRetryBtn');

      if (syncDoneHideTimer) {
        clearTimeout(syncDoneHideTimer);
        syncDoneHideTimer = null;
      }

      const pending = syncQueue.filter(t => t.status === 'pending' || t.status === 'sending');
      const failed = syncQueue.filter(t => t.status === 'failed');

      if (failed.length > 0 && pending.length === 0) {
        bar.className = 'sync-bar error';
        txt.textContent = `⚠️ 네트워크 오류로 저장 실패 (${failed.length}건)`;
        retryBtn.style.display = 'inline-block';
      } else if (pending.length > 0) {
        bar.className = 'sync-bar syncing';
        txt.textContent = `⏳ 구글 시트에 백그라운드 저장 중... (남은 ${pending.length}건)`;
        retryBtn.style.display = 'none';
      } else if (showDoneBriefly) {
        bar.className = 'sync-bar done';
        txt.textContent = '✅ 구글 시트 저장 완료';
        retryBtn.style.display = 'none';
        syncDoneHideTimer = setTimeout(() => {
          bar.className = 'sync-bar';
        }, 2000);
      } else {
        bar.className = 'sync-bar';
        retryBtn.style.display = 'none';
      }
    }

    function enqueueTask(task) {
      syncQueue.push(task);
      persistQueue();
      rebuildMergedData();
      updateSyncBar();
      processSyncQueue();
    }

    async function processSyncQueue() {
      if (isQueueProcessing) return;
      isQueueProcessing = true;

      let processedAny = false;
      let touchedAudit = false;

      try {
        while (true) {
          const task = syncQueue.find(t => t.status === 'pending');
          if (!task) break;

          task.status = 'sending';
          persistQueue();
          updateSyncBar();

          try {
            const res = await apiPost(task.payload);
            processedAny = true;

            syncQueue = syncQueue.filter(t => t.id !== task.id);
            persistQueue();

            if (task.payload.action === 'add') {
              if (res && res.success) {
                updateRecentState(task.id, 'saved', '저장됨');
              } else {
                const msg = (res && res.message) ? res.message : '이미 등록됨';
                updateRecentState(task.id, 'dup', msg);
                showToast(`${task.payload.code}: ${msg}`);
              }
            } else if (task.payload.action === 'saveAudit') {
              touchedAudit = true;
            }
          } catch (err) {
            task.status = 'failed';
            persistQueue();
            if (task.payload.action === 'add') {
              updateRecentState(task.id, 'err', '전송 실패');
            }
            break;
          }
        }
      } finally {
        isQueueProcessing = false;
        const hasPending = syncQueue.some(t => t.status === 'pending' || t.status === 'sending');
        const hasFailed = syncQueue.some(t => t.status === 'failed');

        if (!hasPending && !hasFailed && processedAny) {
          updateSyncBar(true);
          loadList();
        } else {
          updateSyncBar(false);
          rebuildMergedData();
        }
      }
    }

    function retryFailedTasks() {
      syncQueue.forEach(t => {
        if (t.status === 'failed') {
          t.status = 'pending';
          if (t.payload.action === 'add') {
            updateRecentState(t.id, 'saving', '재전송 중');
          }
        }
      });
      persistQueue();
      updateSyncBar();
      processSyncQueue();
    }

    function updateRecentState(taskId, state, msg) {
      const item = recentItems.find(r => r.id === taskId);
      if (item) {
        item.state = state;
        item.msg = msg || '';
        renderRecent();
      }
    }


    let auditStateByLocMap = new Map(); // loc -> { state: 'TODO'|'MATCH'|'DIFF'|'EXTRA', sysQty, actQty, worker, sysCount, extraCount, firstExtra }

    function buildAuditStateByLoc() {
      const groups = buildLocationGroups();
      const map = new Map();
      let totalAuditLocs = 0;
      let doneLocs = 0;
      let matchLocs = 0;
      let diffLocs = 0;

      groups.forEach(g => {
        totalAuditLocs++;
        if (g.state !== 'TODO') doneLocs++;
        if (g.state === 'MATCH') matchLocs++;
        if (g.state === 'DIFF' || g.state === 'EXTRA') diffLocs++;

        const totalSysQty = g.sysItems.reduce((acc, i) => acc + (Number(i.sysQty) || 0), 0);
        const totalActQty = g.sysItems.reduce((acc, i) => acc + (i.auditResult ? (Number(i.auditResult.actualQty) || 0) : 0), 0)
                          + g.extraItems.reduce((acc, i) => acc + (Number(i.actualQty) || 0), 0);
        const first = g.sysItems[0];
        const auditedWorker = (first && first.auditResult && first.auditResult.worker)
          ? first.auditResult.worker
          : ((g.extraItems[0] && g.extraItems[0].worker) ? g.extraItems[0].worker : '');

        let hasSecondConfirmed = false;
        let secondWorker = '';
        g.sysItems.forEach(i => {
          if (i.auditResult) {
            const sc = parseSecondCheckMeta(i.auditResult.memo);
            if (sc.hasSecond) {
              hasSecondConfirmed = true;
              if (!secondWorker && sc.secondWorker) secondWorker = sc.secondWorker;
            }
          }
        });
        g.extraItems.forEach(e => {
          const sc = parseSecondCheckMeta(e.memo);
          if (sc.hasSecond) {
            hasSecondConfirmed = true;
            if (!secondWorker && sc.secondWorker) secondWorker = sc.secondWorker;
          }
        });

        const needsRecheck = (g.state === 'DIFF' || g.state === 'EXTRA') && !hasSecondConfirmed;
        const extraSearchBlob = g.extraItems.map(e => `${e.skuId || ''} ${e.skuName || ''} ${e.lot || ''} ${e.palletId || ''}`).join(' ');

        map.set(g.loc, {
          state: g.state,
          sysQty: totalSysQty,
          actQty: totalActQty,
          worker: auditedWorker,
          sysCount: g.sysItems.length,
          extraCount: g.extraItems.length,
          firstExtra: g.extraItems[0] || null,
          firstSys: first || null,
          hasSecondConfirmed: hasSecondConfirmed,
          secondWorker: secondWorker,
          needsRecheck: needsRecheck,
          extraSearchBlob: extraSearchBlob
        });
      });

      auditStateByLocMap = map;
      return { totalAuditLocs, doneLocs, matchLocs, diffLocs };
    }

    function rebuildMergedData() {
      const auditStats = buildAuditStateByLoc();
      const map = new Map();

      serverData.forEach(item => {
        const cloned = Object.assign({}, item);
        const parsed = parseCodeParts(cloned.code);
        const itemFloor = String(parsed.floor || (/^(B?\d+F)$/i.test(String(cloned.floor || '')) ? cloned.floor : '')).toUpperCase();
        cloned.floor = itemFloor;
        cloned.gLine = String(parsed.zone || cloned.gLine || '').toUpperCase();
        cloned.gLineNorm = normalizeZone(cloned.gLine);
        cloned.bay = String(parsed.bay || cloned.bay || '');
        cloned.level = String(parsed.level || cloned.level || '');

        if (itemFloor === selectedFloor) {
          map.set(cloned.code.toUpperCase(), cloned);
        }
      });

      const queueDeltaByFloor = { '1F': 0, '2F': 0, '3F': 0 };

      syncQueue.forEach(task => {
        const p = task.payload;
        if (p.action === 'add') {
          const code = String(p.code || '').toUpperCase();
          const parsed = parseCodeParts(code, p.floor || selectedFloor);
          const fl = parsed.floor;
          if (queueDeltaByFloor[fl] !== undefined) queueDeltaByFloor[fl] += 1;

          if (fl === selectedFloor) {
            if (!map.has(code)) {
              map.set(code, {
                code: code,
                floor: fl,
                gLine: parsed.zone,
                gLineNorm: normalizeZone(parsed.zone),
                bay: parsed.bay,
                level: parsed.level,
                status: '빈자리',
                worker: p.worker || '현장작업자',
                memo: p.memo || '',
                timestamp: task.createdAt || Date.now(),
                isPending: true
              });
            }
          }
        } else if (p.action === 'updateStatus') {
          const codes = p.codes || [];
          codes.forEach(c => {
            const key = String(c).toUpperCase();
            const fl = parseCodeParts(key, p.floor || selectedFloor).floor;
            if (p.newStatus === '빈자리' || p.newStatus === '선점중') {
              if (map.has(key)) {
                map.get(key).status = p.newStatus;
                map.get(key).isPending = true;
              }
            } else {
              if (map.has(key)) {
                map.delete(key);
                if (queueDeltaByFloor[fl] !== undefined) queueDeltaByFloor[fl] -= 1;
              }
            }
          });
        }
      });

      // 1) WMS 로케이션 마스터 빈자리 목록 반영 (+ v41.4: 1F 내장 B01~B11 5단x60셀 자동 생성)
      const masterEmptyList = (selectedFloor === '1F')
        ? ((wmsMasterEmptyByFloor['1F'] && wmsMasterEmptyByFloor['1F'].length > 0) ? wmsMasterEmptyByFloor['1F'] : getBuiltIn1FCells())
        : (wmsMasterEmptyByFloor[selectedFloor] || []);
      if (masterEmptyList.length > 0) {
        masterEmptyList.forEach(rawLoc => {
          const upperLoc = String(rawLoc || '').trim().toUpperCase();
          if (!upperLoc) return;
          const sysInfo = auditSysByLocMap.get(upperLoc);
          const sysQty = sysInfo ? (Number(sysInfo.totalQty) || 0) : 0;
          if (sysQty > 0) return;

          if (!map.has(upperLoc)) {
            const parsed = parseCodeParts(upperLoc, selectedFloor);
            map.set(upperLoc, {
              code: upperLoc,
              floor: selectedFloor,
              gLine: parsed.zone,
              gLineNorm: normalizeZone(parsed.zone),
              bay: parsed.bay,
              level: parsed.level,
              status: '빈자리',
              worker: selectedFloor === '1F' ? '1층셀' : 'WMS마스터',
              memo: '',
              skuSummary: selectedFloor === '1F' ? '1층 실사 대기 (B01~B11 · 00~05단×60셀)' : '재고 없음 (빈 로케이션)',
              sysQty: 0,
              holdQty: 0,
              timestamp: 0,
              isPending: false
            });
          } else {
            const ex = map.get(upperLoc);
            if (ex.status !== '선점중') ex.status = '빈자리';
            ex.sysQty = 0;
          }
        });
      }

      // 2) 전산재고 데이터 통합
      if (auditSysByLocMap && auditSysByLocMap.size > 0) {
        const prefix = selectedFloor + '-';
        auditSysByLocMap.forEach((info, locKey) => {
          const upperLoc = String(locKey || '').trim().toUpperCase();
          if (!upperLoc || !upperLoc.startsWith(prefix)) return;
          if (isDockRecvLoc(upperLoc)) return; // 3F-RECV 도크 대기 파렛트는 전용 [🚚 도크대기] 패널에서 관리
          const totalQty = Number(info.totalQty) || 0;
          const holdQty = Number(info.holdQty) || 0;
          const parsed = parseCodeParts(upperLoc, selectedFloor);

          if (map.has(upperLoc)) {
            const existing = map.get(upperLoc);
            if (totalQty > 0) {
              if (existing.status !== '선점중' && existing.status !== '할당') existing.status = '재고있음';
            } else if (existing.status === '재고있음') {
              existing.status = '빈자리';
            }
            existing.sysQty = totalQty;
            existing.holdQty = holdQty;
            if (!existing.memo && info.firstSkuName && totalQty > 0) {
              existing.skuSummary = `${info.firstSkuName}${info.skuCount > 1 ? ' 외 ' + (info.skuCount - 1) : ''} (${totalQty.toLocaleString()}EA)`;
            }
          } else if (totalQty > 0) {
            map.set(upperLoc, {
              code: upperLoc,
              floor: selectedFloor,
              gLine: parsed.zone,
              gLineNorm: normalizeZone(parsed.zone),
              bay: parsed.bay,
              level: parsed.level,
              status: '재고있음',
              worker: 'WMS전산',
              memo: '',
              skuSummary: `${info.firstSkuName}${info.skuCount > 1 ? ' 외 ' + (info.skuCount - 1) : ''} (${totalQty.toLocaleString()}EA)`,
              sysQty: totalQty,
              holdQty: holdQty,
              timestamp: 0,
              isPending: false
            });
          }
        });
      }

      // 3) WMS 출고·이동 할당 통합
      if (wmsAllocByLocMap && wmsAllocByLocMap.size > 0) {
        const prefix = selectedFloor + '-';
        wmsAllocByLocMap.forEach((allocInfo, locKey) => {
          const upperLoc = String(locKey || '').trim().toUpperCase();
          if (!upperLoc || !upperLoc.startsWith(prefix)) return;
          if (upperLoc.includes('브랜드출고')) return;
          const parsed = parseCodeParts(upperLoc, selectedFloor);

          if (map.has(upperLoc)) {
            const existing = map.get(upperLoc);
            if (existing.status !== '선점중') {
              existing.status = '할당';
            }
            existing.allocInfo = allocInfo;
          } else {
            map.set(upperLoc, {
              code: upperLoc,
              floor: selectedFloor,
              gLine: parsed.zone,
              gLineNorm: normalizeZone(parsed.zone),
              bay: parsed.bay,
              level: parsed.level,
              status: '할당',
              worker: 'WMS할당',
              memo: '',
              allocInfo: allocInfo,
              sysQty: 0,
              holdQty: 0,
              timestamp: 0,
              isPending: false
            });
          }
        });
      }

      // 4) 전산외발견 등 실사결과만 존재하는 로케이션도 목록에 포함
      auditStateByLocMap.forEach((aInfo, locKey) => {
        if (!map.has(locKey)) {
          const parsed = parseCodeParts(locKey, selectedFloor);
          if (parsed.floor !== selectedFloor) return;
          map.set(locKey, {
            code: locKey,
            floor: selectedFloor,
            gLine: parsed.zone,
            gLineNorm: normalizeZone(parsed.zone),
            bay: parsed.bay,
            level: parsed.level,
            status: '빈자리',
            worker: aInfo.worker || '실사기록',
            memo: '',
            sysQty: 0,
            holdQty: 0,
            timestamp: 0,
            isPending: false
          });
        }
      });

      const merged = Array.from(map.values());
      merged.sort((a, b) => compareItemByFlowOrder(a, b));

      allData = merged;

      const displayCounts = { '1F': 0, '2F': 0, '3F': 0 };
      if (serverFloorCounts) {
        ['1F', '2F', '3F'].forEach(fl => {
          const base = Number(serverFloorCounts[fl]) || 0;
          displayCounts[fl] = Math.max(0, base + (queueDeltaByFloor[fl] || 0));
        });
      } else {
        serverData.forEach(item => {
          const fl = String(parseCodeParts(item.code).floor || '').toUpperCase();
          if (displayCounts[fl] !== undefined) displayCounts[fl] += 1;
        });
        ['1F', '2F', '3F'].forEach(fl => {
          displayCounts[fl] = Math.max(0, displayCounts[fl] + (queueDeltaByFloor[fl] || 0));
        });
      }

      if (displayCounts[selectedFloor] !== undefined) {
        displayCounts[selectedFloor] = allData.length;
      }

      document.getElementById('cnt-1F').textContent = displayCounts['1F'];
      document.getElementById('cnt-2F').textContent = displayCounts['2F'];
      document.getElementById('cnt-3F').textContent = displayCounts['3F'];

      // 통합 대시보드 통계 갱신
      let emptyCnt = 0, stockCnt = 0, allocCnt = 0;
      allData.forEach(d => {
        const st = getEffectiveListStatus(d);
        if (st === '빈자리') emptyCnt++;
        else if (st === '재고있음') stockCnt++;
        else if (st === '할당') allocCnt++;
      });

      const elEmpty = document.getElementById('stUnifiedEmpty');
      const elStock = document.getElementById('stUnifiedStock');
      const elAlloc = document.getElementById('stUnifiedAlloc');
      const elAudit = document.getElementById('stUnifiedAudit');
      const elAuditSub = document.getElementById('stUnifiedAuditSub');
      const elFill = document.getElementById('auditProgressFill');

      if (elEmpty) elEmpty.textContent = emptyCnt.toLocaleString();
      if (elStock) elStock.textContent = stockCnt.toLocaleString();
      if (elAlloc) elAlloc.textContent = allocCnt.toLocaleString();
      if (elAudit) elAudit.textContent = auditStats.doneLocs.toLocaleString();
      if (elAuditSub) {
        elAuditSub.textContent = auditStats.diffLocs > 0
          ? `실사완료 (오차 ${auditStats.diffLocs})`
          : `실사완료 / ${auditStats.totalAuditLocs.toLocaleString()}`;
      }
      if (elFill) {
        const pct = auditStats.totalAuditLocs > 0
          ? Math.min(100, Math.round((auditStats.doneLocs / auditStats.totalAuditLocs) * 100))
          : 0;
        elFill.style.width = `${pct}%`;
      }

      syncStatBoxHighlight();
      updateConsolBadgeCount();
      if (typeof updateInboundMainBadge === 'function') updateInboundMainBadge();
      if (document.getElementById('inboundModal') && document.getElementById('inboundModal').classList.contains('open')) renderIbV35ControlBadges();
      renderZonePanel();
      renderList();
    }

    function syncStatBoxHighlight() {
      document.querySelectorAll('.audit-stat-box.clickable').forEach(b => {
        const st = b.dataset.stat;
        const isOn = (st === 'AUDIT')
          ? (statusFilter === 'DIFF' || statusFilter === 'MATCH' || statusFilter === 'TODO')
          : (statusFilter === st);
        b.classList.toggle('active-stat', isOn);
      });
    }

    function onAuditStatBoxClick() {
      if (statusFilter === 'DIFF') setStatusFilter('MATCH');
      else if (statusFilter === 'MATCH') setStatusFilter('TODO');
      else if (statusFilter === 'TODO') setStatusFilter('ALL');
      else {
        const hasDiff = Array.from(auditStateByLocMap.values()).some(v => v.state === 'DIFF' || v.state === 'EXTRA');
        setStatusFilter(hasDiff ? 'DIFF' : 'MATCH');
      }
    }

