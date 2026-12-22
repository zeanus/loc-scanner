// Module 02: Camera Lens Selector, Barcode Scanner Engine & Empty Confirm (v42.0-20261222)
    // ================= 후면 카메라 강제 고정 & 고화질 메인 렌즈 선택 =================
    function isFrontCameraInfo(label, caps, settings) {
      const lbl = String(label || '').toLowerCase();
      if (/front|user|전면|selfie|내부/.test(lbl)) return true;
      if (settings && settings.facingMode === 'user') return true;
      if (caps && Array.isArray(caps.facingMode) && caps.facingMode.length === 1 && caps.facingMode[0] === 'user') return true;
      return false;
    }

    function isRearTrackConfirmed(track) {
      if (!track) return false;
      try {
        const st = track.getSettings ? track.getSettings() : {};
        const caps = track.getCapabilities ? track.getCapabilities() : {};
        if (isFrontCameraInfo(track.label, caps, st)) return false;
        if (st.facingMode === 'environment') return true;
        if (Array.isArray(caps.facingMode) && caps.facingMode.includes('environment')) return true;
        if (/back|rear|후면|environment/i.test(track.label || '')) return true;
      } catch (e) {}
      return false;
    }

    async function enumerateRearCameras() {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videos = devices.filter(d => d.kind === 'videoinput');
      const nonFronts = videos.filter(d => {
        let caps = null;
        try { if (typeof d.getCapabilities === 'function') caps = d.getCapabilities(); } catch (e) {}
        return !isFrontCameraInfo(d.label, caps, null);
      });
      const filtered = nonFronts.filter(d => !/depth|tof|infrared|\bir\b/i.test(d.label || ''));
      if (filtered.length > 0) return filtered;
      return nonFronts;
    }

    function scoreCameraDevice(dev) {
      let score = 0;
      const label = (dev.label || '').toLowerCase();

      try {
        if (typeof dev.getCapabilities === 'function') {
          const caps = dev.getCapabilities();
          if (caps) {
            if (Array.isArray(caps.facingMode)) {
              if (caps.facingMode.includes('environment')) score += 200;
              if (caps.facingMode.includes('user')) score -= 1000;
            }
            const maxW = (caps.width && caps.width.max) ? caps.width.max : 0;
            const maxH = (caps.height && caps.height.max) ? caps.height.max : 0;
            if (maxW > 0 && maxH > 0) {
              score += Math.min((maxW * maxH) / 50000, 300);
            }
            if (caps.torch) score += 45;
            if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) score += 55;
          }
        }
      } catch (e) {}

      if (/back|rear|후면|environment/.test(label)) score += 60;
      if (/front|user|전면|selfie/.test(label)) score -= 1000;
      if (/ultra|0\.5|0\.6|macro|depth|tof|접사|초광각/.test(label)) score -= 70;
      if (/tele|periscope|망원/.test(label)) score -= 35;
      if (/main|primary|standard|기본/.test(label)) score += 35;

      return score;
    }

    function findSavedOrBestCamera(rears) {
      if (!rears || rears.length === 0) return null;

      const savedId = localStorage.getItem(CAM_ID_KEY);
      const savedLabel = localStorage.getItem(CAM_LABEL_KEY);
      if (savedId) {
        const byId = rears.find(c => c.deviceId === savedId);
        if (byId) return { device: byId, source: 'saved' };
      }
      if (savedLabel) {
        const byLabel = rears.find(c => c.label && c.label === savedLabel);
        if (byLabel) return { device: byLabel, source: 'saved' };
      }

      let best = rears[0];
      let bestScore = scoreCameraDevice(rears[0]);
      let minScore = bestScore;

      for (let i = 1; i < rears.length; i++) {
        const s = scoreCameraDevice(rears[i]);
        if (s > bestScore) {
          bestScore = s;
          best = rears[i];
        }
        if (s < minScore) minScore = s;
      }

      return { device: best, source: (bestScore > minScore ? 'auto-best' : 'default') };
    }

    // 전면(user) 카메라 원천 차단: deviceId 지정 시에도 facingMode: 'environment' 강제 병행
    async function openHighResStream(deviceId) {
      if (deviceId) {
        try {
          return await navigator.mediaDevices.getUserMedia({
            video: {
              deviceId: { exact: deviceId },
              facingMode: { ideal: 'environment' },
              width: { ideal: 1920 },
              height: { ideal: 1080 }
            },
            audio: false
          });
        } catch (e1) {
          return await navigator.mediaDevices.getUserMedia({
            video: { deviceId: { exact: deviceId } },
            audio: false
          });
        }
      }

      try {
        return await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { exact: 'environment' },
            width: { ideal: 1920 },
            height: { ideal: 1080 }
          },
          audio: false
        });
      } catch (e2) {
        try {
          return await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { exact: 'environment' } },
            audio: false
          });
        } catch (e3) {
          return await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
            audio: false
          });
        }
      }
    }

    function scoreOpenedTrack(track) {
      if (!track) return -9999;
      let score = 0;
      try {
        const st = track.getSettings ? track.getSettings() : {};
        const caps = track.getCapabilities ? track.getCapabilities() : {};
        if (isFrontCameraInfo(track.label, caps, st)) return -9999;
        if (st.facingMode === 'environment') score += 200;
        const w = st.width || (caps.width && caps.width.max) || 0;
        const h = st.height || (caps.height && caps.height.max) || 0;
        const maxW = (caps.width && caps.width.max) || w;
        const maxH = (caps.height && caps.height.max) || h;

        score += Math.min((w * h) / 40000, 150);
        score += Math.min((maxW * maxH) / 50000, 300);
        if (caps.torch) score += 45;
        if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) score += 60;
      } catch (e) {}
      return score;
    }

    // ================= 스캐너 엔진 =================
    async function supportsNative1D() {
      if (!('BarcodeDetector' in window)) return false;
      try {
        const supported = await window.BarcodeDetector.getSupportedFormats();
        return supported.includes('code_128') || supported.includes('code_39');
      } catch (e) {
        return false;
      }
    }

    function ensureScannerLibrary() {
      return new Promise((resolve, reject) => {
        if (typeof Html5Qrcode !== 'undefined') {
          resolve();
          return;
        }
        const script = document.createElement('script');
        script.src = 'https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js';
        script.onload = () => {
          if (typeof Html5Qrcode !== 'undefined') resolve();
          else reject(new Error('스캐너 라이브러리 초기화 실패'));
        };
        script.onerror = () => reject(new Error('네트워크 또는 와이파이가 스캐너 라이브러리 다운로드를 차단했습니다. 모바일 데이터(5G/LTE)로 시도해 주세요.'));
        document.head.appendChild(script);
      });
    }

    async function toggleCamera() {
      clearError();
      initAudio();
      if (isScanning) {
        await stopCamera();
      } else {
        await startCamera();
      }
    }

    async function startCamera(explicitDeviceId) {
      clearError();
      const btn = document.getElementById('btnCamToggle');
      btn.disabled = true;
      btn.textContent = '후면 카메라 여는 중...';
      updateHud('후면 카메라 준비 중...');

      try {
        if (!window.isSecureContext) {
          throw new Error('보안 주소(https://)에서만 카메라가 켜집니다.');
        }
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          throw new Error('크롬(Chrome) 또는 사파리(Safari) 브라우저로 열어주세요.');
        }

        const useNative = await supportsNative1D();
        if (useNative) {
          await startNativeScanner(explicitDeviceId);
        } else {
          await startFallbackScanner(explicitDeviceId);
        }

        isScanning = true;
        document.getElementById('laserLine').style.display = 'block';
        updateHud('빨간 가로선에 바코드 1개를 맞추세요 (15~25cm 거리 권장)');
        btn.textContent = '⏹ 카메라 끄기';
        btn.className = 'btn btn-danger';
        syncCameraHeaderBtn();
      } catch (err) {
        const msg = (err && err.message) ? err.message : String(err);
        showError('후면 카메라 실행 실패: ' + msg);
        updateHud('카메라 시작 실패 (위 안내 확인)');
        btn.textContent = '📷 카메라 켜기';
        btn.className = 'btn btn-primary';
        syncCameraHeaderBtn();
      } finally {
        btn.disabled = false;
      }
    }

    async function startNativeScanner(explicitDeviceId) {
      activeEngine = 'native';
      const video = document.getElementById('nativeVideo');
      document.getElementById('reader').style.display = 'none';
      video.style.display = 'block';
      document.getElementById('aimOverlay').style.display = 'flex';

      let targetDeviceId = explicitDeviceId || null;
      let pickedSource = explicitDeviceId ? 'manual' : 'none';

      const isIOSNative = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
      if (!targetDeviceId && !isIOSNative) {
        try {
          const preRears = await enumerateRearCameras();
          const hasIds = preRears.some(c => c.deviceId && c.label);
          if (hasIds) {
            rearCameras = preRears;
            const picked = findSavedOrBestCamera(preRears);
            if (picked && picked.device && picked.device.deviceId) {
              targetDeviceId = picked.device.deviceId;
              pickedSource = picked.source;
            }
          }
        } catch (e) {}
      }

      try {
        nativeStream = await openHighResStream(targetDeviceId);
      } catch (openErr) {
        if (pickedSource === 'saved') clearPreferredCamera();
        if (explicitDeviceId) throw openErr;
        nativeStream = await openHighResStream(null);
      }

      nativeTrack = nativeStream.getVideoTracks()[0];

      // 만약 처음 열린 카메라가 전면(user) 카메라이면 즉시 정지하고 후면 카메라로 강제 교체
      const initSettings = nativeTrack && nativeTrack.getSettings ? nativeTrack.getSettings() : {};
      const initCaps = nativeTrack && nativeTrack.getCapabilities ? nativeTrack.getCapabilities() : {};
      if (isFrontCameraInfo(nativeTrack && nativeTrack.label, initCaps, initSettings)) {
        clearPreferredCamera();
        nativeStream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
        nativeStream = await openHighResStream(null);
        nativeTrack = nativeStream.getVideoTracks()[0];
      }

      rearCameras = await enumerateRearCameras();
      let activeId = (nativeTrack && nativeTrack.getSettings) ? nativeTrack.getSettings().deviceId : '';

      // 열려 있는 트랙이 여전히 전면이거나 목록상 후면이 아니면 후면 후보를 순회하여 강제 전환
      const stillFront = isFrontCameraInfo(
        nativeTrack && nativeTrack.label,
        nativeTrack && nativeTrack.getCapabilities ? nativeTrack.getCapabilities() : {},
        nativeTrack && nativeTrack.getSettings ? nativeTrack.getSettings() : {}
      );
      if (stillFront && rearCameras.length > 0) {
        for (let i = 0; i < rearCameras.length; i++) {
          if (!rearCameras[i].deviceId || rearCameras[i].deviceId === activeId) continue;
          try {
            const tryStream = await openHighResStream(rearCameras[i].deviceId);
            const tryTrack = tryStream.getVideoTracks()[0];
            const trySt = tryTrack.getSettings ? tryTrack.getSettings() : {};
            const tryCaps = tryTrack.getCapabilities ? tryTrack.getCapabilities() : {};
            if (!isFrontCameraInfo(tryTrack.label, tryCaps, trySt)) {
              nativeStream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
              nativeStream = tryStream;
              nativeTrack = tryTrack;
              activeId = trySt.deviceId || rearCameras[i].deviceId;
              savePreferredCamera(activeId, rearCameras[i].label || tryTrack.label || '');
              break;
            } else {
              tryStream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
            }
          } catch (e) {}
        }
      }

      if (!explicitDeviceId && !isIOSNative && rearCameras.length >= 2) {
        const picked = findSavedOrBestCamera(rearCameras);
        if (picked && picked.device && picked.device.deviceId && picked.device.deviceId !== activeId &&
            (picked.source === 'saved' || picked.source === 'auto-best')) {
          try {
            const betterStream = await openHighResStream(picked.device.deviceId);
            const betterTrack = betterStream.getVideoTracks()[0];
            const bSt = betterTrack.getSettings ? betterTrack.getSettings() : {};
            const bCaps = betterTrack.getCapabilities ? betterTrack.getCapabilities() : {};
            if (!isFrontCameraInfo(betterTrack.label, bCaps, bSt)) {
              nativeStream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
              nativeStream = betterStream;
              nativeTrack = betterTrack;
              activeId = bSt.deviceId || picked.device.deviceId;
            } else {
              betterStream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
            }
          } catch (e) {}
        } else if (!localStorage.getItem(CAM_ID_KEY)) {
          const curSettings = nativeTrack.getSettings ? nativeTrack.getSettings() : {};
          const curCaps = nativeTrack.getCapabilities ? nativeTrack.getCapabilities() : {};
          const curHasFocus = Array.isArray(curCaps.focusMode) && curCaps.focusMode.includes('continuous');
          const curLowRes = (curSettings.width || 0) < 1280;

          if (curLowRes || !curHasFocus) {
            let bestStream = nativeStream;
            let bestTrack = nativeTrack;
            let bestScore = scoreOpenedTrack(nativeTrack);
            let bestId = activeId;
            let bestLabel = nativeTrack.label || '';

            const candidates = rearCameras.filter(c => c.deviceId && c.deviceId !== activeId).slice(0, 3);
            for (let i = 0; i < candidates.length; i++) {
              try {
                const testStream = await openHighResStream(candidates[i].deviceId);
                const testTrack = testStream.getVideoTracks()[0];
                const testScore = scoreOpenedTrack(testTrack);
                if (testScore > bestScore + 15) {
                  bestStream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
                  bestStream = testStream;
                  bestTrack = testTrack;
                  bestScore = testScore;
                  bestId = candidates[i].deviceId;
                  bestLabel = candidates[i].label || testTrack.label || '';
                } else {
                  testStream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
                }
              } catch (e) {}
            }

            nativeStream = bestStream;
            nativeTrack = bestTrack;
            activeId = bestId;
            if (bestId) savePreferredCamera(bestId, bestLabel);
          }
        }
      }

      // 최종 검증: 후면 카메라가 아닌 경우(전면 카메라만 잡힌 경우) 에러 안내 후 정지
      const finalSt = nativeTrack && nativeTrack.getSettings ? nativeTrack.getSettings() : {};
      const finalCaps = nativeTrack && nativeTrack.getCapabilities ? nativeTrack.getCapabilities() : {};
      if (isFrontCameraInfo(nativeTrack && nativeTrack.label, finalCaps, finalSt)) {
        nativeStream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
        nativeStream = null;
        nativeTrack = null;
        throw new Error('후면 카메라를 찾지 못했습니다. 크롬 브라우저로 열었는지 확인 후 다시 시도해 주세요.');
      }

      video.srcObject = nativeStream;
      await video.play();

      const foundIdx = rearCameras.findIndex(c => c.deviceId === activeId);
      if (foundIdx >= 0) currentCamIdx = foundIdx;
      document.getElementById('btnSwitchCam').style.display = rearCameras.length >= 2 ? 'block' : 'none';

      if (activeId) {
        const matched = rearCameras.find(c => c.deviceId === activeId);
        savePreferredCamera(activeId, (matched && matched.label) || nativeTrack.label || '');
      }

      await applyContinuousFocus(nativeTrack);
      await setupNativeControls(nativeTrack);
      updateEngineBadgeWithTrack(nativeTrack);

      const supported = await window.BarcodeDetector.getSupportedFormats();
      const wantFormats = ['code_128', 'code_39', 'code_93', 'codabar', 'itf', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'qr_code'];
      const targetFormats = wantFormats.filter(f => supported.includes(f));
      nativeDetector = new window.BarcodeDetector({
        formats: targetFormats.length > 0 ? targetFormats : supported
      });

      isDetecting = false;
      scheduleNativeScan();
    }

    function updateEngineBadgeWithTrack(track) {
      const badge = document.getElementById('engineBadge');
      let resText = '고속 HD';
      try {
        const st = track && track.getSettings ? track.getSettings() : {};
        if (st.width && st.height) {
          resText = `HD ${st.width}×${st.height}`;
        }
      } catch (e) {}
      const lensText = rearCameras.length >= 2 ? ` · 렌즈 ${currentCamIdx + 1}/${rearCameras.length}` : '';
      badge.textContent = `⚡ ${resText}${lensText}`;
      badge.style.display = 'block';
    }

    async function applyContinuousFocus(track) {
      try {
        if (!track || !track.getCapabilities) return;
        const caps = track.getCapabilities();
        if (caps.focusMode && caps.focusMode.includes('continuous')) {
          await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
        }
      } catch (e) {}
    }

    async function setupNativeControls(track) {
      try {
        if (!track || !track.getCapabilities) return;
        const caps = track.getCapabilities();

        if (caps.torch) {
          document.getElementById('btnTorch').style.display = 'block';
        }
        if (caps.zoom && caps.zoom.max > caps.zoom.min) {
          const minZ = caps.zoom.min;
          const maxZ = caps.zoom.max;
          zoomSteps = [1.0, 1.5, 2.0, 3.0].filter(z => z >= minZ && z <= maxZ);
          if (zoomSteps.length === 0) zoomSteps = [minZ, maxZ];

          const idx15 = zoomSteps.indexOf(1.5);
          currentZoomIdx = idx15 >= 0 ? idx15 : 0;
          const initZoom = zoomSteps[currentZoomIdx];
          await track.applyConstraints({ advanced: [{ zoom: initZoom }] });
          const zBtn = document.getElementById('btnZoom');
          zBtn.textContent = `🔍 ${initZoom.toFixed(1)}x`;
          zBtn.style.display = 'block';
        }
      } catch (e) {}
    }

    function scheduleNativeScan() {
      if (nativeLoopTimer) clearTimeout(nativeLoopTimer);
      nativeLoopTimer = setTimeout(runNativeScanTick, 60);
    }

    async function runNativeScanTick() {
      if (!isScanning || activeEngine !== 'native') return;

      const video = document.getElementById('nativeVideo');
      const canScanNow = (!isModalOpen || scanTargetMode === 'physical' || scanTargetMode === 'inbound') && !isOcrWideMode;
      if (canScanNow && !isDetecting && video.readyState >= 2 && video.videoWidth > 0) {
        isDetecting = true;
        try {
          const barcodes = await nativeDetector.detect(video);
          if (barcodes && barcodes.length > 0) {
            pickCenterBarcode(barcodes, video);
          }
        } catch (e) {}
        isDetecting = false;
      }

      if (isScanning && activeEngine === 'native') {
        scheduleNativeScan();
      }
    }

    function pickCenterBarcode(barcodes, video) {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const cw = video.clientWidth || 360;
      const ch = video.clientHeight || 260;

      const scale = Math.max(cw / vw, ch / vh);
      const visibleSrcH = ch / scale;
      const centerY = vh / 2;
      const maxDist = (86 / scale) * 0.55;
      const strict = (scanTargetMode === 'location') && (scanMode !== 'item') && document.getElementById('chkStrictFormat').checked;

      let bestCode = null;
      let bestDist = Infinity;
      let rejectedSample = '';

      for (let i = 0; i < barcodes.length; i++) {
        const b = barcodes[i];
        const raw = String(b.rawValue || '').trim().toUpperCase();
        if (!raw) continue;

        const box = b.boundingBox;
        let dist = 0;
        let touchesCenter = true;

        if (box) {
          const boxTop = box.y;
          const boxBottom = box.y + box.height;
          const boxCenterY = (boxTop + boxBottom) / 2;
          const pad = Math.max(12, visibleSrcH * 0.025);
          const containsLine = (boxTop - pad <= centerY && boxBottom + pad >= centerY);
          dist = Math.abs(boxCenterY - centerY);
          touchesCenter = containsLine || (dist <= maxDist);
        }

        if (!touchesCenter) continue;

        if (strict && !LOCATION_REGEX.test(raw)) {
          rejectedSample = raw;
          continue;
        }

        if (dist < bestDist) {
          bestDist = dist;
          bestCode = raw;
        }
      }

      if (bestCode) {
        handleValidScan(bestCode);
      } else if (rejectedSample) {
        updateHud(`형식 다름(무시됨): ${rejectedSample}`);
      }
    }

    async function startFallbackScanner(explicitDeviceId) {
      const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

      if (isIOS) {
        activeEngine = 'ios-stream';
        await ensureScannerLibrary();

        const video = document.getElementById('nativeVideo');
        document.getElementById('reader').style.display = 'none';
        video.style.display = 'block';
        video.setAttribute('playsinline', '');
        video.setAttribute('webkit-playsinline', '');
        video.muted = true;
        video.autoplay = true;
        document.getElementById('aimOverlay').style.display = 'flex';

        if (nativeStream) {
          nativeStream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
          nativeStream = null;
          nativeTrack = null;
        }

        let stream = null;
        try {
          if (explicitDeviceId) {
            stream = await navigator.mediaDevices.getUserMedia({
              video: {
                deviceId: { exact: explicitDeviceId },
                width: { ideal: 1920 },
                height: { ideal: 1080 }
              },
              audio: false
            });
          } else {
            try {
              stream = await navigator.mediaDevices.getUserMedia({
                video: {
                  facingMode: { exact: 'environment' },
                  width: { ideal: 1920 },
                  height: { ideal: 1080 }
                },
                audio: false
              });
            } catch (eExact) {
              stream = await navigator.mediaDevices.getUserMedia({
                video: {
                  facingMode: 'environment',
                  width: { ideal: 1920 },
                  height: { ideal: 1080 }
                },
                audio: false
              });
            }
          }
        } catch (eAll) {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: 'environment' },
            audio: false
          });
        }

        nativeStream = stream;
        nativeTrack = nativeStream.getVideoTracks()[0];

        // 전면 카메라가 열린 경우 후면 장치로 전환 시도
        const st0 = nativeTrack && nativeTrack.getSettings ? nativeTrack.getSettings() : {};
        const caps0 = nativeTrack && nativeTrack.getCapabilities ? nativeTrack.getCapabilities() : {};
        if (isFrontCameraInfo(nativeTrack && nativeTrack.label, caps0, st0)) {
          try {
            const devs = await navigator.mediaDevices.enumerateDevices();
            const rears = devs.filter(d => d.kind === 'videoinput' && !isFrontCameraInfo(d.label, null, null));
            const altRear = rears.find(d => d.deviceId && d.deviceId !== st0.deviceId);
            if (altRear) {
              nativeStream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
              nativeStream = await navigator.mediaDevices.getUserMedia({
                video: {
                  deviceId: { exact: altRear.deviceId },
                  width: { ideal: 1920 },
                  height: { ideal: 1080 }
                },
                audio: false
              });
              nativeTrack = nativeStream.getVideoTracks()[0];
            }
          } catch (e) {}
        }

        video.srcObject = nativeStream;
        await video.play();

        try {
          const devs = await navigator.mediaDevices.enumerateDevices();
          const rears = devs.filter(d => d.kind === 'videoinput' && !isFrontCameraInfo(d.label, null, null));
          if (rears.length > 0) rearCameras = rears;
          const curId = nativeTrack && nativeTrack.getSettings ? nativeTrack.getSettings().deviceId : '';
          const idx = rearCameras.findIndex(c => c.deviceId === curId);
          if (idx >= 0) currentCamIdx = idx;
        } catch (e) {}

        await applyContinuousFocus(nativeTrack);
        await setupNativeControls(nativeTrack);

        document.getElementById('btnSwitchCam').style.display = rearCameras.length >= 2 ? 'block' : 'none';
        const badge = document.getElementById('engineBadge');
        let resText = 'FHD';
        try {
          const stNow = nativeTrack && nativeTrack.getSettings ? nativeTrack.getSettings() : {};
          if (stNow.width && stNow.height) resText = `${stNow.width}×${stNow.height}`;
        } catch (e) {}
        const lensText = rearCameras.length >= 2 ? ` · 렌즈 ${currentCamIdx + 1}/${rearCameras.length}` : '';
        badge.textContent = `📱 iOS ${resText}${lensText}`;
        badge.style.display = 'block';

        if (!window._iosFileScanner) {
          window._iosFileScanner = new Html5Qrcode('iosHiddenScannerHost', { verbose: false });
        }
        isDetecting = false;
        scheduleIosFrameScan();
        return;
      }

      activeEngine = 'html5';
      await ensureScannerLibrary();

      document.getElementById('nativeVideo').style.display = 'none';
      document.getElementById('aimOverlay').style.display = 'none';
      document.getElementById('reader').style.display = 'block';

      if (html5QrCode) {
        try { await html5QrCode.stop(); } catch (e) {}
        try { html5QrCode.clear(); } catch (e) {}
        html5QrCode = null;
      }

      html5QrCode = new Html5Qrcode('reader', {
        formatsToSupport: [
          Html5QrcodeSupportedFormats.CODE_128,
          Html5QrcodeSupportedFormats.CODE_39,
          Html5QrcodeSupportedFormats.CODE_93,
          Html5QrcodeSupportedFormats.ITF,
          Html5QrcodeSupportedFormats.CODABAR,
          Html5QrcodeSupportedFormats.EAN_13,
          Html5QrcodeSupportedFormats.EAN_8,
          Html5QrcodeSupportedFormats.UPC_A,
          Html5QrcodeSupportedFormats.UPC_E,
          Html5QrcodeSupportedFormats.QR_CODE
        ],
        experimentalFeatures: { useBarCodeDetectorIfSupported: true },
        verbose: false
      });

      const config = {
        fps: 20,
        qrbox: function(vw, vh) {
          const w = Math.min(vw - 12, Math.max(60, Math.floor(vw * 0.90)));
          const h = Math.min(vh - 12, Math.max(92, Math.min(115, Math.floor(vh * 0.36))));
          return { width: w, height: h };
        },
        videoConstraints: {
          facingMode: 'environment',
          width: { ideal: 1920 },
          height: { ideal: 1080 }
        }
      };

      let targetId = explicitDeviceId || null;
      if (!targetId) {
        try {
          const cams = await Html5Qrcode.getCameras();
          if (cams && cams.length > 0) {
            const knownRears = cams.filter(c => c.label && !/front|user|전면|selfie|내부/i.test(c.label));
            if (knownRears.length > 0) {
              rearCameras = knownRears.map(c => ({ deviceId: c.id, label: c.label }));
              const picked = findSavedOrBestCamera(rearCameras);
              if (picked && picked.device) targetId = picked.device.deviceId;
            }
          }
        } catch (e) {}
      }

      if (targetId) {
        try {
          await html5QrCode.start(targetId, config, onFallbackScanSuccess, () => {});
          const idx = rearCameras.findIndex(c => c.deviceId === targetId);
          if (idx >= 0) currentCamIdx = idx;
          if (explicitDeviceId) {
            const matched = rearCameras.find(c => c.deviceId === targetId);
            savePreferredCamera(targetId, (matched && matched.label) || '');
          }
        } catch (e) {
          if (!explicitDeviceId) clearPreferredCamera();
          await html5QrCode.start({ facingMode: 'environment' }, config, onFallbackScanSuccess, () => {});
        }
      } else {
        await html5QrCode.start({ facingMode: 'environment' }, config, onFallbackScanSuccess, () => {});
      }

      document.getElementById('btnSwitchCam').style.display = rearCameras.length >= 2 ? 'block' : 'none';
      const badge = document.getElementById('engineBadge');
      const lensText = rearCameras.length >= 2 ? ` · 렌즈 ${currentCamIdx + 1}/${rearCameras.length}` : '';
      badge.textContent = `📷 HD 스캐너${lensText}`;
      badge.style.display = 'block';

      setupFallbackControls();
    }

    function scheduleIosFrameScan() {
      if (nativeLoopTimer) clearTimeout(nativeLoopTimer);
      nativeLoopTimer = setTimeout(runIosFrameScanTick, 250);
    }

    async function runIosFrameScanTick() {
      if (!isScanning || activeEngine !== 'ios-stream') return;
      const video = document.getElementById('nativeVideo');
      const canScanNow = (!isModalOpen || scanTargetMode === 'physical' || scanTargetMode === 'inbound') && !isOcrWideMode;
      if (canScanNow && !isDetecting && video && video.readyState >= 2 && video.videoWidth > 0 && window._iosFileScanner) {
        isDetecting = true;
        try {
          const vw = video.videoWidth;
          const vh = video.videoHeight;
          const cropW = Math.floor(vw * 0.92);
          const cropH = Math.max(120, Math.floor(vh * 0.38));
          const sx = Math.floor((vw - cropW) / 2);
          const sy = Math.max(0, Math.floor((vh - cropH) / 2));

          const cvs = document.createElement('canvas');
          cvs.width = Math.min(1080, cropW);
          cvs.height = Math.max(90, Math.floor(cropH * (cvs.width / cropW)));
          const ctx = cvs.getContext('2d');
          ctx.drawImage(video, sx, sy, cropW, cropH, 0, 0, cvs.width, cvs.height);

          const blob = await new Promise(res => cvs.toBlob(res, 'image/jpeg', 0.85));
          if (blob) {
            const file = new File([blob], 'frame.jpg', { type: 'image/jpeg' });
            const decoded = await window._iosFileScanner.scanFile(file, false);
            if (decoded) onFallbackScanSuccess(decoded);
          }
        } catch (e) {}
        isDetecting = false;
      }
      if (isScanning && activeEngine === 'ios-stream') {
        scheduleIosFrameScan();
      }
    }

function onFallbackScanSuccess(decodedText) {
      if (isModalOpen && scanTargetMode !== 'physical' && scanTargetMode !== 'inbound') return;
      const code = decodedText.trim().toUpperCase();
      const strict = (scanTargetMode === 'location') && (scanMode !== 'item') && document.getElementById('chkStrictFormat').checked;
      if (strict && !LOCATION_REGEX.test(code)) {
        updateHud(`형식 다름(무시됨): ${code}`);
        return;
      }
      handleValidScan(code);
    }

    function setupFallbackControls() {
      try {
        const caps = html5QrCode.getRunningTrackCameraCapabilities();
        if (caps.torchFeature && caps.torchFeature().isSupported()) {
          document.getElementById('btnTorch').style.display = 'block';
        }
        if (caps.zoomFeature && caps.zoomFeature().isSupported()) {
          const zf = caps.zoomFeature();
          zoomSteps = [1.0, 1.5, 2.0].filter(z => z >= zf.min() && z <= zf.max());
          if (zoomSteps.length === 0) zoomSteps = [zf.min(), zf.max()];
          currentZoomIdx = 0;
          document.getElementById('btnZoom').textContent = `🔍 ${zoomSteps[0].toFixed(1)}x`;
          document.getElementById('btnZoom').style.display = 'block';
        }
      } catch (e) {}
    }

    async function stopCamera() {
      isScanning = false;
      isTorchOn = false;

      if (nativeLoopTimer) {
        clearTimeout(nativeLoopTimer);
        nativeLoopTimer = null;
      }
      if (nativeStream) {
        nativeStream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
        nativeStream = null;
        nativeTrack = null;
      }
      const video = document.getElementById('nativeVideo');
      video.srcObject = null;
      video.style.display = 'none';

      if (html5QrCode && activeEngine === 'html5') {
        try { await html5QrCode.stop(); } catch (e) {}
      }
      if (window._iosFileScanner && activeEngine === 'ios-stream') {
        try { await window._iosFileScanner.clear(); } catch (e) {}
      }
      activeEngine = null;

      document.getElementById('reader').style.display = 'none';
      document.getElementById('aimOverlay').style.display = 'none';
      document.getElementById('laserLine').style.display = 'none';
      document.getElementById('engineBadge').style.display = 'none';
      document.getElementById('btnTorch').style.display = 'none';
      document.getElementById('btnZoom').style.display = 'none';
      document.getElementById('btnSwitchCam').style.display = 'none';

      const btn = document.getElementById('btnCamToggle');
      btn.textContent = '📷 카메라 켜기';
      btn.className = 'btn btn-primary';
      updateHud('카메라 켜기를 눌러 스캔을 시작하세요');
      syncCameraHeaderBtn();
    }

    async function cycleZoom() {
      if (!isScanning || zoomSteps.length === 0) return;
      currentZoomIdx = (currentZoomIdx + 1) % zoomSteps.length;
      const target = zoomSteps[currentZoomIdx];
      try {
        if ((activeEngine === 'native' || activeEngine === 'ios-stream') && nativeTrack) {
          await nativeTrack.applyConstraints({ advanced: [{ zoom: target }] });
        } else if (activeEngine === 'html5' && html5QrCode) {
          const caps = html5QrCode.getRunningTrackCameraCapabilities();
          await caps.zoomFeature().apply(target);
        }
        document.getElementById('btnZoom').textContent = `🔍 ${target.toFixed(1)}x`;
      } catch (e) {
        showToast('이 기기에서는 줌 변경이 지원되지 않습니다.');
      }
    }

    async function toggleTorch() {
      if (!isScanning) return;
      isTorchOn = !isTorchOn;
      try {
        if ((activeEngine === 'native' || activeEngine === 'ios-stream') && nativeTrack) {
          await nativeTrack.applyConstraints({ advanced: [{ torch: isTorchOn }] });
        } else if (activeEngine === 'html5' && html5QrCode) {
          const caps = html5QrCode.getRunningTrackCameraCapabilities();
          await caps.torchFeature().apply(isTorchOn);
        }
        document.getElementById('btnTorch').className = isTorchOn ? 'btn btn-amber' : 'btn btn-dark';
      } catch (e) {
        isTorchOn = !isTorchOn;
        showToast('이 기기에서는 라이트 제어가 지원되지 않습니다.');
      }
    }

    async function switchRearLens() {
      if (rearCameras.length < 2) return;
      const total = rearCameras.length;
      const startIdx = currentCamIdx;

      for (let step = 1; step <= total; step++) {
        const nextIdx = (startIdx + step) % total;
        const nextCam = rearCameras[nextIdx];
        await stopCamera();
        try {
          await startCamera(nextCam.deviceId);
          if (isScanning) {
            currentCamIdx = nextIdx;
            savePreferredCamera(nextCam.deviceId, nextCam.label || '');
            let resInfo = '';
            if (nativeTrack && nativeTrack.getSettings) {
              const st = nativeTrack.getSettings();
              if (st.width && st.height) resInfo = ` · ${st.width}×${st.height}`;
            }
            showToast(`⭐ 기본 렌즈 저장됨 (${nextIdx + 1}/${total}${resInfo})`);
            return;
          }
        } catch (e) {}
      }
      showToast('사용 가능한 다른 렌즈가 없습니다.');
    }

    async function triggerRefocus() {
      if (!isScanning || (activeEngine !== 'native' && activeEngine !== 'ios-stream') || !nativeTrack) return;
      try {
        const caps = nativeTrack.getCapabilities ? nativeTrack.getCapabilities() : {};
        if (caps.focusMode && caps.focusMode.includes('single-shot')) {
          await nativeTrack.applyConstraints({ advanced: [{ focusMode: 'single-shot' }] });
          setTimeout(() => applyContinuousFocus(nativeTrack), 350);
          showToast('초점 재조정');
        } else {
          await applyContinuousFocus(nativeTrack);
        }
      } catch (e) {}
    }

    function updateHud(text) {
      document.getElementById('scanHud').textContent = text;
    }


    function handleValidScan(code) {
      if (scanTargetMode === 'inbound') {
        if (isOcrWideMode) return;
        if (navigator.vibrate) navigator.vibrate(60);
        playBeep(1480, 0.08);
        handleInboundBarcodeScanned(code);
        return;
      }
      if (scanTargetMode === 'physical') {
        if (isOcrWideMode) return;
        if (navigator.vibrate) navigator.vibrate(60);
        playBeep(1480, 0.08);
        handlePhysicalBarcodeScanned(code);
        return;
      }
      if (isModalOpen) return;
      if (navigator.vibrate) navigator.vibrate(60);
      playBeep(1350, 0.08);

      const attached = attachFloorIfMissing(code, selectedFloor);
      const loc = attached.code;

      if (scanMode === 'empty') {
        updateHud('빈자리 등록 확인 창 열기...');
        openConfirmModal(loc);
        return;
      }
      if (scanMode === 'item') {
        handleItemLookupScan(code);
        return;
      }
      if (scanMode === 'audit') {
        updateHud('로케이션 인식! 전산재고 대조 중...');
        openAuditModalForCode(loc);
        return;
      }

      // 자동판별 모드: 전산재고·할당·실사기록이 있으면 실사/상세 모달, 아니면 빈자리 등록 모달
      const sysInfo = auditSysByLocMap.get(loc);
      const hasStock = !!(sysInfo && (Number(sysInfo.totalQty) || 0) > 0);
      const hasAlloc = wmsAllocByLocMap.has(loc);
      const aInfo = auditStateByLocMap.get(loc);
      const hasAudit = !!(aInfo && aInfo.state !== 'TODO');

      if (hasStock || hasAlloc || hasAudit) {
        updateHud('재고·할당 감지! 실사·상세 창 열기');
        openAuditModalForCode(loc);
      } else {
        updateHud('빈 로케이션 감지! 등록 확인 창 열기');
        openConfirmModal(loc);
      }
    }

    function switchConfirmToAuditModal() {
      const rawInput = document.getElementById('modalCodeInput').value.trim().toUpperCase();
      const loc = attachFloorIfMissing(rawInput, selectedFloor).code;
      document.getElementById('confirmModal').classList.remove('open');
      if (loc) {
        openAuditModalForCode(loc);
      } else {
        isModalOpen = false;
      }
    }

    function isExplicitLocationInput(raw) {
      const s = String(raw || '').trim().toUpperCase();
      if (!s) return false;
      if (LOCATION_REGEX.test(s)) return true;
      if (/^(B?\d+F)-/i.test(s)) return true;
      if (/^[A-Z]{1,2}\d{1,2}-\d{1,3}(?:-\d{1,2})?$/i.test(s)) return true;
      return false;
    }

    function closeMainSkuQuickBox() {
      const box = document.getElementById('mainSkuQuickBox');
      if (box) box.classList.remove('open');
    }

    function normalizeSearchSep(s) {
      return String(s || '').trim().toUpperCase().replace(/[-_\s]+/g, '');
    }

    function clearMainSearch() {
      const inp = document.getElementById('listSearchInput');
      if (inp) inp.value = '';
      setSearchQuery('');
    }

    function renderMainSkuQuickBox() {
      const box = document.getElementById('mainSkuQuickBox');
      const clrBtn = document.getElementById('btnClearMainSearch');
      if (clrBtn) clrBtn.style.display = searchQuery ? 'inline-block' : 'none';
      if (!box) return;

      const q = String(searchQuery || '').trim().toUpperCase();
      if (q.length < 2 || isExplicitLocationInput(q)) {
        box.classList.remove('open');
        box.innerHTML = '';
        return;
      }

      const matches = [];
      const seenSku = new Set();

      // 1) 제품LOT(파렛트ID) 일치 항목 먼저 노출
      if (q.length >= 3) {
        auditPalletIndex.forEach((rows, pal) => {
          if (matches.length >= 5) return;
          if (pal.includes(q)) {
            const first = rows[0];
            if (!first) return;
            const locSet = new Set(rows.filter(r => r.sysQty > 0).map(r => r.loc));
            const qtySum = rows.reduce((acc, r) => acc + (Number(r.sysQty) || 0), 0);
            matches.push({
              kind: 'PAL',
              palletId: pal,
              skuId: first.skuId,
              skuName: first.skuName,
              locCount: locSet.size,
              totalQty: qtySum
            });
          }
        });
      }

      // 2) SKU ID / 상품명 / 바코드 일치 항목
      for (let i = 0; i < auditSkuCatalog.length && matches.length < 6; i++) {
        const c = auditSkuCatalog[i];
        if (seenSku.has(c.skuId)) continue;
        const hay = `${c.skuId} ${c.skuName} ${c.barcode}`.toUpperCase();
        const qNorm = normalizeSearchSep(q);
        if (hay.includes(q) || (qNorm.length >= 3 && normalizeSearchSep(c.skuId).includes(qNorm))) {
          seenSku.add(c.skuId);
          const skuRows = auditSysRows.filter(r => r.skuId === c.skuId && (Number(r.sysQty) || 0) > 0);
          const locSet = new Set(skuRows.map(r => r.loc));
          const qtySum = skuRows.reduce((acc, r) => acc + (Number(r.sysQty) || 0), 0);
          matches.push({
            kind: 'SKU',
            palletId: '',
            skuId: c.skuId,
            skuName: c.skuName,
            locCount: locSet.size,
            totalQty: qtySum
          });
        }
      }

      if (matches.length === 0) {
        box.classList.remove('open');
        box.innerHTML = '';
        return;
      }

      box.innerHTML = `
        <div class="msq-head">
          <span>⚡ 품목·제품LOT 바로 열기 (${matches.length}건) — 3F 없이 바로 전체 위치 조회</span>
          <button type="button" style="border:none; background:none; color:#38bdf8; font-weight:900; cursor:pointer; font-size:11px;" onclick="closeMainSkuQuickBox()">닫기 ✕</button>
        </div>
        ${matches.map(m => {
          const safeSku = String(m.skuId || '').replace(/'/g, "\\'");
          const safePal = String(m.palletId || '').replace(/'/g, "\\'");
          const titleTag = m.kind === 'PAL'
            ? `<span class="badge badge-extra" style="margin-left:0; margin-right:4px;">PLT ${escapeHtml(m.palletId)}</span>`
            : '';
          const histKey = m.palletId || m.skuId;
          const safeHist = String(histKey || '').replace(/'/g, "\\'");
          return `
            <div class="msq-item" onclick="openSkuLocationsModal('${safeSku}', '${safePal}', [], '')">
              <div class="msq-left">
                <div class="msq-title">${titleTag}[${escapeHtml(m.skuId)}] ${escapeHtml(m.skuName)}</div>
                <div class="msq-meta">보관 <strong>${m.locCount}칸</strong> · 총 <strong>${m.totalQty.toLocaleString()} EA</strong></div>
              </div>
              <div class="msq-btns">
                <button type="button" class="btn-msq" onclick="event.stopPropagation(); openSkuLocationsModal('${safeSku}', '${safePal}', [], '')">📍 전체위치</button>
                <button type="button" class="btn-msq hist" onclick="event.stopPropagation(); openHistoryModal('${safeHist}')">📜 경위</button>
              </div>
            </div>
          `;
        }).join('')}
      `;
      box.classList.add('open');
    }

    function openSmartFromSearch() {
      const raw = String(document.getElementById('listSearchInput').value || '').trim().toUpperCase();
      if (!raw) {
        showToast('조회할 로케이션 · SKU · 제품LOT(파렛트)를 입력해 주세요.');
        return;
      }

      // 1) 파렛트ID(실제 제품 LOT) 정확 일치 -> 바로 전체 위치 창 열기
      const palRows = auditPalletIndex.get(raw) || [];
      if (palRows.length > 0) {
        const uniqSkus = [];
        const seen = new Set();
        palRows.forEach(r => { if (!seen.has(r.skuId)) { seen.add(r.skuId); uniqSkus.push({ skuId: r.skuId, skuName: r.skuName }); } });
        openSkuLocationsModal(uniqSkus[0].skuId, raw, uniqSkus, `🏷️ 제품LOT(PLT) ${raw} 보관 위치`);
        return;
      }

      // 2) 상품 바코드 정확 일치 -> 바로 전체 위치 창 열기
      const stripped = raw.replace(/^0+/, '');
      const bcRows = auditBarcodeIndex.get(raw) || auditBarcodeIndex.get(stripped) || [];
      if (bcRows.length > 0) {
        const uniqSkus = [];
        const seen = new Set();
        bcRows.forEach(r => { if (!seen.has(r.skuId)) { seen.add(r.skuId); uniqSkus.push({ skuId: r.skuId, skuName: r.skuName }); } });
        openSkuLocationsModal(uniqSkus[0].skuId, '', uniqSkus, `📦 바코드 ${raw} 보관 위치`);
        return;
      }

      // 3) SKU ID 정확 일치 (- / _ 구분 무시) -> 3F를 붙이지 않고 바로 동일 품목 전체 보관 위치 창 열기
      const rawNorm = normalizeSearchSep(raw);
      const exactSku = auditSkuCatalog.find(c => {
        const cid = String(c.skuId || '').trim().toUpperCase();
        return cid === raw || (rawNorm.length >= 4 && normalizeSearchSep(cid) === rawNorm);
      });
      if (exactSku) {
        openSkuLocationsModal(exactSku.skuId, '', [], `📍 [${exactSku.skuId}] 전체 보관 위치`);
        return;
      }

      // 4) 명확한 로케이션 코드 형식일 때만 층 prefix 부착 후 실사/상세 모달 열기
      if (isExplicitLocationInput(raw)) {
        openAuditModalForCode(raw);
        return;
      }

      // 5) SKU ID / 상품명 부분 일치 -> 1개 품목이면 바로 전체 위치 창, 복수 품목이면 바로 열기 패널 강조
      const matchedSkus = auditSkuCatalog.filter(c => {
        const hay = `${c.skuId} ${c.skuName} ${c.barcode}`.toUpperCase();
        return hay.includes(raw) || (rawNorm.length >= 3 && normalizeSearchSep(c.skuId).includes(rawNorm));
      });
      if (matchedSkus.length === 1) {
        openSkuLocationsModal(matchedSkus[0].skuId, '', [], `📍 [${matchedSkus[0].skuId}] 전체 보관 위치`);
        return;
      }
      if (matchedSkus.length > 1) {
        renderMainSkuQuickBox();
        showToast(`🔎 일치하는 품목 ${matchedSkus.length}건 · 아래 파란 박스에서 원하는 SKU를 터치하세요`);
        return;
      }

      // 6) 부분 일치 파렛트ID가 1개면 바로 열기
      const matchedPals = [];
      auditPalletIndex.forEach((rows, pal) => { if (pal.includes(raw)) matchedPals.push({ pal, rows }); });
      if (matchedPals.length === 1) {
        const p = matchedPals[0];
        openSkuLocationsModal(p.rows[0].skuId, p.pal, [], `🏷️ 제품LOT(PLT) ${p.pal} 보관 위치`);
        return;
      }

      // 7) 필터링된 로케이션이 정확히 1건이면 열기
      const filtered = getFilteredData();
      if (filtered.length === 1) {
        openAuditModalForCode(filtered[0].code);
        return;
      }

      showToast(`"${raw}"와 일치하는 SKU·로케이션이 없습니다. (30일 추적 또는 [➕ 빈자리] 이용)`);
    }

    // ================= v27: 연속 실사 동선 전환 & 블루투스/PDA 직결 스캐너 =================
    function compareItemByFlowOrder(a, b) {
      const zCmp = compareZoneCodes(a.gLineNorm || a.gLine, b.gLineNorm || b.gLine);
      if (zCmp !== 0) return zCmp;
      const bayA = parseInt(a.bay, 10), bayB = parseInt(b.bay, 10);
      const lvA = parseInt(normalizeTier(a.level), 10), lvB = parseInt(normalizeTier(b.level), 10);
      if (auditFlowOrder === 'tier') {
        const la = isNaN(lvA) ? 9999 : lvA;
        const lb = isNaN(lvB) ? 9999 : lvB;
        if (la !== lb) return la - lb; // 단수 우선 (01단 → 02단)
        const ba = isNaN(bayA) ? 9999 : bayA;
        const bb = isNaN(bayB) ? 9999 : bayB;
        if (ba !== bb) return ba - bb; // 열 순서 (01열 → 02열)
      } else {
        const ba = isNaN(bayA) ? 9999 : bayA;
        const bb = isNaN(bayB) ? 9999 : bayB;
        if (ba !== bb) return ba - bb; // 열 우선
        const la = isNaN(lvA) ? 9999 : lvA;
        const lb = isNaN(lvB) ? 9999 : lvB;
        if (la !== lb) return la - lb;
      }
      return String(a.code).localeCompare(String(b.code));
    }

    function compareLocCodeByFlowOrder(locA, locB) {
      const pa = parseCodeParts(locA, selectedFloor);
      const pb = parseCodeParts(locB, selectedFloor);
      return compareItemByFlowOrder(
        { code: locA, gLineNorm: normalizeZone(pa.zone), bay: pa.bay, level: pa.level },
        { code: locB, gLineNorm: normalizeZone(pb.zone), bay: pb.bay, level: pb.level }
      );
    }

    function syncFlowOrderUI() {
      const isTier = (auditFlowOrder === 'tier');
      const txt = isTier ? '↕ 단수우선' : '↔ 열우선';
      const cls = isTier ? 'flow-order-btn' : 'flow-order-btn bay-mode';
      const b1 = document.getElementById('btnFlowOrderToggle');
      const b2 = document.getElementById('btnModalFlowToggle');
      if (b1) { b1.textContent = txt; b1.className = cls; }
      if (b2) { b2.textContent = txt; b2.className = cls; }
    }

    function toggleAuditFlowOrder() {
      auditFlowOrder = (auditFlowOrder === 'tier') ? 'bay' : 'tier';
      try { localStorage.setItem(FLOW_ORDER_STORAGE_KEY, auditFlowOrder); } catch (e) {}
      syncFlowOrderUI();
      rebuildMergedData();
      if (currentAuditLoc && document.getElementById('auditModal').classList.contains('open')) {
        updateAuditNextButtonLabel(currentAuditLoc);
      }
      showToast(auditFlowOrder === 'tier'
        ? '↕ 동선 전환: 단수 우선 (01단 쭉 → 02단 쭉 · 실사지 동일)'
        : '↔ 동선 전환: 열 우선 (01열 1~7단 → 02열 1~7단)');
    }

    function syncBtScannerUI() {
      const btn = document.getElementById('btnBtScannerToggle');
      if (!btn) return;
      btn.classList.toggle('on', btScannerEnabled);
      btn.classList.toggle('bt-on', btScannerEnabled);
      const txtEl = document.getElementById('v40BtTxt');
      if (txtEl) txtEl.textContent = btScannerEnabled ? 'BT' : 'OFF';
    }

    function toggleBtScannerMode() {
      btScannerEnabled = !btScannerEnabled;
      try { localStorage.setItem(BT_SCANNER_STORAGE_KEY, btScannerEnabled ? '1' : '0'); } catch (e) {}
      syncBtScannerUI();
      showToast(btScannerEnabled
        ? '🔫 블루투스·PDA 스캐너 직결 모드 ON (바로 스캔하세요)'
        : '블루투스·PDA 스캐너 직결 모드 OFF');
    }

    let btScanBuffer = '';
    let btLastKeyTs = 0;
    let btListenerBound = false;

    function initBtScannerListener() {
      if (btListenerBound) return;
      btListenerBound = true;

      document.addEventListener('keydown', function(e) {
        if (!btScannerEnabled) return;
        const now = Date.now();

        // Symbol/Zebra 스캐너가 LF(Ctrl+J)로 크롬 다운로드 창 여는 현상 차단
        if ((e.ctrlKey || e.metaKey) && String(e.key || '').toLowerCase() === 'j') {
          if (btScanBuffer.length >= 2 || (now - btLastKeyTs) < 250) {
            e.preventDefault();
            return;
          }
        }

        const ae = document.activeElement;
        const tag = ae ? String(ae.tagName || '').toUpperCase() : '';
        const isTypingInField = (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (ae && ae.isContentEditable));
        if (isTypingInField) return;

        if (e.key === 'Enter' || e.key === 'Tab') {
          if (btScanBuffer.length >= 3 && (now - btLastKeyTs) < 350) {
            e.preventDefault();
            const scanned = btScanBuffer.trim().toUpperCase();
            btScanBuffer = '';
            handleBtScannerCode(scanned);
          } else {
            btScanBuffer = '';
          }
          return;
        }

        if (e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          if ((now - btLastKeyTs) > 150) {
            btScanBuffer = '';
          }
          btScanBuffer += e.key;
          btLastKeyTs = now;
        }
      }, true);
    }

    function handleBtScannerCode(rawCode) {
      const code = String(rawCode || '').trim().toUpperCase();
      if (!code) return;
      initAudio();
      playBeep(1480, 0.06);

      const ibItemOpen = document.getElementById('inboundItemModal').classList.contains('open');
      const ibMainOpen = document.getElementById('inboundModal').classList.contains('open');
      if (ibItemOpen) {
        handleInboundItemBtScan(code);
        return;
      }
      if (ibMainOpen) {
        handleInboundBarcodeScanned(code);
        return;
      }

      const auditOpen = document.getElementById('auditModal').classList.contains('open');
      if (auditOpen) {
        if (isExplicitLocationInput(code)) {
          showToast(`🔫 BT 스캔: ${code} 이동`);
          openAuditModalForCode(code);
        } else {
          openFoundItemPanel(false);
          showToast(`🔫 BT 실물 스캔: ${code}`);
          handlePhysicalBarcodeScanned(code);
        }
        return;
      }

      if (isModalOpen) return;

      // 메인 화면에서 스캔 시: 파렛트·상품바코드·SKU 먼저 확인 후 로케이션이면 scanMode대로 처리
      const strippedBt = code.replace(/^0+/, '');
      const isKnownItem = auditPalletIndex.has(code)
        || auditBarcodeIndex.has(code)
        || auditBarcodeIndex.has(strippedBt)
        || auditSkuCatalog.some(c => String(c.skuId || '').trim().toUpperCase() === code);

      if (!isKnownItem && isExplicitLocationInput(code)) {
        showToast(`🔫 BT 스캔: ${code}`);
        handleValidScan(code);
      } else {
        showToast(`🔫 BT 품목·PLT 스캔: ${code}`);
        handleItemLookupScan(code);
      }
    }

    function openManualEmptyFromSearch() {
      const raw = String(document.getElementById('listSearchInput').value || '').trim().toUpperCase();
      if (!raw) {
        showToast('빈자리로 등록할 로케이션 코드를 먼저 입력해 주세요.');
        return;
      }
      openConfirmModal(raw);
    }

    // ================= 모달 1: 빈자리 등록 확인 모달 =================
    function openManualConfirm() {
      openManualEmptyFromSearch();
    }

    function openConfirmModal(rawCode) {
      isModalOpen = true;
      lastRawScanCode = String(rawCode || '').trim().toUpperCase();
      const attached = attachFloorIfMissing(lastRawScanCode, selectedFloor);
      lastAutoPrefixed = attached.autoAdded;

      document.getElementById('modalCodeInput').value = attached.code;
      document.getElementById('modalMemo').value = '';
      document.querySelectorAll('#memoChips .chip').forEach(c => c.classList.remove('active'));
      syncQuickButtonsFromInput();
      document.getElementById('confirmModal').classList.add('open');
    }

    function changeModalFloor(newFloor) {
      const input = document.getElementById('modalCodeInput');
      const val = input.value.trim().toUpperCase();
      if (!val) return;
      if (FLOOR_PREFIX_REGEX.test(val)) {
        input.value = val.replace(FLOOR_PREFIX_REGEX, `${newFloor}-`);
      } else {
        input.value = `${newFloor}-${val}`;
      }
      lastAutoPrefixed = false;
      syncQuickButtonsFromInput();
    }

    function syncQuickButtonsFromInput() {
      const val = document.getElementById('modalCodeInput').value.trim().toUpperCase();
      const parts = val.split('-');
      const hasFloor = /^(B?\d+F)$/i.test(parts[0] || '');
      const floor = hasFloor ? parts[0] : '';
      const cfg = FLOOR_CONFIG[floor];

      const badge = document.getElementById('modalFloorBadge');
      if (lastAutoPrefixed && floor === selectedFloor) {
        badge.textContent = `${floor} 자동 부착 (원본: ${lastRawScanCode})`;
        badge.className = 'modal-badge';
      } else if (floor && floor !== selectedFloor) {
        badge.textContent = `⚠️ ${floor} 코드 감지 (현재 ${selectedFloor} 탭)`;
        badge.className = 'modal-badge warn';
      } else if (floor) {
        badge.textContent = `${floor} 스캔 인식 완료`;
        badge.className = 'modal-badge';
      } else {
        badge.textContent = '스캔 인식 완료';
        badge.className = 'modal-badge';
      }

      document.querySelectorAll('#modalFloorRow .modal-floor-btn').forEach(b => {
        b.classList.toggle('selected', b.dataset.fl === floor);
      });

      const wrap = document.getElementById('quickFixWrap');
      const bayRow = document.getElementById('bayNudgeRow');
      const tierWrap = document.getElementById('tierSectionWrap');
      const tierGrid = document.getElementById('modalTierGrid');

      if (hasFloor && parts.length === 4) {
        wrap.style.display = 'block';
        bayRow.style.display = 'flex';
        tierWrap.style.display = 'block';

        const tiers = (cfg && cfg.tiers) ? cfg.tiers : ['01','02','03','04','05','06','07'];
        const curTier = parts[3].padStart(2, '0');
        document.getElementById('tierRangeLabel').textContent = `단 보정 (${tiers[0]}~${tiers[tiers.length - 1]}단)`;
        tierGrid.style.gridTemplateColumns = `repeat(${tiers.length}, 1fr)`;
        tierGrid.innerHTML = tiers.map(t =>
          `<button type="button" class="tier-btn ${t === curTier ? 'selected' : ''}" data-tier="${t}" onclick="changeTier('${t}')">${t}</button>`
        ).join('');
      } else if (hasFloor && parts.length === 3 && /^\d+$/.test(parts[2])) {
        wrap.style.display = 'block';
        bayRow.style.display = 'flex';
        tierWrap.style.display = 'none';
      } else {
        wrap.style.display = 'none';
      }
    }

    function changeTier(tier) {
      const input = document.getElementById('modalCodeInput');
      const parts = input.value.trim().toUpperCase().split('-');
      if (parts.length !== 4) return;
      parts[3] = tier;
      input.value = parts.join('-');
      syncQuickButtonsFromInput();
    }

    function nudgeBay(delta) {
      const input = document.getElementById('modalCodeInput');
      const parts = input.value.trim().toUpperCase().split('-');
      if (parts.length !== 4 && parts.length !== 3) return;
      const num = parseInt(parts[2], 10);
      if (isNaN(num)) return;
      const next = Math.max(0, Math.min(999, num + delta));
      parts[2] = next < 100 ? String(next).padStart(2, '0') : String(next);
      input.value = parts.join('-');
      syncQuickButtonsFromInput();
    }

    function closeModal() {
      document.getElementById('confirmModal').classList.remove('open');
      setTimeout(() => {
        isModalOpen = false;
        if (isScanning) updateHud('빨간 가로선에 바코드 1개를 맞추세요 (15~25cm 거리 권장)');
      }, 400);
    }

    function toggleMemo(el, text) {
      const input = document.getElementById('modalMemo');
      const active = el.classList.toggle('active');
      if (active) {
        input.value = input.value ? `${input.value}, ${text}` : text;
      } else {
        input.value = input.value.split(',').map(s => s.trim()).filter(s => s !== text).join(', ');
      }
    }

    async function apiPost(payload) {
      const res = await fetch(GAS_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload)
      });
      return await res.json();
    }

    function submitConfirmedCode() {
      const rawInput = document.getElementById('modalCodeInput').value.trim().toUpperCase();
      if (!rawInput) { showToast('로케이션 코드를 입력해 주세요.'); return; }

      const finalCode = attachFloorIfMissing(rawInput, selectedFloor).code;
      const parsed = parseCodeParts(finalCode, selectedFloor);
      const targetFloor = parsed.floor || selectedFloor;

      if (targetFloor === selectedFloor) {
        const existsLocal = allData.some(item => item.code.toUpperCase() === finalCode);
        if (existsLocal) {
          showToast(`이미 등록된 자리입니다 (${finalCode})`);
          closeModal();
          return;
        }
      }

      const worker = document.getElementById('workerName').value.trim() || '현장작업자';
      const memo = document.getElementById('modalMemo').value.trim();
      saveWorker();

      const taskId = 't_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);

      recentItems.unshift({ id: taskId, code: finalCode, state: 'saving', msg: '저장중' });
      if (recentItems.length > 6) recentItems.pop();
      renderRecent();

      const sEl = document.getElementById('listSearchInput'); if (sEl && sEl.value.trim().toUpperCase() === rawInput) sEl.value = '';
      playBeep(1600, 0.06);
      showToast(`⚡ ${finalCode} (${targetFloor} 시트) 등록!`);
      closeModal();

      enqueueTask({
        id: taskId,
        status: 'pending',
        createdAt: Date.now(),
        payload: {
          action: 'add',
          code: finalCode,
          floor: targetFloor,
          worker: worker,
          memo: memo
        }
      });
    }

    function renderRecent() {
      const card = document.getElementById('recentCard');
      const list = document.getElementById('recentList');
      if (recentItems.length === 0) { card.style.display = 'none'; return; }
      card.style.display = 'block';
      list.innerHTML = recentItems.map(item => {
        const safeCode = item.code.replace(/'/g, "\\'");
        const safeId = item.id.replace(/'/g, "\\'");
        let tagHtml = '';
        if (item.state === 'saving') tagHtml = '<span class="st-tag st-saving">저장중</span>';
        else if (item.state === 'saved') tagHtml = '<span class="st-tag st-saved">✓ 저장됨</span>';
        else if (item.state === 'dup') tagHtml = '<span class="st-tag st-dup">중복</span>';
        else if (item.state === 'err') tagHtml = '<span class="st-tag st-err">실패</span>';

        return `
          <div class="recent-item">
            <div class="recent-left">
              <strong>${item.code}</strong>
              ${tagHtml}
            </div>
            <button type="button" class="btn-mini" onclick="undoRecent('${safeId}', '${safeCode}')">등록 취소</button>
          </div>
        `;
      }).join('');
    }

    function undoRecent(taskId, code) {
      const pendingIdx = syncQueue.findIndex(t => t.id === taskId && t.status === 'pending');
      if (pendingIdx >= 0) {
        syncQueue.splice(pendingIdx, 1);
        persistQueue();
        recentItems = recentItems.filter(r => r.id !== taskId);
        renderRecent();
        rebuildMergedData();
        updateSyncBar();
        showToast(`${code} 등록이 즉시 취소되었습니다.`);
        return;
      }

      recentItems = recentItems.filter(r => r.id !== taskId);
      renderRecent();
      showToast(`${code} 취소 처리 중...`);
      enqueueTask({
        id: 'cancel_' + Date.now(),
        status: 'pending',
        createdAt: Date.now(),
        payload: { action: 'updateStatus', codes: [code], floor: selectedFloor, newStatus: '취소삭제' }
      });
    }


