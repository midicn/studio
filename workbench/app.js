/*!
 * studio.midicn.com /workbench/ — 本地优先的 AI 音乐装配工作台
 * 无后端、无第三方追踪、无云存储；所有项目只保存在本机浏览器或用户导出的 JSON。
 */
(function () {
  'use strict';

  // Resolve the studio site root from this script's own URL. This works even when the
  // page is opened without a trailing slash (/workbench), where new URL('../', location.href)
  // would resolve to the origin root and every data/preview request would 404.
  var ROOT = (function () {
    try {
      var cs = document.currentScript;
      if (cs && cs.src) return new URL('../', cs.src);
    } catch (e) {}
    return new URL('../', location.href);
  })();
  var LS_DRAFT = 'midicn-studio-draft-v1';
  var SESSION_PREFIX = 'midicn-studio-session:';
  var SESSION_TAB = 'midicn-studio-tab-v1';
  var SESSION_SKIP_QUERY = 'midicn-studio-skip-query-once';
  var MEDIA_DB = 'midicn-studio-media-v1';
  var MEDIA_STORE = 'files';
  var TAB_IDS = ['basic', 'storyboard', 'subtitles', 'models', 'export'];
  var LANG = (document.documentElement.dataset.lang || 'zh');
  var $ = function (sel, root) { return (root || document).querySelector(sel); };

  function t(zh, en) { return LANG === 'zh' ? zh : en; }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function nowIso() { return new Date().toISOString(); }
  function safeName(s) { return String(s || '').trim().replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 60) || 'midicn-project'; }
  function fmtTime(s) {
    s = Math.max(0, Number(s) || 0);
    var m = Math.floor(s / 60), ss = s - m * 60;
    return m + ':' + (ss < 10 ? '0' : '') + ss.toFixed(1);
  }
  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    return Math.max(1, Math.round(n / 1024)) + ' KB';
  }
  function delay(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function h(tag, props) {
    var el = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        var v = props[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k === 'dataset') Object.assign(el.dataset, v);
        else if (k.indexOf('on') === 0 && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k === 'style' && typeof v === 'string') el.setAttribute('style', v);
        else if (k in el && k !== 'list' && k !== 'form' && typeof v !== 'string' && typeof v !== 'boolean') {
          try { el[k] = v; } catch (e) { el.setAttribute(k, v); }
        } else if (v === true) el.setAttribute(k, '');
        else el.setAttribute(k, v);
      });
    }
    for (var i = 2; i < arguments.length; i++) appendKid(el, arguments[i]);
    return el;
  }
  function appendKid(el, kid) {
    if (kid === null || kid === undefined || kid === false) return;
    if (Array.isArray(kid)) { kid.forEach(function (x) { appendKid(el, x); }); return; }
    el.appendChild(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  function clear(el) { if (el) el.replaceChildren(); return el; }
  function downloadBlob(blob, name) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 3000);
  }
  function resolveUrl(p) {
    if (!p) return null;
    if (/^(blob:|https?:|data:)/i.test(p)) return p;
    return new URL(p, ROOT).href;
  }
  async function sha256Hex(data) {
    var buf = (data instanceof ArrayBuffer) ? data : await data.arrayBuffer();
    if (!(window.crypto && crypto.subtle)) return null;
    var d = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(d)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }
  async function fetchJSON(name) {
    var r = await fetch(new URL('data/' + name, ROOT), { cache: 'no-store' });
    if (!r.ok) throw new Error('load failed: ' + name + ' (' + r.status + ')');
    return r.json();
  }
  function langField(obj, zhKey, enKey) {
    if (!obj) return '';
    if (LANG === 'en') return obj[enKey] || obj[zhKey] || '';
    return obj[zhKey] || obj[enKey] || '';
  }
  function csv(o) { return Object.assign({}, o); }

  var ENG_LS = 'midicn-studio-engine-v1';
  var JOBS_LS = 'midicn-studio-jobs-v1';
  var ENGINE_MODELS_FALLBACK = [
    { slug: 'ace-step-1-5-xl-turbo', name: 'ACE-Step 1.5 XL Turbo', kind: 'music', license: 'MIT License', supports_lyrics: true, supports_meta: true, duration_default: 48, duration_min: 10, duration_max: 240, note: '人声 / 歌曲与纯音乐；8 步快速采样，支持 BPM、调性、语言与结构化歌词。' },
    { slug: 'minimax-music-3', name: 'MiniMax Music 3', kind: 'music', license: 'MiniMax-Music3 Community License', supports_lyrics: true, supports_meta: false, duration_default: 48, duration_min: 10, duration_max: 240, note: '人声 / 歌曲与纯音乐；batch-01 多个主题的公开首选。' },
    { slug: 'ace-music-v1-flash', name: 'ACE Music V1 Flash INT8', kind: 'music', license: 'ACE Music v1 Flash Community License', supports_lyrics: true, supports_meta: false, duration_default: 48, duration_min: 10, duration_max: 240, note: '人声 / 歌曲与纯音乐；自行生成的作品请先人工试听复核。' },
    { slug: 'stable-audio-3-medium-base', name: 'Stable Audio 3 Medium Base', kind: 'music', license: 'Stability AI Community License', supports_lyrics: false, supports_meta: false, duration_default: 48, duration_min: 10, duration_max: 240, note: '仅器乐（忽略歌词）；适合氛围、配乐与 BGM。' },
    { slug: 'ltx-2-5-22b-distilled', name: 'LTX-2.5 22B Distilled NVFP4 · 视频镜头（Z-Image Turbo 关键帧 → 图生视频）', kind: 'video', license: '请核对 LTX-2.5 与 Z-Image Turbo 的许可原文', supports_lyrics: false, supports_meta: false, duration_default: 4, duration_min: 2, duration_max: 6, sizes: ['1280x704', '704x1280'], note: '先由 Z-Image Turbo 生成关键帧，再由 LTX-2.5 22B Distilled NVFP4 生成镜头；4 秒约 97 帧 @ 24 fps。' }
  ];

  var S = {
    loaded: false,
    data: {},
    project: null,
    banners: [],
    draftRestored: false,
    local: { audio: null, visual: null, cover: null },
    apiKeys: {},
    apiStatus: {},
    llm: { enabled: false, base_url: 'http://127.0.0.1:11434/v1', model: '', suggestion: '', prompt_text: '', prompt_hash: '', busy: false, status: '', statusKind: '', adopted: null },
    export: { busy: false, progress: 0, text: '', kind: '', error: '' },
    playback: {
      playing: false, t: 0, audio: null, audioKey: null, audioState: '', audioDuration: 0, audioError: '', playToken: 0,
      video: null, videoKey: null, videoError: '', image: null, imageKey: null, raf: 0, startWall: 0, startT: 0
    },
    engine: {
      url: 'http://127.0.0.1:7790', status: 'idle', info: null, error: '',
      kind: 'music', model: 'ace-step-1-5-xl-turbo', prompt: '', lyrics: '',
      duration: 48, bpm: 96, seed: '', size: '1280x704', videoDuration: 4,
      busy: false, job: null, jobs: [], pollTimer: 0, appliedJobId: '', panelOpen: false, copied: ''
    },
    themeSeq: 0, audioSeq: 0, visualSeq: 0,
    ui: { error: '', tab: 'basic' }
  };

  function loadEnginePrefs() {
    try {
      var raw = localStorage.getItem(ENG_LS);
      if (!raw) return;
      var saved = JSON.parse(raw);
      if (!saved || typeof saved !== 'object') return;
      var e = S.engine;
      if (saved.url) e.url = String(saved.url);
      if (saved.kind === 'music' || saved.kind === 'video') e.kind = saved.kind;
      if (saved.model) e.model = String(saved.model);
      if (typeof saved.prompt === 'string') e.prompt = saved.prompt;
      if (typeof saved.lyrics === 'string') e.lyrics = saved.lyrics;
      if (Number(saved.duration) > 0) e.duration = Number(saved.duration);
      if (Number(saved.bpm) > 0) e.bpm = Number(saved.bpm);
      if (saved.seed !== undefined && saved.seed !== null) e.seed = String(saved.seed);
      if (saved.size === '1280x704' || saved.size === '704x1280') e.size = saved.size;
      if (Number(saved.videoDuration) > 0) e.videoDuration = Number(saved.videoDuration);
    } catch (err) {}
  }
  function saveEnginePrefs() {
    try {
      var e = S.engine;
      localStorage.setItem(ENG_LS, JSON.stringify({
        url: e.url, kind: e.kind, model: e.model, prompt: e.prompt, lyrics: e.lyrics,
        duration: e.duration, bpm: e.bpm, seed: e.seed, size: e.size, videoDuration: e.videoDuration
      }));
    } catch (err) {}
  }
  function loadJobHistory() {
    try {
      var raw = localStorage.getItem(JOBS_LS);
      var list = raw ? JSON.parse(raw) : [];
      if (Array.isArray(list)) S.engine.jobs = list.filter(function (j) { return j && j.id && Array.isArray(j.outputs); }).slice(0, 8);
    } catch (err) {}
  }
  function saveJobHistory() {
    try { localStorage.setItem(JOBS_LS, JSON.stringify((S.engine.jobs || []).slice(0, 8))); } catch (err) {}
  }
  function engineModelCatalog() {
    var models = S.engine.info && Array.isArray(S.engine.info.models) && S.engine.info.models.length ? S.engine.info.models : ENGINE_MODELS_FALLBACK;
    return models;
  }
  function engineModelsOf(kind) {
    return engineModelCatalog().filter(function (m) { return m.kind === kind; });
  }
  function engineModelBySlug(slug) {
    return engineModelCatalog().find(function (m) { return m.slug === slug; }) || null;
  }
  function engineBase() { return String(S.engine.url || 'http://127.0.0.1:7790').replace(/\/+$/, ''); }
  function engineUrl(path) { return /^https?:/i.test(path) ? path : engineBase() + (String(path || '').charAt(0) === '/' ? path : '/' + path); }
  function engineStatusLabel() {
    if (S.engine.status === 'checking') return t('检测中…', 'Checking…');
    if (S.engine.status === 'online') return t('本地引擎在线', 'Local engine online');
    if (S.engine.status === 'offline') return t('本地引擎未连接', 'Local engine offline');
    return t('引擎未检测', 'Engine not checked');
  }
  function engineGpuLabel() {
    var info = S.engine.info;
    var devs = (info && info.comfyui && info.comfyui.devices) || [];
    if (!devs.length) return '';
    var d = devs[0] || {};
    var vram = Number(d.vram_total) || 0;
    return (d.name || 'GPU').replace(/^cuda:\d+\s*/, '') + (vram ? ' · ' + (vram / 1073741824).toFixed(1) + ' GB' : '');
  }
  function copyText(text, onDone) {
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;opacity:0;left:-9999px';
        document.body.appendChild(ta); ta.select();
        var ok = document.execCommand('copy');
        ta.remove();
        if (onDone) onDone(ok);
      } catch (err) { if (onDone) onDone(false); }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { if (onDone) onDone(true); }, fallback);
    } else fallback();
  }

  function templates() { return (S.data.pipelines && S.data.pipelines.templates) || []; }
  function getTemplate(id) { return templates().find(function (x) { return x.id === id; }) || templates()[0]; }
  function getPipeline(id) { return ((S.data.pipelines && S.data.pipelines.pipelines) || []).find(function (x) { return x.id === id; }) || null; }
  function themeById(id) { return ((S.data.themes_index && S.data.themes_index.themes) || []).find(function (x) { return x.id === id; }) || null; }
  function assetById(id) { return ((S.data.library && S.data.library.assets) || []).find(function (x) { return x.asset_id === id; }) || null; }
  function mvByTheme(id) { return ((S.data.mvs && S.data.mvs.mvs) || []).find(function (x) { return x.theme_id === id; }) || null; }
  function demoByTheme(id) { return ((S.data.demos && S.data.demos.projects) || []).find(function (x) { return x.theme && x.theme.theme_id === id; }) || null; }
  function openAssets() { return ((S.data.library && S.data.library.assets) || []).filter(function (a) { return a.release_status === 'open'; }); }
  function openMvs() { return ((S.data.mvs && S.data.mvs.mvs) || []).filter(function (m) { return m.release_status === 'open'; }); }
  function themeTitleOf(obj) { return langField(obj, 'title', 'title_en') || (obj && obj.title) || ''; }
  function pipelineIdForTheme(theme) {
    if (!theme) return 'vocal-pop-48s';
    var tid = theme.theme_id || theme.id || '';
    if (tid === '1-01') return 'vocal-pop-48s';
    if (tid === '4-01') return 'vocal-folk-48s';
    if (tid === '17-01') return 'kids-animation-48s';
    if (tid === '18-01') return 'commercial-hook-28s';
    if (tid === '11-01') return 'instrumental-theme-48s';
    return theme.vocal ? 'vocal-pop-48s' : 'instrumental-theme-48s';
  }
  function pipelineByIdForTheme(theme) {
    return getPipeline(pipelineIdForTheme(theme));
  }

  // ─────────────────────────── project helpers ───────────────────────────
  function subtitleStyle() {
    return { font: 'Noto Serif SC', size: 44, color: '#ffffff', stroke: '#1b1418', position: 'bottom', bg: 'rgba(20,12,16,0.46)' };
  }
  function makeShots(tpl, theme) {
    var shots = [];
    var title = themeTitleOf(theme) || t('未命名项目', 'Untitled project');
    var scenes = (theme && theme._scenes) || [];
    for (var i = 0; i < tpl.shot_count; i++) {
      shots.push({
        index: i + 1,
        start_s: +(i * tpl.shot_s).toFixed(2),
        duration_s: tpl.shot_s,
        title: t('镜头 ', 'Shot ') + (i + 1),
        scene: scenes[i] ? scenes[i] : (title + ' · ' + t('场景 ', 'scene ') + (i + 1)),
        transition: i === 0 ? 'cut' : 'fade',
        subtitle_position: 'bottom'
      });
    }
    return shots;
  }
  function defaultSubtitles(title, duration) {
    var end = Math.max(1.5, Math.min(3.8, duration - 0.5));
    return [{ start_s: 0.3, end_s: +end.toFixed(2), text: title || t('未命名项目', 'Untitled project'), role: 'title', position: 'bottom' }];
  }
  function applyTemplate(project, tpl, resetText) {
    project.template_id = tpl.id;
    project.aspect = tpl.aspect;
    project.resolution = { width: tpl.resolution.width, height: tpl.resolution.height };
    project.fps = tpl.fps;
    project.duration_s = tpl.duration_s;
    project.shots = makeShots(tpl, project.theme);
    project.export = Object.assign({ format: 'mp4', width: tpl.resolution.width, height: tpl.resolution.height, fps: tpl.fps, video_bitrate: '4 Mbps', audio_bitrate: '128 kbps', include_provenance: true }, project.export || {});
    project.export.width = tpl.resolution.width; project.export.height = tpl.resolution.height; project.export.fps = tpl.fps;
    if (resetText) project.subtitles = defaultSubtitles(themeTitleOf(project.theme), project.duration_s);
  }
  function applyTemplateKeepScenes(project, tpl) {
    var oldScenes = (project.shots || []).map(function (s) { return s.scene || ''; });
    applyTemplate(project, tpl, false);
    project.shots.forEach(function (s, i) { if (oldScenes[i]) s.scene = oldScenes[i]; });
  }
  function recalcShots(project) {
    var t0 = 0;
    project.shots.forEach(function (s, i) {
      s.index = i + 1;
      s.start_s = +t0.toFixed(2);
      s.duration_s = Math.max(0.5, Number(s.duration_s) || 1);
      t0 += s.duration_s;
    });
    project.duration_s = +t0.toFixed(2);
    project.export = project.export || {};
    project.export.width = project.resolution.width;
    project.export.height = project.resolution.height;
    project.export.fps = project.fps;
  }
  function modelSlotsFor(project, pipe, score) {
    var slots = [];
    if (pipe && pipe.model_slots) {
      pipe.model_slots.forEach(function (s) {
        slots.push({
          slot: s.slot, role: s.role, channel: s.kind === 'support' ? 'builtin' : 'asset',
          name: s.name, model_slug: s.model_slug || null,
          asset_id: (s.kind === 'music' && score && s.model_slug === score.model_slug) ? (score.asset_id || null) : null,
          license: s.license || ''
        });
      });
    }
    if (score) slots.push({ slot: 'score', role: t('配乐（本次导出）', 'Score (this export)'), channel: 'asset', name: score.model_name || '', model_slug: score.model_slug || null, asset_id: score.asset_id || null, license: (score.license && score.license.name) || '' });
    slots.push({ slot: 'visual', role: t('画面（本次导出）', 'Visual (this export)'), channel: 'asset', name: (project.visual && project.visual.kind) || 'template', model_slug: null, asset_id: null, license: null });
    slots.push({ slot: 'llm-assistant', role: t('LLM 可选助手（默认关闭）', 'Optional LLM assistant (off by default)'), channel: 'builtin', name: 'template', model_slug: null, asset_id: null, license: null });
    return slots;
  }
  function makeProjectFromTheme(theme, pipeline) {
    theme = theme || { theme_id: null, title: t('未命名项目', 'Untitled project'), category_name: '', vocal: null };
    var pipe = pipeline || pipelineByIdForTheme(theme);
    var tpl = getTemplate((pipe && pipe.template_id) || 'shots-3x5');
    var p = {
      schema: 'midicn.studio.project/v1', project_version: 1,
      id: 'local-' + Date.now().toString(36),
      name: (themeTitleOf(theme) || t('未命名项目', 'Untitled project')) + ' · ' + t('工作台项目', 'workbench project'),
      created_at: nowIso(), updated_at: nowIso(),
      pipeline_id: pipe ? pipe.id : 'blank', pipeline_version: (pipe && pipe.version) || '1.0.0',
      theme: {
        theme_id: theme.theme_id || theme.id || null, title: theme.title || '', title_en: theme.title_en || '',
        category_slug: theme.category_slug || '', category_name: theme.category_name || '',
        category_name_en: theme.category_name_en || '', vocal: theme.vocal == null ? null : !!theme.vocal,
        bpm: theme.bpm == null ? null : theme.bpm, keyscale: theme.keyscale || null
      },
      template_id: tpl.id, duration_s: tpl.duration_s, aspect: tpl.aspect,
      resolution: { width: tpl.resolution.width, height: tpl.resolution.height }, fps: tpl.fps,
      score: null,
      visual: { kind: 'template', src: null, muted: true, loop: false, fit: 'cover', local_name: null, sha256: null },
      shots: [], subtitles: [], subtitle_style: subtitleStyle(), cover: null,
      export: { format: 'mp4', width: tpl.resolution.width, height: tpl.resolution.height, fps: tpl.fps, video_bitrate: '4 Mbps', audio_bitrate: '128 kbps', include_provenance: true },
      model_slots: [], usage_log: [],
      provenance: { ai_disclosure: t('AI 生成：音乐与画面由本地模型或用户自选通道生成；工作台仅做装配与导出。', 'AI generated: music and visuals come from local models or the user-selected channel; the workbench only assembles and exports.'), template: 'template:' + tpl.id, llm: null, license_card: 'license.html' },
      notes: ''
    };
    applyTemplate(p, tpl, true);
    p.model_slots = modelSlotsFor(p, pipe, null);
    return p;
  }
  function scoreFromAsset(asset) {
    return {
      source: 'site-library', asset_id: asset.asset_id, model_slug: asset.model_slug,
      model_name: asset.model_name, preview: asset.preview, sha256: asset._sha256 || asset.sha256 || null,
      release_status: asset.release_status, license: asset.license || null,
      start_s: 0, trim_duration_s: null, volume: 1.0, is_preview_excerpt: true
    };
  }
  function applyDemo(demo) {
    var p = clone(demo);
    if (!p.subtitle_style) p.subtitle_style = subtitleStyle();
    p.updated_at = nowIso();
    return p;
  }
  function blankProject() {
    var p = makeProjectFromTheme({ theme_id: null, title: t('未命名项目', 'Untitled project'), category_name: t('自定义', 'Custom'), vocal: null }, null);
    p.pipeline_id = 'blank'; p.pipeline_version = '1.0.0';
    p.model_slots = modelSlotsFor(p, null, null);
    return p;
  }
  function ensureLlmSlot(project) {
    var slot = project.model_slots.find(function (s) { return s.slot === 'llm-assistant'; });
    if (!slot) {
      slot = { slot: 'llm-assistant', role: t('LLM 可选助手（默认关闭）', 'Optional LLM assistant (off by default)'), channel: 'builtin', name: 'template', model_slug: null, asset_id: null, license: null };
      project.model_slots.push(slot);
    }
    return slot;
  }
  function defaultProjectName(theme) {
    return (themeTitleOf(theme) || t('未命名项目', 'Untitled project')) + ' · ' + t('工作台项目', 'workbench project');
  }
  function channelLabel(source) {
    if (source === 'site-library') return t('现成素材', 'Open asset');
    if (source === 'local-upload') return t('本地上传', 'Local upload');
    if (source === 'byok') return t('第三方 API', 'Third-party API');
    if (source === 'local-engine') return t('本地引擎', 'Local engine');
    return source || t('未选', 'empty');
  }
  function visualLabel(visual) {
    if (!visual) return t('未选', 'empty');
    if (visual.kind === 'template') return t('模板背景', 'Template background');
    if (visual.origin === 'local-engine') return t('本地生成视频', 'Generated locally');
    if (visual.kind === 'image') return t('本地上传图片', 'Local image');
    if (visual.src) return t('站点 MV 预告', 'Site MV teaser');
    return t('本地上传视频', 'Local video');
  }
  function defaultVisualForTheme(tid) {
    var mv = tid ? openMvs().find(function (m) { return m.theme_id === tid; }) : null;
    if (mv) return { kind: 'video', src: mv.preview, muted: true, loop: true, fit: 'cover', local_name: null, sha256: null };
    return { kind: 'template', src: null, muted: true, loop: false, fit: 'cover', local_name: null, sha256: null };
  }
  function fitSubtitles(p) {
    var dur = Number(p && p.duration_s) || 0;
    if (!dur) return;
    if (!p.subtitles || !p.subtitles.length) { p.subtitles = defaultSubtitles(themeTitleOf(p.theme), dur); return; }
    p.subtitles.forEach(function (s) {
      var start = Math.max(0, Math.min(Number(s.start_s) || 0, Math.max(0, dur - 0.3)));
      var end = Math.max(start + 0.3, Math.min(Number(s.end_s) || start + 2, dur));
      s.start_s = +start.toFixed(2); s.end_s = +Math.min(end, dur).toFixed(2);
    });
  }
  function resetLlmUi() {
    S.llm.enabled = false; S.llm.suggestion = ''; S.llm.prompt_text = ''; S.llm.prompt_hash = '';
    S.llm.busy = false; S.llm.status = ''; S.llm.statusKind = ''; S.llm.adopted = null;
  }
  function resetLlmForProject(p) {
    resetLlmUi();
    if (p && p.provenance) p.provenance.llm = null;
  }
  function clearLocalMedia() {
    var oldPid = S.project && S.project.id;
    S.audioSeq++; S.visualSeq++;
    if (S.local.audio && S.local.audio.url) { try { URL.revokeObjectURL(S.local.audio.url); } catch (e) {} }
    if (S.local.visual && S.local.visual.url) { try { URL.revokeObjectURL(S.local.visual.url); } catch (e) {} }
    S.local.audio = null; S.local.visual = null;
    var P = S.playback;
    if (P.audio) { try { P.audio.pause(); } catch (e) {} P.audio = null; P.audioKey = null; }
    if (P.video) { try { P.video.pause(); } catch (e) {} try { P.video.removeAttribute('src'); P.video.load(); } catch (e) {} try { P.video.remove(); } catch (e) {} P.video = null; P.videoKey = null; }
    P.image = null; P.imageKey = null;
    P.audioState = ''; P.audioDuration = 0; P.audioError = ''; P.videoError = '';
    if (oldPid) mediaDeleteProject(oldPid);
  }
  function syncModelSlots(project) {
    var pipe = getPipeline(project.pipeline_id);
    var defs = pipe && pipe.model_slots ? pipe.model_slots : [];
    var existing = {};
    project.model_slots.forEach(function (s) { existing[s.slot] = s; });
    var out = [];
    defs.forEach(function (d) {
      var prev = existing[d.slot] || {};
      out.push({
        slot: d.slot, role: d.role, channel: prev.channel || (d.kind === 'support' ? 'builtin' : 'asset'),
        name: (prev.channel === 'api' || prev.channel === 'local') ? (prev.name || d.name) : d.name,
        model_slug: d.model_slug || null,
        asset_id: (d.kind === 'music' && project.score && d.model_slug === project.score.model_slug) ? (project.score.asset_id || null) : null,
        license: d.license || '',
        base_url: prev.base_url || null, model: prev.model || null
      });
    });
    var scoreSlot = existing['score'] || { slot: 'score', role: t('配乐（本次导出）', 'Score (this export)'), channel: 'asset', name: '', model_slug: null, asset_id: null, license: '' };
    if (project.score) {
      scoreSlot.name = project.score.model_name || ''; scoreSlot.model_slug = project.score.model_slug || null;
      scoreSlot.asset_id = project.score.asset_id || null;
      scoreSlot.license = (project.score.license && project.score.license.name) || '';
      scoreSlot.channel = project.score.source === 'site-library' ? 'asset' : (project.score.source === 'local-upload' ? 'local' : project.score.source);
    } else { scoreSlot.name = ''; scoreSlot.model_slug = null; scoreSlot.asset_id = null; scoreSlot.channel = 'asset'; }
    out.push(scoreSlot);
    out.push(existing['visual'] || { slot: 'visual', role: t('画面（本次导出）', 'Visual (this export)'), channel: 'asset', name: '', model_slug: null, asset_id: null, license: null });
    out.push(existing['llm-assistant'] || { slot: 'llm-assistant', role: t('LLM 可选助手（默认关闭）', 'Optional LLM assistant (off by default)'), channel: 'builtin', name: 'template', model_slug: null, asset_id: null, license: null });
    project.model_slots = out;
  }
  function loadDraft() {
    try {
      var raw = localStorage.getItem(LS_DRAFT);
      if (!raw) return null;
      var p = JSON.parse(raw);
      if (!p || p.schema !== 'midicn.studio.project/v1') return null;
      return p;
    } catch (e) { return null; }
  }
  var saveTimer = 0;
  function saveDraftNow() {
    if (!S.project) return;
    S.project.updated_at = nowIso();
    try { localStorage.setItem(LS_DRAFT, JSON.stringify(S.project)); } catch (e) {}
    if (dom.saveState) {
      try { dom.saveState.textContent = t('草稿已保存 · ', 'Saved · ') + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch (e) { dom.saveState.textContent = t('草稿已保存', 'Saved'); }
    }
  }
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveDraftNow, 250);
  }
  // ── local media persistence (IndexedDB) ──────────────────────────────────
  // localStorage only holds JSON; uploaded / generated audio and visual bytes live in
  // IndexedDB so a refresh does not silently turn a saved project into a silent or
  // locked one. All operations are queued to keep put/delete ordering deterministic.
  var mediaOpQueue = Promise.resolve();
  function queueMediaOp(fn) {
    mediaOpQueue = mediaOpQueue.then(fn).catch(function () {});
    return mediaOpQueue;
  }
  function mediaKey(kind, pid) { return 'media:' + (pid || 'default') + ':' + kind; }
  function openMediaDB() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error('IndexedDB unavailable')); return; }
      var req;
      try { req = indexedDB.open(MEDIA_DB, 1); } catch (e) { reject(e); return; }
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(MEDIA_STORE)) db.createObjectStore(MEDIA_STORE);
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('IndexedDB open failed')); };
      req.onblocked = function () { reject(new Error('IndexedDB blocked')); };
    });
  }
  function mediaPut(kind, pid, record) {
    return queueMediaOp(function () {
      return openMediaDB().then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx = db.transaction(MEDIA_STORE, 'readwrite');
          tx.objectStore(MEDIA_STORE).put(record, mediaKey(kind, pid));
          tx.oncomplete = function () { try { db.close(); } catch (e) {} resolve(); };
          tx.onerror = function () { try { db.close(); } catch (e) {} reject(tx.error || new Error('IndexedDB write failed')); };
          tx.onabort = function () { try { db.close(); } catch (e) {} reject(tx.error || new Error('IndexedDB write aborted')); };
        });
      });
    });
  }
  function mediaGet(kind, pid) {
    return openMediaDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(MEDIA_STORE, 'readonly');
        var req = tx.objectStore(MEDIA_STORE).get(mediaKey(kind, pid));
        req.onsuccess = function () { try { db.close(); } catch (e) {} resolve(req.result || null); };
        req.onerror = function () { try { db.close(); } catch (e) {} reject(req.error || new Error('IndexedDB read failed')); };
      });
    }).catch(function () { return null; });
  }
  function mediaDelete(kind, pid) {
    return queueMediaOp(function () {
      return openMediaDB().then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx = db.transaction(MEDIA_STORE, 'readwrite');
          tx.objectStore(MEDIA_STORE).delete(mediaKey(kind, pid));
          tx.oncomplete = function () { try { db.close(); } catch (e) {} resolve(); };
          tx.onerror = function () { try { db.close(); } catch (e) {} reject(tx.error || new Error('IndexedDB delete failed')); };
          tx.onabort = function () { try { db.close(); } catch (e) {} reject(tx.error || new Error('IndexedDB delete aborted')); };
        });
      });
    });
  }
  function mediaDeleteProject(pid) {
    if (!pid) return;
    mediaDelete('audio', pid);
    mediaDelete('visual', pid);
  }
  function persistLocalMedia(kind) {
    var p = S.project; if (!p || !p.id) return;
    if (kind === 'audio') {
      var a = S.local.audio;
      if (!a || !a.file || !p.score) return;
      if (['local-upload', 'byok', 'local-engine'].indexOf(p.score.source) < 0) return;
      var rec = { blob: a.file, name: (a.meta && a.meta.name) || p.score.local_name || 'audio', type: a.file.type || 'audio/mpeg', sha: a.sha || p.score.sha256 || null, source: p.score.source, at: nowIso() };
      mediaPut('audio', p.id, rec);
    } else if (kind === 'visual') {
      var v = S.local.visual;
      if (!v || !v.file || !p.visual) return;
      var vrec = { blob: v.file, name: (v.meta && v.meta.name) || p.visual.local_name || 'visual', type: v.file.type || (p.visual.kind === 'image' ? 'image/png' : 'video/mp4'), sha: v.sha || p.visual.sha256 || null, kind: p.visual.kind, at: nowIso() };
      mediaPut('visual', p.id, vrec);
    }
  }
  async function restoreLocalMediaForProject(p) {
    var restored = { audio: false, visual: false };
    if (!p || !p.id) return restored;
    if (p.score && ['local-upload', 'byok', 'local-engine'].indexOf(p.score.source) >= 0 && !S.local.audio) {
      var arec = await mediaGet('audio', p.id);
      if (arec && arec.blob && (!p.score.sha256 || !arec.sha || p.score.sha256 === arec.sha)) {
        var afile = new File([arec.blob], arec.name || p.score.local_name || 'audio', { type: arec.type || arec.blob.type || 'audio/mpeg' });
        var aurl = URL.createObjectURL(arec.blob);
        S.local.audio = { url: aurl, file: afile, sha: arec.sha || p.score.sha256 || null, source: p.score.source, meta: { name: afile.name, size: arec.blob.size, sha256: arec.sha || p.score.sha256 || null } };
        restored.audio = true;
      }
    }
    if (p.visual && p.visual.kind !== 'template' && p.visual.local_name && !p.visual.src && !S.local.visual) {
      var vrec = await mediaGet('visual', p.id);
      if (vrec && vrec.blob && (!p.visual.sha256 || !vrec.sha || p.visual.sha256 === vrec.sha)) {
        var vkind = p.visual.kind || vrec.kind || 'video';
        var vfile = new File([vrec.blob], vrec.name || p.visual.local_name || 'visual', { type: vrec.type || vrec.blob.type || (vkind === 'image' ? 'image/png' : 'video/mp4') });
        var vurl = URL.createObjectURL(vrec.blob);
        S.local.visual = { url: vurl, file: vfile, sha: vrec.sha || p.visual.sha256 || null, meta: { name: vfile.name, size: vrec.blob.size, sha256: vrec.sha || p.visual.sha256 || null, kind: vkind } };
        restored.visual = true;
      }
    }
    return restored;
  }
  function setBanner(text, kind, actions) {
    S.banners = [{ text: text, kind: kind || '', actions: actions || [] }];
    renderBanners();
  }
  function clearBanner() { S.banners = []; renderBanners(); }

  // ─────────────────────────── DOM skeleton ───────────────────────────
  var dom = {};
  function loadActiveTab() {
    try { var saved = sessionStorage.getItem(SESSION_TAB); if (saved && TAB_IDS.indexOf(saved) >= 0) return saved; } catch (e) {}
    return 'basic';
  }
  function saveActiveTab() { try { sessionStorage.setItem(SESSION_TAB, S.ui.tab); } catch (e) {} }
  function applyActiveTab() {
    if (!dom.cards) return;
    dom.cards.forEach(function (card) { card.hidden = card.dataset.tab !== S.ui.tab; });
    (dom.navBtns || []).forEach(function (btn) {
      var on = btn.dataset.tab === S.ui.tab;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.setAttribute('tabindex', on ? '0' : '-1');
    });
  }
  function setActiveTab(tab) {
    if (TAB_IDS.indexOf(tab) < 0) return;
    S.ui.tab = tab;
    saveActiveTab();
    applyActiveTab();
    if (dom.side) dom.side.scrollTop = 0;
    if (dom.root && window.innerWidth <= 1220 && dom.root.classList.contains('wb-engine-open')) toggleEnginePanel(false);
    if (typeof drawAt === 'function' && S.project) { try { drawAt(S.playback.t); } catch (e) {} }
  }
  function scoreAssetMissing(p) {
    if (!p || !p.score) return false;
    if (['local-upload', 'byok', 'local-engine'].indexOf(p.score.source) >= 0) return !(S.local.audio && S.local.audio.source === p.score.source);
    if (p.score.source === 'site-library') return !p.score.preview;
    return false;
  }
  function visualAssetMissing(p) {
    if (!p || !p.visual || p.visual.kind === 'template') return false;
    if (p.visual.src) return false;
    return !(S.local.visual && S.local.visual.meta && S.local.visual.meta.kind === p.visual.kind);
  }
  function updateSummary() {
    if (!dom.summary) return;
    var p = S.project;
    if (!p) { dom.summary.hidden = true; return; }
    dom.summary.hidden = false;
    dom.topTitle.textContent = p.name || t('未命名项目', 'Untitled project');
    var chips = [];
    function chip(text, cls) { return h('span', { class: 'wb-chip ' + (cls || ''), text: text }); }
    if (p.theme && p.theme.theme_id) chips.push(chip(themeTitleOf(p.theme) || p.theme.theme_id, 'accent'));
    else chips.push(chip(t('自定义主题', 'Custom topic'), ''));
    chips.push(chip(p.duration_s + t(' 秒', ' s'), ''));
    if (!p.score) chips.push(chip(t('配乐：未选择', 'Score: none'), 'muted'));
    else if (scoreAssetMissing(p)) chips.push(chip(t('配乐：需重新选择', 'Score: missing'), 'warn'));
    else {
      var sl = p.score.source === 'site-library' ? (p.score.model_name || t('现成素材', 'Open asset')) : (p.score.local_name || channelLabel(p.score.source));
      chips.push(chip(t('配乐：', 'Score: ') + sl, 'score'));
    }
    if (visualAssetMissing(p)) chips.push(chip(t('画面：需重新选择', 'Visual: missing'), 'warn'));
    else chips.push(chip(t('画面：', 'Visual: ') + visualLabel(p.visual), 'visual'));
    clear(dom.topChips);
    chips.forEach(function (c) { dom.topChips.appendChild(c); });
  }
  function renderStepNav() {
    if (!dom.nav || !S.project) return;
    var p = S.project;
    var errs = [];
    try { errs = validateForExport(p); } catch (e) { errs = [String((e && e.message) || e)]; }
    var counts = { basic: '', models: '', export: errs.length ? '!' : '✓', storyboard: String(p.shots.length), subtitles: String(p.subtitles.length) };
    Object.keys(counts).forEach(function (id) {
      var el = dom.navCounts && dom.navCounts[id]; if (!el) return;
      el.textContent = counts[id];
      el.className = 'wb-stepcount' + (id === 'export' ? (errs.length ? ' warn' : ' good') : '');
    });
    applyActiveTab();
  }
  function desktopMenu(label, items) {
    var pop = h('div', { class: 'wb-menu-pop', role: 'menu' });
    items.forEach(function (it) {
      if (it.sep) { pop.appendChild(h('div', { class: 'wb-menu-sep', role: 'separator' })); return; }
      if (it.href) {
        pop.appendChild(h('a', { class: 'wb-menu-item', role: 'menuitem', href: it.href, download: it.download || null, target: it.blank ? '_blank' : null, rel: it.blank ? 'noopener' : null, onclick: function () { closeDesktopMenus(); } }, h('span', { text: it.label }), it.hint ? h('kbd', { text: it.hint }) : null));
      } else {
        pop.appendChild(h('button', { class: 'wb-menu-item', type: 'button', role: 'menuitem', onclick: function () { closeDesktopMenus(); if (it.onclick) it.onclick(); } }, h('span', { text: it.label }), it.hint ? h('kbd', { text: it.hint }) : null));
      }
    });
    var det = h('details', { class: 'wb-menu', role: 'menubar' }, h('summary', { text: label }), pop);
    return det;
  }
  function closeDesktopMenus() {
    document.querySelectorAll('#wb-root details.wb-menu[open]').forEach(function (d) { d.removeAttribute('open'); });
  }
  function toggleEnginePanel(force) {
    var root = dom.root; if (!root) return;
    var wide = window.innerWidth > 1220;
    if (wide) {
      var collapsed = force === true ? false : force === false ? true : !root.classList.contains('wb-engine-collapsed');
      root.classList.toggle('wb-engine-collapsed', collapsed);
      S.engine.panelOpen = !collapsed;
      root.classList.remove('wb-engine-open');
    } else {
      var open = force == null ? !root.classList.contains('wb-engine-open') : !!force;
      root.classList.toggle('wb-engine-open', open);
      S.engine.panelOpen = open;
    }
    if (dom.engineToggle) dom.engineToggle.setAttribute('aria-expanded', S.engine.panelOpen ? 'true' : 'false');
  }
  function openEnginePanel(open) {
    if (open == null) open = true;
    if (window.innerWidth > 1220) toggleEnginePanel(open);
    else toggleEnginePanel(open);
  }
  function renderTimeline() {
    if (!dom.timeline || !S.project) return;
    clear(dom.timeline);
    var p = S.project;
    var total = Math.max(0.01, p.duration_s || 0);
    dom.tlShots = [];
    (p.shots || []).forEach(function (shot, i) {
      var start = Number(shot.start_s) || 0;
      var dur = Math.max(0.1, Number(shot.duration_s) || 0.1);
      var seg = h('button', {
        class: 'wb-tl-shot', type: 'button',
        style: 'flex:' + dur + ' 1 0%',
        dataset: { start: String(start), end: String(start + dur) },
        title: (shot.title || t('镜头 ', 'Shot ') + (i + 1)) + ' · ' + dur.toFixed(1) + ' s',
        onclick: function () { seekTo(start); }
      },
        h('span', { class: 'wb-tl-shot-no', text: String(i + 1).padStart(2, '0') }),
        h('span', { class: 'wb-tl-shot-title', text: shot.title || (t('镜头 ', 'Shot ') + (i + 1)) }),
        h('span', { class: 'wb-tl-shot-dur', text: dur.toFixed(1) + 's' })
      );
      dom.tlShots.push(seg);
      dom.timeline.appendChild(seg);
    });
    // Subtitle lane markers (updates live as subtitles change)
    var subs = p.subtitles || [];
    if (subs.length) {
      var lane = h('div', { class: 'wb-tl-lane', 'aria-hidden': 'true' });
      subs.slice(0, 80).forEach(function (sub) {
        var s = Math.max(0, Math.min(total, Number(sub.start_s) || 0));
        var e = Math.max(s + 0.1, Math.min(total, Number(sub.end_s) || s + 0.1));
        lane.appendChild(h('i', { style: 'left:' + (s / total * 100) + '%;width:' + Math.max(0.4, (e - s) / total * 100) + '%' }));
      });
      dom.timeline.appendChild(lane);
    }
    dom.tlPlayhead = h('div', { class: 'wb-tl-playhead', 'aria-hidden': 'true' });
    dom.timeline.appendChild(dom.tlPlayhead);
    updateTimeUI();
  }
  function mount() {
    var root = document.getElementById('wb-root');
    if (!root) return;
    dom.root = root;
    root.className = 'wb-app';
    clear(root);
    document.documentElement.classList.add('wb-desktop');
    document.body.classList.add('wb-desktop-body');
    loadEnginePrefs();
    loadJobHistory();
    S.engine.panelOpen = true;

    dom.banners = h('div', { id: 'wb-banners', class: 'wb-banners' });
    dom.topTitle = h('strong', { class: 'wb-top-name', id: 'wb-top-name' });
    dom.topChips = h('div', { class: 'wb-top-chips', id: 'wb-top-chips' });
    dom.saveState = h('span', { class: 'wb-save-state', id: 'wb-save-state', text: t('草稿自动保存在本机', 'Draft saved locally') });
    dom.importInput = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none', onchange: function () { if (this.files && this.files[0]) importProjectFile(this.files[0]); this.value = ''; } });
    dom.exportProv = function () {
      if (!S.project) return;
      downloadBlob(new Blob([JSON.stringify(buildProvenance(S.project, null), null, 2)], { type: 'application/json' }), safeName(S.project.name) + '.provenance.json');
    };
    dom.summary = h('div', { class: 'wb-topbar', id: 'wb-topbar', hidden: true },
      h('div', { class: 'wb-top-main' },
        h('span', { class: 'wb-top-kicker', text: t('当前项目', 'PROJECT') }),
        dom.topTitle, dom.saveState
      ),
      dom.topChips,
      h('div', { class: 'wb-quick-actions' },
        h('button', { class: 'wb-btn sm', type: 'button', text: t('新建', 'New'), title: t('新建空白项目', 'New blank project'), onclick: newBlank }),
        h('button', { class: 'wb-btn sm', type: 'button', text: t('保存', 'Save'), title: t('保存草稿（Ctrl/⌘+S）', 'Save draft (Ctrl/⌘+S)'), onclick: function () { saveDraftNow(); setBanner(t('草稿已保存到本机浏览器。', 'Draft saved in this browser.'), 'good'); } }),
        h('button', { class: 'wb-btn sm primary', type: 'button', text: t('导出成片', 'Export'), title: t('前往导出成片', 'Go to export'), onclick: function () { setActiveTab('export'); } })
      )
    );

    dom.nav = h('nav', { class: 'wb-stepnav', role: 'tablist', 'aria-label': t('制作步骤', 'Workbench steps'), 'aria-orientation': 'vertical' });
    dom.navBtns = []; dom.navCounts = {};
    // Plain-language 3-step flow first; fine-tuning tools are clearly optional below.
    var steps = [
      { id: 'basic', no: '1', label: t('选主题', 'Topic'), sub: t('主题或示例', 'Topic or demo'), title: t('第 1 步 · 选主题或示例', 'Step 1 · Pick a topic or demo'), primary: true },
      { id: 'models', no: '2', label: t('配乐画面', 'Score & visual'), sub: t('声音与画面', 'Sound & picture'), title: t('第 2 步 · 准备配乐与画面', 'Step 2 · Prepare score & visual'), primary: true },
      { id: 'export', no: '3', label: t('导出成片', 'Export'), sub: t('预览并导出', 'Preview & export'), title: t('第 3 步 · 预览并导出成片', 'Step 3 · Preview & export'), primary: true },
      { id: 'storyboard', no: '▦', label: t('分镜', 'Shots'), sub: t('可选微调', 'Optional'), title: t('精细调整 · 分镜与时长', 'Fine-tune · shots & timing'), primary: false },
      { id: 'subtitles', no: 'Aa', label: t('歌词字幕', 'Lyrics'), sub: t('可选微调', 'Optional'), title: t('精细调整 · 歌词与字幕', 'Fine-tune · lyrics & captions'), primary: false }
    ];
    steps.forEach(function (st, idx) {
      if (idx === 3) dom.nav.appendChild(h('div', { class: 'wb-nav-divider', text: t('可选调整', 'Optional') }));
      var count = h('i', { class: 'wb-stepcount' });
      dom.navCounts[st.id] = count;
      var btn = h('button', { class: 'wb-stepbtn' + (st.primary ? ' primary-step' : ' optional-step'), type: 'button', role: 'tab', 'aria-selected': 'false', 'data-tab': st.id, title: st.title, onclick: function () { setActiveTab(st.id); } },
        h('span', { class: 'wb-stepno', 'aria-hidden': 'true', text: st.no }),
        h('span', { class: 'wb-steplabel', text: st.label }),
        h('span', { class: 'wb-step-sub', text: st.sub }),
        count
      );
      dom.navBtns.push(btn);
      dom.nav.appendChild(btn);
    });
    dom.basic = h('section', { class: 'wb-card', id: 'wb-basic', dataset: { tab: 'basic' } });
    dom.storyboard = h('section', { class: 'wb-card', id: 'wb-storyboard', dataset: { tab: 'storyboard' } });
    dom.subtitles = h('section', { class: 'wb-card', id: 'wb-subtitles', dataset: { tab: 'subtitles' } });
    dom.models = h('section', { class: 'wb-card', id: 'wb-models', dataset: { tab: 'models' } });
    dom.export = h('section', { class: 'wb-card', id: 'wb-export', dataset: { tab: 'export' } });
    dom.cards = [dom.basic, dom.models, dom.export, dom.storyboard, dom.subtitles];
    dom.side = h('aside', { class: 'wb-side', 'aria-label': t('步骤编辑面板', 'Step editor panel') },
      h('div', { class: 'wb-cards' }, dom.basic, dom.storyboard, dom.subtitles, dom.models, dom.export));
    S.ui.tab = loadActiveTab();

    dom.canvas = h('canvas', { id: 'wb-canvas', 'aria-label': t('实时预览画布', 'Live preview canvas') });
    dom.playBtn = h('button', { class: 'wb-btn primary wb-play', type: 'button', id: 'wb-play', 'aria-label': t('播放 / 暂停', 'Play / pause'), text: '▶ ' + t('播放', 'Play') });
    dom.range = h('input', { type: 'range', id: 'wb-seek', min: 0, max: 15, step: 0.05, value: 0, 'aria-label': t('播放进度', 'Playback position') });
    dom.range.addEventListener('input', function () { seekTo(parseFloat(dom.range.value)); });
    dom.time = h('span', { class: 'wb-time', id: 'wb-time', text: '0:00.0 / 0:15.0' });
    dom.previewTitle = h('div', { class: 'wb-preview-title', id: 'wb-preview-title' });
    dom.previewNote = h('div', { class: 'wb-notes', id: 'wb-preview-note' });
    dom.previewMeta = h('div', { class: 'wb-preview-meta' }, dom.previewTitle, dom.previewNote);
    dom.timeline = h('div', { class: 'wb-timeline', id: 'wb-timeline', role: 'group', 'aria-label': t('片段时间轴', 'Clip timeline') });
    var mediaBox = h('div', { id: 'wb-media', class: 'wb-media-box', 'aria-hidden': 'true' });
    dom.mediaBox = mediaBox;
    var stage = h('div', { class: 'wb-preview-stage' },
      h('div', { class: 'wb-stage-head' },
        h('span', { class: 'wb-stage-label', text: t('成片预览', 'PREVIEW') }),
        h('span', { class: 'wb-stage-info', id: 'wb-stage-info', text: '1280×704 · 24 fps' })
      ),
      h('div', { class: 'wb-canvas-wrap' }, dom.canvas)
    );
    var transport = h('div', { class: 'wb-preview-bar' },
      h('button', { class: 'wb-transport-btn', type: 'button', title: t('回到开头', 'Go to start'), 'aria-label': t('回到开头', 'Go to start'), text: '⏮', onclick: function () { seekTo(0); } }),
      dom.playBtn,
      dom.range,
      dom.time
    );
    dom.mediaStatus = h('div', { class: 'wb-media-status', id: 'wb-media-status', role: 'status', 'aria-live': 'polite' });
    var timelineWrap = h('div', { class: 'wb-timeline-wrap' },
      h('div', { class: 'wb-timeline-head' }, h('span', { text: t('镜头时间轴', 'Timeline · shots') }), h('span', { class: 'wb-tiny', text: t('点击镜头跳转 · 空格播放/暂停', 'Click a shot to seek · Space to play/pause') })),
      dom.timeline
    );
    var previewCard = h('div', { class: 'wb-preview-card' }, stage, transport, dom.mediaStatus, timelineWrap, dom.previewMeta);
    dom.main = h('main', { class: 'wb-main', id: 'wb-main-stage' }, previewCard);

    dom.enginePanel = h('aside', { class: 'wb-engine', id: 'wb-engine-panel', 'aria-label': t('本地生成（引擎与生成）', 'Local generation (Engine & Generate)') });
    dom.workspace = h('div', { class: 'wb-workspace' }, dom.nav, dom.side, dom.main, dom.enginePanel);

    dom.enginePill = h('span', { class: 'wb-engine-pill', id: 'wb-engine-pill' });
    dom.statusJob = h('span', { class: 'wb-status-item wb-status-job', id: 'wb-status-job', hidden: true });
    var statusbar = h('footer', { class: 'wb-statusbar' },
      h('div', { class: 'wb-status-left' },
        dom.enginePill, dom.statusJob,
        h('span', { class: 'wb-status-item wb-status-muted', text: t('草稿与本地素材只保存在这台电脑的浏览器里', 'Drafts and local media stay in this browser') })
      ),
      h('div', { class: 'wb-status-right' },
        h('span', { class: 'wb-status-item wb-status-muted', text: t('不托管生成文件 · 本地引擎只在你自己的电脑上运行', 'No hosted generation — the engine runs on your computer') }),
        h('a', { href: '../deploy/', text: t('部署指导', 'Deploy') }),
        h('a', { href: '../license.html', text: t('许可', 'Licence') })
      )
    );

    dom.engineToggle = h('button', { class: 'wb-title-btn wb-engine-toggle', type: 'button', 'aria-controls': 'wb-engine-panel', 'aria-expanded': 'true', title: t('显示 / 隐藏本地生成面板', 'Toggle local generation panel'), onclick: function () { toggleEnginePanel(); } },
      h('span', { class: 'wb-dot', id: 'wb-title-engine-dot' }),
      h('span', { text: t('本地生成', 'Local generate') })
    );
    var menus = h('div', { class: 'wb-menus' },
      desktopMenu(t('文件', 'File'), [
        { label: t('新建空白项目', 'New blank project'), onclick: newBlank },
        { label: t('导入项目 JSON…', 'Import project JSON…'), onclick: function () { dom.importInput.click(); } },
        { label: t('导出项目 JSON', 'Export project JSON'), onclick: exportProjectFile },
        { label: t('导出 provenance.json', 'Export provenance.json'), onclick: function () { dom.exportProv(); } },
        { sep: true },
        { label: t('前往导出成片…', 'Go to export…'), onclick: function () { setActiveTab('export'); } }
      ]),
      desktopMenu(t('本地生成', 'Local generate'), [
        { label: t('检测本地引擎', 'Check local engine'), onclick: function () { checkEngine(true); } },
        { label: t('显示 / 隐藏本地生成面板', 'Toggle local generation panel'), hint: 'Ctrl/⌘ E', onclick: function () { toggleEnginePanel(); } },
        { sep: true },
        { label: t('下载本地 Runner（.py）', 'Download local Runner (.py)'), href: '../assets/studio/deploy/midicn-studio-runner.py', download: 'midicn-studio-runner.py' },
        { label: t('本地部署指导', 'Local deployment guide'), href: '../deploy/' },
        { label: t('模型许可', 'Model licences'), href: '../license.html' }
      ]),
      desktopMenu(t('站点', 'Site'), [
        { label: t('主题库', 'Theme library'), href: '../index.html' },
        { label: t('素材库', 'Asset library'), href: '../library.html' },
        { label: t('示范管线', 'Pipelines'), href: '../pipelines/' },
        { label: t('教程', 'Tutorials'), href: '../tutorials.html' },
        { sep: true },
        { label: t('AI 音乐知识站 ↗', 'AI music knowledge ↗'), href: 'https://ai.midicn.com/studio/', blank: true }
      ])
    );
    var betaText = t(
      '这是一项 Beta 测试版，仍在持续改进：功能、界面与兼容性可能变化，可能出现错误、中断或结果异常。请自行备份草稿并复核生成内容与模型许可，不要直接用于正式发布或商业交付。',
      'This is a Beta release under active development: features, interface and compatibility may change, and errors, interruptions or unexpected results may occur. Back up drafts and review outputs and model licences yourself; do not rely on it for formal release or commercial delivery without review.'
    );
    dom.titlebar = h('header', { class: 'wb-titlebar' },
      h('div', { class: 'wb-titlebar-row' },
        h('div', { class: 'wb-brand' },
          h('span', { class: 'wb-app-icon', 'aria-hidden': 'true', text: 'M' }),
          h('div', { class: 'wb-brand-text' }, h('b', { text: 'MIDICN Studio' }), h('small', { text: t('三步做一首 AI 音乐短片', '3 steps to a music video') })),
          h('span', { class: 'wb-beta-badge', title: t('Beta 测试版：仍在持续改进，可能存在功能或结果异常', 'Beta: still improving; features or outputs may be unstable'), text: t('Beta 测试版', 'Beta') })
        ),
        menus,
        h('div', { class: 'wb-title-actions' },
          dom.engineToggle,
          h('a', { class: 'wb-title-link', href: '../library.html', text: t('素材库 ↗', 'Library ↗') })
        )
      ),
      h('div', { class: 'wb-beta-notice', id: 'wb-beta-notice', role: 'note' },
        h('span', { class: 'wb-beta-tag', text: t('Beta 测试版', 'Beta') }),
        h('span', { class: 'wb-beta-text', text: betaText }),
        h('span', { class: 'wb-beta-links' },
          h('a', { href: '../license.html', text: t('许可与使用', 'Licence') }),
          h('a', { href: 'https://midicn.com/legal/data/disclaimer/', target: '_blank', rel: 'noopener noreferrer', text: t('免责声明', 'Disclaimer') }),
          h('a', { href: 'https://midicn.com/legal/data/terms/', target: '_blank', rel: 'noopener noreferrer', text: t('使用条款', 'Terms') })
        )
      )
    );

    var win = h('div', { class: 'wb-window' }, dom.titlebar, dom.summary, dom.banners, dom.workspace, statusbar);
    root.append(win, mediaBox, dom.importInput);
    dom.ctx = dom.canvas.getContext('2d');
    dom.playBtn.addEventListener('click', togglePlay);
    applyActiveTab();
    renderEnginePanel();
    updateEnginePill();
    document.addEventListener('click', function (ev) {
      if (!ev.target || !ev.target.closest || !ev.target.closest('#wb-root details.wb-menu')) closeDesktopMenus();
    });
    document.addEventListener('keydown', function (ev) {
      var tag = (ev.target && ev.target.tagName) || '';
      var typing = /^(INPUT|TEXTAREA|SELECT)$/.test(tag) || (ev.target && ev.target.isContentEditable);
      var interactive = typing || !!(ev.target && ev.target.closest && ev.target.closest('button, a, summary, label, [role="button"]'));
      if (ev.key === ' ' && !interactive && S.project && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        ev.preventDefault(); togglePlay(); return;
      }
      if ((ev.ctrlKey || ev.metaKey) && String(ev.key).toLowerCase() === 's') {
        ev.preventDefault(); if (S.project) { saveDraftNow(); setBanner(t('草稿已保存到本机浏览器。', 'Draft saved in this browser.'), 'good'); }
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && String(ev.key).toLowerCase() === 'e') {
        ev.preventDefault(); toggleEnginePanel(); return;
      }
      if (ev.key === 'Escape') {
        closeDesktopMenus();
        if (dom.root && dom.root.classList.contains('wb-engine-open') && window.innerWidth <= 1220) toggleEnginePanel(false);
      }
    });
    window.addEventListener('pagehide', function () { if (S.project) saveDraftNow(); });
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden' && S.project) saveDraftNow(); });
    document.addEventListener('midicn:lang', function (ev) {
      var nextLang = ev.detail === 'en' ? 'en' : 'zh';
      if (nextLang === LANG) return;
      // Save the draft and tell initProject to ignore the one-time URL query on reload,
      // so language switching never discards the project being edited.
      try { saveDraftNow(); sessionStorage.setItem(SESSION_SKIP_QUERY, '1'); } catch (e) {}
      location.reload();
    });
  }
  function renderBanners() {
    if (!dom.banners) return;
    clear(dom.banners);
    if (S.ui.error) {
      dom.banners.appendChild(h('div', { class: 'wb-banner bad', role: 'alert' }, h('span', { text: S.ui.error })));
    }
    S.banners.forEach(function (b) {
      var actions = h('div', { class: 'wb-banner-actions' }, (b.actions || []).map(function (a) {
        return h('button', { class: 'wb-btn sm', type: 'button', text: a.label, onclick: a.onclick });
      }));
      dom.banners.appendChild(h('div', { class: 'wb-banner ' + (b.kind || '') }, h('span', { text: b.text }), actions));
    });
  }

  // ─────────────────────────── basic section ───────────────────────────
  function renderBasic() {
    var p = S.project;
    clear(dom.basic);
    dom.basic.appendChild(h('div', { class: 'wb-card-h' }, h('h2', {}, h('span', { class: 'wb-step', text: '01' }), t('选主题或示例', 'Pick a topic or demo'))));
    var body = h('div', { class: 'wb-card-b' });

    // Short, plain-language map of the whole flow.
    body.appendChild(h('div', { class: 'wb-howto', 'aria-label': t('三步完成', 'Three steps') },
      h('div', { class: 'wb-howto-row' }, h('b', { text: '1' }), h('span', {}, h('strong', { text: t('选主题或示例', 'Pick a topic or demo') }), t(' 自动套用分镜、时长和配乐', ' auto-fills shots, timing and score'))),
      h('div', { class: 'wb-howto-row' }, h('b', { text: '2' }), h('span', {}, h('strong', { text: t('准备配乐与画面', 'Prepare score & visual') }), t(' 用现成素材，或本地 AI 生成', ' use ready assets or generate locally'))),
      h('div', { class: 'wb-howto-row' }, h('b', { text: '3' }), h('span', {}, h('strong', { text: t('预览并导出', 'Preview & export') }), t(' 试听满意后一键导出 MP4', ' preview, then export one MP4')))
    ));

    // One-click demo — the fastest way to understand the workbench.
    var demos = (S.data.demos && S.data.demos.projects) || [];
    var firstDemo = demos[0];
    if (firstDemo) {
      var currentIsDemo = p.id && firstDemo.id === p.id;
      body.appendChild(h('div', { class: 'wb-quickstart' },
        h('div', { class: 'wb-quickstart-text' },
          h('b', { text: t('第一次用？先打开一个示例', 'New here? Open a demo first') }),
          h('span', { class: 'wb-tiny', text: t('15 秒成片，配乐/画面/字幕都已配好，打开点播放就能看效果。', 'A 15 s project with score, visual and subtitles already filled — open it and press Play.') })
        ),
        h('button', { class: 'wb-btn primary', type: 'button', text: currentIsDemo ? t('重新载入示例', 'Reload demo') : t('打开示例看看', 'Open demo'), onclick: function () { openDemo(firstDemo.id); } })
      ));
    }

    // Published themes as visual two-column cards; all 220 live in the collapsed browser below.
    var allThemes = ((S.data.themes_index && S.data.themes_index.themes) || []).slice();
    var sorted = allThemes.slice().sort(function (a, b) {
      if (!!b.published - !!a.published) return (!!b.published - !!a.published);
      return String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
    });
    var pubThemes = sorted.filter(function (th) { return th.published; });
    var planThemes = sorted.filter(function (th) { return !th.published; });
    var cards = h('div', { class: 'wb-theme-cards' });
    pubThemes.forEach(function (th) {
      var active = !!(p.theme && p.theme.theme_id === th.id);
      cards.appendChild(h('button', {
        class: 'wb-theme-card' + (active ? ' on' : ''), type: 'button', 'aria-pressed': active ? 'true' : 'false',
        onclick: function () {
          if (active) { setBanner(t('这已经是当前主题；可直接点“下一步：准备配乐与画面”。', 'This is already the current topic; go to Next: score & visual.'), '', null); return; }
          onThemeChange(th.id);
        }
      },
        h('b', { text: themeTitleOf(th) || th.id }),
        h('span', { class: 'wb-theme-card-meta', text: (LANG === 'en' ? (th.category_name_en || th.category_name) : (th.category_name || '')) + ' · ' + th.id })
      ));
    });
    body.appendChild(h('div', { class: 'wb-field' },
      h('label', { text: t('挑一个已发布主题（自带可试听配乐与示范画面）', 'Pick a published topic (with preview score & demo visual)') }),
      cards,
      h('span', { class: 'wb-tiny', text: t('点击主题会重置当前项目的配乐、分镜与字幕；如果想保留已改内容，先导出项目 JSON。', 'Choosing a topic resets the current project’s score, shots and subtitles; export project JSON first if you want to keep edits.') })
    ));

    // Full topic browser (220 topics) — secondary, collapsed.
    var themeSel = h('select', { id: 'wb-theme-select', onchange: function () { onThemeChange(this.value); } });
    themeSel.appendChild(h('option', { value: '', text: t('— 自定义 / 空白项目 —', '— Custom / blank project —') }));
    function addThemeGroup(label, arr) {
      if (!arr.length) return null;
      var group = h('optgroup', { label: label });
      arr.forEach(function (th) {
        var text = (th.published ? '● ' : '○ ') + th.id + ' · ' + (themeTitleOf(th) || '') + ' · ' + (LANG === 'en' ? (th.category_name_en || th.category_name) : th.category_name) + (th.published ? t('（已发布）', ' (published)') : '');
        var opt = h('option', { value: th.id, text: text });
        opt.dataset.search = [th.id, th.title, th.title_en, th.category_name, th.category_name_en, th.category_slug].join(' ').toLowerCase();
        group.appendChild(opt);
      });
      themeSel.appendChild(group);
      return group;
    }
    addThemeGroup(t('● 已发布主题（', '● Published topics (') + pubThemes.length + t(' 个）', ')'), pubThemes);
    addThemeGroup(t('○ 规划主题（', '○ Planned topics (') + planThemes.length + t(' 个）', ')'), planThemes);
    if (!p.theme || !p.theme.theme_id) themeSel.value = '';
    else themeSel.value = p.theme.theme_id;
    var themeFilter = h('input', { type: 'search', id: 'wb-theme-filter', placeholder: t('搜索编号、标题或分类（如 4-01 / 民谣 / 儿歌）', 'Search id, title or category (e.g. 4-01 / folk)'), 'aria-label': t('筛选主题', 'Filter topics') });
    var themeMatch = h('span', { class: 'wb-tiny wb-theme-match' });
    themeFilter.addEventListener('input', function () {
      var q = this.value.trim().toLowerCase();
      var shown = 0;
      Array.prototype.forEach.call(themeSel.querySelectorAll('option'), function (opt) {
        if (!opt.value) return;
        var hit = !q || (opt.dataset.search || '').indexOf(q) >= 0;
        opt.hidden = !hit;
        if (hit) shown++;
      });
      Array.prototype.forEach.call(themeSel.querySelectorAll('optgroup'), function (group) {
        var any = Array.prototype.some.call(group.querySelectorAll('option'), function (opt) { return !opt.hidden; });
        group.hidden = !any; group.style.display = any ? '' : 'none';
      });
      themeMatch.textContent = !q ? '' : (shown ? t('匹配 ', '') + shown + t(' / ' + allThemes.length + ' 个主题', ' / ' + allThemes.length + ' topics') : t('没有匹配的主题；可清空筛选，或选择“自定义 / 空白项目”', 'No matching topics — clear the filter or choose “Custom / blank project”'));
    });
    body.appendChild(h('details', { class: 'wb-adv' },
      h('summary', { text: t('浏览全部 220 个主题（含规划中）', 'Browse all 220 topics (incl. planned)') }),
      h('div', { class: 'wb-adv-body' },
        h('div', { class: 'wb-field' }, h('label', { text: t('搜索并选择主题', 'Search & choose a topic') }), themeFilter, themeSel, h('span', { class: 'wb-tiny wb-theme-match-row' }, themeMatch))
      )
    ));

    // Everything technical is optional and tucked away.
    var nameInput = h('input', { type: 'text', value: p.name, maxlength: 120, onchange: function () { p.name = this.value.trim() || t('未命名项目', 'Untitled project'); this.value = p.name; scheduleSave(); updatePreviewMeta(); updateSummary(); } });
    var pipeSel = h('select', { id: 'wb-pipeline-select', onchange: function () { onPipelineChange(this.value); } });
    ((S.data.pipelines && S.data.pipelines.pipelines) || []).forEach(function (pl) {
      pipeSel.appendChild(h('option', { value: pl.id, text: pl.id + ' · ' + langField(pl, 'title', 'title_en') + ' · ' + pl.duration_s + 's / ' + pl.shot_count + t(' 镜', ' shots') + (pl.theme_id ? (' · ' + t('关联 ', 'for ') + pl.theme_id) : '') }));
    });
    pipeSel.appendChild(h('option', { value: 'blank', text: t('blank · 自由项目（无示范管线）', 'blank · free project (no demo pipeline)') }));
    pipeSel.value = p.pipeline_id || 'blank';
    var tplSel = h('select', { id: 'wb-template-select', onchange: function () { onTemplateChange(this.value); } });
    templates().forEach(function (tp) {
      tplSel.appendChild(h('option', { value: tp.id, text: tp.id + ' · ' + langField(tp, 'title', 'title_en') }));
    });
    if (p.template_id === 'custom') tplSel.appendChild(h('option', { value: 'custom', text: t('custom · 自定义分镜时长', 'custom · custom shot timing') }));
    tplSel.value = p.template_id;
    var demoSel = h('select', { id: 'wb-demo-select', onchange: function () { if (this.value) openDemo(this.value); } });
    demoSel.appendChild(h('option', { value: '', text: t('— 选择其他示例工程 —', '— Choose another demo project —') }));
    demos.forEach(function (d) {
      demoSel.appendChild(h('option', { value: d.id, text: d.id + ' · ' + d.name }));
    });
    demoSel.value = (p.id && p.id.indexOf('demo-') === 0) ? p.id : '';
    var importInput = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none', onchange: function () { if (this.files && this.files[0]) importProjectFile(this.files[0]); this.value = ''; } });
    body.appendChild(h('details', { class: 'wb-adv' },
      h('summary', { text: t('高级设置（项目名、管线、模板、其他示例、导入导出）', 'Advanced (name, pipeline, template, demos, import/export)') }),
      h('div', { class: 'wb-adv-body' },
        h('div', { class: 'wb-field' }, h('label', { text: t('项目名称（导出文件名用）', 'Project name (used in export filename)') }), nameInput),
        h('div', { class: 'wb-field' }, h('label', { text: t('示范管线（决定时长与分镜结构）', 'Demonstration pipeline (timing & shot structure)') }), pipeSel,
          h('span', { class: 'wb-tiny', text: t('换管线会按该管线重置分镜，保留当前主题；不会调用任何在线模型。', 'Changing the pipeline resets shots to its template while keeping the topic; no online model is called.') })),
        h('div', { class: 'wb-field' }, h('label', { text: t('分镜模板（每镜时长可稍后在“分镜”里微调）', 'Storyboard template (tweak shots later)') }), tplSel),
        h('div', { class: 'wb-field' }, h('label', { text: t('其他示例工程（15 秒 3 镜）', 'Other demo projects (15 s / 3 shots)') }), demoSel),
        h('div', { class: 'wb-inline' },
          h('button', { class: 'wb-btn', type: 'button', text: t('＋ 新建空白项目', '+ New blank project'), onclick: newBlank }),
          h('button', { class: 'wb-btn', type: 'button', text: t('导入项目 JSON', 'Import project JSON'), onclick: function () { importInput.click(); } }),
          h('button', { class: 'wb-btn', type: 'button', text: t('导出项目 JSON', 'Export project JSON'), onclick: exportProjectFile }),
          importInput
        ),
        h('p', { class: 'wb-tiny', text: t('草稿与本地素材保存在这台电脑的浏览器里，不上传云端；API Key 只在当前标签页会话中保存，不写入项目文件。', 'Drafts and local media stay in this browser; nothing is uploaded. API keys live only in this tab session and are never written into project files.') })
      )
    ));

    body.appendChild(h('div', { class: 'wb-next-row' },
      h('button', { class: 'wb-btn primary wb-next-btn', type: 'button', text: t('下一步：准备配乐与画面 →', 'Next: score & visual →'), onclick: function () { setActiveTab('models'); } }),
      h('span', { class: 'wb-tiny', text: t('分镜和字幕已自动生成，不用修改也能直接导出。', 'Shots and subtitles are already filled — you can export without editing them.') })
    ));
    dom.basic.appendChild(body);
  }

  function renderStoryboard() {
    var p = S.project;
    clear(dom.storyboard);
    dom.storyboard.appendChild(h('div', { class: 'wb-card-h' },
      h('h2', {}, h('span', { class: 'wb-step', text: '▦' }), t('分镜与时长（可选）', 'Shots & timing (optional)'), h('span', { class: 'wb-h-meta', text: p.shots.length + t(' 镜 · ', ' shots · ') + p.duration_s + ' s' })),
      h('button', { class: 'wb-btn sm', type: 'button', text: t('按模板重置', 'Reset to template'), onclick: function () {
        var tp = getTemplate(p.template_id === 'custom' ? 'shots-3x5' : p.template_id);
        stopPlayback(); applyTemplateKeepScenes(p, tp); fitSubtitles(p); scheduleSave(); renderAll();
        setBanner(t('已按模板重置分镜：', 'Storyboard reset to template: ') + tp.id + ' · ' + p.duration_s + ' s', 'good');
      } })
    ));
    var body = h('div', { class: 'wb-card-b' });
    body.appendChild(h('p', { class: 'wb-card-sub', text: t('默认分镜已经配好，不需要改也能直接导出。想微调每个镜头的时长、场景文字或转场，再改这里。', 'Default shots are ready — no edits needed to export. Adjust durations, scene text or transitions only if you want to fine-tune.') }));
    var list = h('div', { class: 'wb-list' });
    p.shots.forEach(function (shot, idx) {
      var durInput = h('input', { type: 'number', min: 1, max: 30, step: 0.5, value: shot.duration_s, 'aria-label': t('镜头时长（秒）', 'Shot duration (s)'), onchange: function () {
        shot.duration_s = Math.max(1, Math.min(30, Number(this.value) || 1));
        this.value = shot.duration_s;
        if (p.template_id !== 'custom') p.template_id = 'custom';
        recalcShots(p); fitSubtitles(p); scheduleSave(); renderAll();
      } });
      var titleInput = h('input', { type: 'text', value: shot.title || '', placeholder: t('镜头标题', 'Shot title'), onchange: function () { shot.title = this.value; scheduleSave(); } });
      var transSel = h('select', { class: 'wb-shot-transition', 'aria-label': t('转场', 'Transition'), onchange: function () { shot.transition = this.value; scheduleSave(); } },
        h('option', { value: 'cut', text: t('硬切', 'Cut'), selected: shot.transition !== 'fade' }),
        h('option', { value: 'fade', text: t('淡入', 'Fade'), selected: shot.transition === 'fade' })
      );
      var sceneInput = h('input', { type: 'text', value: shot.scene || '', placeholder: t('画面描述 / 场景（模板背景会显示）', 'Scene description (shown on template background)'), onchange: function () { shot.scene = this.value; scheduleSave(); drawAt(S.playback.t); } });
      var posSel = h('select', { 'aria-label': t('字幕位置', 'Subtitle position'), onchange: function () { shot.subtitle_position = this.value; scheduleSave(); } },
        h('option', { value: 'bottom', text: t('字幕靠下', 'Subtitles bottom'), selected: shot.subtitle_position === 'bottom' }),
        h('option', { value: 'center', text: t('字幕居中', 'Subtitles center'), selected: shot.subtitle_position === 'center' }),
        h('option', { value: 'top', text: t('字幕靠上', 'Subtitles top'), selected: shot.subtitle_position === 'top' })
      );
      list.appendChild(h('div', { class: 'wb-row' },
        h('div', { class: 'wb-row-head' }, h('span', { text: t('镜头 ', 'Shot ') + (idx + 1) + ' · ' + fmtTime(shot.start_s) + ' – ' + fmtTime(shot.start_s + shot.duration_s) }), h('span', { class: 'wb-mono', text: shot.duration_s + 's' })),
        h('div', { class: 'wb-shot-grid' },
          h('label', { class: 'wb-mini wb-f-title' }, h('span', { text: t('镜头标题', 'Shot title') }), titleInput),
          h('label', { class: 'wb-mini wb-f-dur' }, h('span', { text: t('时长 s', 'Dur. s') }), durInput),
          h('label', { class: 'wb-mini wb-f-trans' }, h('span', { text: t('转场', 'Transition') }), transSel)
        ),
        h('div', { class: 'wb-shot-meta' },
          h('label', { class: 'wb-mini' }, h('span', { text: t('画面 / 场景', 'Scene') }), sceneInput),
          h('label', { class: 'wb-mini' }, h('span', { text: t('字幕位置', 'Subtitles') }), posSel)
        )
      ));
    });
    body.appendChild(list);
    dom.storyboard.appendChild(body);
    renderTimeline();
    renderStepNav();
  }

  function renderSubtitles() {
    var p = S.project;
    clear(dom.subtitles);
    dom.subtitles.appendChild(h('div', { class: 'wb-card-h' },
      h('h2', {}, h('span', { class: 'wb-step', text: 'Aa' }), t('歌词与字幕（可选）', 'Lyrics & captions (optional)'), h('span', { class: 'wb-h-meta', text: p.subtitles.length + t(' 条', ' lines') })),
      h('button', { class: 'wb-btn sm', type: 'button', text: t('＋ 添加字幕', '+ Add subtitle'), onclick: addSubtitle })
    ));
    var body = h('div', { class: 'wb-card-b' });
    body.appendChild(h('p', { class: 'wb-card-sub', text: t('默认字幕已按主题写好，不改也能导出。想改文案、时间或让歌词对齐，再编辑这里；不需要调用任何在线模型。', 'Default captions are already filled for the topic; no edits needed to export. Change text, timing or alignment here — no online model is needed.') }));
    var list = h('div', { class: 'wb-list' });
    if (!p.subtitles.length) list.appendChild(h('p', { class: 'wb-muted', text: t('还没有字幕，点击右上角添加。', 'No subtitles yet; add one from the top right.') }));
    p.subtitles.forEach(function (sub, idx) {
      var startI = h('input', { type: 'number', min: 0, max: 600, step: 0.1, value: sub.start_s, 'aria-label': t('字幕开始秒', 'Subtitle start s'), onchange: function () { sub.start_s = Math.max(0, Number(this.value) || 0); scheduleSave(); drawAt(S.playback.t); } });
      var endI = h('input', { type: 'number', min: 0, max: 600, step: 0.1, value: sub.end_s, 'aria-label': t('字幕结束秒', 'Subtitle end s'), onchange: function () { sub.end_s = Math.max(0, Number(this.value) || 0); scheduleSave(); drawAt(S.playback.t); } });
      var roleSel = h('select', { class: 'wb-sub-role', 'aria-label': t('字幕角色', 'Subtitle role'), onchange: function () { sub.role = this.value; scheduleSave(); drawAt(S.playback.t); } },
        h('option', { value: 'title', text: t('标题', 'Title'), selected: sub.role === 'title' }),
        h('option', { value: 'caption', text: t('说明', 'Caption'), selected: sub.role === 'caption' }),
        h('option', { value: 'lyric', text: t('歌词', 'Lyric'), selected: sub.role === 'lyric' }),
        h('option', { value: 'caption_en', text: t('英文', 'English'), selected: sub.role === 'caption_en' })
      );
      var posSel = h('select', { 'aria-label': t('字幕位置', 'Subtitle position'), onchange: function () { sub.position = this.value; scheduleSave(); drawAt(S.playback.t); } },
        h('option', { value: 'bottom', text: t('下', 'Bottom'), selected: (sub.position || 'bottom') === 'bottom' }),
        h('option', { value: 'center', text: t('中', 'Center'), selected: sub.position === 'center' }),
        h('option', { value: 'top', text: t('上', 'Top'), selected: sub.position === 'top' })
      );
      var txt = h('textarea', { rows: 2, placeholder: t('字幕文本（支持换行，自动折行）', 'Subtitle text (newlines, auto-wrap)'), onchange: function () { sub.text = this.value; scheduleSave(); drawAt(S.playback.t); } });
      txt.value = sub.text || '';
      list.appendChild(h('div', { class: 'wb-row wb-sub-row' },
        h('div', { class: 'wb-sub-top' },
          h('label', { class: 'wb-timefield' }, h('span', { text: t('开始', 'Start') }), startI),
          h('label', { class: 'wb-timefield' }, h('span', { text: t('结束', 'End') }), endI),
          roleSel, posSel
        ),
        txt,
        h('div', { class: 'wb-inline' }, h('button', { class: 'wb-btn sm danger wb-sub-del', type: 'button', text: t('删除此条', 'Delete'), onclick: function () { p.subtitles.splice(idx, 1); scheduleSave(); renderSubtitles(); renderExport(); drawAt(S.playback.t); } }))
      ));
    });
    body.appendChild(list);

    var styleGrid = h('div', { class: 'wb-grid3' });
    var st = p.subtitle_style;
    styleGrid.append(
      h('div', { class: 'wb-field' }, h('label', { text: t('字体', 'Font') }), h('select', { onchange: function () { st.font = this.value; scheduleSave(); drawAt(S.playback.t); } },
        ['Noto Serif SC', 'Noto Sans SC', 'system-ui'].map(function (f) { return h('option', { value: f, text: f, selected: st.font === f }); }))),
      h('div', { class: 'wb-field' }, h('label', { text: t('字号（基准 720p）', 'Font size (720p base)') }), h('input', { type: 'number', min: 16, max: 96, value: st.size, onchange: function () { st.size = Math.max(16, Math.min(96, Number(this.value) || 44)); this.value = st.size; scheduleSave(); drawAt(S.playback.t); } })),
      h('div', { class: 'wb-field' }, h('label', { text: t('全局位置', 'Default position') }), h('select', { onchange: function () { st.position = this.value; scheduleSave(); drawAt(S.playback.t); } },
        ['bottom', 'center', 'top'].map(function (v) { return h('option', { value: v, text: v, selected: st.position === v }); })))
    );
    // Optional LLM block
    var llmSlot = ensureLlmSlot(p);
    var llmBox = h('div', { class: 'wb-notes' });
    llmBox.appendChild(h('div', { class: 'wb-row-head' }, h('span', { text: t('可选增强 · LLM 字幕建议（默认关闭）', 'Optional · LLM subtitle suggestions (off by default)') }),
      h('label', { class: 'wb-inline', style: 'font-size:12px;font-weight:600;color:var(--wb-ink2)' },
        h('input', { type: 'checkbox', checked: S.llm.enabled, onchange: function () { S.llm.enabled = this.checked; if (this.checked) { llmSlot.channel = llmSlot.channel === 'builtin' ? 'api' : llmSlot.channel; } else { llmSlot.channel = 'builtin'; p.provenance.llm = null; } scheduleSave(); renderSubtitles(); } }),
        t('启用', 'Enable')
      )
    ));
    if (S.llm.enabled) {
      var llmBase = h('input', { type: 'text', value: S.llm.base_url || llmSlot.base_url || '', placeholder: 'https://api.openai.com/v1 或 http://127.0.0.1:11434/v1', onchange: function () { S.llm.base_url = this.value.trim().replace(/\/+$/, ''); llmSlot.base_url = S.llm.base_url; scheduleSave(); } });
      var llmModel = h('input', { type: 'text', value: S.llm.model || llmSlot.model || '', placeholder: t('模型名，如 gpt-4o-mini / qwen2.5', 'Model name e.g. gpt-4o-mini / qwen2.5'), onchange: function () { S.llm.model = this.value.trim(); llmSlot.model = S.llm.model; scheduleSave(); } });
      var llmKey = h('input', { type: 'password', value: S.apiKeys['llm-assistant'] || '', placeholder: t('API Key（仅本标签页会话保存）', 'API key (this tab session only)'), autocomplete: 'off', onchange: function () { S.apiKeys['llm-assistant'] = this.value; try { sessionStorage.setItem(SESSION_PREFIX + 'llm-assistant', this.value); } catch (e) {} } });
      llmBox.appendChild(h('div', { class: 'wb-grid3', style: 'margin-top:8px' },
        h('div', { class: 'wb-field' }, h('label', { text: 'Base URL' }), llmBase),
        h('div', { class: 'wb-field' }, h('label', { text: t('模型名', 'Model') }), llmModel),
        h('div', { class: 'wb-field' }, h('label', { text: 'API Key' }), llmKey)
      ));
      var promptInput = h('textarea', { rows: 2, placeholder: t('可选：补充你想扩写的方向（留空则按主题与现有字幕生成 4 句短字幕）', 'Optional: extra direction (empty = 4 short lines from topic and current subtitles)'), onchange: function () { S.llm.prompt_text = this.value; } });
      promptInput.value = S.llm.prompt_text || '';
      llmBox.appendChild(h('div', { class: 'wb-field', style: 'margin-top:8px' }, h('label', { text: t('扩写要求（可选）', 'Expansion brief (optional)') }), promptInput));
      var llmStatus = h('div', { class: 'wb-status-text ' + (S.llm.statusKind || ''), text: S.llm.status || t('点击按钮才会发起请求；不采纳时 provenance 记录 template。', 'Nothing is sent until you click; if not adopted, provenance records template.') });
      var suggestArea = h('textarea', { rows: 4, placeholder: t('LLM 建议会显示在这里，可编辑后采纳', 'LLM suggestions appear here; edit before adopting'), onchange: function () { S.llm.suggestion = this.value; } });
      suggestArea.value = S.llm.suggestion || '';
      llmBox.appendChild(h('div', { class: 'wb-inline', style: 'margin-top:8px' },
        h('button', { class: 'wb-btn sm primary', type: 'button', disabled: S.llm.busy, text: S.llm.busy ? t('请求中…', 'Requesting…') : '✨ ' + t('生成字幕建议', 'Suggest subtitles'), onclick: runLlmSuggestion }),
        h('button', { class: 'wb-btn sm', type: 'button', text: t('采纳为字幕', 'Adopt as subtitles'), onclick: adoptLlmSuggestion }),
        h('button', { class: 'wb-btn sm', type: 'button', text: t('不采纳，保留模板', 'Keep template'), onclick: rejectLlmSuggestion })
      ));
      llmBox.appendChild(llmStatus);
      llmBox.appendChild(suggestArea);
    }
    body.appendChild(h('details', { class: 'wb-adv' },
      h('summary', { text: t('字幕样式与 LLM 助手（进阶，可选）', 'Caption style & LLM assistant (advanced, optional)') }),
      h('div', { class: 'wb-adv-body' }, styleGrid, llmBox)
    ));
    dom.subtitles.appendChild(body);
    renderStepNav();
  }

  function addSubtitle() {
    var p = S.project;
    var last = p.subtitles[p.subtitles.length - 1];
    var start = last ? Math.min(p.duration_s - 0.5, last.end_s + 0.2) : 0.3;
    start = Math.max(0, start);
    p.subtitles.push({ start_s: +start.toFixed(1), end_s: +Math.min(p.duration_s, Math.max(start + 0.3, start + 2)).toFixed(1), text: '', role: 'caption', position: 'bottom' });
    scheduleSave(); renderSubtitles(); renderExport(); drawAt(S.playback.t);
  }

  // ─────────────────────────── model slots & channels ───────────────────────────
  function choiceCards(cur, setter, options) {
    return h('div', { class: 'wb-choice-grid' }, options.map(function (o) {
      var on = cur === o.id;
      return h('button', { class: 'wb-choice-btn' + (on ? ' on' : '') + (o.wide ? ' wide' : ''), type: 'button', 'aria-pressed': on ? 'true' : 'false', onclick: function () { if (!on) setter(o.id); } },
        h('b', { text: o.label }),
        h('span', { class: 'wb-choice-desc', text: o.desc || '' })
      );
    }));
  }
  function scoreSummaryTitle(p) {
    if (!p.score) return '';
    if (p.score.source === 'site-library') {
      var a = assetById(p.score.asset_id);
      return (a && a.title) || p.score.model_name || t('现成素材', 'Open asset');
    }
    return p.score.local_name || p.score.model_name || channelLabel(p.score.source);
  }
  function visualSummaryText(p) {
    var v = p.visual || { kind: 'template' };
    if (v.kind === 'template') return t('按主题自动生成渐变背景，无需外部素材。', 'Themed gradient background — no external asset needed.');
    if (v.kind === 'image') return t('全片静态图片背景', 'Static image background for the whole video');
    if (v.origin === 'local-engine') return t('本地引擎生成的视频镜头', 'Video shot generated by your local engine');
    if (v.src) return t('站点 MV 的 15 秒静音预告，自动循环', '15 s muted site MV teaser, loops automatically');
    return t('本地上传的视频', 'Locally uploaded video');
  }
  function renderModelSlots() {
    var p = S.project;
    clear(dom.models);
    dom.models.appendChild(h('div', { class: 'wb-card-h' },
      h('h2', {}, h('span', { class: 'wb-step', text: '02' }), t('配乐与画面', 'Score & visual')),
      h('p', { class: 'wb-card-sub', text: t('先准备声音和画面。两种都准备好后，就能到下一步试听并导出。', 'Prepare the sound and picture here. Once both are ready, go to the next step to preview and export.') })
    ));
    var body = h('div', { class: 'wb-card-b' });

    // ── score card
    var scoreCard = h('div', { class: 'wb-slot-card' });
    var scoreReady = !!p.score && !scoreAssetMissing(p);
    var scorePillCls = scoreReady ? 'good' : p.score ? 'warn' : 'muted';
    var scorePillText = scoreReady ? t('已准备好', 'Ready') : p.score ? t('需要重新选择', 'Needs file') : t('待选择', 'Not chosen');
    scoreCard.appendChild(h('div', { class: 'wb-slot-head' },
      h('div', { class: 'wb-slot-title' }, h('span', { class: 'wb-slot-ico', text: '♪' }), h('b', { text: t('配乐', 'Score') })),
      h('span', { class: 'wb-pill ' + scorePillCls, text: scorePillText })
    ));
    var scoreChannel = p.score ? (p.score.source === 'site-library' ? 'asset' : p.score.source === 'local-upload' ? 'upload' : p.score.source) : 'asset';
    var scoreSub = '';
    if (!p.score) scoreSub = t('还没有配乐；不选也可以导出，但视频会没有声音。', 'No score yet; you can still export, but the video will be silent.');
    else if (p.score.source === 'site-library') {
      var scoreAsset = assetById(p.score.asset_id);
      scoreSub = (p.score.license && p.score.license.name ? p.score.license.name + ' · ' : '') + (p.score.is_preview_excerpt ? t('25 秒站点预览片段，超出会自动循环', '25 s site preview excerpt, loops when longer') : (scoreAsset && scoreAsset.total ? scoreAsset.total + t(' 分', ' pts') : ''));
    } else {
      scoreSub = channelLabel(p.score.source) + (p.score.local_name ? ' · ' + p.score.local_name : '');
    }
    scoreCard.appendChild(h('div', { class: 'wb-slot-summary' + (scoreReady ? ' ready' : p.score ? ' warn' : '') },
      h('b', { text: p.score ? scoreSummaryTitle(p) : t('还没有配乐', 'No score yet') }),
      h('span', { class: 'wb-tiny', text: scoreSub })
    ));
    scoreCard.appendChild(choiceCards(scoreChannel, setScoreChannel, [
      { id: 'asset', label: t('从素材库选', 'From library'), desc: t('现成开放配乐，直接试听', 'Open ready tracks, instantly playable') },
      { id: 'local-engine', label: t('本地 AI 生成', 'Local AI generate'), desc: t('用自己电脑上的模型生成', 'Generate on your own computer') },
      { id: 'upload', label: t('上传音频文件', 'Upload audio'), desc: t('已有 MP3 / WAV / M4A', 'Your own MP3 / WAV / M4A') },
      { id: 'byok', label: t('第三方 API', 'Third-party API'), desc: t('进阶：连接外部音乐服务', 'Advanced: external music service') }
    ]));

    var scoreConfig = h('div', { class: 'wb-slot-config' });
    if (scoreChannel === 'asset') {
      var selA = h('select', { id: 'wb-score-asset', onchange: function () {
        if (!this.value) { clearScoreSelection(); return; }
        var a = assetById(this.value);
        if (a) { if (a.release_status !== 'open') { setBanner(t('该素材尚未通过复核，已锁定，不能加入导出。', 'This asset is still pending review and locked from export.'), 'warn'); renderModelSlots(); return; } setScoreFromAsset(a); }
      } });
      selA.appendChild(h('option', { value: '', text: t('— 不选择配乐（静音导出）—', '— No score (silent export) —') }));
      openAssets().forEach(function (a) {
        var label = a.theme_id + ' · ' + (a.title || '') + ' · ' + a.model_name;
        selA.appendChild(h('option', { value: a.asset_id, text: label }));
      });
      if (p.score && p.score.source === 'site-library') selA.value = p.score.asset_id;
      scoreConfig.appendChild(h('div', { class: 'wb-field' }, h('label', { text: t('选择一首现成配乐', 'Choose a ready score') }), selA));
      if (p.score && p.score.source === 'site-library') {
        scoreConfig.appendChild(h('div', { class: 'wb-tiny wb-break', text: (p.score.license && p.score.license.name ? p.score.license.name + ' · ' : '') + (p.score.is_preview_excerpt ? t('25 秒预览片段（不是完整歌曲）；项目更长时会自动循环播放。', '25 s preview excerpt (not the full song); loops automatically when the project is longer.') : '') }));
      } else {
        scoreConfig.appendChild(h('div', { class: 'wb-tiny', text: t('也可以直接去“本地 AI 生成”或“上传音频文件”。', 'You can also use Local AI generate or Upload audio.') }));
      }
    } else if (scoreChannel === 'upload') {
      var scoreFile = h('input', { type: 'file', accept: 'audio/*', onchange: function () { if (this.files && this.files[0]) attachLocalScore(this.files[0], 'local-upload'); this.value = ''; } });
      scoreConfig.appendChild(h('div', { class: 'wb-field' }, h('label', { text: t('选择本机音频文件（不会上传到网站）', 'Choose an audio file (never uploaded)') }), scoreFile));
      if (S.local.audio) scoreConfig.appendChild(h('div', { class: 'wb-tiny wb-break', text: '✓ ' + S.local.audio.meta.name + ' · ' + fmtBytes(S.local.audio.meta.size) + ' · SHA-256 ' + (S.local.audio.meta.sha256 || '').slice(0, 16) + '…' }));
      else scoreConfig.appendChild(h('div', { class: 'wb-tiny', text: p.score && p.score.local_name ? t('找不到上次的本地音频“' + p.score.local_name + '”，请重新选择文件。', 'Could not find the previous local audio “' + p.score.local_name + '” — choose the file again.') : t('还没有选择音频文件；导出前需要选择。', 'No audio file chosen yet; required before export.') }));
    } else if (scoreChannel === 'local-engine') {
      var engOnline = S.engine.status === 'online';
      var engReady = engOnline && S.engine.info && S.engine.info.comfyui && S.engine.info.comfyui.ok;
      scoreConfig.appendChild(h('div', { class: 'wb-eng-callout' },
        h('div', { class: 'wb-inline' },
          h('i', { class: 'wb-dot ' + (engReady ? 'good' : S.engine.status === 'checking' ? 'checking' : 'bad') }),
          h('b', { text: engineStatusLabel() }),
          h('span', { class: 'wb-tiny', text: engineGpuLabel() || '' })
        ),
        h('p', { class: 'wb-tiny', text: engReady
          ? t('本地引擎已连接。打开右侧“本地生成”，选好模型和描述后点“生成配乐”，完成后会自动填入这里。', 'Local engine connected. Open “Local generate” on the right, pick a model and prompt, then click Generate score — the result fills in here automatically.')
          : t('本地引擎还没启动。先在电脑上按指导启动 Runner，再回来点“重新检测”。', 'The local engine is not running yet. Start the Runner on your computer following the guide, then click Re-check.') }),
        h('div', { class: 'wb-inline' },
          h('button', { class: 'wb-btn sm primary', type: 'button', text: t('打开本地生成面板', 'Open Local generate'), onclick: function () { openEnginePanel(true); S.engine.kind = 'music'; saveEnginePrefs(); renderEnginePanel(); } }),
          h('button', { class: 'wb-btn sm', type: 'button', disabled: S.engine.status === 'checking', text: S.engine.status === 'checking' ? t('检测中…', 'Checking…') : t('重新检测', 'Re-check'), onclick: function () { checkEngine(true); } }),
          h('a', { class: 'wb-btn sm', href: '../deploy/', text: t('安装 Runner ↗', 'Install Runner ↗') })
        )
      ));
      if (S.local.audio) scoreConfig.appendChild(h('div', { class: 'wb-tiny wb-break', text: '✓ ' + S.local.audio.meta.name + ' · ' + fmtBytes(S.local.audio.meta.size) + ' · SHA-256 ' + (S.local.audio.meta.sha256 || '').slice(0, 16) + '…' }));
      else scoreConfig.appendChild(h('div', { class: 'wb-tiny', text: p.score && p.score.local_name ? t('尚未取回上次生成的音频“' + p.score.local_name + '”。可在右侧“最近生成”里重新填入，或重新生成。', 'The previously generated audio “' + p.score.local_name + '” is not loaded. Re-apply it from Recent generations or generate again.') : t('还没有本地生成的音频；生成后会自动填入。', 'No local generated audio yet; it will be filled in automatically.') }));
      var uploadGenLocal = h('input', { type: 'file', accept: 'audio/*', onchange: function () { if (this.files && this.files[0]) attachLocalScore(this.files[0], 'local-engine'); this.value = ''; } });
      scoreConfig.appendChild(h('details', { class: 'wb-adv' }, h('summary', { text: t('更多：手动上传本地音频', 'More: upload local audio manually') }),
        h('div', { class: 'wb-adv-body' }, h('div', { class: 'wb-field' }, h('label', { text: t('上传本地引擎生成的音频', 'Upload audio exported by your local engine') }), uploadGenLocal))
      ));
    } else {
      // byok: per-channel endpoint/model, connection test + upload generated result
      var cfg = p._cfg || (p._cfg = {});
      var cfgKey = 'byok';
      var baseDefault = 'https://api.example.com/v1';
      var phBase = cfg[cfgKey + '_base'] || (cfg.score_base || '') || baseDefault;
      var baseInput = h('input', { type: 'text', value: phBase, placeholder: baseDefault, onchange: function () { cfg[cfgKey + '_base'] = this.value.trim().replace(/\/+$/, ''); persistCfg(p); } });
      var modelInput = h('input', { type: 'text', value: cfg[cfgKey + '_model'] || cfg.score_model || '', placeholder: t('服务商里的模型标识', 'Model id at your provider'), onchange: function () { cfg[cfgKey + '_model'] = this.value.trim(); if (p.score && p.score.source === 'byok' && !S.local.audio) p.score.model_name = cfg[cfgKey + '_model'] || t('第三方 API 模型', 'Third-party API model'); persistCfg(p); } });
      var keyInput = h('input', { type: 'password', value: S.apiKeys['score-api'] || '', placeholder: 'API Key', autocomplete: 'off', onchange: function () { S.apiKeys['score-api'] = this.value; try { sessionStorage.setItem(SESSION_PREFIX + 'score-api', this.value); } catch (e) {} } });
      scoreConfig.appendChild(h('div', { class: 'wb-grid3' },
        h('div', { class: 'wb-field' }, h('label', { text: 'Base URL' }), baseInput),
        h('div', { class: 'wb-field' }, h('label', { text: t('模型名', 'Model') }), modelInput),
        h('div', { class: 'wb-field' }, h('label', { text: 'API Key / Token' }), keyInput)
      ));
      var statusEl = h('div', { class: 'wb-status-text', text: (S.apiStatus['score'] || {}).text || '' });
      if ((S.apiStatus['score'] || {}).kind) statusEl.classList.add(S.apiStatus['score'].kind);
      scoreConfig.appendChild(h('div', { class: 'wb-inline' },
        h('button', { class: 'wb-btn sm', type: 'button', text: t('测试连接', 'Test connection'), onclick: function () { testConnection('score', scoreChannel, baseInput.value.trim(), S.apiKeys['score-api'] || '', statusEl); } }),
        h('span', { class: 'wb-tiny', text: t('浏览器直连需服务商允许 CORS；本站不代收费用。生成的文件请在下方上传。', 'Direct browser calls need CORS; we do not bill you. Upload the generated file below.') })
      ));
      scoreConfig.appendChild(statusEl);
      var uploadGen = h('input', { type: 'file', accept: 'audio/*', onchange: function () { if (this.files && this.files[0]) attachLocalScore(this.files[0], scoreChannel); this.value = ''; } });
      scoreConfig.appendChild(h('div', { class: 'wb-field' }, h('label', { text: t('上传该通道生成的音频（用于浏览器导出）', 'Upload audio produced by this channel (for export)') }), uploadGen));
      if (S.local.audio) scoreConfig.appendChild(h('div', { class: 'wb-tiny wb-break', text: '✓ ' + S.local.audio.meta.name + ' · ' + fmtBytes(S.local.audio.meta.size) }));
      else scoreConfig.appendChild(h('div', { class: 'wb-tiny', text: p.score && p.score.local_name ? t('找不到上次的本地音频“' + p.score.local_name + '”，请重新选择文件。', 'Could not find the previous local audio “' + p.score.local_name + '” — choose it again.') : t('还没有上传音频文件；导出前需要上传。', 'No audio uploaded yet; required before export.') }));
    }
    scoreCard.appendChild(scoreConfig);
    body.appendChild(scoreCard);

    // ── visual card
    var visCard = h('div', { class: 'wb-slot-card' });
    var vchannel = visualChannelOf(p);
    var visReady = !visualAssetMissing(p);
    visCard.appendChild(h('div', { class: 'wb-slot-head' },
      h('div', { class: 'wb-slot-title' }, h('span', { class: 'wb-slot-ico', text: '▣' }), h('b', { text: t('画面', 'Visual') })),
      h('span', { class: 'wb-pill ' + (visReady ? 'good' : 'warn'), text: visReady ? t('已准备好', 'Ready') : t('需要重新选择', 'Needs file') })
    ));
    visCard.appendChild(h('div', { class: 'wb-slot-summary' + (visReady ? ' ready' : ' warn') },
      h('b', { text: visualLabel(p.visual) }),
      h('span', { class: 'wb-tiny', text: visualSummaryText(p) })
    ));
    visCard.appendChild(choiceCards(vchannel, setVisualChannel, [
      { id: 'video-site', label: t('站点 MV 预告', 'Site MV teaser'), desc: t('现成 15 秒静音画面', 'Ready 15 s muted clip') },
      { id: 'video-generate', label: t('本地 AI 生成视频', 'Local AI generate video'), desc: t('用本地模型生成镜头', 'Generate a shot locally') },
      { id: 'video-upload', label: t('上传视频', 'Upload video'), desc: t('MP4 / WebM', 'MP4 / WebM') },
      { id: 'image-upload', label: t('上传图片', 'Upload image'), desc: t('作为全片静态背景', 'Static background') },
      { id: 'template', label: t('使用主题模板背景', 'Use themed template background'), desc: t('不用选素材，按主题自动生成', 'No asset needed; auto-generated from topic'), wide: true }
    ]));
    var visConfig = h('div', { class: 'wb-slot-config' });
    if (vchannel === 'video-site') {
      var mvSel = h('select', { id: 'wb-visual-mv', onchange: function () { var m = openMvs().find(function (x) { return x.theme_id === this.value; }.bind(this)); if (m) { stopPlayback(); clearLocalVisualOnly(); p.visual = { kind: 'video', src: m.preview, muted: true, loop: true, fit: 'cover', local_name: null, sha256: null }; updateVisualSlot(); scheduleSave(); renderModelSlots(); renderExport(); syncPreviewMedia(); drawAt(S.playback.t); updatePreviewMeta(); updateSummary(); } } });
      mvSel.appendChild(h('option', { value: '', text: t('— 选择一支开放 MV 的预告 —', '— Choose an open MV teaser —') }));
      openMvs().forEach(function (m) { mvSel.appendChild(h('option', { value: m.theme_id, text: m.theme_id + ' · ' + m.title })); });
      if (p.visual && p.visual.src) mvSel.value = ((S.data.mvs.mvs.find(function (m) { return m.preview === p.visual.src; }) || {}).theme_id) || '';
      visConfig.appendChild(h('div', { class: 'wb-field' }, h('label', { text: t('选择一支现成画面', 'Choose a ready visual') }), mvSel));
      visConfig.appendChild(h('div', { class: 'wb-tiny', text: t('15 秒静音循环画面，不会使用 MV 原声；声音由上面的配乐提供。', '15 s muted loop; the MV’s own audio is not used — sound comes from the score above.') }));
    } else if (vchannel === 'video-generate') {
      var vgReady = S.engine.status === 'online' && S.engine.info && S.engine.info.comfyui && S.engine.info.comfyui.ok;
      visConfig.appendChild(h('div', { class: 'wb-eng-callout' },
        h('div', { class: 'wb-inline' },
          h('i', { class: 'wb-dot ' + (vgReady ? 'good' : S.engine.status === 'checking' ? 'checking' : 'bad') }),
          h('b', { text: engineStatusLabel() }),
          h('span', { class: 'wb-tiny', text: engineGpuLabel() || '' })
        ),
        h('p', { class: 'wb-tiny', text: vgReady
          ? t('本地引擎已连接。打开右侧“本地生成”，切到“生成视频”并点击生成，完成后自动填入这里。', 'Local engine connected. Open “Local generate” on the right, switch to Generate video and run it — the clip fills in here.')
          : t('本地引擎还没启动。启动 Runner 后回来点“重新检测”，也可以先用“站点 MV 预告”或上传视频。', 'The local engine is not running yet. Start the Runner and click Re-check, or use Site MV teaser / Upload video for now.') }),
        h('div', { class: 'wb-inline' },
          h('button', { class: 'wb-btn sm primary', type: 'button', text: t('打开本地生成面板', 'Open Local generate'), onclick: function () { openEnginePanel(true); S.engine.kind = 'video'; var list = engineModelsOf('video'); if (list.length) S.engine.model = list[0].slug; saveEnginePrefs(); renderEnginePanel(); } }),
          h('button', { class: 'wb-btn sm', type: 'button', text: t('重新检测', 'Re-check'), onclick: function () { checkEngine(true); } })
        )
      ));
      if (S.local.visual && S.local.visual.meta.kind === 'video') visConfig.appendChild(h('div', { class: 'wb-tiny wb-break', text: '✓ ' + S.local.visual.meta.name + ' · ' + fmtBytes(S.local.visual.meta.size) + ' · ' + (p.visual && p.visual.model_name ? p.visual.model_name : '') }));
      else visConfig.appendChild(h('div', { class: 'wb-tiny', text: p.visual && p.visual.local_name ? t('尚未取回上次生成的视频“' + p.visual.local_name + '”。可在右侧“最近生成”里重新填入，或重新生成。', 'The previously generated video “' + p.visual.local_name + '” is not loaded. Re-apply it from Recent generations or generate again.') : t('还没有生成视频；生成后会自动填入。', 'No generated video yet; it will be filled in automatically.') }));
    } else if (vchannel === 'video-upload') {
      visConfig.appendChild(h('div', { class: 'wb-field' }, h('label', { text: t('选择本机视频文件（不会上传到网站）', 'Choose a local video (never uploaded)') }), h('input', { type: 'file', accept: 'video/*', onchange: function () { if (this.files && this.files[0]) attachLocalVisual(this.files[0], 'video'); this.value = ''; } })));
      if (S.local.visual && S.local.visual.meta.kind === 'video') visConfig.appendChild(h('div', { class: 'wb-tiny wb-break', text: '✓ ' + S.local.visual.meta.name + ' · ' + fmtBytes(S.local.visual.meta.size) }));
      else visConfig.appendChild(h('div', { class: 'wb-tiny', text: p.visual && p.visual.local_name ? t('找不到上次的本地视频“' + p.visual.local_name + '”，请重新选择文件。', 'Could not find the previous local video “' + p.visual.local_name + '” — choose it again.') : t('还没有选择视频文件；导出前需要选择。', 'No video file chosen yet; required before export.') }));
    } else if (vchannel === 'image-upload') {
      visConfig.appendChild(h('div', { class: 'wb-field' }, h('label', { text: t('选择本机图片（用作全片背景，不会上传）', 'Choose a local image (full background, never uploaded)') }), h('input', { type: 'file', accept: 'image/*', onchange: function () { if (this.files && this.files[0]) attachLocalVisual(this.files[0], 'image'); this.value = ''; } })));
      if (S.local.visual && S.local.visual.meta.kind === 'image') visConfig.appendChild(h('div', { class: 'wb-tiny wb-break', text: '✓ ' + S.local.visual.meta.name + ' · ' + fmtBytes(S.local.visual.meta.size) }));
      else visConfig.appendChild(h('div', { class: 'wb-tiny', text: p.visual && p.visual.local_name ? t('找不到上次的本地图片“' + p.visual.local_name + '”，请重新选择文件。', 'Could not find the previous local image “' + p.visual.local_name + '” — choose it again.') : t('还没有选择图片文件；导出前需要选择。', 'No image file chosen yet; required before export.') }));
    } else {
      visConfig.appendChild(h('div', { class: 'wb-tiny', text: t('模板背景会按主题自动生成渐变色和镜头文字，不用准备素材，适合从零开始。', 'The template background generates a themed gradient and shot text automatically — no asset needed.') }));
    }
    visCard.appendChild(visConfig);
    body.appendChild(visCard);

    // ── pipeline model list (full names, collapsed by default)
    var pipe = getPipeline(p.pipeline_id);
    var list = h('div', { class: 'wb-model-list' });
    var ms = (pipe && pipe.model_slots) || [];
    if (!ms.length) list.appendChild(h('p', { class: 'wb-muted', text: t('自由项目：当前只使用配乐与画面；可随时选择一条示范管线套用其方法。', 'Free project: only score and visual are used; choose a demo pipeline anytime to follow a method.') }));
    ms.forEach(function (slot) {
      var pending = slot.model_slug === 'ace-music-v1-flash';
      list.appendChild(h('div', { class: 'wb-model-item' },
        h('b', { text: slot.name }),
        h('span', { class: 'wb-pill ' + (pending ? 'warn' : ''), text: pending ? 'pending_review' : (slot.kind === 'music' ? t('音乐模型', 'music model') : slot.kind === 'visual' ? t('画面模型', 'visual model') : t('制作端工具', 'production tool')) }),
        h('small', { text: slot.role || '' }),
        h('div', { class: 'wb-model-lic', text: (slot.license || '') + (slot.note ? ' · ' + slot.note : '') })
      ));
    });
    body.appendChild(h('details', { class: 'wb-adv' },
      h('summary', { text: t('查看这条管线用到的 AI 模型（完整名称与许可）', 'See the AI models in this pipeline (full names & licences)') }),
      h('div', { class: 'wb-adv-body' }, list)
    ));

    body.appendChild(h('div', { class: 'wb-next-row' },
      h('button', { class: 'wb-btn primary wb-next-btn', type: 'button', text: t('下一步：预览并导出 →', 'Next: preview & export →'), onclick: function () { setActiveTab('export'); } }),
      h('span', { class: 'wb-tiny', text: scoreReady && visReady
        ? t('配乐和画面都准备好了，可以试听并导出成片。', 'Score and visual are ready — preview and export your video.')
        : t('也可以直接去导出；未选配乐会静音，缺失的本地画面会阻止导出。', 'You can still go to export; a missing score is silent, and a missing local visual blocks export.') })
    ));
    dom.models.appendChild(body);
  }
  function persistCfg(p) { p._cfg = p._cfg || {}; scheduleSave(); }
  function scoreChannelOf(p) {
    return p && p.score ? (p.score.source === 'site-library' ? 'asset' : p.score.source === 'local-upload' ? 'upload' : p.score.source) : 'asset';
  }
  function visualChannelOf(p) {
    var v = p && p.visual ? p.visual : { kind: 'template' };
    if (v.origin === 'local-engine') return 'video-generate';
    if (v.kind === 'video' && v.src && !String(v.src).startsWith('blob:')) return 'video-site';
    if (v.kind === 'image') return 'image-upload';
    if (v.kind === 'video') return 'video-upload';
    return 'template';
  }
  function themeBestAsset(tid) {
    var th = themeById(tid);
    var slug = th && (th.public_best_pick || th.best_pick);
    return (slug && assetById(tid + '__' + slug)) || openAssets().find(function (x) { return x.theme_id === tid; }) || null;
  }
  function scoreLabelForChannel(p, channel) {
    if (channel === 'byok') return (p._cfg && (p._cfg.byok_model || p._cfg.score_model)) || '';
    if (channel === 'local-engine') return (p._cfg && (p._cfg.local_model || p._cfg.score_model)) || '';
    return '';
  }
  function freshScoreForChannel(p, channel) {
    var prev = p.score || {};
    return {
      source: channel, release_status: channel === 'byok' ? 'byok' : 'local', asset_id: null,
      model_slug: null, model_name: scoreLabelForChannel(p, channel) || (channel === 'byok' ? t('第三方 API 模型', 'Third-party API model') : channel === 'local-engine' ? t('本地引擎模型', 'Local engine model') : t('本机上传音频', 'Local uploaded audio')),
      preview: null, sha256: null, license: null, local_name: null,
      start_s: 0, trim_duration_s: null, volume: prev.volume != null ? prev.volume : 1, is_preview_excerpt: false
    };
  }
  function clearLocalAudioOnly() {
    S.audioSeq++;
    if (S.local.audio && S.local.audio.url) { try { URL.revokeObjectURL(S.local.audio.url); } catch (e) {} }
    S.local.audio = null;
    var P = S.playback;
    if (P.audio) { try { P.audio.pause(); } catch (e) {} P.audio = null; P.audioKey = null; }
    P.audioState = ''; P.audioDuration = 0; P.audioError = '';
    if (S.project && S.project.id) mediaDelete('audio', S.project.id);
  }
  function clearLocalVisualOnly() {
    S.visualSeq++;
    if (S.local.visual && S.local.visual.url) { try { URL.revokeObjectURL(S.local.visual.url); } catch (e) {} }
    S.local.visual = null;
    var P = S.playback;
    if (P.video) { try { P.video.pause(); } catch (e) {} try { P.video.removeAttribute('src'); P.video.load(); } catch (e) {} try { P.video.remove(); } catch (e) {} P.video = null; P.videoKey = null; }
    P.image = null; P.imageKey = null; P.videoError = '';
    if (S.project && S.project.id) mediaDelete('visual', S.project.id);
  }
  function afterScoreChange() {
    var p = S.project;
    syncModelSlots(p); scheduleSave(); renderModelSlots(); renderExport(); syncPreviewMedia(); drawAt(S.playback.t); updatePreviewMeta(); updateSummary(); renderStepNav();
  }
  function afterVisualChange() {
    var p = S.project;
    updateVisualSlot(); syncModelSlots(p); scheduleSave(); renderModelSlots(); renderExport(); syncPreviewMedia(); drawAt(S.playback.t); updatePreviewMeta(); updateSummary(); renderStepNav();
  }
  function clearScoreSelection() {
    var p = S.project; if (!p || !p.score) return;
    stopPlayback(); clearLocalAudioOnly(); p.score = null;
    afterScoreChange(); clearBanner();
  }
  function setScoreChannel(channel) {
    var p = S.project; if (!p) return;
    if (scoreChannelOf(p) === channel) return;
    stopPlayback(); clearLocalAudioOnly(); delete S.apiStatus['score'];
    if (channel === 'asset') {
      var self = p.theme && p.theme.theme_id ? themeBestAsset(p.theme.theme_id) : null;
      p.score = self ? scoreFromAsset(self) : null;
    } else if (channel === 'upload' || channel === 'byok' || channel === 'local-engine') {
      p.score = freshScoreForChannel(p, channel === 'upload' ? 'local-upload' : channel);
    }
    afterScoreChange();
    if (channel === 'asset') clearBanner();
    else if (channel === 'local-engine') {
      S.engine.kind = 'music'; saveEnginePrefs(); renderEnginePanel(); openEnginePanel(true);
      setBanner(t('已选择“本地 AI 生成”：在右侧“本地生成”里生成配乐，会自动填入这里。', 'Local AI generate selected: generate a score in “Local generate” on the right and it fills in here.'), '', null);
    }
    else setBanner(t('已切换到“', 'Switched to “') + channelLabel(channel === 'upload' ? 'local-upload' : channel) + t('”；切换方式会清空上一首音频，请重新上传或连接。', '”; switching methods clears the previous audio — upload or connect again.'), '', null);
  }
  function setScoreFromAsset(asset) {
    var p = S.project;
    stopPlayback(); clearLocalAudioOnly(); delete S.apiStatus['score'];
    p.score = scoreFromAsset(asset);
    afterScoreChange(); clearBanner();
  }
  function attachLocalScore(file, source) {
    var p = S.project; if (!p) return;
    stopPlayback();
    S.audioSeq++;
    var seq = S.audioSeq;
    if (S.local.audio && S.local.audio.url) { try { URL.revokeObjectURL(S.local.audio.url); } catch (e) {} }
    S.local.audio = null;
    var P = S.playback;
    if (P.audio) { try { P.audio.pause(); } catch (e) {} P.audio = null; P.audioKey = null; }
    var url = URL.createObjectURL(file);
    file.arrayBuffer().then(function (buf) {
      return sha256Hex(buf).then(function (sha) {
        if (S.project !== p || seq !== S.audioSeq) { try { URL.revokeObjectURL(url); } catch (e) {} return; }
        sha = sha || null;
        var next = freshScoreForChannel(p, source);
        var cfgModel = scoreLabelForChannel(p, source);
        next.model_name = cfgModel || file.name;
        next.local_name = file.name; next.sha256 = sha; next.asset_id = null; next.model_slug = null; next.license = null; next.preview = null;
        S.local.audio = { url: url, file: file, sha: sha, source: source, meta: { name: file.name, size: file.size, sha256: sha } };
        p.score = next;
        persistLocalMedia('audio');
        afterScoreChange(); clearBanner();
      });
    }).catch(function (err) {
      try { URL.revokeObjectURL(url); } catch (e) {}
      if (S.project === p && seq === S.audioSeq) setBanner(t('读取音频文件失败：', 'Failed to read audio file: ') + ((err && err.message) || String(err)), 'bad', null);
    });
  }
  function setVisualChannel(channel) {
    var p = S.project; if (!p) return;
    if (visualChannelOf(p) === channel) return;
    stopPlayback(); clearLocalVisualOnly();
    if (channel === 'template') { p.visual = { kind: 'template', src: null, muted: true, loop: false, fit: 'cover', local_name: null, sha256: null }; }
    else if (channel === 'video-site') {
      var curTid = p.theme && p.theme.theme_id;
      var m = (curTid ? openMvs().find(function (x) { return x.theme_id === curTid; }) : null) || openMvs()[0];
      p.visual = m ? { kind: 'video', src: m.preview, muted: true, loop: true, fit: 'cover', local_name: null, sha256: null } : { kind: 'template', src: null, muted: true, loop: false, fit: 'cover', local_name: null, sha256: null };
    } else if (channel === 'video-upload' || channel === 'image-upload') {
      p.visual = { kind: channel === 'video-upload' ? 'video' : 'image', src: null, muted: true, loop: true, fit: 'cover', local_name: null, sha256: null };
    } else if (channel === 'video-generate') {
      p.visual = { kind: 'video', src: null, muted: true, loop: true, fit: 'cover', local_name: null, sha256: null, origin: 'local-engine' };
      S.engine.kind = 'video';
      var vModels = engineModelsOf('video');
      if (vModels.length) S.engine.model = vModels[0].slug;
      saveEnginePrefs(); renderEnginePanel();
      openEnginePanel(true);
    }
    afterVisualChange();
  }
  function updateVisualSlot() {
    var p = S.project; var slot = p.model_slots.find(function (s) { return s.slot === 'visual'; });
    if (!slot) return;
    var v = p.visual || { kind: 'template' };
    var name = t('模板背景', 'Template background');
    if (v.kind === 'image') name = v.local_name ? t('本地上传图片：', 'Local image: ') + v.local_name : t('本地上传图片', 'Local image');
    else if (v.origin === 'local-engine') name = v.local_name ? t('本地生成视频：', 'Generated video: ') + v.local_name : t('本地生成视频（等待生成）', 'Generated video (awaiting generation)');
    else if (v.kind === 'video') {
      if (v.src) {
        var mv = ((S.data.mvs && S.data.mvs.mvs) || []).find(function (m) { return m.preview === v.src; });
        name = t('站点 MV 预告：', 'Site MV teaser: ') + (mv ? mv.theme_id : '');
      } else name = v.local_name ? t('本地上传视频：', 'Local video: ') + v.local_name : t('本地上传视频', 'Local video');
    }
    slot.name = name; slot.channel = 'asset';
  }
  function attachLocalVisual(file, kind) {
    var p = S.project; if (!p) return;
    stopPlayback();
    S.visualSeq++;
    var seq = S.visualSeq;
    if (S.local.visual && S.local.visual.url) { try { URL.revokeObjectURL(S.local.visual.url); } catch (e) {} }
    S.local.visual = null;
    var P = S.playback;
    if (P.video) { try { P.video.pause(); } catch (e) {} try { P.video.removeAttribute('src'); P.video.load(); } catch (e) {} try { P.video.remove(); } catch (e) {} P.video = null; P.videoKey = null; }
    P.image = null; P.imageKey = null;
    var url = URL.createObjectURL(file);
    file.arrayBuffer().then(function (buf) {
      return sha256Hex(buf).then(function (sha) {
        if (S.project !== p || seq !== S.visualSeq) { try { URL.revokeObjectURL(url); } catch (e) {} return; }
        sha = sha || null;
        S.local.visual = { url: url, file: file, sha: sha, meta: { name: file.name, size: file.size, sha256: sha, kind: kind } };
        p.visual = { kind: kind, src: null, muted: true, loop: kind === 'video', fit: 'cover', local_name: file.name, sha256: sha };
        S.playback.t = 0;
        persistLocalMedia('visual');
        afterVisualChange(); clearBanner();
      });
    }).catch(function (err) {
      try { URL.revokeObjectURL(url); } catch (e) {}
      if (S.project === p && seq === S.visualSeq) setBanner(t('读取画面文件失败：', 'Failed to read visual file: ') + ((err && err.message) || String(err)), 'bad', null);
    });
  }
  async function testConnection(slotId, channel, baseUrl, key, statusEl) {
    var url = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!url) { statusEl.textContent = t('请先填写端点地址。', 'Enter an endpoint first.'); return; }
    statusEl.className = 'wb-status-text';
    statusEl.textContent = t('正在测试连接…', 'Testing connection…');
    var targets = channel === 'byok' ? [url + '/models'] : [url + '/health', url + '/system_stats', url + '/v1/models'];
    var err = '';
    for (var i = 0; i < targets.length; i++) {
      var controller = new AbortController();
      var timer = setTimeout(function (ctrl) { return function () { ctrl.abort(); }; }(controller), 6000);
      try {
        var headers = {};
        if (key) headers['Authorization'] = 'Bearer ' + key;
        var r = await fetch(targets[i], { method: 'GET', headers: headers, signal: controller.signal, mode: 'cors' });
        clearTimeout(timer);
        if (r.ok || r.status < 500) {
          statusEl.className = 'wb-status-text good';
          statusEl.textContent = t('连接成功（HTTP ' + r.status + '）：', 'Connected (HTTP ' + r.status + '): ') + targets[i] + (channel === 'byok' ? t('。浏览器直连可用；生成结果请上传音频。', '. Browser access works; upload the generated audio.') : t('。引擎在线；可在右侧“本地生成”面板直接提交生成任务。', '. Engine is reachable; submit generation jobs from the Local generate panel.'));
          S.apiStatus[slotId] = { kind: 'good', text: statusEl.textContent }; return;
        }
        err = 'HTTP ' + r.status;
      } catch (e) { clearTimeout(timer); err = e && e.name === 'AbortError' ? t('超时', 'timeout') : (e && e.message) || String(e); }
    }
    statusEl.className = 'wb-status-text bad';
    statusEl.textContent = t('连接失败：', 'Connection failed: ') + err + t('。常见原因：本地服务未启动、HTTPS 页面访问 http://127.0.0.1 被浏览器当作混合内容拦截、或服务端未允许 CORS。可在 /deploy/ 查看本地部署与端口说明。', '. Common causes: local service not running, HTTPS page blocked from http://127.0.0.1 as mixed content, or CORS not allowed. See /deploy/ for local setup and ports.');
    S.apiStatus[slotId] = { kind: 'bad', text: statusEl.textContent };
  }

  // ─────────────────────────── local engine & direct generation ───────────────────────────
  function updateEnginePill() {
    var cls = S.engine.status === 'online' ? 'good' : S.engine.status === 'checking' ? 'checking' : S.engine.status === 'offline' ? 'bad' : '';
    if (dom.enginePill) {
      clear(dom.enginePill);
      dom.enginePill.appendChild(h('i', { class: 'wb-dot ' + cls }));
      dom.enginePill.appendChild(h('span', { text: engineStatusLabel() }));
    }
    var dot = document.getElementById('wb-title-engine-dot');
    if (dot) dot.className = 'wb-dot ' + cls;
    if (dom.engineToggle) dom.engineToggle.setAttribute('aria-expanded', S.engine.panelOpen ? 'true' : 'false');
  }
  function updateStatusJob() {
    if (!dom.statusJob) return;
    var job = S.engine.job;
    if (!job) { dom.statusJob.hidden = true; dom.statusJob.textContent = ''; return; }
    dom.statusJob.hidden = false;
    if (job.status === 'done') dom.statusJob.textContent = t('最近生成：', 'Last job: ') + (job.model_name || job.model) + ' · ' + t('完成', 'done');
    else if (job.status === 'error') dom.statusJob.textContent = t('生成失败：', 'Job failed: ') + (job.model_name || job.model);
    else dom.statusJob.textContent = t('生成中：', 'Generating: ') + (job.model_name || job.model) + ' · ' + (job.message || engineStatusLabel());
  }
  async function checkEngine(manual) {
    if (S.engine.status === 'checking') return;
    S.engine.url = engineBase();
    S.engine.status = 'checking'; S.engine.error = '';
    updateEnginePill(); renderEnginePanel();
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 5000);
    try {
      var r = await fetch(engineBase() + '/health?refresh=1', { method: 'GET', cache: 'no-store', signal: controller.signal, mode: 'cors' });
      clearTimeout(timer);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      var data = await r.json();
      if (!data || data.service !== 'midicn-studio-runner') throw new Error(t('端点不是 MIDICN Studio Runner', 'Endpoint is not MIDICN Studio Runner'));
      S.engine.status = 'online'; S.engine.info = data; S.engine.error = '';
      var models = engineModelsOf(S.engine.kind);
      if (models.length && !models.some(function (m) { return m.slug === S.engine.model; })) S.engine.model = models[0].slug;
    } catch (err) {
      clearTimeout(timer);
      S.engine.status = 'offline'; S.engine.info = null;
      S.engine.error = (err && err.name === 'AbortError') ? t('连接超时（5 秒）', 'Timed out after 5 s') : ((err && err.message) || String(err));
    }
    updateEnginePill(); renderEnginePanel(); updateStatusJob();
    if (manual) {
      if (S.engine.status === 'online') {
        var comfy = (S.engine.info && S.engine.info.comfyui) || {};
        if (comfy.ok) setBanner(t('本地引擎已连接：ComfyUI 在线', 'Local engine connected: ComfyUI online') + (engineGpuLabel() ? ' · ' + engineGpuLabel() : '') + t('，可直接在右侧生成配乐或视频。', '; generate music or video from the right panel.'), 'good');
        else setBanner(t('Runner 已连接，但 ComfyUI 尚未就绪：', 'Runner is connected, but ComfyUI is not ready: ') + (comfy.error || t('请先启动 ComfyUI', 'start ComfyUI first')), 'warn');
      } else {
        setBanner(t('尚未发现本地 Runner（', 'Local Runner not found (') + engineBase() + t('）。请先下载并运行 midicn-studio-runner.py，详见右侧说明或部署指导。', '). Download and run midicn-studio-runner.py first — see the panel or deploy guide.'), 'warn');
      }
    }
    if (S.ui.tab === 'models' && S.project) renderModelSlots();
  }
  function fillEnginePromptFromProject() {
    var p = S.project; if (!p) return;
    var e = S.engine;
    var title = themeTitleOf(p.theme) || p.name || t('未命名主题', 'Untitled topic');
    var scenes = (p.shots || []).map(function (s) { return s.scene || ''; }).filter(Boolean).slice(0, 4).join('；');
    if (e.kind === 'music') {
      var bits = [t('主题：', 'Topic: ') + title + '。'];
      if (p.theme && p.theme.category_name) bits.push(t('类型：', 'Genre: ') + p.theme.category_name + '。');
      if (p.theme && p.theme.bpm) bits.push('BPM ' + p.theme.bpm + '。');
      if (scenes) bits.push(t('画面与情绪：', 'Scenes & mood: ') + scenes + '。');
      bits.push(t('要求：结构完整、有记忆点、可直接作为 MV 配乐；风格与情绪贴合主题，人声清晰，混音干净。', 'Requirements: complete structure, memorable hook, ready as an MV score; match the topic mood, clear vocals, clean mix.'));
      e.prompt = bits.join('');
      var lines = (p.subtitles || []).filter(function (s) { return s && s.text && s.role !== 'title'; }).map(function (s) { return String(s.text).trim(); }).filter(Boolean);
      if (lines.length) e.lyrics = lines.join('\n');
      else if (!e.lyrics.trim()) e.lyrics = '[Verse 1]\n' + title + '\n\n[Chorus]\n' + title;
    } else {
      e.prompt = t('电影感镜头：', 'Cinematic shot: ') + title + '。' + (scenes ? scenes + '。' : '') + t('自然光影，克制的镜头运动，主体清晰，细节丰富，无文字、无字幕、无水印。', 'Natural lighting, restrained camera motion, clear subject, rich detail, no text, no subtitles, no watermark.');
    }
    saveEnginePrefs(); renderEnginePanel();
  }
  function engineJobStatusText(job) {
    if (job.status === 'queued') return t('排队中', 'Queued');
    if (job.status === 'running') return t('生成中', 'Running');
    if (job.status === 'done') return t('已完成', 'Done');
    if (job.status === 'error') return t('失败', 'Failed');
    return job.status || '—';
  }
  function engineJobCard(job) {
    if (!job) return h('div', { class: 'wb-eng-empty', text: t('还没有生成任务。选好模型、填好描述，点上方按钮即可生成。', 'No generation yet. Pick a model, describe what you want and click the button above.') });
    var pillCls = job.status === 'done' ? 'good' : job.status === 'error' ? 'bad' : 'accent';
    var card = h('div', { class: 'wb-job wb-job-' + (job.status || 'queued'), dataset: { engJob: '1' } });
    card.appendChild(h('div', { class: 'wb-job-head' },
      h('span', { class: 'wb-job-kind', text: job.kind === 'video' ? t('视频', 'VIDEO') : t('配乐', 'MUSIC') }),
      h('b', { class: 'wb-job-model', text: job.model_name || job.model || '' }),
      h('span', { class: 'wb-pill ' + pillCls, text: engineJobStatusText(job) })
    ));
    card.appendChild(h('div', { class: 'wb-job-msg', text: job.message || job.stage || '' }));
    card.appendChild(h('div', { class: 'wb-progress' }, h('i', { style: 'width:' + (job.status === 'done' ? 100 : job.status === 'error' ? 100 : Math.max(6, Math.round((Number(job.progress) || 0.05) * 100))) + '%' })));
    if (job.error) card.appendChild(h('div', { class: 'wb-job-error', text: String(job.error) }));
    if (job.status === 'done' && job.outputs && job.outputs.length) {
      var mediaHost = h('div', { class: 'wb-job-outputs' });
      job.outputs.forEach(function (out) {
        var src = engineUrl(out.url);
        if (out.kind === 'audio') {
          mediaHost.appendChild(h('audio', { controls: true, preload: 'metadata', src: src, style: 'width:100%' }));
        } else if (out.kind === 'video') {
          mediaHost.appendChild(h('video', { controls: true, preload: 'metadata', src: src, playsinline: true, style: 'width:100%;border-radius:8px;background:#000' }));
        } else if (out.kind === 'image') {
          mediaHost.appendChild(h('img', { src: src, alt: t('关键帧', 'Keyframe'), style: 'width:100%;border-radius:8px;display:block' }));
        }
        mediaHost.appendChild(h('div', { class: 'wb-job-file' },
          h('a', { href: src, download: out.filename, class: 'wb-btn sm', text: t('下载 ', 'Download ') + out.filename }),
          h('span', { class: 'wb-tiny wb-break', text: (out.kind === 'image' ? 'PNG' : out.kind === 'video' ? 'MP4' : 'Audio') + ' · ' + fmtBytes(out.bytes) + ' · SHA-256 ' + String(out.sha256 || '').slice(0, 12) + '…' })
        ));
      });
      card.appendChild(mediaHost);
      if (job.id && S.engine.appliedJobId !== job.id) {
        card.appendChild(h('button', { class: 'wb-btn sm primary', type: 'button', text: job.kind === 'video' ? t('填入画面', 'Use as visual') : t('填入配乐', 'Use as score'), onclick: function () { applyFinishedJob(job, false); } }));
      } else if (job.id) {
        card.appendChild(h('div', { class: 'wb-tiny good-text', text: '✓ ' + t('已填入当前工程', 'Applied to this project') }));
      }
    }
    return card;
  }
  function updateEngineJobUI() {
    if (dom.engJobHost) {
      clear(dom.engJobHost);
      dom.engJobHost.appendChild(engineJobCard(S.engine.job));
    }
    var btn = document.getElementById('wb-eng-generate');
    if (btn) {
      btn.disabled = S.engine.busy || S.engine.status !== 'online';
      btn.textContent = S.engine.busy ? t('生成中…', 'Generating…') : (S.engine.kind === 'video' ? t('生成视频并填入画面', 'Generate video → visual') : t('生成配乐并填入工程', 'Generate score → project'));
    }
    updateStatusJob();
  }
  function renderEnginePanel() {
    if (!dom.enginePanel) return;
    var e = S.engine;
    clear(dom.enginePanel);
    var online = e.status === 'online';
    var checking = e.status === 'checking';
    var head = h('div', { class: 'wb-engine-head' },
      h('div', { class: 'wb-engine-title' }, h('span', { class: 'wb-panel-kicker', text: t('本地生成 · 引擎与生成', 'LOCAL · ENGINE & GENERATE') }), h('h2', {}, t('本地生成', 'Local generate'))),
      h('div', { class: 'wb-engine-head-actions' },
        h('span', { class: 'wb-pill ' + (online ? 'good' : checking ? '' : 'warn'), text: engineStatusLabel() }),
        h('button', { class: 'wb-engine-close', type: 'button', title: t('收起面板', 'Close panel'), 'aria-label': t('收起本地生成面板', 'Close local generate panel'), text: '×', onclick: function () { toggleEnginePanel(false); } })
      )
    );
    dom.enginePanel.appendChild(head);

    var urlInput = h('input', { type: 'text', id: 'wb-engine-url', value: e.url, placeholder: 'http://127.0.0.1:7790', spellcheck: false, onchange: function () { S.engine.url = this.value.trim().replace(/\/+$/, '') || 'http://127.0.0.1:7790'; this.value = S.engine.url; saveEnginePrefs(); if (S.engine.status === 'online') { S.engine.status = 'idle'; updateEnginePill(); } } });
    var connBox = h('div', { class: 'wb-eng-connect' }, urlInput,
      h('button', { class: 'wb-btn sm' + (online ? '' : ' primary'), type: 'button', disabled: checking, text: checking ? t('检测中…', 'Checking…') : t('检测引擎', 'Check engine'), onclick: function () { checkEngine(true); } }));

    if (online) {
      var info = e.info || {};
      var comfy = info.comfyui || {};
      dom.enginePanel.appendChild(h('div', { class: 'wb-eng-online' },
        h('div', { class: 'wb-eng-online-row' },
          h('i', { class: 'wb-dot ' + (comfy.ok ? 'good' : 'bad') }),
          h('b', { text: comfy.ok ? t('可以生成（ComfyUI 已连接）', 'Ready (ComfyUI connected)') : t('ComfyUI 还没启动', 'ComfyUI offline') }),
          h('span', { class: 'wb-tiny', text: comfy.version ? 'v' + comfy.version : '' })
        ),
        engineGpuLabel() ? h('div', { class: 'wb-eng-gpu', text: 'GPU · ' + engineGpuLabel() }) : null,
        !comfy.ok ? h('div', { class: 'wb-eng-inline-warn', text: comfy.error || t('请先启动 ComfyUI（默认 http://127.0.0.1:8188）', 'Start ComfyUI first (default http://127.0.0.1:8188)') }) : null,
        h('details', { class: 'wb-adv' }, h('summary', { text: t('连接设置 · Runner ', 'Connection · Runner ') + (info.version || e.info.version || '') }), h('div', { class: 'wb-adv-body' }, connBox, h('div', { class: 'wb-tiny', text: t('输出目录：', 'Output folder: ') + (info.out_dir || '—') })))
      ));
    } else {
      var runnerFile = '../assets/studio/deploy/midicn-studio-runner.py';
      var cmd = 'python midicn-studio-runner.py';
      dom.enginePanel.appendChild(h('div', { class: 'wb-eng-offline' },
        h('div', { class: 'wb-eng-offline-title' }, h('b', { text: checking ? t('正在检测本地引擎…', 'Checking local engine…') : t('想用自己的电脑生成？', 'Want to generate on your computer?') })),
        h('p', { class: 'wb-tiny', text: t('先启动本地引擎（免费、不上传），下面三步完成：', 'Start the local engine first (free, nothing uploaded) — three steps:') }),
        e.error && !checking ? h('div', { class: 'wb-eng-inline-warn', text: t('没检测到本机 Runner（127.0.0.1:7790 没有响应）。', 'Local Runner not detected (127.0.0.1:7790 did not respond).'), title: String(e.error) }) : null,
        h('div', { class: 'wb-eng-steps' },
          h('div', { class: 'wb-eng-step' }, h('b', { text: '1' }), h('span', { text: t('打开 ComfyUI（默认 127.0.0.1:8188）', 'Open ComfyUI (default 127.0.0.1:8188)') })),
          h('div', { class: 'wb-eng-step' }, h('b', { text: '2' }), h('span', { text: t('下载 Runner，然后在终端运行：', 'Download the Runner, then run:') + ' ' + cmd })),
          h('div', { class: 'wb-eng-step' }, h('b', { text: '3' }), h('span', { text: t('回到这里点“重新检测”，即可在右边直接生成。', 'Click Re-check here, then generate right in this panel.') }))
        ),
        h('div', { class: 'wb-inline' },
          h('a', { class: 'wb-btn sm', href: runnerFile, download: 'midicn-studio-runner.py', text: t('下载 Runner（.py）', 'Download Runner (.py)') }),
          h('button', { class: 'wb-btn sm', type: 'button', id: 'wb-eng-copy-cmd', text: e.copied === 'cmd' ? t('已复制 ✓', 'Copied ✓') : t('复制启动命令', 'Copy command'), onclick: function () { copyText(cmd, function () { S.engine.copied = 'cmd'; renderEnginePanel(); setTimeout(function () { S.engine.copied = ''; }, 1600); }); } }),
          h('a', { class: 'wb-btn sm', href: '../deploy/', text: t('图文指导 ↗', 'Guide ↗') })
        ),
        h('details', { class: 'wb-adv' }, h('summary', { text: t('连接设置与检测（进阶）', 'Connection & check (advanced)') }),
          h('div', { class: 'wb-adv-body' }, connBox, h('p', { class: 'wb-tiny', text: t('Runner 只监听本机 127.0.0.1:7790，只与你的 ComfyUI 通信；生成文件保存在你的电脑上，不上传到本站。', 'Runner binds 127.0.0.1:7790 only and talks only to your ComfyUI; generated files stay on your computer.') }))
        )
      ));
    }

    // kind tabs
    var kindTabs = h('div', { class: 'wb-eng-tabs', role: 'tablist', 'aria-label': t('生成类型', 'Generation type') });
    [{ id: 'music', label: t('配乐生成', 'Music') }, { id: 'video', label: t('视频镜头', 'Video') }].forEach(function (k) {
      kindTabs.appendChild(h('button', { class: 'wb-tab' + (e.kind === k.id ? ' on' : ''), type: 'button', role: 'tab', 'aria-selected': e.kind === k.id ? 'true' : 'false', text: k.label, onclick: function () {
        if (S.engine.kind === k.id) return;
        S.engine.kind = k.id;
        var list = engineModelsOf(k.id);
        if (list.length && !list.some(function (m) { return m.slug === S.engine.model; })) S.engine.model = list[0].slug;
        saveEnginePrefs(); renderEnginePanel();
      } }));
    });
    dom.enginePanel.appendChild(kindTabs);

    var models = engineModelsOf(e.kind);
    if (models.length && !models.some(function (m) { return m.slug === e.model; })) { e.model = models[0].slug; saveEnginePrefs(); }
    var model = engineModelBySlug(e.model) || models[0] || null;
    var form = h('div', { class: 'wb-eng-form' });

    var modelSel = h('select', { id: 'wb-eng-model', 'aria-label': t('模型', 'Model'), onchange: function () { S.engine.model = this.value; saveEnginePrefs(); renderEnginePanel(); } });
    models.forEach(function (m) { modelSel.appendChild(h('option', { value: m.slug, text: m.name, selected: m.slug === e.model })); });
    form.appendChild(h('div', { class: 'wb-field' }, h('label', { text: t('本地模型（ComfyUI）', 'Local model (ComfyUI)') }), modelSel));

    var fillBtn = h('button', { class: 'wb-btn sm', type: 'button', text: t('带入当前工程信息', 'Use current project'), title: t('用当前主题、画面与字幕预填描述', 'Prefill from current topic, scenes and subtitles'), onclick: fillEnginePromptFromProject });
    if (e.kind === 'music') {
      var promptArea = h('textarea', { id: 'wb-eng-prompt', rows: 3, placeholder: t('例如：夏夜校园的华语流行情歌，明亮木吉他与轻盈电子鼓，甜美女声，结构完整…', 'e.g. Sweet Mandarin pop love song with bright acoustic guitar and light electronic drums…') });
      promptArea.value = e.prompt || '';
      promptArea.addEventListener('input', function () { S.engine.prompt = this.value; });
      promptArea.addEventListener('change', saveEnginePrefs);
      form.appendChild(h('div', { class: 'wb-field' }, h('div', { class: 'wb-field-head' }, h('label', { text: t('风格与画面描述', 'Style & scene prompt') }), fillBtn), promptArea));

      var supportsLyrics = model ? model.supports_lyrics !== false : true;
      var lyricsArea = h('textarea', { id: 'wb-eng-lyrics', rows: 5, disabled: !supportsLyrics, placeholder: supportsLyrics ? t('[Verse 1]\n……\n\n[Chorus]\n……', '[Verse 1]\n…\n\n[Chorus]\n…') : t('该模型仅器乐，不接受歌词。', 'Instrumental-only model; lyrics are ignored.') });
      lyricsArea.value = e.lyrics || '';
      lyricsArea.addEventListener('input', function () { S.engine.lyrics = this.value; });
      lyricsArea.addEventListener('change', saveEnginePrefs);

      var durInput = h('input', { type: 'number', min: (model && model.duration_min) || 10, max: (model && model.duration_max) || 240, step: 1, value: e.duration, onchange: function () { S.engine.duration = Math.max(10, Math.min(240, Number(this.value) || 48)); this.value = S.engine.duration; saveEnginePrefs(); } });
      var bpmInput = h('input', { type: 'number', min: 30, max: 260, step: 1, value: e.bpm, onchange: function () { S.engine.bpm = Math.max(30, Math.min(260, Number(this.value) || 96)); this.value = S.engine.bpm; saveEnginePrefs(); } });
      var seedInput = h('input', { type: 'text', id: 'wb-eng-seed', value: e.seed, placeholder: t('留空随机', 'blank = random'), onchange: function () { S.engine.seed = this.value.trim(); saveEnginePrefs(); } });
      form.appendChild(h('details', { class: 'wb-adv' },
        h('summary', { text: t('更多参数（歌词、时长、BPM、种子）', 'More options (lyrics, duration, BPM, seed)') }),
        h('div', { class: 'wb-adv-body' },
          h('div', { class: 'wb-field' }, h('label', { text: t('歌词（可留空；Stable Audio 3 Medium Base 仅器乐）', 'Lyrics (optional; Stable Audio 3 Medium Base is instrumental-only)') }), lyricsArea),
          h('div', { class: 'wb-grid3' },
            h('div', { class: 'wb-field' }, h('label', { text: t('时长（秒）', 'Duration (s)') }), durInput),
            h('div', { class: 'wb-field' }, h('label', { text: 'BPM' }), bpmInput),
            h('div', { class: 'wb-field' }, h('label', { text: t('种子', 'Seed') }), seedInput)
          )
        )
      ));
    } else {
      var vPrompt = h('textarea', { id: 'wb-eng-prompt', rows: 4, placeholder: t('描述一个镜头：主体、场景、光线、镜头运动、氛围…', 'Describe one shot: subject, setting, light, camera motion, mood…') });
      vPrompt.value = e.prompt || '';
      vPrompt.addEventListener('input', function () { S.engine.prompt = this.value; });
      vPrompt.addEventListener('change', saveEnginePrefs);
      form.appendChild(h('div', { class: 'wb-field' }, h('div', { class: 'wb-field-head' }, h('label', { text: t('镜头描述（自动先生成关键帧）', 'Shot prompt (keyframe first)') }), fillBtn), vPrompt));
      var sizeSel = h('select', { id: 'wb-eng-size', onchange: function () { S.engine.size = this.value; saveEnginePrefs(); } },
        h('option', { value: '1280x704', text: t('横屏 16:9 · 1280×704', 'Landscape 16:9 · 1280×704'), selected: e.size !== '704x1280' }),
        h('option', { value: '704x1280', text: t('竖屏 9:16 · 704×1280', 'Portrait 9:16 · 704×1280'), selected: e.size === '704x1280' })
      );
      var vDurSel = h('select', { id: 'wb-eng-vdur', onchange: function () { S.engine.videoDuration = Number(this.value) || 4; saveEnginePrefs(); } });
      [2, 3, 4, 5, 6].forEach(function (d) { vDurSel.appendChild(h('option', { value: d, text: d + t(' 秒', ' s'), selected: Number(e.videoDuration) === d })); });
      var vSeed = h('input', { type: 'text', id: 'wb-eng-seed', value: e.seed, placeholder: t('留空随机', 'blank = random'), onchange: function () { S.engine.seed = this.value.trim(); saveEnginePrefs(); } });
      form.appendChild(h('details', { class: 'wb-adv' },
        h('summary', { text: t('更多参数（画幅、时长、种子）', 'More options (aspect, duration, seed)') }),
        h('div', { class: 'wb-adv-body' }, h('div', { class: 'wb-grid3' },
          h('div', { class: 'wb-field' }, h('label', { text: t('画幅', 'Aspect') }), sizeSel),
          h('div', { class: 'wb-field' }, h('label', { text: t('时长', 'Duration') }), vDurSel),
          h('div', { class: 'wb-field' }, h('label', { text: t('种子', 'Seed') }), vSeed)
        ))
      ));
    }

    if (model) form.appendChild(h('div', { class: 'wb-eng-model-note' },
      h('b', { text: t('许可：', 'Licence: ') + (model.license || t('请核对原文', 'check licence')) }),
      h('span', { text: model.note || '' })
    ));

    var canGenerate = online && (S.engine.info && S.engine.info.comfyui && S.engine.info.comfyui.ok) && !S.engine.busy;
    var genBtn = h('button', { class: 'wb-btn primary wb-eng-generate', id: 'wb-eng-generate', type: 'button', disabled: !canGenerate, text: S.engine.busy ? t('生成中…', 'Generating…') : (e.kind === 'video' ? t('生成视频并填入画面', 'Generate video → visual') : t('生成配乐并填入工程', 'Generate score → project')), onclick: function () { generateFromEngine(S.engine.kind); } });
    form.appendChild(genBtn);
    if (online && !(S.engine.info && S.engine.info.comfyui && S.engine.info.comfyui.ok)) {
      form.appendChild(h('div', { class: 'wb-eng-inline-warn', text: t('ComfyUI 未连接，启动后再点“检测引擎”。', 'ComfyUI is offline; start it and click Check engine.') }));
    } else if (!online) {
      form.appendChild(h('div', { class: 'wb-tiny', text: t('连接本地 Runner 后按钮可用；离线时仍可在第 2 步用现成素材、上传或第三方 API。', 'Available after connecting the local Runner; offline, use ready assets, upload or a third-party API in step 2.') }));
    }
    dom.enginePanel.appendChild(form);

    dom.engJobHost = h('div', { class: 'wb-eng-job-host', id: 'wb-eng-job-host' }, engineJobCard(S.engine.job));
    dom.enginePanel.appendChild(dom.engJobHost);

    if (S.engine.jobs.length) {
      var hist = h('div', { class: 'wb-eng-history' }, h('div', { class: 'wb-eng-subhead' }, h('span', { text: t('最近生成', 'Recent generations') }), h('button', { class: 'wb-linkbtn', type: 'button', text: t('清空', 'Clear'), onclick: function () { S.engine.jobs = []; saveJobHistory(); renderEnginePanel(); } })));
      S.engine.jobs.slice(0, 5).forEach(function (j) {
        var primary = (j.outputs || []).find(function (o) { return o.kind === (j.kind === 'video' ? 'video' : 'audio'); }) || (j.outputs || [])[0];
        hist.appendChild(h('div', { class: 'wb-hist-item' },
          h('div', { class: 'wb-hist-main' }, h('b', { text: (j.kind === 'video' ? '🎬 ' : '♪ ') + (j.model_name || j.model) }), h('span', { class: 'wb-tiny', text: (j.finished_at || j.created_at || '').replace('T', ' ').slice(0, 19) + (primary ? ' · ' + primary.filename : '') })),
          h('div', { class: 'wb-hist-actions' },
            primary && online ? h('a', { class: 'wb-btn sm', href: engineUrl(primary.url), download: primary.filename, text: t('下载', 'Download') }) : null,
            primary && online ? h('button', { class: 'wb-btn sm', type: 'button', text: t('填入工程', 'Apply'), onclick: function () { applyFinishedJob(j, false); } }) : (!online ? h('span', { class: 'wb-tiny', text: t('重新连接后可填入', 'Reconnect to apply') }) : null)
          )
        ));
      });
      dom.enginePanel.appendChild(hist);
    }
    updateStatusJob();
  }
  async function generateFromEngine(kind) {
    if (S.engine.busy) return;
    if (S.engine.status !== 'online') { setBanner(t('请先连接本地引擎。', 'Connect the local engine first.'), 'warn'); return; }
    var e = S.engine;
    var prompt = String(e.prompt || '').trim();
    if (!prompt) { setBanner(t('请先填写创作描述；可点击“带入当前工程信息”一键预填。', 'Enter a prompt first — use “Use current project” to prefill.'), 'warn'); return; }
    saveEnginePrefs();
    var payload = { kind: kind, model: e.model, prompt: prompt, seed: e.seed || undefined };
    if (kind === 'music') {
      payload.lyrics = String(e.lyrics || '');
      payload.duration_s = Number(e.duration) || 48;
      payload.bpm = Number(e.bpm) || 96;
      payload.language = (S.project && S.project.theme && S.project.theme.vocal === false) ? 'zh' : 'zh';
      payload.keyscale = (S.project && S.project.theme && S.project.theme.keyscale) || 'G major';
    } else {
      payload.size = e.size || '1280x704';
      payload.duration_s = Number(e.videoDuration) || 4;
    }
    e.busy = true; e.appliedJobId = ''; e.pollFails = 0;
    e.job = { status: 'queued', stage: 'submitting', message: t('正在提交到本地 Runner…', 'Submitting to local Runner…'), model_name: (engineModelBySlug(e.model) || {}).name || e.model, model: e.model, kind: kind, outputs: [], progress: 0.02 };
    renderEnginePanel(); updateStatusJob();
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 20000);
    try {
      var r = await fetch(engineBase() + '/v1/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: controller.signal });
      clearTimeout(timer);
      var data = await r.json().catch(function () { return {}; });
      if (!r.ok) throw new Error((data && data.error) || ('HTTP ' + r.status));
      if (!data.job || !data.job.id) throw new Error(t('Runner 没有返回任务编号', 'Runner returned no job id'));
      S.engine.job = data.job;
      renderEnginePanel();
      pollEngineJob(data.job.id);
    } catch (err) {
      clearTimeout(timer);
      var msg = (err && err.name === 'AbortError') ? t('提交超时', 'Submit timed out') : ((err && err.message) || String(err));
      S.engine.busy = false;
      S.engine.job = { status: 'error', kind: kind, model: e.model, model_name: (engineModelBySlug(e.model) || {}).name || e.model, message: t('提交任务失败：', 'Failed to submit: ') + msg, error: msg, outputs: [] };
      renderEnginePanel(); setBanner(t('提交生成任务失败：', 'Generation submit failed: ') + msg, 'bad');
    }
  }
  async function pollEngineJob(id) {
    clearTimeout(S.engine.pollTimer);
    var job = null;
    try {
      var r = await fetch(engineBase() + '/v1/jobs/' + encodeURIComponent(id), { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      job = await r.json();
      S.engine.pollFails = 0;
    } catch (err) {
      S.engine.pollFails = (S.engine.pollFails || 0) + 1;
      if (S.engine.pollFails >= 16) {
        S.engine.busy = false;
        S.engine.job = { id: id, status: 'error', kind: S.engine.job && S.engine.job.kind, model: S.engine.job && S.engine.job.model, model_name: S.engine.job && S.engine.job.model_name, outputs: [], message: t('与本地 Runner 的连接中断：请确认 Runner 仍在运行，再点“检测引擎”。', 'Lost connection to the local Runner — confirm it is still running, then click Check engine.'), error: 'Runner unreachable' };
        renderEnginePanel();
        setBanner(t('与本地 Runner 的连接中断，生成任务已停止跟踪。输出文件可能仍保存在 Runner 输出目录，可在恢复连接后从“最近生成”重新填入。', 'Lost connection to the local Runner; stopped tracking the job. Outputs may still exist in the Runner output folder — reconnect and re-apply from Recent generations.'), 'bad');
        return;
      }
      S.engine.pollTimer = setTimeout(function () { pollEngineJob(id); }, 2500);
      return;
    }
    S.engine.job = job;
    updateEngineJobUI();
    if (job.status === 'done') {
      S.engine.busy = false;
      recordFinishedJob(job);
      try { await applyFinishedJob(job, true); }
      catch (err) {
        S.engine.busy = false;
        renderEnginePanel();
        setBanner(t('生成完成，但把文件取回浏览器失败：', 'Generation finished, but fetching the output into the browser failed: ') + ((err && err.message) || String(err)) + t('。可点下方下载或检查 Runner 是否仍在运行。', '. Use Download below or check that the Runner is still running.'), 'bad');
        return;
      }
      renderEnginePanel();
      return;
    }
    if (job.status === 'error') {
      S.engine.busy = false; recordFinishedJob(job); renderEnginePanel();
      setBanner(t('本地生成失败：', 'Local generation failed: ') + (job.error || job.message || ''), 'bad');
      return;
    }
    S.engine.pollTimer = setTimeout(function () { pollEngineJob(id); }, 1500);
  }
  function recordFinishedJob(job) {
    if (!job || !job.id) return;
    S.engine.jobs = [job].concat((S.engine.jobs || []).filter(function (j) { return j.id !== job.id; })).slice(0, 8);
    saveJobHistory();
  }
  function logEngineUsage(p, action, job, out) {
    if (!p) return;
    p.usage_log = p.usage_log || [];
    p.usage_log.push({ at: nowIso(), channel: 'local-engine', action: action, model: job.model_name || job.model || '', note: out.filename + ' · ' + fmtBytes(out.bytes || 0) + ' · job ' + job.id, status: 'ok' });
    if (p.usage_log.length > 60) p.usage_log = p.usage_log.slice(-60);
    if (!p.provenance) p.provenance = {};
    p.provenance.engine_generations = p.provenance.engine_generations || [];
    p.provenance.engine_generations.push({
      job_id: job.id, kind: job.kind, model: job.model, model_name: job.model_name,
      seed: job.params && job.params.seed, sent: job.sent || null, runner_version: job.runner_version || '',
      outputs: (job.outputs || []).map(function (o) { return { kind: o.kind, filename: o.filename, mime: o.mime, bytes: o.bytes, sha256: o.sha256 }; }),
      generated_at: job.finished_at || nowIso()
    });
    if (p.provenance.engine_generations.length > 20) p.provenance.engine_generations = p.provenance.engine_generations.slice(-20);
  }
  async function fetchEngineOutput(out) {
    var r = await fetch(engineUrl(out.url), { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + out.filename);
    var blob = await r.blob();
    if (!blob.size) throw new Error(t('输出文件为空', 'empty output file'));
    return blob;
  }
  async function applyFinishedJob(job, auto) {
    var p = S.project;
    if (!p) return;
    if (!job || job.status !== 'done' || !job.outputs || !job.outputs.length) { setBanner(t('这个任务没有可用的输出文件。', 'This job has no usable output.'), 'warn'); return; }
    var primaryKind = job.kind === 'video' ? 'video' : 'audio';
    var out = job.outputs.find(function (o) { return o.kind === primaryKind; }) || job.outputs[0];
    if (!out) { setBanner(t('未找到可填入工程的主输出。', 'No primary output found.'), 'warn'); return; }
    if (auto && S.engine.appliedJobId === job.id) return;
    if (S.engine.applyingJobId === job.id) return;
    S.engine.applyingJobId = job.id;
    try {
    var blob = await fetchEngineOutput(out);
    var sha = out.sha256 || (await sha256Hex(blob)) || null;
    var file = new File([blob], out.filename, { type: out.mime || blob.type || 'application/octet-stream' });
    var url = URL.createObjectURL(blob);
    var model = engineModelBySlug(job.model) || {};
    if (job.kind === 'video') {
      stopPlayback();
      S.visualSeq++;
      if (S.local.visual && S.local.visual.url) { try { URL.revokeObjectURL(S.local.visual.url); } catch (e) {} }
      var P = S.playback;
      if (P.video) { try { P.video.pause(); } catch (e) {} try { P.video.removeAttribute('src'); P.video.load(); } catch (e) {} try { P.video.remove(); } catch (e) {} P.video = null; P.videoKey = null; }
      P.image = null; P.imageKey = null;
      S.local.visual = { url: url, file: file, sha: sha, meta: { name: out.filename, size: out.bytes || blob.size, sha256: sha, kind: 'video' } };
      var kf = (job.outputs || []).find(function (o) { return o.kind === 'image'; });
      p.visual = { kind: 'video', src: null, muted: true, loop: true, fit: 'cover', local_name: out.filename, sha256: sha, origin: 'local-engine', model_name: job.model_name || job.model, model_slug: job.model, job_id: job.id, seed: job.params && job.params.seed, keyframe: kf ? kf.filename : null };
      S.playback.t = 0;
      persistLocalMedia('visual');
      logEngineUsage(p, 'generate-video', job, out);
      afterVisualChange();
      if (!auto) setActiveTab('storyboard');
      setBanner(t('已用 ', 'Generated with ') + (job.model_name || job.model) + t(' 生成视频并填入画面（', ' and applied to the visual (') + out.filename + t('）；可继续预览导出，或在第 2 步替换。', '); preview/export, or swap it in step 2.'), 'good');
    } else {
      stopPlayback();
      S.audioSeq++;
      if (S.local.audio && S.local.audio.url) { try { URL.revokeObjectURL(S.local.audio.url); } catch (e) {} }
      var AP = S.playback;
      if (AP.audio) { try { AP.audio.pause(); } catch (e) {} AP.audio = null; AP.audioKey = null; }
      S.local.audio = { url: url, file: file, sha: sha, source: 'local-engine', meta: { name: out.filename, size: out.bytes || blob.size, sha256: sha } };
      var next = freshScoreForChannel(p, 'local-engine');
      next.model_name = job.model_name || job.model; next.model_slug = job.model; next.local_name = out.filename;
      next.sha256 = sha; next.asset_id = null; next.preview = null;
      next.license = model.license ? { name: model.license } : null;
      next.job_id = job.id; next.seed = job.params && job.params.seed; next.duration_s = job.params && job.params.duration_s;
      p.score = next;
      persistLocalMedia('audio');
      logEngineUsage(p, 'generate-music', job, out);
      afterScoreChange();
      setBanner(t('已用 ', 'Generated with ') + (job.model_name || job.model) + t(' 生成配乐并填入（', ' and applied as score (') + out.filename + t('）；可以直接到第 3 步“导出成片”试听导出。', '); go to step 3 “Export” to preview and export.'), 'good');
    }
    S.engine.appliedJobId = job.id;
    job.applied = true;
    if (S.engine.job && S.engine.job.id === job.id) S.engine.job = job;
    recordFinishedJob(job);
    saveDraftNow();
    } finally {
      S.engine.applyingJobId = '';
    }
  }

  // ─────────────────────────── LLM optional assistant ───────────────────────────
  async function runLlmSuggestion() {
    var p = S.project;
    var slot = ensureLlmSlot(p);
    var base = (S.llm.base_url || slot.base_url || '').trim().replace(/\/+$/, '');
    var model = (S.llm.model || slot.model || '').trim();
    var key = S.apiKeys['llm-assistant'] || '';
    if (!S.llm.enabled) { S.llm.status = t('请先勾选“启用”。', 'Enable the assistant first.'); S.llm.statusKind = 'bad'; renderSubtitles(); return; }
    if (!base || !model) { S.llm.status = t('请填写 Base URL 与模型名。', 'Enter Base URL and model.'); S.llm.statusKind = 'bad'; renderSubtitles(); return; }
    S.llm.busy = true; S.llm.status = t('正在请求模型…', 'Calling model…'); S.llm.statusKind = ''; renderSubtitles();
    var prompt = '主题：' + (themeTitleOf(p.theme) || p.name) + '\n时长：' + p.duration_s + ' 秒\n现有字幕：\n' + p.subtitles.map(function (s) { return '- ' + s.text; }).join('\n') + '\n' + (S.llm.prompt_text ? '补充要求：' + S.llm.prompt_text : '请生成 4 条简短、克制、与主题相符的中文字幕建议，每条不超过 18 字，按行输出，不要编号或解释。');
    var promptHash = (await sha256Hex(new TextEncoder().encode(prompt))) || '';
    S.llm.prompt_hash = promptHash;
    var controller = new AbortController(); var timer = setTimeout(function () { controller.abort(); }, 30000);
    try {
      var headers = { 'Content-Type': 'application/json' };
      if (key) headers['Authorization'] = 'Bearer ' + key;
      var r = await fetch(base + '/chat/completions', { method: 'POST', headers: headers, signal: controller.signal, body: JSON.stringify({ model: model, temperature: 0.7, messages: [{ role: 'system', content: 'You write concise subtitle/caption suggestions for short music videos. Return plain lines only.' }, { role: 'user', content: prompt }] }) });
      clearTimeout(timer);
      if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + (await r.text()).slice(0, 160));
      var data = await r.json();
      var content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
      if (!content) throw new Error('empty response');
      S.llm.suggestion = String(content).trim();
      S.llm.status = t('已取得建议（尚未采纳）。可编辑后点“采纳为字幕”；不采纳则保留模板 provenance。', 'Suggestion received (not adopted yet). Edit and adopt, or keep the template provenance.');
      S.llm.statusKind = 'good';
      p.usage_log.push({ at: nowIso(), channel: 'byok', action: 'llm-suggest', model: model, note: 'prompt_hash=' + promptHash.slice(0, 12), status: 'ok' });
    } catch (e) {
      clearTimeout(timer);
      S.llm.status = t('请求失败：', 'Request failed: ') + ((e && e.name === 'AbortError') ? t('超时', 'timeout') : (e && e.message) || String(e)) + t('。可改用本地 Ollama / LM Studio 的 OpenAI 兼容端点，或手动编辑字幕。', '. Try a local Ollama / LM Studio OpenAI-compatible endpoint, or edit subtitles manually.');
      S.llm.statusKind = 'bad';
    }
    S.llm.busy = false; scheduleSave(); renderSubtitles();
  }
  function adoptLlmSuggestion() {
    var p = S.project;
    if (!S.llm.suggestion.trim()) { S.llm.status = t('还没有可采纳的建议。', 'No suggestion to adopt yet.'); S.llm.statusKind = 'bad'; renderSubtitles(); return; }
    var lines = S.llm.suggestion.split(/\r?\n/).map(function (x) { return x.replace(/^\s*(?:[-*•]|\d+[.、)])\s*/, '').trim(); }).filter(Boolean).slice(0, 8);
    if (!lines.length) return;
    var start = 0.3, gap = Math.max(2.5, Math.min(4.5, (p.duration_s - 0.6) / lines.length));
    p.subtitles = lines.map(function (line, i) {
      return { start_s: +(start + i * gap).toFixed(2), end_s: +Math.min(p.duration_s - 0.1, start + i * gap + gap * 0.82).toFixed(2), text: line, role: i === 0 ? 'title' : 'caption', position: 'bottom' };
    });
    var base = (S.llm.base_url || '').replace(/\/+$/, '');
    var host = '';
    try { host = new URL(base).host; } catch (e) { host = base; }
    p.provenance.llm = { provider: host || 'custom', model: S.llm.model || '', prompt_hash: S.llm.prompt_hash || '', adopted: true, at: nowIso() };
    p.provenance.template = 'llm:' + (host || 'custom') + '/' + (S.llm.model || 'model');
    p.usage_log.push({ at: nowIso(), channel: 'byok', action: 'llm-adopt', model: S.llm.model || '', note: 'subtitles=' + lines.length, status: 'adopted' });
    S.llm.status = t('已采纳为字幕；provenance 记录 LLM 来源与 prompt hash。', 'Adopted; provenance records the LLM source and prompt hash.');
    S.llm.statusKind = 'good';
    scheduleSave(); renderSubtitles(); drawAt(S.playback.t);
  }
  function rejectLlmSuggestion() {
    var p = S.project;
    p.provenance.llm = S.llm.suggestion ? { provider: 'custom', model: S.llm.model || '', prompt_hash: S.llm.prompt_hash || '', adopted: false, at: nowIso() } : null;
    p.provenance.template = 'template:' + p.template_id;
    p.usage_log.push({ at: nowIso(), channel: 'byok', action: 'llm-reject', model: S.llm.model || '', note: 'kept template', status: 'not-adopted' });
    S.llm.status = t('已保留模板字幕；provenance 记录未采纳。', 'Template kept; provenance records not adopted.');
    S.llm.statusKind = ''; scheduleSave(); renderSubtitles();
  }

  // ─────────────────────────── export panel ───────────────────────────
  function validateForExport(p) {
    var errors = [];
    if (!p || p.schema !== 'midicn.studio.project/v1') errors.push(t('项目格式无效。', 'Invalid project format.'));
    if (!p.name || !p.name.trim()) errors.push(t('项目名称不能为空。', 'Project name is required.'));
    if (!p.shots || !p.shots.length) errors.push(t('至少需要一个分镜。', 'At least one shot is required.'));
    if (!(p.duration_s > 0)) errors.push(t('项目时长必须大于 0。', 'Duration must be > 0.'));
    if (p.score) {
      if (p.score.release_status === 'pending_review') errors.push(t('配乐为 pending_review（待人工复核），已锁定，不能加入导出。', 'Score is pending_review (awaiting review) and locked from export.'));
      if (p.score.source === 'site-library' && p.score.release_status !== 'open') errors.push(t('配乐素材不是 open 状态，不能导出。', 'Score asset is not open; export blocked.'));
      var needsLocalAudio = p.score.source === 'byok' || p.score.source === 'local-engine' || p.score.source === 'local-upload';
      if (needsLocalAudio && !(S.local.audio && S.local.audio.source === p.score.source)) errors.push(p.score.source === 'local-engine'
        ? t('本地生成的配乐需要重新取回：请到第 2 步“配乐与画面”的本地生成里点“重新填入”，或重新生成。', 'The generated score must be re-applied: go to step 2 “Score & visual” → local generation → re-apply, or generate again.')
        : t('当前配乐来自本地上传或第三方 API，需要先在第 2 步“配乐与画面”选择音频文件。', 'This score comes from a local upload or third-party API — choose the audio file in step 2 “Score & visual”.'));
      if (p.score.source === 'site-library' && !p.score.preview) errors.push(t('配乐缺少预览/音频文件。', 'Score has no audio source.'));
    }
    if (p.visual) {
      if (p.visual.kind !== 'template') {
        var localVisualReady = !!(S.local.visual && S.local.visual.meta && S.local.visual.meta.kind === p.visual.kind);
        var localNeeded = !!p.visual.local_name && !localVisualReady;
        if (localNeeded) errors.push(p.visual.origin === 'local-engine'
          ? t('本地生成的视频需要重新取回：请到第 2 步“配乐与画面”的本地生成里重新填入，或重新生成。', 'The generated video must be re-applied: go to step 2 “Score & visual” → local generation → re-apply, or generate again.')
          : t('画面是本地上传素材，请到第 2 步“配乐与画面”重新选择文件。', 'The visual is a local upload — choose the file again in step 2 “Score & visual”.'));
        if (!p.visual.src && !localVisualReady) errors.push(t('画面槽位没有可用文件。', 'Visual slot has no usable file.'));
        if (p.visual.src) {
          var mv = ((S.data.mvs && S.data.mvs.mvs) || []).find(function (m) { return m.preview === p.visual.src; });
          if (mv && mv.release_status !== 'open') errors.push(t('画面引用了待复核的 MV 预告，不能导出。', 'Visual references a pending MV teaser; export blocked.'));
        }
      }
    }
    (p.model_slots || []).forEach(function (s) {
      if (s.channel === 'asset' && s.asset_id) {
        var a = assetById(s.asset_id);
        if (a && a.release_status !== 'open') errors.push(t('模型槽位引用了待复核素材：', 'Model slot references a pending asset: ') + s.asset_id);
      }
    });
    return errors;
  }
  function exportWarnings(p) {
    var w = [];
    if (p.score && p.score.is_preview_excerpt) w.push(t('配乐为 25 秒站点预览片段（不是完整歌曲），超出时会自动循环；正式发布请使用完整曲目并在授权范围内使用。', 'Score is a 25 s preview excerpt (not the full track) and loops automatically when longer than 25 s; use the full track within its licence for release.'));
    if (p.visual && p.visual.kind === 'video' && p.visual.src && /mv_teaser_15s\.mp4$/.test(p.visual.src)) w.push(t('画面是 15 秒 MV 预告，超出部分会循环；导出不会包含原 MV 的声音。', 'Visual is a 15 s MV teaser and loops beyond 15 s; original MV audio is not included.'));
    return w;
  }
  function renderExport() {
    var p = S.project;
    clear(dom.export);
    dom.export.appendChild(h('div', { class: 'wb-card-h' },
      h('h2', {}, h('span', { class: 'wb-step', text: '03' }), t('导出成片', 'Export')),
      h('p', { class: 'wb-card-sub', text: t('确认下面三项都打勾后，点“导出 MP4 视频”。文件在浏览器里生成，不会上传。', 'When all three items below are ticked, click Export MP4. The file is created in your browser and never uploaded.') })
    ));
    var body = h('div', { class: 'wb-card-b wb-export-box' });
    var errs = validateForExport(p);
    var warns = exportWarnings(p);

    // At-a-glance readiness checklist with jump-back links.
    var checks = h('div', { class: 'wb-check-list' });
    function checkRow(ok, cls, title, sub, tab, actionText) {
      return h('div', { class: 'wb-check-row ' + (ok ? 'ok' : cls) },
        h('span', { class: 'wb-check-ico', 'aria-hidden': 'true', text: ok ? '✓' : '!' }),
        h('div', { class: 'wb-check-text' }, h('b', { text: title }), h('span', { class: 'wb-tiny', text: sub })),
        h('button', { class: 'wb-mini-link', type: 'button', text: actionText || t('修改', 'Edit'), onclick: function () { setActiveTab(tab); } })
      );
    }
    var themeReady = !!(p.theme && p.theme.theme_id) || (p.shots && p.shots.length > 0);
    checks.appendChild(checkRow(themeReady, 'bad', t('主题与分镜', 'Topic & shots'),
      p.theme && p.theme.theme_id ? (themeTitleOf(p.theme) || p.theme.theme_id) + ' · ' + p.shots.length + t(' 个镜头', ' shots') : t('自定义项目', 'Custom project') + ' · ' + p.shots.length + t(' 个镜头', ' shots'), 'basic'));
    var scoreMissing = scoreAssetMissing(p);
    var scoreOk = !!p.score && !scoreMissing;
    checks.appendChild(checkRow(scoreOk, scoreMissing ? 'bad' : 'muted',
      scoreOk ? t('配乐已准备好', 'Score ready') : scoreMissing ? t('配乐需要重新选择', 'Score needs a file') : t('未选择配乐', 'No score'),
      scoreOk ? scoreSummaryTitle(p) + (p.score.is_preview_excerpt ? t(' · 25 秒预览片段（自动循环）', ' · 25 s preview (loops)') : '') : scoreMissing ? t('文件不在浏览器里，请重新选择或生成。', 'File is not in this browser — re-choose or regenerate.') : t('不选也能导出，但导出的视频没有声音。', 'You can export, but the video will be silent.'),
      'models', t('去配乐', 'Fix')));
    var visMissing = visualAssetMissing(p);
    checks.appendChild(checkRow(!visMissing, 'bad', visMissing ? t('画面需要重新选择', 'Visual needs a file') : t('画面已准备好', 'Visual ready'),
      visMissing ? t('文件不在浏览器里，请重新选择或生成。', 'File is not in this browser — re-choose or regenerate.') : visualLabel(p.visual),
      'models', t('去画面', 'Fix')));
    body.appendChild(checks);

    body.appendChild(h('div', { class: 'wb-export-meta' },
      h('span', { text: p.resolution.width + '×' + p.resolution.height }),
      h('span', { text: p.fps + ' fps' }),
      h('span', { text: p.duration_s + t(' 秒', ' s') }),
      h('span', { text: p.aspect })
    ));
    if (errs.length) {
      body.appendChild(h('div', { class: 'wb-banner bad', style: 'margin:0' }, h('span', { text: t('还不能导出：', 'Cannot export yet: ') + errs.join(' ') })));
    }
    var exportBtn = h('button', { class: 'wb-btn primary wb-export-btn', type: 'button', id: 'wb-export-btn', disabled: S.export.busy || errs.length > 0, text: S.export.busy ? t('正在导出…', 'Exporting…') : t('导出 720p MP4 视频', 'Export 720p MP4'), onclick: doExport });
    body.appendChild(h('div', { class: 'wb-inline' }, exportBtn,
      h('button', { class: 'wb-btn', type: 'button', text: t('导出工程 JSON', 'Export project JSON'), onclick: exportProjectFile })
    ));
    var bar = h('div', { class: 'wb-progress', id: 'wb-exp-progress' }, h('i', { style: 'width:' + Math.round((S.export.progress || 0) * 100) + '%' }));
    var status = h('div', { class: 'wb-status-text ' + (S.export.kind || ''), id: 'wb-exp-status', text: S.export.error ? t('导出失败：', 'Export failed: ') + S.export.error : (S.export.text || t('点上面的按钮即可开始；导出期间请保持这个页面打开。', 'Click the button above to start; keep this page open while exporting.')) });
    body.appendChild(bar); body.appendChild(status);

    body.appendChild(h('details', { class: 'wb-adv' },
      h('summary', { text: t('导出说明、来源记录与许可提示', 'Export notes, provenance & licence') }),
      h('div', { class: 'wb-adv-body' },
        warns.length ? h('div', { class: 'wb-banner warn', style: 'margin:0' }, h('span', { text: warns.join(' ') })) : null,
        h('p', { class: 'wb-tiny', text: t('浏览器会生成 720p MP4，并同时下载 provenance.json（记录管线、素材、SHA-256、许可与 AI 声明）。站点发布用的 25 秒预览配乐会自动循环填满时长；正式发布请换成完整授权曲目。', 'The browser creates a 720p MP4 and downloads provenance.json (pipeline, assets, SHA-256, licence and AI disclosure). Site 25 s preview scores loop to fill the duration; use the full licensed track for release.') }),
        h('div', { class: 'wb-inline' },
          h('button', { class: 'wb-btn sm', type: 'button', text: t('导出 provenance.json', 'Export provenance.json'), onclick: function () { dom.exportProv(); } })
        ),
        h('p', { class: 'wb-tiny', text: t('本地素材的哈希已写入项目记录；如果浏览器不支持 WebCodecs，会自动改用 MediaRecorder 并明确提示导出格式。', 'Local asset hashes are recorded in the project; if WebCodecs is unavailable the browser falls back to MediaRecorder and clearly reports the format.') })
      )
    ));
    dom.export.appendChild(body);
  }
  function updateExportProgress(p, text) {
    S.export.progress = Math.max(0, Math.min(1, p || 0));
    if (text) S.export.text = text;
    var el = $('#wb-exp-progress i'); if (el) el.style.width = Math.round(S.export.progress * 100) + '%';
    var st = $('#wb-exp-status'); if (st && text) st.textContent = text;
  }

  function buildProvenance(p, result) {
    var score = p.score ? Object.assign({}, p.score) : null;
    var visual = p.visual ? Object.assign({}, p.visual) : null;
    if (visual && visual.src && /mv_teaser_15s\.mp4$/.test(visual.src)) visual.note = t('15 秒 MV 预告循环；原 MV 声音未使用', '15 s MV teaser loop; original MV audio not used');
    if (score && (score.source === 'local-upload' || score.source === 'byok' || score.source === 'local-engine') && S.local.audio && S.local.audio.source === score.source) score.sha256 = S.local.audio.sha || score.sha256;
    if (visual && S.local.visual && S.local.visual.meta && S.local.visual.meta.kind === visual.kind) visual.sha256 = S.local.visual.sha || visual.sha256;
    return {
      schema: 'midicn.studio.provenance/v1',
      generated_at: nowIso(),
      project_id: p.id, project_name: p.name,
      pipeline_id: p.pipeline_id, pipeline_version: p.pipeline_version,
      theme: p.theme, template_id: p.template_id,
      duration_s: p.duration_s, aspect: p.aspect, resolution: p.resolution, fps: p.fps,
      assets: { score: score, visual: visual },
      model_slots: (p.model_slots || []).map(function (s) { var c = Object.assign({}, s); delete c.api_key; return c; }),
      usage_log: p.usage_log || [],
      ai_disclosure: p.provenance && p.provenance.ai_disclosure || '',
      template: p.provenance && p.provenance.template || '',
      llm: p.provenance && p.provenance.llm || null,
      engine_generations: p.provenance && p.provenance.engine_generations || [],
      export: result ? {
        filename: result.filename || '', mime: result.mime || '', format: result.ext || '', bytes: result.blob ? result.blob.size : null,
        width: p.resolution.width, height: p.resolution.height, fps: p.fps, duration_s: p.duration_s,
        mode: result.mode || '', note: result.note || '', exported_at: nowIso()
      } : null,
      licence_notice: t('模型许可允许免费商用（附条件）不等于无版权风险；商用前请逐项核对许可原文；不保证独占版权，建议标注 AI 生成。', 'Free commercial use with conditions is not a warranty against copyright risk; check each licence before commercial use; exclusivity is not guaranteed; AI disclosure recommended.')
    };
  }

  function scoreSrc() {
    var p = S.project; if (!p || !p.score) return null;
    if (p.score.source === 'site-library') return p.score.preview ? resolveUrl(p.score.preview) : null;
    if (S.local.audio && S.local.audio.source === p.score.source) return S.local.audio.url;
    return null;
  }
  function visualSrc() {
    var p = S.project; if (!p || !p.visual) return null;
    if (p.visual.kind === 'template') return null;
    if (p.visual.src) return resolveUrl(p.visual.src);
    if (S.local.visual && S.local.visual.meta && S.local.visual.meta.kind === p.visual.kind) return S.local.visual.url;
    return null;
  }
  function scoreStart() { return Math.max(0, Number(S.project && S.project.score && S.project.score.start_s) || 0); }

  async function prepareAudioBuffer(p) {
    var src = scoreSrc(); if (!src) return null;
    var ab;
    if (S.local.audio && src === S.local.audio.url && S.local.audio.file) ab = await S.local.audio.file.arrayBuffer();
    else { var r = await fetch(src); if (!r.ok) throw new Error('audio fetch failed HTTP ' + r.status); ab = await r.arrayBuffer(); }
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error('Web Audio API unavailable');
    var ac = new AC();
    var decoded;
    try { decoded = await ac.decodeAudioData(ab.slice(0)); } finally { try { ac.close(); } catch (e) {} }
    var sr = 48000, total = Math.max(1, Math.ceil(p.duration_s * sr));
    var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OAC) throw new Error('OfflineAudioContext unavailable');
    var off = new OAC(2, total, sr);
    var node = off.createBufferSource(); node.buffer = decoded; node.connect(off.destination);
    var start = scoreStart();
    if (start >= decoded.duration || decoded.duration <= 0.05) start = 0;
    // Site previews are exactly 25 s but projects can be 28–48 s. Loop the preview
    // excerpt so playback and export never fall silent halfway through the video.
    var loop = !!(p.score && p.score.is_preview_excerpt);
    if (loop) {
      var pos = start % decoded.duration;
      var remaining = p.duration_s;
      var offset = 0;
      var guard = 0;
      while (remaining > 0.01 && guard < 64) {
        var seg = Math.min(remaining, decoded.duration - pos);
        if (seg <= 0.001) break;
        var segNode = off.createBufferSource(); segNode.buffer = decoded; segNode.connect(off.destination);
        segNode.start(offset, pos, seg);
        offset += seg; remaining -= seg; pos = 0; guard++;
      }
    } else {
      var avail = Math.max(0, decoded.duration - start);
      if (avail > 0) node.start(0, start, Math.min(p.duration_s, avail));
    }
    return await off.startRendering();
  }

  function visualEnvForExport(p) {
    return new Promise(function (resolve, reject) {
      var kind = p.visual ? p.visual.kind : 'template';
      var src = visualSrc();
      if (kind === 'template' || !src) { resolve({ kind: 'template' }); return; }
      if (kind === 'image') {
        var img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = function () { resolve({ kind: 'image', imageEl: img }); };
        img.onerror = function () { reject(new Error('image load failed')); };
        img.src = src;
        return;
      }
      var v = document.createElement('video');
      v.muted = true; v.playsInline = true; v.preload = 'auto'; v.crossOrigin = 'anonymous';
      v.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
      document.body.appendChild(v);
      var settled = false;
      v.onloadeddata = function () { if (!settled) { settled = true; resolve({ kind: 'video', videoEl: v, cleanup: function () { try { v.pause(); } catch (e) {} v.removeAttribute('src'); try { v.load(); } catch (e) {} v.remove(); } }); } };
      v.onerror = function () { if (!settled) { settled = true; v.remove(); reject(new Error('video load failed')); } };
      v.src = src;
    });
  }
  function seekVideoFrame(video, target) {
    return new Promise(function (resolve) {
      var dur = video.duration && isFinite(video.duration) ? video.duration : 1;
      target = Math.max(0, Math.min(dur - 0.04, target));
      if (Math.abs(video.currentTime - target) < 0.004 && video.readyState >= 2) { resolve(); return; }
      var done = false;
      var finish = function () { if (done) return; done = true; video.removeEventListener('seeked', finish); resolve(); };
      video.addEventListener('seeked', finish);
      try { video.currentTime = target; } catch (e) { finish(); }
      setTimeout(finish, 350);
    });
  }
  function videoTarget(p, t) {
    var dur = p.duration_s || 1;
    if (p.visual && p.visual.kind === 'video') return t;
    return t;
  }

  async function doExport() {
    if (S.export.busy) return;
    stopPlayback();
    var p = S.project;
    var errs = validateForExport(p);
    if (errs.length) { S.export.error = errs.join(' '); renderExport(); return; }
    S.export.busy = true; S.export.error = ''; S.export.kind = ''; S.export.progress = 0.01; S.export.text = t('准备导出…', 'Preparing export…');
    renderExport();
    try {
      var hasAudio = !!scoreSrc();
      var canWC = ('VideoEncoder' in window) && ('AudioEncoder' in window) && window.Mp4Muxer && hasAudio;
      var result = null;
      if (canWC) {
        try {
          result = await exportWebCodecs(p, function (pr, txt) { updateExportProgress(pr, txt); });
        } catch (e) {
          if (e && e.code === 'FALLBACK') {
            updateExportProgress(0.02, t('WebCodecs 不可用或不支持 AAC，改用实时录制回退…', 'WebCodecs/AAC unavailable, falling back to real-time recording…'));
            result = await exportRecorder(p, function (pr, txt) { updateExportProgress(pr, txt); });
          } else { throw e; }
        }
      } else {
        result = await exportRecorder(p, function (pr, txt) { updateExportProgress(pr, txt); });
      }
      var base = safeName(p.name);
      var filename = base + '-' + p.resolution.width + 'x' + p.resolution.height + '-v1.' + result.ext;
      result.filename = filename;
      downloadBlob(result.blob, filename);
      var prov = buildProvenance(p, result);
      p.provenance.export_result = prov.export;
      p.usage_log.push({ at: nowIso(), channel: 'browser-export', action: 'export-video', model: (p.score && p.score.model_name) || '', note: filename + ' · ' + fmtBytes(result.blob.size), status: 'ok' });
      if (p.export && p.export.include_provenance !== false) downloadBlob(new Blob([JSON.stringify(prov, null, 2)], { type: 'application/json' }), base + '.provenance.json');
      S.export.busy = false; S.export.progress = 1; S.export.kind = 'good';
      S.export.text = t('已导出 ' + filename + '（' + fmtBytes(result.blob.size) + '，' + result.mode + '）与 provenance.json。', 'Exported ' + filename + ' (' + fmtBytes(result.blob.size) + ', ' + result.mode + ') and provenance.json.');
      saveDraftNow();
      renderExport();
    } catch (e) {
      S.export.busy = false; S.export.kind = 'bad';
      S.export.error = ((e && e.message) || String(e));
      renderExport();
    }
  }

  async function exportWebCodecs(p, progress) {
    var W = p.resolution.width, H = p.resolution.height, FPS = p.fps || 24, DUR = p.duration_s;
    if (W % 2 || H % 2) throw new Error('resolution must be even for H.264');
    // AAC support check (if unsupported, let caller fall back to recorder instead of silent video)
    var audioCfg = { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 128000 };
    var aSup = false;
    try { aSup = (await AudioEncoder.isConfigSupported(audioCfg)).supported; } catch (e) {}
    if (!aSup) throw { code: 'FALLBACK', message: 'AAC encode unsupported' };
    var vcfg = null;
    var candidates = ['avc1.42001f', 'avc1.4d0028', 'avc1.640028'];
    var bitrate = Math.max(1200000, Math.round(W * H * FPS * 0.16));
    for (var ci = 0; ci < candidates.length; ci++) {
      try {
        var cfg = { codec: candidates[ci], width: W, height: H, bitrate: bitrate, framerate: FPS };
        var s = await VideoEncoder.isConfigSupported(cfg);
        if (s.supported) { vcfg = cfg; break; }
      } catch (e) {}
    }
    if (!vcfg) throw { code: 'FALLBACK', message: 'AVC encode unsupported' };

    progress(0.03, t('解码配乐…', 'Decoding audio…'));
    var exportBuffer = await prepareAudioBuffer(p);
    var target = new Mp4Muxer.ArrayBufferTarget();
    var muxer = new Mp4Muxer.Muxer({
      target: target,
      video: { codec: 'avc', width: W, height: H, frameRate: FPS },
      audio: exportBuffer ? { codec: 'aac', numberOfChannels: 2, sampleRate: 48000 } : undefined,
      fastStart: 'in-memory'
    });
    var encErr = null;
    var videoEncoder = new VideoEncoder({ output: function (chunk, meta) { muxer.addVideoChunk(chunk, meta); }, error: function (e) { encErr = e; } });
    videoEncoder.configure(vcfg);
    var audioEncoder = null;
    if (exportBuffer) {
      audioEncoder = new AudioEncoder({ output: function (chunk, meta) { muxer.addAudioChunk(chunk, meta); }, error: function (e) { encErr = e; } });
      audioEncoder.configure(audioCfg);
      progress(0.08, t('编码音频…', 'Encoding audio…'));
      var totalSamples = exportBuffer.length;
      var CH = 1024;
      for (var off = 0; off < totalSamples; off += CH) {
        if (encErr) throw encErr;
        var n = Math.min(CH, totalSamples - off);
        var planar = new Float32Array(n * 2);
        planar.set(exportBuffer.getChannelData(0).subarray(off, off + n), 0);
        if (exportBuffer.numberOfChannels > 1) planar.set(exportBuffer.getChannelData(1).subarray(off, off + n), n);
        var ad = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round(off / 48000 * 1e6), data: planar });
        audioEncoder.encode(ad); ad.close();
        if (audioEncoder.encodeQueueSize > 24) await delay(4);
      }
      await audioEncoder.flush();
      audioEncoder.close();
    }
    progress(0.15, t('准备画面…', 'Preparing visuals…'));
    var env = await visualEnvForExport(p);
    var canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
    var ctx = canvas.getContext('2d');
    var totalFrames = Math.max(1, Math.round(DUR * FPS));
    try {
      for (var i = 0; i < totalFrames; i++) {
        if (encErr) throw encErr;
        var tt = i / FPS;
        if (env.kind === 'video' && env.videoEl) {
          var vd = env.videoEl.duration && isFinite(env.videoEl.duration) ? env.videoEl.duration : 1;
          await seekVideoFrame(env.videoEl, (p.visual && p.visual.loop === false) ? Math.min(tt, vd - 0.04) : (tt % vd));
        }
        drawFrameTo(ctx, p, tt, { kind: env.kind, videoEl: env.videoEl, imageEl: env.imageEl });
        var frame = new VideoFrame(canvas, { timestamp: Math.round(i * 1e6 / FPS), duration: Math.round(1e6 / FPS) });
        videoEncoder.encode(frame, { keyFrame: i % Math.max(1, FPS * 2) === 0 });
        frame.close();
        while (videoEncoder.encodeQueueSize > 6) await delay(6);
        if (i % 2 === 0 || i === totalFrames - 1) {
          progress(0.15 + 0.8 * ((i + 1) / totalFrames), t('编码画面 ', 'Encoding video ') + (i + 1) + ' / ' + totalFrames);
        }
      }
      await videoEncoder.flush();
      videoEncoder.close();
      if (encErr) throw encErr;
      progress(0.97, t('封装 MP4…', 'Finalizing MP4…'));
      muxer.finalize();
      var blob = new Blob([target.buffer], { type: 'video/mp4' });
      return { blob: blob, mime: 'video/mp4', ext: 'mp4', mode: 'WebCodecs + mp4-muxer', note: 'WebCodecs H.264 + AAC MP4', width: W, height: H, fps: FPS };
    } finally {
      if (env && env.cleanup) env.cleanup();
      try { if (videoEncoder.state !== 'closed') videoEncoder.close(); } catch (e) {}
    }
  }

  async function exportRecorder(p, progress) {
    if (!window.MediaRecorder) throw new Error(t('当前浏览器不支持 MediaRecorder，无法导出视频。请使用最新版 Chrome / Edge。', 'This browser lacks MediaRecorder. Please use a recent Chrome / Edge.'));
    var W = p.resolution.width, H = p.resolution.height, FPS = p.fps || 24, DUR = p.duration_s;
    var cands = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
    var mime = '';
    for (var i = 0; i < cands.length; i++) { try { if (MediaRecorder.isTypeSupported(cands[i])) { mime = cands[i]; break; } } catch (e) {} }
    if (!mime) throw new Error(t('当前浏览器没有可用的视频录制格式。', 'No supported video recording format.'));
    progress(0.02, t('准备实时录制…', 'Preparing real-time recording…'));
    var exportBuffer = await prepareAudioBuffer(p);
    var env = await visualEnvForExport(p);
    var canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
    canvas.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
    document.body.appendChild(canvas);
    var ctx = canvas.getContext('2d');
    var stream = canvas.captureStream(FPS);
    var ac = null, dest = null, srcNode = null;
    if (exportBuffer) {
      var AC = window.AudioContext || window.webkitAudioContext;
      ac = new AC();
      dest = ac.createMediaStreamDestination();
      srcNode = ac.createBufferSource(); srcNode.buffer = exportBuffer; srcNode.connect(dest);
      dest.stream.getAudioTracks().forEach(function (tr) { stream.addTrack(tr); });
    }
    var rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: Math.max(1200000, Math.round(W * H * FPS * 0.16)), audioBitsPerSecond: 128000 });
    var chunks = [];
    rec.ondataavailable = function (ev) { if (ev.data && ev.data.size) chunks.push(ev.data); };
    var stopped = new Promise(function (resolve, reject) { rec.onstop = resolve; rec.onerror = function (e) { reject(e.error || new Error('MediaRecorder error')); }; });
    var videoEl = env.kind === 'video' ? env.videoEl : null;
    if (videoEl) { videoEl.loop = true; videoEl.muted = true; videoEl.currentTime = 0; }
    try {
      rec.start(200);
      var startWall = performance.now();
      if (exportBuffer) { try { if (ac.state === 'suspended') await ac.resume(); srcNode.start(0); } catch (e) {} }
      if (videoEl) { try { await videoEl.play(); } catch (e) {} }
      progress(0.05, t('实时录制中（需等待约 ', 'Recording in real time (about ') + Math.ceil(DUR) + t(' 秒）…', ' s)…'));
      await new Promise(function (resolve) {
        var done = false;
        function frame() {
          if (done) return;
          var elapsed = (performance.now() - startWall) / 1000;
          var tt = Math.min(DUR, elapsed);
          drawFrameTo(ctx, p, tt, { kind: env.kind, videoEl: videoEl, imageEl: env.imageEl });
          progress(0.05 + 0.9 * (tt / DUR), t('实时录制中 ', 'Recording ') + fmtTime(tt) + ' / ' + fmtTime(DUR));
          if (elapsed >= DUR) { done = true; resolve(); return; }
          requestAnimationFrame(frame);
        }
        requestAnimationFrame(frame);
      });
      rec.stop();
      await stopped;
      var blob = new Blob(chunks, { type: mime });
      var isMp4 = mime.indexOf('mp4') >= 0;
      return { blob: blob, mime: mime, ext: isMp4 ? 'mp4' : 'webm', mode: 'MediaRecorder 实时录制', note: isMp4 ? 'MediaRecorder MP4' : 'MediaRecorder WebM（当前浏览器无可用 AAC/MP4 编码器，已明确回退；可用 ffmpeg 转 MP4）', width: W, height: H, fps: FPS };
    } finally {
      try { stream.getTracks().forEach(function (tr) { tr.stop(); }); } catch (e) {}
      try { if (ac) await ac.close(); } catch (e) {}
      if (env && env.cleanup) env.cleanup();
      canvas.remove();
    }
  }

  // ─────────────────────────── preview engine ───────────────────────────
  function scoreShouldLoop() {
    var p = S.project;
    return !!(p && p.score && p.score.is_preview_excerpt);
  }
  function audioTargetTime(t) {
    var P = S.playback;
    var start = scoreStart();
    var dur = P.audioDuration;
    if (dur && dur > 0.05) {
      if (scoreShouldLoop()) return ((start + t) % dur + dur) % dur;
      return Math.max(0, Math.min(dur - 0.04, start + t));
    }
    return start + t;
  }
  function mediaErrorText(err) {
    var code = err && err.code;
    if (code === 1) return t('加载被取消', 'loading aborted');
    if (code === 2) return t('网络错误', 'network error');
    if (code === 3) return t('音频解码失败', 'audio decode failed');
    if (code === 4) return t('格式不支持或文件无法读取', 'unsupported format or unreadable file');
    return t('未知错误', 'unknown error');
  }
  function updateMediaStatusUI() {
    if (!dom.mediaStatus || !S.project) return;
    var p = S.project, P = S.playback;
    clear(dom.mediaStatus);
    dom.mediaStatus.removeAttribute('title');
    function add(text, cls) { dom.mediaStatus.appendChild(h('span', { class: 'wb-ms-item ' + (cls || ''), text: text })); }
    // Audio
    var hasScore = !!p.score;
    var aSrc = hasScore ? scoreSrc() : null;
    if (!hasScore) add(t('配乐：未选择（静音）', 'Score: none (silent)'), 'muted');
    else if (!aSrc) {
      add(t('配乐：文件不在浏览器里', 'Score: file missing'), 'bad');
      dom.mediaStatus.appendChild(h('button', { class: 'wb-ms-link', type: 'button', text: t('去第 2 步重新选择', 'Fix in step 2'), onclick: function () { setActiveTab('models'); } }));
    } else if (P.audioState === 'error') {
      add(t('配乐：加载失败（画面可继续播放）', 'Score: failed to load (video can still play)'), 'bad');
      if (P.audioError) dom.mediaStatus.title = P.audioError;
    } else if (P.playing) {
      if (P.audio && !P.audio.paused && P.audio.readyState >= 2) add(t('配乐：播放中', 'Score: playing'), 'good');
      else if (P.audioState === 'loading' || !P.audioState) add(t('配乐：缓冲中…', 'Score: buffering…'), 'warn');
      else add(t('配乐：等待播放', 'Score: waiting'), '');
    } else if (P.audioState === 'loading') add(t('配乐：加载中…', 'Score: loading…'), 'warn');
    else if (P.audio && P.audio.readyState >= 2) {
      if (scoreShouldLoop() && P.audioDuration && scoreStart() + p.duration_s > P.audioDuration + 0.2) add(t('配乐：已就绪（预览片段自动循环）', 'Score: ready (preview loops)'), 'good');
      else add(t('配乐：已就绪', 'Score: ready'), 'good');
    } else add(t('配乐：准备中…', 'Score: preparing…'), '');
    dom.mediaStatus.appendChild(h('span', { class: 'wb-ms-sep', 'aria-hidden': 'true', text: '·' }));
    // Visual
    if (!p.visual || p.visual.kind === 'template') add(t('画面：模板背景', 'Visual: template'), '');
    else {
      var vSrc = visualSrc();
      if (!vSrc) add(t('画面：文件不在浏览器里', 'Visual: file missing'), 'bad');
      else if (P.videoError) add(t('画面：加载失败（已回退模板背景）', 'Visual: load failed (template fallback)'), 'bad');
      else if (p.visual.kind === 'video' && (!P.video || P.video.readyState < 2)) add(t('画面：加载中…', 'Visual: loading…'), 'warn');
      else if (p.visual.kind === 'image' && (!P.image || !P.image.complete)) add(t('画面：加载中…', 'Visual: loading…'), 'warn');
      else add(t('画面：' + (p.visual.kind === 'image' ? '图片已就绪' : '视频已就绪'), p.visual.kind === 'image' ? 'Visual: image ready' : 'Visual: video ready'), 'good');
    }
  }
  function ensureAudio() {
    var P = S.playback;
    var p = S.project;
    var src = scoreSrc();
    if (!src) {
      if (P.audio) { try { P.audio.pause(); } catch (e) {} P.audio = null; P.audioKey = null; }
      P.audioState = (p && p.score) ? 'missing' : 'none';
      P.audioDuration = 0; P.audioError = '';
      updateMediaStatusUI();
      return null;
    }
    if (P.audioKey !== src || !P.audio) {
      if (P.audio) { try { P.audio.pause(); } catch (e) {} }
      var audio = new Audio();
      audio.preload = 'auto';
      audio.playsInline = true;
      P.audio = audio; P.audioKey = src;
      P.audioState = 'loading'; P.audioDuration = 0; P.audioError = '';
      audio.addEventListener('loadedmetadata', function () {
        if (P.audio !== audio) return;
        P.audioDuration = (audio.duration && isFinite(audio.duration)) ? audio.duration : 0;
        audio.loop = scoreShouldLoop();
        if (audio.readyState >= 2) P.audioState = 'ready';
        if (P.playing && !audio.paused && audio.readyState >= 1) {
          var want = audioTargetTime(P.t);
          if (isFinite(want) && Math.abs(audio.currentTime - want) > 0.25) { try { audio.currentTime = want; } catch (e) {} }
        }
        updateMediaStatusUI();
      });
      audio.addEventListener('loadeddata', function () {
        if (P.audio !== audio) return;
        if (P.audioState === 'loading') P.audioState = 'ready';
        updateMediaStatusUI();
      });
      audio.addEventListener('canplay', function () {
        if (P.audio !== audio) return;
        if (P.audioState === 'loading') P.audioState = 'ready';
        if (P.playing && !audio.paused && audio.readyState >= 1) {
          var want = audioTargetTime(P.t);
          if (isFinite(want) && Math.abs(audio.currentTime - want) > 0.3) { try { audio.currentTime = want; } catch (e) {} }
        }
        updateMediaStatusUI();
      });
      audio.addEventListener('playing', function () { if (P.audio !== audio) return; P.audioState = 'ready'; P.audioError = ''; updateMediaStatusUI(); });
      audio.addEventListener('waiting', function () { if (P.audio !== audio) return; P.audioState = 'loading'; updateMediaStatusUI(); });
      audio.addEventListener('stalled', function () { if (P.audio !== audio) return; if (audio.readyState < 2) { P.audioState = 'loading'; updateMediaStatusUI(); } });
      audio.addEventListener('pause', function () { if (P.audio !== audio) return; updateMediaStatusUI(); });
      audio.addEventListener('ended', function () { if (P.audio !== audio) return; updateMediaStatusUI(); });
      audio.addEventListener('error', function () {
        if (P.audio !== audio) return;
        P.audioState = 'error';
        P.audioError = mediaErrorText(audio.error);
        updateMediaStatusUI();
        if (P.lastAudioErrorShown !== src) {
          P.lastAudioErrorShown = src;
          setBanner(t('配乐加载失败（', 'Score failed to load (') + P.audioError + t('）。画面仍可播放，但没有声音；请检查网络，或到第 2 步“配乐与画面”重新选择配乐。', '). Video can still play without sound; check your connection or re-choose the score in step 2 “Score & visual”.'), 'warn', [{ label: t('去配乐与画面', 'Fix in Score & visual'), onclick: function () { setActiveTab('models'); } }]);
        }
      });
      audio.src = src;
    }
    var a = P.audio;
    a.loop = scoreShouldLoop();
    if (p && p.score) a.volume = Math.max(0, Math.min(1, p.score.volume != null ? p.score.volume : 1));
    return a;
  }
  function ensureVideo() {
    var P = S.playback;
    var src = visualSrc();
    var isVideo = S.project && S.project.visual && S.project.visual.kind === 'video';
    if (!isVideo || !src) {
      if (P.video) { try { P.video.pause(); } catch (e) {} P.video.remove(); P.video = null; P.videoKey = null; }
      P.videoPainted = false;
      if (!isVideo) P.videoError = '';
      return null;
    }
    if (P.videoKey !== src) {
      if (P.video) { try { P.video.pause(); } catch (e) {} P.video.remove(); }
      var v = document.createElement('video');
      v.muted = true; v.playsInline = true; v.preload = 'auto'; v.loop = S.project.visual.loop !== false;
      v.src = src;
      v.style.cssText = 'position:absolute;width:1px;height:1px;opacity:0';
      dom.mediaBox.appendChild(v);
      P.video = v; P.videoKey = src; P.videoPainted = false; P.videoError = '';
      ['playing', 'seeked', 'timeupdate'].forEach(function (evt) {
        v.addEventListener(evt, function () { if (P.video !== v) return; if (v.readyState >= 2) P.videoPainted = true; });
      });
      v.addEventListener('loadeddata', function () { if (P.video !== v) return; P.videoError = ''; updateMediaStatusUI(); });
      v.addEventListener('canplay', function () { if (P.video !== v) return; P.videoError = ''; updateMediaStatusUI(); });
      v.addEventListener('playing', function () { if (P.video !== v) return; P.videoError = ''; updateMediaStatusUI(); });
      v.addEventListener('seeked', function () { if (P.video !== v) return; P.videoPainted = true; updateMediaStatusUI(); });
      v.addEventListener('error', function () {
        if (P.video !== v) return;
        P.videoError = mediaErrorText(v.error);
        updateMediaStatusUI();
        if (P.lastVideoErrorShown !== src) {
          P.lastVideoErrorShown = src;
          setBanner(t('画面加载失败（', 'Visual failed to load (') + P.videoError + t('）；预览会回退到模板背景，可到第 2 步重新选择画面。', '); preview falls back to the template background — re-choose the visual in step 2.'), 'warn', [{ label: t('去配乐与画面', 'Fix in Score & visual'), onclick: function () { setActiveTab('models'); } }]);
        }
      });
    }
    return P.video;
  }
  function ensureImage() {
    var P = S.playback;
    var src = visualSrc();
    var isImage = S.project && S.project.visual && S.project.visual.kind === 'image';
    if (!isImage || !src) { P.image = null; P.imageKey = null; return null; }
    if (P.imageKey !== src) {
      var img = new Image();
      img.onload = function () { P.videoError = ''; drawAt(P.t); updateMediaStatusUI(); };
      img.onerror = function () { P.videoError = t('图片加载失败', 'image load failed'); updateMediaStatusUI(); };
      img.src = src;
      P.image = img; P.imageKey = src; P.videoError = '';
    }
    return P.image;
  }
  function syncPreviewMedia() {
    ensureAudio(); ensureVideo(); ensureImage(); updateMediaStatusUI();
  }
  function togglePlay() { if (S.playback.playing) stopPlayback(); else startPlayback(); }
  function startPlayback() {
    var p = S.project, P = S.playback;
    if (!p || p.duration_s <= 0) return;
    if (P.playing) return;
    if (P.t >= p.duration_s - 0.05) P.t = 0;
    P.playing = true;
    P.playToken = (P.playToken || 0) + 1;
    var token = P.playToken;
    P.startWall = performance.now(); P.startT = P.t;
    updatePlayButton();
    var audio = ensureAudio();
    if (audio) {
      try {
        audio.loop = scoreShouldLoop();
        audio.volume = Math.max(0, Math.min(1, (p.score && p.score.volume != null) ? p.score.volume : 1));
        if (audio.readyState >= 1) {
          var want = audioTargetTime(P.t);
          try { audio.currentTime = want; } catch (e) {}
        }
        var pr = audio.play();
        if (pr && pr.catch) pr.catch(function (err) {
          if (P.playToken !== token || !P.playing) return;
          if (err && err.name === 'AbortError') return;
          P.audioState = 'error';
          P.audioError = (err && err.name === 'NotAllowedError') ? t('浏览器阻止了播放，请再点一次“播放”', 'Browser blocked playback — click Play again') : ((err && err.message) || String(err));
          updateMediaStatusUI();
        });
      } catch (err) {
        P.audioState = 'error'; P.audioError = (err && err.message) || String(err); updateMediaStatusUI();
      }
    }
    var video = ensureVideo();
    if (video) {
      try {
        if (video.readyState >= 1) {
          var vd = video.duration && isFinite(video.duration) ? video.duration : 0;
          if (vd) video.currentTime = P.t % vd;
        }
        var vp = video.play();
        if (vp && vp.catch) vp.catch(function (err) {
          if (P.playToken !== token || !P.playing) return;
          if (err && err.name === 'AbortError') return;
          P.videoError = (err && err.message) || String(err);
          updateMediaStatusUI();
        });
      } catch (err) { P.videoError = (err && err.message) || String(err); updateMediaStatusUI(); }
    }
    updateMediaStatusUI();
    P.raf = requestAnimationFrame(tickPlayback);
  }
  function stopPlayback(silent) {
    var P = S.playback;
    P.playing = false;
    P.playToken = (P.playToken || 0) + 1;
    cancelAnimationFrame(P.raf);
    if (P.audio) { try { P.audio.pause(); } catch (e) {} }
    if (P.video) { try { P.video.pause(); } catch (e) {} }
    updatePlayButton();
    updateMediaStatusUI();
  }
  function tickPlayback(ts) {
    var P = S.playback, p = S.project;
    if (!P.playing) return;
    // The wall clock is authoritative so a slow-loading or failed audio element can never
    // freeze the timeline, and looping a 25 s preview never rewinds the playhead.
    var tNow = P.startT + (ts - P.startWall) / 1000;
    if (tNow >= p.duration_s) { P.t = p.duration_s; drawAt(P.t); updateTimeUI(); stopPlayback(); return; }
    P.t = Math.max(0, tNow);
    if (P.audio && !P.audio.paused && P.audio.readyState >= 1 && P.audioDuration > 0) {
      var want = audioTargetTime(P.t);
      if (isFinite(want) && Math.abs(P.audio.currentTime - want) > 0.35) { try { P.audio.currentTime = want; } catch (e) {} }
    }
    if (P.video && P.video.readyState >= 2 && p.visual && p.visual.kind === 'video') {
      var vd = P.video.duration && isFinite(P.video.duration) ? P.video.duration : 0;
      if (vd) {
        var target = (p.visual.loop === false) ? Math.min(P.t, vd - 0.04) : (P.t % vd);
        if (Math.abs(P.video.currentTime - target) > 0.35) { try { P.video.currentTime = target; } catch (e) {} }
      }
    }
    drawAt(P.t); updateTimeUI();
    P.raf = requestAnimationFrame(tickPlayback);
  }
  function seekTo(tval) {
    var p = S.project, P = S.playback;
    var val = Math.max(0, Math.min(p.duration_s, Number(tval) || 0));
    P.t = val;
    if (P.playing) { P.startWall = performance.now(); P.startT = val; }
    var audio = ensureAudio();
    if (audio && audio.readyState >= 1) {
      try { audio.currentTime = audioTargetTime(val); } catch (e) {}
    }
    var video = ensureVideo();
    if (video && video.readyState >= 1) {
      var vd = video.duration && isFinite(video.duration) ? video.duration : 0;
      if (vd) {
        var target = (p.visual && p.visual.loop === false) ? Math.min(val, vd - 0.04) : (val % vd);
        try { video.currentTime = target; video.addEventListener('seeked', function once() { video.removeEventListener('seeked', once); drawAt(P.t); }); } catch (e) { drawAt(P.t); }
      }
    }
    drawAt(val); updateTimeUI(); updateMediaStatusUI();
  }
  function updatePlayButton() { if (dom.playBtn) dom.playBtn.textContent = S.playback.playing ? '⏸ ' + t('暂停', 'Pause') : '▶ ' + t('播放', 'Play'); }
  function updateTimeUI() {
    if (!dom.range || !S.project) return;
    var total = Math.max(0.01, S.project.duration_s || 0.01);
    var cur = Math.max(0, Math.min(total, Number(S.playback.t) || 0));
    dom.range.max = S.project.duration_s;
    if (document.activeElement !== dom.range) dom.range.value = S.playback.t;
    dom.time.textContent = fmtTime(S.playback.t) + ' / ' + fmtTime(S.project.duration_s);
    if (dom.tlPlayhead) dom.tlPlayhead.style.left = (cur / total * 100) + '%';
    (dom.tlShots || []).forEach(function (seg) {
      var s = Number(seg.dataset.start) || 0;
      var e = Number(seg.dataset.end) || 0;
      seg.classList.toggle('on', cur >= s && (cur < e || (e >= total && cur <= e)));
      seg.classList.toggle('past', cur >= e);
    });
    var info = document.getElementById('wb-stage-info');
    if (info) info.textContent = S.project.resolution.width + '×' + S.project.resolution.height + ' · ' + (S.project.fps || 24) + ' fps · ' + S.project.duration_s + ' s';
  }
  function paletteFor(key) {
    var pals = [['#24162e', '#7d3558', '#f0a3b8'], ['#122b35', '#1c6b72', '#f0c987'], ['#2a2118', '#7d4d2b', '#f4c879'], ['#1b203d', '#3d4e9b', '#9ec8f5'], ['#2c1826', '#a04763', '#ffd1a6'], ['#192b25', '#2e6a58', '#b9e6c7']];
    var hsh = 0; String(key || '').split('').forEach(function (ch) { hsh = ((hsh * 31) + ch.charCodeAt(0)) >>> 0; });
    return pals[hsh % pals.length];
  }
  function wrapText(ctx, text, maxWidth) {
    var out = [];
    String(text || '').split(/\r?\n/).forEach(function (para) {
      if (!para) { out.push(''); return; }
      var line = '';
      for (var i = 0; i < para.length; i++) {
        var ch = para[i];
        if (ctx.measureText(line + ch).width > maxWidth && line) { out.push(line); line = ch; }
        else line += ch;
      }
      if (line) out.push(line);
    });
    return out;
  }
  function roundRect(ctx, x, y, w, hh, r) {
    r = Math.min(r, w / 2, hh / 2);
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + hh, r); ctx.arcTo(x + w, y + hh, x, y + hh, r); ctx.arcTo(x, y + hh, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function activeShot(p, tt) {
    var shots = p.shots || [];
    for (var i = 0; i < shots.length; i++) { if (tt >= shots[i].start_s && tt < shots[i].start_s + shots[i].duration_s) return shots[i]; }
    return shots[shots.length - 1] || null;
  }
  function drawCover(ctx, media, W, H, fit, mediaW, mediaH) {
    if (!mediaW || !mediaH) return;
    var scale = fit === 'contain' ? Math.min(W / mediaW, H / mediaH) : Math.max(W / mediaW, H / mediaH);
    var dw = mediaW * scale, dh = mediaH * scale;
    var dx = (W - dw) / 2, dy = (H - dh) / 2;
    try { ctx.drawImage(media, dx, dy, dw, dh); } catch (e) {}
  }
  function drawFrameTo(ctx, p, tt, env) {
    if (!ctx || !p) return;
    var W = ctx.canvas.width, H = ctx.canvas.height;
    ctx.save(); ctx.clearRect(0, 0, W, H);
    var shot = activeShot(p, tt);
    var kind = env && env.kind || 'template';
    var drew = false;
    if (kind === 'video' && env.videoEl && env.videoEl.readyState >= 2) {
      // Hidden preview <video> elements may report readyState>=2 without a decoded frame
      // (which paints as pure black). At t=0 while paused keep the designed placeholder;
      // once playback/seek has advanced the element the frame is safe to draw.
      var previewFrameReady = !env.preview || env.playing || env.videoPainted || env.videoEl.currentTime > 0.02;
      if (previewFrameReady) {
        drawCover(ctx, env.videoEl, W, H, p.visual.fit || 'cover', env.videoEl.videoWidth, env.videoEl.videoHeight); drew = true;
      }
    } else if (kind === 'image' && env.imageEl && env.imageEl.complete && env.imageEl.naturalWidth) {
      drawCover(ctx, env.imageEl, W, H, p.visual.fit || 'cover', env.imageEl.naturalWidth, env.imageEl.naturalHeight); drew = true;
    }
    if (!drew) {
      var pal = paletteFor((p.theme && (p.theme.category_slug || p.theme.title)) || p.name);
      var g = ctx.createLinearGradient(0, 0, W, H);
      g.addColorStop(0, pal[0]); g.addColorStop(0.55, pal[1]); g.addColorStop(1, pal[0]);
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      var rg = ctx.createRadialGradient(W * 0.76, H * 0.24, 0, W * 0.76, H * 0.24, Math.max(W, H) * 0.68);
      rg.addColorStop(0, pal[2] + 'aa'); rg.addColorStop(1, 'transparent');
      ctx.fillStyle = rg; ctx.fillRect(0, 0, W, H);
      ctx.save(); ctx.globalAlpha = 0.15; ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(W * 0.16, H * 0.82, Math.min(W, H) * 0.34, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(W * 0.86, H * 0.18, Math.min(W, H) * 0.18, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      if (shot) {
        var sc = shot.scene || shot.title || '';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillStyle = 'rgba(255,255,255,0.86)';
        var sceneFs = Math.round(Math.min(W, H) * 0.045);
        ctx.font = '600 ' + sceneFs + 'px "Noto Serif SC", "Noto Sans SC", system-ui, sans-serif';
        var lines = wrapText(ctx, sc, W * 0.7).slice(0, 3);
        var lineH = sceneFs * 1.35;
        lines.forEach(function (line, i) { ctx.fillText(line, W / 2, H * 0.5 + (i - (lines.length - 1) / 2) * lineH); });
      }
    }
    // fade-in transition
    if (shot && shot.transition === 'fade' && shot.duration_s > 0.4) {
      var localT = tt - shot.start_s;
      if (localT >= 0 && localT < 0.35) { ctx.fillStyle = 'rgba(0,0,0,' + (1 - localT / 0.35).toFixed(3) + ')'; ctx.fillRect(0, 0, W, H); }
    }
    // subtle right-top marker
    var mk = Math.max(11, Math.round(Math.min(W, H) * 0.018));
    ctx.font = '600 ' + mk + 'px system-ui, "Noto Sans SC", sans-serif';
    ctx.textAlign = 'right'; ctx.textBaseline = 'top';
    ctx.fillStyle = 'rgba(255,255,255,0.62)';
    ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 4;
    ctx.fillText('AI 生成 · midicn Studio', W - mk * 1.4, mk * 1.2);
    ctx.shadowBlur = 0;
    // subtitles
    var sub = (p.subtitles || []).find(function (s) { return tt >= s.start_s && tt <= s.end_s && s.text; });
    if (sub) {
      var st = p.subtitle_style || subtitleStyle();
      var baseFs = Math.max(16, Number(st.size) || 44) * Math.min(W, H) / 720;
      var fs = Math.round(sub.role === 'title' ? baseFs * 1.12 : baseFs);
      ctx.font = '700 ' + fs + 'px "' + (st.font || 'Noto Serif SC') + '", "Noto Sans SC", system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      var maxW = W * 0.84;
      var ls = wrapText(ctx, sub.text, maxW);
      var lh = fs * 1.32;
      var pos = sub.position || (shot && shot.subtitle_position) || st.position || 'bottom';
      var centerY = pos === 'top' ? H * 0.17 : pos === 'center' ? H * 0.5 : H * 0.83;
      var totalH = (ls.length - 1) * lh;
      var widest = 0; ls.forEach(function (l) { widest = Math.max(widest, ctx.measureText(l).width); });
      if (st.bg && st.bg !== 'transparent') {
        ctx.fillStyle = st.bg;
        var padX = fs * 0.45, padY = fs * 0.3;
        roundRect(ctx, W / 2 - widest / 2 - padX, centerY - totalH / 2 - fs * 0.5 - padY, widest + padX * 2, totalH + fs * 1.0 + padY * 2, fs * 0.28); ctx.fill();
      }
      ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(2, fs * 0.085); ctx.strokeStyle = st.stroke || '#000';
      ctx.fillStyle = st.color || '#fff';
      ls.forEach(function (line, i) {
        var yy = centerY + (i - (ls.length - 1) / 2) * lh;
        ctx.strokeText(line, W / 2, yy); ctx.fillText(line, W / 2, yy);
      });
    }
    ctx.restore();
  }
  function drawAt(tt) {
    if (!dom.canvas || !S.project) return;
    var p = S.project;
    if (dom.canvas.width !== p.resolution.width || dom.canvas.height !== p.resolution.height) {
      dom.canvas.width = p.resolution.width; dom.canvas.height = p.resolution.height;
    }
    var P = S.playback;
    var env = { kind: p.visual ? p.visual.kind : 'template', videoEl: P.video, imageEl: P.image, preview: true, playing: !!P.playing, videoPainted: !!P.videoPainted };
    drawFrameTo(dom.ctx, p, tt, env);
    updateTimeUI();
  }
  function updatePreviewMeta() {
    if (!dom.previewTitle || !S.project) return;
    var p = S.project;
    dom.previewTitle.textContent = (themeTitleOf(p.theme) || p.name) + ' · ' + p.resolution.width + '×' + p.resolution.height + ' · ' + p.duration_s + ' s';
    var msgs = [];
    if (p.score) {
      if (scoreAssetMissing(p)) msgs.push(t('注意：配乐文件不在浏览器里，请到第 2 步重新选择或生成。', 'Note: the score file is not in this browser — re-choose or regenerate it in step 2.'));
      else msgs.push(t('配乐：', 'Score: ') + (scoreSummaryTitle(p) || p.score.model_name || '') + (p.score.is_preview_excerpt ? t('（25 秒站点预览片段，超出自动循环）', ' (25 s site preview, loops when longer)') : ''));
    }
    if (p.visual && p.visual.kind === 'video' && p.visual.src) msgs.push(t('画面：15 秒静音预告，自动循环。', 'Visual: 15 s muted teaser, loops automatically.'));
    if (visualAssetMissing(p)) msgs.push(t('注意：画面文件不在浏览器里，请到第 2 步重新选择或生成。', 'Note: the visual file is not in this browser — re-choose or regenerate it in step 2.'));
    if (p.provenance && p.provenance.ai_disclosure) msgs.push(p.provenance.ai_disclosure);
    if (p.notes) msgs.push(p.notes);
    if (pvisualPending(p)) msgs.push(t('注意：画面引用了待复核 MV 预告，导出会被锁定。', 'Note: visual references a pending MV teaser; export is locked.'));
    dom.previewNote.textContent = msgs.join(' ');
  }
  function pvisualPending(p) {
    if (!p.visual || !p.visual.src) return false;
    var mv = ((S.data.mvs && S.data.mvs.mvs) || []).find(function (m) { return m.preview === p.visual.src; });
    return !!(mv && mv.release_status !== 'open');
  }

  // ─────────────────────────── actions ───────────────────────────
  async function openDemo(id) {
    var d = ((S.data.demos && S.data.demos.projects) || []).find(function (x) { return x.id === id; });
    if (!d) return;
    S.themeSeq++;
    stopPlayback(); clearLocalMedia();
    S.project = applyDemo(d);
    S.playback.t = 0;
    resetLlmForProject(S.project);
    ensureLlmSlot(S.project); syncModelSlots(S.project);
    fillEnginePromptFromProject();
    scheduleSave(); renderAll();
    setBanner(t('已打开示例工程：', 'Demo project opened: ') + d.name + t('。这是 15 秒试装：配乐为 25 秒站点预览（自动循环），画面是 MV 预告，字幕为模板文案。', '. This is a 15 s demo: the score is a 25 s site preview (loops), the visual is an MV teaser, and subtitles are template copy.'), '');
  }
  function newBlank() {
    S.themeSeq++;
    stopPlayback(); clearLocalMedia();
    S.project = blankProject();
    S.playback.t = 0;
    resetLlmForProject(S.project);
    ensureLlmSlot(S.project); syncModelSlots(S.project);
    fillEnginePromptFromProject();
    scheduleSave(); setActiveTab('basic'); renderAll(); clearBanner();
  }
  function setThemeDetailGuard(p, req, tid) {
    return S.project === p && req === S.themeSeq && p && p.theme && p.theme.theme_id === tid;
  }
  function applyThemeBestPick(p, detail, tid) {
    if (!detail || !detail.published || p.score) return;
    var slug = detail.public_best_pick_slug || (detail.public_best_pick && detail.public_best_pick.model_slug);
    var a = assetById(tid + '__' + slug) || themeBestAsset(tid);
    if (a) { p.score = scoreFromAsset(a); if (a.preview) p.score.preview = a.preview; }
  }
  async function onThemeChange(tid) {
    if (!tid) { newBlank(); return; }
    var th = themeById(tid); if (!th) return;
    var p = S.project;
    if (!p) { p = makeProjectFromTheme(th, pipelineByIdForTheme(th)); S.project = p; }
    var req = ++S.themeSeq;
    stopPlayback(); clearLocalMedia(); S.playback.t = 0;
    p.theme = { theme_id: th.id, title: th.title || '', title_en: th.title_en || '', category_slug: th.category_slug || '', category_name: th.category_name || '', category_name_en: th.category_name_en || '', vocal: !!th.vocal, bpm: th.bpm == null ? null : th.bpm, keyscale: th.keyscale || null };
    var pipe = pipelineByIdForTheme(p.theme);
    p.pipeline_id = pipe ? pipe.id : 'blank'; p.pipeline_version = pipe ? pipe.version : '1.0.0';
    var tpl = getTemplate(pipe ? pipe.template_id : 'shots-3x5');
    applyTemplate(p, tpl, false);
    p.shots = makeShots(tpl, p.theme);
    p.name = defaultProjectName(p.theme);
    p.score = null;
    p.visual = defaultVisualForTheme(tid);
    p.subtitles = defaultSubtitles(themeTitleOf(p.theme), p.duration_s);
    if (!p.subtitle_style) p.subtitle_style = subtitleStyle();
    resetLlmForProject(p);
    updateVisualSlot(); syncModelSlots(p);
    fillEnginePromptFromProject();
    p.updated_at = nowIso(); scheduleSave(); renderAll(); clearBanner();
    var defaultScenes = p.shots.map(function (s) { return s.scene; });
    var detail = null;
    try {
      var r = await fetch(new URL('data/themes/' + tid + '.json', ROOT), { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      detail = await r.json();
      if (!setThemeDetailGuard(p, req, tid)) return;
      var scenes = (detail.mv_direction && detail.mv_direction.scenes) || [];
      p.shots.forEach(function (s, i) { if (scenes[i] && s.scene === defaultScenes[i]) s.scene = scenes[i]; });
      applyThemeBestPick(p, detail, tid);
    } catch (e) {
      if (!setThemeDetailGuard(p, req, tid)) return;
      if (th.published && !p.score) {
        var a = themeBestAsset(tid);
        if (a) p.score = scoreFromAsset(a);
      }
      syncModelSlots(p); scheduleSave();
      renderStoryboard(); renderModelSlots(); renderExport(); syncPreviewMedia(); drawAt(S.playback.t); updatePreviewMeta(); updateSummary(); renderStepNav();
      setBanner(t('已切换主题，但主题详情加载失败（', 'Topic switched, but loading topic details failed (') + ((e && e.message) || String(e)) + t('）；已载入基础主题卡，可刷新重试或手选素材。', '); the base topic card is loaded; reload to retry or pick assets manually.'), 'warn');
      return;
    }
    syncModelSlots(p); scheduleSave();
    renderStoryboard(); renderModelSlots(); renderExport(); syncPreviewMedia(); drawAt(S.playback.t); updatePreviewMeta(); updateSummary(); renderStepNav();
    if (p.score) setBanner(t('已切换主题并载入公开首选配乐；可在第 2 步“配乐与画面”替换，或继续下一步预览导出。', 'Topic switched and its public best-pick score loaded; swap it in step 2 “Score & visual”, or go on to preview and export.'), 'good');
    else setBanner(th.published ? t('已切换主题；该主题当前没有可用的开放配乐素材。', 'Topic switched; no open score asset is currently available for it.') : t('该主题尚未生成成品（batch-01 已发布 10/220）；已加载主题卡与默认分镜，可到第 2 步选择素材或上传配乐。', 'This topic has no generated outputs yet (10/220 published in batch-01); its topic card and default shots are loaded — pick an asset or upload a score in step 2.'), th.published ? 'good' : 'warn');
  }
  function onPipelineChange(pid) {
    var p = S.project; if (!p) return;
    stopPlayback();
    if (pid === 'blank') {
      p.pipeline_id = 'blank'; p.pipeline_version = '1.0.0';
      syncModelSlots(p); scheduleSave(); renderAll();
      setBanner(t('已切换为自由项目（无示范管线）；主题、模板、分镜与配乐保持不变。', 'Switched to a free project (no demo pipeline); topic, template, shots and score are kept.'), '', null);
      return;
    }
    var pipe = getPipeline(pid); if (!pipe) { renderBasic(); return; }
    p.pipeline_id = pid; p.pipeline_version = pipe.version;
    var tpl = getTemplate(pipe.template_id);
    applyTemplateKeepScenes(p, tpl); fitSubtitles(p);
    p.subtitle_style = p.subtitle_style || subtitleStyle();
    syncModelSlots(p); scheduleSave(); renderAll();
    setBanner(t('已切换示范管线：', 'Pipeline switched: ') + pipe.id + t('；分镜已按该管线模板重置，当前主题保留，可到第 2 步“配乐与画面”调整配乐与画面。', '; shots reset to its template, current topic kept; adjust score and visual in step 2 “Score & visual”.'), 'good');
  }
  function onTemplateChange(tid) {
    var p = S.project;
    if (tid === 'custom') return;
    var tpl = getTemplate(tid); if (!tpl) return;
    stopPlayback();
    applyTemplateKeepScenes(p, tpl); fitSubtitles(p);
    p.subtitle_style = p.subtitle_style || subtitleStyle();
    scheduleSave(); renderAll();
    setBanner(t('已应用分镜模板：', 'Storyboard template applied: ') + tpl.id + ' · ' + p.duration_s + ' s', 'good');
  }
  function exportProjectFile() {
    var p = S.project; p.updated_at = nowIso();
    downloadBlob(new Blob([JSON.stringify(p, null, 2)], { type: 'application/json' }), safeName(p.name) + '.midicn-project.json');
  }
  async function importProjectFile(file) {
    try {
      var txt = await file.text();
      var p = JSON.parse(txt);
      var errs = basicSchemaErrors(p);
      if (errs.length) throw new Error(errs.join('；'));
      S.themeSeq++;
      stopPlayback(); clearLocalMedia();
      S.project = p;
      if (!S.project.subtitle_style) S.project.subtitle_style = subtitleStyle();
      resetLlmUi();
      ensureLlmSlot(S.project); syncModelSlots(S.project);
      var restored = await restoreLocalMediaForProject(S.project);
      S.playback.t = 0;
      scheduleSave(); renderAll();
      var warns = [];
      if (p.visual && p.visual.local_name && !restored.visual && !S.local.visual) warns.push(t('项目引用了本地画面“' + p.visual.local_name + '”，请到“配乐与画面”重新选择文件后再导出。', 'Project references local visual “' + p.visual.local_name + '”; re-choose the file in Score & visual before export.'));
      if (p.score && (p.score.source === 'byok' || p.score.source === 'local-engine' || p.score.source === 'local-upload') && !restored.audio && !S.local.audio) warns.push(t('项目的本地配乐在浏览器缓存中找不到，请到“配乐与画面”重新上传或生成。', 'The project’s local score was not found in this browser’s cache; re-upload or regenerate it in Score & visual.'));
      var restoredNote = (restored.audio || restored.visual) ? t('已恢复浏览器中保存的本地配乐/画面文件。', 'Restored the locally saved score/visual file(s) from this browser.') : '';
      setBanner(t('已导入项目：', 'Project imported: ') + p.name + (warns.length ? '。' + warns.join(' ') : '') + (restoredNote ? ' ' + restoredNote : ''), warns.length ? 'warn' : 'good');
    } catch (e) {
      setBanner(t('导入失败：', 'Import failed: ') + ((e && e.message) || String(e)), 'bad');
    }
  }
  function basicSchemaErrors(p) {
    var errs = [];
    if (!p || typeof p !== 'object') return ['not an object'];
    if (p.schema !== 'midicn.studio.project/v1') errs.push('schema != midicn.studio.project/v1');
    ['id', 'name', 'pipeline_id', 'template_id'].forEach(function (k) { if (!p[k] || typeof p[k] !== 'string') errs.push('missing ' + k); });
    ['duration_s'].forEach(function (k) { if (!(Number(p[k]) > 0)) errs.push('invalid ' + k); });
    if (!p.resolution || !(p.resolution.width > 0) || !(p.resolution.height > 0)) errs.push('invalid resolution');
    if (!Array.isArray(p.shots) || !p.shots.length) errs.push('shots empty');
    if (!Array.isArray(p.subtitles)) errs.push('subtitles missing');
    if (!Array.isArray(p.model_slots)) errs.push('model_slots missing');
    if (!p.provenance || typeof p.provenance !== 'object') errs.push('provenance missing');
    return errs;
  }

  // ─────────────────────────── render all ───────────────────────────
  function renderAll() {
    if (!S.project) return;
    updateVisualSlot(); syncModelSlots(S.project);
    renderBanners();
    renderBasic(); renderStoryboard(); renderSubtitles(); renderModelSlots(); renderExport();
    syncPreviewMedia();
    if (S.playback.t > S.project.duration_s) S.playback.t = 0;
    drawAt(S.playback.t);
    updatePreviewMeta();
    updateSummary();
    updatePlayButton();
    renderTimeline();
    renderStepNav();
  }

  async function initProject() {
    var skipQuery = false;
    try { skipQuery = sessionStorage.getItem(SESSION_SKIP_QUERY) === '1'; sessionStorage.removeItem(SESSION_SKIP_QUERY); } catch (e) {}
    var params = skipQuery ? new URLSearchParams('') : new URLSearchParams(location.search);
    var wantDemo = params.get('demo');
    var wantTheme = params.get('theme');
    var wantPipe = params.get('pipeline');
    var wantModel = params.get('model');
    var wantPanel = params.get('panel');
    var wantAsset = params.get('asset');
    var wantMv = params.get('mv');
    function finishDeepLink() {
      if (wantPanel === 'model') {
        setActiveTab('models');
        setTimeout(function () {
          var el = document.getElementById('wb-models');
          if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
        }, 80);
      }
    }
    if (wantDemo) {
      var d = ((S.data.demos && S.data.demos.projects) || []).find(function (x) { return x.id === wantDemo || x.theme.theme_id === wantDemo; });
      if (d) { await openDemo(d.id); finishDeepLink(); return; }
    }
    if (wantTheme) { await onThemeChange(wantTheme); finishDeepLink(); return; }
    if (wantPipe) {
      if (wantPipe === 'blank') { newBlank(); finishDeepLink(); return; }
      var pipe = getPipeline(wantPipe);
      if (pipe) {
        await onThemeChange(pipe.theme_id);
        if (S.project) onPipelineChange(pipe.id);
        finishDeepLink(); return;
      }
      setBanner(t('找不到管线：', 'Pipeline not found: ') + wantPipe + t('；已载入默认项目。', '; loaded the default project instead.'), 'warn');
    }
    if (wantModel) {
      var modelAssets = ((S.data.library && S.data.library.assets) || []).filter(function (x) {
        return x.release_status === 'open' && x.qa_status === 'pass' && (x.model_slug === wantModel || x.model_id === wantModel);
      });
      modelAssets.sort(function (a, b) {
        return ((b.is_best_pick ? 1 : 0) - (a.is_best_pick ? 1 : 0)) || ((Number(b.total) || 0) - (Number(a.total) || 0));
      });
      var ma = modelAssets[0];
      var modelInfo = ((S.data.licenses && S.data.licenses.models) || []).find(function (x) { return x.slug === wantModel; });
      if (!ma) {
        newBlank();
        setBanner(t('模型 ', 'Model ') + (modelInfo ? modelInfo.name : wantModel) + t(' 在 batch-01 暂无开放下载曲目（该模型曲目均为 pending_review：许可挂起的仅可试听，内容挂起的已撤下试听）。可到素材库查看原因，或到部署页按本地部署指导自行生成。', ' has no open downloadable track in batch 01 (its tracks are pending_review: licence-held ones are listen-only; content-held ones are withdrawn). Check the library for reasons, or follow the deploy guide to generate locally.'), 'warn', [
          { label: t('去素材库看试听', 'Audition in library'), onclick: function () { location.href = new URL('library.html?model=' + encodeURIComponent(wantModel), ROOT).href; } },
          { label: t('去部署指导', 'Deploy guide'), onclick: function () { location.href = new URL('deploy/', ROOT).href; } }
        ]);
        finishDeepLink(); return;
      }
      var thM = themeById(ma.theme_id);
      if (!thM) { newBlank(); setBanner(t('找不到模型曲目所属主题：', 'Theme not found for model asset: ') + ma.theme_id, 'bad'); finishDeepLink(); return; }
      S.project = makeProjectFromTheme(thM, pipelineByIdForTheme(thM));
      await onThemeChange(ma.theme_id);
      if (S.project && S.project.theme && S.project.theme.theme_id === ma.theme_id) {
        S.project.score = scoreFromAsset(ma); S.project.score.preview = ma.preview;
        afterScoreChange(); saveDraftNow();
        setBanner(t('已按模型「', 'Loaded for model "') + (modelInfo ? modelInfo.name : wantModel) + t('」载入开放曲目 ', '": open track ') + ma.asset_id + t('（主题 ', ' (topic ') + ma.theme_id + t('）；可在第 2 步“配乐与画面”替换或继续导出。', '); swap it in step 2 “Score & visual” or continue to export.'), 'good');
      }
      finishDeepLink(); return;
    }
    if (wantAsset) {
      var a = assetById(wantAsset);
      if (!a) { newBlank(); setBanner(t('找不到素材：', 'Asset not found: ') + wantAsset, 'bad'); finishDeepLink(); return; }
      if (a.release_status !== 'open') { newBlank(); setBanner(t('素材 ', 'Asset ') + a.asset_id + t(' 为 pending_review（待人工复核），已锁定，不能加入工作台或导出。', ' is pending_review (awaiting human review) and locked from the workbench/export.'), 'warn'); finishDeepLink(); return; }
      var th = themeById(a.theme_id);
      if (!th) { newBlank(); setBanner(t('找不到素材所属主题：', 'Topic not found for asset: ') + a.theme_id, 'bad'); finishDeepLink(); return; }
      S.project = makeProjectFromTheme(th, pipelineByIdForTheme(th));
      await onThemeChange(a.theme_id);
      if (S.project && S.project.theme && S.project.theme.theme_id === a.theme_id) {
        S.project.score = scoreFromAsset(a); S.project.score.preview = a.preview;
        afterScoreChange(); saveDraftNow();
        setBanner(t('已把素材 ', 'Added asset ') + a.asset_id + t(' 设为配乐；可继续修改模板、画面和字幕。', ' as score; edit template, visual and subtitles as needed.'), 'good');
      }
      finishDeepLink(); return;
    }
    if (wantMv) {
      var m = mvByTheme(wantMv);
      if (!m) { newBlank(); setBanner(t('找不到 MV：', 'MV not found: ') + wantMv, 'bad'); finishDeepLink(); return; }
      if (m.release_status !== 'open') { newBlank(); setBanner(t('主题 ', 'Theme ') + wantMv + t(' 的 MV 为 pending_review，已锁定，不能作为画面导出。', ' MV is pending_review and locked from visual export.'), 'warn'); finishDeepLink(); return; }
      await onThemeChange(wantMv);
      if (S.project && S.project.theme && S.project.theme.theme_id === wantMv) {
        clearLocalVisualOnly();
        S.project.visual = { kind: 'video', src: m.preview, muted: true, loop: true, fit: 'cover', local_name: null, sha256: null };
        afterVisualChange(); saveDraftNow();
        setBanner(t('已把主题 MV 预告设为画面；配乐为公开首选预览，请按需替换。', 'MV teaser set as visual; score is the public best-pick preview — replace as needed.'), 'good');
      }
      finishDeepLink(); return;
    }
    var draft = loadDraft();
    if (draft) {
      S.project = draft; if (!S.project.subtitle_style) S.project.subtitle_style = subtitleStyle();
      resetLlmUi();
      ensureLlmSlot(S.project); syncModelSlots(S.project); S.draftRestored = true;
      var restoredDraft = await restoreLocalMediaForProject(S.project);
      renderAll();
      var draftActions = [{ label: t('新建空白项目', 'New blank project'), onclick: function () { localStorage.removeItem(LS_DRAFT); newBlank(); } }];
      var needsLocalAudio = S.project.score && ['local-upload', 'byok', 'local-engine'].indexOf(S.project.score.source) >= 0 && !S.local.audio;
      var needsLocalVisual = S.project.visual && S.project.visual.kind !== 'template' && S.project.visual.local_name && !S.project.visual.src && !S.local.visual;
      if (needsLocalAudio || needsLocalVisual) {
        draftActions.unshift({ label: t('去配乐与画面重新选择', 'Fix in Score & visual'), onclick: function () { setActiveTab('models'); } });
        setBanner(t('已恢复上次的草稿，但上次保存在浏览器里的本地配乐或画面文件找不到了；请到“配乐与画面”重新选择/上传，或重新生成。', 'Restored your draft, but the locally stored score/visual file is no longer available in this browser; re-choose it or regenerate in Score & visual.'), 'warn', draftActions);
      } else if (restoredDraft.audio || restoredDraft.visual) {
        setBanner(t('已恢复上次的草稿，并恢复了本地保存的配乐/画面文件，可以继续试听或导出。', 'Restored your draft together with the locally saved score/visual files — you can preview or export again.'), 'good', draftActions);
      } else {
        setBanner(t('已恢复上次保存在本浏览器的草稿；新开项目可点“新建空白项目”。', 'Restored the draft saved in this browser; use “New blank project” to start fresh.'), '', draftActions);
      }
      finishDeepLink(); return;
    }
    // default: first batch-01 demo if available
    var firstDemo = ((S.data.demos && S.data.demos.projects) || [])[0];
    if (firstDemo) {
      S.project = applyDemo(firstDemo); S.playback.t = 0;
      resetLlmUi(); ensureLlmSlot(S.project); syncModelSlots(S.project);
      fillEnginePromptFromProject();
      renderAll();
      setBanner(t('已载入一个 15 秒示例工程：点中间“播放”就能试听；也可点左侧“1 选主题”换主题。配乐为 25 秒站点预览（自动循环），字幕为模板文案。', 'Loaded a 15 s demo project: press Play to preview, or use “1 Topic” to switch topics. The score is a 25 s site preview (loops) and captions are template copy.'), 'good');
    } else { newBlank(); }
    finishDeepLink();
  }

  async function boot() {
    try {
      var files = await Promise.all(['home.json', 'themes_index.json', 'library.json', 'mvs.json', 'licenses.json', 'downloads.json', 'pipelines.json', 'demo-projects.json'].map(fetchJSON));
      S.data = { home: files[0], themes_index: files[1], library: files[2], mvs: files[3], licenses: files[4], downloads: files[5], pipelines: files[6], demos: files[7] };
      S.loaded = true;
      LANG = document.documentElement.dataset.lang === 'en' ? 'en' : 'zh';
      // restore session-only keys
      try { S.apiKeys['llm-assistant'] = sessionStorage.getItem(SESSION_PREFIX + 'llm-assistant') || ''; S.apiKeys['score-api'] = sessionStorage.getItem(SESSION_PREFIX + 'score-api') || ''; } catch (e) {}
      mount();
      await initProject();
      updateEnginePill();
      checkEngine(false);
    } catch (e) {
      var root = document.getElementById('wb-root');
      if (root) {
        clear(root);
        root.appendChild(h('div', { class: 'wb-error', role: 'alert' },
          h('b', { text: t('工作台加载失败', 'Workbench failed to load') }),
          h('p', { text: ((e && e.message) || String(e)) + ' · ' + t('请检查网络后重试，或通过站点地址访问 /workbench/。', 'Check your connection and retry, or open /workbench/ via the site.') }),
          h('button', { class: 'wb-btn primary', type: 'button', text: t('刷新重试', 'Reload'), onclick: function () { location.reload(); } })
        ));
      }
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();