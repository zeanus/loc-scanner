// Module 06: PDA Shell Controller, Triple-Target GitHub Deploy & PC Remote Ops (v41.6-20261219)
    // ================= v40.0 Style B Industrial PDA Shell Controller =================
    let v40ActiveTab = 'INV'; // 'INV' | 'MAP' | 'INBOUND' | 'FORENSIC'

    function syncV40BottomNav() {
      document.querySelectorAll('#v40BottomNav .v40-nav-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.v40tab === v40ActiveTab);
      });
      document.body.classList.toggle('v40-tab-map', v40ActiveTab === 'MAP');
    }

    function switchV40Tab(tab) {
      const target = String(tab || 'INV').toUpperCase();
      const ibM = document.getElementById('inboundModal');
      const gtM = document.getElementById('ghostTraceModal');

      if (target !== 'INBOUND' && ibM && ibM.classList.contains('open')) {
        stopInboundScanner();
        stopInboundAutoSync();
        ibM.classList.remove('open');
      }
      if (target !== 'FORENSIC' && gtM && gtM.classList.contains('open')) {
        gtM.classList.remove('open');
      }

      v40ActiveTab = target;
      syncV40BottomNav();

      if (target === 'INV') {
        if (viewMode === 'map') setViewMode('list');
        if (!hasAnyOpenModal()) isModalOpen = false;
      } else if (target === 'MAP') {
        if (viewMode !== 'map') setViewMode('map');
        if (!hasAnyOpenModal()) isModalOpen = false;
        window.scrollTo({ top: 0, behavior: 'instant' });
      } else if (target === 'INBOUND') {
        openInboundModal();
      } else if (target === 'FORENSIC') {
        openGhostTraceModal();
      }
    }

    function onV40ScanFabClick() {
      if (v40ActiveTab === 'INBOUND' || v40ActiveTab === 'FORENSIC') {
        switchV40Tab('INV');
      }
      toggleCameraDrawer();
    }

    function openFilterSheet(focusSection) {
      isModalOpen = true;
      zonePanelOpen = true;
      const bodyEl = document.getElementById('zonePanelBody');
      if (bodyEl) bodyEl.classList.remove('collapsed');
      renderZonePanel();
      renderTierFilterBar();
      const m = document.getElementById('filterSheetModal');
      if (m) m.classList.add('open');
      if (focusSection === 'zone') {
        const zEl = document.getElementById('v40FilterSecZone');
        if (zEl) setTimeout(() => zEl.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
      } else if (focusSection === 'tier') {
        const tEl = document.getElementById('v40FilterSecTier');
        if (tEl) setTimeout(() => tEl.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
      }
    }

    function closeFilterSheet() {
      const m = document.getElementById('filterSheetModal');
      if (m) m.classList.remove('open');
      if (!hasAnyOpenModal()) {
        setTimeout(() => { if (!hasAnyOpenModal()) isModalOpen = false; }, 200);
      }
    }

    function openMoreToolsSheet() {
      isModalOpen = true;
      renderPcSyncBadge();
      const m = document.getElementById('moreToolsSheetModal');
      if (m) m.classList.add('open');
    }

    function closeMoreToolsSheet() {
      const m = document.getElementById('moreToolsSheetModal');
      if (m) m.classList.remove('open');
      if (!hasAnyOpenModal()) {
        setTimeout(() => { if (!hasAnyOpenModal()) isModalOpen = false; }, 200);
      }
    }

    function openTeamBoardFromMore() {
      switchV40Tab('INV');
      const card = document.getElementById('teamBoardCard');
      if (card) card.classList.remove('v40-empty-hidden');
      const addBox = document.getElementById('teamNoteAddBox');
      if (addBox) addBox.style.display = 'block';
      const body = document.getElementById('teamBoardBody');
      if (body) body.style.display = 'block';
      const inp = document.getElementById('teamNoteInput');
      if (inp) setTimeout(() => inp.focus(), 60);
    }

    function resetAllV40Filters() {
      selectedZones.clear();
      selectedTiers.clear();
      statusFilter = 'ALL';
      document.querySelectorAll('#unifiedFilterSeg .f-chip-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.st === 'ALL');
      });
      syncStatBoxHighlight();
      renderTierFilterBar();
      renderZonePanel();
      renderList();
      syncV40FilterPills();
    }

    function syncV40FilterPills() {
      const pZ = document.getElementById('v40PillZone');
      const pS = document.getElementById('v40PillStatus');
      const pT = document.getElementById('v40PillTier');
      const pR = document.getElementById('v40PillReset');

      if (pZ) {
        const zCnt = selectedZones.size;
        const zArr = Array.from(selectedZones).sort(compareZoneCodes);
        const zLbl = zCnt === 0 ? '구역: 전체' : (zCnt <= 2 ? `구역: ${zArr.join(',')}` : `구역: ${zArr[0]} 외 ${zCnt - 1}`);
        pZ.innerHTML = `<span>${escapeHtml(zLbl)}</span><span class="caret">▾</span>`;
        pZ.classList.toggle('active', zCnt > 0);
      }
      if (pS) {
        const stLabels = {
          ALL: '전체', 빈자리: '빈자리', 재고있음: '재고', 할당: '할당',
          HOLD: '보류·이상', EXPIRING: '유통임박', 선점중: '선점중',
          TODO: '미조사', DIFF: '오차·추가', RECHECK: '2차대기', MATCH: '일치'
        };
        const sLbl = stLabels[statusFilter] || statusFilter;
        pS.innerHTML = `<span>상태: ${escapeHtml(sLbl)}</span><span class="caret">▾</span>`;
        pS.classList.toggle('active', statusFilter !== 'ALL');
      }
      if (pT) {
        const tCnt = selectedTiers.size;
        const tArr = Array.from(selectedTiers).sort();
        const tLbl = tCnt === 0 ? '단수: 전체' : (tCnt <= 2 ? `단수: ${tArr.join(',')}단` : `단수: ${tCnt}개`);
        pT.innerHTML = `<span>${escapeHtml(tLbl)}</span><span class="caret">▾</span>`;
        pT.classList.toggle('active', tCnt > 0);
      }
      if (pR) {
        const hasAny = (selectedZones.size > 0 || statusFilter !== 'ALL' || selectedTiers.size > 0);
        pR.style.display = hasAny ? 'inline-flex' : 'none';
      }
    }

    function syncV40HeaderLed() {
      const led = document.getElementById('v40SyncLed');
      const txt = document.getElementById('v40SyncLedTxt');
      if (!led || !txt) return;
      if (!pcSyncMeta || (!pcSyncMeta.syncMs && !pcSyncMeta.syncStr)) {
        led.className = 'v40-sync-led';
        txt.textContent = '대기';
        return;
      }
      const syncMs = pcSyncMeta.syncMs || parsePcDtToMs(pcSyncMeta.syncStr);
      const hhmm = formatShortHHMM(pcSyncMeta.syncStr, syncMs);
      const diffMin = syncMs > 0 ? Math.max(0, Math.floor((Date.now() - syncMs) / 60000)) : 0;
      if (diffMin >= PC_SYNC_DANGER_MIN) {
        led.className = 'v40-sync-led st-danger';
        txt.textContent = `${diffMin}m 지연`;
      } else if (diffMin >= PC_SYNC_WARN_MIN) {
        led.className = 'v40-sync-led st-warn';
        txt.textContent = hhmm || '지연';
      } else {
        led.className = 'v40-sync-led st-ok';
        txt.textContent = hhmm || 'OK';
      }
    }

    function syncV40NavBadges() {
      try {
        const ibB = document.getElementById('v40NavInboundBadge');
        if (ibB) {
          const dockPlts = typeof getDockRecvPallets === 'function' ? getDockRecvPallets().length : 0;
          const lotAnoms = typeof computeRackLotAuditAnomalies === 'function' ? computeRackLotAuditAnomalies().length : 0;
          const tot = dockPlts + lotAnoms;
          ibB.textContent = tot > 99 ? '99+' : String(tot);
          ibB.classList.toggle('show', tot > 0);
        }
        const fnB = document.getElementById('v40NavForensicBadge');
        if (fnB) {
          const cnt = ghostTraceData ? (Number(ghostTraceData.highSkipCount) || Number(ghostTraceData.recvCount) || 0) : Object.keys(wmsIslandEmptiesMap || {}).length;
          fnB.textContent = cnt > 99 ? '99+' : String(cnt);
          fnB.classList.toggle('show', cnt > 0);
        }
      } catch (e) {}
    }

    // Hook existing functions cleanly for v40 shell sync
    const _v40OrigRenderPcSyncBadge = renderPcSyncBadge;
    renderPcSyncBadge = function() {
      _v40OrigRenderPcSyncBadge();
      syncV40HeaderLed();
    };

    const _v40OrigSyncCameraHeaderBtn = syncCameraHeaderBtn;
    syncCameraHeaderBtn = function() {
      _v40OrigSyncCameraHeaderBtn();
      const fab = document.getElementById('v40NavScanBtn');
      const txt = document.getElementById('v40NavScanTxt');
      if (fab) fab.classList.toggle('scanning', isCameraDrawerOpen && isScanning);
      if (txt) txt.textContent = isCameraDrawerOpen ? (isScanning ? '스캔중지' : '닫기') : '스캔';
    };

    const _v40OrigRenderZonePanel = renderZonePanel;
    renderZonePanel = function() {
      _v40OrigRenderZonePanel();
      syncV40FilterPills();
    };

    const _v40OrigRenderTierFilterBar = renderTierFilterBar;
    renderTierFilterBar = function() {
      _v40OrigRenderTierFilterBar();
      syncV40FilterPills();
    };

    const _v40OrigSetStatusFilter = setStatusFilter;
    setStatusFilter = function(st) {
      _v40OrigSetStatusFilter(st);
      syncV40FilterPills();
    };

    const _v40OrigSetViewMode = setViewMode;
    setViewMode = function(mode) {
      _v40OrigSetViewMode(mode);
      if (v40ActiveTab === 'INV' || v40ActiveTab === 'MAP') {
        v40ActiveTab = (mode === 'map') ? 'MAP' : 'INV';
        syncV40BottomNav();
      }
    };

    const _v40OrigOpenInboundModal = openInboundModal;
    openInboundModal = function() {
      const gtM = document.getElementById('ghostTraceModal');
      if (gtM && gtM.classList.contains('open')) gtM.classList.remove('open');
      v40ActiveTab = 'INBOUND';
      syncV40BottomNav();
      _v40OrigOpenInboundModal();
    };

    const _v40OrigCloseInboundModal = closeInboundModal;
    closeInboundModal = function() {
      _v40OrigCloseInboundModal();
      if (v40ActiveTab === 'INBOUND') {
        v40ActiveTab = (viewMode === 'map') ? 'MAP' : 'INV';
        syncV40BottomNav();
      }
    };

    const _v40OrigOpenGhostTraceModal = openGhostTraceModal;
    openGhostTraceModal = function(initTab) {
      const ibM = document.getElementById('inboundModal');
      if (ibM && ibM.classList.contains('open')) {
        stopInboundScanner();
        stopInboundAutoSync();
        ibM.classList.remove('open');
      }
      v40ActiveTab = 'FORENSIC';
      syncV40BottomNav();
      _v40OrigOpenGhostTraceModal(initTab);
    };

    const _v40OrigCloseGhostTraceModal = closeGhostTraceModal;
    closeGhostTraceModal = function() {
      _v40OrigCloseGhostTraceModal();
      if (v40ActiveTab === 'FORENSIC') {
        v40ActiveTab = (viewMode === 'map') ? 'MAP' : 'INV';
        syncV40BottomNav();
      }
    };

    const _v40OrigUpdateInboundMainBadge = updateInboundMainBadge;
    updateInboundMainBadge = function() {
      _v40OrigUpdateInboundMainBadge();
      syncV40NavBadges();
    };

    const _v40OrigRenderTeamBoard = renderTeamBoard;
    renderTeamBoard = function() {
      _v40OrigRenderTeamBoard();
      const card = document.getElementById('teamBoardCard');
      if (card) {
        const activeCnt = (teamNotesList || []).filter(n => !n.done && (typeof isSuspectChannelNote !== 'function' || !isSuspectChannelNote(n))).length;
        const addOpen = document.getElementById('teamNoteAddBox') && document.getElementById('teamNoteAddBox').style.display !== 'none';
        card.classList.toggle('v40-empty-hidden', activeCnt === 0 && !addOpen);
      }
    };

    const _v40OrigHasAnyOpenModal = hasAnyOpenModal;
    hasAnyOpenModal = function() {
      if (_v40OrigHasAnyOpenModal()) return true;
      return ['filterSheetModal', 'moreToolsSheetModal', 'suspectDispatchModal', 'suspectCompleteModal', 'locBarcodeModal'].some(id => {
        const el = document.getElementById(id);
        return !!(el && el.classList.contains('open'));
      });
    };

    window.addEventListener('DOMContentLoaded', function() {
      syncV40FilterPills();
      syncV40HeaderLed();
      syncV40NavBadges();
      syncV40BottomNav();
    });

    // ================= v40.1 Modal Phase-2 Controller (#auditModal & #inboundItemModal) =================
    let v40IbItemSubTab = 'PALLET'; // 'PALLET' | 'ISSUE' | 'PDA'

    function setIbItemSubTab(tab) {
      const target = (tab === 'ISSUE' || tab === 'PDA') ? tab : 'PALLET';
      v40IbItemSubTab = target;
      document.querySelectorAll('#ibItemSubTabs .v40-ib-subtab').forEach(b => {
        b.classList.toggle('active', b.dataset.ibsub === target);
      });
      ['PALLET', 'ISSUE', 'PDA'].forEach(k => {
        const pane = document.getElementById('ibSubPane_' + k);
        if (pane) pane.classList.toggle('active', k === target);
      });
      const bodyEl = document.getElementById('ibItemScrollBody');
      if (bodyEl) bodyEl.scrollTop = 0;
    }

    function toggleIbSpecFields(forceOpen) {
      const box = document.getElementById('v40IbSpecFields');
      const lbl = document.getElementById('v40IbSpecToggleLbl');
      if (!box) return;
      const shouldOpen = (typeof forceOpen === 'boolean') ? forceOpen : box.classList.contains('collapsed');
      box.classList.toggle('collapsed', !shouldOpen);
      if (lbl) lbl.textContent = shouldOpen ? '접기 ▲' : '편집 ▾';
    }

    function syncV40IbSpecSummary() {
      const skuId = String((document.getElementById('ibEditSkuId') || {}).value || '').trim().toUpperCase();
      const skuNm = String((document.getElementById('ibEditSkuName') || {}).value || '').trim();
      const pack = Math.max(1, Number((document.getElementById('ibEditPack') || {}).value) || 1);
      const asn = Math.max(0, Number((document.getElementById('ibEditAsnQty') || {}).value) || 0);
      const hEl = document.getElementById('v40IbSpecHeadline');
      const mEl = document.getElementById('v40IbSpecMeta');
      if (hEl) hEl.textContent = skuId ? `[${skuId}] ${skuNm || '상품명 미입력'}` : (skuNm || '신규 미등록 품목 입력');
      if (mEl) mEl.textContent = `입수 ${pack.toLocaleString()}EA · ASN ${asn > 0 ? asn.toLocaleString() + 'EA' : '미등록(0)'}`;
    }

    function syncV40IbSubTabBadges() {
      const cPlt = document.getElementById('v40IbSubCntPlt');
      const cIss = document.getElementById('v40IbSubCntIss');
      const cPda = document.getElementById('v40IbSubCntPda');
      const nudge = document.getElementById('v40IbPdaNudge');
      const nudgeTxt = document.getElementById('v40IbPdaNudgeTxt');

      const pltCnt = Array.isArray(ibEditPallets) ? ibEditPallets.length : 0;
      if (cPlt) {
        cPlt.textContent = String(pltCnt);
        cPlt.className = pltCnt > 0 ? 'v40-sub-cnt ok' : 'v40-sub-cnt';
      }

      const issCnt = (ibEditIssues instanceof Set)
        ? Array.from(ibEditIssues).filter(x => x && x !== '정상').length
        : 0;
      const phoCnt = Array.isArray(ibEditPhotos) ? ibEditPhotos.length : 0;
      if (cIss) {
        cIss.textContent = issCnt > 0 ? `!${issCnt}` : String(phoCnt);
        cIss.className = issCnt > 0 ? 'v40-sub-cnt alert' : (phoCnt > 0 ? 'v40-sub-cnt ok' : 'v40-sub-cnt');
      }

      const auditBox = document.getElementById('ibPdaAuditBox');
      let pdaWarnCnt = 0;
      let isHighSev = false;
      if (auditBox && auditBox.style.display !== 'none') {
        pdaWarnCnt = auditBox.querySelectorAll('.ib-audit-row').length;
        isHighSev = auditBox.classList.contains('sev-high');
      }
      if (cPda) {
        cPda.textContent = String(pdaWarnCnt);
        cPda.className = isHighSev ? 'v40-sub-cnt alert' : (pdaWarnCnt > 0 ? 'v40-sub-cnt ok' : 'v40-sub-cnt');
      }
      if (nudge && nudgeTxt) {
        if (pdaWarnCnt > 0) {
          nudge.classList.add('show');
          nudgeTxt.textContent = isHighSev
            ? `🚨 PDA 자동 감사 주의 ${pdaWarnCnt}건 (수량·날짜·LOT 확인)`
            : `⚠️ PDA 자동 감사 참고 ${pdaWarnCnt}건`;
        } else {
          nudge.classList.remove('show');
        }
      }
    }

    const _v401OrigOpenInboundItemModal = openInboundItemModal;
    openInboundItemModal = function(itemId, prefillLot, prefillExp) {
      _v401OrigOpenInboundItemModal(itemId, prefillLot, prefillExp);
      setIbItemSubTab('PALLET');
      syncV40IbSpecSummary();
      const skuNow = String((document.getElementById('ibEditSkuId') || {}).value || '').trim();
      toggleIbSpecFields(!skuNow); // 기존 품목은 기본 정보 접어서 파렛트 입력창 즉시 노출, 신규 미등록은 펼침
      syncV40IbSubTabBadges();
      const bodyEl = document.getElementById('ibItemScrollBody');
      if (bodyEl) bodyEl.scrollTop = 0;
    };

    const _v401OrigRefreshInboundItemLiveUI = refreshInboundItemLiveUI;
    refreshInboundItemLiveUI = function() {
      _v401OrigRefreshInboundItemLiveUI();
      syncV40IbSpecSummary();
      syncV40IbSubTabBadges();
    };

    const _v401OrigSyncIbIssueChipsUI = syncIbIssueChipsUI;
    syncIbIssueChipsUI = function() {
      _v401OrigSyncIbIssueChipsUI();
      syncV40IbSubTabBadges();
    };

    const _v401OrigRenderIbPhotosGrid = renderIbPhotosGrid;
    renderIbPhotosGrid = function() {
      _v401OrigRenderIbPhotosGrid();
      syncV40IbSubTabBadges();
    };

    const _v401OrigOpenAuditModalForCode = openAuditModalForCode;
    openAuditModalForCode = function(rawCode) {
      _v401OrigOpenAuditModalForCode(rawCode);
      const bodyEl = document.getElementById('auditModalScrollBody');
      if (bodyEl) bodyEl.scrollTop = 0;
    };

    // ================= v40.5 Triple-Target One-Click GitHub Deploy (WEB PWA + Private PC + GAS clasp) =================
    const GH_DEPLOY_CFG_KEY = 'wms_gh_deploy_cfg_v1';
    const GH_PC_DEPLOY_CFG_KEY = 'wms_gh_pc_deploy_cfg_v1';
    let ghDeployTarget = 'WEB'; // 'WEB' | 'PC' | 'GAS'
    let ghStagedFiles = [];
    let ghIsDeploying = false;
    let ghPostDeployTimer = null;

    function detectDefaultGhRepo() {
      try {
        const host = String(window.location.hostname || '').toLowerCase();
        if (host.endsWith('.github.io')) {
          const owner = host.replace(/\.github\.io$/, '');
          const segs = String(window.location.pathname || '').split('/').filter(Boolean);
          const repo = (segs.length > 0 && !segs[0].includes('.')) ? segs[0] : `${owner}.github.io`;
          return `${owner}/${repo}`;
        }
      } catch (e) {}
      return '';
    }

    function detectDefaultPcRepo() {
      const webRepo = loadGhDeployConfig('WEB').repo || detectDefaultGhRepo();
      if (webRepo && webRepo.includes('/')) {
        const owner = webRepo.split('/')[0];
        return `${owner}/wms-pc-sync`;
      }
      return '';
    }

    function loadGhDeployConfig(targetOverride) {
      const tgt = targetOverride || ghDeployTarget;
      if (tgt === 'PC' || tgt === 'GAS') {
        let cfg = { repo: '', branch: 'main', basePath: '', token: '', reuseWebToken: true };
        try {
          const raw = localStorage.getItem(GH_PC_DEPLOY_CFG_KEY);
          if (raw) cfg = Object.assign(cfg, JSON.parse(raw));
        } catch (e) {}
        if (!cfg.repo) cfg.repo = detectDefaultPcRepo();
        if (!cfg.branch) cfg.branch = 'main';
        if (cfg.reuseWebToken) {
          const webCfg = loadGhDeployConfig('WEB');
          cfg.effectiveToken = webCfg.token || cfg.token || '';
        } else {
          cfg.effectiveToken = cfg.token || '';
        }
        return cfg;
      }
      let cfg = { repo: '', branch: 'main', basePath: '', token: '' };
      try {
        const raw = localStorage.getItem(GH_DEPLOY_CFG_KEY);
        if (raw) cfg = Object.assign(cfg, JSON.parse(raw));
      } catch (e) {}
      if (!cfg.repo) cfg.repo = detectDefaultGhRepo();
      if (!cfg.branch) cfg.branch = 'main';
      cfg.effectiveToken = cfg.token || '';
      return cfg;
    }

    function saveGhDeployConfig() {
      const repo = String((document.getElementById('ghCfgRepo') || {}).value || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
      const branch = String((document.getElementById('ghCfgBranch') || {}).value || 'main').trim() || 'main';
      const basePath = String((document.getElementById('ghCfgBasePath') || {}).value || '').trim().replace(/^\/+|\/+$/g, '');
      const token = String((document.getElementById('ghCfgToken') || {}).value || '').trim();
      const repoEl = document.getElementById('ghCfgRepo');
      if (repoEl && repoEl.value !== repo) repoEl.value = repo;

      if (ghDeployTarget === 'PC' || ghDeployTarget === 'GAS') {
        const reuseChk = document.getElementById('chkGhReuseWebToken');
        const reuseWebToken = !!(reuseChk && reuseChk.checked);
        const prev = loadGhDeployConfig('PC');
        const pcCfg = {
          repo, branch, basePath: (ghDeployTarget === 'PC' ? basePath : (prev.basePath || '')),
          token: reuseWebToken ? (prev.token || '') : token,
          reuseWebToken
        };
        try { localStorage.setItem(GH_PC_DEPLOY_CFG_KEY, JSON.stringify(pcCfg)); } catch (e) {}
        syncGhDeployBadges();
        return loadGhDeployConfig(ghDeployTarget);
      }

      const cfg = { repo, branch, basePath, token };
      try { localStorage.setItem(GH_DEPLOY_CFG_KEY, JSON.stringify(cfg)); } catch (e) {}
      syncGhDeployBadges();
      return loadGhDeployConfig('WEB');
    }

    function onGhReuseWebTokenToggle(checked) {
      const wrap = document.getElementById('ghTokenInputWrap');
      if (wrap) wrap.style.display = checked ? 'none' : 'block';
      saveGhDeployConfig();
    }

    function setGhDeployTarget(target) {
      ghDeployTarget = (target === 'PC' || target === 'GAS') ? target : 'WEB';
      document.querySelectorAll('#ghTargetTabs .gh-target-tab').forEach(b => {
        b.classList.toggle('active', b.dataset.ght === ghDeployTarget);
      });

      const isPc = (ghDeployTarget === 'PC');
      const isGas = (ghDeployTarget === 'GAS');
      const isPrivateTarget = (isPc || isGas);

      const secBanner = document.getElementById('ghPcSecurityBanner');
      const gasBanner = document.getElementById('ghGasSecurityBanner');
      const reuseWrap = document.getElementById('ghReuseWebTokWrap');
      const tokWrap = document.getElementById('ghTokenInputWrap');
      const titleTxt = document.getElementById('ghCfgTitleTxt');
      const repoLbl = document.getElementById('ghCfgRepoLbl');
      const fTitle = document.getElementById('ghFilePickTitle');
      const dMain = document.getElementById('ghDropzoneMainTxt');
      const dSub = document.getElementById('ghDropzoneSubTxt');
      const fInp = document.getElementById('ghDeployFileInput');

      if (secBanner) secBanner.style.display = isPc ? 'block' : 'none';
      if (gasBanner) gasBanner.style.display = isGas ? 'block' : 'none';
      if (reuseWrap) reuseWrap.style.display = isPrivateTarget ? 'flex' : 'none';
      if (titleTxt) {
        titleTxt.textContent = isGas
          ? '1. 서버(GAS) 비공개 저장소 설정 (PC와 동일 저장소)'
          : (isPc ? '1. 회사 PC 비공개(Private) 저장소 설정' : '1. GitHub 웹 앱 저장소 설정 (이 기기에만 저장)');
      }
      if (repoLbl) repoLbl.textContent = isPrivateTarget ? '비공개 저장소 (예: zeanus/wms-pc-sync)' : '저장소 (아이디/저장소명)';
      if (fTitle) {
        fTitle.textContent = isGas
          ? '2. Code.gs · 입고검수.gs · appsscript.json (또는 ZIP) 선택'
          : (isPc ? '2. 회사 PC용 2_sheet.ps1 (또는 PC ZIP) 선택' : '2. 배포 파일 선택 (ZIP 1개 또는 HTML·JS 직접 선택)');
      }
      if (dMain) {
        dMain.textContent = isGas
          ? '☁️ Code.gs / 입고검수.js / GAS 배포 ZIP 고르기'
          : (isPc ? '🖥️ 2_sheet_v2.xx.ps1 또는 PC 배포 ZIP 고르기' : '📦 배포할 ZIP / HTML / JS 파일 고르기');
      }
      if (dSub) {
        dSub.textContent = isGas
          ? 'gas/Code.js 자동경로 정리 · .txt 자동변환 인식 → GitHub Actions clasp 자동배포'
          : (isPc ? 'ZIP · .ps1 · .txt(안드로이드 자동변환) 모두 선택 가능 → 2_sheet.ps1 자동인식' : 'ZIP · HTML · CSS · JS 모듈 · .txt(안드로이드 자동변환) 모두 자동인식');
      }
      if (fInp) {
        fInp.removeAttribute('accept');
        fInp.value = '';
      }

      const cfg = loadGhDeployConfig(ghDeployTarget);
      const rEl = document.getElementById('ghCfgRepo');
      const bEl = document.getElementById('ghCfgBranch');
      const pEl = document.getElementById('ghCfgBasePath');
      const tEl = document.getElementById('ghCfgToken');
      const rChk = document.getElementById('chkGhReuseWebToken');
      if (rEl) { rEl.value = cfg.repo; rEl.placeholder = isPrivateTarget ? '예: zeanus/wms-pc-sync' : '예: zeanus/loc-scanner'; }
      if (bEl) bEl.value = cfg.branch;
      if (pEl) pEl.value = isGas ? '' : cfg.basePath;
      if (tEl) { tEl.value = isPrivateTarget ? (cfg.token || '') : cfg.token; tEl.type = 'password'; }
      if (isPrivateTarget && rChk) rChk.checked = !!cfg.reuseWebToken;
      if (tokWrap) tokWrap.style.display = (isPrivateTarget && cfg.reuseWebToken) ? 'none' : 'block';

      const eye = document.getElementById('btnGhTokenEye');
      if (eye) eye.textContent = '보기';

      const isConfigured = !!(cfg.repo && cfg.repo.includes('/') && cfg.effectiveToken);
      toggleGhCfgSection(!isConfigured);

      ghStagedFiles = [];
      renderGhStagedFiles();
      const logCard = document.getElementById('ghDeployLogCard');
      if (logCard) logCard.style.display = 'none';
      syncGhDeployBadges();
    }

    function syncGhDeployBadges() {
      const cfg = loadGhDeployConfig(ghDeployTarget);
      const badge = document.getElementById('ghDeployConnBadge');
      const ready = !!(cfg.repo && cfg.repo.includes('/') && cfg.effectiveToken);
      if (badge) {
        badge.textContent = ready ? `${cfg.repo} (${cfg.branch})` : '설정 필요';
        badge.className = ready ? 'badge badge-ok' : 'badge badge-res';
        badge.style.marginLeft = '0';
      }
      const btn = document.getElementById('btnGhDeployRun');
      const selCnt = ghStagedFiles.filter(f => f.checked).length;
      const isPc = (ghDeployTarget === 'PC');
      const isGas = (ghDeployTarget === 'GAS');
      if (btn && !ghIsDeploying) {
        btn.disabled = !(ready && selCnt > 0);
        btn.style.background = isGas ? '#7c3aed' : (isPc ? '#059669' : '#0284c7');
        if (selCnt > 0) {
          btn.textContent = isGas
            ? `☁️ gas/ 커밋 → Apps Script 자동 배포 (${selCnt}건)`
            : (isPc
              ? '🖥️ Private 저장소에 2_sheet.ps1 커밋 (PC 자동갱신)'
              : `🚀 선택 ${selCnt}개 파일 GitHub에 바로 커밋·배포`);
        } else {
          btn.textContent = isGas
            ? '☁️ 배포할 Code.gs / ZIP 파일을 먼저 선택하세요'
            : (isPc
              ? '🖥️ 배포할 2_sheet.ps1 파일을 먼저 선택하세요'
              : '🚀 배포할 ZIP·HTML 파일을 먼저 선택하세요');
        }
      }
    }

    function toggleGhCfgSection(forceOpen) {
      const box = document.getElementById('ghCfgFields');
      const lbl = document.getElementById('ghCfgToggleLbl');
      if (!box) return;
      const isHidden = (box.style.display === 'none');
      const openNow = (typeof forceOpen === 'boolean') ? forceOpen : isHidden;
      box.style.display = openNow ? 'block' : 'none';
      if (lbl) lbl.textContent = openNow ? '접기 ▲' : '설정 편집 ▾';
    }

    function toggleGhTokenVisibility() {
      const inp = document.getElementById('ghCfgToken');
      const btn = document.getElementById('btnGhTokenEye');
      if (!inp) return;
      const isPw = (inp.type === 'password');
      inp.type = isPw ? 'text' : 'password';
      if (btn) btn.textContent = isPw ? '숨김' : '보기';
    }

    function clearGhDeployToken() {
      if (!confirm('이 기기에 저장된 GitHub 토큰을 삭제할까요?')) return;
      const inp = document.getElementById('ghCfgToken');
      if (inp) inp.value = '';
      if (ghDeployTarget === 'PC' || ghDeployTarget === 'GAS') {
        const chk = document.getElementById('chkGhReuseWebToken');
        if (chk) chk.checked = false;
        const wrap = document.getElementById('ghTokenInputWrap');
        if (wrap) wrap.style.display = 'block';
      }
      saveGhDeployConfig();
      showToast('GitHub 토큰이 이 기기에서 삭제되었습니다.');
    }

    function openGhDeployModal(initialTarget) {
      isModalOpen = true;
      setGhDeployTarget((initialTarget === 'PC' || initialTarget === 'GAS') ? initialTarget : 'WEB');
      const m = document.getElementById('ghDeployModal');
      if (m) m.classList.add('open');
      const sb = document.getElementById('ghDeployScrollBody');
      if (sb) sb.scrollTop = 0;
    }

    function closeGhDeployModal() {
      const m = document.getElementById('ghDeployModal');
      if (m) m.classList.remove('open');
      if (!hasAnyOpenModal()) {
        setTimeout(() => { if (!hasAnyOpenModal()) isModalOpen = false; }, 200);
      }
    }

    function appendGhLog(msg, cls) {
      const card = document.getElementById('ghDeployLogCard');
      const box = document.getElementById('ghDeployLogBox');
      if (card) card.style.display = 'block';
      if (!box) return;
      const div = document.createElement('div');
      if (cls) div.className = cls;
      div.textContent = msg;
      box.appendChild(div);
      box.scrollTop = box.scrollHeight;
    }

    function clearGhLog() {
      const box = document.getElementById('ghDeployLogBox');
      if (box) box.innerHTML = '';
      const act = document.getElementById('ghActionsLink');
      if (act) act.style.display = 'none';
      const chkBtn = document.getElementById('btnGhCheckUpdateAfter');
      if (chkBtn) chkBtn.style.display = 'none';
    }

    async function inflateRawBytes(u8) {
      if (typeof DecompressionStream === 'undefined') {
        throw new Error('이 브라우저는 내장 ZIP 해제를 지원하지 않습니다. 크롬을 최신으로 업데이트하거나 파일을 직접 선택해 주세요.');
      }
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      writer.write(u8);
      writer.close();
      const ab = await new Response(ds.readable).arrayBuffer();
      return new Uint8Array(ab);
    }

    async function extractZipEntriesBrowser(arrayBuffer) {
      const u8 = new Uint8Array(arrayBuffer);
      const dv = new DataView(arrayBuffer);
      const len = u8.length;
      if (len < 22) throw new Error('올바른 ZIP 파일이 아닙니다.');

      const minPos = Math.max(0, len - 65557);
      let eocdPos = -1;
      for (let i = len - 22; i >= minPos; i--) {
        if (dv.getUint32(i, true) === 0x06054b50) {
          eocdPos = i;
          break;
        }
      }
      if (eocdPos < 0) throw new Error('ZIP 중앙 디렉터리를 찾지 못했습니다.');

      const totalEntries = dv.getUint16(eocdPos + 10, true);
      const cdOffset = dv.getUint32(eocdPos + 16, true);
      const decoder = new TextDecoder('utf-8');
      let ptr = cdOffset;
      const rawEntries = [];

      for (let idx = 0; idx < totalEntries; idx++) {
        if (ptr + 46 > len || dv.getUint32(ptr, true) !== 0x02014b50) break;
        const method = dv.getUint16(ptr + 10, true);
        const compSize = dv.getUint32(ptr + 20, true);
        const nameLen = dv.getUint16(ptr + 28, true);
        const extraLen = dv.getUint16(ptr + 30, true);
        const commentLen = dv.getUint16(ptr + 32, true);
        const localOff = dv.getUint32(ptr + 42, true);
        const name = decoder.decode(u8.subarray(ptr + 46, ptr + 46 + nameLen)).replace(/\\/g, '/');
        ptr += 46 + nameLen + extraLen + commentLen;

        if (!name || name.endsWith('/') || name.startsWith('__MACOSX/') || name.endsWith('/.DS_Store') || name === '.DS_Store') continue;
        if (localOff + 30 > len || dv.getUint32(localOff, true) !== 0x04034b50) continue;

        const lNameLen = dv.getUint16(localOff + 26, true);
        const lExtraLen = dv.getUint16(localOff + 28, true);
        const dataStart = localOff + 30 + lNameLen + lExtraLen;
        const compBytes = u8.subarray(dataStart, dataStart + compSize);

        let fileBytes;
        if (method === 0) {
          fileBytes = new Uint8Array(compBytes);
        } else if (method === 8) {
          fileBytes = await inflateRawBytes(compBytes);
        } else {
          throw new Error(`지원하지 않는 ZIP 압축방식(${method}): ${name}`);
        }
        rawEntries.push({ path: name, bytes: fileBytes });
      }

      if (rawEntries.length > 0 && rawEntries.every(e => e.path.includes('/'))) {
        const firstPrefix = rawEntries[0].path.split('/')[0] + '/';
        if (rawEntries.every(e => e.path.startsWith(firstPrefix))) {
          rawEntries.forEach(e => { e.path = e.path.slice(firstPrefix.length); });
        }
      }
      return rawEntries;
    }

    function isZipMagicBytes(u8) {
      return !!(u8 && u8.length >= 4 && u8[0] === 0x50 && u8[1] === 0x4B && u8[2] === 0x03 && u8[3] === 0x04);
    }

    function normalizeDirectUploadName(fname, bytes) {
      const rawBase = String(fname || '').split(/[\\/]/).pop();
      const base = rawBase.replace(/(\.(?:ps1|html?|css|js|gs|json|zip|ya?ml))\.txt$/i, '$1');
      const headTxt = bytes ? new TextDecoder('utf-8').decode(bytes.subarray(0, Math.min(bytes.length, 16000))) : '';

      if (ghDeployTarget === 'PC') {
        if (/^2_sheet.*\.(?:ps1|txt)$/i.test(base)) return '2_sheet.ps1';
        if (/\.txt$/i.test(base) && (headTxt.includes('Connect-Wms') || headTxt.includes('Invoke-WmsXmlPost') || headTxt.includes('Build-InboundAsnReqBody'))) {
          return '2_sheet.ps1';
        }
        return base;
      }
      if (ghDeployTarget === 'GAS') {
        if (/^appsscript\.json$/i.test(base)) return 'gas/appsscript.json';
        if (/^code.*\.(?:gs|js|txt)$/i.test(base)) return 'gas/Code.js';
        if (/입고검수.*\.(?:gs|js|txt)$/i.test(base)) return 'gas/입고검수.js';
        if (/\.(?:gs|js)$/i.test(base)) return 'gas/' + base.replace(/\.gs$/i, '.js');
        if (/\.txt$/i.test(base)) {
          if (headTxt.includes('function doGet') && headTxt.includes('function doPost')) return 'gas/Code.js';
          if (headTxt.includes('handleInboundGet_') || headTxt.includes('handleInboundPost_')) return 'gas/입고검수.js';
          if (headTxt.includes('"timeZone"') && headTxt.includes('"webapp"')) return 'gas/appsscript.json';
        }
        return 'gas/' + base;
      }
      if (/^index.*\.html?$/i.test(base)) return 'index.html';
      if (/^sw.*\.js$/i.test(base)) return 'sw.js';
      if (/^manifest.*\.json$/i.test(base)) return 'manifest.json';
      if (/^(?:app|styles?).*\.css$/i.test(base)) return 'css/app.css';
      if (/\.css$/i.test(base)) return 'css/' + base;
      if (/^0[1-9]-[a-z0-9_-]+\.js$/i.test(base)) return 'js/' + base;
      if (/\.txt$/i.test(base)) {
        if (/^\s*<!DOCTYPE\s+html/i.test(headTxt) || headTxt.includes('GAS_API_URL')) return 'index.html';
        if (headTxt.includes('SW_VERSION') && headTxt.includes('self.addEventListener')) return 'sw.js';
        if (headTxt.includes('"short_name"') && headTxt.includes('"icons"')) return 'manifest.json';
      }
      return base;
    }

    function detectVersionFromStaged(entries) {
      const dec = new TextDecoder('utf-8');
      if (ghDeployTarget === 'PC') {
        for (const e of entries) {
          if (/\.ps1$/i.test(e.path)) {
            const txt = dec.decode(e.bytes.subarray(0, 2500));
            const m = txt.match(/\$ScriptVersion\s*=\s*"([^"]+)"/) || txt.match(/2_sheet\.ps1\s+(v[\d.]+)/i);
            if (m) return m[1];
          }
        }
        return '';
      }
      if (ghDeployTarget === 'GAS') {
        for (const e of entries) {
          if (/Code\.js$/i.test(e.path)) {
            const txt = dec.decode(e.bytes.subarray(0, 2000));
            const m = txt.match(/v\d+(?:\.\d+)?/i);
            if (m) return m[0];
          }
        }
        return '';
      }
      for (const e of entries) {
        if (/sw\.js$/i.test(e.path)) {
          const txt = dec.decode(e.bytes.subarray(0, 400));
          const m = txt.match(/SW_VERSION\s*=\s*['"]([^'"]+)['"]/);
          if (m) return m[1];
        }
      }
      for (const e of entries) {
        if (/index\.html$/i.test(e.path)) {
          const txt = dec.decode(e.bytes.subarray(0, 1200));
          const m = txt.match(/Build:\s*([^\s>]+)/i);
          if (m) return m[1];
        }
      }
      return '';
    }

    function isForbiddenSensitiveFile(path, bytes) {
      const isPc = (ghDeployTarget === 'PC');
      const isGas = (ghDeployTarget === 'GAS');
      if (/\.(env|pem|key)$/i.test(path) || /wms_secrets\.json$/i.test(path) || /pc_updater_config\.json$/i.test(path) || /\.clasprc\.json$/i.test(path) || /\.clasp\.json$/i.test(path)) {
        return '보안상 비밀키/인증 파일(.clasprc.json 등)은 저장소에 업로드할 수 없습니다.';
      }
      if (!isPc && /\.ps1$/i.test(path)) {
        return 'PowerShell(.ps1) 파일은 [🖥️ PC (2_sheet)] 탭에서만 올릴 수 있습니다.';
      }
      if (isPc && !/\.ps1$/i.test(path)) {
        return '회사 PC 탭에서는 .ps1 스크립트 파일만 업로드할 수 있습니다.';
      }
      if (isGas && !/^gas\/.+\.(?:js|gs|json|html)$/i.test(path)) {
        return '서버(GAS) 탭에서는 Code.js / 입고검수.js / appsscript.json 파일만 올릴 수 있습니다.';
      }
      if (/\.(html?|js|gs|json|txt|ps1)$/i.test(path)) {
        const sample = new TextDecoder('utf-8').decode(bytes.subarray(0, Math.min(bytes.length, 300000)));
        if (/\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/.test(sample)) {
          return '파일 내부에 GitHub 토큰 패턴이 감지되어 업로드를 차단했습니다.';
        }
        const wmsPwColKey = 'USER_PW_' + 'CRYPTO';
        const wmsPwRe = new RegExp('<Col id="' + wmsPwColKey + '">(?!\\$\\(Escape-Xml \\$WmsPwCrypto\\))[^<$]{6,}', 'i');
        if (wmsPwRe.test(sample)) {
          return '하드코딩된 WMS 비밀번호가 감지되었습니다. 암호가 분리된 v2.17 이상 스크립트만 업로드할 수 있습니다.';
        }
        if (!isPc && sample.includes(wmsPwColKey)) {
          return '웹/서버 탭에는 WMS 로그인 코드가 포함된 파일을 올릴 수 없습니다.';
        }
      }
      return '';
    }

    async function handleGhDeployFilePick(event) {
      const files = Array.from((event && event.target && event.target.files) || []);
      if (files.length === 0) return;

      ghStagedFiles = [];
      clearGhLog();
      try {
        const collected = new Map();
        for (const f of files) {
          const ab = await f.arrayBuffer();
          const u8 = new Uint8Array(ab);
          if (/\.zip(?:\.txt)?$/i.test(f.name) || isZipMagicBytes(u8)) {
            const entries = await extractZipEntriesBrowser(ab);
            entries.forEach(en => {
              let norm = en.path.replace(/^\/+/, '');
              const base = norm.split('/').pop();
              if (ghDeployTarget === 'PC') {
                if (/^2_sheet.*\.ps1$/i.test(base)) {
                  collected.set('2_sheet.ps1', en.bytes);
                }
              } else if (ghDeployTarget === 'GAS') {
                if (/\.(?:gs|js|json|html)$/i.test(base) && !/^\.clasp/i.test(base)) {
                  collected.set(normalizeDirectUploadName(base, en.bytes), en.bytes);
                }
              } else if (norm) {
                collected.set(norm, en.bytes);
              }
            });
          } else {
            const norm = normalizeDirectUploadName(f.name, u8);
            collected.set(norm, u8);
          }
        }

        const blocked = [];
        collected.forEach((bytes, p) => {
          const err = isForbiddenSensitiveFile(p, bytes);
          if (err) blocked.push(`${p}: ${err}`);
          else ghStagedFiles.push({ path: p, bytes, checked: true });
        });

        const prio = { 'index.html': 1, 'sw.js': 2, 'manifest.json': 3, 'css/app.css': 4, 'js/01-core.js': 11, 'js/02-scanner.js': 12, 'js/03-inventory-map.js': 13, 'js/04-inbound.js': 14, 'js/05-forensic.js': 15, 'js/06-shell-ops.js': 16, '2_sheet.ps1': 1, 'gas/Code.js': 1, 'gas/입고검수.js': 2, 'gas/appsscript.json': 3 };
        ghStagedFiles.sort((a, b) => (prio[a.path] || 99) - (prio[b.path] || 99) || a.path.localeCompare(b.path));

        if (blocked.length > 0) {
          showToast('⚠️ 보안 차단 파일이 제외되었습니다.');
          appendGhLog('🛡️ 보안 차단: ' + blocked.join(' / '), 'gh-log-err');
        }
        if (ghDeployTarget === 'PC' && ghStagedFiles.length === 0 && blocked.length === 0) {
          appendGhLog('ℹ️ 선택한 파일에서 2_sheet*.ps1을 찾지 못했습니다.', 'gh-log-err');
        }
        if (ghDeployTarget === 'GAS' && ghStagedFiles.length === 0 && blocked.length === 0) {
          appendGhLog('ℹ️ 선택한 파일에서 Code.gs / .js / appsscript.json을 찾지 못했습니다.', 'gh-log-err');
        }

        const ver = detectVersionFromStaged(ghStagedFiles);
        const msgEl = document.getElementById('ghCommitMsgInput');
        if (msgEl) {
          if (ghDeployTarget === 'GAS') {
            msgEl.value = ver ? `Deploy GAS ${ver} (clasp Auto-Deploy)` : `Update GAS (${new Date().toISOString().slice(0, 10)})`;
          } else if (ghDeployTarget === 'PC') {
            msgEl.value = ver ? `Update 2_sheet.ps1 ${ver} (PC Auto-Update)` : `Update 2_sheet.ps1 (${new Date().toISOString().slice(0, 10)})`;
          } else {
            msgEl.value = ver ? `Deploy ${ver} (One-Click PWA)` : `Update PWA (${new Date().toISOString().slice(0, 10)})`;
          }
        }
        renderGhStagedFiles();
        syncGhDeployBadges();
      } catch (err) {
        showToast('파일 읽기 실패: ' + (err.message || err));
        appendGhLog('❌ 파일 분석 오류: ' + (err.message || err), 'gh-log-err');
      }
    }

    function fmtByteSize(n) {
      if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(2) + ' MB';
      if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
      return n + ' B';
    }

    function toggleGhStagedFile(idx, checked) {
      if (ghStagedFiles[idx]) ghStagedFiles[idx].checked = !!checked;
      syncGhDeployBadges();
    }

    function renderGhStagedFiles() {
      const box = document.getElementById('ghStagedFilesList');
      const cntLbl = document.getElementById('ghStageCountLbl');
      const msgWrap = document.getElementById('ghCommitMsgWrap');
      if (!box) return;
      if (cntLbl) cntLbl.textContent = `추출 ${ghStagedFiles.length}건`;
      if (msgWrap) msgWrap.style.display = ghStagedFiles.length > 0 ? 'block' : 'none';
      if (ghStagedFiles.length === 0) {
        box.innerHTML = '';
        return;
      }
      box.innerHTML = ghStagedFiles.map((f, idx) => `
        <div class="gh-file-row">
          <label>
            <input type="checkbox" ${f.checked ? 'checked' : ''} onchange="toggleGhStagedFile(${idx}, this.checked)">
            <span class="gh-file-name">${escapeHtml(f.path)}</span>
          </label>
          <span class="gh-file-size">${fmtByteSize(f.bytes.length)}</span>
        </div>
      `).join('');
    }

    function uint8ToBase64Chunked(u8) {
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < u8.length; i += chunk) {
        const sub = u8.subarray(i, Math.min(i + chunk, u8.length));
        binary += String.fromCharCode.apply(null, sub);
      }
      return btoa(binary);
    }

    function base64ToUtf8String(b64) {
      const bin = atob(String(b64 || '').replace(/\s+/g, ''));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder('utf-8').decode(bytes);
    }

    async function computeGitBlobSha1(bytes) {
      const header = new TextEncoder().encode(`blob ${bytes.length}\0`);
      const combined = new Uint8Array(header.length + bytes.length);
      combined.set(header, 0);
      combined.set(bytes, header.length);
      const hashBuf = await crypto.subtle.digest('SHA-1', combined);
      return Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2, '0')).join('');
    }

    async function ghApiRequest(path, token, method, bodyObj) {
      const verb = String(method || 'GET').toUpperCase();
      const opts = {
        method: verb,
        cache: 'no-store',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Accept': 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28'
        }
      };
      if (bodyObj !== undefined) {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(bodyObj);
      }
      let url = `https://api.github.com${path}`;
      if (verb === 'GET') {
        url += (url.includes('?') ? '&' : '?') + `_ts=${Date.now()}`;
      }
      const res = await fetch(url, opts);
      let data = null;
      try { data = await res.json(); } catch (e) {}
      if (!res.ok) {
        let hint = (data && data.message) ? data.message : `HTTP ${res.status}`;
        if (res.status === 401) hint = '토큰 인증 실패(401): 토큰 오타 또는 만료 여부를 확인하세요.';
        else if (res.status === 403) hint = '권한 부족(403): 토큰에 해당 저장소의 Contents(Read and write) 권한이 필요합니다.';
        else if (res.status === 404) hint = '저장소/브랜치 없음(404): 저장소명 또는 토큰의 Repository access 포함 여부를 확인하세요.';
        throw new Error(hint);
      }
      return data;
    }

    async function testGhDeployConnection() {
      const cfg = saveGhDeployConfig();
      const tok = cfg.effectiveToken;
      const isPrivateTarget = (ghDeployTarget === 'PC' || ghDeployTarget === 'GAS');
      if (!cfg.repo || !cfg.repo.includes('/')) { showToast('저장소를 아이디/저장소명 형식으로 입력하세요.'); return; }
      if (!tok) { showToast('GitHub 개인 토큰(PAT)을 먼저 입력하세요.'); return; }
      clearGhLog();
      appendGhLog(`⏳ ${cfg.repo} 연결 확인 중...`, 'gh-log-info');
      try {
        const info = await ghApiRequest(`/repos/${cfg.repo}`, tok, 'GET');
        const isPrivate = !!(info && info.private === true);
        const canPush = !!(info && info.permissions && info.permissions.push);

        if (isPrivateTarget && !isPrivate) {
          appendGhLog(`🛡️ [보안 차단] ${info.full_name}은 공개(Public) 저장소입니다! 회사 PC·서버 스크립트는 반드시 Private 저장소로 설정하세요.`, 'gh-log-err');
          showToast('공개 저장소에는 PC·서버 스크립트를 올릴 수 없습니다.');
          return;
        }

        if (info && info.default_branch) {
          const bEl = document.getElementById('ghCfgBranch');
          if (bEl && !bEl.value.trim()) bEl.value = info.default_branch;
        }
        saveGhDeployConfig();
        appendGhLog(`✅ 저장소 확인 성공: ${info.full_name} (${isPrivate ? '🔒 Private' : '🌐 Public'} · 브랜치: ${info.default_branch})`, 'gh-log-ok');
        appendGhLog(canPush ? '✅ 쓰기(Push) 권한 확인됨 — 배포 준비 완료!' : '⚠️ 주의: 이 토큰에 쓰기 권한이 없을 수 있습니다(Contents: Read and write 확인).', canPush ? 'gh-log-ok' : 'gh-log-err');
        if (canPush) toggleGhCfgSection(false);
      } catch (err) {
        appendGhLog('❌ ' + (err.message || err), 'gh-log-err');
      }
    }

    async function executeGhOneClickDeploy() {
      if (ghIsDeploying) return;
      const cfg = saveGhDeployConfig();
      const tok = cfg.effectiveToken;
      const isPc = (ghDeployTarget === 'PC');
      const isGas = (ghDeployTarget === 'GAS');
      const isPrivateTarget = (isPc || isGas);
      if (!cfg.repo || !cfg.repo.includes('/')) { showToast('저장소(아이디/저장소명)를 입력하세요.'); return; }
      if (!tok) { showToast('GitHub 토큰을 입력하세요.'); return; }
      const targets = ghStagedFiles.filter(f => f.checked);
      if (targets.length === 0) { showToast('배포할 파일을 1개 이상 선택하세요.'); return; }

      ghIsDeploying = true;
      const btn = document.getElementById('btnGhDeployRun');
      if (btn) { btn.disabled = true; btn.textContent = '⏳ GitHub 커밋 중...'; }
      clearGhLog();

      try {
        if (isPrivateTarget) {
          appendGhLog(`0/5 비공개(Private) 저장소 보안 검증 중 (${cfg.repo})...`, 'gh-log-info');
          const repoInfo = await ghApiRequest(`/repos/${cfg.repo}`, tok, 'GET');
          if (!repoInfo || repoInfo.private !== true) {
            throw new Error(`보안 차단: ${cfg.repo}은 Public 저장소입니다. 회사 PC·서버 코드는 Private 저장소에만 올릴 수 있습니다.`);
          }
        }

        const basePrefix = (!isGas && cfg.basePath) ? (cfg.basePath + '/') : '';
        const commitMsg = String((document.getElementById('ghCommitMsgInput') || {}).value || '').trim() || 'Deploy update';

        appendGhLog(`1/5 브랜치(${cfg.branch}) 최신 커밋 조회 중...`, 'gh-log-info');
        let refData = null;
        try {
          refData = await ghApiRequest(`/repos/${cfg.repo}/git/ref/heads/${encodeURIComponent(cfg.branch)}`, tok, 'GET');
        } catch (refErr) {
          if (isPc && targets.length === 1 && /404|409|empty/i.test(String(refErr.message || ''))) {
            const firstPath = basePrefix + targets[0].path.replace(/^\/+/, '');
            appendGhLog(`   빈 저장소 감지 → 최초 파일(${firstPath}) 초기화 커밋 중...`, 'gh-log-info');
            const putRes = await ghApiRequest(`/repos/${cfg.repo}/contents/${firstPath}`, tok, 'PUT', {
              message: commitMsg,
              content: uint8ToBase64Chunked(targets[0].bytes),
              branch: cfg.branch
            });
            const cSha = (putRes && putRes.commit && putRes.commit.sha) ? putRes.commit.sha.slice(0, 7) : 'init';
            appendGhLog(`🎉 최초 배포 커밋 완료! (#${cSha})`, 'gh-log-ok');
            appendGhLog('🖥️ 회사 PC 스케줄러가 최대 5분 이내에 자동으로 내려받아 적용합니다.', 'gh-log-info');
            playBeep(1560, 0.08);
            showToast('🖥️ 회사 PC 스크립트 최초 배포 완료!');
            return;
          }
          throw refErr;
        }

        const baseCommitSha = refData.object.sha;
        const commitData = await ghApiRequest(`/repos/${cfg.repo}/git/commits/${baseCommitSha}`, tok, 'GET');
        const baseTreeSha = commitData.tree.sha;

        appendGhLog('2/5 기존 파일과 변경 여부(SHA-1) 비교 중...', 'gh-log-info');
        const existingTree = await ghApiRequest(`/repos/${cfg.repo}/git/trees/${baseTreeSha}?recursive=1`, tok, 'GET');
        const existingShaMap = new Map();
        (existingTree.tree || []).forEach(node => {
          if (node.type === 'blob') existingShaMap.set(node.path, node.sha);
        });

        if (isGas) {
          const hasManifestInRepo = existingShaMap.has('gas/appsscript.json');
          const hasManifestStaged = targets.some(t => t.path === 'gas/appsscript.json');
          if (!hasManifestInRepo && !hasManifestStaged) {
            appendGhLog('⚠️ 안내: 저장소에 gas/appsscript.json이 아직 없습니다. 최초 1회 clasp clone으로 받은 gas 폴더 전체(appsscript.json, 입고검수.js 포함)를 먼저 올려야 Actions가 정상 배포됩니다.', 'gh-log-err');
          }
        }

        const treeItems = [];
        let skippedCnt = 0;
        for (const item of targets) {
          const fullPath = basePrefix + item.path.replace(/^\/+/, '');
          const localSha = await computeGitBlobSha1(item.bytes);
          if (existingShaMap.get(fullPath) === localSha) {
            skippedCnt++;
            appendGhLog(`   • ${fullPath} — 변경 없음 (건너뜀)`);
            continue;
          }
          appendGhLog(`3/5 업로드 중: ${fullPath} (${fmtByteSize(item.bytes.length)})...`, 'gh-log-info');
          const blob = await ghApiRequest(`/repos/${cfg.repo}/git/blobs`, tok, 'POST', {
            content: uint8ToBase64Chunked(item.bytes),
            encoding: 'base64'
          });
          treeItems.push({ path: fullPath, mode: '100644', type: 'blob', sha: blob.sha });
        }

        if (treeItems.length === 0) {
          appendGhLog(`✅ 선택한 ${skippedCnt}개 파일 모두 이미 GitHub 최신 상태와 동일합니다!`, 'gh-log-ok');
          showToast('이미 최신 상태입니다.');
          return;
        }

        appendGhLog(`4/5 단일 원자 커밋 생성 중 (${treeItems.length}개 변경 / ${skippedCnt}개 동일)...`, 'gh-log-info');
        const createAndPushCommit = async (pCommitSha, pTreeSha) => {
          const nt = await ghApiRequest(`/repos/${cfg.repo}/git/trees`, tok, 'POST', {
            base_tree: pTreeSha,
            tree: treeItems
          });
          const nc = await ghApiRequest(`/repos/${cfg.repo}/git/commits`, tok, 'POST', {
            message: commitMsg,
            tree: nt.sha,
            parents: [pCommitSha]
          });
          await ghApiRequest(`/repos/${cfg.repo}/git/refs/heads/${encodeURIComponent(cfg.branch)}`, tok, 'PATCH', {
            sha: nc.sha,
            force: false
          });
          return nc;
        };

        appendGhLog('5/5 브랜치 반영 중...', 'gh-log-info');
        let newCommit = null;
        try {
          newCommit = await createAndPushCommit(baseCommitSha, baseTreeSha);
        } catch (ffErr) {
          if (/fast\s*forward/i.test(String(ffErr && ffErr.message || ''))) {
            appendGhLog('🔄 최신 커밋 변경 감지 → 최신 HEAD 기준으로 자동 재적용 중...', 'gh-log-info');
            const freshRef = await ghApiRequest(`/repos/${cfg.repo}/git/ref/heads/${encodeURIComponent(cfg.branch)}`, tok, 'GET');
            const freshBaseSha = freshRef.object.sha;
            const freshBaseCommit = await ghApiRequest(`/repos/${cfg.repo}/git/commits/${freshBaseSha}`, tok, 'GET');
            newCommit = await createAndPushCommit(freshBaseSha, freshBaseCommit.tree.sha);
          } else {
            throw ffErr;
          }
        }

        appendGhLog(`🎉 배포 커밋 완료! (#${String(newCommit.sha).slice(0, 7)})`, 'gh-log-ok');

        const actLink = document.getElementById('ghActionsLink');
        if (actLink) {
          actLink.href = isPc ? `https://github.com/${cfg.repo}` : `https://github.com/${cfg.repo}/actions`;
          actLink.textContent = isGas ? 'GAS 자동배포 로그 보기 ↗' : (isPc ? '비공개 저장소 보기 ↗' : 'GitHub Actions 보기 ↗');
          actLink.style.display = 'inline';
        }

        playBeep(1560, 0.08);
        if (isGas) {
          appendGhLog('☁️ 완료! GitHub Actions(clasp)가 약 20~35초 내에 기존 GAS 웹 앱 주소 그대로 서버 코드를 교체합니다.', 'gh-log-info');
          showToast('☁️ 서버(GAS) 커밋 완료! 약 30초 뒤 자동 반영됩니다.');
        } else if (isPc) {
          appendGhLog('🖥️ 완료! 회사 PC의 run_2_sheet.ps1이 최대 5분 이내에 자동으로 내려받아 문법 검사·백업 후 즉시 적용합니다.', 'gh-log-info');
          showToast('🖥️ 회사 PC 스크립트 커밋 완료! 5분 내 자동 반영됩니다.');
        } else {
          appendGhLog('⏳ GitHub Pages 빌드 반영까지 보통 40~70초 걸립니다. 잠시 후 상단 업데이트 배너가 자동으로 뜹니다.', 'gh-log-info');
          const chkBtn = document.getElementById('btnGhCheckUpdateAfter');
          if (chkBtn) chkBtn.style.display = 'block';
          showToast(`🚀 GitHub 커밋 완료 (${treeItems.length}파일)! 약 1분 뒤 업데이트 배너가 뜹니다.`);

          if (ghPostDeployTimer) clearTimeout(ghPostDeployTimer);
          let tries = 0;
          const pollUpdate = () => {
            tries++;
            if (typeof checkRemoteAppUpdate === 'function') checkRemoteAppUpdate(true);
            if (tries < 4) ghPostDeployTimer = setTimeout(pollUpdate, 30000);
          };
          ghPostDeployTimer = setTimeout(pollUpdate, 45000);
        }
      } catch (err) {
        appendGhLog('❌ 배포 실패: ' + (err.message || err), 'gh-log-err');
        showToast('GitHub 배포 실패 — 아래 로그를 확인하세요.');
      } finally {
        ghIsDeploying = false;
        syncGhDeployBadges();
      }
    }

    async function triggerPwaCheckAfterDeploy() {
      showToast('🔄 최신 버전 반영 여부 확인 중...');
      if (typeof checkRemoteAppUpdate === 'function') {
        await checkRemoteAppUpdate(true);
      }
      setTimeout(() => {
        const bar = document.getElementById('pwaUpdateBar');
        if (bar && bar.classList.contains('show')) {
          closeGhDeployModal();
          showToast('🆕 새 버전 감지 완료! 상단 [⚡ 지금 업데이트]를 누르세요.');
        } else {
          showToast('아직 GitHub Pages 빌드 중입니다. 20초 뒤 다시 눌러주세요.');
        }
      }, 900);
    }

    // ================= v40.5 Company PC Live Telemetry & Remote Command Queue =================
    let pcTelemetryCache = null;
    let pcLogActiveTab = 'CMD';
    let pcActiveWaitingCmdId = '';
    let pcPollTimer = null;

    function openPcRemoteModal() {
      isModalOpen = true;
      const m = document.getElementById('pcRemoteModal');
      if (m) m.classList.add('open');
      const sb = document.getElementById('pcRemoteScrollBody');
      if (sb) sb.scrollTop = 0;
      loadPcTelemetryFromGitHub(false);
    }

    function closePcRemoteModal() {
      stopPcCommandPolling();
      const m = document.getElementById('pcRemoteModal');
      if (m) m.classList.remove('open');
      if (!hasAnyOpenModal()) {
        setTimeout(() => { if (!hasAnyOpenModal()) isModalOpen = false; }, 200);
      }
    }

    function stopPcCommandPolling() {
      if (pcPollTimer) {
        clearInterval(pcPollTimer);
        pcPollTimer = null;
      }
      const pb = document.getElementById('pcCmdPollBadge');
      if (pb) pb.textContent = '';
    }

    function setPcLogTab(tab) {
      pcLogActiveTab = tab || 'CMD';
      document.querySelectorAll('#pcLogTabs .pc-log-tab').forEach(b => {
        b.classList.toggle('active', b.dataset.plt === pcLogActiveTab);
      });
      renderPcTelemetryView();
    }

    function fmtRelMinutes(epochMs) {
      if (!epochMs) return '';
      const diffMin = Math.max(0, Math.floor((Date.now() - Number(epochMs)) / 60000));
      if (diffMin < 1) return '방금 전';
      if (diffMin < 60) return `${diffMin}분 전`;
      const h = Math.floor(diffMin / 60);
      const m = diffMin % 60;
      return `${h}시간 ${m}분 전`;
    }

    function renderPcTelemetryView() {
      const t = pcTelemetryCache;
      const verBadge = document.getElementById('pcRemoteVerBadge');
      const verHostEl = document.getElementById('pcStatVerHost');
      const updEl = document.getElementById('pcStatUpdated');
      const asnEl = document.getElementById('pcStatAsnCfg');
      const modeEl = document.getElementById('pcStatMode');
      const sumEl = document.getElementById('pcStatSummaryBar');
      const metaEl = document.getElementById('pcCmdMetaLine');
      const boxEl = document.getElementById('pcLogViewerBox');
      const moreHint = document.getElementById('morePcVerHint');

      if (!t) {
        if (verBadge) { verBadge.textContent = '대기중'; verBadge.className = 'badge badge-res'; }
        if (verHostEl) verHostEl.textContent = '-';
        if (updEl) updEl.textContent = '-';
        if (asnEl) asnEl.textContent = '-';
        if (modeEl) modeEl.textContent = '-';
        if (metaEl) metaEl.innerHTML = '';
        return;
      }

      const verStr = t.scriptVersion || '?';
      const relStr = fmtRelMinutes(t.updatedEpochMs);
      if (verBadge) {
        verBadge.textContent = `${verStr}${relStr ? ' · ' + relStr : ''}`;
        verBadge.className = 'badge badge-ok';
      }
      if (moreHint) moreHint.textContent = `${verStr} →`;
      if (verHostEl) verHostEl.textContent = `${verStr} (${t.pcHost || 'WMS-PC'})`;
      if (updEl) updEl.textContent = `${String(t.updatedAt || '-').slice(5)}${relStr ? ' (' + relStr + ')' : ''}`;
      if (asnEl) asnEl.textContent = `빠름 ${t.asnDaysBack ?? '-'}일 / 전체 ${t.asnDaysBackFull ?? '-'}일 · 화주 ${t.allocSellerId || '전체'}`;
      if (modeEl) modeEl.textContent = `${t.lastMode || '-'} (${t.lastElapsedSec ?? '-'}초)`;
      if (sumEl) sumEl.textContent = t.lastSummary || '-';

      if (!boxEl) return;
      if (pcLogActiveTab === 'SYNC') {
        const arr = Array.isArray(t.syncLogTail) ? t.syncLogTail : [];
        if (metaEl) metaEl.innerHTML = `<span>최근 <b>${arr.length}줄</b> (sync_log.txt)</span><span>${escapeHtml(t.updatedAt || '')}</span>`;
        boxEl.textContent = arr.length > 0 ? arr.join('\n') : 'sync_log.txt 기록이 아직 없습니다.';
        boxEl.scrollTop = boxEl.scrollHeight;
      } else if (pcLogActiveTab === 'ASN') {
        const arr = Array.isArray(t.asnDebugSlips) ? t.asnDebugSlips : [];
        if (metaEl) metaEl.innerHTML = `<span>최근 <b>${arr.length}줄</b> (asn_debug_sample.txt)</span><span>${escapeHtml(t.updatedAt || '')}</span>`;
        boxEl.textContent = arr.length > 0 ? arr.join('\n') : 'ASN 전표 디버그 기록이 아직 없습니다.';
        boxEl.scrollTop = 0;
      } else {
        const c = t.lastCmd;
        if (!c) {
          if (metaEl) metaEl.innerHTML = '<span>실행된 원격 명령 없음</span>';
          boxEl.textContent = '위에서 원격 명령 버튼을 누르면 최대 2분 내에 회사 PC가 자동 실행하고 결과를 여기에 표시합니다.';
        } else {
          const st = String(c.status || '').toUpperCase();
          const pillCls = st === 'DONE' ? 'done' : (st === 'RUNNING' ? 'running' : 'error');
          const pillTxt = st === 'DONE' ? '✅ 완료' : (st === 'RUNNING' ? '⏳ 실행중' : '❌ 오류');
          if (metaEl) {
            metaEl.innerHTML = `<span><b>${escapeHtml(c.action || '')}</b> (${c.elapsedSec ?? 0}s) · ${escapeHtml(c.finishedAt || c.startedAt || '')}</span><span class="pc-cmd-status-pill ${pillCls}">${pillTxt}</span>`;
          }
          boxEl.textContent = c.output || '(출력 없음)';
          boxEl.scrollTop = 0;
        }
      }
    }

    async function loadPcTelemetryFromGitHub(silent) {
      const cfg = loadGhDeployConfig('PC');
      const repoLbl = document.getElementById('pcRemoteRepoLbl');
      const boxEl = document.getElementById('pcLogViewerBox');
      if (repoLbl) repoLbl.textContent = cfg.repo || '미설정';

      if (!cfg.repo || !cfg.repo.includes('/') || !cfg.effectiveToken) {
        if (boxEl) boxEl.textContent = '먼저 [⚡ 원클릭 GitHub 배포 → 🖥️ PC (2_sheet)] 탭에서 비공개 저장소와 토큰을 연결해 주세요.';
        return null;
      }

      try {
        const meta = await ghApiRequest(`/repos/${cfg.repo}/contents/status/pc_status.json?ref=${encodeURIComponent(cfg.branch)}`, cfg.effectiveToken, 'GET');
        const jsonTxt = base64ToUtf8String(meta.content);
        pcTelemetryCache = JSON.parse(jsonTxt);
        renderPcTelemetryView();

        if (pcActiveWaitingCmdId && pcTelemetryCache && pcTelemetryCache.lastCmd && pcTelemetryCache.lastCmd.id === pcActiveWaitingCmdId) {
          const st = String(pcTelemetryCache.lastCmd.status || '').toUpperCase();
          if (st === 'DONE' || st === 'ERROR') {
            pcActiveWaitingCmdId = '';
            stopPcCommandPolling();
            playBeep(st === 'DONE' ? 1560 : 440, 0.08);
            showToast(st === 'DONE' ? '✅ 회사 PC 원격 명령 완료! 결과를 확인하세요.' : '⚠️ 회사 PC 원격 명령 오류 — 로그를 확인하세요.');
          } else if (st === 'RUNNING') {
            const pb = document.getElementById('pcCmdPollBadge');
            if (pb) pb.textContent = '⏳ PC 실행 중... (15초마다 자동확인)';
          }
        } else if (!silent) {
          showToast(`🖥️ 회사 PC 상태 갱신됨 (${pcTelemetryCache.scriptVersion || ''})`);
        }
        return pcTelemetryCache;
      } catch (err) {
        const msg = String(err && err.message || err);
        if (/404|없음/i.test(msg)) {
          if (boxEl && !pcTelemetryCache) {
            boxEl.textContent = '아직 회사 PC에서 상태 보고(status/pc_status.json)가 올라오지 않았습니다.\n\n[1] 하단 [🚀 2_sheet.ps1 배포 열기]에서 v2.19 ZIP을 커밋해 주세요.\n[2] 회사 PC가 5분 내에 v2.19로 자동 갱신되면 여기 화면에 버전과 로그가 바로 표시됩니다.';
          }
        } else if (!silent) {
          showToast('PC 상태 조회 오류: ' + msg);
        }
        return null;
      }
    }

    async function issuePcRemoteCommand(action, paramsObj, labelKo) {
      const cfg = loadGhDeployConfig('PC');
      if (!cfg.repo || !cfg.repo.includes('/') || !cfg.effectiveToken) {
        showToast('먼저 GitHub 비공개 저장소와 토큰을 설정해 주세요.');
        return;
      }
      if (!confirm(`[${labelKo}] 명령을 회사 PC로 전송할까요?\n(최대 2분 내 백그라운드 스케줄러가 자동 실행합니다.)`)) return;

      const btns = document.querySelectorAll('#pcRemoteModal .pc-cmd-btn');
      btns.forEach(b => b.disabled = true);
      try {
        const cmdId = 'cmd_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
        const queuePayload = {
          id: cmdId,
          action: action,
          params: paramsObj || {},
          issuedAt: new Date().toISOString(),
          issuedBy: (document.getElementById('workerName') || {}).value || 'phone'
        };

        let existingSha = '';
        try {
          const cur = await ghApiRequest(`/repos/${cfg.repo}/contents/commands/queue.json?ref=${encodeURIComponent(cfg.branch)}`, cfg.effectiveToken, 'GET');
          if (cur && cur.sha) existingSha = cur.sha;
        } catch (e) {}

        const contentBytes = new TextEncoder().encode(JSON.stringify(queuePayload, null, 2));
        const putBody = {
          message: `RemoteCmd: ${action} (${cmdId})`,
          content: uint8ToBase64Chunked(contentBytes),
          branch: cfg.branch
        };
        if (existingSha) putBody.sha = existingSha;

        await ghApiRequest(`/repos/${cfg.repo}/contents/commands/queue.json`, cfg.effectiveToken, 'PUT', putBody);

        pcActiveWaitingCmdId = cmdId;
        setPcLogTab('CMD');
        const pb = document.getElementById('pcCmdPollBadge');
        if (pb) pb.textContent = '⏳ PC 대기 중... (15초마다 자동확인)';
        const metaEl = document.getElementById('pcCmdMetaLine');
        if (metaEl) {
          metaEl.innerHTML = `<span><b>${escapeHtml(action)}</b> 전송됨</span><span class="pc-cmd-status-pill running">⏳ 대기중 (최대 2분)</span>`;
        }
        const boxEl = document.getElementById('pcLogViewerBox');
        if (boxEl) {
          boxEl.textContent = `📡 명령 [${labelKo}]이 비공개 저장소로 전송되었습니다.\n회사 PC의 2분 스케줄러(v2.19)가 수신·실행하면 결과가 자동으로 표시됩니다...`;
        }

        playBeep(1320, 0.06);
        showToast(`📡 [${labelKo}] 전송 완료! 최대 2분 내 결과가 표시됩니다.`);

        stopPcCommandPolling();
        let pollCnt = 0;
        pcPollTimer = setInterval(() => {
          pollCnt++;
          if (pollCnt > 28) {
            stopPcCommandPolling();
            return;
          }
          loadPcTelemetryFromGitHub(true);
        }, 15000);
      } catch (err) {
        showToast('원격 명령 전송 실패: ' + (err.message || err));
      } finally {
        btns.forEach(b => b.disabled = false);
      }
    }

    function copyCurrentPcLogView() {
      const box = document.getElementById('pcLogViewerBox');
      if (!box || !box.textContent.trim()) {
        showToast('복사할 로그 내용이 없습니다.');
        return;
      }
      copyToClipboard(box.textContent, '📋 PC 로그/결과가 클립보드에 복사되었습니다!');
    }
