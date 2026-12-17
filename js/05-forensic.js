// Module 05: Audit Auto-Diagnosis, Code128B Label Printer, Dock Control & Forensic Ghost Trace (v41.3-20261217)
    // ================= v33: 장기 누적 이력 기반 실사 오차 원인 자동 진단 =================
    let diagServerCache = new Map(); // loc -> response json
    let diagFetchInFlightLoc = '';

    function calcDaysAgoYmd(dtStr) {
      const m = String(dtStr || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (!m) return null;
      const d = new Date(+m[1], +m[2] - 1, +m[3]);
      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      return Math.max(0, Math.floor((today.getTime() - d.getTime()) / 86400000));
    }

    function collectCurrentAuditDiscrepancyState() {
      let totalSys = 0, totalAct = 0;
      const diffItems = [];
      const skus = new Set();
      const pallets = new Set();

      if (currentAuditModalRows.length > 0) {
        currentAuditModalRows.forEach((row, idx) => {
          const el = document.getElementById(`auditAct_${idx}`);
          const act = el ? (Number(el.value) || 0) : row.sysQty;
          totalSys += row.sysQty;
          totalAct += act;
          if (row.skuId) skus.add(row.skuId.toUpperCase());
          if (isValidLotToken(row.palletId)) pallets.add(row.palletId.toUpperCase());
          const d = act - row.sysQty;
          if (d !== 0) {
            diffItems.push({ skuId: row.skuId, skuName: row.skuName, palletId: row.palletId || '', sysQty: row.sysQty, actQty: act, diff: d, pack: row.packQty || 1 });
          }
        });
      }
      currentFoundItems.forEach((it, fIdx) => {
        const el = document.getElementById(`foundAct_${fIdx}`);
        const qty = el ? (Number(el.value) || 0) : (Number(it.actualQty) || 0);
        totalAct += qty;
        if (it.skuId) skus.add(String(it.skuId).toUpperCase());
        if (isValidLotToken(it.palletId)) pallets.add(String(it.palletId).toUpperCase());
        if (qty > 0) {
          diffItems.push({ skuId: it.skuId, skuName: it.skuName, palletId: it.palletId || '', sysQty: 0, actQty: qty, diff: qty, pack: it.packQty || 1, isExtra: true });
        }
      });

      const netDiff = totalAct - totalSys;
      const hasDiscrepancy = diffItems.length > 0 || currentFoundItems.length > 0;
      return {
        loc: currentAuditLoc,
        totalSys, totalAct, netDiff,
        absNetDiff: Math.abs(netDiff),
        hasDiscrepancy,
        diffItems,
        skus: Array.from(skus),
        pallets: Array.from(pallets)
      };
    }

    function resetAndRunAuditDiagnosis(loc, matchedSys) {
      const box = document.getElementById('auditDiagBox');
      if (!box) return;
      const st = collectCurrentAuditDiscrepancyState();
      const hasAlloc = wmsAllocByLocMap.has(loc) || (matchedSys || []).some(r => (Number(r.holdQty) || 0) > 0);
      if (st.hasDiscrepancy || hasAlloc) {
        renderAuditDiagnosisBox(false);
        if (st.hasDiscrepancy) {
          fetchDeepDiagnosisForCurrentLoc(false);
        }
      } else {
        // 오차 없어도 1-tap 정밀진단 진입바를 작게 표시
        box.style.display = 'block';
        box.className = 'diag-box diag-ok';
        box.innerHTML = `
          <div class="diag-head" style="margin-bottom:0;">
            <span class="diag-title">💡 오차 원인 자동 진단 (전산 일치 상태)</span>
            <button type="button" class="btn-xs" style="border-color:rgba(56,189,248,0.48); color:#7dd3fc; background:rgba(15,23,42,0.88);" onclick="fetchDeepDiagnosisForCurrentLoc(true)">🔎 장기이력 진단</button>
          </div>
        `;
      }
    }

    function refreshAuditDiagnosisLocal(autoFetchServer) {
      const st = collectCurrentAuditDiscrepancyState();
      renderAuditDiagnosisBox(false);
      if (st.hasDiscrepancy && !diagServerCache.has(currentAuditLoc) && diagFetchInFlightLoc !== currentAuditLoc) {
        fetchDeepDiagnosisForCurrentLoc(false);
      } else if (autoFetchServer) {
        fetchDeepDiagnosisForCurrentLoc(true);
      }
    }

    async function fetchDeepDiagnosisForCurrentLoc(forceReload) {
      const loc = currentAuditLoc;
      if (!loc) return;
      if (!forceReload && diagServerCache.has(loc)) {
        renderAuditDiagnosisBox(false);
        return;
      }
      const st = collectCurrentAuditDiscrepancyState();
      diagFetchInFlightLoc = loc;
      renderAuditDiagnosisBox(true);

      try {
        const url = `${GAS_API_URL}?action=diagnoseDiff&loc=${encodeURIComponent(loc)}&skus=${encodeURIComponent(st.skus.join(','))}&pallets=${encodeURIComponent(st.pallets.join(','))}&t=${Date.now()}`;
        const res = await fetch(url);
        const json = await res.json();
        if (json && json.success) {
          diagServerCache.set(loc, json);
        }
      } catch (e) {
        // fallback: try legacy history endpoint if Code.gs hasn't been updated yet
        try {
          const res2 = await fetch(`${GAS_API_URL}?action=history&loc=${encodeURIComponent(loc)}&limit=120&t=${Date.now()}`);
          const j2 = await res2.json();
          if (j2 && j2.success) {
            diagServerCache.set(loc, {
              success: true,
              loc: loc,
              archiveRange: j2.archiveRange || { oldestDate: '', newestDate: '', spanDays: 30, totalRows: (j2.items || []).length },
              locEvents: j2.items || [],
              palletEvents: [],
              skuEvents: []
            });
          }
        } catch (e2) {}
      } finally {
        if (diagFetchInFlightLoc === loc) diagFetchInFlightLoc = '';
        if (currentAuditLoc === loc) {
          renderAuditDiagnosisBox(false);
        }
      }
    }

    function applyDiagMemoSuggestion(reasonTxt) {
      const el = document.getElementById('auditModalMemo');
      if (!el || !reasonTxt) return;
      if (!el.value.includes(reasonTxt)) {
        el.value = el.value ? `${el.value}, ${reasonTxt}` : reasonTxt;
      }
      showToast(`💬 메모에 "${reasonTxt}" 반영됨`);
    }

    function renderAuditDiagnosisBox(isLoadingServer) {
      const box = document.getElementById('auditDiagBox');
      if (!box || !currentAuditLoc) return;

      const st = collectCurrentAuditDiscrepancyState();
      const loc = currentAuditLoc;
      const clues = [];

      // 1) 로컬 0초 진단: 미확정 출고·이동 할당 대조
      const alloc = wmsAllocByLocMap.get(loc);
      const sysHoldSum = currentAuditModalRows.reduce((acc, r) => acc + (Number(r.holdQty) || 0), 0);
      if (alloc || sysHoldSum > 0) {
        const aQty = alloc ? (Number(alloc.qty) || 0) : sysHoldSum;
        const exactHit = (st.netDiff < 0 && aQty > 0 && Math.abs(st.netDiff) === aQty);
        clues.push({
          sev: exactHit ? 'high' : 'warn',
          text: exactHit
            ? `🎯 <b>오차 수량(${Math.abs(st.netDiff).toLocaleString()}EA)과 미확정 출고할당이 정확히 일치합니다!</b> (${alloc && alloc.toLoc ? '→ ' + escapeHtml(alloc.toLoc) : '할당 대기'}${alloc && alloc.reason ? ' · ' + escapeHtml(alloc.reason) : ''})`
            : `🔒 이 자리에 <b>미확정 출고·이동 할당 ${aQty.toLocaleString()}EA</b>가 잡혀 있습니다. 작업자가 먼저 출고/피킹했을 가능성이 높습니다.`,
          memoTag: '출고미차감',
          jumpLoc: ''
        });
      }

      // 2) 로컬 0초 진단: 같은 파렛트ID(제조LOT) 또는 동일 오차수량이 타 랙에 있는지 스캔
      if (st.hasDiscrepancy) {
        st.diffItems.forEach(di => {
          if (di.diff < 0 && isValidLotToken(di.palletId)) {
            const otherPalLocs = (auditPalletIndex.get(di.palletId.toUpperCase()) || []).filter(r => r.loc !== loc && r.sysQty > 0);
            if (otherPalLocs.length > 0) {
              const first = otherPalLocs[0];
              clues.push({
                sev: 'high',
                text: `🏷️ 동일 제조LOT(파렛트ID <b>${escapeHtml(di.palletId)}</b>)가 타 랙 <b>${escapeHtml(first.loc)}</b> (${first.sysQty.toLocaleString()}EA)에도 존재합니다.`,
                memoTag: `오적치(타랙:${first.loc})`,
                jumpLoc: first.loc
              });
            }
          }
          if (di.diff !== 0 && di.skuId) {
            const absD = Math.abs(di.diff);
            const sameQtyOther = auditSysRows.find(r =>
              r.loc !== loc && r.skuId === di.skuId && r.sysQty === absD && r.zone === normalizeZone(parseCodeParts(loc, selectedFloor).zone)
            );
            if (sameQtyOther) {
              clues.push({
                sev: 'info',
                text: `📍 같은 구역 <b>${escapeHtml(sameQtyOther.loc)}</b>에 동일 품목·동일 수량(<b>${absD.toLocaleString()}EA</b>)이 보관 중입니다. (인접 랙 혼동·자리바뀜 점검)`,
                memoTag: `인접랙확인(${sameQtyOther.loc})`,
                jumpLoc: sameQtyOther.loc
              });
            }
          }
        });
      }

      // 3) 서버 장기 누적 이력(이동이력 + 이동이력_아카이브 전체) 정밀 진단
      const srv = diagServerCache.get(loc);
      let rangeLabel = '';
      if (srv) {
        const ar = srv.archiveRange || {};
        if (ar.oldestDate && ar.newestDate) {
          rangeLabel = `${ar.spanDays || 0}일치 (${ar.oldestDate} ~ ${ar.newestDate})`;
        } else if (ar.totalRows > 0) {
          rangeLabel = `누적 ${ar.totalRows.toLocaleString()}행 분석`;
        }

        const locEvs = Array.isArray(srv.locEvents) ? srv.locEvents : [];
        const palEvs = Array.isArray(srv.palletEvents) ? srv.palletEvents : [];
        const skuEvs = Array.isArray(srv.skuEvents) ? srv.skuEvents : [];

        // 3A. 오차 수량(|diff|)과 정확히 일치하는 과거 이동·피킹·할당 기록 탐색 (기간 무제한!)
        const targetAbsQtys = new Set(st.diffItems.map(d => Math.abs(d.diff)).filter(x => x > 0));
        if (st.absNetDiff > 0) targetAbsQtys.add(st.absNetDiff);

        const exactLocMatch = locEvs.find(ev => targetAbsQtys.has(Number(ev.qty) || 0));
        if (exactLocMatch) {
          const daysAgo = calcDaysAgoYmd(exactLocMatch.dt);
          const agoTxt = daysAgo !== null ? `${daysAgo}일 전` : '';
          const route = (exactLocMatch.fromLoc && exactLocMatch.toLoc) ? `${exactLocMatch.fromLoc} → ${exactLocMatch.toLoc}` : (exactLocMatch.toLoc || exactLocMatch.fromLoc);
          clues.push({
            sev: 'high',
            text: `🎯 <b>오차 수량 일치 이력 발견 (${agoTxt} · ${escapeHtml(exactLocMatch.dt)}):</b> [${escapeHtml(exactLocMatch.type)}] ${escapeHtml(route)} · <b>${(Number(exactLocMatch.qty) || 0).toLocaleString()}EA</b>${exactLocMatch.worker ? ' (작업자:' + escapeHtml(exactLocMatch.worker) + ')' : ''}`,
            memoTag: `${exactLocMatch.type}이력확인(${exactLocMatch.dt.slice(0, 10)})`,
            jumpLoc: (exactLocMatch.toLoc && exactLocMatch.toLoc !== loc && /^(B?\d+F)-/.test(exactLocMatch.toLoc)) ? exactLocMatch.toLoc : ''
          });
        }

        // 3B. 묵은 재고 판별 (이 로케이션 마지막 변동이 60일 이상 전이거나 기록 자체가 없음)
        if (locEvs.length > 0) {
          const latest = locEvs[0];
          const oldest = locEvs[locEvs.length - 1];
          const latestDays = calcDaysAgoYmd(latest.dt);
          if (latestDays !== null && latestDays >= 60) {
            clues.push({
              sev: 'stale',
              text: `📦 <b>장기 묵은 재고 (마지막 변동 ${latestDays}일 전):</b> 최근 기록 ${escapeHtml(latest.dt)} [${escapeHtml(latest.type)} ${Number(latest.qty).toLocaleString()}EA] · 최초 확인 ${escapeHtml(oldest.dt.slice(0, 10))}`,
              memoTag: `묵은재고(${latestDays}일무변동)`,
              jumpLoc: ''
            });
          } else if (!exactLocMatch) {
            const route = (latest.fromLoc && latest.toLoc) ? `${latest.fromLoc} → ${latest.toLoc}` : (latest.toLoc || latest.fromLoc);
            clues.push({
              sev: 'info',
              text: `🕒 이 자리 최근 변동 (${latestDays !== null ? latestDays + '일 전' : ''} · ${escapeHtml(latest.dt)}): [${escapeHtml(latest.type)}] ${escapeHtml(route)} · <b>${(Number(latest.qty) || 0).toLocaleString()}EA</b>`,
              memoTag: '',
              jumpLoc: ''
            });
          }
        } else if (ar.totalRows > 0) {
          clues.push({
            sev: 'stale',
            text: `📦 보유 이력 전체(${escapeHtml(rangeLabel || '아카이브')}) 동안 이 로케이션의 이동·변동 기록이 0건입니다. <b>장기 묵은 재고</b>이거나 과거 일괄 적치 품목입니다.`,
            memoTag: '장기묵은재고(이력없음)',
            jumpLoc: ''
          });
        }

        // 3C. 타 랙으로 이동된 동일 파렛트(제조LOT) 추적 (실물 부족/0일 때 특히 강력!)
        if (palEvs.length > 0) {
          const topPal = palEvs[0];
          const dAgo = calcDaysAgoYmd(topPal.dt);
          const route = (topPal.fromLoc && topPal.toLoc) ? `${topPal.fromLoc} → ${topPal.toLoc}` : (topPal.toLoc || topPal.fromLoc);
          clues.push({
            sev: 'high',
            text: `🏷️ <b>동일 파렛트(${escapeHtml(topPal.palletId)}) 타 랙 이력 (${dAgo !== null ? dAgo + '일 전' : ''} · ${escapeHtml(topPal.dt)}):</b> ${escapeHtml(route)} · ${(Number(topPal.qty) || 0).toLocaleString()}EA`,
            memoTag: `파렛트이동(${topPal.toLoc || topPal.fromLoc})`,
            jumpLoc: (topPal.toLoc && topPal.toLoc !== loc && /^(B?\d+F)-/.test(topPal.toLoc)) ? topPal.toLoc : ''
          });
        }

        // 3D. 동일 SKU 타 랙 이동 중 오차 수량과 일치하는 건 추적
        if (!exactLocMatch && skuEvs.length > 0 && targetAbsQtys.size > 0) {
          const skuQtyHit = skuEvs.find(ev => targetAbsQtys.has(Number(ev.qty) || 0));
          if (skuQtyHit) {
            const dAgo = calcDaysAgoYmd(skuQtyHit.dt);
            const route = (skuQtyHit.fromLoc && skuQtyHit.toLoc) ? `${skuQtyHit.fromLoc} → ${skuQtyHit.toLoc}` : (skuQtyHit.toLoc || skuQtyHit.fromLoc);
            clues.push({
              sev: 'info',
              text: `🔎 동일 SKU 타 랙에서 오차 수량(${(Number(skuQtyHit.qty) || 0).toLocaleString()}EA) 일치 이동 발견 (${dAgo !== null ? dAgo + '일 전' : ''} · ${escapeHtml(skuQtyHit.dt)}): ${escapeHtml(route)}`,
              memoTag: '전산미반영',
              jumpLoc: (skuQtyHit.toLoc && skuQtyHit.toLoc !== loc && /^(B?\d+F)-/.test(skuQtyHit.toLoc)) ? skuQtyHit.toLoc : ''
            });
          }
        }
      }

      if (!st.hasDiscrepancy && clues.length === 0 && !isLoadingServer) {
        box.style.display = 'block';
        box.className = 'diag-box diag-ok';
        box.innerHTML = `
          <div class="diag-head" style="margin-bottom:0;">
            <span class="diag-title">💡 오차 원인 자동 진단 (전산 일치)</span>
            <button type="button" class="btn-xs" style="border-color:rgba(56,189,248,0.48); color:#7dd3fc; background:rgba(15,23,42,0.88);" onclick="fetchDeepDiagnosisForCurrentLoc(true)">🔎 장기이력 진단</button>
          </div>
        `;
        return;
      }

      const hasHigh = clues.some(c => c.sev === 'high');
      box.style.display = 'block';
      box.className = `diag-box ${hasHigh ? 'diag-high' : (st.hasDiscrepancy ? '' : 'diag-ok')}`;

      const diffTag = st.hasDiscrepancy
        ? (st.netDiff > 0 ? `과잉 +${st.netDiff.toLocaleString()}EA` : (st.netDiff < 0 ? `부족 ${st.netDiff.toLocaleString()}EA` : '전산외·교체'))
        : '점검';

      const cluesHtml = clues.map(c => {
        const cls = c.sev === 'high' ? ' sev-high' : (c.sev === 'stale' ? ' sev-stale' : (c.sev === 'info' ? ' sev-info' : ''));
        const safeTag = String(c.memoTag || '').replace(/'/g, "\\'");
        const safeJump = String(c.jumpLoc || '').replace(/'/g, "\\'");
        return `
          <div class="diag-clue${cls}">
            <div>${c.text}</div>
            ${(c.memoTag || c.jumpLoc) ? `
              <div class="diag-clue-acts">
                ${c.memoTag ? `<button type="button" class="btn-xs" style="background:rgba(245,158,11,0.16); border-color:rgba(251,191,36,0.48); color:#fde68a;" onclick="applyDiagMemoSuggestion('${safeTag}')">✏️ 메모 반영</button>` : ''}
                ${c.jumpLoc ? `<button type="button" class="btn-xs" style="background:rgba(56,189,248,0.14); border-color:rgba(56,189,248,0.48); color:#7dd3fc;" onclick="openAuditModalForCode('${safeJump}')">📍 ${escapeHtml(c.jumpLoc)} 열기</button>` : ''}
              </div>
            ` : ''}
          </div>
        `;
      }).join('');

      const loadingHtml = isLoadingServer
        ? '<div style="font-size:11.5px; color:#7dd3fc; font-weight:800; padding:4px 2px;">⏳ 장기 누적 이력(아카이브 포함) 전체 대조 중...</div>'
        : '';

      box.innerHTML = `
        <div class="diag-head">
          <span class="diag-title">💡 오차 원인 자동 진단 (${escapeHtml(diffTag)})${rangeLabel ? ` · <span style="font-weight:700; opacity:0.85;">${escapeHtml(rangeLabel)}</span>` : ''}</span>
          <div style="display:flex; gap:4px;">
            <button type="button" class="btn-xs" style="background:rgba(56,189,248,0.14); border-color:rgba(56,189,248,0.48); color:#7dd3fc;" onclick="fetchDeepDiagnosisForCurrentLoc(true)">🔄 재진단</button>
            <button type="button" class="btn-xs" style="background:rgba(30,41,59,0.92); color:#e2e8f0;" onclick="openHistoryModal(currentAuditLoc)">📜 전체이력</button>
          </div>
        </div>
        ${loadingHtml}
        ${cluesHtml || (!isLoadingServer ? '<div style="font-size:11.5px; color:#64748b;">장기 이력에서 직접 일치하는 변동 기록이 없습니다. [📜 전체이력]에서 SKU 전체 이동 경로를 확인해 보세요.</div>' : '')}
      `;
    }

    // ================= v33: 오프라인 벡터 Code 128B 바코드 생성기 + 파렛트/잔량박스 식별표 1초 인쇄 =================
    const CODE128_PATTERNS = [
      '212222','222122','222221','121223','121322','131222','122213','122312','132212','221213',
      '221312','231212','112232','122132','122231','113222','123122','123221','223211','221132',
      '221231','213212','223112','312131','311222','321122','321221','312212','322112','322211',
      '212123','212321','232121','111323','131123','131321','112313','132113','132311','211313',
      '231113','231311','112133','112331','132131','113123','113321','133121','313121','211331',
      '231131','213113','213311','213131','311123','311321','331121','312113','312311','332111',
      '314111','221411','431111','111224','111422','121124','121421','141122','141221','112214',
      '112412','122114','122411','142112','142211','241211','221114','413111','241112','134111',
      '111242','121142','121241','114212','124112','124211','411212','421112','421211','212141',
      '214121','412121','111143','111341','131141','114113','114311','411113','411311','113141',
      '114131','311141','411131','211412','211214','211232','2331112'
    ];

    function buildCode128Svg(rawText, barHeight) {
      const clean = String(rawText || '').replace(/[^\x20-\x7E]/g, '').trim();
      if (!clean) return '';
      const h = barHeight || 48;
      const codes = [104]; // Start Code B
      let sum = 104;
      for (let i = 0; i < clean.length; i++) {
        const val = clean.charCodeAt(i) - 32;
        if (val < 0 || val > 94) continue;
        codes.push(val);
        sum += val * (i + 1);
      }
      codes.push(sum % 103); // Check digit
      codes.push(106);       // Stop code

      const quiet = 10;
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

    let lblPrintSourceCards = []; // [{ date, inType, pltTag, skuId, skuName, pack, fullBoxes, fullEa, partialBoxes, partialEa, totalEa, prodLot, expDate, loc, memo, hasPartial }]
    let lblPrintSize = 'a4-half';

    function setLabelPrintSize(sz) {
      lblPrintSize = sz;
      document.querySelectorAll('#lblSizeSeg .seg-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.lsz === sz);
      });
      renderLabelPrintArea();
    }

    function openLabelPrintFromInboundItem(palletIdx) {
      const sess = getActiveInboundSession();
      const skuId = String((document.getElementById('ibEditSkuId') || {}).value || '').trim().toUpperCase();
      const skuName = String((document.getElementById('ibEditSkuName') || {}).value || '').trim();
      const inType = String((document.getElementById('ibEditType') || {}).value || sess.inType || '일반입고');
      const pack = Math.max(1, Number((document.getElementById('ibEditPack') || {}).value) || 1);
      const itemMemo = String((document.getElementById('ibEditMemo') || {}).value || '').trim();
      const defaultLoc = (ibEditAssignedLocs && ibEditAssignedLocs[0]) ? ibEditAssignedLocs[0] : '';

      const cards = [];
      if (palletIdx >= 0 && ibEditPallets[palletIdx]) {
        const p = ibEditPallets[palletIdx];
        const fb = Number(p.fullBoxes) || 0;
        const pb = Number(p.partialBoxes) || 0;
        const pe = Number(p.partialEa) || 0;
        cards.push({
          date: sess.date || getTodayYmd(),
          inType: inType,
          pltTag: `${palletIdx + 1} / ${ibEditPallets.length} PLT`,
          skuId: skuId || '미등록',
          skuName: skuName || '',
          pack: pack,
          fullBoxes: fb,
          fullEa: fb * pack,
          partialBoxes: pb,
          partialEa: pe,
          totalEa: (fb * pack) + pe,
          prodLot: p.prodLot || '',
          expDate: p.expDate || '',
          loc: ibEditAssignedLocs[palletIdx] || defaultLoc,
          memo: [p.partialNote || '', itemMemo].filter(Boolean).join(' / '),
          hasPartial: (pb > 0 || pe > 0)
        });
      } else if (ibEditPallets.length > 0) {
        ibEditPallets.forEach((p, idx) => {
          const fb = Number(p.fullBoxes) || 0;
          const pb = Number(p.partialBoxes) || 0;
          const pe = Number(p.partialEa) || 0;
          cards.push({
            date: sess.date || getTodayYmd(),
            inType: inType,
            pltTag: `${idx + 1} / ${ibEditPallets.length} PLT`,
            skuId: skuId || '미등록',
            skuName: skuName || '',
            pack: pack,
            fullBoxes: fb,
            fullEa: fb * pack,
            partialBoxes: pb,
            partialEa: pe,
            totalEa: (fb * pack) + pe,
            prodLot: p.prodLot || '',
            expDate: p.expDate || '',
            loc: ibEditAssignedLocs[idx] || defaultLoc,
            memo: [p.partialNote || '', itemMemo].filter(Boolean).join(' / '),
            hasPartial: (pb > 0 || pe > 0)
          });
        });
      } else {
        // 파렛트 미입력 상태(PDA 수량만 있을 때)도 즉시 식별표 생성 가능
        const curItem = (sess.items || []).find(x => x.id === ibEditingItemId) || {};
        const pdaN = Number(curItem.pdaNormQty) || 0;
        const asn = Number((document.getElementById('ibEditAsnQty') || {}).value) || 0;
        const baseEa = pdaN > 0 ? pdaN : asn;
        const fb = Math.floor(baseEa / pack);
        const rem = baseEa % pack;
        cards.push({
          date: sess.date || getTodayYmd(),
          inType: inType,
          pltTag: '1 PLT',
          skuId: skuId || '미등록',
          skuName: skuName || '',
          pack: pack,
          fullBoxes: fb,
          fullEa: fb * pack,
          partialBoxes: rem > 0 ? 1 : 0,
          partialEa: rem,
          totalEa: baseEa,
          prodLot: (Array.isArray(curItem.pdaLots) && curItem.pdaLots[0]) || curItem.defaultLot || '',
          expDate: curItem.pdaExp || curItem.defaultExp || '',
          loc: defaultLoc,
          memo: itemMemo,
          hasPartial: rem > 0
        });
      }

      openLabelPrintModalWithCards(cards, defaultLoc);
    }

    function openLabelPrintFromAudit() {
      const loc = currentAuditLoc || '';
      const memo = String((document.getElementById('auditModalMemo') || {}).value || '').trim();
      const cards = [];

      if (currentAuditModalRows.length > 0) {
        currentAuditModalRows.forEach((row, idx) => {
          const el = document.getElementById(`auditAct_${idx}`);
          const act = el ? (Number(el.value) || 0) : row.sysQty;
          if (act <= 0 && currentAuditModalRows.length > 1) return;
          const pack = row.packQty > 0 ? row.packQty : 1;
          const fb = Math.floor(act / pack);
          const rem = act % pack;
          cards.push({
            date: getTodayYmd(),
            inType: '재고식별표',
            pltTag: `${idx + 1} / ${currentAuditModalRows.length}`,
            skuId: row.skuId,
            skuName: row.skuName,
            pack: pack,
            fullBoxes: fb,
            fullEa: fb * pack,
            partialBoxes: rem > 0 ? 1 : 0,
            partialEa: rem,
            totalEa: act,
            prodLot: row.palletId || row.lot || '',
            expDate: row.expDate || '',
            loc: loc,
            memo: memo,
            hasPartial: rem > 0
          });
        });
      }
      currentFoundItems.forEach((it, idx) => {
        const pack = it.packQty > 0 ? it.packQty : 1;
        const act = Number(it.actualQty) || 0;
        const fb = Math.floor(act / pack);
        const rem = act % pack;
        cards.push({
          date: getTodayYmd(),
          inType: '실물식별표',
          pltTag: `추가 #${idx + 1}`,
          skuId: it.skuId,
          skuName: it.skuName,
          pack: pack,
          fullBoxes: fb,
          fullEa: fb * pack,
          partialBoxes: rem > 0 ? 1 : 0,
          partialEa: rem,
          totalEa: act,
          prodLot: it.palletId || it.lot || '',
          expDate: it.expDate || '',
          loc: loc,
          memo: memo,
          hasPartial: rem > 0
        });
      });

      if (cards.length === 0) {
        showToast('식별표를 출력할 품목 정보가 없습니다.');
        return;
      }
      openLabelPrintModalWithCards(cards, loc);
    }

    function openLabelPrintModalWithCards(cards, initLoc) {
      lblPrintSourceCards = cards;
      const locInp = document.getElementById('lblOverrideLoc');
      if (locInp) locInp.value = initLoc || '';
      const cntInp = document.getElementById('lblCopyCount');
      if (cntInp) cntInp.value = '1';
      renderLabelPrintArea();
      document.getElementById('labelPrintModal').classList.add('open');
    }

    function closeLabelPrintModal() {
      document.body.classList.remove('print-mode-label');
      document.getElementById('labelPrintModal').classList.remove('open');
    }

    function renderLabelPrintArea() {
      const area = document.getElementById('labelPrintArea');
      if (!area) return;
      const bcMode = (document.getElementById('lblBarcodeMode') || {}).value || 'BOTH';
      const overrideLoc = String((document.getElementById('lblOverrideLoc') || {}).value || '').trim().toUpperCase();
      const copies = Math.min(10, Math.max(1, Number((document.getElementById('lblCopyCount') || {}).value) || 1));
      const szCls = `sz-${lblPrintSize}`;

      const expanded = [];
      for (let c = 0; c < copies; c++) {
        lblPrintSourceCards.forEach(card => expanded.push(card));
      }

      area.innerHTML = expanded.map(card => {
        const useLoc = overrideLoc || card.loc || '';
        const bcHtmlParts = [];
        if ((bcMode === 'BOTH' || bcMode === 'SKU') && card.skuId) {
          bcHtmlParts.push(`
            <div class="lbl-bc-item">
              ${buildCode128Svg(card.skuId, 46)}
              <div class="lbl-bc-txt">SKU: ${escapeHtml(card.skuId)}</div>
            </div>
          `);
        }
        if ((bcMode === 'BOTH' || bcMode === 'LOC') && useLoc) {
          bcHtmlParts.push(`
            <div class="lbl-bc-item">
              ${buildCode128Svg(useLoc, 46)}
              <div class="lbl-bc-txt">LOC: ${escapeHtml(useLoc)}</div>
            </div>
          `);
        }
        if (bcMode === 'LOT' && card.prodLot) {
          bcHtmlParts.push(`
            <div class="lbl-bc-item">
              ${buildCode128Svg(card.prodLot, 46)}
              <div class="lbl-bc-txt">LOT: ${escapeHtml(card.prodLot)}</div>
            </div>
          `);
        }

        return `
          <div class="lbl-card ${szCls}">
            <div>
              <div class="lbl-top-bar">
                <span>${escapeHtml(card.date)} · ${escapeHtml(card.inType)} · ${escapeHtml(card.pltTag)}</span>
                ${card.hasPartial ? '<span class="lbl-partial-flag">★ 상단 잔량박스 포함</span>' : '<span>완박스 파렛트</span>'}
              </div>
              <div class="lbl-sku-id">${escapeHtml(card.skuId)}</div>
              <div class="lbl-sku-name">${escapeHtml(card.skuName || '-')}</div>

              <div class="lbl-qty-box">
                <div class="lbl-qty-cell">
                  <div class="lbl-qty-lbl">완박스 (입수 ${card.pack})</div>
                  <div class="lbl-qty-val">${card.fullBoxes.toLocaleString()}박스</div>
                  <div class="lbl-qty-sub">${card.fullEa.toLocaleString()} EA</div>
                </div>
                <div class="lbl-qty-cell${card.hasPartial ? ' partial-hi' : ''}">
                  <div class="lbl-qty-lbl">🔸 잔량박스</div>
                  <div class="lbl-qty-val">${card.hasPartial ? `${card.partialBoxes}박스` : '-'}</div>
                  <div class="lbl-qty-sub">${card.hasPartial ? `${card.partialEa.toLocaleString()} EA` : '없음'}</div>
                </div>
                <div class="lbl-qty-cell">
                  <div class="lbl-qty-lbl">총 합계 (EA)</div>
                  <div class="lbl-qty-val">${card.totalEa.toLocaleString()}</div>
                  <div class="lbl-qty-sub">EA</div>
                </div>
              </div>

              <div class="lbl-meta-grid">
                <div class="lbl-meta-item">
                  <div class="lbl-meta-k">제조 LOT (파렛트ID)</div>
                  <div class="lbl-meta-v">${escapeHtml(card.prodLot || '-')}</div>
                </div>
                <div class="lbl-meta-item">
                  <div class="lbl-meta-k">유통기한 (EXP)</div>
                  <div class="lbl-meta-v">${escapeHtml(card.expDate || '-')}</div>
                </div>
              </div>

              <div class="lbl-loc-banner">
                <div>
                  <div class="lbl-meta-k">적치 / 배정 로케이션</div>
                  <div class="lbl-loc-code">${escapeHtml(useLoc || '미배정 (도크 대기)')}</div>
                </div>
                ${card.memo ? `<div style="font-size:12px; font-weight:800; text-align:right; max-width:45%;">${escapeHtml(card.memo)}</div>` : ''}
              </div>
            </div>

            ${bcHtmlParts.length > 0 ? `<div class="lbl-bc-row">${bcHtmlParts.join('')}</div>` : ''}
          </div>
        `;
      }).join('');
    }

    function executeLabelPrint() {
      document.body.classList.add('print-mode-label');
      setTimeout(() => {
        window.print();
        setTimeout(() => {
          document.body.classList.remove('print-mode-label');
        }, 600);
      }, 80);
    }

    function showToast(msg) {
      const t = document.getElementById('toast');
      t.textContent = msg;
      t.classList.add('show');
      clearTimeout(window._toastTimer);
      window._toastTimer = setTimeout(() => t.classList.remove('show'), 2300);
    }

    // ================= v35.1: 당일·일자별·전체 3F-RECV 도크관제 · BB 미변환/LOT오타 감사 · PDA 6대 자동감사 =================
    let ibMainTab = 'PDA'; // 'PDA' | 'DOCK' | 'LOTAUDIT'
    let ibGatePanelOpen = false;
    let lastA4ParsedData = null;
    let locPutawayDateMap = {}; // loc -> 'yyyy-MM-dd' (최근 30일 이동이력 기준)
    let putawayTrackRows = [];  // [{ dt, ymd, hhmm, fromLoc, toLoc, skuId, skuName, qty, palletLot, origBB, isBbUnconverted, sysLot, worker, detail }]
    let ibDockSubFilter = 'ALL'; // 'ALL' | 'RECV' | 'DONE' | 'BB'
    let ibDockSearchQuery = '';

    let ibControlAlertsData = null;
    let ibControlAlertsLoading = false;
    let ibAlertsSubFilter = 'ALL'; // 'ALL' | 'UNRES' | 'MIX_DUP' | 'FAST_OUT' | 'RECV_REC' | 'WORKERS'

    function hydratePutawayRows(rawArr) {
      if (!Array.isArray(rawArr)) return [];
      return rawArr.map(r => {
        const dt = String(r[0] || '').trim();
        const fromLoc = String(r[1] || '3F-RECV').trim().toUpperCase();
        const toLoc = String(r[2] || '').trim().toUpperCase();
        const palletLot = String(r[6] || '').trim();
        const origBB = String(r[7] || '').trim().toUpperCase();
        const finalLoc = String(r[11] || toLoc).trim().toUpperCase() || toLoc;
        const relocCount = Number(r[12]) || 0;
        const routeText = String(r[13] || `${fromLoc} → ${toLoc}`).trim();
        const relocWorker = String(r[14] || '').trim();
        const isBbUnconv = isCenterTempPalletId(palletLot) || !isValidLotToken(palletLot);
        return {
          dt: dt,
          ymd: dt.slice(0, 10),
          hhmm: dt.length >= 16 ? dt.slice(11, 16) : '',
          fromLoc: fromLoc,
          toLoc: toLoc,
          finalLoc: finalLoc,
          relocCount: relocCount,
          routeText: routeText,
          relocWorker: relocWorker,
          skuId: String(r[3] || '').trim().toUpperCase(),
          skuName: String(r[4] || '').trim(),
          qty: Number(r[5]) || 0,
          palletLot: palletLot,
          origBB: origBB,
          isBbUnconverted: isBbUnconv,
          sysLot: String(r[8] || '').trim(),
          worker: String(r[9] || '').trim(),
          detail: String(r[10] || '').trim()
        };
      });
    }

    async function fetchControlAlertsForCurrentDate(silent) {
      if (!GAS_API_URL || ibControlAlertsLoading) return;
      ibControlAlertsLoading = true;
      try {
        const modeParam = (ibControlDateMode === 'ALL') ? 'ALL'
          : (ibControlDateMode === 'YESTERDAY' ? 'YESTERDAY'
            : (ibControlDateMode === 'CUSTOM' ? 'CUSTOM' : 'TODAY'));
        const dateParam = (ibControlDateMode === 'CUSTOM' && ibControlCustomDate) ? ibControlCustomDate : '';
        const url = `${GAS_API_URL}?action=controlAlerts&mode=${encodeURIComponent(modeParam)}&date=${encodeURIComponent(dateParam)}&t=${Date.now()}`;
        const res = await fetch(url);
        const json = await res.json();
        if (json && json.success) {
          ibControlAlertsData = json;
          renderIbV35ControlBadges();
          if (ibMainTab === 'ALERTS') renderIbAlertsPanel();
          if (ibMainTab === 'DOCK') renderIbDockPanel();
        }
      } catch (e) {
        if (!silent) showToast('7대 경보 서버 조회 실패 (네트워크 확인)');
      } finally {
        ibControlAlertsLoading = false;
      }
    }

    function setIbAlertsSubFilter(sub) {
      ibAlertsSubFilter = sub;
      renderIbAlertsPanel();
    }

    async function onAlertActionStatusChange(alertKey, newStatus, aType, loc, skuId, reason) {
      const worker = (document.getElementById('workerName') && document.getElementById('workerName').value.trim()) || '관제담당';
      const note = (newStatus === '정상예외' || newStatus === '확인중')
        ? (prompt(`[${newStatus}] 메모/사유를 입력하세요 (선택):`, worker) ?? worker)
        : worker;
      showToast(`⏳ [${newStatus}] 저장 중...`);
      try {
        const res = await apiPost({
          action: 'saveControlAction',
          alertKey: alertKey,
          status: newStatus,
          note: note,
          type: aType || '',
          loc: loc || '',
          skuId: skuId || '',
          detail: reason || ''
        });
        if (res && res.success) {
          showToast(`✅ [${newStatus}] 관제조치이력 저장 완료!`);
          await fetchControlAlertsForCurrentDate(true);
        } else {
          showToast('⚠️ 조치 저장 실패: ' + ((res && res.message) || ''));
        }
      } catch (err) {
        showToast('⚠️ 네트워크 오류로 조치 저장 실패');
      }
    }

    function copySingleAlertDispatch(loc, badge, skuId, reason, fixGuide) {
      const msg = [
        `[🚨 오적치·미적치 수습 지시]`,
        `• 유형: ${badge}`,
        `• 위치: ${loc} | SKU: ${skuId}`,
        `• 사유: ${reason}`,
        `• 조치: ${fixGuide}`
      ].join('\n');
      copyToClipboard(msg, `📢 ${loc} 수습 지시 카톡 복사 완료!`);
    }

    function copyAllUnresolvedAlertsDispatch() {
      const data = ibControlAlertsData;
      const list = (data && Array.isArray(data.sevenAlerts))
        ? data.sevenAlerts.filter(a => a.isUnresolved)
        : [];
      if (list.length === 0) { showToast('복사할 미수습 7대 경보가 없습니다.'); return; }
      const lines = [`[🚨 오적치·미적치 미수습 지시] ${data.scopeLabel || ''} · 미수습 ${list.length}건`];
      list.slice(0, 40).forEach((a, i) => {
        const unref = a.wmsUnreflected ? ' [🔴WMS미반영!]' : '';
        lines.push(`${i + 1}. ${a.badge}${unref} | ${a.loc} | ${a.skuId} (${(Number(a.qty) || 0).toLocaleString()}EA)`);
        lines.push(`   ↳ ${a.fixGuide}`);
      });
      copyToClipboard(lines.join('\n'), `📢 미수습 ${list.length}건 수습지시 복사 완료!`);
    }

    // ================= v39: 1·2단계 베이즈·포아송·쿠프만·3D운동학·FEFO·질량보존 역추적 모달 =================
    let ghostTraceData = null;
    let ghostTraceLoading = false;
    let ghostTraceTab = 'ISLAND'; // 'ISLAND' | 'RECV' | 'TIMEGAP' | 'FEFO' | 'BBGAP' | 'CANCEL' | 'MASS' | 'EXCL'
    let gtIslandSortMode = 'PROB'; // 'PROB' | 'KOOPMAN'

    function openGhostTraceModal(initTab) {
      if (initTab) ghostTraceTab = (initTab === 'ASN' ? 'MASS' : initTab);
      isModalOpen = true;
      document.getElementById('ghostTraceModal').classList.add('open');
      setGhostTraceTab(ghostTraceTab);
      if (!ghostTraceData) fetchGhostTraceData(true);
    }

    function closeGhostTraceModal() {
      document.getElementById('ghostTraceModal').classList.remove('open');
      if (!hasAnyOpenModal()) {
        setTimeout(() => { if (!hasAnyOpenModal()) isModalOpen = false; }, 250);
      }
    }

    function setGhostTraceTab(tab) {
      ghostTraceTab = tab;
      document.querySelectorAll('#gtModeTabs .ib-mode-tab').forEach(b => {
        b.classList.toggle('active', b.dataset.gttab === tab);
      });
      renderGhostTraceBody();
    }

    function setGtIslandSort(mode) {
      gtIslandSortMode = mode;
      renderGhostTraceBody();
    }

    async function fetchGhostTraceData(silent) {
      if (!GAS_API_URL || ghostTraceLoading) return;
      ghostTraceLoading = true;
      renderGhostTraceBody();
      try {
        const res = await fetch(`${GAS_API_URL}?action=ghostTrace&t=${Date.now()}`);
        const json = await res.json();
        if (json && json.success) {
          ghostTraceData = json;
          if (Array.isArray(json.exclusions)) hydrateExclusionsList(json.exclusions);
          if (Array.isArray(json.islandList)) {
            const imap = {};
            json.islandList.forEach(it => { if (it && it.loc) imap[it.loc] = it; });
            wmsIslandEmptiesMap = imap;
          }
          const setCnt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
          setCnt('gtCntIsland', json.islandCount || 0);
          setCnt('gtCntRecv', json.recvCount || 0);
          setCnt('gtCntTimeGap', json.timeGapCount || 0);
          setCnt('gtCntFefo', json.fefoCount || 0);
          setCnt('gtCntBbGap', json.bbGapCount || 0);
          setCnt('gtCntCancel', json.cancelAllocCount || 0);
          setCnt('gtCntMass', (json.massBalanceCount || 0) + (json.otherFloorSuspectCnt || 0) + (json.pastAsnCount || 0));
          setCnt('gtCntExcl', (json.exclusions || []).filter(x => x.active).length);
          if (!silent) showToast(`🧬 v39 베이즈 포렌식 완료 (고확률 ${json.highSkipCount || 0} · FEFO ${json.fefoCount || 0} · 타층 ${json.otherFloorSuspectCnt || 0})`);
        }
      } catch (e) {
        if (!silent) showToast('유령재고 베이즈 포렌식 서버 조회 실패');
      } finally {
        ghostTraceLoading = false;
        renderGhostTraceBody();
      }
    }

    // 2단계: 화주사 6개월 납품/출고 엑셀(+단가) 브라우저 직접 파싱 -> 구글 시트 [화주원장_입력] 업로드
    async function handleShipperLedgerExcelUpload(evt) {
      const file = evt && evt.target && evt.target.files && evt.target.files[0];
      if (evt && evt.target) evt.target.value = '';
      if (!file) return;
      if (typeof XLSX === 'undefined') {
        showToast('엑셀 분석 엔진(XLSX) 로딩 중입니다. 2초 후 다시 시도해 주세요.');
        return;
      }

      const stEl = document.getElementById('gtShipperUploadStatus');
      if (stEl) { stEl.style.display = 'block'; stEl.textContent = '⏳ 화주 납품·단가 엑셀 분석 중...'; }

      try {
        const buf = await file.arrayBuffer();
        const wb = XLSX.read(buf, { type: 'array', cellDates: false });
        const sheet = wb.Sheets[wb.SheetNames[0]];
        const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' });
        if (!matrix || matrix.length < 2) throw new Error('엑셀에 데이터가 없습니다.');

        let hdrIdx = 0;
        for (let i = 0; i < Math.min(matrix.length, 10); i++) {
          const joined = matrix[i].map(c => String(c || '').replace(/\s+/g, '').toUpperCase()).join('|');
          if (joined.includes('SKU') || joined.includes('품목코드') || joined.includes('상품코드') || joined.includes('ITEM')) {
            hdrIdx = i;
            break;
          }
        }
        const headers = matrix[hdrIdx].map(h => String(h || '').replace(/\r?\n/g, ' ').trim());
        const findCol = (cands) => {
          for (let i = 0; i < cands.length; i++) {
            const nc = cands[i].replace(/\s+/g, '').toUpperCase();
            const idx = headers.findIndex(h => h.replace(/\s+/g, '').toUpperCase() === nc);
            if (idx >= 0) return idx;
          }
          for (let i = 0; i < cands.length; i++) {
            const nc = cands[i].replace(/\s+/g, '').toUpperCase();
            const idx = headers.findIndex(h => h.replace(/\s+/g, '').toUpperCase().includes(nc));
            if (idx >= 0) return idx;
          }
          return -1;
        };

        const cSku   = findCol(['SKU ID', 'SKUID', '품목코드', '상품코드', 'ITEM_CD', '제품코드', 'SKU']);
        const cName  = findCol(['SKU명', '품목명', '상품명', '제품명', 'ITEM_NM']);
        const cLot   = findCol(['제조LOT', 'LOT', '로트', '제조번호', '파렛트ID']);
        const cDate  = findCol(['납품일자', '출고일자', '입고일자', '납품일', '출고일', '입고일', '일자', 'DATE']);
        const cQty   = findCol(['화주납품수량', '납품수량', '출고수량', '입고수량', '발주수량', '수량', 'QTY', 'EA']);
        const cPrice = findCol(['단가', '공급가', '원가', '소비자가', '판매가', 'UNIT_PRICE', 'PRICE']);
        const cNote  = findCol(['비고', '메모', 'NOTE']);

        if (cSku < 0 || (cQty < 0 && cPrice < 0)) {
          throw new Error('필수 열(SKU ID/품목코드 + 수량 또는 단가)을 찾을 수 없습니다.');
        }

        const isPriceOnly = (cQty < 0 && cPrice >= 0);
        const parsedRows = [];
        for (let r = hdrIdx + 1; r < matrix.length; r++) {
          const row = matrix[r];
          const sk = String(row[cSku] || '').trim().toUpperCase();
          if (!sk || sk === '합계' || sk === 'TOTAL') continue;
          const pr = cPrice >= 0 ? (Number(String(row[cPrice] || '').replace(/[^\d.-]/g, '')) || 0) : 0;
          if (isPriceOnly) {
            if (pr > 0) parsedRows.push([sk, pr]);
            continue;
          }
          const qt = Number(String(row[cQty] || '').replace(/[^\d.-]/g, '')) || 0;
          if (qt <= 0 && pr <= 0) continue;
          parsedRows.push([
            sk,
            cName >= 0 ? String(row[cName] || '').trim() : '',
            cLot >= 0 ? String(row[cLot] || '').trim().toUpperCase() : '',
            cDate >= 0 ? String(row[cDate] || '').trim().split(' ')[0] : '',
            qt,
            pr,
            cNote >= 0 ? String(row[cNote] || '').trim() : ''
          ]);
        }
        if (parsedRows.length === 0) throw new Error('업로드할 유효 행이 0건입니다.');

        const CHUNK = 1500;
        const totalChunks = Math.ceil(parsedRows.length / CHUNK);
        for (let c = 0; c < totalChunks; c++) {
          const slice = parsedRows.slice(c * CHUNK, (c + 1) * CHUNK);
          if (stEl) stEl.textContent = `⏳ 서버 전송 및 파레토 질량보존 계산 중... (${c + 1}/${totalChunks})`;
          const resp = await apiPost({
            action: 'syncShipperLedger',
            mode: isPriceOnly ? 'priceOnly' : 'replace',
            chunkIndex: c,
            totalChunks: totalChunks,
            rows: slice
          });
          if (!resp || !resp.success) throw new Error((resp && resp.message) || '서버 저장 실패');
        }

        if (stEl) stEl.textContent = `✅ ${isPriceOnly ? '단가표' : '화주 납품원장'} ${parsedRows.length.toLocaleString()}행 반영 & 파레토 분석 완료!`;
        showToast(`⚖️ 화주원장 ${parsedRows.length.toLocaleString()}행 분석 완료!`);
        ghostTraceData = null;
        await fetchGhostTraceData(true);
      } catch (err) {
        if (stEl) { stEl.style.display = 'block'; stEl.textContent = `⚠️ 업로드 실패: ${err.message || err}`; }
        showToast('화주원장 업로드 실패');
      }
    }

    async function quickExcludePalletPrompt(palletId, skuId) {
      const target = String(palletId || '').trim().toUpperCase();
      if (!target || target === '(파렛트ID 없음)') {
        showToast('제외할 파렛트 ID가 없습니다.');
        return;
      }
      const reason = prompt(
        `[${target}] 파렛트를 입고오류존 제외 목록에 등록합니다.\n사유를 입력하세요 (예: 파손입고 / 과입고대기 / 반품회수):`,
        '파손입고'
      );
      if (reason === null) return;
      await submitExclusionRule('파렛트', target, reason.trim() || '파손입고', skuId ? `SKU:${skuId}` : '');
    }

    async function submitExclusionFromForm() {
      const tpEl = document.getElementById('gtExclType');
      const tgEl = document.getElementById('gtExclTarget');
      const rsEl = document.getElementById('gtExclReason');
      const ntEl = document.getElementById('gtExclNote');
      const target = String((tgEl && tgEl.value) || '').trim().toUpperCase();
      if (!target) { showToast('제외할 파렛트ID 또는 로케이션 코드를 입력하세요.'); return; }
      const type = (tpEl && tpEl.value) || '파렛트';
      const reason = (rsEl && rsEl.value) || '파손입고';
      const note = String((ntEl && ntEl.value) || '').trim();
      await submitExclusionRule(type, target, reason, note);
      if (tgEl) tgEl.value = '';
      if (ntEl) ntEl.value = '';
    }

    async function submitExclusionRule(type, target, reason, note) {
      const worker = (document.getElementById('workerName') && document.getElementById('workerName').value.trim()) || '현장작업자';
      showToast(`⏳ [${target}] 제외 등록 중...`);
      try {
        const res = await apiPost({
          action: 'saveExclusion', type: type, target: target,
          reason: reason, area: '입고오류존', worker: worker, note: note
        });
        if (res && res.success) {
          if (Array.isArray(res.items)) hydrateExclusionsList(res.items);
          showToast(`🅿️ [${target}] 입고오류존 제외 등록 완료!`);
          ghostTraceData = null;
          if (document.getElementById('ghostTraceModal').classList.contains('open')) fetchGhostTraceData(true);
          if (document.getElementById('inboundModal').classList.contains('open')) {
            renderIbDockPanel();
            renderIbLotAuditPanel();
            fetchControlAlertsForCurrentDate(true);
          }
          if (viewMode === 'map') render2DRackMap();
        } else {
          showToast('⚠️ 제외 등록 실패: ' + ((res && res.message) || ''));
        }
      } catch (e) {
        showToast('⚠️ 네트워크 오류로 제외 등록 실패');
      }
    }

    async function removeExclusionRule(target) {
      if (!confirm(`[${target}] 제외 설정을 해제할까요?`)) return;
      showToast(`⏳ [${target}] 해제 중...`);
      try {
        const res = await apiPost({ action: 'deleteExclusion', target: target });
        if (res && res.success) {
          if (Array.isArray(res.items)) hydrateExclusionsList(res.items);
          showToast(`✅ [${target}] 제외 해제 완료!`);
          ghostTraceData = null;
          fetchGhostTraceData(true);
          if (viewMode === 'map') render2DRackMap();
        }
      } catch (e) {
        showToast('⚠️ 제외 해제 실패');
      }
    }

    function jumpGhostLocTo2DMap(locCode) {
      const loc = String(locCode || '').trim().toUpperCase();
      if (!loc) return;
      closeGhostTraceModal();
      const ibM = document.getElementById('inboundModal');
      if (ibM && ibM.classList.contains('open')) closeInboundModal();
      mapGhostHunt = true;
      mapAuditHeatmap = false;
      mapStaleHunt = false;
      jumpPutawayLocTo2DMap(loc);
    }

    // 음성 증거 판별: 현장에서 이미 ✓빈(일치)으로 확인 마감된 후보 빈칸인지 체크
    function isLocConfirmedEmptyByField(locCode) {
      const aInfo = auditStateByLocMap.get(String(locCode || '').toUpperCase());
      return !!(aInfo && aInfo.state === 'MATCH' && aInfo.extraCount === 0 && aInfo.actQty === 0);
    }

    function fmtPlainDurationSec(sec) {
      const s = Math.max(0, Math.round(Number(sec) || 0));
      if (s < 60) return `${s}초`;
      const m = Math.floor(s / 60);
      const r = s % 60;
      return r > 0 ? `${m}분 ${r}초` : `${m}분`;
    }

    function translateSwapLabelPlain(rawLbl) {
      const s = String(rawLbl || '');
      if (s.includes('미러')) return '↔ 맞은편';
      if (s.includes('등맞댐')) return '⇆ 뒤쪽랙';
      if (s.includes('-1단')) return '↓ 아래칸';
      if (s.includes('+1단')) return '↑ 위칸';
      if (s.includes('전치')) return '🔀 번호바뀜';
      return s;
    }

    function translateHabitPlain(rawHabit) {
      return String(rawHabit || '-')
        .replace(/맞은편 미러/g, '맞은편 랙 착각')
        .replace(/등맞댐 관통/g, '뒤쪽 등맞댐 랙 착각')
        .replace(/±1단 수직밀림/g, '위·아래 단 착각')
        .replace(/열번호 전치/g, '열 번호 뒤바뀜(예:13↔31)')
        .replace(/인접열 밀림/g, '바로 옆 열 착각');
    }

    function buildPlainIslandReasons(it) {
      const list = [];
      const sw = Number(it.skipWave) || 0;
      const lam = Number(it.lambda) || 0;
      const poisP = (it.poisP !== undefined && it.poisP !== null) ? Number(it.poisP) : 1;
      const reasonRaw = String(it.reason || '');

      if (sw >= 2) {
        list.push({ key: true, text: `양옆 칸을 채우면서 이 칸만 ${sw}번 연속 건너뜀 (이미 실물이 있어 피했을 가능성 높음)` });
      } else if (sw === 1) {
        list.push({ key: true, text: '양옆 칸을 채우면서 이 칸만 1번 건너뜀 (실물 적치 의심)' });
      }
      if (it.isSandwiched) {
        list.push({ key: true, text: '앞·뒤 파렛트 번호(BB) 적치 작업 사이에 낀 빈칸' });
      }
      if (it.isTimeGap) {
        list.push({ key: true, text: '작업자 적치 시간 공백 사이에 낀 빈칸 (전산 없이 1파렛트 투입 의심)' });
      }
      if (lam >= 1.0 && poisP < 0.2) {
        list.push({ key: false, text: `양옆 주변 칸은 평균 ${lam}번씩 채워졌는데 이 칸만 계속 비어있음` });
      }
      if (it.adjMissingSku) {
        const isPareto = reasonRaw.includes('파레토');
        list.push({ key: isPareto, text: `바로 옆 칸에 ${isPareto ? '고액 ' : ''}누락·실종 의심 품목(${it.adjMissingSku}) 보관 중` });
      }
      if (reasonRaw.includes('좌우만재')) {
        list.push({ key: false, text: '좌우 랙이 모두 꽉 찬 상태에서 혼자만 전산 빈칸' });
      }
      if (it.neverPicked) {
        list.push({ key: false, text: '최근 180일간 출고 이력 없음' });
      }
      if (list.length === 0) {
        list.push({ key: false, text: '주변 회전율 대비 장기간 전산 빈칸으로 남아 있음' });
      }
      return list;
    }


    // ================= v40.9: 미확인 파렛트 역추적 엔진 (LOT · 유통기한 · 수량 · 키워드 · 주변구역 · OCR · 30일 서버이력) =================
    const gtFinderState = {
      lot: '',
      exp: '',
      qty: '',
      keyword: '',
      nearZone: '',
      ocrMsg: '',
      deepLoading: false,
      deepQuery: '',
      deepError: '',
      deepItems: [],
      deepSpanText: ''
    };

    function parseFlexibleExpClue(raw) {
      const s = String(raw || '').trim();
      if (!s) return { full: '', ym: '', raw: '' };
      const clean = s.replace(/[년월]/g, '-').replace(/[일]/g, '').replace(/[./\s]+/g, '-').replace(/^-+|-+$/g, '');
      // 1) YYYY-MM-DD or YY-M-D
      let m = clean.match(/^(\d{2,4})-(\d{1,2})-(\d{1,2})$/);
      if (m) {
        let yy = parseInt(m[1], 10);
        if (m[1].length === 2) yy += 2000;
        const mm = String(parseInt(m[2], 10)).padStart(2, '0');
        const dd = String(parseInt(m[3], 10)).padStart(2, '0');
        if (parseInt(mm, 10) >= 1 && parseInt(mm, 10) <= 12 && parseInt(dd, 10) >= 1 && parseInt(dd, 10) <= 31) {
          return { full: `${yy}-${mm}-${dd}`, ym: `${yy}-${mm}`, raw: s };
        }
      }
      // 2) YYYY-MM or YY-M
      m = clean.match(/^(\d{2,4})-(\d{1,2})$/);
      if (m) {
        let yy = parseInt(m[1], 10);
        if (m[1].length === 2) yy += 2000;
        const mm = String(parseInt(m[2], 10)).padStart(2, '0');
        if (parseInt(mm, 10) >= 1 && parseInt(mm, 10) <= 12) {
          return { full: '', ym: `${yy}-${mm}`, raw: s };
        }
      }
      // 3) Pure digits: 8 digits (YYYYMMDD), 6 digits (YYMMDD), 4 digits (YYMM)
      const digs = s.replace(/\D/g, '');
      if (digs.length === 8) {
        const yy = digs.slice(0, 4), mm = digs.slice(4, 6), dd = digs.slice(6, 8);
        return { full: `${yy}-${mm}-${dd}`, ym: `${yy}-${mm}`, raw: s };
      }
      if (digs.length === 6) {
        const yy = '20' + digs.slice(0, 2), mm = digs.slice(2, 4), dd = digs.slice(4, 6);
        if (parseInt(mm, 10) >= 1 && parseInt(mm, 10) <= 12 && parseInt(dd, 10) >= 1 && parseInt(dd, 10) <= 31) {
          return { full: `${yy}-${mm}-${dd}`, ym: `${yy}-${mm}`, raw: s };
        }
      }
      if (digs.length === 4) {
        const yy = '20' + digs.slice(0, 2), mm = digs.slice(2, 4);
        if (parseInt(mm, 10) >= 1 && parseInt(mm, 10) <= 12) {
          return { full: '', ym: `${yy}-${mm}`, raw: s };
        }
      }
      return { full: '', ym: '', raw: s };
    }

    function parseFlexibleQtyClue(raw) {
      const s = String(raw || '').trim().toUpperCase().replace(/,/g, '');
      if (!s) return { ea: 0, boxes: 0, isBox: false, raw: '' };
      const boxM = s.match(/^(\d+(?:\.\d+)?)\s*(?:B|BOX|BX|박스)$/);
      if (boxM) {
        const b = parseFloat(boxM[1]);
        return { ea: 0, boxes: isNaN(b) ? 0 : b, isBox: true, raw: s };
      }
      // Handle handwritten dot-as-comma like "6.078" -> 6078
      let numStr = s.replace(/\s*(?:EA|개|PCS)$/i, '');
      if (/^\d{1,2}\.\d{3}$/.test(numStr)) numStr = numStr.replace('.', '');
      const n = parseInt(numStr.replace(/[^\d]/g, ''), 10);
      return { ea: isNaN(n) ? 0 : n, boxes: 0, isBox: false, raw: s };
    }

    function parseNearZoneClue(raw) {
      const s = String(raw || '').trim().toUpperCase();
      if (!s) return new Set();
      const out = new Set();
      // Range like G09~G13 or G9-G13 or 09~13
      const rng = s.match(/([A-Z]?)(\d{1,2})\s*[~\-]\s*([A-Z]?)(\d{1,2})/);
      if (rng) {
        const pfx = rng[1] || rng[3] || 'G';
        const a = parseInt(rng[2], 10);
        const b = parseInt(rng[4], 10);
        if (!isNaN(a) && !isNaN(b)) {
          const lo = Math.min(a, b), hi = Math.max(a, b);
          for (let k = lo; k <= Math.min(hi, lo + 20); k++) {
            out.add(pfx + String(k).padStart(2, '0'));
          }
          return out;
        }
      }
      const tokens = s.split(/[\s,/]+/).filter(Boolean);
      tokens.forEach(tok => {
        const m = tok.match(/^([A-Z]?)(\d{1,2})$/);
        if (m) out.add((m[1] || 'G') + String(parseInt(m[2], 10)).padStart(2, '0'));
        else out.add(normalizeZone(tok));
      });
      return out;
    }

    function hasAnyFinderClue() {
      return Boolean(
        String(gtFinderState.lot || '').trim() ||
        String(gtFinderState.exp || '').trim() ||
        String(gtFinderState.qty || '').trim() ||
        String(gtFinderState.keyword || '').trim()
      );
    }

    function onGtFinderFieldInput(field, val) {
      gtFinderState[field] = String(val || '');
      // Reset previous deep server results when primary clues change
      if (field === 'lot' || field === 'keyword') {
        gtFinderState.deepItems = [];
        gtFinderState.deepQuery = '';
        gtFinderState.deepError = '';
      }
      renderGtFinderResultsOnly();
    }

    function clearGtFinderClues() {
      gtFinderState.lot = '';
      gtFinderState.exp = '';
      gtFinderState.qty = '';
      gtFinderState.keyword = '';
      gtFinderState.nearZone = '';
      gtFinderState.ocrMsg = '';
      gtFinderState.deepItems = [];
      gtFinderState.deepQuery = '';
      gtFinderState.deepError = '';
      renderGhostTraceBody();
    }

    function scoreNearZoneBonus(zoneCode, nearZones) {
      if (!nearZones || nearZones.size === 0 || !zoneCode) return { pts: 0, tag: '' };
      const z = normalizeZone(zoneCode);
      if (nearZones.has(z)) return { pts: 18, tag: `📍 주변구역(${z})` };
      const facing = (typeof FACING_AISLE_3F !== 'undefined' && FACING_AISLE_3F[z]) ? FACING_AISLE_3F[z] : '';
      if (facing && nearZones.has(facing)) return { pts: 12, tag: `📍 맞은편(${z})` };
      if (typeof get3FZoneTopology === 'function') {
        const tz = get3FZoneTopology(z);
        for (const nz of nearZones) {
          const ntz = get3FZoneTopology(nz);
          if (tz.blockIdx >= 0 && tz.blockIdx === ntz.blockIdx && Math.abs(tz.unitIdx - ntz.unitIdx) <= 1) {
            return { pts: 7, tag: `📍 인접구획(${z})` };
          }
        }
      }
      return { pts: 0, tag: '' };
    }

    function computeReverseTraceMatches() {
      const lotQ = String(gtFinderState.lot || '').trim().toUpperCase().replace(/\s+/g, '');
      const expQ = parseFlexibleExpClue(gtFinderState.exp);
      const qtyQ = parseFlexibleQtyClue(gtFinderState.qty);
      const kwRaw = String(gtFinderState.keyword || '').trim().toUpperCase();
      const kwTokens = kwRaw ? kwRaw.split(/\s+/).filter(Boolean) : [];
      const nearZones = parseNearZoneClue(gtFinderState.nearZone);

      const clueCount = (lotQ ? 1 : 0) + ((expQ.full || expQ.ym) ? 1 : 0) + ((qtyQ.ea > 0 || qtyQ.boxes > 0) ? 1 : 0) + (kwTokens.length > 0 ? 1 : 0);
      if (clueCount === 0) {
        return { clueCount: 0, stockHits: [], cancelHits: [], putawayHits: [], expQ, qtyQ, nearZones };
      }

      // 1) 현재 전산재고 전체 (랙 + 3F-RECV 도크) 집계 후 다중 단서 스코어링
      const grouped = new Map();
      (auditSysRows || []).forEach(r => {
        if (!r || (Number(r.sysQty) || 0) <= 0) return;
        const loc = String(r.loc || '').trim().toUpperCase();
        const sku = String(r.skuId || '').trim().toUpperCase();
        const pal = isValidLotToken(r.palletId) ? String(r.palletId).trim().toUpperCase() : '';
        const sLot = isValidLotToken(r.lot) ? String(r.lot).trim().toUpperCase() : '';
        const exp = String(r.expDate || '').trim();
        const key = `${loc}|${sku}|${pal || sLot}|${exp}`;
        if (!grouped.has(key)) {
          const parts = parseCodeParts(loc, selectedFloor);
          grouped.set(key, {
            loc,
            zone: normalizeZone(r.zone || parts.zone),
            skuId: sku,
            skuName: r.skuName || '',
            barcode: String(r.barcode || '').trim().toUpperCase(),
            palletId: pal,
            lot: sLot,
            expDate: exp,
            packQty: Number(r.packQty) > 1 ? Number(r.packQty) : 1,
            sysQty: 0,
            isDock: isDockRecvLoc(loc),
            isHold: Boolean(r.isHoldStatus || (Number(r.holdQty) || 0) > 0)
          });
        }
        const g = grouped.get(key);
        g.sysQty += (Number(r.sysQty) || 0);
        if (Number(r.packQty) > 1 && g.packQty <= 1) g.packQty = Number(r.packQty);
      });

      const stockHits = [];
      grouped.forEach(g => {
        let score = 0;
        let matchedTypes = 0;
        const badges = [];

        // A. LOT / 파렛트ID
        if (lotQ) {
          const pUp = g.palletId;
          const lUp = g.lot;
          if (pUp === lotQ || lUp === lotQ) {
            score += 70; matchedTypes++;
            badges.push({ txt: `✅ LOT 정확일치`, cls: '' });
          } else if ((pUp && (pUp.includes(lotQ) || (lotQ.length >= 4 && lotQ.includes(pUp)))) ||
                     (lUp && (lUp.includes(lotQ) || (lotQ.length >= 4 && lotQ.includes(lUp))))) {
            score += 46; matchedTypes++;
            badges.push({ txt: `✅ LOT 부분일치`, cls: '' });
          }
        }

        // B. 유통기한
        if (expQ.full || expQ.ym) {
          if (expQ.full && g.expDate === expQ.full) {
            score += 58; matchedTypes++;
            badges.push({ txt: `✅ 유통일 일치(${expQ.full})`, cls: '' });
          } else if (expQ.ym && g.expDate && g.expDate.startsWith(expQ.ym)) {
            score += 36; matchedTypes++;
            badges.push({ txt: `✅ 유통월 일치(${expQ.ym})`, cls: 'tag-info' });
          }
        }

        // C. 수량 (EA 또는 박스 환산 / 잔량 낱개)
        if (qtyQ.ea > 0 || qtyQ.boxes > 0) {
          const pk = g.packQty > 1 ? g.packQty : 1;
          const targetEa = qtyQ.isBox ? Math.round(qtyQ.boxes * pk) : qtyQ.ea;
          if (qtyQ.isBox && pk > 1) {
            const gBoxes = g.sysQty / pk;
            if (Math.abs(gBoxes - qtyQ.boxes) < 0.05) {
              score += 50; matchedTypes++;
              badges.push({ txt: `✅ 박스수 일치(${qtyQ.boxes}B)`, cls: '' });
            } else if (g.sysQty >= targetEa && targetEa > 0 && Math.abs(gBoxes - qtyQ.boxes) <= 2) {
              score += 24; matchedTypes++;
              badges.push({ txt: `📦 박스 근접`, cls: 'tag-info' });
            }
          } else if (qtyQ.ea > 0) {
            if (g.sysQty === qtyQ.ea) {
              score += 56; matchedTypes++;
              badges.push({ txt: `✅ 수량 정확일치(${qtyQ.ea.toLocaleString()}EA)`, cls: '' });
            } else if (pk > 1 && qtyQ.ea <= 60 && Math.abs((g.sysQty / pk) - qtyQ.ea) < 0.05) {
              score += 40; matchedTypes++;
              badges.push({ txt: `✅ 박스환산 일치(${qtyQ.ea}B=${g.sysQty}EA)`, cls: '' });
            } else if (pk > 1 && qtyQ.ea < pk && (g.sysQty % pk) === qtyQ.ea) {
              score += 32; matchedTypes++;
              badges.push({ txt: `✅ 잔량낱개 일치(+${qtyQ.ea}EA)`, cls: 'tag-info' });
            } else if (g.sysQty > 0 && Math.abs(g.sysQty - qtyQ.ea) / Math.max(g.sysQty, qtyQ.ea) <= 0.12) {
              score += 26; matchedTypes++;
              badges.push({ txt: `≈ 수량 근접(${g.sysQty.toLocaleString()}EA)`, cls: 'tag-info' });
            }
          }
        }

        // D. 품목명 / SKU / 바코드 키워드
        if (kwTokens.length > 0) {
          const hay = `${g.skuId} ${g.skuName} ${g.barcode} ${g.palletId} ${g.lot}`.toUpperCase();
          const allHit = kwTokens.every(t => hay.includes(t));
          const anyHit = !allHit && kwTokens.some(t => hay.includes(t));
          if (g.skuId === kwRaw || (g.barcode && g.barcode === kwRaw)) {
            score += 55; matchedTypes++;
            badges.push({ txt: `✅ SKU/바코드 일치`, cls: '' });
          } else if (allHit) {
            score += 38; matchedTypes++;
            badges.push({ txt: `✅ 품명/키워드 일치`, cls: '' });
          } else if (anyHit) {
            score += 18; matchedTypes++;
            badges.push({ txt: `🔎 키워드 일부일치`, cls: 'tag-info' });
          }
        }

        if (matchedTypes === 0) return;

        // Multi-clue synergy bonus (2개 이상 조건 동시 일치 시 압도적 상단 노출)
        if (matchedTypes >= 2) score += matchedTypes * 22;

        // 현장 상태 보너스: 3F-RECV 미적치, 의심 빈칸, 실사 비어있음/오차, 주변 구역
        if (g.isDock) {
          score += 16;
          badges.push({ txt: '🚚 3F-RECV 미적치', cls: 'tag-warn' });
        }
        if (wmsIslandEmptiesMap && wmsIslandEmptiesMap[g.loc]) {
          score += 14;
          badges.push({ txt: '🕳️ 의심빈칸', cls: 'tag-err' });
        }
        const audSt = auditStateByLocMap && auditStateByLocMap.get(g.loc);
        if (audSt && audSt.state === 'DIFF') {
          score += 14;
          badges.push({ txt: '⚠️ 실사오차랙', cls: 'tag-err' });
        }
        if (typeof isLocConfirmedEmptyByField === 'function' && isLocConfirmedEmptyByField(g.loc)) {
          score += 18;
          badges.push({ txt: '🚨 현장비어있음 확인랙', cls: 'tag-err' });
        }
        const prox = scoreNearZoneBonus(g.zone, nearZones);
        if (prox.pts > 0) {
          score += prox.pts;
          badges.push({ txt: prox.tag, cls: 'tag-info' });
        }

        stockHits.push(Object.assign({}, g, { score, matchedTypes, badges }));
      });

      stockHits.sort((a, b) => b.score - a.score || b.matchedTypes - a.matchedTypes || a.loc.localeCompare(b.loc));

      // 2) 포렌식 출고 취소·미출고 이력 대조
      const cancelHits = [];
      const cancelList = (ghostTraceData && Array.isArray(ghostTraceData.cancelledAllocList)) ? ghostTraceData.cancelledAllocList : [];
      cancelList.forEach(c => {
        let score = 0;
        const badges = [];
        const hay = `${c.loc || ''} ${c.skuId || ''} ${c.skuName || ''} ${c.rmk || ''}`.toUpperCase();
        if (lotQ && hay.includes(lotQ)) { score += 50; badges.push({ txt: '✅ 비고/LOT일치', cls: '' }); }
        if (kwTokens.length > 0 && kwTokens.every(t => hay.includes(t))) { score += 40; badges.push({ txt: '✅ 품목 일치', cls: '' }); }
        if (qtyQ.ea > 0 && Number(c.totalUnpicked) > 0) {
          const uq = Number(c.totalUnpicked);
          if (uq === qtyQ.ea) { score += 55; badges.push({ txt: `✅ 미출고수량 일치(${uq}EA)`, cls: '' }); }
          else if (Math.abs(uq - qtyQ.ea) / Math.max(uq, qtyQ.ea) <= 0.15) { score += 25; badges.push({ txt: `≈ 미출고 근접(${uq}EA)`, cls: 'tag-info' }); }
        }
        if (score <= 0) return;
        const parts = parseCodeParts(c.loc, selectedFloor);
        const prox = scoreNearZoneBonus(parts.zone, nearZones);
        if (prox.pts > 0) { score += prox.pts; badges.push({ txt: prox.tag, cls: 'tag-info' }); }
        cancelHits.push(Object.assign({}, c, { score, badges }));
      });
      cancelHits.sort((a, b) => b.score - a.score);

      // 3) 최근 30일 적치/이동 캐시(putawayTrackRows) 대조
      const putawayHits = [];
      (putawayTrackRows || []).forEach(p => {
        let score = 0;
        const badges = [];
        const origBB = String(p.origBB || '').toUpperCase();
        const pLot = String(p.palletLot || '').toUpperCase();
        const hay = `${p.skuId || ''} ${p.skuName || ''} ${origBB} ${pLot} ${p.toLoc || ''} ${p.finalLoc || ''}`.toUpperCase();
        if (lotQ && ((origBB && origBB.includes(lotQ)) || (pLot && pLot.includes(lotQ)))) {
          score += 60; badges.push({ txt: '✅ LOT/BB 일치', cls: '' });
        }
        if (kwTokens.length > 0 && kwTokens.every(t => hay.includes(t))) {
          score += 38; badges.push({ txt: '✅ 품목 일치', cls: '' });
        }
        if (qtyQ.ea > 0 && Number(p.qty) === qtyQ.ea) {
          score += 48; badges.push({ txt: `✅ 이동수량 일치(${p.qty}EA)`, cls: '' });
        }
        if (score <= 0) return;
        const targetLoc = p.finalLoc || p.toLoc || '';
        const parts = parseCodeParts(targetLoc, selectedFloor);
        const prox = scoreNearZoneBonus(parts.zone, nearZones);
        if (prox.pts > 0) { score += prox.pts; badges.push({ txt: prox.tag, cls: 'tag-info' }); }
        putawayHits.push(Object.assign({}, p, { score, badges, targetLoc }));
      });
      putawayHits.sort((a, b) => b.score - a.score);

      return {
        clueCount,
        stockHits: stockHits.slice(0, 25),
        cancelHits: cancelHits.slice(0, 10),
        putawayHits: putawayHits.slice(0, 12),
        expQ,
        qtyQ,
        nearZones
      };
    }

    async function runDeepHistoryReverseTrace() {
      if (!GAS_API_URL) return;
      const lotQ = String(gtFinderState.lot || '').trim().toUpperCase();
      const kwQ = String(gtFinderState.keyword || '').trim().toUpperCase();
      const localMatch = computeReverseTraceMatches();
      // 가장 강력한 서버 검색어 결정: LOT > 키워드 > 로컬 최상위 매칭 SKU
      let q = lotQ || kwQ;
      if (!q && localMatch.stockHits.length > 0) {
        q = localMatch.stockHits[0].skuId;
      }
      if (!q) {
        showToast('30일 서버 이력 조회를 위해 LOT, 품목명/SKU 중 하나를 입력해 주세요.');
        return;
      }

      gtFinderState.deepLoading = true;
      gtFinderState.deepError = '';
      gtFinderState.deepQuery = q;
      renderGtFinderResultsOnly();

      try {
        const res = await fetch(`${GAS_API_URL}?action=history&q=${encodeURIComponent(q)}&limit=180&t=${Date.now()}`);
        const json = await res.json();
        if (!json || !json.success) throw new Error((json && json.message) || '이력 조회 실패');
        const qtyQ = parseFlexibleQtyClue(gtFinderState.qty);
        const rawItems = Array.isArray(json.items) ? json.items : [];
        // 수량 단서가 있으면 일치 건을 상단으로 정렬
        const scored = rawItems.map(it => {
          let sc = 0;
          const tp = String(it.type || '');
          if (tp.includes('피킹') || tp.includes('출고')) sc += 20;
          else if (tp.includes('이동') || tp.includes('적치')) sc += 12;
          const iq = Math.abs(Number(it.qty) || 0);
          if (qtyQ.ea > 0 && iq === qtyQ.ea) sc += 50;
          else if (qtyQ.ea > 0 && iq > 0 && Math.abs(iq - qtyQ.ea) / Math.max(iq, qtyQ.ea) <= 0.15) sc += 20;
          return Object.assign({}, it, { _rtScore: sc });
        });
        scored.sort((a, b) => b._rtScore - a._rtScore);
        gtFinderState.deepItems = scored.slice(0, 25);
        const ar = json.archiveRange || {};
        gtFinderState.deepSpanText = (ar.oldestDate && ar.newestDate)
          ? `${ar.oldestDate} ~ ${ar.newestDate} (${rawItems.length}건)`
          : `${rawItems.length}건`;
      } catch (err) {
        gtFinderState.deepError = err && err.message ? err.message : '서버 이력 조회 실패';
        gtFinderState.deepItems = [];
      } finally {
        gtFinderState.deepLoading = false;
        renderGtFinderResultsOnly();
      }
    }

    async function handleGtFinderPhotoOcr(evt) {
      const file = evt && evt.target && evt.target.files && evt.target.files[0];
      if (evt && evt.target) evt.target.value = '';
      if (!file) return;

      gtFinderState.ocrMsg = '⏳ 사진에서 LOT · 유통기한 · 수량 글자 판독 중... (2~4초)';
      renderGtFinderResultsOnly();
      const ocrStatusEl = document.getElementById('gtFinderOcrStatus');
      if (ocrStatusEl) ocrStatusEl.textContent = gtFinderState.ocrMsg;

      try {
        if (typeof Tesseract === 'undefined') {
          throw new Error('글자 인식 엔진(Tesseract) 로딩 중입니다. 잠시 후 다시 시도하세요.');
        }
        const dataUrl = await new Promise((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(fr.result);
          fr.onerror = reject;
          fr.readAsDataURL(file);
        });
        const img = await new Promise((resolve, reject) => {
          const im = new Image();
          im.onload = () => resolve(im);
          im.onerror = reject;
          im.src = dataUrl;
        });

        const canvas = document.createElement('canvas');
        const maxW = 1500;
        const scale = img.width > maxW ? (maxW / img.width) : 1;
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        const idata = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const d = idata.data;
        for (let i = 0; i < d.length; i += 4) {
          const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          const c = Math.max(0, Math.min(255, (g - 128) * 1.45 + 128));
          d[i] = c; d[i + 1] = c; d[i + 2] = c;
        }
        ctx.putImageData(idata, 0, 0);

        if (!ocrWorkerInstance) ocrWorkerInstance = await Tesseract.createWorker('eng');
        const ret = await ocrWorkerInstance.recognize(canvas);
        const rawText = String((ret && ret.data && ret.data.text) || '').toUpperCase();

        // 1) 유통기한 추출 (2029-08-30, 29.8.30, 20290830 등)
        let foundExp = '';
        const expM = rawText.match(/\b(20[2-3]\d[.\-\/]\d{1,2}[.\-\/]\d{1,2})\b/)
          || rawText.match(/\b([2-3]\d[.\-\/]\d{1,2}[.\-\/]\d{1,2})\b/)
          || rawText.match(/\b(20[2-3]\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))\b/);
        if (expM) {
          const parsedE = parseFlexibleExpClue(expM[1]);
          foundExp = parsedE.full || expM[1];
        }

        // 2) 파렛트/LOT 패턴 추출 (BB..., 또는 영숫자 혼합 5~12자리)
        let foundLot = '';
        const bbM = rawText.match(/\b(BB\d{8,14})\b/);
        if (bbM) {
          foundLot = bbM[1];
        } else {
          const lotTokens = rawText.match(/\b(?=[A-Z0-9]{5,12}\b)(?=.*[A-Z])(?=.*\d)[A-Z0-9]{5,12}\b/g) || [];
          const filtered = lotTokens.filter(t => !/^20[2-3]\d/.test(t) && !/^(BOX|PCS|LOT|EXP|QTY|DATE|MADE|KOREA|WMS|3F|2F|1F)$/.test(t));
          if (filtered.length > 0) foundLot = filtered[0];
        }

        // 3) 880 바코드 또는 EA 수량 추출
        let foundKw = '';
        const bcM = rawText.match(/\b(880\d{10})\b/);
        if (bcM) foundKw = bcM[1];

        let foundQty = '';
        const qtyM = rawText.match(/\b(\d{1,2}[,.]\d{3})\b/) || rawText.match(/\b(\d{1,5})\s*(?:EA|PCS)\b/);
        if (qtyM) foundQty = qtyM[1].replace(/[,.]/g, '');

        const picked = [];
        if (foundLot) { gtFinderState.lot = foundLot; picked.push(`LOT:${foundLot}`); }
        if (foundExp) { gtFinderState.exp = foundExp; picked.push(`유통:${foundExp}`); }
        if (foundQty) { gtFinderState.qty = foundQty; picked.push(`수량:${foundQty}`); }
        if (foundKw)  { gtFinderState.keyword = foundKw; picked.push(`바코드:${foundKw}`); }

        gtFinderState.ocrMsg = picked.length > 0
          ? `✅ 자동 추출 완료 (${picked.join(' · ')}) — 틀린 글자만 수정해 주세요.`
          : `⚠️ 명확한 LOT/날짜를 못 찾았습니다. 인식 텍스트: ${rawText.replace(/\s+/g, ' ').slice(0, 60)}`;

        // Sync DOM inputs & refresh results
        const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
        setVal('gtFinderLot', gtFinderState.lot);
        setVal('gtFinderExp', gtFinderState.exp);
        setVal('gtFinderQty', gtFinderState.qty);
        setVal('gtFinderKw', gtFinderState.keyword);
        if (ocrStatusEl) ocrStatusEl.textContent = gtFinderState.ocrMsg;
        renderGtFinderResultsOnly();
      } catch (err) {
        gtFinderState.ocrMsg = '❌ 사진 판독 오류: ' + (err && err.message ? err.message : '알 수 없는 오류');
        if (ocrStatusEl) ocrStatusEl.textContent = gtFinderState.ocrMsg;
      }
    }

    function openFinderTargetMerge(skuId, palletId) {
      if (typeof setSmartPutawayMode === 'function') {
        smartPutawayMode = 'MERGE';
        try { localStorage.setItem(SMART_PUTAWAY_MODE_KEY, 'MERGE'); } catch (e) {}
      }
      openSkuLocationsModal(skuId, palletId || '');
    }

    function renderGtFinderResultsOnly() {
      const box = document.getElementById('gtFinderResultsBox');
      if (!box) return;
      const res = computeReverseTraceMatches();
      const cntEl = document.getElementById('gtCntFinder');
      const totalHits = res.stockHits.length + res.cancelHits.length + res.putawayHits.length;
      if (cntEl) cntEl.textContent = res.clueCount > 0 ? String(totalHits) : 'NEW';

      if (res.clueCount === 0) {
        box.innerHTML = `
          <div class="card" style="padding:14px; text-align:center; color:#94a3b8; font-size:12px; line-height:1.55;">
            <div style="font-size:13px; font-weight:900; color:#e2e8f0; margin-bottom:4px;">박스에 보이는 단서 1개 이상 입력하거나 사진을 찍어보세요</div>
            예) 손글씨 LOT <b style="color:#7dd3fc;">2F245H</b> · 유통기한 <b style="color:#7dd3fc;">29.8.30</b> · 수량 <b style="color:#7dd3fc;">6078</b> 또는 <b style="color:#7dd3fc;">2B</b> · 품명 <b style="color:#7dd3fc;">코스메카</b><br>
            주변 구역(<b style="color:#7dd3fc;">G09~G13</b>)을 함께 적으면 가까운 랙에 가산점이 붙습니다.
          </div>
        `;
        return;
      }

      let html = '';

      // A. 현재 전산재고(랙 + 3F-RECV) 매칭 결과
      html += `
        <div class="rt-sec-hd">
          <span>📦 현재 창고 전산재고 · 도크 매칭 (${res.stockHits.length}건)</span>
          <span style="font-size:10px; color:#94a3b8;">확률 높은 순</span>
        </div>
      `;
      if (res.stockHits.length === 0) {
        html += `<div class="card" style="padding:10px; color:#fde68a; font-size:11.5px; margin-bottom:6px; border:1px solid rgba(245,158,11,0.38);">현재 랙/도크 전산재고에서 일치 건이 없습니다. 이미 피킹·출고되어 빠진 물량일 수 있으니 아래 <b>30일 서버 이력 심층 역추적</b>을 눌러보세요.</div>`;
      } else {
        html += res.stockHits.map((h, idx) => {
          const isHigh = (h.score >= 85 || h.matchedTypes >= 2);
          const safeLoc = h.loc.replace(/'/g, "\\'");
          const safeSku = h.skuId.replace(/'/g, "\\'");
          const safePal = String(h.palletId || '').replace(/'/g, "\\'");
          const qtyBox = typeof formatQtyBoxSummary === 'function' ? formatQtyBoxSummary(h.sysQty, h.packQty) : `${h.sysQty}EA`;
          const badgeHtml = h.badges.map(b => `<span class="rt-clue-tag ${b.cls}">${escapeHtml(b.txt)}</span>`).join('');
          return `
            <div class="rt-hit-card ${isHigh ? 'is-high' : ''}">
              <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:6px; margin-bottom:4px;">
                <div>
                  <strong style="font-size:14.5px; color:#f8fafc;">${idx === 0 && isHigh ? '🎯 ' : ''}${escapeHtml(h.loc)}</strong>
                  ${h.palletId ? `<span style="font-size:11.5px; color:#7dd3fc; font-weight:800; margin-left:5px;">${escapeHtml(h.palletId)}</span>` : ''}
                </div>
                <span class="rt-score-pill ${isHigh ? 'is-high' : ''}">${isHigh ? '유력 후보' : '후보'} · ${h.score}점</span>
              </div>
              <div class="rt-clue-badges">${badgeHtml}</div>
              <div style="font-size:12px; font-weight:800; color:#e2e8f0;">[${escapeHtml(h.skuId)}] ${escapeHtml(h.skuName || '')}</div>
              <div style="font-size:11px; color:#94a3b8; margin-top:2px;">
                수량: <b style="color:#f8fafc;">${h.sysQty.toLocaleString()}EA</b> (${escapeHtml(qtyBox)}${h.packQty > 1 ? `, 입수 ${h.packQty}` : ''}) ·
                유통: <b style="color:#fde68a;">${escapeHtml(h.expDate || '-')}</b>${h.lot ? ` · 입고LOT ${escapeHtml(h.lot)}` : ''}
              </div>
              <div class="rt-actions">
                ${!h.isDock ? `<button type="button" class="btn-xs" style="background:rgba(16,185,129,0.16); border-color:rgba(16,185,129,0.5); color:#6ee7b7;" onclick="jumpToRecommendedRackOnMap('${safeLoc}')">🗺️ 지도</button>` : ''}
                ${!h.isDock ? `<button type="button" class="btn-xs" style="background:rgba(56,189,248,0.14); border-color:rgba(56,189,248,0.45); color:#7dd3fc;" onclick="closeGhostTraceModal(); openAuditModalForCode('${safeLoc}')">🔎 실사확인</button>` : ''}
                <button type="button" class="btn-xs" style="background:rgba(168,85,247,0.18); border-color:rgba(192,132,252,0.5); color:#e9d5ff;" onclick="openFinderTargetMerge('${safeSku}', '${safePal}')">🧩 합적·위치</button>
                <button type="button" class="btn-xs" style="background:rgba(148,163,184,0.14); border-color:rgba(148,163,184,0.4); color:#e2e8f0;" onclick="openHistoryModal('${safePal || safeLoc}')">📜 30일이력</button>
                ${!h.isDock ? `<button type="button" class="btn-xs" style="background:rgba(239,68,68,0.16); border-color:rgba(248,113,113,0.52); color:#fca5a5;" onclick="openSuspectDispatchModal('${safeLoc}', '바닥파렛트 원위치', '[${safeSku}] ${String(h.palletId || h.lot || '').replace(/'/g, "\\'")} 역추적 확인')">📣 지시</button>` : ''}
              </div>
            </div>
          `;
        }).join('');
      }

      // B. 출고 취소·미출고 랙 매칭 (피킹 후 바닥 방치/회수 의심)
      if (res.cancelHits.length > 0) {
        html += `<div class="rt-sec-hd"><span>🚨 출고 취소 · 미출고 랙 일치 (${res.cancelHits.length}건)</span><span style="font-size:10px; color:#fca5a5;">피킹 후 복귀 누락 의심</span></div>`;
        html += res.cancelHits.map(c => {
          const safeLoc = String(c.loc || '').replace(/'/g, "\\'");
          const safeSku = String(c.skuId || '').replace(/'/g, "\\'");
          const badgeHtml = c.badges.map(b => `<span class="rt-clue-tag ${b.cls}">${escapeHtml(b.txt)}</span>`).join('');
          return `
            <div class="rt-hit-card is-cancel">
              <div style="display:flex; justify-content:space-between; align-items:center; gap:5px; margin-bottom:4px;">
                <strong style="font-size:14px; color:#f8fafc;">⚠️ 원 피킹랙: ${escapeHtml(c.loc)}</strong>
                <strong style="font-size:12px; color:#fca5a5;">미출고 ${(Number(c.totalUnpicked) || 0).toLocaleString()}EA</strong>
              </div>
              <div class="rt-clue-badges">${badgeHtml}</div>
              <div style="font-size:12px; font-weight:800; color:#e2e8f0;">[${escapeHtml(c.skuId)}] ${escapeHtml(c.skuName || '')}</div>
              <div style="font-size:11px; color:#94a3b8; margin-top:2px;">취소일시: ${escapeHtml(c.lastDt || '-')} · 현재랙재고: ${(Number(c.curLocQty) || 0).toLocaleString()}EA</div>
              <div class="rt-actions">
                <button type="button" class="btn-xs" style="background:rgba(16,185,129,0.16); border-color:rgba(16,185,129,0.5); color:#6ee7b7;" onclick="jumpToRecommendedRackOnMap('${safeLoc}')">🗺️ 지도</button>
                <button type="button" class="btn-xs" style="background:rgba(168,85,247,0.18); border-color:rgba(192,132,252,0.5); color:#e9d5ff;" onclick="openFinderTargetMerge('${safeSku}', '')">🧩 합적·위치</button>
                <button type="button" class="btn-xs" style="background:rgba(148,163,184,0.14); border-color:rgba(148,163,184,0.4); color:#e2e8f0;" onclick="openHistoryModal('${safeLoc}')">📜 30일이력</button>
              </div>
            </div>
          `;
        }).join('');
      }

      // C. 최근 30일 적치/이동 캐시 매칭
      if (res.putawayHits.length > 0) {
        html += `<div class="rt-sec-hd"><span>🚚 최근 적치 · 이동 기록 일치 (${res.putawayHits.length}건)</span></div>`;
        html += res.putawayHits.map(p => {
          const safeLoc = String(p.targetLoc || '').replace(/'/g, "\\'");
          const safeSku = String(p.skuId || '').replace(/'/g, "\\'");
          const badgeHtml = p.badges.map(b => `<span class="rt-clue-tag ${b.cls}">${escapeHtml(b.txt)}</span>`).join('');
          return `
            <div class="rt-hit-card is-hist">
              <div style="display:flex; justify-content:space-between; align-items:center; gap:5px; margin-bottom:3px;">
                <strong style="font-size:13px; color:#e9d5ff;">${escapeHtml(p.fromLoc || 'RECV')} → ${escapeHtml(p.targetLoc || '-')}</strong>
                <strong style="font-size:12px; color:#f8fafc;">${(Number(p.qty) || 0).toLocaleString()}EA</strong>
              </div>
              <div class="rt-clue-badges">${badgeHtml}</div>
              <div style="font-size:11.5px; font-weight:800; color:#e2e8f0;">[${escapeHtml(p.skuId)}] ${escapeHtml(p.skuName || '')}</div>
              <div style="font-size:10.5px; color:#94a3b8; margin-top:2px;">일시: ${escapeHtml(p.ymd || '')} ${escapeHtml(p.hhmm || '')} · LOT: ${escapeHtml(p.palletLot || p.origBB || '-')} · 👤 ${escapeHtml(p.worker || '-')}</div>
              <div class="rt-actions">
                ${p.targetLoc ? `<button type="button" class="btn-xs" style="background:rgba(16,185,129,0.16); border-color:rgba(16,185,129,0.5); color:#6ee7b7;" onclick="jumpToRecommendedRackOnMap('${safeLoc}')">🗺️ 지도</button>` : ''}
                <button type="button" class="btn-xs" style="background:rgba(168,85,247,0.18); border-color:rgba(192,132,252,0.5); color:#e9d5ff;" onclick="openFinderTargetMerge('${safeSku}', '${String(p.palletLot || '').replace(/'/g, "\\'")}')">🧩 합적·위치</button>
              </div>
            </div>
          `;
        }).join('');
      }

      // D. 30일 서버 이동·피킹 전체 이력 심층 조회 영역
      const deepBtnLabel = gtFinderState.deepLoading
        ? '⏳ 30일 서버 이력(피킹·이동·입고) 조회 중...'
        : '📜 30일 서버 이력까지 심층 역추적 (이미 출고·이동된 파렛트 원위치 찾기)';
      html += `
        <div style="margin-top:9px;">
          <button type="button" class="btn btn-audit" style="width:100%; padding:9px; font-size:12px; background:linear-gradient(135deg, #1d4ed8, #0369a1);" onclick="runDeepHistoryReverseTrace()" ${gtFinderState.deepLoading ? 'disabled' : ''}>
            ${deepBtnLabel}
          </button>
        </div>
      `;

      if (gtFinderState.deepError) {
        html += `<div class="card" style="margin-top:6px; padding:8px; color:#fca5a5; font-size:11.5px;">❌ ${escapeHtml(gtFinderState.deepError)}</div>`;
      } else if (gtFinderState.deepQuery && !gtFinderState.deepLoading) {
        html += `<div class="rt-sec-hd"><span>📜 서버 30일 이력 역추적 [${escapeHtml(gtFinderState.deepQuery)}]</span><span style="font-size:10px; color:#94a3b8;">${escapeHtml(gtFinderState.deepSpanText)}</span></div>`;
        if (gtFinderState.deepItems.length === 0) {
          html += `<div class="card" style="padding:10px; color:#94a3b8; font-size:11.5px; text-align:center;">최근 30일 서버 이력에서 [${escapeHtml(gtFinderState.deepQuery)}] 일치 기록이 없습니다.</div>`;
        } else {
          html += gtFinderState.deepItems.map(it => {
            const origLoc = (it.fromLoc && !isDockRecvLoc(it.fromLoc)) ? it.fromLoc : (it.toLoc || '');
            const safeLoc = String(origLoc || '').replace(/'/g, "\\'");
            const safeSku = String(it.skuId || '').replace(/'/g, "\\'");
            const isPick = String(it.type || '').includes('피킹') || String(it.type || '').includes('출고');
            return `
              <div class="rt-hit-card ${isPick ? 'is-cancel' : 'is-hist'}">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:5px; margin-bottom:2px;">
                  <span class="rt-clue-tag ${isPick ? 'tag-err' : 'tag-info'}">${escapeHtml(it.type || '이력')}</span>
                  <strong style="font-size:12px; color:#f8fafc;">${Math.abs(Number(it.qty) || 0).toLocaleString()} EA</strong>
                </div>
                <div style="font-size:13px; font-weight:900; color:#f8fafc;">${escapeHtml(it.fromLoc || '-')} → ${escapeHtml(it.toLoc || '-')}</div>
                <div style="font-size:11.5px; font-weight:800; color:#cbd5e1; margin-top:2px;">[${escapeHtml(it.skuId || '-')}] ${escapeHtml(it.skuName || '')}</div>
                <div style="font-size:10.5px; color:#94a3b8; margin-top:2px;">${escapeHtml(it.dt || '-')} · LOT: ${escapeHtml(it.palletId || it.lot || '-')} · 👤 ${escapeHtml(it.worker || '-')}</div>
                <div class="rt-actions">
                  ${origLoc ? `<button type="button" class="btn-xs" style="background:rgba(16,185,129,0.16); border-color:rgba(16,185,129,0.5); color:#6ee7b7;" onclick="jumpToRecommendedRackOnMap('${safeLoc}')">🗺️ ${escapeHtml(origLoc.replace(/^3F-/, ''))}</button>` : ''}
                  ${it.skuId ? `<button type="button" class="btn-xs" style="background:rgba(168,85,247,0.18); border-color:rgba(192,132,252,0.5); color:#e9d5ff;" onclick="openFinderTargetMerge('${safeSku}', '${String(it.palletId || '').replace(/'/g, "\\'")}')">🧩 합적·위치</button>` : ''}
                </div>
              </div>
            `;
          }).join('');
        }
      }

      box.innerHTML = html;
    }

    function renderGtFinderPanel(body) {
      // 이미 역추적 입력 폼이 떠 있으면 입력 포커스를 깨지 않고 결과 영역만 갱신!
      if (document.getElementById('gtFinderResultsBox')) {
        renderGtFinderResultsOnly();
        return;
      }
      body.innerHTML = `
        <div class="gt-guide-banner">
          <b>미확인 파렛트 역추적:</b> 바닥에 방치된 파렛트의 <b>손글씨 LOT · 유통기한 · 수량 · 품명</b> 중 아는 단서만 입력하면 현재 전산랙·3F-RECV·출고취소·30일 피킹이력을 한 번에 역추적합니다.
        </div>
        <div class="rt-form-card">
          <div class="rt-ocr-row">
            <button type="button" class="rt-ocr-btn" onclick="document.getElementById('gtFinderCamInput').click()">📷 라벨·손글씨 촬영 추출</button>
            <button type="button" class="rt-ocr-btn" style="background:rgba(56,189,248,0.14); color:#7dd3fc; border-color:rgba(56,189,248,0.45);" onclick="document.getElementById('gtFinderGalInput').click()">🖼️ 앨범 사진 추출</button>
            <button type="button" class="btn-xs" style="padding:7px 9px; color:#cbd5e1;" onclick="clearGtFinderClues()">초기화</button>
            <input type="file" id="gtFinderCamInput" accept="image/*" capture="environment" style="display:none;" onchange="handleGtFinderPhotoOcr(event)">
            <input type="file" id="gtFinderGalInput" accept="image/*" style="display:none;" onchange="handleGtFinderPhotoOcr(event)">
          </div>
          <div id="gtFinderOcrStatus" class="rt-ocr-status">${escapeHtml(gtFinderState.ocrMsg || '')}</div>

          <div class="rt-grid-2">
            <div class="rt-field">
              <label for="gtFinderLot">LOT / 파렛트 ID (일부 가능)</label>
              <input type="text" id="gtFinderLot" value="${escapeHtml(gtFinderState.lot)}" placeholder="예: 2F245H, BB2612" style="text-transform:uppercase;" oninput="onGtFinderFieldInput('lot', this.value)">
            </div>
            <div class="rt-field">
              <label for="gtFinderExp">유통기한 (자유형식)</label>
              <input type="text" id="gtFinderExp" value="${escapeHtml(gtFinderState.exp)}" placeholder="예: 29.8.30 / 2908" oninput="onGtFinderFieldInput('exp', this.value)">
            </div>
          </div>

          <div class="rt-grid-2">
            <div class="rt-field">
              <label for="gtFinderQty">수량 (EA 또는 박스)</label>
              <input type="text" id="gtFinderQty" value="${escapeHtml(gtFinderState.qty)}" placeholder="예: 6078 / 14 / 2B" oninput="onGtFinderFieldInput('qty', this.value)">
            </div>
            <div class="rt-field">
              <label for="gtFinderNear">주변 구역 (선택·가산점)</label>
              <input type="text" id="gtFinderNear" value="${escapeHtml(gtFinderState.nearZone)}" placeholder="예: G09~G13" style="text-transform:uppercase;" oninput="onGtFinderFieldInput('nearZone', this.value)">
            </div>
          </div>

          <div class="rt-field">
            <label for="gtFinderKw">품목명 · SKU · 바코드 · 제조사 키워드</label>
            <input type="text" id="gtFinderKw" value="${escapeHtml(gtFinderState.keyword)}" placeholder="예: 코스메카, 멜락신, 8809..." oninput="onGtFinderFieldInput('keyword', this.value)">
          </div>
        </div>

        <div id="gtFinderResultsBox"></div>
      `;
      renderGtFinderResultsOnly();
    }

    function renderGhostTraceBody() {
      const body = document.getElementById('ghostTraceBody');
      if (!body) return;

      if (ghostTraceTab === 'FINDER') {
        renderGtFinderPanel(body);
        return;
      }

      if (ghostTraceTab === 'EXCL') {
        const list = Array.isArray(wmsExclusionsRaw) ? wmsExclusionsRaw : [];
        const activeItems = list.filter(x => x.active !== false && x.status !== '수동해제' && x.status !== '해소완료(자동해제)');
        const closedItems = list.filter(x => x.active === false || x.status === '수동해제' || x.status === '해소완료(자동해제)');
        body.innerHTML = `
          <div class="gt-guide-banner">
            <b>제외 설정 안내:</b> 입고오류존이나 정상 피킹·반품 구역을 등록하면 추적 목록과 경보에서 자동으로 빠집니다. (예: <b>3F-PICK*</b> 입력 시 해당 구역 전체 제외)
          </div>
          <div class="card" style="background:rgba(99,102,241,0.10); border:1px solid rgba(129,140,248,0.45); padding:10px; margin-bottom:9px;">
            <div style="font-size:12px; font-weight:900; color:#a5b4fc; margin-bottom:6px;">➕ 제외할 파렛트 · 구역 추가</div>
            <div class="row-flex" style="gap:5px; margin-bottom:5px;">
              <select id="gtExclType" style="width:110px; padding:6px 5px; font-size:11.5px; font-weight:800;">
                <option value="파렛트">파렛트(BB/LOT)</option>
                <option value="로케이션범위">로케이션범위</option>
                <option value="로케이션">구역·로케이션</option>
                <option value="전표">ASN 전표번호</option>
              </select>
              <input type="text" id="gtExclTarget" placeholder="예: 3F-PICK* 또는 3F-G02-01-01~3F-G02-08-06" style="padding:6px 8px; font-size:12px; text-transform:uppercase;">
            </div>
            <div class="row-flex" style="gap:5px;">
              <select id="gtExclReason" style="width:115px; padding:6px 5px; font-size:11.5px; font-weight:800;">
                <option value="파손입고">파손입고(미확정)</option>
                <option value="과입고대기">과입고(전산대기)</option>
                <option value="입고오류존">입고오류존</option>
                <option value="반품회수">반품/회수</option>
                <option value="영구제외">정상구역(영구제외)</option>
              </select>
              <input type="text" id="gtExclNote" placeholder="비고 (선택)" style="padding:6px 8px; font-size:12px;">
              <button type="button" class="btn-xs" style="background:#0284c7; color:#fff; border-color:#38bdf8; padding:6px 10px;" onclick="submitExclusionFromForm()">등록</button>
            </div>
          </div>
          <div style="font-size:11.5px; font-weight:900; color:#cbd5e1; margin-bottom:6px;">적용중인 제외 규칙 (${activeItems.length}건)</div>
          ${activeItems.length === 0
            ? '<div class="card" style="text-align:center; color:#94a3b8; font-size:12px;">등록된 제외 기준이 없습니다.</div>'
            : activeItems.map(it => {
                const safeT = String(it.target || '').replace(/'/g, "\\'");
                return `
                  <div class="gt-card gt-excl">
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
                      <div>
                        <span class="badge badge-extra" style="margin-left:0;">${escapeHtml(it.type)}</span>
                        <strong style="font-size:13px; color:#f8fafc; margin-left:4px;">${escapeHtml(it.target)}</strong>
                      </div>
                      <button type="button" class="btn-mini" onclick="removeExclusionRule('${safeT}')">해제</button>
                    </div>
                    <div style="font-size:11px; color:#94a3b8; margin-top:3px;">
                      사유: <b style="color:#cbd5e1;">${escapeHtml(it.reason || '-')}</b>${it.note ? ` · ${escapeHtml(it.note)}` : ''}${it.regAt ? ` · ${escapeHtml(it.regAt.slice(5, 16))}` : ''}
                    </div>
                  </div>
                `;
              }).join('')}
          ${closedItems.length > 0 ? `<div style="font-size:11px; color:#64748b; margin-top:8px;">✓ 해제 완료 이력 ${closedItems.length}건</div>` : ''}
        `;
        return;
      }

      if (ghostTraceLoading && !ghostTraceData) {
        body.innerHTML = `<div class="card" style="text-align:center; padding:26px; font-weight:800; color:#7dd3fc;">⏳ 유령재고 의심 위치 분석 중...</div>`;
        return;
      }
      if (!ghostTraceData) {
        body.innerHTML = `<div class="card" style="text-align:center; padding:20px;"><button type="button" class="btn btn-primary" style="background:#0284c7;" onclick="fetchGhostTraceData(false)">유령재고 분석 결과 불러오기</button></div>`;
        return;
      }

      const renderCandButtons = (locs) => {
        if (!locs || locs.length === 0) return `<div style="font-size:11px; color:#94a3b8; margin-top:5px;">주변 의심 빈칸 후보 없음</div>`;
        let checkedCnt = 0;
        const btns = locs.map(c => {
          const doneEmpty = isLocConfirmedEmptyByField(c);
          if (doneEmpty) checkedCnt++;
          const st = doneEmpty ? 'opacity:0.45; text-decoration:line-through; border-color:#475569; color:#64748b; background:#0f172a;' : '';
          return `<button type="button" class="gt-cand-btn" style="${st}" onclick="jumpGhostLocTo2DMap('${c.replace(/'/g, "\\'")}')">${doneEmpty ? '✓빈칸확인 ' : '📍 '}${escapeHtml(c)}</button>`;
        }).join('');
        const reNote = (checkedCnt > 0 && checkedCnt < locs.length)
          ? `<div style="font-size:11px; color:#5eead4; font-weight:800; margin-top:4px;">✓ ${checkedCnt}칸 비어있음 확인 → 남은 ${locs.length - checkedCnt}칸을 집중 확인하세요</div>`
          : '';
        return `<div style="font-size:11px; color:#cbd5e1; font-weight:800; margin-top:6px;">확인해 볼 빈칸 후보:</div><div class="gt-cand-wrap" style="margin-top:4px;">${btns}</div>${reNote}`;
      };

      const renderSwapButtons = (swaps) => {
        if (!swaps || swaps.length === 0) return '';
        return `<div style="font-size:11px; color:#cbd5e1; font-weight:800; margin-top:7px;">함께 확인해 볼 인접 랙 (오적치·자리바뀜 의심):</div><div class="gt-swap-row" style="margin-top:4px;">${swaps.map(sw => {
          const safeL = String(sw.loc || '').replace(/'/g, "\\'");
          const shortL = String(sw.loc || '').replace(/^3F-/, '');
          const lbl = translateSwapLabelPlain(sw.label);
          return `<button type="button" class="gt-swap-btn" onclick="closeGhostTraceModal(); openAuditModalForCode('${safeL}')">${escapeHtml(lbl)} ${escapeHtml(shortL)}</button>`;
        }).join('')}</div>`;
      };

      if (ghostTraceTab === 'ISLAND') {
        const rawList = (ghostTraceData.islandList || []).slice();
        const checkedEmptyCnt = rawList.filter(it => isLocConfirmedEmptyByField(it.loc)).length;
        const activeList = rawList.filter(it => !isLocConfirmedEmptyByField(it.loc));
        if (gtIslandSortMode === 'KOOPMAN') {
          activeList.sort((a, b) => (Number(b.koopman) || 0) - (Number(a.koopman) || 0) || (Number(b.probPct) || 0) - (Number(a.probPct) || 0));
        } else {
          activeList.sort((a, b) => (Number(b.probPct) || 0) - (Number(a.probPct) || 0) || (Number(b.koopman) || 0) - (Number(a.koopman) || 0));
        }

        const guideBanner = `
          <div class="gt-guide-banner">
            <b>전산은 빈칸인데 실물이 꽂혀 있을 가능성이 높은 자리</b>입니다. <b>[확인 쉬운순]</b>을 누르면 걸어서 바로 볼 수 있는 <b>1~2단</b>부터 정렬됩니다. 비어있음을 확인하면 실사 창에서 <b>[0 (일치)]</b>로 저장해 목록에서 지우세요.
          </div>
        `;
        const sortBar = `
          <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-bottom:8px; flex-wrap:wrap;">
            <div class="status-seg" style="flex:1;">
              <button type="button" class="seg-btn ${gtIslandSortMode === 'PROB' ? 'active' : ''}" style="flex:1;" onclick="setGtIslandSort('PROB')">🚨 의심도 높은순</button>
              <button type="button" class="seg-btn ${gtIslandSortMode === 'KOOPMAN' ? 'active' : ''}" style="flex:1;" onclick="setGtIslandSort('KOOPMAN')">🚶 확인 쉬운순 (저단 우선)</button>
            </div>
            ${checkedEmptyCnt > 0 ? `<span style="font-size:11px; color:#5eead4; font-weight:800;">✓확인완료 ${checkedEmptyCnt}칸 제외</span>` : ''}
          </div>
        `;
        if (activeList.length === 0) {
          body.innerHTML = guideBanner + sortBar + `<div class="card" style="text-align:center; padding:22px; background:rgba(34,197,94,0.10); color:#4ade80; font-weight:900;">✅ 확인할 의심 빈칸이 모두 완료되었습니다!</div>`;
          return;
        }
        body.innerHTML = guideBanner + sortBar + activeList.map((it, idx) => {
          const safeL = String(it.loc || '').replace(/'/g, "\\'");
          const pr = Number(it.probPct) || 0;
          const sw = Number(it.skipWave) || 0;
          const tier = Number(it.tier) || parseInt(parseCodeParts(it.loc, '3F').level, 10) || 1;

          let tierCls = 'easy';
          let tierLbl = `🚶 ${tier}단 · 바로 확인`;
          if (tier === 3) { tierCls = 'mid'; tierLbl = `👀 ${tier}단 · 시야 확인`; }
          else if (tier >= 4) { tierCls = 'high'; tierLbl = `🚜 ${tier}단 · 지게차 필요`; }

          const levelLabel = pr >= 85 ? '매우 높음' : (pr >= 65 ? '높음' : '보통');
          const reasons = buildPlainIslandReasons(it);
          const pDisp = (it.poisP !== undefined && it.poisP < 1) ? (it.poisP < 0.001 ? '<0.001' : Number(it.poisP).toFixed(3)) : '-';

          return `
            <div class="gt-card gt-island" style="${pr >= 75 || sw >= 2 ? 'border-left-color:#ef4444; background:rgba(239,68,68,0.08);' : 'border-left-color:#a855f7;'}">
              <div class="gt-plain-head">
                <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                  <span class="gt-rank-num ${idx < 10 ? 'top' : ''}">#${idx + 1}</span>
                  <span class="gt-loc-title">${escapeHtml(it.loc)}</span>
                  <span class="gt-prob-pill ${pr >= 75 ? 'high' : ''}">의심 ${pr}% · ${levelLabel}</span>
                </div>
                <span class="gt-tier-pill ${tierCls}">${tierLbl}</span>
              </div>

              <ul class="gt-plain-reasons">
                ${reasons.map(r => `<li class="${r.key ? 'key-clue' : ''}"><span class="r-dot"></span><span>${escapeHtml(r.text)}</span></li>`).join('')}
              </ul>

              <details class="gt-math-details">
                <summary>상세 통계 수치 보기 ▾</summary>
                <div class="gt-math-box">
                  베이즈 추정확률: ${pr}% · 포아송 p값: ${pDisp} · 좌우 주변 평균 적치: ${it.lambda || 0}회 · 본인 칸 적치: ${it.selfArrivals || 0}회 · 효율점수(ROI): ${it.koopman || 0} (단수비용 ${it.checkCost || 1}) · 최종도착: ${escapeHtml(it.lastArrival || '없음')}
                </div>
              </details>

              <div style="display:flex; gap:6px; margin-top:8px;">
                <button type="button" class="btn-xs" style="flex:1; padding:8px 6px; background:rgba(56,189,248,0.12); border-color:rgba(56,189,248,0.45); color:#7dd3fc;" onclick="jumpGhostLocTo2DMap('${safeL}')">🗺️ 2D지도 위치보기</button>
                <button type="button" class="btn-xs" style="flex:1; padding:8px 6px; background:rgba(20,184,166,0.14); border-color:rgba(45,212,191,0.45); color:#5eead4;" onclick="closeGhostTraceModal(); openAuditModalForCode('${safeL}')">🔍 확인 · 실사등록</button>
                <button type="button" class="btn-xs" style="padding:8px 9px; background:rgba(239,68,68,0.16); border-color:rgba(248,113,113,0.52); color:#fca5a5;" onclick="openSuspectDispatchModal('${safeL}', '실물 유무 확인', '포렌식 의심빈칸 현장확인')">📣 지시</button>
              </div>
            </div>
          `;
        }).join('');
      } else if (ghostTraceTab === 'RECV') {
        const list = ghostTraceData.recvSuspects || [];
        const hdr = `<div class="gt-guide-banner"><b>도크 대기(3F-RECV) 장기 잔류:</b> 검수는 끝났지만 전산상 적치가 안 된 파렛트입니다. 이미 랙에 꽂혔을 가능성이 높으므로 아래 <b>빈칸 후보</b>를 확인하세요.</div>`;
        if (list.length === 0) {
          body.innerHTML = hdr + `<div class="card" style="text-align:center; padding:22px; background:rgba(34,197,94,0.10); color:#4ade80; font-weight:900;">✅ 3F-RECV 장기 잔류 파렛트 0건!</div>`;
          return;
        }
        body.innerHTML = hdr + list.map(x => {
          const safePal = String(x.palletId || '').replace(/'/g, "\\'");
          const safeSku = String(x.skuId || '').replace(/'/g, "\\'");
          const elimBadge = (x.eliminatedCnt > 0) ? `<span class="badge badge-ok" style="margin-left:2px;">무관한 칸 ${x.eliminatedCnt}곳 제외</span>` : '';
          return `
            <div class="gt-card">
              <div style="display:flex; justify-content:space-between; align-items:center; gap:5px; flex-wrap:wrap; margin-bottom:4px;">
                <div>
                  <span class="badge badge-diff" style="margin-left:0;">입고 ${escapeHtml(x.eventDate)}${x.daysAgo > 0 ? ` (${x.daysAgo}일 경과)` : ''}</span>
                  ${elimBadge}
                </div>
                <strong style="font-size:13px; color:#fca5a5;">${(Number(x.qty) || 0).toLocaleString()} EA (${escapeHtml(x.boxConv)})</strong>
              </div>
              <div style="font-size:13px; font-weight:900; color:#f8fafc;">${escapeHtml(x.palletId)} · [${escapeHtml(x.skuId)}] ${escapeHtml(x.skuName || '')}</div>
              <div style="font-size:11.5px; color:#7dd3fc; margin-top:4px; font-weight:700;">추정 작업자: ${escapeHtml(x.workerEst)} (${escapeHtml(x.timeEst)}) · 주변 적치: ${escapeHtml(x.neighborSummary)}</div>
              ${renderCandButtons(x.candLocs)}
              <div style="display:flex; gap:5px; margin-top:8px;">
                <button type="button" class="btn-xs" style="background:rgba(168,85,247,0.12); border-color:rgba(192,132,252,0.45); color:#d8b4fe;" onclick="quickExcludePalletPrompt('${safePal}', '${safeSku}')">파손·오류존으로 제외</button>
              </div>
            </div>
          `;
        }).join('');
      } else if (ghostTraceTab === 'TIMEGAP') {
        const list = ghostTraceData.timeGapSuspects || [];
        const medTxt = ghostTraceData.empiricalMedCycle ? `평소 1파렛트 적치 기준 약 ${fmtPlainDurationSec(ghostTraceData.empiricalMedCycle)} (점심·휴게시간 자동 제외)` : '';
        const hdr = `<div class="gt-guide-banner"><b>적치 시간 공백 구간:</b> 작업자가 평소보다 유독 오래 머문 시간대입니다. 전산 스캔 없이 파렛트 1개를 몰래 꽂고 지나갔을 가능성이 있어 <b>사잇칸 후보</b>를 추출했습니다.<br><span style="color:#5eead4;">${escapeHtml(medTxt)}</span></div>`;
        if (list.length === 0) {
          body.innerHTML = hdr + `<div class="card" style="text-align:center; padding:22px; background:rgba(34,197,94,0.10); color:#4ade80; font-weight:900;">✅ 의심되는 적치 시간 공백 구간 0건!</div>`;
          return;
        }
        body.innerHTML = hdr + list.map(t => {
          const extraDur = fmtPlainDurationSec(t.residualSec || 0);
          return `
            <div class="gt-card gt-tgap" style="${t.hasCogRisk ? 'border-left-color:#f59e0b; background:rgba(245,158,11,0.09);' : ''}">
              <div style="display:flex; justify-content:space-between; align-items:center; gap:5px; flex-wrap:wrap; margin-bottom:4px;">
                <div>
                  <span class="badge badge-stock" style="margin-left:0;">${escapeHtml(t.ymd)}</span>
                  <span class="badge badge-diff">평소보다 +${escapeHtml(extraDur)} 지연</span>
                  ${t.hasCogRisk ? `<span class="badge badge-alloc">${escapeHtml(t.cogFlags)}</span>` : ''}
                </div>
                <strong style="font-size:12px; color:#5eead4;">작업자: ${escapeHtml(t.worker)}</strong>
              </div>
              <div style="font-size:12.5px; font-weight:900; color:#f8fafc;">${escapeHtml(t.prevLoc)} 적치 후 → [중간 투입 의심] → ${escapeHtml(t.currLoc)}</div>
              <div style="font-size:11.5px; color:#94a3b8; margin-top:3px;">동반 품목: <b style="color:#e2e8f0;">${escapeHtml(t.skuHint)}</b> · 소요: ${escapeHtml(t.timeWindow)}</div>
              ${renderCandButtons(t.candLocs)}
            </div>
          `;
        }).join('');
      } else if (ghostTraceTab === 'FEFO') {
        const fefoList = ghostTraceData.fefoAnomalies || [];
        const opList = ghostTraceData.operatorMatrix || [];
        const hdr = `<div class="gt-guide-banner"><b>선입선출 방치 랙 & 작업자 실수 패턴:</b> 유통기한이 더 빠른데도 출고되지 않고 오래 멈춰 있는 랙은 <b>실물이 다른 칸과 바뀌었을 가능성</b>이 높습니다.</div>`;
        let fefoHtml = hdr + `<div style="font-size:12px; font-weight:900; color:#fda4af; margin-bottom:6px;">유통기한 빠른데 오래 방치된 랙 (${fefoList.length}건)</div>`;
        if (fefoList.length === 0) {
          fefoHtml += `<div class="card" style="text-align:center; padding:14px; background:rgba(34,197,94,0.10); color:#4ade80; font-weight:800; font-size:12px; margin-bottom:10px;">✅ 선입선출 역전 방치 랙 0건</div>`;
        } else {
          fefoHtml += fefoList.map(f => {
            const safeL = String(f.loc || '').replace(/'/g, "\\'");
            return `
              <div class="gt-card gt-fefo">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:5px; flex-wrap:wrap; margin-bottom:4px;">
                  <div>
                    <strong style="font-size:14px; color:#f8fafc;">${escapeHtml(f.loc)}</strong>
                    <span class="badge badge-diff">${f.stallDays}일째 출고없음</span>
                    <span class="badge badge-alloc">유통 ${escapeHtml(f.expYmd)}</span>
                  </div>
                  <strong style="font-size:13px; color:#7dd3fc;">${(Number(f.qty) || 0).toLocaleString()} EA</strong>
                </div>
                <div style="font-size:12px; font-weight:800; color:#e2e8f0;">[${escapeHtml(f.skuId)}] ${escapeHtml(f.skuName || '')}</div>
                <div style="font-size:11.5px; color:#fca5a5; margin-top:3px;">※ 더 늦은 유통기한(<b>${escapeHtml(f.newerLoc)}</b> · ${escapeHtml(f.newerExp)})은 ${escapeHtml(f.newerOut)}에 먼저 출고됨</div>
                <div style="display:flex; gap:5px; margin-top:7px;">
                  <button type="button" class="btn-xs" style="flex:1; padding:7px; background:rgba(239,68,68,0.16); border-color:rgba(248,113,113,0.45); color:#fca5a5;" onclick="closeGhostTraceModal(); openAuditModalForCode('${safeL}')">🔍 이 랙 즉시실사</button>
                  <button type="button" class="btn-xs" style="padding:7px 12px; background:rgba(56,189,248,0.12); border-color:rgba(56,189,248,0.45); color:#7dd3fc;" onclick="jumpGhostLocTo2DMap('${safeL}')">🗺️ 지도</button>
                </div>
                ${renderSwapButtons(f.swaps)}
              </div>
            `;
          }).join('');
        }

        let opHtml = `<div style="font-size:12px; font-weight:900; color:#a5b4fc; margin:12px 0 6px 0;">작업자별 재이동 실수 패턴 (최근 180일 기준)</div>`;
        if (opList.length === 0) {
          opHtml += `<div class="card" style="text-align:center; color:#94a3b8; font-size:11.5px;">분석할 재이동 이력 없음</div>`;
        } else {
          opHtml += opList.slice(0, 15).map(o => `
            <div class="gt-card gt-excl" style="padding:9px 10px;">
              <div style="display:flex; justify-content:space-between; align-items:center;">
                <strong style="font-size:13px; color:#f8fafc;">${escapeHtml(o.worker)}</strong>
                <span style="font-size:11.5px; font-weight:900; color:${o.relocRate >= 5 ? '#fca5a5' : '#7dd3fc'};">재이동 ${o.relocs}건 / 총 ${o.putaways}건 (${o.relocRate}%)</span>
              </div>
              <div style="font-size:11.5px; color:#cbd5e1; margin-top:3px;">
                자주 나는 실수: <b style="color:#a5b4fc;">${escapeHtml(translateHabitPlain(o.topHabit))}</b>
              </div>
              <div style="font-size:10.5px; color:#94a3b8; margin-top:2px;">
                맞은편 ${o.mirror}회 · 뒤쪽랙 ${o.back2back}회 · 위아래칸 ${o.tierShift}회 · 열번호바뀜 ${o.bayTranspose}회
              </div>
            </div>
          `).join('');
        }
        body.innerHTML = fefoHtml + opHtml;
      } else if (ghostTraceTab === 'BBGAP') {
        const list = ghostTraceData.bbSerialGaps || [];
        const hdr = `<div class="gt-guide-banner"><b>파렛트 번호(BB) 중간 누락:</b> 연속으로 적치된 앞·뒤 파렛트 번호 사이에서 <b>중간 번호가 비어 있습니다.</b> 전산 등록 없이 아래 빈칸에 꽂혔을 가능성이 있어 확인이 필요합니다.</div>`;
        if (list.length === 0) {
          body.innerHTML = hdr + `<div class="card" style="text-align:center; padding:22px; background:rgba(34,197,94,0.10); color:#4ade80; font-weight:900;">✅ 중간에 누락된 파렛트 번호(BB) 0건!</div>`;
          return;
        }
        body.innerHTML = hdr + list.map(g => {
          const safeBB = String(g.missingBB || '').replace(/'/g, "\\'");
          const badgeTxt = g.sev === 'high' ? '누락 의심 높음' : '번호 건너뜀';
          return `
            <div class="gt-card gt-bbgap" style="${g.sev === 'high' ? 'border-left-color:#ef4444; background:rgba(239,68,68,0.09);' : ''}">
              <div style="display:flex; justify-content:space-between; align-items:center; gap:5px; flex-wrap:wrap; margin-bottom:4px;">
                <div>
                  <span class="badge ${g.sev === 'high' ? 'badge-diff' : 'badge-alloc'}" style="margin-left:0;">${badgeTxt}</span>
                  <span class="badge-date-pill">${escapeHtml(g.ymd)}</span>
                </div>
                <strong style="font-size:13px; color:#fca5a5;">${escapeHtml(g.missingBB)}</strong>
              </div>
              <div style="font-size:12px; font-weight:800; color:#f8fafc;">작업자: ${escapeHtml(g.worker)} · 품목: ${escapeHtml(g.skuHint)}${g.timeDiffMin >= 0 ? ` (${g.timeDiffMin}분 사이)` : ''}</div>
              <div style="font-size:11px; color:#94a3b8; margin-top:3px;">직전 적치: ${escapeHtml(g.prevBB)}<br>직후 적치: ${escapeHtml(g.nextBB)}</div>
              ${renderCandButtons(g.candLocs)}
              <div style="display:flex; gap:5px; margin-top:7px;">
                <button type="button" class="btn-xs" style="background:rgba(168,85,247,0.12); border-color:rgba(192,132,252,0.45); color:#d8b4fe;" onclick="quickExcludePalletPrompt('${safeBB}', '')">미사용·파손 제외</button>
              </div>
            </div>
          `;
        }).join('');
      } else if (ghostTraceTab === 'CANCEL') {
        const list = ghostTraceData.cancelledAllocList || [];
        const hdr = `<div class="gt-guide-banner"><b>출고(피킹) 취소·미확정 랙:</b> 피커가 출고하러 갔다가 <b>물건이 없거나 다른 품목이 있어 취소</b>된 자리일 확률이 높습니다. 해당 랙과 인접 랙을 바로 확인하세요.</div>`;
        if (list.length === 0) {
          body.innerHTML = hdr + `<div class="card" style="text-align:center; padding:22px; color:#94a3b8; font-size:12px;">수집된 출고 취소·미확정 이력이 없습니다.</div>`;
          return;
        }
        body.innerHTML = hdr + list.map(c => {
          const safeL = String(c.loc || '').replace(/'/g, "\\'");
          return `
            <div class="gt-card gt-cancel">
              <div style="display:flex; justify-content:space-between; align-items:center; gap:5px; flex-wrap:wrap; margin-bottom:4px;">
                <div>
                  <span class="badge badge-diff" style="margin-left:0;">출고취소 ${c.cancelCount}회</span>
                  <strong style="font-size:14px; color:#f8fafc; margin-left:4px;">${escapeHtml(c.loc)}</strong>
                </div>
                <strong style="font-size:12.5px; color:#fca5a5;">미출고 ${(Number(c.totalUnpicked) || 0).toLocaleString()} EA</strong>
              </div>
              <div style="font-size:12px; font-weight:800; color:#e2e8f0;">[${escapeHtml(c.skuId)}] ${escapeHtml(c.skuName || '')}</div>
              <div style="font-size:11px; color:#94a3b8; margin-top:3px;">최근 일시: ${escapeHtml(c.lastDt)} · 현재 전산재고: <b style="color:#7dd3fc;">${(Number(c.curLocQty) || 0).toLocaleString()} EA</b>${c.rmk ? ` · ${escapeHtml(c.rmk)}` : ''}</div>
              <div style="display:flex; gap:5px; margin-top:7px;">
                <button type="button" class="btn-xs" style="flex:1; padding:7px; background:rgba(20,184,166,0.14); border-color:rgba(45,212,191,0.45); color:#5eead4;" onclick="closeGhostTraceModal(); openAuditModalForCode('${safeL}')">🔍 이 랙 즉시확인</button>
                <button type="button" class="btn-xs" style="padding:7px 10px; background:rgba(56,189,248,0.12); border-color:rgba(56,189,248,0.45); color:#7dd3fc;" onclick="jumpGhostLocTo2DMap('${safeL}')">🗺️ 지도</button>
                <button type="button" class="btn-xs" style="padding:7px 10px; background:rgba(239,68,68,0.16); border-color:rgba(248,113,113,0.52); color:#fca5a5;" onclick="openSuspectDispatchModal('${safeL}', '오적치·자리바뀜 의심', '출고취소 미출고 랙 확인')">📣 지시</button>
              </div>
              ${renderSwapButtons(c.swaps)}
            </div>
          `;
        }).join('');
      } else if (ghostTraceTab === 'MASS') {
        const massList = ghostTraceData.massBalanceList || [];
        const ofList = ghostTraceData.otherFloorCrossList || [];
        const outList = ghostTraceData.outsideAreaList || [];
        const asnList = ghostTraceData.pastAsnSuspects || [];

        const uploaderHtml = `
          <div class="card" style="background:rgba(56,189,248,0.09); border:1px solid rgba(56,189,248,0.42); padding:10px; margin-bottom:9px;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap;">
              <div>
                <div style="font-size:12.5px; font-weight:900; color:#7dd3fc;">화주사 납품 원장 · 단가표 비교</div>
                <div style="font-size:11px; color:#94a3b8; margin-top:2px;">
                  ${ghostTraceData.shipperRowTotal > 0
                    ? `비교완료 ${ghostTraceData.shipperRowTotal}행 · 추정 차이액 <b style="color:#fca5a5;">${(ghostTraceData.totalEstLossManWon || 0).toLocaleString()}만원</b> · LOT 오입력 상쇄 ${ghostTraceData.lotSwapCount || 0}건`
                    : '화주사 6개월 납품 엑셀(SKU·수량·단가)을 올리면 수량 차이 큰 상위 품목과 취소 전표를 자동 분류합니다.'}
                </div>
              </div>
              <label class="btn-xs" style="background:#0284c7; color:#fff; border-color:#38bdf8; cursor:pointer; padding:7px 10px;">
                📤 엑셀 업로드
                <input type="file" accept=".xlsx,.xls,.csv" style="display:none;" onchange="handleShipperLedgerExcelUpload(event)">
              </label>
            </div>
            <div id="gtShipperUploadStatus" style="display:none; font-size:11px; font-weight:800; color:#7dd3fc; margin-top:6px;"></div>
          </div>
        `;

        let paretoHtml = '';
        if (massList.length > 0) {
          paretoHtml = `<div style="font-size:12px; font-weight:900; color:#7dd3fc; margin-bottom:6px;">납품 대비 누락 의심 상위 품목 (${massList.length}건)</div>` +
            massList.slice(0, 30).map((m, idx) => `
              <div class="gt-card gt-pareto" style="${m.isLotSwap ? 'border-left-color:#0284c7; background:rgba(56,189,248,0.09);' : (idx < 10 ? 'border-left-color:#ef4444; background:rgba(239,68,68,0.10);' : '')}">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:5px; flex-wrap:wrap;">
                  <div>
                    <span class="badge ${m.isLotSwap ? 'badge-stock' : 'badge-diff'}" style="margin-left:0;">#${idx + 1} ${escapeHtml(m.verdict)}</span>
                  </div>
                  <strong style="font-size:13px; color:#fca5a5;">${m.estLossManWon > 0 ? `${m.estLossManWon.toLocaleString()}만원` : `${m.missingQty.toLocaleString()} EA`}</strong>
                </div>
                <div style="font-size:12.5px; font-weight:900; color:#f8fafc; margin-top:3px;">[${escapeHtml(m.skuId)}] ${escapeHtml(m.skuName || '')}</div>
                <div style="font-size:11px; color:#94a3b8; margin-top:2px;">화주납품 ${m.shipperQty.toLocaleString()} vs 창고적치 ${m.wmsPutawayQty.toLocaleString()} → 차이 <b style="color:#fca5a5;">${m.missingQty.toLocaleString()} EA</b>${m.cumPct > 0 ? ` (전체 손실의 누적 ${m.cumPct}%)` : ''}</div>
                ${m.otherLocs ? `<div style="font-size:11px; color:#fdba74; font-weight:800; margin-top:2px;">타층 발견 위치: ${escapeHtml(m.otherLocs)}</div>` : ''}
                ${m.cumPct > 0 ? `<div class="gt-pareto-bar"><div class="gt-pareto-fill" style="width:${Math.min(100, m.cumPct)}%;"></div></div>` : ''}
              </div>
            `).join('');
        }

        let ofHtml = '';
        const suspectOf = ofList.filter(o => o.is3FPrimary);
        if (ofList.length > 0) {
          ofHtml = `<div style="font-size:12px; font-weight:900; color:#fdba74; margin:10px 0 6px 0;">1층·2층 오적치 의심 — 3층 주력 품목이 다른 층에 등록됨 (${suspectOf.length}건 / 전체 ${ofList.length}건)</div>` +
            (suspectOf.length > 0 ? suspectOf : ofList).slice(0, 30).map(o => `
              <div class="gt-card gt-otherfl">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:5px;">
                  <div><span class="badge ${o.is3FPrimary ? 'badge-diff' : 'badge-stock'}" style="margin-left:0;">${escapeHtml(o.floor)}</span> <strong style="font-size:13px; color:#f8fafc;">${escapeHtml(o.loc)}</strong></div>
                  <strong style="font-size:12.5px; color:#fca5a5;">${(Number(o.qty) || 0).toLocaleString()} EA</strong>
                </div>
                <div style="font-size:12px; font-weight:800; color:#e2e8f0; margin-top:3px;">[${escapeHtml(o.skuId)}] ${escapeHtml(o.skuName || '')}</div>
                <div style="font-size:11px; color:#94a3b8; margin-top:2px;">3층 보관 중 ${o.cnt3FRacks}랙 · 3층 적치이력 ${o.cnt3FPut}회 · LOT: ${escapeHtml(o.palletId || '-')}</div>
              </div>
            `).join('');
        }

        let outHtml = '';
        if (outList.length > 0) {
          outHtml = `<div style="font-size:12px; font-weight:900; color:#7dd3fc; margin:10px 0 6px 0;">3층 비표준·임시 로케이션 재고 (${outList.length}건 중 상위 15)</div>` +
            outList.slice(0, 15).map(o => `
              <div class="gt-card" style="border-left-color:#0284c7; background:rgba(56,189,248,0.09);">
                <div style="display:flex; justify-content:space-between;">
                  <strong style="font-size:12.5px; color:#7dd3fc;">${escapeHtml(o.loc)}</strong>
                  <strong style="font-size:12.5px; color:#fca5a5;">${(Number(o.qty) || 0).toLocaleString()} EA</strong>
                </div>
                <div style="font-size:11.5px; font-weight:800; color:#f8fafc; margin-top:2px;">[${escapeHtml(o.skuId)}] ${escapeHtml(o.skuName || '')}</div>
              </div>
            `).join('');
        }

        let asnHtml = `<div style="font-size:12px; font-weight:900; color:#fdba74; margin:10px 0 6px 0;">과거 미마감·부족 입고전표 (${asnList.length}건${ghostTraceData.cancelledAsnElimCount > 0 ? ` · 취소전표 ${ghostTraceData.cancelledAsnElimCount}건 제외` : ''})</div>`;
        asnHtml += asnList.slice(0, 40).map(x => `
          <div class="gt-card gt-asn" style="${x.isShipperCancelled ? 'opacity:0.5; border-left-color:#64748b; background:#0f172a;' : ''}">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:5px; margin-bottom:3px;">
              <span class="badge ${x.isShipperCancelled ? 'badge-ok' : 'badge-alloc'}" style="margin-left:0;">${escapeHtml(x.exptYmd)} · ${escapeHtml(x.ioNo)} (${escapeHtml(x.statNm)})</span>
              <strong style="font-size:12px; color:#fca5a5;">미검수 ${(Number(x.shortQty) || 0).toLocaleString()} EA</strong>
            </div>
            <div style="font-size:12px; font-weight:900; color:#f8fafc;">[${escapeHtml(x.skuId)}] ${escapeHtml(x.skuName || '')}</div>
            <div style="font-size:11px; color:#94a3b8; margin-top:2px;">당일 동반 적치 구역: <b style="color:#e2e8f0;">${escapeHtml(x.topZones)}</b></div>
            ${renderCandButtons(x.candLocs)}
          </div>
        `).join('');

        body.innerHTML = uploaderHtml + paretoHtml + ofHtml + outHtml + asnHtml;
      }
    }

    function renderIbAlertsPanel() {
      const pane = document.getElementById('ibAlertsPanel');
      if (!pane) return;
      const scopeLbl = getIbControlScopeLabel();
      const data = ibControlAlertsData;

      if (!data) {
        pane.innerHTML = `
          <div class="card" style="text-align:center; padding:22px;">
            <div style="font-size:13px; font-weight:900; color:#f8fafc; margin-bottom:6px;">⏳ 7대 오적치·미적치 경보 분석 불러오는 중...</div>
            <button type="button" class="btn-xs" style="background:#0284c7; color:#fff; border-color:#0284c7;" onclick="fetchControlAlertsForCurrentDate(false)">🔄 다시 불러오기</button>
          </div>
        `;
        if (!ibControlAlertsLoading) fetchControlAlertsForCurrentDate(true);
        return;
      }

      const alerts = Array.isArray(data.sevenAlerts) ? data.sevenAlerts : [];
      const workers = Array.isArray(data.workerScoreboard) ? data.workerScoreboard : [];
      const totalUnres = Number(data.totalUnresolved) || 0;
      const unrefCnt = Number(data.unreflectedTotal) || 0;
      const activeAlerts = alerts.filter(a => a.isUnresolved);
      const isClear = (totalUnres === 0);

      const mixDupCnt = alerts.filter(a => a.code === 'MIXED_RACK' || a.code === 'MIXED_LOT' || a.code === 'DUP_PUTAWAY' || a.code === 'OVERLOAD_RACK').length;
      const fastOutCnt = alerts.filter(a => a.code === 'FAST_SCAN' || a.code === 'ZONE_OUTLIER').length;
      const recvRecCnt = alerts.filter(a => a.code === 'AGING_RECV' || a.code === 'RECON_DIFF').length;

      let bodyHtml = '';
      if (ibAlertsSubFilter === 'WORKERS') {
        if (workers.length === 0) {
          bodyHtml = `<div class="card" style="text-align:center; padding:18px; color:#94a3b8; font-size:12px;">${escapeHtml(scopeLbl)} 기준 적치 작업자 이력이 없습니다.</div>`;
        } else {
          bodyHtml = workers.map(w => {
            const cls = (w.bbErr + w.alertCnt === 0) ? '' : (w.accPct >= 90 ? 'wk-warn' : 'wk-bad');
            const accColor = (w.bbErr + w.alertCnt === 0) ? '#15803d' : (w.accPct >= 90 ? '#b45309' : '#dc2626');
            return `
              <div class="ib-wk-card ${cls}">
                <div>
                  <div style="font-size:13px; font-weight:900; color:#f8fafc;">👷 ${escapeHtml(w.worker)}</div>
                  <div style="font-size:11px; color:#94a3b8; margin-top:2px;">
                    총 적치 <b>${w.total}PLT</b> · 🔁 재이동 <b>${w.reloc}</b> · 🔴 BB미변환 <b>${w.bbErr}</b> · 🚨 경보 <b>${w.alertCnt}</b>
                  </div>
                </div>
                <div style="text-align:right;">
                  <div style="font-size:16px; font-weight:900; color:${accColor};">${w.accPct}%</div>
                  <div style="font-size:10px; color:#94a3b8; font-weight:700;">정확도</div>
                </div>
              </div>
            `;
          }).join('');
        }
      } else {
        const shown = alerts.filter(a => {
          if (ibAlertsSubFilter === 'UNRES') return a.isUnresolved;
          if (ibAlertsSubFilter === 'MIX_DUP') return (a.code === 'MIXED_RACK' || a.code === 'MIXED_LOT' || a.code === 'DUP_PUTAWAY' || a.code === 'OVERLOAD_RACK');
          if (ibAlertsSubFilter === 'FAST_OUT') return (a.code === 'FAST_SCAN' || a.code === 'ZONE_OUTLIER');
          if (ibAlertsSubFilter === 'RECV_REC') return (a.code === 'AGING_RECV' || a.code === 'RECON_DIFF');
          return true;
        });

        if (shown.length === 0) {
          bodyHtml = `
            <div class="card" style="text-align:center; padding:22px; background:rgba(34,197,94,0.10); border:1.5px solid #86efac;">
              <div style="font-size:14px; font-weight:900; color:#4ade80;">✅ 해당 조건의 오적치·미적치 경보 0건!</div>
              <div style="font-size:11.5px; color:#94a3b8; margin-top:4px;">2분 주기 동기화마다 7대 경보가 자동 갱신됩니다.</div>
            </div>
          `;
        } else {
          bodyHtml = shown.map(a => {
            const cardCls = [
              'ib-alert7-card',
              a.sev === 'warn' ? 'sev-warn' : '',
              a.isIgnored ? 'is-ignored' : '',
              a.wmsUnreflected ? 'is-unref' : ''
            ].filter(Boolean).join(' ');
            const safeLoc = String(a.loc || '').replace(/'/g, "\\'");
            const safeKey = String(a.alertKey || '').replace(/'/g, "\\'");
            const safeBadge = String(a.badge || '').replace(/'/g, "\\'");
            const safeSku = String(a.skuId || '').replace(/'/g, "\\'");
            const safeRsn = String(a.reason || '').replace(/'/g, "\\'");
            const safeGuide = String(a.fixGuide || '').replace(/'/g, "\\'");
            const isRack = /^(B?\d+F)-[A-Z0-9]+-[A-Z0-9]+/.test(a.loc || '');
            const curSt = a.actionStatus || '미조치';

            return `
              <div class="${cardCls}">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:5px; flex-wrap:wrap; margin-bottom:4px;">
                  <div>
                    <span class="badge ${a.sev === 'high' ? 'badge-diff' : 'badge-alloc'}" style="margin-left:0;">${escapeHtml(a.badge)}</span>
                    ${a.wmsUnreflected ? '<span class="badge badge-diff" style="background:#dc2626; color:#fff;">🔴 WMS미반영(재확인!)</span>' : ''}
                    ${a.isIgnored ? '<span class="badge" style="background:rgba(148,163,184,0.20); color:#cbd5e1; border:1px solid rgba(148,163,184,0.38);">정상예외</span>' : ''}
                  </div>
                  <strong style="font-size:12.5px; color:#f8fafc;">${escapeHtml(a.loc)}</strong>
                </div>
                <div style="font-size:12.5px; font-weight:800; color:#f8fafc;">[${escapeHtml(a.skuId)}] ${escapeHtml(a.skuName || '')} <span style="color:#f87171;">(${(Number(a.qty) || 0).toLocaleString()}EA)</span></div>
                <div style="font-size:11.5px; color:#fca5a5; margin-top:3px; line-height:1.4;">${escapeHtml(a.reason)}</div>
                <div class="ib-fix-guide">🔧 ${escapeHtml(a.fixGuide)}</div>
                ${a.actionNote ? `<div style="font-size:10.5px; color:#94a3b8; margin-top:3px;">📝 메모: ${escapeHtml(a.actionNote)}</div>` : ''}
                <div class="ib-act-bar">
                  <select class="ib-act-sel ${a.wmsUnreflected ? 'st-unref' : ''}" onchange="onAlertActionStatusChange('${safeKey}', this.value, '${safeBadge}', '${safeLoc}', '${safeSku}', '${safeRsn}')">
                    <option value="미조치" ${curSt === '미조치' ? 'selected' : ''}>미조치</option>
                    <option value="확인중" ${curSt === '확인중' ? 'selected' : ''}>확인중</option>
                    <option value="수정완료" ${curSt === '수정완료' ? 'selected' : ''}>${a.wmsUnreflected ? '🔴 WMS미반영(재수정)' : '수정완료'}</option>
                    <option value="정상예외" ${curSt === '정상예외' ? 'selected' : ''}>정상예외</option>
                  </select>
                  ${isRack ? `<button type="button" class="btn-xs" style="background:rgba(20,184,166,0.10); border-color:#5eead4; color:#5eead4;" onclick="closeInboundModal(); openAuditModalForCode('${safeLoc}')">🔍 랙열기</button>` : ''}
                  ${isRack ? `<button type="button" class="btn-xs" style="background:rgba(56,189,248,0.10); border-color:#93c5fd; color:#60a5fa;" onclick="jumpPutawayLocTo2DMap('${safeLoc}')">🗺️ 지도</button>` : ''}
                  <button type="button" class="btn-xs" style="background:rgba(250,204,21,0.12); border-color:rgba(250,204,21,0.45); color:#fde047;" onclick="copySingleAlertDispatch('${safeLoc}', '${safeBadge}', '${safeSku}', '${safeRsn}', '${safeGuide}')">📢 지시복사</button>
                </div>
              </div>
            `;
          }).join('');
        }
      }

      pane.innerHTML = `
        <div class="ib-close-banner ${isClear ? 'all-clear' : ''}">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap;">
            <span style="font-size:12.5px; font-weight:900;">
              ${isClear ? '✅ 0건 클리어 마감 완료!' : `🚨 미수습 총 ${totalUnres}건${unrefCnt > 0 ? ` (🔴 WMS미반영 ${unrefCnt}건!)` : ''}`}
            </span>
            <div style="display:flex; gap:4px;">
              <button type="button" class="btn-xs" style="background:#fde047; color:#0f172a; border-color:#facc15; padding:3px 7px; font-size:11px; font-weight:900;" onclick="copyAllUnresolvedAlertsDispatch()">📢 일괄지시 복사</button>
              <button type="button" class="btn-xs" style="background:rgba(255,255,255,0.18); color:#fff; border-color:rgba(255,255,255,0.3); padding:3px 7px; font-size:11px;" onclick="fetchControlAlertsForCurrentDate(false)">🔄</button>
            </div>
          </div>
          <div style="font-size:11px; opacity:0.92; margin-top:3px;">
            기준: ${escapeHtml(data.scopeLabel || scopeLbl)} · 갱신 ${escapeHtml((data.updatedAt || '').slice(11, 16) || '-')} · [수정완료] 체크 후 WMS 미반영 시 자동 재경보
          </div>
        </div>

        <div class="ib-put-sub-pills">
          <button type="button" class="ib-put-sub-btn ${ibAlertsSubFilter === 'ALL' ? 'active' : ''}" onclick="setIbAlertsSubFilter('ALL')">전체 (${alerts.length})</button>
          <button type="button" class="ib-put-sub-btn sub-bb ${ibAlertsSubFilter === 'UNRES' ? 'active' : ''}" onclick="setIbAlertsSubFilter('UNRES')">🔴 미수습 (${activeAlerts.length})</button>
          <button type="button" class="ib-put-sub-btn sub-recv ${ibAlertsSubFilter === 'MIX_DUP' ? 'active' : ''}" onclick="setIbAlertsSubFilter('MIX_DUP')">🚨 혼적·중복 (${mixDupCnt})</button>
          <button type="button" class="ib-put-sub-btn ${ibAlertsSubFilter === 'FAST_OUT' ? 'active' : ''}" onclick="setIbAlertsSubFilter('FAST_OUT')">⚡ 고속·이탈 (${fastOutCnt})</button>
          <button type="button" class="ib-put-sub-btn ${ibAlertsSubFilter === 'RECV_REC' ? 'active' : ''}" onclick="setIbAlertsSubFilter('RECV_REC')">⏳ RECV·수불 (${recvRecCnt})</button>
          <button type="button" class="ib-put-sub-btn sub-done ${ibAlertsSubFilter === 'WORKERS' ? 'active' : ''}" onclick="setIbAlertsSubFilter('WORKERS')">👷 작업자 (${workers.length})</button>
        </div>

        <div style="max-height:50vh; overflow-y:auto;">${bodyHtml}</div>
      `;
    }

    function getPutawayCompletedPallets(dateFilterYmd) {
      let list = Array.isArray(putawayTrackRows) ? putawayTrackRows : [];
      if (dateFilterYmd) {
        list = list.filter(p => p.ymd === dateFilterYmd);
      }
      return list;
    }

    function setIbDockSubFilter(sub) {
      ibDockSubFilter = sub;
      renderIbDockPanel();
    }

    function setIbDockSearch(val) {
      ibDockSearchQuery = String(val || '').trim().toUpperCase();
      renderIbDockPanel();
      const inp = document.getElementById('ibDockSearchInput');
      if (inp) {
        inp.focus();
        try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) {}
      }
    }

    function jumpPutawayLocTo2DMap(locCode) {
      const loc = String(locCode || '').trim().toUpperCase();
      if (!loc) return;
      const parsed = parseCodeParts(loc, selectedFloor);
      const z = normalizeZone(parsed.zone);
      closeInboundModal();
      if (z) {
        selectedZones = new Set([z]);
        activeMapZone = z;
      }
      searchQuery = loc;
      const sInp = document.getElementById('listSearchInput');
      if (sInp) sInp.value = loc;
      setViewMode('map');
      renderZonePanel();
      renderList();
      showToast(`🗺️ 2D 지도에서 ${loc} 위치 강조됨`);
    }
    let ibControlDateMode = 'TODAY'; // 'TODAY' | 'YESTERDAY' | 'CUSTOM' | 'ALL'
    let ibControlCustomDate = '';

    function getYesterdayYmd() {
      const d = new Date(Date.now() - 86400000);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    function getIbControlTargetDate() {
      if (ibControlDateMode === 'ALL') return '';
      if (ibControlDateMode === 'TODAY') return getTodayYmd();
      if (ibControlDateMode === 'YESTERDAY') return getYesterdayYmd();
      return ibControlCustomDate || getTodayYmd();
    }

    function getIbControlScopeLabel() {
      if (ibControlDateMode === 'ALL') return '전체(누적)';
      const d = getIbControlTargetDate();
      if (ibControlDateMode === 'TODAY') return `오늘(${d})`;
      if (ibControlDateMode === 'YESTERDAY') return `어제(${d})`;
      return `${d}`;
    }

    function syncIbControlDateBarUI() {
      document.querySelectorAll('#ibControlDateBar .ib-date-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.ibdm === ibControlDateMode);
      });
      const pk = document.getElementById('ibControlDatePicker');
      if (pk) {
        pk.classList.toggle('active', ibControlDateMode === 'CUSTOM');
        const curT = getIbControlTargetDate();
        if (curT && pk.value !== curT) pk.value = curT;
        else if (!curT && !pk.value) pk.value = getTodayYmd();
      }
    }

    function setIbControlDateMode(mode) {
      ibControlDateMode = mode;
      if (mode === 'CUSTOM' && !ibControlCustomDate) ibControlCustomDate = getTodayYmd();
      syncIbControlDateBarUI();
      renderInboundModal();
      showToast(`📅 관제 기준: ${getIbControlScopeLabel()}`);
    }

    function onIbControlDatePicked(val) {
      const clean = formatIbDateAuto(val);
      if (!clean) return;
      ibControlCustomDate = clean;
      if (clean === getTodayYmd()) ibControlDateMode = 'TODAY';
      else if (clean === getYesterdayYmd()) ibControlDateMode = 'YESTERDAY';
      else ibControlDateMode = 'CUSTOM';
      syncIbControlDateBarUI();
      renderInboundModal();
      showToast(`📅 관제 기준: ${getIbControlScopeLabel()}`);
    }

    function isDockRecvLoc(locStr) {
      const s = String(locStr || '').trim().toUpperCase();
      return !!(s && s.includes('RECV'));
    }

    function levenshteinDist(a, b) {
      const s = String(a || ''), t = String(b || '');
      const m = s.length, n = t.length;
      if (m === 0) return n;
      if (n === 0) return m;
      const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
      for (let i = 0; i <= m; i++) dp[i][0] = i;
      for (let j = 0; j <= n; j++) dp[0][j] = j;
      for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
          const cost = s[i - 1] === t[j - 1] ? 0 : 1;
          dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
        }
      }
      return dp[m][n];
    }

    function isCenterTempPalletId(val) {
      return /^BB20\d{7,}$/i.test(String(val || '').trim());
    }

    function extractDateFromLotOrPallet(val) {
      const s = String(val || '').trim().toUpperCase();
      if (!s) return '';
      // 1) 12자리 WMS 입고LOT (예: 202612110094) 또는 8자리 날짜
      let m = s.match(/^(20[2-3]\d)(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\d{0,6}$/);
      if (m) return `${m[1]}-${m[2]}-${m[3]}`;
      // 2) 센터 임시 파렛트 ID (예: BB2026121000031)
      m = s.match(/BB(20[2-3]\d)(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\d{2,}/);
      if (m) return `${m[1]}-${m[2]}-${m[3]}`;
      // 3) 6자리 연월일 시작 LOT (예: 2612110002)
      m = s.match(/^(2[4-9])(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\d{2,6}$/);
      if (m) return `20${m[1]}-${m[2]}-${m[3]}`;
      // 4) 텍스트 내 구분된 8자리 날짜
      m = s.match(/(?:^|[^0-9])(20[2-3]\d)(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:[^0-9]|$)/);
      if (m) return `${m[1]}-${m[2]}-${m[3]}`;
      return '';
    }

    function resolveRowEventDate(loc, palletId, sysLot) {
      const upperLoc = String(loc || '').trim().toUpperCase();
      const lotDt = extractDateFromLotOrPallet(sysLot);
      const bbDt = extractDateFromLotOrPallet(palletId);
      if (isDockRecvLoc(upperLoc)) {
        return lotDt || bbDt || '';
      }
      if (upperLoc && locPutawayDateMap && locPutawayDateMap[upperLoc]) {
        return locPutawayDateMap[upperLoc];
      }
      if (lotDt) return lotDt;
      if (bbDt) return bbDt;
      return '';
    }

    function getDockRecvPallets(dateFilterYmd) {
      const byKey = new Map();
      auditSysRows.forEach(r => {
        if (!isDockRecvLoc(r.loc)) return;
        if ((Number(r.sysQty) || 0) <= 0) return;
        const pal = isValidLotToken(r.palletId) ? String(r.palletId).trim().toUpperCase() : '(파렛트ID 없음)';
        if (isExcludedPalletClient(pal, r.lot)) return;
        const evDate = extractDateFromLotOrPallet(r.lot) || extractDateFromLotOrPallet(pal) || '';
        const k = `${r.loc}|${pal}|${r.skuId}|${r.expDate}`;
        if (!byKey.has(k)) {
          byKey.set(k, {
            eventDate: evDate,
            loc: r.loc,
            palletId: pal,
            skuId: r.skuId,
            skuName: r.skuName,
            packQty: r.packQty > 0 ? r.packQty : 1,
            sysQty: Number(r.sysQty) || 0,
            expDate: r.expDate || '',
            sysLot: r.lot || '',
            status: r.status || '정상'
          });
        } else {
          byKey.get(k).sysQty += (Number(r.sysQty) || 0);
          if (!byKey.get(k).eventDate && evDate) byKey.get(k).eventDate = evDate;
        }
      });
      let arr = Array.from(byKey.values());
      if (dateFilterYmd) {
        arr = arr.filter(d => d.eventDate === dateFilterYmd);
      }
      arr.sort((a, b) => {
        const dc = String(b.eventDate || '').localeCompare(String(a.eventDate || ''));
        return dc !== 0 ? dc : String(a.palletId).localeCompare(String(b.palletId));
      });
      return arr;
    }

    function computeRackLotAuditAnomalies(dateFilterYmd) {
      const anomalies = [];
      const groupBySkuExp = new Map();

      auditSysRows.forEach(r => {
        if ((Number(r.sysQty) || 0) <= 0) return;
        if (isDockRecvLoc(r.loc)) return;
        if (isExcludedErrorZoneLoc(r.loc) || isExcludedPalletClient(r.palletId, r.lot)) return;
        if (r.isHoldStatus) return;

        const rawPal = String(r.palletId || '').trim();
        const isBlank = !isValidLotToken(rawPal);
        const isTempBB = isCenterTempPalletId(rawPal);
        const evDate = resolveRowEventDate(r.loc, rawPal, r.lot);

        if (isTempBB) {
          anomalies.push({
            kind: 'BB_UNCONVERTED',
            sev: 'high',
            eventDate: evDate,
            loc: r.loc,
            skuId: r.skuId,
            skuName: r.skuName,
            palletId: rawPal,
            expDate: r.expDate || '',
            sysQty: Number(r.sysQty) || 0,
            packQty: r.packQty > 0 ? r.packQty : 1,
            reason: `적치이동 시 파렛트(T)를 제조LOT로 미변경 (${rawPal} 그대로 적치)`,
            suggestion: ''
          });
          return;
        }
        if (isBlank) {
          anomalies.push({
            kind: 'LOT_BLANK',
            sev: 'high',
            eventDate: evDate,
            loc: r.loc,
            skuId: r.skuId,
            skuName: r.skuName,
            palletId: '(공백)',
            expDate: r.expDate || '',
            sysQty: Number(r.sysQty) || 0,
            packQty: r.packQty > 0 ? r.packQty : 1,
            reason: '적치 파렛트(제조LOT) 값이 비어 있음',
            suggestion: ''
          });
          return;
        }

        if (rawPal !== rawPal.toUpperCase() || /\s/.test(rawPal)) {
          anomalies.push({
            kind: 'LOT_FORMAT',
            sev: 'warn',
            eventDate: evDate,
            loc: r.loc,
            skuId: r.skuId,
            skuName: r.skuName,
            palletId: rawPal,
            expDate: r.expDate || '',
            sysQty: Number(r.sysQty) || 0,
            packQty: r.packQty > 0 ? r.packQty : 1,
            reason: `제조LOT에 소문자/공백 혼입 ("${rawPal}")`,
            suggestion: rawPal.toUpperCase().replace(/\s+/g, '')
          });
        }

        if (r.skuId && r.expDate) {
          const gk = `${r.skuId}|${r.expDate}`;
          if (!groupBySkuExp.has(gk)) groupBySkuExp.set(gk, new Map());
          const lotMap = groupBySkuExp.get(gk);
          const normPal = rawPal.toUpperCase().replace(/\s+/g, '');
          if (!lotMap.has(normPal)) lotMap.set(normPal, []);
          lotMap.get(normPal).push(Object.assign({}, r, { _evDate: evDate }));
        }
      });

      groupBySkuExp.forEach(lotMap => {
        if (lotMap.size < 2) return;
        const entries = Array.from(lotMap.entries()).map(([lot, rows]) => ({ lot, rows, count: rows.length }));
        entries.sort((a, b) => b.count - a.count);
        const dominant = entries[0];
        if (dominant.count < 2) return;

        for (let i = 1; i < entries.length; i++) {
          const cand = entries[i];
          if (cand.count !== 1 || dominant.count < 2) continue;
          const dist = levenshteinDist(dominant.lot, cand.lot);
          if (dist === 1) {
            cand.rows.forEach(r => {
              anomalies.push({
                kind: 'LOT_TYPO',
                sev: 'warn',
                eventDate: r._evDate || '',
                loc: r.loc,
                skuId: r.skuId,
                skuName: r.skuName,
                palletId: cand.lot,
                expDate: r.expDate || '',
                sysQty: Number(r.sysQty) || 0,
                packQty: r.packQty > 0 ? r.packQty : 1,
                reason: `동일 SKU·유통일(${r.expDate}) ${dominant.count}개 랙은 [${dominant.lot}]인데 이 랙만 [${cand.lot}] 입력`,
                suggestion: dominant.lot
              });
            });
          }
        }
      });

      let filtered = anomalies;
      if (dateFilterYmd) {
        filtered = anomalies.filter(a => a.eventDate === dateFilterYmd);
      }

      filtered.sort((a, b) => {
        if (a.sev !== b.sev) return a.sev === 'high' ? -1 : 1;
        const dc = String(b.eventDate || '').localeCompare(String(a.eventDate || ''));
        return dc !== 0 ? dc : compareLocCodeByFlowOrder(a.loc, b.loc);
      });
      return filtered;
    }

    function auditInboundItemPda(item, metricsPre, crossPre) {
      const m = metricsPre || computeInboundItemMetrics(item);
      const cross = crossPre || evaluateInboundCrossCheck(item.skuId, m.pack, m.minExp);
      const effPack = cross.sysPack > 1 ? cross.sysPack : Math.max(1, m.pack);
      const warnings = [];
      const memoTxt = String((item && item.memo) || '');
      const remConfirmed = memoTxt.includes('잔량확인') || memoTxt.includes('상단 잔량박스 확인');
      const pdaRows = Array.isArray(item && item.pdaRows) ? item.pdaRows : [];

      const now = new Date();
      const todayMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      const maxValidYear = now.getFullYear() + 6;

      if (m.pdaFaultQty > 0) {
        warnings.push({ code: 'PDA_FAULT', sev: 'high', shortLabel: `🔴 PDA불량 ${m.pdaFaultQty}EA`, text: `PDA 불량수량 ${m.pdaFaultQty.toLocaleString()}EA 입력됨 — 파손 사진 및 사유 확인 필수` });
      }
      if (m.asnQty > 0 && m.pdaNormQty > m.asnQty) {
        warnings.push({ code: 'PDA_OVER', sev: 'high', shortLabel: `🔴 과입고 +${(m.pdaNormQty - m.asnQty).toLocaleString()}`, text: `PDA 정상(${m.pdaNormQty.toLocaleString()})이 ASN(${m.asnQty.toLocaleString()})보다 +${(m.pdaNormQty - m.asnQty).toLocaleString()}EA 초과` });
      }
      const statStr = String(item.pdaStat || '');
      if ((statStr === '30' || statStr === '40') && m.asnQty > 0 && m.pdaTotal > 0 && m.pdaTotal < m.asnQty) {
        warnings.push({ code: 'PDA_SHORT', sev: 'high', shortLabel: `🔴 부족 -${(m.asnQty - m.pdaTotal).toLocaleString()}`, text: `검수완료(${m.pdaStatNm}) 상태인데 ASN 대비 -${(m.asnQty - m.pdaTotal).toLocaleString()}EA 부족` });
      }

      if (m.pdaNormQty > 0 && effPack >= 10) {
        if (m.pdaNormQty < effPack && (m.asnQty === 0 || m.asnQty >= effPack * 2)) {
          warnings.push({ code: 'UNIT_SWAP', sev: 'high', shortLabel: '🔴 BOX→EA 오입력?', text: `기준입수 ${effPack}EA 품목에 PDA 정상수량이 ${m.pdaNormQty}EA만 입력됨 (박스 수를 EA로 오입력 의심)` });
        }
      }

      let pdaRemEa = 0;
      let pdaFullBoxes = 0;
      if (m.pdaNormQty > 0 && effPack > 1) {
        pdaFullBoxes = Math.floor(m.pdaNormQty / effPack);
        pdaRemEa = m.pdaNormQty % effPack;
        if (pdaRemEa > 0 && !remConfirmed && !(m.asnQty > 0 && m.pdaNormQty === m.asnQty)) {
          warnings.push({
            code: 'PDA_REM_CHECK',
            sev: 'warn',
            shortLabel: `🔸 끝수 ${pdaRemEa}EA 확인`,
            text: `PDA ${m.pdaNormQty.toLocaleString()}EA = 완 ${pdaFullBoxes}박스 + 잔량 ${pdaRemEa}EA (실제 상단 잔량인지 수기 오타인지 확인 필요)`
          });
        }
      }

      const expDatesSeen = new Set();
      const lotListSeen = [];
      let hasDateErr = false;

      const checkOneExp = (expStr, mnfcStr, tagPrefix) => {
        const cleanExp = formatIbDateAuto(expStr);
        const cleanMnfc = formatIbDateAuto(mnfcStr);
        if (!cleanExp) return;
        expDatesSeen.add(cleanExp);
        const pInfo = parseExpiryInfo(cleanExp, todayMs);
        if (!pInfo) return;
        if (cleanMnfc && cleanExp === cleanMnfc) {
          hasDateErr = true;
          warnings.push({ code: 'EXP_EQ_MFG', sev: 'high', shortLabel: '🔴 제조일=유통일', text: `${tagPrefix}제조일(${cleanMnfc})과 유통일(${cleanExp})이 동일하게 오입력됨` });
        } else if (pInfo.daysLeft <= 0) {
          hasDateErr = true;
          warnings.push({ code: 'EXP_PAST', sev: 'high', shortLabel: '🔴 유통일 과거오타', text: `${tagPrefix}유통기한(${cleanExp})이 오늘 이전임 — 제조일 또는 입고일자를 유통일 칸에 오입력 의심` });
        } else if (parseInt(cleanExp.slice(0, 4), 10) > maxValidYear) {
          hasDateErr = true;
          warnings.push({ code: 'EXP_FAR', sev: 'high', shortLabel: `🔴 연도오타 ${cleanExp.slice(0, 4)}`, text: `${tagPrefix}유통기한(${cleanExp})이 6년 이상 미래임 — 연도 오타 확인 필요` });
        } else if (pInfo.daysLeft < 365) {
          warnings.push({ code: 'EXP_SHORT_12M', sev: 'warn', shortLabel: `⏰ 잔여 ${pInfo.daysLeft}일`, text: `${tagPrefix}입고 유통기한(${cleanExp}) 잔여기간이 12개월 미만(${pInfo.daysLeft}일)` });
        }
      };

      if (pdaRows.length > 0) {
        pdaRows.forEach((r, idx) => {
          if ((Number(r.normQty) || 0) <= 0 && (Number(r.faultQty) || 0) <= 0) return;
          if (!r.expDate && !hasDateErr) {
            warnings.push({ code: 'EXP_MISS', sev: 'warn', shortLabel: '🟠 유통일 누락', text: `PDA #${r.wrkSeq || (idx + 1)} 차수에 유통기한이 비어 있음` });
          } else {
            checkOneExp(r.expDate, r.mnfcDate, `PDA #${r.wrkSeq || (idx + 1)} `);
          }
          const ml = String(r.mfgLot || '').trim().toUpperCase();
          if (ml && !isCenterTempPalletId(ml)) lotListSeen.push(ml);
        });
      } else if (m.hasPda) {
        if (!m.minExp) {
          warnings.push({ code: 'EXP_MISS', sev: 'warn', shortLabel: '🟠 유통일 누락', text: 'PDA 검수 데이터에 유통기한이 비어 있음' });
        } else {
          checkOneExp(m.minExp, '', '');
        }
      }

      if (cross.fefoReverse) {
        warnings.push({ code: 'FEFO_REV', sev: 'warn', shortLabel: '⚠️ FEFO역전', text: `입고 유통일(${m.minExp})이 기존 창고 최단 유통일(${cross.minSysExp})보다 짧음 — 저단 선출고 배치 필요` });
      }
      if (cross.packMismatch) {
        warnings.push({ code: 'PACK_DIFF', sev: 'warn', shortLabel: `⚠️ 입수 ${m.pack}≠${cross.sysPack}`, text: `전산 입수(${cross.sysPack}EA)와 현재 입수(${m.pack}EA)가 다름` });
      }

      const uniqLots = Array.from(new Set(lotListSeen));
      if (expDatesSeen.size >= 2 || uniqLots.length >= 2) {
        warnings.push({ code: 'MIXED_LOT', sev: 'warn', shortLabel: `⚠️ 혼재(${Math.max(expDatesSeen.size, uniqLots.length)}종)`, text: '다중 유통기한/LOT 혼재 입고 — 분리 적치 및 식별표 구분 권장' });
        for (let i = 0; i < uniqLots.length; i++) {
          for (let j = i + 1; j < uniqLots.length; j++) {
            if (levenshteinDist(uniqLots[i], uniqLots[j]) === 1) {
              warnings.push({ code: 'PDA_LOT_TYPO', sev: 'high', shortLabel: `🔴 LOT오타? ${uniqLots[i]}/${uniqLots[j]}`, text: `동일 품목 차수 간 LOT가 1글자만 다름 (${uniqLots[i]} ↔ ${uniqLots[j]}) — 오타 확인 필수` });
            }
          }
        }
      }

      const hasRealErr = m.isIssue || m.pdaFaultQty > 0 || (m.asnQty > 0 && m.pdaNormQty > m.asnQty);
      const photoCnt = Array.isArray(item.photos) ? item.photos.length : 0;
      const needsPhoto = !!(hasRealErr && photoCnt === 0);
      if (needsPhoto) {
        warnings.push({ code: 'NEED_PHOTO', sev: 'warn', shortLabel: '📷 증빙사진 미첨부', text: '이상·오류 발생 건인데 현장 증빙 사진이 0장입니다 (마감 전 촬영 권장)' });
      }

      const dedup = [];
      const seenC = new Set();
      warnings.forEach(w => {
        const k = w.code + '|' + w.shortLabel;
        if (!seenC.has(k)) { seenC.add(k); dedup.push(w); }
      });

      return {
        warnings: dedup,
        highCount: dedup.filter(w => w.sev === 'high').length,
        warnCount: dedup.filter(w => w.sev === 'warn').length,
        needsPhoto: needsPhoto,
        effPack: effPack,
        pdaFullBoxes: pdaFullBoxes,
        pdaRemEa: pdaRemEa
      };
    }

    function renderIbPdaAuditBox(item) {
      const box = document.getElementById('ibPdaAuditBox');
      if (!box) return;
      if (!item) { box.style.display = 'none'; return; }
      const m = computeInboundItemMetrics(item);
      const aud = auditInboundItemPda(item, m);

      if (!m.hasCounted && aud.warnings.length === 0) {
        box.style.display = 'none';
        box.innerHTML = '';
        return;
      }

      if (aud.warnings.length === 0) {
        box.style.display = 'block';
        box.className = 'ib-audit-box sev-ok';
        box.innerHTML = '<div style="font-size:12px; font-weight:900; color:#4ade80;">✅ PDA 자동 감사 통과 (수량·입수·날짜·LOT 이상 없음)</div>';
        return;
      }

      const hasRemWarn = aud.warnings.some(w => w.code === 'PDA_REM_CHECK');
      box.style.display = 'block';
      box.className = `ib-audit-box ${aud.highCount > 0 ? 'sev-high' : ''}`;
      box.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap;">
          <span style="font-size:12px; font-weight:900; color:${aud.highCount > 0 ? '#b91c1c' : '#9a3412'};">🛡️ PDA 자동 감사 경고 (${aud.warnings.length}건)</span>
          <div style="display:flex; gap:4px;">
            ${hasRemWarn ? '<button type="button" class="btn-xs" style="background:#16a34a; color:#fff; border-color:#16a34a;" onclick="confirmIbPdaRemainderOk()">✓ 실제 잔량 확인</button>' : ''}
            ${aud.needsPhoto ? '<button type="button" class="btn-xs" style="background:#2563eb; color:#fff; border-color:#2563eb;" onclick="triggerIbQuickPhotoCam()">📷 바로 촬영</button>' : ''}
          </div>
        </div>
        ${aud.warnings.map(w => `<div class="ib-audit-row ${w.sev}">${escapeHtml(w.text)}</div>`).join('')}
      `;
    }

    function triggerIbQuickPhotoCam() {
      const el = document.getElementById('ibPhotoCamInput');
      if (el) el.click();
    }

    function confirmIbPdaRemainderOk() {
      const memoEl = document.getElementById('ibEditMemo');
      if (memoEl && !memoEl.value.includes('상단 잔량박스 확인')) {
        memoEl.value = memoEl.value ? `${memoEl.value}, 상단 잔량박스 확인` : '상단 잔량박스 확인';
      }
      const sess = getActiveInboundSession();
      const item = (sess.items || []).find(x => x.id === ibEditingItemId);
      if (item) {
        item.memo = memoEl ? memoEl.value : '상단 잔량박스 확인';
        renderIbPdaAuditBox(item);
      }
      showToast('✅ 실제 상단 잔량박스로 확인 처리됨 ([검수 저장]으로 반영)');
    }

    function openLabelPrintFromPdaRow(rowIdx) {
      const sess = getActiveInboundSession();
      const item = (sess.items || []).find(x => x.id === ibEditingItemId);
      if (!item || !Array.isArray(item.pdaRows) || !item.pdaRows[rowIdx]) {
        showToast('선택한 PDA 검수 행 정보를 찾을 수 없습니다.');
        return;
      }
      const r = item.pdaRows[rowIdx];
      const normEa = Math.max(0, Number(r.normQty) || 0);
      const cross = evaluateInboundCrossCheck(item.skuId, Number((document.getElementById('ibEditPack') || {}).value) || item.packQty || 1, r.expDate || '');
      const pack = cross.sysPack > 1 ? cross.sysPack : Math.max(1, Number((document.getElementById('ibEditPack') || {}).value) || item.packQty || 1);
      const fb = pack > 1 ? Math.floor(normEa / pack) : normEa;
      const pe = pack > 1 ? (normEa % pack) : 0;
      const pb = pe > 0 ? 1 : 0;
      const defaultLoc = (ibEditAssignedLocs && ibEditAssignedLocs[0]) ? ibEditAssignedLocs[0] : '';

      openLabelPrintModalWithCards([{
        date: sess.date || getTodayYmd(),
        inType: item.inType || sess.inType || '일반입고',
        pltTag: `PDA #${r.wrkSeq || (rowIdx + 1)}`,
        skuId: item.skuId || '',
        skuName: item.skuName || '',
        pack: pack,
        fullBoxes: fb,
        fullEa: fb * pack,
        partialBoxes: pb,
        partialEa: pe,
        totalEa: normEa,
        prodLot: r.mfgLot || item.defaultLot || '',
        expDate: r.expDate || item.pdaExp || '',
        loc: defaultLoc,
        memo: [r.palletNo ? `PLT:${r.palletNo}` : '', r.mnfcDate ? `제조:${r.mnfcDate}` : ''].filter(Boolean).join(' / '),
        hasPartial: (pe > 0)
      }], defaultLoc);
    }

    function openLabelPrintFromDockPallet(idx) {
      const targetD = getIbControlTargetDate();
      const docks = getDockRecvPallets(targetD);
      const d = docks[idx];
      if (!d) return;
      const pack = d.packQty > 1 ? d.packQty : 1;
      const fb = pack > 1 ? Math.floor(d.sysQty / pack) : d.sysQty;
      const pe = pack > 1 ? (d.sysQty % pack) : 0;
      openLabelPrintModalWithCards([{
        date: d.eventDate || getTodayYmd(),
        inType: '도크대기(3F-RECV)',
        pltTag: d.palletId,
        skuId: d.skuId,
        skuName: d.skuName,
        pack: pack,
        fullBoxes: fb,
        fullEa: fb * pack,
        partialBoxes: pe > 0 ? 1 : 0,
        partialEa: pe,
        totalEa: d.sysQty,
        prodLot: isCenterTempPalletId(d.palletId) ? '' : d.palletId,
        expDate: d.expDate || '',
        loc: d.loc,
        memo: `센터PLT: ${d.palletId}${d.sysLot ? ' / 입고LOT:' + d.sysLot : ''}`,
        hasPartial: (pe > 0)
      }], '');
    }

    function setIbMainTab(tab) {
      ibMainTab = tab;
      document.querySelectorAll('#ibModeTabs .ib-mode-tab').forEach(b => {
        b.classList.toggle('active', b.dataset.ibtab === tab);
      });
      const pdaPane = document.getElementById('ibPdaMainPane');
      const dockPane = document.getElementById('ibDockPanel');
      const alertsPane = document.getElementById('ibAlertsPanel');
      const lotPane = document.getElementById('ibLotAuditPanel');
      if (pdaPane) pdaPane.style.display = (tab === 'PDA') ? 'block' : 'none';
      if (dockPane) dockPane.style.display = (tab === 'DOCK') ? 'block' : 'none';
      if (alertsPane) alertsPane.style.display = (tab === 'ALERTS') ? 'block' : 'none';
      if (lotPane) lotPane.style.display = (tab === 'LOTAUDIT') ? 'block' : 'none';

      if (tab === 'DOCK') { renderIbDockPanel(); if (!ibControlAlertsData) fetchControlAlertsForCurrentDate(true); }
      else if (tab === 'ALERTS') { renderIbAlertsPanel(); fetchControlAlertsForCurrentDate(true); }
      else if (tab === 'LOTAUDIT') renderIbLotAuditPanel();
      else renderInboundItemsList();
      renderIbV35ControlBadges();
    }

    function renderIbV35ControlBadges() {
      const targetD = getIbControlTargetDate();
      const s = getActiveInboundSession();
      const pdaCnt = (s && Array.isArray(s.items)) ? s.items.length : 0;
      const dockScoped = getDockRecvPallets(targetD).length;
      const dockAll = targetD ? getDockRecvPallets('').length : dockScoped;
      const lotScoped = computeRackLotAuditAnomalies(targetD).length;
      const lotAll = targetD ? computeRackLotAuditAnomalies('').length : lotScoped;

      const alertsUnres = (ibControlAlertsData && Array.isArray(ibControlAlertsData.sevenAlerts))
        ? ibControlAlertsData.sevenAlerts.filter(a => a.isUnresolved).length
        : 0;
      const e1 = document.getElementById('ibTabCntPda');
      const e2 = document.getElementById('ibTabCntDock');
      const e3 = document.getElementById('ibTabCntLot');
      const e4 = document.getElementById('ibTabCntAlerts');
      if (e1) e1.textContent = pdaCnt;
      if (e2) e2.textContent = (targetD && dockAll !== dockScoped) ? `${dockScoped}/${dockAll}` : `${dockScoped}`;
      if (e3) e3.textContent = (targetD && lotAll !== lotScoped) ? `${lotScoped}/${lotAll}` : `${lotScoped}`;
      if (e4) e4.textContent = ibControlAlertsData ? `${alertsUnres}` : '…';

      const bDock = document.querySelector('#ibModeTabs .ib-mode-tab[data-ibtab="DOCK"]');
      const bAlerts = document.querySelector('#ibModeTabs .ib-mode-tab[data-ibtab="ALERTS"]');
      const bLot = document.querySelector('#ibModeTabs .ib-mode-tab[data-ibtab="LOTAUDIT"]');
      if (bDock) bDock.classList.toggle('has-alert', dockScoped > 0);
      if (bAlerts) bAlerts.classList.toggle('has-alert', alertsUnres > 0);
      if (bLot) bLot.classList.toggle('has-alert', lotScoped > 0);
      updateInboundMainBadge();
    }

    function renderIbDockPanel() {
      const pane = document.getElementById('ibDockPanel');
      if (!pane) return;
      const targetD = getIbControlTargetDate();
      const scopeLbl = getIbControlScopeLabel();
      const docks = getDockRecvPallets(targetD);
      const docksAll = targetD ? getDockRecvPallets('') : docks;
      const doneList = getPutawayCompletedPallets(targetD);
      const bbDoneCnt = doneList.filter(p => p.isBbUnconverted).length;
      const relocDoneCnt = doneList.filter(p => p.relocCount > 0).length;
      const agingByKey = new Map();
      if (ibControlAlertsData && Array.isArray(ibControlAlertsData.dockAging)) {
        ibControlAlertsData.dockAging.forEach(a => agingByKey.set(`${a.loc}|${a.palletId}|${a.skuId}`, a));
      }
      const todayYmd = getTodayYmd();

      const totalPlts = docks.length + doneList.length;
      const pct = totalPlts > 0 ? Math.round((doneList.length / totalPlts) * 100) : (docks.length === 0 ? 100 : 0);
      const dockEa = docks.reduce((a, d) => a + d.sysQty, 0);
      const doneEa = doneList.reduce((a, p) => a + p.qty, 0);

      // SKU별 기준 입수 조회 헬퍼
      const packBySku = new Map();
      auditSkuCatalog.forEach(c => {
        if (c.skuId && c.packQty > 1) packBySku.set(String(c.skuId).toUpperCase(), c.packQty);
      });

      const q = ibDockSearchQuery;
      const matchQ = (str) => !q || String(str || '').toUpperCase().includes(q);

      const shownDocks = (ibDockSubFilter === 'ALL' || ibDockSubFilter === 'RECV')
        ? docks.filter(d => matchQ(`${d.palletId} ${d.skuId} ${d.skuName} ${d.loc} ${d.sysLot}`))
        : [];
      const shownDone = (ibDockSubFilter === 'ALL' || ibDockSubFilter === 'DONE' || ibDockSubFilter === 'BB' || ibDockSubFilter === 'RELOC')
        ? doneList.filter(p => {
            if (ibDockSubFilter === 'BB' && !p.isBbUnconverted) return false;
            if (ibDockSubFilter === 'RELOC' && !(p.relocCount > 0)) return false;
            return matchQ(`${p.origBB} ${p.palletLot} ${p.toLoc} ${p.finalLoc} ${p.routeText} ${p.fromLoc} ${p.skuId} ${p.skuName} ${p.worker} ${p.relocWorker}`);
          })
        : [];

      // v40.7: SKU별 현재 랙 재고 미리 그룹화 (3F-RECV 카드마다 O(1) 스마트 추천 랙 계산 + 1순위 중복 방지)
      const rackRowsBySku = new Map();
      auditSysRows.forEach(r => {
        if ((Number(r.sysQty) || 0) <= 0 || isDockRecvLoc(r.loc)) return;
        const sk = String(r.skuId || '').trim().toUpperCase();
        if (!sk) return;
        if (!rackRowsBySku.has(sk)) rackRowsBySku.set(sk, []);
        rackRowsBySku.get(sk).push(r);
      });
      const dockClaimedRecs = new Set();

      const dockCardsHtml = shownDocks.map((d, idx) => {
        const boxTxt = d.packQty > 1
          ? `완 ${Math.floor(d.sysQty / d.packQty)}B${d.sysQty % d.packQty > 0 ? ' + 잔' + (d.sysQty % d.packQty) + 'EA' : ''}`
          : '';
        const safeSku = String(d.skuId || '').replace(/'/g, "\\'");
        const safePal = String(d.palletId || '').replace(/'/g, "\\'");
        const dBadge = d.eventDate
          ? `<span class="badge-date-pill ${d.eventDate === todayYmd ? 'is-today' : ''}">📅 ${escapeHtml(d.eventDate)}</span>`
          : '';

        let smartStripHtml = '';
        if (typeof computeSmartPutawayRecommendations === 'function') {
          const skuKey = String(d.skuId || '').trim().toUpperCase();
          const skuRackRows = rackRowsBySku.get(skuKey) || [];
          const activeMode = (typeof smartPutawayMode !== 'undefined' && smartPutawayMode) ? smartPutawayMode : 'SMART';
          const isSmallDock = (typeof isSmallLotPutaway === 'function') && isSmallLotPutaway(d.sysQty, d.packQty, 1);
          const tryMerge = (activeMode === 'MERGE') || (activeMode === 'SMART' && isSmallDock);

          const mergePlan = (tryMerge && typeof computeMergePutawayTargets === 'function')
            ? computeMergePutawayTargets(skuRackRows, {
                skuId: skuKey,
                lot: d.palletId && d.palletId !== '(파렛트ID 없음)' ? d.palletId : '',
                sysLot: d.sysLot || '',
                expDate: d.expDate,
                incomingQty: d.sysQty,
                packQty: d.packQty,
                limit: 2
              })
            : null;

          const plan = computeSmartPutawayRecommendations(skuRackRows, {
            skuId: skuKey,
            lot: d.palletId && d.palletId !== '(파렛트ID 없음)' ? d.palletId : d.sysLot,
            expDate: d.expDate,
            mode: activeMode === 'MERGE' ? 'LOW' : activeMode,
            excludeLocs: Array.from(dockClaimedRecs),
            limit: (mergePlan && mergePlan.targets.length > 0) ? 1 : 2
          });

          if (mergePlan && mergePlan.targets.length > 0) {
            const mLines = mergePlan.targets.map((mt, mIdx) => {
              const safeLoc = mt.loc.replace(/'/g, "\\'");
              return `
                <div class="dock-smart-rec-item" style="border-color:rgba(192,132,252,0.42);">
                  <div style="min-width:0;">
                    <div class="dock-smart-rec-loc">${mIdx === 0 ? '🧩 ' : ''}${escapeHtml(mt.loc)}</div>
                    <div class="dock-smart-rec-why"><span class="${mt.matchCls}">${escapeHtml(mt.matchBadge)}</span>${escapeHtml(mt.metaText)}</div>
                  </div>
                  <div class="putaway-rec-btns">
                    <button type="button" class="btn-rec-mini btn-rec-map" style="padding:3px 6px; font-size:10.5px;" onclick="jumpToRecommendedRackOnMap('${safeLoc}')">지도</button>
                    <button type="button" class="btn-rec-mini btn-rec-merge" style="padding:3px 7px; font-size:10.5px;" onclick="copyToClipboard('${safeLoc}', '🧩 합적 대상 ${safeLoc} 복사됨!')">복사</button>
                  </div>
                </div>
              `;
            }).join('');
            const fbEmpty = plan.recs[0];
            const fbHtml = fbEmpty
              ? `<div class="dock-merge-fallback">
                   <span>만재 시 빈 랙 대안: <b style="color:#e2e8f0;">${escapeHtml(fbEmpty.code)}</b> (${escapeHtml(fbEmpty.reasonTag)})</span>
                   <button type="button" class="btn-rec-mini btn-rec-res" style="padding:2px 6px; font-size:10px;" onclick="reserveRecommendedEmpty('${fbEmpty.code.replace(/'/g, "\\'")}', '${safeSku}', true)">🏷️ 선점</button>
                 </div>`
              : '';
            const smallTag = isSmallDock
              ? `소량감지 ${formatQtyBoxSummary(d.sysQty, d.packQty)}`
              : '소량합적 모드';
            smartStripHtml = `
              <div class="dock-merge-rec-strip">
                <div class="dock-merge-rec-hd">
                  <span>🧩 소량 합적 추천 (기존 동일LOT)</span>
                  <span class="sp-merge-pill" style="padding:1px 6px; font-size:10px;">${escapeHtml(smallTag)}</span>
                </div>
                ${mLines}
                ${fbHtml}
              </div>
            `;
          } else if (plan.recs.length > 0) {
            dockClaimedRecs.add(plan.recs[0].code);
            const recLines = plan.recs.map((rc, rIdx) => {
              const safeLoc = rc.code.replace(/'/g, "\\'");
              return `
                <div class="dock-smart-rec-item">
                  <div style="min-width:0;">
                    <div class="dock-smart-rec-loc">${rIdx === 0 ? '⭐ ' : ''}${escapeHtml(rc.code)}</div>
                    <div class="dock-smart-rec-why">${escapeHtml(rc.reasonTag)}</div>
                  </div>
                  <div class="putaway-rec-btns">
                    <button type="button" class="btn-rec-mini btn-rec-copy" style="padding:3px 6px; font-size:10.5px;" onclick="copyPutawayFormattedCode('${safeLoc}')">📋 복사</button>
                    <button type="button" class="btn-rec-mini btn-rec-map" style="padding:3px 6px; font-size:10.5px;" onclick="jumpToRecommendedRackOnMap('${safeLoc}')">지도</button>
                    <button type="button" class="btn-rec-mini btn-rec-res" style="padding:3px 7px; font-size:10.5px;" onclick="reserveRecommendedEmpty('${safeLoc}', '${safeSku}', true)">🏷️ 선점</button>
                  </div>
                </div>
              `;
            }).join('');
            const noMergeNote = tryMerge
              ? `<div class="sp-merge-empty-note" style="font-size:10px; padding:4px 6px; margin-bottom:4px;">🧩 ${mergePlan && mergePlan.diffLotCount > 0 ? `기존 랙 ${mergePlan.diffLotCount}칸 LOT/유통일 불일치(혼적방지)` : '합적할 기존 정상 랙 없음'} → 저단 빈 랙 추천</div>`
              : '';
            smartStripHtml = `
              <div class="dock-smart-rec-strip">
                <div class="dock-smart-rec-hd">
                  <span>🧠 추천 적치 랙</span>
                  <span class="sp-vel-pill sp-vel-${plan.velocity.grade}" style="padding:1px 6px; font-size:10px;">${escapeHtml(plan.velocity.label)}</span>
                </div>
                ${noMergeNote}
                ${plan.fefo.fefoNote ? `<div class="sp-fefo-warn" style="font-size:10px; padding:4px 6px; margin-bottom:4px;">${escapeHtml(plan.fefo.fefoNote)}</div>` : ''}
                ${recLines}
              </div>
            `;
          }
        }

        return `
          <div class="ib-dock-card">
            <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:6px; margin-bottom:4px;">
              <div>
                <span class="badge badge-alloc" style="margin-left:0; margin-right:4px;">🚚 미적치 (RECV)</span>
                ${dBadge}
                ${(() => { const ag = agingByKey.get(`${d.loc}|${d.palletId}|${d.skuId}`); return ag ? `<span class="badge ${ag.agingSev === 'high' ? 'badge-diff' : (ag.agingSev === 'warn' ? 'badge-alloc' : 'badge-stock')}" style="margin-left:0;">⏱ ${escapeHtml(ag.agingLabel)}</span>` : ''; })()}
              </div>
              <strong style="font-size:13px; color:#ea580c; white-space:nowrap;">${d.sysQty.toLocaleString()} EA</strong>
            </div>
            <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap; margin-bottom:4px;">
              <span class="ib-route-pill" style="background:#9a3412; color:#ffedd5;">${escapeHtml(d.loc)} → 적치 대기중</span>
              <strong style="font-size:12.5px; color:#f8fafc;">${escapeHtml(d.palletId)}</strong>
            </div>
            <div style="font-size:12.5px; font-weight:800; color:#e2e8f0;">[${escapeHtml(d.skuId)}] ${escapeHtml(d.skuName || '')}</div>
            <div style="font-size:11px; color:#94a3b8; margin-top:2px;">
              ${boxTxt ? `<b>${escapeHtml(boxTxt)}</b> (입수 ${d.packQty}) · ` : ''}유통일: <b>${escapeHtml(d.expDate || '-')}</b>${d.sysLot ? ` · 입고LOT ${escapeHtml(d.sysLot)}` : ''}
            </div>
            ${smartStripHtml}
            <div style="display:flex; gap:4px; margin-top:7px;">
              <button type="button" class="btn-xs" style="flex:1; background:rgba(56,189,248,0.10); border-color:#93c5fd; color:#60a5fa;" onclick="openSkuLocationsModal('${safeSku}', '${safePal}')">📍 전체위치·더보기</button>
              <button type="button" class="btn-xs" style="background:rgba(168,85,247,0.12); border-color:#c084fc; color:#d8b4fe;" onclick="quickExcludePalletPrompt('${safePal}', '${safeSku}')">🅿️ 오류존제외</button>
              <button type="button" class="btn-xs" style="background:#0f172a; color:#fff; border-color:#0f172a;" onclick="openLabelPrintFromDockPallet(${idx})">🏷️ 식별표</button>
            </div>
          </div>
        `;
      }).join('');

      const doneCardsHtml = shownDone.slice(0, 120).map(p => {
        const pack = packBySku.get(p.skuId) || 1;
        const boxTxt = pack > 1
          ? `완 ${Math.floor(p.qty / pack)}B${p.qty % pack > 0 ? ' + 잔' + (p.qty % pack) + 'EA' : ''}`
          : '';
        const targetLoc = p.finalLoc || p.toLoc;
        const safeLoc = String(targetLoc || '').replace(/'/g, "\\'");
        const timeTxt = p.ymd === todayYmd ? (p.hhmm || p.ymd) : `${p.ymd.slice(5)} ${p.hhmm}`;
        const isReloc = (p.relocCount > 0);
        const stBadge = p.isBbUnconverted
          ? '<span class="badge badge-diff" style="margin-left:0;">⚠️ 적치완료(BB미변환)</span>'
          : (isReloc
            ? '<span class="badge badge-sync" style="margin-left:0;">🔁 재이동(수습완료)</span>'
            : '<span class="badge badge-ok" style="margin-left:0;">✅ 적치완료</span>');
        const lotInfo = p.origBB
          ? `원라벨 <b>${escapeHtml(p.origBB)}</b> → 적치LOT <b style="color:${p.isBbUnconverted ? '#dc2626' : '#0369a1'};">${escapeHtml(p.palletLot || '(공백)')}</b>`
          : `적치LOT <b style="color:${p.isBbUnconverted ? '#dc2626' : '#0369a1'};">${escapeHtml(p.palletLot || '(공백)')}</b>`;
        const wkTxt = [p.worker ? `👤 ${p.worker}` : '', (p.relocWorker && p.relocWorker !== p.worker) ? `수습:${p.relocWorker}` : ''].filter(Boolean).join(' · ');

        return `
          <div class="ib-put-card ${p.isBbUnconverted ? 'bb-warn' : (isReloc ? 'reloc-fixed' : '')}">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-bottom:4px;">
              <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                ${stBadge}
                <span style="font-size:11px; font-weight:800; color:#94a3b8;">⏱ ${escapeHtml(timeTxt)}</span>
              </div>
              <strong style="font-size:13px; color:${isReloc ? '#1d4ed8' : '#15803d'}; white-space:nowrap;">${p.qty.toLocaleString()} EA</strong>
            </div>
            <div style="margin-bottom:4px;">
              <span class="ib-route-pill" style="${isReloc ? 'background:#1e3a8a; color:#bfdbfe;' : ''}">${escapeHtml(p.routeText || `${p.fromLoc} → ${p.toLoc}`)}</span>
            </div>
            <div style="font-size:12.5px; font-weight:800; color:#f8fafc;">[${escapeHtml(p.skuId)}] ${escapeHtml(p.skuName || '')}</div>
            <div style="font-size:11px; color:#94a3b8; margin-top:2px; line-height:1.4;">
              ${lotInfo}${boxTxt ? ` · <b>${escapeHtml(boxTxt)}</b>` : ''}${wkTxt ? ` · ${escapeHtml(wkTxt)}` : ''}
            </div>
            <div style="display:flex; gap:5px; margin-top:7px;">
              <button type="button" class="btn-xs" style="flex:1; background:rgba(20,184,166,0.10); border-color:#5eead4; color:#5eead4;" onclick="closeInboundModal(); openAuditModalForCode('${safeLoc}')">🔍 ${isReloc ? '최종 랙 열기' : '적치 랙 열기'}</button>
              <button type="button" class="btn-xs" style="flex:0.8; background:rgba(56,189,248,0.10); border-color:#93c5fd; color:#60a5fa;" onclick="jumpPutawayLocTo2DMap('${safeLoc}')">🗺️ 2D지도</button>
            </div>
          </div>
        `;
      }).join('');

      const listBodyHtml = (shownDocks.length === 0 && shownDone.length === 0)
        ? `<div class="card" style="text-align:center; padding:20px; background:rgba(34,197,94,0.10); border:1.5px solid #86efac;">
             <div style="font-size:14px; font-weight:900; color:#4ade80; margin-bottom:4px;">${q ? '검색 결과 없음' : `✅ ${escapeHtml(scopeLbl)} 적치 추적 항목 0건`}</div>
             ${(targetD && docksAll.length > 0 && !q)
               ? `<div style="font-size:12px; color:#fb923c; font-weight:800; margin-top:4px;">⚠️ 타 일자 RECV 미적치가 <b>${docksAll.length} PLT</b> 남아 있습니다.</div>
                  <button type="button" class="btn-xs" style="margin-top:8px; background:#ea580c; color:#fff; border-color:#ea580c;" onclick="setIbControlDateMode('ALL')">📋 전체 누적 보기</button>`
               : `<div style="font-size:11.5px; color:#94a3b8;">2_sheet v2.11 동기화 후 당일 적치이동(RECV→랙)이 실시간 표시됩니다.</div>`}
           </div>`
        : `${dockCardsHtml}${doneCardsHtml}`;

      const prevOtherRecvHint = (targetD && docksAll.length > docks.length)
        ? `<div style="font-size:11px; color:#fde68a; margin-top:4px; font-weight:700;">※ 타 일자 RECV 잔류 +${docksAll.length - docks.length} PLT 포함 시 전체 미적치 ${docksAll.length} PLT</div>`
        : '';

      pane.innerHTML = `
        <div class="ib-put-summary-box">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:5px;">
            <span style="font-size:12.5px; font-weight:900; color:#38bdf8;">🚚 ${escapeHtml(scopeLbl)} 적치율 ${pct}% (${doneList.length}/${totalPlts} PLT)</span>
            <div style="display:flex; gap:4px;">
              <button type="button" class="btn-xs" style="background:#0284c7; color:#fff; border-color:#38bdf8; padding:3px 7px; font-size:11px;" onclick="copyDockWaitingReport()">💬 적치현황 복사</button>
              <button type="button" class="btn-xs" style="background:rgba(255,255,255,0.14); color:#fff; border-color:rgba(255,255,255,0.25); padding:3px 7px; font-size:11px;" onclick="loadList(false)">🔄</button>
            </div>
          </div>
          <div style="font-size:11.5px; font-weight:800; display:flex; gap:10px; flex-wrap:wrap; margin-bottom:5px;">
            <span style="color:#fb923c;">🚚 미적치 RECV: ${docks.length} PLT (${dockEa.toLocaleString()}EA)</span>
            <span style="color:#4ade80;">✅ 적치완료: ${doneList.length} PLT (${doneEa.toLocaleString()}EA)</span>
          </div>
          <div class="audit-progress-track"><div class="audit-progress-fill" style="width:${pct}%;"></div></div>
          ${prevOtherRecvHint}
        </div>

        <div class="ib-put-sub-pills">
          <button type="button" class="ib-put-sub-btn ${ibDockSubFilter === 'ALL' ? 'active' : ''}" onclick="setIbDockSubFilter('ALL')">전체 (${totalPlts})</button>
          <button type="button" class="ib-put-sub-btn sub-recv ${ibDockSubFilter === 'RECV' ? 'active' : ''}" onclick="setIbDockSubFilter('RECV')">🚚 미적치 (${docks.length})</button>
          <button type="button" class="ib-put-sub-btn sub-done ${ibDockSubFilter === 'DONE' ? 'active' : ''}" onclick="setIbDockSubFilter('DONE')">✅ 적치완료 (${doneList.length})</button>
          ${relocDoneCnt > 0 ? `<button type="button" class="ib-put-sub-btn sub-reloc ${ibDockSubFilter === 'RELOC' ? 'active' : ''}" onclick="setIbDockSubFilter('RELOC')">🔁 재이동 (${relocDoneCnt})</button>` : ''}
          ${bbDoneCnt > 0 ? `<button type="button" class="ib-put-sub-btn sub-bb ${ibDockSubFilter === 'BB' ? 'active' : ''}" onclick="setIbDockSubFilter('BB')">🔴 BB미변환 (${bbDoneCnt})</button>` : ''}
        </div>

        ${docks.length > 0 ? `
        <div class="sp-mode-bar" style="margin-bottom:7px;">
          <button type="button" class="sp-mode-btn ${smartPutawayMode === 'SMART' ? 'active' : ''}" onclick="setSmartPutawayMode('SMART', 'DOCK')">🧠 스마트</button>
          <button type="button" class="sp-mode-btn mode-merge ${smartPutawayMode === 'MERGE' ? 'active' : ''}" onclick="setSmartPutawayMode('MERGE', 'DOCK')">🧩 소량합적</button>
          <button type="button" class="sp-mode-btn ${smartPutawayMode === 'LOW' ? 'active' : ''}" onclick="setSmartPutawayMode('LOW', 'DOCK')">⬇️ 1~2단</button>
          <button type="button" class="sp-mode-btn ${smartPutawayMode === 'HIGH' ? 'active' : ''}" onclick="setSmartPutawayMode('HIGH', 'DOCK')">⬆️ 3단+</button>
        </div>` : ''}

        <div style="margin-bottom:7px;">
          <input type="text" id="ibDockSearchInput" value="${escapeHtml(ibDockSearchQuery)}"
                 placeholder="BB 파렛트ID · 적치 랙(G12) · SKU · LOT 검색"
                 style="padding:7px 9px; font-size:12.5px;"
                 oninput="setIbDockSearch(this.value)">
        </div>

        <div style="max-height:50vh; overflow-y:auto;">${listBodyHtml}</div>
      `;
    }

    function copyDockWaitingReport() {
      const targetD = getIbControlTargetDate();
      const scopeLbl = getIbControlScopeLabel();
      const docks = getDockRecvPallets(targetD);
      const doneList = getPutawayCompletedPallets(targetD);
      const total = docks.length + doneList.length;
      if (total === 0) { showToast('복사할 적치 추적 내역이 없습니다.'); return; }
      const pct = Math.round((doneList.length / total) * 100);
      const lines = [`[파렛트 적치 추적 현황] ${scopeLbl} · 적치율 ${pct}% (완료 ${doneList.length} / 미적치 ${docks.length})`];

      if (docks.length > 0) {
        lines.push('', `■ 🚚 미적치 (3F-RECV 잔류: ${docks.length} PLT)`);
        docks.forEach((d, i) => {
          const bTxt = d.packQty > 1 ? ` / 완${Math.floor(d.sysQty / d.packQty)}B${d.sysQty % d.packQty > 0 ? '+잔' + (d.sysQty % d.packQty) : ''}` : '';
          lines.push(`${i + 1}. ${d.palletId} | [${d.skuId}] ${d.skuName} | ${d.sysQty.toLocaleString()}EA${bTxt} | EXP:${d.expDate || '-'}`);
        });
      }
      if (doneList.length > 0) {
        lines.push('', `■ ✅ 적치완료 (랙 이동: ${doneList.length} PLT)`);
        doneList.slice(0, 60).forEach((p, i) => {
          const bbTag = p.origBB ? `${p.origBB}→` : '';
          const warnTag = p.isBbUnconverted ? ' [⚠️BB미변환]' : '';
          const locTag = p.relocCount > 0 ? `${p.toLoc}→✅${p.finalLoc}(재이동)` : p.toLoc;
          lines.push(`${i + 1}. [${p.hhmm || p.ymd}] ${bbTag}${locTag} (LOT:${p.palletLot || '-'})${warnTag} | ${p.skuId} | ${p.qty.toLocaleString()}EA${p.worker ? ' · ' + p.worker : ''}`);
        });
      }
      copyToClipboard(lines.join('\n'), `🚚 ${scopeLbl} 적치현황 (완료 ${doneList.length} / 미적치 ${docks.length}) 복사 완료!`);
    }

    function renderIbLotAuditPanel() {
      const pane = document.getElementById('ibLotAuditPanel');
      if (!pane) return;
      const targetD = getIbControlTargetDate();
      const scopeLbl = getIbControlScopeLabel();
      const list = computeRackLotAuditAnomalies(targetD);
      const listAll = targetD ? computeRackLotAuditAnomalies('') : list;
      const todayYmd = getTodayYmd();

      if (list.length === 0) {
        const extraHint = (targetD && listAll.length > 0)
          ? `<div style="font-size:12px; color:#f87171; font-weight:800; margin-top:6px;">⚠️ 이전 날짜 적치 누적 이상이 <b>${listAll.length}건</b> 남아 있습니다.</div>
             <button type="button" class="btn-xs" style="margin-top:8px; background:#dc2626; color:#fff; border-color:#dc2626;" onclick="setIbControlDateMode('ALL')">📋 전체 누적 ${listAll.length}건 보기</button>`
          : `<div style="font-size:12px; color:#94a3b8; line-height:1.45;">${selectedFloor} 전체 랙에 센터 임시 파렛트 번호(BB...) 잔류나<br>유사 LOT 오타 의심 건이 발견되지 않았습니다.</div>`;
        pane.innerHTML = `
          <div class="card" style="text-align:center; padding:22px; background:rgba(34,197,94,0.10); border:1.5px solid #86efac;">
            <div style="font-size:14.5px; font-weight:900; color:#4ade80; margin-bottom:4px;">✅ ${escapeHtml(scopeLbl)} 적치 LOT 이상 0건</div>
            ${extraHint}
          </div>
        `;
        return;
      }

      const bbCnt = list.filter(x => x.kind === 'BB_UNCONVERTED' || x.kind === 'LOT_BLANK').length;
      const typoCnt = list.length - bbCnt;

      const cardsHtml = list.slice(0, 80).map(a => {
        const badgeTxt = a.kind === 'BB_UNCONVERTED'
          ? '🔴 BB 미변환'
          : (a.kind === 'LOT_BLANK' ? '🔴 LOT 공백' : (a.kind === 'LOT_TYPO' ? '🟠 오타 의심' : '🟠 형식 주의'));
        const dBadge = a.eventDate
          ? `<span class="badge-date-pill ${a.eventDate === todayYmd ? 'is-today' : ''}">📅 ${escapeHtml(a.eventDate)}</span>`
          : '';
        const safeLoc = String(a.loc || '').replace(/'/g, "\\'");
        const safeSku = String(a.skuId || '').replace(/'/g, "\\'");
        return `
          <div class="ib-lot-audit-card ${a.sev === 'warn' ? 'typo' : ''}">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-bottom:4px;">
              <div>${dBadge}<strong style="font-size:13.5px; color:#f8fafc;">${escapeHtml(a.loc)}</strong></div>
              <span class="badge ${a.sev === 'high' ? 'badge-diff' : 'badge-alloc'}" style="margin-left:0;">${badgeTxt}</span>
            </div>
            <div style="font-size:12px; font-weight:800; color:#e2e8f0;">[${escapeHtml(a.skuId)}] ${escapeHtml(a.skuName || '')}</div>
            <div style="font-size:11px; color:#94a3b8; margin-top:2px;">
              현재 파렛트(T): <b style="color:#dc2626;">${escapeHtml(a.palletId)}</b>${a.suggestion ? ` → 추천: <b style="color:#4ade80;">${escapeHtml(a.suggestion)}</b>` : ''} · EXP ${escapeHtml(a.expDate || '-')} · ${a.sysQty.toLocaleString()}EA
            </div>
            <div style="font-size:11px; color:#fdba74; font-weight:700; margin-top:3px;">⚠️ ${escapeHtml(a.reason)}</div>
            <div style="display:flex; gap:5px; margin-top:7px;">
              <button type="button" class="btn-xs" style="flex:1; background:rgba(20,184,166,0.10); border-color:#5eead4; color:#5eead4;" onclick="closeInboundModal(); openAuditModalForCode('${safeLoc}')">🔍 이 랙 열기</button>
              <button type="button" class="btn-xs" style="flex:1; background:rgba(56,189,248,0.10); border-color:#93c5fd; color:#60a5fa;" onclick="openSkuLocationsModal('${safeSku}')">📍 동일 SKU 비교</button>
            </div>
          </div>
        `;
      }).join('');

      const allHint = (targetD && listAll.length > list.length)
        ? ` <span style="opacity:0.8;">(전체 ${listAll.length}건)</span>`
        : '';

      pane.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; background:rgba(239,68,68,0.12); border:1.5px solid #f87171; border-radius:9px; padding:8px 10px; margin-bottom:8px; flex-wrap:wrap;">
          <div style="font-size:12px; font-weight:900; color:#f87171;">🏷️ ${escapeHtml(scopeLbl)}: BB ${bbCnt} · 오타 ${typoCnt}${allHint}</div>
          <div style="display:flex; gap:4px;">
            ${(targetD && listAll.length > list.length) ? `<button type="button" class="btn-xs" onclick="setIbControlDateMode('ALL')">전체보기</button>` : ''}
            <button type="button" class="btn-xs" style="background:#dc2626; color:#fff; border-color:#dc2626;" onclick="copyRackLotAuditReport()">📋 복사</button>
          </div>
        </div>
        <div style="max-height:56vh; overflow-y:auto;">${cardsHtml}</div>
      `;
    }

    function copyRackLotAuditReport() {
      const targetD = getIbControlTargetDate();
      const scopeLbl = getIbControlScopeLabel();
      const list = computeRackLotAuditAnomalies(targetD);
      if (list.length === 0) { showToast('복사할 적치 LOT 이상 건이 없습니다.'); return; }
      const lines = [`[적치 파렛트(LOT) 수정 요청] ${selectedFloor} · ${scopeLbl} (총 ${list.length}건)`];
      list.forEach((a, i) => {
        const tag = a.kind === 'BB_UNCONVERTED' ? 'BB미변환' : (a.kind === 'LOT_BLANK' ? 'LOT공백' : 'LOT오타의심');
        const sug = a.suggestion ? ` → ${a.suggestion}` : '';
        lines.push(`${i + 1}. ${a.eventDate ? '[' + a.eventDate + '] ' : ''}[${tag}] ${a.loc} | ${a.skuId} | 현재:${a.palletId}${sug} | EXP:${a.expDate || '-'} | ${a.sysQty.toLocaleString()}EA`);
      });
      copyToClipboard(lines.join('\n'), `🏷️ ${scopeLbl} LOT 수정요청 ${list.length}건 복사 완료!`);
    }

    function toggleIbPreConfirmGate() {
      ibGatePanelOpen = !ibGatePanelOpen;
      const box = document.getElementById('ibPreConfirmGateBox');
      if (!box) return;
      if (!ibGatePanelOpen) {
        box.style.display = 'none';
        return;
      }
      renderIbPreConfirmGate();
    }

    function renderIbPreConfirmGate() {
      const box = document.getElementById('ibPreConfirmGateBox');
      if (!box) return;
      const targetD = getIbControlTargetDate();
      const scopeLbl = getIbControlScopeLabel();
      const s = getActiveInboundSession();
      const items = Array.isArray(s.items) ? s.items : [];
      let pendingCnt = 0, warnCnt = 0, noPhotoCnt = 0;
      items.forEach(it => {
        const m = computeInboundItemMetrics(it);
        const aud = auditInboundItemPda(it, m);
        if (!m.hasCounted) pendingCnt++;
        if (aud.warnings.length > 0) warnCnt++;
        if (aud.needsPhoto) noPhotoCnt++;
      });
      const dockCnt = getDockRecvPallets(targetD).length;
      const dockAll = targetD ? getDockRecvPallets('').length : dockCnt;
      const putDoneCnt = getPutawayCompletedPallets(targetD).length;
      const lotCnt = computeRackLotAuditAnomalies(targetD).length;
      const lotAll = targetD ? computeRackLotAuditAnomalies('').length : lotCnt;
      const totalRisk = pendingCnt + warnCnt + noPhotoCnt + dockCnt + lotCnt;

      box.style.display = 'block';
      box.innerHTML = `
        <div class="ib-gate-banner ${totalRisk === 0 ? 'all-ok' : ''}">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:5px;">
            <strong style="color:${totalRisk === 0 ? '#15803d' : '#991b1b'};">🛡️ 확정 전 최종 점검 (${escapeHtml(scopeLbl)})</strong>
            <button type="button" class="btn-xs" onclick="toggleIbPreConfirmGate()">닫기 ✕</button>
          </div>
          <div class="ib-gate-row">
            <span>1. 현재 전표 미검수 잔여</span>
            <button type="button" class="btn-xs" style="${pendingCnt > 0 ? 'color:#fca5a5; border-color:#f87171;' : 'color:#86efac;'}" onclick="setIbMainTab('PDA'); setInboundFilter('PENDING')">${pendingCnt > 0 ? `⚠️ ${pendingCnt}건 보기` : '✅ 0건'}</button>
          </div>
          <div class="ib-gate-row">
            <span>2. PDA 수량·날짜·LOT 감사경고</span>
            <button type="button" class="btn-xs" style="${warnCnt > 0 ? 'color:#fca5a5; border-color:#f87171;' : 'color:#86efac;'}" onclick="setIbMainTab('PDA'); setInboundFilter('AUDIT_WARN')">${warnCnt > 0 ? `🚨 ${warnCnt}건 보기` : '✅ 0건'}</button>
          </div>
          <div class="ib-gate-row">
            <span>3. 오류 품목 현장사진 미첨부</span>
            <button type="button" class="btn-xs" style="${noPhotoCnt > 0 ? 'color:#fdba74; border-color:#fb923c;' : 'color:#86efac;'}" onclick="setIbMainTab('PDA'); setInboundFilter('NEED_PHOTO')">${noPhotoCnt > 0 ? `📷 ${noPhotoCnt}건 보기` : '✅ 0건'}</button>
          </div>
          <div class="ib-gate-row">
            <span>4. 파렛트 적치 (완료 ${putDoneCnt} / 미적치 ${dockCnt}${targetD && dockAll > dockCnt ? ` · 전체RECV ${dockAll}` : ''})</span>
            <button type="button" class="btn-xs" style="${dockCnt > 0 ? 'color:#fdba74; border-color:#fb923c;' : 'color:#86efac;'}" onclick="setIbMainTab('DOCK')">${dockCnt > 0 ? `🚚 ${dockCnt} PLT 보기` : '✅ 0 PLT'}</button>
          </div>
          <div class="ib-gate-row">
            <span>5. 적치 랙 BB·LOT 오타${targetD ? ` (전체 ${lotAll})` : ''}</span>
            <button type="button" class="btn-xs" style="${lotCnt > 0 ? 'color:#fca5a5; border-color:#f87171;' : 'color:#86efac;'}" onclick="setIbMainTab('LOTAUDIT')">${lotCnt > 0 ? `🏷️ ${lotCnt}건 보기` : '✅ 0건'}</button>
          </div>
        </div>
      `;
    }

    function parseA4PalletSheetOcr(rawText) {
      const upper = String(rawText || '').toUpperCase();
      const base = parseBoxLabelOcrFields(upper);

      let layers = 0, tiers = 0, boxCount = 0;
      const tiHiM = upper.match(/(\d{1,2})\s*[*X×]\s*(\d{1,2})\s*=\s*(\d{1,4})/);
      if (tiHiM) {
        layers = parseInt(tiHiM[1], 10) || 0;
        tiers = parseInt(tiHiM[2], 10) || 0;
        boxCount = parseInt(tiHiM[3], 10) || (layers * tiers);
      }
      if (!boxCount) {
        const boxM = upper.match(/\b(\d{1,4})\s*BOX\b/);
        if (boxM) boxCount = parseInt(boxM[1], 10) || 0;
      }

      const eaNums = [];
      const eaRe = /(\d{1,3}(?:,\d{3})+|\d{1,6})\s*EA\b/g;
      let em;
      while ((em = eaRe.exec(upper)) !== null) {
        const v = parseInt(em[1].replace(/,/g, ''), 10) || 0;
        if (v > 0 && !eaNums.includes(v)) eaNums.push(v);
      }
      eaNums.sort((a, b) => a - b);

      let packQty = 0;
      let totalEa = 0;
      if (eaNums.length >= 2) {
        if (boxCount > 0) {
          for (let i = 0; i < eaNums.length; i++) {
            for (let j = i + 1; j < eaNums.length; j++) {
              if (eaNums[i] * boxCount === eaNums[j]) {
                packQty = eaNums[i];
                totalEa = eaNums[j];
              }
            }
          }
        }
        if (!packQty) packQty = eaNums[0];
        if (!totalEa) totalEa = eaNums[eaNums.length - 1];
      } else if (eaNums.length === 1) {
        if (boxCount > 1 && eaNums[0] >= boxCount * 2 && eaNums[0] % boxCount === 0) {
          totalEa = eaNums[0];
          packQty = Math.round(totalEa / boxCount);
        } else {
          packQty = eaNums[0];
          if (boxCount > 0) totalEa = packQty * boxCount;
        }
      }
      if (boxCount > 0 && packQty > 0 && !totalEa) totalEa = boxCount * packQty;

      const foundDates = [];
      const dateRe = /\b(20\d{2})[.\-/](\d{2})[.\-/](\d{2})\b/g;
      let dm;
      while ((dm = dateRe.exec(upper)) !== null) {
        const ymd = `${dm[1]}-${dm[2]}-${dm[3]}`;
        if (!foundDates.includes(ymd)) foundDates.push(ymd);
      }
      foundDates.sort();

      const todayYmd = getTodayYmd();
      let expDate = '';
      let mfgDate = '';
      let inDate = '';
      if (foundDates.length >= 3) {
        expDate = foundDates[foundDates.length - 1];
        mfgDate = foundDates[0];
        inDate = foundDates[1];
      } else if (foundDates.length === 2) {
        expDate = foundDates[1];
        mfgDate = foundDates[0];
      } else if (foundDates.length === 1) {
        if (foundDates[0] > todayYmd) expDate = foundDates[0];
        else mfgDate = foundDates[0];
      }
      if (!expDate && base.expDate) expDate = formatIbDateAuto(base.expDate);

      let lot = base.mfgLot || '';
      if (!lot) {
        const lines = upper.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        for (let i = 0; i < lines.length; i++) {
          const mLot = lines[i].match(/\bLOT\b[^A-Z0-9]*([A-Z0-9-]{2,14})\b/);
          if (mLot && !/^(NUMBER|BOX|EA|DATE)$/.test(mLot[1])) {
            lot = mLot[1];
            break;
          }
        }
      }

      const skuId = base.matchedCatalog ? base.matchedCatalog.skuId : (base.rawSku || '');
      const mathVerified = !!(boxCount > 0 && packQty > 0 && totalEa > 0 && (boxCount * packQty === totalEa));

      return {
        skuId,
        matchedCatalog: base.matchedCatalog,
        layers,
        tiers,
        boxCount,
        packQty,
        totalEa,
        mathVerified,
        mfgDate,
        inDate,
        expDate,
        lot,
        rawText: upper
      };
    }

    function resetIbA4CompareBox() {
      lastA4ParsedData = null;
      const resEl = document.getElementById('ibA4CompareResult');
      if (resEl) {
        resEl.innerHTML = '이상 의심 파렛트의 <b>A4 부착표</b>를 촬영하면 품목코드·박스수·내입수·총수량·제조일·유통기한·LOT를 자동 추출해 PDA 값과 즉시 비교합니다.';
      }
    }

    async function handleIbA4SheetPhotoOcr(evt) {
      const file = evt.target.files && evt.target.files[0];
      evt.target.value = '';
      if (!file) return;

      const resEl = document.getElementById('ibA4CompareResult');
      if (resEl) resEl.innerHTML = '⏳ A4 부착표 고해상도 글자 판독 중... (약 2~3초)';

      try {
        if (typeof Tesseract === 'undefined') {
          throw new Error('글자 인식 엔진 로딩 중입니다. 잠시 후 다시 시도해 주세요.');
        }

        const dataUrl = await new Promise((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(fr.result);
          fr.onerror = reject;
          fr.readAsDataURL(file);
        });

        const img = await new Promise((resolve, reject) => {
          const im = new Image();
          im.onload = () => resolve(im);
          im.onerror = reject;
          im.src = dataUrl;
        });

        const canvas = document.createElement('canvas');
        const maxW = 1600;
        const scale = img.width > maxW ? (maxW / img.width) : 1;
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        const idata = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const d = idata.data;
        for (let i = 0; i < d.length; i += 4) {
          const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          const c = Math.max(0, Math.min(255, (g - 128) * 1.48 + 128));
          d[i] = c; d[i + 1] = c; d[i + 2] = c;
        }
        ctx.putImageData(idata, 0, 0);

        if (!ocrWorkerInstance) ocrWorkerInstance = await Tesseract.createWorker('eng');
        const ret = await ocrWorkerInstance.recognize(canvas);
        const text = (ret && ret.data && ret.data.text) ? ret.data.text : '';
        const a4 = parseA4PalletSheetOcr(text);
        lastA4ParsedData = a4;

        playBeep(1550, 0.08);
        renderIbA4CompareTable(a4);
      } catch (err) {
        if (resEl) resEl.innerHTML = `<span style="color:#dc2626; font-weight:800;">⚠️ A4 부착표 판독 오류: ${escapeHtml(err.message || err)}</span>`;
      }
    }

    function renderIbA4CompareTable(a4) {
      const resEl = document.getElementById('ibA4CompareResult');
      if (!resEl || !a4) return;
      const sess = getActiveInboundSession();
      const item = (sess.items || []).find(x => x.id === ibEditingItemId) || {};
      const curSku = String((document.getElementById('ibEditSkuId') || {}).value || item.skuId || '').trim().toUpperCase();
      const curPack = Number((document.getElementById('ibEditPack') || {}).value) || Number(item.packQty) || 1;
      const pdaNorm = Number(item.pdaNormQty) || 0;
      const pdaRows = Array.isArray(item.pdaRows) ? item.pdaRows : [];
      const pdaExp = formatIbDateAuto(item.pdaExp || item.defaultExp || (pdaRows[0] && pdaRows[0].expDate) || '');
      const pdaMfg = formatIbDateAuto((pdaRows[0] && pdaRows[0].mnfcDate) || '');
      const pdaLot = ((Array.isArray(item.pdaLots) && item.pdaLots[0]) || item.defaultLot || '').toUpperCase();

      const skuOk = a4.skuId ? (normalizeSearchSep(a4.skuId) === normalizeSearchSep(curSku)) : null;
      const packOk = a4.packQty > 0 ? (curPack <= 1 || a4.packQty === curPack) : null;
      const qtyMatchAnyRow = a4.totalEa > 0 && (pdaNorm === a4.totalEa || pdaRows.some(r => Number(r.normQty) === a4.totalEa));
      const qtyOk = a4.totalEa > 0 && pdaNorm > 0 ? qtyMatchAnyRow : null;
      const expOk = a4.expDate && pdaExp ? (a4.expDate === pdaExp) : null;
      const mfgOk = a4.mfgDate && pdaMfg ? (a4.mfgDate === pdaMfg) : null;
      const lotOk = a4.lot && pdaLot ? (a4.lot === pdaLot) : null;

      const fmtRow = (label, a4Val, pdaVal, okState) => {
        const cls = okState === true ? 'row-ok' : (okState === false ? 'row-diff' : 'row-warn');
        const stTxt = okState === true ? '✓ 일치' : (okState === false ? '⚠️ 불일치' : '확인');
        return `<tr class="${cls}"><td><b>${label}</b></td><td>${escapeHtml(a4Val || '-')}</td><td>${escapeHtml(pdaVal || '-')}</td><td>${stTxt}</td></tr>`;
      };

      const tiHiTxt = (a4.layers > 0 && a4.tiers > 0) ? `${a4.layers}×${a4.tiers}=${a4.boxCount}B` : (a4.boxCount > 0 ? `${a4.boxCount}BOX` : '-');
      const mathBadge = a4.mathVerified ? '<span class="badge badge-ok" style="margin-left:0;">✓ 박스×입수 검산일치</span>' : '';

      resEl.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-top:4px; flex-wrap:wrap;">
          <span style="font-size:11px; font-weight:800; color:#f8fafc;">재적: ${escapeHtml(tiHiTxt)} ${mathBadge}</span>
          <button type="button" class="btn-xs" style="background:#16a34a; color:#fff; border-color:#16a34a;" onclick="applyA4ParsedToInboundForm()">📥 A4 값으로 파렛트 채우기</button>
        </div>
        <table class="a4-cmp-table">
          <thead><tr><th>항목</th><th>A4 부착표(OCR)</th><th>PDA / 현재값</th><th>판정</th></tr></thead>
          <tbody>
            ${fmtRow('SKU', a4.skuId, curSku, skuOk)}
            ${fmtRow('내입수', a4.packQty ? a4.packQty + 'EA' : '-', curPack > 1 ? curPack + 'EA' : '0(미설정)', packOk)}
            ${fmtRow('총수량', a4.totalEa ? a4.totalEa.toLocaleString() + 'EA' : '-', pdaNorm > 0 ? pdaNorm.toLocaleString() + 'EA' : '-', qtyOk)}
            ${fmtRow('유통일', a4.expDate, pdaExp, expOk)}
            ${fmtRow('제조일', a4.mfgDate, pdaMfg, mfgOk)}
            ${fmtRow('LOT', a4.lot, pdaLot, lotOk)}
          </tbody>
        </table>
      `;
    }

    function applyA4ParsedToInboundForm() {
      if (!lastA4ParsedData) return;
      const a4 = lastA4ParsedData;
      if (a4.packQty > 0) {
        document.getElementById('ibEditPack').value = a4.packQty;
      }
      if (a4.layers > 0 && a4.tiers > 0) {
        document.getElementById('ibPltLayers').value = a4.layers;
        document.getElementById('ibPltTiers').value = a4.tiers;
        document.getElementById('ibPltTopFull').value = 0;
        recalcIbPalletFromGrid();
      } else if (a4.boxCount > 0) {
        document.getElementById('ibPltFullBoxes').value = a4.boxCount;
      }
      if (a4.lot) document.getElementById('ibPltLot').value = a4.lot;
      if (a4.expDate) document.getElementById('ibPltExp').value = a4.expDate;
      onIbItemSpecChanged();
      updateIbPalletPreview();
      showToast(`📥 A4 부착표 값 반영됨 (${a4.boxCount || 0}B × ${a4.packQty || 0}EA · LOT ${a4.lot || '-'})`);
    }

