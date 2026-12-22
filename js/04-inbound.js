// Module 04: Inbound Inspection, ASN/PDA, Photos, Reports (Kakao/PNG/TSV/XLSX) & Team Board (v42.0-20261222)
    // ================= v28: 입고검수 풀 패키지 (ASN 대조 · 완박스/잔량박스 구분 · 사진 보고서 · 2D 적치선점) =================
    const InboundDB = {
      _dbPromise: null,
      open() {
        if (this._dbPromise) return this._dbPromise;
        this._dbPromise = new Promise((resolve) => {
          if (!('indexedDB' in window)) { resolve(null); return; }
          try {
            const req = indexedDB.open('WmsInboundInspectionDB_v1', 1);
            req.onupgradeneeded = (e) => {
              const db = e.target.result;
              if (!db.objectStoreNames.contains('sessions')) {
                db.createObjectStore('sessions', { keyPath: 'id' });
              }
            };
            req.onsuccess = (e) => resolve(e.target.result);
            req.onerror = () => resolve(null);
          } catch (e) { resolve(null); }
        });
        return this._dbPromise;
      },
      async saveSession(sessionObj) {
        const db = await this.open();
        if (!db) {
          try { localStorage.setItem('wms_ib_fallback_' + sessionObj.id, JSON.stringify(sessionObj)); } catch (e) {}
          return;
        }
        return new Promise((resolve) => {
          try {
            const tx = db.transaction('sessions', 'readwrite');
            tx.objectStore('sessions').put(sessionObj);
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
          } catch (e) { resolve(false); }
        });
      },
      async loadAllSessions() {
        const db = await this.open();
        if (!db) return [];
        return new Promise((resolve) => {
          try {
            const tx = db.transaction('sessions', 'readonly');
            const req = tx.objectStore('sessions').getAll();
            req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
            req.onerror = () => resolve([]);
          } catch (e) { resolve([]); }
        });
      }
    };

    let ibSessions = [];
    let ibActiveSessionId = '';
    let ibFilter = 'ALL'; // 'ALL' | 'PENDING' | 'OK' | 'ISSUE' | 'PARTIAL'
    let ibEditingItemId = '';
    let ibEditPallets = [];
    let ibEditDeletedPids = [];
    let ibEditIssues = new Set();
    let ibEditPhotos = [];
    let ibEditDeletedPhotoIds = [];
    let ibEditAssignedLocs = [];
    let ibEditingPltIdx = -1;
    let ibReportScope = 'ISSUE';
    let ibReportDateMerge = 'DATE'; // 'DATE'(해당 날짜 전체 합산) | 'SESSION'(현재 전표만)
    let ibSessionVisibility = 'ACTIVE'; // 'ACTIVE'(진행중 전표만) | 'ALL'(입고확정 포함)
    let teamNotesList = [];
    let teamBoardCollapsed = false;
    const IB_WATERMARK_PREF_KEY = 'wms_ib_photo_watermark_v1';
    let ibCloudStatus = 'idle'; // 'idle' | 'ok' | 'not_installed' | 'error'
    let ibLastCloudSyncTs = 0;
    let ibAutoSyncTimer = null;

    function getTodayYmd() {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    function createBlankInboundSession(labelSuffix) {
      const ymd = getTodayYmd();
      const id = `IB_${ymd}_${Date.now().toString(36).slice(-4)}`;
      const title = labelSuffix ? `${ymd} ${labelSuffix}` : `${ymd} 입고검수`;
      return {
        id: id,
        date: ymd,
        title: title,
        inType: '일반입고',
        memo: '',
        createdAt: Date.now(),
        items: []
      };
    }

    function getActiveInboundSession() {
      let s = ibSessions.find(x => x.id === ibActiveSessionId);
      if (!s) {
        if (ibSessions.length === 0) {
          s = createBlankInboundSession('');
          ibSessions.push(s);
          InboundDB.saveSession(s);
        } else {
          s = ibSessions[0];
        }
        ibActiveSessionId = s.id;
      }
      return s;
    }

    async function persistActiveInboundSession() {
      const s = getActiveInboundSession();
      s.updatedAt = Date.now();
      await InboundDB.saveSession(s);
      updateInboundMainBadge();
    }

    async function initInboundModule() {
      const loaded = await InboundDB.loadAllSessions();
      loaded.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
      ibSessions = loaded;
      const today = getTodayYmd();
      const todaySess = ibSessions.find(s => s.date === today);
      if (todaySess) {
        ibActiveSessionId = todaySess.id;
      } else {
        const fresh = createBlankInboundSession('');
        ibSessions.unshift(fresh);
        ibActiveSessionId = fresh.id;
        await InboundDB.saveSession(fresh);
      }
      try {
        const savedNotes = localStorage.getItem('wms_team_notes_cache_v1');
        if (savedNotes) {
          const parsedN = JSON.parse(savedNotes);
          if (Array.isArray(parsedN)) teamNotesList = parsedN;
        }
        const wmPref = localStorage.getItem(IB_WATERMARK_PREF_KEY);
        const wmChk = document.getElementById('chkIbPhotoWatermark');
        if (wmChk && wmPref === '0') wmChk.checked = false;
      } catch (e) {}
      renderTeamBoard();
      updateInboundMainBadge();
      updateUnresolvedBadgeCount();
      // 앱 시작 시 구글 시트 [입고검수] 탭에서 동료 작업자 내역 + 팀공지 자동 수신
      syncInboundFromCloud(true);
    }

    function updateIbCloudBarUI(state, msg) {
      ibCloudStatus = state;
      const bar = document.getElementById('ibCloudSyncBar');
      const txt = document.getElementById('ibCloudSyncText');
      if (!bar || !txt) return;
      bar.className = 'ib-cloud-bar' + (state === 'ok' ? ' ok' : (state === 'not_installed' ? ' warn' : (state === 'error' ? ' err' : '')));
      txt.textContent = msg;
    }

    function mergeInboundSessionsFromServer(serverSessions) {
      if (!Array.isArray(serverSessions)) return false;
      let changed = false;
      const localMap = new Map(ibSessions.map(s => [s.id, s]));

      serverSessions.forEach(ss => {
        if (!ss || !ss.id) return;
        const localSess = localMap.get(ss.id);
        if (!localSess) {
          ibSessions.push(ss);
          InboundDB.saveSession(ss);
          changed = true;
          return;
        }
        // 세션 메타 병합
        if (ss.title && ss.title !== localSess.title) { localSess.title = ss.title; changed = true; }
        if (ss.inType && ss.inType !== localSess.inType) { localSess.inType = ss.inType; changed = true; }
        if (ss.memo && ss.memo !== localSess.memo) { localSess.memo = ss.memo; changed = true; }

        // 품목 단위 병합 (서버 사진 URL 보존 + 로컬 캐시 dataUrl 유지)
        const localItemMap = new Map((localSess.items || []).map(it => [it.id, it]));
        (ss.items || []).forEach(srvIt => {
          const locIt = localItemMap.get(srvIt.id);
          if (!locIt) {
            localSess.items.push(srvIt);
            changed = true;
          } else {
            const locPhotoById = new Map((locIt.photos || []).map(p => [String(p.id), p]));
            const mergedPhotos = (srvIt.photos || []).map(sp => {
              const lp = locPhotoById.get(String(sp.id));
              return Object.assign({}, lp || {}, sp);
            });
            // 아직 서버 업로드 안 된 로컬 사진이 있으면 유지
            (locIt.photos || []).forEach(lp => {
              if (!lp.url && lp.dataUrl && !mergedPhotos.some(mp => String(mp.id) === String(lp.id))) {
                mergedPhotos.push(lp);
              }
            });

            if ((srvIt.updatedAt || 0) >= (locIt.updatedAt || 0) || (srvIt.pallets || []).length !== (locIt.pallets || []).length) {
              Object.assign(locIt, srvIt, { photos: mergedPhotos });
              changed = true;
            }
          }
        });

        localSess.updatedAt = Math.max(localSess.updatedAt || 0, ss.updatedAt || 0);
        InboundDB.saveSession(localSess);
      });

      ibSessions.sort((a, b) => {
        if (a.date !== b.date) return String(b.date || '').localeCompare(String(a.date || ''));
        return (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0);
      });

      // 현재 선택된 세션이 비어 있고 서버에 오늘 세션이 있으면 자동으로 오늘 공유 세션 선택
      const cur = ibSessions.find(s => s.id === ibActiveSessionId);
      if (cur && (!cur.items || cur.items.length === 0)) {
        const today = getTodayYmd();
        const richer = ibSessions.find(s => s.date === today && s.items && s.items.length > 0);
        if (richer && richer.id !== cur.id) {
          ibActiveSessionId = richer.id;
          changed = true;
        }
      }
      return changed;
    }

    async function syncInboundFromCloud(silent) {
      if (!GAS_API_URL) return false;
      if (!silent) updateIbCloudBarUI('idle', '⏳ 구글 시트 [입고검수] 동기화 중...');
      try {
        const res = await fetch(`${GAS_API_URL}?action=inboundData&days=14&t=${Date.now()}`);
        const json = await res.json();
        if (!json || !json.success) {
          // 기존 Code.gs에 입고검수 1줄 연결 전인 경우 안내
          updateIbCloudBarUI('not_installed', '⚠️ 시트 미연결 (Apps Script 입고검수 연동 추가 후 실시간 공유)');
          return false;
        }
        ibLastCloudSyncTs = Date.now();
        const changed = mergeInboundSessionsFromServer(json.sessions || []);
        if (Array.isArray(json.teamNotes)) {
          const prevActiveIds = (typeof getActiveSuspectDispatchIdSet === 'function') ? getActiveSuspectDispatchIdSet() : new Set();
          const hadPriorSync = Boolean(window._sdInitialSyncDone);
          teamNotesList = json.teamNotes;
          try { localStorage.setItem('wms_team_notes_cache_v1', JSON.stringify(teamNotesList)); } catch (e) {}
          renderTeamBoard();
          if (typeof getActiveSuspectDispatchIdSet === 'function') {
            const nextActiveIds = getActiveSuspectDispatchIdSet();
            if (hadPriorSync) {
              let newlyAdded = 0;
              nextActiveIds.forEach(id => { if (!prevActiveIds.has(id)) newlyAdded++; });
              if (newlyAdded > 0) {
                showToast(`🚨 새 의심랙 확인 지시 ${newlyAdded}건이 도착했습니다!`);
              }
            }
            window._sdInitialSyncDone = true;
          }
        }
        const hhmm = formatShortHHMM('', ibLastCloudSyncTs);
        const totalSrvItems = (json.sessions || []).reduce((acc, s) => acc + ((s.items || []).length), 0);
        updateIbCloudBarUI('ok', `☁️ 구글 시트 [입고검수] 실시간 공유중 · ${hhmm} (최근 14일 ${totalSrvItems}건)`);
        updateInboundMainBadge();
        updateUnresolvedBadgeCount();

        const modalOpen = document.getElementById('inboundModal').classList.contains('open');
        const itemOpen = document.getElementById('inboundItemModal').classList.contains('open');
        if (modalOpen && !itemOpen) {
          renderInboundModal();
        }
        if (!silent) {
          showToast(changed ? '🔄 동료 입고검수 내역이 반영되었습니다!' : '✅ 최신 구글 시트 상태입니다.');
        }
        return true;
      } catch (err) {
        updateIbCloudBarUI('error', '📴 오프라인 모드 (폰에 자동 저장됨 · 연결 시 재동기화)');
        return false;
      }
    }

    function startInboundAutoSync() {
      stopInboundAutoSync();
      ibAutoSyncTimer = setInterval(() => {
        if (document.hidden) return;
        const modalOpen = document.getElementById('inboundModal').classList.contains('open');
        const itemOpen = document.getElementById('inboundItemModal').classList.contains('open');
        if (!modalOpen || itemOpen) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        syncInboundFromCloud(true);
      }, 20000);
    }

    function stopInboundAutoSync() {
      if (ibAutoSyncTimer) {
        clearInterval(ibAutoSyncTimer);
        ibAutoSyncTimer = null;
      }
    }

    async function pushInboundItemToCloud(sess, item, deletedPids, deletedPhotoIds) {
      if (!GAS_API_URL) return;
      const worker = document.getElementById('workerName').value.trim() || '현장작업자';
      const payload = {
        action: 'saveInboundItem',
        worker: worker,
        deletedPids: deletedPids || [],
        deletedPhotoIds: deletedPhotoIds || [],
        session: {
          id: sess.id,
          date: sess.date,
          title: sess.title,
          inType: sess.inType || '일반입고',
          memo: sess.memo || ''
        },
        item: {
          id: item.id,
          inType: item.inType || sess.inType || '일반입고',
          skuId: item.skuId,
          skuName: item.skuName,
          barcode: item.barcode || '',
          packQty: item.packQty || 1,
          asnQty: item.asnQty || 0,
          pdaNormQty: item.pdaNormQty || 0,
          pdaFaultQty: item.pdaFaultQty || 0,
          pdaRemQty: item.pdaRemQty || 0,
          pdaStat: item.pdaStat || '',
          pdaStatNm: item.pdaStatNm || '',
          pdaExp: item.pdaExp || '',
          pdaLots: item.pdaLots || [],
          pdaRows: item.pdaRows || [],
          pallets: item.pallets || [],
          issues: item.issues || [],
          damageBox: item.damageBox || 0,
          damageEa: item.damageEa || 0,
          procStatus: item.procStatus || '검수완료',
          assignedLocs: item.assignedLocs || [],
          memo: item.memo || '',
          worker: worker,
          photos: (item.photos || []).map(ph => ({
            id: ph.id,
            caption: ph.caption || '',
            url: ph.url || '',
            thumbUrl: ph.thumbUrl || '',
            fileId: ph.fileId || '',
            dataUrl: ph.url ? '' : (ph.dataUrl || '')
          }))
        }
      };

      updateIbCloudBarUI('idle', `⏳ [${item.skuId}] 구글 시트 저장 중...`);
      try {
        const res = await apiPost(payload);
        if (res && res.success) {
          // 서버에서 병합된 동료 파렛트 + 업로드된 드라이브 사진 링크 반영
          if (Array.isArray(res.pallets)) item.pallets = res.pallets;
          if (Array.isArray(res.photos)) {
            const locMap = new Map((item.photos || []).map(p => [String(p.id), p]));
            item.photos = res.photos.map(sp => {
              const lp = locMap.get(String(sp.id));
              return Object.assign({}, lp || {}, sp);
            });
          }
          await persistActiveInboundSession();
          renderInboundItemsList();
          const hhmm = formatShortHHMM('', Date.now());
          updateIbCloudBarUI('ok', `☁️ 구글 시트 [입고검수] 저장 완료 · ${hhmm}`);
        } else {
          updateIbCloudBarUI('not_installed', '⚠️ 폰에만 저장됨 (Apps Script 입고검수 연동 추가 필요)');
        }
      } catch (err) {
        // 네트워크 단절 시 사진 제외 경량 본문은 백그라운드 대기열에 넣어 자동 재전송
        const litePayload = Object.assign({}, payload, {
          item: Object.assign({}, payload.item, {
            photos: (payload.item.photos || []).map(ph => Object.assign({}, ph, { dataUrl: '' }))
          })
        });
        enqueueTask({
          id: 'ibsave_' + Date.now(),
          status: 'pending',
          createdAt: Date.now(),
          payload: litePayload
        });
        updateIbCloudBarUI('error', '📴 오프라인 대기열 저장됨 · 연결 시 자동 시트 전송');
      }
    }

    function computeInboundItemMetrics(item) {
      const pack = Math.max(1, Number(item.packQty) || 1);
      const asnQty = Math.max(0, Number(item.asnQty) || 0);
      const pallets = Array.isArray(item.pallets) ? item.pallets : [];

      let fullBoxes = 0;
      let partialBoxes = 0;
      let partialEa = 0;
      let totalEa = 0;
      const lotSet = new Set();
      let minExp = '';

      pallets.forEach(p => {
        const fb = Math.max(0, Number(p.fullBoxes) || 0);
        const pb = Math.max(0, Number(p.partialBoxes) || 0);
        const pe = Math.max(0, Number(p.partialEa) || 0);
        fullBoxes += fb;
        partialBoxes += pb;
        partialEa += pe;
        totalEa += (fb * pack) + pe;
        if (p.prodLot) lotSet.add(p.prodLot);
        if (p.expDate) {
          if (!minExp || p.expDate < minExp) minExp = p.expDate;
        }
      });

      const pdaNormQty = Math.max(0, Number(item.pdaNormQty) || 0);
      const pdaFaultQty = Math.max(0, Number(item.pdaFaultQty) || 0);
      const pdaTotal = pdaNormQty + pdaFaultQty;
      const pdaRemQty = asnQty > 0 ? Math.max(0, asnQty - pdaTotal) : Math.max(0, Number(item.pdaRemQty) || 0);
      const pdaPct = asnQty > 0 ? Math.min(100, Math.round((pdaTotal / asnQty) * 100)) : (pdaTotal > 0 ? 100 : 0);
      const hasPda = pdaTotal > 0;
      const pdaStatNm = String(item.pdaStatNm || item.pdaStat || '').trim();

      if (lotSet.size === 0 && Array.isArray(item.pdaLots)) {
        item.pdaLots.forEach(l => { if (l) lotSet.add(l); });
      }
      if (!minExp && item.pdaExp) minExp = item.pdaExp;
      if (!minExp && item.defaultExp) minExp = item.defaultExp;

      const fullEa = fullBoxes * pack;
      const totalBoxes = fullBoxes + partialBoxes;
      const hasAppCount = pallets.length > 0 || totalEa > 0;
      const hasCounted = hasAppCount || hasPda;
      const effectiveEa = hasAppCount ? totalEa : pdaNormQty;
      const diffQty = asnQty > 0 ? (effectiveEa - asnQty) : 0;
      const manualIssues = (Array.isArray(item.issues) ? item.issues : []).filter(x => x && x !== '정상');
      const dmgEa = Math.max(0, Number(item.damageEa) || 0);

      let judge = '미검수';
      let isIssue = false;
      let isPdaInProgress = false;

      if (!hasAppCount && !hasPda && manualIssues.length === 0 && dmgEa === 0) {
        judge = '미검수';
      } else if (!hasAppCount && hasPda) {
        if (pdaFaultQty > 0) {
          judge = `PDA불량 (${pdaFaultQty.toLocaleString()}EA)`;
          isIssue = true;
        } else if (manualIssues.length > 0 || dmgEa > 0) {
          judge = manualIssues[0] || '파손/이상';
          isIssue = true;
        } else if (asnQty > 0 && pdaNormQty > asnQty) {
          judge = `PDA과입 (+${(pdaNormQty - asnQty).toLocaleString()})`;
          isIssue = true;
        } else if (asnQty > 0 && pdaNormQty < asnQty) {
          judge = `PDA검수중 (${pdaPct}%)`;
          isPdaInProgress = true;
        } else {
          judge = '✓ PDA완료';
        }
      } else if (asnQty === 0) {
        judge = manualIssues.includes('미등록 제품') ? '미등록' : (manualIssues.length > 0 || dmgEa > 0 ? manualIssues[0] || '파손' : '자율검수');
        isIssue = manualIssues.length > 0 || dmgEa > 0;
      } else if (diffQty > 0) {
        judge = `과입고 (+${diffQty.toLocaleString()})`;
        isIssue = true;
      } else if (diffQty < 0) {
        judge = `부족 (${diffQty.toLocaleString()})`;
        isIssue = true;
      } else if (manualIssues.length > 0 || dmgEa > 0) {
        judge = manualIssues[0] || '파손/이상';
        isIssue = true;
      } else {
        judge = '정상';
      }

      const boxSummaryText = partialBoxes > 0 || partialEa > 0
        ? `완${fullBoxes} + 잔${partialBoxes}(${partialEa}EA)`
        : `완${fullBoxes}박스`;

      return {
        pack, asnQty, palletCount: pallets.length,
        fullBoxes, fullEa, partialBoxes, partialEa,
        totalBoxes, totalEa, effectiveEa, diffQty,
        hasAppCount, hasPda, hasCounted, isPdaInProgress,
        pdaNormQty, pdaFaultQty, pdaTotal, pdaRemQty, pdaPct, pdaStatNm,
        lots: Array.from(lotSet), minExp, judge, isIssue,
        manualIssues, dmgEa, boxSummaryText
      };
    }

    function updateInboundMainBadge() {
      const el = document.getElementById('stInboundBadge');
      if (!el) return;
      const s = ibSessions.find(x => x.id === ibActiveSessionId);
      const dockPlts = getDockRecvPallets().length;
      const lotAnoms = computeRackLotAuditAnomalies().length;
      const parts = [];
      if (s && Array.isArray(s.items) && s.items.length > 0) {
        let issues = 0;
        s.items.forEach(it => {
          const m = computeInboundItemMetrics(it);
          const aud = auditInboundItemPda(it, m);
          if (m.isIssue || aud.highCount > 0) issues++;
        });
        parts.push(issues > 0 ? `${s.items.length}·⚠️${issues}` : `${s.items.length}`);
      }
      if (dockPlts > 0) parts.push(`🚚${dockPlts}`);
      if (lotAnoms > 0) parts.push(`🏷️${lotAnoms}`);
      el.textContent = parts.length > 0 ? `(${parts.join(' ')})` : '';
    }

    function openInboundModal() {
      isModalOpen = true;
      renderInboundModal();
      document.getElementById('inboundModal').classList.add('open');
      syncInboundFromCloud(true);
      fetchControlAlertsForCurrentDate(true);
      startInboundAutoSync();
    }

    function closeInboundModal() {
      stopInboundScanner();
      stopInboundAutoSync();
      document.getElementById('inboundModal').classList.remove('open');
      if (!hasAnyOpenModal()) {
        setTimeout(() => { if (!hasAnyOpenModal()) isModalOpen = false; }, 250);
      }
    }

    async function createNewInboundSessionPrompt() {
      const label = prompt('새 입고 검수 세션 이름을 입력하세요.\n예: 2차 화물 / 닥터멜락신 본사 / 회수건', '2차');
      if (label === null) return;
      const fresh = createBlankInboundSession(label.trim());
      ibSessions.unshift(fresh);
      ibActiveSessionId = fresh.id;
      await InboundDB.saveSession(fresh);
      renderInboundModal();
      showToast(`✅ 새 입고 세션 [${fresh.title}] 생성됨`);
    }

    function switchInboundSession(sid) {
      ibActiveSessionId = sid;
      renderInboundModal();
    }

    async function setInboundSessionType(t) {
      const s = getActiveInboundSession();
      s.inType = t;
      await persistActiveInboundSession();
      renderInboundModal();
      apiPost({ action: 'saveInboundSessionMeta', session: { id: s.id, title: s.title, inType: s.inType, memo: s.memo || '' } }).catch(() => {});
    }

    async function saveInboundSessionMemo(val) {
      const s = getActiveInboundSession();
      s.memo = String(val || '').trim();
      await persistActiveInboundSession();
      apiPost({ action: 'saveInboundSessionMeta', session: { id: s.id, title: s.title, inType: s.inType, memo: s.memo || '' } }).catch(() => {});
    }

    function setInboundFilter(f) {
      ibFilter = f;
      document.querySelectorAll('#ibFilterSeg .f-chip-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.ibf === f);
      });
      renderInboundItemsList();
    }

    function isInboundSessionCompleted(sess) {
      if (!sess) return false;
      const title = String(sess.title || '');
      if (title.includes('입고확정')) return true;
      const items = Array.isArray(sess.items) ? sess.items : [];
      if (items.length === 0) return false;
      return items.every(it => String(it.pdaStat || '') === '40' || String(it.pdaStatNm || '').includes('입고확정'));
    }

    function setIbSessionVisibility(mode) {
      ibSessionVisibility = (mode === 'ALL') ? 'ALL' : 'ACTIVE';
      renderInboundModal();
    }

    function renderInboundModal() {
      const activeList = ibSessions.filter(x => !isInboundSessionCompleted(x));
      const doneCnt = ibSessions.length - activeList.length;

      document.querySelectorAll('#ibSessionVisSeg .seg-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.sv === ibSessionVisibility);
        if (b.dataset.sv === 'ACTIVE') b.textContent = `🟢 진행중만 (${activeList.length})`;
        else b.textContent = `📋 완료포함 (${ibSessions.length}${doneCnt > 0 ? ' · 확정' + doneCnt : ''})`;
      });

      let visibleSessions = (ibSessionVisibility === 'ACTIVE' && activeList.length > 0)
        ? activeList.slice()
        : ibSessions.slice();

      const targetDateStr = getIbControlTargetDate();
      if (targetDateStr) {
        const byDate = visibleSessions.filter(x => String(x.date || '') === targetDateStr);
        if (byDate.length > 0) {
          visibleSessions = byDate;
        } else {
          const anyByDate = ibSessions.filter(x => String(x.date || '') === targetDateStr);
          if (anyByDate.length > 0) visibleSessions = anyByDate;
        }
      }
      syncIbControlDateBarUI();

      let s = visibleSessions.find(x => x.id === ibActiveSessionId);
      if (!s) {
        s = visibleSessions[0] || getActiveInboundSession();
        if (s) ibActiveSessionId = s.id;
      }

      const sel = document.getElementById('ibSessionSelect');
      if (sel) {
        sel.innerHTML = visibleSessions.map(x => {
          const doneTag = isInboundSessionCompleted(x) ? '✓ ' : '';
          return `<option value="${escapeHtml(x.id)}" ${x.id === s.id ? 'selected' : ''}>${doneTag}${escapeHtml(x.title)} (${(x.items || []).length}건)</option>`;
        }).join('');
      }
      document.querySelectorAll('#ibSessionTypeSeg .seg-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.ibt === (s.inType || '일반입고'));
      });
      const memoEl = document.getElementById('ibSessionMemo');
      if (memoEl) memoEl.value = s.memo || '';

      renderInboundItemsList();
      updateIbReportMergeUI();
      updateUnresolvedBadgeCount();
      renderIbV35ControlBadges();
      ibControlAlertsData = null;
      fetchControlAlertsForCurrentDate(true);
      if (ibMainTab === 'DOCK') renderIbDockPanel();
      else if (ibMainTab === 'ALERTS') renderIbAlertsPanel();
      else if (ibMainTab === 'LOTAUDIT') renderIbLotAuditPanel();
      if (ibGatePanelOpen) renderIbPreConfirmGate();
    }

    function renderInboundItemsList() {
      const s = getActiveInboundSession();
      const items = Array.isArray(s.items) ? s.items : [];

      let countedCnt = 0, totalPlts = 0, sumFull = 0, sumPartial = 0, issueCnt = 0;
      items.forEach(it => {
        const m = computeInboundItemMetrics(it);
        if (m.hasCounted) countedCnt++;
        totalPlts += m.palletCount;
        sumFull += m.fullBoxes;
        sumPartial += m.partialBoxes;
        if (m.isIssue) issueCnt++;
      });

      const elItems = document.getElementById('ibStatItems');
      const elPlts = document.getElementById('ibStatPlts');
      const elBoxes = document.getElementById('ibStatBoxes');
      const elIssues = document.getElementById('ibStatIssues');
      if (elItems) elItems.textContent = `${countedCnt}/${items.length}`;
      if (elPlts) elPlts.textContent = `${totalPlts} PLT`;
      if (elBoxes) elBoxes.textContent = `완${sumFull}+잔${sumPartial}`;
      if (elIssues) elIssues.textContent = `${issueCnt}건`;

      let auditWarnCnt = 0, needPhotoCnt = 0;
      items.forEach(it => {
        const m = computeInboundItemMetrics(it);
        const aud = auditInboundItemPda(it, m);
        if (aud.warnings.length > 0) auditWarnCnt++;
        if (aud.needsPhoto) needPhotoCnt++;
      });
      document.querySelectorAll('#ibFilterSeg .f-chip-btn').forEach(b => {
        if (b.dataset.ibf === 'AUDIT_WARN') b.textContent = auditWarnCnt > 0 ? `🚨 감사경고 (${auditWarnCnt})` : '🚨 감사경고';
        else if (b.dataset.ibf === 'NEED_PHOTO') b.textContent = needPhotoCnt > 0 ? `📷 증빙필요 (${needPhotoCnt})` : '📷 증빙필요';
      });

      const filtered = items.filter(it => {
        const m = computeInboundItemMetrics(it);
        const aud = auditInboundItemPda(it, m);
        if (ibFilter === 'AUDIT_WARN') return aud.warnings.length > 0;
        if (ibFilter === 'NEED_PHOTO') return aud.needsPhoto;
        if (ibFilter === 'PENDING') return !m.hasCounted;
        if (ibFilter === 'PDA_ING') return m.isPdaInProgress || (m.hasPda && m.pdaRemQty > 0);
        if (ibFilter === 'OK') return m.hasCounted && !m.isIssue && !m.isPdaInProgress && aud.highCount === 0;
        if (ibFilter === 'ISSUE') return m.isIssue || aud.highCount > 0;
        if (ibFilter === 'PARTIAL') return m.partialBoxes > 0 || m.partialEa > 0 || aud.pdaRemEa > 0;
        return true;
      });

      const box = document.getElementById('ibItemsList');
      if (!box) return;
      if (filtered.length === 0) {
        box.innerHTML = `<div class="card" style="text-align:center; padding:22px; color:#94a3b8; font-size:12.5px;">
          ${items.length === 0
            ? '위 <b>[📤 ASN 엑셀]</b>을 올리거나 <b>[📷 바코드 스캔 / SKU 검색]</b>으로 입고 검수를 시작하세요.'
            : '해당 필터 조건에 맞는 입고 품목이 없습니다.'}
        </div>`;
        return;
      }

      box.innerHTML = filtered.map(it => {
        const m = computeInboundItemMetrics(it);
        const cross = evaluateInboundCrossCheck(it.skuId, m.pack, m.minExp);
        const aud = auditInboundItemPda(it, m, cross);
        const effIssue = m.isIssue || aud.highCount > 0;
        const cardCls = !m.hasCounted && !effIssue
          ? 'st-pending'
          : (effIssue ? (m.manualIssues.includes('미등록 제품') ? 'st-unreg' : 'st-issue') : 'st-ok');
        const judgeCls = !m.hasCounted && !m.isIssue
          ? 'badge-sync'
          : (m.isIssue ? 'badge-diff' : 'badge-ok');
        const typeCls = it.inType === '회수' ? 'badge-extra' : (it.inType === '재고이관' ? 'badge-alloc' : 'badge-stock');
        const safeId = String(it.id).replace(/'/g, "\\'");
        const asnStr = m.asnQty > 0 ? `ASN ${m.asnQty.toLocaleString()}EA` : 'ASN 미등록';
        const lotStr = m.lots.length > 0 ? `LOT: <strong>${escapeHtml(m.lots.slice(0, 2).join(', '))}</strong>` : 'LOT 미입력';
        const expStr = m.minExp ? ` · EXP ${escapeHtml(m.minExp)}` : '';
        const photoStr = (it.photos && it.photos.length > 0) ? ` · 📸 ${it.photos.length}` : '';
        const rackStr = (it.assignedLocs && it.assignedLocs.length > 0)
          ? `<div style="font-size:11px; color:#4ade80; font-weight:800; margin-top:3px;">📍 적치선점: ${escapeHtml(it.assignedLocs.join(', '))}</div>`
          : '';
        const warnBadges = [];
        if (cross.packMismatch) warnBadges.push('<span class="badge badge-diff">⚠️ 입수상이</span>');
        if (cross.fefoReverse) warnBadges.push('<span class="badge badge-exp-soon">⚠️ 유통역전</span>');
        if (m.dmgEa > 0) warnBadges.push(`<span class="badge badge-hold">파손 ${m.dmgEa}EA</span>`);

        return `
          <div class="ib-item-card ${cardCls}" onclick="openInboundItemModal('${safeId}')">
            <div class="ib-card-head">
              <div class="ib-card-sku">[${escapeHtml(it.skuId)}] ${escapeHtml(it.skuName || '')}</div>
              <span class="badge ${judgeCls}" style="margin-left:0; flex-shrink:0;">${escapeHtml(m.judge)}</span>
            </div>
            <div style="font-size:11px; color:#94a3b8;">
              <span class="badge ${typeCls}" style="margin-left:0; margin-right:4px;">${escapeHtml(it.inType || '일반입고')}</span>
              입수 ${m.pack} · ${asnStr} · ${m.palletCount} PLT
              ${warnBadges.join('')}
            </div>
            ${(m.hasPda || m.pdaStatNm) ? `
              <div class="ib-pda-bar-wrap ${m.pdaFaultQty > 0 || (m.asnQty > 0 && m.pdaNormQty > m.asnQty) ? 'warn' : (m.asnQty > 0 && m.pdaNormQty >= m.asnQty ? 'done' : '')}">
                <div class="ib-pda-bar-head">
                  <span>📱 PDA 검수: ${m.pdaNormQty.toLocaleString()} / ${m.asnQty.toLocaleString()} EA (${m.pdaPct}%)${m.pdaFaultQty > 0 ? ` · 불량 ${m.pdaFaultQty.toLocaleString()}` : ''}</span>
                  <span>${m.pdaRemQty > 0 ? `잔여 ${m.pdaRemQty.toLocaleString()}` : (m.pdaStatNm || '완료')}</span>
                </div>
                <div class="ib-pda-track"><div class="ib-pda-fill" style="width:${m.pdaPct}%;"></div></div>
              </div>
            ` : ''}
            ${m.hasAppCount ? `
              <div class="ib-box-pill-row">
                <span class="ib-pill-full">완 ${m.fullBoxes}박스 (${m.fullEa.toLocaleString()}EA)</span>
                ${(m.partialBoxes > 0 || m.partialEa > 0)
                  ? `<span class="ib-pill-partial">🔸 잔량 ${m.partialBoxes}박스 (${m.partialEa.toLocaleString()}EA)</span>`
                  : ''}
                <span class="ib-pill-total">앱 합계 ${m.totalEa.toLocaleString()} EA</span>
              </div>
            ` : ''}
            ${aud.warnings.length > 0 ? `
              <div class="ib-audit-pill-row">
                ${aud.warnings.slice(0, 3).map(w => `<span class="ib-audit-pill ${w.sev === 'high' ? '' : 'warn'}">${escapeHtml(w.shortLabel)}</span>`).join('')}
              </div>
            ` : ''}
            <div style="font-size:11px; color:#94a3b8; margin-top:3px;">
              ${lotStr}${expStr}${photoStr}${it.worker ? ` · 👤 ${escapeHtml(it.worker)}` : ''}${it.procStatus && it.procStatus !== '검수완료' ? ` · <b>[${escapeHtml(it.procStatus)}]</b>` : ''}
            </div>
            ${rackStr}
          </div>
        `;
      }).join('');
    }

    // --- ASN 엑셀 업로드 ---
    async function handleInboundAsnUpload(evt) {
      const file = evt.target.files && evt.target.files[0];
      evt.target.value = '';
      if (!file) return;

      try {
        if (typeof XLSX === 'undefined') {
          throw new Error('엑셀 분석 라이브러리가 아직 준비되지 않았습니다.');
        }
        const buf = await file.arrayBuffer();
        const wb = XLSX.read(buf, { type: 'array', cellDates: false });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const matrix = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });
        if (!matrix || matrix.length < 2) throw new Error('엑셀 시트에 데이터가 없습니다.');

        let hdrIdx = 0;
        for (let i = 0; i < Math.min(matrix.length, 10); i++) {
          const joined = matrix[i].map(c => String(c || '').replace(/\s+/g, '').toUpperCase()).join('|');
          if (joined.includes('SKU') || joined.includes('품목') || joined.includes('상품')) {
            hdrIdx = i;
            break;
          }
        }

        const headers = matrix[hdrIdx].map(h => String(h || '').replace(/\r?\n/g, ' ').replace(/\s+/g, '').toUpperCase());
        const findCol = (cands) => {
          for (const c of cands) {
            const k = c.replace(/\s+/g, '').toUpperCase();
            const idx = headers.findIndex(h => h === k || h.includes(k));
            if (idx >= 0) return idx;
          }
          return -1;
        };

        const cSku = findCol(['SKUID', '품목코드', '상품코드', 'ITEM_CD', 'ITEMCD']);
        const cName = findCol(['SKU명', '품목명', '상품명', 'ITEM_NM', 'ITEMNM']);
        const cBc = findCol(['바코드', 'SKUBARCODE', 'BARCODE']);
        const cPack = findCol(['입수', '박스입수', 'BOXQTY', 'BOX_QTY']);
        const cQty = findCol(['ASN등록수량', 'ASN수량', '입고예정수량', '예정수량', '지시수량', '주문수량', '입고수량', '수량', 'QTY']);
        const cLot = findCol(['제조LOT', '파렛트ID', 'LOT', '로트']);
        const cExp = findCol(['유통기한', '유통일', 'EXP', 'EXPRY']);

        if (cSku < 0 && cName < 0) {
          throw new Error('ASN 엑셀에서 SKU ID(품목코드) 또는 상품명 열을 찾지 못했습니다.');
        }

        const sess = getActiveInboundSession();
        let added = 0, updated = 0;

        for (let r = hdrIdx + 1; r < matrix.length; r++) {
          const row = matrix[r];
          const rawSku = cSku >= 0 ? String(row[cSku] || '').trim().toUpperCase() : '';
          const rawName = cName >= 0 ? String(row[cName] || '').trim() : '';
          if (!rawSku && !rawName) continue;
          if (rawSku === '합계' || rawName === '합계' || rawSku === 'TOTAL') continue;

          const asnQty = cQty >= 0 ? (Number(String(row[cQty] || '').replace(/,/g, '')) || 0) : 0;
          const catHit = auditSkuCatalog.find(c =>
            normalizeSearchSep(c.skuId) === normalizeSearchSep(rawSku)
          );
          const packQty = (cPack >= 0 && Number(String(row[cPack]).replace(/,/g, '')) > 0)
            ? Number(String(row[cPack]).replace(/,/g, ''))
            : (catHit && catHit.packQty > 0 ? catHit.packQty : 1);
          const skuId = rawSku || (catHit ? catHit.skuId : rawName.slice(0, 16));
          const skuName = rawName || (catHit ? catHit.skuName : skuId);
          const barcode = (cBc >= 0 && String(row[cBc] || '').trim()) || (catHit ? catHit.barcode : '');
          const initLot = cLot >= 0 ? String(row[cLot] || '').trim().toUpperCase() : '';
          const initExp = cExp >= 0 ? formatIbDateAuto(String(row[cExp] || '').trim()) : '';

          const existing = sess.items.find(it => normalizeSearchSep(it.skuId) === normalizeSearchSep(skuId));
          if (existing) {
            existing.asnQty = (Number(existing.asnQty) || 0) + asnQty;
            if (packQty > 1 && (!existing.packQty || existing.packQty <= 1)) existing.packQty = packQty;
            if (!existing.barcode && barcode) existing.barcode = barcode;
            updated++;
          } else {
            sess.items.push({
              id: 'ibi_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
              inType: sess.inType || '일반입고',
              skuId: skuId,
              skuName: skuName,
              barcode: barcode,
              packQty: packQty,
              asnQty: asnQty,
              defaultLot: initLot,
              defaultExp: initExp,
              pallets: [],
              issues: [],
              damageBox: 0,
              damageEa: 0,
              procStatus: '검수완료',
              memo: '',
              photos: [],
              assignedLocs: [],
              updatedAt: Date.now()
            });
            added++;
          }
        }

        if (added === 0 && updated === 0) throw new Error('가져올 유효한 품목 행이 없습니다.');
        if (!sess.memo) sess.memo = file.name.replace(/\.[^.]+$/, '');
        await persistActiveInboundSession();
        renderInboundModal();
        showToast(`✅ ASN 불러오기 완료! (신규 ${added}품목 · 합산 ${updated}품목)`);
        const asnWorker = document.getElementById('workerName').value.trim() || '현장작업자';
        apiPost({
          action: 'importInboundAsn',
          worker: asnWorker,
          session: { id: sess.id, date: sess.date, title: sess.title, inType: sess.inType || '일반입고', memo: sess.memo || '' },
          items: sess.items
        }).then(r => {
          if (r && r.success) {
            updateIbCloudBarUI('ok', `☁️ ASN ${sess.items.length}품목 구글 시트 공유 완료!`);
            showToast(`☁️ 동료 작업자 화면에도 ASN ${sess.items.length}품목 공유됨!`);
          }
        }).catch(() => {});
      } catch (err) {
        showToast(`⚠️ ASN 업로드 실패: ${err.message || err}`);
      }
    }

    // --- 빠른 품목 검색 / 바코드 스캔 / 라벨 OCR ---
    function onIbQuickSearchInput(val) {
      const q = String(val || '').trim().toUpperCase();
      const dd = document.getElementById('ibQuickAcDropdown');
      if (!dd) return;
      if (q.length < 2) {
        dd.classList.remove('open');
        dd.innerHTML = '';
        return;
      }

      const sess = getActiveInboundSession();
      const qNorm = normalizeSearchSep(q);
      const out = [];
      const seenSku = new Set();

      // 1) 현재 입고 세션 내 ASN/검수 품목 최우선
      (sess.items || []).forEach(it => {
        const hay = `${it.skuId} ${it.skuName} ${it.barcode || ''}`.toUpperCase();
        if (hay.includes(q) || (qNorm.length >= 3 && normalizeSearchSep(it.skuId).includes(qNorm))) {
          seenSku.add(normalizeSearchSep(it.skuId));
          out.push({ kind: 'SESSION', itemId: it.id, skuId: it.skuId, skuName: it.skuName, packQty: it.packQty, asnQty: it.asnQty });
        }
      });

      // 2) 기존 창고 전산 카탈로그(auditSkuCatalog)
      for (let i = 0; i < auditSkuCatalog.length && out.length < 15; i++) {
        const c = auditSkuCatalog[i];
        const kn = normalizeSearchSep(c.skuId);
        if (seenSku.has(kn)) continue;
        const hay = `${c.skuId} ${c.skuName} ${c.barcode || ''}`.toUpperCase();
        if (hay.includes(q) || (qNorm.length >= 3 && kn.includes(qNorm))) {
          seenSku.add(kn);
          out.push({ kind: 'CATALOG', skuId: c.skuId, skuName: c.skuName, barcode: c.barcode || '', packQty: c.packQty || 1 });
        }
      }

      window._ibQuickResults = out;
      if (out.length === 0) {
        dd.innerHTML = `
          <div class="ac-item" onclick="openNewInboundItemManual('${escapeHtml(q).replace(/'/g, "\\'")}')">
            <div class="ac-item-title">➕ [${escapeHtml(q)}] 미등록 신규 품목으로 검수 시작</div>
            <div class="ac-item-meta">ASN/전산에 없는 품목을 바로 추가합니다.</div>
          </div>
        `;
        dd.classList.add('open');
        return;
      }

      dd.innerHTML = out.map((r, idx) => `
        <div class="ac-item" onclick="selectIbQuickResult(${idx})">
          <div class="ac-item-title">${r.kind === 'SESSION' ? '📋 ' : '📦 '}[${escapeHtml(r.skuId)}] ${escapeHtml(r.skuName)}</div>
          <div class="ac-item-meta">${r.kind === 'SESSION' ? `현재 입고 목록 · ASN ${(r.asnQty || 0).toLocaleString()}EA` : `전산 마스터 · 입수 ${r.packQty}EA`}</div>
        </div>
      `).join('');
      dd.classList.add('open');
    }

    function onIbQuickSearchEnter() {
      const list = window._ibQuickResults || [];
      if (list.length > 0) {
        selectIbQuickResult(0);
        return;
      }
      const raw = String((document.getElementById('ibQuickSearchInput') || {}).value || '').trim().toUpperCase();
      if (!raw) return;
      handleInboundBarcodeScanned(raw);
    }

    function selectIbQuickResult(idx) {
      const r = (window._ibQuickResults || [])[idx];
      if (!r) return;
      document.getElementById('ibQuickSearchInput').value = '';
      document.getElementById('ibQuickAcDropdown').classList.remove('open');
      if (r.kind === 'SESSION') {
        openInboundItemModal(r.itemId);
      } else {
        openOrCreateInboundItemBySku(r.skuId, r.skuName, r.barcode || '', r.packQty || 1, '', '');
      }
    }

    function openNewInboundItemManual(prefillSku) {
      document.getElementById('ibQuickSearchInput').value = '';
      document.getElementById('ibQuickAcDropdown').classList.remove('open');
      const sku = String(prefillSku || '').trim().toUpperCase();
      openOrCreateInboundItemBySku(sku, sku ? `${sku} (미등록)` : '', '', 1, '', '', true);
    }

    async function openOrCreateInboundItemBySku(skuId, skuName, barcode, packQty, lot, exp, markUnreg) {
      const sess = getActiveInboundSession();
      const normSku = normalizeSearchSep(skuId);
      let hit = normSku ? sess.items.find(it => normalizeSearchSep(it.skuId) === normSku) : null;
      if (!hit) {
        hit = {
          id: 'ibi_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
          inType: sess.inType || '일반입고',
          skuId: skuId || '',
          skuName: skuName || '',
          barcode: barcode || '',
          packQty: Math.max(1, Number(packQty) || 1),
          asnQty: 0,
          defaultLot: lot || '',
          defaultExp: exp || '',
          pallets: [],
          issues: markUnreg ? ['미등록 제품'] : [],
          damageBox: 0,
          damageEa: 0,
          procStatus: markUnreg ? '전산반영 요청' : '검수완료',
          memo: '',
          photos: [],
          assignedLocs: [],
          updatedAt: Date.now()
        };
        sess.items.unshift(hit);
        await persistActiveInboundSession();
      } else {
        if (lot && !hit.defaultLot) hit.defaultLot = lot;
        if (exp && !hit.defaultExp) hit.defaultExp = exp;
      }
      renderInboundItemsList();
      openInboundItemModal(hit.id, lot, exp);
    }

    function handleInboundBarcodeScanned(rawCode) {
      const code = String(rawCode || '').trim().toUpperCase();
      stopInboundScanner();
      if (!code) return;

      const sess = getActiveInboundSession();
      const stripped = code.replace(/^0+/, '');

      // 1) 현재 입고 세션 내 SKU / 바코드 일치 먼저 검색
      const sessHit = (sess.items || []).find(it => {
        const bc = String(it.barcode || '').trim().toUpperCase();
        return normalizeSearchSep(it.skuId) === normalizeSearchSep(code) || (bc && (bc === code || bc.replace(/^0+/, '') === stripped));
      });
      if (sessHit) {
        showToast(`✅ ASN 품목 인식: [${sessHit.skuId}]`);
        openInboundItemModal(sessHit.id);
        return;
      }

      // 2) 전산 바코드 / 파렛트 / SKU 마스터 검색
      const bcRows = auditBarcodeIndex.get(code) || auditBarcodeIndex.get(stripped) || [];
      if (bcRows.length > 0) {
        const r = bcRows[0];
        showToast(`📦 마스터 인식: [${r.skuId}] ${r.skuName}`);
        openOrCreateInboundItemBySku(r.skuId, r.skuName, r.barcode || code, r.packQty || 1, '', '');
        return;
      }

      const palRows = auditPalletIndex.get(code) || [];
      if (palRows.length > 0) {
        const r = palRows[0];
        showToast(`🏷️ 파렛트 마스터 인식: [${r.skuId}]`);
        openOrCreateInboundItemBySku(r.skuId, r.skuName, r.barcode || '', r.packQty || 1, code, r.expDate || '');
        return;
      }

      const skuHit = auditSkuCatalog.find(c => normalizeSearchSep(c.skuId) === normalizeSearchSep(code));
      if (skuHit) {
        showToast(`🔎 SKU 인식: [${skuHit.skuId}]`);
        openOrCreateInboundItemBySku(skuHit.skuId, skuHit.skuName, skuHit.barcode || '', skuHit.packQty || 1, '', '');
        return;
      }

      // 3) 미등록 바코드/제품으로 즉시 생성
      showToast(`🆕 미등록 제품 스캔: ${code}`);
      openOrCreateInboundItemBySku(code, `미등록 제품 (${code})`, /^\d{8,14}$/.test(code) ? code : '', 1, '', '', true);
    }

    function handleInboundItemBtScan(code) {
      // 품목 상세창에서 BT 스캔 시 제조LOT/파렛트 입력칸으로 바로 채움
      const lotEl = document.getElementById('ibPltLot');
      if (lotEl) {
        lotEl.value = code;
        showToast(`🔫 제조LOT(PLT) 입력됨: ${code}`);
      }
    }

    // --- 입고검수 인라인 카메라 / OCR 스캐너 ---
    let ibScannerContext = ''; // 'main' | 'item'

    async function toggleInboundScanner(forOcr) {
      if (scanTargetMode === 'inbound' && ibScannerContext === 'main') {
        stopInboundScanner();
      } else {
        await startInboundScanner('main', forOcr);
      }
    }

    async function startIbItemLabelOcr() {
      if (scanTargetMode === 'inbound' && ibScannerContext === 'item') {
        stopInboundScanner();
      } else {
        await startInboundScanner('item', true);
      }
    }

    async function startInboundScanner(context, forOcr) {
      stopPhysicalScan(false);
      ibScannerContext = context;
      scanTargetMode = 'inbound';
      isOcrWideMode = !!forOcr;

      const wrap = document.getElementById('scannerWrap');
      const slot = document.getElementById(context === 'item' ? 'inlineIbItemScannerSlot' : 'inlineInboundScannerSlot');
      if (!slot || !wrap) return;
      slot.appendChild(wrap);
      wrap.classList.toggle('ocr-wide', isOcrWideMode);

      const mainBtn = document.getElementById('btnIbScanToggle');
      if (mainBtn && context === 'main') mainBtn.textContent = '⏹ 스캐너 닫기';
      const camTools = document.getElementById('ibInlineCamTools');
      const ocrBar = document.getElementById('ibOcrCaptureBar');
      const itemOcrBar = document.getElementById('ibItemOcrBar');
      if (camTools) camTools.style.display = context === 'main' ? 'flex' : 'none';
      if (ocrBar) ocrBar.style.display = context === 'main' ? 'flex' : 'none';
      if (itemOcrBar) itemOcrBar.style.display = context === 'item' ? 'flex' : 'none';

      if (!isScanning) await startCamera();

      const aimOverlay = document.getElementById('aimOverlay');
      const laserLine = document.getElementById('laserLine');
      if (isOcrWideMode) {
        await setZoomLevel(1.0);
        if (aimOverlay) aimOverlay.style.display = 'none';
        if (laserLine) laserLine.style.display = 'none';
        updateHud('박스 라벨 전체를 비춘 뒤 [📸 판독] 버튼을 누르세요');
      } else {
        if (activeEngine === 'native' && aimOverlay) aimOverlay.style.display = 'flex';
        if (laserLine) laserLine.style.display = 'block';
        updateHud('입고 박스 바코드를 빨간 선에 맞추세요');
      }
    }

    function stopInboundScanner() {
      if (scanTargetMode !== 'inbound') return;
      ibScannerContext = '';
      stopPhysicalScan(false);
      const mainBtn = document.getElementById('btnIbScanToggle');
      if (mainBtn) mainBtn.textContent = '📷 바코드 스캔';
      const camTools = document.getElementById('ibInlineCamTools');
      const ocrBar = document.getElementById('ibOcrCaptureBar');
      const itemOcrBar = document.getElementById('ibItemOcrBar');
      if (camTools) camTools.style.display = 'none';
      if (ocrBar) ocrBar.style.display = 'none';
      if (itemOcrBar) itemOcrBar.style.display = 'none';
      if (!isCameraDrawerOpen && isScanning) stopCamera();
    }

    async function cycleIbInlineZoom() {
      await cycleZoom();
      const val = zoomSteps[currentZoomIdx] || 1.0;
      const b = document.getElementById('btnIbInlineZoom');
      if (b) b.textContent = val <= 1.05 ? '🔍 1.0x (넓게)' : `🔍 ${val.toFixed(1)}x`;
    }

    async function runRawOcrOnVideo() {
      if (typeof Tesseract === 'undefined') throw new Error('글자 인식 엔진 로딩 중입니다. 2초 후 다시 시도해 주세요.');
      const video = document.getElementById('nativeVideo').style.display !== 'none'
        ? document.getElementById('nativeVideo')
        : document.querySelector('#reader video');
      if (!video || video.readyState < 2 || !video.videoWidth) throw new Error('카메라 화면이 준비되지 않았습니다.');

      const vw = video.videoWidth, vh = video.videoHeight;
      const cropW = Math.floor(vw * 0.96), cropH = Math.floor(vh * 0.94);
      const sx = Math.floor((vw - cropW) / 2), sy = Math.floor((vh - cropH) / 2);

      const canvas = document.createElement('canvas');
      const targetW = Math.min(1440, cropW);
      canvas.width = targetW;
      canvas.height = Math.floor(cropH * (targetW / cropW));
      const ctx = canvas.getContext('2d');
      ctx.drawImage(video, sx, sy, cropW, cropH, 0, 0, canvas.width, canvas.height);

      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const d = imgData.data;
      for (let i = 0; i < d.length; i += 4) {
        const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        const c = Math.max(0, Math.min(255, (g - 128) * 1.45 + 128));
        d[i] = c; d[i + 1] = c; d[i + 2] = c;
      }
      ctx.putImageData(imgData, 0, 0);

      if (!ocrWorkerInstance) ocrWorkerInstance = await Tesseract.createWorker('eng');
      const ret = await ocrWorkerInstance.recognize(canvas);
      return parseBoxLabelOcrFields((ret && ret.data && ret.data.text) ? ret.data.text : '');
    }

    async function captureInboundLabelOcr() {
      if (isOcrRunning) return;
      const box = document.getElementById('ibOcrStatusBox');
      const btn = document.getElementById('btnIbRunOcrSnap');
      if (box) { box.style.display = 'block'; box.textContent = '⏳ 라벨 글자 판독 중...'; }
      isOcrRunning = true;
      if (btn) btn.disabled = true;
      try {
        const parsed = await runRawOcrOnVideo();
        if (!parsed.matchedCatalog && !parsed.rawSku && !parsed.barcodeNum) {
          if (box) box.textContent = '⚠️ 라벨을 또렷하게 읽지 못했습니다. 다시 맞추거나 아래 검색창을 이용해 주세요.';
          return;
        }
        stopInboundScanner();
        playBeep(1550, 0.08);
        if (!parsed.matchedCatalog && !parsed.rawSku && parsed.barcodeNum) {
          if (box) box.style.display = 'none';
          handleInboundBarcodeScanned(parsed.barcodeNum);
          return;
        }
        const cat = parsed.matchedCatalog;
        const skuId = cat ? cat.skuId : parsed.rawSku;
        const skuName = cat ? cat.skuName : `${parsed.rawSku} (라벨 판독)`;
        const pack = parsed.packFromLabel > 0 ? parsed.packFromLabel : (cat && cat.packQty > 0 ? cat.packQty : 1);
        const expNorm = formatIbDateAuto(parsed.expDate || '');
        if (box) box.style.display = 'none';
        showToast(`🔤 라벨 판독: ${skuId} · LOT ${parsed.mfgLot || '-'}`);
        openOrCreateInboundItemBySku(skuId, skuName, parsed.barcodeNum || (cat ? cat.barcode : ''), pack, parsed.mfgLot || '', expNorm);
      } catch (err) {
        if (box) { box.style.display = 'block'; box.textContent = `⚠️ 판독 오류: ${err.message || err}`; }
      } finally {
        isOcrRunning = false;
        if (btn) btn.disabled = false;
      }
    }

    async function captureIbItemPalletOcr() {
      if (isOcrRunning) return;
      const btn = document.getElementById('btnIbItemRunOcr');
      isOcrRunning = true;
      if (btn) { btn.disabled = true; btn.textContent = '⏳ 판독 중...'; }
      try {
        const parsed = await runRawOcrOnVideo();
        stopInboundScanner();
        playBeep(1550, 0.08);
        if (parsed.mfgLot) document.getElementById('ibPltLot').value = parsed.mfgLot;
        if (parsed.expDate) document.getElementById('ibPltExp').value = formatIbDateAuto(parsed.expDate);
        if (parsed.packFromLabel > 0 && Number(document.getElementById('ibEditPack').value) <= 1) {
          document.getElementById('ibEditPack').value = parsed.packFromLabel;
          onIbItemSpecChanged();
        }
        refreshInboundItemCrossCheck();
        showToast(`🔤 라벨 반영: LOT ${parsed.mfgLot || '-'} · EXP ${formatIbDateAuto(parsed.expDate) || '-'}`);
      } catch (err) {
        showToast(`⚠️ 라벨 판독 실패: ${err.message || err}`);
      } finally {
        isOcrRunning = false;
        if (btn) { btn.disabled = false; btn.textContent = '📸 라벨 LOT·유통기한 판독'; }
      }
    }

    // --- 날짜 자동 포맷 (20290709 or 07.09.2029 -> 2029-07-09) ---
    function formatIbDateAuto(raw) {
      const s = String(raw || '').trim();
      if (!s) return '';
      let m = s.match(/^(\d{4})[-./]?(\d{2})[-./]?(\d{2})$/);
      if (m) return `${m[1]}-${m[2]}-${m[3]}`;
      m = s.match(/^(\d{2})[-./](\d{2})[-./](20\d{2})$/);
      if (m) return `${m[3]}-${m[2]}-${m[1]}`;
      return s;
    }

    function onIbExpInputFormat(el) {
      const digits = String(el.value || '').replace(/[^\d]/g, '');
      if (digits.length === 8 && digits.startsWith('20')) {
        el.value = `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
        refreshInboundItemCrossCheck();
      }
    }

    // --- 기존 창고 전산재고 교차 확인 (입수 불일치 + FEFO 유통기한 역전) ---
    function evaluateInboundCrossCheck(skuId, inputPack, incomingExp) {
      const norm = normalizeSearchSep(skuId);
      if (!norm || auditSysRows.length === 0) {
        return { found: false, locCount: 0, zones: [], totalQty: 0, sysPack: 0, minSysExp: '', maxSysExp: '', packMismatch: false, fefoReverse: false };
      }
      const rows = auditSysRows.filter(r => normalizeSearchSep(r.skuId) === norm && (Number(r.sysQty) || 0) > 0);
      if (rows.length === 0) {
        return { found: false, locCount: 0, zones: [], totalQty: 0, sysPack: 0, minSysExp: '', maxSysExp: '', packMismatch: false, fefoReverse: false };
      }
      const locSet = new Set();
      const zoneSet = new Set();
      let totalQty = 0, sysPack = 0, minSysExp = '', maxSysExp = '';
      rows.forEach(r => {
        locSet.add(r.loc);
        if (r.zone) zoneSet.add(r.zone);
        totalQty += (Number(r.sysQty) || 0);
        if (sysPack <= 1 && r.packQty > 1) sysPack = r.packQty;
        if (r.expDate && /^\d{4}-\d{2}-\d{2}$/.test(r.expDate)) {
          if (!minSysExp || r.expDate < minSysExp) minSysExp = r.expDate;
          if (!maxSysExp || r.expDate > maxSysExp) maxSysExp = r.expDate;
        }
      });
      const packMismatch = (sysPack > 1 && inputPack > 1 && sysPack !== inputPack);
      const cleanIncExp = formatIbDateAuto(incomingExp);
      const fefoReverse = !!(cleanIncExp && /^\d{4}-\d{2}-\d{2}$/.test(cleanIncExp) && minSysExp && cleanIncExp < minSysExp);

      return {
        found: true,
        rows: rows,
        locCount: locSet.size,
        zones: Array.from(zoneSet).sort(compareZoneCodes),
        totalQty: totalQty,
        sysPack: sysPack,
        minSysExp: minSysExp,
        maxSysExp: maxSysExp,
        packMismatch: packMismatch,
        fefoReverse: fefoReverse
      };
    }

    // --- 모달 7: 품목 상세 열기 & 파렛트 누적 에디터 ---
    function openInboundItemModal(itemId, prefillLot, prefillExp) {
      stopInboundScanner();
      const sess = getActiveInboundSession();
      const item = (sess.items || []).find(x => x.id === itemId);
      if (!item) return;

      ibEditingItemId = item.id;
      ibEditPallets = (Array.isArray(item.pallets) ? item.pallets : []).map((p, idx) => Object.assign({ pid: 'plt_init_' + idx }, p));
      ibEditDeletedPids = [];
      ibEditIssues = new Set(Array.isArray(item.issues) ? item.issues : []);
      ibEditPhotos = (Array.isArray(item.photos) ? item.photos : []).map(ph => Object.assign({}, ph));
      ibEditDeletedPhotoIds = [];
      ibEditAssignedLocs = Array.isArray(item.assignedLocs) ? item.assignedLocs.slice() : [];
      ibEditingPltIdx = -1;

      document.getElementById('ibEditType').value = item.inType || sess.inType || '일반입고';
      document.getElementById('ibEditSkuId').value = item.skuId || '';
      document.getElementById('ibEditBarcode').value = item.barcode || '';
      document.getElementById('ibEditSkuName').value = item.skuName || '';
      document.getElementById('ibEditPack').value = Math.max(1, Number(item.packQty) || 1);
      document.getElementById('ibEditAsnQty').value = Math.max(0, Number(item.asnQty) || 0);
      document.getElementById('ibEditDmgBox').value = Math.max(0, Number(item.damageBox) || 0);
      document.getElementById('ibEditDmgEa').value = Math.max(0, Number(item.damageEa) || 0);
      document.getElementById('ibEditProcStatus').value = item.procStatus || '검수완료';
      document.getElementById('ibEditMemo').value = item.memo || '';

      resetIbPalletForm();
      const lastPlt = ibEditPallets.length > 0 ? ibEditPallets[ibEditPallets.length - 1] : null;
      document.getElementById('ibPltLot').value = prefillLot || (lastPlt && lastPlt.prodLot) || item.defaultLot || '';
      document.getElementById('ibPltExp').value = prefillExp || (lastPlt && lastPlt.expDate) || item.defaultExp || '';

      syncIbIssueChipsUI();
      resetIbA4CompareBox();
      renderIbPdaLiveBox(item);
      renderIbPalletList();
      renderIbPhotosGrid();
      refreshInboundItemLiveUI();

      document.getElementById('inboundItemModal').classList.add('open');
      const sheet = document.querySelector('#inboundItemModal .modal-sheet');
      if (sheet) sheet.scrollTop = 0;
    }

    function closeInboundItemModal() {
      stopInboundScanner();
      document.getElementById('inboundItemModal').classList.remove('open');
      if (!hasAnyOpenModal()) {
        setTimeout(() => { if (!hasAnyOpenModal()) isModalOpen = false; }, 250);
      }
    }

    function resetIbPalletForm() {
      ibEditingPltIdx = -1;
      document.getElementById('ibPltLayers').value = '';
      document.getElementById('ibPltTiers').value = '';
      document.getElementById('ibPltTopFull').value = 0;
      document.getElementById('ibPltFullBoxes').value = 0;
      document.getElementById('ibPltPartialBoxes').value = 0;
      document.getElementById('ibPltPartialEa').value = 0;
      document.getElementById('ibPltPartialNote').value = '';
      document.getElementById('ibPltFormTitle').textContent = `➕ ${ibEditPallets.length + 1}번 파렛트 입력`;
      document.getElementById('btnIbAddPallet').textContent = '➕ 이 파렛트 누적 추가';
      document.getElementById('btnIbPltCancelEdit').style.display = 'none';
      updateIbPalletPreview();
    }

    function recalcIbPalletFromGrid() {
      const l = Math.max(0, Number(document.getElementById('ibPltLayers').value) || 0);
      const t = Math.max(0, Number(document.getElementById('ibPltTiers').value) || 0);
      const top = Math.max(0, Number(document.getElementById('ibPltTopFull').value) || 0);
      document.getElementById('ibPltFullBoxes').value = (l * t) + top;
      updateIbPalletPreview();
    }

    function onIbPartialEaInput() {
      const pea = Math.max(0, Number(document.getElementById('ibPltPartialEa').value) || 0);
      const pbEl = document.getElementById('ibPltPartialBoxes');
      if (pea > 0 && (Number(pbEl.value) || 0) === 0) {
        pbEl.value = 1;
      } else if (pea === 0) {
        pbEl.value = 0;
      }
      updateIbPalletPreview();
    }

    function clearIbPartialInputs() {
      document.getElementById('ibPltPartialBoxes').value = 0;
      document.getElementById('ibPltPartialEa').value = 0;
      document.getElementById('ibPltPartialNote').value = '';
      updateIbPalletPreview();
    }

    function updateIbPalletPreview() {
      const pack = Math.max(1, Number(document.getElementById('ibEditPack').value) || 1);
      const fb = Math.max(0, Number(document.getElementById('ibPltFullBoxes').value) || 0);
      const pb = Math.max(0, Number(document.getElementById('ibPltPartialBoxes').value) || 0);
      const pe = Math.max(0, Number(document.getElementById('ibPltPartialEa').value) || 0);
      const fullEa = fb * pack;
      const totEa = fullEa + pe;

      const lbl = document.getElementById('ibPltFullCalcLbl');
      if (lbl) lbl.textContent = `${fb} 완박스 (${fullEa.toLocaleString()} EA)`;

      const warnEl = document.getElementById('ibPartialWarnMsg');
      if (warnEl) {
        if (pb > 0 && pack > 1 && pe >= pack * pb) {
          warnEl.style.display = 'block';
          warnEl.textContent = `💡 잔량 EA(${pe})가 완박스 입수(${pack}×${pb}=${pack * pb}) 이상입니다. 완박스로 넣을지 확인하세요.`;
        } else {
          warnEl.style.display = 'none';
        }
      }

      const bar = document.getElementById('ibPltPreviewBar');
      if (bar) {
        bar.innerHTML = `
          <span>이번 파렛트: 완 <b>${fb}</b>박스 + 🔸 잔량 <b>${pb}</b>박스(${pe.toLocaleString()}EA)</span>
          <strong style="color:#38bdf8;">합계 ${totEa.toLocaleString()} EA</strong>
        `;
      }
          if (typeof refreshInboundPutawayNow === 'function') refreshInboundPutawayNow();
    }

    function commitIbPalletEntry() {
      const pack = Math.max(1, Number(document.getElementById('ibEditPack').value) || 1);
      const l = Math.max(0, Number(document.getElementById('ibPltLayers').value) || 0);
      const t = Math.max(0, Number(document.getElementById('ibPltTiers').value) || 0);
      const top = Math.max(0, Number(document.getElementById('ibPltTopFull').value) || 0);
      const fb = Math.max(0, Number(document.getElementById('ibPltFullBoxes').value) || 0);
      const pb = Math.max(0, Number(document.getElementById('ibPltPartialBoxes').value) || 0);
      const pe = Math.max(0, Number(document.getElementById('ibPltPartialEa').value) || 0);
      const pNote = String(document.getElementById('ibPltPartialNote').value || '').trim();
      const prodLot = String(document.getElementById('ibPltLot').value || '').trim().toUpperCase();
      const expDate = formatIbDateAuto(document.getElementById('ibPltExp').value);

      if (fb === 0 && pe === 0) {
        showToast('완박스 수 또는 잔량 수량(EA)을 입력해 주세요.');
        return;
      }

      const curWorker = document.getElementById('workerName').value.trim() || '현장작업자';
      const existingPid = (ibEditingPltIdx >= 0 && ibEditPallets[ibEditingPltIdx] && ibEditPallets[ibEditingPltIdx].pid)
        ? ibEditPallets[ibEditingPltIdx].pid
        : ('plt_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6));
      const entry = {
        pid: existingPid,
        layers: l, tiers: t, topFull: top,
        fullBoxes: fb,
        partialBoxes: (pe > 0 && pb === 0) ? 1 : pb,
        partialEa: pe,
        partialNote: pNote,
        prodLot: prodLot,
        expDate: expDate,
        worker: curWorker
      };

      if (ibEditingPltIdx >= 0 && ibEditingPltIdx < ibEditPallets.length) {
        ibEditPallets[ibEditingPltIdx] = entry;
        showToast(`✅ ${ibEditingPltIdx + 1}번 파렛트 수정됨`);
      } else {
        ibEditPallets.push(entry);
        playBeep(1520, 0.05);
        showToast(`✅ ${ibEditPallets.length}번 파렛트 누적! (${((fb * pack) + pe).toLocaleString()} EA)`);
      }

      resetIbPalletForm();
      // 다음 파렛트 입력 편의를 위해 직전 LOT/유통기한 유지
      document.getElementById('ibPltLot').value = prodLot;
      document.getElementById('ibPltExp').value = expDate;

      renderIbPalletList();
      refreshInboundItemLiveUI();
    }

    function duplicateIbPallet(idx) {
      const src = ibEditPallets[idx];
      if (!src) return;
      // 동일 완박스 스펙만 복제하고 상단 잔량박스는 0으로 초기화(중복 합산 실수 방지)
      const cloned = Object.assign({}, src, {
        pid: 'plt_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
        worker: document.getElementById('workerName').value.trim() || src.worker || '현장작업자',
        partialBoxes: 0,
        partialEa: 0,
        partialNote: ''
      });
      ibEditPallets.push(cloned);
      playBeep(1560, 0.05);
      renderIbPalletList();
      refreshInboundItemLiveUI();
      showToast(src.partialEa > 0
        ? `📋 ${ibEditPallets.length}번 PLT 복제됨 (완${cloned.fullBoxes}박스 · 잔량은 0 초기화)`
        : `📋 ${ibEditPallets.length}번 PLT 동일 스펙 복제 완료!`);
    }

    function editIbPallet(idx) {
      const p = ibEditPallets[idx];
      if (!p) return;
      ibEditingPltIdx = idx;
      document.getElementById('ibPltLayers').value = p.layers || '';
      document.getElementById('ibPltTiers').value = p.tiers || '';
      document.getElementById('ibPltTopFull').value = p.topFull || 0;
      document.getElementById('ibPltFullBoxes').value = p.fullBoxes || 0;
      document.getElementById('ibPltPartialBoxes').value = p.partialBoxes || 0;
      document.getElementById('ibPltPartialEa').value = p.partialEa || 0;
      document.getElementById('ibPltPartialNote').value = p.partialNote || '';
      document.getElementById('ibPltLot').value = p.prodLot || '';
      document.getElementById('ibPltExp').value = p.expDate || '';
      document.getElementById('ibPltFormTitle').textContent = `✏️ ${idx + 1}번 파렛트 수정 중`;
      document.getElementById('btnIbAddPallet').textContent = `✓ ${idx + 1}번 파렛트 수정 저장`;
      document.getElementById('btnIbPltCancelEdit').style.display = 'inline-block';
      updateIbPalletPreview();
      document.getElementById('ibPalletEditorCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    function deleteIbPallet(idx) {
      const target = ibEditPallets[idx];
      if (target && target.pid) ibEditDeletedPids.push(target.pid);
      ibEditPallets.splice(idx, 1);
      if (ibEditingPltIdx === idx) resetIbPalletForm();
      renderIbPalletList();
      refreshInboundItemLiveUI();
    }

    function renderIbPalletList() {
      const pack = Math.max(1, Number(document.getElementById('ibEditPack').value) || 1);
      document.getElementById('ibPltListCount').textContent = ibEditPallets.length;
      const box = document.getElementById('ibPalletList');
      if (!box) return;
      if (ibEditPallets.length === 0) {
        box.innerHTML = '<div style="text-align:center; padding:10px; font-size:12px; color:#94a3b8; border:1px dashed #cbd5e1; border-radius:8px;">아직 누적된 파렛트가 없습니다. 위에서 1번 파렛트를 추가해 주세요.</div>';
        return;
      }

      box.innerHTML = ibEditPallets.map((p, idx) => {
        const fb = Number(p.fullBoxes) || 0;
        const pb = Number(p.partialBoxes) || 0;
        const pe = Number(p.partialEa) || 0;
        const totEa = (fb * pack) + pe;
        const gridFormula = (p.layers > 0 && p.tiers > 0)
          ? ` (${p.layers}×${p.tiers}${p.topFull > 0 ? '+' + p.topFull : ''})`
          : '';
        const hasP = pb > 0 || pe > 0;
        return `
          <div class="ib-plt-row${hasP ? ' has-partial' : ''}">
            <div class="ib-plt-row-top">
              <strong style="font-size:12.5px; color:#f8fafc;">#${idx + 1} PLT · ${totEa.toLocaleString()} EA</strong>
              <div class="ib-plt-row-acts">
                <button type="button" class="btn-xs" style="background:#0f172a; color:#fff; border-color:#0f172a;" onclick="openLabelPrintFromInboundItem(${idx})">🏷️ 라벨</button>
                <button type="button" class="btn-xs" style="border-color:#0284c7; color:#38bdf8;" onclick="duplicateIbPallet(${idx})">📋 복제</button>
                <button type="button" class="btn-xs" onclick="editIbPallet(${idx})">수정</button>
                <button type="button" class="btn-xs" style="color:#dc2626;" onclick="deleteIbPallet(${idx})">삭제</button>
              </div>
            </div>
            <div class="ib-box-pill-row" style="margin:3px 0;">
              <span class="ib-pill-full">완 ${fb}박스${gridFormula}</span>
              ${hasP ? `<span class="ib-pill-partial">🔸 잔량 ${pb}박스 (${pe.toLocaleString()}EA)${p.partialNote ? ' · ' + escapeHtml(p.partialNote) : ''}</span>` : ''}
            </div>
            <div style="font-size:11px; color:#94a3b8;">
              제조LOT: <strong style="color:#38bdf8;">${escapeHtml(p.prodLot || '-')}</strong> · 유통기한: <strong>${escapeHtml(p.expDate || '-')}</strong>${p.worker ? ` · 👤 ${escapeHtml(p.worker)}` : ''}
            </div>
          </div>
        `;
      }).join('');
    }

    function onIbItemSpecChanged() {
      updateIbPalletPreview();
      renderIbPalletList();
      refreshInboundItemLiveUI();
    }

    function refreshInboundItemCrossCheck() {
      const skuId = String(document.getElementById('ibEditSkuId').value || '').trim().toUpperCase();
      const pack = Math.max(1, Number(document.getElementById('ibEditPack').value) || 1);
      const curExp = formatIbDateAuto(document.getElementById('ibPltExp').value);
      const curSessItem = (getActiveInboundSession().items || []).find(x => x.id === ibEditingItemId);
      let earliestExp = curExp || (curSessItem && (curSessItem.pdaExp || curSessItem.defaultExp)) || '';
      ibEditPallets.forEach(p => {
        if (p.expDate && (!earliestExp || p.expDate < earliestExp)) earliestExp = p.expDate;
      });

      const cross = evaluateInboundCrossCheck(skuId, pack, earliestExp);
      const box = document.getElementById('ibCrossCheckBox');
      if (!box) return;
      if (!cross.found) {
        box.innerHTML = `ℹ️ 현재 ${selectedFloor} 전산재고에 동일 SKU 보관 이력이 없습니다. (신규 입고 또는 타 층 보관)`;
      } else {
        const zStr = cross.zones.slice(0, 4).join(', ');
        let htmlCross = `📦 기존 ${selectedFloor} 보관중: <b>${cross.locCount}칸</b> (${escapeHtml(zStr)}) · 총 <b>${cross.totalQty.toLocaleString()}EA</b> · 전산입수 <b>${cross.sysPack || '-'}</b> · 최단유통일 <b>${escapeHtml(cross.minSysExp || '-')}</b>`;
        if (cross.packMismatch) {
          htmlCross += `<div class="ib-cross-warn">⚠️ 박스 입수 불일치! 기존 전산 입수는 <b>${cross.sysPack}EA</b>인데 현재 <b>${pack}EA</b>로 입력되어 있습니다.</div>`;
        }
        if (cross.fefoReverse) {
          htmlCross += `<div class="ib-cross-warn">⚠️ 선입선출(FEFO) 역전 주의! 입고 유통기한(<b>${escapeHtml(earliestExp)}</b>)이 기존 창고 재고(<b>${escapeHtml(cross.minSysExp)}</b>)보다 더 짧습니다.</div>`;
        }
        box.innerHTML = htmlCross;
      }

      renderInboundPutawaySection(skuId, cross.rows || []);
    }

    function renderIbPdaLiveBox(item) {
      const box = document.getElementById('ibPdaLiveBox');
      if (!box) return;
      const pdaNorm = Math.max(0, Number(item && item.pdaNormQty) || 0);
      const pdaFault = Math.max(0, Number(item && item.pdaFaultQty) || 0);
      const pdaRows = Array.isArray(item && item.pdaRows) ? item.pdaRows : [];
      const statNm = String((item && item.pdaStatNm) || '').trim();
      const cross = evaluateInboundCrossCheck(item && item.skuId, Number((document.getElementById('ibEditPack') || {}).value) || (item && item.packQty) || 1, (item && item.pdaExp) || '');
      const effPack = cross.sysPack > 1 ? cross.sysPack : Math.max(1, Number((document.getElementById('ibEditPack') || {}).value) || (item && item.packQty) || 1);

      renderIbPdaAuditBox(item);

      if (pdaNorm === 0 && pdaFault === 0 && pdaRows.length === 0) {
        box.style.display = 'none';
        box.innerHTML = '';
        return;
      }
      const asn = Math.max(0, Number(item.asnQty) || 0);
      const rem = asn > 0 ? Math.max(0, asn - pdaNorm - pdaFault) : Math.max(0, Number(item.pdaRemQty) || 0);
      const pct = asn > 0 ? Math.min(100, Math.round(((pdaNorm + pdaFault) / asn) * 100)) : 100;
      const lotsTxt = (Array.isArray(item.pdaLots) && item.pdaLots.length > 0) ? item.pdaLots.join(', ') : (item.defaultLot || '-');

      const fmtBoxConv = (ea) => {
        if (effPack <= 1 || ea <= 0) return '';
        const fb = Math.floor(ea / effPack);
        const re = ea % effPack;
        return re > 0 ? ` (완${fb}B + 🔸잔${re}EA)` : ` (완${fb}B)`;
      };

      const rowsHtml = pdaRows.map((r, idx) => {
        const rn = Number(r.normQty) || 0;
        const rf = Number(r.faultQty) || 0;
        const convTxt = fmtBoxConv(rn);
        const pltStr = r.palletNo ? ` · PLT <b>${escapeHtml(r.palletNo)}</b>` : '';
        const mfgDtStr = r.mnfcDate ? ` · 제조 ${escapeHtml(r.mnfcDate)}` : '';
        return `
        <div class="ib-pda-wrk-row">
          <div style="flex:1; min-width:0;">
            <strong>#${r.wrkSeq || (idx + 1)}</strong> · 정상 <b style="color:#38bdf8;">${rn.toLocaleString()}EA</b><span style="font-size:10.5px; color:#5eead4; font-weight:800;">${escapeHtml(convTxt)}</span>${rf > 0 ? ` · <b style="color:#dc2626;">불량 ${rf.toLocaleString()}EA</b>` : ''}
            <div style="font-size:10.5px; color:#94a3b8;">LOT: <b>${escapeHtml(r.mfgLot || '-')}</b> · EXP: <b>${escapeHtml(r.expDate || '-')}</b>${mfgDtStr}${pltStr}</div>
          </div>
          <div style="display:flex; flex-direction:column; gap:3px; align-items:flex-end; flex-shrink:0;">
            <span class="badge ${r.stat === '40' ? 'badge-ok' : 'badge-stock'}" style="margin-left:0;">${escapeHtml(r.statNm || r.stat || '')}</span>
            ${rn > 0 ? `<button type="button" class="btn-xs" style="padding:2px 6px; font-size:10px; background:#0f172a; color:#fff; border-color:#0f172a;" onclick="openLabelPrintFromPdaRow(${idx})">🏷️ 식별표</button>` : ''}
          </div>
        </div>
      `;
      }).join('');

      box.style.display = 'block';
      box.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-bottom:5px; flex-wrap:wrap;">
          <span style="font-size:12px; font-weight:900; color:#38bdf8;">📱 WMS PDA 실시간 검수 (${pct}% · ${escapeHtml(statNm || '연동됨')})</span>
          <button type="button" class="btn-xs" style="background:#0284c7; color:#fff; border-color:#0284c7;" onclick="applyPdaQtyToPalletForm()">⚡ 파렛트 자동채우기</button>
        </div>
        <div style="font-size:12px; font-weight:800; color:#f8fafc; margin-bottom:4px;">
          정상 <span style="color:#16a34a;">${pdaNorm.toLocaleString()} EA</span><span style="font-size:11px; color:#38bdf8;">${escapeHtml(fmtBoxConv(pdaNorm))}</span> · 불량 <span style="color:#dc2626;">${pdaFault.toLocaleString()} EA</span> · 잔여 <span style="color:#ea580c;">${rem.toLocaleString()} EA</span>
          <div style="font-size:11px; color:#94a3b8; margin-top:2px;">대표 LOT: <b>${escapeHtml(lotsTxt)}</b> · 유통기한: <b>${escapeHtml(item.pdaExp || item.defaultExp || '-')}</b>${effPack > 1 ? ` · 기준입수 <b>${effPack}EA</b>` : ''}</div>
        </div>
        <div class="ib-pda-track" style="margin-bottom:4px;"><div class="ib-pda-fill" style="width:${pct}%;"></div></div>
        ${rowsHtml}
      `;
    }

    function applyPdaQtyToPalletForm() {
      const sess = getActiveInboundSession();
      const item = (sess.items || []).find(x => x.id === ibEditingItemId);
      if (!item) return;
      const pdaNorm = Math.max(0, Number(item.pdaNormQty) || 0);
      if (pdaNorm <= 0) {
        showToast('불러올 PDA 정상 검수수량이 없습니다.');
        return;
      }
      const pack = Math.max(1, Number(document.getElementById('ibEditPack').value) || 1);
      const fullB = Math.floor(pdaNorm / pack);
      const remEa = pdaNorm % pack;

      document.getElementById('ibPltLayers').value = '';
      document.getElementById('ibPltTiers').value = '';
      document.getElementById('ibPltTopFull').value = 0;
      document.getElementById('ibPltFullBoxes').value = fullB;
      document.getElementById('ibPltPartialBoxes').value = remEa > 0 ? 1 : 0;
      document.getElementById('ibPltPartialEa').value = remEa;
      document.getElementById('ibPltPartialNote').value = remEa > 0 ? `PDA잔량 ${remEa}EA` : '';
      const firstLot = (Array.isArray(item.pdaLots) && item.pdaLots[0]) || item.defaultLot || '';
      if (firstLot) document.getElementById('ibPltLot').value = firstLot;
      if (item.pdaExp || item.defaultExp) document.getElementById('ibPltExp').value = item.pdaExp || item.defaultExp;
      updateIbPalletPreview();
      showToast(remEa > 0
        ? `⚡ PDA ${pdaNorm.toLocaleString()}EA → 완 ${fullB}박스 + 🔸 잔량 1박스(${remEa}EA) 세팅!`
        : `⚡ PDA ${pdaNorm.toLocaleString()}EA → 완 ${fullB}박스 세팅!`);
    }

    function refreshInboundItemLiveUI() {
      const liveSessItem = (getActiveInboundSession().items || []).find(x => x.id === ibEditingItemId) || {};
      const tempItem = {
        skuId: String(document.getElementById('ibEditSkuId').value || '').trim().toUpperCase(),
        packQty: Math.max(1, Number(document.getElementById('ibEditPack').value) || 1),
        asnQty: Math.max(0, Number(document.getElementById('ibEditAsnQty').value) || 0),
        pdaNormQty: Number(liveSessItem.pdaNormQty) || 0,
        pdaFaultQty: Number(liveSessItem.pdaFaultQty) || 0,
        pdaRemQty: Number(liveSessItem.pdaRemQty) || 0,
        pdaStatNm: liveSessItem.pdaStatNm || '',
        pallets: ibEditPallets,
        issues: Array.from(ibEditIssues),
        damageEa: Math.max(0, Number(document.getElementById('ibEditDmgEa').value) || 0)
      };
      const m = computeInboundItemMetrics(tempItem);

      document.getElementById('ibSumPlt').textContent = `${m.palletCount} PLT`;
      document.getElementById('ibSumFull').textContent = `${m.fullBoxes}박스`;
      document.getElementById('ibSumFullEa').textContent = `완박스 ${m.fullEa.toLocaleString()}EA`;
      document.getElementById('ibSumPartial').textContent = `${m.partialBoxes}박스`;
      document.getElementById('ibSumPartialEa').textContent = `잔량 ${m.partialEa.toLocaleString()}EA`;

      const diffEl = document.getElementById('ibSumDiff');
      const diffLbl = document.getElementById('ibSumDiffLbl');
      if (m.asnQty > 0) {
        if (m.diffQty === 0 && m.hasCounted) {
          diffEl.textContent = '✓ 일치';
          diffEl.style.color = '#4ade80';
        } else if (m.diffQty > 0) {
          diffEl.textContent = `+${m.diffQty.toLocaleString()} 과입`;
          diffEl.style.color = '#60a5fa';
        } else {
          diffEl.textContent = `${m.diffQty.toLocaleString()} 부족`;
          diffEl.style.color = '#f87171';
        }
        diffLbl.textContent = m.hasAppCount
          ? `앱 ${m.totalEa.toLocaleString()} / ASN ${m.asnQty.toLocaleString()}`
          : `PDA ${m.pdaNormQty.toLocaleString()} / ASN ${m.asnQty.toLocaleString()}`;
      } else {
        diffEl.textContent = `${m.totalEa.toLocaleString()} EA`;
        diffEl.style.color = '#38bdf8';
        diffLbl.textContent = `총 ${m.totalBoxes}박스 (ASN 없음)`;
      }

      if (ibEditingPltIdx < 0) {
        document.getElementById('ibPltFormTitle').textContent = `➕ ${ibEditPallets.length + 1}번 파렛트 입력`;
      }

      refreshInboundItemCrossCheck();
    }

    // --- 이상 유형 / 파손 / 메모 칩 ---
    function syncIbIssueChipsUI() {
      document.querySelectorAll('#ibIssueChips .chip').forEach(c => {
        c.classList.toggle('active', ibEditIssues.has(c.dataset.iss));
      });
    }

    function toggleIbIssueChip(tag) {
      if (tag === '정상') {
        ibEditIssues.clear();
        ibEditIssues.add('정상');
      } else {
        ibEditIssues.delete('정상');
        if (ibEditIssues.has(tag)) ibEditIssues.delete(tag);
        else ibEditIssues.add(tag);
        const procEl = document.getElementById('ibEditProcStatus');
        if (procEl && procEl.value === '검수완료' && ibEditIssues.size > 0) {
          procEl.value = '전산반영 요청';
        }
      }
      syncIbIssueChipsUI();
    }

    function recalcIbDamageEa() {
      const pack = Math.max(1, Number(document.getElementById('ibEditPack').value) || 1);
      const b = Math.max(0, Number(document.getElementById('ibEditDmgBox').value) || 0);
      document.getElementById('ibEditDmgEa').value = b * pack;
      if (b > 0 && !ibEditIssues.has('파손(외관이상)') && !ibEditIssues.has('센터파손')) {
        ibEditIssues.delete('정상');
        ibEditIssues.add('파손(외관이상)');
        syncIbIssueChipsUI();
      }
    }

    function appendIbMemoChip(txt) {
      const el = document.getElementById('ibEditMemo');
      if (!el) return;
      if (el.value.includes(txt)) return;
      el.value = el.value ? `${el.value}, ${txt}` : txt;
    }

    // --- 현장 사진 촬영·압축·자동 워터마크·번호 마킹·2분할 비교 ---
    function saveIbWatermarkPref(checked) {
      try { localStorage.setItem(IB_WATERMARK_PREF_KEY, checked ? '1' : '0'); } catch (e) {}
    }

    function buildIbWatermarkLine() {
      const now = new Date();
      const dt = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const sku = String((document.getElementById('ibEditSkuId') || {}).value || '').trim().toUpperCase();
      const pltLot = String((document.getElementById('ibPltLot') || {}).value || '').trim().toUpperCase()
        || (ibEditPallets[0] && ibEditPallets[0].prodLot) || '';
      const issuesArr = Array.from(ibEditIssues).filter(x => x && x !== '정상');
      const parts = [dt];
      if (sku) parts.push(`[${sku}]`);
      if (pltLot) parts.push(`LOT:${pltLot}`);
      if (issuesArr.length > 0) parts.push(issuesArr.slice(0, 2).join(','));
      return parts.join(' | ');
    }

    function drawWatermarkOnCanvas(ctx, w, h, text) {
      if (!text) return;
      const barH = Math.max(26, Math.round(h * 0.055));
      const fontSize = Math.max(13, Math.round(barH * 0.56));
      ctx.save();
      ctx.fillStyle = 'rgba(15, 23, 42, 0.76)';
      ctx.fillRect(0, h - barH, w, barH);
      ctx.font = `bold ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      ctx.fillStyle = '#f8fafc';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText(text, 10, h - barH / 2, w - 20);
      ctx.restore();
    }

    function compressImageFileToDataUrl(file, maxW, quality, watermarkText) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (ev) => {
          const img = new Image();
          img.onload = () => {
            const scale = Math.min(1, maxW / img.width);
            const w = Math.max(1, Math.round(img.width * scale));
            const h = Math.max(1, Math.round(img.height * scale));
            const cvs = document.createElement('canvas');
            cvs.width = w;
            cvs.height = h;
            const ctx = cvs.getContext('2d');
            ctx.drawImage(img, 0, 0, w, h);
            if (watermarkText) drawWatermarkOnCanvas(ctx, w, h, watermarkText);
            resolve(cvs.toDataURL('image/jpeg', quality));
          };
          img.onerror = reject;
          img.src = ev.target.result;
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
    }

    async function handleIbPhotoSelect(evt) {
      const files = Array.from((evt.target && evt.target.files) || []);
      evt.target.value = '';
      if (files.length === 0) return;

      const wmOn = !!(document.getElementById('chkIbPhotoWatermark') && document.getElementById('chkIbPhotoWatermark').checked);
      const wmText = wmOn ? buildIbWatermarkLine() : '';

      for (let i = 0; i < files.length; i++) {
        if (ibEditPhotos.length >= 4) {
          showToast('품목당 사진은 최대 4장까지 첨부할 수 있습니다.');
          break;
        }
        try {
          const dataUrl = await compressImageFileToDataUrl(files[i], 1024, 0.80, wmText);
          ibEditPhotos.push({
            id: 'ph_' + Date.now() + '_' + i,
            dataUrl: dataUrl,
            caption: ibEditPhotos.length === 0 ? '현장 확인' : ''
          });
        } catch (e) {
          showToast('사진 처리 중 오류가 발생했습니다.');
        }
      }
      renderIbPhotosGrid();
      showToast(`📸 현장 사진 ${ibEditPhotos.length}장 첨부됨${wmOn ? ' (워터마크 적용)' : ''}`);
    }

    function getIbPhotoSrc(ph) {
      if (!ph) return '';
      return ph.dataUrl || ph.thumbUrl || ph.url || '';
    }

    function previewIbPhoto(idx) {
      const ph = ibEditPhotos[idx];
      if (!ph) return;
      if (ph.url && !ph.dataUrl) {
        window.open(ph.url, '_blank');
        return;
      }
      if (!ph.dataUrl) return;
      try {
        const parts = ph.dataUrl.split(',');
        const mime = (parts[0].match(/:(.*?);/) || [])[1] || 'image/jpeg';
        const bin = atob(parts[1]);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        const url = URL.createObjectURL(new Blob([arr], { type: mime }));
        window.open(url, '_blank');
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      } catch (e) {
        if (ph.url) window.open(ph.url, '_blank');
        else showToast('사진 미리보기를 열 수 없습니다.');
      }
    }

    function updateIbPhotoCaption(idx, val) {
      if (ibEditPhotos[idx]) ibEditPhotos[idx].caption = String(val || '').trim();
    }

    function removeIbPhoto(idx) {
      const target = ibEditPhotos[idx];
      if (target && target.id) ibEditDeletedPhotoIds.push(target.id);
      ibEditPhotos.splice(idx, 1);
      renderIbPhotosGrid();
    }

    function renderIbPhotosGrid() {
      const cntEl = document.getElementById('ibPhotoCount');
      const grid = document.getElementById('ibPhotoGrid');
      if (cntEl) cntEl.textContent = ibEditPhotos.length;
      if (!grid) return;
      if (ibEditPhotos.length === 0) {
        grid.innerHTML = '<div style="grid-column:1/-1; font-size:11.5px; color:#94a3b8; text-align:center; padding:8px;">파손·과입고·상단 잔량박스 등 현장 증빙 사진을 바로 촬영해 첨부할 수 있습니다.</div>';
        return;
      }
      grid.innerHTML = ibEditPhotos.map((ph, idx) => {
        const src = getIbPhotoSrc(ph);
        const cloudTag = ph.url ? '<div style="font-size:10px; color:#059669; font-weight:800; padding:2px 5px 0 5px;">☁️ 드라이브 저장됨</div>' : '';
        return `
          <div class="ib-photo-card">
            <img src="${src}" alt="현장사진 ${idx + 1}" onclick="previewIbPhoto(${idx})">
            ${cloudTag}
            <div class="ib-photo-card-acts">
              <button type="button" class="mark-btn" onclick="openPhotoAnnotateModal(${idx})">🔢 번호마킹</button>
              <button type="button" onclick="previewIbPhoto(${idx})">🔍 확대</button>
            </div>
            <div class="ib-photo-foot">
              <input type="text" value="${escapeHtml(ph.caption || '')}" placeholder="사진 설명(예: 파손)" onchange="updateIbPhotoCaption(${idx}, this.value)">
              <button type="button" class="btn-mini" style="padding:4px 6px;" onclick="removeIbPhoto(${idx})">✕</button>
            </div>
          </div>
        `;
      }).join('');
    }

    // --- 적치 빈자리 자동 추천 (파렛트 수 기반 연속 빈자리 + 지게차 선점 연동) ---
    function findConsecutiveEmptyRunsForInbound(preferredZones, needCount) {
      const minRun = Math.max(2, Math.min(needCount, 6));
      const zonesToScan = preferredZones.length > 0
        ? preferredZones
        : Array.from(new Set(allData.map(d => d.gLineNorm || normalizeZone(d.gLine)).filter(Boolean))).sort(compareZoneCodes).slice(0, 12);

      const bestRuns = [];
      zonesToScan.forEach(z => {
        const zg = buildZoneGridData(z);
        if (zg.baysAsc.length === 0) return;
        const res = detectConsecutiveEmptyRuns([zg], zg.baysAsc, minRun);
        res.runs.forEach(r => {
          const lv = parseInt(r.tier, 10) || 99;
          bestRuns.push(Object.assign({}, r, {
            isPref: preferredZones.includes(z),
            tierScore: lv <= 2 ? lv : (lv + 10)
          }));
        });
      });

      bestRuns.sort((a, b) => {
        if (a.isPref !== b.isPref) return a.isPref ? -1 : 1;
        if (a.tierScore !== b.tierScore) return a.tierScore - b.tierScore;
        return b.count - a.count;
      });
      return bestRuns.slice(0, 3);
    }

    let _lastIbPutawayArgs = null;
    function refreshInboundPutawayNow() {
      if (_lastIbPutawayArgs) {
        renderInboundPutawaySection(_lastIbPutawayArgs.skuId, _lastIbPutawayArgs.matchedSysRows);
      }
    }

    function assignIbMergePutaway(locCode) {
      const cleanLoc = String(locCode || '').trim().toUpperCase();
      if (!cleanLoc) return;
      const tag = `합적:${cleanLoc}`;
      if (!ibEditAssignedLocs.includes(tag)) ibEditAssignedLocs.push(tag);
      copyToClipboard(cleanLoc, `🧩 합적 대상 [${cleanLoc}] 배정 + 복사 완료! (기존 랙 합적)`);
      refreshInboundPutawayNow();
    }

    function renderInboundPutawaySection(skuId, matchedSysRows) {
      const box = document.getElementById('ibPutawaySection');
      if (!box) return;
      _lastIbPutawayArgs = { skuId, matchedSysRows };
      const needPlts = Math.max(1, ibEditPallets.length);
      const rackRows = (matchedSysRows || []).filter(r => !isDockRecvLoc(r.loc));
      const prefZones = Array.from(new Set(rackRows.map(r => normalizeZone(r.zone)).filter(Boolean))).sort(compareZoneCodes);

      const firstPlt = ibEditPallets[0] || {};
      const curLot = String((document.getElementById('ibPltLot') || {}).value || firstPlt.prodLot || '').trim().toUpperCase();
      const rawExpInput = String((document.getElementById('ibPltExp') || {}).value || firstPlt.expDate || '').trim();
      const curExp = typeof formatIbDateAuto === 'function' ? formatIbDateAuto(rawExpInput) : rawExpInput;

      // 현재 입력 중이거나 누적된 수량 합계 산출 (소량 회수·낱개 자동 감지용)
      const curPack = Math.max(1, Number((document.getElementById('ibEditPack') || {}).value) || 1);
      const savedEa = ibEditPallets.reduce((acc, p) => acc + (Number(p.totalEa) || ((Number(p.fullBoxes) || 0) * curPack + (Number(p.partialEa) || 0))), 0);
      const pendingFb = Math.max(0, Number((document.getElementById('ibPltFullBoxes') || {}).value) || 0);
      const pendingPe = Math.max(0, Number((document.getElementById('ibPltPartialEa') || {}).value) || 0);
      const incomingEa = savedEa + (pendingFb * curPack) + pendingPe;
      const isSmallInbound = (typeof isSmallLotPutaway === 'function') && isSmallLotPutaway(incomingEa, curPack, needPlts);
      const activeMode = smartPutawayMode || 'SMART';
      const showMergeBlock = (activeMode === 'MERGE') || (activeMode === 'SMART' && isSmallInbound);

      const assignedHtml = ibEditAssignedLocs.length > 0
        ? `<div style="background:rgba(16,185,129,0.14); border:1px solid rgba(16,185,129,0.45); border-radius:8px; padding:6px 8px; margin-bottom:7px; font-size:11.5px; color:#6ee7b7; font-weight:800;">
            📍 배정·선점 완료 (${ibEditAssignedLocs.length}칸): ${ibEditAssignedLocs.map((c, i) =>
              `<span style="display:inline-block; background:#0f172a; color:#f8fafc; border:1px solid rgba(110,231,183,0.6); border-radius:5px; padding:2px 6px; margin:2px 3px 0 0;">${escapeHtml(c)} <span style="color:#f87171; cursor:pointer;" onclick="removeIbAssignedLoc(${i})">✕</span></span>`
            ).join('')}
          </div>`
        : '';

      const mergePlan = (showMergeBlock && typeof computeMergePutawayTargets === 'function')
        ? computeMergePutawayTargets(rackRows, {
            skuId: skuId,
            lot: curLot,
            expDate: curExp,
            incomingQty: incomingEa,
            packQty: curPack,
            limit: 3
          })
        : null;

      const plan = computeSmartPutawayRecommendations(rackRows, {
        skuId: skuId,
        lot: curLot,
        expDate: curExp,
        mode: activeMode === 'MERGE' ? 'LOW' : activeMode,
        excludeLocs: ibEditAssignedLocs.map(x => String(x).replace(/^합적:/, '')),
        limit: showMergeBlock ? 2 : 4
      });
      const singleRecs = plan.recs;
      const runs = (!showMergeBlock && needPlts >= 2) ? findConsecutiveEmptyRunsForInbound(prefZones, needPlts) : [];
      window._lastIbPutawayRuns = runs;

      const mapZoneTarget = (mergePlan && mergePlan.targets[0] && mergePlan.targets[0].zone)
        || (prefZones[0]) || (singleRecs[0] && singleRecs[0].zone) || '';

      let mergeHtml = '';
      if (showMergeBlock && mergePlan) {
        const smallPill = isSmallInbound
          ? `<span class="sp-merge-pill">소량감지 ${escapeHtml(formatQtyBoxSummary(incomingEa, curPack))}</span>`
          : `<span class="sp-merge-pill">합적 모드</span>`;
        if (mergePlan.targets.length > 0) {
          mergeHtml = `
            <div class="sp-merge-box">
              <div class="sp-merge-head">
                <span>🧩 기존 동일LOT 잔량랙 합적 추천</span>
                ${smallPill}
              </div>
              ${mergePlan.targets.map((t, idx) => {
                const safeLoc = t.loc.replace(/'/g, "\\'");
                return `
                  <div class="sp-merge-row ${idx === 0 ? 'is-best' : ''}">
                    <div style="min-width:0;">
                      <div class="putaway-rec-code">${idx === 0 ? '🧩 ' : ''}${escapeHtml(t.loc)}</div>
                      <div class="putaway-rec-sub"><span class="${t.matchCls}">${escapeHtml(t.matchBadge)}</span>${escapeHtml(t.metaText)}</div>
                    </div>
                    <div class="putaway-rec-btns">
                      <button type="button" class="btn-rec-mini btn-rec-map" onclick="jumpToRecommendedRackOnMap('${safeLoc}')">지도</button>
                      <button type="button" class="btn-rec-mini btn-rec-merge" onclick="assignIbMergePutaway('${safeLoc}')">🧩 합적배정</button>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          `;
        } else {
          const reasonTxt = mergePlan.diffLotCount > 0
            ? `기존 랙 ${mergePlan.diffLotCount}칸이 있으나 LOT/유통기한이 다릅니다 (혼적 방지 제외). 아래 저단 빈 랙을 선점하세요.`
            : `합적할 기존 정상 랙이 없습니다. 아래 저단 빈 랙을 선점하세요.`;
          mergeHtml = `<div class="sp-merge-empty-note">🧩 ${escapeHtml(reasonTxt)}</div>`;
        }
      }

      let rowsHtml = '';
      if (runs.length > 0) {
        rowsHtml += runs.map((rn, idx) => {
          const takeCnt = Math.min(needPlts, rn.codes.length);
          const rangeStr = `${rn.zone} ${rn.tier}단 ${String(rn.startBay).padStart(2, '0')}~${String(rn.endBay).padStart(2, '0')}열 (${rn.count}칸 연속)`;
          return `
            <div class="putaway-rec-row is-run">
              <div>
                <div class="putaway-rec-code">✨ ${escapeHtml(rangeStr)}</div>
                <div class="putaway-rec-sub">${rn.isPref ? '동일 품목 구역' : '인접 구역'} · 필요 ${needPlts}PLT 일괄 선점 가능</div>
              </div>
              <div class="putaway-rec-btns">
                <button type="button" class="btn-rec-mini btn-rec-res" onclick="reserveIbRunPutaway(${idx}, ${takeCnt})">🏷️ ${takeCnt}칸 선점</button>
              </div>
            </div>
          `;
        }).join('');
      }

      if (singleRecs.length > 0) {
        if (mergePlan && mergePlan.targets.length > 0) {
          rowsHtml += `<div style="font-size:10.5px; font-weight:800; color:#94a3b8; margin:3px 0 4px;">📦 합적 불가 시 대안 빈 랙</div>`;
        }
        rowsHtml += singleRecs.slice(0, showMergeBlock ? 2 : 3).map((r, idx) => {
          const safeCode = r.code.replace(/'/g, "\\'");
          return `
            <div class="putaway-rec-row ${idx === 0 && runs.length === 0 && !showMergeBlock ? 'is-top1' : ''}">
              <div>
                <div class="putaway-rec-code">${idx === 0 && !showMergeBlock ? '⭐ ' : ''}${escapeHtml(r.code)}</div>
                <div class="putaway-rec-sub">${escapeHtml(r.reasonTag)}</div>
              </div>
              <div class="putaway-rec-btns">
                <button type="button" class="btn-rec-mini btn-rec-map" onclick="jumpToRecommendedRackOnMap('${safeCode}')">지도</button>
                <button type="button" class="btn-rec-mini btn-rec-res" onclick="reserveIbSinglePutaway('${safeCode}')">🏷️ 선점+배정</button>
              </div>
            </div>
          `;
        }).join('');
      }

      if (!mergeHtml && !rowsHtml) {
        rowsHtml = '<div style="font-size:11.5px; color:#94a3b8; padding:4px 2px;">현재 층에 추천할 빈자리가 없거나 데이터 동기화 중입니다.</div>';
      }

      const modeBtns = [
        { k: 'SMART', lbl: '🧠 스마트', cls: '' },
        { k: 'MERGE', lbl: '🧩 소량합적', cls: 'mode-merge' },
        { k: 'LOW',   lbl: '⬇️ 1~2단', cls: '' },
        { k: 'HIGH',  lbl: '⬆️ 3단+', cls: '' }
      ].map(m => `<button type="button" class="sp-mode-btn ${m.cls} ${activeMode === m.k ? 'active' : ''}" onclick="setSmartPutawayMode('${m.k}', 'INBOUND')">${m.lbl}</button>`).join('');

      const safeZone = String(mapZoneTarget || '').replace(/'/g, "\\'");
      box.innerHTML = `
        <div class="putaway-rec-head">
          <span>${showMergeBlock ? '🧩 소량 합적 · 적치 추천' : `🧠 스마트 적치 추천 (필요 ${needPlts} PLT)`}</span>
          <div style="display:flex; align-items:center; gap:5px;">
            <span class="sp-vel-pill sp-vel-${plan.velocity.grade}">${escapeHtml(plan.velocity.label)}</span>
            ${mapZoneTarget ? `<button type="button" class="btn-xs" style="border-color:#0284c7; color:#38bdf8; background:#0f172a;" onclick="jumpInboundTo2DMap('${safeZone}', ${needPlts})">🗺️ 2D 지도</button>` : ''}
          </div>
        </div>
        <div class="sp-mode-bar">${modeBtns}</div>
        ${plan.fefo.fefoNote ? `<div class="sp-fefo-warn">${escapeHtml(plan.fefo.fefoNote)}</div>` : ''}
        ${assignedHtml}
        ${mergeHtml}
        ${rowsHtml}
      `;
    }

    function reserveLocsForInbound(codes) {
      const cleanList = codes.map(c => String(c || '').trim().toUpperCase()).filter(Boolean);
      if (cleanList.length === 0) return;
      const skuId = String(document.getElementById('ibEditSkuId').value || '').trim().toUpperCase();
      const worker = document.getElementById('workerName').value.trim() || '현장작업자';
      const memoHint = skuId ? `[입고:${skuId}] 적치 예정` : '입고 적치 예정';

      const existingServer = new Set(serverData.map(d => String(d.code || '').toUpperCase()));
      const needAdd = cleanList.filter(c => !existingServer.has(c));

      needAdd.forEach((c, idx) => {
        enqueueTask({
          id: 'ibadd_' + Date.now() + '_' + idx,
          status: 'pending',
          createdAt: Date.now() + idx,
          payload: { action: 'add', code: c, floor: selectedFloor, worker: worker, memo: memoHint }
        });
      });

      enqueueTask({
        id: 'ibres_' + (Date.now() + 50),
        status: 'pending',
        createdAt: Date.now() + 50,
        payload: { action: 'updateStatus', codes: cleanList, floor: selectedFloor, newStatus: '선점중' }
      });

      cleanList.forEach(c => {
        if (!ibEditAssignedLocs.includes(c)) ibEditAssignedLocs.push(c);
      });
      refreshInboundItemCrossCheck();
      showToast(`🏷️ ${cleanList.length}칸 선점 + 지게차 화면 실시간 공유 완료!`);
    }

    function reserveIbSinglePutaway(locCode) {
      reserveLocsForInbound([locCode]);
    }

    function reserveIbRunPutaway(runIdx, takeCnt) {
      const run = (window._lastIbPutawayRuns || [])[runIdx];
      if (!run || !Array.isArray(run.codes)) return;
      reserveLocsForInbound(run.codes.slice(0, takeCnt));
    }

    function removeIbAssignedLoc(idx) {
      ibEditAssignedLocs.splice(idx, 1);
      refreshInboundItemCrossCheck();
    }

    function jumpInboundTo2DMap(zoneCode, needPlts) {
      saveCurrentInboundItem(true);
      closeInboundItemModal();
      closeInboundModal();
      if (zoneCode) {
        activeMapZone = zoneCode;
        selectedZones = new Set([zoneCode]);
      }
      mapRunMin = needPlts >= 2 ? Math.min(4, needPlts) : 0;
      setViewMode('map');
      showToast(`🗺️ ${zoneCode || selectedFloor} 2D 랙 지도 (${mapRunMin ? mapRunMin + '칸+ 연속 빈자리 강조' : '전체'})`);
    }

    // --- 품목 저장 / 삭제 ---
    async function saveCurrentInboundItem(silent) {
      // 파렛트 입력칸에 숫자가 적혀 있는데 [누적 추가]를 안 누르고 바로 저장을 누른 경우 자동 반영!
      const pendingFb = Math.max(0, Number(document.getElementById('ibPltFullBoxes').value) || 0);
      const pendingPe = Math.max(0, Number(document.getElementById('ibPltPartialEa').value) || 0);
      if (pendingFb > 0 || pendingPe > 0) {
        commitIbPalletEntry();
      }

      const sess = getActiveInboundSession();
      const item = (sess.items || []).find(x => x.id === ibEditingItemId);
      if (!item) return;

      item.inType = document.getElementById('ibEditType').value || '일반입고';
      item.skuId = String(document.getElementById('ibEditSkuId').value || '').trim().toUpperCase() || item.skuId || 'UNREG';
      item.barcode = String(document.getElementById('ibEditBarcode').value || '').trim();
      item.skuName = String(document.getElementById('ibEditSkuName').value || '').trim() || item.skuId;
      item.packQty = Math.max(1, Number(document.getElementById('ibEditPack').value) || 1);
      item.asnQty = Math.max(0, Number(document.getElementById('ibEditAsnQty').value) || 0);
      item.pallets = ibEditPallets.slice();
      item.issues = Array.from(ibEditIssues);
      item.damageBox = Math.max(0, Number(document.getElementById('ibEditDmgBox').value) || 0);
      item.damageEa = Math.max(0, Number(document.getElementById('ibEditDmgEa').value) || 0);
      item.procStatus = document.getElementById('ibEditProcStatus').value || '검수완료';
      item.memo = String(document.getElementById('ibEditMemo').value || '').trim();
      item.photos = ibEditPhotos.slice();
      item.assignedLocs = ibEditAssignedLocs.slice();
      item.worker = document.getElementById('workerName').value.trim() || '현장작업자';
      item.updatedAt = Date.now();

      const delPidsCopy = ibEditDeletedPids.slice();
      const delPhIdsCopy = ibEditDeletedPhotoIds.slice();
      ibEditDeletedPids = [];
      ibEditDeletedPhotoIds = [];

      await persistActiveInboundSession();
      renderInboundItemsList();
      if (!silent) {
        playBeep(1600, 0.06);
        closeInboundItemModal();
        showToast(`⚡ [${item.skuId}] 저장 완료 · 구글 시트 전송 중...`);
      }
      pushInboundItemToCloud(sess, item, delPidsCopy, delPhIdsCopy);
    }

    async function deleteCurrentInboundItem() {
      if (!confirm('이 입고 검수 품목을 목록(구글 시트 포함)에서 삭제할까요?')) return;
      const sess = getActiveInboundSession();
      const targetId = ibEditingItemId;
      sess.items = (sess.items || []).filter(x => x.id !== targetId);
      await persistActiveInboundSession();
      closeInboundItemModal();
      renderInboundModal();
      showToast('품목이 삭제되었습니다.');
      apiPost({ action: 'deleteInboundItem', sessionId: sess.id, itemId: targetId }).catch(() => {});
    }

    async function clearCurrentInboundSession() {
      const sess = getActiveInboundSession();
      if (!sess.items || sess.items.length === 0) return;
      if (!confirm(`[${sess.title}]의 검수 품목 ${sess.items.length}건을 모두 비울까요? (구글 시트도 같이 비워집니다)`)) return;
      sess.items = [];
      await persistActiveInboundSession();
      renderInboundModal();
      showToast('현재 입고 세션이 초기화되었습니다.');
      apiPost({ action: 'clearInboundSession', sessionId: sess.id }).catch(() => {});
    }

    // --- 마감 보고 공통: 현재 전표 vs 해당 날짜 전체 통합 컨텍스트 ---
    function extractShortSlipTag(sess) {
      const t = String((sess && sess.title) || '').trim();
      const m = t.match(/\[([^\]]+)\]/);
      if (m && m[1]) return m[1].trim();
      const cleaned = t.replace(/^\d{4}-\d{2}-\d{2}\s*/, '').trim();
      return cleaned || (sess && sess.id) || '입고';
    }

    function getInboundReportContext(forceMode) {
      const activeSess = getActiveInboundSession();
      const targetDate = activeSess.date || getTodayYmd();
      const mode = forceMode || ibReportDateMerge || 'DATE';
      const isDateMerged = (mode === 'DATE');

      let targetSessions = [];
      if (isDateMerged) {
        targetSessions = ibSessions.filter(s => s && s.date === targetDate && Array.isArray(s.items) && s.items.length > 0);
        if (targetSessions.length === 0) targetSessions = [activeSess];
        targetSessions.sort((a, b) => String(a.title || a.id).localeCompare(String(b.title || b.id)));
      } else {
        targetSessions = [activeSess];
      }

      const entries = [];
      targetSessions.forEach(s => {
        const slipLabel = extractShortSlipTag(s);
        (s.items || []).forEach(it => {
          entries.push({ sess: s, item: it, slipLabel: slipLabel });
        });
      });

      return {
        date: targetDate,
        activeSess: activeSess,
        isDateMerged: isDateMerged,
        sessions: targetSessions,
        entries: entries
      };
    }

    function updateIbReportMergeUI() {
      const activeSess = getActiveInboundSession();
      const targetDate = activeSess.date || getTodayYmd();
      const sameDaySess = ibSessions.filter(s => s && s.date === targetDate && Array.isArray(s.items) && s.items.length > 0);
      const daySlipCnt = sameDaySess.length;
      const dayItemCnt = sameDaySess.reduce((acc, s) => acc + (s.items || []).length, 0);
      const curItemCnt = (activeSess.items || []).length;

      const hintEl = document.getElementById('ibReportDateHint');
      if (hintEl) {
        hintEl.textContent = ibReportDateMerge === 'DATE'
          ? `${targetDate} 전체 ${daySlipCnt}전표 · ${dayItemCnt}품목`
          : `현재 전표 · ${curItemCnt}품목`;
      }

      document.querySelectorAll('#ibReportMergeSeg .seg-btn, #ibReportMergeModalSeg .seg-btn').forEach(b => {
        const isOn = b.dataset.rm === ibReportDateMerge;
        b.classList.toggle('active', isOn);
        if (b.dataset.rm === 'DATE') {
          b.textContent = `📅 ${targetDate.slice(5)} 전체 (${daySlipCnt}전표)`;
        } else {
          b.textContent = `📄 현재 전표만 (${curItemCnt})`;
        }
      });
    }

    function setIbReportDateMerge(mode) {
      ibReportDateMerge = (mode === 'SESSION') ? 'SESSION' : 'DATE';
      updateIbReportMergeUI();
      if (document.getElementById('inboundReportModal').classList.contains('open')) {
        renderInboundReportPrintArea();
      }
    }

    // --- 마감 보고 1: 카톡 보고 문구 복사 ---
    function copyInboundKakaoReport(issuesOnly) {
      const ctx = getInboundReportContext();
      const worker = document.getElementById('workerName').value.trim() || '현장작업자';
      const targetEntries = ctx.entries.filter(e => !issuesOnly || computeInboundItemMetrics(e.item).isIssue);
      if (targetEntries.length === 0) {
        showToast(issuesOnly ? '보고할 입고 이상·오류 건이 없습니다.' : '복사할 입고 검수 내역이 없습니다.');
        return;
      }

      let totPlt = 0, totFull = 0, totPartial = 0, totIssue = 0, totAsn = 0, totEff = 0;
      ctx.entries.forEach(e => {
        const m = computeInboundItemMetrics(e.item);
        totPlt += m.palletCount;
        totFull += m.fullBoxes;
        totPartial += m.partialBoxes;
        totAsn += m.asnQty;
        totEff += m.effectiveEa;
        if (m.isIssue) totIssue++;
      });

      const scopeTag = ctx.isDateMerged && ctx.sessions.length > 1
        ? `일일 통합 ${ctx.sessions.length}전표`
        : `${ctx.activeSess.inType || '일반입고'}${ctx.activeSess.memo ? ' · ' + ctx.activeSess.memo : ''}`;
      const title = issuesOnly
        ? `[입고오류 보고] ${ctx.date} (${scopeTag})`
        : `[입고검수 보고] ${ctx.date} (${scopeTag})`;

      const lines = [
        title,
        `요약: 총 ${ctx.entries.length}품목 / 실입고 ${totEff.toLocaleString()}EA${totAsn > 0 ? ' (ASN ' + totAsn.toLocaleString() + 'EA)' : ''}${totPlt > 0 ? ` · ${totPlt}PLT (완${totFull}+잔${totPartial}박스)` : ''} · 이상 ${totIssue}건`
      ];

      targetEntries.forEach((e, idx) => {
        const it = e.item;
        const m = computeInboundItemMetrics(it);
        const lotTxt = m.lots.length > 0 ? m.lots.join(',') : '-';
        const expTxt = m.minExp || '-';
        let qtyLine = '';
        if (m.hasAppCount) {
          qtyLine = (m.partialBoxes > 0 || m.partialEa > 0)
            ? `완 ${m.fullBoxes}박스(${m.fullEa.toLocaleString()}EA) + 잔량 ${m.partialBoxes}박스(${m.partialEa.toLocaleString()}EA) = ${m.totalEa.toLocaleString()}EA (${m.palletCount}PLT, 입수 ${m.pack})`
            : `완 ${m.fullBoxes}박스 = ${m.totalEa.toLocaleString()}EA (${m.palletCount}PLT, 입수 ${m.pack})`;
        } else if (m.hasPda) {
          qtyLine = `PDA 정상 ${m.pdaNormQty.toLocaleString()}EA${m.pdaFaultQty > 0 ? ' · 불량 ' + m.pdaFaultQty.toLocaleString() + 'EA' : ''}${m.pdaRemQty > 0 ? ' · 잔여 ' + m.pdaRemQty.toLocaleString() + 'EA' : ''} (${m.pdaPct}%, 입수 ${m.pack})`;
        } else {
          qtyLine = `0 EA (입수 ${m.pack})`;
        }
        const fmtBoxRem = (ea, pk) => {
          const absEa = Math.abs(Number(ea) || 0);
          if (absEa <= 0) return '0EA';
          if (pk <= 1) return `${absEa.toLocaleString()}EA`;
          const bx = Math.floor(absEa / pk);
          const rm = absEa % pk;
          return rm > 0 ? `${bx}박스+잔${rm}EA` : `${bx}박스`;
        };
        const asnPart = m.asnQty > 0 ? ` / ASN ${m.asnQty.toLocaleString()}EA` : '';
        const diffPart = (m.asnQty > 0 && m.diffQty !== 0)
          ? ` (${m.diffQty > 0 ? '과입고 +' : '부족 -'}${Math.abs(m.diffQty).toLocaleString()}EA · ${fmtBoxRem(m.diffQty, m.pack)})`
          : '';
        const issueTags = m.manualIssues.length > 0 ? ` [${m.manualIssues.join(',')}]` : '';
        const dmgPart = m.dmgEa > 0 ? ` · 파손 ${m.dmgEa.toLocaleString()}EA(${fmtBoxRem(m.dmgEa, m.pack)})` : '';
        const slipPrefix = ctx.isDateMerged && ctx.sessions.length > 1 ? `[${e.slipLabel}] ` : '';

        lines.push(`${idx + 1}) ${slipPrefix}[${it.skuId}] ${it.skuName}`);
        lines.push(`   - 판정: ${m.judge}${issueTags}${dmgPart} | LOT: ${lotTxt} | EXP: ${expTxt}`);
        lines.push(`   - 수량: ${qtyLine}${asnPart}${diffPart}`);
        if (it.assignedLocs && it.assignedLocs.length > 0) {
          lines.push(`   - 적치선점: ${it.assignedLocs.join(', ')}`);
        }
        if (it.memo || (it.procStatus && it.procStatus !== '검수완료' && it.procStatus !== '미검수')) {
          lines.push(`   - 비고: ${it.memo || '-'} [${it.procStatus || '검수완료'}]`);
        }
      });
      lines.push(`(검수자: ${worker})`);

      copyToClipboard(lines.join('\n'), `💬 ${ctx.isDateMerged ? ctx.date + ' 일일통합 ' : ''}${issuesOnly ? '입고오류' : '입고검수'} ${targetEntries.length}건 복사 완료!`);
    }

    // --- v40.5 마감 보고 1B: 엑셀 바로 붙여넣기(TSV) 원클릭 복사 ---
    function copyInboundExcelTsv(issuesOnly) {
      const ctx = getInboundReportContext();
      const targetEntries = ctx.entries.filter(e => !issuesOnly || computeInboundItemMetrics(e.item).isIssue);
      if (targetEntries.length === 0) {
        showToast(issuesOnly ? '복사할 입고 이상·오류 건이 없습니다.' : '복사할 입고 검수 내역이 없습니다.');
        return;
      }
      const cleanCell = v => String(v == null ? '' : v).replace(/[\t\r\n]+/g, ' ').trim();
      const fmtConvBox = (ea, pk) => {
        const n = Math.max(0, Number(ea) || 0);
        if (n === 0) return '0';
        if (pk <= 1) return `${n}EA`;
        const b = Math.floor(n / pk);
        const r = n % pk;
        return r > 0 ? `${b}박스 + 잔량 ${r}개` : `${b}박스`;
      };
      const header = ['NO', '입고일자', '입고구분', '전표번호', '제품코드', '제품명', '입수량', 'ASN수량', '실입고(EA)', '과부족(EA)', '환산박스+잔량', '파손(EA)', 'LOT', '유통기한', '오류/판정', '처리상태', '비고'];
      const rows = [header.join('\t')];
      targetEntries.forEach((e, idx) => {
        const it = e.item;
        const m = computeInboundItemMetrics(it);
        const diffVal = m.asnQty > 0 ? m.diffQty : 0;
        const issueTxt = m.manualIssues.length > 0 ? `${m.judge}(${m.manualIssues.join('/')})` : m.judge;
        rows.push([
          idx + 1,
          e.sess.date || ctx.date,
          it.inType || e.sess.inType || '일반입고',
          e.slipLabel || '',
          it.skuId || '',
          it.skuName || '',
          m.pack,
          m.asnQty,
          m.effectiveEa,
          diffVal,
          fmtConvBox(m.effectiveEa, m.pack),
          m.dmgEa,
          m.lots.join(', '),
          m.minExp || '',
          issueTxt,
          it.procStatus || '검수완료',
          it.memo || ''
        ].map(cleanCell).join('\t'));
      });
      copyToClipboard(rows.join('\n'), `📊 엑셀 붙여넣기(TSV) ${targetEntries.length}건 복사 완료! 엑셀 셀에서 Ctrl+V 하세요.`);
    }

    // --- v40.5 마감 보고 1C: 카톡 공유용 고해상도 요약 카드 이미지(PNG) 원클릭 생성·공유 ---
    async function shareInboundSummaryCardImage(issuesOnly) {
      const ctx = getInboundReportContext();
      const worker = document.getElementById('workerName').value.trim() || '현장작업자';
      const targetEntries = ctx.entries.filter(e => !issuesOnly || computeInboundItemMetrics(e.item).isIssue);
      if (targetEntries.length === 0) {
        showToast(issuesOnly ? '카드로 만들 입고 이상·오류 건이 없습니다.' : '카드로 만들 입고 내역이 없습니다.');
        return;
      }

      try {
        const W = 1080;
        const PAD = 38;
        const CARD_W = W - PAD * 2;
        const maxRows = Math.min(targetEntries.length, 24);
        const shownEntries = targetEntries.slice(0, maxRows);
        const hiddenCnt = targetEntries.length - shownEntries.length;

        const rowH = 112;
        const headerH = 152;
        const kpiH = 102;
        const footerH = 74 + (hiddenCnt > 0 ? 34 : 0);
        const H = headerH + kpiH + 26 + (shownEntries.length * (rowH + 12)) + footerH;

        const canvas = document.createElement('canvas');
        canvas.width = W;
        canvas.height = H;
        const c = canvas.getContext('2d');

        const roundRect = (x, y, w, h, r) => {
          c.beginPath();
          c.moveTo(x + r, y);
          c.arcTo(x + w, y, x + w, y + h, r);
          c.arcTo(x + w, y + h, x, y + h, r);
          c.arcTo(x, y + h, x, y, r);
          c.arcTo(x, y, x + w, y, r);
          c.closePath();
        };
        const clipText = (txt, maxW) => {
          let s = String(txt || '');
          if (c.measureText(s).width <= maxW) return s;
          while (s.length > 1 && c.measureText(s + '…').width > maxW) s = s.slice(0, -1);
          return s + '…';
        };
        const fmtBoxRem = (ea, pk) => {
          const n = Math.abs(Number(ea) || 0);
          if (n === 0) return '0EA';
          if (pk <= 1) return `${n.toLocaleString()}EA`;
          const b = Math.floor(n / pk), r = n % pk;
          return r > 0 ? `${b}박스+잔${r}` : `${b}박스`;
        };

        c.fillStyle = '#f1f5f9';
        c.fillRect(0, 0, W, H);

        const grad = c.createLinearGradient(0, 0, W, headerH);
        if (issuesOnly) {
          grad.addColorStop(0, '#991b1b');
          grad.addColorStop(1, '#dc2626');
        } else {
          grad.addColorStop(0, '#0f172a');
          grad.addColorStop(1, '#1d4ed8');
        }
        c.fillStyle = grad;
        c.fillRect(0, 0, W, headerH);

        const scopeTag = ctx.isDateMerged && ctx.sessions.length > 1
          ? `일일 통합 ${ctx.sessions.length}전표`
          : `${ctx.activeSess.inType || '일반입고'}${ctx.activeSess.memo ? ' · ' + ctx.activeSess.memo : ''}`;

        c.fillStyle = 'rgba(255,255,255,0.88)';
        c.font = '700 22px -apple-system, BlinkMacSystemFont, "Malgun Gothic", sans-serif';
        c.fillText(`KCTC 물류센터 3F · ${ctx.date} (${scopeTag})`, PAD, 48);

        c.fillStyle = '#ffffff';
        c.font = '900 40px -apple-system, BlinkMacSystemFont, "Malgun Gothic", sans-serif';
        c.fillText(issuesOnly ? '⚠️ 일일 입고오류 · 이상 현황 보고' : '📋 일일 입고검수 현황 보고', PAD, 102);

        const nowStr = new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
        c.fillStyle = 'rgba(255,255,255,0.82)';
        c.font = '600 20px -apple-system, BlinkMacSystemFont, "Malgun Gothic", sans-serif';
        c.fillText(`작성: ${worker}  |  생성시각: ${ctx.date} ${nowStr}`, PAD, 134);

        let totAsn = 0, totEff = 0, totDmg = 0, totOver = 0, totShort = 0;
        targetEntries.forEach(e => {
          const m = computeInboundItemMetrics(e.item);
          totAsn += m.asnQty;
          totEff += m.effectiveEa;
          totDmg += m.dmgEa;
          if (m.asnQty > 0 && m.diffQty > 0) totOver += m.diffQty;
          if (m.asnQty > 0 && m.diffQty < 0) totShort += Math.abs(m.diffQty);
        });

        const kpis = [
          { lbl: issuesOnly ? '오류·이상 품목' : '보고 대상 품목', val: `${targetEntries.length}건`, col: issuesOnly ? '#dc2626' : '#0f172a' },
          { lbl: 'ASN 예정 합계', val: `${totAsn.toLocaleString()} EA`, col: '#334155' },
          { lbl: '실입고 합계', val: `${totEff.toLocaleString()} EA`, col: '#0284c7' },
          { lbl: '파손 / 과부족', val: totDmg > 0 ? `파손 ${totDmg.toLocaleString()}EA` : (totOver > 0 ? `과입고 +${totOver.toLocaleString()}` : (totShort > 0 ? `부족 -${totShort.toLocaleString()}` : '정상')), col: (totDmg > 0 || totOver > 0 || totShort > 0) ? '#b91c1c' : '#059669' }
        ];
        const kpiY = headerH + 16;
        const kpiGap = 14;
        const kpiW = (CARD_W - kpiGap * 3) / 4;
        kpis.forEach((k, i) => {
          const kx = PAD + i * (kpiW + kpiGap);
          roundRect(kx, kpiY, kpiW, 84, 14);
          c.fillStyle = '#ffffff';
          c.fill();
          c.strokeStyle = '#cbd5e1';
          c.lineWidth = 2;
          c.stroke();

          c.fillStyle = '#64748b';
          c.font = '700 18px -apple-system, BlinkMacSystemFont, "Malgun Gothic", sans-serif';
          c.fillText(k.lbl, kx + 16, kpiY + 30);

          c.fillStyle = k.col;
          c.font = '900 26px -apple-system, BlinkMacSystemFont, "Malgun Gothic", sans-serif';
          c.fillText(clipText(k.val, kpiW - 28), kx + 16, kpiY + 66);
        });

        let curY = kpiY + kpiH + 10;
        shownEntries.forEach((e, idx) => {
          const it = e.item;
          const m = computeInboundItemMetrics(it);
          roundRect(PAD, curY, CARD_W, rowH, 14);
          c.fillStyle = '#ffffff';
          c.fill();
          c.strokeStyle = m.isIssue ? '#fca5a5' : '#cbd5e1';
          c.lineWidth = 2;
          c.stroke();

          roundRect(PAD, curY, 10, rowH, 4);
          c.fillStyle = m.isIssue ? '#dc2626' : '#0284c7';
          c.fill();

          const slipTag = (ctx.isDateMerged && ctx.sessions.length > 1 && e.slipLabel) ? `[${e.slipLabel}] ` : '';
          c.fillStyle = '#0f172a';
          c.font = '900 23px -apple-system, BlinkMacSystemFont, "Malgun Gothic", sans-serif';
          const titleTxt = `${idx + 1}. ${slipTag}[${it.skuId}] ${it.skuName || ''}`;
          c.fillText(clipText(titleTxt, CARD_W - 270), PAD + 24, curY + 34);

          const badgeTxt = m.manualIssues.length > 0 ? m.manualIssues.join('·') : m.judge;
          c.font = '800 18px -apple-system, BlinkMacSystemFont, "Malgun Gothic", sans-serif';
          const bw = Math.min(230, Math.max(108, c.measureText(badgeTxt).width + 26));
          roundRect(PAD + CARD_W - bw - 14, curY + 11, bw, 32, 9);
          c.fillStyle = m.isIssue ? '#fee2e2' : '#dcfce7';
          c.fill();
          c.fillStyle = m.isIssue ? '#b91c1c' : '#15803d';
          c.fillText(clipText(badgeTxt, bw - 18), PAD + CARD_W - bw - 2, curY + 33);

          const diffStr = (m.asnQty > 0 && m.diffQty !== 0)
            ? ` | ${m.diffQty > 0 ? '과입고 +' : '부족 -'}${Math.abs(m.diffQty).toLocaleString()}EA(${fmtBoxRem(m.diffQty, m.pack)})`
            : '';
          const dmgStr = m.dmgEa > 0 ? ` | 파손 ${m.dmgEa.toLocaleString()}EA(${fmtBoxRem(m.dmgEa, m.pack)})` : '';
          const qtyStr = `ASN ${m.asnQty.toLocaleString()}EA → 실입고 ${m.effectiveEa.toLocaleString()}EA (${fmtBoxRem(m.effectiveEa, m.pack)}, 입수 ${m.pack})${diffStr}${dmgStr}`;
          c.fillStyle = '#1e293b';
          c.font = '700 19px -apple-system, BlinkMacSystemFont, "Malgun Gothic", sans-serif';
          c.fillText(clipText(qtyStr, CARD_W - 40), PAD + 24, curY + 67);

          const lotStr = m.lots.length > 0 ? m.lots.join(',') : '-';
          const expStr = m.minExp || '-';
          const stStr = it.procStatus || '검수완료';
          const memoStr = it.memo ? ` | 비고: ${it.memo}` : '';
          c.fillStyle = '#475569';
          c.font = '600 17.5px -apple-system, BlinkMacSystemFont, "Malgun Gothic", sans-serif';
          c.fillText(clipText(`유형: ${it.inType || e.sess.inType || '일반입고'} | LOT: ${lotStr} | EXP: ${expStr} | 상태: ${stStr}${memoStr}`, CARD_W - 40), PAD + 24, curY + 96);

          curY += rowH + 12;
        });

        if (hiddenCnt > 0) {
          c.fillStyle = '#64748b';
          c.font = '700 19px -apple-system, BlinkMacSystemFont, "Malgun Gothic", sans-serif';
          c.fillText(`※ 외 ${hiddenCnt}건은 엑셀(.xlsx) 또는 카톡 문구 복사로 전체 확인 가능합니다.`, PAD + 8, curY + 22);
          curY += 34;
        }

        c.fillStyle = '#64748b';
        c.font = '700 18px -apple-system, BlinkMacSystemFont, "Malgun Gothic", sans-serif';
        c.fillText('KCTC 3F WMS 재고스캐너 · 자동 생성 보고서', PAD, H - 28);

        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        if (!blob) throw new Error('이미지 생성 실패');
        const fname = `${issuesOnly ? '입고오류보고' : '입고검수보고'}_${ctx.date}.png`;
        const fileObj = new File([blob], fname, { type: 'image/png' });

        if (navigator.canShare && navigator.canShare({ files: [fileObj] })) {
          try {
            await navigator.share({
              files: [fileObj],
              title: `${issuesOnly ? '[입고오류 보고]' : '[입고검수 보고]'} ${ctx.date}`,
              text: `${ctx.date} ${issuesOnly ? '입고오류' : '입고검수'} 요약 카드 (${targetEntries.length}건)`
            });
            showToast('🖼️ 요약 카드 이미지를 공유했습니다!');
            return;
          } catch (shErr) {
            if (shErr && shErr.name === 'AbortError') return;
          }
        }
        const dlUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = dlUrl;
        a.download = fname;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(dlUrl), 3000);
        showToast(`🖼️ ${fname} 저장 완료! 카카오톡에서 바로 첨부하세요.`);
      } catch (err) {
        showToast('카드 이미지 생성 오류: ' + (err.message || err));
      }
    }

    // --- 마감 보고 2: 엑셀 (.xlsx) 일일통합 / 전표별 4시트 자동 생성 ---
    function downloadInboundExcel(forceMode) {
      if (typeof XLSX === 'undefined') {
        showToast('엑셀 라이브러리가 준비 중입니다. 잠시 후 다시 눌러주세요.');
        return;
      }
      const ctx = getInboundReportContext(forceMode);
      if (ctx.entries.length === 0) {
        showToast('내보낼 입고 검수 내역이 없습니다.');
        return;
      }

      const worker = document.getElementById('workerName').value.trim() || '현장작업자';
      const allSheetRows = [];
      const pltSheetRows = [];
      const errSheetRows = [];
      const slipSummaryRows = [];

      let sumAsn = 0, sumPdaNorm = 0, sumPdaFault = 0, sumPdaRem = 0;
      let sumFullBox = 0, sumFullEa = 0, sumPartBox = 0, sumPartEa = 0;
      let sumEffEa = 0, sumDiff = 0, sumPlt = 0, sumDmg = 0, sumPhoto = 0;

      ctx.sessions.forEach((s, sIdx) => {
        const sSlip = extractShortSlipTag(s);
        let sAsn = 0, sPdaN = 0, sPdaF = 0, sEff = 0, sPlt = 0, sIss = 0;
        (s.items || []).forEach(it => {
          const m = computeInboundItemMetrics(it);
          sAsn += m.asnQty;
          sPdaN += m.pdaNormQty;
          sPdaF += m.pdaFaultQty;
          sEff += m.effectiveEa;
          sPlt += m.palletCount;
          if (m.isIssue) sIss++;
        });
        slipSummaryRows.push({
          'NO': sIdx + 1,
          '입고일자': s.date,
          '전표/세션명': sSlip,
          '입고구분': s.inType || '일반입고',
          '품목수': (s.items || []).length,
          'ASN합계(EA)': sAsn,
          'PDA정상(EA)': sPdaN,
          'PDA불량(EA)': sPdaF,
          '실입고합계(EA)': sEff,
          '과부족(EA)': sAsn > 0 ? (sEff - sAsn) : 0,
          '파렛트수(PLT)': sPlt,
          '이상건수': sIss,
          '전표메모': s.memo || ''
        });
      });

      ctx.entries.forEach((e, idx) => {
        const s = e.sess;
        const it = e.item;
        const m = computeInboundItemMetrics(it);
        const diffVal = m.asnQty > 0 ? m.diffQty : 0;
        const photoCnt = (it.photos || []).length;

        sumAsn += m.asnQty;
        sumPdaNorm += m.pdaNormQty;
        sumPdaFault += m.pdaFaultQty;
        sumPdaRem += m.pdaRemQty;
        sumFullBox += m.fullBoxes;
        sumFullEa += m.fullEa;
        sumPartBox += m.partialBoxes;
        sumPartEa += m.partialEa;
        sumEffEa += m.effectiveEa;
        sumDiff += diffVal;
        sumPlt += m.palletCount;
        sumDmg += m.dmgEa;
        sumPhoto += photoCnt;

        const rowObj = {
          'NO': idx + 1,
          '입고일자': s.date,
          '전표/세션명': e.slipLabel,
          '입고구분': it.inType || s.inType || '일반입고',
          'SKU ID': it.skuId,
          'SKU명': it.skuName,
          '제조LOT(파렛트ID)': m.lots.join(', '),
          '유통기한': m.minExp || '',
          '박스입수': m.pack,
          'ASN등록수량(EA)': m.asnQty,
          'PDA정상(EA)': m.pdaNormQty,
          'PDA불량(EA)': m.pdaFaultQty,
          'PDA잔여(EA)': m.pdaRemQty,
          'WMS상태': m.pdaStatNm || '',
          '완박스(수)': m.fullBoxes,
          '완박스수량(EA)': m.fullEa,
          '잔량박스(수)': m.partialBoxes,
          '잔량수량(EA)': m.partialEa,
          '실입고합계(EA)': m.effectiveEa,
          '환산박스표기': m.hasAppCount ? m.boxSummaryText : (m.hasPda ? `PDA ${m.pdaPct}%` : '-'),
          '과부족(EA)': diffVal,
          '파렛트수(PLT)': m.palletCount,
          '검수판정': m.judge,
          '이상유형': m.manualIssues.join(', '),
          '파손수량(EA)': m.dmgEa,
          '처리상태': it.procStatus || '검수완료',
          '배정로케이션': (it.assignedLocs || []).join(', '),
          '첨부사진(장)': photoCnt,
          '비고 및 상세내역': it.memo || '',
          '검수자': it.worker || worker
        };
        allSheetRows.push(rowObj);
        if (m.isIssue) errSheetRows.push(Object.assign({}, rowObj, { 'NO': errSheetRows.length + 1 }));

        (it.pallets || []).forEach((p, pIdx) => {
          const fb = Number(p.fullBoxes) || 0;
          const pb = Number(p.partialBoxes) || 0;
          const pe = Number(p.partialEa) || 0;
          pltSheetRows.push({
            '입고일자': s.date,
            '전표/세션명': e.slipLabel,
            '입고구분': it.inType || s.inType || '일반입고',
            'SKU ID': it.skuId,
            'SKU명': it.skuName,
            '파렛트순번': `${pIdx + 1} PLT`,
            '박스입수': m.pack,
            '층×단+상단완박스': (p.layers > 0 && p.tiers > 0) ? `${p.layers}×${p.tiers}+${p.topFull || 0}` : '',
            '완박스(수)': fb,
            '잔량박스(수)': pb,
            '잔량수량(EA)': pe,
            '파렛트합계(EA)': (fb * m.pack) + pe,
            '제조LOT(파렛트ID)': p.prodLot || '',
            '유통기한': p.expDate || '',
            '잔량/파렛트메모': p.partialNote || '',
            '작업자': p.worker || it.worker || worker
          });
        });
      });

      // 하단 합계 행 추가
      allSheetRows.push({
        'NO': '합계',
        '입고일자': ctx.date,
        '전표/세션명': `총 ${ctx.sessions.length}전표`,
        '입고구분': '',
        'SKU ID': `총 ${ctx.entries.length}품목`,
        'SKU명': '',
        '제조LOT(파렛트ID)': '',
        '유통기한': '',
        '박스입수': '',
        'ASN등록수량(EA)': sumAsn,
        'PDA정상(EA)': sumPdaNorm,
        'PDA불량(EA)': sumPdaFault,
        'PDA잔여(EA)': sumPdaRem,
        'WMS상태': '',
        '완박스(수)': sumFullBox,
        '완박스수량(EA)': sumFullEa,
        '잔량박스(수)': sumPartBox,
        '잔량수량(EA)': sumPartEa,
        '실입고합계(EA)': sumEffEa,
        '환산박스표기': sumFullBox > 0 || sumPartBox > 0 ? `완${sumFullBox}+잔${sumPartBox}` : '',
        '과부족(EA)': sumDiff,
        '파렛트수(PLT)': sumPlt,
        '검수판정': `이상 ${errSheetRows.length}건`,
        '이상유형': '',
        '파손수량(EA)': sumDmg,
        '처리상태': '',
        '배정로케이션': '',
        '첨부사진(장)': sumPhoto,
        '비고 및 상세내역': '',
        '검수자': worker
      });

      const wb = XLSX.utils.book_new();
      const wsAll = XLSX.utils.json_to_sheet(allSheetRows);
      wsAll['!cols'] = [
        { wch: 6 }, { wch: 11 }, { wch: 16 }, { wch: 10 }, { wch: 15 }, { wch: 36 },
        { wch: 14 }, { wch: 12 }, { wch: 9 }, { wch: 13 }, { wch: 12 }, { wch: 11 },
        { wch: 11 }, { wch: 10 }, { wch: 10 }, { wch: 12 }, { wch: 10 }, { wch: 11 },
        { wch: 13 }, { wch: 16 }, { wch: 11 }, { wch: 11 }, { wch: 15 }, { wch: 16 },
        { wch: 11 }, { wch: 13 }, { wch: 22 }, { wch: 10 }, { wch: 24 }, { wch: 10 }
      ];
      XLSX.utils.book_append_sheet(wb, wsAll, '입고검수_전체');

      const wsSlip = XLSX.utils.json_to_sheet(slipSummaryRows);
      wsSlip['!cols'] = [
        { wch: 5 }, { wch: 11 }, { wch: 18 }, { wch: 10 }, { wch: 8 },
        { wch: 13 }, { wch: 12 }, { wch: 11 }, { wch: 13 }, { wch: 11 },
        { wch: 11 }, { wch: 9 }, { wch: 32 }
      ];
      XLSX.utils.book_append_sheet(wb, wsSlip, '전표별_요약');

      const wsErr = XLSX.utils.json_to_sheet(errSheetRows.length > 0 ? errSheetRows : [{ '안내': '입고 이상·오류 내역이 없습니다 (전량 정상)' }]);
      XLSX.utils.book_append_sheet(wb, wsErr, '입고오류_내역');

      const wsPlt = XLSX.utils.json_to_sheet(pltSheetRows.length > 0 ? pltSheetRows : [{ '안내': '파렛트 상세 내역 없음' }]);
      XLSX.utils.book_append_sheet(wb, wsPlt, '파렛트별_상세');

      const now = new Date();
      const hhmm = String(now.getHours()).padStart(2, '0') + String(now.getMinutes()).padStart(2, '0');
      const ymdClean = ctx.date.replace(/-/g, '');
      const safeSlip = extractShortSlipTag(ctx.activeSess).replace(/[^A-Za-z0-9가-힣_-]/g, '_');
      const fname = ctx.isDateMerged
        ? `입고검수_일일통합_${ymdClean}_${hhmm}.xlsx`
        : `입고검수_${ymdClean}_${safeSlip}_${hhmm}.xlsx`;

      XLSX.writeFile(wb, fname);
      showToast(`📥 ${ctx.isDateMerged ? ctx.date + ' 일일통합 (' + ctx.sessions.length + '전표)' : safeSlip} 엑셀 다운로드 완료! (${ctx.entries.length}품목 · 오류 ${errSheetRows.length}건)`);
    }

    // --- 마감 보고 3: 현장 사진 포함 인쇄/PDF 보고서 ---
    function openInboundReportModal() {
      updateIbReportMergeUI();
      const ctx = getInboundReportContext();
      const hasIssue = ctx.entries.some(e => computeInboundItemMetrics(e.item).isIssue);
      ibReportScope = hasIssue ? 'ISSUE' : 'ALL';
      setIbReportScope(ibReportScope);
      document.getElementById('inboundReportModal').classList.add('open');
    }

    function closeInboundReportModal() {
      document.getElementById('inboundReportModal').classList.remove('open');
    }

    function setIbReportScope(scope) {
      ibReportScope = scope;
      document.querySelectorAll('#ibReportScopeSeg .seg-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.rs === scope);
      });
      renderInboundReportPrintArea();
    }

    function renderInboundReportPrintArea() {
      const area = document.getElementById('inboundReportPrintArea');
      if (!area) return;
      const ctx = getInboundReportContext();
      const worker = document.getElementById('workerName').value.trim() || '현장작업자';
      const list = ctx.entries.filter(e => ibReportScope === 'ALL' || computeInboundItemMetrics(e.item).isIssue);

      if (list.length === 0) {
        area.innerHTML = '<div class="card" style="text-align:center; padding:24px; color:#94a3b8;">표시할 입고 내역이 없습니다. 위에서 [📋 전체 품목]을 눌러 확인해 주세요.</div>';
        return;
      }

      let totAsn = 0, totFull = 0, totPart = 0, totEff = 0;
      const showSlipTag = ctx.isDateMerged && ctx.sessions.length > 1;

      const rowsHtml = list.map((e, idx) => {
        const it = e.item;
        const s = e.sess;
        const m = computeInboundItemMetrics(it);
        totAsn += m.asnQty;
        totFull += m.fullBoxes;
        totPart += m.partialBoxes;
        totEff += m.effectiveEa;

        const partialStr = (m.partialBoxes > 0 || m.partialEa > 0) ? `잔${m.partialBoxes}(${m.partialEa}EA)` : '-';
        const boxCell = m.hasAppCount
          ? `완${m.fullBoxes}<br>${partialStr}`
          : (m.hasPda ? `<span style="color:#38bdf8; font-weight:800;">PDA<br>${m.pdaPct}%</span>` : '-');
        const slipSub = showSlipTag ? `<br><span style="font-size:9.5px; color:#38bdf8; font-weight:800;">${escapeHtml(e.slipLabel)}</span>` : '';

        return `
          <tr>
            <td>${idx + 1}</td>
            <td>${escapeHtml(it.inType || s.inType || '일반입고')}${slipSub}</td>
            <td class="left"><b>${escapeHtml(it.skuId)}</b><br><span style="color:#94a3b8;">${escapeHtml(it.skuName || '')}</span></td>
            <td>${escapeHtml(m.lots.join(', ') || '-')}<br><span style="color:#94a3b8;">${escapeHtml(m.minExp || '')}</span></td>
            <td>${m.asnQty > 0 ? m.asnQty.toLocaleString() : '-'}</td>
            <td>${boxCell}</td>
            <td><b>${m.effectiveEa.toLocaleString()}</b></td>
            <td style="color:${m.isIssue ? '#dc2626' : '#16a34a'}; font-weight:800;">${escapeHtml(m.judge)}</td>
            <td class="left">${escapeHtml(it.memo || '')}${m.dmgEa > 0 ? ` (파손 ${m.dmgEa}EA)` : ''} [${escapeHtml(it.procStatus || '검수완료')}]</td>
          </tr>
        `;
      }).join('');

      const photoBlocksHtml = list.filter(e => e.item.photos && e.item.photos.length > 0).map(e => {
        const it = e.item;
        const m = computeInboundItemMetrics(it);
        const slipPre = showSlipTag ? `[${escapeHtml(e.slipLabel)}] ` : '';
        return `
          <div class="ib-report-photo-block">
            <div style="font-size:12.5px; font-weight:900; color:#f8fafc; margin-bottom:4px;">
              📸 ${slipPre}[${escapeHtml(it.skuId)}] ${escapeHtml(it.skuName)} — <span style="color:${m.isIssue ? '#dc2626' : '#0284c7'};">${escapeHtml(m.judge)}</span> (${m.hasAppCount ? m.boxSummaryText + ' / ' : ''}${m.effectiveEa.toLocaleString()}EA)
            </div>
            ${it.memo ? `<div style="font-size:11.5px; color:#cbd5e1; margin-bottom:4px;">💬 ${escapeHtml(it.memo)}</div>` : ''}
            <div class="ib-report-photo-grid">
              ${it.photos.map((ph, pIdx) => `
                <div>
                  <img src="${getIbPhotoSrc(ph)}" alt="사진 ${pIdx + 1}">
                  <div style="font-size:11px; font-weight:700; color:#94a3b8; text-align:center; margin-top:2px;">#${pIdx + 1} ${escapeHtml(ph.caption || '')}</div>
                </div>
              `).join('')}
            </div>
          </div>
        `;
      }).join('');

      const subInfo = ctx.isDateMerged
        ? `일자: ${escapeHtml(ctx.date)} · <b>일일 전체 통합 (${ctx.sessions.length}개 전표)</b>`
        : `일자: ${escapeHtml(ctx.activeSess.date)} · 전표: ${escapeHtml(extractShortSlipTag(ctx.activeSess))} · 구분: ${escapeHtml(ctx.activeSess.inType || '일반입고')}${ctx.activeSess.memo ? ' · ' + escapeHtml(ctx.activeSess.memo) : ''}`;

      area.innerHTML = `
        <div style="border-bottom:2px solid #0f172a; padding-bottom:6px; margin-bottom:10px; display:flex; justify-content:space-between; align-items:flex-end; flex-wrap:wrap; gap:6px;">
          <div>
            <div style="font-size:16px; font-weight:900; color:#f8fafc;">일일 입고검수 및 현장사진 보고서</div>
            <div style="font-size:11.5px; color:#94a3b8; margin-top:2px;">${subInfo}</div>
          </div>
          <div style="font-size:11.5px; font-weight:800; color:#cbd5e1;">검수자: ${escapeHtml(worker)} · 대상 ${list.length}품목</div>
        </div>
        <table class="ib-report-table">
          <thead>
            <tr>
              <th>NO</th><th>구분${showSlipTag ? '/전표' : ''}</th><th>품목</th><th>LOT/유통</th><th>ASN</th><th>완/잔량</th><th>실입고</th><th>판정</th><th>비고/상태</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
          <tfoot>
            <tr style="background:#1e293b; font-weight:900;">
              <td colspan="4">합 계 (${list.length}품목)</td>
              <td>${totAsn.toLocaleString()}</td>
              <td>${totFull > 0 || totPart > 0 ? `완${totFull}/잔${totPart}` : '-'}</td>
              <td style="color:#38bdf8;">${totEff.toLocaleString()}</td>
              <td colspan="2"></td>
            </tr>
          </tfoot>
        </table>
        ${photoBlocksHtml || '<div style="font-size:11.5px; color:#94a3b8; text-align:center; padding:8px;">첨부된 현장 사진이 없습니다.</div>'}
      `;
    }

    // ================= v32: 현장 팀 공유 인수인계 보드 =================
    function toggleTeamBoardCollapse() {
      teamBoardCollapsed = !teamBoardCollapsed;
      const body = document.getElementById('teamBoardBody');
      const btn = document.getElementById('btnTeamBoardToggle');
      if (body) body.style.display = teamBoardCollapsed ? 'none' : 'block';
      if (btn) btn.textContent = teamBoardCollapsed ? '펼치기 ▼' : '접기 ▲';
    }

    function toggleTeamNoteInputBox() {
      if (teamBoardCollapsed) toggleTeamBoardCollapse();
      const box = document.getElementById('teamNoteAddBox');
      if (!box) return;
      const show = box.style.display === 'none';
      box.style.display = show ? 'block' : 'none';
      if (show) {
        const inp = document.getElementById('teamNoteInput');
        if (inp) setTimeout(() => inp.focus(), 40);
      }
    }

    function renderTeamBoard() {
      const listEl = document.getElementById('teamBoardList');
      const badgeEl = document.getElementById('teamBoardCountBadge');
      if (!listEl) return;

      const regularNotes = (typeof isSuspectChannelNote === 'function')
        ? teamNotesList.filter(n => !isSuspectChannelNote(n))
        : teamNotesList;
      const activeNotes = regularNotes.filter(n => !n.done);
      const doneNotes = regularNotes.filter(n => n.done).slice(0, 3);
      const shown = activeNotes.concat(doneNotes);
      if (typeof renderSuspectDispatchBoard === 'function') renderSuspectDispatchBoard();

      if (badgeEl) {
        badgeEl.textContent = activeNotes.length > 0 ? `${activeNotes.length}건` : '0건';
        badgeEl.className = activeNotes.some(n => n.tag === '긴급') ? 'badge badge-diff' : 'badge badge-res';
      }

      if (shown.length === 0) {
        listEl.innerHTML = '<div style="font-size:11.5px; color:#fcd34d; padding:3px 2px;">등록된 팀 인수인계 메모가 없습니다. [+ 공지 추가]로 현장 공유사항을 고정하세요.</div>';
        return;
      }

      listEl.innerHTML = shown.map(n => {
        const safeId = String(n.id).replace(/'/g, "\\'");
        const rowCls = n.done ? ' done' : (n.tag === '긴급' ? ' urgent' : (n.tag === '입고' ? ' inbound' : ''));
        const tagCls = n.tag === '긴급' ? ' urgent' : (n.tag === '입고' ? ' inbound' : (n.tag === '출고' ? ' outbound' : ''));
        return `
          <div class="team-note-row${rowCls}">
            <div style="flex:1; min-width:0; cursor:pointer;" onclick="toggleTeamNoteDone('${safeId}')">
              <div>
                <span class="team-note-tag${tagCls}">${escapeHtml(n.tag || '일반')}</span>
                <strong>${escapeHtml(n.text)}</strong>
              </div>
              <div class="team-note-meta">
                👤 ${escapeHtml(n.worker || '-')} · ${escapeHtml(n.createdAt || '')}${n.done ? ` · ✓ 완료(${escapeHtml(n.doneBy || '')})` : ''}
              </div>
            </div>
            <div style="display:flex; gap:3px; flex-shrink:0;">
              <button type="button" class="btn-xs" style="padding:3px 6px; font-size:11px;" onclick="toggleTeamNoteDone('${safeId}')">${n.done ? '↩' : '✓'}</button>
              <button type="button" class="btn-xs" style="padding:3px 6px; font-size:11px; color:#dc2626;" onclick="deleteTeamNote('${safeId}')">✕</button>
            </div>
          </div>
        `;
      }).join('');
    }

    async function submitTeamNote() {
      const inp = document.getElementById('teamNoteInput');
      const tagEl = document.getElementById('teamNoteTag');
      const text = String((inp && inp.value) || '').trim();
      if (!text) {
        showToast('공지·인수인계 내용을 입력해 주세요.');
        return;
      }
      const tag = (tagEl && tagEl.value) || '일반';
      const worker = document.getElementById('workerName').value.trim() || '현장작업자';
      const newId = 'tn_' + Date.now();
      const now = new Date();
      const nowStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

      teamNotesList.unshift({ id: newId, createdAt: nowStr, tag: tag, text: text, worker: worker, done: false });
      try { localStorage.setItem('wms_team_notes_cache_v1', JSON.stringify(teamNotesList)); } catch (e) {}
      if (inp) inp.value = '';
      document.getElementById('teamNoteAddBox').style.display = 'none';
      renderTeamBoard();
      showToast('📌 팀 인수인계 메모 등록 완료! (구글 시트 공유중)');

      try {
        const res = await apiPost({ action: 'saveInboundTeamNote', id: newId, tag: tag, text: text, worker: worker });
        if (res && res.success && Array.isArray(res.teamNotes)) {
          teamNotesList = res.teamNotes;
          try { localStorage.setItem('wms_team_notes_cache_v1', JSON.stringify(teamNotesList)); } catch (e) {}
          renderTeamBoard();
        }
      } catch (e) {}
    }

    async function toggleTeamNoteDone(noteId) {
      const worker = document.getElementById('workerName').value.trim() || '현장작업자';
      const item = teamNotesList.find(n => n.id === noteId);
      if (item) {
        item.done = !item.done;
        item.doneBy = item.done ? worker : '';
        try { localStorage.setItem('wms_team_notes_cache_v1', JSON.stringify(teamNotesList)); } catch (e) {}
        renderTeamBoard();
      }
      try {
        const res = await apiPost({ action: 'toggleInboundTeamNote', id: noteId, worker: worker });
        if (res && res.success && Array.isArray(res.teamNotes)) {
          teamNotesList = res.teamNotes;
          try { localStorage.setItem('wms_team_notes_cache_v1', JSON.stringify(teamNotesList)); } catch (e) {}
          renderTeamBoard();
        }
      } catch (e) {}
    }

    async function deleteTeamNote(noteId) {
      if (!confirm('이 팀 인수인계 메모를 삭제할까요?')) return;
      teamNotesList = teamNotesList.filter(n => n.id !== noteId);
      try { localStorage.setItem('wms_team_notes_cache_v1', JSON.stringify(teamNotesList)); } catch (e) {}
      renderTeamBoard();
      apiPost({ action: 'deleteInboundTeamNote', id: noteId }).catch(() => {});
    }


    // ================= v41.0: 의심랙 팀원 확인 지시 · 실시간 공유 · 결과 보고 프로세스 =================
    let suspectBoardCollapsed = false;
    let suspectBoardFilter = 'PENDING'; // 'PENDING' | 'MINE' | 'DONE'
    let sdSelectedReason = '실물 유무 확인';
    let sdCompletingDispatchId = '';
    let sdSelectedResult = '실물 정상';

    function isSuspectDispatchNote(n) {
      if (!n) return false;
      const tag = String(n.tag || '').trim();
      const txt = String(n.text || '').trim();
      return tag === '의심랙' || tag === '긴급의심' || txt.startsWith('🚨[') || txt.startsWith('[의심랙]');
    }

    function isSuspectResultNote(n) {
      if (!n) return false;
      const tag = String(n.tag || '').trim();
      const txt = String(n.text || '').trim();
      return tag === '확인결과' || txt.startsWith('[CHKRES:');
    }

    function isSuspectChannelNote(n) {
      return isSuspectDispatchNote(n) || isSuspectResultNote(n);
    }

    function parseSuspectResultNote(n) {
      const txt = String((n && n.text) || '').trim();
      const m = txt.match(/^\[CHKRES:([^\]]+)\]\s*(.*)$/);
      if (!m) return null;
      const refId = String(m[1] || '').trim();
      const rest = String(m[2] || '').trim();
      let result = '';
      let memo = '';
      rest.split('|').forEach(seg => {
        const s = seg.trim();
        if (s.startsWith('결과:')) result = s.slice(3).trim();
        else if (s.startsWith('메모:')) memo = s.slice(3).trim();
      });
      return {
        noteId: n.id,
        refId,
        result: result || '확인완료',
        memo,
        worker: n.worker || '',
        createdAt: n.createdAt || ''
      };
    }

    function parseSuspectDispatchNote(n, resultByRefMap) {
      if (!isSuspectDispatchNote(n)) return null;
      const txt = String(n.text || '').trim();
      const urgent = (String(n.tag || '').trim() === '긴급의심');
      let loc = '';
      let rest = txt;
      const m = txt.match(/^(?:🚨|\[의심랙\])?\[([^\]]+)\]\s*(.*)$/);
      if (m) {
        loc = String(m[1] || '').trim().toUpperCase();
        rest = String(m[2] || '').trim();
      }
      let assignee = '전체';
      let reason = '';
      let memo = '';
      rest.split('|').forEach(seg => {
        const s = seg.trim();
        if (s.startsWith('담당:')) assignee = s.slice(3).trim() || '전체';
        else if (s.startsWith('사유:')) reason = s.slice(3).trim();
        else if (s.startsWith('메모:')) memo = s.slice(3).trim();
        else if (s && !reason) reason = s;
      });
      const resObj = (resultByRefMap && resultByRefMap.get(String(n.id))) || null;
      return {
        id: String(n.id || ''),
        loc: loc || '-',
        assignee,
        reason: reason || '현장 실물 확인',
        memo,
        urgent,
        issuer: n.worker || '관리자',
        createdAt: n.createdAt || '',
        done: Boolean(n.done),
        doneBy: n.doneBy || (resObj && resObj.worker) || '',
        resultInfo: resObj
      };
    }

    function getParsedSuspectDispatches() {
      const resultByRef = new Map();
      (teamNotesList || []).forEach(n => {
        if (!isSuspectResultNote(n)) return;
        const p = parseSuspectResultNote(n);
        if (p && p.refId && !resultByRef.has(p.refId)) {
          resultByRef.set(p.refId, p);
        }
      });
      const list = [];
      (teamNotesList || []).forEach(n => {
        if (!isSuspectDispatchNote(n)) return;
        const d = parseSuspectDispatchNote(n, resultByRef);
        if (d) list.push(d);
      });
      return list;
    }

    function getActiveSuspectDispatchIdSet() {
      const set = new Set();
      getParsedSuspectDispatches().forEach(d => {
        if (!d.done && d.id) set.add(d.id);
      });
      return set;
    }

    function getActiveSuspectDispatchByLoc(locCode) {
      const target = String(locCode || '').trim().toUpperCase();
      if (!target) return null;
      return getParsedSuspectDispatches().find(d => !d.done && d.loc === target) || null;
    }

    function isDispatchForCurrentWorker(d) {
      const myName = String((document.getElementById('workerName') || {}).value || '').trim();
      if (!d || d.done) return false;
      if (!d.assignee || d.assignee === '전체') return true;
      if (!myName) return false;
      return d.assignee.includes(myName) || myName.includes(d.assignee);
    }

    function toggleSuspectBoardCollapse() {
      suspectBoardCollapsed = !suspectBoardCollapsed;
      const body = document.getElementById('suspectBoardBody');
      const btn = document.getElementById('btnSuspectBoardToggle');
      if (body) body.style.display = suspectBoardCollapsed ? 'none' : 'block';
      if (btn) btn.textContent = suspectBoardCollapsed ? '펼치기 ▼' : '접기 ▲';
    }

    function setSuspectBoardFilter(f) {
      suspectBoardFilter = f;
      document.querySelectorAll('#sdFilterBar .sd-f-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.sdf === f);
      });
      renderSuspectDispatchBoard();
    }

    function renderSuspectDispatchBoard() {
      const card = document.getElementById('suspectDispatchCard');
      const listEl = document.getElementById('suspectDispatchList');
      if (!card || !listEl) return;

      const all = getParsedSuspectDispatches();
      const pending = all.filter(d => !d.done);
      const mine = pending.filter(isDispatchForCurrentWorker);
      const done = all.filter(d => d.done);

      const badge = document.getElementById('suspectBoardCountBadge');
      if (badge) {
        badge.textContent = pending.length > 0 ? `미확인 ${pending.length}건` : '0건';
        badge.className = pending.length > 0 ? 'badge badge-diff' : 'badge badge-ok';
      }
      const stTools = document.getElementById('stSuspectCount');
      if (stTools) stTools.textContent = pending.length > 0 ? `(${pending.length})` : '';

      const setC = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
      setC('sdCntPending', pending.length);
      setC('sdCntMine', mine.length);
      setC('sdCntDone', done.length);

      const shouldShow = (pending.length > 0) || (done.length > 0 && suspectBoardFilter === 'DONE');
      card.classList.toggle('v40-empty-hidden', !shouldShow);

      const shown = suspectBoardFilter === 'MINE'
        ? mine
        : (suspectBoardFilter === 'DONE' ? done.slice(0, 15) : pending);

      if (shown.length === 0) {
        const emptyMsg = suspectBoardFilter === 'MINE'
          ? '내게 배정된 미확인 의심랙이 없습니다.'
          : (suspectBoardFilter === 'DONE' ? '아직 완료 보고된 의심랙이 없습니다.' : '현재 미확인 의심랙 지시가 없습니다.');
        listEl.innerHTML = `<div style="font-size:11.5px; color:#94a3b8; text-align:center; padding:10px 4px;">${emptyMsg}</div>`;
      } else {
        const myName = String((document.getElementById('workerName') || {}).value || '').trim();
        listEl.innerHTML = shown.map(d => {
          const safeId = d.id.replace(/'/g, "\\'");
          const safeLoc = d.loc.replace(/'/g, "\\'");
          const isMe = Boolean(myName && d.assignee && d.assignee !== '전체' && (d.assignee.includes(myName) || myName.includes(d.assignee)));
          const prioBadge = d.urgent
            ? '<span class="badge badge-diff" style="margin-left:0; margin-right:4px;">🚨 긴급</span>'
            : '<span class="badge badge-alloc" style="margin-left:0; margin-right:4px;">📌 확인</span>';
          const resHtml = d.done
            ? (() => {
                const ri = d.resultInfo;
                const resLbl = ri ? ri.result : '현장 확인 완료';
                const isAlertRes = /비어|오적치|불일치|조치/.test(resLbl);
                const memoTxt = ri && ri.memo ? ` · ${ri.memo}` : '';
                return `<div class="sd-result-box ${isAlertRes ? 'is-alert' : ''}">✓ 결과: ${escapeHtml(resLbl)}${escapeHtml(memoTxt)} (확인: ${escapeHtml(d.doneBy || '-')})</div>`;
              })()
            : '';

          return `
            <div class="sd-card ${d.done ? 'is-done' : (d.urgent ? 'is-urgent' : '')}">
              <div class="sd-card-top">
                <div style="display:flex; align-items:center; flex-wrap:wrap; gap:3px;">
                  ${prioBadge}
                  <span class="sd-loc-code">${escapeHtml(d.loc)}</span>
                </div>
                <span class="sd-assignee-pill ${isMe ? 'is-me' : ''}">👤 ${escapeHtml(d.assignee)}</span>
              </div>
              <div class="sd-reason-line">사유: ${escapeHtml(d.reason)}</div>
              ${d.memo ? `<div class="sd-memo-line">💬 ${escapeHtml(d.memo)}</div>` : ''}
              <div class="sd-meta-line">지시: ${escapeHtml(d.issuer)} · ${escapeHtml(d.createdAt)}</div>
              ${resHtml}
              <div class="sd-actions">
                <button type="button" class="btn-xs" style="background:rgba(16,185,129,0.14); border-color:rgba(16,185,129,0.45); color:#6ee7b7;" onclick="jumpToRecommendedRackOnMap('${safeLoc}')">🗺️ 지도</button>
                <button type="button" class="btn-xs" style="background:rgba(56,189,248,0.14); border-color:rgba(56,189,248,0.45); color:#7dd3fc;" onclick="openAuditModalForCode('${safeLoc}')">🔎 실사열기</button>
                ${!d.done
                  ? `<button type="button" class="btn-xs" style="background:rgba(34,197,94,0.22); border-color:rgba(74,222,128,0.55); color:#bbf7d0; font-weight:900;" onclick="openSuspectCompleteModal('${safeId}')">✅ 확인완료</button>`
                  : `<button type="button" class="btn-xs" style="color:#fde68a; border-color:rgba(245,158,11,0.45);" onclick="toggleTeamNoteDone('${safeId}')">↩ 재오픈</button>`}
                <button type="button" class="btn-xs" style="flex:0.35; min-width:34px; color:#f87171; border-color:rgba(248,113,113,0.38);" onclick="deleteSuspectDispatch('${safeId}')">✕</button>
              </div>
            </div>
          `;
        }).join('');
      }

      if (typeof viewMode !== 'undefined' && viewMode === 'map' && typeof renderMapView === 'function') {
        try { renderMapView(); } catch (e) {}
      }
      if (typeof currentAuditLoc !== 'undefined' && currentAuditLoc && document.getElementById('auditModal') && document.getElementById('auditModal').classList.contains('open')) {
        renderAuditDispatchBanner(currentAuditLoc);
      }
    }

    function renderAuditDispatchBanner(locCode) {
      const box = document.getElementById('auditDispatchBanner');
      if (!box) return;
      const d = getActiveSuspectDispatchByLoc(locCode);
      if (!d) {
        box.style.display = 'none';
        box.innerHTML = '';
        return;
      }
      const safeId = d.id.replace(/'/g, "\\'");
      box.style.display = 'block';
      box.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-bottom:4px; flex-wrap:wrap;">
          <strong style="font-size:12.5px; color:#fca5a5;">🚨 팀원 확인 지시 랙 (${escapeHtml(d.assignee)})</strong>
          <button type="button" class="btn-xs" style="background:#16a34a; color:#fff; border-color:#4ade80; padding:4px 9px; font-weight:900;" onclick="openSuspectCompleteModal('${safeId}')">✅ 확인완료 보고</button>
        </div>
        <div style="font-size:12px; font-weight:800; color:#f8fafc;">사유: ${escapeHtml(d.reason)}</div>
        ${d.memo ? `<div style="font-size:11.5px; color:#fde68a; margin-top:2px;">💬 ${escapeHtml(d.memo)}</div>` : ''}
        <div style="font-size:10.5px; color:#cbd5e1; margin-top:3px;">지시: ${escapeHtml(d.issuer)} · ${escapeHtml(d.createdAt)}</div>
      `;
    }

    function renderSdAssigneeQuickChips() {
      const wrap = document.getElementById('sdAssigneeChips');
      if (!wrap) return;
      const names = new Set(['전체']);
      try {
        const saved = JSON.parse(localStorage.getItem('wms_recent_assignees_v1') || '[]');
        if (Array.isArray(saved)) saved.forEach(n => { if (n) names.add(n); });
      } catch (e) {}
      (teamNotesList || []).forEach(n => {
        if (n && n.worker && n.worker !== '현장작업자') names.add(String(n.worker).trim());
        if (n && n.doneBy && n.doneBy !== '현장작업자') names.add(String(n.doneBy).trim());
      });
      const list = Array.from(names).slice(0, 8);
      wrap.innerHTML = list.map(nm => {
        const safeNm = nm.replace(/'/g, "\\'");
        return `<span class="chip" onclick="document.getElementById('sdAssigneeInput').value='${safeNm}'">👤 ${escapeHtml(nm)}</span>`;
      }).join('');
    }

    function pickSdReasonChip(el, reasonTxt) {
      sdSelectedReason = reasonTxt;
      document.querySelectorAll('#sdReasonChips .chip').forEach(c => c.classList.remove('active'));
      if (el) el.classList.add('active');
    }

    function openSuspectDispatchModal(prefillLocs, prefillReason, prefillMemo) {
      isModalOpen = true;
      const locEl = document.getElementById('sdLocInput');
      const assEl = document.getElementById('sdAssigneeInput');
      const memoEl = document.getElementById('sdMemoInput');
      const prioEl = document.getElementById('sdPrioritySel');

      const locStr = Array.isArray(prefillLocs)
        ? prefillLocs.join(', ')
        : String(prefillLocs || '').trim().toUpperCase();
      if (locEl) locEl.value = locStr;
      if (assEl) assEl.value = '전체';
      if (memoEl) memoEl.value = String(prefillMemo || '');
      if (prioEl) prioEl.value = 'URGENT';

      sdSelectedReason = String(prefillReason || '실물 유무 확인');
      let matchedChip = false;
      document.querySelectorAll('#sdReasonChips .chip').forEach(c => {
        const hit = c.textContent.trim() === sdSelectedReason || sdSelectedReason.includes(c.textContent.trim());
        c.classList.toggle('active', hit);
        if (hit) matchedChip = true;
      });
      if (!matchedChip) {
        const first = document.querySelector('#sdReasonChips .chip');
        if (first) first.classList.add('active');
      }

      renderSdAssigneeQuickChips();
      document.getElementById('suspectDispatchModal').classList.add('open');
      setTimeout(() => {
        if (locEl && !locStr) locEl.focus();
        else if (memoEl) memoEl.focus();
      }, 60);
    }

    function closeSuspectDispatchModal() {
      document.getElementById('suspectDispatchModal').classList.remove('open');
      if (!hasAnyOpenModal()) {
        setTimeout(() => { if (!hasAnyOpenModal()) isModalOpen = false; }, 250);
      }
    }

    function dispatchSelectedRacks() {
      const codes = getCheckedCodes();
      if (!codes || codes.length === 0) {
        showToast('확인 지시할 로케이션을 먼저 선택해 주세요.');
        return;
      }
      openSuspectDispatchModal(codes, '실물 유무 확인', '');
    }

    async function submitSuspectDispatch() {
      const rawLocs = String((document.getElementById('sdLocInput') || {}).value || '').trim().toUpperCase();
      const tokens = rawLocs.split(/[\s,;\/]+/).map(s => s.trim()).filter(Boolean);
      if (tokens.length === 0) {
        showToast('대상 로케이션 코드를 1개 이상 입력해 주세요.');
        return;
      }
      const uniqueLocs = Array.from(new Set(tokens.map(t => {
        const att = (typeof attachFloorIfMissing === 'function') ? attachFloorIfMissing(t, selectedFloor) : { code: t };
        return att.code;
      })));
      if (uniqueLocs.length > 20) {
        showToast('한 번에 최대 20칸까지 일괄 지시할 수 있습니다.');
        return;
      }

      const assignee = String((document.getElementById('sdAssigneeInput') || {}).value || '').trim() || '전체';
      const prio = String((document.getElementById('sdPrioritySel') || {}).value || 'URGENT');
      const memo = String((document.getElementById('sdMemoInput') || {}).value || '').trim().replace(/\|/g, '/');
      const reason = String(sdSelectedReason || '실물 유무 확인').replace(/\|/g, '/');
      const issuer = String((document.getElementById('workerName') || {}).value || '').trim() || '관리자';
      const tag = (prio === 'URGENT') ? '긴급의심' : '의심랙';

      if (assignee && assignee !== '전체') {
        try {
          const prev = JSON.parse(localStorage.getItem('wms_recent_assignees_v1') || '[]');
          const next = [assignee].concat((Array.isArray(prev) ? prev : []).filter(x => x !== assignee)).slice(0, 6);
          localStorage.setItem('wms_recent_assignees_v1', JSON.stringify(next));
        } catch (e) {}
      }

      const now = new Date();
      const nowStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const baseTs = Date.now();
      const createdPayloads = [];

      uniqueLocs.forEach((loc, idx) => {
        const newId = `sd_${baseTs}_${idx}`;
        const text = `🚨[${loc}] 담당:${assignee} | 사유:${reason}${memo ? ` | 메모:${memo}` : ''}`;
        teamNotesList.unshift({ id: newId, createdAt: nowStr, tag, text, worker: issuer, done: false });
        createdPayloads.push({ action: 'saveInboundTeamNote', id: newId, tag, text, worker: issuer });
      });

      try { localStorage.setItem('wms_team_notes_cache_v1', JSON.stringify(teamNotesList)); } catch (e) {}
      suspectBoardCollapsed = false;
      const bodyEl = document.getElementById('suspectBoardBody');
      if (bodyEl) bodyEl.style.display = 'block';
      suspectBoardFilter = 'PENDING';
      document.querySelectorAll('#sdFilterBar .sd-f-btn').forEach(b => b.classList.toggle('active', b.dataset.sdf === 'PENDING'));

      closeSuspectDispatchModal();
      if (typeof clearAllSelection === 'function' && getCheckedCodes().length > 0) clearAllSelection();
      renderTeamBoard();
      showToast(`🚨 의심랙 ${uniqueLocs.length}건 확인 지시 등록 완료! (팀 공유중)`);

      for (let i = 0; i < createdPayloads.length; i++) {
        try {
          const res = await apiPost(createdPayloads[i]);
          if (res && res.success && Array.isArray(res.teamNotes)) {
            teamNotesList = res.teamNotes;
          }
        } catch (e) {}
      }
      try { localStorage.setItem('wms_team_notes_cache_v1', JSON.stringify(teamNotesList)); } catch (e) {}
      renderTeamBoard();
    }

    function pickSdResultOption(el, val) {
      sdSelectedResult = val;
      document.querySelectorAll('#sdResultChips .sd-res-btn').forEach(b => b.classList.remove('active'));
      if (el) el.classList.add('active');
    }

    function openSuspectCompleteModal(dispatchId) {
      const target = getParsedSuspectDispatches().find(d => d.id === dispatchId);
      if (!target) return;
      isModalOpen = true;
      sdCompletingDispatchId = dispatchId;
      sdSelectedResult = '실물 정상';

      const infoEl = document.getElementById('sdCompleteTargetInfo');
      if (infoEl) {
        infoEl.innerHTML = `
          <div style="font-size:14px; font-weight:900; color:#f8fafc; margin-bottom:2px;">📍 ${escapeHtml(target.loc)} <span style="font-size:11px; color:#7dd3fc;">(담당: ${escapeHtml(target.assignee)})</span></div>
          <div style="font-size:11.5px; color:#fde68a;">지시 사유: ${escapeHtml(target.reason)}${target.memo ? ` · ${escapeHtml(target.memo)}` : ''}</div>
        `;
      }
      const memoEl = document.getElementById('sdCompleteMemoInput');
      if (memoEl) memoEl.value = '';
      document.querySelectorAll('#sdResultChips .sd-res-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.res === '실물 정상');
      });
      document.getElementById('suspectCompleteModal').classList.add('open');
    }

    function closeSuspectCompleteModal() {
      document.getElementById('suspectCompleteModal').classList.remove('open');
      if (!hasAnyOpenModal()) {
        setTimeout(() => { if (!hasAnyOpenModal()) isModalOpen = false; }, 250);
      }
    }

    async function confirmSuspectDispatchComplete() {
      const dispatchId = sdCompletingDispatchId;
      if (!dispatchId) return;
      const worker = String((document.getElementById('workerName') || {}).value || '').trim() || '현장작업자';
      const resCode = String(sdSelectedResult || '실물 정상').replace(/\|/g, '/');
      const memo = String((document.getElementById('sdCompleteMemoInput') || {}).value || '').trim().replace(/\|/g, '/');

      const orig = teamNotesList.find(n => String(n.id) === String(dispatchId));
      if (orig) {
        orig.done = true;
        orig.doneBy = worker;
      }

      const now = new Date();
      const nowStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const resId = 'sr_' + Date.now();
      const resText = `[CHKRES:${dispatchId}] 결과:${resCode}${memo ? ` | 메모:${memo}` : ''}`;
      teamNotesList.unshift({ id: resId, createdAt: nowStr, tag: '확인결과', text: resText, worker, done: true, doneBy: worker });

      try { localStorage.setItem('wms_team_notes_cache_v1', JSON.stringify(teamNotesList)); } catch (e) {}
      closeSuspectCompleteModal();
      renderTeamBoard();
      showToast(`✅ 확인 완료 보고됨 (${resCode})`);

      try {
        await apiPost({ action: 'toggleInboundTeamNote', id: dispatchId, worker });
        const res = await apiPost({ action: 'saveInboundTeamNote', id: resId, tag: '확인결과', text: resText, worker });
        if (res && res.success && Array.isArray(res.teamNotes)) {
          teamNotesList = res.teamNotes;
          try { localStorage.setItem('wms_team_notes_cache_v1', JSON.stringify(teamNotesList)); } catch (e) {}
          renderTeamBoard();
        }
      } catch (e) {}
    }

    async function deleteSuspectDispatch(dispatchId) {
      if (!confirm('이 의심랙 확인 지시를 삭제할까요?')) return;
      const linkedResIds = (teamNotesList || [])
        .filter(n => isSuspectResultNote(n) && String(n.text || '').startsWith(`[CHKRES:${dispatchId}]`))
        .map(n => n.id);
      const delSet = new Set([dispatchId].concat(linkedResIds));
      teamNotesList = teamNotesList.filter(n => !delSet.has(n.id));
      try { localStorage.setItem('wms_team_notes_cache_v1', JSON.stringify(teamNotesList)); } catch (e) {}
      renderTeamBoard();
      delSet.forEach(id => {
        apiPost({ action: 'deleteInboundTeamNote', id }).catch(() => {});
      });
    }

    function copySuspectDispatchesKakao() {
      const pending = getParsedSuspectDispatches().filter(d => !d.done);
      if (pending.length === 0) {
        showToast('공유할 미확인 의심랙 지시가 없습니다.');
        return;
      }
      const lines = [
        `🚨 [의심랙 현장 확인 요청] 총 ${pending.length}건`,
        `──────────────────`
      ];
      pending.forEach((d, i) => {
        const mark = d.urgent ? '[긴급]' : '[확인]';
        lines.push(`${i + 1}. ${mark} ${d.loc} (담당: ${d.assignee})`);
        lines.push(`   • 사유: ${d.reason}${d.memo ? ` / ${d.memo}` : ''}`);
      });
      lines.push(`──────────────────`);
      lines.push(`※ 확인 후 앱 [의심랙 확인 지시]에서 '✅ 확인완료' 눌러주세요!`);
      copyToClipboard(lines.join('\n'), `💬 의심랙 확인 지시 ${pending.length}건 카톡 문구 복사 완료!`);
    }

    // ================= v32: 미처리 입고오류 추적함 + 수동 마감 백업 =================
    function collectAllUnresolvedInboundIssues() {
      const out = [];
      ibSessions.forEach(s => {
        (s.items || []).forEach(it => {
          const m = computeInboundItemMetrics(it);
          const proc = String(it.procStatus || '').trim();
          const needsFollowUp = (m.isIssue || (proc && proc !== '검수완료' && proc !== '미검수' && proc !== '처리완료')) && proc !== '처리완료';
          if (needsFollowUp) {
            out.push({ sess: s, item: it, metrics: m });
          }
        });
      });
      out.sort((a, b) => String(b.sess.date || '').localeCompare(String(a.sess.date || '')));
      return out;
    }

    function updateUnresolvedBadgeCount() {
      const list = collectAllUnresolvedInboundIssues();
      const btn = document.getElementById('btnIbUnresolvedOpen');
      if (btn) {
        btn.textContent = `🚨 미처리 (${list.length})`;
        btn.style.opacity = list.length > 0 ? '1' : '0.6';
      }
    }

    function openUnresolvedIssuesModal() {
      renderUnresolvedIssuesModal();
      document.getElementById('inboundUnresolvedModal').classList.add('open');
    }

    function closeUnresolvedIssuesModal() {
      document.getElementById('inboundUnresolvedModal').classList.remove('open');
    }

    function renderUnresolvedIssuesModal() {
      const box = document.getElementById('ibUnresolvedList');
      if (!box) return;
      const list = collectAllUnresolvedInboundIssues();
      updateUnresolvedBadgeCount();
      if (list.length === 0) {
        box.innerHTML = '<div class="card" style="text-align:center; padding:26px; color:#4ade80; font-weight:800;">✅ 현재 미처리된 입고오류가 없습니다!</div>';
        return;
      }
      box.innerHTML = list.map(entry => {
        const s = entry.sess;
        const it = entry.item;
        const m = entry.metrics;
        const safeSid = String(s.id).replace(/'/g, "\\'");
        const safeIid = String(it.id).replace(/'/g, "\\'");
        const photoCnt = (it.photos || []).length;
        return `
          <div class="ib-unresolved-card">
            <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:6px; margin-bottom:4px;">
              <div>
                <span class="badge badge-sync" style="margin-left:0;">${escapeHtml(s.date)}</span>
                <span class="badge badge-diff">${escapeHtml(m.judge)}</span>
                <span class="badge badge-res">${escapeHtml(it.procStatus || '미처리')}</span>
              </div>
              <span style="font-size:11px; color:#94a3b8; font-weight:700;">${escapeHtml(extractShortSlipTag(s))}</span>
            </div>
            <div style="font-size:13px; font-weight:900; color:#f8fafc; margin-bottom:2px;">[${escapeHtml(it.skuId)}] ${escapeHtml(it.skuName || '')}</div>
            <div style="font-size:11.5px; color:#94a3b8; margin-bottom:6px;">
              실입고 <b>${m.effectiveEa.toLocaleString()}EA</b> / ASN <b>${m.asnQty.toLocaleString()}EA</b>${m.dmgEa > 0 ? ` · 파손 <b style="color:#dc2626;">${m.dmgEa}EA</b>` : ''}${photoCnt > 0 ? ` · 📸 ${photoCnt}장` : ''}
              ${it.memo ? `<div style="margin-top:2px; color:#cbd5e1;">💬 ${escapeHtml(it.memo)}</div>` : ''}
            </div>
            <div class="row-flex" style="gap:6px;">
              <button type="button" class="btn-xs" style="flex:1; padding:7px; text-align:center;" onclick="jumpToUnresolvedInboundItem('${safeSid}', '${safeIid}')">🔍 상세 열기</button>
              <button type="button" class="btn-xs" style="flex:1; padding:7px; text-align:center; background:#16a34a; color:#fff; border-color:#16a34a;" onclick="markInboundIssueResolved('${safeSid}', '${safeIid}')">✅ 처리완료 마감</button>
            </div>
          </div>
        `;
      }).join('');
    }

    function jumpToUnresolvedInboundItem(sid, iid) {
      closeUnresolvedIssuesModal();
      ibSessionVisibility = 'ALL';
      ibActiveSessionId = sid;
      renderInboundModal();
      openInboundItemModal(iid);
    }

    async function markInboundIssueResolved(sid, iid) {
      const sess = ibSessions.find(x => x.id === sid);
      const item = sess && (sess.items || []).find(x => x.id === iid);
      const worker = document.getElementById('workerName').value.trim() || '현장작업자';
      if (item) {
        item.procStatus = '처리완료';
        item.updatedAt = Date.now();
        await InboundDB.saveSession(sess);
      }
      renderUnresolvedIssuesModal();
      renderInboundModal();
      showToast('✅ [처리완료] 마감 반영됨!');
      apiPost({ action: 'resolveInboundIssue', sessionId: sid, itemId: iid, procStatus: '처리완료', worker: worker }).catch(() => {});
    }

    async function runManualInboundBackup() {
      const sess = getActiveInboundSession();
      const targetDate = (sess && sess.date) || getTodayYmd();
      showToast(`⏳ ${targetDate} 마감 백업 저장 중...`);
      try {
        const res = await apiPost({ action: 'runInboundBackup', date: targetDate });
        if (res && res.success) {
          showToast(`💾 ${res.date} 마감 백업 완료! (${res.slips}전표 · ${res.items}품목 · 미처리 ${res.unresolved}건)`);
        } else {
          showToast(`⚠️ 마감 백업 실패: ${(res && res.message) || '입고검수.gs v32 배포 필요'}`);
        }
      } catch (e) {
        showToast('⚠️ 네트워크 오류로 마감 백업에 실패했습니다.');
      }
    }

    // ================= v32: 현장 사진 원터치 번호 마킹 (① ② ③ ④) =================
    let annotPhotoIdx = -1;
    let annotBaseImg = null;
    let annotMarkers = []; // [{ xRatio, yRatio }]

    function openPhotoAnnotateModal(idx) {
      const ph = ibEditPhotos[idx];
      if (!ph) return;
      const src = getIbPhotoSrc(ph);
      if (!src) {
        showToast('사진 데이터를 불러올 수 없습니다.');
        return;
      }
      annotPhotoIdx = idx;
      annotMarkers = [];
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        annotBaseImg = img;
        const cvs = document.getElementById('photoAnnotCanvas');
        const maxW = 1024;
        const scale = Math.min(1, maxW / img.width);
        cvs.width = Math.max(1, Math.round(img.width * scale));
        cvs.height = Math.max(1, Math.round(img.height * scale));
        redrawPhotoAnnotCanvas();
        document.getElementById('photoAnnotateModal').classList.add('open');
      };
      img.onerror = () => {
        showToast('드라이브 원본 사진은 보안 정책상 편집이 제한될 수 있습니다. 폰에서 새로 촬영·첨부한 사진에서 마킹해 주세요.');
      };
      img.src = src;
    }

    function closePhotoAnnotateModal() {
      document.getElementById('photoAnnotateModal').classList.remove('open');
      annotPhotoIdx = -1;
      annotBaseImg = null;
      annotMarkers = [];
    }

    function redrawPhotoAnnotCanvas() {
      const cvs = document.getElementById('photoAnnotCanvas');
      if (!cvs || !annotBaseImg) return;
      const ctx = cvs.getContext('2d');
      ctx.clearRect(0, 0, cvs.width, cvs.height);
      ctx.drawImage(annotBaseImg, 0, 0, cvs.width, cvs.height);

      const radius = Math.max(20, Math.round(Math.min(cvs.width, cvs.height) * 0.042));
      annotMarkers.forEach((m, i) => {
        const cx = m.xRatio * cvs.width;
        const cy = m.yRatio * cvs.height;
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fillStyle = '#dc2626';
        ctx.fill();
        ctx.lineWidth = Math.max(3, Math.round(radius * 0.14));
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.font = `900 ${Math.round(radius * 1.15)}px -apple-system, BlinkMacSystemFont, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(i + 1), cx, cy + 1);
        ctx.restore();
      });
    }

    function onPhotoAnnotCanvasClick(evt) {
      const cvs = document.getElementById('photoAnnotCanvas');
      if (!cvs || !annotBaseImg) return;
      const rect = cvs.getBoundingClientRect();
      const xRatio = Math.max(0, Math.min(1, (evt.clientX - rect.left) / rect.width));
      const yRatio = Math.max(0, Math.min(1, (evt.clientY - rect.top) / rect.height));
      annotMarkers.push({ xRatio, yRatio });
      playBeep(1500, 0.04);
      redrawPhotoAnnotCanvas();
    }

    function undoPhotoAnnotMarker() {
      if (annotMarkers.length === 0) return;
      annotMarkers.pop();
      redrawPhotoAnnotCanvas();
    }

    function clearPhotoAnnotMarkers() {
      annotMarkers = [];
      redrawPhotoAnnotCanvas();
    }

    function savePhotoAnnotResult() {
      if (annotPhotoIdx < 0 || !ibEditPhotos[annotPhotoIdx]) return;
      const cvs = document.getElementById('photoAnnotCanvas');
      try {
        const markedUrl = cvs.toDataURL('image/jpeg', 0.84);
        const ph = ibEditPhotos[annotPhotoIdx];
        ph.dataUrl = markedUrl;
        // 드라이브에 마킹본이 새로 업로드되도록 기존 url 초기화
        ph.url = '';
        ph.thumbUrl = '';
        ph.fileId = '';
        if (annotMarkers.length > 0 && (!ph.caption || ph.caption === '현장 확인')) {
          ph.caption = `번호마킹 (${annotMarkers.length}곳)`;
        }
        renderIbPhotosGrid();
        closePhotoAnnotateModal();
        showToast(`🔢 사진 번호 마킹(${annotMarkers.length}개) 적용 완료!`);
      } catch (e) {
        showToast('사진 저장 중 보안 오류가 발생했습니다. 폰에서 직접 촬영한 사진으로 시도해 주세요.');
      }
    }

    // ================= v32: 2분할 비교 사진 카드 (좌: 파손 / 우: 정상카톤 참고) =================
    function openPhotoCompareModal() {
      if (ibEditPhotos.length < 2) {
        showToast('2분할 비교 사진을 만들려면 먼저 사진을 2장 이상 첨부해 주세요.');
        return;
      }
      const leftSel = document.getElementById('cmpLeftSelect');
      const rightSel = document.getElementById('cmpRightSelect');
      const opts = ibEditPhotos.map((ph, i) =>
        `<option value="${i}">사진 #${i + 1}${ph.caption ? ' (' + escapeHtml(ph.caption) + ')' : ''}</option>`
      ).join('');
      leftSel.innerHTML = opts;
      rightSel.innerHTML = opts;
      leftSel.value = '0';
      rightSel.value = '1';
      updatePhotoComparePreview();
      document.getElementById('photoCompareModal').classList.add('open');
    }

    function closePhotoCompareModal() {
      document.getElementById('photoCompareModal').classList.remove('open');
    }

    function updatePhotoComparePreview() {
      const lIdx = Number(document.getElementById('cmpLeftSelect').value) || 0;
      const rIdx = Number(document.getElementById('cmpRightSelect').value) || 0;
      const lImg = document.getElementById('cmpLeftImg');
      const rImg = document.getElementById('cmpRightImg');
      if (lImg && ibEditPhotos[lIdx]) lImg.src = getIbPhotoSrc(ibEditPhotos[lIdx]);
      if (rImg && ibEditPhotos[rIdx]) rImg.src = getIbPhotoSrc(ibEditPhotos[rIdx]);
    }

    function loadImgPromise(src) {
      return new Promise((resolve, reject) => {
        const im = new Image();
        im.crossOrigin = 'anonymous';
        im.onload = () => resolve(im);
        im.onerror = reject;
        im.src = src;
      });
    }

    function drawImageCover(ctx, img, x, y, w, h) {
      const ir = img.width / img.height;
      const tr = w / h;
      let sx = 0, sy = 0, sw = img.width, sh = img.height;
      if (ir > tr) {
        sw = img.height * tr;
        sx = (img.width - sw) / 2;
      } else {
        sh = img.width / tr;
        sy = (img.height - sh) / 2;
      }
      ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
    }

    async function buildAndAppendComparePhoto() {
      const lIdx = Number(document.getElementById('cmpLeftSelect').value) || 0;
      const rIdx = Number(document.getElementById('cmpRightSelect').value) || 0;
      const lLbl = String(document.getElementById('cmpLeftLabel').value || '파손 / 이상').trim();
      const rLbl = String(document.getElementById('cmpRightLabel').value || '정상카톤 참고').trim();

      if (!ibEditPhotos[lIdx] || !ibEditPhotos[rIdx]) return;
      try {
        const [imgL, imgR] = await Promise.all([
          loadImgPromise(getIbPhotoSrc(ibEditPhotos[lIdx])),
          loadImgPromise(getIbPhotoSrc(ibEditPhotos[rIdx]))
        ]);

        const W = 1280, H = 720, hdrH = 54, gap = 6;
        const halfW = Math.floor((W - gap) / 2);
        const bodyH = H - hdrH;

        const cvs = document.createElement('canvas');
        cvs.width = W;
        cvs.height = H;
        const ctx = cvs.getContext('2d');

        ctx.fillStyle = '#0f172a';
        ctx.fillRect(0, 0, W, H);

        // 상단 좌/우 라벨 바
        ctx.fillStyle = '#b91c1c';
        ctx.fillRect(0, 0, halfW, hdrH);
        ctx.fillStyle = '#15803d';
        ctx.fillRect(halfW + gap, 0, halfW, hdrH);

        ctx.fillStyle = '#ffffff';
        ctx.font = '900 24px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(lLbl, halfW / 2, hdrH / 2, halfW - 20);
        ctx.fillText(rLbl, halfW + gap + halfW / 2, hdrH / 2, halfW - 20);

        drawImageCover(ctx, imgL, 0, hdrH, halfW, bodyH);
        drawImageCover(ctx, imgR, halfW + gap, hdrH, halfW, bodyH);

        // 중앙 흰색 구분선
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(halfW, 0, gap, H);

        // 하단 워터마크 바
        drawWatermarkOnCanvas(ctx, W, H, `${buildIbWatermarkLine()} | 비교사진`);

        const combinedUrl = cvs.toDataURL('image/jpeg', 0.84);
        const newEntry = {
          id: 'ph_cmp_' + Date.now(),
          dataUrl: combinedUrl,
          caption: `${lLbl} vs ${rLbl}`
        };

        if (ibEditPhotos.length >= 4) {
          if (confirm('사진이 이미 4장입니다. 마지막(4번째) 사진을 2분할 비교 사진으로 교체할까요?')) {
            ibEditPhotos[3] = newEntry;
          } else {
            return;
          }
        } else {
          ibEditPhotos.push(newEntry);
        }

        renderIbPhotosGrid();
        closePhotoCompareModal();
        showToast('🖼️ 2분할 비교 사진 합성 완료! 보고서에 바로 반영됩니다.');
      } catch (e) {
        showToast('⚠️ 비교 사진 합성 실패 (폰에서 직접 촬영·첨부한 사진으로 시도해 주세요)');
      }
    }

