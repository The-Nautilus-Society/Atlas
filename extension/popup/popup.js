const RPC_URL = 'http://127.0.0.1:57096';

document.addEventListener('DOMContentLoaded', async () => {
  // Installed by compat.js, which popup.html loads immediately before this file.
  const api = globalThis.atlasBrowser;

  const chkQueueRefresh = document.getElementById('chkQueueRefresh');
  const readout = document.getElementById('readout');
  const statusText = document.getElementById('statusText');
  const readoutEndpoint = document.getElementById('readoutEndpoint');
  const extVersion = document.getElementById('extVersion');
  const btnAddPage = document.getElementById('btnAddPage');
  const btnOpenAtlas = document.getElementById('btnOpenAtlas');
  const btnRefresh = document.getElementById('btnRefresh');
  const chkHideOfficialLibrary = document.getElementById('chkHideOfficialLibrary');
  const chkFloatThreadActions = document.getElementById('chkFloatThreadActions');
  let activeTabUrl = '';

  const pairingBox = document.getElementById('pairingBox');
  const tokenInput = document.getElementById('tokenInput');
  const btnSaveToken = document.getElementById('btnSaveToken');
  const tokenMsg = document.getElementById('tokenMsg');
  const btnUnpair = document.getElementById('btnUnpair');

  const permissionBox = document.getElementById('permissionBox');
  const btnGrantAccess = document.getElementById('btnGrantAccess');

  const PALETTE_HEX=/^#[0-9a-f]{6}$/i
  // Same contrast math as the content script: the popup cannot import that
  // isolated world, and a light theme still needs readable labels here.
  const channelLuminance=hex=>{
    const channel=index=>{
      const value=parseInt(hex.slice(index,index+2),16)/255
      return value<=0.03928?value/12.92:((value+0.055)/1.055)**2.4
    }
    return 0.2126*channel(1)+0.7152*channel(3)+0.0722*channel(5)
  }
  const contrastRatio=(a,b)=>{
    const left=channelLuminance(a),right=channelLuminance(b)
    const [hi,lo]=left>right?[left,right]:[right,left]
    return (hi+0.05)/(lo+0.05)
  }
  // Popup labels sit on the theme surfaces and accent fills. A light Atlas
  // theme would otherwise keep the Default dark-theme greys and white-on-pale
  // primary buttons.
  const applyPopupPalette=palette=>{
    if(!palette||typeof palette!=='object')return
    const color=key=>typeof palette[key]==='string'&&PALETTE_HEX.test(palette[key])?palette[key]:''
    const primary=color('primary'),secondary=color('secondary'),border=color('border'),text=color('text'),accent=color('accent')
    const root=document.documentElement
    if(primary)root.style.setProperty('--surface',primary)
    if(secondary)root.style.setProperty('--raised',secondary)
    if(border){root.style.setProperty('--edge',border);root.style.setProperty('--line',border)}
    if(accent)root.style.setProperty('--accent',accent)
    if(text)root.style.setProperty('--text',text)
    if(accent){
      const onAccent=contrastRatio(accent,'#111111')>=contrastRatio(accent,'#ffffff')?'#111111':'#ffffff'
      root.style.setProperty('--on-accent',onAccent)
      root.style.setProperty('--accent-lift',accent)
    }
    if(primary&&text){
      const muted=contrastRatio(primary,text)>=3?text:(contrastRatio(primary,'#111111')>=contrastRatio(primary,'#ffffff')?'#111111':'#ffffff')
      root.style.setProperty('--muted',muted)
    }
  }
  const fetchPopupPalette=async()=>{
    try{
      const response=await Promise.resolve(api.runtime.sendMessage({action:'get_thread_palette'}))
      applyPopupPalette(response?.palette)
    }catch{}
  }

  // Promise form throughout -- see compat.js on why the callback signatures
  // are not portable to Firefox.
  const getToken = async () => {
    try {
      const r = await api.storage.local.get(['rpcToken']);
      return (r && r.rpcToken) || '';
    } catch {
      return '';
    }
  };

  // The readout's colour, label and pip are all driven off one data-state
  // attribute in CSS, so setting state in a single place is what keeps them
  // from disagreeing. Endpoint is passed separately because it is the one part
  // that stays useful when the state is bad -- knowing WHICH address failed is
  // most of diagnosing a failed connection, and the old UI never showed it.
  const setState = (state, label, endpoint) => {
    readout.dataset.state = state;
    statusText.textContent = label;
    readoutEndpoint.textContent = endpoint;
  };

  // The address the background worker dials, so it is accurate to display even
  // before Atlas answers.
  const ENDPOINT_LABEL = RPC_URL.replace(/^https?:\/\//, '');

  // Every authenticated route needs this. Two calls below used to omit it and
  // got a silent 401 that surfaced as "Added to Atlas!" on a game that was
  // never added.
  const authHeaders = (token, extra = {}) => ({
    'X-Atlas-Token': token,
    ...extra,
  });

  // ── Firefox host-permission gate ───────────────────────────────────────────
  //
  // Under Gecko MV3 the host permissions in the manifest are requests, not
  // grants: content scripts do not inject until the user opts in. Chromium
  // grants them at install and permissions.contains always answers true there,
  // so this block simply never shows.
  const refreshPermissionState = async () => {
    if (!permissionBox) return true;
    const granted = await globalThis.atlasHasHostAccess();
    permissionBox.style.display = granted ? 'none' : 'flex';
    return granted;
  };

  if (btnGrantAccess) {
    btnGrantAccess.addEventListener('click', async () => {
      try {
        // Must be called from a user gesture or Firefox rejects it outright.
        await api.permissions.request({
          origins: globalThis.atlasHostPermissions,
        });
      } catch (err) {
        console.warn('Atlas: host permission request failed:', err);
      }
      await refreshPermissionState();
    });
  }

  // Three outcomes worth telling apart, because the fix differs for each:
  //   offline      -> Atlas isn't running
  //   unpaired     -> Atlas is running but rejected our token (401)
  //   connected    -> all good
  // Collapsing the middle case into "offline" is what makes a pairing problem
  // look like a broken app.
  const checkStatus = async () => {
    const token = await getToken();

    let reachable = false;
    try {
      const ping = await fetch(`${RPC_URL}/api/ping`);
      reachable = ping.ok;
    } catch {
      reachable = false;
    }

    if (!reachable) {
      setState('offline', 'Offline', 'Start Atlas to connect');
      pairingBox.style.display = 'none';
      btnUnpair.style.display = 'none';
      return false;
    }

    try {
      const res = await fetch(`${RPC_URL}/api/status`, {
        headers: authHeaders(token),
      });
      if (res.ok) {
        const data = await res.json();
        // Atlas's version sits on the endpoint line, beside the address it came
        // from. The extension's own version lives in the footer; showing both in
        // one sentence was how they got mistaken for each other.
        const appVersion = data.version ? `  \u00b7  Atlas ${data.version}` : '';
        const updateHint=globalThis.atlasExtensionVersionIsNewer?.(data.extensionVersion,api.runtime.getManifest?.().version)
          ? ` · Bundled extension v${data.extensionVersion} available` : '';
        setState('connected', 'Connected', `${ENDPOINT_LABEL}${appVersion}${updateHint}`);
        pairingBox.style.display = 'none';
        btnUnpair.style.display = 'block';
        return true;
      }
      if (res.status === 401) {
        setState(
          'unpaired',
          token ? 'Token rejected' : 'Not paired',
          token ? 'Paste the current token from Atlas' : ENDPOINT_LABEL,
        );
        pairingBox.style.display = 'flex';
        btnUnpair.style.display = 'none';
        return false;
      }
    } catch {
      // fall through
    }

    setState('offline', 'Offline', 'Start Atlas to connect');
    pairingBox.style.display = 'none';
    btnUnpair.style.display = 'none';
    return false;
  };

  btnSaveToken.addEventListener('click', async () => {
    const value = (tokenInput.value || '').trim();
    if (!value) {
      tokenMsg.textContent = 'Paste the token from Atlas first.';
      tokenMsg.className = 'pairing-msg err';
      return;
    }
    await api.storage.local.set({ rpcToken: value });
    tokenMsg.textContent = 'Checking...';
    tokenMsg.className = 'pairing-msg';
    const ok = await checkStatus();
    tokenMsg.textContent = ok ? 'Paired.' : 'Atlas rejected that token.';
    tokenMsg.className = ok ? 'pairing-msg ok' : 'pairing-msg err';
    if (ok) tokenInput.value = '';
  });

  btnUnpair.addEventListener('click', async () => {
    await api.storage.local.remove('rpcToken');
    tokenMsg.textContent = '';
    tokenInput.value = '';
    await checkStatus();
  });

  // Read from the manifest rather than written into the markup. popup.html
  // carried the literal string "v1.0.0" while the manifest said 1.0.7, and no
  // version of that arrangement stays true on its own.
  try {
    extVersion.textContent = `v${api.runtime.getManifest().version}`;
  } catch {
    extVersion.textContent = '';
  }

  // A connected popup already proved it can talk to the authenticated loopback
  // endpoint. Don't depend on the worker's popup sender shape for a warm open.
  // Cold opens keep the browser protocol launch attached to the click and let
  // the worker finish the paired request while Atlas starts.
  btnOpenAtlas.addEventListener('click', async (event) => {
    const state=readout.dataset.state;
    const thread=globalThis.atlasOpenThreadTarget(activeTabUrl);
    if (state!=='offline') event.preventDefault();
    if (state==='checking') return;
    if (state==='unpaired') { alert('Pair the extension in Atlas Settings first.'); return; }
    try {
      if (state==='connected') {
        const token=await getToken();
        const res=await fetch(`${RPC_URL}/api/window/show`,{
          method:'POST',
          headers:authHeaders(token,{'Content-Type':'application/json'}),
          body:thread?JSON.stringify({url:thread.url}):undefined,
        });
        if(res.ok)return;
        if(res.status!==503){
          const data=await res.json().catch(()=>null);
          throw new Error(res.status===401?'Re-pair the extension in Atlas Settings.':data?.error||'Could not open Atlas.');
        }
      }
      const result=await api.runtime.sendMessage({action:'open_atlas_thread',url:thread?.url||'',wake:state==='offline'});
      if(!result?.ok)throw new Error(result?.error||'Could not open Atlas.');
    } catch(error) { alert(error.message||'Could not open Atlas.'); }
  });

  setState('checking', 'Checking', ENDPOINT_LABEL);
  // ── Admin: show queue-refresh button on F95 / LC thread pages ────────────
  // Default off. Stored in extension local storage; content.js reads it.
  if (chkQueueRefresh) {
    try {
      const stored = await api.storage.local.get(['showQueueRefresh']);
      chkQueueRefresh.checked = Boolean(stored && stored.showQueueRefresh);
    } catch {
      chkQueueRefresh.checked = false;
    }

    chkQueueRefresh.addEventListener('change', async () => {
      try {
        await api.storage.local.set({
          showQueueRefresh: Boolean(chkQueueRefresh.checked),
        });
      } catch (err) {
        console.warn('Atlas: could not save showQueueRefresh:', err);
      }
    });
  }

  if (chkHideOfficialLibrary) {
    try {
      const stored=await api.storage.local.get(['hideOfficialF95Library']);
      chkHideOfficialLibrary.checked=stored?.hideOfficialF95Library===true;
    } catch { chkHideOfficialLibrary.checked=false; }
    chkHideOfficialLibrary.addEventListener('change',()=>api.storage.local.set({
      hideOfficialF95Library:chkHideOfficialLibrary.checked,
    }).catch(()=>{}));
  }

  if (chkFloatThreadActions) {
    try { chkFloatThreadActions.checked=(await api.storage.local.get(['floatThreadActions']))?.floatThreadActions===true; }
    catch { chkFloatThreadActions.checked=false; }
    chkFloatThreadActions.addEventListener('change',()=>api.storage.local.set({
      floatThreadActions:chkFloatThreadActions.checked,
    }).catch(()=>{}));
  }

  await refreshPermissionState();
  // Read user-visible tab once, before enabling the open action.
  const tabs = await api.tabs.query({ active: true, currentWindow: true });
  activeTabUrl=tabs?.[0]?.url||'';
  await checkStatus();
  await fetchPopupPalette();
  if (tabs && tabs[0] && tabs[0].url) {
    const url = tabs[0].url;
    if (/threads\/(?:(?:[^\.\/]*)\.)?\d+/.test(url)) {
      btnAddPage.style.display = 'flex';
      btnAddPage.addEventListener('click', async () => {
        try {
          const token = await getToken();
          const res = await fetch(`${RPC_URL}/api/games/add`, {
            method: 'POST',
            headers: authHeaders(token, { 'Content-Type': 'application/json' }),
            body: JSON.stringify([url]),
          });
          // A 401 here means unpaired, not offline. Reporting success on any
          // response that merely arrived is how a rejected add used to look
          // identical to a successful one.
          if (!res.ok) {
            btnAddPage.textContent =
              res.status === 401 ? 'Not paired' : 'Atlas refused that';
          } else {
            btnAddPage.textContent = 'Added';
          }
          setTimeout(() => {
            btnAddPage.textContent = 'Add this page';
          }, 2000);
        } catch {
          alert('Failed to connect to Atlas Desktop!');
        }
      });
    }
  }

  btnRefresh.addEventListener('click', async () => {
    btnRefresh.textContent = 'Syncing';
    await refreshPermissionState();
    await checkStatus();
    await fetchPopupPalette();
    setTimeout(() => {
      btnRefresh.textContent = 'Sync now';
    }, 1000);
  });
});
