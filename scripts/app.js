/*
 * VST x GW test page. Genuine CDS Aladin Lite 3.9.3: the official release, unmodified, shipped with the application
 * in third_party/aladin-lite-3.9.3/ (no Aladin Lite code is loaded from the network).
 * No custom sky renderer / no fake footprints / no modifications to Aladin.
 * Bundled MOC data uses the documented A.MOCFromJSON() to work under file://.
 * DYNAMIC-GW-SKYMAP: no GW sky map is loaded when the page opens. The three GW layers (90/50/10 %) are made from the
 * credible regions of the sky map that the Coverage panel installs ('vst-moc-imported' with detail.skymap, then
 * 'vst-skymap-changed'), and replaced when another map is loaded.
 * Imported local FITS MOCs are decoded locally and supplied to A.MOCFromJSON.
 */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const A_VERSION = '3.9.3';
  const A_SCRIPT_URL = 'third_party/aladin-lite-3.9.3/aladin.js';   // relative to index.html: works from file://, http:// and https://
  const bundled = window.TEST_MOC_DATA || {};
  const definitions = {
    gw90:   {name:'GW 90%',       color:'#f4ba63', checked:true,  opacity:0.42},
    gw50:   {name:'GW 50%',       color:'#fb7e74', checked:true,  opacity:0.69},
    gw10:   {name:'GW 10%',       color:'#ed78d9', checked:true, opacity:0.76},
    // SURVEY-LOBES-IMPLEMENTATION-01: the three user-supplied KiDS regions replace the aggregated KiDS MOC.
    kidsN:  {name:'KiDS-N',       color:'#5de2bc',checked:true, opacity:0.52},
    kidsS:  {name:'KiDS-S',       color:'#5de2bc',checked:true, opacity:0.52},
    kidsW2: {name:'KiDS-W2',      color:'#5de2bc',checked:true, opacity:0.52},
    atlasN: {name:'VST ATLAS-N',color:'#4d9cf1',checked:true,opacity:0.63},
    atlasS: {name:'VST ATLAS-S',color:'#dfabf7',checked:true,opacity:0.63},
    extra:  {name:'Additional footprint',color:'#67b7fb',checked:false,opacity:0.60}
  };
  let A = null;
  let aladin = null;
  const mocLayers = {};
  const importedUrls = {};
  let importTarget = null;
  let booting = false;

  function status(message,level='ok') {
    $('statusText').textContent = message;
    $('status').className = 'status' + (level === 'ok' ? '' : ' ' + level);
  }
  function countActive() {
    const n = Object.keys(definitions).filter(key => $('toggle-'+key).checked && !$('toggle-'+key).disabled).length;
    $('activeCount').textContent = n + ' selected' + '';
  }
  function mocOptions(key) {
    const d=definitions[key];
    return { name:d.name, color:d.color, fillColor:d.color,
             fill:true, perimeter:true, edge:false, opacity:d.opacity, lineWidth:2 };
  }
  function updateVisibility(key) {
    const layer=mocLayers[key];
    if (layer && !gwLoading(key)) {
      try { if ($('toggle-'+key).checked) layer.show(); else layer.hide(); }
      catch(error){ status('Layer error '+definitions[key].name+': '+error.message, 'error'); }
    }
    countActive();
  }

  // Each MOC is independently styled through documented writable Aladin MOC
  // properties. No MOC geometry is modified, no layer needs re-creating.
  function styleMoc(key) {
    const d=definitions[key],layer=mocLayers[key];
    if (!layer || gwLoading(key))return;   // a GW layer still loading is styled by its own "loaded" callback
    try {
      layer.color=d.color;
      layer.fillColor=d.color;
      layer.opacity=d.opacity;
    } catch(error) {
      status('MOC appearance '+d.name+': '+error.message,'error');
    }
  }
  function setupMocAppearance() {
    for(const [key,d] of Object.entries(definitions)) {
      const color=$('moc-color-'+key),opacity=$('moc-opacity-'+key),value=$('moc-opacity-value-'+key);
      if(!color||!opacity||!value)throw new Error('Missing MOC appearance controls: '+key);
      color.value=d.color;
      opacity.value=String(Math.round(d.opacity*100));
      value.textContent=Math.round(d.opacity*100)+'%';
      color.addEventListener('input',()=> {
        d.color=color.value;
        const swatch=$('toggle-'+key).closest('.layer')?.querySelector('.swatch');
        if(swatch)swatch.style.backgroundColor=d.color;
        styleMoc(key);
      });
      opacity.addEventListener('input',()=> {
        d.opacity=Number(opacity.value)/100;
        value.textContent=opacity.value+'%';
        styleMoc(key);
      });
    }
  }
  setupMocAppearance();

  // GUI-CLEANUP-09 addendum: the area of each GW credible-region MOC, measured on the MOC itself (CoverageMath.areaDeg2,
  // shown with the formatting of the Coverage panel); never a fixed number. Refreshed if a GW MOC is replaced.
  function showGwArea(key,json) {
    const el=$(key+'hint'),M=window.CoverageMath;
    if(!el||!M)return;
    const a=json&&Object.values(json).some(p=>p&&p.length)?M.areaDeg2(json):null;
    el.textContent=a==null?'—':a.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})+' deg²';
  }
  const GW_KEYS=['gw90','gw50','gw10'];
  GW_KEYS.forEach(key=>showGwArea(key,null));

  // The GW layers of the loaded sky map. Aladin Lite loads a MOC after addMOC() has returned and until then the layer
  // must not be touched (colour, opacity, hide() or removeOverlay() before that make the load fail or are ignored:
  // DRYRUN2-MOC-REGIONS-02). So a layer is created with its colour and opacity, everything else waits for Aladin's
  // "loaded" callback, and a layer replaced while it was loading is removed by that callback.
  const gwMocs={}, gwRecords={};
  function gwLoading(key){ const rec=gwRecords[key]; return !!rec && !rec.ready; }
  function dropGwLayer(key) {
    const rec=gwRecords[key];
    delete gwRecords[key]; delete mocLayers[key];
    if(!rec)return;
    if(rec.ready){ try{ aladin.removeOverlay(rec.layer); }catch(error){ console.warn('GW layer removal:',error); } }
    else rec.dropped=true;
  }
  function addGwLayer(key) {
    const json=gwMocs[key];
    if(!aladin || !A || !json || !Object.values(json).some(p=>p&&p.length))return;
    const rec={layer:null,ready:false,dropped:false};
    rec.layer=A.MOCFromJSON(json, mocOptions(key),
      () => {
        rec.ready=true;
        if(rec.dropped){ setTimeout(()=>{ try{ aladin.removeOverlay(rec.layer); }catch(error){ console.warn('GW layer removal:',error); } },0); return; }
        if(gwRecords[key]===rec){ styleMoc(key); updateVisibility(key); }
      },
      err => status('Unable to read MOC '+definitions[key].name+': '+String(err),'error'));
    gwRecords[key]=rec; mocLayers[key]=rec.layer;
    aladin.addMOC(rec.layer);
  }
  function setGwToggle(key,available) {
    const box=$('toggle-'+key);
    box.disabled=!available;
    box.closest('.layer').classList.toggle('muted',!available);
  }
  GW_KEYS.forEach(key=>setGwToggle(key,false));
  window.addEventListener('vst-moc-imported',ev=>{
    const k=ev.detail&&ev.detail.key;
    if(!GW_KEYS.includes(k))return;
    showGwArea(k,ev.detail.json);
    if(!ev.detail.skymap)return;
    gwMocs[k]=ev.detail.json;
    dropGwLayer(k); addGwLayer(k);
    setGwToggle(k,Object.values(ev.detail.json||{}).some(p=>p&&p.length));
    countActive();
  });
  // What identifies the loaded sky map, in the navigation bar, the group title and the page title. Text only (textContent).
  function showEvent(map) {
    const none=$('ev-none'),example=$('ev-example'),other=$('ev-other'),name=$('ev-name'),download=$('ev-download'),desc=$('gw-group-desc');
    if(!none||!example||!other||!name||!download)return;
    // the example is the superevent MS261006h whichever way its map was loaded (its FITS header names the event M647628)
    const label=map ? (map.example?'MS261006h':String(map.object||map.fileName||'sky map').slice(0,60)) : '';
    // the link to the bundled BAYESTAR file belongs to the simulated event MS261006h: it is shown only while that map is loaded
    none.hidden=!!map; example.hidden=!(map&&map.example); other.hidden=!(map&&!map.example); download.hidden=!(map&&map.example);
    name.textContent=map&&!map.example?label:'';
    if(desc)desc.textContent=map?'credible regions · '+label:'no sky map loaded';
    document.title='GRAWITA DRY RUN · '+(map?label+' · ':'')+'Aladin Lite';
    $('btn-gw').disabled=!map;
  }
  window.addEventListener('vst-skymap-changed',ev=>showEvent(ev.detail||null));
  showEvent(window.GRAWITA_SKYMAP||null);

  function addBundledMOCs() {
    ['kidsN','kidsS','kidsW2','atlasN','atlasS'].forEach(key => {
      // Official API: A.MOCFromJSON -> aladin.addMOC
      const layer = A.MOCFromJSON(
        bundled[key], mocOptions(key),
        () => { styleMoc(key); updateVisibility(key); },
        err => status('Unable to read MOC '+definitions[key].name+': '+String(err),'error')
      );
      mocLayers[key] = layer;
      aladin.addMOC(layer);
      updateVisibility(key);
    });
  }
  function aladinApiReady(candidate){
    return candidate && typeof candidate.aladin === 'function' &&
      typeof candidate.MOCFromJSON === 'function' &&
      typeof candidate.MOCFromURL === 'function';
  }
  function timeout(promise, millis, message) {
    return Promise.race([
      promise,
      new Promise((_,reject) => setTimeout(() => reject(new Error(message)), millis))
    ]);
  }
  function loadClassic(url) {
    return new Promise((resolve,reject) => {
      const script=document.createElement('script');
      script.src=url;
      script.async=true;
      script.onload=resolve;
      script.onerror=() => reject(new Error('Unavailable: '+url));
      document.head.appendChild(script);
    });
  }
  async function loadApi() {
    // The local copy: the <script> element of index.html and this retry use the same file.
    if (aladinApiReady(window.A)) return window.A;
    if (window.__aladinStaticLoaded) {
      throw new Error('Aladin Lite script loaded, but window.A does not expose required v3 APIs.');
    }
    if (window.__aladinStaticError) {
      throw new Error('Aladin Lite script not loaded: '+A_SCRIPT_URL);
    }
    try {
      await timeout(loadClassic(A_SCRIPT_URL),20000,'Timeout loading the Aladin Lite script');
      if (!aladinApiReady(window.A)) {
        throw new Error('Script loaded, but v3 API incomplete (A.aladin / MOCFromJSON / MOCFromURL).');
      }
      return window.A;
    } catch (error) {
      throw new Error('Unable to load Aladin Lite: '+error.message);
    }
  }
  async function start() {
    if(booting || aladin) return;
    booting=true;
    $('aladin-fail').hidden=true;
    status('Loading Aladin Lite '+A_VERSION+'…');
    try {
      A=await loadApi();
      // Official v3 readiness promise (initializes Rust/WASM + WebGL renderer).
      await timeout(Promise.resolve(A.init),18000,'Aladin WASM initialization timed out');
      aladin=A.aladin('#aladin-lite-div',{
        log:false, // no Aladin Lite usage logger: it would send the page URL (a local path under file://) to CDS
        survey:'P/DSS2/color',
        target:'0 +0', fov:360, projection:'AIT',
        cooFrame:'equatorial',
        showLayersControl:true,
        showCooGridControl:true,
        showFullscreenControl:true,
        showSimbadPointerControl:false
      });
      addBundledMOCs();
      ['gw90','gw50','gw10'].forEach(addGwLayer);   // a sky map loaded before Aladin Lite was ready
      window.GRAWITALiveViewer={A,aladin};
      window.dispatchEvent(new CustomEvent('vst-aladin-ready',{detail:{A,aladin}}));
      $('engineLabel').textContent='API '+A_VERSION+' · ready';
      status('');   // GUI-CLEANUP-08: no technical start-up line; the GW Superevent summary describes the event
    } catch(error) {
      console.error('Aladin error:',error);
      $('engineLabel').textContent='API '+A_VERSION+' · unavailable';
      $('aladin-fail').hidden=false;
      status('Unable to start Aladin Lite: '+error.message,'error');
    } finally { booting=false; }
  }
  function requireAladin() {
    if(aladin && A)return true;
    status('Aladin Lite not ready.','warn');
    return false;
  }
  function flyToAllSky() {
    if(!requireAladin())return;
    aladin.setProjection('AIT');
    aladin.gotoRaDec(0,0);
    aladin.setFoV(360);
    status('All-sky Hammer-Aitoff view.');
  }
  // Read Aladin's real view center. Do not guess or silently insert 0/0.
  function readViewerCenter(){
    if(!aladin || typeof aladin.getRaDec!=='function')return null;
    try{
      const raw=aladin.getRaDec();
      const ra=Number(raw?.length>=2?raw[0]:raw?.ra);
      const dec=Number(raw?.length>=2?raw[1]:raw?.dec);
      if(!Number.isFinite(ra)||!Number.isFinite(dec)||dec < -90||dec > 90)return null;
      return {ra:((ra%360)+360)%360,dec};
    }catch(error){console.debug('Aladin center not ready:',error);return null;}
  }
  window.GRAWITAReadAladinCenter=readViewerCenter;
  let selectedPosterior=window.GRAWITA_CURRENT_POSTERIOR||null;
  window.addEventListener('vst-posterior-loaded',ev=>{selectedPosterior=ev.detail?.posterior||null;});
  function focusGWPoint(){
    // When full PROBDENSITY is present, find the pixel with the greatest
    // sky probability DENSITY, not merely the greatest integrated cell P.
    if(selectedPosterior?.cells?.length){
      const best=selectedPosterior.cells.reduce((a,b)=>
        b.p*Math.pow(4,b.order)>a.p*Math.pow(4,a.order)?b:a);
      return {...best,provenance:'BAYESTAR maximum probability density'};
    }
    throw new Error('no GW sky map is loaded: load one in the “GW sky map” box');
  }
  function flyToGW(){
    if(!requireAladin())return;
    try{
      const target=focusGWPoint();
      aladin.setProjection('SIN');
      aladin.gotoRaDec(target.ra,target.dec);aladin.setFoV(30);
      status('GW centered on '+target.provenance+' · RA '+target.ra.toFixed(3)+'°, Dec '+target.dec.toFixed(3)+'°.');
    }catch(error){status('Center GW failed: '+error.message,'error');}
  }
  async function importMocFits(file,key) {
    if(!requireAladin())return;
    try {
      const json=window.CoverageMath.decodeMoc(await window.GrawitaSafeFile.read(file,{maxInputBytes:window.GrawitaSafeFile.LIMITS.moc,maxOutputBytes:window.GrawitaSafeFile.LIMITS.moc}));
      const old=mocLayers[key];
      const options=mocOptions(key);
      const layer=A.MOCFromJSON(json,options,() => {
        $('toggle-'+key).disabled=false;
        $('toggle-'+key).checked=true;
        $('toggle-'+key).closest('.layer').classList.remove('muted');
        $(key+'hint').textContent=file.name;
        styleMoc(key);
        updateVisibility(key);
        window.dispatchEvent(new CustomEvent('vst-moc-imported',{detail:{key,json,fileName:file.name}}));
        status('MOC FITS '+file.name+' imported locally through Aladin API.');
      },error=>status('MOC error '+file.name+': '+String(error),'error'));
      if(old)aladin.removeOverlay(old);
      mocLayers[key]=layer;
      aladin.addMOC(layer);
    } catch(error){status('FITS import '+file.name+': '+error.message,'error');}
  }
  Object.keys(definitions).forEach(key => {
    $('toggle-'+key).addEventListener('change',()=>updateVisibility(key));
  });
  document.querySelectorAll('[data-upload]').forEach(button => button.addEventListener('click',()=>{
    importTarget=button.dataset.upload;
    $('fits-file').value=''; $('fits-file').click();
  }));
  $('fits-file').addEventListener('change',ev => {
    if(ev.target.files[0] && importTarget) importMocFits(ev.target.files[0],importTarget);
  });
  $('btn-fullsky').addEventListener('click',flyToAllSky);
  $('btn-gw').addEventListener('click',flyToGW);
  $('retry-aladin').addEventListener('click',()=>{ window.__aladinStaticError=false; start(); });
  // Sky images (HiPS) come from remote servers; Aladin Lite itself is local. When Aladin Lite 3.9.3 cannot reach a
  // HiPS it removes that image layer and reports the failure with an unhandled promise rejection whose reason is a
  // string "HiPS <id> error: ...". The viewer, its MOC layers and overlays keep working. That rejection, and only
  // that one, is recognised here: it is marked as handled and the user is told, with a way to ask again.
  const HIPS_FAILURE=/^HiPS ([\s\S]*?) error: /;
  function hipsName(id){
    const option=Array.from($('hips-select').options).find(o => o.value===id);
    return option ? option.text : id;
  }
  function hipsUnavailable(id){
    const text='Sky images not available: '+hipsName(id)+' could not be reached. The viewer, the MOC layers, Coverage and GW Tiling work without them.';
    $('hips-note').textContent=text;
    $('hips-note').hidden=false;
    $('hips-retry').hidden=false;
    status(text,'warn');
  }
  // Asks Aladin Lite for the HiPS chosen in the selector. Returns false, with the notice shown, if Aladin Lite refuses at once.
  function requestHips(){
    const id=$('hips-select').value;
    $('hips-note').hidden=true;
    $('hips-note').textContent='';
    $('hips-retry').hidden=true;
    try {
      aladin.setBaseImageLayer(id);
      return true;
    } catch(error) {
      console.warn('Aladin Lite: sky images unavailable. '+error.message);
      hipsUnavailable(id);
      return false;
    }
  }
  window.addEventListener('unhandledrejection',event => {
    const reason=event.reason;
    const text=typeof reason==='string' ? reason : (reason && typeof reason.message==='string' ? reason.message : '');
    const failure=HIPS_FAILURE.exec(text);
    if(!failure)return;
    event.preventDefault();
    console.warn('Aladin Lite: sky images unavailable. '+text.split('\n')[0]);
    hipsUnavailable(failure[1]);
  });
  $('hips-select').addEventListener('change',event => {
    if(!requireAladin())return;
    if(requestHips())status('HiPS selected: '+event.target.options[event.target.selectedIndex].text+'.');
  });
  $('hips-retry').addEventListener('click',() => {
    if(!requireAladin())return;
    const select=$('hips-select');
    if(requestHips())status('HiPS requested again: '+select.options[select.selectedIndex].text+'.');
  });
  countActive();
  start();
})();
