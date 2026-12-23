// Module 03: Inventory List, Audit Modal, OCR/Search, History, 2D Rack Map & PWA Update (v42.2-20261223)
    // ================= 스크롤 및 통합 데이터 로드 =================
    function scrollToTop() {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    function updateScrollTopBtn() {
      const btn = document.getElementById('btnScrollTop');
      if (!btn) return;
      btn.classList.toggle('show', window.scrollY > 240);
    }
    window.addEventListener('scroll', updateScrollTopBtn, { passive: true });

    let lastListPollTs = 0;
    let lastAuditFetchTs = 0;
    let lastAuditSyncedPcMs = 0;
    const FULL_AUDIT_POLL_INTERVAL_MS = 120000; // 동료 실사 내역 전체 동기화 주기: 2분 (PC 갱신 감지 시 즉시)

    async function loadList(silent) {
      if (!GAS_API_URL) return;
      const reqFloor = selectedFloor;
      const syncEl = document.getElementById('auditSyncInfo');
      if (!silent && auditSysRows.length === 0 && syncEl) {
        syncEl.textContent = '동기화 중...';
      }

      try {
        const prevDoneLocs = new Set();
        auditResultsMap.forEach(v => { if (v && v.loc) prevDoneLocs.add(v.loc); });

        const [listRes, auditRes] = await Promise.all([
          fetch(`${GAS_API_URL}?action=list&floor=${encodeURIComponent(reqFloor)}&t=${Date.now()}`),
          fetch(`${GAS_API_URL}?action=auditData&floor=${encodeURIComponent(reqFloor)}&t=${Date.now()}`)
        ]);
        const json = await listRes.json();
        const auditJson = await auditRes.json().catch(() => null);
        if (reqFloor !== selectedFloor) return;

        lastListPollTs = Date.now();

        if (Array.isArray(json.allocRows)) {
          hydrateAllocRows(json.allocRows);
        } else if (auditJson && Array.isArray(auditJson.allocRows)) {
          hydrateAllocRows(auditJson.allocRows);
        }

        const newlyCompletedLocs = new Set();
        if (auditJson && auditJson.success && Array.isArray(auditJson.sysRows)) {
          if (Array.isArray(auditJson.masterEmpty)) {
            wmsMasterEmptyByFloor[reqFloor] = auditJson.masterEmpty;
          }
          if (auditJson.locDates && typeof auditJson.locDates === 'object') locPutawayDateMap = auditJson.locDates;
          if (auditJson.locLastAct && typeof auditJson.locLastAct === 'object') locLastActMap = auditJson.locLastAct;
          if (Array.isArray(auditJson.exclusions)) hydrateExclusionsList(auditJson.exclusions);
          if (auditJson.islandEmpties && typeof auditJson.islandEmpties === 'object') wmsIslandEmptiesMap = auditJson.islandEmpties;
          if (Array.isArray(auditJson.putaways)) putawayTrackRows = hydratePutawayRows(auditJson.putaways);
          auditSysRows = hydrateAuditSysRows(auditJson.sysRows, reqFloor);
          auditResultsMap = new Map();
          (auditJson.results || []).forEach(item => {
            if (item && item.rowKey) {
              if (item.judge === '삭제') return;
              const rkStr = String(item.rowKey);
              if (!item.isExtra && (rkStr.includes('|EXTRA|') || item.type === '1층실사' || item.type === '전산외발견' || item.judge === '전산외' || item.judge === '실사완료')) {
                item.isExtra = true;
              }
              auditResultsMap.set(rkStr, item);
              if (silent && item.loc && !prevDoneLocs.has(item.loc)) {
                newlyCompletedLocs.add(item.loc);
              }
            }
          });
          buildAuditLookupIndexes();
          auditLoadedFloor = reqFloor;
          lastAuditFetchTs = Date.now();
          if (pcSyncMeta && pcSyncMeta.syncMs) lastAuditSyncedPcMs = pcSyncMeta.syncMs;
          AuditCacheDB.save(reqFloor, auditJson.sysRows, auditJson.results || [], locPutawayDateMap, auditJson.putaways || [], locLastActMap, wmsExclusionsRaw, wmsIslandEmptiesMap);
          if (syncEl) syncEl.textContent = `📦 전산재고 ${auditSysRows.length.toLocaleString()}행 · v42.2 AllocHoldSep`;
        }

        serverData = (json.success && Array.isArray(json.data)) ? json.data : [];
        serverFloorCounts = (json.success && json.counts) ? json.counts : null;
        rebuildMergedData();
        renderPcSyncBadge();

        if (silent && newlyCompletedLocs.size > 0) {
          showToast(`🔄 동료 실사 내역 +${newlyCompletedLocs.size}칸 반영됨`);
        }
      } catch (err) {
        if (reqFloor === selectedFloor) {
          if (auditSysRows.length > 0 && syncEl) {
            syncEl.textContent = `📴 오프라인 캐시 (${auditSysRows.length.toLocaleString()}건)`;
          } else if (allData.length === 0) {
            if (syncEl) syncEl.textContent = '연결 실패';
            document.getElementById('locListContainer').innerHTML =
              `<div class="card" style="text-align:center; color:#dc2626;">목록을 불러오지 못했습니다. 네트워크를 확인한 뒤 새로고침을 눌러주세요.</div>`;
          }
        }
      }
    }

    // 경량 백그라운드 폴링: 가벼운 action=list만 먼저 확인하고, PC가 새로 동기화했거나 2분이 지났을 때만 전체 전산재고 수신
    async function loadListLight() {
      if (!GAS_API_URL) return;
      const reqFloor = selectedFloor;
      try {
        const res = await fetch(`${GAS_API_URL}?action=list&floor=${encodeURIComponent(reqFloor)}&t=${Date.now()}`);
        const json = await res.json();
        if (reqFloor !== selectedFloor || !json || !json.success) return;

        lastListPollTs = Date.now();
        const prevPcMs = (pcSyncMeta && pcSyncMeta.syncMs) ? pcSyncMeta.syncMs : 0;
        if (Array.isArray(json.allocRows)) {
          hydrateAllocRows(json.allocRows);
        }
        serverData = Array.isArray(json.data) ? json.data : [];
        serverFloorCounts = json.counts || null;

        const newPcMs = (pcSyncMeta && pcSyncMeta.syncMs) ? pcSyncMeta.syncMs : 0;
        const pcJustUpdated = (newPcMs > 0 && newPcMs !== lastAuditSyncedPcMs);
        const auditDue = (Date.now() - lastAuditFetchTs) >= FULL_AUDIT_POLL_INTERVAL_MS;

        if (pcJustUpdated || auditDue || auditSysRows.length === 0) {
          await loadList(true);
          if (pcJustUpdated && prevPcMs > 0) {
            showToast(`🔄 PC 최신 재고·할당 반영 완료 (${formatShortHHMM(pcSyncMeta.syncStr, newPcMs)})`);
          }
        } else {
          rebuildMergedData();
          renderPcSyncBadge();
        }
      } catch (e) {
        renderPcSyncBadge();
      }
    }

    // 호환용 alias (엑셀 업로드 후 호출 등)
    async function loadAuditData(forceRefresh) {
      return loadList(false);
    }

    function toggleZonePanel() {
      zonePanelOpen = !zonePanelOpen;
      document.getElementById('zonePanelBody').classList.toggle('collapsed', !zonePanelOpen);
      const btn = document.getElementById('btnToggleZonePanel');
      btn.textContent = zonePanelOpen ? '접기 ▲' : '구역 선택 ▼';
      btn.classList.toggle('active', zonePanelOpen);
    }

    function toggleMultiZoneMode(checked) {
      multiZoneMode = checked;
      if (!multiZoneMode && selectedZones.size > 1) {
        const first = Array.from(selectedZones)[0];
        selectedZones = new Set([first]);
      }
      listRenderLimit = 120;
      document.getElementById('chkAll').checked = false;
      renderZonePanel();
      renderList();
    }

    function toggleOnlyNonEmpty(checked) {
      onlyNonEmptyZones = checked;
      renderZonePanel();
    }

    function setZoneRange(rangeKey) {
      zoneRange = rangeKey;
      renderZonePanel();
    }

    function clearZoneFilter() {
      selectedZones.clear();
      listRenderLimit = 120;
      document.getElementById('chkAll').checked = false;
      renderZonePanel();
      renderList();
    }

    function onZoneClick(zoneCode) {
      if (multiZoneMode) {
        if (selectedZones.has(zoneCode)) {
          selectedZones.delete(zoneCode);
        } else {
          selectedZones.add(zoneCode);
        }
      } else {
        if (selectedZones.size === 1 && selectedZones.has(zoneCode)) {
          selectedZones.clear();
        } else {
          selectedZones = new Set([zoneCode]);
        }
      }
      if (selectedZones.size > 0) {
        activeMapZone = zoneCode;
      }
      listRenderLimit = 120;
      document.getElementById('chkAll').checked = false;
      renderZonePanel();
      renderList();
    }

    function setStatusFilter(st) {
      statusFilter = st;
      listRenderLimit = 120;
      document.querySelectorAll('#unifiedFilterSeg .f-chip-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.st === st);
      });
      syncStatBoxHighlight();
      document.getElementById('chkAll').checked = false;
      renderZonePanel();
      renderList();
    }

    function setSearchQuery(val) {
      searchQuery = String(val || '').trim().toUpperCase();
      listRenderLimit = 120;
      document.getElementById('chkAll').checked = false;
      renderMainSkuQuickBox();
      renderList();
    }

    function getEffectiveListStatus(item) {
      if (item.status === '선점중') return '선점중';
      const upperCode = String(item.code || '').toUpperCase();
      const sysInfo = auditSysByLocMap.get(upperCode);
      const sysQty = sysInfo ? (Number(sysInfo.totalQty) || 0) : (Number(item.sysQty) || 0);
      const sysHoldQty = sysInfo ? (Number(sysInfo.holdQty) || 0) : (Number(item.holdQty) || 0);
      const isAlloc = item.status === '할당' || !!item.allocInfo || wmsAllocByLocMap.has(upperCode) || sysHoldQty > 0;
      if (isAlloc) return '할당';
      if (sysQty > 0) return '재고있음';
      return '빈자리';
    }

    function matchesTierFilter(item) {
      if (selectedTiers.size === 0) return true;
      const lv = normalizeTier(item.level);
      return selectedTiers.has(lv);
    }

    function renderTierFilterBar() {
      const bar = document.getElementById('tierFilterBar');
      if (!bar) return;
      const cfg = FLOOR_CONFIG[selectedFloor] || FLOOR_CONFIG['3F'];
      const tiers = (cfg && Array.isArray(cfg.tiers)) ? cfg.tiers : ['01','02','03','04','05','06','07'];
      const isAll = (selectedTiers.size === 0);
      const isLow = (selectedTiers.size === 2 && selectedTiers.has('01') && selectedTiers.has('02'));

      const htmlParts = [
        `<button type="button" class="tier-chip-btn ${isAll ? 'active' : ''}" onclick="clearTierFilter()">전체 단</button>`,
        `<button type="button" class="tier-chip-btn low-btn ${isLow ? 'active' : ''}" onclick="toggleLowTiers()">저단(1~2)</button>`
      ];
      tiers.forEach(t => {
        const on = selectedTiers.has(t);
        htmlParts.push(`<button type="button" class="tier-chip-btn ${on ? 'active' : ''}" onclick="toggleTierFilter('${t}')">${t}단</button>`);
      });
      bar.innerHTML = htmlParts.join('');
    }

    function clearTierFilter() {
      selectedTiers.clear();
      listRenderLimit = 120;
      const chkAllEl = document.getElementById('chkAll');
      if (chkAllEl) chkAllEl.checked = false;
      renderTierFilterBar();
      renderZonePanel();
      renderList();
    }

    function toggleLowTiers() {
      const isAlreadyLow = (selectedTiers.size === 2 && selectedTiers.has('01') && selectedTiers.has('02'));
      selectedTiers.clear();
      if (!isAlreadyLow) {
        selectedTiers.add('01');
        selectedTiers.add('02');
      }
      listRenderLimit = 120;
      const chkAllEl = document.getElementById('chkAll');
      if (chkAllEl) chkAllEl.checked = false;
      renderTierFilterBar();
      renderZonePanel();
      renderList();
    }

    function toggleTierFilter(t) {
      if (selectedTiers.has(t)) selectedTiers.delete(t);
      else selectedTiers.add(t);
      listRenderLimit = 120;
      const chkAllEl = document.getElementById('chkAll');
      if (chkAllEl) chkAllEl.checked = false;
      renderTierFilterBar();
      renderZonePanel();
      renderList();
    }

    function matchesUnifiedStatusFilter(item) {
      if (statusFilter === 'ALL') return true;
      const upperCode = String(item.code || '').toUpperCase();
      if (statusFilter === 'HOLD') {
        const sysInfo = auditSysByLocMap.get(upperCode);
        return !!(sysInfo && sysInfo.hasHoldStatus);
      }
      if (statusFilter === 'EXPIRING') {
        const sysInfo = auditSysByLocMap.get(upperCode);
        return !!(sysInfo && sysInfo.isExpiringSoon);
      }
      if (statusFilter === 'TODO') {
        const aInfo = auditStateByLocMap.get(upperCode);
        return !!(aInfo && aInfo.state === 'TODO');
      }
      if (statusFilter === 'DIFF') {
        const aInfo = auditStateByLocMap.get(upperCode);
        return !!(aInfo && (aInfo.state === 'DIFF' || aInfo.state === 'EXTRA'));
      }
      if (statusFilter === 'RECHECK') {
        const aInfo = auditStateByLocMap.get(upperCode);
        return !!(aInfo && aInfo.needsRecheck);
      }
      if (statusFilter === 'MATCH') {
        const aInfo = auditStateByLocMap.get(upperCode);
        return !!(aInfo && aInfo.state === 'MATCH');
      }
      return getEffectiveListStatus(item) === statusFilter;
    }

    function buildZoneCounts() {
      const counts = new Map();
      const cfg = FLOOR_CONFIG[selectedFloor];
      if (cfg && Array.isArray(cfg.defaultZones)) {
        cfg.defaultZones.forEach(z => counts.set(z, 0));
      }
      allData.forEach(item => {
        if (!matchesUnifiedStatusFilter(item)) return;
        if (!matchesTierFilter(item)) return;
        const z = item.gLineNorm || normalizeZone(item.gLine);
        if (!z) return;
        counts.set(z, (counts.get(z) || 0) + 1);
      });
      return counts;
    }

    function renderZonePanel() {
      const cfg = FLOOR_CONFIG[selectedFloor];
      const counts = buildZoneCounts();
      const summaryEl = document.getElementById('zoneSummaryBadge');
      const resetBtn = document.getElementById('btnResetZone');

      let totalForFilter = 0;
      counts.forEach(v => { totalForFilter += v; });

      if (selectedZones.size === 0) {
        summaryEl.textContent = `전체 (${totalForFilter.toLocaleString()}건)`;
        resetBtn.style.display = 'none';
      } else {
        const sortedSel = Array.from(selectedZones).sort(compareZoneCodes);
        const label = sortedSel.length <= 3
          ? sortedSel.join(', ')
          : `${sortedSel.slice(0, 2).join(', ')} 외 ${sortedSel.length - 2}개`;
        let sumCnt = 0;
        sortedSel.forEach(z => { sumCnt += (counts.get(z) || 0); });
        summaryEl.textContent = `${label} (${sumCnt.toLocaleString()}건)`;
        resetBtn.style.display = 'inline-block';
      }

      const rangeBar = document.getElementById('zoneRangeTabs');
      const ranges = (cfg && cfg.ranges && cfg.ranges.length > 1) ? cfg.ranges : [];
      if (ranges.length > 1) {
        rangeBar.style.display = 'grid';
        rangeBar.style.gridTemplateColumns = `repeat(${ranges.length}, 1fr)`;
        if (!ranges.some(r => r.key === zoneRange)) zoneRange = 'ALL';
        rangeBar.innerHTML = ranges.map(r =>
          `<button type="button" class="range-tab ${r.key === zoneRange ? 'active' : ''}" onclick="setZoneRange('${r.key}')">${r.label}</button>`
        ).join('');
      } else {
        rangeBar.style.display = 'none';
        zoneRange = 'ALL';
      }

      const activeRangeObj = ranges.find(r => r.key === zoneRange);
      const zoneKeys = Array.from(counts.keys()).sort(compareZoneCodes);

      const visibleZones = zoneKeys.filter(z => {
        if (activeRangeObj && typeof activeRangeObj.test === 'function' && !activeRangeObj.test(z)) {
          return false;
        }
        if (onlyNonEmptyZones && (counts.get(z) || 0) === 0 && !selectedZones.has(z)) {
          return false;
        }
        return true;
      });

      const grid = document.getElementById('zoneGrid');
      if (visibleZones.length === 0) {
        const emptyMsg = (selectedFloor === '2F' && allData.length === 0)
          ? '2층 로케이션을 스캔하면 구역 버튼이 자동으로 생성됩니다.'
          : '해당 구간에 조건에 맞는 로케이션이 없습니다.';
        grid.innerHTML = `<div style="grid-column:1/-1; text-align:center; padding:12px; font-size:12px; color:#94a3b8;">${emptyMsg}</div>`;
        return;
      }

      grid.innerHTML = visibleZones.map(z => {
        const cnt = counts.get(z) || 0;
        const isSel = selectedZones.has(z);
        const zeroCls = (cnt === 0 && !isSel) ? ' zero' : '';
        const selCls = isSel ? ' selected' : '';
        const safeZ = z.replace(/'/g, "\\'");
        return `
          <button type="button" class="zone-btn${zeroCls}${selCls}" onclick="onZoneClick('${safeZ}')">
            <span class="z-name">${z}</span>
            <span class="z-cnt">${cnt}</span>
          </button>
        `;
      }).join('');
    }

    function getFilteredData() {
      return allData.filter(item => {
        if (selectedZones.size > 0) {
          const z = item.gLineNorm || normalizeZone(item.gLine);
          if (!selectedZones.has(z)) return false;
        }
        if (!matchesUnifiedStatusFilter(item)) return false;
        if (!matchesTierFilter(item)) return false;
        if (searchQuery) {
          const upperCode = String(item.code || '').toUpperCase();
          const alloc = item.allocInfo || wmsAllocByLocMap.get(upperCode);
          const allocTxt = alloc ? `${alloc.reason || ''} ${alloc.skuId || ''} ${alloc.skuName || ''} ${alloc.toLoc || ''} ${alloc.palletId || ''}` : '';
          const sysInfo = auditSysByLocMap.get(upperCode);
          const sysAllBlob = (sysInfo && Array.isArray(sysInfo.searchParts)) ? sysInfo.searchParts.join(' ') : '';
          const sysTxt = sysInfo ? `${sysAllBlob} ${sysInfo.firstSkuName || ''} ${sysInfo.holdStatusLabel || ''} ${sysInfo.minExpYmd || ''}` : '';
          const aInfo = auditStateByLocMap.get(upperCode);
          const auditTxt = aInfo
            ? `${aInfo.extraSearchBlob || ''} ${aInfo.worker || ''} ${aInfo.secondWorker || ''}`
            : '';
          const hay = `${item.code} ${item.worker} ${item.memo} ${allocTxt} ${sysTxt} ${auditTxt}`.toUpperCase();
          if (!hay.includes(searchQuery)) {
            const qn = normalizeSearchSep(searchQuery);
            if (!(qn.length >= 3 && normalizeSearchSep(sysTxt + ' ' + allocTxt + ' ' + auditTxt).includes(qn))) {
              return false;
            }
          }
        }
        return true;
      });
    }

    function loadMoreListItems() {
      listRenderLimit += 120;
      renderList();
    }

    function renderList() {
      const prevChecked = new Set(getCheckedCodes());
      const container = document.getElementById('locListContainer');
      const filtered = getFilteredData();

      document.getElementById('listCountText').textContent = `표시 ${filtered.length.toLocaleString()}건 / ${selectedFloor} ${allData.length.toLocaleString()}건`;

      if (viewMode === 'map') {
        render2DRackMap();
        updateSelectionUI();
        return;
      }

      if (filtered.length === 0) {
        const msg = allData.length === 0
          ? `${FLOOR_CONFIG[selectedFloor].name}(${selectedFloor})에 등록된 로케이션 데이터가 없습니다.`
          : '선택한 구역·조건에 해당하는 로케이션이 없습니다.';
        container.innerHTML = `<div class="card" style="text-align:center; padding:30px; color:#94a3b8;">${msg}</div>`;
        updateSelectionUI();
        return;
      }

      const shown = filtered.slice(0, listRenderLimit);
      const moreCount = filtered.length - shown.length;

      let html = shown.map(item => {
        const upperCode = String(item.code || '').toUpperCase();
        const isRes = item.status === '선점중';
        const sysInfo = auditSysByLocMap.get(upperCode);
        const sysQty = sysInfo ? (Number(sysInfo.totalQty) || 0) : (Number(item.sysQty) || 0);
        const hasSysStock = sysQty > 0;
        const sysHoldQty = sysInfo ? (Number(sysInfo.holdQty) || 0) : (Number(item.holdQty) || 0);
        const alloc = item.allocInfo || wmsAllocByLocMap.get(upperCode) || null;
        const isAlloc = !isRes && (item.status === '할당' || !!alloc || sysHoldQty > 0);
        const effectiveStatus = isRes ? '선점중' : (isAlloc ? '할당' : (hasSysStock ? '재고있음' : '빈자리'));
        const isEmptyLoc = effectiveStatus === '빈자리';
        const isChk = prevChecked.has(item.code);

        const aInfo = auditStateByLocMap.get(upperCode);
        let auditBadgeHtml = '';
        let auditStateCls = '';
        if (aInfo && aInfo.state === 'MATCH') {
          auditBadgeHtml = aInfo.hasSecondConfirmed
            ? '<span class="badge badge-ok">✓ 일치</span><span class="badge badge-recheck-done">✓ 2차확정</span>'
            : '<span class="badge badge-ok">✓ 일치</span>';
          auditStateCls = ' st-match';
        } else if (aInfo && aInfo.state === 'DIFF') {
          auditBadgeHtml = aInfo.hasSecondConfirmed
            ? '<span class="badge badge-diff">⚠️ 오차</span><span class="badge badge-recheck-done">✓ 2차확정</span>'
            : '<span class="badge badge-diff">⚠️ 오차(2차대기)</span>';
          auditStateCls = ' st-diff';
        } else if (aInfo && aInfo.state === 'EXTRA') {
          auditBadgeHtml = aInfo.hasSecondConfirmed
            ? '<span class="badge badge-extra">➕ 전산외</span><span class="badge badge-recheck-done">✓ 2차확정</span>'
            : '<span class="badge badge-extra">➕ 전산외(2차대기)</span>';
          auditStateCls = ' st-extra';
        }

        const resElapsedMs = (isRes && item.timestamp > 0) ? (Date.now() - item.timestamp) : 0;
        const isStaleRes = isRes && resElapsedMs >= STALE_RESERVE_MS;
        const staleResBadge = isStaleRes
          ? `<span class="badge badge-res-stale">⏳ 장기선점 ${Math.floor(resElapsedMs / 3600000)}시간+</span>`
          : '';
        const pendingClass = item.isPending ? ' pending-item' : '';
        const checkedClass = isChk ? ' checked' : '';
        const cardStateCls = isRes ? (isStaleRes ? 'reserved res-stale' : 'reserved') : (isAlloc ? 'allocated' : '');
        const borderStyle = (!auditStateCls && !isEmptyLoc && !isRes && !isAlloc) ? 'border-left-color:#0284c7;' : '';
        const pendingBadge = item.isPending ? '<span class="badge badge-sync">저장중</span>' : '';

        const sysStockBadge = hasSysStock
          ? `<span class="badge badge-stock">📦 ${sysQty.toLocaleString()}EA</span>`
          : '';
        const holdStatusBadge = (sysInfo && sysInfo.hasHoldStatus)
          ? `<span class="badge badge-hold">⚠️ ${escapeHtml(sysInfo.holdStatusLabel || '보류')}</span>`
          : '';
        let expBadge = '';
        if (sysInfo && sysInfo.isExpiringSoon) {
          expBadge = sysInfo.isExpired
            ? `<span class="badge badge-exp-over">⛔ 만료 ${escapeHtml(sysInfo.minExpYmd)}</span>`
            : `<span class="badge badge-exp-soon">⏰ D-${sysInfo.minDaysToExp}</span>`;
        }

        let allocDetailBadge = '';
        if (alloc) {
          const qtyTxt = alloc.qty > 0 ? ` ${alloc.qty.toLocaleString()}EA` : '';
          const toTxt = alloc.toLoc ? ` → ${escapeHtml(alloc.toLoc)}` : '';
          allocDetailBadge = `<span class="badge badge-alloc">🔒 할당${qtyTxt}${toTxt}</span>`;
        } else if (sysHoldQty > 0) {
          allocDetailBadge = `<span class="badge badge-alloc">🔒 비가용 ${sysHoldQty.toLocaleString()}EA</span>`;
        }

        const statusBadgeCls = isRes ? 'badge-res' : (isAlloc ? 'badge-alloc' : (hasSysStock ? 'badge-stock' : 'badge-empty'));
        const statusLabel = isAlloc ? '🔒 할당' : effectiveStatus;
        const safeCode = String(item.code || '').replace(/'/g, "\\'");

        let descLine = '재고 없음 (빈 로케이션)';
        if (alloc) {
          const skuPart = alloc.skuId ? `[${escapeHtml(alloc.skuId)}] ${escapeHtml(alloc.skuName || '')}` : escapeHtml(alloc.skuName || '');
          const rsnPart = alloc.reason ? ` · <strong>${escapeHtml(alloc.reason)}</strong>` : '';
          descLine = `${skuPart}${rsnPart}`;
        } else if (aInfo && aInfo.firstSys) {
          const extraCnt = aInfo.sysCount > 1 ? ` 외 ${aInfo.sysCount - 1}` : '';
          descLine = `[${escapeHtml(aInfo.firstSys.skuId)}] ${escapeHtml(aInfo.firstSys.skuName)}${extraCnt}`;
        } else if (aInfo && aInfo.firstExtra) {
          descLine = `[전산외] ${escapeHtml(aInfo.firstExtra.skuId || aInfo.firstExtra.skuName)}`;
        } else if (sysInfo && sysInfo.firstSkuName) {
          descLine = `${escapeHtml(sysInfo.firstSkuName)}${sysInfo.skuCount > 1 ? ' 외 ' + (sysInfo.skuCount - 1) : ''}`;
        } else if (item.skuSummary) {
          descLine = escapeHtml(item.skuSummary);
        }

        let auditSubLine = '';
        if (aInfo && aInfo.state !== 'TODO') {
          const wTxt = aInfo.worker ? `👤 ${escapeHtml(aInfo.worker)} · ` : '';
          auditSubLine = `<div class="loc-meta" style="color:#5eead4; font-weight:700;">${wTxt}전산 ${aInfo.sysQty.toLocaleString()} → 실사 ${aInfo.actQty.toLocaleString()} EA</div>`;
        }

        const metaExtra = item.memo ? ` · <strong>${escapeHtml(item.memo)}</strong>` : (item.timestamp ? ` · ${timeAgo(item.timestamp)}` : '');
        const dotCls = auditStateCls.includes('diff') ? 'diff' : (isRes ? 'res' : (isAlloc ? 'alloc' : (hasSysStock ? 'stock' : 'empty')));
        const stockBorderCls = (!auditStateCls && !isEmptyLoc && !isRes && !isAlloc) ? ' st-stock-card' : '';
        const rightQtyHtml = hasSysStock
          ? `<span class="v40-qty-txt has-qty">${sysQty.toLocaleString()} EA</span>`
          : `<span class="v40-qty-txt is-empty">${isRes ? '선점중' : 'EMPTY'}</span>`;
        const extraTagsHtml = [
          (isRes || isAlloc) ? `<span class="badge ${statusBadgeCls}">${statusLabel}</span>` : '',
          auditBadgeHtml, staleResBadge, holdStatusBadge, expBadge, allocDetailBadge, pendingBadge
        ].filter(Boolean).join('');
        return `
          <div class="loc-item unified-card ${cardStateCls}${auditStateCls}${stockBorderCls}${pendingClass}${checkedClass}">
            <div class="chk-hit-area" onclick="toggleCardCheckbox(this, event)">
              <input type="checkbox" class="loc-chk item-chk" value="${escapeHtml(item.code)}" ${isChk ? 'checked' : ''} onchange="onItemChkChange(this)">
            </div>
            <div class="card-body-area" onclick="openAuditModalForCode('${safeCode}')">
              <div class="v40-card-top">
                <div class="v40-card-code-grp">
                  <span class="v40-dot ${dotCls}"></span>
                  <span class="v40-code-txt">${escapeHtml(item.code)}</span>
                </div>
                ${rightQtyHtml}
              </div>
              <div class="v40-card-desc">${descLine}${metaExtra}</div>
              ${extraTagsHtml ? `<div class="v40-card-tags">${extraTagsHtml}</div>` : ''}
              ${auditSubLine}
            </div>
          </div>
        `;
      }).join('');

      if (moreCount > 0) {
        html += `<button type="button" class="btn-load-more" onclick="loadMoreListItems()">▼ 더 보기 (남은 ${moreCount.toLocaleString()}건 · 구역 선택 시 전체 즉시 표시)</button>`;
      }

      container.innerHTML = html;
      updateSelectionUI();
    }

    function toggleCardCheckbox(hitEl, evt) {
      if (evt && evt.target && evt.target.classList.contains('item-chk')) return;
      const chk = hitEl.querySelector('.item-chk');
      if (!chk) return;
      chk.checked = !chk.checked;
      const cardEl = hitEl.closest('.loc-item');
      if (cardEl) cardEl.classList.toggle('checked', chk.checked);
      updateSelectionUI();
    }

    function onItemChkChange(chkEl) {
      const cardEl = chkEl.closest('.loc-item');
      if (cardEl) cardEl.classList.toggle('checked', chkEl.checked);
      updateSelectionUI();
    }

    function toggleAllChk(checked) {
      document.querySelectorAll('.item-chk').forEach(c => {
        c.checked = checked;
        const cardEl = c.closest('.loc-item');
        if (cardEl) cardEl.classList.toggle('checked', checked);
      });
      updateSelectionUI();
    }

    function clearAllSelection() {
      mapSelectedCodes.clear();
      toggleAllChk(false);
      if (viewMode === 'map') render2DRackMap();
    }

    function getCheckedCodes() {
      if (viewMode === 'map') {
        return Array.from(mapSelectedCodes);
      }
      return [...document.querySelectorAll('.item-chk:checked')].map(c => c.value);
    }

    function updateSelectionUI() {
      const checkedCodes = getCheckedCodes();
      const checkedCount = checkedCodes.length;

      if (viewMode !== 'map') {
        const allChks = [...document.querySelectorAll('.item-chk')];
        const chkAllEl = document.getElementById('chkAll');
        if (chkAllEl) {
          chkAllEl.checked = (allChks.length > 0 && checkedCount === allChks.length);
          chkAllEl.indeterminate = (checkedCount > 0 && checkedCount < allChks.length);
        }
      }

      const strip = document.getElementById('selStatusStrip');
      const statusTxt = document.getElementById('selStatusText');
      const defBar = document.getElementById('bottomToolbarDefault');
      const selBar = document.getElementById('bottomToolbarSelected');
      const copyBtn = document.getElementById('btnCopySel');

      if (strip && statusTxt && defBar && selBar) {
        const barElV40 = document.getElementById('bottomActionBar');
        if (barElV40) barElV40.classList.toggle('v40-sel-open', checkedCount > 0);
        if (checkedCount > 0) {
          strip.classList.add('has-sel');
          statusTxt.textContent = `✅ ${checkedCount}건 선택됨 (선점 · 입고완료 · 복사)`;
          if (copyBtn) copyBtn.textContent = `📋 선택 복사 (${checkedCount})`;
          const resBtn = document.getElementById('btnReserveSel');
          if (resBtn) {
            const allReserved = checkedCodes.length > 0 && checkedCodes.every(c => {
              const found = allData.find(d => d.code === c);
              return found && found.status === '선점중';
            });
            if (allReserved) {
              resBtn.textContent = '🔓 선점해제';
              resBtn.setAttribute('onclick', "batchUpdate('빈자리')");
            } else {
              resBtn.textContent = '🏷️ 선점';
              resBtn.setAttribute('onclick', "batchUpdate('선점중')");
            }
          }
          defBar.style.display = 'none';
          selBar.style.display = 'flex';
        } else {
          strip.classList.remove('has-sel');
          statusTxt.textContent = viewMode === 'map'
            ? (mapSelectMode ? '2D 지도 다중선택 ON: 칸을 톡톡 눌러 선택' : '칸 터치: 실사·상세 | [☑️ 다중 선택]으로 일괄 선점·복사')
            : '카드 터치: 실사·이력 | 체크박스: 선점·입고·복사';
          defBar.style.display = 'flex';
          selBar.style.display = 'none';
        }
      }
    }

    function copySelected() {
      let codes = getCheckedCodes();
      if (codes.length === 0) {
        const filtered = getFilteredData();
        codes = filtered.filter(d => getEffectiveListStatus(d) === '빈자리').map(d => d.code);
      }
      if (codes.length === 0) { showToast('복사할 빈자리 로케이션이 없습니다.'); return; }

      const text = codes.join('\n');
      copyToClipboard(text, `${codes.length}건 복사 완료! 엑셀에 붙여넣으세요.`);
    }

    function copyToClipboard(text, toastMsg) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text)
          .then(() => showToast(toastMsg))
          .catch(() => fallbackCopy(text, toastMsg));
      } else {
        fallbackCopy(text, toastMsg);
      }
    }

    function fallbackCopy(text, toastMsg) {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      showToast(toastMsg);
    }

    function batchUpdate(newStatus) {
      const codes = getCheckedCodes();
      if (codes.length === 0) { showToast('먼저 왼쪽 체크박스로 항목을 선택해 주세요.'); return; }
      clearAllSelection();
      showToast(`⚡ ${codes.length}건 → [${newStatus}] 즉시 반영됨`);
      enqueueTask({
        id: 'batch_' + Date.now(),
        status: 'pending',
        createdAt: Date.now(),
        payload: { action: 'updateStatus', codes: codes, floor: selectedFloor, newStatus: newStatus }
      });
    }

    function quickStatusFromModal(loc, newStatus) {
      const cleanLoc = String(loc || '').trim().toUpperCase();
      if (!cleanLoc) return;
      closeAuditModal();
      if (newStatus === '빈자리등록') {
        openConfirmModal(cleanLoc);
        return;
      }
      showToast(`⚡ ${cleanLoc} → [${newStatus}] 반영 중...`);
      enqueueTask({
        id: 'qst_' + Date.now(),
        status: 'pending',
        createdAt: Date.now(),
        payload: { action: 'updateStatus', codes: [cleanLoc], floor: selectedFloor, newStatus: newStatus }
      });
    }

    // ================= 다중 작업자 경량 자동 동기화 (화면 꺼짐 시 자동 절전) =================
    let multiWorkerSyncTimer = null;

    function startMultiWorkerAutoSync() {
      if (multiWorkerSyncTimer) clearInterval(multiWorkerSyncTimer);
      multiWorkerSyncTimer = setInterval(() => {
        renderPcSyncBadge();
        if (typeof document !== 'undefined' && document.hidden) return;
        if (isModalOpen || isQueueProcessing || syncQueue.length > 0) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        if (getCheckedCodes().length > 0) return;
        if (viewMode === 'map' && (Date.now() - lastMapInteractTs) < 5000) return;
        loadListLight();
        if (typeof syncInboundFromCloud === 'function' && (Date.now() - (window._lastDispatchPollTs || 0)) >= 45000) {
          window._lastDispatchPollTs = Date.now();
          syncInboundFromCloud(true);
        }
      }, 30000);
    }

    document.addEventListener('visibilitychange', function() {
      if (document.hidden) return;
      renderPcSyncBadge();
      if (isModalOpen || isQueueProcessing || syncQueue.length > 0) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if ((Date.now() - lastListPollTs) >= 20000) {
        loadListLight();
        if (typeof syncInboundFromCloud === 'function' && (Date.now() - (window._lastDispatchPollTs || 0)) >= 30000) {
          window._lastDispatchPollTs = Date.now();
          syncInboundFromCloud(true);
        }
      }
    });

    // 브라우저에서 직접 WMS 엑셀(.xlsx) 업로드 -> Google Sheet '전산재고' 탭 일괄 반영
    async function handleWmsExcelUpload(evt) {
      const file = evt.target.files && evt.target.files[0];
      evt.target.value = '';
      if (!file) return;

      const statusEl = document.getElementById('auditUploadStatus');
      statusEl.style.display = 'block';
      statusEl.textContent = '⏳ 엑셀 파일 분석 중...';

      try {
        if (typeof XLSX === 'undefined') {
          throw new Error('엑셀 분석 라이브러리가 아직 로드되지 않았습니다. 잠시 후 다시 시도해 주세요.');
        }

        const buf = await file.arrayBuffer();
        const wb = XLSX.read(buf, { type: 'array', cellDates: false });
        const firstSheet = wb.Sheets[wb.SheetNames[0]];
        const matrix = XLSX.utils.sheet_to_json(firstSheet, { header: 1, raw: false, defval: '' });

        if (!matrix || matrix.length < 2) {
          throw new Error('엑셀 시트에 데이터가 없습니다.');
        }

        // 헤더 줄 자동 탐색 ('로케이션'과 'SKU ID'가 포함된 줄)
        let headerIdx = 0;
        for (let i = 0; i < Math.min(matrix.length, 10); i++) {
          const rowStr = matrix[i].map(c => String(c).replace(/\s+/g, '')).join('|');
          if (rowStr.includes('로케이션') && (rowStr.includes('SKUID') || rowStr.includes('품목'))) {
            headerIdx = i;
            break;
          }
        }

        const headers = matrix[headerIdx].map(h => String(h || '').replace(/\r?\n/g, ' ').trim());
        const findCol = (candidates) => {
          for (const c of candidates) {
            const normC = c.replace(/\s+/g, '');
            const idx = headers.findIndex(h => h.replace(/\s+/g, '') === normC);
            if (idx >= 0) return idx;
          }
          return -1;
        };

        const cLoc = findCol(['로케이션']);
        const cSellerId = findCol(['Seller ID', 'SellerID']);
        const cSeller = findCol(['Seller명', '화주명']);
        const cSkuId = findCol(['SKU ID', 'SKUID', '품목코드']);
        const cSkuName = findCol(['SKU명', '품목명', '상품명']);
        const cBarcode = findCol(['SKU 바코드', 'SKU바코드', '바코드']);
        const cLot = findCol(['LOT', '로트']);
        const cPallet = findCol(['파렛트 ID', '파렛트ID']);
        const cExp = findCol(['유통일', '유통기한']);
        const cStatus = findCol(['재고상태', '상태']);
        const cPack = findCol(['입수']);
        const cQty = findCol(['현재고', '재고수량', '수량']);
        const cAvail = findCol(['가용']);
        const cUnavail = findCol(['비가용']);

        if (cLoc < 0 || cQty < 0) {
          throw new Error('WMS 재고현황 엑셀 형식(로케이션, 현재고 열)을 찾을 수 없습니다.');
        }

        const cleanedRows = [];
        for (let r = headerIdx + 1; r < matrix.length; r++) {
          const row = matrix[r];
          const loc = String(row[cLoc] || '').trim().toUpperCase();
          const sellerId = cSellerId >= 0 ? String(row[cSellerId] || '').trim() : '';
          if (!loc || sellerId === '합계') continue;

          cleanedRows.push([
            loc,
            cSkuId >= 0 ? String(row[cSkuId] || '').trim() : '',
            cSkuName >= 0 ? String(row[cSkuName] || '').trim() : '',
            cBarcode >= 0 ? String(row[cBarcode] || '').trim() : '',
            cLot >= 0 ? String(row[cLot] || '').trim() : '',
            cPallet >= 0 ? String(row[cPallet] || '').trim() : '',
            cExp >= 0 ? String(row[cExp] || '').trim().split(' ')[0] : '',
            cStatus >= 0 ? String(row[cStatus] || '정상').trim() : '정상',
            cPack >= 0 ? (Number(String(row[cPack]).replace(/,/g, '')) || 1) : 1,
            Number(String(row[cQty]).replace(/,/g, '')) || 0,
            cAvail >= 0 ? (Number(String(row[cAvail]).replace(/,/g, '')) || 0) : 0,
            cUnavail >= 0 ? (Number(String(row[cUnavail]).replace(/,/g, '')) || 0) : 0,
            cSeller >= 0 ? String(row[cSeller] || '').trim() : ''
          ]);
        }

        if (cleanedRows.length === 0) {
          throw new Error('유효한 재고 데이터 행이 없습니다.');
        }

        const CHUNK_SIZE = 3000;
        const totalChunks = Math.ceil(cleanedRows.length / CHUNK_SIZE);

        for (let c = 0; c < totalChunks; c++) {
          const slice = cleanedRows.slice(c * CHUNK_SIZE, (c + 1) * CHUNK_SIZE);
          const sentCount = Math.min((c + 1) * CHUNK_SIZE, cleanedRows.length);
          statusEl.textContent = `⏳ 구글 시트 전송 중... (${sentCount.toLocaleString()} / ${cleanedRows.length.toLocaleString()}건)`;

          const resp = await apiPost({
            action: 'importInventory',
            chunkIndex: c,
            totalChunks: totalChunks,
            rows: slice
          });
          if (!resp || !resp.success) {
            throw new Error((resp && resp.message) ? resp.message : '서버 저장 중 오류가 발생했습니다.');
          }
        }

        // 업로드 즉시 폰 오프라인 캐시(1F/2F/3F)에도 저장
        const byFloorCache = { '1F': [], '2F': [], '3F': [] };
        cleanedRows.forEach(r => {
          const fl = parseCodeParts(r[0], '3F').floor;
          if (byFloorCache[fl]) byFloorCache[fl].push(r);
        });
        for (const flKey of Object.keys(byFloorCache)) {
          if (byFloorCache[flKey].length > 0) {
            await AuditCacheDB.save(flKey, byFloorCache[flKey], []);
          }
        }

        statusEl.textContent = `✅ 업로드 완료! 총 ${cleanedRows.length.toLocaleString()}건 반영됨 (폰 캐시 저장 완료)`;
        showToast(`✅ WMS 재고 ${cleanedRows.length.toLocaleString()}건 업로드 완료!`);
        auditLoadedFloor = '';
        await loadAuditData(true);
      } catch (err) {
        statusEl.textContent = `⚠️ 업로드 실패: ${err.message || err}`;
        showToast('엑셀 업로드 실패 (상단 안내 확인)');
      }
    }

    function getMergedAuditMap() {
      // 서버 실사결과 + 아직 전송 중인 대기열 실사결과 병합
      const merged = new Map(auditResultsMap);
      syncQueue.forEach(task => {
        if (task.payload && task.payload.action === 'saveAudit' && Array.isArray(task.payload.items)) {
          task.payload.items.forEach(it => {
            if (it && it.rowKey) {
              if (it.judge === '삭제') merged.delete(String(it.rowKey));
              else merged.set(String(it.rowKey), it);
            }
          });
        }
      });
      merged.forEach((v, k) => { if (v && v.judge === '삭제') merged.delete(k); });
      return merged;
    }

    function buildLocationGroups() {
      const mergedResults = getMergedAuditMap();
      const locMap = new Map();

      // 1. 전산재고 기준 로케이션 그룹핑
      auditSysRows.forEach(row => {
        if (!locMap.has(row.loc)) {
          locMap.set(row.loc, {
            loc: row.loc,
            zone: row.zone,
            bay: row.bay,
            level: row.level,
            sysItems: [],
            extraItems: [],
            state: 'TODO', // 'TODO' | 'MATCH' | 'DIFF' | 'EXTRA'
            doneCount: 0
          });
        }
        const grp = locMap.get(row.loc);
        const res = mergedResults.get(row.rowKey);
        grp.sysItems.push(Object.assign({}, row, { auditResult: res || null }));
      });

      // 2. 전산 외 추가 발견 품목 및 전산상 빈 로케이션 실사 결과 병합
      mergedResults.forEach((res, key) => {
        if (res.floor && res.floor !== selectedFloor) return;
        const loc = String(res.loc || '').toUpperCase();
        if (!loc) return;
        if (!locMap.has(loc)) {
          const parsed = parseCodeParts(loc, selectedFloor);
          locMap.set(loc, {
            loc: loc,
            zone: normalizeZone(parsed.zone),
            bay: parsed.bay,
            level: parsed.level,
            sysItems: [],
            extraItems: [],
            state: 'TODO',
            doneCount: 0
          });
        }
        const grp = locMap.get(loc);
        if (res.isExtra || grp.sysItems.length === 0) {
          grp.extraItems.push(res);
        }
      });

      // 3. 각 로케이션별 최종 판정 계산
      locMap.forEach(grp => {
        const totalSys = grp.sysItems.length;
        let countedSys = 0;
        let hasDiff = false;
        let hasExtra = grp.extraItems.some(e => e.judge !== '일치');

        grp.sysItems.forEach(it => {
          if (it.auditResult) {
            countedSys++;
            if (it.auditResult.diffQty !== 0) hasDiff = true;
          }
        });

        grp.doneCount = countedSys + grp.extraItems.length;

        if (totalSys === 0 && grp.extraItems.length > 0) {
          grp.state = hasExtra ? 'EXTRA' : 'MATCH';
        } else if (countedSys === 0 && grp.extraItems.length === 0) {
          grp.state = 'TODO';
        } else if (hasDiff || hasExtra) {
          grp.state = 'DIFF';
        } else if (countedSys >= totalSys) {
          grp.state = 'MATCH';
        } else {
          grp.state = 'TODO';
        }
      });

      const arr = Array.from(locMap.values());
      arr.sort((a, b) => {
        const zCmp = compareZoneCodes(a.zone, b.zone);
        if (zCmp !== 0) return zCmp;
        const bayA = parseInt(a.bay, 10);
        const bayB = parseInt(b.bay, 10);
        if (!isNaN(bayA) && !isNaN(bayB) && bayA !== bayB) return bayA - bayB;
        const lvA = parseInt(a.level, 10);
        const lvB = parseInt(b.level, 10);
        if (!isNaN(lvA) && !isNaN(lvB) && lvA !== lvB) return lvA - lvB;
        return a.loc.localeCompare(b.loc);
      });

      return arr;
    }


    function renderAuditDashboard() { rebuildMergedData(); }

    function buildAuditLookupIndexes() {
      auditPalletIndex = new Map();
      auditBarcodeIndex = new Map();
      const skuMap = new Map();

      auditSysRows.forEach(row => {
        const pal = String(row.palletId || '').trim().toUpperCase();
        if (pal && pal !== '-' && pal !== 'NAN') {
          if (!auditPalletIndex.has(pal)) auditPalletIndex.set(pal, []);
          auditPalletIndex.get(pal).push(row);
        }

        const bc = String(row.barcode || '').trim().toUpperCase();
        if (bc && bc !== '-' && bc !== 'NAN') {
          if (!auditBarcodeIndex.has(bc)) auditBarcodeIndex.set(bc, []);
          auditBarcodeIndex.get(bc).push(row);
          const stripped = bc.replace(/^0+/, '');
          if (stripped && stripped !== bc) {
            if (!auditBarcodeIndex.has(stripped)) auditBarcodeIndex.set(stripped, []);
            auditBarcodeIndex.get(stripped).push(row);
          }
        }

        const skuKey = `${row.skuId}|${row.packQty}`;
        if (!skuMap.has(skuKey)) {
          skuMap.set(skuKey, {
            skuId: row.skuId,
            skuName: row.skuName,
            barcode: row.barcode,
            packQty: row.packQty > 0 ? row.packQty : 1,
            lots: []
          });
        }
        const entry = skuMap.get(skuKey);
        if (row.lot && !entry.lots.some(l => l.lot === row.lot)) {
          entry.lots.push({
            lot: row.lot,
            expDate: row.expDate,
            palletId: row.palletId,
            loc: row.loc,
            sysQty: row.sysQty
          });
        }
      });

      auditSkuCatalog = Array.from(skuMap.values()).sort((a, b) =>
        String(a.skuName || a.skuId).localeCompare(String(b.skuName || b.skuId))
      );
    }

    function openAuditManual() {
      openSmartFromSearch();
    }

    let currentMultiLotGroups = []; // [{ gIdx, skuId, skuName, pack, sysTotal, indices: [...] }]

    // 파렛트ID(=실제 제품 LOT)와 WMS 입고LOT을 구분/병합하는 공통 헬퍼
    function isValidLotToken(v) {
      const s = String(v || '').trim();
      return !!(s && s !== '-' && s.toUpperCase() !== 'NAN');
    }

    function formatAuditLotForSheet(palletId, sysLot) {
      const p = isValidLotToken(palletId) ? String(palletId).trim() : '';
      const l = isValidLotToken(sysLot) ? String(sysLot).trim() : '';
      if (p && l) {
        if (l.includes(p)) return l;
        return `${p} (입고:${l})`;
      }
      return p || l || '';
    }

    function resolveProductAndSysLot(it, sysRowMap) {
      const sysRow = (sysRowMap && it && it.rowKey) ? sysRowMap.get(String(it.rowKey)) : null;
      let prodLot = isValidLotToken(it && it.palletId) ? String(it.palletId).trim() : '';
      let sysLot = isValidLotToken(sysRow && sysRow.lot) ? String(sysRow.lot).trim() : '';
      const rawLot = String((it && it.lot) || '').trim();

      if (!prodLot && sysRow && isValidLotToken(sysRow.palletId)) {
        prodLot = String(sysRow.palletId).trim();
      }
      if (!prodLot && rawLot) {
        const mParen = rawLot.match(/^([^\s/(]+)\s*\(입고:([^)]+)\)/);
        const mPlt = rawLot.match(/PLT:([^\s/]+)/i);
        const mMfg = rawLot.match(/제조LOT:([^\s/]+)/i);
        if (mParen) {
          prodLot = mParen[1].trim();
          if (!sysLot) sysLot = mParen[2].trim();
        } else if (mPlt) {
          prodLot = mPlt[1].trim();
        } else if (mMfg) {
          prodLot = mMfg[1].trim();
        }
      }
      if (!sysLot && rawLot) {
        const mParen = rawLot.match(/\(입고:([^)]+)\)/);
        sysLot = mParen ? mParen[1].trim() : rawLot;
      }
      return { prodLot, sysLot };
    }

    // ================= v27: 2차 재검수 메타 파서 & 파렛트 층×면 계산기 =================
    function parseSecondCheckMeta(memoStr) {
      const s = String(memoStr || '').trim();
      const m1 = s.match(/\[1차:(-?\d+)\]/);
      const m2 = s.match(/\[2차확정:(-?\d+)(?:\/([^\]]+))?\]/);
      return {
        hasSecond: !!m2,
        firstQty: m1 ? Number(m1[1]) : null,
        secondQty: m2 ? Number(m2[1]) : null,
        secondWorker: (m2 && m2[2]) ? m2[2].trim() : ''
      };
    }

    function stripSecondCheckTags(memoStr) {
      return String(memoStr || '')
        .replace(/\s*\[1차:-?\d+\]/g, '')
        .replace(/\s*\[2차확정:-?\d+(?:\/[^\]]+)?\]/g, '')
        .replace(/^[,\s]+|[,\s]+$/g, '')
        .trim();
    }

    function buildSecondCheckMemo(cleanMemo, firstQty, secondQty, secondWorker) {
      const tag = `[1차:${firstQty}] [2차확정:${secondQty}/${secondWorker || '검수자'}]`;
      return cleanMemo ? `${cleanMemo} ${tag}` : tag;
    }

    function buildPalletCalcHtml(prefix, idx, pack) {
      const uid = `${prefix}_${idx}`;
      return `
        <div class="pcalc-toggle-row">
          <button type="button" class="btn-pcalc-toggle" onclick="togglePalletCalc('${uid}')">🧮 층×면 계산기 (한층×단+잔여)</button>
        </div>
        <div class="pcalc-panel" id="pcalc_${uid}">
          <div class="pcalc-grid">
            <div>
              <label>한 층(박스)</label>
              <input type="number" id="pcL_${uid}" min="0" placeholder="8" oninput="applyPalletCalc('${prefix}', ${idx}, ${pack})">
            </div>
            <div class="pcalc-op">×</div>
            <div>
              <label>단수(층)</label>
              <input type="number" id="pcT_${uid}" min="0" placeholder="5" oninput="applyPalletCalc('${prefix}', ${idx}, ${pack})">
            </div>
            <div class="pcalc-op">+</div>
            <div>
              <label>윗면 잔여</label>
              <input type="number" id="pcR_${uid}" min="0" value="0" oninput="applyPalletCalc('${prefix}', ${idx}, ${pack})">
            </div>
            <div class="pcalc-op">=</div>
            <div class="pcalc-res" id="pcOut_${uid}">0박스</div>
          </div>
        </div>
      `;
    }

    function togglePalletCalc(uid) {
      const panel = document.getElementById(`pcalc_${uid}`);
      if (!panel) return;
      const isOpen = panel.classList.toggle('open');
      if (isOpen) {
        const lEl = document.getElementById(`pcL_${uid}`);
        if (lEl) setTimeout(() => lEl.focus(), 40);
      }
    }

    function applyPalletCalc(prefix, idx, pack) {
      const uid = `${prefix}_${idx}`;
      const layers = Number((document.getElementById(`pcL_${uid}`) || {}).value) || 0;
      const tiers  = Number((document.getElementById(`pcT_${uid}`) || {}).value) || 0;
      const topRem = Number((document.getElementById(`pcR_${uid}`) || {}).value) || 0;
      const totalBoxes = (layers * tiers) + topRem;
      const outEl = document.getElementById(`pcOut_${uid}`);
      if (outEl) outEl.textContent = `${totalBoxes.toLocaleString()}박스`;

      if (prefix === 'sys') {
        const bEl = document.getElementById(`auditBoxCnt_${idx}`);
        if (bEl && currentAuditModalRows[idx]) {
          bEl.value = totalBoxes;
          recalcFromBox(idx, pack, currentAuditModalRows[idx].sysQty);
        }
      } else if (prefix === 'mlot') {
        const bEl = document.getElementById(`mLotBox_${idx}`);
        if (bEl) {
          bEl.value = totalBoxes;
          recalcCombinedFromBox(idx);
        }
      } else if (prefix === 'found') {
        const bEl = document.getElementById(`foundBox_${idx}`);
        if (bEl) {
          bEl.value = totalBoxes;
          recalcFoundFromBox(idx);
        }
      }
    }

    let currentAuditPrevMap = new Map();
    let currentAuditCanRecheck = false;

    function syncRecheckSaveBtnLabels() {
      const chk = document.getElementById('chkSecondConfirm');
      const is2nd = !!(chk && chk.checked);
      const saveOnly = document.getElementById('btnAuditSaveOnly');
      if (saveOnly) saveOnly.textContent = is2nd ? '✅ 2차확정' : '⚡ 저장';
      updateAuditNextButtonLabel(currentAuditLoc);
    }


    // ================= v41.4: 1층 자유실사 로컬 바코드 사전 (바코드 -> 제품명/제조/유통 자동 기억) =================
    const ONE_F_BARCODE_DICT_KEY = 'wms_1f_barcode_dict_v1';
    function load1FBarcodeDict() {
      try {
        const raw = localStorage.getItem(ONE_F_BARCODE_DICT_KEY);
        const obj = raw ? JSON.parse(raw) : {};
        return (obj && typeof obj === 'object') ? obj : {};
      } catch (e) { return {}; }
    }
    function save1FBarcodeDictEntry(barcode, skuName, lot, expDate, packQty) {
      const bc = String(barcode || '').trim().toUpperCase();
      const nm = String(skuName || '').trim();
      if (!bc || !nm || nm.startsWith('미등록 바코드')) return;
      try {
        const dict = load1FBarcodeDict();
        dict[bc] = {
          skuName: nm,
          lot: String(lot || '').trim(),
          expDate: String(expDate || '').trim(),
          packQty: Math.max(1, parseInt(packQty, 10) || 1),
          ts: Date.now()
        };
        const keys = Object.keys(dict);
        if (keys.length > 2000) {
          keys.sort((a, b) => (dict[a].ts || 0) - (dict[b].ts || 0));
          keys.slice(0, keys.length - 2000).forEach(k => delete dict[k]);
        }
        localStorage.setItem(ONE_F_BARCODE_DICT_KEY, JSON.stringify(dict));
      } catch (e) {}
    }
    function lookup1FBarcodeDict(barcode) {
      const bc = String(barcode || '').trim().toUpperCase();
      if (!bc) return null;
      const dict = load1FBarcodeDict();
      return dict[bc] || dict[bc.replace(/^0+/, '')] || null;
    }
    function strip1FPrefixForExport(locStr) {
      const s = String(locStr || '').trim().toUpperCase();
      return s.startsWith('1F-') ? s.slice(3) : s;
    }
    function formatExpDot1F(rawExp) {
      const s = String(rawExp || '').trim();
      if (!s) return '';
      const m = s.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
      if (m) return `${m[1]}.${m[2].padStart(2, '0')}.${m[3].padStart(2, '0')}`;
      return s;
    }
    function updateFoundItemField(fIdx, field, val) {
      const it = currentFoundItems[fIdx];
      if (!it) return;
      it[field] = String(val || '');
    }
    function updateFoundPackQty(fIdx, rawVal) {
      const it = currentFoundItems[fIdx];
      if (!it) return;
      const prevPack = it.packQty > 0 ? it.packQty : 1;
      const newPack = Math.max(1, parseInt(rawVal, 10) || 1);
      it.packQty = newPack;

      const lblEl = document.getElementById(`foundBoxLbl_${fIdx}`);
      if (lblEl) lblEl.textContent = `박스 수 (×${newPack})`;
      const subEl = document.getElementById(`foundPackSub_${fIdx}`);
      if (subEl) subEl.textContent = String(newPack);

      const boxEl = document.getElementById(`foundBox_${fIdx}`);
      const remEl = document.getElementById(`foundRem_${fIdx}`);
      const actEl = document.getElementById(`foundAct_${fIdx}`);
      if (!boxEl || !remEl || !actEl) return;

      const curAct = Number(actEl.value) || 0;
      if (prevPack === 1 && curAct === 1 && newPack > 1) {
        it.actualQty = newPack;
        boxEl.value = 1;
        remEl.value = 0;
        actEl.value = newPack;
      } else {
        it.actualQty = curAct;
        boxEl.value = Math.floor(curAct / newPack);
        remEl.value = curAct % newPack;
      }
    }


    function renderAuditLiveAllocBanner(loc) {
      const box = document.getElementById('auditLiveAllocBanner');
      if (!box) return;
      const upper = String(loc || '').trim().toUpperCase();
      const alloc = (wmsAllocByLocMap && wmsAllocByLocMap.get(upper)) || null;
      const sysInfo = (auditSysByLocMap && auditSysByLocMap.get(upper)) || null;
      const sysHold = sysInfo ? (Number(sysInfo.holdQty) || 0) : 0;
      const sysTot  = sysInfo ? (Number(sysInfo.totalQty) || 0) : 0;
      const sysAv   = sysInfo ? (Number(sysInfo.availQty) || 0) : 0;

      if (!alloc && sysHold <= 0) {
        box.style.display = 'none';
        box.innerHTML = '';
        return;
      }

      const qtyVal = (alloc && Number(alloc.qty) > 0) ? Number(alloc.qty) : sysHold;
      const toPart = (alloc && alloc.toLoc) ? ` → ${escapeHtml(alloc.toLoc)}` : '';
      const rsnPart = (alloc && alloc.reason) ? escapeHtml(alloc.reason) : '출고 확정 마무리 전 할당 잠금';
      const dtPart  = (alloc && alloc.workDt) ? `작업일: ${escapeHtml(alloc.workDt)}` : '';
      const pltPart = (alloc && alloc.palletId) ? `PLT: ${escapeHtml(alloc.palletId)}` : '';
      const skuPart = (alloc && alloc.skus && alloc.skus.length > 0) ? alloc.skus.slice(0, 2).map(s => escapeHtml(s)).join(', ') : '';
      const availPart = sysTot > 0 ? `전산 ${sysTot.toLocaleString()}EA (가용 ${sysAv.toLocaleString()}EA)` : '';
      const metaLine = [rsnPart, dtPart, pltPart, availPart].filter(Boolean).join(' · ');

      box.style.display = 'block';
      box.innerHTML = `
        <div class="live-alloc-head">
          <span>🔒 출고·이동 할당 진행중${toPart}</span>
          <span>${qtyVal > 0 ? qtyVal.toLocaleString() + ' EA' : '할당중'}</span>
        </div>
        ${skuPart ? `<div class="live-alloc-meta" style="color:#fff7ed;">📦 ${skuPart}</div>` : ''}
        <div class="live-alloc-meta">${metaLine}</div>
      `;
    }

    function openAuditModalForCode(rawCode) {
      stopPhysicalScan(false);
      isModalOpen = true;
      const attached = attachFloorIfMissing(rawCode, selectedFloor);
      const loc = attached.code;
      currentAuditLoc = loc;

      document.getElementById('auditModalLocDisplay').textContent = loc;
      if (typeof renderAuditDispatchBanner === 'function') renderAuditDispatchBanner(loc);
      renderAuditLiveAllocBanner(loc);
      document.getElementById('auditModalMemo').value = '';
      document.querySelectorAll('#auditMemoChips .chip').forEach(c => c.classList.remove('active'));
      document.getElementById('foundSearchInput').value = '';
      document.getElementById('foundAcDropdown').classList.remove('open');
      document.getElementById('physicalMatchChoices').style.display = 'none';
      document.getElementById('auditExtraWrap').style.display = 'none';

      const mergedResults = getMergedAuditMap();
      const matchedSys = auditSysRows.filter(r => r.loc === loc);
      currentAuditModalRows = matchedSys;
      currentMultiLotGroups = [];

      // 이 로케이션에 이미 저장된 전산외/교체/1층 자유실사 품목 복원 (v41.7: 서버 재조회 후 isExtra 누락 방어)
      currentFoundItems = [];
      let savedMemo = '';
      mergedResults.forEach(res => {
        if (String(res.loc || '').trim().toUpperCase() === loc) {
          if (res.judge === '삭제') return;
          if (res.memo && !savedMemo) savedMemo = res.memo;
          const rk = String(res.rowKey || '');
          const isExtraEntry = !!(
            res.isExtra ||
            rk.includes('|EXTRA|') ||
            res.type === '1층실사' ||
            res.type === '전산외발견' ||
            (matchedSys.length === 0 && res.skuId && res.skuId !== 'EMPTY')
          );
          if (isExtraEntry) {
            currentFoundItems.push({
              rowKey: res.rowKey,
              skuId: res.skuId,
              skuName: res.skuName,
              lot: res.lot || '',
              expDate: res.expDate || '',
              palletId: res.palletId || '',
              originLoc: res.originLoc || '',
              packQty: Number(res.packQty) || 1,
              actualQty: Number(res.actualQty) || 0,
              sourceLabel: res.sourceLabel || (res.type === '1층실사' ? '🏷️ 1층 저장됨' : '실물 발견')
            });
          }
        }
      });

      const badge = document.getElementById('auditModalBadge');
      const swapBtn = document.getElementById('btnSwapToOther');
      const container = document.getElementById('auditModalItemsContainer');
      const autoEmptyWrap = document.getElementById('auditAutoEmptyWrap');

      if (matchedSys.length === 0) {
        const is1FFreeAudit = (selectedFloor === '1F' || loc.startsWith('1F-'));
        badge.textContent = is1FFreeAudit ? '🏷️ 1층 자유실사 셀 (바코드·수량 입력)' : '⚠️ 전산재고 없음 (빈 로케이션)';
        swapBtn.style.display = 'none';
        if (autoEmptyWrap) autoEmptyWrap.style.display = 'none';

        const emptyKey = `${loc}|EMPTY|0|0`;
        const prevEmpty = mergedResults.get(emptyKey);
        const initQty = prevEmpty ? Number(prevEmpty.actualQty) : 0;

        if (is1FFreeAudit) {
          const short1FLoc = strip1FPrefixForExport(loc);
          container.innerHTML = `
            <div class="audit-item-box matched" id="auditBox_0">
              <div class="audit-item-sku">🏷️ 1층 셀 [${escapeHtml(short1FLoc)}] 자유 실사</div>
              <div class="audit-item-sub">아래에서 <b>🔤 글자 라벨 읽기</b>(표 전체 한 번에 인식) 또는 <b>📷 바코드 스캔</b>으로 품목을 추가하세요. 실제로 빈 셀이면 품목 없이 그대로 <b>[⚡ 저장]</b>을 누르면 빈 셀 확인으로 기록됩니다.</div>
              <div class="audit-sys-bar">
                <span>등록 품목: <strong>${currentFoundItems.length}건</strong></span>
                <span class="diff-pill diff-ok" id="auditDiff_0">
                  ${currentFoundItems.length > 0 ? `실사 ${currentFoundItems.length}건 입력됨` : (prevEmpty ? '빈 셀 확인완료' : '실사 대기')}
                </span>
              </div>
              <input type="hidden" id="auditAct_0" value="${initQty}">
            </div>
          `;
          // 1층 셀 열자마자 바코드 스캔·검색 패널 자동 펼침 (1탭 단축)
          const extraWrap = document.getElementById('auditExtraWrap');
          if (extraWrap) {
            extraWrap.style.display = 'block';
            const titleEl = document.getElementById('foundPanelTitle');
            if (titleEl) titleEl.textContent = '📷 1층 셀 품목 바코드 스캔 / 직접 입력';
          }
        } else {
          container.innerHTML = `
            <div class="audit-item-box ${initQty === 0 && currentFoundItems.length === 0 ? 'matched' : 'has-diff'}" id="auditBox_0">
              <div class="audit-item-sku">전산상 등록된 재고가 없는 빈 자리입니다.</div>
              <div class="audit-item-sub">실제로도 비어 있다면 그대로 <b>[실사 저장]</b>을 누르시고, 물건이 놓여 있다면 위 <b>[➕ 실물 추가]</b>를 눌러 파렛트ID 또는 상품 바코드를 찍어주세요.</div>
              <div class="audit-sys-bar">
                <span>전산재고: 0 EA</span>
                <span class="diff-pill ${initQty === 0 && currentFoundItems.length === 0 ? 'diff-ok' : 'diff-plus'}" id="auditDiff_0">
                  ${currentFoundItems.length > 0 ? `실물 ${currentFoundItems.length}건 발견` : (initQty === 0 ? '빈자리 일치 (0)' : '+' + initQty)}
                </span>
              </div>
              <input type="hidden" id="auditAct_0" value="${initQty}">
              <div class="empty-modal-quick-bar">
                <button type="button" class="btn btn-primary" onclick="quickStatusFromModal('${loc.replace(/'/g, "\\'")}', '빈자리등록')">📋 빈자리 등록</button>
                ${(() => {
                  const curItem = allData.find(d => String(d.code || '').toUpperCase() === loc);
                  return (curItem && curItem.status === '선점중')
                    ? `<button type="button" class="btn btn-amber" onclick="quickStatusFromModal('${loc.replace(/'/g, "\\'")}', '빈자리')">🔓 선점 해제</button>`
                    : `<button type="button" class="btn btn-amber" onclick="quickStatusFromModal('${loc.replace(/'/g, "\\'")}', '선점중')">🏷️ 선점</button>`;
                })()}
                <button type="button" class="btn btn-green" onclick="quickStatusFromModal('${loc.replace(/'/g, "\\'")}', '입고완료')">✅ 입고완료</button>
              </div>
            </div>
          `;
        }
      } else {
        badge.textContent = `🔍 전산 품목 ${matchedSys.length}건 대조`;
        swapBtn.style.display = 'block';

        // 동일 품목(SKU ID)이 2줄 이상(다중 LOT)인 경우 합산 입력 그룹 생성
        const skuGroupMap = new Map();
        matchedSys.forEach((item, idx) => {
          const k = item.skuId;
          if (!skuGroupMap.has(k)) {
            skuGroupMap.set(k, {
              skuId: item.skuId,
              skuName: item.skuName,
              pack: item.packQty > 0 ? item.packQty : 1,
              indices: []
            });
          }
          skuGroupMap.get(k).indices.push(idx);
        });

        let combinedHtml = '';
        skuGroupMap.forEach((grp) => {
          if (grp.indices.length >= 2) {
            const gIdx = currentMultiLotGroups.length;
            let sysTotal = 0;
            let actTotal = 0;
            grp.indices.forEach(idx => {
              const row = matchedSys[idx];
              const prev = mergedResults.get(row.rowKey);
              sysTotal += row.sysQty;
              actTotal += prev ? Number(prev.actualQty) : row.sysQty;
            });
            grp.gIdx = gIdx;
            grp.sysTotal = sysTotal;
            currentMultiLotGroups.push(grp);

            const pack = grp.pack;
            const cBoxes = Math.floor(actTotal / pack);
            const cRem = actTotal % pack;
            const sBoxes = Math.floor(sysTotal / pack);
            const sRem = sysTotal % pack;
            const sBoxTxt = pack > 1 ? ` (${sBoxes}박스${sRem > 0 ? ' +' + sRem : ''} / 입수 ${pack})` : '';

            const diff = actTotal - sysTotal;
            const diffTxt = diff === 0 ? '일치 (0)' : (diff > 0 ? `과잉 (+${diff.toLocaleString()})` : `부족 (${diff.toLocaleString()})`);
            const diffCls = diff === 0 ? 'diff-ok' : (diff > 0 ? 'diff-plus' : 'diff-minus');
            const mBoxCls = diff === 0 ? 'matched' : 'has-diff';

            combinedHtml += `
              <div class="multi-lot-master ${mBoxCls}" id="multiLotBox_${gIdx}">
                <span class="multi-lot-tag">📦 동일 품목 다중 LOT 통합 입력 (${grp.indices.length}개 LOT 합산)</span>
                <div class="audit-item-sku">[${escapeHtml(grp.skuId)}] ${escapeHtml(grp.skuName)}</div>
                <div class="audit-sys-bar">
                  <span>전체 전산: <strong>${sysTotal.toLocaleString()}</strong> EA${sBoxTxt}</span>
                  <span class="diff-pill ${diffCls}" id="multiLotDiff_${gIdx}">${diffTxt}</span>
                </div>
                <div class="audit-quick-btns">
                  <button type="button" class="btn-q-match" onclick="setCombinedGroupQty(${gIdx}, ${sysTotal})">✓ 전체 전산일치 (${sysTotal.toLocaleString()})</button>
                  <button type="button" class="btn-q-zero" onclick="setCombinedGroupQty(${gIdx}, 0)">0 (전체 없음)</button>
                </div>
                <div class="calc-grid">
                  <div class="calc-field">
                    <label>총 박스 (×${pack})</label>
                    <input type="number" id="mLotBox_${gIdx}" value="${cBoxes}" min="0" oninput="recalcCombinedFromBox(${gIdx})">
                    <div class="box-step-row">
                      <button type="button" class="btn-box-step" onclick="stepCombinedBox(${gIdx}, -1)">-1박스</button>
                      <button type="button" class="btn-box-step" onclick="stepCombinedBox(${gIdx}, 1)">+1박스</button>
                    </div>
                  </div>
                  <div class="calc-op">+</div>
                  <div class="calc-field">
                    <label>낱개 (EA)</label>
                    <input type="number" id="mLotRem_${gIdx}" value="${cRem}" min="0" oninput="recalcCombinedFromBox(${gIdx})">
                  </div>
                  <div class="calc-op">=</div>
                  <div class="calc-field">
                    <label>총 실사합계</label>
                    <input type="number" id="mLotAct_${gIdx}" value="${actTotal}" min="0" oninput="recalcCombinedFromTotal(${gIdx})">
                  </div>
                </div>
                ${buildPalletCalcHtml('mlot', gIdx, pack)}
              </div>
            `;
          }
        });

        const lotSubHeader = currentMultiLotGroups.length > 0
          ? `<div class="lot-sub-header"><span>▼ 개별 LOT별 상세 내역 (위 통합 입력 시 자동 배분됨)</span></div>`
          : '';

        const individualHtml = matchedSys.map((item, idx) => {
          const prev = mergedResults.get(item.rowKey);
          const initAct = prev ? Number(prev.actualQty) : item.sysQty;

          const pack = item.packQty > 0 ? item.packQty : 1;
          const fullBoxes = Math.floor(initAct / pack);
          const remEa = initAct % pack;
          const sysBoxes = Math.floor(item.sysQty / pack);
          const sysRem = item.sysQty % pack;
          const sysBoxText = pack > 1 ? ` (${sysBoxes}박스${sysRem > 0 ? ' +' + sysRem : ''} / 입수 ${pack})` : '';

          const diff = initAct - item.sysQty;
          const diffText = diff === 0 ? '일치 (0)' : (diff > 0 ? `과잉 (+${diff.toLocaleString()})` : `부족 (${diff.toLocaleString()})`);
          const diffCls = diff === 0 ? 'diff-ok' : (diff > 0 ? 'diff-plus' : 'diff-minus');
          const boxCls = diff === 0 ? 'matched' : 'has-diff';

          const statusWarn = item.status !== '정상'
            ? `<span class="audit-warn-tag">⚠️ ${escapeHtml(item.status)}</span> `
            : '';
          const itemAvail = Number(item.availQty) || 0;
          const itemHold = Math.max(Number(item.holdQty) || 0, Number(item.unavailQty) || 0, Math.max(0, item.sysQty - itemAvail));
          const allocBarHtml = itemHold > 0
            ? `<div class="audit-alloc-bar">
                <span>🔒 할당·비가용: <strong>${itemHold.toLocaleString()}</strong> EA</span>
                <span>가용: <strong>${itemAvail.toLocaleString()}</strong> EA</span>
              </div>`
            : '';

          return `
            <div class="audit-item-box ${boxCls}" id="auditBox_${idx}">
              <div class="audit-item-sku">${statusWarn}[${escapeHtml(item.skuId)}] ${escapeHtml(item.skuName)}</div>
              <div class="audit-item-sub">
                제품LOT(PLT): <strong style="color:#38bdf8; font-size:12px;">${escapeHtml(item.palletId || '-')}</strong> · 유통일: ${escapeHtml(item.expDate || '-')} · 입고LOT: ${escapeHtml(item.lot || '-')}
              </div>
              <div class="audit-sys-bar">
                <span>전산: <strong>${item.sysQty.toLocaleString()}</strong> EA${sysBoxText}</span>
                <span class="diff-pill ${diffCls}" id="auditDiff_${idx}">${diffText}</span>
              </div>
              ${allocBarHtml}
              <div class="audit-quick-btns">
                <button type="button" class="btn-q-match" onclick="setAuditExact(${idx}, ${item.sysQty}, ${pack})">✓ 전산일치 (${item.sysQty.toLocaleString()})</button>
                <button type="button" class="btn-q-zero" onclick="setAuditExact(${idx}, 0, ${pack})">0 (없음)</button>
              </div>
              <div class="calc-grid">
                <div class="calc-field">
                  <label>박스 수 (×${pack})</label>
                  <input type="number" id="auditBoxCnt_${idx}" value="${fullBoxes}" min="0" oninput="recalcFromBox(${idx}, ${pack}, ${item.sysQty})">
                  <div class="box-step-row">
                    <button type="button" class="btn-box-step" onclick="stepSysBox(${idx}, -1, ${pack}, ${item.sysQty})">-1박스</button>
                    <button type="button" class="btn-box-step" onclick="stepSysBox(${idx}, 1, ${pack}, ${item.sysQty})">+1박스</button>
                  </div>
                </div>
                <div class="calc-op">+</div>
                <div class="calc-field">
                  <label>낱개 (EA)</label>
                  <input type="number" id="auditRemCnt_${idx}" value="${remEa}" min="0" oninput="recalcFromBox(${idx}, ${pack}, ${item.sysQty})">
                </div>
                <div class="calc-op">=</div>
                <div class="calc-field">
                  <label>실사합계(EA)</label>
                  <input type="number" id="auditAct_${idx}" value="${initAct}" min="0" oninput="recalcFromTotal(${idx}, ${pack}, ${item.sysQty})">
                </div>
              </div>
              ${buildPalletCalcHtml('sys', idx, pack)}
            </div>
          `;
        }).join('');

        container.innerHTML = combinedHtml + lotSubHeader + individualHtml;
      }

      currentAuditPrevMap = new Map();
      let prevFirstWorker = '';
      let hasPrevDiffOrExtra = false;
      let prevSecondInfo = null;
      let prevFirstSummary = [];

      mergedResults.forEach((res, k) => {
        if (res.loc !== loc) return;
        currentAuditPrevMap.set(k, res);
        if (!prevFirstWorker && res.worker) prevFirstWorker = res.worker;
        if (res.judge !== '일치' || res.isExtra) hasPrevDiffOrExtra = true;
        const sc = parseSecondCheckMeta(res.memo);
        if (sc.hasSecond && !prevSecondInfo) prevSecondInfo = sc;
        const fQty = sc.firstQty !== null ? sc.firstQty : (Number(res.actualQty) || 0);
        if (res.skuId && res.skuId !== 'EMPTY') {
          prevFirstSummary.push(`${res.skuId}: ${fQty.toLocaleString()}EA`);
        }
      });

      const cleanSavedMemo = stripSecondCheckTags(savedMemo);
      if (cleanSavedMemo) {
        document.getElementById('auditModalMemo').value = cleanSavedMemo;
        document.querySelectorAll('#auditMemoChips .chip').forEach(c => {
          if (cleanSavedMemo.includes(c.textContent.trim())) c.classList.add('active');
        });
      }

      const recheckBanner = document.getElementById('auditRecheckBanner');
      const is1FModal = (selectedFloor === '1F' || loc.startsWith('1F-'));
      currentAuditCanRecheck = (hasPrevDiffOrExtra || !!prevSecondInfo);
      if (recheckBanner) {
        if (prevSecondInfo) {
          recheckBanner.className = 'recheck-banner confirmed';
          recheckBanner.innerHTML = `
            <div>✅ 2차 재검수 확정 완료 (1차: ${prevSecondInfo.firstQty !== null ? prevSecondInfo.firstQty.toLocaleString() : '-'}EA → 2차: ${prevSecondInfo.secondQty.toLocaleString()}EA · 검수자: ${escapeHtml(prevSecondInfo.secondWorker || prevFirstWorker || '-')})</div>
            <label class="recheck-opt-row">
              <input type="checkbox" id="chkSecondConfirm" ${is1FModal ? '' : 'checked'} onchange="syncRecheckSaveBtnLabels()">
              <span>${is1FModal ? '2차 검수 확정으로 저장 (체크 해제 시 1차 실사 값 직접 수정)' : '2차 검수 확정 상태 유지/재저장 (1차 수정 시 체크 해제)'}</span>
            </label>
          `;
        } else if (hasPrevDiffOrExtra) {
          const sumTxt = prevFirstSummary.slice(0, 2).join(', ');
          recheckBanner.className = 'recheck-banner pending';
          recheckBanner.innerHTML = is1FModal
            ? `
              <div>✏️ 1차 실사 저장됨 (${escapeHtml(prevFirstWorker || '-')}${sumTxt ? ' · ' + escapeHtml(sumTxt) : ''}) — 아래 카드 수정 후 <b>[⚡ 저장]</b>하면 1차 값이 바로 덮어쓰입니다.</div>
              <label class="recheck-opt-row">
                <input type="checkbox" id="chkSecondConfirm" onchange="syncRecheckSaveBtnLabels()">
                <span>2차 검수 확정으로 별도 기록할 때만 체크 (체크 시 [2차] 열에 반영)</span>
              </label>
            `
            : `
              <div>⚠️ 1차 오차·추가 발생 건 (1차 검수자: ${escapeHtml(prevFirstWorker || '-')}${sumTxt ? ' · ' + escapeHtml(sumTxt) : ''})</div>
              <label class="recheck-opt-row">
                <input type="checkbox" id="chkSecondConfirm" checked onchange="syncRecheckSaveBtnLabels()">
                <span><strong>✅ 2차 검수 확정으로 저장</strong> (1차 값 수정 시 이 체크를 해제하세요)</span>
              </label>
            `;
        } else {
          recheckBanner.className = 'recheck-banner';
          recheckBanner.innerHTML = '';
        }
      }

      renderFoundItemsList();
      refreshAutoEmptyOptionVisibility();
      resetInlineLocHistory(loc, matchedSys);
      resetAndRunAuditDiagnosis(loc, matchedSys);
      syncFlowOrderUI();
      syncRecheckSaveBtnLabels();
      document.getElementById('auditModal').classList.add('open');
    }

    // 다중 LOT 통합 수량 입력 <-> 개별 LOT 자동 배분 & 역동기화
    function setCombinedGroupQty(gIdx, totalQty) {
      const grp = currentMultiLotGroups[gIdx];
      if (!grp) return;
      const p = grp.pack > 0 ? grp.pack : 1;
      document.getElementById(`mLotBox_${gIdx}`).value = Math.floor(totalQty / p);
      document.getElementById(`mLotRem_${gIdx}`).value = totalQty % p;
      document.getElementById(`mLotAct_${gIdx}`).value = totalQty;
      distributeCombinedQtyToLots(gIdx, totalQty);
    }

    function stepCombinedBox(gIdx, delta) {
      const grp = currentMultiLotGroups[gIdx];
      if (!grp) return;
      const boxEl = document.getElementById(`mLotBox_${gIdx}`);
      boxEl.value = Math.max(0, (Number(boxEl.value) || 0) + delta);
      recalcCombinedFromBox(gIdx);
    }

    function recalcCombinedFromBox(gIdx) {
      const grp = currentMultiLotGroups[gIdx];
      if (!grp) return;
      const boxes = Number(document.getElementById(`mLotBox_${gIdx}`).value) || 0;
      const rem = Number(document.getElementById(`mLotRem_${gIdx}`).value) || 0;
      const total = (boxes * grp.pack) + rem;
      document.getElementById(`mLotAct_${gIdx}`).value = total;
      distributeCombinedQtyToLots(gIdx, total);
    }

    function recalcCombinedFromTotal(gIdx) {
      const grp = currentMultiLotGroups[gIdx];
      if (!grp) return;
      const total = Number(document.getElementById(`mLotAct_${gIdx}`).value) || 0;
      const p = grp.pack > 0 ? grp.pack : 1;
      document.getElementById(`mLotBox_${gIdx}`).value = Math.floor(total / p);
      document.getElementById(`mLotRem_${gIdx}`).value = total % p;
      distributeCombinedQtyToLots(gIdx, total);
    }

    function distributeCombinedQtyToLots(gIdx, totalQty) {
      const grp = currentMultiLotGroups[gIdx];
      if (!grp) return;
      let rem = Math.max(0, totalQty);
      const idxs = grp.indices;

      for (let i = 0; i < idxs.length; i++) {
        const rowIdx = idxs[i];
        const row = currentAuditModalRows[rowIdx];
        const p = row.packQty > 0 ? row.packQty : 1;
        let alloc = 0;
        if (i === idxs.length - 1) {
          alloc = rem;
        } else {
          alloc = Math.min(rem, row.sysQty);
          rem -= alloc;
        }
        document.getElementById(`auditBoxCnt_${rowIdx}`).value = Math.floor(alloc / p);
        document.getElementById(`auditRemCnt_${rowIdx}`).value = alloc % p;
        document.getElementById(`auditAct_${rowIdx}`).value = alloc;
        updateAuditDiffBadge(rowIdx, alloc, row.sysQty, true);
      }
      updateCombinedDiffBadge(gIdx, totalQty);
      refreshAutoEmptyOptionVisibility();
      refreshAuditDiagnosisLocal(false);
    }

    function syncCombinedGroupsFromLots() {
      currentMultiLotGroups.forEach((grp, gIdx) => {
        let sum = 0;
        grp.indices.forEach(rowIdx => {
          const el = document.getElementById(`auditAct_${rowIdx}`);
          if (el) sum += (Number(el.value) || 0);
        });
        const p = grp.pack > 0 ? grp.pack : 1;
        const bEl = document.getElementById(`mLotBox_${gIdx}`);
        const rEl = document.getElementById(`mLotRem_${gIdx}`);
        const aEl = document.getElementById(`mLotAct_${gIdx}`);
        if (bEl) bEl.value = Math.floor(sum / p);
        if (rEl) rEl.value = sum % p;
        if (aEl) aEl.value = sum;
        updateCombinedDiffBadge(gIdx, sum);
      });
    }

    function updateCombinedDiffBadge(gIdx, actualTotal) {
      const grp = currentMultiLotGroups[gIdx];
      if (!grp) return;
      const diff = actualTotal - grp.sysTotal;
      const pill = document.getElementById(`multiLotDiff_${gIdx}`);
      const box = document.getElementById(`multiLotBox_${gIdx}`);
      if (!pill || !box) return;

      if (diff === 0) {
        pill.textContent = '일치 (0)';
        pill.className = 'diff-pill diff-ok';
        box.className = 'multi-lot-master matched';
      } else if (diff > 0) {
        pill.textContent = `과잉 (+${diff.toLocaleString()})`;
        pill.className = 'diff-pill diff-plus';
        box.className = 'multi-lot-master has-diff';
      } else {
        pill.textContent = `부족 (${diff.toLocaleString()})`;
        pill.className = 'diff-pill diff-minus';
        box.className = 'multi-lot-master has-diff';
      }
    }

    function refreshAutoEmptyOptionVisibility() {
      const wrap = document.getElementById('auditAutoEmptyWrap');
      const chk = document.getElementById('chkAuditAutoEmpty');
      if (!wrap || !chk) return;
      if (currentAuditModalRows.length === 0) {
        wrap.style.display = 'none';
        return;
      }
      let totalSysAct = 0;
      currentAuditModalRows.forEach((_, idx) => {
        const el = document.getElementById(`auditAct_${idx}`);
        if (el) totalSysAct += (Number(el.value) || 0);
      });
      const isCompletelyEmpty = (totalSysAct === 0 && currentFoundItems.length === 0);
      wrap.style.display = isCompletelyEmpty ? 'flex' : 'none';
      if (isCompletelyEmpty) {
        chk.checked = true;
      }
    }

    function stepSysBox(idx, delta, pack, sysQty) {
      const boxEl = document.getElementById(`auditBoxCnt_${idx}`);
      if (!boxEl) return;
      const nextBox = Math.max(0, (Number(boxEl.value) || 0) + delta);
      boxEl.value = nextBox;
      recalcFromBox(idx, pack, sysQty);
    }

    function setAuditExact(idx, qty, pack) {
      const p = pack > 0 ? pack : 1;
      const boxEl = document.getElementById(`auditBoxCnt_${idx}`);
      const remEl = document.getElementById(`auditRemCnt_${idx}`);
      const actEl = document.getElementById(`auditAct_${idx}`);
      if (boxEl) boxEl.value = Math.floor(qty / p);
      if (remEl) remEl.value = qty % p;
      if (actEl) actEl.value = qty;
      updateAuditDiffBadge(idx, qty, currentAuditModalRows[idx].sysQty);
    }

    function recalcFromBox(idx, pack, sysQty) {
      const boxes = Number(document.getElementById(`auditBoxCnt_${idx}`).value) || 0;
      const rem = Number(document.getElementById(`auditRemCnt_${idx}`).value) || 0;
      const total = (boxes * pack) + rem;
      document.getElementById(`auditAct_${idx}`).value = total;
      updateAuditDiffBadge(idx, total, sysQty);
    }

    function recalcFromTotal(idx, pack, sysQty) {
      const total = Number(document.getElementById(`auditAct_${idx}`).value) || 0;
      const p = pack > 0 ? pack : 1;
      document.getElementById(`auditBoxCnt_${idx}`).value = Math.floor(total / p);
      document.getElementById(`auditRemCnt_${idx}`).value = total % p;
      updateAuditDiffBadge(idx, total, sysQty);
    }

    function updateAuditDiffBadge(idx, actualQty, sysQty, skipSyncCombined) {
      const diff = actualQty - sysQty;
      const pill = document.getElementById(`auditDiff_${idx}`);
      const box = document.getElementById(`auditBox_${idx}`);
      if (!pill || !box) return;

      if (diff === 0) {
        pill.textContent = '일치 (0)';
        pill.className = 'diff-pill diff-ok';
        box.className = 'audit-item-box matched';
      } else if (diff > 0) {
        pill.textContent = `과잉 (+${diff.toLocaleString()})`;
        pill.className = 'diff-pill diff-plus';
        box.className = 'audit-item-box has-diff';
      } else {
        pill.textContent = `부족 (${diff.toLocaleString()})`;
        pill.className = 'diff-pill diff-minus';
        box.className = 'audit-item-box has-diff';
      }

      if (!skipSyncCombined) {
        syncCombinedGroupsFromLots();
        refreshAutoEmptyOptionVisibility();
        refreshAuditDiagnosisLocal(false);
      }
    }

    function toggleAuditMemoChip(el, text) {
      const input = document.getElementById('auditModalMemo');
      const active = el.classList.toggle('active');
      if (active) {
        input.value = input.value ? `${input.value}, ${text}` : text;
      } else {
        input.value = input.value.split(',').map(s => s.trim()).filter(s => s !== text).join(', ');
      }
    }

    // 원터치 [다른 품목으로 교체]: 기존 전산 품목 전부 0 처리 + 실물 라벨 스캔창 즉시 열기
    function triggerSwapItemMode() {
      currentAuditModalRows.forEach((row, idx) => {
        const pack = row.packQty > 0 ? row.packQty : 1;
        setAuditExact(idx, 0, pack);
      });

      const memoEl = document.getElementById('auditModalMemo');
      if (!memoEl.value.includes('오적치')) {
        memoEl.value = memoEl.value ? `${memoEl.value}, 오적치(품목교체)` : '오적치(품목교체)';
      }

      openFoundItemPanel(true);
      showToast('기존 전산 품목 0 처리됨 · 실물 라벨을 스캔하세요');
    }

    function openFoundItemPanel(isSwap) {
      const wrap = document.getElementById('auditExtraWrap');
      wrap.style.display = 'block';
      document.getElementById('foundPanelTitle').textContent = isSwap
        ? '🔄 교체된 실물 라벨 스캔 / 검색'
        : '➕ 추가 실물 라벨 스캔 / 검색';
      document.getElementById('physicalMatchChoices').style.display = 'none';
      document.getElementById('foundAcDropdown').classList.remove('open');
      wrap.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    function closeFoundItemPanel() {
      stopPhysicalScan(false);
      document.getElementById('auditExtraWrap').style.display = 'none';
      document.getElementById('foundAcDropdown').classList.remove('open');
      document.getElementById('physicalMatchChoices').style.display = 'none';
    }

    // ================= 인라인 바코드 + 라벨 글자(OCR) 겸용 판독기 =================
    let ocrWorkerInstance = null;
    let ocrKorWorkerInstance = null;
    let isOcrRunning = false;
    let isOcrWideMode = false;

    async function togglePhysicalScan() {
      if (scanTargetMode === 'physical') {
        stopPhysicalScan(true);
      } else {
        await startPhysicalScan(false);
      }
    }

    async function startOcrCameraMode() {
      await startPhysicalScan(true);
    }

    async function setZoomLevel(targetZoom) {
      if (!isScanning || zoomSteps.length === 0) return;
      const idx = zoomSteps.indexOf(targetZoom);
      if (idx >= 0) currentZoomIdx = idx;
      const val = zoomSteps[currentZoomIdx];
      try {
        if ((activeEngine === 'native' || activeEngine === 'ios-stream') && nativeTrack) {
          await nativeTrack.applyConstraints({ advanced: [{ zoom: val }] });
        } else if (activeEngine === 'html5' && html5QrCode) {
          const caps = html5QrCode.getRunningTrackCameraCapabilities();
          await caps.zoomFeature().apply(val);
        }
        const zBtn = document.getElementById('btnZoom');
        if (zBtn) zBtn.textContent = `🔍 ${val.toFixed(1)}x`;
        const inZ = document.getElementById('btnInlineZoom');
        if (inZ) inZ.textContent = val <= 1.05 ? '🔍 1.0x (넓게)' : `🔍 ${val.toFixed(1)}x`;
      } catch (e) {}
    }

    async function cycleInlineZoom() {
      await cycleZoom();
      const val = zoomSteps[currentZoomIdx] || 1.0;
      const inZ = document.getElementById('btnInlineZoom');
      if (inZ) inZ.textContent = val <= 1.05 ? '🔍 1.0x (넓게)' : `🔍 ${val.toFixed(1)}x`;
    }

    async function startPhysicalScan(forOcr) {
      const slot = document.getElementById('inlineAuditScannerSlot');
      const wrap = document.getElementById('scannerWrap');
      const btn = document.getElementById('btnPhysicalScanToggle');
      const ocrBar = document.getElementById('ocrCaptureBar');
      const ocrBox = document.getElementById('ocrStatusBox');
      const inlineTools = document.getElementById('inlineCamTools');
      const aimOverlay = document.getElementById('aimOverlay');
      const laserLine = document.getElementById('laserLine');
      if (!slot || !wrap) return;

      scanTargetMode = 'physical';
      isOcrWideMode = !!forOcr;
      slot.appendChild(wrap);
      wrap.classList.toggle('ocr-wide', isOcrWideMode);

      btn.textContent = '⏹ 카메라 닫기';
      btn.classList.add('scanning');
      if (ocrBar) ocrBar.style.display = 'flex';
      if (inlineTools) inlineTools.style.display = 'flex';
      if (ocrBox) ocrBox.style.display = 'none';

      if (!isScanning) {
        await startCamera();
      }

      if (isOcrWideMode) {
        // 글자 라벨 읽기 모드: 1.0x 넓은 화각으로 자동 전환 & 바코드 좁은 슬릿 가림막 해제
        await setZoomLevel(1.0);
        if (aimOverlay) aimOverlay.style.display = 'none';
        if (laserLine) laserLine.style.display = 'none';
        updateHud('라벨 표 전체가 보이게 맞춘 뒤 [📸 지금 라벨 글자 판독]을 누르세요');
      } else {
        if (activeEngine === 'native' && aimOverlay) aimOverlay.style.display = 'flex';
        if (laserLine) laserLine.style.display = 'block';
        updateHud('바코드를 비추거나, 바코드가 없으면 [📸 지금 라벨 글자 판독]을 누르세요');
      }

      const inZ = document.getElementById('btnInlineZoom');
      if (inZ) {
        const curZ = zoomSteps[currentZoomIdx] || 1.0;
        inZ.textContent = curZ <= 1.05 ? '🔍 1.0x (넓게)' : `🔍 ${curZ.toFixed(1)}x`;
      }
    }

    function stopPhysicalScan(keepOpen) {
      scanTargetMode = 'location';
      isOcrWideMode = false;
      const host = document.getElementById('sharedScannerHost');
      const wrap = document.getElementById('scannerWrap');
      const controls = host ? host.querySelector('.cam-controls') : null;
      if (wrap) wrap.classList.remove('ocr-wide');
      if (host && wrap && wrap.parentElement !== host) {
        if (controls) host.insertBefore(wrap, controls);
        else host.appendChild(wrap);
      }
      const btn = document.getElementById('btnPhysicalScanToggle');
      if (btn) {
        btn.textContent = '📷 바코드 스캔';
        btn.classList.remove('scanning');
      }
      const ocrBar = document.getElementById('ocrCaptureBar');
      if (ocrBar) ocrBar.style.display = 'none';
      const inlineTools = document.getElementById('inlineCamTools');
      if (inlineTools) inlineTools.style.display = 'none';

      if (isScanning) {
        if (activeEngine === 'native') {
          const aimOverlay = document.getElementById('aimOverlay');
          if (aimOverlay) aimOverlay.style.display = 'flex';
        }
        const laserLine = document.getElementById('laserLine');
        if (laserLine) laserLine.style.display = 'block';
        if (!isModalOpen) {
          updateHud('빨간 가로선에 바코드 1개를 맞추세요 (15~25cm 거리 권장)');
        }
      }
    }

    // OCR 오인식 보정(0/O, 1/I/L, 5/S, 8/B 및 하이픈/언더바 통일) 포함 전산 품목코드 매칭
    function matchSkuFromOcrText(rawText) {
      const upper = String(rawText || '').toUpperCase();
      // 품목코드 후보 토큰 추출 (예: GLMX081, GLMX120, EUMX150-V01, AEMX001_V02, BB0047, 2MX00037)
      const tokens = upper.match(/[A-Z0-9]{2,6}\d{2,5}(?:[_-][A-Z0-9]{1,4})?/g) || [];
      const cleanTokens = tokens.map(t => t.replace(/[^A-Z0-9_-]/g, ''));
      const normSep = (s) => String(s || '').toUpperCase().replace(/[-_]/g, '');

      // 1) 전산재고 카탈로그(auditSkuCatalog)에서 정확 일치 (- / _ 구분 무시: EUMX150-V01 == EUMX150_V01)
      for (const tok of cleanTokens) {
        const nTok = normSep(tok);
        const exact = auditSkuCatalog.find(s => normSep(s.skuId) === nTok);
        if (exact) return { matchedCatalog: exact, rawSku: exact.skuId };
      }

      // 2) Prefix 일치 (예: 라벨엔 GLMX120, 전산엔 GLMX120_V01 또는 그 반대)
      for (const tok of cleanTokens) {
        const nTok = normSep(tok);
        if (nTok.length < 5) continue;
        const pref = auditSkuCatalog.find(s => {
          const cid = normSep(s.skuId);
          return cid.startsWith(nTok) || nTok.startsWith(cid);
        });
        if (pref) return { matchedCatalog: pref, rawSku: pref.skuId };
      }

      // 3) 랩 반사광으로 인한 글자 유사 오인식 보정 (O<->0, I/L<->1, S<->5, B<->8, Z<->2, C<->E)
      const skeleton = (s) => normSep(s)
        .replace(/O/g, '0')
        .replace(/[IL]/g, '1')
        .replace(/S/g, '5')
        .replace(/B/g, '8')
        .replace(/Z/g, '2');

      for (const tok of cleanTokens) {
        const skTok = skeleton(tok);
        if (skTok.length < 5) continue;
        const fuzzy = auditSkuCatalog.find(s => skeleton(s.skuId) === skTok);
        if (fuzzy) return { matchedCatalog: fuzzy, rawSku: fuzzy.skuId };
      }

      // 4) 전산에 아직 없는 신규 품목이라도 품목코드 형태 토큰이 있으면 그대로 추출
      const likelySku = cleanTokens.find(t => /^[A-Z]{2,5}\d{3,5}(?:[_-][A-Z0-9]+)?$/.test(t) && !/^EXP|^MFG|^LOT|^202\d/.test(t));
      return { matchedCatalog: null, rawSku: likelySku || '' };
    }

    function extractSpacedBarcodeFromText(rawText) {
      const s = String(rawText || '');
      // 1) 880 한국 표준 EAN-13 (공백/하이픈 허용: "8 809625 249144", "8809625249144")
      const m880 = s.match(/(?:^|[^\d])(8\s*8\s*0(?:[\s\-]*\d){10})(?:[^\d]|$)/);
      if (m880) {
        const clean = m880[1].replace(/\D/g, '');
        if (clean.length === 13) return clean;
      }
      // 2) 일반 EAN-13 공백 분할 패턴 (예: "8 809625 249144")
      const mSpaced = s.match(/(?:^|[^\d])(\d\s+\d{6}\s+\d{6})(?:[^\d]|$)/);
      if (mSpaced) {
        const clean = mSpaced[1].replace(/\D/g, '');
        if (clean.length === 13) return clean;
      }
      // 3) 연속 13자리 숫자
      const m13 = s.match(/\b(\d{13})\b/);
      if (m13) return m13[1];
      return '';
    }

    function parseBoxLabelOcrFields(rawText) {
      const upper = String(rawText || '').toUpperCase();
      const skuMatch = matchSkuFromOcrText(upper);

      // 입수량 추출 (예: 50EA, 20 EA, 180EA, 120EA/30PACK)
      let packFromLabel = 0;
      const eaMatch = upper.match(/(?:^|[^\d])(\d{1,4})\s*EA\b/);
      if (eaMatch) {
        packFromLabel = parseInt(eaMatch[1], 10) || 0;
      }

      // 사용기한 추출 (EXP 07.09.2029 또는 EXP 없는 Expiration Date 11.05.2029 / 2027.08.20)
      let expDate = '';
      const expMatch = upper.match(/EXP(?:IRATION\s*DATE)?[\s:|.\-]*(\d{2,4}[.\-/]\d{1,2}[.\-/]\d{2,4})/);
      if (expMatch) {
        expDate = expMatch[1];
      } else {
        const allDates = upper.match(/\b\d{2}[.\-/]\d{2}[.\-/]20\d{2}\b|\b20\d{2}[.\-/]\d{2}[.\-/]\d{2}\b/g) || [];
        if (allDates.length >= 2) {
          expDate = allDates[allDates.length - 1];
        }
      }

      // 제조 LOT 번호 추출 (예: LOT 번호 CGG011, Lot no. SGZ, LOT 254DM)
      let mfgLot = '';
      const lines = upper.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].includes('LOT')) {
          const after = lines[i].replace(/.*LOT(?:\s*NO\.?|\s*NUMBER|\s*번호)?[\s:|.\-]*/i, '').trim();
          const tok = after.match(/^([A-Z0-9-]{2,16})/);
          if (tok && tok[1] !== 'NUMBER' && tok[1] !== 'NO') {
            mfgLot = tok[1];
            break;
          } else if (lines[i + 1]) {
            const nextTok = lines[i + 1].replace(/^[|\[\]_:\-\s]+/, '').match(/^([A-Z0-9-]{2,16})/);
            if (nextTok && nextTok[1] !== 'NUMBER' && nextTok[1] !== 'NO') {
              mfgLot = nextTok[1];
              break;
            }
          }
        }
      }

      // 라벨 내 바코드 숫자(13자리, 공백 포함 허용)
      const barcodeNum = extractSpacedBarcodeFromText(upper);

      return {
        matchedCatalog: skuMatch.matchedCatalog,
        rawSku: skuMatch.rawSku,
        packFromLabel: packFromLabel,
        expDate: expDate,
        mfgLot: mfgLot,
        barcodeNum: barcodeNum
      };
    }

    // ================= v41.8: 1층 롬앤/아시아 박스 라벨 전용 한글+영문 OCR 파서 (열분리·오인식 보강) =================
    function parse1FBoxLabelOcrFields(rawText, detectedBarcode) {
      const text = String(rawText || '');
      const lines = text.split(/\r?\n/)
        .map(l => l.replace(/[|｜\[\]{}]+/g, ' ').replace(/\s+/g, ' ').trim())
        .filter(Boolean);

      // 1) 바코드: 카메라 BarcodeDetector 직접 인식 최우선 -> 텍스트 13자리(공백 포함) 폴백
      const cleanDetected = String(detectedBarcode || '').replace(/\s+/g, '').trim().toUpperCase();
      const barcode = cleanDetected || extractSpacedBarcodeFromText(text);

      // 2) 입수량 추출 헬퍼 (180EA, 18OEA, 180FA, 180개, 180바 등 OCR 오인식 보정)
      const extractQty1F = (src) => {
        const up = String(src || '').replace(/[|｜\[\](){}_]+/g, ' ').toUpperCase();
        const fixed = up.replace(/(^|[^\w])([0-9OIL]{1,4})\s*(?:EA|FA|E4|CA|BA|GA|PCS|PC)(?=$|[^A-Z0-9])/g, (_, p1, numStr) => {
          const cleanNum = numStr.replace(/O/g, '0').replace(/[IL]/g, '1');
          return `${p1}${cleanNum}EA`;
        });
        const mEa = fixed.match(/(?:^|[^\d])(\d{1,4})\s*(?:EA|개|입|바)(?=$|[^A-Z0-9가-힣])/);
        if (mEa) {
          const v = parseInt(mEa[1], 10) || 0;
          if (v >= 1 && v <= 9999 && !(v >= 2020 && v <= 2035)) return v;
        }
        return 0;
      };

      let packQty = extractQty1F(text);
      if (!packQty) {
        for (let i = 0; i < lines.length; i++) {
          if (/수량|QTY/i.test(lines[i])) {
            const nums = (lines[i].match(/\b(\d{1,4})\b/g) || []).map(Number).filter(v => v >= 1 && v <= 9999 && !(v >= 2020 && v <= 2035));
            if (nums.length > 0) { packQty = nums[nums.length - 1]; break; }
            if (lines[i + 1] && !/바코드|BAR|20\d{2}/i.test(lines[i + 1])) {
              const nums2 = (lines[i + 1].match(/\b(\d{1,4})\b/g) || []).map(Number).filter(v => v >= 1 && v <= 9999 && !(v >= 2020 && v <= 2035));
              if (nums2.length > 0) { packQty = nums2[0]; break; }
            }
          }
        }
      }

      // 3) 사용기한 / 유통일자 (YYYY.MM.DD — 제조일자와 사용기한이 둘 다 있으면 더 늦은 날짜 선택)
      const normYmdDot = (raw) => {
        const m1 = String(raw || '').match(/^(20\d{2})[.\-/](\d{1,2})[.\-/](\d{1,2})$/);
        if (m1) return `${m1[1]}.${m1[2].padStart(2, '0')}.${m1[3].padStart(2, '0')}`;
        const m2 = String(raw || '').match(/^(\d{1,2})[.\-/](\d{1,2})[.\-/](20\d{2})$/);
        if (m2) return `${m2[3]}.${m2[2].padStart(2, '0')}.${m2[1].padStart(2, '0')}`;
        return '';
      };
      const allDatesFound = [];
      const dateRe = /\b(20\d{2}[.\-/]\d{1,2}[.\-/]\d{1,2}|\d{1,2}[.\-/]\d{1,2}[.\-/]20\d{2})\b/g;
      let dm;
      while ((dm = dateRe.exec(text)) !== null) {
        const nd = normYmdDot(dm[1]);
        if (nd && !allDatesFound.includes(nd)) allDatesFound.push(nd);
      }
      allDatesFound.sort();

      let expDate = '';
      for (let i = 0; i < lines.length; i++) {
        if (/사용기한|유통기한|유통일자|EXPIR|EXP\b/i.test(lines[i])) {
          const mSame = lines[i].match(/\b(20\d{2}[.\-/]\d{1,2}[.\-/]\d{1,2}|\d{1,2}[.\-/]\d{1,2}[.\-/]20\d{2})\b/);
          if (mSame) { expDate = normYmdDot(mSame[1]); break; }
          if (lines[i - 1]) {
            const mPrev = lines[i - 1].match(/\b(20\d{2}[.\-/]\d{1,2}[.\-/]\d{1,2}|\d{1,2}[.\-/]\d{1,2}[.\-/]20\d{2})\b/);
            if (mPrev && !/제조|PACKING|MFG/i.test(lines[i - 1])) { expDate = normYmdDot(mPrev[1]); break; }
          }
          if (lines[i + 1]) {
            const mNext = lines[i + 1].match(/\b(20\d{2}[.\-/]\d{1,2}[.\-/]\d{1,2}|\d{1,2}[.\-/]\d{1,2}[.\-/]20\d{2})\b/);
            if (mNext) { expDate = normYmdDot(mNext[1]); break; }
          }
        }
      }
      if (!expDate && allDatesFound.length >= 2) {
        expDate = allDatesFound[allDatesFound.length - 1];
      } else if (!expDate && allDatesFound.length === 1) {
        expDate = allDatesFound[0];
      }

      // 4) 로트번호 / Lot no. + 열분리 시퀀스 폴백 (마지막 날짜 행 아래 1~4줄에서 LOT·입수량 순차 추출)
      const LOT_STOP = new Set([
        'LOT', 'NO', 'NUMBER', 'QTY', 'EA', 'PCS', 'PC', 'DATE', 'EXP', 'EXPIRATION',
        'PACKING', 'MFG', 'PRODUCT', 'NAME', 'ITEM', 'BAR', 'CODE', 'BARCODE', 'BOX',
        'PACK', 'UNIT', 'TOTAL', 'ROM', 'ND', 'ROMAND', 'TINT', 'JUICY', 'LASTING',
        'MADE', 'KOREA', 'IN', 'THE', 'OF', 'AND', 'FOR', 'NET', 'WT', 'NO1', 'NO2'
      ]);
      const pickLotToken = (str) => {
        const cleaned = String(str || '')
          .replace(/로트번호|로트|LOT\s*NO\.?|LOT\s*NUMBER|LOT/gi, ' ')
          .replace(/[^A-Za-z0-9\- ]/g, ' ')
          .trim()
          .toUpperCase();
        const toks = cleaned.split(/\s+/).filter(Boolean);
        for (const tk of toks) {
          if (LOT_STOP.has(tk)) continue;
          if (/^\d{4}$/.test(tk) && (tk.startsWith('20') || tk.startsWith('19'))) continue;
          if (/^\d{1,4}(?:EA|FA|E4|PCS|PC|ML|G|MG)$/.test(tk)) continue;
          if (/^880\d+$/.test(tk) || /^\d{6,}$/.test(tk)) continue;
          if (/^[A-Z0-9][A-Z0-9\-]{1,13}$/.test(tk) && /[A-Z]/.test(tk)) return tk;
        }
        return '';
      };

      let lot = '';
      for (let i = 0; i < lines.length; i++) {
        if (/로트|LOT/i.test(lines[i])) {
          lot = pickLotToken(lines[i]);
          if (lot) break;
          if (lines[i + 1] && !/수량|QTY|바코드|BAR|20\d{2}/i.test(lines[i + 1])) {
            lot = pickLotToken(lines[i + 1]);
            if (lot) break;
          }
          if (lines[i - 1] && !/사용기한|EXPIR|제조|PACKING|20\d{2}/i.test(lines[i - 1])) {
            lot = pickLotToken(lines[i - 1]);
            if (lot) break;
          }
        }
      }

      // 표가 왼쪽 열 / 오른쪽 열로 나뉘어 읽힌 경우: 마지막 날짜 값(예: 2027.08.20) 바로 아래 1~4줄에서 LOT & 입수량 추출
      let lastDateIdx = -1;
      for (let i = 0; i < lines.length; i++) {
        if (/\b(20\d{2}[.\-/]\d{1,2}[.\-/]\d{1,2}|\d{1,2}[.\-/]\d{1,2}[.\-/]20\d{2})\b/.test(lines[i])) {
          lastDateIdx = i;
        }
      }
      if (lastDateIdx >= 0) {
        for (let k = lastDateIdx + 1; k < Math.min(lines.length, lastDateIdx + 5); k++) {
          const ln = lines[k];
          if (/바코드|BAR\s*CODE/i.test(ln) || extractSpacedBarcodeFromText(ln)) break;
          const qLine = extractQty1F(ln);
          if (!lot && !qLine) {
            const cand = pickLotToken(ln);
            if (cand && cand.length >= 2 && cand.length <= 10) {
              lot = cand;
              continue;
            }
          }
          if (!packQty) {
            if (qLine) { packQty = qLine; continue; }
            const mPure = ln.match(/^\s*(\d{1,4})\s*[A-Za-z가-힣]{0,2}\s*$/);
            if (mPure) {
              const v = parseInt(mPure[1], 10) || 0;
              if (v >= 2 && v <= 5000 && !(v >= 2020 && v <= 2035)) {
                packQty = v;
              }
            }
          }
        }
      }

      // 5) 제품명 / Product Name (한글 제품명 최우선, 없으면 영문 제품명 조합)
      const headerStopRe = /제조일자|제조일|PACKING\s*DATE|MFG|사용기한|유통기한|유통일자|EXPIRATION|로트번호|LOT\s*NO|수량|\bQTY\b|바코드|BAR\s*CODE|\b20\d{2}[.\-/]\d{1,2}[.\-/]\d{1,2}\b/i;
      const labelPrefixRe = /^(?:제\s*품\s*명|품\s*목\s*명|상\s*품\s*명|PRODUCT\s*NAME|ITEM\s*NAME)\s*[:.\-_]?\s*/i;
      const korCandidates = [];
      const engCandidates = [];

      for (let i = 0; i < lines.length; i++) {
        const rawL = lines[i];
        if (headerStopRe.test(rawL)) {
          if (korCandidates.length > 0 || engCandidates.length > 0) break;
          continue;
        }
        let cleaned = rawL
          .replace(labelPrefixRe, '')
          .replace(/(?:제\s*품\s*명|PRODUCT\s*NAME)/gi, '')
          .replace(/^[:.\-_\s]+|[:.\-_\s]+$/g, '')
          .trim();
        if (!cleaned || cleaned.length < 2) continue;
        if (/^[\d\s.\-/]+$/.test(cleaned)) continue;

        if (/[가-힣]/.test(cleaned)) {
          // 한글 제품명 앞뒤 표 테두리 찌꺼기 알파벳 1자 제거
          cleaned = cleaned.replace(/^[A-Za-z]\s+(?=[가-힣])/, '').replace(/\s+[A-Za-z]$/, '').trim();
          if (cleaned.length >= 2) korCandidates.push(cleaned);
        } else if (/[A-Za-z]{2,}/.test(cleaned)) {
          engCandidates.push(cleaned);
        }
      }

      let productName = '';
      if (korCandidates.length > 0) {
        productName = korCandidates.slice(0, 2).join(' ').replace(/\s+/g, ' ').trim();
      } else if (engCandidates.length > 0) {
        productName = engCandidates.slice(0, 2).join(' ').replace(/\s+/g, ' ').trim();
      }

      return {
        barcode: barcode,
        productName: productName,
        expDate: expDate,
        lot: lot,
        packQty: packQty
      };
    }

    async function detectBarcodeFromCapturedCanvas(canvasEl) {
      if (!canvasEl || !('BarcodeDetector' in window)) return '';
      try {
        let det = (typeof nativeDetector !== 'undefined' && nativeDetector) ? nativeDetector : null;
        if (!det) {
          const supported = await window.BarcodeDetector.getSupportedFormats();
          const pref = ['ean_13', 'ean_8', 'code_128', 'code_39', 'upc_a', 'upc_e'].filter(f => supported.includes(f));
          det = new window.BarcodeDetector({ formats: pref.length > 0 ? pref : supported });
        }
        const found = await det.detect(canvasEl);
        if (!found || found.length === 0) return '';
        const vals = found.map(b => String(b.rawValue || '').trim().toUpperCase()).filter(Boolean);
        // 로케이션 코드 제외, 880/EAN-13 우선 반환
        const nonLoc = vals.filter(v => !/^(B?\d+F)-[A-Z0-9]+-[A-Z0-9]+/i.test(v) && !/^B\d{1,2}-\d{1,2}-\d{1,2}$/i.test(v));
        const ean = nonLoc.find(v => /^(880\d{10}|\d{13})$/.test(v));
        return ean || nonLoc[0] || '';
      } catch (e) {
        return '';
      }
    }

    async function captureAndReadLabelOcr() {
      if (isOcrRunning) return;
      const statusBox = document.getElementById('ocrStatusBox');
      const snapBtn = document.getElementById('btnRunOcrSnap');
      const is1FMode = (selectedFloor === '1F' || String(currentAuditLoc || '').startsWith('1F-'));

      statusBox.style.display = 'block';
      statusBox.textContent = is1FMode
        ? (ocrKorWorkerInstance
            ? '⏳ 1층 라벨(한글+영문+바코드) 판독 중... (약 1~2초)'
            : '⏳ 1층 한글+영문 라벨 인식 엔진 로딩 중... (최초 1회 약 3~5초)')
        : '⏳ 라벨 전체 글자 판독 중... (약 1~2초)';

      try {
        if (typeof Tesseract === 'undefined') {
          throw new Error('글자 인식 엔진을 불러오는 중입니다. 2초 후 다시 눌러주세요.');
        }

        const video = document.getElementById('nativeVideo').style.display !== 'none'
          ? document.getElementById('nativeVideo')
          : document.querySelector('#reader video');

        if (!video || video.readyState < 2 || !video.videoWidth) {
          throw new Error('카메라 화면이 아직 준비되지 않았습니다.');
        }

        isOcrRunning = true;
        if (snapBtn) snapBtn.disabled = true;

        // 화면 전체 영역(96% x 94%) 캡처: 원본 캔버스(바코드 인식용) + 대비강조 캔버스(OCR용)
        const vw = video.videoWidth;
        const vh = video.videoHeight;
        const cropW = Math.floor(vw * 0.96);
        const cropH = Math.floor(vh * 0.94);
        const sx = Math.floor((vw - cropW) / 2);
        const sy = Math.floor((vh - cropH) / 2);

        const rawCanvas = document.createElement('canvas');
        const targetW = Math.min(1440, cropW);
        const scale = targetW / cropW;
        rawCanvas.width = targetW;
        rawCanvas.height = Math.floor(cropH * scale);
        const rawCtx = rawCanvas.getContext('2d');
        rawCtx.drawImage(video, sx, sy, cropW, cropH, 0, 0, rawCanvas.width, rawCanvas.height);

        // 1단계: 캡처된 전체 라벨 프레임에서 바코드(EAN-13 등) 즉시 병행 판독
        const detectedBcPromise = detectBarcodeFromCapturedCanvas(rawCanvas);

        const canvas = document.createElement('canvas');
        canvas.width = rawCanvas.width;
        canvas.height = rawCanvas.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(rawCanvas, 0, 0);

        // 그레이스케일 + 대비 강조 (비닐 포장 반사 · 박스 음영 보정)
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const d = imgData.data;
        for (let i = 0; i < d.length; i += 4) {
          const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          const contrasted = Math.max(0, Math.min(255, (gray - 128) * 1.45 + 128));
          d[i] = contrasted;
          d[i + 1] = contrasted;
          d[i + 2] = contrasted;
        }
        ctx.putImageData(imgData, 0, 0);

        // ================= 1층 전용: 한글+영문 라벨 전체 판독 분기 =================
        if (is1FMode) {
          let activeWorker = null;
          let usedKor = false;
          try {
            if (!ocrKorWorkerInstance) {
              ocrKorWorkerInstance = await Tesseract.createWorker('kor+eng');
            }
            activeWorker = ocrKorWorkerInstance;
            usedKor = true;
          } catch (korErr) {
            if (!ocrWorkerInstance) {
              ocrWorkerInstance = await Tesseract.createWorker('eng');
            }
            activeWorker = ocrWorkerInstance;
          }

          const [ret1F, detectedBc] = await Promise.all([
            activeWorker.recognize(canvas),
            detectedBcPromise
          ]);
          const text1F = (ret1F && ret1F.data && ret1F.data.text) ? ret1F.data.text : '';
          const p1f = parse1FBoxLabelOcrFields(text1F, detectedBc);

          const hasAny1F = !!(p1f.barcode || p1f.productName || p1f.expDate || p1f.lot || p1f.packQty > 0);
          if (!hasAny1F) {
            statusBox.innerHTML = '⚠️ 1층 라벨 표를 또렷하게 읽지 못했습니다. <b>라벨 표가 화면에 꽉 차도록 가까이 맞춘 뒤</b> 다시 눌러 주세요.';
            return;
          }

          const dictHit = p1f.barcode ? lookup1FBarcodeDict(p1f.barcode) : null;
          const finalBc = p1f.barcode || '';
          const finalName = (dictHit && dictHit.skuName)
            ? dictHit.skuName
            : (p1f.productName || (finalBc ? `미등록 바코드 (${finalBc})` : ''));
          const finalExp = p1f.expDate || (dictHit ? (dictHit.expDate || '') : '');
          const finalLot = p1f.lot || (dictHit ? (dictHit.lot || '') : '');
          const finalPack = p1f.packQty > 0
            ? p1f.packQty
            : ((dictHit && Number(dictHit.packQty) > 0) ? Number(dictHit.packQty) : 1);

          stopPhysicalScan(true);
          playBeep(1550, 0.08);

          addFoundItemEntry({
            skuId: finalBc,
            skuName: finalName,
            lot: finalLot,
            expDate: finalExp,
            palletId: '',
            originLoc: '',
            packQty: finalPack,
            actualQty: finalPack,
            sourceLabel: `🔤 1층 라벨 판독${finalBc ? ' (' + finalBc + ')' : ''}${usedKor ? '' : ' [영문]'}`
          });

          const summaryParts = [
            finalBc ? `<b>[${escapeHtml(finalBc)}]</b>` : '<b style="color:#fbbf24;">[바코드 확인]</b>',
            finalName ? escapeHtml(finalName) : '제품명 입력 필요',
            finalExp ? `유통 <b>${escapeHtml(finalExp)}</b>` : '',
            finalLot ? `LOT <b>${escapeHtml(finalLot)}</b>` : '',
            `입수 <b>${finalPack}EA</b>`
          ].filter(Boolean);

          statusBox.style.display = 'block';
          statusBox.innerHTML = `✅ 판독 완료: ${summaryParts.join(' · ')}`;
          showToast(`🔤 1층 라벨 인식 완료! (입수 ${finalPack}EA · 박스 수만 확인)`);
          return;
        }

        // ================= 기존 3층/2층: 영문 품목코드 라벨 판독 =================
        if (!ocrWorkerInstance) {
          ocrWorkerInstance = await Tesseract.createWorker('eng');
        }
        const [ret, detectedBc3F] = await Promise.all([
          ocrWorkerInstance.recognize(canvas),
          detectedBcPromise
        ]);
        const text = (ret && ret.data && ret.data.text) ? ret.data.text : '';
        const parsed = parseBoxLabelOcrFields(text);
        if (!parsed.barcodeNum && detectedBc3F) parsed.barcodeNum = detectedBc3F;

        if (!parsed.matchedCatalog && !parsed.rawSku && !parsed.barcodeNum) {
          statusBox.innerHTML = '⚠️ 라벨 글자를 또렷하게 읽지 못했습니다. <b>라벨 표 전체가 보이게 맞춘 뒤</b> 다시 눌러주시거나 아래 검색창에 숫자 3자리(예: 150)를 입력해 주세요.';
          return;
        }

        // 바코드 숫자만 읽힌 경우 기존 바코드 매칭으로 연결
        if (!parsed.matchedCatalog && !parsed.rawSku && parsed.barcodeNum) {
          statusBox.style.display = 'none';
          handlePhysicalBarcodeScanned(parsed.barcodeNum);
          return;
        }

        stopPhysicalScan(true);
        playBeep(1550, 0.08);

        const cat = parsed.matchedCatalog;
        const finalSkuId = cat ? cat.skuId : parsed.rawSku;
        const finalSkuName = cat ? cat.skuName : `${parsed.rawSku} (라벨 판독)`;
        const finalPack = parsed.packFromLabel > 0
          ? parsed.packFromLabel
          : (cat && cat.packQty > 0 ? cat.packQty : 1);

        const lotDetail = [
          parsed.mfgLot ? `제조LOT:${parsed.mfgLot}` : '',
          parsed.expDate ? `EXP:${parsed.expDate}` : ''
        ].filter(Boolean).join(' / ');

        addFoundItemEntry({
          skuId: finalSkuId,
          skuName: finalSkuName,
          lot: lotDetail,
          expDate: parsed.expDate || '',
          palletId: '',
          originLoc: '',
          packQty: finalPack,
          actualQty: finalPack,
          sourceLabel: `🔤 라벨 글자 판독 (${finalSkuId})`
        });

        statusBox.style.display = 'block';
        statusBox.innerHTML = `✅ 판독 완료: <b>[${escapeHtml(finalSkuId)}]</b> ${escapeHtml(finalSkuName)} · 입수 <b>${finalPack}EA</b>${lotDetail ? ' · ' + escapeHtml(lotDetail) : ''}`;
        showToast(`🔤 라벨 인식: ${finalSkuId} (입수 ${finalPack}EA)`);
      } catch (err) {
        statusBox.style.display = 'block';
        statusBox.textContent = `⚠️ 글자 판독 오류: ${err.message || err}`;
      } finally {
        isOcrRunning = false;
        if (snapBtn) snapBtn.disabled = false;
      }
    }

    function handlePhysicalBarcodeScanned(rawCode) {
      const code = String(rawCode || '').trim().toUpperCase();
      stopPhysicalScan(true);

      // 로케이션 바코드를 실수로 다시 찍은 경우 안내
      if (/^(B?\d+F)-[A-Z0-9]+-[A-Z0-9]+/i.test(code) || (selectedFloor === '1F' && /^B\d{1,2}-\d{1,2}-\d{1,2}$/i.test(code))) {
        showToast(`로케이션 코드(${code})가 찍혔습니다. 박스/파렛트 라벨을 찍어주세요.`);
        return;
      }

      const choicesBox = document.getElementById('physicalMatchChoices');
      choicesBox.style.display = 'none';
      choicesBox.innerHTML = '';

      // 1순위: 파렛트 ID 매칭 (예: BB2026110900281, ABW1030421, 2F033E 등)
      const palMatches = auditPalletIndex.get(code) || [];
      if (palMatches.length > 0) {
        // 같은 SKU+LOT 중복 제거
        const uniqMap = new Map();
        palMatches.forEach(r => {
          const k = `${r.skuId}|${r.lot}|${r.loc}`;
          if (!uniqMap.has(k)) uniqMap.set(k, r);
        });
        const uniqList = Array.from(uniqMap.values());

        if (uniqList.length === 1) {
          const m = uniqList[0];
          const originInfo = (m.loc && m.loc !== currentAuditLoc) ? m.loc : '';
          addFoundItemEntry({
            skuId: m.skuId,
            skuName: m.skuName,
            lot: m.lot,
            expDate: m.expDate,
            palletId: code,
            originLoc: originInfo,
            packQty: m.packQty > 0 ? m.packQty : 1,
            actualQty: m.sysQty > 0 ? m.sysQty : (m.packQty || 1),
            sourceLabel: `🏷️ 파렛트ID (${code})`
          });
          showToast(`🏷️ 파렛트 인식: ${m.skuName}`);
          return;
        } else {
          // 동일 파렛트 ID에 여러 품목/위치가 연결된 경우 원터치 선택 카드 표시
          choicesBox.style.display = 'block';
          choicesBox.innerHTML = `
            <div style="font-size:12px; font-weight:800; color:#d8b4fe; margin-bottom:5px;">
              🏷️ 파렛트ID [${escapeHtml(code)}] 일치 항목 ${uniqList.length}건 — 해당하는 품목을 터치하세요:
            </div>
            <div class="ac-dropdown open" style="margin-top:0;">
              ${uniqList.map((m, i) => `
                <div class="ac-item" onclick="selectScannedChoice('PAL', '${code.replace(/'/g, "\\'")}', ${i})">
                  <div class="ac-item-title">[${escapeHtml(m.skuId)}] ${escapeHtml(m.skuName)}</div>
                  <div class="ac-item-meta">원위치: ${escapeHtml(m.loc)} · LOT: ${escapeHtml(m.lot || '-')} · 입수 ${m.packQty} · 전산 ${m.sysQty.toLocaleString()}EA</div>
                </div>
              `).join('')}
            </div>
          `;
          window._pendingScanChoices = uniqList;
          return;
        }
      }

      // 2순위: SKU 상품 바코드 매칭 (예: 8809886483141)
      const stripped = code.replace(/^0+/, '');
      const bcMatches = auditBarcodeIndex.get(code) || auditBarcodeIndex.get(stripped) || [];
      if (bcMatches.length > 0) {
        const skuVariants = new Map();
        bcMatches.forEach(r => {
          const k = `${r.skuId}|${r.packQty}`;
          if (!skuVariants.has(k)) {
            skuVariants.set(k, {
              skuId: r.skuId,
              skuName: r.skuName,
              barcode: r.barcode,
              packQty: r.packQty > 0 ? r.packQty : 1,
              lot: r.lot,
              expDate: r.expDate
            });
          }
        });
        const variantList = Array.from(skuVariants.values());

        if (variantList.length === 1) {
          const v = variantList[0];
          const pack = v.packQty;
          addFoundItemEntry({
            skuId: v.skuId,
            skuName: v.skuName,
            lot: v.lot || '',
            expDate: v.expDate || '',
            palletId: '',
            originLoc: '',
            packQty: pack,
            actualQty: pack, // 기본 1박스 세팅 후 작업자가 박스 수만 조정
            sourceLabel: `📦 상품바코드 (${code})`
          });
          showToast(`📦 상품 인식: ${v.skuName} (입수 ${pack})`);
          return;
        } else {
          // 같은 바코드에 유럽용/글로벌 등 복수 SKU가 연결된 경우 원터치 선택 카드 표시
          choicesBox.style.display = 'block';
          choicesBox.innerHTML = `
            <div style="font-size:12px; font-weight:800; color:#d8b4fe; margin-bottom:5px;">
              📦 상품 바코드 [${escapeHtml(code)}] 동일 바코드 품목 ${variantList.length}건 — 라벨 품목을 터치하세요:
            </div>
            <div class="ac-dropdown open" style="margin-top:0;">
              ${variantList.map((v, i) => `
                <div class="ac-item" onclick="selectScannedChoice('BC', '${code.replace(/'/g, "\\'")}', ${i})">
                  <div class="ac-item-title">[${escapeHtml(v.skuId)}] ${escapeHtml(v.skuName)}</div>
                  <div class="ac-item-meta">입수: ${v.packQty} EA · 대표 LOT: ${escapeHtml(v.lot || '-')}</div>
                </div>
              `).join('')}
            </div>
          `;
          window._pendingScanChoices = variantList;
          return;
        }
      }

      // 3순위: 1층 로컬 바코드 사전 조회 후 없으면 바코드 번호 자동 입력 상태로 추가
      const dictHit = lookup1FBarcodeDict(code);
      const dictPack = (dictHit && Number(dictHit.packQty) > 0) ? Number(dictHit.packQty) : 1;
      addFoundItemEntry({
        skuId: code,
        skuName: dictHit ? dictHit.skuName : `미등록 바코드 (${code})`,
        lot: dictHit ? (dictHit.lot || '') : '',
        expDate: dictHit ? (dictHit.expDate || '') : '',
        palletId: '',
        originLoc: '',
        packQty: dictPack,
        actualQty: dictPack,
        sourceLabel: dictHit ? `💾 기억된 바코드 (${code})` : `🆕 바코드 스캔 (${code})`
      });
      showToast(dictHit
        ? `💾 자동 매칭: ${dictHit.skuName} (수량 확인)`
        : `📦 바코드(${code}) 추가됨 · 제품명·유통일·수량을 입력하세요.`);
    }

    function selectScannedChoice(kind, code, idx) {
      const list = window._pendingScanChoices || [];
      const picked = list[idx];
      if (!picked) return;

      document.getElementById('physicalMatchChoices').style.display = 'none';
      const pack = picked.packQty > 0 ? picked.packQty : 1;

      if (kind === 'PAL') {
        const originInfo = (picked.loc && picked.loc !== currentAuditLoc) ? picked.loc : '';
        addFoundItemEntry({
          skuId: picked.skuId,
          skuName: picked.skuName,
          lot: picked.lot || '',
          expDate: picked.expDate || '',
          palletId: code,
          originLoc: originInfo,
          packQty: pack,
          actualQty: picked.sysQty > 0 ? picked.sysQty : pack,
          sourceLabel: `🏷️ 파렛트ID (${code})`
        });
      } else {
        addFoundItemEntry({
          skuId: picked.skuId,
          skuName: picked.skuName,
          lot: picked.lot || '',
          expDate: picked.expDate || '',
          palletId: '',
          originLoc: '',
          packQty: pack,
          actualQty: pack,
          sourceLabel: `📦 상품바코드 (${code})`
        });
      }
      showToast(`✅ [${picked.skuId}] 선택 완료`);
    }

    // ================= 2글자 자동완성 검색 (라벨 훼손·미부착 시) =================
    function onFoundSearchInput(rawVal) {
      const q = String(rawVal || '').trim().toUpperCase();
      const dd = document.getElementById('foundAcDropdown');
      if (q.length < 2) {
        dd.classList.remove('open');
        dd.innerHTML = '';
        return;
      }

      const results = [];

      // 1) 파렛트 ID 정확/부분 일치 먼저 확인
      if (q.length >= 4) {
        auditPalletIndex.forEach((rows, pal) => {
          if (results.length >= 15) return;
          if (pal.includes(q)) {
            const first = rows[0];
            results.push({
              kind: 'PAL',
              palletId: pal,
              originLoc: first.loc !== currentAuditLoc ? first.loc : '',
              skuId: first.skuId,
              skuName: first.skuName,
              lot: first.lot,
              expDate: first.expDate,
              packQty: first.packQty > 0 ? first.packQty : 1,
              defaultQty: first.sysQty > 0 ? first.sysQty : (first.packQty || 1)
            });
          }
        });
      }

      // 2) 상품명 / SKU ID / 바코드 검색
      for (let i = 0; i < auditSkuCatalog.length && results.length < 20; i++) {
        const item = auditSkuCatalog[i];
        const hay = `${item.skuId} ${item.skuName} ${item.barcode}`.toUpperCase();
        if (hay.includes(q)) {
          const firstLot = item.lots[0] || {};
          results.push({
            kind: 'SKU',
            palletId: '',
            originLoc: '',
            skuId: item.skuId,
            skuName: item.skuName,
            lot: firstLot.lot || '',
            expDate: firstLot.expDate || '',
            packQty: item.packQty,
            defaultQty: item.packQty
          });
        }
      }

      window._acSearchResults = results;

      if (results.length === 0) {
        dd.innerHTML = `
          <div class="ac-item" onclick="addManualFallbackItem()">
            <div class="ac-item-title">➕ "${escapeHtml(rawVal.trim())}" 직접 수동 추가</div>
            <div class="ac-item-meta">전산재고에 없는 품목으로 바로 등록합니다.</div>
          </div>
        `;
        dd.classList.add('open');
        return;
      }

      dd.innerHTML = results.map((r, i) => {
        const badge = r.kind === 'PAL'
          ? `🏷️ 파렛트 ${escapeHtml(r.palletId)}${r.originLoc ? ' (원위치 ' + escapeHtml(r.originLoc) + ')' : ''}`
          : `입수 ${r.packQty} EA`;
        return `
          <div class="ac-item" onclick="selectAcSearchItem(${i})">
            <div class="ac-item-title">[${escapeHtml(r.skuId)}] ${escapeHtml(r.skuName)}</div>
            <div class="ac-item-meta">${badge} · LOT ${escapeHtml(r.lot || '-')}</div>
          </div>
        `;
      }).join('');
      dd.classList.add('open');
    }

    function selectAcSearchItem(idx) {
      const list = window._acSearchResults || [];
      const r = list[idx];
      if (!r) return;

      document.getElementById('foundSearchInput').value = '';
      document.getElementById('foundAcDropdown').classList.remove('open');

      addFoundItemEntry({
        skuId: r.skuId,
        skuName: r.skuName,
        lot: r.lot || '',
        expDate: r.expDate || '',
        palletId: r.palletId || '',
        originLoc: r.originLoc || '',
        packQty: r.packQty,
        actualQty: r.defaultQty,
        sourceLabel: r.kind === 'PAL' ? `🏷️ 파렛트 검색 (${r.palletId})` : '🔎 품목 검색 선택'
      });
      showToast(`✅ [${r.skuId}] 추가됨 (박스 수 확인)`);
    }

    function addManualFallbackItem() {
      const raw = document.getElementById('foundSearchInput').value.trim().toUpperCase();
      if (!raw) return;
      document.getElementById('foundSearchInput').value = '';
      document.getElementById('foundAcDropdown').classList.remove('open');

      const dictHit = lookup1FBarcodeDict(raw);
      const dictPack = (dictHit && Number(dictHit.packQty) > 0) ? Number(dictHit.packQty) : 1;
      addFoundItemEntry({
        skuId: raw,
        skuName: dictHit ? dictHit.skuName : raw,
        lot: dictHit ? (dictHit.lot || '') : '',
        expDate: dictHit ? (dictHit.expDate || '') : '',
        palletId: '',
        originLoc: '',
        packQty: dictPack,
        actualQty: dictPack,
        sourceLabel: dictHit ? '💾 기억된 품목' : '✏️ 직접 입력'
      });
    }

    function addFoundItemEntry(entry) {
      const nowTs = Date.now();
      currentFoundItems.push(Object.assign({
        rowKey: `${currentAuditLoc}|EXTRA|${entry.skuId}|${nowTs}_${Math.random().toString(36).slice(2, 5)}`
      }, entry));

      if (entry.originLoc) {
        const memoEl = document.getElementById('auditModalMemo');
        const tag = `원위치:${entry.originLoc}`;
        if (!memoEl.value.includes(tag)) {
          memoEl.value = memoEl.value ? `${memoEl.value}, ${tag}` : tag;
        }
      }

      renderFoundItemsList();
    }

    function removeFoundItem(fIdx) {
      currentFoundItems.splice(fIdx, 1);
      renderFoundItemsList();
    }

    function renderFoundItemsList() {
      const box = document.getElementById('auditFoundListContainer');
      if (!box) return;
      if (currentFoundItems.length === 0) {
        box.innerHTML = '';
        return;
      }

      box.innerHTML = currentFoundItems.map((it, fIdx) => {
        const pack = it.packQty > 0 ? it.packQty : 1;
        const boxes = Math.floor(it.actualQty / pack);
        const rem = it.actualQty % pack;
        const originBadge = it.originLoc
          ? `<div class="origin-alert">📍 전산 원위치: ${escapeHtml(it.originLoc)} (오적치 이동)</div>`
          : '';

        return `
          <div class="found-item-card">
            <div class="found-item-head">
              <div>
                <span class="badge badge-extra" style="margin-left:0; margin-bottom:3px;">${escapeHtml(it.sourceLabel || '실물 발견')}</span>
                <div class="audit-item-sku">[${escapeHtml(it.skuId)}] ${escapeHtml(it.skuName)}</div>
                <div class="audit-item-sub">${isValidLotToken(it.palletId) ? `제품LOT(PLT): <strong style="color:#38bdf8;">${escapeHtml(it.palletId)}</strong> · ` : ''}${isValidLotToken(it.lot) ? `입고/상세: <strong>${escapeHtml(it.lot)}</strong> · ` : ''}입수: <span id="foundPackSub_${fIdx}">${pack}</span> EA</div>
                ${originBadge}
              </div>
              <button type="button" class="btn-mini" onclick="removeFoundItem(${fIdx})">삭제</button>
            </div>
            ${(selectedFloor === '1F' || String(it.skuName || '').startsWith('미등록 바코드') || String(it.sourceLabel || '').includes('직접 입력') || String(it.sourceLabel || '').includes('바코드 스캔') || String(it.sourceLabel || '').includes('기억된') || String(it.sourceLabel || '').includes('라벨 판독')) ? `
            <div class="found-1f-fields">
              <div class="found-1f-fld">
                <label>제품명 (1회 저장 시 바코드·입수량 자동 기억)</label>
                <input type="text" id="foundName_${fIdx}" value="${escapeHtml(String(it.skuName || '').startsWith('미등록 바코드') ? '' : (it.skuName || ''))}" placeholder="예: 롬앤 쥬시래스팅틴트 36 피치허니비" oninput="updateFoundItemField(${fIdx}, 'skuName', this.value)">
              </div>
              <div class="found-1f-row">
                <div class="found-1f-fld">
                  <label>바코드</label>
                  <input type="text" id="foundSku_${fIdx}" value="${escapeHtml(it.skuId || '')}" placeholder="8809625249144" oninput="updateFoundItemField(${fIdx}, 'skuId', this.value)">
                </div>
                <div class="found-1f-fld">
                  <label>유통일자</label>
                  <input type="text" id="foundExp_${fIdx}" value="${escapeHtml(it.expDate || '')}" placeholder="2027.08.20" oninput="updateFoundItemField(${fIdx}, 'expDate', this.value)">
                </div>
              </div>
              <div class="found-1f-row">
                <div class="found-1f-fld">
                  <label>LOT</label>
                  <input type="text" id="foundLot_${fIdx}" value="${escapeHtml(it.lot || '')}" placeholder="SGZ" oninput="updateFoundItemField(${fIdx}, 'lot', this.value)">
                </div>
                <div class="found-1f-fld">
                  <label>입수량 (EA/박스)</label>
                  <input type="number" id="foundPack_${fIdx}" value="${pack}" min="1" placeholder="180" oninput="updateFoundPackQty(${fIdx}, this.value)">
                </div>
              </div>
            </div>` : ''}
            <div class="calc-grid" style="margin-top:8px;">
              <div class="calc-field">
                <label id="foundBoxLbl_${fIdx}">박스 수 (×${pack})</label>
                <input type="number" id="foundBox_${fIdx}" value="${boxes}" min="0" oninput="recalcFoundFromBox(${fIdx})">
                <div class="box-step-row">
                  <button type="button" class="btn-box-step" onclick="stepFoundBox(${fIdx}, -1)">-1박스</button>
                  <button type="button" class="btn-box-step" onclick="stepFoundBox(${fIdx}, 1)">+1박스</button>
                </div>
              </div>
              <div class="calc-op">+</div>
              <div class="calc-field">
                <label>낱개 (EA)</label>
                <input type="number" id="foundRem_${fIdx}" value="${rem}" min="0" oninput="recalcFoundFromBox(${fIdx})">
              </div>
              <div class="calc-op">=</div>
              <div class="calc-field">
                <label>실사합계(EA)</label>
                <input type="number" id="foundAct_${fIdx}" value="${it.actualQty}" min="0" oninput="recalcFoundFromTotal(${fIdx})">
              </div>
            </div>
            ${buildPalletCalcHtml('found', fIdx, pack)}
          </div>
        `;
      }).join('');
      refreshAutoEmptyOptionVisibility();
      refreshAuditDiagnosisLocal(false);
    }

    function stepFoundBox(fIdx, delta) {
      const it = currentFoundItems[fIdx];
      if (!it) return;
      const boxEl = document.getElementById(`foundBox_${fIdx}`);
      const nextBox = Math.max(0, (Number(boxEl.value) || 0) + delta);
      boxEl.value = nextBox;
      recalcFoundFromBox(fIdx);
    }

    function recalcFoundFromBox(fIdx) {
      const it = currentFoundItems[fIdx];
      if (!it) return;
      const pack = it.packQty > 0 ? it.packQty : 1;
      const boxes = Number(document.getElementById(`foundBox_${fIdx}`).value) || 0;
      const rem = Number(document.getElementById(`foundRem_${fIdx}`).value) || 0;
      const total = (boxes * pack) + rem;
      it.actualQty = total;
      document.getElementById(`foundAct_${fIdx}`).value = total;
    }

    function recalcFoundFromTotal(fIdx) {
      const it = currentFoundItems[fIdx];
      if (!it) return;
      const pack = it.packQty > 0 ? it.packQty : 1;
      const total = Number(document.getElementById(`foundAct_${fIdx}`).value) || 0;
      it.actualQty = total;
      document.getElementById(`foundBox_${fIdx}`).value = Math.floor(total / pack);
      document.getElementById(`foundRem_${fIdx}`).value = total % pack;
    }

    function closeAuditModal() {
      stopPhysicalScan(false);
      document.getElementById('auditModal').classList.remove('open');
      if (!isCameraDrawerOpen && isScanning) {
        stopCamera();
      }
      if (!hasAnyOpenModal()) {
        setTimeout(() => {
          if (!hasAnyOpenModal()) isModalOpen = false;
          if (isScanning) updateHud('빨간 가로선에 바코드 1개를 맞추세요 (15~25cm 거리 권장)');
        }, 350);
      }
    }

    function submitAuditResult(openNext) {
      const loc = currentAuditLoc;
      if (!loc) return;

      const parsed = parseCodeParts(loc, selectedFloor);
      const fl = parsed.floor || selectedFloor;
      const zone = normalizeZone(parsed.zone);
      const worker = document.getElementById('workerName').value.trim() || '현장작업자';
      const cleanMemo = stripSecondCheckTags(document.getElementById('auditModalMemo').value.trim());
      const chk2nd = document.getElementById('chkSecondConfirm');
      const isSecondConfirm = !!(currentAuditCanRecheck && chk2nd && chk2nd.checked);
      saveWorker();

      const makeItemMemo = (rowKey, curActQty) => {
        if (!isSecondConfirm) return cleanMemo;
        const prev = currentAuditPrevMap.get(String(rowKey));
        const prevSc = prev ? parseSecondCheckMeta(prev.memo) : { firstQty: null };
        const firstQty = (prevSc.firstQty !== null)
          ? prevSc.firstQty
          : (prev ? (Number(prev.actualQty) || 0) : curActQty);
        return buildSecondCheckMemo(cleanMemo, firstQty, curActQty, worker);
      };

      const memo = cleanMemo;
      const itemsToSave = [];
      const nowTs = Date.now();

      if (currentAuditModalRows.length === 0) {
        const act = Number(document.getElementById('auditAct_0').value) || 0;
        const emptyKey = `${loc}|EMPTY|0|0`;
        // 전산 빈자리인데 실물 품목이 추가되었다면 전산빈자리 행은 기록하지 않거나(혼선 방지) 실제 발견 품목만 저장
        if (currentFoundItems.length === 0) {
          itemsToSave.push({
            rowKey: emptyKey,
            floor: fl,
            zone: zone,
            loc: loc,
            type: '전산빈자리',
            skuId: 'EMPTY',
            skuName: '전산상 빈 로케이션',
            lot: '',
            expDate: '',
            packQty: 1,
            sysQty: 0,
            actualQty: act,
            diffQty: act,
            judge: act === 0 ? '일치' : '과잉',
            worker: worker,
            memo: makeItemMemo(emptyKey, act),
            isExtra: false,
            ts: nowTs
          });
        }
      } else {
        currentAuditModalRows.forEach((row, idx) => {
          const act = Number(document.getElementById(`auditAct_${idx}`).value) || 0;
          const diff = act - row.sysQty;
          const judge = diff === 0 ? '일치' : (diff > 0 ? '과잉' : '부족');
          itemsToSave.push({
            rowKey: row.rowKey,
            floor: fl,
            zone: zone,
            loc: loc,
            type: '전산품목',
            skuId: row.skuId,
            skuName: row.skuName,
            lot: formatAuditLotForSheet(row.palletId, row.lot),
            palletId: row.palletId || '',
            expDate: row.expDate,
            packQty: row.packQty,
            sysQty: row.sysQty,
            actualQty: act,
            diffQty: diff,
            judge: judge,
            worker: worker,
            memo: makeItemMemo(row.rowKey, act),
            isExtra: false,
            ts: nowTs
          });
        });
      }

      // 스캔/검색으로 추가된 실물 품목(교체·혼적·1층 자유실사) 저장
      currentFoundItems.forEach((it, fIdx) => {
        const skuEl = document.getElementById(`foundSku_${fIdx}`);
        const nameEl = document.getElementById(`foundName_${fIdx}`);
        const lotEl = document.getElementById(`foundLot_${fIdx}`);
        const expEl = document.getElementById(`foundExp_${fIdx}`);
        const packEl = document.getElementById(`foundPack_${fIdx}`);
        if (skuEl && skuEl.value.trim()) it.skuId = skuEl.value.trim().toUpperCase();
        if (nameEl && nameEl.value.trim()) it.skuName = nameEl.value.trim();
        if (lotEl) it.lot = lotEl.value.trim();
        if (expEl) it.expDate = expEl.value.trim();
        if (packEl) it.packQty = Math.max(1, parseInt(packEl.value, 10) || 1);

        const actEl = document.getElementById(`foundAct_${fIdx}`);
        const qty = actEl ? (Number(actEl.value) || 0) : (Number(it.actualQty) || 0);
        if (qty > 0) {
          if (fl === '1F') {
            save1FBarcodeDictEntry(it.skuId, it.skuName, it.lot, it.expDate, it.packQty);
          }
          const baseLot = formatAuditLotForSheet(it.palletId, it.lot);
          const origPart = (it.originLoc && !baseLot.includes(`원위치:${it.originLoc}`)) ? `원위치:${it.originLoc}` : '';
          const lotMemo = [baseLot, origPart].filter(Boolean).join(' / ');
          itemsToSave.push({
            rowKey: it.rowKey,
            floor: fl,
            zone: zone,
            loc: loc,
            type: fl === '1F' ? '1층실사' : '전산외발견',
            skuId: it.skuId,
            skuName: it.skuName || it.skuId,
            lot: lotMemo,
            expDate: it.expDate || '',
            packQty: it.packQty || 1,
            sysQty: 0,
            actualQty: qty,
            diffQty: qty,
            judge: fl === '1F' ? '실사완료' : '전산외',
            worker: worker,
            memo: makeItemMemo(it.rowKey, qty),
            isExtra: true,
            palletId: it.palletId || '',
            originLoc: it.originLoc || '',
            sourceLabel: it.sourceLabel || '',
            ts: nowTs
          });
        }
      });

      // 기존에 이 로케이션에 있던 이전 전산외발견/1층실사 항목 중 삭제된 항목 정리 + 서버 동기화 삭제(tombstone) 전송
      const keptKeys = new Set(itemsToSave.map(x => x.rowKey));
      const deletedServerItems = [];
      auditResultsMap.forEach((val, k) => {
        const isEx = !!(val.isExtra || String(k).includes('|EXTRA|') || val.type === '1층실사');
        if (String(val.loc || '').trim().toUpperCase() === loc && isEx && !keptKeys.has(k)) {
          deletedServerItems.push({
            rowKey: k,
            floor: fl,
            zone: zone,
            loc: loc,
            type: val.type || (fl === '1F' ? '1층실사' : '전산외발견'),
            skuId: val.skuId || '',
            skuName: val.skuName || '',
            lot: val.lot || '',
            expDate: val.expDate || '',
            packQty: Number(val.packQty) || 1,
            sysQty: 0,
            actualQty: 0,
            diffQty: 0,
            judge: '삭제',
            worker: worker,
            memo: '앱에서 삭제됨',
            isExtra: true,
            ts: nowTs
          });
          auditResultsMap.delete(k);
        }
      });

      itemsToSave.forEach(it => auditResultsMap.set(it.rowKey, it));

      // 폰 오프라인 캐시에도 최신 실사결과 즉시 반영 (1층 신규 캐시 포함)
      AuditCacheDB.load(fl).then(cached => {
        AuditCacheDB.save(fl, (cached && cached.rawSysRows) ? cached.rawSysRows : [], Array.from(auditResultsMap.values()));
      });

      // 실사 수량 0(실물 없음)일 때 [빈자리 현황] 시트에도 자동 연동 등록
      const totalActAll = itemsToSave.reduce((acc, x) => acc + (Number(x.actualQty) || 0), 0);
      const chkAutoEmpty = document.getElementById('chkAuditAutoEmpty');
      const shouldAutoEmpty = (currentAuditModalRows.length > 0 && totalActAll === 0 && currentFoundItems.length === 0 && chkAutoEmpty && chkAutoEmpty.checked);
      const alreadyEmpty = allData.some(d => String(d.code || '').toUpperCase() === loc);

      const nextLoc = openNext ? findNextAuditLocation(loc) : '';

      playBeep(1600, 0.06);
      if (!nextLoc) {
        closeAuditModal();
      } else {
        stopPhysicalScan(false);
      }
      rebuildMergedData();

      enqueueTask({
        id: 'audit_' + nowTs + '_' + Math.random().toString(36).slice(2, 5),
        status: 'pending',
        createdAt: nowTs,
        payload: {
          action: 'saveAudit',
          floor: fl,
          items: itemsToSave.concat(deletedServerItems)
        }
      });

      if (shouldAutoEmpty && !alreadyEmpty) {
        const emptyTaskId = 't_' + (nowTs + 1) + '_' + Math.random().toString(36).slice(2, 6);
        recentItems.unshift({ id: emptyTaskId, code: loc, state: 'saving', msg: '저장중' });
        if (recentItems.length > 6) recentItems.pop();
        renderRecent();

        enqueueTask({
          id: emptyTaskId,
          status: 'pending',
          createdAt: nowTs + 1,
          payload: {
            action: 'add',
            code: loc,
            floor: fl,
            worker: worker,
            memo: memo ? `재고조사 0확인 (${memo})` : '재고조사 0확인'
          }
        });
        showToast(nextLoc ? `⚡ ${loc} 저장+빈자리 → 다음 ${nextLoc}` : `⚡ ${loc} 실사 저장 + 빈자리 현황 자동 등록!`);
      } else if (nextLoc) {
        showToast(`⚡ ${loc} 저장 완료 → 다음 ${nextLoc}`);
      } else if (openNext) {
        showToast(`🎉 ${loc} 저장 완료! 현재 구역/목록에 남은 다음 칸이 없습니다.`);
      } else {
        showToast(`⚡ ${loc} 실사 저장 완료!`);
      }

      if (nextLoc) {
        openAuditModalForCode(nextLoc);
        const sheet = document.querySelector('#auditModal .modal-sheet');
        if (sheet) sheet.scrollTop = 0;
      }
    }

    function copyAuditDiffs() {
      const merged = getMergedAuditMap();
      const sysRowMap = new Map(auditSysRows.map(r => [String(r.rowKey), r]));
      const rows = [];
      merged.forEach(it => {
        if (it.floor !== selectedFloor) return;
        if (selectedZones.size > 0 && !selectedZones.has(it.zone)) return;
        if (it.judge !== '일치') {
          const lotPair = resolveProductAndSysLot(it, sysRowMap);
          rows.push([
            it.loc,
            it.judge,
            it.skuId,
            it.skuName,
            lotPair.prodLot || '',
            lotPair.sysLot || '',
            it.sysQty,
            it.actualQty,
            it.diffQty,
            it.worker || '',
            it.memo || ''
          ].join('\t'));
        }
      });

      if (rows.length === 0) {
        showToast('복사할 오차·추가 내역이 없습니다.');
        return;
      }

      const header = ['로케이션', '판정', 'SKU ID', 'SKU명', '제품LOT(파렛트ID)', '입고LOT', '전산수량', '실사수량', '오차', '실사자', '메모'].join('\t');
      copyToClipboard(header + '\n' + rows.join('\n'), `오차·추가 ${rows.length}건 복사 완료! 엑셀에 붙여넣으세요.`);
    }


    function copyAuditTsvForTransfer() {
      const merged = getMergedAuditMap();
      const rows = [];
      merged.forEach(it => {
        if (it.floor !== selectedFloor) return;
        if (selectedZones.size > 0 && !selectedZones.has(it.zone)) return;
        rows.push(it);
      });
      if (rows.length === 0) {
        showToast(`복사할 ${selectedFloor} 실사 기록이 아직 없습니다.`);
        return;
      }
      rows.sort((a, b) => compareLocZoneTierBay(a.loc, b.loc) || String(a.skuId || '').localeCompare(String(b.skuId || '')));

      if (selectedFloor === '1F') {
        const header1F = ['순번', '로케이션', '바코드', '제품명', '유통일자', 'LOT', '입수량', '전산수량', '1차', '2차', '비고'].join('\t');
        const body1F = rows.map((it, idx) => {
          const isEmp = (!it.isExtra && it.skuId === 'EMPTY');
          const sc = parseSecondCheckMeta(it.memo);
          const curAct = Number(it.actualQty) || 0;
          const firstChk = (sc.hasSecond && sc.firstQty !== null) ? sc.firstQty : curAct;
          const secondChk = sc.hasSecond ? (sc.secondQty !== null ? sc.secondQty : curAct) : '';
          const cleanM = stripSecondCheckTags(it.memo || '');
          const remark = cleanM || (isEmp ? '빈셀' : '전산외');
          return [
            idx + 1,
            strip1FPrefixForExport(it.loc),
            isEmp ? '' : (it.skuId || ''),
            isEmp ? '(빈 셀 확인)' : (it.skuName || ''),
            isEmp ? '' : formatExpDot1F(it.expDate || ''),
            isEmp ? '' : (it.lot || ''),
            isEmp ? '' : (Number(it.packQty) || 1),
            Number(it.sysQty) || 0,
            firstChk,
            secondChk,
            remark
          ].join('\t');
        });
        copyToClipboard(header1F + '\n' + body1F.join('\n'), `📋 1층 재고조사 리스트 ${rows.length}건 복사 완료! 엑셀 양식에 바로 붙여넣으세요.`);
        return;
      }

      const header = ['로케이션', '바코드/SKU', '제품명', 'LOT', '유통일자', '입수량', '실사수량', '구분', '실사자', '메모'].join('\t');
      const body = rows.map(it => {
        const isEmp = (!it.isExtra && it.skuId === 'EMPTY');
        return [
          it.loc || '',
          isEmp ? '' : (it.skuId || ''),
          isEmp ? '(빈 셀 확인)' : (it.skuName || ''),
          isEmp ? '' : (it.lot || ''),
          isEmp ? '' : (it.expDate || ''),
          isEmp ? '' : (Number(it.packQty) || 1),
          Number(it.actualQty) || 0,
          isEmp ? '빈셀' : (it.judge || '실사완료'),
          it.worker || '',
          stripSecondCheckTags(it.memo || '')
        ].join('\t');
      });
      copyToClipboard(header + '\n' + body.join('\n'), `📋 ${selectedFloor} 실사표 ${rows.length}건 복사 완료! 엑셀·시트에 바로 붙여넣으세요.`);
    }

    function compareLocZoneTierBay(locA, locB) {
      const pa = parseCodeParts(locA, selectedFloor);
      const pb = parseCodeParts(locB, selectedFloor);
      const za = normalizeZone(pa.zone);
      const zb = normalizeZone(pb.zone);
      const zCmp = compareZoneCodes(za, zb);
      if (zCmp !== 0) return zCmp;
      const ta = parseInt(normalizeTier(pa.level), 10);
      const tb = parseInt(normalizeTier(pb.level), 10);
      const taVal = isNaN(ta) ? 9999 : ta;
      const tbVal = isNaN(tb) ? 9999 : tb;
      if (taVal !== tbVal) return taVal - tbVal; // 단수 우선
      const ba = parseInt(pa.bay, 10);
      const bb = parseInt(pb.bay, 10);
      const baVal = isNaN(ba) ? 9999 : ba;
      const bbVal = isNaN(bb) ? 9999 : bb;
      if (baVal !== bbVal) return baVal - bbVal; // 열 순서
      return String(locA).localeCompare(String(locB));
    }

    function downloadAuditExcel() {
      if (typeof XLSX === 'undefined') {
        showToast('엑셀 생성 라이브러리가 아직 준비 중입니다. 잠시 후 다시 눌러주세요.');
        return;
      }

      const merged = getMergedAuditMap();
      const sysRowMap = new Map(auditSysRows.map(r => [String(r.rowKey), r]));

      // 1) 현장 재고실사지 양식 시트 데이터 구축 (구역 → 단수 우선 → 열 순서, 1차 검수 자동 반영)
      const locSet = new Set();
      const sysByLoc = new Map();
      const extrasByLoc = new Map();

      allData.forEach(item => {
        const z = item.gLineNorm || normalizeZone(item.gLine);
        if (selectedZones.size > 0 && !selectedZones.has(z)) return;
        if (!matchesTierFilter(item)) return;
        const loc = String(item.code || '').toUpperCase();
        if (!loc) return;
        if (selectedFloor === '3F' && z === 'G33' && parseInt(item.bay, 10) < 3) return;
        locSet.add(loc);
      });

      auditSysRows.forEach(row => {
        if ((Number(row.sysQty) || 0) <= 0) return;
        if (selectedZones.size > 0 && !selectedZones.has(row.zone)) return;
        if (selectedTiers.size > 0 && !selectedTiers.has(normalizeTier(row.level))) return;
        if (selectedFloor === '3F' && row.zone === 'G33' && parseInt(row.bay, 10) < 3) return;
        locSet.add(row.loc);
        if (!sysByLoc.has(row.loc)) sysByLoc.set(row.loc, []);
        sysByLoc.get(row.loc).push(row);
      });

      const diffRows = [];
      const allRows = [];

      merged.forEach(it => {
        if (it.floor !== selectedFloor) return;
        if (selectedZones.size > 0 && !selectedZones.has(it.zone)) return;

        const loc = String(it.loc || '').toUpperCase();
        if (it.isExtra && (Number(it.actualQty) || 0) > 0) {
          locSet.add(loc);
          if (!extrasByLoc.has(loc)) extrasByLoc.set(loc, []);
          extrasByLoc.get(loc).push(it);
        }

        const pack = Number(it.packQty) || 1;
        const diffQty = Number(it.diffQty) || 0;
        const boxDiffText = pack > 1
          ? `${Math.trunc(diffQty / pack)}박스${diffQty % pack !== 0 ? ' ' + (diffQty % pack) + 'EA' : ''}`
          : `${diffQty}EA`;
        const dtStr = it.ts ? new Date(it.ts).toLocaleString('ko-KR') : '';
        const lotPair = resolveProductAndSysLot(it, sysRowMap);

        const rowObj = {
          '층': it.floor || selectedFloor,
          '구역': it.zone || '',
          '로케이션': loc,
          '판정': it.judge || '',
          'SKU ID': it.skuId || '',
          'SKU명': it.skuName || '',
          '제품LOT(파렛트ID)': lotPair.prodLot || '',
          '입고LOT': lotPair.sysLot || '',
          '유통일': it.expDate || '',
          '입수': pack,
          '전산수량(EA)': Number(it.sysQty) || 0,
          '실사수량(EA)': Number(it.actualQty) || 0,
          '오차수량(EA)': diffQty,
          '오차박스환산': boxDiffText,
          '실사자': it.worker || '',
          '메모': it.memo || '',
          '실사일시': dtStr
        };

        allRows.push(rowObj);
        if (it.judge !== '일치') {
          diffRows.push(rowObj);
        }
      });

      const sortedLocs = Array.from(locSet).sort(compareLocZoneTierBay);
      if (sortedLocs.length === 0 && allRows.length === 0) {
        showToast('다운로드할 로케이션/실사 데이터가 없습니다.');
        return;
      }

      const workerHdr = document.getElementById('workerName').value.trim();
      const formAoa = [
        [workerHdr ? `검수자 : ${workerHdr}` : '검수자', '', '', '', '', '', '', '', '', '', '', '', '', ''],
        ['NO', '로케이션', 'SKU ID', 'LOT', '유통기한', 'SKU명', '박스입수', '전산재고수량', '1차 검수', '2차 검수', '오차', '판정', '앱 검수자', '메모']
      ];

      let seqNo = 1;
      let filledCount = 0;

      sortedLocs.forEach(loc => {
        const sList = (sysByLoc.get(loc) || []).slice();
        const exList = (extrasByLoc.get(loc) || []).slice();

        sList.sort((a, b) => {
          if (a.skuId !== b.skuId) return String(a.skuId).localeCompare(String(b.skuId));
          if (a.expDate !== b.expDate) return String(a.expDate).localeCompare(String(b.expDate));
          return String(a.palletId || a.lot).localeCompare(String(b.palletId || b.lot));
        });

        const splitCheckCols = (resObj) => {
          if (!resObj) return { firstChk: '', secondChk: '', cleanM: '', workerLbl: '' };
          const sc = parseSecondCheckMeta(resObj.memo);
          const curAct = Number(resObj.actualQty) || 0;
          const firstChk = (sc.hasSecond && sc.firstQty !== null) ? sc.firstQty : curAct;
          const secondChk = sc.hasSecond ? (sc.secondQty !== null ? sc.secondQty : curAct) : '';
          const workerLbl = sc.hasSecond
            ? `${resObj.worker || ''}${sc.secondWorker && sc.secondWorker !== resObj.worker ? '/' + sc.secondWorker : ''}(2차)`
            : (resObj.worker || '');
          return { firstChk, secondChk, cleanM: stripSecondCheckTags(resObj.memo), workerLbl };
        };

        if (sList.length === 0) {
          if (exList.length > 0) {
            exList.forEach(ex => {
              const lotPair = resolveProductAndSysLot(ex, sysRowMap);
              const cc = splitCheckCols(ex);
              filledCount++;
              formAoa.push([
                seqNo++, loc, ex.skuId || '', lotPair.prodLot || ex.lot || '', ex.expDate || '',
                ex.skuName || '', Number(ex.packQty) || 1, 0, cc.firstChk, cc.secondChk,
                Number(ex.actualQty) || 0, '전산외발견', cc.workerLbl, cc.cleanM
              ]);
            });
          } else {
            const emptyRes = merged.get(`${loc}|EMPTY|0|0`);
            const cc = splitCheckCols(emptyRes);
            const diffVal = emptyRes ? (Number(emptyRes.actualQty) || 0) : '';
            if (emptyRes) filledCount++;
            formAoa.push([
              seqNo++, loc, '', '', '', '', '', '', cc.firstChk, cc.secondChk,
              diffVal, emptyRes ? (emptyRes.judge || '일치') : '', cc.workerLbl, cc.cleanM
            ]);
          }
        } else {
          sList.forEach(row => {
            const res = merged.get(row.rowKey);
            const displayLot = isValidLotToken(row.palletId) ? row.palletId : (isValidLotToken(row.lot) ? row.lot : '');
            const cc = splitCheckCols(res);
            const diffVal = res ? ((Number(res.actualQty) || 0) - row.sysQty) : '';
            if (res) filledCount++;
            formAoa.push([
              seqNo++, loc, row.skuId, displayLot, row.expDate || '',
              row.skuName, row.packQty, row.sysQty, cc.firstChk, cc.secondChk,
              diffVal, res ? (res.judge || '') : '', cc.workerLbl, cc.cleanM
            ]);
          });
          exList.forEach(ex => {
            const lotPair = resolveProductAndSysLot(ex, sysRowMap);
            const cc = splitCheckCols(ex);
            filledCount++;
            formAoa.push([
              seqNo++, loc, ex.skuId || '', lotPair.prodLot || ex.lot || '', ex.expDate || '',
              ex.skuName || '', Number(ex.packQty) || 1, 0, cc.firstChk, cc.secondChk,
              Number(ex.actualQty) || 0, '전산외발견', cc.workerLbl, cc.cleanM
            ]);
          });
        }
      });

      allRows.sort((a, b) => compareLocZoneTierBay(a['로케이션'], b['로케이션']));
      diffRows.sort((a, b) => compareLocZoneTierBay(a['로케이션'], b['로케이션']));

      const wb = XLSX.utils.book_new();

      if (selectedFloor === '1F') {
        const now1 = new Date();
        const dotDate = `${now1.getFullYear()}.${String(now1.getMonth() + 1).padStart(2, '0')}.${String(now1.getDate()).padStart(2, '0')}`;
        const audited1FRows = [];
        const zoneFoundSet = new Set();
        const firstWorkers = new Set();
        const secondWorkers = new Set();

        merged.forEach(it => {
          if (it.floor !== '1F') return;
          if (selectedZones.size > 0 && !selectedZones.has(it.zone)) return;
          audited1FRows.push(it);
          if (it.zone) zoneFoundSet.add(it.zone);
          if (it.worker) firstWorkers.add(it.worker);
          const sc0 = parseSecondCheckMeta(it.memo);
          if (sc0.hasSecond && sc0.secondWorker) secondWorkers.add(sc0.secondWorker);
        });
        audited1FRows.sort((a, b) => compareLocZoneTierBay(a.loc, b.loc) || String(a.skuId || '').localeCompare(String(b.skuId || '')));

        const zoneLbl = selectedZones.size > 0
          ? Array.from(selectedZones).sort(compareZoneCodes).join(', ')
          : (zoneFoundSet.size > 0 ? Array.from(zoneFoundSet).sort(compareZoneCodes).join(', ') : 'B01~B11');
        const w1Str = firstWorkers.size > 0 ? Array.from(firstWorkers).join(', ') : (workerHdr || '');
        const w2Str = secondWorkers.size > 0 ? Array.from(secondWorkers).join(', ') : '';

        // 1층 현장 재고조사 리스트 양식 1:1 매칭 (11열)
        const oneFAoa = [
          [`${dotDate} 이천1풀필먼트센터 롬앤/아시아 재고조사 리스트`, '', '', '', '', '', '', '', '1차검수자', '2차검수자', 'KEY -IN'],
          [`로케이션존 : ${zoneLbl}`, '', '', '', '', '', '', '', w1Str, w2Str, ''],
          ['순번', '로케이션', '바코드', '제품명', '유통일자', 'LOT', '입수량', '전산수량', '1차', '2차', '비고']
        ];
        const raw1FAoa = [
          ['순번', '로케이션', '바코드', '제품명', '유통일자', 'LOT', '입수량', '전산수량', '1차', '2차', '비고', '실사자', '실사일시']
        ];

        let s1 = 1;
        audited1FRows.forEach(it => {
          const isEmp = (!it.isExtra && it.skuId === 'EMPTY');
          const sc = parseSecondCheckMeta(it.memo);
          const curAct = Number(it.actualQty) || 0;
          const firstChk = (sc.hasSecond && sc.firstQty !== null) ? sc.firstQty : curAct;
          const secondChk = sc.hasSecond ? (sc.secondQty !== null ? sc.secondQty : curAct) : '';
          const cleanM = stripSecondCheckTags(it.memo || '');
          const remark = cleanM || (isEmp ? '빈셀' : '전산외');
          const locDisp = strip1FPrefixForExport(it.loc);
          const expDot = isEmp ? '' : formatExpDot1F(it.expDate || '');
          const packVal = isEmp ? '' : (Number(it.packQty) || 1);
          const sysVal = Number(it.sysQty) || 0;
          const dtStr = it.ts ? new Date(it.ts).toLocaleString('ko-KR') : '';

          const baseRow = [
            s1++,
            locDisp,
            isEmp ? '' : (it.skuId || ''),
            isEmp ? '(빈 셀 확인)' : (it.skuName || ''),
            expDot,
            isEmp ? '' : (it.lot || ''),
            packVal,
            sysVal,
            firstChk,
            secondChk,
            remark
          ];
          oneFAoa.push(baseRow);
          raw1FAoa.push([...baseRow, it.worker || '', dtStr]);
        });

        if (audited1FRows.length === 0) {
          oneFAoa.push(['', '아직 저장된 1층 실사 기록이 없습니다.', '', '', '', '', '', '', '', '', '']);
        }

        const ws1F = XLSX.utils.aoa_to_sheet(oneFAoa);
        ws1F['!merges'] = [
          { s: { r: 0, c: 0 }, e: { r: 0, c: 7 } },
          { s: { r: 1, c: 0 }, e: { r: 1, c: 7 } }
        ];
        ws1F['!cols'] = [
          { wch: 6 },  // 순번
          { wch: 13 }, // 로케이션
          { wch: 16 }, // 바코드
          { wch: 42 }, // 제품명
          { wch: 13 }, // 유통일자
          { wch: 11 }, // LOT
          { wch: 9 },  // 입수량
          { wch: 10 }, // 전산수량
          { wch: 10 }, // 1차
          { wch: 10 }, // 2차
          { wch: 16 }  // 비고
        ];
        XLSX.utils.book_append_sheet(wb, ws1F, '재고조사_리스트');

        const wsRaw1F = XLSX.utils.aoa_to_sheet(raw1FAoa);
        wsRaw1F['!cols'] = [
          { wch: 6 }, { wch: 13 }, { wch: 16 }, { wch: 42 }, { wch: 13 }, { wch: 11 },
          { wch: 9 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 16 }, { wch: 12 }, { wch: 19 }
        ];
        XLSX.utils.book_append_sheet(wb, wsRaw1F, '실사원본_이력');

        const st1 = `${now1.getFullYear()}${String(now1.getMonth() + 1).padStart(2, '0')}${String(now1.getDate()).padStart(2, '0')}_${String(now1.getHours()).padStart(2, '0')}${String(now1.getMinutes()).padStart(2, '0')}`;
        const zSuf1 = selectedZones.size === 1 ? `_${Array.from(selectedZones)[0]}` : '';
        XLSX.writeFile(wb, `1층_재고조사리스트${zSuf1}_${st1}.xlsx`);
        showToast(`📥 1층 재고조사 리스트 엑셀 저장 완료! (${audited1FRows.length}건)`);
        return;
      }

      const wsForm = XLSX.utils.aoa_to_sheet(formAoa);
      wsForm['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 9 } }];
      wsForm['!cols'] = [
        { wch: 6 }, { wch: 15 }, { wch: 15 }, { wch: 14 }, { wch: 12 },
        { wch: 44 }, { wch: 9 }, { wch: 13 }, { wch: 11 }, { wch: 11 },
        { wch: 9 }, { wch: 10 }, { wch: 12 }, { wch: 20 }
      ];
      XLSX.utils.book_append_sheet(wb, wsForm, '재고실사지');

      const diffSheetData = diffRows.length > 0
        ? diffRows
        : [{ '안내': '오차 및 전산외 추가 항목이 없습니다 (전량 일치)' }];
      const wsDiff = XLSX.utils.json_to_sheet(diffSheetData);
      const wsAll = XLSX.utils.json_to_sheet(allRows.length > 0 ? allRows : [{ '안내': '아직 저장된 실사 기록이 없습니다.' }]);

      XLSX.utils.book_append_sheet(wb, wsDiff, '재고조정_오차내역');
      XLSX.utils.book_append_sheet(wb, wsAll, '전체_실사결과');

      const now = new Date();
      const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
      const zoneSuffix = selectedZones.size === 1 ? `_${Array.from(selectedZones)[0]}` : '';
      const filename = `재고실사지_${selectedFloor}${zoneSuffix}_${stamp}.xlsx`;

      XLSX.writeFile(wb, filename);
      showToast(`📥 재고실사지 엑셀 다운로드 완료! (총 ${seqNo - 1}행 · 1차검수 ${filledCount}건 반영)`);
    }

    // ================= 장기 아카이브 이동 · 변동 경위 추적 로직 (v42.0 한눈에/상세 + 62vh 인라인 + 전체화면 모달) =================
    const HIST_COMPACT_KEY = 'wms_hist_compact_mode_v1';
    let historyCacheItems = [];
    let historyTypeFilter = 'ALL';
    let historyLastFocusLoc = '';
    let inlineHistOpen = false;
    let inlineHistLoadedLoc = '';
    let inlineHistCacheData = null; // { loc, items, summary, archiveRange }
    let historyCompactMode = true;
    try {
      const savedHc = localStorage.getItem(HIST_COMPACT_KEY);
      if (savedHc === '0') historyCompactMode = false;
    } catch (e) {}

    function syncHistoryCompactButtons() {
      const lbl = historyCompactMode ? '📋 한눈에' : '📄 상세';
      ['btnInlineHistDensity', 'btnModalHistDensity'].forEach(id => {
        const b = document.getElementById(id);
        if (!b) return;
        b.textContent = lbl;
        b.classList.toggle('is-compact', historyCompactMode);
      });
    }

    function toggleHistoryCompactMode() {
      historyCompactMode = !historyCompactMode;
      try { localStorage.setItem(HIST_COMPACT_KEY, historyCompactMode ? '1' : '0'); } catch (e) {}
      syncHistoryCompactButtons();
      if (inlineHistOpen && inlineHistCacheData && inlineHistCacheData.loc === currentAuditLoc) {
        renderInlineLocHistoryFromCache();
      }
      const hm = document.getElementById('historyModal');
      if (hm && hm.classList.contains('open')) {
        renderHistoryModalList(historyLastFocusLoc);
      }
      showToast(historyCompactMode ? '📋 한눈에 보기 (항목 터치 시 상세 펼침)' : '📄 상세 카드 보기');
    }

    function toggleCompactHistCard(el, ev) {
      if (ev && ev.target) {
        if (ev.target.closest('button') || ev.target.closest('a') || ev.target.closest('input')) return;
        // 상세영역(.hist-c-expand) 클릭·드래그·블록지정 시에는 절대 접히지 않도록 보호
        if (ev.target.closest('.hist-c-expand')) return;
      }
      // 상단 요약줄에서도 텍스트 드래그(블록지정) 중이면 접힘 방지
      try {
        const sel = window.getSelection ? window.getSelection() : null;
        if (sel && String(sel.toString() || '').trim().length > 0) return;
      } catch (e) {}
      if (el) el.classList.toggle('expanded');
    }

    function copyHistCardText(btn) {
      const card = btn ? btn.closest('.hist-card') : null;
      const raw = card ? card.getAttribute('data-copy') : '';
      if (!raw) return;
      copyToClipboard(raw, '📋 이력 내역 복사 완료!');
    }

    function formatShortHistDt(dtStr) {
      const s = String(dtStr || '').trim();
      const m = s.match(/^\d{4}-(\d{2}-\d{2})(?:\s+(\d{2}:\d{2}))?/);
      if (m) return m[2] ? `${m[1]} ${m[2]}` : m[1];
      return s;
    }

    function classifyHistoryKind(evType) {
      const t = String(evType || '');
      if (t.includes('적치')) return { kind: 'IN', cardCls: 'hc-in', badgeCls: 'hb-in', shortLbl: '적치' };
      if (t.includes('피킹')) return { kind: 'PICK', cardCls: 'hc-pick', badgeCls: 'hb-pick', shortLbl: '피킹' };
      if (t.includes('할당') || t.includes('출고')) return { kind: 'MOVE', cardCls: 'hc-alloc', badgeCls: 'hb-alloc', shortLbl: '할당' };
      if (t.includes('이동')) return { kind: 'MOVE', cardCls: 'hc-move', badgeCls: 'hb-move', shortLbl: '이동' };
      return { kind: 'ATTR', cardCls: 'hc-attr', badgeCls: 'hb-attr', shortLbl: '변경' };
    }

    function renderHistoryCardHtml(it, focusLoc) {
      const cls = classifyHistoryKind(it.type);
      const stripFl = (s) => String(s || '').replace(/^3F-/, '');
      const fromTxt = it.fromLoc ? escapeHtml(it.fromLoc) : '-';
      const toTxt = it.toLoc ? escapeHtml(it.toLoc) : '-';
      const routeHtml = (it.fromLoc && it.toLoc)
        ? `${fromTxt} → ${toTxt}`
        : (it.toLoc ? toTxt : (it.fromLoc ? fromTxt : '-'));
      const shortRouteHtml = (it.fromLoc && it.toLoc)
        ? `${escapeHtml(stripFl(it.fromLoc))}→${escapeHtml(stripFl(it.toLoc))}`
        : (it.toLoc ? escapeHtml(stripFl(it.toLoc)) : (it.fromLoc ? escapeHtml(stripFl(it.fromLoc)) : '-'));

      let qtyPrefix = '';
      if (focusLoc) {
        if (it.toLoc === focusLoc && it.fromLoc !== focusLoc) qtyPrefix = '+';
        else if (it.fromLoc === focusLoc && it.toLoc !== focusLoc) qtyPrefix = '-';
      } else if (cls.kind === 'IN') {
        qtyPrefix = '+';
      } else if (cls.kind === 'PICK') {
        qtyPrefix = '-';
      }
      const qtyColor = qtyPrefix === '+' ? '#4ade80' : (qtyPrefix === '-' ? '#f87171' : '#f1f5f9');

      const metaParts = [];
      if (isValidLotToken(it.palletId)) metaParts.push(`제품LOT(PLT): <strong>${escapeHtml(it.palletId)}</strong>`);
      if (isValidLotToken(it.lot)) metaParts.push(`입고LOT: ${escapeHtml(it.lot)}`);
      if (it.worker) metaParts.push(`👤 ${escapeHtml(it.worker)}`);
      const detailHtml = it.detail ? `<div style="margin-top:2px; color:#cbd5e1;">💬 ${escapeHtml(it.detail)}</div>` : '';

      const safeSku = String(it.skuId || '').replace(/'/g, "\\'");
      const safeTo = String(it.toLoc || '').replace(/'/g, "\\'");
      const safeFr = String(it.fromLoc || '').replace(/'/g, "\\'");
      const pivotBtns = [];
      if (it.skuId) {
        pivotBtns.push(`<button type="button" class="hist-pivot-btn" style="border-color:#0284c7; color:#38bdf8;" onclick="openSkuLocationsModal('${safeSku}')">📍 ${escapeHtml(it.skuId)} 보관위치</button>`);
        pivotBtns.push(`<button type="button" class="hist-pivot-btn" onclick="openHistoryModal('${safeSku}')">🔎 ${escapeHtml(it.skuId)} 전체경로</button>`);
      }
      if (it.fromLoc && /^(B?\d+F)-/.test(it.fromLoc) && it.fromLoc !== focusLoc) {
        pivotBtns.push(`<button type="button" class="hist-pivot-btn" onclick="openHistoryModal('${safeFr}')">📍 ${escapeHtml(it.fromLoc)}</button>`);
      }
      if (it.toLoc && /^(B?\d+F)-/.test(it.toLoc) && it.toLoc !== focusLoc) {
        pivotBtns.push(`<button type="button" class="hist-pivot-btn" onclick="openHistoryModal('${safeTo}')">📍 ${escapeHtml(it.toLoc)}</button>`);
      }

      const routePlain = (it.fromLoc && it.toLoc)
        ? `${it.fromLoc} → ${it.toLoc}`
        : (it.toLoc || it.fromLoc || '-');
      const copyLine = [
        `[${it.type || '변동'}]`,
        it.dt || '',
        routePlain,
        it.skuId ? `[${it.skuId}] ${it.skuName || ''}`.trim() : (it.skuName || ''),
        `${qtyPrefix}${(Number(it.qty) || 0).toLocaleString()}EA`,
        isValidLotToken(it.palletId) ? `PLT:${it.palletId}` : '',
        isValidLotToken(it.lot) ? `LOT:${it.lot}` : '',
        it.worker || '',
        it.detail || ''
      ].filter(Boolean).join(' | ');
      const safeCopyAttr = escapeHtml(copyLine);
      pivotBtns.push(`<button type="button" class="hist-pivot-btn" style="border-color:rgba(250,204,21,0.45); color:#fde047;" onclick="copyHistCardText(this)">📋 복사</button>`);

      if (historyCompactMode) {
        const shortDt = formatShortHistDt(it.dt);
        const lotShort = isValidLotToken(it.palletId) ? it.palletId : (isValidLotToken(it.lot) ? it.lot : '');
        const skuDisp = `${it.skuId ? `[${escapeHtml(it.skuId)}] ` : ''}${escapeHtml(it.skuName || '')}`;
        return `
          <div class="hist-card is-compact ${cls.cardCls}" data-copy="${safeCopyAttr}" onclick="toggleCompactHistCard(this, event)">
            <div class="hist-c-row1">
              <div class="hist-c-left">
                <span class="hist-c-badge ${cls.badgeCls}">${escapeHtml(cls.shortLbl)}</span>
                <span class="hist-c-dt">${escapeHtml(shortDt)}</span>
                <span class="hist-c-route">${shortRouteHtml}</span>
              </div>
              <span class="hist-c-qty" style="color:${qtyColor};">${qtyPrefix}${(Number(it.qty) || 0).toLocaleString()}</span>
            </div>
            <div class="hist-c-row2">
              <span class="hist-c-sku">${skuDisp || '-'}</span>
              ${lotShort ? `<span class="hist-c-lot">${escapeHtml(lotShort)}</span>` : ''}
            </div>
            <div class="hist-c-expand">
              <div class="hist-meta">
                <div><strong>${escapeHtml(it.type || '변동')}</strong> · ${escapeHtml(it.dt || '')} · ${routeHtml}</div>
                ${metaParts.length > 0 ? `<div>${metaParts.join(' · ')}</div>` : ''}
                ${detailHtml}
              </div>
              ${pivotBtns.length > 0 ? `<div class="hist-pivot-row">${pivotBtns.join('')}</div>` : ''}
            </div>
          </div>
        `;
      }

      return `
        <div class="hist-card ${cls.cardCls}" data-copy="${safeCopyAttr}">
          <div class="hist-card-top">
            <div>
              <span class="hist-badge ${cls.badgeCls}">${escapeHtml(it.type || '변동')}</span>
              <span style="font-size:11px; color:#94a3b8; margin-left:4px;">${escapeHtml(it.dt || '')}</span>
            </div>
            <strong style="font-size:13px; color:${qtyColor};">${qtyPrefix}${(Number(it.qty) || 0).toLocaleString()} EA</strong>
          </div>
          <div class="hist-route">${routeHtml}</div>
          <div style="font-size:12px; font-weight:700; color:#e2e8f0; margin-bottom:2px;">
            ${it.skuId ? `[${escapeHtml(it.skuId)}] ` : ''}${escapeHtml(it.skuName || '')}
          </div>
          <div class="hist-meta">
            ${metaParts.join(' · ')}
            ${detailHtml}
          </div>
          ${pivotBtns.length > 0 ? `<div class="hist-pivot-row">${pivotBtns.join('')}</div>` : ''}
        </div>
      `;
    }

    function renderInlineLocHistoryFromCache() {
      const body = document.getElementById('auditLocHistBody');
      const d = inlineHistCacheData;
      if (!body || !d) return;
      const items = d.items || [];
      const s = d.summary || {};
      const ar = d.archiveRange || {};
      const spanTxt = (ar.oldestDate && ar.newestDate)
        ? `보유 ${ar.spanDays || 0}일치 (${ar.oldestDate}~${ar.newestDate})`
        : '누적 이력';
      if (items.length === 0) {
        body.innerHTML = `<div style="text-align:center; padding:10px; font-size:12px; color:#94a3b8;">${escapeHtml(spanTxt)} 동안 이 로케이션의 이동·속성변경 기록이 없습니다.</div>`;
        return;
      }
      const sumLine = `<div class="hist-inline-sum-bar">` +
        `<span>${escapeHtml(spanTxt)} · 유입 <span style="color:#4ade80;">+${(s.inQty || 0).toLocaleString()}</span> · 유출 <span style="color:#f87171;">-${(s.outQty || 0).toLocaleString()}</span> (${s.totalMatched || items.length}건)</span>` +
        `<span style="font-size:10px; color:#94a3b8;">${historyCompactMode ? '행 터치=상세' : ''}</span>` +
        `</div>`;
      body.innerHTML = sumLine + items.map(it => renderHistoryCardHtml(it, d.loc)).join('');
    }

    function resetInlineLocHistory(loc, matchedSys) {
      inlineHistOpen = false;
      inlineHistLoadedLoc = '';
      inlineHistCacheData = null;
      syncHistoryCompactButtons();
      const body = document.getElementById('auditLocHistBody');
      const btn = document.getElementById('btnLoadInlineHist');
      const pivWrap = document.getElementById('auditLocHistSkuPivots');
      if (body) { body.style.display = 'none'; body.innerHTML = ''; }
      if (btn) btn.textContent = '경위 불러오기 ▼';

      if (pivWrap) {
        const uniqSkus = Array.from(new Set((matchedSys || []).map(r => r.skuId).filter(Boolean)));
        if (uniqSkus.length > 0) {
          pivWrap.style.display = 'block';
          pivWrap.innerHTML = `<div class="hist-pivot-row">` + uniqSkus.slice(0, 4).map(s => {
            const safeS = s.replace(/'/g, "\\'");
            const locSet = new Set();
            auditSysRows.forEach(r => { if (r.skuId === s && r.sysQty > 0) locSet.add(r.loc); });
            const cntLabel = locSet.size > 0 ? ` (${locSet.size}칸)` : '';
            return `<button type="button" class="hist-pivot-btn" style="border-color:#0284c7; color:#38bdf8; background:rgba(56,189,248,0.10);" onclick="openSkuLocationsModal('${safeS}')">📍 ${escapeHtml(s)} 전체 위치${cntLabel}</button>` +
                   `<button type="button" class="hist-pivot-btn" style="border-color:#0d9488; color:#5eead4;" onclick="openHistoryModal('${safeS}')">🔎 ${escapeHtml(s)} 전체 경로</button>`;
          }).join('') + `</div>`;
        } else {
          pivWrap.style.display = 'none';
          pivWrap.innerHTML = '';
        }
      }
    }

    async function toggleInlineLocHistory() {
      const body = document.getElementById('auditLocHistBody');
      const btn = document.getElementById('btnLoadInlineHist');
      const wrap = document.getElementById('auditLocHistoryWrap');
      if (!body || !btn || !currentAuditLoc) return;

      syncHistoryCompactButtons();
      inlineHistOpen = !inlineHistOpen;
      body.style.display = inlineHistOpen ? 'block' : 'none';
      btn.textContent = inlineHistOpen ? '접기 ▲' : '경위 불러오기 ▼';
      if (!inlineHistOpen) return;

      if (wrap && typeof wrap.scrollIntoView === 'function') {
        setTimeout(() => wrap.scrollIntoView({ behavior: 'smooth', block: 'start' }), 40);
      }

      if (inlineHistLoadedLoc === currentAuditLoc && inlineHistCacheData) {
        renderInlineLocHistoryFromCache();
        return;
      }
      body.innerHTML = '<div style="text-align:center; padding:12px; font-size:12px; color:#94a3b8;">⏳ 장기 누적 이력 불러오는 중...</div>';

      try {
        const res = await fetch(`${GAS_API_URL}?action=history&loc=${encodeURIComponent(currentAuditLoc)}&limit=100&t=${Date.now()}`);
        const json = await res.json();
        if (!json || !json.success) throw new Error((json && json.message) || '조회 실패');

        inlineHistLoadedLoc = currentAuditLoc;
        inlineHistCacheData = {
          loc: currentAuditLoc,
          items: json.items || [],
          summary: json.summary || {},
          archiveRange: json.archiveRange || {}
        };
        renderInlineLocHistoryFromCache();
        if (wrap && typeof wrap.scrollIntoView === 'function') {
          setTimeout(() => wrap.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
        }
      } catch (err) {
        body.innerHTML = `<div style="text-align:center; padding:10px; font-size:12px; color:#f87171;">불러오기 실패: ${escapeHtml(err.message || err)}</div>`;
      }
    }

    function openHistoryModal(initialQuery) {
      isModalOpen = true;
      historyTypeFilter = 'ALL';
      syncHistoryCompactButtons();
      document.querySelectorAll('#historyTypeSeg .seg-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.ht === 'ALL');
      });
      const input = document.getElementById('historySearchInput');
      if (input) input.value = String(initialQuery || '').trim().toUpperCase();
      document.getElementById('historyModal').classList.add('open');
      runHistorySearch();
    }

    function closeHistoryModal() {
      document.getElementById('historyModal').classList.remove('open');
      if (!hasAnyOpenModal()) {
        setTimeout(() => { isModalOpen = false; }, 250);
      }
    }

    function setHistoryTypeFilter(ht) {
      historyTypeFilter = ht;
      document.querySelectorAll('#historyTypeSeg .seg-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.ht === ht);
      });
      renderHistoryModalList(historyLastFocusLoc);
    }

    function computeLocalSysStockForQuery(qUpper) {
      if (!qUpper || !auditSysRows || auditSysRows.length === 0) return null;
      let total = 0;
      const locSet = new Set();
      for (let i = 0; i < auditSysRows.length; i++) {
        const r = auditSysRows[i];
        if (r.loc === qUpper || String(r.skuId || '').toUpperCase() === qUpper || String(r.palletId || '').toUpperCase() === qUpper) {
          total += (Number(r.sysQty) || 0);
          locSet.add(r.loc);
        }
      }
      return { qty: total, locs: locSet.size };
    }

    async function runHistorySearch() {
      const q = String(document.getElementById('historySearchInput').value || '').trim().toUpperCase();
      const listEl = document.getElementById('historyModalList');
      const metaEl = document.getElementById('historyModalMeta');
      listEl.innerHTML = '<div style="text-align:center; padding:24px; color:#94a3b8; font-size:13px;">⏳ 최근 30일 이동·적치·피킹 이력 조회 중...</div>';

      const isExactLoc = /^(B?\d+F)-[A-Z0-9]+-[A-Z0-9]+/.test(q) && !q.includes(' ');
      historyLastFocusLoc = isExactLoc ? q : '';
      const paramStr = isExactLoc
        ? `loc=${encodeURIComponent(q)}`
        : `q=${encodeURIComponent(q)}`;

      try {
        const res = await fetch(`${GAS_API_URL}?action=history&${paramStr}&limit=200&t=${Date.now()}`);
        const json = await res.json();
        if (!json || !json.success) throw new Error((json && json.message) || '조회 실패');

        historyCacheItems = json.items || [];
        const s = json.summary || {};

        const localStock = computeLocalSysStockForQuery(q);
        document.getElementById('hSumStock').textContent = localStock ? `${localStock.qty.toLocaleString()}` : '-';
        document.getElementById('hSumIn').textContent = `+${(s.inQty || 0).toLocaleString()}`;
        document.getElementById('hSumMove').textContent = isExactLoc
          ? `-${(s.outQty || 0).toLocaleString()}`
          : (s.moveOutQty || 0).toLocaleString();
        document.getElementById('hSumPick').textContent = `-${(s.pickQty || 0).toLocaleString()}`;

        const ar = json.archiveRange || {};
        const spanTxt = (ar.oldestDate && ar.newestDate)
          ? `보유 ${ar.spanDays || 0}일치 (${ar.oldestDate} ~ ${ar.newestDate})`
          : '누적 이력';
        const speedTxt = (typeof json.elapsedMs === 'number') ? ` · ⚡${(json.elapsedMs / 1000).toFixed(2)}초` : '';
        const stockHint = (localStock && localStock.locs > 0) ? ` · 현재 전산 ${localStock.locs}칸 보관중` : '';
        metaEl.textContent = q
          ? `[${q}] ${spanTxt} 중 일치 ${s.totalMatched || historyCacheItems.length}건 (최신순 ${historyCacheItems.length}건 표시${stockHint}${speedTxt})`
          : `${spanTxt} 최신 ${historyCacheItems.length}건 표시${speedTxt} (검색어로 로케이션·SKU·파렛트를 필터링하세요)`;

        renderHistoryModalList(historyLastFocusLoc);
      } catch (err) {
        listEl.innerHTML = `<div class="card" style="text-align:center; color:#dc2626;">이력을 불러오지 못했습니다: ${escapeHtml(err.message || err)}</div>`;
      }
    }

    function renderHistoryModalList(focusLoc) {
      const listEl = document.getElementById('historyModalList');
      const filtered = historyCacheItems.filter(it => {
        if (historyTypeFilter === 'ALL') return true;
        return classifyHistoryKind(it.type).kind === historyTypeFilter;
      });
      if (filtered.length === 0) {
        listEl.innerHTML = '<div style="text-align:center; padding:26px; color:#94a3b8; font-size:13px;">해당 조건의 이동·변동 경위가 없습니다.</div>';
        return;
      }
      listEl.innerHTML = filtered.map(it => renderHistoryCardHtml(it, focusLoc || '')).join('');
    }

    // ================= 동일 SKU 전체 보관 위치 · 품목/파렛트 스캔 추적 (v23) =================
    let currentSkuLocsSkuId = '';
    let currentSkuLocsHighlightPallet = '';
    let currentSkuLocsVariants = [];
    let currentSkuLocsSort = 'loc'; // 'loc' | 'exp' | 'qty'

    function openSkuLocationsModal(skuId, highlightPallet, variantList, customTitleHint, initSort) {
      const targetSku = String(skuId || '').trim();
      if (!targetSku) return;

      isModalOpen = true;
      currentSkuLocsSkuId = targetSku;
      currentSkuLocsHighlightPallet = String(highlightPallet || '').trim().toUpperCase();
      currentSkuLocsVariants = Array.isArray(variantList) ? variantList : [];
      currentSkuLocsSort = (initSort === 'exp' || initSort === 'qty') ? initSort : 'loc';

      document.querySelectorAll('#skuLocsSortSeg .seg-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.ss === currentSkuLocsSort);
      });

      const badge = document.getElementById('skuLocsModalBadge');
      if (badge) {
        badge.textContent = customTitleHint || (currentSkuLocsHighlightPallet
          ? `🏷️ 파렛트 ${currentSkuLocsHighlightPallet} · 동일 품목 전체 위치`
          : '📍 동일 품목 전체 보관 위치');
      }

      const varWrap = document.getElementById('skuLocsVariantTabs');
      if (varWrap) {
        if (currentSkuLocsVariants.length > 1) {
          varWrap.style.display = 'flex';
          varWrap.innerHTML = currentSkuLocsVariants.map(v => {
            const safeV = String(v.skuId || '').replace(/'/g, "\\'");
            const activeCls = (v.skuId === targetSku) ? ' active' : '';
            return `<span class="chip${activeCls}" onclick="switchSkuLocsVariant('${safeV}')">[${escapeHtml(v.skuId)}] ${escapeHtml(v.skuName || '')}</span>`;
          }).join('');
        } else {
          varWrap.style.display = 'none';
          varWrap.innerHTML = '';
        }
      }

      renderSkuLocationsModalContent();
      document.getElementById('skuLocsModal').classList.add('open');
    }

    function switchSkuLocsVariant(skuId) {
      currentSkuLocsSkuId = skuId;
      document.querySelectorAll('#skuLocsVariantTabs .chip').forEach(c => {
        c.classList.toggle('active', c.textContent.startsWith(`[${skuId}]`));
      });
      renderSkuLocationsModalContent();
    }

    function setSkuLocsSort(sortKey) {
      currentSkuLocsSort = sortKey;
      document.querySelectorAll('#skuLocsSortSeg .seg-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.ss === sortKey);
      });
      renderSkuLocationsModalContent();
    }

    function renderSkuLocationsModalContent() {
      const targetUpper = String(currentSkuLocsSkuId || '').trim().toUpperCase();
      const matched = auditSysRows.filter(r =>
        String(r.skuId || '').trim().toUpperCase() === targetUpper && (Number(r.sysQty) || 0) > 0
      );

      // Group rows by loc+lot+pallet so each rack line is crisp
      const locSet = new Set();
      let totalQty = 0;
      let repName = '';
      let repPack = 1;
      let repBarcode = '';

      matched.forEach(r => {
        locSet.add(r.loc);
        totalQty += (Number(r.sysQty) || 0);
        if (!repName && r.skuName) repName = r.skuName;
        if (repPack <= 1 && r.packQty > 1) repPack = r.packQty;
        if (!repBarcode && r.barcode) repBarcode = r.barcode;
      });

      document.getElementById('skuLocsSkuId').textContent = `[${currentSkuLocsSkuId}]`;
      document.getElementById('skuLocsSkuName').textContent = repName || '현재 층 전산재고 없음';
      document.getElementById('skuLocsExtraMeta').textContent = [
        repBarcode ? `바코드: ${repBarcode}` : '',
        repPack > 1 ? `입수: ${repPack} EA/박스` : '',
        currentSkuLocsHighlightPallet ? `스캔 파렛트: ${currentSkuLocsHighlightPallet}` : ''
      ].filter(Boolean).join(' · ');

      document.getElementById('slSumLocs').textContent = `${locSet.size}칸`;
      document.getElementById('slSumQty').textContent = `${totalQty.toLocaleString()} EA`;
      if (repPack > 1) {
        const b = Math.floor(totalQty / repPack);
        const rem = totalQty % repPack;
        document.getElementById('slSumBox').textContent = rem > 0 ? `${b.toLocaleString()}박스+${rem}` : `${b.toLocaleString()}박스`;
        document.getElementById('slSumBoxLbl').textContent = `환산 (입수 ${repPack})`;
      } else {
        document.getElementById('slSumBox').textContent = `${matched.length}건`;
        document.getElementById('slSumBoxLbl').textContent = '전산 행수';
      }

      renderPutawayRecommendationsForSku(matched);
      const listEl = document.getElementById('skuLocsList');
      if (matched.length === 0) {
        listEl.innerHTML = `<div class="card" style="text-align:center; padding:22px; color:#94a3b8; font-size:13px;">
          현재 ${selectedFloor} 전산재고에 남아 있는 로케이션이 없습니다.<br>
          <button type="button" class="btn btn-audit" style="margin-top:10px; padding:9px 14px; font-size:12.5px;" onclick="jumpSkuLocsToHistory()">📜 30일 이동경위에서 추적하기</button>
        </div>`;
        return;
      }

      const sorted = matched.slice();
      sorted.sort((a, b) => {
        // Highlighted pallet always floats to top
        if (currentSkuLocsHighlightPallet) {
          const aHit = String(a.palletId || '').toUpperCase() === currentSkuLocsHighlightPallet ? 1 : 0;
          const bHit = String(b.palletId || '').toUpperCase() === currentSkuLocsHighlightPallet ? 1 : 0;
          if (aHit !== bHit) return bHit - aHit;
        }
        if (currentSkuLocsSort === 'exp') {
          const ae = a.expDate || '9999-99-99';
          const be = b.expDate || '9999-99-99';
          if (ae !== be) return ae.localeCompare(be);
        } else if (currentSkuLocsSort === 'qty') {
          if (a.sysQty !== b.sysQty) return a.sysQty - b.sysQty;
        }
        const zCmp = compareZoneCodes(a.zone, b.zone);
        if (zCmp !== 0) return zCmp;
        const bayA = parseInt(a.bay, 10), bayB = parseInt(b.bay, 10);
        if (!isNaN(bayA) && !isNaN(bayB) && bayA !== bayB) return bayA - bayB;
        const lvA = parseInt(a.level, 10), lvB = parseInt(b.level, 10);
        if (!isNaN(lvA) && !isNaN(lvB) && lvA !== lvB) return lvA - lvB;
        return String(a.loc).localeCompare(String(b.loc));
      });

      listEl.innerHTML = sorted.map(r => {
        const isHl = currentSkuLocsHighlightPallet && String(r.palletId || '').toUpperCase() === currentSkuLocsHighlightPallet;
        const alloc = wmsAllocByLocMap.get(r.loc);
        const cardCls = isHl ? ' slc-highlight' : (r.isHoldStatus ? ' slc-hold' : ((alloc || r.holdQty > 0) ? ' slc-alloc' : ''));
        const pack = r.packQty > 0 ? r.packQty : 1;
        const boxTxt = pack > 1
          ? ` (${Math.floor(r.sysQty / pack)}박스${r.sysQty % pack > 0 ? '+' + (r.sysQty % pack) : ''})`
          : '';

        const badges = [];
        if (isHl) badges.push('<span class="badge badge-extra">🏷️ 스캔 파렛트</span>');
        if (r.isHoldStatus) badges.push(`<span class="badge badge-hold">⚠️ ${escapeHtml(r.status)}</span>`);
        if (r.isExpiringSoon) {
          badges.push(r.isExpired
            ? `<span class="badge badge-exp-over">⛔ 만료</span>`
            : `<span class="badge badge-exp-soon">⏰ D-${r.daysToExp}</span>`);
        }
        if (alloc) {
          badges.push(`<span class="badge badge-alloc">🔒 할당 ${alloc.qty.toLocaleString()}EA</span>`);
        } else if (r.holdQty > 0) {
          badges.push(`<span class="badge badge-alloc">🔒 비가용 ${r.holdQty.toLocaleString()}EA</span>`);
        }

        const safeLoc = String(r.loc || '').replace(/'/g, "\\'");
        return `
          <div class="sku-loc-card${cardCls}" onclick="jumpFromSkuLocsToAudit('${safeLoc}')">
            <div class="sku-loc-top">
              <div>
                <span class="sku-loc-code">${escapeHtml(r.loc)}</span>
                ${badges.join('')}
              </div>
              <span class="sku-loc-qty">${r.sysQty.toLocaleString()} EA<span style="font-size:11px; font-weight:700; color:#94a3b8;">${boxTxt}</span></span>
            </div>
            <div class="sku-loc-meta">
              제품LOT(PLT): <strong style="color:#38bdf8;">${escapeHtml(r.palletId || '-')}</strong> · 유통일: <strong>${escapeHtml(r.expDate || '-')}</strong> · 입고LOT: ${escapeHtml(r.lot || '-')}
            </div>
          </div>
        `;
      }).join('');
    }

    function jumpFromSkuLocsToAudit(loc) {
      document.getElementById('skuLocsModal').classList.remove('open');
      openAuditModalForCode(loc);
    }

    function jumpSkuLocsToHistory() {
      const q = currentSkuLocsHighlightPallet || currentSkuLocsSkuId;
      document.getElementById('skuLocsModal').classList.remove('open');
      openHistoryModal(q);
    }

    function filterMainByCurrentSku() {
      const q = currentSkuLocsSkuId;
      closeSkuLocsModal();
      document.getElementById('auditModal').classList.remove('open');
      isModalOpen = false;
      selectedZones.clear();
      selectedTiers.clear();
      renderTierFilterBar();
      const inp = document.getElementById('listSearchInput');
      if (inp) inp.value = q;
      setStatusFilter('ALL');
      setSearchQuery(q);
      closeMainSkuQuickBox();
      showToast(`🔎 [${q}] 전체 보관 로케이션으로 목록을 필터링했습니다.`);
    }

    function closeSkuLocsModal() {
      document.getElementById('skuLocsModal').classList.remove('open');
      if (!hasAnyOpenModal()) {
        setTimeout(() => { isModalOpen = false; }, 250);
      }
    }

    function handleItemLookupScan(rawCode) {
      const code = String(rawCode || '').trim().toUpperCase();
      if (!code) return;

      // 1) 로케이션 바코드를 찍은 경우 바로 해당 자리 실사·상세창 열기
      if (LOCATION_REGEX.test(code)) {
        const loc = attachFloorIfMissing(code, selectedFloor).code;
        updateHud(`로케이션 인식: ${loc}`);
        openAuditModalForCode(loc);
        return;
      }

      // 2) 파렛트 ID 매칭
      const palRows = auditPalletIndex.get(code) || [];
      if (palRows.length > 0) {
        const uniqSkuMap = new Map();
        palRows.forEach(r => {
          if (!uniqSkuMap.has(r.skuId)) uniqSkuMap.set(r.skuId, { skuId: r.skuId, skuName: r.skuName });
        });
        const variants = Array.from(uniqSkuMap.values());
        updateHud(`🏷️ 파렛트 인식: ${code}`);
        showToast(`🏷️ 파렛트 [${code}] 발견 (${palRows[0].loc})`);
        openSkuLocationsModal(variants[0].skuId, code, variants, `🏷️ 파렛트 ${code} 추적 결과`);
        return;
      }

      // 3) 상품 바코드 매칭
      const stripped = code.replace(/^0+/, '');
      const bcRows = auditBarcodeIndex.get(code) || auditBarcodeIndex.get(stripped) || [];
      if (bcRows.length > 0) {
        const uniqSkuMap = new Map();
        bcRows.forEach(r => {
          if (!uniqSkuMap.has(r.skuId)) uniqSkuMap.set(r.skuId, { skuId: r.skuId, skuName: r.skuName });
        });
        const variants = Array.from(uniqSkuMap.values());
        updateHud(`📦 상품 바코드 인식: ${variants[0].skuId}`);
        showToast(`📦 [${variants[0].skuId}] 보관 위치 조회`);
        openSkuLocationsModal(variants[0].skuId, '', variants, `📦 상품바코드 ${code} 보관 위치`);
        return;
      }

      // 4) SKU ID 정확 일치 매칭
      const skuHit = auditSysRows.find(r => String(r.skuId || '').trim().toUpperCase() === code);
      if (skuHit) {
        updateHud(`🔎 SKU 인식: ${skuHit.skuId}`);
        openSkuLocationsModal(skuHit.skuId, '', [], `🔎 SKU ${skuHit.skuId} 보관 위치`);
        return;
      }

      // 5) 현재고에 없는 파렛트·SKU·바코드 -> 30일 이동경위로 자동 역추적
      updateHud(`현재고 없음 → 30일 이동경위 추적: ${code}`);
      showToast(`현재고 없음 → [${code}] 30일 이동경위를 추적합니다.`);
      openHistoryModal(code);
    }

    // ================= v25 2단계: 합적 추천 · 적치 빈자리 추천 · 연속 실사 · 카톡 보고 =================
    function hasAnyOpenModal() {
      const ids = ['confirmModal', 'auditModal', 'historyModal', 'skuLocsModal', 'consolidationModal', 'inboundModal', 'inboundItemModal', 'inboundReportModal', 'inboundUnresolvedModal', 'photoAnnotateModal', 'photoCompareModal', 'labelPrintModal', 'ghostTraceModal', 'ghDeployModal', 'moreToolsSheetModal', 'filterSheetModal'];
      return ids.some(id => {
        const el = document.getElementById(id);
        return !!(el && el.classList.contains('open'));
      });
    }

    // --- 2A. 재고조사 연속 진행 (선택된 동선: 단수우선 ↔ 열우선 반영) ---
    function findNextAuditLocation(curLoc) {
      const upperCur = String(curLoc || '').trim().toUpperCase();
      if (!upperCur) return '';
      const curZone = normalizeZone(parseCodeParts(upperCur, selectedFloor).zone);
      const filtered = getFilteredData();
      const idx = filtered.findIndex(d => String(d.code || '').toUpperCase() === upperCur);

      const isTarget = (code) => {
        const a = auditStateByLocMap.get(String(code || '').toUpperCase());
        if (statusFilter === 'RECHECK') return !!(a && a.needsRecheck);
        return !a || a.state === 'TODO';
      };

      if (idx >= 0) {
        // 1순위: 현재 동선 정렬된 필터 목록의 다음 항목 중 같은 구역 대상 칸
        for (let i = idx + 1; i < filtered.length; i++) {
          const z = filtered[i].gLineNorm || normalizeZone(filtered[i].gLine);
          if (z === curZone && isTarget(filtered[i].code)) return filtered[i].code;
        }
        // 2순위: 현재 필터 목록의 다음 항목 중 아무 대상 칸
        for (let i = idx + 1; i < filtered.length; i++) {
          if (isTarget(filtered[i].code)) return filtered[i].code;
        }
        // 3순위: 현재 필터 목록의 바로 다음 칸 (재검수 포함)
        if (idx + 1 < filtered.length) return filtered[idx + 1].code;
      }

      // 4순위: 직접 스캔해서 들어온 경우 같은 구역 전산재고 중 현재 동선 순서로 다음 대상 칸
      const sameZoneTodo = allData.filter(d => {
        const z = d.gLineNorm || normalizeZone(d.gLine);
        if (z !== curZone) return false;
        const c = String(d.code || '').toUpperCase();
        if (c === upperCur) return false;
        const sys = auditSysByLocMap.get(c);
        return !!(sys && sys.totalQty > 0 && isTarget(c));
      });
      if (sameZoneTodo.length > 0) {
        const after = sameZoneTodo.find(d => compareLocCodeByFlowOrder(d.code, upperCur) > 0);
        return after ? after.code : sameZoneTodo[0].code;
      }
      return '';
    }

    function updateAuditNextButtonLabel(curLoc) {
      const btn = document.getElementById('btnAuditSaveNext');
      if (!btn) return;
      const chk2nd = document.getElementById('chkSecondConfirm');
      const is2nd = !!(currentAuditCanRecheck && chk2nd && chk2nd.checked);
      const nextLoc = findNextAuditLocation(curLoc);
      if (nextLoc) {
        const shortLoc = nextLoc.replace(FLOOR_PREFIX_REGEX, '');
        btn.textContent = is2nd ? `✅ 2차확정 + ${shortLoc} ▶` : `⚡ 저장 + ${shortLoc} ▶`;
        btn.style.display = 'block';
      } else {
        btn.textContent = is2nd ? '✅ 2차확정 + 다음 ▶' : '⚡ 저장 + 다음 ▶';
        btn.style.display = 'none';
      }
    }

    // --- 2B. 오차 · 보류 · 현황 카톡 보고 문구 원터치 복사 ---
    function formatBoxDiffStr(diffQty, packQty) {
      const p = Number(packQty) || 1;
      const absD = Math.abs(diffQty);
      const signWord = diffQty > 0 ? '과잉' : '부족';
      if (p > 1) {
        const b = Math.floor(absD / p);
        const rem = absD % p;
        const parts = [];
        if (b > 0) parts.push(`${b}박스`);
        if (rem > 0) parts.push(`${rem}EA`);
        return `${diffQty > 0 ? '+' : '-'}${absD.toLocaleString()} / ${parts.join('+')} ${signWord}`;
      }
      return `${diffQty > 0 ? '+' : '-'}${absD.toLocaleString()}EA ${signWord}`;
    }

    function copyCurrentAuditKakaoReport() {
      const loc = currentAuditLoc;
      if (!loc) return;
      const worker = document.getElementById('workerName').value.trim() || '현장작업자';
      const memo = document.getElementById('auditModalMemo').value.trim();
      const lines = [];

      if (currentAuditModalRows.length === 0) {
        const act = Number((document.getElementById('auditAct_0') || {}).value) || 0;
        if (currentFoundItems.length === 0) {
          lines.push(`[${loc}] 전산 0(빈자리) → 실사 ${act.toLocaleString()}EA${act === 0 ? ' (일치)' : ' (과잉)'}`);
        }
      } else {
        const issueLines = [];
        const allLines = [];
        currentAuditModalRows.forEach((row, idx) => {
          const actEl = document.getElementById(`auditAct_${idx}`);
          const act = actEl ? (Number(actEl.value) || 0) : row.sysQty;
          const diff = act - row.sysQty;
          const lotTag = isValidLotToken(row.palletId) ? ` [LOT:${row.palletId}]` : (isValidLotToken(row.lot) ? ` [LOT:${row.lot}]` : '');
          const stTag = row.isHoldStatus ? ` [상태:${row.status}]` : '';
          const expTag = row.isExpiringSoon ? (row.isExpired ? ` [만료:${row.expDate}]` : ` [유통임박 D-${row.daysToExp}]`) : '';
          const diffStr = diff === 0 ? '일치' : formatBoxDiffStr(diff, row.packQty);
          const line = `[${loc}] [${row.skuId}] ${row.skuName}${lotTag}${stTag}${expTag} | 전산 ${row.sysQty.toLocaleString()} → 실사 ${act.toLocaleString()} (${diffStr})`;
          allLines.push(line);
          if (diff !== 0 || row.isHoldStatus || row.isExpiringSoon) issueLines.push(line);
        });
        const picked = issueLines.length > 0 ? issueLines : allLines;
        picked.forEach(l => lines.push(l));
      }

      currentFoundItems.forEach((it, fIdx) => {
        const actEl = document.getElementById(`foundAct_${fIdx}`);
        const qty = actEl ? (Number(actEl.value) || 0) : (Number(it.actualQty) || 0);
        if (qty > 0) {
          const pack = it.packQty > 0 ? it.packQty : 1;
          const boxStr = pack > 1 ? ` (${Math.floor(qty / pack)}박스${qty % pack > 0 ? '+' + (qty % pack) : ''})` : '';
          const lotTag = isValidLotToken(it.palletId) ? ` [LOT:${it.palletId}]` : '';
          const origStr = it.originLoc ? ` / 원위치:${it.originLoc}` : '';
          lines.push(`[${loc}] +실물발견 [${it.skuId}] ${it.skuName}${lotTag} ${qty.toLocaleString()}EA${boxStr}${origStr}`);
        }
      });

      if (lines.length === 0) {
        showToast('복사할 내역이 없습니다.');
        return;
      }

      const chk2ndK = document.getElementById('chkSecondConfirm');
      const k2Tag = (currentAuditCanRecheck && chk2ndK && chk2ndK.checked) ? ' [2차확정]' : '';
      const tail = `${k2Tag}${memo ? ' | 사유: ' + memo : ''} (작업자: ${worker})`;
      const reportText = lines.length === 1
        ? `${lines[0]}${tail}`
        : `${lines.join('\n')}\n${memo ? '사유: ' + memo + ' · ' : ''}작업자: ${worker}`;

      copyToClipboard(reportText, '💬 카톡 보고 문구 복사 완료! 붙여넣기 하세요.');
    }

    // --- 2C. 실사 마감 진행률 구역별 요약 카톡 복사 ---
    function copyAuditProgressReport() {
      const groups = buildLocationGroups();
      if (groups.length === 0) {
        showToast('요약할 전산재고/실사 데이터가 없습니다.');
        return;
      }

      const targetGroups = selectedZones.size > 0
        ? groups.filter(g => selectedZones.has(g.zone))
        : groups;

      if (targetGroups.length === 0) {
        showToast('선택한 구역에 실사 대상이 없습니다.');
        return;
      }

      const zoneMap = new Map();
      let tot = 0, done = 0, match = 0, diff = 0;

      targetGroups.forEach(g => {
        tot++;
        if (g.state !== 'TODO') done++;
        if (g.state === 'MATCH') match++;
        if (g.state === 'DIFF' || g.state === 'EXTRA') diff++;

        const z = g.zone || '기타';
        if (!zoneMap.has(z)) zoneMap.set(z, { tot: 0, done: 0, match: 0, diff: 0 });
        const zs = zoneMap.get(z);
        zs.tot++;
        if (g.state !== 'TODO') zs.done++;
        if (g.state === 'MATCH') zs.match++;
        if (g.state === 'DIFF' || g.state === 'EXTRA') zs.diff++;
      });

      const pct = tot > 0 ? Math.round((done / tot) * 100) : 0;
      const now = new Date();
      const dtLabel = `${String(now.getMonth() + 1).padStart(2, '0')}/${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const worker = document.getElementById('workerName').value.trim() || '현장작업자';
      const scopeTxt = selectedZones.size > 0
        ? Array.from(selectedZones).sort(compareZoneCodes).join(', ')
        : `${selectedFloor} 전체`;

      const out = [
        `[${selectedFloor} 재고조사 진행 요약] (${dtLabel})`,
        `범위: ${scopeTxt} | 진행률: ${pct}% (${done.toLocaleString()}/${tot.toLocaleString()}칸)`,
        `- 일치: ${match.toLocaleString()}칸 / 오차·추가: ${diff.toLocaleString()}칸 / 미조사: ${(tot - done).toLocaleString()}칸`
      ];

      const zKeys = Array.from(zoneMap.keys()).sort(compareZoneCodes);
      const activeZones = selectedZones.size > 0
        ? zKeys
        : zKeys.filter(z => zoneMap.get(z).done > 0);

      if (activeZones.length > 0) {
        out.push('[구역별 진행 현황]');
        activeZones.forEach(z => {
          const zs = zoneMap.get(z);
          out.push(`· ${z}: ${zs.done}/${zs.tot}칸 (일치 ${zs.match}, 오차 ${zs.diff})`);
        });
      }
      out.push(`(보고자: ${worker})`);

      copyToClipboard(out.join('\n'), `📊 실사 요약 복사 완료! (완료 ${done}/${tot}칸 · 오차 ${diff}칸)`);
    }

    // --- 2D. v40.7 스마트 적치 랙 추천 엔진 (3F 실측 통로·방화구획 · 30일 회전율 ABC · LOT/FEFO · 오류존 자동제외) ---
    const SMART_PUTAWAY_MODE_KEY = 'wms_smart_putaway_mode_v1';
    let smartPutawayMode = 'SMART'; // 'SMART' | 'MERGE' | 'LOW' | 'HIGH'
    try {
      const savedSpMode = localStorage.getItem(SMART_PUTAWAY_MODE_KEY);
      if (savedSpMode === 'SMART' || savedSpMode === 'MERGE' || savedSpMode === 'LOW' || savedSpMode === 'HIGH') smartPutawayMode = savedSpMode;
    } catch (e) {}

    function setSmartPutawayMode(mode, sourceCtx) {
      if (mode !== 'SMART' && mode !== 'MERGE' && mode !== 'LOW' && mode !== 'HIGH') return;
      smartPutawayMode = mode;
      try { localStorage.setItem(SMART_PUTAWAY_MODE_KEY, mode); } catch (e) {}
      if (sourceCtx === 'SKU') {
        renderSkuLocationsModalContent();
      } else if (sourceCtx === 'INBOUND' && typeof refreshInboundPutawayNow === 'function') {
        refreshInboundPutawayNow();
      } else if (sourceCtx === 'DOCK' && typeof renderIbDockPanel === 'function') {
        renderIbDockPanel();
      } else {
        if (document.getElementById('skuLocsModal') && document.getElementById('skuLocsModal').classList.contains('open')) {
          renderSkuLocationsModalContent();
        }
        if (typeof renderIbDockPanel === 'function' && ibMainTab === 'DOCK') {
          renderIbDockPanel();
        }
      }
    }

    function extractZoneNum(zCode) {
      const m = String(zCode || '').toUpperCase().match(/^([A-Z]+)(\d+)$/);
      if (!m) return { prefix: String(zCode || ''), num: -1 };
      return { prefix: m[1], num: parseInt(m[2], 10) };
    }

    // 3F 실측 방화구획(B1: G01~11, B2: G12~22, B3: G23~33) 및 통로 번호 계산
    function get3FZoneTopology(zCode) {
      const z = normalizeZone(zCode);
      const info = extractZoneNum(z);
      let blockIdx = -1;
      let unitIdx = -1;
      for (let bi = 0; bi < LAYOUT_3F_BLOCKS.length; bi++) {
        const units = LAYOUT_3F_BLOCKS[bi].units;
        for (let ui = 0; ui < units.length; ui++) {
          if (units[ui].includes(z)) {
            blockIdx = bi;
            unitIdx = ui;
            break;
          }
        }
        if (blockIdx >= 0) break;
      }
      return {
        zone: z,
        prefix: info.prefix,
        num: info.num,
        blockIdx: blockIdx,
        unitIdx: unitIdx,
        facingZone: FACING_AISLE_3F[z] || ''
      };
    }

    // SKU 회전율(ABC 등급) 계산: 실시간 출고할당 + 최근 7/14일 랙 활동(locLastActMap) + 30일 피킹/이동이력(historyCacheItems)
    function computeSkuVelocityProfile(skuId, matchedRows) {
      const skuUpper = String(skuId || '').trim().toUpperCase();
      const rows = Array.isArray(matchedRows) ? matchedRows : [];
      const nowMs = Date.now();
      let activeAllocHits = 0;
      let activeAllocQty = 0;
      let recent7dRacks = 0;
      let recent14dRacks = 0;
      let pickHistHits = 0;

      if (skuUpper && wmsAllocByLocMap && wmsAllocByLocMap.size > 0) {
        wmsAllocByLocMap.forEach(al => {
          if (al && String(al.skuId || '').trim().toUpperCase() === skuUpper) {
            activeAllocHits += Math.max(1, Number(al.count) || 1);
            activeAllocQty += Number(al.qty) || 0;
          }
        });
      }

      const seenRack = new Set();
      rows.forEach(r => {
        const loc = String(r.loc || '').toUpperCase();
        if (!loc || seenRack.has(loc) || isDockRecvLoc(loc)) return;
        seenRack.add(loc);
        const lastYmd = locLastActMap && locLastActMap[loc] ? String(locLastActMap[loc]) : '';
        if (lastYmd && /^\d{4}-\d{2}-\d{2}$/.test(lastYmd)) {
          const dtMs = Date.parse(lastYmd + 'T00:00:00');
          if (!isNaN(dtMs)) {
            const ageDays = Math.floor((nowMs - dtMs) / 86400000);
            if (ageDays <= 7) recent7dRacks++;
            else if (ageDays <= 14) recent14dRacks++;
          }
        }
      });

      if (skuUpper && Array.isArray(historyCacheItems) && historyCacheItems.length > 0) {
        historyCacheItems.forEach(h => {
          if (String(h.skuId || '').trim().toUpperCase() !== skuUpper) return;
          const tp = String(h.type || '');
          if (tp.includes('피킹') || tp.includes('출고') || tp.includes('할당')) pickHistHits++;
        });
      }

      const score = (activeAllocHits * 30) + (pickHistHits * 10) + (recent7dRacks * 8) + (recent14dRacks * 3);
      let grade = 'C';
      let label = '🧊 저회전·보관';
      let tierHint = '3~4단 중·고층 권장';
      if (score >= 28 || activeAllocHits >= 1 || pickHistHits >= 3 || recent7dRacks >= 3) {
        grade = 'A';
        label = '🔥 고회전(A)';
        tierHint = '1~2단 저층 우선';
      } else if (score >= 8 || recent7dRacks >= 1 || recent14dRacks >= 2 || rows.length >= 4) {
        grade = 'B';
        label = '📦 중회전(B)';
        tierHint = '2~3단 우선';
      }

      const detailParts = [];
      if (activeAllocHits > 0) detailParts.push(`출고할당 ${activeAllocHits}건`);
      if (recent7dRacks > 0) detailParts.push(`7일내 활동 ${recent7dRacks}랙`);
      else if (recent14dRacks > 0) detailParts.push(`14일내 활동 ${recent14dRacks}랙`);
      if (pickHistHits > 0) detailParts.push(`출고이력 ${pickHistHits}건`);

      return {
        grade,
        label,
        tierHint,
        score,
        activeAllocHits,
        activeAllocQty,
        recent7dRacks,
        detailText: detailParts.length > 0 ? detailParts.join(' · ') : (rows.length > 0 ? `기존 ${rows.length}랙 보관` : '신규/미보관 품목')
      };
    }

    // 기존 보관 재고 대비 FEFO(선입선출) 유통기한 비교
    function evaluatePutawayFefoContext(matchedRows, incomingExp) {
      const incExp = String(incomingExp || '').trim();
      const validExistingExps = [];
      let minExpRack = null;
      (matchedRows || []).forEach(r => {
        if (isDockRecvLoc(r.loc)) return;
        const ex = String(r.expDate || '').trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(ex)) {
          validExistingExps.push(ex);
          if (!minExpRack || ex < minExpRack.expDate) {
            minExpRack = { loc: r.loc, expDate: ex, tier: parseInt(r.level || (parseCodeParts(r.loc, selectedFloor).level), 10) || 0 };
          }
        }
      });
      validExistingExps.sort();
      const minExistingExp = validExistingExps[0] || '';
      const maxExistingExp = validExistingExps[validExistingExps.length - 1] || '';

      let isUrgentShorter = false;
      let fefoNote = '';
      if (/^\d{4}-\d{2}-\d{2}$/.test(incExp) && minExistingExp) {
        if (incExp < minExistingExp) {
          isUrgentShorter = true;
          fefoNote = `⚠️ FEFO 우선출고 필요: 입고 유통일(${incExp})이 기존 최단(${minExistingExp})보다 짧음 → 1~2단 저층 우선 배치`;
        } else if (incExp > maxExistingExp && minExpRack && minExpRack.tier >= 3) {
          fefoNote = `💡 참고: 기존 최단 유통일(${minExistingExp}, ${minExpRack.loc})이 ${minExpRack.tier}단에 있음 — 신제품은 중·고단 적치 권장`;
        }
      }
      return { minExistingExp, maxExistingExp, isUrgentShorter, fefoNote };
    }

    function computeSmartPutawayRecommendations(matchedRows, opts) {
      const opt = opts || {};
      const excludeLocSet = new Set((opt.excludeLocs || []).map(x => String(x || '').trim().toUpperCase()));
      const limit = Math.max(1, Number(opt.limit) || 4);
      const mode = opt.mode || smartPutawayMode || 'SMART';
      const targetSku = String(opt.skuId || ((matchedRows && matchedRows[0]) ? matchedRows[0].skuId : '') || '').trim().toUpperCase();
      const targetLot = String(opt.lot || '').trim().toUpperCase();
      const targetExp = String(opt.expDate || '').trim();

      const pureEmpties = allData.filter(d => {
        if (getEffectiveListStatus(d) !== '빈자리') return false;
        const upCode = String(d.code || '').toUpperCase();
        if (excludeLocSet.has(upCode)) return false;
        if (isExcludedErrorZoneLoc(upCode)) return false;
        return true;
      });
      if (pureEmpties.length === 0) {
        return {
          recs: [],
          velocity: computeSkuVelocityProfile(targetSku, matchedRows),
          fefo: evaluatePutawayFefoContext(matchedRows, targetExp),
          mode
        };
      }

      // 1) 기존 보관 위치(3F-RECV 제외) + 동일 LOT/EXP 위치 수집
      const rackRows = (matchedRows || []).filter(r => !isDockRecvLoc(r.loc));
      const skuZoneBays = new Map();       // zone -> [bayNum, ...]
      const sameBatchZoneBays = new Map(); // zone -> [bayNum, ...] (same LOT or same EXP)

      rackRows.forEach(r => {
        const z = normalizeZone(r.zone || parseCodeParts(r.loc, selectedFloor).zone);
        if (!z) return;
        const bNum = parseInt(r.bay || parseCodeParts(r.loc, selectedFloor).bay, 10);
        if (!skuZoneBays.has(z)) skuZoneBays.set(z, []);
        if (!isNaN(bNum)) skuZoneBays.get(z).push(bNum);

        const rLot = String(r.palletId || r.lot || '').trim().toUpperCase();
        const rExp = String(r.expDate || '').trim();
        const batchMatch = (targetLot && rLot && rLot === targetLot) || (targetExp && rExp && rExp === targetExp);
        if (batchMatch) {
          if (!sameBatchZoneBays.has(z)) sameBatchZoneBays.set(z, []);
          if (!isNaN(bNum)) sameBatchZoneBays.get(z).push(bNum);
        }
      });

      // 기존 재고가 0칸이면 최근 30일 적치 이력(putawayTrackRows)에서 주력 구역 폴백 추론
      let usedRecentPutawayFallback = false;
      if (skuZoneBays.size === 0 && targetSku && Array.isArray(putawayTrackRows) && putawayTrackRows.length > 0) {
        putawayTrackRows.forEach(p => {
          if (String(p.skuId || '').trim().toUpperCase() !== targetSku) return;
          const loc = String(p.finalLoc || p.toLoc || '').toUpperCase();
          if (!loc || isDockRecvLoc(loc)) return;
          const parts = parseCodeParts(loc, selectedFloor);
          const z = normalizeZone(parts.zone);
          if (!z) return;
          usedRecentPutawayFallback = true;
          if (!skuZoneBays.has(z)) skuZoneBays.set(z, []);
          const bNum = parseInt(parts.bay, 10);
          if (!isNaN(bNum)) skuZoneBays.get(z).push(bNum);
        });
      }

      const velocity = computeSkuVelocityProfile(targetSku, rackRows);
      const fefo = evaluatePutawayFefoContext(rackRows, targetExp);

      const targetZones = Array.from(skuZoneBays.keys());
      const targetTopos = targetZones.map(z => get3FZoneTopology(z));
      const hasTargetZones = targetZones.length > 0;
      const fallbackZones = selectedZones.size > 0 ? Array.from(selectedZones) : [];

      const scored = pureEmpties.map(item => {
        const z = item.gLineNorm || normalizeZone(item.gLine);
        const topo = get3FZoneTopology(z);
        const bayNum = parseInt(item.bay, 10);
        const lvNum = parseInt(normalizeTier(item.level), 10);

        let zoneScore = 9999;
        let bayDist = 25;
        let batchBonus = 0;
        let reasonParts = [];

        if (hasTargetZones) {
          if (skuZoneBays.has(z)) {
            zoneScore = 0;
            const bays = skuZoneBays.get(z);
            if (!isNaN(bayNum) && bays.length > 0) {
              bayDist = Math.min(...bays.map(b => Math.abs(b - bayNum)));
            }
            if (sameBatchZoneBays.has(z)) {
              const bbays = sameBatchZoneBays.get(z);
              const bDist = (!isNaN(bayNum) && bbays.length > 0) ? Math.min(...bbays.map(b => Math.abs(b - bayNum))) : 99;
              if (bDist <= 2) {
                batchBonus = -18;
                reasonParts.push('동일LOT/유통 인접');
              }
            }
            if (reasonParts.length === 0) {
              reasonParts.push(usedRecentPutawayFallback
                ? (bayDist <= 2 ? '최근적치 구역 인접' : '최근적치 구역')
                : (bayDist <= 2 ? '동일랙 바로 옆' : '같은 구역'));
            }
          } else {
            // 맞은편 통로(같은 지게차 통로) 최우선 검사
            const facingTarget = targetTopos.find(tt => tt.facingZone && tt.facingZone === z);
            if (facingTarget) {
              zoneScore = 18;
              const fBays = skuZoneBays.get(facingTarget.zone) || [];
              if (!isNaN(bayNum) && fBays.length > 0) {
                bayDist = Math.min(...fBays.map(b => Math.abs(b - bayNum)));
              }
              reasonParts.push(`같은 통로 맞은편(${facingTarget.zone}↔${z})`);
            } else {
              // 같은 방화구획(B1/B2/B3) 여부 + 통로 거리 계산
              let minPenalty = 9999;
              let bestSameBlock = false;
              targetTopos.forEach(tt => {
                if (topo.blockIdx >= 0 && tt.blockIdx >= 0) {
                  if (topo.blockIdx === tt.blockIdx) {
                    const uDist = Math.abs(topo.unitIdx - tt.unitIdx);
                    const p = 55 + uDist * 28;
                    if (p < minPenalty) { minPenalty = p; bestSameBlock = true; }
                  } else {
                    const bGap = Math.abs(topo.blockIdx - tt.blockIdx);
                    const uGap = Math.abs(topo.unitIdx - tt.unitIdx);
                    const p = 220 + bGap * 120 + uGap * 22;
                    if (p < minPenalty) { minPenalty = p; bestSameBlock = false; }
                  }
                } else if (topo.prefix === tt.prefix && topo.num >= 0 && tt.num >= 0) {
                  const p = Math.abs(topo.num - tt.num) * 80;
                  if (p < minPenalty) { minPenalty = p; bestSameBlock = false; }
                }
              });
              zoneScore = minPenalty;
              reasonParts.push(bestSameBlock ? `같은 구획 인접(${z})` : `${z} 구역`);
            }
          }
        } else if (fallbackZones.length > 0) {
          zoneScore = fallbackZones.includes(z) ? 0 : 400;
          reasonParts.push(fallbackZones.includes(z) ? '선택 구역' : `${z} 구역`);
        } else {
          zoneScore = topo.num >= 0 ? topo.num * 4 : 400;
          reasonParts.push(`${z} 구역`);
        }

        // 단수(층고) 점수: 회전율 ABC + FEFO 우선출고 + 수동 모드 반영
        let tierScore = 30;
        let tierTag = '';
        const effMode = fefo.isUrgentShorter && mode === 'SMART' ? 'LOW' : mode;

        if (!isNaN(lvNum)) {
          if (effMode === 'LOW') {
            if (lvNum === 1) { tierScore = 0; tierTag = fefo.isUrgentShorter ? 'FEFO 1단' : '저단 1단'; }
            else if (lvNum === 2) { tierScore = 5; tierTag = '저단 2단'; }
            else if (lvNum === 3) { tierScore = 24; tierTag = '3단'; }
            else { tierScore = 44 + lvNum * 5; tierTag = `${lvNum}단`; }
          } else if (effMode === 'HIGH') {
            if (lvNum === 3) { tierScore = 2; tierTag = '보관 3단'; }
            else if (lvNum === 4) { tierScore = 0; tierTag = '고단 4단'; }
            else if (lvNum === 5) { tierScore = 8; tierTag = '고단 5단'; }
            else if (lvNum === 2) { tierScore = 22; tierTag = '2단'; }
            else if (lvNum === 1) { tierScore = 38; tierTag = '1단'; }
            else { tierScore = 18 + lvNum; tierTag = `${lvNum}단`; }
          } else {
            // SMART 모드: ABC 회전율 연동
            if (velocity.grade === 'A') {
              if (lvNum === 1) { tierScore = 0; tierTag = '고회전 1단'; }
              else if (lvNum === 2) { tierScore = 4; tierTag = '고회전 2단'; }
              else if (lvNum === 3) { tierScore = 26; tierTag = '3단'; }
              else { tierScore = 48 + lvNum * 4; tierTag = `${lvNum}단`; }
            } else if (velocity.grade === 'B') {
              if (lvNum === 2) { tierScore = 0; tierTag = '중회전 2단'; }
              else if (lvNum === 3) { tierScore = 5; tierTag = '중회전 3단'; }
              else if (lvNum === 1) { tierScore = 11; tierTag = '1단'; }
              else if (lvNum === 4) { tierScore = 24; tierTag = '4단'; }
              else { tierScore = 40 + lvNum * 3; tierTag = `${lvNum}단`; }
            } else {
              // C등급 저회전: 1~2단 황금 슬롯 보존 -> 3~4단 중·고층 우선
              if (lvNum === 3) { tierScore = 0; tierTag = '저회전 3단'; }
              else if (lvNum === 4) { tierScore = 4; tierTag = '저회전 4단'; }
              else if (lvNum === 5) { tierScore = 14; tierTag = '5단'; }
              else if (lvNum === 2) { tierScore = 20; tierTag = '2단'; }
              else if (lvNum === 1) { tierScore = 34; tierTag = '1단'; }
              else { tierScore = 28 + lvNum * 2; tierTag = `${lvNum}단`; }
            }
          }
        }

        if (tierTag) reasonParts.push(tierTag);
        const totalScore = zoneScore + Math.min(30, bayDist * 2.5) + tierScore + batchBonus;

        return {
          code: item.code,
          zone: z,
          bay: isNaN(bayNum) ? 0 : bayNum,
          tier: normalizeTier(item.level),
          reasonTag: reasonParts.join(' · '),
          score: totalScore
        };
      });

      scored.sort((a, b) => a.score - b.score || a.code.localeCompare(b.code));
      return {
        recs: scored.slice(0, limit),
        velocity,
        fefo,
        mode
      };
    }


    // --- v40.8: 소량·낱개·회수품 감지 및 기존 동일 LOT 잔량 랙 합적 추천 엔진 ---
    const SMALL_LOT_MAX_BOXES = 10;
    const SMALL_LOT_MAX_EA_FALLBACK = 100;

    function isSmallLotPutaway(qtyEa, packQty, pltCount) {
      const q = Number(qtyEa) || 0;
      if (q <= 0) return false;
      if ((Number(pltCount) || 1) > 1) return false;
      const pk = Number(packQty) || 1;
      if (pk > 1) return (q / pk) <= SMALL_LOT_MAX_BOXES;
      return q <= SMALL_LOT_MAX_EA_FALLBACK;
    }

    function formatQtyBoxSummary(qtyEa, packQty) {
      const q = Math.max(0, Number(qtyEa) || 0);
      const pk = Number(packQty) || 1;
      if (pk <= 1) return `${q.toLocaleString()}EA`;
      const fb = Math.floor(q / pk);
      const rem = q % pk;
      if (fb > 0 && rem > 0) return `${fb}B+${rem}EA`;
      if (fb > 0) return `${fb}B`;
      return `낱개 ${rem}EA`;
    }

    function normalizeMergeLotToken(raw) {
      const s = String(raw || '').trim().toUpperCase();
      if (!s || s === '-' || s.includes('파렛트ID 없음') || s.includes('공백')) return '';
      if (!isValidLotToken(s)) return '';
      return s;
    }

    // 기존 창고 랙 중 [동일 LOT/유통기한 · 보류/할당/오류존 제외 · 잔량 적은 순 · 1~2단 우선] 합적 대상 산출
    function computeMergePutawayTargets(matchedRows, opts) {
      const opt = opts || {};
      const limit = Math.max(1, Number(opt.limit) || 3);
      const incomingQty = Math.max(0, Number(opt.incomingQty) || 0);
      const rawLot = normalizeMergeLotToken(opt.lot);
      const rawSysLot = normalizeMergeLotToken(opt.sysLot);
      // BB 임시 파렛트 바코드는 제조 LOT 비교에서 제외 (유통기한/실제LOT 우선)
      const cleanTargetLot = (rawLot && !/^BB/i.test(rawLot))
        ? rawLot
        : ((rawSysLot && !/^BB/i.test(rawSysLot)) ? rawSysLot : '');
      const cleanTargetExp = /^\d{4}-\d{2}-\d{2}$/.test(String(opt.expDate || '').trim())
        ? String(opt.expDate || '').trim()
        : '';

      const byLoc = new Map();
      let skippedHoldAlloc = 0;
      let repPack = Math.max(1, Number(opt.packQty) || 1);

      (matchedRows || []).forEach(r => {
        if (!r || (Number(r.sysQty) || 0) <= 0) return;
        const loc = String(r.loc || '').trim().toUpperCase();
        if (!loc || isDockRecvLoc(loc)) return;
        if (isExcludedErrorZoneLoc(loc)) return;
        if (r.isHoldStatus || (Number(r.holdQty) || 0) > 0 || (wmsAllocByLocMap && wmsAllocByLocMap.has(loc))) {
          skippedHoldAlloc++;
          return;
        }
        const pk = Number(r.packQty) > 1 ? Number(r.packQty) : repPack;
        if (pk > 1 && repPack <= 1) repPack = pk;

        if (!byLoc.has(loc)) {
          const parts = parseCodeParts(loc, selectedFloor);
          byLoc.set(loc, {
            loc,
            zone: normalizeZone(r.zone || parts.zone),
            bay: parseInt(r.bay || parts.bay, 10) || 0,
            tier: parseInt(r.level || parts.level, 10) || 0,
            tierStr: normalizeTier(r.level || parts.level),
            qty: 0,
            packQty: pk,
            lots: new Set(),
            exps: new Set(),
            displayLot: '',
            displayExp: ''
          });
        }
        const entry = byLoc.get(loc);
        entry.qty += (Number(r.sysQty) || 0);
        if (pk > 1 && entry.packQty <= 1) entry.packQty = pk;

        const pLot = normalizeMergeLotToken(r.palletId);
        const sLot = normalizeMergeLotToken(r.lot);
        if (pLot && !/^BB/i.test(pLot)) entry.lots.add(pLot);
        if (sLot && !/^BB/i.test(sLot)) entry.lots.add(sLot);
        if (!entry.displayLot) entry.displayLot = pLot || sLot || '';

        const ex = String(r.expDate || '').trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(ex)) {
          entry.exps.add(ex);
          if (!entry.displayExp || ex < entry.displayExp) entry.displayExp = ex;
        }
      });

      const hasIncomingBatch = Boolean(cleanTargetLot || cleanTargetExp);
      const candidates = [];
      let diffLotCount = 0;

      byLoc.forEach(rack => {
        const pk = rack.packQty > 1 ? rack.packQty : repPack;
        const boxes = pk > 1 ? (rack.qty / pk) : null;
        const isMixedLot = rack.lots.size > 1;
        const lotExact = cleanTargetLot ? rack.lots.has(cleanTargetLot) : false;
        const expExact = cleanTargetExp ? rack.exps.has(cleanTargetExp) : false;

        let matchKind = 'UNKNOWN_INCOMING';
        let matchBadge = '🔎 잔량랙(LOT확인)';
        let matchCls = 'sp-merge-match-info';
        let matchScore = 50;

        if (hasIncomingBatch) {
          if (lotExact && expExact) {
            matchKind = 'MATCH_BOTH';
            matchBadge = '✅ 동일LOT·유통일';
            matchCls = 'sp-merge-match-ok';
            matchScore = 0;
          } else if (lotExact) {
            matchKind = 'MATCH_LOT';
            matchBadge = '✅ 동일LOT 일치';
            matchCls = 'sp-merge-match-ok';
            matchScore = 15;
          } else if (expExact && !cleanTargetLot) {
            matchKind = 'MATCH_EXP';
            matchBadge = '✅ 동일유통일';
            matchCls = 'sp-merge-match-ok';
            matchScore = 25;
          } else if (expExact && cleanTargetLot) {
            matchKind = 'MATCH_EXP_DIFF_LOT';
            matchBadge = '⚠️ 유통일일치·LOT확인';
            matchCls = 'sp-merge-match-warn';
            matchScore = 95;
          } else {
            diffLotCount++;
            return; // 혼적 방지를 위해 LOT/유통일 완전 불일치 랙은 합적 추천에서 자동 제외
          }
        }

        // 잔량 적은 순 점수 (반파렛트 최우선, 만재 파렛트는 후순위)
        let qtyScore = 0;
        if (boxes !== null) {
          if (boxes <= 3) qtyScore = 0;
          else if (boxes <= 10) qtyScore = Math.round((boxes - 3) * 3);
          else if (boxes <= 25) qtyScore = 22 + Math.round((boxes - 10) * 4);
          else qtyScore = 90 + Math.min(80, Math.round((boxes - 25) * 3));
        } else {
          qtyScore = Math.min(120, Math.round(rack.qty / 15));
        }

        // 저단(1~2단) 합적 편의 보너스
        let tierScore = 30;
        if (rack.tier === 1) tierScore = 0;
        else if (rack.tier === 2) tierScore = 8;
        else if (rack.tier === 3) tierScore = 32;
        else if (rack.tier >= 4) tierScore = 60 + rack.tier * 5;

        const mixedPen = isMixedLot ? 75 : 0;
        const score = matchScore + qtyScore + tierScore + mixedPen;

        const curQtyTxt = formatQtyBoxSummary(rack.qty, pk);
        const afterQtyTxt = incomingQty > 0 ? formatQtyBoxSummary(rack.qty + incomingQty, pk) : '';
        const metaParts = [
          rack.tierStr ? `${rack.tierStr}단` : '',
          `현재 ${curQtyTxt}${pk > 1 ? `(${rack.qty.toLocaleString()}EA)` : ''}`,
          afterQtyTxt ? `→ 합적후 ${afterQtyTxt}` : '',
          rack.displayLot ? `LOT ${rack.displayLot}` : '',
          rack.displayExp ? `유통 ${rack.displayExp}` : '',
          isMixedLot ? '⚠️기존혼적' : ''
        ].filter(Boolean);

        candidates.push({
          loc: rack.loc,
          zone: rack.zone,
          tier: rack.tierStr,
          qty: rack.qty,
          boxes: boxes !== null ? Math.round(boxes * 10) / 10 : null,
          packQty: pk,
          lot: rack.displayLot,
          expDate: rack.displayExp,
          isMixedLot,
          matchKind,
          matchBadge,
          matchCls,
          metaText: metaParts.join(' · '),
          score
        });
      });

      candidates.sort((a, b) => a.score - b.score || a.qty - b.qty || a.loc.localeCompare(b.loc));
      return {
        targets: candidates.slice(0, limit),
        totalMatching: candidates.length,
        diffLotCount,
        skippedHoldAlloc,
        hasIncomingBatch,
        targetLot: cleanTargetLot,
        targetExp: cleanTargetExp
      };
    }

    // 하위 호환 래퍼
    function computeRecommendedEmptyLocsForSku(matchedRows, opts) {
      return computeSmartPutawayRecommendations(matchedRows, opts).recs;
    }

    function jumpToRecommendedRackOnMap(locCode) {
      const cleanLoc = String(locCode || '').trim().toUpperCase();
      if (!cleanLoc) return;
      const parts = parseCodeParts(cleanLoc, selectedFloor);
      const z = normalizeZone(parts.zone);
      if (document.getElementById('skuLocsModal')) closeSkuLocationsModal();
      if (document.getElementById('inboundItemModal') && document.getElementById('inboundItemModal').classList.contains('open')) {
        closeInboundItemModal();
      }
      if (typeof closeInboundModal === 'function' && document.getElementById('inboundModal') && document.getElementById('inboundModal').classList.contains('open')) {
        closeInboundModal();
      }
      if (z) {
        activeMapZone = z;
        selectedZones = new Set([z]);
      }
      setViewMode('map');
      copyToClipboard(cleanLoc, `🗺️ ${cleanLoc} 지도 이동 + 코드 복사됨!`);
    }

    function renderPutawayRecommendationsForSku(matchedRows) {
      const box = document.getElementById('skuPutawayRecBox');
      if (!box) return;

      let targetLot = '';
      let targetSysLot = '';
      let targetExp = '';
      let incomingQty = 0;
      let incomingPack = 1;
      let scannedIsSmallDock = false;

      if (currentSkuLocsHighlightPallet) {
        const hit = (matchedRows || []).find(r => String(r.palletId || '').toUpperCase() === currentSkuLocsHighlightPallet);
        if (hit) {
          targetLot = hit.palletId || '';
          targetSysLot = hit.lot || '';
          targetExp = hit.expDate || '';
          incomingQty = Number(hit.sysQty) || 0;
          incomingPack = Number(hit.packQty) > 1 ? Number(hit.packQty) : 1;
          if (isDockRecvLoc(hit.loc) && isSmallLotPutaway(incomingQty, incomingPack, 1)) {
            scannedIsSmallDock = true;
          }
        }
      } else {
        const firstWithPack = (matchedRows || []).find(r => Number(r.packQty) > 1);
        if (firstWithPack) incomingPack = Number(firstWithPack.packQty);
      }

      const activeMode = smartPutawayMode || 'SMART';
      const emptyPlan = computeSmartPutawayRecommendations(matchedRows, {
        skuId: currentSkuLocsSkuId,
        lot: targetLot || targetSysLot,
        expDate: targetExp,
        mode: activeMode === 'MERGE' ? 'LOW' : activeMode,
        limit: activeMode === 'MERGE' ? 2 : 4
      });
      const showMergeBlock = (activeMode === 'MERGE') || (activeMode === 'SMART' && scannedIsSmallDock);
      const mergePlan = showMergeBlock
        ? computeMergePutawayTargets(matchedRows, {
            skuId: currentSkuLocsSkuId,
            lot: targetLot,
            sysLot: targetSysLot,
            expDate: targetExp,
            incomingQty: incomingQty,
            packQty: incomingPack,
            limit: activeMode === 'MERGE' ? 4 : 3
          })
        : null;

      const recs = emptyPlan.recs;
      if (recs.length === 0 && (!mergePlan || mergePlan.targets.length === 0)) {
        box.style.display = 'none';
        box.innerHTML = '';
        return;
      }

      const vel = emptyPlan.velocity;
      const modeBtns = [
        { k: 'SMART', lbl: '🧠 스마트', cls: '' },
        { k: 'MERGE', lbl: '🧩 소량합적', cls: 'mode-merge' },
        { k: 'LOW',   lbl: '⬇️ 1~2단', cls: '' },
        { k: 'HIGH',  lbl: '⬆️ 3단+', cls: '' }
      ].map(m => `<button type="button" class="sp-mode-btn ${m.cls} ${activeMode === m.k ? 'active' : ''}" onclick="setSmartPutawayMode('${m.k}', 'SKU')">${m.lbl}</button>`).join('');

      let mergeHtml = '';
      if (showMergeBlock && mergePlan) {
        const smallPill = scannedIsSmallDock
          ? `<span class="sp-merge-pill">소량감지 ${escapeHtml(formatQtyBoxSummary(incomingQty, incomingPack))}</span>`
          : `<span class="sp-merge-pill">기존 잔량랙 우선</span>`;

        if (mergePlan.targets.length > 0) {
          const mRows = mergePlan.targets.map((t, idx) => {
            const safeLoc = t.loc.replace(/'/g, "\\'");
            return `
              <div class="sp-merge-row ${idx === 0 ? 'is-best' : ''}">
                <div style="min-width:0;">
                  <div class="putaway-rec-code">${idx === 0 ? '🧩 ' : ''}${escapeHtml(t.loc)}</div>
                  <div class="putaway-rec-sub">
                    <span class="${t.matchCls}">${escapeHtml(t.matchBadge)}</span>${escapeHtml(t.metaText)}
                  </div>
                </div>
                <div class="putaway-rec-btns">
                  <button type="button" class="btn-rec-mini btn-rec-map" onclick="jumpToRecommendedRackOnMap('${safeLoc}')">지도</button>
                  <button type="button" class="btn-rec-mini btn-rec-merge" onclick="copyToClipboard('${safeLoc}', '🧩 합적 대상 ${safeLoc} 복사됨!')">복사</button>
                </div>
              </div>
            `;
          }).join('');
          mergeHtml = `
            <div class="sp-merge-box">
              <div class="sp-merge-head">
                <span>🧩 소량 합적 추천 (기존 동일LOT 잔량랙)</span>
                ${smallPill}
              </div>
              ${mRows}
            </div>
          `;
        } else {
          const reasonTxt = mergePlan.diffLotCount > 0
            ? `기존 정상 랙 ${mergePlan.diffLotCount}칸이 있으나 LOT/유통기한이 다릅니다 (혼적 방지 제외). 아래 저단 빈 랙에 적치하세요.`
            : `합적 가능한 기존 정상 랙(할당·보류·오류존 제외)이 없습니다. 아래 빈 랙을 사용하세요.`;
          mergeHtml = `<div class="sp-merge-empty-note">🧩 ${escapeHtml(reasonTxt)}</div>`;
        }
      }

      const emptySubTitle = showMergeBlock && mergePlan && mergePlan.targets.length > 0
        ? `<div style="font-size:10.5px; font-weight:800; color:#94a3b8; margin:4px 0 5px;">📦 기존 파렛트 만재 시 대안 빈 랙 (${activeMode === 'MERGE' ? '저단 우선' : escapeHtml(vel.tierHint)})</div>`
        : '';

      box.style.display = 'block';
      box.innerHTML = `
        <div class="putaway-rec-head">
          <span>${activeMode === 'MERGE' ? '🧩 소량 합적 · 적치 추천' : '🧠 스마트 추천 적치 랙'}</span>
          <span class="sp-vel-pill sp-vel-${vel.grade}">${escapeHtml(vel.label)} · ${escapeHtml(vel.tierHint)}</span>
        </div>
        <div class="sp-meta-strip">
          <span style="color:#94a3b8;">근거: <b style="color:#e2e8f0;">${escapeHtml(vel.detailText)}</b> · 할당/보류/오류존 제외</span>
        </div>
        <div class="sp-mode-bar">${modeBtns}</div>
        ${emptyPlan.fefo.fefoNote ? `<div class="sp-fefo-warn">${escapeHtml(emptyPlan.fefo.fefoNote)}</div>` : ''}
        ${mergeHtml}
        ${emptySubTitle}
        ${recs.map((r, idx) => {
          const safeCode = r.code.replace(/'/g, "\\'");
          return `
            <div class="putaway-rec-row ${idx === 0 && !showMergeBlock ? 'is-top1' : ''}">
              <div>
                <div class="putaway-rec-code">${idx === 0 && !showMergeBlock ? '⭐ ' : ''}${escapeHtml(r.code)}</div>
                <div class="putaway-rec-sub">${escapeHtml(r.reasonTag)}</div>
              </div>
              <div class="putaway-rec-btns">
                <button type="button" class="btn-rec-mini btn-rec-bc" onclick="openLocBarcodeModal('${safeCode}')">바코드</button>
                <button type="button" class="btn-rec-mini btn-rec-map" onclick="jumpToRecommendedRackOnMap('${safeCode}')">지도</button>
                <button type="button" class="btn-rec-mini btn-rec-res" onclick="reserveRecommendedEmpty('${safeCode}')">🏷️ 선점</button>
              </div>
            </div>
          `;
        }).join('')}
      `;
    }

    function reserveRecommendedEmpty(locCode, customSkuId, fromDock) {
      const cleanLoc = String(locCode || '').trim().toUpperCase();
      if (!cleanLoc) return;
      const effSku = String(customSkuId || currentSkuLocsSkuId || '').trim();
      const skuHint = effSku ? `[${effSku}] 스마트적치 예정` : '적치 예정';
      const worker = document.getElementById('workerName').value.trim() || '현장작업자';
      showToast(`🏷️ ${cleanLoc} 선점 처리됨!`);

      const existsInServer = serverData.some(d => String(d.code || '').toUpperCase() === cleanLoc);
      if (existsInServer) {
        enqueueTask({
          id: 'resrec_' + Date.now(),
          status: 'pending',
          createdAt: Date.now(),
          payload: { action: 'updateStatus', codes: [cleanLoc], floor: selectedFloor, newStatus: '선점중' }
        });
      } else {
        enqueueTask({
          id: 'addrec_' + Date.now(),
          status: 'pending',
          createdAt: Date.now(),
          payload: { action: 'add', code: cleanLoc, floor: selectedFloor, worker: worker, memo: skuHint }
        });
        enqueueTask({
          id: 'resrec_' + (Date.now() + 1),
          status: 'pending',
          createdAt: Date.now() + 1,
          payload: { action: 'updateStatus', codes: [cleanLoc], floor: selectedFloor, newStatus: '선점중' }
        });
      }
      if (fromDock && typeof renderIbDockPanel === 'function') {
        renderIbDockPanel();
      } else if (document.getElementById('skuLocsModal') && document.getElementById('skuLocsModal').classList.contains('open')) {
        renderSkuLocationsModalContent();
      }
    }

    // --- 2E. 합적(파렛트 정리) 후보 자동 추천 모달 ---
    let consolMaxBoxes = 10;

    function computeConsolidationCandidates(maxBoxes, sameLotOnly) {
      const skuMap = new Map();
      const useZoneFilter = selectedZones.size > 0;

      auditSysRows.forEach(r => {
        if ((Number(r.sysQty) || 0) <= 0) return;
        if (isDockRecvLoc(r.loc)) return; // 3F-RECV 도크 대기 제외
        if (r.isHoldStatus) return; // 보류·불량 제외
        if (r.holdQty > 0 || wmsAllocByLocMap.has(r.loc)) return; // 할당·비가용 제외
        if (useZoneFilter && !selectedZones.has(r.zone)) return;

        const pack = r.packQty > 0 ? r.packQty : 1;
        const boxes = pack > 1 ? (r.sysQty / pack) : null;
        const isSmall = (boxes !== null) ? (boxes <= maxBoxes) : (r.sysQty <= maxBoxes * 10);
        if (!isSmall) return;

        if (!skuMap.has(r.skuId)) {
          skuMap.set(r.skuId, {
            skuId: r.skuId,
            skuName: r.skuName,
            packQty: pack,
            racks: [],
            lotMap: new Map()
          });
        }
        const entry = skuMap.get(r.skuId);
        // Merge duplicate rows on the same loc
        let existingRack = entry.racks.find(x => x.loc === r.loc);
        const realLot = isValidLotToken(r.palletId) ? String(r.palletId).trim() : (isValidLotToken(r.lot) ? String(r.lot).trim() : '-');
        if (!existingRack) {
          existingRack = {
            loc: r.loc,
            zone: r.zone,
            qty: r.sysQty,
            lot: r.lot || '',
            palletId: r.palletId || '',
            realLot: realLot,
            expDate: r.expDate || '',
            boxes: pack > 1 ? Math.round((r.sysQty / pack) * 10) / 10 : r.sysQty
          };
          entry.racks.push(existingRack);
        } else {
          existingRack.qty += r.sysQty;
          existingRack.boxes = pack > 1 ? Math.round((existingRack.qty / pack) * 10) / 10 : existingRack.qty;
        }

        const lotKey = realLot;
        if (!entry.lotMap.has(lotKey)) entry.lotMap.set(lotKey, new Set());
        entry.lotMap.get(lotKey).add(r.loc);
      });

      const candidates = [];
      skuMap.forEach(entry => {
        if (entry.racks.length < 2) return;

        let maxSameLotRacks = 0;
        let bestSameLot = '';
        entry.lotMap.forEach((locSet, lotK) => {
          if (locSet.size > maxSameLotRacks) {
            maxSameLotRacks = locSet.size;
            bestSameLot = lotK;
          }
        });

        const hasSameLotPair = maxSameLotRacks >= 2;
        if (sameLotOnly && !hasSameLotPair) return;

        entry.racks.sort((a, b) => a.qty - b.qty || a.loc.localeCompare(b.loc));
        const totalQty = entry.racks.reduce((acc, x) => acc + x.qty, 0);
        candidates.push({
          skuId: entry.skuId,
          skuName: entry.skuName,
          packQty: entry.packQty,
          racks: entry.racks,
          totalQty: totalQty,
          freeableCount: entry.racks.length - 1,
          hasSameLotPair: hasSameLotPair,
          maxSameLotRacks: maxSameLotRacks,
          bestSameLot: bestSameLot
        });
      });

      // 동일 LOT 합적 가능 + 확보 가능 빈자리 많은 순 정렬
      candidates.sort((a, b) => {
        if (a.hasSameLotPair !== b.hasSameLotPair) return a.hasSameLotPair ? -1 : 1;
        if (b.freeableCount !== a.freeableCount) return b.freeableCount - a.freeableCount;
        return a.totalQty - b.totalQty;
      });
      return candidates;
    }

    function updateConsolBadgeCount() {
      const el = document.getElementById('stConsolCount');
      if (!el) return;
      if (auditSysRows.length === 0) {
        el.textContent = '';
        return;
      }
      const list = computeConsolidationCandidates(consolMaxBoxes, false);
      el.textContent = list.length > 0 ? `(${list.length})` : '';
    }

    function openConsolidationModal() {
      isModalOpen = true;
      document.querySelectorAll('#consolThreshSeg .seg-btn').forEach(b => {
        b.classList.toggle('active', Number(b.dataset.mb) === consolMaxBoxes);
      });
      renderConsolidationModal();
      document.getElementById('consolidationModal').classList.add('open');
    }

    function closeConsolidationModal() {
      document.getElementById('consolidationModal').classList.remove('open');
      if (!hasAnyOpenModal()) {
        setTimeout(() => { isModalOpen = false; }, 250);
      }
    }

    function setConsolMaxBoxes(mb) {
      consolMaxBoxes = mb;
      document.querySelectorAll('#consolThreshSeg .seg-btn').forEach(b => {
        b.classList.toggle('active', Number(b.dataset.mb) === mb);
      });
      renderConsolidationModal();
    }

    function renderConsolidationModal() {
      const sameLotOnly = !!(document.getElementById('chkConsolSameLot') && document.getElementById('chkConsolSameLot').checked);
      const list = computeConsolidationCandidates(consolMaxBoxes, sameLotOnly);
      const sumBar = document.getElementById('consolSummaryBar');
      const container = document.getElementById('consolListContainer');

      const totalFreeable = list.reduce((acc, c) => acc + c.freeableCount, 0);
      const scopeTxt = selectedZones.size > 0
        ? `선택 구역(${Array.from(selectedZones).sort(compareZoneCodes).join(',')})`
        : `${selectedFloor} 전체`;

      if (sumBar) {
        sumBar.textContent = `${scopeTxt} · 합적 추천 ${list.length}품목 (정리 시 최대 +${totalFreeable}칸 빈자리 확보)`;
      }

      if (list.length === 0) {
        container.innerHTML = `<div class="card" style="text-align:center; padding:26px; color:#94a3b8; font-size:13px;">
          현재 기준(≤${consolMaxBoxes}박스${sameLotOnly ? ' · 동일 LOT' : ''})에 해당하는 합적 추천 품목이 없습니다.
        </div>`;
        return;
      }

      window._lastConsolList = list.slice(0, 60);
      container.innerHTML = window._lastConsolList.map((c, idx) => {
        const safeSku = String(c.skuId || '').replace(/'/g, "\\'");
        const lotBadge = c.hasSameLotPair
          ? `<span class="badge badge-ok" style="margin-left:0; margin-right:4px;">✓ 동일LOT ${c.maxSameLotRacks}칸</span>`
          : `<span class="badge" style="margin-left:0; margin-right:4px; background:#1e293b; color:#94a3b8;">LOT 상이</span>`;
        const rackChips = c.racks.slice(0, 8).map(rk => {
          const shortL = rk.loc.replace(FLOOR_PREFIX_REGEX, '');
          const qtyLbl = c.packQty > 1 ? `${rk.boxes}박스` : `${rk.qty}EA`;
          return `<span class="consol-rack-chip">${escapeHtml(shortL)} (${qtyLbl})</span>`;
        }).join('') + (c.racks.length > 8 ? `<span class="consol-rack-chip">+${c.racks.length - 8}칸</span>` : '');

        return `
          <div class="consol-card${c.hasSameLotPair ? ' same-lot' : ''}">
            <div class="consol-head">
              <div>
                <div style="margin-bottom:3px;">${lotBadge}<span style="font-size:11px; color:#94a3b8; font-weight:700;">입수 ${c.packQty} · 총 ${c.totalQty.toLocaleString()}EA</span></div>
                <div class="consol-sku">[${escapeHtml(c.skuId)}] ${escapeHtml(c.skuName)}</div>
              </div>
              <span class="consol-save-badge">+${c.freeableCount}칸 확보</span>
            </div>
            <div class="consol-racks">${rackChips}</div>
            <div class="consol-actions">
              <button type="button" class="btn-xs" style="border-color:#0284c7; color:#38bdf8; background:rgba(56,189,248,0.10);" onclick="openSkuFromConsol('${safeSku}')">📍 전체 위치 보기 (잔량순)</button>
              <button type="button" class="btn-xs" style="border-color:#7c3aed; color:#c084fc; background:rgba(168,85,247,0.10);" onclick="copyConsolOrder(${idx})">📋 합적 목록 복사</button>
            </div>
          </div>
        `;
      }).join('');
    }

    function openSkuFromConsol(skuId) {
      document.getElementById('consolidationModal').classList.remove('open');
      openSkuLocationsModal(skuId, '', [], `🧩 합적 대상 [${skuId}] (잔량적은순)`, 'qty');
    }

    function copyConsolOrder(idx) {
      const c = (window._lastConsolList || [])[idx];
      if (!c) return;
      const lines = [
        `[합적 정리 대상] [${c.skuId}] ${c.skuName} (총 ${c.racks.length}칸 / ${c.totalQty.toLocaleString()}EA)`
      ];
      c.racks.forEach(rk => {
        const boxTxt = c.packQty > 1 ? `${rk.boxes}박스 (${rk.qty}EA)` : `${rk.qty}EA`;
        const lotTxt = formatAuditLotForSheet(rk.palletId, rk.lot) || '-';
        lines.push(`- ${rk.loc} | ${boxTxt} | 제품LOT:${lotTxt}`);
      });
      copyToClipboard(lines.join('\n'), `📋 [${c.skuId}] 합적 목록 복사 완료!`);
    }

    // ================= v26.1: 3F 실제 방화셔터 배치도 + 2D 랙 단면도 =================
    // 현장 사진 & 실측 구조 기준 (등맞댐 | , 통로 · , 벽/방화셔터 ║):
    // ║ G01|G02 · G03|G04 · G05|G06 · G07|G08 · G09|G10 · G11 ║
    // ║ G12|G13 · G14|G15 · G16|G17 · G18|G19 · G20|G21 · G22 ║
    // ║ G23|G24 · G25|G26 · G27|G28 · G29|G30 · G31|G32 · G33 (G33은 03-01부터 시작)
    const LAYOUT_3F_BLOCKS = [
      {
        id: 'B1',
        label: '1구획 (G01~G11)',
        leftShutter: '벽',
        rightShutter: '방화셔터',
        units: [['G01','G02'], ['G03','G04'], ['G05','G06'], ['G07','G08'], ['G09','G10'], ['G11']]
      },
      {
        id: 'B2',
        label: '2구획 (G12~G22)',
        leftShutter: '',
        rightShutter: '방화셔터',
        units: [['G12','G13'], ['G14','G15'], ['G16','G17'], ['G18','G19'], ['G20','G21'], ['G22']]
      },
      {
        id: 'B3',
        label: '3구획 (G23~G33)',
        leftShutter: '',
        rightShutter: '',
        units: [['G23','G24'], ['G25','G26'], ['G27','G28'], ['G29','G30'], ['G31','G32'], ['G33']]
      }
    ];

    // 통로 맞은편 랙 매핑 (G01·G12·G23은 벽/방화셔터 앞 단면 통로)
    const FACING_AISLE_3F = {
      'G01': '',
      'G02': 'G03', 'G03': 'G02',
      'G04': 'G05', 'G05': 'G04',
      'G06': 'G07', 'G07': 'G06',
      'G08': 'G09', 'G09': 'G08',
      'G10': 'G11', 'G11': 'G10',
      'G12': '',
      'G13': 'G14', 'G14': 'G13',
      'G15': 'G16', 'G16': 'G15',
      'G17': 'G18', 'G18': 'G17',
      'G19': 'G20', 'G20': 'G19',
      'G21': 'G22', 'G22': 'G21',
      'G23': '',
      'G24': 'G25', 'G25': 'G24',
      'G26': 'G27', 'G27': 'G26',
      'G28': 'G29', 'G29': 'G28',
      'G30': 'G31', 'G31': 'G30',
      'G32': 'G33', 'G33': 'G32'
    };

    const ZONE_MIN_BAY_3F = { 'G33': 3 };

    let viewMode = 'list'; // 'list' | 'map'
    let activeMapZone = '';
    let mapDualAisle = true;   // 마주보는 통로 양쪽 동시 보기 (기본 ON)
    let mapReversed = false;   // 통로 반대 진입 좌우 반전
    let mapSelectMode = false; // 2D 지도 칸 다중 선택 모드
    let mapRunMin = 0;         // 연속 빈자리 하이라이트: 0(끄기) | 2 | 3 | 4
    let mapAuditHeatmap = false; // v34: 실사 전용 히트맵 모드
    let mapPutawayMode = false;  // v41.2: 🏷️ 적치모드 (빈랙 터치 -> PDA 스캔용 로케이션 바코드 즉시 표시)
    let mapGhostHunt = false;       // v36: 👻 빈자리 역순찰 모드 (전산 빈칸만 강조)
    let mapGhostQuickOk = false;    // v36: 빈자리 1탭 즉시 '실제 비어있음' 확인
    let mapGhostOnlyIsland = false; // v37: 🕳️ 이빨빠진 빈자리만 집중 강조
    let mapStaleHunt = false;       // v36: 🕵️ 숨은재고 색출 모드 (30일+ 무변동 · 고단 BB/소량)
    let mapStaleSub = 'ALL';        // 'ALL' | 'IDLE30' | 'IDLE60' | 'HIGH_RISK'
    let locLastActMap = {};         // loc -> 'yyyy-MM-dd' (이동이력+아카이브 최종 활동일)
    let wmsIslandEmptiesMap = {};   // loc -> { score, reason, isSandwiched, neverPicked }
    let wmsExclusionsRaw = [
      { type: '로케이션범위', target: '3F-G02-01-01~3F-G02-08-06', reason: '입고오류존(과입고·파손)', area: '입고오류존', active: true, status: '적용중' },
      { type: '로케이션범위', target: '3F-G03-01-01~3F-G03-08-06', reason: '입고오류존(과입고·파손)', area: '입고오류존', active: true, status: '적용중' }
    ];
    let wmsExclLocMatchers = [];
    let wmsExclPalletSet = new Set();

    function parseClientLocRange(specRaw) {
      const s = String(specRaw || '').trim().toUpperCase();
      if (!s) return null;
      const parts = s.split('~').map(x => x.trim()).filter(Boolean);
      if (parts.length === 2) {
        const p1 = parseCodeParts(parts[0], '3F');
        const p2 = parseCodeParts(parts[1], '3F');
        const b1 = parseInt(p1.bay, 10), b2 = parseInt(p2.bay, 10);
        const t1 = parseInt(p1.level, 10), t2 = parseInt(p2.level, 10);
        if (p1.floor && p1.zone && p1.zone === p2.zone && !isNaN(b1) && !isNaN(b2)) {
          return {
            kind: 'RANGE', floor: p1.floor.toUpperCase(), zone: p1.zone.toUpperCase(),
            bayMin: Math.min(b1, b2), bayMax: Math.max(b1, b2),
            tierMin: (!isNaN(t1) && !isNaN(t2)) ? Math.min(t1, t2) : 0,
            tierMax: (!isNaN(t1) && !isNaN(t2)) ? Math.max(t1, t2) : 99
          };
        }
      }
      if (s.endsWith('*')) return { kind: 'PREFIX', prefix: s.slice(0, -1) };
      return { kind: 'EXACT', exact: s };
    }

    function hydrateExclusionsList(items) {
      if (Array.isArray(items)) wmsExclusionsRaw = items;
      wmsExclLocMatchers = [];
      wmsExclPalletSet = new Set();
      (wmsExclusionsRaw || []).forEach(it => {
        if (!it || it.active === false || (it.status && it.status !== '적용중' && it.status !== '활성')) return;
        const target = String(it.target || '').trim().toUpperCase();
        if (!target) return;
        const tp = String(it.type || '');
        if (tp.includes('로케이션') || target.includes('~') || /^(B?\d+F)-/.test(target)) {
          const m = parseClientLocRange(target);
          if (m) wmsExclLocMatchers.push(m);
        } else if (!tp.includes('전표')) {
          wmsExclPalletSet.add(target);
        }
      });
    }
    hydrateExclusionsList(wmsExclusionsRaw);

    function isExcludedErrorZoneLoc(locRaw) {
      const loc = String(locRaw || '').trim().toUpperCase();
      if (!loc || wmsExclLocMatchers.length === 0) return false;
      const p = parseCodeParts(loc, '3F');
      const fl = String(p.floor || '').toUpperCase();
      const zn = String(p.zone || '').toUpperCase();
      const b = parseInt(p.bay, 10);
      const t = parseInt(p.level, 10);
      for (let i = 0; i < wmsExclLocMatchers.length; i++) {
        const m = wmsExclLocMatchers[i];
        if (m.kind === 'EXACT' && loc === m.exact) return true;
        if (m.kind === 'PREFIX' && loc.startsWith(m.prefix)) return true;
        if (m.kind === 'RANGE' && fl === m.floor && zn === m.zone && !isNaN(b) && b >= m.bayMin && b <= m.bayMax) {
          if (isNaN(t) || (t >= m.tierMin && t <= m.tierMax)) return true;
        }
      }
      return false;
    }

    function isExcludedPalletClient(palletId, sysLot) {
      const p = String(palletId || '').trim().toUpperCase();
      if (p && wmsExclPalletSet.has(p)) return true;
      const l = String(sysLot || '').trim().toUpperCase();
      if (l && wmsExclPalletSet.has(l)) return true;
      return false;
    }

    function getClientIslandInfo(locCode) {
      const upper = String(locCode || '').trim().toUpperCase();
      if (!upper || isExcludedErrorZoneLoc(upper)) return null;
      if (wmsIslandEmptiesMap && wmsIslandEmptiesMap[upper]) return wmsIslandEmptiesMap[upper];
      // 서버 캐시 미수신 시 로컬 좌우 만재 간이 판별 폴백
      const p = parseCodeParts(upper, selectedFloor);
      const b = parseInt(p.bay, 10), t = parseInt(p.level, 10);
      if (!p.zone || isNaN(b) || isNaN(t) || b <= 1) return null;
      const mk = (bay) => `${p.floor || selectedFloor}-${p.zone}-${String(bay).padStart(2, '0')}-${String(t).padStart(2, '0')}`;
      const lSys = auditSysByLocMap.get(mk(b - 1));
      const rSys = auditSysByLocMap.get(mk(b + 1));
      if (lSys && lSys.totalQty > 0 && rSys && rSys.totalQty > 0) {
        const neverOut = !(locLastActMap && locLastActMap[upper]);
        if (neverOut || t >= 4) {
          return { loc: upper, score: neverOut ? 75 : 65, isSandwiched: false, neverPicked: neverOut, reason: '좌우 만재 고립빈칸' };
        }
      }
      return null;
    }

    function toggleMapGhostOnlyIsland() {
      mapGhostOnlyIsland = !mapGhostOnlyIsland;
      render2DRackMap();
      showToast(mapGhostOnlyIsland ? '🕳️ 이빨빠진 빈자리(고확률 은닉 후보)만 집중 표시!' : '전체 미확인 빈자리 표시');
    }
    try { mapAuditHeatmap = (localStorage.getItem('wms_map_audit_heatmap_v1') === '1'); } catch (e) {}
    let mapSelectedCodes = new Set();
    let mapGridScrollByKey = {};    // `${floor}|${zone}|${dual}|${rev}` -> scrollLeft
    let lastRenderedMapKey = '';
    let lastMapInteractTs = 0;

    function toggleViewMode() {
      setViewMode(viewMode === 'map' ? 'list' : 'map');
    }

    function setViewMode(mode) {
      viewMode = (mode === 'map') ? 'map' : 'list';
      document.querySelectorAll('#viewModeSeg .seg-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.vm === viewMode);
      });
      const sumBtn = document.getElementById('btnSumRackMap');
      if (sumBtn) {
        sumBtn.classList.toggle('active-mode', viewMode === 'map');
        sumBtn.textContent = viewMode === 'map' ? '📋 목록 보기' : '🗺️ 2D 랙 지도';
      }

      const mapBox = document.getElementById('rackMapContainer');
      const listBox = document.getElementById('locListContainer');
      const chkAllWrap = document.getElementById('chkAllWrap');

      if (viewMode === 'map') {
        if (mapBox) mapBox.style.display = 'block';
        if (listBox) listBox.style.display = 'none';
        if (chkAllWrap) chkAllWrap.style.display = 'none';
        // 구역 패널이 펼쳐져 있으면 2D 평면도와 중복되므로 자동 접기 (3F)
        if (selectedFloor === '3F' && zonePanelOpen) {
          toggleZonePanel();
        }
        ensureActiveMapZone();
        render2DRackMap();
        updateSelectionUI();
      } else {
        if (mapBox) mapBox.style.display = 'none';
        if (listBox) listBox.style.display = 'block';
        if (chkAllWrap) chkAllWrap.style.display = 'flex';
        mapSelectedCodes.clear();
        renderList();
      }
    }

    function ensureActiveMapZone() {
      if (selectedZones.size > 0) {
        const firstSel = Array.from(selectedZones).sort(compareZoneCodes)[0];
        if (!activeMapZone || !selectedZones.has(activeMapZone)) {
          activeMapZone = firstSel;
        }
        return activeMapZone;
      }
      if (activeMapZone) {
        const cfgCheck = FLOOR_CONFIG[selectedFloor];
        const inDefaults = !!(cfgCheck && Array.isArray(cfgCheck.defaultZones) && cfgCheck.defaultZones.includes(activeMapZone));
        const exists = inDefaults || allData.some(d => (d.gLineNorm || normalizeZone(d.gLine)) === activeMapZone);
        if (exists) return activeMapZone;
      }
      const cfg = FLOOR_CONFIG[selectedFloor];
      if (cfg && Array.isArray(cfg.defaultZones) && cfg.defaultZones.length > 0) {
        activeMapZone = cfg.defaultZones[0];
      } else if (allData.length > 0) {
        activeMapZone = allData[0].gLineNorm || normalizeZone(allData[0].gLine);
      }
      return activeMapZone;
    }

    function selectMapZone(zoneCode) {
      activeMapZone = zoneCode;
      selectedZones = new Set([zoneCode]);
      renderZonePanel();
      render2DRackMap();
      updateSelectionUI();
    }

    function toggleMapDualAisle() {
      mapDualAisle = !mapDualAisle;
      render2DRackMap();
    }

    function toggleMapReversed() {
      mapReversed = !mapReversed;
      render2DRackMap();
    }

    function toggleMapSelectMode() {
      mapSelectMode = !mapSelectMode;
      if (!mapSelectMode) mapSelectedCodes.clear();
      render2DRackMap();
      updateSelectionUI();
    }

    function setMapRunMin(n) {
      mapRunMin = (mapRunMin === n) ? 0 : n;
      render2DRackMap();
    }


    // ================= v41.2: 2D 지도 적치모드 & 오프라인 벡터 로케이션 바코드(Code 128B / Code 39) =================
    const LOC_BC_FMT_KEY = 'wms_loc_bc_fmt_v1';
    const LOC_BC_FLOOR_KEY = 'wms_loc_bc_floor_v1';
    let locBcCurrentLoc = '';
    let locBcFormat = 'CODE128'; // 'CODE128' | 'CODE39'
    let locBcIncludeFloor = true;
    let locBcBypassGuard = false;
    let locBcWakeLock = null;
    let locBcNavList = [];

    try {
      const svFmt = localStorage.getItem(LOC_BC_FMT_KEY);
      if (svFmt === 'CODE128' || svFmt === 'CODE39') locBcFormat = svFmt;
      const svFl = localStorage.getItem(LOC_BC_FLOOR_KEY);
      if (svFl === 'NO') locBcIncludeFloor = false;
    } catch (e) {}

    // Standard Code 39 patterns (n = narrow 1, w = wide 3; 9 elements: bar, space, bar, space, bar, space, bar, space, bar)
    const LOC_CODE39_MAP = {
      '0':'nnnwwnwnn','1':'wnnwnnnnw','2':'nnwwnnnnw','3':'wnwwnnnnn','4':'nnnwwnnnw',
      '5':'wnnwwnnnn','6':'nnwwwnnnn','7':'nnnwnnwnw','8':'wnnwnnwnn','9':'nnwwnnwnn',
      'A':'wnnnnwnnw','B':'nnwnnwnnw','C':'wnwnnwnnn','D':'nnnnwwnnw','E':'wnnnwwnnn',
      'F':'nnwnwwnnn','G':'nnnnnwwnw','H':'wnnnnwwnn','I':'nnwnnwwnn','J':'nnnnwwwnn',
      'K':'wnnnnnnww','L':'nnwnnnnww','M':'wnwnnnnwn','N':'nnnnwnnww','O':'wnnnwnnwn',
      'P':'nnwnwnnwn','Q':'nnnnnnwww','R':'wnnnnnwwn','S':'nnwnnnwwn','T':'nnnnwnwwn',
      'U':'wwnnnnnnw','V':'nwwnnnnnw','W':'wwwnnnnnn','X':'nwnnwnnnw','Y':'wwnnwnnnn',
      'Z':'nwwnwnnnn','-':'nwnnnnwnw','.':'wwnnnnwnn',' ':'nwwnnnwnn','$':'nwnwnwnnn',
      '/':'nwnwnnnwn','+':'nwnnnwnwn','%':'nnnwnwnwn','*':'nwnnwnwnn'
    };

    function buildLocCode39Svg(rawText, barHeight) {
      const clean = String(rawText || '').toUpperCase().replace(/[^0-9A-Z\-. $/+%]/g, '').trim();
      if (!clean) return '';
      const full = `*${clean}*`;
      const h = barHeight || 110;
      const wide = 3;
      const narrow = 1;
      const quiet = 14;
      let x = quiet;
      const rects = [];
      for (let i = 0; i < full.length; i++) {
        const pat = LOC_CODE39_MAP[full[i]];
        if (!pat) continue;
        for (let j = 0; j < pat.length; j++) {
          const w = (pat[j] === 'w') ? wide : narrow;
          if (j % 2 === 0) {
            rects.push(`<rect x="${x}" y="0" width="${w}" height="${h}" fill="#000"/>`);
          }
          x += w;
        }
        if (i < full.length - 1) x += narrow; // inter-character narrow space
      }
      const totalW = x + quiet;
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${h}" preserveAspectRatio="none" shape-rendering="crispEdges"><rect x="0" y="0" width="${totalW}" height="${h}" fill="#fff"/>${rects.join('')}</svg>`;
    }

    function buildLocCode128BSvg(rawText, barHeight) {
      const clean = String(rawText || '').replace(/[^\x20-\x7E]/g, '').trim();
      if (!clean || typeof CODE128_PATTERNS === 'undefined') return '';
      const h = barHeight || 110;
      const codes = [104]; // Start B
      let sum = 104;
      for (let i = 0; i < clean.length; i++) {
        const val = clean.charCodeAt(i) - 32;
        if (val < 0 || val > 94) continue;
        codes.push(val);
        sum += val * (i + 1);
      }
      codes.push(sum % 103); // Check digit
      codes.push(106);       // Stop

      const quiet = 14; // Wide quiet zone for reliable phone-screen PDA reading
      let x = quiet;
      const rects = [];
      for (let c = 0; c < codes.length; c++) {
        const pat = CODE128_PATTERNS[codes[c]];
        if (!pat) continue;
        for (let j = 0; j < pat.length; j++) {
          const w = parseInt(pat[j], 10);
          if (j % 2 === 0) {
            rects.push(`<rect x="${x}" y="0" width="${w}" height="${h}" fill="#000"/>`);
          }
          x += w;
        }
      }
      const totalW = x + quiet;
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${h}" preserveAspectRatio="none" shape-rendering="crispEdges"><rect x="0" y="0" width="${totalW}" height="${h}" fill="#fff"/>${rects.join('')}</svg>`;
    }

    function buildPutawayBarcodeSvg(encodedText, fmt, barHeight) {
      if (fmt === 'CODE39') return buildLocCode39Svg(encodedText, barHeight);
      const c128 = buildLocCode128BSvg(encodedText, barHeight);
      return c128 || buildLocCode39Svg(encodedText, barHeight);
    }

    function formatLocForBarcode(locCode) {
      const up = String(locCode || '').trim().toUpperCase();
      if (!locBcIncludeFloor) {
        return up.replace(/^B?\d+F-/, '');
      }
      return up;
    }

    async function requestLocBcWakeLock() {
      try {
        if (typeof navigator !== 'undefined' && navigator.wakeLock && typeof navigator.wakeLock.request === 'function') {
          if (locBcWakeLock) return;
          locBcWakeLock = await navigator.wakeLock.request('screen');
          locBcWakeLock.addEventListener('release', () => { locBcWakeLock = null; });
        }
      } catch (e) {}
    }

    function releaseLocBcWakeLock() {
      try {
        if (locBcWakeLock && typeof locBcWakeLock.release === 'function') {
          locBcWakeLock.release().catch(() => {});
        }
      } catch (e) {}
      locBcWakeLock = null;
    }

    function toggleMapPutawayMode() {
      mapPutawayMode = !mapPutawayMode;
      if (mapPutawayMode) {
        mapAuditHeatmap = false;
        mapGhostHunt = false;
        mapStaleHunt = false;
        mapSelectMode = false;
        mapSelectedCodes.clear();
        try { localStorage.setItem('wms_map_audit_heatmap_v1', '0'); } catch (e) {}
      }
      render2DRackMap();
      updateSelectionUI();
      showToast(mapPutawayMode
        ? '🏷️ 적치모드 ON: 초록 빈랙·주황 선점랙을 누르면 PDA 스캔용 바코드가 바로 뜹니다!'
        : '🗺️ 기본 재고 지도 모드로 복귀');
    }

    function buildZonePutawayStatsMap() {
      const map = new Map();
      const ensure = (z) => {
        if (!map.has(z)) map.set(z, { empty: 0, lowEmpty: 0, reserved: 0 });
        return map.get(z);
      };
      allData.forEach(item => {
        const z = item.gLineNorm || normalizeZone(item.gLine);
        if (!z) return;
        const upperCode = String(item.code || '').toUpperCase();
        if (isExcludedErrorZoneLoc(upperCode)) return;
        const stEff = getEffectiveListStatus(item);
        const st = ensure(z);
        if (stEff === '빈자리') {
          st.empty++;
          const lv = parseInt(normalizeTier(item.level), 10);
          if (!isNaN(lv) && lv <= 2) st.lowEmpty++;
        } else if (stEff === '선점중') {
          st.reserved++;
        }
      });
      return map;
    }

    function buildPutawayNavListForCurrentMap() {
      const curZone = activeMapZone || ensureActiveMapZone();
      const partnerZone = (selectedFloor === '3F' && curZone) ? (FACING_AISLE_3F[curZone] || '') : '';
      const targetZones = new Set([curZone]);
      if (mapDualAisle && partnerZone) targetZones.add(partnerZone);

      const list = [];
      allData.forEach(item => {
        const z = item.gLineNorm || normalizeZone(item.gLine);
        if (!targetZones.has(z)) return;
        const upperCode = String(item.code || '').toUpperCase();
        if (isExcludedErrorZoneLoc(upperCode)) return;
        const eff = getEffectiveListStatus(item);
        if (eff !== '빈자리' && eff !== '선점중') return;
        const lv = parseInt(normalizeTier(item.level), 10) || 99;
        const bay = parseInt(item.bay, 10) || 999;
        list.push({ code: upperCode, eff, lv, bay, z });
      });

      // 우선순위: 선점중 -> 저단(01~02단) -> 단수 -> 열수
      list.sort((a, b) => {
        if (a.eff !== b.eff) return a.eff === '선점중' ? -1 : 1;
        const aLow = a.lv <= 2 ? 0 : 1;
        const bLow = b.lv <= 2 ? 0 : 1;
        if (aLow !== bLow) return aLow - bLow;
        if (a.lv !== b.lv) return a.lv - b.lv;
        if (a.z !== b.z) return a.z.localeCompare(b.z);
        return a.bay - b.bay;
      });
      return list.map(x => x.code);
    }

    function jumpToBestPutawayBarcodeOnMap() {
      const list = buildPutawayNavListForCurrentMap();
      if (list.length === 0) {
        showToast('현재 통로에 적치 가능한 빈 랙·선점 랙이 없습니다.');
        return;
      }
      openLocBarcodeModal(list[0]);
    }

    function getLocBarcodeStatusInfo(locCode) {
      const up = String(locCode || '').trim().toUpperCase();
      const item = allData.find(d => String(d.code || '').toUpperCase() === up);
      const sysInfo = auditSysByLocMap.get(up);
      const sysQty = sysInfo ? (Number(sysInfo.totalQty) || 0) : (item ? (Number(item.sysQty) || 0) : 0);
      const isRes = !!(item && item.status === '선점중');
      const alloc = (item && item.allocInfo) || wmsAllocByLocMap.get(up) || null;
      const sysHoldQty = sysInfo ? (Number(sysInfo.holdQty) || 0) : (item ? (Number(item.holdQty) || 0) : 0);
      const isAlloc = !isRes && (!!(item && item.status === '할당') || !!alloc || sysHoldQty > 0);
      const isErrZone = isExcludedErrorZoneLoc(up);
      const isHold = !!(sysInfo && sysInfo.hasHoldStatus);
      const isEmpty = !isRes && !isAlloc && sysQty <= 0 && !isErrZone && !isHold;

      return { isEmpty, isRes, isAlloc, isErrZone, isHold, sysQty, sysHoldQty, alloc, item };
    }

    function openLocBarcodeModal(rawLoc) {
      const up = attachFloorIfMissing(rawLoc, selectedFloor).code.toUpperCase();
      if (!up) return;
      isModalOpen = true;
      locBcCurrentLoc = up;
      locBcBypassGuard = false;
      locBcNavList = buildPutawayNavListForCurrentMap();
      if (!locBcNavList.includes(up) && getLocBarcodeStatusInfo(up).isEmpty) {
        locBcNavList.unshift(up);
      }
      renderLocBarcodeModal();
      const modal = document.getElementById('locBarcodeModal');
      if (modal) modal.classList.add('open');
      requestLocBcWakeLock();
    }

    function closeLocBarcodeModal() {
      closeLocBcWideMode();
      releaseLocBcWakeLock();
      const modal = document.getElementById('locBarcodeModal');
      if (modal) modal.classList.remove('open');
      if (!hasAnyOpenModal()) {
        setTimeout(() => { if (!hasAnyOpenModal()) isModalOpen = false; }, 250);
      }
    }

    function renderLocBarcodeModal() {
      const up = locBcCurrentLoc;
      if (!up) return;
      const st = getLocBarcodeStatusInfo(up);
      const parts = parseCodeParts(up, selectedFloor);
      const encoded = formatLocForBarcode(up);

      const badgeEl = document.getElementById('locBcStatusBadge');
      if (badgeEl) {
        if (st.isRes) {
          badgeEl.className = 'loc-bc-pill is-res';
          badgeEl.textContent = '🟡 선점중 · 적치 예정';
        } else if (st.isEmpty) {
          badgeEl.className = 'loc-bc-pill is-empty';
          badgeEl.textContent = '🟢 빈 랙 · 적치 가능';
        } else if (st.isErrZone) {
          badgeEl.className = 'loc-bc-pill is-warn';
          badgeEl.textContent = '🅿️ 오류존 (제외 구역)';
        } else if (st.isAlloc) {
          badgeEl.className = 'loc-bc-pill is-warn';
          badgeEl.textContent = '🔒 할당 진행중';
        } else {
          badgeEl.className = 'loc-bc-pill is-warn';
          badgeEl.textContent = `📦 재고 보관중 (${st.sysQty.toLocaleString()}EA)`;
        }
      }

      const codeEl = document.getElementById('locBcCodeLabel');
      const metaEl = document.getElementById('locBcMetaLabel');
      if (codeEl) codeEl.textContent = up;
      if (metaEl) {
        const metaParts = [];
        if (parts.zone) metaParts.push(`${parts.zone} 구역`);
        if (parts.level) metaParts.push(`${normalizeTier(parts.level)}단`);
        if (parts.bay) metaParts.push(`${parts.bay}열`);
        if (parts.level && parseInt(normalizeTier(parts.level), 10) <= 2) metaParts.push('저층 지게차 추천');
        metaEl.textContent = metaParts.join(' · ') || `${selectedFloor} 로케이션`;
      }

      const needGuard = !st.isEmpty && !st.isRes && !locBcBypassGuard;
      const guardEl = document.getElementById('locBcSafetyGuard');
      const guardMsgEl = document.getElementById('locBcGuardMsg');
      const svgAreaEl = document.getElementById('locBcSvgArea');
      if (guardEl && svgAreaEl) {
        if (needGuard) {
          guardEl.style.display = 'block';
          svgAreaEl.style.display = 'none';
          const reasons = [];
          if (st.isErrZone) reasons.push('입고오류존(제외 구역)');
          if (st.isHold) reasons.push('보류·불량 재고');
          if (st.isAlloc) reasons.push('출고·이동 할당중');
          if (st.sysQty > 0) reasons.push(`전산재고 ${st.sysQty.toLocaleString()}EA 보관중`);
          if (guardMsgEl) guardMsgEl.textContent = `⚠️ ${reasons.join(' · ')} 칸입니다.\n오적치 방지를 위해 바코드가 잠겨 있습니다.`;
        } else {
          guardEl.style.display = 'none';
          svgAreaEl.style.display = 'block';
        }
      }

      const svgWrap = document.getElementById('locBcSvgWrap');
      const encTxt = document.getElementById('locBcEncodedText');
      if (svgWrap && !needGuard) {
        svgWrap.innerHTML = buildPutawayBarcodeSvg(encoded, locBcFormat, 120);
      }
      if (encTxt) encTxt.textContent = encoded;

      document.querySelectorAll('#locBcFmtSeg .loc-bc-seg-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.bcfmt === locBcFormat);
      });
      document.querySelectorAll('#locBcFloorSeg .loc-bc-seg-btn').forEach(b => {
        b.classList.toggle('active', (b.dataset.bcfl === 'WITH') === locBcIncludeFloor);
      });

      const resBtn = document.getElementById('btnLocBcReserve');
      if (resBtn) {
        if (st.isRes) {
          resBtn.textContent = '🔓 선점해제';
          resBtn.classList.add('is-reserved');
        } else {
          resBtn.textContent = '🏷️ 선점';
          resBtn.classList.remove('is-reserved');
        }
      }

      const idx = locBcNavList.indexOf(up);
      const prevBtn = document.getElementById('btnLocBcPrev');
      const nextBtn = document.getElementById('btnLocBcNext');
      const cntEl = document.getElementById('locBcNavCount');
      if (cntEl) cntEl.textContent = (idx >= 0) ? `${idx + 1} / ${locBcNavList.length}` : `${locBcNavList.length}칸`;
      if (prevBtn) prevBtn.disabled = (locBcNavList.length <= 1);
      if (nextBtn) nextBtn.disabled = (locBcNavList.length <= 1);
    }

    function setLocBcFormat(fmt) {
      if (fmt !== 'CODE128' && fmt !== 'CODE39') return;
      locBcFormat = fmt;
      try { localStorage.setItem(LOC_BC_FMT_KEY, fmt); } catch (e) {}
      renderLocBarcodeModal();
      const wide = document.getElementById('locBcWideOverlay');
      if (wide && wide.classList.contains('open')) openLocBcWideMode();
    }

    function setLocBcIncludeFloor(inc) {
      locBcIncludeFloor = !!inc;
      try { localStorage.setItem(LOC_BC_FLOOR_KEY, locBcIncludeFloor ? 'WITH' : 'NO'); } catch (e) {}
      renderLocBarcodeModal();
      const wide = document.getElementById('locBcWideOverlay');
      if (wide && wide.classList.contains('open')) openLocBcWideMode();
    }

    function bypassLocBcSafetyGuard() {
      locBcBypassGuard = true;
      renderLocBarcodeModal();
    }

    function toggleLocBcReserve() {
      const up = locBcCurrentLoc;
      if (!up) return;
      const st = getLocBarcodeStatusInfo(up);
      const worker = (document.getElementById('workerName') && document.getElementById('workerName').value.trim()) || '현장작업자';
      const existsInServer = serverData.some(d => String(d.code || '').toUpperCase() === up);

      if (st.isRes) {
        enqueueTask({
          id: 'unresbc_' + Date.now(),
          status: 'pending',
          createdAt: Date.now(),
          payload: { action: 'updateStatus', codes: [up], floor: selectedFloor, newStatus: '빈자리' }
        });
        showToast(`🔓 ${up} 선점 해제됨`);
      } else {
        if (existsInServer) {
          enqueueTask({
            id: 'resbc_' + Date.now(),
            status: 'pending',
            createdAt: Date.now(),
            payload: { action: 'updateStatus', codes: [up], floor: selectedFloor, newStatus: '선점중' }
          });
        } else {
          enqueueTask({
            id: 'addbc_' + Date.now(),
            status: 'pending',
            createdAt: Date.now(),
            payload: { action: 'add', code: up, floor: selectedFloor, worker: worker, memo: '2D 적치모드 선점' }
          });
          enqueueTask({
            id: 'resbc_' + (Date.now() + 1),
            status: 'pending',
            createdAt: Date.now() + 1,
            payload: { action: 'updateStatus', codes: [up], floor: selectedFloor, newStatus: '선점중' }
          });
        }
        showToast(`🏷️ ${up} 선점 완료! (다른 지게차 중복 방지)`);
      }
      renderLocBarcodeModal();
      if (viewMode === 'map') render2DRackMap();
    }

    function stepLocBcNav(delta) {
      if (!locBcNavList || locBcNavList.length === 0) {
        locBcNavList = buildPutawayNavListForCurrentMap();
      }
      if (locBcNavList.length === 0) return;
      const curIdx = locBcNavList.indexOf(locBcCurrentLoc);
      const nextIdx = (curIdx < 0) ? 0 : (curIdx + delta + locBcNavList.length) % locBcNavList.length;
      locBcCurrentLoc = locBcNavList[nextIdx];
      locBcBypassGuard = false;
      renderLocBarcodeModal();
    }

    function copyCurrentLocBcCode() {
      if (!locBcCurrentLoc) return;
      const enc = formatLocForBarcode(locBcCurrentLoc);
      copyToClipboard(enc, `📋 ${enc} 복사됨!`);
    }

    function openLocBcWideMode() {
      if (!locBcCurrentLoc) return;
      const st = getLocBarcodeStatusInfo(locBcCurrentLoc);
      if (!st.isEmpty && !st.isRes && !locBcBypassGuard) return;
      const enc = formatLocForBarcode(locBcCurrentLoc);
      const svgEl = document.getElementById('locBcWideSvg');
      const txtEl = document.getElementById('locBcWideText');
      if (svgEl) svgEl.innerHTML = buildPutawayBarcodeSvg(enc, locBcFormat, 160);
      if (txtEl) txtEl.textContent = enc;
      const ov = document.getElementById('locBcWideOverlay');
      if (ov) ov.classList.add('open');
    }

    function closeLocBcWideMode() {
      const ov = document.getElementById('locBcWideOverlay');
      if (ov) ov.classList.remove('open');
    }

    function jumpFromLocBcToAudit() {
      const target = locBcCurrentLoc;
      closeLocBarcodeModal();
      if (target) openAuditModalForCode(target);
    }

    function toggleMapAuditHeatmap() {
      mapAuditHeatmap = !mapAuditHeatmap;
      if (mapAuditHeatmap) { mapGhostHunt = false; mapStaleHunt = false; mapPutawayMode = false; }
      try { localStorage.setItem('wms_map_audit_heatmap_v1', mapAuditHeatmap ? '1' : '0'); } catch (e) {}
      render2DRackMap();
      showToast(mapAuditHeatmap
        ? '🔥 실사 전용 히트맵 ON: 미조사(주황)·오차(빨강) 강조 / 완료 칸 흐림'
        : '🗺️ 기본 재고 지도 모드로 복귀');
    }

    function toggleMapGhostHunt() {
      mapGhostHunt = !mapGhostHunt;
      if (mapGhostHunt) {
        mapAuditHeatmap = false;
        mapStaleHunt = false;
        mapPutawayMode = false;
        try { localStorage.setItem('wms_map_audit_heatmap_v1', '0'); } catch (e) {}
      }
      render2DRackMap();
      showToast(mapGhostHunt
        ? '👻 빈자리 역순찰 ON: 전산 빈칸만 강조 (유령재고 발견 시 칸 터치 → ➕실물추가)'
        : '🗺️ 기본 재고 지도 모드로 복귀');
    }

    function toggleMapGhostQuickOk() {
      mapGhostQuickOk = !mapGhostQuickOk;
      render2DRackMap();
      showToast(mapGhostQuickOk
        ? '⚡ 1탭 빈칸확인 ON: 빈 칸 터치 즉시 "실제 비어있음✓" 저장'
        : '1탭 빈칸확인 OFF: 빈 칸 터치 시 실사/유령재고 등록 창 열기');
    }

    function toggleMapStaleHunt() {
      mapStaleHunt = !mapStaleHunt;
      if (mapStaleHunt) {
        mapAuditHeatmap = false;
        mapGhostHunt = false;
        mapPutawayMode = false;
        try { localStorage.setItem('wms_map_audit_heatmap_v1', '0'); } catch (e) {}
      }
      render2DRackMap();
      showToast(mapStaleHunt
        ? '🕵️ 숨은재고 색출 ON: 30일+ 무변동 · 고단(4~7단) BB미변환/소량 랙 집중 표시'
        : '🗺️ 기본 재고 지도 모드로 복귀');
    }

    function setMapStaleSub(sub) {
      mapStaleSub = sub;
      render2DRackMap();
    }

    function getHiddenStockRiskInfo(item) {
      const upperCode = String(item.code || '').toUpperCase();
      if (isExcludedErrorZoneLoc(upperCode)) return null;
      const sysInfo = auditSysByLocMap.get(upperCode);
      const sysQty = sysInfo ? (Number(sysInfo.totalQty) || 0) : (Number(item.sysQty) || 0);
      if (sysQty <= 0) return null;

      const parsed = parseCodeParts(upperCode, selectedFloor);
      const tierNum = parseInt(normalizeTier(parsed.level), 10) || 0;
      const isHighTier = (tierNum >= 4);

      const lastAct = (locLastActMap && locLastActMap[upperCode]) || (locPutawayDateMap && locPutawayDateMap[upperCode]) || '';
      let daysIdle = null;
      if (lastAct && /^\d{4}-\d{2}-\d{2}$/.test(lastAct)) {
        const dt = new Date(lastAct + 'T00:00:00');
        if (!isNaN(dt.getTime())) {
          daysIdle = Math.max(0, Math.floor((Date.now() - dt.getTime()) / 86400000));
        }
      }

      const locRows = auditSysRows.filter(r => r.loc === upperCode && (Number(r.sysQty) || 0) > 0);
      const hasBbUnconv = locRows.some(r => !r.isHoldStatus && (isCenterTempPalletId(r.palletId) || !isValidLotToken(r.palletId)));
      let estBoxes = 999;
      if (locRows.length === 1 && locRows[0].packQty > 1) {
        estBoxes = Math.ceil(sysQty / locRows[0].packQty);
      }
      const isHighSmall = isHighTier && (estBoxes <= 3);
      const isHighBb = isHighTier && hasBbUnconv;
      const isIdle60 = (daysIdle === null || daysIdle >= 60);
      const isIdle30 = (daysIdle !== null && daysIdle >= 30);

      const reasons = [];
      let sev = '';
      let shortTop = '';
      let shortSub = '';

      if (isHighBb) {
        reasons.push(`고단(${tierNum}단) BB미변환`);
        sev = 'high';
        shortTop = '고단BB';
        shortSub = `${tierNum}단`;
      }
      if (isIdle60) {
        reasons.push(daysIdle === null ? '장기이력없음' : `${daysIdle}일 무변동`);
        sev = 'high';
        if (!shortTop) { shortTop = daysIdle === null ? '이력X' : `${daysIdle}일`; shortSub = isHighTier ? `${tierNum}단` : '장기'; }
      } else if (isIdle30) {
        reasons.push(`${daysIdle}일 무변동`);
        if (!sev) sev = 'warn';
        if (!shortTop) { shortTop = `${daysIdle}일`; shortSub = '무변동'; }
      }
      if (isHighSmall) {
        reasons.push(`고단(${tierNum}단) 소량 ${estBoxes}B`);
        if (!sev) sev = 'warn';
        if (!shortTop) { shortTop = `${estBoxes}B`; shortSub = `고단${tierNum}`; }
      }

      if (reasons.length === 0) return null;

      // 세부 필터 판정
      let matchesSub = true;
      if (mapStaleSub === 'IDLE30') matchesSub = (isIdle30 || isIdle60);
      else if (mapStaleSub === 'IDLE60') matchesSub = isIdle60;
      else if (mapStaleSub === 'HIGH_RISK') matchesSub = (isHighBb || isHighSmall);

      return {
        sev: sev,
        isIdle30: isIdle30 || isIdle60,
        isIdle60: isIdle60,
        isHighRisk: isHighBb || isHighSmall,
        daysIdle: daysIdle,
        lastAct: lastAct,
        shortTop: shortTop,
        shortSub: shortSub,
        reasons: reasons,
        matchesSub: matchesSub
      };
    }

    function buildZoneGhostStatsMap() {
      const map = new Map();
      const ensure = (z) => { if (!map.has(z)) map.set(z, { totalEmpty: 0, patrolled: 0, todo: 0, found: 0, island: 0 }); return map.get(z); };
      allData.forEach(item => {
        const z = item.gLineNorm || normalizeZone(item.gLine);
        if (!z) return;
        const upperCode = String(item.code || '').toUpperCase();
        if (isExcludedErrorZoneLoc(upperCode)) return;
        const sysInfo = auditSysByLocMap.get(upperCode);
        const hasStock = !!(sysInfo && (Number(sysInfo.totalQty) || 0) > 0);
        const aInfo = auditStateByLocMap.get(upperCode);
        const st = ensure(z);
        if (aInfo && aInfo.state === 'EXTRA') {
          st.totalEmpty++; st.patrolled++; st.found++;
        } else if (!hasStock && item.status !== '할당' && !wmsAllocByLocMap.has(upperCode)) {
          st.totalEmpty++;
          if (aInfo && aInfo.state === 'MATCH') st.patrolled++;
          else {
            st.todo++;
            if (getClientIslandInfo(upperCode)) st.island++;
          }
        }
      });
      return map;
    }

    function buildZoneStaleStatsMap() {
      const map = new Map();
      const ensure = (z) => { if (!map.has(z)) map.set(z, { total: 0, high: 0, warn: 0, idleCnt: 0, highRiskCnt: 0 }); return map.get(z); };
      allData.forEach(item => {
        const z = item.gLineNorm || normalizeZone(item.gLine);
        if (!z) return;
        const risk = getHiddenStockRiskInfo(item);
        if (!risk || !risk.matchesSub) return;
        const st = ensure(z);
        st.total++;
        if (risk.sev === 'high') st.high++;
        else st.warn++;
        if (risk.isIdle30) st.idleCnt++;
        if (risk.isHighRisk) st.highRiskCnt++;
      });
      return map;
    }

    function jumpToNextHuntTargetOnMap(kind) {
      const container = document.getElementById('rackMapContainer');
      if (!container) return;
      const selector = kind === 'ghost'
        ? (mapGhostOnlyIsland ? '.rm-cell.st-gh-skip, .rm-cell.st-gh-island' : '.rm-cell.st-gh-skip, .rm-cell.st-gh-island, .rm-cell.st-gh-todo')
        : '.rm-cell.st-st-high, .rm-cell.st-st-warn';
      const targets = Array.from(container.querySelectorAll(selector));
      if (targets.length === 0) {
        showToast(kind === 'ghost' ? '🎉 현재 구역의 모든 빈자리 역순찰을 마쳤습니다!' : '✅ 현재 구역에 조건에 맞는 숨은재고 의심 랙이 없습니다!');
        return;
      }
      targets.sort((a, b) => compareLocCodeByFlowOrder(a.dataset.loc || '', b.dataset.loc || ''));
      const firstEl = targets[0];
      firstEl.classList.remove('rm-jump-pulse');
      void firstEl.offsetWidth;
      firstEl.classList.add('rm-jump-pulse');
      firstEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
      const locCode = firstEl.dataset.loc || '';
      showToast(kind === 'ghost'
        ? `👻 다음 빈자리 역순찰: ${locCode} (남은 ${targets.length}칸)`
        : `🕵️ 다음 의심 랙: ${locCode} (총 ${targets.length}칸)`);
    }

    function quickConfirmEmptyOnGhostMap(locCode) {
      const loc = String(locCode || '').trim().toUpperCase();
      if (!loc) return;
      const parsed = parseCodeParts(loc, selectedFloor);
      const worker = (document.getElementById('workerName') && document.getElementById('workerName').value.trim()) || '현장작업자';
      const nowTs = Date.now();
      const rec = {
        rowKey: `${loc}|EMPTY|0|0`,
        floor: parsed.floor || selectedFloor,
        zone: normalizeZone(parsed.zone),
        loc: loc,
        type: '전산빈자리',
        skuId: 'EMPTY',
        skuName: '빈자리 역순찰 정상(비어있음)',
        lot: '',
        expDate: '',
        packQty: 1,
        sysQty: 0,
        actualQty: 0,
        diffQty: 0,
        judge: '일치',
        worker: worker,
        memo: '빈자리 역순찰 확인',
        isExtra: false,
        ts: nowTs
      };
      auditResultsMap.set(rec.rowKey, rec);
      enqueueTask({
        id: 'ghost_ok_' + nowTs,
        status: 'pending',
        createdAt: nowTs,
        payload: { action: 'saveAudit', items: [rec] }
      });
      playBeep(1550, 0.05);
      showToast(`✓ ${loc} 실제 비어있음 확인!`);
    }

    function copyStaleHuntReport() {
      const curZone = ensureActiveMapZone();
      const partnerZone = (selectedFloor === '3F' && curZone && mapDualAisle) ? (FACING_AISLE_3F[curZone] || '') : '';
      const targetZones = new Set([curZone, partnerZone].filter(Boolean));
      const rows = [];
      allData.forEach(item => {
        const z = item.gLineNorm || normalizeZone(item.gLine);
        if (targetZones.size > 0 && !targetZones.has(z)) return;
        const risk = getHiddenStockRiskInfo(item);
        if (!risk || !risk.matchesSub) return;
        const sysInfo = auditSysByLocMap.get(String(item.code || '').toUpperCase());
        rows.push({ code: item.code, sku: (sysInfo && sysInfo.firstSkuName) || '', qty: (sysInfo && sysInfo.totalQty) || 0, risk: risk });
      });
      if (rows.length === 0) { showToast('복사할 숨은재고 의심 랙이 없습니다.'); return; }
      const lines = [`[숨은재고 색출 대상] ${Array.from(targetZones).join('·')} (총 ${rows.length}칸)`];
      rows.slice(0, 60).forEach((r, i) => {
        lines.push(`${i + 1}. ${r.code} | ${r.sku} (${r.qty.toLocaleString()}EA) — ${r.risk.reasons.join(', ')}`);
      });
      copyToClipboard(lines.join('\n'), `🕵️ 숨은재고 의심 ${rows.length}칸 카톡 보고 복사 완료!`);
    }

    function buildZoneAuditStatsMap() {
      const statsMap = new Map();
      const ensure = (z) => {
        if (!statsMap.has(z)) statsMap.set(z, { target: 0, done: 0, todo: 0, diff: 0, match: 0 });
        return statsMap.get(z);
      };
      allData.forEach(item => {
        const z = item.gLineNorm || normalizeZone(item.gLine);
        if (!z) return;
        const upperCode = String(item.code || '').toUpperCase();
        const sysInfo = auditSysByLocMap.get(upperCode);
        const hasStock = !!(sysInfo && (Number(sysInfo.totalQty) || 0) > 0);
        const aInfo = auditStateByLocMap.get(upperCode);
        const st = ensure(z);

        if (aInfo && (aInfo.state === 'DIFF' || aInfo.state === 'EXTRA')) {
          st.target++;
          st.done++;
          st.diff++;
        } else if (aInfo && aInfo.state === 'MATCH') {
          st.target++;
          st.done++;
          st.match++;
        } else if (hasStock || (aInfo && aInfo.state === 'TODO')) {
          st.target++;
          st.todo++;
        }
      });
      return statsMap;
    }

    function jumpToNextUnauditedOnMap() {
      const container = document.getElementById('rackMapContainer');
      if (!container) return;
      const targets = Array.from(container.querySelectorAll('.rm-cell.st-hm-diff, .rm-cell.st-hm-todo'));
      if (targets.length === 0) {
        showToast('🎉 현재 표시된 구역에 남은 미조사·오차 칸이 없습니다!');
        return;
      }
      // 동선 기준(단수우선 / 열우선) 정렬 후 가장 앞 미조사/오차 칸으로 스크롤 점프
      targets.sort((a, b) => compareLocCodeByFlowOrder(a.dataset.loc || '', b.dataset.loc || ''));
      const firstEl = targets[0];
      firstEl.classList.remove('rm-jump-pulse');
      void firstEl.offsetWidth;
      firstEl.classList.add('rm-jump-pulse');
      firstEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
      const locCode = firstEl.dataset.loc || '';
      const kindTxt = firstEl.classList.contains('st-hm-diff') ? '오차·2차대기' : '미조사';
      showToast(`🎯 다음 ${kindTxt} 칸: ${locCode} (총 ${targets.length}칸 남음)`);
    }

    function getMapCellInfo(item) {
      const upperCode = String(item.code || '').toUpperCase();
      const isRes = item.status === '선점중';
      const sysInfo = auditSysByLocMap.get(upperCode);
      const sysQty = sysInfo ? (Number(sysInfo.totalQty) || 0) : (Number(item.sysQty) || 0);
      const hasSysStock = sysQty > 0;
      const sysHoldQty = sysInfo ? (Number(sysInfo.holdQty) || 0) : (Number(item.holdQty) || 0);
      const alloc = item.allocInfo || wmsAllocByLocMap.get(upperCode) || null;
      const isAlloc = !isRes && (item.status === '할당' || !!alloc || sysHoldQty > 0);
      const aInfo = auditStateByLocMap.get(upperCode);

      const isWarn = !!(
        (sysInfo && (sysInfo.hasHoldStatus || sysInfo.isExpiringSoon)) ||
        (aInfo && (aInfo.state === 'DIFF' || aInfo.state === 'EXTRA'))
      );

      let cls = 'st-empty';
      let topTxt = '빈';
      let subTxt = '';

      if (selectedFloor === '1F' && aInfo && (aInfo.state === 'EXTRA' || aInfo.state === 'MATCH')) {
        cls = 'st-1f-done';
        if (aInfo.state === 'EXTRA') {
          topTxt = '실사✓';
          const aq1 = Number(aInfo.actQty) || 0;
          subTxt = aq1 >= 1000 ? `${(aq1 / 1000).toFixed(1)}k` : `${aq1}`;
        } else {
          topTxt = '✓빈';
          subTxt = '0';
        }
      } else if (isRes) {
        cls = 'st-res';
        topTxt = '선점';
        if (item.timestamp > 0 && (Date.now() - item.timestamp) >= STALE_RESERVE_MS) {
          subTxt = `${Math.floor((Date.now() - item.timestamp) / 3600000)}h+`;
        }
      } else if (isAlloc) {
        cls = 'st-alloc';
        topTxt = isWarn ? '할당!' : '할당';
        const aq = alloc ? alloc.qty : sysHoldQty;
        if (aq > 0) subTxt = aq >= 1000 ? `${(aq / 1000).toFixed(1)}k` : `${aq}`;
      } else if (isWarn) {
        cls = 'st-warn';
        if (aInfo && (aInfo.state === 'DIFF' || aInfo.state === 'EXTRA')) {
          topTxt = '오차';
        } else if (sysInfo && sysInfo.hasHoldStatus) {
          topTxt = '보류';
        } else if (sysInfo && sysInfo.isExpired) {
          topTxt = '만료';
        } else {
          topTxt = `D-${sysInfo.minDaysToExp}`;
        }
        if (hasSysStock) subTxt = sysQty >= 1000 ? `${(sysQty / 1000).toFixed(1)}k` : `${sysQty}`;
      } else if (hasSysStock) {
        cls = 'st-stock';
        const firstSys = aInfo && aInfo.firstSys;
        const pack = (firstSys && firstSys.packQty > 1) ? firstSys.packQty : 1;
        if (pack > 1) {
          const boxes = Math.round(sysQty / pack);
          topTxt = `${boxes}B`;
          subTxt = sysQty >= 1000 ? `${(sysQty / 1000).toFixed(1)}k` : `${sysQty}`;
        } else {
          topTxt = sysQty >= 1000 ? `${(sysQty / 1000).toFixed(1)}k` : `${sysQty}`;
          subTxt = 'EA';
        }
      }

      const isAuditMatch = !!(aInfo && aInfo.state === 'MATCH');
      const isAuditDiff = !!(aInfo && (aInfo.state === 'DIFF' || aInfo.state === 'EXTRA'));
      const isAuditDone = isAuditMatch || (isAuditDiff && aInfo.hasSecondConfirmed);
      const isPureEmpty = (!isRes && !isAlloc && !hasSysStock && !isWarn);

      // v41.2: 🏷️ 적치모드 — 빈랙·선점랙만 선명하게 강조 (오류존·재고·할당은 흐림)
      if (mapPutawayMode) {
        if (isExcludedErrorZoneLoc(upperCode)) {
          cls = 'st-errzone';
          topTxt = '오류존';
          subTxt = '제외';
        } else if (isRes) {
          cls = 'st-pw-res';
          topTxt = '선점';
          subTxt = '바코드';
        } else if (isPureEmpty) {
          const lvN = parseInt(normalizeTier(item.level), 10);
          cls = (!isNaN(lvN) && lvN <= 2) ? 'st-pw-empty st-pw-low' : 'st-pw-empty';
          topTxt = '빈';
          subTxt = (!isNaN(lvN) && lvN <= 2) ? '저단★' : '적치';
        } else if (isAlloc) {
          cls = 'st-pw-alloc';
          topTxt = '🔒할당';
          const aqPw = alloc ? alloc.qty : sysHoldQty;
          subTxt = aqPw > 0 ? (aqPw >= 1000 ? `${(aqPw / 1000).toFixed(1)}k` : `${aqPw}`) : '잠금';
        } else {
          cls = 'st-pw-dim';
          topTxt = isWarn ? '주의' : '재고';
          subTxt = '';
        }
      } else if (mapAuditHeatmap) {
        if (isAuditDiff && !aInfo.hasSecondConfirmed) {
          cls = 'st-hm-diff';
          topTxt = (aInfo.state === 'EXTRA') ? '전산외' : '오차';
          const dVal = (Number(aInfo.actQty) || 0) - (Number(aInfo.sysQty) || 0);
          subTxt = dVal !== 0 ? (dVal > 0 ? `+${dVal}` : `${dVal}`) : '2차대기';
        } else if (isAuditDone) {
          cls = 'st-hm-done';
          topTxt = (isAuditDiff && aInfo.hasSecondConfirmed) ? '2차✓' : '완료';
          subTxt = '';
        } else if (hasSysStock || (aInfo && aInfo.state === 'TODO')) {
          cls = 'st-hm-todo';
          const firstSys = aInfo && aInfo.firstSys;
          const pack = (firstSys && firstSys.packQty > 1) ? firstSys.packQty : 1;
          if (pack > 1 && hasSysStock) {
            topTxt = `${Math.round(sysQty / pack)}B`;
          } else if (hasSysStock) {
            topTxt = sysQty >= 1000 ? `${(sysQty / 1000).toFixed(1)}k` : `${sysQty}`;
          } else {
            topTxt = '대상';
          }
          subTxt = '미조사';
        } else {
          cls = 'st-hm-empty';
          topTxt = '빈';
          subTxt = '';
        }
      } else if (mapGhostHunt) {
        if (isExcludedErrorZoneLoc(upperCode)) {
          cls = 'st-errzone';
          topTxt = '오류존';
          subTxt = '제외';
        } else if (aInfo && aInfo.state === 'EXTRA') {
          cls = 'st-gh-found';
          topTxt = '👻발견';
          subTxt = `${Number(aInfo.actQty) || 0}`;
        } else if (!hasSysStock && !isAlloc) {
          if (aInfo && aInfo.state === 'MATCH') {
            cls = 'st-gh-ok';
            topTxt = '✓빈';
            subTxt = '';
          } else {
            const isl = getClientIslandInfo(upperCode);
            if (isl) {
              const sw = Number(isl.skipWave) || 0;
              const pr = Number(isl.probPct) || 0;
              cls = (sw >= 2 || pr >= 75) ? 'st-gh-skip' : 'st-gh-island';
              topTxt = pr > 0
                ? (sw >= 2 ? `🔥${Math.round(pr)}%` : (isl.isSandwiched ? 'BB샌드' : (isl.isTimeGap ? '⏱️3D' : `${Math.round(pr)}%`)))
                : (sw >= 2 ? `🔥회피${sw}` : (isl.isSandwiched ? 'BB샌드' : (isl.isTimeGap ? '⏱️3D' : '🕳️이빨')));
              subTxt = sw > 0 ? `회피${sw}` : (pr > 0 ? `ROI${Math.round(Number(isl.koopman) || 0)}` : `${isl.score}점`);
            } else if (mapGhostOnlyIsland) {
              cls = 'st-gh-dim';
              topTxt = '빈';
              subTxt = '';
            } else {
              cls = 'st-gh-todo';
              topTxt = '빈칸';
              subTxt = '확인';
            }
          }
        } else {
          cls = 'st-gh-dim';
          topTxt = hasSysStock ? '재고' : '할당';
          subTxt = '';
        }
      } else if (mapStaleHunt) {
        if (isExcludedErrorZoneLoc(upperCode)) { cls = 'st-errzone'; topTxt = '오류존'; subTxt = '제외'; }
        else {
        const risk = getHiddenStockRiskInfo(item);
        if (risk && risk.matchesSub) {
          cls = risk.sev === 'high' ? 'st-st-high' : 'st-st-warn';
          topTxt = risk.shortTop || '의심';
          subTxt = risk.shortSub || '';
        } else {
          cls = 'st-st-dim';
          topTxt = hasSysStock ? '정상' : '빈';
          subTxt = '';
        }
        }
      } else if (!mapAuditHeatmap && isExcludedErrorZoneLoc(upperCode)) {
        cls = 'st-errzone';
        topTxt = '오류존';
        subTxt = hasSysStock ? (sysQty >= 1000 ? `${(sysQty / 1000).toFixed(1)}k` : `${sysQty}`) : '빈';
      }

      // 필터·검색 매칭 여부
      const matchesFilter = matchesUnifiedStatusFilter(item) && matchesTierFilter(item);
      let matchesSearch = true;
      if (searchQuery) {
        const allocTxt = alloc ? `${alloc.reason || ''} ${alloc.skuId || ''} ${alloc.skuName || ''} ${alloc.toLoc || ''} ${alloc.palletId || ''}` : '';
        const sysAllBlob = (sysInfo && Array.isArray(sysInfo.searchParts)) ? sysInfo.searchParts.join(' ') : '';
        const sysTxt = sysInfo ? `${sysAllBlob} ${sysInfo.firstSkuName || ''} ${sysInfo.holdStatusLabel || ''} ${sysInfo.minExpYmd || ''}` : '';
        const auditTxt = aInfo
          ? `${aInfo.extraSearchBlob || ''} ${aInfo.worker || ''} ${aInfo.secondWorker || ''}`
          : '';
        const hay = `${item.code} ${item.worker} ${item.memo} ${allocTxt} ${sysTxt} ${auditTxt}`.toUpperCase();
        matchesSearch = hay.includes(searchQuery);
      }

      return { cls, topTxt, subTxt, isAuditMatch, isPureEmpty, matchesFilter, matchesSearch };
    }

    function render3FFloorPlanHtml(curZone, partnerZone) {
      if (selectedFloor === '1F') {
        const zones1F = (FLOOR_CONFIG['1F'] && FLOOR_CONFIG['1F'].defaultZones) || [];
        const doneByZone = new Map();
        auditStateByLocMap.forEach((aInfo, locKey) => {
          if (!locKey.startsWith('1F-') || !aInfo || aInfo.state === 'TODO') return;
          const z = normalizeZone(parseCodeParts(locKey, '1F').zone);
          doneByZone.set(z, (doneByZone.get(z) || 0) + 1);
        });
        let totalDone1F = 0;
        doneByZone.forEach(v => { totalDone1F += v; });
        const btns1F = zones1F.map(z => {
          const cnt = doneByZone.get(z) || 0;
          const cls = ['fp-1f-btn', z === curZone ? 'fp-active' : '', cnt > 0 ? 'has-done' : ''].filter(Boolean).join(' ');
          return `<button type="button" class="${cls}" onclick="selectMapZone('${z}')">
            <span class="fp-name">${z}</span>
            <span class="fp-cnt">${cnt > 0 ? '✓' + cnt : '360'}</span>
          </button>`;
        }).join('');
        return `
          <div class="floorplan-card">
            <div class="floorplan-head">
              <span class="floorplan-title">🏢 1층 구역 선택 (B01~B11 · 00~05단×60셀)</span>
              <span style="font-size:10.5px; font-weight:800; color:#6ee7b7;">실사완료 ${totalDone1F.toLocaleString()}셀</span>
            </div>
            <div class="fp-1f-strip" id="floorPlanScroll">${btns1F}</div>
          </div>
        `;
      }
      if (selectedFloor !== '3F') return '';
      const zoneCounts = buildZoneCounts();
      const zoneAuditMap = mapAuditHeatmap ? buildZoneAuditStatsMap() : null;
      const zoneGhostMap = mapGhostHunt ? buildZoneGhostStatsMap() : null;
      const zoneStaleMap = mapStaleHunt ? buildZoneStaleStatsMap() : null;
      const zonePutawayMap = mapPutawayMode ? buildZonePutawayStatsMap() : null;

      const blocksHtml = LAYOUT_3F_BLOCKS.map(blk => {
        const unitsHtml = blk.units.map(pair => {
          const btns = pair.map(z => {
            const isCur = (z === curZone);
            const isPart = (mapDualAisle && partnerZone && z === partnerZone);
            let cntTxt = String(zoneCounts.get(z) || 0);
            let extraCls = (zoneCounts.get(z) || 0) === 0 ? 'fp-zero' : '';

            if (mapAuditHeatmap && zoneAuditMap) {
              const st = zoneAuditMap.get(z) || { target: 0, done: 0, todo: 0, diff: 0, match: 0 };
              const rem = st.todo;
              if (st.target === 0) { cntTxt = '-'; extraCls = 'fp-zero'; }
              else if (st.diff > 0 && rem === 0) { cntTxt = `오${st.diff}`; extraCls = 'fp-hm-diff'; }
              else if (rem > 0) { cntTxt = `${rem}`; extraCls = st.diff > 0 ? 'fp-hm-diff' : 'fp-hm-todo'; }
              else { cntTxt = '✓'; extraCls = 'fp-hm-done'; }
            } else if (mapGhostHunt && zoneGhostMap) {
              const st = zoneGhostMap.get(z) || { totalEmpty: 0, patrolled: 0, todo: 0, found: 0, island: 0 };
              if (st.totalEmpty === 0) { cntTxt = '-'; extraCls = 'fp-zero'; }
              else if (st.found > 0) { cntTxt = `유${st.found}`; extraCls = 'fp-st-warn'; }
              else if (st.island > 0) { cntTxt = `🕳${st.island}`; extraCls = 'fp-gh-island'; }
              else if (st.todo > 0) { cntTxt = `${st.todo}`; extraCls = 'fp-gh-todo'; }
              else { cntTxt = '✓'; extraCls = 'fp-hm-done'; }
            } else if (mapStaleHunt && zoneStaleMap) {
              const st = zoneStaleMap.get(z) || { total: 0, high: 0, warn: 0 };
              if (st.total === 0) { cntTxt = '0'; extraCls = 'fp-zero'; }
              else { cntTxt = `${st.total}`; extraCls = st.high > 0 ? 'fp-st-high' : 'fp-st-warn'; }
            } else if (mapPutawayMode && zonePutawayMap) {
              const st = zonePutawayMap.get(z) || { empty: 0, lowEmpty: 0, reserved: 0 };
              if (st.empty === 0 && st.reserved === 0) { cntTxt = '0'; extraCls = 'fp-zero'; }
              else { cntTxt = st.reserved > 0 ? `${st.empty}·선${st.reserved}` : `${st.empty}`; extraCls = 'fp-pw-ok'; }
            }

            const cls = [
              'fp-line-btn',
              extraCls,
              isCur ? 'fp-active' : (isPart ? 'fp-partner' : '')
            ].filter(Boolean).join(' ');
            const shortZ = z.replace(/^G0/, 'G');
            return `<button type="button" class="${cls}" onclick="selectMapZone('${z}')">
              <span class="fp-name">${shortZ}</span>
              <span class="fp-cnt">${cntTxt}</span>
            </button>`;
          }).join('');
          return `<div class="fp-unit">${btns}</div>`;
        }).join('');

        const leftShut = blk.leftShutter
          ? `<div class="fp-shutter" title="${blk.leftShutter}"><span class="fp-shutter-lbl">${blk.leftShutter}</span></div>`
          : '';
        const rightShut = blk.rightShutter
          ? `<div class="fp-shutter" title="${blk.rightShutter}"><span class="fp-shutter-lbl">${blk.rightShutter}</span></div>`
          : '';

        return `${leftShut}<div class="fp-block">
          <div class="fp-block-title">${blk.label}</div>
          <div class="fp-units-row">${unitsHtml}</div>
        </div>${rightShut}`;
      }).join('');

      const filterLbl = statusFilter === 'ALL' ? '전체' : statusFilter;
      const fpTitle = mapPutawayMode
        ? '🏷️ 3층 적치모드 평면도 (빈 랙·선점 구역 선택 → 바코드 스캔)'
        : (mapAuditHeatmap
            ? '🔥 3층 실사 진행 평면도 (남은 미조사·오차 구역 한눈에 보기)'
            : '🏢 3층 실측 평면도 (방화셔터 · 백투백 · 통로)');
      const fpHint = mapPutawayMode
        ? '숫자: 적치 가능 빈랙 수 (오류존 제외)'
        : (mapAuditHeatmap
            ? '숫자: 미조사 잔여 칸 · 오N: 오차 · ✓: 완료'
            : `숫자: [${escapeHtml(filterLbl)}] 건수 · 좌우 스크롤`);
      return `
        <div class="floorplan-card">
          <div class="floorplan-head">
            <span class="floorplan-title">${fpTitle}</span>
            <span style="font-size:10.5px; font-weight:700; color:#94a3b8;">${fpHint}</span>
          </div>
          <div class="floorplan-scroll" id="floorPlanScroll">${blocksHtml}</div>
        </div>
      `;
    }

    function buildZoneGridData(zoneCode) {
      const zNorm = normalizeZone(zoneCode);
      const cellMap = new Map(); // "bayNum|tierStr" -> item
      const baySet = new Set();
      const tierSet = new Set();

      allData.forEach(item => {
        const z = item.gLineNorm || normalizeZone(item.gLine);
        if (z !== zNorm) return;
        const bNum = parseInt(item.bay, 10);
        const tStr = normalizeTier(item.level);
        if (isNaN(bNum) || !tStr) return;
        const minBay = (selectedFloor === '3F' && ZONE_MIN_BAY_3F[zNorm]) ? ZONE_MIN_BAY_3F[zNorm] : 1;
        if (bNum < minBay) return;
        baySet.add(bNum);
        tierSet.add(tStr);
        cellMap.set(`${bNum}|${tStr}`, item);
      });

      const cfg = FLOOR_CONFIG[selectedFloor] || FLOOR_CONFIG['3F'];
      const defaultTiers = (cfg && Array.isArray(cfg.tiers)) ? cfg.tiers : ['01','02','03','04','05','06','07'];
      defaultTiers.forEach(t => tierSet.add(t));

      const tiersDesc = Array.from(tierSet).sort((a, b) => (parseInt(b, 10) || 0) - (parseInt(a, 10) || 0));
      const baysAsc = Array.from(baySet).sort((a, b) => a - b);

      return { zone: zNorm, cellMap, baysAsc, tiersDesc };
    }

    function detectConsecutiveEmptyRuns(zoneGrids, orderedBays, minLen) {
      const runCodeSet = new Set();
      const runs = [];
      if (!minLen || minLen < 2) return { runCodeSet, runs };

      zoneGrids.forEach(zg => {
        const tiersAsc = zg.tiersDesc.slice().reverse();
        tiersAsc.forEach(t => {
          let curRun = [];
          let prevBay = null;
          const flush = () => {
            if (curRun.length >= minLen) {
              const codes = curRun.map(x => x.code);
              codes.forEach(c => runCodeSet.add(c));
              runs.push({
                zone: zg.zone,
                tier: t,
                startBay: curRun[0].bay,
                endBay: curRun[curRun.length - 1].bay,
                count: curRun.length,
                codes: codes
              });
            }
            curRun = [];
          };

          orderedBays.forEach(bNum => {
            const item = zg.cellMap.get(`${bNum}|${t}`);
            const isContiguous = (prevBay === null) || (Math.abs(bNum - prevBay) === 1);
            if (!isContiguous) flush();
            if (item) {
              const info = getMapCellInfo(item);
              if (info.isPureEmpty && !isExcludedErrorZoneLoc(item.code)) {
                curRun.push({ bay: bNum, code: item.code });
              } else {
                flush();
              }
            } else {
              flush();
            }
            prevBay = bNum;
          });
          flush();
        });
      });

      // 저단(01~02단) 우선, 길이가 긴 순 정렬
      runs.sort((a, b) => {
        const ta = parseInt(a.tier, 10) || 99;
        const tb = parseInt(b.tier, 10) || 99;
        const aLow = ta <= 2 ? 0 : 1;
        const bLow = tb <= 2 ? 0 : 1;
        if (aLow !== bLow) return aLow - bLow;
        if (b.count !== a.count) return b.count - a.count;
        return ta - tb;
      });
      return { runCodeSet, runs };
    }

    function bindMapScrollTrackers(curMapKey) {
      const gridEl = document.getElementById('rmGridScroll');
      if (gridEl && !gridEl._scrollBound) {
        gridEl._scrollBound = true;
        const markInteract = () => { lastMapInteractTs = Date.now(); };
        gridEl.addEventListener('touchstart', markInteract, { passive: true });
        gridEl.addEventListener('touchmove', markInteract, { passive: true });
        gridEl.addEventListener('scroll', () => {
          lastMapInteractTs = Date.now();
          mapGridScrollByKey[curMapKey] = gridEl.scrollLeft;
        }, { passive: true });
      }
      const fpEl = document.getElementById('floorPlanScroll');
      if (fpEl && !fpEl._scrollBound) {
        fpEl._scrollBound = true;
        fpEl.addEventListener('scroll', () => { lastMapInteractTs = Date.now(); }, { passive: true });
      }
    }

    function render2DRackMap() {
      const container = document.getElementById('rackMapContainer');
      if (!container) return;

      const prevFpEl = document.getElementById('floorPlanScroll');
      const prevGridEl = document.getElementById('rmGridScroll');
      const prevRunEl = container.querySelector('.rm-run-list');
      const prevFpScroll = prevFpEl ? prevFpEl.scrollLeft : 0;
      const prevGridScroll = prevGridEl ? prevGridEl.scrollLeft : 0;
      const prevRunScroll = prevRunEl ? prevRunEl.scrollLeft : 0;
      const prevWinY = window.scrollY || 0;

      if (lastRenderedMapKey && prevGridEl) {
        mapGridScrollByKey[lastRenderedMapKey] = prevGridScroll;
      }

      const curZone = ensureActiveMapZone();
      const partnerZone = (selectedFloor === '3F' && curZone) ? (FACING_AISLE_3F[curZone] || '') : '';
      const showDual = !!(mapDualAisle && partnerZone);
      const curMapKey = `${selectedFloor}|${curZone}|${showDual ? 'D' : 'S'}|${mapReversed ? 'R' : 'N'}|${mapPutawayMode ? 'P' : 'M'}`;

      const floorPlanHtml = render3FFloorPlanHtml(curZone, partnerZone);

      if (!curZone) {
        container.innerHTML = floorPlanHtml + `<div class="card" style="text-align:center; padding:24px; color:#94a3b8;">표시할 구역 데이터가 없습니다.</div>`;
        return;
      }

      const mainGrid = buildZoneGridData(curZone);
      const partnerGrid = showDual ? buildZoneGridData(partnerZone) : null;
      const activeGrids = partnerGrid ? [mainGrid, partnerGrid] : [mainGrid];

      // Build unified bay list across main (and partner if dual aisle)
      const unionBaySet = new Set(mainGrid.baysAsc);
      if (partnerGrid) partnerGrid.baysAsc.forEach(b => unionBaySet.add(b));
      let orderedBays = Array.from(unionBaySet).sort((a, b) => a - b);
      if (mapReversed) orderedBays.reverse();

      const hasAnyFilterHighlight = (statusFilter !== 'ALL') || (selectedTiers.size > 0) || !!searchQuery;
      const anySpecialMap = (mapAuditHeatmap || mapGhostHunt || mapStaleHunt);
      const runResult = anySpecialMap ? { runCodeSet: new Set(), runs: [] } : detectConsecutiveEmptyRuns(activeGrids, orderedBays, mapRunMin);
      window._lastMapEmptyRuns = runResult.runs;

      // Build column structure with automatic gap columns when bay numbers jump (pillars/shutters)
      const colSpecs = [];
      orderedBays.forEach((bNum, idx) => {
        if (idx > 0 && Math.abs(bNum - orderedBays[idx - 1]) > 1) {
          colSpecs.push({ isGap: true });
        }
        colSpecs.push({ isGap: false, bay: bNum, label: String(bNum).padStart(2, '0') });
      });

      const buildGridRowsHtml = (zg, showZonePrefix) => {
        const minBayRule = (selectedFloor === '3F' && ZONE_MIN_BAY_3F[zg.zone]) ? ZONE_MIN_BAY_3F[zg.zone] : 1;
        return zg.tiersDesc.map(t => {
          const rowLabel = showZonePrefix ? `${zg.zone.replace(/^G0/, 'G')}·${t}단` : `${t}단`;
          const tds = colSpecs.map(col => {
            if (col.isGap) return `<td class="rm-gap-col"></td>`;
            if (col.bay < minBayRule) {
              return `<td><div class="rm-cell st-blocked" title="${zg.zone} ${col.label}열 없음"><span class="rm-c-top">벽</span></div></td>`;
            }
            const item = zg.cellMap.get(`${col.bay}|${t}`);
            if (!item) {
              return `<td><div class="rm-cell st-none"><span class="rm-c-top">·</span></div></td>`;
            }
            const info = getMapCellInfo(item);
            const isSel = mapSelectedCodes.has(item.code);
            const isRun = runResult.runCodeSet.has(item.code);

            let extraCls = '';
            if (isSel) {
              extraCls += ' rm-sel';
            } else if (searchQuery) {
              extraCls += info.matchesSearch ? ' rm-hit' : ' rm-dim';
            } else if (hasAnyFilterHighlight && !info.matchesFilter) {
              extraCls += ' rm-dim';
            }
            if (isRun) extraCls += ' rm-run';
            const hasSuspectTask = (typeof getActiveSuspectDispatchByLoc === 'function') && !!getActiveSuspectDispatchByLoc(item.code);
            if (hasSuspectTask) extraCls += ' rm-suspect-task';

            const safeCode = String(item.code || '').replace(/'/g, "\\'");
            const checkMark = isSel
              ? '<span class="rm-check-dot" style="color:#60a5fa;">✓</span>'
              : (info.isAuditMatch ? '<span class="rm-check-dot">✓</span>' : '');
            const suspectDot = hasSuspectTask ? '<span class="rm-suspect-dot" title="의심랙 확인 지시">!</span>' : '';
            return `<td><div class="rm-cell ${info.cls}${extraCls}" data-loc="${escapeHtml(item.code)}" onclick="onMapCellClick('${safeCode}')">
              ${suspectDot}${checkMark}
              <span class="rm-c-top">${escapeHtml(info.topTxt)}</span>
              ${info.subTxt ? `<span class="rm-c-sub">${escapeHtml(info.subTxt)}</span>` : ''}
            </div></td>`;
          }).join('');
          return `<tr><th class="rm-sticky-col">${rowLabel}</th>${tds}</tr>`;
        }).join('');
      };

      const bayHeaderRow = `<tr><th class="rm-sticky-col">${selectedFloor === '1F' ? '단\\셀' : '단\\열'}</th>` +
        colSpecs.map(col => col.isGap
          ? `<th class="rm-gap-col" title="열 단절(벽/기둥)"></th>`
          : `<th class="rm-bay-th">${col.label}</th>`
        ).join('') + `</tr>`;

      let tableBodyHtml = '';
      if (orderedBays.length === 0) {
        tableBodyHtml = '';
      } else if (showDual && partnerGrid) {
        const aisleRow = `<tr class="rm-aisle-row">
          <th class="rm-sticky-col" style="background:#0f172a; color:#38bdf8;">통로</th>` +
          colSpecs.map(col => col.isGap
            ? `<td class="rm-gap-col"></td>`
            : `<td class="rm-aisle-bay-cell">${col.label}</td>`
          ).join('') + `</tr>`;
        tableBodyHtml = `
          <thead>${bayHeaderRow}</thead>
          <tbody>
            ${buildGridRowsHtml(mainGrid, true)}
            ${aisleRow}
            ${buildGridRowsHtml(partnerGrid, true)}
          </tbody>`;
      } else {
        tableBodyHtml = `
          <thead>${bayHeaderRow}</thead>
          <tbody>
            ${buildGridRowsHtml(mainGrid, false)}
          </tbody>`;
      }

      const titleBadge = showDual
        ? `🗺️ ${curZone} ↔ ${partnerZone} 양쪽 통로 단면도`
        : `🗺️ ${selectedFloor}-${curZone} 랙 단면도`;
      const g33Hint = (curZone === 'G33' || (showDual && partnerZone === 'G33'))
        ? `<span class="badge" style="background:rgba(245,158,11,0.14); color:#fcd34d; margin-left:0;">G33은 03열부터 시작</span>`
        : '';
      const dirHint = mapReversed ? '역방향(큰열→작은열)' : '정방향(01→)';

      const runChipsHtml = (mapRunMin > 0)
        ? (runResult.runs.length > 0
            ? `<div class="rm-run-list">` + runResult.runs.slice(0, 15).map((rn, idx) =>
                `<button type="button" class="rm-run-chip" onclick="selectEmptyRunOnMap(${idx})">🎯 ${rn.zone} ${rn.tier}단 ${String(rn.startBay).padStart(2,'0')}~${String(rn.endBay).padStart(2,'0')}열 (${rn.count}칸 일괄선택)</button>`
              ).join('') + `</div>`
            : `<div style="font-size:11.5px; color:#94a3b8; margin-bottom:8px;">현재 화면에 ${mapRunMin}칸 이상 나란히 비어 있는 연속 빈자리가 없습니다.</div>`)
        : '';

      const singleLabel = (selectedFloor === '3F')
        ? (curZone === 'G01' ? '단면 통로 (벽 앞)' : '단면 통로 (방화셔터 앞)')
        : '단면 보기';
      const dualBtnHtml = partnerZone
        ? `<button type="button" class="rm-ctrl-btn ${mapDualAisle ? 'on-teal' : ''}" onclick="toggleMapDualAisle()">↔ 맞은편 ${partnerZone} ${mapDualAisle ? '함께' : '보기'}</button>`
        : `<span style="font-size:11px; font-weight:700; color:#94a3b8; padding:4px 6px; background:#1e293b; border-radius:6px;">${singleLabel}</span>`;

      const nextMapHtml = `
        ${floorPlanHtml}
        <div class="rackmap-card">
          <div class="rm-head">
            <div class="rm-title">${titleBadge} ${g33Hint}</div>
            <span style="font-size:11px; font-weight:700; color:#94a3b8;">${orderedBays.length}${selectedFloor === '1F' ? '셀' : '열'} · ${dirHint}</span>
          </div>

          <div class="rm-controls">
            <button type="button" class="rm-ctrl-btn ${mapPutawayMode ? 'on-putaway' : ''}" onclick="toggleMapPutawayMode()">🏷️ 적치모드</button>
            <button type="button" class="rm-ctrl-btn ${mapAuditHeatmap ? 'on-heat' : ''}" onclick="toggleMapAuditHeatmap()">🔥 실사히트맵</button>
            <button type="button" class="rm-ctrl-btn ${mapGhostHunt ? 'on-ghost' : ''}" onclick="toggleMapGhostHunt()">👻 빈자리역순찰</button>
            <button type="button" class="rm-ctrl-btn ${mapStaleHunt ? 'on-stale' : ''}" onclick="toggleMapStaleHunt()">🕵️ 숨은재고색출</button>
            ${dualBtnHtml}
            <button type="button" class="rm-ctrl-btn ${mapReversed ? 'on' : ''}" onclick="toggleMapReversed()">◀▶ 반전</button>
            <button type="button" class="rm-ctrl-btn ${mapSelectMode ? 'on-blue' : ''}" onclick="toggleMapSelectMode()">☑️ 선택${mapSelectedCodes.size > 0 ? '(' + mapSelectedCodes.size + ')' : ''}</button>
          </div>

          ${mapPutawayMode ? (() => {
            const pMap = buildZonePutawayStatsMap();
            const p1 = pMap.get(curZone) || { empty: 0, lowEmpty: 0, reserved: 0 };
            const p2 = (showDual && partnerZone) ? (pMap.get(partnerZone) || { empty: 0, lowEmpty: 0, reserved: 0 }) : { empty: 0, lowEmpty: 0, reserved: 0 };
            const totEmp = p1.empty + p2.empty;
            const totLow = p1.lowEmpty + p2.lowEmpty;
            const totRes = p1.reserved + p2.reserved;
            const scLbl = (showDual && partnerZone) ? `${curZone}·${partnerZone}` : curZone;
            return `
              <div class="rm-putaway-summary">
                <div class="rm-heat-top">
                  <div class="rm-heat-stats" style="color:#6ee7b7;">
                    <span>🏷️ ${escapeHtml(scLbl)} 적치모드</span>
                    <span>빈랙 <b>${totEmp}</b> (저단★ ${totLow})</span>
                    ${totRes > 0 ? `<span style="color:#fde68a;">선점 ${totRes}</span>` : ''}
                  </div>
                  <button type="button" class="btn-hm-jump" style="background:#059669;" onclick="jumpToBestPutawayBarcodeOnMap()">⚡ 저단 빈랙 바코드</button>
                </div>
                <div style="font-size:11px; color:#d1fae5; margin-top:4px; line-height:1.35;">
                  <b>초록 빈랙 · 주황 선점랙</b> 터치 → 지게차 위에서 바로 찍는 <b>고대비 PDA 바코드</b> 표시 (재고·할당 칸은 오적치 방지 잠금)
                </div>
              </div>
            `;
          })() : mapGhostHunt ? (() => {
            const gMap = buildZoneGhostStatsMap();
            const g1 = gMap.get(curZone) || { totalEmpty: 0, patrolled: 0, todo: 0, found: 0, island: 0 };
            const g2 = (showDual && partnerZone) ? (gMap.get(partnerZone) || { totalEmpty: 0, patrolled: 0, todo: 0, found: 0, island: 0 }) : { totalEmpty: 0, patrolled: 0, todo: 0, found: 0, island: 0 };
            const totE = g1.totalEmpty + g2.totalEmpty;
            const patE = g1.patrolled + g2.patrolled;
            const todoE = g1.todo + g2.todo;
            const fndE = g1.found + g2.found;
            const islE = g1.island + g2.island;
            const pct = totE > 0 ? Math.min(100, Math.round((patE / totE) * 100)) : 100;
            const scLbl = (showDual && partnerZone) ? `${curZone}·${partnerZone}` : curZone;
            return `
              <div class="rm-ghost-summary">
                <div class="rm-heat-top">
                  <div class="rm-heat-stats" style="color:#6ee7b7;">
                    <span>👻 ${escapeHtml(scLbl)} 역순찰 ${pct}% (${patE}/${totE})</span>
                    ${islE > 0 ? `<span style="color:#dc2626;">🕳️ 이빨빈칸 ${islE}</span>` : ''}
                    ${fndE > 0 ? `<span style="color:#7c3aed;">유령발견 ${fndE}</span>` : ''}
                  </div>
                  <div style="display:flex; gap:4px; flex-wrap:wrap;">
                    <button type="button" class="rm-ctrl-btn ${mapGhostOnlyIsland ? 'on-island' : ''}" style="padding:3px 7px; font-size:10.5px;" onclick="toggleMapGhostOnlyIsland()">🕳️ 이빨빈칸만</button>
                    <button type="button" class="rm-ctrl-btn ${mapGhostQuickOk ? 'on-ghost' : ''}" style="padding:3px 7px; font-size:10.5px;" onclick="toggleMapGhostQuickOk()">⚡ 1탭확인 ${mapGhostQuickOk ? 'ON' : 'OFF'}</button>
                    <button type="button" class="btn-hm-jump" style="background:#dc2626;" onclick="jumpToNextHuntTargetOnMap('ghost')">🎯 점프</button>
                    <button type="button" class="btn-xs" style="background:#312e81; color:#fff; border-color:#312e81; padding:3px 7px; font-size:10.5px;" onclick="openGhostTraceModal('RECV')">👻 역추적표</button>
                  </div>
                </div>
                <div style="font-size:10.5px; color:#6ee7b7; margin-bottom:4px;">빨간 <b>🕳️이빨/BB샌드</b> 칸(좌우 만재·출고없음)부터 확인! 입고오류존(G02·G03 01~08)은 자동 제외됩니다.</div>
                <div class="rm-heat-track" style="background:#a7f3d0;"><div class="rm-heat-fill" style="width:${pct}%;"></div></div>
              </div>
            `;
          })() : mapStaleHunt ? (() => {
            const sMap = buildZoneStaleStatsMap();
            const r1 = sMap.get(curZone) || { total: 0, high: 0, warn: 0, idleCnt: 0, highRiskCnt: 0 };
            const r2 = (showDual && partnerZone) ? (sMap.get(partnerZone) || { total: 0, high: 0, warn: 0, idleCnt: 0, highRiskCnt: 0 }) : { total: 0, high: 0, warn: 0, idleCnt: 0, highRiskCnt: 0 };
            const totS = r1.total + r2.total;
            const hiS = r1.high + r2.high;
            const scLbl = (showDual && partnerZone) ? `${curZone}·${partnerZone}` : curZone;
            return `
              <div class="rm-stale-summary">
                <div class="rm-heat-top">
                  <div class="rm-heat-stats" style="color:#d8b4fe;">
                    <span>🕵️ ${escapeHtml(scLbl)} 숨은재고 의심 ${totS}칸</span>
                    ${hiS > 0 ? `<span style="color:#fb7185;">🔴 고위험 ${hiS}</span>` : ''}
                  </div>
                  <div style="display:flex; gap:4px;">
                    <button type="button" class="btn-xs" style="border-color:#7c3aed; color:#c084fc; background:#111827;" onclick="copyStaleHuntReport()">💬 목록복사</button>
                    <button type="button" class="btn-hm-jump" style="background:#7c3aed;" onclick="jumpToNextHuntTargetOnMap('stale')">🎯 의심점프</button>
                  </div>
                </div>
                <div style="display:flex; gap:4px; flex-wrap:wrap; margin-top:4px;">
                  <button type="button" class="rm-ctrl-btn ${mapStaleSub === 'ALL' ? 'on-stale' : ''}" style="padding:3px 7px; font-size:10.5px;" onclick="setMapStaleSub('ALL')">전체 의심</button>
                  <button type="button" class="rm-ctrl-btn ${mapStaleSub === 'IDLE30' ? 'on-stale' : ''}" style="padding:3px 7px; font-size:10.5px;" onclick="setMapStaleSub('IDLE30')">🕸️ 30일+ 무변동</button>
                  <button type="button" class="rm-ctrl-btn ${mapStaleSub === 'IDLE60' ? 'on-stale' : ''}" style="padding:3px 7px; font-size:10.5px;" onclick="setMapStaleSub('IDLE60')">🕸️ 60일+·이력X</button>
                  <button type="button" class="rm-ctrl-btn ${mapStaleSub === 'HIGH_RISK' ? 'on-stale' : ''}" style="padding:3px 7px; font-size:10.5px;" onclick="setMapStaleSub('HIGH_RISK')">🏗️ 고단(4~7) BB·소량</button>
                </div>
              </div>
            `;
          })() : mapAuditHeatmap ? (() => {
            const zMap = buildZoneAuditStatsMap();
            const s1 = zMap.get(curZone) || { target: 0, done: 0, todo: 0, diff: 0, match: 0 };
            const s2 = (showDual && partnerZone) ? (zMap.get(partnerZone) || { target: 0, done: 0, todo: 0, diff: 0, match: 0 }) : { target: 0, done: 0, todo: 0, diff: 0, match: 0 };
            const tTot = s1.target + s2.target;
            const dTot = s1.done + s2.done;
            const todoTot = s1.todo + s2.todo;
            const diffTot = s1.diff + s2.diff;
            const pct = tTot > 0 ? Math.min(100, Math.round((dTot / tTot) * 100)) : 100;
            const scopeLbl = (showDual && partnerZone) ? `${curZone}·${partnerZone}` : curZone;
            return `
              <div class="rm-heat-summary">
                <div class="rm-heat-top">
                  <div class="rm-heat-stats">
                    <span>🔥 ${escapeHtml(scopeLbl)} 실사 ${pct}% (${dTot}/${tTot})</span>
                    <span style="color:#ea580c;">🟠 미조사 ${todoTot}</span>
                    ${diffTot > 0 ? `<span style="color:#dc2626;">🔴 오차 ${diffTot}</span>` : ''}
                  </div>
                  <button type="button" class="btn-hm-jump" onclick="jumpToNextUnauditedOnMap()">🎯 미조사 점프</button>
                </div>
                <div class="rm-heat-track"><div class="rm-heat-fill" style="width:${pct}%;"></div></div>
              </div>
            `;
          })() : `
            <div class="rm-run-bar">
              <span>🎯 연속 빈자리:</span>
              <button type="button" class="rm-ctrl-btn ${mapRunMin === 2 ? 'on-teal' : ''}" onclick="setMapRunMin(2)">2칸+</button>
              <button type="button" class="rm-ctrl-btn ${mapRunMin === 3 ? 'on-teal' : ''}" onclick="setMapRunMin(3)">3칸+</button>
              <button type="button" class="rm-ctrl-btn ${mapRunMin === 4 ? 'on-teal' : ''}" onclick="setMapRunMin(4)">4칸+</button>
              ${mapRunMin > 0 ? `<button type="button" class="rm-ctrl-btn" onclick="setMapRunMin(0)">끄기</button>` : ''}
            </div>
            ${runChipsHtml}
          `}

          <div class="rm-legend">
            ${mapPutawayMode ? `
              <span><span class="rm-leg-dot" style="background:#10b981; box-shadow:0 0 0 1.5px #fde047;"></span>빈랙 저단★(01~02단)</span>
              <span><span class="rm-leg-dot" style="background:#059669;"></span>빈랙(3단+)</span>
              <span><span class="rm-leg-dot" style="background:#d97706;"></span>선점중(바코드 즉시)</span>
              <span><span class="rm-leg-dot" style="background:#a78bfa;"></span>🅿️ 오류존(제외)</span>
              <span><span class="rm-leg-dot" style="background:#334155; opacity:0.6;"></span>재고/할당(잠금)</span>
            ` : mapGhostHunt ? `
              <span><span class="rm-leg-dot" style="background:#991b1b;"></span>🔥 2회+ 회피빈칸(초고확률)</span>
              <span><span class="rm-leg-dot" style="background:#dc2626;"></span>🕳️ 이빨/BB샌드/공백시간</span>
              <span><span class="rm-leg-dot" style="background:#059669;"></span>일반 미확인 빈자리</span>
              <span><span class="rm-leg-dot" style="background:#a78bfa;"></span>🅿️ 입고오류존(제외)</span>
              <span><span class="rm-leg-dot" style="background:#7c3aed;"></span>👻 유령재고 발견</span>
              <span><span class="rm-leg-dot" style="background:#86efac; opacity:0.5;"></span>실제 비어있음✓</span>
              <span><span class="rm-leg-dot" style="background:#cbd5e1; opacity:0.4;"></span>재고/할당(흐림)</span>
            ` : mapStaleHunt ? `
              <span><span class="rm-leg-dot" style="background:#be123c;"></span>고위험(60일+·이력X·고단BB)</span>
              <span><span class="rm-leg-dot" style="background:#7c3aed;"></span>주의(30일+·고단소량≤3B)</span>
              <span><span class="rm-leg-dot" style="background:#cbd5e1; opacity:0.4;"></span>정상 활성 랙(흐림)</span>
            ` : mapAuditHeatmap ? `
              <span><span class="rm-leg-dot" style="background:#ea580c;"></span>미조사(강조)</span>
              <span><span class="rm-leg-dot" style="background:#dc2626;"></span>오차·2차대기(강조)</span>
              <span><span class="rm-leg-dot" style="background:#86efac; opacity:0.55;"></span>실사완료(흐림)</span>
              <span><span class="rm-leg-dot" style="background:#cbd5e1; opacity:0.45;"></span>빈자리(흐림)</span>
            ` : `
              <span><span class="rm-leg-dot" style="background:#22c55e;"></span>빈자리</span>
              <span><span class="rm-leg-dot" style="background:#38bdf8;"></span>재고</span>
              <span><span class="rm-leg-dot" style="background:#f97316;"></span>할당</span>
              <span><span class="rm-leg-dot" style="background:#f59e0b;"></span>선점</span>
              <span><span class="rm-leg-dot" style="background:#ef4444;"></span>보류·오차·임박</span>
            `}
          </div>

          ${orderedBays.length > 0
            ? `<div class="rm-grid-scroll" id="rmGridScroll"><table class="rm-table">${tableBodyHtml}</table></div>`
            : `<div style="text-align:center; padding:26px; font-size:13px; color:#94a3b8;">${curZone} 구역에 등록된 로케이션 데이터가 없습니다.</div>`}
        </div>
      `;

      // 화면 내용이 완전히 동일하면 DOM을 재생성하지 않아 스크롤·터치 끊김 원천 차단
      if (container._lastMapHtml === nextMapHtml && lastRenderedMapKey === curMapKey) {
        bindMapScrollTrackers(curMapKey);
        return;
      }

      const targetGridScroll = (curMapKey === lastRenderedMapKey)
        ? prevGridScroll
        : (mapGridScrollByKey[curMapKey] || 0);
      const targetRunScroll = (curMapKey === lastRenderedMapKey) ? prevRunScroll : 0;

      container.innerHTML = nextMapHtml;
      container._lastMapHtml = nextMapHtml;
      lastRenderedMapKey = curMapKey;

      const restoreScrollNow = () => {
        const fpEl = document.getElementById('floorPlanScroll');
        if (fpEl && prevFpScroll > 0) fpEl.scrollLeft = prevFpScroll;
        const gridEl = document.getElementById('rmGridScroll');
        if (gridEl && targetGridScroll > 0) gridEl.scrollLeft = targetGridScroll;
        const runEl = container.querySelector('.rm-run-list');
        if (runEl && targetRunScroll > 0) runEl.scrollLeft = targetRunScroll;
        if (prevWinY > 0 && Math.abs((window.scrollY || 0) - prevWinY) > 4) {
          window.scrollTo(0, prevWinY);
        }
      };

      restoreScrollNow();
      requestAnimationFrame(restoreScrollNow);
      bindMapScrollTrackers(curMapKey);
    }

    function onMapCellClick(locCode) {
      const code = String(locCode || '').trim().toUpperCase();
      if (!code) return;
      if (mapSelectMode) {
        if (mapSelectedCodes.has(code)) mapSelectedCodes.delete(code);
        else mapSelectedCodes.add(code);
        render2DRackMap();
        updateSelectionUI();
        return;
      }
      if (mapPutawayMode) {
        openLocBarcodeModal(code);
        return;
      }
      if (mapGhostHunt && mapGhostQuickOk) {
        const sysInfo = auditSysByLocMap.get(code);
        const hasStock = !!(sysInfo && (Number(sysInfo.totalQty) || 0) > 0);
        const aInfo = auditStateByLocMap.get(code);
        if (!hasStock && !wmsAllocByLocMap.has(code) && (!aInfo || aInfo.state === 'TODO')) {
          quickConfirmEmptyOnGhostMap(code);
          return;
        }
      }
      openAuditModalForCode(code);
    }

    function selectEmptyRunOnMap(runIdx) {
      const run = (window._lastMapEmptyRuns || [])[runIdx];
      if (!run || !Array.isArray(run.codes)) return;
      mapSelectMode = true;
      run.codes.forEach(c => mapSelectedCodes.add(c));
      render2DRackMap();
      updateSelectionUI();

      const firstCode = run.codes[0];
      const cellEl = document.querySelector(`.rm-cell[data-loc="${firstCode}"]`);
      if (cellEl && typeof cellEl.scrollIntoView === 'function') {
        cellEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
      }
      showToast(`🎯 ${run.zone} ${run.tier}단 ${run.count}칸 선택됨 (하단에서 선점·복사 가능)`);
    }

    function timeAgo(ts) {
      if (!ts) return '';
      const diffMin = Math.floor((Date.now() - ts) / 60000);
      if (diffMin < 1) return '방금 전';
      if (diffMin < 60) return `${diffMin}분 전`;
      const diffHr = Math.floor(diffMin / 60);
      if (diffHr < 24) return `${diffHr}시간 전`;
      return `${Math.floor(diffHr / 24)}일 전`;
    }

    // ================= v27.2: 전체화면(Fullscreen API) & PWA 앱 설치 =================
    let deferredInstallPrompt = null;

    function isStandalonePwa() {
      return (window.matchMedia && (
        window.matchMedia('(display-mode: standalone)').matches ||
        window.matchMedia('(display-mode: fullscreen)').matches
      )) || (window.navigator && window.navigator.standalone === true);
    }

    function isCurrentlyFullscreen() {
      return !!(document.fullscreenElement || document.webkitFullscreenElement);
    }

    function syncFullscreenBtnUI() {
      const btn = document.getElementById('btnFullscreenToggle');
      if (!btn) return;
      const on = isCurrentlyFullscreen();
      btn.classList.toggle('on', on);
      btn.textContent = on ? '🗗' : '⛶';
      btn.title = on ? '전체화면 종료' : '전체화면 전환 (주소창 숨기기)';
    }

    async function toggleFullscreenMode() {
      try {
        if (isCurrentlyFullscreen()) {
          if (document.exitFullscreen) await document.exitFullscreen();
          else if (document.webkitExitFullscreen) await document.webkitExitFullscreen();
          syncFullscreenBtnUI();
          showToast('전체화면이 해제되었습니다.');
          return;
        }
        const el = document.documentElement;
        if (el.requestFullscreen) {
          await el.requestFullscreen({ navigationUI: 'hide' });
        } else if (el.webkitRequestFullscreen) {
          await el.webkitRequestFullscreen();
        } else {
          showToast('이 브라우저는 홈 화면에 추가(PWA)로 전체화면을 사용해 주세요.');
          return;
        }
        syncFullscreenBtnUI();
        showToast('⛶ 전체화면 모드 ON (주소창 숨김)');
      } catch (e) {
        showToast('크롬 메뉴(⋮) → [홈 화면에 추가 / 앱 설치]로 전체화면 실행이 가능합니다.');
      }
    }

    const APP_BUILD_ID = '2026-12-23-v42.2-alloc-hold-sep';
    let pwaSwReg = null;
    let pwaWaitingWorker = null;
    let pwaRemoteBuildId = '';
    let pwaLastUpdateCheckTs = 0;
    let pwaUpdateDismissedFor = '';

    function extractShortVerLabel(buildStr) {
      const m = String(buildStr || '').match(/\b(v\d+(?:\.\d+)*)\b/i);
      return m ? m[1] : '최신';
    }

    function showPwaUpdateBanner(remoteBuild) {
      const targetKey = remoteBuild || 'SW_NEW';
      if (pwaUpdateDismissedFor === targetKey) return;
      pwaRemoteBuildId = remoteBuild || pwaRemoteBuildId;
      const bar = document.getElementById('pwaUpdateBar');
      const txt = document.getElementById('pwaUpdateText');
      if (!bar || !txt) return;
      const curVer = extractShortVerLabel(APP_BUILD_ID);
      const newVer = remoteBuild ? extractShortVerLabel(remoteBuild) : '최신';
      txt.textContent = (newVer && newVer !== curVer)
        ? `🆕 새 버전(${curVer} → ${newVer}) 배포됨`
        : '🆕 새 버전 업데이트가 준비되었습니다';
      bar.classList.add('show');
    }

    function dismissPwaUpdateBar() {
      pwaUpdateDismissedFor = pwaRemoteBuildId || 'SW_NEW';
      const bar = document.getElementById('pwaUpdateBar');
      if (bar) bar.classList.remove('show');
    }

    async function checkRemoteAppUpdate(forceNow) {
      if (!window.isSecureContext || navigator.onLine === false) return;
      const now = Date.now();
      if (!forceNow && (now - pwaLastUpdateCheckTs) < 60000) return;
      pwaLastUpdateCheckTs = now;

      // 1) 서비스 워커 업데이트 체크
      if (pwaSwReg && typeof pwaSwReg.update === 'function') {
        try { await pwaSwReg.update(); } catch (e) {}
        if (pwaSwReg.waiting) {
          pwaWaitingWorker = pwaSwReg.waiting;
          showPwaUpdateBanner(pwaRemoteBuildId || '');
        }
      }

      // 2) index.html Build 태그 직접 비교 (sw.js를 안 건드리고 index.html만 교체해도 즉시 감지!)
      try {
        const res = await fetch(`./index.html?vchk=${now}`, { cache: 'no-store' });
        if (!res || !res.ok) return;
        const text = await res.text();
        const m = text.slice(0, 3000).match(/<!--\s*Build:\s*([^\s>]+)\s*-->/i);
        if (m && m[1] && m[1] !== APP_BUILD_ID) {
          showPwaUpdateBanner(m[1]);
        }
      } catch (e) {}
    }

    async function applyPwaUpdateNow() {
      const btn = document.getElementById('btnApplyPwaUpdate');
      if (btn) {
        btn.disabled = true;
        btn.textContent = '적용 중...';
      }
      if (syncQueue && syncQueue.length > 0) {
        persistQueue();
      }
      try {
        if (pwaWaitingWorker) {
          pwaWaitingWorker.postMessage({ type: 'SKIP_WAITING' });
        } else if (pwaSwReg && pwaSwReg.waiting) {
          pwaSwReg.waiting.postMessage({ type: 'SKIP_WAITING' });
        }
      } catch (e) {}

      try {
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map(k => caches.delete(k)));
        }
      } catch (e) {}

      setTimeout(() => {
        try {
          const u = new URL(window.location.href);
          u.searchParams.set('u', String(Date.now()));
          window.location.replace(u.toString());
        } catch (e) {
          window.location.reload();
        }
      }, 280);
    }

    function initFullscreenAndPwa() {
      document.addEventListener('fullscreenchange', syncFullscreenBtnUI);
      document.addEventListener('webkitfullscreenchange', syncFullscreenBtnUI);
      syncFullscreenBtnUI();

      // URL에 임시 캐시버스트 파라미터(?u=...)가 남아 있으면 주소창 깔끔하게 정리
      try {
        const curU = new URL(window.location.href);
        if (curU.searchParams.has('u')) {
          curU.searchParams.delete('u');
          window.history.replaceState({}, '', curU.pathname + curU.search + curU.hash);
        }
      } catch (e) {}

      // 서비스 워커 등록 및 자동 업데이트 감지
      if ('serviceWorker' in navigator && window.isSecureContext) {
        navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
          pwaSwReg = reg;
          if (reg.waiting && navigator.serviceWorker.controller) {
            pwaWaitingWorker = reg.waiting;
            showPwaUpdateBanner('');
          }
          reg.addEventListener('updatefound', () => {
            const newW = reg.installing;
            if (!newW) return;
            newW.addEventListener('statechange', () => {
              if (newW.state === 'installed' && navigator.serviceWorker.controller) {
                pwaWaitingWorker = newW;
                showPwaUpdateBanner('');
              }
            });
          });
        }).catch(() => {});
      }

      // 초기 4초 후 1회, 이후 5분마다, 백그라운드 복귀 시 새 버전 자동 감지
      setTimeout(() => checkRemoteAppUpdate(true), 4000);
      setInterval(() => {
        if (!document.hidden) checkRemoteAppUpdate(false);
      }, 300000);
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) checkRemoteAppUpdate(false);
      });

      window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredInstallPrompt = e;
        if (!isStandalonePwa() && sessionStorage.getItem('pwa_bar_dismissed') !== '1') {
          const bar = document.getElementById('pwaInstallBar');
          if (bar) bar.classList.add('show');
        }
      });

      window.addEventListener('appinstalled', () => {
        deferredInstallPrompt = null;
        const bar = document.getElementById('pwaInstallBar');
        if (bar) bar.classList.remove('show');
        showToast('✅ 전체화면 앱 설치 완료! 홈 화면 아이콘으로 실행하세요.');
      });
    }

    async function triggerPwaInstall() {
      if (!deferredInstallPrompt) {
        showToast('크롬 우측 상단 ⋮ → [홈 화면에 추가] → [설치]를 눌러주세요.');
        return;
      }
      try {
        deferredInstallPrompt.prompt();
        const choice = await deferredInstallPrompt.userChoice;
        if (choice && choice.outcome === 'accepted') {
          const bar = document.getElementById('pwaInstallBar');
          if (bar) bar.classList.remove('show');
        }
      } catch (e) {}
      deferredInstallPrompt = null;
    }

    function dismissPwaInstallBar() {
      try { sessionStorage.setItem('pwa_bar_dismissed', '1'); } catch (e) {}
      const bar = document.getElementById('pwaInstallBar');
      if (bar) bar.classList.remove('show');
    }

