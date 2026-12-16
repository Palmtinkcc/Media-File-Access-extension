// Name: File Access
// ID: fileaccess
// Description: เข้าถึงไฟล์/โฟลเดอร์ในเครื่อง อ่าน metadata และเตรียมไฟล์ให้ใช้งานใน TurboWarp
// License: MIT
// หมายเหตุ: เทคนิคแสดงภาพวิดีโอบนตัวละคร (VideoSkin) ปรับมาจากส่วนเสริม Video ของ LilyMakesThings (MIT AND LGPL-3.0)

(function (Scratch) {
  'use strict';
  if (!Scratch.extensions.unsandboxed) {
    throw new Error('ต้องโหลดส่วนเสริมนี้แบบ Unsandboxed');
  }

  // ---------- จดจำโฟลเดอร์ (IndexedDB) ----------
  const DB = 'tw-fileaccess', STORE = 'handles', KEY = 'root';
  const openDB = () => new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const idb = async (mode, fn) => {
    const db = await openDB();
    return new Promise((res, rej) => {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
  };

  // ---------- state ----------
  let root = null;      // โหมดเต็ม (อ่าน/เขียน) ผ่าน File System Access API
  let vfs = null;       // โหมดสำรอง (อ่านอย่างเดียว) ผ่านตัวเลือกไฟล์ของระบบ
  let vdirs = new Set();
  let vname = '';
  let cwd = [];
  let lastError = '';

  const ensurePerm = async (h, write) => {
    const opt = { mode: write ? 'readwrite' : 'read' };
    if ((await h.queryPermission(opt)) === 'granted') return true;
    return (await h.requestPermission(opt)) === 'granted';
  };
  const needRoot = () => {
    if (!root) throw new Error(vfs ? 'โหมดนี้อ่านได้อย่างเดียว (เขียน/สร้าง/ลบไม่ได้)' : 'ยังไม่ได้เลือกโฟลเดอร์หลัก');
  };

  // ---------- path ----------
  const parse = (p) => {
    p = String(p).replace(/\\/g, '/');
    const parts = p.startsWith('/') ? [] : [...cwd];
    for (const s of p.split('/')) {
      if (!s || s === '.') continue;
      if (s === '..') { parts.pop(); continue; }
      parts.push(s);
    }
    return parts;
  };
  const dirCache = new Map();   // path → DirectoryHandle (ไม่ต้องไล่เปิดทีละชั้นทุกครั้ง)
  const listCache = new Map();  // path → { t, p } ผลรายการโฟลเดอร์ช่วงสั้นๆ
  const arrCache = new Map();   // path → { json, checked } ผลบล็อก 'รายการใน (array)'
  const dirHandle = async (parts, create) => {
    needRoot();
    let d = root, i = 0;
    for (let n = parts.length; n > 0; n--) {
      const c = dirCache.get(parts.slice(0, n).join('/'));
      if (c) { d = c; i = n; break; }
    }
    for (; i < parts.length; i++) {
      d = await d.getDirectoryHandle(parts[i], { create });
      dirCache.set(parts.slice(0, i + 1).join('/'), d);
    }
    return d;
  };
  const fileHandle = async (path, create) => {
    const parts = parse(path);
    const name = parts.pop();
    if (!name) throw new Error('path ว่าง');
    const d = await dirHandle(parts, create);
    return d.getFileHandle(name, { create });
  };
  const getFile = async (path) => {
    if (vfs) {
      const f = vfs.get(parse(path).join('/'));
      if (!f) throw new Error('ไม่พบไฟล์: ' + path);
      return f;
    }
    return (await fileHandle(path, false)).getFile();
  };

  // ---------- โหมดสำรอง: ตัวเลือกไฟล์ของระบบ (ใช้ได้ใน exe / มือถือ / เบราว์เซอร์ทุกตัว) ----------
  const vIsDir = (parts) => parts.length === 0 || vdirs.has(parts.join('/'));
  const vList = (parts) => {
    const base = parts.join('/');
    const direct = (k) => { const i = k.lastIndexOf('/'); return (i < 0 ? '' : k.slice(0, i)) === base; };
    const out = [];
    for (const d of vdirs) if (direct(d)) out.push({ name: d.slice(d.lastIndexOf('/') + 1), kind: 'directory' });
    for (const k of vfs.keys()) if (direct(k)) out.push({ name: k.slice(k.lastIndexOf('/') + 1), kind: 'file' });
    return out;
  };
  const loadVirtual = (files, folder) => {
    vfs = new Map(); vdirs = new Set(); let name = '';
    for (const f of files) {
      const seg = ((folder && f.webkitRelativePath) || f.name).split('/');
      if (folder && seg.length > 1) { name = seg.shift(); }
      vfs.set(seg.join('/'), f);
      for (let i = 1; i < seg.length; i++) vdirs.add(seg.slice(0, i).join('/'));
    }
    vname = name || 'ไฟล์ที่เลือก';
    root = null; cwd = []; onRootChanged();
  };
  const pickFiles = (folder) => new Promise((res) => {
    const i = document.createElement('input');
    i.type = 'file';
    if (folder) i.webkitdirectory = true; else i.multiple = true;
    i.style.display = 'none';
    let done = false;
    const onFocus = () => setTimeout(fin, 2000);
    function fin() {
      if (done) return;
      done = true;
      window.removeEventListener('focus', onFocus);
      const files = Array.from(i.files || []);
      i.remove();
      res(files);
    }
    i.addEventListener('change', fin);
    i.addEventListener('cancel', fin);
    window.addEventListener('focus', onFocus);
    document.body.appendChild(i);
    i.click();
  });

  const errMsg = (e) => {
    const m = (e && e.message) || String(e);
    switch (e && e.name) {
      case 'NotFoundError': return 'ไม่พบไฟล์หรือโฟลเดอร์';
      case 'NotAllowedError':
      case 'SecurityError': return 'ไม่ได้รับอนุญาตเข้าถึง (เลือกโฟลเดอร์ใหม่ หรือเรียกที่จำไว้ด้วยการกดบล็อกเอง)';
      case 'TypeMismatchError': return 'ชนิดไม่ตรง (ใช้ไฟล์แทนโฟลเดอร์ หรือกลับกัน)';
      case 'NoModificationAllowedError': return 'แก้ไขไม่ได้ (ไฟล์อาจถูกโปรแกรมอื่นเปิดใช้อยู่)';
      case 'InvalidModificationError': return 'ลบไม่ได้ (โฟลเดอร์ถูกใช้งานอยู่)';
      case 'QuotaExceededError': return 'พื้นที่ไม่พอ';
      default: return m;
    }
  };
  const safe = async (fn, fallback = '') => {
    try { lastError = ''; return await fn(); }
    catch (e) {
      lastError = errMsg(e);
      if (e && (e.name === 'NotFoundError' || e.name === 'InvalidStateError')) dirCache.clear(); // handle อาจเก่าแล้ว
      return fallback;
    }
  };

  const LIST_TTL = 500, MAX_DATAURI = 50 * 1024 * 1024;
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  const isMissing = (e) => !!e && (e.name === 'NotFoundError' || e.name === 'TypeMismatchError');
  // คืน 'file' | 'directory' | null (ไม่มี) — "ไม่มี" เป็นคำตอบปกติ ไม่ถือเป็นข้อผิดพลาด
  const kindOf = async (path) => {
    const parts = parse(path);
    if (vfs) {
      const k = parts.join('/');
      if (k === '' || vdirs.has(k)) return 'directory';
      return vfs.has(k) ? 'file' : null;
    }
    const name = parts.pop();
    if (!name) { needRoot(); return 'directory'; }
    let d;
    try { d = await dirHandle(parts, false); } catch (e) { if (isMissing(e)) return null; throw e; }
    try { await d.getFileHandle(name); return 'file'; } catch (e) { if (!isMissing(e)) throw e; }
    try { await d.getDirectoryHandle(name); return 'directory'; } catch (e) { if (!isMissing(e)) throw e; }
    return null;
  };
  // รายการโฟลเดอร์ (JSON เรียงตามชื่อ) แชร์ผลลัพธ์ถ้าเรียกซ้ำในเวลาสั้นๆ
  const listDir = (parts) => {
    const key = parts.join('/'), now = Date.now(), c = listCache.get(key);
    if (c && now - c.t < LIST_TTL) return c.p;
    const p = (async () => {
      if (vfs) {
        if (!vIsDir(parts)) throw new Error('ไม่พบโฟลเดอร์: /' + key);
        return JSON.stringify(vList(parts).sort(byName));
      }
      const d = await dirHandle(parts, false);
      const list = [];
      for await (const [name, h] of d.entries()) list.push({ name, kind: h.kind });
      return JSON.stringify(list.sort(byName));
    })();
    listCache.set(key, { t: now, p });
    p.catch(() => { const cur = listCache.get(key); if (cur && cur.p === p) listCache.delete(key); });
    return p;
  };
  // เขียนไฟล์แบบปลอดภัย: ถ้าล้มเหลวให้ยกเลิก ไม่ทิ้งไฟล์ค้าง/ล็อกไว้
  const writeTo = async (fh, fn, opts) => {
    const w = await fh.createWritable(opts);
    try { await fn(w); await w.close(); }
    catch (e) { try { await w.abort(); } catch (_) { /* ignore */ } throw e; }
  };

  // ---------- ID3 ----------
  const u32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  const sync = (b, i) => (b[i] << 21) | (b[i + 1] << 14) | (b[i + 2] << 7) | b[i + 3];
  const ascii = (b, i, n) => String.fromCharCode(...b.subarray(i, i + n));
  const ENC = ['windows-1252', 'utf-16', 'utf-16be', 'utf-8'];
  const decode = (b, enc) =>
    new TextDecoder(ENC[enc] || 'utf-8').decode(b).replace(/\0+$/g, '').replace(/\uFEFF/g, '');
  const termIndex = (b, from, enc) => {
    if (enc === 1 || enc === 2) {
      for (let i = from; i + 1 < b.length; i += 2) if (b[i] === 0 && b[i + 1] === 0) return i + 2;
      return b.length;
    }
    const i = b.indexOf(0, from);
    return i < 0 ? b.length : i + 1;
  };
  const FIELDS = {
    TIT2: 'title', TT2: 'title', TPE1: 'artist', TP1: 'artist', TALB: 'album', TAL: 'album',
    TYER: 'year', TYE: 'year', TDRC: 'year', TRCK: 'track', TRK: 'track', TCON: 'genre', TCO: 'genre', TBPM: 'bpm', TBP: 'bpm'
  };

  // ยกเลิก unsynchronisation (FF 00 → FF)
  const unsync = (b) => {
    const o = new Uint8Array(b.length);
    let n = 0;
    for (let i = 0; i < b.length; i++) { o[n++] = b[i]; if (b[i] === 0xFF && b[i + 1] === 0) i++; }
    return o.subarray(0, n);
  };
  const readID3 = async (file) => {
    const out = { tags: {}, cover: null };
    const h = new Uint8Array(await file.slice(0, 10).arrayBuffer());
    if (ascii(h, 0, 3) !== 'ID3') return out;
    const ver = h[3];
    const size = sync(h, 6);
    let buf = new Uint8Array(await file.slice(10, 10 + size).arrayBuffer());
    if (ver <= 3 && (h[5] & 0x80)) buf = unsync(buf);
    let pos = 0, coverType = -1;
    if (h[5] & 0x40) pos = ver === 4 ? sync(buf, 0) : u32(buf, 0) + 4;
    const idLen = ver === 2 ? 3 : 4, hLen = ver === 2 ? 6 : 10;
    while (pos + hLen <= buf.length) {
      const id = ascii(buf, pos, idLen);
      if (!/^[A-Z0-9]+$/.test(id)) break;
      const fs = ver === 2 ? (buf[pos + 3] << 16) | (buf[pos + 4] << 8) | buf[pos + 5]
        : ver === 4 ? sync(buf, pos + 4) : u32(buf, pos + 4);
      let data = buf.subarray(pos + hLen, pos + hLen + fs);
      const fl = ver >= 3 ? buf[pos + 9] : 0;
      pos += hLen + fs;
      if (ver === 3 && (fl & 0xC0)) continue;   // บีบอัด/เข้ารหัส อ่านไม่ได้
      if (ver === 4) {
        if (fl & 0x0C) continue;
        if (fl & 0x01) data = data.subarray(4); // data length indicator
        if (fl & 0x02) data = unsync(data);
      }
      if (!data.length) continue;
      if (FIELDS[id]) {
        if (!out.tags[FIELDS[id]]) {
          // ค่าหลายค่าถูกคั่นด้วย \0 → รวมเป็นข้อความเดียว
          out.tags[FIELDS[id]] = decode(data.subarray(1), data[0]).split('\0').filter(Boolean).join(', ');
        }
      } else if (id === 'APIC' || id === 'PIC') {
        const enc = data[0];
        let mime, i;
        if (id === 'PIC') {
          const f = ascii(data, 1, 3).toLowerCase();
          mime = 'image/' + (f === 'jpg' ? 'jpeg' : f);
          i = 4;
        } else {
          const e = data.indexOf(0, 1);
          if (e < 0) continue;
          mime = ascii(data, 1, e - 1) || 'image/jpeg';
          if (mime === 'image/jpg') mime = 'image/jpeg';
          i = e + 1;
        }
        const ptype = data[i];
        i++;
        i = termIndex(data, i, enc); // description
        // เลือกภาพปกหน้า (ชนิด 3) ก่อน ถ้าไม่มีใช้ภาพแรกที่เจอ
        if (i < data.length && (!out.cover || (ptype === 3 && coverType !== 3))) {
          out.cover = new Blob([data.subarray(i)], { type: mime });
          coverType = ptype;
        }
      }
    }
    return out;
  };

  const toDataURI = (blob) => new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });

  // อ่านความยาว/ขนาดภาพ จาก URL ที่มีอยู่แล้ว (ใช้ <video> ตัวเดียวรองรับทั้งเสียงและวิดีโอ)
  const probeMedia = (url) => new Promise((res, rej) => {
    const el = document.createElement('video');
    const done = (fn, v) => { clearTimeout(t); el.removeAttribute('src'); el.load(); fn(v); };
    const t = setTimeout(() => done(rej, new Error('อ่านข้อมูลสื่อไม่สำเร็จ (timeout)')), 10000);
    el.preload = 'metadata';
    el.onloadedmetadata = () => done(res, {
      duration: isFinite(el.duration) ? el.duration : 0, width: el.videoWidth || 0, height: el.videoHeight || 0
    });
    el.onerror = () => done(rej, new Error('เบราว์เซอร์อ่านไฟล์สื่อนี้ไม่ได้'));
    el.src = url;
  });

  // ================= เครื่องเล่น / cache / visualizer =================
  const AS = Scratch.ArgumentType.STRING, AN = Scratch.ArgumentType.NUMBER;
  const BC = Scratch.BlockType.COMMAND, BR = Scratch.BlockType.REPORTER, BB = Scratch.BlockType.BOOLEAN;
  const Cast = Scratch.Cast;
  const clampInt = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.floor(Cast.toNumber(v)) || lo));
  const vm = Scratch.vm, runtime = vm.runtime, renderer = vm.renderer;

  // โหลดส่วนเสริมซ้ำ (เช่นโหลดโปรเจกต์ใหม่) → เก็บกวาดของรอบก่อนไม่ให้ซ้อนกัน
  if (window.__twFileAccessDispose) { try { window.__twFileAccessDispose(); } catch (e) { /* ignore */ } }

  // <video> ตัวเดียวใช้เล่นได้ทั้งเสียงและวิดีโอ (เสียงกับภาพจึง sync กันเสมอ)
  const container = document.createElement('div');
  container.style.cssText = 'pointer-events:none;position:absolute;opacity:0;width:0;height:0;visibility:hidden';
  container.setAttribute('aria-hidden', 'true');
  document.body.appendChild(container);
  const media = document.createElement('video');
  media.width = 1; media.height = 1;
  media.playsInline = true;
  media.preload = 'auto';
  media.tabIndex = -1;
  container.appendChild(media);

  let curPath = '', queue = [], qi = -1, loopMode = 'off', coverUrl = '', sessionTok = 0, loadTok = 0;
  let skin = null, frameWait = false;

  // ---------- cache: ไม่สร้าง blob URL / ไม่อ่านแท็กซ้ำ ----------
  const MAX_URLS = 6, MAX_META = 60;
  const urlCache = new Map();
  const metaCache = new Map();
  const keyOf = (path) => parse(path).join('/');
  const absPath = (path) => '/' + keyOf(path);
  const dropURL = (url) => { if (media.src !== url) URL.revokeObjectURL(url); };
  const fileURL = async (path) => {
    const key = keyOf(path);
    const f = await getFile(path);
    const c = urlCache.get(key);
    if (c && c.size === f.size && c.mtime === f.lastModified) {
      urlCache.delete(key); urlCache.set(key, c); // ย้ายไปท้าย (ใช้ล่าสุด)
      return c.url;
    }
    if (c) { urlCache.delete(key); dropURL(c.url); }
    const url = URL.createObjectURL(f); // อ้างอิงไฟล์บนดิสก์ ไม่โหลดทั้งไฟล์เข้าแรม
    urlCache.set(key, { url, size: f.size, mtime: f.lastModified });
    while (urlCache.size > MAX_URLS) {
      let k;
      for (const x of urlCache.keys()) if (!pre.has(x)) { k = x; break; } // ข้ามไฟล์ที่โหลดล่วงหน้าไว้
      if (k === undefined) break;
      dropURL(urlCache.get(k).url);
      urlCache.delete(k);
    }
    return url;
  };
  const getMeta = async (path) => {
    const key = keyOf(path), now = Date.now();
    const c = metaCache.get(key);
    if (c && now - c.checked < 3000) return c;
    const f = await getFile(path);
    if (c && c.size === f.size && c.mtime === f.lastModified) { c.checked = now; return c; }
    const { tags, cover } = await readID3(f);
    const e = { size: f.size, mtime: f.lastModified, tags, cover, coverURI: null, checked: now };
    metaCache.set(key, e);
    if (metaCache.size > MAX_META) metaCache.delete(metaCache.keys().next().value);
    return e;
  };

  // --- เส้นทางเร็วสำหรับบล็อก metadata ที่ถูกเรียกถี่ทุกเฟรม ---
  // มีในแคชแล้ว → คืนค่าแบบ sync ทันที (ไม่ต้องรอข้ามเฟรม) แล้วค่อยตรวจไฟล์ซ้ำเบื้องหลัง
  const META_FRESH = 3000;
  const metaBusy = new Map();   // key → promise ของการอ่านที่กำลังทำอยู่ (เรียกซ้ำในเฟรมเดียวกันใช้ร่วมกัน)
  const infoCache = new Map();  // key → { json, checked } ข้อมูลไฟล์พื้นฐาน
  const loadMeta = (path) => {
    const key = keyOf(path);
    let p = metaBusy.get(key);
    if (!p) {
      p = getMeta(path);
      metaBusy.set(key, p);
      const clr = () => { if (metaBusy.get(key) === p) metaBusy.delete(key); };
      p.then(clr, clr);
    }
    return p;
  };
  const peekMeta = (path) => {
    const key = keyOf(path), c = metaCache.get(key);
    if (!c) return null;
    if (Date.now() - c.checked >= META_FRESH) {
      loadMeta(path).catch(() => { if (metaCache.get(key) === c) metaCache.delete(key); }); // ไฟล์หาย/อ่านไม่ได้ → ให้รอบหน้าไปทางช้างานแล้วแจ้งข้อผิดพลาด
    }
    return c;
  };

  // รายการโฟลเดอร์แบบ array ซ้อน array: [ชื่อ(ไม่มีนามสกุล), นามสกุล, ชื่อเพลง, ศิลปิน, อัลบั้ม, BPM, ปี, แทร็ก, แนวเพลง]
  const buildRows = async (parts) => {
    const items = JSON.parse(await listDir(parts));
    const base = parts.join('/');
    const rows = new Array(items.length);
    let next = 0;
    const worker = async () => {
      while (next < items.length) {
        const i = next++, it = items[i], t = {};
        if (it.kind === 'file') {
          try { Object.assign(t, (await loadMeta((base ? base + '/' : '') + it.name)).tags); } catch (e) { /* อ่านแท็กไม่ได้ → เว้นว่าง */ }
        }
        const dot = it.kind === 'file' ? it.name.lastIndexOf('.') : -1; // โฟลเดอร์/ไฟล์ไม่มีนามสกุล/ไฟล์ขึ้นต้นด้วยจุด → ไม่แยก
        const stem = dot > 0 ? it.name.slice(0, dot) : it.name, ext = dot > 0 ? it.name.slice(dot + 1) : '';
        rows[i] = [stem, ext, t.title || '', t.artist || '', t.album || '', t.bpm || '', t.year || '', t.track || '', t.genre || ''];
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, items.length) }, worker)); // อ่านพร้อมกันไม่เกิน 6 ไฟล์
    return JSON.stringify(rows);
  };

  // ---------- โหลดล่วงหน้า (สูงสุด 3 ไฟล์) + แคชภาพ ----------
  const MAX_PRE = 3, MAX_IMG = 3, IMG_TTL = 3000;
  const pre = new Map();          // key → { kind: 'image' | 'media', size, mtime, canvas?, el? }
  const imgCache = new Map();     // key → { size, mtime, canvas, t } (ภาพที่เคยแสดงแล้ว)
  const listOrder = new WeakMap();  // list → ลำดับที่เพิ่มเข้าลิส (เก่าสุด→ใหม่สุด)
  const imgByTarget = new Map();  // target.id → { id: skinId, key, canvas }
  const dropPre = (key) => {
    const e = pre.get(key);
    if (!e) return;
    if (e.el) { e.el.removeAttribute('src'); e.el.load(); }
    pre.delete(key);
  };
  const decodeImage = async (file) => {
    const cv = document.createElement('canvas');
    try {
      const bmp = await createImageBitmap(file);
      cv.width = bmp.width; cv.height = bmp.height;
      cv.getContext('2d').drawImage(bmp, 0, 0);
      bmp.close();
    } catch (e) {
      const url = URL.createObjectURL(file); // เช่น SVG ที่ createImageBitmap อ่านไม่ได้
      try {
        const img = new Image();
        img.src = url;
        await img.decode();
        cv.width = img.naturalWidth || 1; cv.height = img.naturalHeight || 1;
        cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      } catch (e2) {
        throw new Error('เปิดไฟล์ภาพนี้ไม่ได้ (ไม่ใช่ภาพหรือรูปแบบไม่รองรับ)');
      } finally { URL.revokeObjectURL(url); }
    }
    if (!cv.width || !cv.height) throw new Error('ภาพว่างเปล่า');
    return cv;
  };
  const cachedImage = (key) => {  // ใช้ได้ทันทีแบบ sync ถ้ามีในแคช
    const p = pre.get(key);
    if (p && p.kind === 'image') return p.canvas;
    const c = imgCache.get(key);
    return c && Date.now() - c.t < IMG_TTL ? c.canvas : null;
  };
  const getImage = async (path) => {
    const key = keyOf(path);
    const f = await getFile(path);
    const same = (e) => !!e && e.size === f.size && e.mtime === f.lastModified;
    const p = pre.get(key);
    if (p && p.kind === 'image' && same(p)) { pre.delete(key); pre.set(key, p); return p.canvas; }
    const c = imgCache.get(key);
    if (same(c)) { imgCache.delete(key); c.t = Date.now(); imgCache.set(key, c); return c.canvas; }
    const canvas = await decodeImage(f);
    imgCache.delete(key);
    imgCache.set(key, { size: f.size, mtime: f.lastModified, canvas, t: Date.now() });
    while (imgCache.size > MAX_IMG) imgCache.delete(imgCache.keys().next().value);
    return canvas;
  };
  const doPreload = async (path) => {
    const key = keyOf(path);
    const f = await getFile(path);
    const old = pre.get(key);
    if (old && old.size === f.size && old.mtime === f.lastModified) { pre.delete(key); pre.set(key, old); return; }
    if (old) dropPre(key);
    const type = f.type || '', ext = (f.name.split('.').pop() || '').toLowerCase();
    let entry;
    if (type.startsWith('image/') || /^(png|jpe?g|gif|webp|bmp|svg|avif)$/.test(ext)) {
      entry = { kind: 'image', canvas: await decodeImage(f) };
    } else if (type.startsWith('audio/') || type.startsWith('video/') || /^(mp3|m4a|aac|ogg|oga|opus|wav|flac|mp4|m4v|webm|mkv|mov)$/.test(ext)) {
      const url = await fileURL(path);
      await getMeta(path); // แท็ก + ภาพปก
      const el = document.createElement('video'); // ตัวอุ่นเครื่อง: ให้ระบบอ่านไฟล์ไว้ก่อน
      el.preload = 'auto'; el.muted = true;
      await new Promise((res, rej) => {
        const done = (fn, v) => { clearTimeout(t); el.onloadedmetadata = el.onerror = null; fn(v); };
        const t = setTimeout(() => done(rej, new Error('โหลดล่วงหน้าไม่สำเร็จ (timeout)')), 10000);
        el.onloadedmetadata = () => done(res);
        el.onerror = () => done(rej, new Error('เบราว์เซอร์อ่านไฟล์สื่อนี้ไม่ได้'));
        el.src = url;
      });
      entry = { kind: 'media', el };
    } else {
      throw new Error('ชนิดไฟล์นี้โหลดล่วงหน้าไม่ได้ (รองรับภาพ เสียง วิดีโอ)');
    }
    entry.size = f.size; entry.mtime = f.lastModified;
    pre.set(key, entry);
    while (pre.size > MAX_PRE) dropPre(pre.keys().next().value); // เกิน 3 ไฟล์ → เอาอันเก่าสุดออก
  };

  // ล้าง cache ของ path (และที่อยู่ใต้มัน) เมื่อไฟล์/โฟลเดอร์ถูกลบ
  const forgetPrefix = (key) => {
    const hit = (k) => k === key || k.startsWith(key + '/');
    for (const k of [...dirCache.keys()]) if (hit(k)) dirCache.delete(k);
    for (const k of [...metaCache.keys()]) if (hit(k)) metaCache.delete(k);
    for (const k of [...infoCache.keys()]) if (hit(k)) infoCache.delete(k);
    for (const k of [...imgCache.keys()]) if (hit(k)) imgCache.delete(k);
    for (const k of [...pre.keys()]) if (hit(k)) dropPre(k);
    for (const [k, c] of [...urlCache]) if (hit(k)) { dropURL(c.url); urlCache.delete(k); }
    listCache.clear(); arrCache.clear();
  };
  // เปลี่ยนโฟลเดอร์หลัก → cache เก่าใช้ไม่ได้ (path เดียวกันอาจเป็นคนละไฟล์)
  const onRootChanged = () => {
    dirCache.clear(); listCache.clear(); arrCache.clear(); metaCache.clear(); infoCache.clear(); imgCache.clear();
    for (const k of [...pre.keys()]) dropPre(k);
    for (const c of urlCache.values()) dropURL(c.url);
    urlCache.clear();
    // เปลี่ยน/เลือกโฟลเดอร์ใหม่ → ภาพที่เคยโหลดไม่ได้เพราะยังไม่มีโฟลเดอร์ ให้ลองใหม่ทันที ไม่ต้องรอ 10 วินาที
    try { skinFail.clear(); isy.failed.clear(); isy.dirty = true; prepCache.clear(); prepBytes = 0; } catch (e) { /* ยังไม่ได้สร้างระบบภาพ */ }
  };

  // คำสั่งที่ต้องเร็ว (เล่น/แสดงภาพ ฯลฯ) ต้องเป็น sync ไม่คืน Promise ไม่งั้น Scratch จะรอ 1 เฟรมแม้ใน run without screen refresh
  const trySync = (fn) => {
    try { return fn(); } catch (e) { lastError = errMsg(e); } // ไม่ล้างข้อผิดพลาดเก่า เพราะบล็อกพวกนี้ถูกเรียกถี่ทุกเฟรม
  };

  // ---------- Media Session (ปุ่มควบคุมบนล็อกสกรีน/แจ้งเตือน ช่วยให้เล่นพื้นหลังได้) ----------
  const applySession = async (ap) => {
    if (!('mediaSession' in navigator)) return;
    const tok = ++sessionTok;
    let tags = {}, cover = null;
    try { const m = await getMeta(ap); tags = m.tags; cover = m.cover; } catch (e) { /* ใช้ชื่อไฟล์แทน */ }
    if (tok !== sessionTok) return;
    if (coverUrl) { URL.revokeObjectURL(coverUrl); coverUrl = ''; }
    if (cover) coverUrl = URL.createObjectURL(cover);
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: tags.title || ap.split('/').pop(),
        artist: tags.artist || '',
        album: tags.album || '',
        artwork: coverUrl ? [{ src: coverUrl, sizes: '512x512', type: cover.type }] : []
      });
    } catch (e) { /* ไม่รองรับ */ }
  };
  const resumeCtx = () => { if (actx && actx.state === 'suspended') actx.resume().catch(() => {}); };
  const advance = async (dir) => {
    if (!queue.length) return;
    let n = qi, lastErr = null;
    for (let tries = 0; tries < queue.length; tries++) {
      n += dir;
      if (n >= queue.length) { if (loopMode === 'all') n = 0; else return; }
      if (n < 0) n = loopMode === 'all' ? queue.length - 1 : 0;
      qi = n;
      try { await playPath(queue[n]); return; } catch (e) { lastErr = e; } // ไฟล์เสีย/หาย → ข้ามไปเพลงถัดไป
    }
    throw lastErr;
  };
  const initSession = () => {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const set = (a, fn) => { try { ms.setActionHandler(a, fn); } catch (e) { /* ไม่รองรับ action นี้ */ } };
    set('play', () => { resumeCtx(); media.play().catch(() => {}); });
    set('pause', () => media.pause());
    set('stop', () => { media.pause(); media.currentTime = 0; });
    set('seekto', (d) => { if (d.seekTime != null) media.currentTime = d.seekTime; });
    set('seekbackward', (d) => { media.currentTime = Math.max(0, media.currentTime - (d.seekOffset || 10)); });
    set('seekforward', (d) => { media.currentTime = Math.min(media.duration || 0, media.currentTime + (d.seekOffset || 10)); });
    // ปุ่มก่อนหน้า/ถัดไปบนแผงควบคุมระบบ (แจ้งเตือน/ล็อกสกรีน Android): ถ้าโปรเจกต์มีสคริปต์ "เมื่อกด…บนแผงควบคุมระบบ" ให้โปรเจกต์จัดการเอง
    // (เช่น ใช้อัลกอริทึมสุ่ม/วนเพลงของตัวเอง) ถ้าไม่มีสคริปต์รับ จึงใช้คิวของส่วนเสริมแบบเดิม
    const handledByProject = (op) => { try { const r = runtime.startHats(op); return Array.isArray(r) && r.length > 0; } catch (e) { return false; } };
    set('previoustrack', () => {
      if (handledByProject('fileaccess_whenMediaPrev')) return;
      if (queue.length && media.currentTime <= 3) safe(() => advance(-1)); else media.currentTime = 0;
    });
    set('nexttrack', () => {
      if (handledByProject('fileaccess_whenMediaNext')) return;
      if (queue.length) safe(() => advance(1));
    });
    const pos = () => {
      try {
        if (isFinite(media.duration) && media.duration > 0) {
          ms.setPositionState({ duration: media.duration, playbackRate: media.playbackRate || 1, position: Math.min(media.currentTime, media.duration) });
        }
      } catch (e) { /* ignore */ }
    };
    for (const ev of ['loadedmetadata', 'play', 'pause', 'seeked', 'ratechange']) media.addEventListener(ev, pos);
    media.addEventListener('play', () => { ms.playbackState = 'playing'; });
    media.addEventListener('pause', () => { ms.playbackState = 'paused'; });
  };

  // ---------- แสดงภาพวิดีโอบนตัวละคร (ใช้คู่ปากกา/stamp ได้เหมือนของ Lily) ----------
  let MediaSkin = null;
  if (renderer && renderer.exports && renderer.exports.BitmapSkin) {
    const blank = document.createElement('canvas');
    blank.width = 1; blank.height = 1;
    MediaSkin = class extends renderer.exports.BitmapSkin {
      constructor(id, r) { super(id, r); this.dirty = true; this.hasFrame = false; this.upload(); }
      upload() {
        this.dirty = false;
        if (media.readyState >= 2 && media.videoWidth > 0) {
          this.setBitmap(media);
          this.hasFrame = true;
        } else if (!this.hasFrame) {
          this.setBitmap(blank);
        } // ไม่งั้นคงเฟรมล่าสุดไว้ระหว่างบัฟเฟอร์/seek
      }
      markDirty() { this.dirty = true; this.emitWasAltered(); }
      get size() { if (this.dirty) this.upload(); return super.size; }
      getTexture(scale) { if (this.dirty) this.upload(); return super.getTexture(scale); }
    };
  }
  const ensureSkin = () => {
    if (!MediaSkin) throw new Error('แสดงภาพวิดีโอไม่ได้ในสภาพแวดล้อมนี้ (ไม่มี renderer)');
    if (!skin) {
      const id = renderer._nextSkinId++;
      skin = new MediaSkin(id, renderer);
      renderer._allSkins[id] = skin;
    }
    return skin;
  };
  const shownOn = () => {
    if (!skin) return false;
    for (const t of runtime.targets) {
      const d = renderer._allDrawables[t.drawableID];
      if (d && d.skin === skin) return true;
    }
    return false;
  };
  // อัปโหลดเทกซ์เจอร์เฉพาะตอนมีเฟรมใหม่จริงๆ (ประหยัดเครื่อง)
  const wantFrames = () => {
    if (frameWait || !skin || media.paused || document.hidden) return;
    frameWait = true;
    const cb = () => { frameWait = false; if (skin && shownOn()) skin.markDirty(); wantFrames(); };
    if (media.requestVideoFrameCallback) media.requestVideoFrameCallback(cb); else requestAnimationFrame(cb);
  };
  const frameReady = () => media.readyState >= 2 ? Promise.resolve() : new Promise((res) => {
    const done = () => { clearTimeout(t); media.removeEventListener('loadeddata', done); res(); };
    const t = setTimeout(done, 3000);
    media.addEventListener('loadeddata', done);
  });
  const resetTargets = () => {
    if (!renderer) return;
    const ids = new Set([...imgByTarget.values()].map((c) => c.id));
    for (const id of skinById.keys()) ids.add(id); // สกินจากแคชภาพก็คืนกลับเป็น costume เมื่อกดหยุด/ธงเขียว
    for (const t of runtime.targets) {
      const d = renderer._allDrawables[t.drawableID];
      if (d && d.skin && ((skin && d.skin === skin) || ids.has(d.skin.id))) t.setCostume(t.currentCostume);
    }
  };
  const destroyImageSkins = () => {
    if (renderer) for (const c of imgByTarget.values()) { try { renderer.destroySkin(c.id); } catch (e) { /* ignore */ } }
    imgByTarget.clear();
  };
  const onRemoved = (t) => { // ตัวละคร/โคลนถูกลบ → คืนหน่วยความจำของภาพที่แสดงอยู่
    const c = imgByTarget.get(t.id);
    if (!c) return;
    imgByTarget.delete(t.id);
    setTimeout(() => { try { renderer.destroySkin(c.id); } catch (e) { /* ignore */ } }, 0);
  };
  const imgShow = (t, key, canvas) => {
    if (t.drawableID == null) return;
    const cur = imgByTarget.get(t.id);
    const d = renderer._allDrawables[t.drawableID];
    const center = [canvas.width / 2, canvas.height / 2];
    if (cur && cur.key === key && cur.canvas === canvas) {
      if (!(d && d.skin && d.skin.id === cur.id)) renderer.updateDrawableSkinId(t.drawableID, cur.id);
      return; // แสดงอยู่แล้ว เรียกซ้ำทุกเฟรมได้
    }
    if (cur) { renderer.updateBitmapSkin(cur.id, canvas, 1, center); cur.key = key; cur.canvas = canvas; }
    else imgByTarget.set(t.id, { id: renderer.createBitmapSkin(canvas, 1, center), key, canvas });
    renderer.updateDrawableSkinId(t.drawableID, imgByTarget.get(t.id).id);
  };

  // ---------- เอฟเฟกต์ตอนหยุด/เล่นต่อ: สถานะ (ตัวทำงานอยู่ถัดลงไป) ----------
  const FX_MIN_RATE = 0.0625; // ความเร็วต่ำสุดที่เบราว์เซอร์รองรับ
  const fx = { mode: 'off', dur: 0.5, active: false, target: '', tok: 0, gen: 0, base: 1, rate: 1, level: 1, pitch: true, useFade: false, useSlow: false, timer: 0 };

  // ---------- Analyser (คลื่นเสียงสำหรับ visualizer) สร้างเมื่อใช้งานครั้งแรกเท่านั้น ----------
  // กราฟเสียง: media → analyser → userGain (ระดับเสียงที่ผู้ใช้ตั้ง) → fadeGain (เฟดตอนหยุด/เล่นต่อ) → ลำโพง
  // analyser อยู่ก่อน gain ทั้งสองตัว (และ media.volume ถูกตรึงไว้ที่ 1) → ค่า visualizer ไม่ขึ้นกับระดับเสียงหรือการเฟด
  let actx = null, analyser = null, userGain = null, fadeGain = null, freq = null, wave = null;
  let userVol = 1;
  let freqT = 0, waveT = 0, barsVer = 0, smoothing = 0.7;
  let freqSilent = false, waveSilent = false;
  let barsCache = { ver: -1, byN: new Map() };
  let levelCache = { t: -1, v: 0 };
  const edgesCache = new Map();
  const REFRESH_MS = 14; // ไม่ดึง FFT ถี่เกินจอ 60 Hz
  const ensureAnalyser = () => {
    if (analyser) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error('ไม่รองรับ Web Audio');
    const ctx = new AC();
    try {
      const src = ctx.createMediaElementSource(media);
      const an = ctx.createAnalyser();
      an.fftSize = 2048;
      an.smoothingTimeConstant = smoothing;
      const ug = ctx.createGain(), fg = ctx.createGain();
      ug.gain.value = userVol;
      fg.gain.value = fx.level;
      src.connect(an); an.connect(ug); ug.connect(fg); fg.connect(ctx.destination);
      media.volume = 1; // ให้ gain ด้านหลัง analyser คุมระดับเสียงแทน
      actx = ctx; analyser = an; userGain = ug; fadeGain = fg;
      freq = new Uint8Array(an.frequencyBinCount);
      wave = new Uint8Array(an.fftSize);
    } catch (e) { try { ctx.close(); } catch (_) { /* ignore */ } throw e; }
  };
  const refreshFreq = () => {
    ensureAnalyser(); resumeCtx();
    if (freqSilent && media.paused) return; // หยุดอยู่และแท่งลดเหลือ 0 หมดแล้ว ไม่ต้องคำนวณ FFT ซ้ำ
    const n = performance.now();
    if (n - freqT > REFRESH_MS) {
      analyser.getByteFrequencyData(freq); freqT = n; barsVer++;
      if (media.paused) { let m = 0; for (let i = 0; i < freq.length; i++) if (freq[i] > m) m = freq[i]; freqSilent = m === 0; } else freqSilent = false;
    }
  };
  const refreshWave = () => {
    ensureAnalyser(); resumeCtx();
    if (waveSilent && media.paused) return;
    const n = performance.now();
    if (n - waveT > REFRESH_MS) {
      analyser.getByteTimeDomainData(wave); waveT = n;
      if (media.paused) { let q = true; for (let i = 0; i < wave.length; i++) if (wave[i] !== 128) { q = false; break; } waveSilent = q; } else waveSilent = false;
    }
  };
  const barEdges = (n) => { // ขอบของแต่ละแท่ง (สเกลลอการิทึม 40 Hz – 16 kHz) คำนวณครั้งเดียวต่อจำนวนแท่ง
    const key = n + '@' + actx.sampleRate;
    let e = edgesCache.get(key);
    if (e) return e;
    const bins = freq.length, hz = actx.sampleRate / analyser.fftSize;
    const fmin = 40, fmax = Math.min(16000, actx.sampleRate / 2);
    e = new Int32Array(n + 1);
    let prev = Math.max(1, Math.round(fmin / hz));
    e[0] = prev;
    for (let k = 0; k < n; k++) {
      const f1 = fmin * Math.pow(fmax / fmin, (k + 1) / n);
      const end = Math.min(bins, Math.max(prev + 1, Math.round(f1 / hz)));
      e[k + 1] = end;
      prev = end;
    }
    edgesCache.set(key, e);
    return e;
  };
  const computeBars = (n) => {
    refreshFreq();
    if (barsCache.ver !== barsVer) barsCache = { ver: barsVer, byN: new Map() };
    const hit = barsCache.byN.get(n);
    if (hit) return hit;
    const e = barEdges(n), out = new Array(n);
    for (let k = 0; k < n; k++) {
      let m = 0;
      for (let i = e[k], end = e[k + 1]; i < end; i++) if (freq[i] > m) m = freq[i];
      out[k] = Math.round(m / 255 * 100);
    }
    barsCache.byN.set(n, out);
    return out;
  };

  // ---------- เอฟเฟกต์ตอนหยุด/เล่นต่อ: เฟดเสียง / ลดความเร็ว ----------
  const getPitch = () => ('preservesPitch' in media ? media.preservesPitch : ('webkitPreservesPitch' in media ? media.webkitPreservesPitch : ('mozPreservesPitch' in media ? media.mozPreservesPitch : true)));
  const setPitch = (v) => {
    if ('preservesPitch' in media) media.preservesPitch = v;
    else if ('webkitPreservesPitch' in media) media.webkitPreservesPitch = v;
    else if ('mozPreservesPitch' in media) media.mozPreservesPitch = v;
  };
  const setFade = (v) => {
    fx.level = v;
    if (fadeGain) {
      const t = actx.currentTime;
      try { fadeGain.gain.cancelScheduledValues(t); fadeGain.gain.setTargetAtTime(v, t, 0.015); } catch (e) { fadeGain.gain.value = v; }
    } else media.volume = Math.min(1, Math.max(0, userVol * v)); // ไม่มี Web Audio → เฟดด้วย media.volume แทน
  };
  const fxEnd = () => {
    clearInterval(fx.timer);
    if (fx.active && fx.useSlow) { media.playbackRate = fx.base; setPitch(fx.pitch); }
    fx.active = false; fx.target = ''; fx.useSlow = false; fx.useFade = false;
  };
  const fxAbort = () => { // ยกเลิกเอฟเฟกต์ที่ค้างอยู่ทันที (stop / ปิดเอฟเฟกต์ / ปิดส่วนเสริม)
    fx.tok++;
    if (fx.active) fxEnd();
    if (fx.level !== 1) setFade(1);
  };
  const fxRun = (toLevel, toRate, onDone) => { // ไล่ค่าจากปัจจุบันไปเป้าหมายตามเวลาจริง
    clearInterval(fx.timer);
    const tok = fx.tok, ms = fx.dur * 1000, t0 = performance.now(), l0 = fx.level, r0 = fx.rate;
    const step = () => {
      if (tok !== fx.tok) { clearInterval(fx.timer); return; }
      const p = ms <= 0 ? 1 : Math.min(1, (performance.now() - t0) / ms);
      if (fx.useFade) setFade(l0 + (toLevel - l0) * p);
      if (fx.useSlow) { fx.rate = r0 + (toRate - r0) * p; media.playbackRate = Math.max(FX_MIN_RATE, fx.rate); }
      if (p >= 1) { clearInterval(fx.timer); onDone(); }
    };
    fx.timer = setInterval(step, 25);
    step();
  };
  const fxFlags = () => ({ fade: fx.mode === 'fade' || fx.mode === 'both', slow: fx.mode === 'slow' || fx.mode === 'both' });
  const fxPrepare = (target, f) => { // ใช้ร่วมกันทั้งตอนหยุดและเล่นต่อ
    fx.tok++;
    const was = fx.active;
    if (!was) { fx.base = media.playbackRate; fx.rate = fx.base; fx.pitch = getPitch(); }
    else if (fx.useSlow && !f.slow) { media.playbackRate = fx.base; fx.rate = fx.base; setPitch(fx.pitch); } // เปลี่ยนโหมดกลางทาง
    fx.active = true; fx.target = target; fx.gen = loadTok; fx.useFade = f.fade; fx.useSlow = f.slow;
    if (f.fade) { try { ensureAnalyser(); resumeCtx(); } catch (e) { /* ใช้ media.volume แทน */ } }
    else if (fx.level !== 1) setFade(1);
    if (f.slow) setPitch(false); // ให้เสียงทุ้มลงตามความเร็วเหมือนเทปช้าลง
    return was;
  };
  const fxPause = () => {
    const f = fxFlags();
    if (!(f.fade || f.slow) || !(fx.dur > 0)) { fxAbort(); media.pause(); return; }
    if (fx.active && fx.target === 'pause') return; // กำลังหยุดอยู่
    if (media.paused && !fx.active) return;
    fxPrepare('pause', f);
    fxRun(0, FX_MIN_RATE, () => {
      if (fx.gen === loadTok) media.pause(); // ถ้าระหว่างนั้นเปลี่ยนเพลงแล้ว ไม่ไปหยุดเพลงใหม่
      fxEnd();
    });
  };
  const fxPlay = () => {
    const start = () => {
      const p = media.play();
      if (p && p.catch) p.catch((e) => { if (e.name !== 'AbortError') lastError = String(e.message || e); });
    };
    const f = fxFlags();
    if (!(f.fade || f.slow) || !(fx.dur > 0)) { fxAbort(); start(); return; }
    if (fx.active && fx.target === 'play') return;
    if (!media.paused && !fx.active) { start(); return; }
    const reversing = fxPrepare('play', f); // เฟดออกยังไม่จบแล้วสั่งเล่น → ไล่กลับจากค่าปัจจุบัน
    if (!reversing) {
      if (f.fade) setFade(0);
      if (f.slow) { fx.rate = FX_MIN_RATE; media.playbackRate = FX_MIN_RATE; }
    }
    if (media.paused) start();
    fxRun(1, fx.base, () => { fxEnd(); });
  };
  // เล่นต่อด้วยวิธีอื่น (ปุ่มล็อกสกรีน / เปลี่ยนเพลง) หลังเฟดออกไปแล้ว → คืนเสียงให้ปกติ
  media.addEventListener('play', () => { if (!fx.active && fx.level !== 1) setFade(1); });

  // ---------- วิเคราะห์ทั้งเพลงล่วงหน้า (ความดัง + สเปกตรัมตามช่วงเวลา) ----------
  // ถอดรหัสเสียงที่ 16 kHz แบบโมโน แล้วเก็บแค่ผลสรุปขนาดเล็ก (พลังงานทุก 20 ms + สเปกตรัม 128 แท่งทุก 50 ms) ทิ้งตัวเสียงทันที
  const AN_SR = 16000, AN_N = 2048, AN_BS = 0.02, AN_HOP = 0.05, AN_BANDS = 128;
  const AN_MAX_SEC = 900, AN_MAX_BYTES = 150 * 1024 * 1024;
  const anStore = new Map(); // absPath → ผลวิเคราะห์ (เก็บไม่เกิน 3 เพลง)
  let anTok = 0, anScaleMode = 'peak';
  const anYield = () => new Promise((r) => setTimeout(r, 0));
  const anFFT = (() => {
    const N = AN_N, L = Math.round(Math.log2(N));
    const cs = new Float32Array(N / 2), sn = new Float32Array(N / 2), rev = new Uint16Array(N), win = new Float32Array(N);
    for (let i = 0; i < N / 2; i++) { cs[i] = Math.cos(2 * Math.PI * i / N); sn[i] = Math.sin(2 * Math.PI * i / N); }
    for (let i = 0; i < N; i++) rev[i] = (rev[i >> 1] >> 1) | ((i & 1) << (L - 1));
    for (let i = 0; i < N; i++) win[i] = 0.42 - 0.5 * Math.cos(2 * Math.PI * i / N) + 0.08 * Math.cos(4 * Math.PI * i / N); // Blackman แบบเดียวกับ AnalyserNode
    const re = new Float32Array(N), im = new Float32Array(N);
    return (x, start, mag) => {
      for (let i = 0; i < N; i++) { const j = start + i; re[rev[i]] = (j >= 0 && j < x.length ? x[j] : 0) * win[i]; im[rev[i]] = 0; }
      for (let size = 2; size <= N; size <<= 1) {
        const half = size >> 1, step = N / size;
        for (let i = 0; i < N; i += size) {
          for (let j = i, k = 0; j < i + half; j++, k += step) {
            const l = j + half;
            const tr = re[l] * cs[k] + im[l] * sn[k], ti = im[l] * cs[k] - re[l] * sn[k];
            re[l] = re[j] - tr; im[l] = im[j] - ti; re[j] += tr; im[j] += ti;
          }
        }
      }
      for (let k = 0; k < N / 2; k++) mag[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]) / N;
    };
  })();
  const anEdges = (() => {
    const hz = AN_SR / AN_N, bins = AN_N / 2, fmin = 40, fmax = Math.min(16000, AN_SR / 2);
    const e = new Int32Array(AN_BANDS + 1);
    let prev = Math.max(1, Math.round(fmin / hz));
    e[0] = prev;
    for (let k = 0; k < AN_BANDS; k++) {
      const end = Math.min(bins, Math.max(prev + 1, Math.round(fmin * Math.pow(fmax / fmin, (k + 1) / AN_BANDS) / hz)));
      e[k + 1] = end; prev = end;
    }
    return e;
  })();
  const anAnalyze = async (path) => {
    const key = absPath(path);
    const f = await getFile(path);
    const sig = f.size + ':' + f.lastModified;
    const old = anStore.get(key);
    if (old && old.sig === sig) { anStore.delete(key); anStore.set(key, old); return; } // เคยวิเคราะห์แล้ว
    if (f.size > AN_MAX_BYTES) throw new Error('ไฟล์ใหญ่เกิน 150 MB วิเคราะห์ไม่ได้');
    if (key === curPath && isFinite(media.duration) && media.duration > AN_MAX_SEC) throw new Error('เพลงยาวเกิน 15 นาที ไม่วิเคราะห์ (กันหน่วยความจำเต็ม)');
    const AC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!AC) throw new Error('เบราว์เซอร์นี้ไม่รองรับการวิเคราะห์เสียงล่วงหน้า');
    const tok = ++anTok;
    let buf;
    try { buf = await new AC(1, 1, AN_SR).decodeAudioData(await f.arrayBuffer()); }
    catch (e) { throw new Error('ถอดรหัสเสียงของไฟล์นี้ไม่ได้ (ไม่มีแทร็กเสียงหรือรูปแบบไม่รองรับ)'); }
    if (tok !== anTok) return; // มีการสั่งวิเคราะห์ใหม่แทนแล้ว
    if (buf.duration > AN_MAX_SEC) throw new Error('เพลงยาวเกิน 15 นาที ไม่วิเคราะห์ (กันหน่วยความจำเต็ม)');
    const len = buf.length, ch = buf.numberOfChannels;
    let mono = new Float32Array(len);
    for (let c = 0; c < ch; c++) { const d = buf.getChannelData(c); for (let i = 0; i < len; i++) mono[i] += d[i] / ch; }
    buf = null;
    await anYield();
    if (tok !== anTok) return;
    const bs = Math.round(AN_SR * AN_BS), nb = Math.max(1, Math.ceil(len / bs)), prefix = new Float64Array(nb + 1);
    for (let b = 0; b < nb; b++) {
      const s0 = b * bs, s1 = Math.min(len, s0 + bs);
      let e = 0;
      for (let i = s0; i < s1; i++) e += mono[i] * mono[i];
      prefix[b + 1] = prefix[b] + e / Math.max(1, s1 - s0); // ค่ากำลังสองเฉลี่ยของแต่ละบล็อก
    }
    let peak = 0; const w = 5; // หน้าต่าง 100 ms ที่ดังสุด ใช้เป็นตัวปรับสเกล
    for (let i = 0; i + 1 <= nb; i++) { const j = Math.min(nb, i + w); const v = (prefix[j] - prefix[i]) / (j - i); if (v > peak) peak = v; }
    const dur = len / AN_SR, nf = Math.max(1, Math.ceil(dur / AN_HOP)), spec = new Uint8Array(nf * AN_BANDS), mags = new Float32Array(AN_N / 2);
    let tick = performance.now();
    for (let fr = 0; fr < nf; fr++) {
      anFFT(mono, Math.round(fr * AN_HOP * AN_SR) - AN_N / 2, mags);
      for (let b = 0; b < AN_BANDS; b++) {
        let m = 0;
        for (let i = anEdges[b], end = anEdges[b + 1]; i < end; i++) if (mags[i] > m) m = mags[i];
        const db = m > 1e-12 ? 20 * Math.log10(m) : -240; // ตามสูตรของ AnalyserNode (-100 ถึง -30 dB → 0-255)
        const v = Math.floor(255 * (db + 100) / 70);
        spec[fr * AN_BANDS + b] = v < 0 ? 0 : (v > 255 ? 255 : v);
      }
      if ((fr & 31) === 31 && performance.now() - tick > 12) { await anYield(); if (tok !== anTok) return; tick = performance.now(); }
    }
    mono = null;
    anStore.delete(key);
    anStore.set(key, { sig, dur, nb, prefix, peak: Math.sqrt(peak), nf, spec, seg: new Map() });
    while (anStore.size > 3) anStore.delete(anStore.keys().next().value);
  };
  const anEntry = () => (curPath ? anStore.get(curPath) || null : null);
  const anRms = (e, t0, t1) => {
    const b0 = Math.max(0, Math.min(e.nb - 1, Math.floor(t0 / AN_BS)));
    const b1 = Math.max(b0 + 1, Math.min(e.nb, Math.ceil(t1 / AN_BS)));
    return Math.sqrt(Math.max(0, (e.prefix[b1] - e.prefix[b0]) / (b1 - b0)));
  };
  const anLevel = (v, mx) => (anScaleMode === 'peak' ? (mx > 0 ? Math.min(100, Math.round(v / mx * 100)) : 0) : Math.min(100, Math.round(v * 200)));
  const anSegs = (e, n) => {
    const key = n + anScaleMode;
    let out = e.seg.get(key);
    if (out) return out;
    const raw = new Array(n); let mx = 0;
    for (let k = 0; k < n; k++) { raw[k] = anRms(e, e.dur * k / n, e.dur * (k + 1) / n); if (raw[k] > mx) mx = raw[k]; }
    out = raw.map((v) => anLevel(v, mx));
    if (e.seg.size >= 8) e.seg.clear();
    e.seg.set(key, out);
    return out;
  };
  const anLoudAt = (e, sec) => anLevel(anRms(e, sec - 0.05, sec + 0.05), e.peak);
  const anBars = (e, sec, n) => {
    const f = Math.max(0, Math.min(e.nf - 1, Math.round(sec / AN_HOP))), base = f * AN_BANDS, out = new Array(n);
    for (let k = 0; k < n; k++) {
      const a = Math.floor(k * AN_BANDS / n), b = Math.max(a + 1, Math.floor((k + 1) * AN_BANDS / n));
      let m = 0;
      for (let i = a; i < b; i++) if (e.spec[base + i] > m) m = e.spec[base + i];
      out[k] = Math.round(m / 255 * 100);
    }
    return out;
  };

  // ---------- ภาพใน costume (โหลดไว้ล่วงหน้าเหมือนฝากไว้ในแรม แล้วสลับ costume ไปแสดงภายหลัง) ----------
  // costume ที่โหลดจะชื่อ ".image.<ชื่อไฟล์>" ลบเฉพาะชื่อขึ้นต้นแบบนี้ costume อื่นไม่ถูกแตะ
  const IMG_PREFIX = '.image.';
  let imgScale = 1, imgTok = 0;
  const imgBusy = new Set();
  const findCostume = (t, name) => t.getCostumes().findIndex((c) => c.name === name);
  // แหล่งภาพของแต่ละไฟล์ในลิส: ไฟล์ภาพ → ใช้ตรงๆ / เพลง → ภาพปกใน ID3 (ตัวเดียวกับบล็อก "ภาพปก (thumbnail)")
  // วิดีโอที่ไม่มีภาพปก → ใช้เฟรมช่วงต้นเรื่อง / ไม่มีอะไรเลย → แจ้งว่าไม่มีภาพปก (ไม่ลองซ้ำ)
  const IMAGE_EXT = /\.(jpe?g|png|gif|webp|bmp|svg|avif|ico)$/i, VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|ogv|avi)$/i;
  const noCoverError = () => { const e = new Error('ไม่พบภาพปกในไฟล์นี้ (ไม่ใช่ไฟล์ภาพ ไม่มีภาพปกฝังอยู่ และไม่ใช่วิดีโอ)'); e.noCover = true; return e; };
  const grabFrame = async (file) => { // ดึงเฟรมเดียวจากวิดีโอ แล้วทิ้งตัวเล่นทันที
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    try {
      v.muted = true; v.preload = 'auto'; v.playsInline = true;
      await new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('อ่านวิดีโอนานเกินไป')), 15000);
        v.addEventListener('loadedmetadata', () => { clearTimeout(t); res(); }, { once: true });
        v.addEventListener('error', () => { clearTimeout(t); rej(new Error('เปิดวิดีโอนี้ไม่ได้')); }, { once: true });
        v.src = url;
      });
      const at = isFinite(v.duration) && v.duration > 0 ? Math.max(0.1, Math.min(v.duration * 0.1, 10)) : 0.5; // ช่วงต้น มักไม่ใช่หน้าดำ
      await new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('ดึงเฟรมวิดีโอนานเกินไป')), 15000);
        v.addEventListener('seeked', () => { clearTimeout(t); res(); }, { once: true });
        v.currentTime = at;
      });
      if (!v.videoWidth || !v.videoHeight) throw new Error('วิดีโอนี้ไม่มีภาพ');
      const cv = document.createElement('canvas');
      cv.width = v.videoWidth; cv.height = v.videoHeight;
      cv.getContext('2d').drawImage(v, 0, 0);
      return cv;
    } finally { v.removeAttribute('src'); try { v.load(); } catch (e) { /* ignore */ } URL.revokeObjectURL(url); }
  };
  const imgSource = async (fileName, file) => {
    const f = file || await getFile(fileName);
    if (IMAGE_EXT.test(fileName)) return decodeImage(f);
    let cover = null;
    try { cover = (await getMeta(fileName)).cover; } catch (e) { /* อ่านแท็กไม่ได้ ลองทางอื่นต่อ */ }
    if (cover) return decodeImage(cover);
    if (VIDEO_EXT.test(fileName)) return grabFrame(f);
    try { return await decodeImage(f); } catch (e) { throw noCoverError(); } // นามสกุลแปลกแต่เนื้อในเป็นภาพ
  };
  // ขนาดสูงสุด (px) ของด้านที่ยาวกว่า: ภาพทุกใบถูกย่อตามอัตราส่วนของตัวเองให้ทั้งกว้างและยาวไม่เกินค่านี้ (ไม่ขยายภาพที่เล็กกว่าอยู่แล้ว)
  let imgMax = 0; // 0 = ไม่จำกัด
  const imgInfo = new WeakMap(); // costume → { ow, oh, fit } ขนาดจริงของภาพต้นฉบับ และค่า imgMax ที่ใช้ปรับไว้ล่าสุด
  const imgFit = (ow, oh, mx) => { const k = mx > 0 ? Math.min(1, mx / Math.max(ow, oh)) : 1; return { dw: ow * k, dh: oh * k }; };
  const imgRefitOne = async (c) => { // ปรับขนาดที่แสดงของภาพที่โหลดไว้แล้ว โดยใช้ภาพที่เก็บใน asset (ไม่ต้องอ่านไฟล์ต้นทางอีก)
    const info = imgInfo.get(c), mx = imgMax;
    if (!info) return 'skip';
    if (info.fit === mx) return 'same';
    const data = c.asset && c.asset.data;
    if (!data || !renderer || c.skinId == null) return 'skip';
    const cv = await imgBitmapCanvas(data);
    const { dw, dh } = imgFit(info.ow, info.oh, mx);
    cv.reusable = false;
    const res = Math.max(cv.width / dw, cv.height / dh); // ใช้ตัวคูณเดียว (ภาพไม่เพี้ยนสัดส่วน) และไม่ให้ด้านไหนเกินขนาดที่ตั้งแม้พิกเซลถูกปัดเศษ
    renderer.updateBitmapSkin(c.skinId, cv, res, [cv.width / res / 2, cv.height / res / 2]);
    info.fit = mx;
    return 'done';
  };
  const imgRefitAll = async () => {
    let done = 0, skipped = 0, n = 0;
    for (const t of runtime.targets.filter((x) => x.isOriginal && !x.isStage)) {
      for (const c of t.getCostumes().slice()) {
        if (!c.name.startsWith(IMG_PREFIX)) continue;
        try { const r = await imgRefitOne(c); if (r === 'done') done++; else if (r === 'skip') skipped++; } catch (e) { skipped++; }
        if (++n % 20 === 0) await new Promise((r2) => setTimeout(r2, 0)); // ปล่อยเฟรมคั่น
      }
    }
    return { done, skipped };
  };
  // ----- โหลดภาพ 2 ขั้น: "เตรียม" (อ่าน/ถอดรหัส/ย่อ/เข้ารหัส — ทำขนานกันได้) → "ใส่เข้า costume" (ทีละภาพต่อคิว) -----
  const IMG_PAR = 3, PREP_CAP = 24 * 1024 * 1024;
  const prepCache = new Map(); // ผลที่เตรียมไว้แล้ว (PNG ย่อขนาดแล้ว) ใช้ซ้ำเมื่อภาพกลับเข้าลิส ไม่ต้องอ่าน/ถอดรหัสใหม่ (จำกัดรวม 24 MB)
  let prepBytes = 0;
  const imgBitmapCanvas = async (data) => {
    const bmp = await createImageBitmap(new Blob([data], { type: 'image/png' }));
    const cv = document.createElement('canvas');
    cv.width = bmp.width; cv.height = bmp.height;
    cv.getContext('2d').drawImage(bmp, 0, 0);
    bmp.close();
    return cv;
  };
  const imgResize = (src, mx, sc) => { // ย่อภาพตามอัตราส่วนของภาพนี้เอง → { cv: ผืนผ้าที่ย่อแล้ว, dw/dh: ขนาดที่จะแสดง }
    const { dw, dh } = imgFit(src.width, src.height, mx);
    const w = Math.max(1, Math.round(dw * sc)), h = Math.max(1, Math.round(dh * sc)); // จำนวนพิกเซลที่เก็บจริง
    let cv = src;
    if (w !== src.width || h !== src.height) {
      cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      const g = cv.getContext('2d');
      g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
      g.drawImage(src, 0, 0, w, h);
    }
    return { cv, dw, dh };
  };
  const imgPrepare = async (fileName) => {
    const storage = runtime.storage;
    if (!storage) throw new Error('ไม่พบระบบเก็บ asset ของโปรเจกต์');
    const f = await getFile(fileName);
    const mx = imgMax, key = absPath(fileName) + '|' + mx + '|' + imgScale, sig = f.size + ':' + f.lastModified;
    const hit = prepCache.get(key);
    if (hit && hit.sig === sig) { prepCache.delete(key); prepCache.set(key, hit); return hit; } // ใช้ซ้ำ (และยกให้เป็นของใหม่สุด)
    if (hit) { prepBytes -= hit.bytes; prepCache.delete(key); }
    const src = await imgSource(fileName, f);
    const { cv } = imgResize(src, mx, imgScale);
    const blob = await new Promise((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error('แปลงภาพไม่สำเร็จ'))), 'image/png'));
    const data = new Uint8Array(await blob.arrayBuffer());
    const asset = storage.createAsset(storage.AssetType.ImageBitmap, storage.DataFormat.PNG, data, null, true);
    const e = { sig, asset, md5ext: asset.assetId + '.' + asset.dataFormat, ow: src.width, oh: src.height, mx, bytes: data.length };
    prepCache.set(key, e); prepBytes += e.bytes;
    while (prepBytes > PREP_CAP && prepCache.size > 1) { const k = prepCache.keys().next().value; prepBytes -= prepCache.get(k).bytes; prepCache.delete(k); }
    return Object.assign({ cv }, e); // cv ใช้ตอนใส่ครั้งแรกเท่านั้น ไม่เก็บในแคช
  };
  let imgChain = Promise.resolve();
  const imgSerial = (fn) => { const run = imgChain.then(() => fn()); imgChain = run.catch(() => {}); return run; }; // ใส่เข้า costume ทีละภาพ กันสลับ costume ปนกัน
  const imgLoadOne = async (t, fileName) => {
    if (!fileName) throw new Error('ชื่อไฟล์ว่าง');
    if (!renderer) throw new Error('โหลดภาพเข้า costume ไม่ได้ในสภาพแวดล้อมนี้ (ไม่มี renderer)');
    const name = IMG_PREFIX + fileName, bkey = t.id + '|' + name;
    if (findCostume(t, name) >= 0 || imgBusy.has(bkey)) return false; // มีแล้ว/กำลังโหลดอยู่
    imgBusy.add(bkey);
    try {
      const p = await imgPrepare(fileName);
      return await imgSerial(async () => {
        if (findCostume(t, name) >= 0) return false;
        const prev = t.currentCostume;
        await vm.addCostume(p.md5ext, { name, asset: p.asset, md5: p.md5ext, assetId: p.asset.assetId, dataFormat: p.asset.dataFormat, bitmapResolution: 2 }, t.id);
        const idx = findCostume(t, name);
        if (idx < 0) throw new Error('เพิ่ม costume ไม่สำเร็จ');
        // addCostume ของ VM สลับไปแสดง costume ใหม่เอง → คืนให้ตัวละครแสดง costume เดิม (ถ้าระหว่างนั้นสคริปต์ไม่ได้เปลี่ยนเอง)
        if (t.currentCostume === idx && prev !== idx) t.setCostume(prev);
        // VM ตรึงบิตแมปไว้ที่ resolution 2 (แสดงเป็นครึ่งขนาด) → ตั้งสกินใหม่ให้แสดงตามขนาดที่คำนวณไว้
        const c = t.getCostumes()[idx];
        if (c && c.skinId != null) {
          try {
            const cv = p.cv || await imgBitmapCanvas(p.asset.data);
            const { dw, dh } = imgFit(p.ow, p.oh, p.mx);
            const res = Math.max(cv.width / dw, cv.height / dh); // ตัวคูณเดียว ไม่ให้ด้านไหนเกินขนาดที่ตั้งแม้พิกเซลถูกปัดเศษ
            cv.reusable = false;
            renderer.updateBitmapSkin(c.skinId, cv, res, [cv.width / res / 2, cv.height / res / 2]);
            imgInfo.set(c, { ow: p.ow, oh: p.oh, fit: p.mx });
            if (p.mx !== imgMax) await imgRefitOne(c); // ระหว่างโหลดมีการเปลี่ยนขนาดสูงสุดพอดี → ปรับตามค่าใหม่ทันที
          } catch (e) { /* ใช้ขนาดที่ VM ตั้งให้ต่อไป */ }
        }
        return true;
      });
    } finally { imgBusy.delete(bkey); }
  };
  // โหลดหลายภาพ: เตรียมพร้อมกันได้ IMG_PAR ภาพ, เลิกหยิบภาพถัดไปทันทีเมื่อ stop() เป็นจริง (เช่น ลิสเปลี่ยนแล้ว ภาพที่ไม่ต้องการแล้วไม่ถูกเริ่มโหลด)
  const imgLoadMany = async (t, names, stop, onResult) => {
    const queue = names.slice();
    const worker = async () => {
      while (queue.length && !stop()) {
        const n = queue.shift();
        let err = null;
        try { await imgLoadOne(t, n); } catch (e) { err = e; }
        onResult(n, err);
        await new Promise((r) => setTimeout(r, 0)); // ปล่อยให้เฟรมอื่นทำงานคั่น
      }
    };
    await Promise.all(Array.from({ length: Math.min(IMG_PAR, queue.length) }, worker));
  };
  const imgDelete = (t, pred) => { // คืน { n: ลบกี่ภาพ, blocked: ลบไม่ได้เพราะเป็น costume สุดท้าย }
    let n = 0, blocked = false;
    const cs = t.getCostumes();
    for (let i = cs.length - 1; i >= 0; i--) {
      const c = cs[i];
      if (!c.name.startsWith(IMG_PREFIX) || !pred(c)) continue;
      const count = cs.length;
      const del = t.deleteCostume(i); // คืน null ถ้าเหลือ costume เดียว
      if (!del) { blocked = true; continue; }
      for (const cl of t.sprite.clones) { // โคลนของตัวละครเดียวกันใช้รายการ costume ร่วมกัน → ปรับเลขที่แสดงอยู่ให้ตรง
        if (cl === t) continue;
        let cur = cl.currentCostume;
        if (i === cur && i === count - 1) cur = i - 1; else if (i < cur) cur -= 1;
        cl.setCostume(cur);
      }
      if (renderer && del.skinId != null) { try { renderer.destroySkin(del.skinId); } catch (e) { /* ignore */ } }
      n++;
    }
    return { n, blocked };
  };

  // ---------- ซิงก์ภาพอัตโนมัติ: ดูลิสเป็นระยะ ถ้าเปลี่ยนจึงค่อยลบที่ไม่มี/เพิ่มที่ขาด (ไม่เปลี่ยน = แทบไม่ใช้แรง) ----------
  const SYNC_POLL_MS = 100, SYNC_VERIFY_MS = 2000, SYNC_RETRY_MS = 10000;
  const isy = { on: false, t: null, list: null, snap: null, desired: new Set(), dirty: false, running: false, timer: 0, lastVerify: 0, failed: new Map(), err: '', gen: 0, graceMs: 10000, keep: 50, absent: new Map() };
  const syncNames = (list) => { const s = new Set(); for (const x of list.value) { const n = Cast.toString(x); if (n) s.add(n); } return s; };
  const syncSame = (a, b) => { // เทียบแบบหยุดทันทีที่เจอต่าง ไม่คัดลอก/ไม่สร้างอะไรใหม่
    if (!a || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  };
  const syncStop = () => { isy.on = false; isy.gen++; clearInterval(isy.timer); isy.timer = 0; };
  const syncRun = async () => {
    if (isy.running) return;
    isy.running = true;
    const gen = isy.gen;
    try {
      while (isy.on && gen === isy.gen && isy.dirty) {
        isy.dirty = false;
        const t = isy.t;
        if (!runtime.targets.includes(t)) { isy.err = 'ตัวละครปลายทางถูกลบแล้ว จึงหยุดซิงก์'; syncStop(); return; }
        const want = isy.desired, have = new Set();
        for (const c of t.getCostumes()) if (c.name.startsWith(IMG_PREFIX)) have.add(c.name.slice(IMG_PREFIX.length));
        // ภาพที่ไม่อยู่ในลิส: ไม่ลบทันที (กันเลื่อนขึ้นลงแล้วภาพที่เพิ่งผ่านไปต้องโหลดใหม่) รอจนไม่อยู่ในลิสเกิน graceMs
        // และเก็บค้างไว้ไม่เกิน keep ภาพ — ถ้าเกินลบตัวที่หลุดลิสมานานสุดก่อน
        const now = performance.now();
        for (const n of [...isy.absent.keys()]) if (want.has(n) || !have.has(n)) isy.absent.delete(n); // กลับเข้าลิสแล้ว/ถูกลบไปแล้ว
        for (const n of have) if (!want.has(n) && !isy.absent.has(n)) isy.absent.set(n, now);
        const order = [...isy.absent.entries()].sort((p, q) => p[1] - q[1]); // เก่าสุดก่อน
        const drop = new Set();
        for (const [n, since] of order) if (now - since >= isy.graceMs) drop.add(IMG_PREFIX + n);
        let over = order.length - drop.size - isy.keep;
        for (const [n] of order) { if (over <= 0) break; if (!drop.has(IMG_PREFIX + n)) { drop.add(IMG_PREFIX + n); over--; } }
        if (drop.size) { imgDelete(t, (c) => drop.has(c.name)); for (const d of drop) isy.absent.delete(d.slice(IMG_PREFIX.length)); } // ลบก่อนเพิ่ม เพื่อคืนหน่วยความจำก่อน
        const add = [];
        for (const n of want) if (!have.has(n)) { const f = isy.failed.get(n); if (f === undefined || now - f > SYNC_RETRY_MS) add.push(n); }
        let fail = 0, first = '';
        await imgLoadMany(t, add, () => !isy.on || gen !== isy.gen || isy.dirty, (n, e) => { // ลิสเปลี่ยนระหว่างทาง → หยุดหยิบภาพเก่า แล้ววนคำนวณใหม่
          if (!e) { isy.failed.delete(n); return; }
          isy.failed.set(n, e.noCover ? Infinity : performance.now()); fail++;
          if (!first) first = n + ': ' + errMsg(e);
        });
        if (!isy.dirty) isy.err = fail ? 'ซิงก์ภาพ: โหลดไม่สำเร็จ ' + fail + ' ไฟล์ (ไฟล์แรก: ' + first + ') ไฟล์ที่ไม่มีภาพปกจะไม่ลองซ้ำ ที่เหลือลองใหม่ทุก 10 วินาที' : '';
      }
    } catch (e) { isy.err = errMsg(e); } finally { isy.running = false; }
  };
  const syncTick = () => {
    if (!isy.on || document.hidden) return;
    const v = isy.list.value;
    if (!syncSame(isy.snap, v)) {
      isy.snap = v.slice(); isy.desired = syncNames(isy.list);
      for (const k of isy.failed.keys()) if (!isy.desired.has(k)) isy.failed.delete(k);
      isy.dirty = true;
    }
    const n = performance.now(), vi = isy.absent.size ? 500 : SYNC_VERIFY_MS; // มีภาพรอลบอยู่ → ดูถี่ขึ้นเพื่อลบตรงเวลา
    if (!isy.running && n - isy.lastVerify > vi) { isy.lastVerify = n; isy.dirty = true; } // ตรวจซ้ำเป็นครั้งคราว เผื่อมีคนลบ/แก้ costume เอง
    if (isy.dirty && !isy.running) syncRun();
  };
  const syncStart = (list, t) => {
    syncStop();
    isy.on = true; isy.gen++; isy.list = list; isy.t = t; isy.snap = null; isy.desired = new Set();
    isy.dirty = false; isy.failed.clear(); isy.absent.clear(); isy.err = ''; isy.lastVerify = 0;
    isy.timer = setInterval(syncTick, SYNC_POLL_MS);
    syncTick();
  };

  // ---------- แคชภาพในหน่วยความจำ (ไม่ใช้ costume) ----------
  // เก็บแต่ละภาพเป็นสกินในตัวเรนเดอร์ แล้ว "แสดงภาพแคช" ก็แค่สลับสกินของตัวละคร (ทันที ไม่มีการเข้ารหัส PNG/hash/อัปเดตแท็บ costume และไม่ถูกเซฟลงโปรเจกต์)
  // ลำดับโหลด: คำขอจากบล็อก "แสดง" (ภาพที่กำลังจะเห็น) ใหม่สุดก่อน แล้วค่อยลิสที่สั่งโหลดไว้ล่วงหน้า / คำขอที่ไม่ถูกเรียกซ้ำเกิน 1.2 วินาที = เลื่อนผ่านไปแล้ว ข้ามไม่โหลด
  const SKIN_SOFT_MS = 1200, SKIN_RETRY_MS = 10000;
  const skins = new Map();    // key → { id, key, name, ow, oh, mx, sc, sig, used }
  const skinById = new Map(); // skinId → entry
  const skinJobs = new Map(); // key → { key, name, soft, t, seq, running, waiters }
  const skinFail = new Map(); // key → { t, noCover }
  const ssy = { on: false, list: null, snap: null, keys: [], names: [], tier: '' };
  let skinCap = 200, skinTtl = 30000, skinActive = 0, skinSeq = 0, skinEpoch = 0, skinErr = '', skinErrKey = '', skinTimer = 0;
  // ชุดแคช (tier): แต่ละชุดตั้งขนาดโหลดของตัวเองได้ เช่น ชุด "เล็ก" 100px สำหรับลิส และชุด "ใหญ่" 600px สำหรับหน้าแสดงผล (ภาพเดียวกันเก็บได้หลายชุดพร้อมกัน)
  // ชุดที่ยังไม่เคยตั้งขนาด = ใช้ค่าเดิมของ "ตั้งขนาดภาพสูงสุด/ความละเอียดภาพ" เหมือนก่อนหน้านี้
  const tiers = new Map();    // ชื่อชุด → { w, h, mode: 'fit' | 'stretch' } (w/h = 0 คือไม่จำกัด)
  const tierOf = (v) => { v = v == null ? '' : String(v).trim(); return v === 'หลัก' ? '' : v; };
  const ckey = (name, tier) => (tier ? tier + '\n' : '') + keyOf(name);
  const tierSig = (tier) => { const c = tiers.get(tier); return c ? c.w + 'x' + c.h + ':' + c.mode : 'legacy:' + imgMax + ':' + imgScale; };
  const skinFresh = (e) => !!e && e.cfg === tierSig(e.tier);
  const viewOf = new WeakMap(); // ตัวละคร → { W, H, mode } ขนาดแสดงล่าสุดที่สั่งไว้ (ใช้ปรับซ้ำเมื่อสกินถูกแทนที่)
  const applyView = (t, e, v) => { // ปรับขนาดแสดงของตัวละคร (ทำซ้ำทุกเฟรมได้ ไม่แตะอะไรถ้าค่าไม่เปลี่ยน)
    const canStretch = typeof t.setStretch === 'function';
    if (v.mode === 'stretch') {
      if (!canStretch) throw new Error('สภาพแวดล้อมนี้ไม่มีระบบยืดภาพ (stretch) ใช้แบบคงสัดส่วนแทน');
      const sx = v.W / e.dw * 100, sy = v.H / e.dh * 100, st = t.stretch;
      if (Math.abs(t.size - 100) > 1e-9) t.setSize(100);
      if (!st || Math.abs(st[0] - sx) > 1e-6 || Math.abs(st[1] - sy) > 1e-6) t.setStretch(sx, sy);
    } else {
      const sz = Math.min(v.W / e.dw, v.H / e.dh) * 100, st = t.stretch;
      if (canStretch && st && (st[0] !== 100 || st[1] !== 100)) t.setStretch(100, 100);
      if (Math.abs(t.size - sz) > 1e-6) t.setSize(sz);
    }
  };
  const skinPrepare = async (name, tier) => {
    const c = tiers.get(tier), cfg = tierSig(tier), mx = imgMax, sc = imgScale; // จดค่าตั้งไว้ก่อนเริ่มอ่าน (ถ้าเปลี่ยนระหว่างโหลด จะถูกโหลดใหม่เอง)
    const f = await getFile(name);
    const src = await imgSource(name, f);
    const sig = f.size + ':' + f.lastModified;
    if (!c) { const r = imgResize(src, mx, sc); return { cv: r.cv, dw: r.dw, dh: r.dh, ow: src.width, oh: src.height, cfg, sig }; }
    const ow = src.width, oh = src.height;
    let w, h;
    if (c.mode === 'stretch') { w = c.w > 0 ? c.w : ow; h = c.h > 0 ? c.h : oh; } // ยืดเต็มขนาดที่ตั้ง (ไม่คงสัดส่วน)
    else { const k = Math.min(1, c.w > 0 ? c.w / ow : 1, c.h > 0 ? c.h / oh : 1); w = ow * k; h = oh * k; } // คงสัดส่วน ไม่ขยายภาพที่เล็กกว่า
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    let cv = src;
    if (w !== ow || h !== oh) {
      cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      const g = cv.getContext('2d');
      g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
      g.drawImage(src, 0, 0, w, h);
    }
    return { cv, dw: w, dh: h, ow, oh, cfg, sig };
  };
  const skinShownBy = (id, fn) => { // ทุกตัวละคร/โคลนที่กำลังแสดงสกินนี้อยู่
    for (const t of runtime.targets) { const d = renderer._allDrawables[t.drawableID]; if (d && d.skin && d.skin.id === id) fn(t); }
  };
  const skinSwap = (old, ne) => { // แทนที่ภาพเดิมด้วยภาพใหม่ (เช่น ตั้งขนาดใหม่) ตัวที่แสดงอยู่เปลี่ยนตามโดยไม่กะพริบ
    skinShownBy(old.id, (t) => {
      renderer.updateDrawableSkinId(t.drawableID, ne.id);
      const v = viewOf.get(t);
      if (v) { try { applyView(t, ne, v); } catch (x) { /* ignore */ } } // ขนาดโหลดเปลี่ยน → คงขนาดที่แสดงเดิมไว้
    });
    skinById.delete(old.id);
    try { renderer.destroySkin(old.id); } catch (e) { /* ignore */ }
  };
  const skinDrop = (e) => { // ลบออกจากแคช: ตัวที่แสดงภาพนี้อยู่กลับไปแสดง costume ของตัวเอง แล้วคืนหน่วยความจำ
    if (skins.get(e.key) === e) skins.delete(e.key);
    skinById.delete(e.id);
    if (renderer) {
      skinShownBy(e.id, (t) => { viewOf.delete(t); t.setCostume(t.currentCostume); });
      try { renderer.destroySkin(e.id); } catch (x) { /* ignore */ }
    }
  };
  const skinEvict = () => {
    const now = performance.now(), hot = new Set();
    if (renderer) for (const t of runtime.targets) { const d = renderer._allDrawables[t.drawableID]; const e = d && d.skin && skinById.get(d.skin.id); if (e) { e.used = now; hot.add(e); } } // ที่กำลังแสดงอยู่ = ใช้งานอยู่
    for (const k of ssy.keys) { const e = skins.get(k); if (e) { e.used = now; hot.add(e); } } // ที่อยู่ในลิสซิงก์ = ใช้งานอยู่
    if (skinTtl > 0) for (const e of [...skins.values()]) if (now - e.used > skinTtl) skinDrop(e);
    if (skins.size > skinCap) {
      const arr = [...skins.values()].sort((p, q) => (hot.has(p) - hot.has(q)) || (p.used - q.used)); // ที่ไม่ได้ใช้ออกก่อน (เก่าสุดก่อน) ที่กำลังใช้อยู่ออกเป็นลำดับสุดท้าย
      for (let i = 0; skins.size > skinCap && i < arr.length; i++) skinDrop(arr[i]);
    }
  };
  const skinEnqueue = (name, soft, tier) => {
    tier = tier || '';
    const key = ckey(name, tier);
    let j = skinJobs.get(key);
    if (j) { if (soft) j.t = performance.now(); else j.soft = false; return j; }
    const f = skinFail.get(key);
    if (f && (f.noCover || performance.now() - f.t < SKIN_RETRY_MS)) return null; // เพิ่งล้ม/ไม่มีภาพปก → ไม่รัวซ้ำ
    j = { key, name, tier, soft, t: performance.now(), seq: ++skinSeq, running: false, waiters: [] };
    skinJobs.set(key, j);
    skinPump();
    return j;
  };
  const skinPump = () => {
    while (skinActive < IMG_PAR) {
      const now = performance.now();
      let best = null;
      for (const j of skinJobs.values()) {
        if (j.running) continue;
        if (j.soft && now - j.t > SKIN_SOFT_MS) { skinJobs.delete(j.key); continue; } // เลื่อนผ่านไปแล้ว
        if (!best || (j.soft && !best.soft) || (j.soft === best.soft && (j.soft ? (j.t > best.t || (j.t === best.t && j.seq > best.seq)) : j.seq < best.seq))) best = j;
      }
      if (!best) return;
      skinRun(best);
    }
  };
  const skinEnsureTimer = () => {
    if (skinTimer) return;
    skinTimer = setInterval(() => {
      skinEvict();
      if (ssy.on) for (let i = 0; i < ssy.keys.length; i++) if (!skinFresh(skins.get(ssy.keys[i]))) skinEnqueue(ssy.names[i], false, ssy.tier); // ลองใหม่ตัวที่ยังไม่มี/ล้มไปแล้ว/ค่าขนาดเปลี่ยน
      if (!skins.size && !skinJobs.size && !ssy.on) { clearInterval(skinTimer); skinTimer = 0; } // ว่างแล้วเลิกตั้งเวลา ไม่กินแรงตอนไม่ได้ใช้
    }, 1000);
  };
  const skinRun = async (j) => {
    j.running = true; skinActive++;
    const ep = skinEpoch;
    let err = null;
    try {
      const prep = await skinPrepare(j.name, j.tier);
      if (!renderer) throw new Error('แสดงภาพไม่ได้ในสภาพแวดล้อมนี้ (ไม่มี renderer)');
      if (ep === skinEpoch) { // ถ้าระหว่างนั้นมีการสั่งลบแคชทั้งหมด ผลที่ได้ทิ้งไป
        const res = Math.max(prep.cv.width / prep.dw, prep.cv.height / prep.dh); // ตัวคูณเดียว ไม่ให้ด้านไหนเกินขนาดที่ตั้ง
        const id = renderer.createBitmapSkin(prep.cv, res, [prep.cv.width / res / 2, prep.cv.height / res / 2]);
        const e = { id, key: j.key, name: j.name, tier: j.tier || '', ow: prep.ow, oh: prep.oh, dw: prep.dw, dh: prep.dh, cfg: prep.cfg, bytes: prep.cv.width * prep.cv.height * 4, sig: prep.sig, used: performance.now() };
        const old = skins.get(j.key);
        skins.set(j.key, e); skinById.set(id, e);
        if (old) skinSwap(old, e);
        skinFail.delete(j.key);
        if (skinErrKey === j.key) { skinErr = ''; skinErrKey = ''; } // ไฟล์ที่เคยล้มโหลดได้แล้ว → ล้างข้อความผิดพลาดที่ค้างอยู่
        skinEnsureTimer();
        skinEvict();
      }
    } catch (x) {
      err = x;
      skinFail.set(j.key, { t: performance.now(), noCover: !!x.noCover });
      skinErr = j.name + ': ' + errMsg(x); skinErrKey = j.key;
    }
    skinJobs.delete(j.key); skinActive--; j.running = false;
    for (const w of j.waiters) { if (err) w.rej(err); else w.res(); }
    skinPump();
  };
  const skinLoadWait = (name, tier) => { // รอจนโหลดเสร็จ (บล็อก "โหลดเข้าแคช")
    tier = tier || '';
    const key = ckey(name, tier);
    if (skinFresh(skins.get(key))) { skins.get(key).used = performance.now(); return Promise.resolve(); }
    skinFail.delete(key); // สั่งโหลดเองตรงๆ → ลองใหม่เสมอ
    const j = skinEnqueue(name, false, tier);
    return new Promise((res, rej) => j.waiters.push({ res, rej }));
  };
  const skinShow = (t, name, tier, view) => { // เรียกซ้ำทุกเฟรมได้ ถ้าแสดงอยู่แล้วแทบไม่เสียแรง (view = { W, H, mode } ถ้าต้องปรับขนาดแสดงด้วย)
    tier = tier || '';
    const key = ckey(name, tier), e = skins.get(key);
    if (e) {
      e.used = performance.now();
      if (t.drawableID != null) {
        const d = renderer._allDrawables[t.drawableID];
        const changed = !(d && d.skin && d.skin.id === e.id);
        if (changed) { renderer.updateDrawableSkinId(t.drawableID, e.id); if (runtime.requestRedraw) runtime.requestRedraw(); }
        if (view) { viewOf.set(t, view); applyView(t, e, view); } else if (changed) viewOf.delete(t);
      }
      if (!skinFresh(e)) skinEnqueue(name, true, tier); // ตั้งขนาด/ความละเอียดใหม่ → โหลดใหม่เบื้องหลัง ระหว่างนี้แสดงของเดิมไปก่อน
      return;
    }
    skinEnqueue(name, true, tier); // ยังไม่มี → เริ่มโหลดให้ (ไม่รอ) แล้วค่อยเรียกซ้ำเมื่อพร้อม
  };
  const skinClear = () => {
    skinEpoch++;
    for (const j of [...skinJobs.values()]) if (!j.running) { skinJobs.delete(j.key); for (const w of j.waiters) w.res(); }
    for (const e of [...skins.values()]) skinDrop(e);
    skinFail.clear();
  };
  const skinSyncTick = () => {
    if (!ssy.on || document.hidden) return;
    const v = ssy.list.value;
    if (syncSame(ssy.snap, v)) return;
    ssy.snap = v.slice();
    const seen = new Set(), keys = [], names = [];
    for (const x of v) {
      const n = Cast.toString(x);
      if (!n) continue;
      const k = ckey(n, ssy.tier);
      if (seen.has(k)) continue;
      seen.add(k); keys.push(k); names.push(n);
      const e = skins.get(k);
      if (skinFresh(e)) e.used = performance.now(); else skinEnqueue(n, false, ssy.tier);
    }
    ssy.keys = keys; ssy.names = names;
    skinEnsureTimer();
  };
  let skinSyncTimer = 0;
  const skinSyncStop = () => { ssy.on = false; clearInterval(skinSyncTimer); skinSyncTimer = 0; ssy.keys = []; ssy.names = []; };

  // ---------- เล่น / คิว ----------
  const loadPath = async (path) => {
    const tok = ++loadTok;
    const ap = absPath(path);
    const url = await fileURL(ap);
    if (tok !== loadTok) return; // มีคำสั่งโหลดใหม่เข้ามาแทนแล้ว
    if (media.src === url && media.readyState >= 1) {
      media.currentTime = 0; // ไฟล์เดิมที่โหลดอยู่แล้ว ไม่ต้องโหลดซ้ำ
    } else {
      const old = media.src;
      media.src = url;
      media.loop = loopMode === 'one';
      try {
        await new Promise((res, rej) => {
          const clean = () => { media.removeEventListener('loadedmetadata', ok); media.removeEventListener('error', bad); };
          const ok = () => { clean(); res(); };
          const bad = () => { clean(); rej(new Error('เล่นไฟล์นี้ไม่ได้ (เบราว์เซอร์ไม่รองรับรูปแบบนี้)')); };
          media.addEventListener('loadedmetadata', ok);
          media.addEventListener('error', bad);
        });
      } catch (e) { if (tok !== loadTok) return; throw e; }
      if (tok !== loadTok) return;
      if (old && old.startsWith('blob:') && old !== url) {
        let cached = false;
        for (const c of urlCache.values()) if (c.url === old) { cached = true; break; }
        if (!cached) URL.revokeObjectURL(old);
      }
    }
    curPath = ap;
    applySession(ap);
    if (skin) { if (!media.videoWidth) skin.hasFrame = false; skin.markDirty(); }
    runtime.startHats('fileaccess_whenLoaded');
  };
  const playPath = async (path) => {
    await loadPath(path);
    resumeCtx();
    try { await media.play(); } catch (e) { if (e.name !== 'AbortError') throw e; }
    wantFrames();
  };
  const stopAll = () => {
    fxAbort();
    media.pause();
    try { media.currentTime = 0; } catch (e) { /* ยังไม่ได้โหลด */ }
    resetTargets();
    destroyImageSkins();
  };

  media.addEventListener('ended', () => {
    runtime.startHats('fileaccess_whenEnded');
    if (queue.length) safe(() => advance(1)); // ต่อเพลงถัดไปเองแม้อยู่พื้นหลัง
  });
  media.addEventListener('play', wantFrames);
  for (const ev of ['loadeddata', 'seeked', 'resize', 'emptied']) {
    media.addEventListener(ev, () => { if (skin) skin.markDirty(); wantFrames(); });
  }
  const onVis = () => { if (!document.hidden) { if (skin) skin.markDirty(); wantFrames(); } };
  document.addEventListener('visibilitychange', onVis);
  media.addEventListener('error', () => {
    if (media.src) lastError = 'เล่นไฟล์ไม่ได้: ' + ((media.error && media.error.message) || 'รูปแบบไม่รองรับหรือไฟล์เสีย');
  });
  runtime.on('PROJECT_STOP_ALL', stopAll);
  runtime.on('PROJECT_START', stopAll);
  runtime.on('targetWasRemoved', onRemoved);
  initSession();
  window.__twFileAccessDispose = () => {
    const off = runtime.off || runtime.removeListener;
    if (off) { off.call(runtime, 'PROJECT_STOP_ALL', stopAll); off.call(runtime, 'PROJECT_START', stopAll); off.call(runtime, 'targetWasRemoved', onRemoved); }
    document.removeEventListener('visibilitychange', onVis);
    media.pause(); media.removeAttribute('src'); media.load();
    container.remove();
    for (const k of [...pre.keys()]) dropPre(k);
    destroyImageSkins();
    for (const c of urlCache.values()) URL.revokeObjectURL(c.url);
    if (coverUrl) URL.revokeObjectURL(coverUrl);
  };

  // ================= YouTube: ลงชื่อเข้า Google + เล่นเพลย์ลิสต์ (แยกจากเครื่องเล่นไฟล์ด้านบนทั้งหมด) =================
  // ใช้ Google Identity Services (OAuth, สิทธิ์อ่านอย่างเดียว) + YouTube Data API v3 อ่านเพลย์ลิสต์
  // และเล่นผ่านตัวเล่น YouTube IFrame (ไม่มีไฟล์เสียงให้ดึงมาเอง จึงใช้ visualizer/แสดงบนตัวละครกับเพลง YouTube ไม่ได้)
  const YT_SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';
  const YT_LS_KEY = 'tw-fileaccess-yt-client-id';
  let ytClientId = '', ytToken = '', ytExp = 0, ytAccount = '', ytErr = '';
  try { ytClientId = localStorage.getItem(YT_LS_KEY) || ''; } catch (e) { /* ใช้ไม่ได้ ก็ตั้งใหม่ทุกครั้ง */ }
  let ytPlaylists = [], ytQueue = [], ytIdx = -1, ytFails = 0, ytVol = 100, ytShown = true;
  let ytPlayer = null, ytPlayerReady = false, ytPlayerP = null, ytApiP = null, ytGisP = null;
  let ytDisposed = false;

  const ytMsg = (e) => (e && e.message) || String(e);
  const ytSafe = async (fn, fallback = '') => { try { ytErr = ''; return await fn(); } catch (e) { ytErr = ytMsg(e); return fallback; } };
  const ytTry = (fn, fallback = '') => { try { return fn(); } catch (e) { ytErr = ytMsg(e); return fallback; } };
  const ytSignedInNow = () => !!ytToken && Date.now() < ytExp - 30000;

  const ytLoadScript = (src, ready, timeoutMs) => new Promise((res, rej) => {
    if (ready()) return res();
    const s = document.createElement('script');
    const t = setTimeout(() => rej(new Error('โหลดสคริปต์จาก ' + new URL(src).host + ' นานเกินไป')), timeoutMs || 15000);
    s.src = src; s.async = true;
    s.onload = () => { clearTimeout(t); res(); };
    s.onerror = () => { clearTimeout(t); rej(new Error('โหลดสคริปต์จาก ' + new URL(src).host + ' ไม่ได้ (ไม่มีอินเทอร์เน็ต หรือหน้าเว็บบล็อกไว้)')); };
    document.head.appendChild(s);
  });
  const ytLoadGIS = () => ytGisP || (ytGisP = ytLoadScript('https://accounts.google.com/gsi/client',
    () => !!(window.google && window.google.accounts && window.google.accounts.oauth2)).catch((e) => { ytGisP = null; throw e; }));

  // ---------- บัญชี ----------
  const ytClearAccount = () => { ytToken = ''; ytExp = 0; ytAccount = ''; };
  const ytApi = async (path, params) => {
    if (!ytToken) throw new Error('ยังไม่ได้ลงชื่อเข้า');
    if (!ytSignedInNow()) { ytClearAccount(); throw new Error('การลงชื่อเข้าหมดอายุ (ประมาณ 1 ชั่วโมง) กรุณาลงชื่อเข้าใหม่'); }
    const u = new URL('https://www.googleapis.com/youtube/v3/' + path);
    for (const k in params) if (params[k] !== undefined && params[k] !== '') u.searchParams.set(k, params[k]);
    const r = await fetch(u.href, { headers: { Authorization: 'Bearer ' + ytToken } });
    if (!r.ok) {
      let m = '';
      try { const j = await r.json(); m = (j.error && j.error.message) || ''; } catch (e) { /* ไม่มีเนื้อหา */ }
      if (r.status === 401) { ytClearAccount(); m = 'การลงชื่อเข้าใช้ไม่ได้แล้ว กรุณาลงชื่อเข้าใหม่'; }
      else if (r.status === 403) m = (m ? m + ' — ' : '') + 'ตรวจว่าเปิด YouTube Data API v3 ในโปรเจกต์ Google Cloud แล้ว และเลือกสิทธิ์ครบ';
      throw new Error('YouTube API ' + r.status + (m ? ': ' + m : ''));
    }
    return r.json();
  };
  const ytFetchAll = async (path, params, cap) => {
    const out = []; let page = '';
    do {
      const j = await ytApi(path, Object.assign({}, params, { maxResults: 50, pageToken: page }));
      for (const it of (j.items || [])) out.push(it);
      page = j.nextPageToken || '';
    } while (page && out.length < cap);
    return out.slice(0, cap);
  };
  const ytSignIn = async () => {
    if (!ytClientId) throw new Error('ยังไม่ได้ตั้ง Client ID (ใช้บล็อก "ตั้ง Google Client ID")');
    await ytLoadGIS();
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('รอการลงชื่อเข้านานเกินไป')), 180000);
      const done = (fn, v) => { clearTimeout(t); fn(v); };
      const tc = window.google.accounts.oauth2.initTokenClient({
        client_id: ytClientId,
        scope: YT_SCOPE,
        callback: (r) => {
          if (r && r.error) return done(rej, new Error('ลงชื่อเข้าไม่สำเร็จ: ' + (r.error_description || r.error)));
          ytToken = r.access_token; ytExp = Date.now() + (Number(r.expires_in) || 3600) * 1000;
          done(res);
        },
        error_callback: (e) => done(rej, new Error('ลงชื่อเข้าไม่สำเร็จ: ' + ((e && (e.type || e.message)) || 'หน้าต่างถูกปิดหรือถูกบล็อก') + ' (ต้องกดบล็อกนี้ด้วยตัวเอง ไม่ใช่ให้สคริปต์รันเอง)'))
      });
      tc.requestAccessToken({ prompt: 'select_account' });
    });
    ytAccount = '';
    try { // ชื่อช่อง ใช้แสดงเฉยๆ ถ้าดึงไม่ได้ก็ไม่ถือว่าล้มเหลว
      const j = await ytApi('channels', { part: 'snippet', mine: 'true' });
      ytAccount = (j.items && j.items[0] && j.items[0].snippet && j.items[0].snippet.title) || '';
    } catch (e) { /* ข้าม */ }
  };
  const ytStopPlayer = () => {
    if (ytPlayer && ytPlayerReady) { try { ytPlayer.stopVideo(); } catch (e) { /* ignore */ } }
  };
  const ytSignOut = () => {
    const tok = ytToken;
    ytStopPlayer();
    ytClearAccount(); ytPlaylists = []; ytQueue = []; ytIdx = -1; ytFails = 0;
    if (tok && window.google && window.google.accounts && window.google.accounts.oauth2) {
      try { window.google.accounts.oauth2.revoke(tok, () => {}); } catch (e) { /* ignore */ }
    }
  };

  // ---------- เพลย์ลิสต์ ----------
  const ytResolve = (ref) => {
    const s = Cast.toString(ref).trim();
    if (/^\d+$/.test(s)) {
      const p = ytPlaylists[parseInt(s, 10) - 1];
      if (!p) throw new Error('ไม่มีเพลย์ลิสต์ลำดับที่ ' + s + ' (สั่ง "โหลดรายการเพลย์ลิสต์ของฉัน" ก่อน แล้วดูลำดับจาก JSON)');
      return p.id;
    }
    const byTitle = ytPlaylists.find((p) => p.title === s);
    if (byTitle) return byTitle.id;
    const m = s.match(/[?&]list=([\w-]+)/);
    if (m) return m[1];
    if (/^[\w-]{10,}$/.test(s)) return s;
    throw new Error('ไม่รู้จักเพลย์ลิสต์: ' + (s || '(ว่าง)'));
  };
  const ytLoadPlaylists = async () => {
    const items = await ytFetchAll('playlists', { part: 'snippet,contentDetails', mine: 'true' }, 200);
    ytPlaylists = items.map((p) => ({ id: p.id, title: (p.snippet && p.snippet.title) || '', count: (p.contentDetails && p.contentDetails.itemCount) || 0 }));
  };
  const ytLoadPlaylist = async (ref) => {
    const id = ytResolve(ref);
    const items = await ytFetchAll('playlistItems', { part: 'snippet,contentDetails', playlistId: id }, 500);
    const q = [];
    for (const it of items) {
      const sn = it.snippet || {};
      const vid = (it.contentDetails && it.contentDetails.videoId) || (sn.resourceId && sn.resourceId.videoId);
      if (!vid || sn.title === 'Deleted video' || sn.title === 'Private video') continue; // วิดีโอที่ถูกลบ/เข้าถึงไม่ได้
      const th = sn.thumbnails && (sn.thumbnails.medium || sn.thumbnails.default || sn.thumbnails.high);
      q.push({ id: vid, title: sn.title || '', channel: sn.videoOwnerChannelTitle || '', thumb: (th && th.url) || '' });
    }
    ytStopPlayer();
    ytQueue = q; ytIdx = -1; ytFails = 0;
  };

  // ---------- ตัวเล่น (IFrame) ----------
  const ytBox = document.createElement('div');
  ytBox.style.cssText = 'position:fixed;right:12px;bottom:12px;width:320px;height:200px;z-index:2147483000;background:#000;border-radius:8px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,.5)';
  const ytHost = document.createElement('div');
  ytBox.appendChild(ytHost);
  const ytApplyShown = () => { ytBox.style.transform = ytShown ? '' : 'translateX(150vw)'; };
  const ytLoadApi = () => ytApiP || (ytApiP = new Promise((res, rej) => {
    if (window.YT && window.YT.Player) return res();
    const prev = window.onYouTubeIframeAPIReady;
    const t = setTimeout(() => { ytApiP = null; rej(new Error('โหลดตัวเล่น YouTube นานเกินไป')); }, 15000);
    window.onYouTubeIframeAPIReady = () => { clearTimeout(t); if (typeof prev === 'function') { try { prev(); } catch (e) { /* ignore */ } } res(); };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => { clearTimeout(t); ytApiP = null; rej(new Error('โหลดตัวเล่น YouTube ไม่ได้ (ไม่มีอินเทอร์เน็ต หรือหน้าเว็บบล็อกไว้)')); };
    document.head.appendChild(s);
  }));
  const ytEnsurePlayer = () => ytPlayerP || (ytPlayerP = (async () => {
    await ytLoadApi();
    if (ytDisposed) throw new Error('ส่วนเสริมถูกโหลดใหม่แล้ว');
    document.body.appendChild(ytBox);
    ytApplyShown();
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('ตัวเล่น YouTube เริ่มทำงานไม่สำเร็จ (timeout)')), 15000);
      ytPlayer = new window.YT.Player(ytHost, {
        width: '100%', height: '100%',
        playerVars: { playsinline: 1, rel: 0, enablejsapi: 1, origin: location.origin },
        events: {
          onReady: () => { clearTimeout(t); ytPlayerReady = true; try { ytPlayer.setVolume(ytVol); } catch (e) { /* ignore */ } res(); },
          onStateChange: (ev) => ytOnState(ev.data),
          onError: (ev) => ytOnError(ev.data)
        }
      });
    });
    return ytPlayer;
  })().catch((e) => { ytPlayerP = null; ytPlayer = null; ytPlayerReady = false; ytBox.remove(); throw e; }));
  const YT_ERRORS = { 2: 'พารามิเตอร์ไม่ถูกต้อง', 5: 'ตัวเล่นผิดพลาด', 100: 'ไม่พบวิดีโอ/เป็นส่วนตัว', 101: 'เจ้าของไม่อนุญาตให้ฝัง', 150: 'เจ้าของไม่อนุญาตให้ฝัง', 153: 'ไม่มี referrer (หน้าเว็บส่งต้นทางไม่ได้)' };
  const ytPlayIdx = async (i) => {
    const it = ytQueue[i];
    if (!it) return;
    const p = await ytEnsurePlayer();
    ytIdx = i;
    media.pause(); // ไม่ให้เสียงจากเครื่องเล่นไฟล์ซ้อนกับ YouTube
    p.loadVideoById(it.id);
  };
  const ytGo = (i) => ytPlayIdx(i).catch((e) => { ytErr = ytMsg(e); });
  const ytOnState = (s) => {
    if (s === 1) ytFails = 0;
    if (s === 0 && ytIdx + 1 < ytQueue.length) ytGo(ytIdx + 1); // จบเพลง → เพลงถัดไป
  };
  const ytOnError = (code) => {
    const it = ytQueue[ytIdx];
    ytErr = 'เล่นเพลงนี้ไม่ได้' + (it ? ' "' + it.title + '"' : '') + ' (' + (YT_ERRORS[code] || 'รหัส ' + code) + ')';
    ytFails++;
    if (ytFails < ytQueue.length && ytIdx + 1 < ytQueue.length) ytGo(ytIdx + 1); // ข้ามเพลงเสีย
  };
  const ytPause = () => { if (ytPlayer && ytPlayerReady) { try { ytPlayer.pauseVideo(); } catch (e) { /* ignore */ } } };
  const ytOnStop = () => ytPause();
  runtime.on('PROJECT_STOP_ALL', ytOnStop);
  runtime.on('PROJECT_START', ytOnStop);

  const ytDispose = () => {
    ytDisposed = true;
    const off = runtime.off || runtime.removeListener;
    if (off) { off.call(runtime, 'PROJECT_STOP_ALL', ytOnStop); off.call(runtime, 'PROJECT_START', ytOnStop); }
    if (ytPlayer) { try { ytPlayer.destroy(); } catch (e) { /* ignore */ } }
    ytBox.remove();
    ytClearAccount();
  };
  const prevDispose = window.__twFileAccessDispose;
  window.__twFileAccessDispose = () => { try { ytDispose(); } catch (e) { /* ignore */ } if (prevDispose) prevDispose(); };

  const prevDispose2 = window.__twFileAccessDispose;
  window.__twFileAccessDispose = () => {
    try { fxAbort(); anTok++; imgTok++; syncStop(); skinSyncStop(); skinClear(); clearInterval(skinTimer); skinTimer = 0; if (actx) actx.close().catch(() => {}); } catch (e) { /* ignore */ }
    if (prevDispose2) prevDispose2();
  };

  // ---------- extension ----------
  class FileAccess {
    getInfo() {
      return {
        id: 'fileaccess',
        name: 'File Access',
        color1: '#2f80ed',
        blocks: [
          { blockType: Scratch.BlockType.LABEL, text: 'โฟลเดอร์หลัก' },
          { opcode: 'chooseFolder', blockType: Scratch.BlockType.COMMAND, text: 'เลือกโฟลเดอร์หลัก' },
          { opcode: 'chooseFiles', blockType: Scratch.BlockType.COMMAND, text: 'เลือกไฟล์ (หลายไฟล์ อ่านอย่างเดียว)' },
          { opcode: 'restoreFolder', blockType: Scratch.BlockType.COMMAND, text: 'เรียกโฟลเดอร์ที่จำไว้' },
          { opcode: 'forgetFolder', blockType: Scratch.BlockType.COMMAND, text: 'ลืมโฟลเดอร์หลัก' },
          { opcode: 'hasFolder', blockType: Scratch.BlockType.BOOLEAN, text: 'เลือกโฟลเดอร์แล้ว?' },
          { opcode: 'folderName', blockType: Scratch.BlockType.REPORTER, text: 'ชื่อโฟลเดอร์หลัก' },
          { opcode: 'getError', blockType: Scratch.BlockType.REPORTER, text: 'ข้อผิดพลาดล่าสุด' },

          { blockType: Scratch.BlockType.LABEL, text: 'Path' },
          { opcode: 'setPath', blockType: Scratch.BlockType.COMMAND, text: 'ตั้ง path เป็น [PATH]', arguments: { PATH: { type: Scratch.ArgumentType.STRING, defaultValue: '/' } } },
          { opcode: 'goUp', blockType: Scratch.BlockType.COMMAND, text: 'ถอยขึ้น 1 ชั้น' },
          { opcode: 'getPath', blockType: Scratch.BlockType.REPORTER, text: 'path ปัจจุบัน' },
          { opcode: 'createPath', blockType: Scratch.BlockType.COMMAND, text: 'สร้างโฟลเดอร์ [PATH]', arguments: { PATH: { type: Scratch.ArgumentType.STRING, defaultValue: 'newfolder' } } },
          { opcode: 'deletePath', blockType: Scratch.BlockType.COMMAND, text: 'ลบ [PATH] (ไฟล์หรือโฟลเดอร์)', arguments: { PATH: { type: Scratch.ArgumentType.STRING, defaultValue: 'newfolder' } } },
          { opcode: 'pathExists', blockType: Scratch.BlockType.BOOLEAN, text: '[PATH] มีอยู่?', arguments: { PATH: { type: Scratch.ArgumentType.STRING, defaultValue: 'file.txt' } } },
          { opcode: 'isFolder', blockType: Scratch.BlockType.BOOLEAN, text: '[PATH] เป็นโฟลเดอร์?', arguments: { PATH: { type: Scratch.ArgumentType.STRING, defaultValue: 'newfolder' } } },
          { opcode: 'listFolder', blockType: Scratch.BlockType.REPORTER, text: 'รายการใน [PATH] (JSON)', arguments: { PATH: { type: Scratch.ArgumentType.STRING, defaultValue: '.' } } },
          { opcode: 'listFolderArray', blockType: Scratch.BlockType.REPORTER, text: 'รายการใน [PATH] (array)', arguments: { PATH: { type: Scratch.ArgumentType.STRING, defaultValue: '.' } } },

          { blockType: Scratch.BlockType.LABEL, text: 'อ่าน / เขียนไฟล์' },
          { opcode: 'readText', blockType: Scratch.BlockType.REPORTER, text: 'อ่านข้อความจาก [PATH]', arguments: { PATH: { type: Scratch.ArgumentType.STRING, defaultValue: 'file.txt' } } },
          { opcode: 'writeText', blockType: Scratch.BlockType.COMMAND, text: 'เขียน [TEXT] ลง [PATH] (ทับ/สร้างใหม่)', arguments: { TEXT: { type: Scratch.ArgumentType.STRING, defaultValue: 'hello' }, PATH: { type: Scratch.ArgumentType.STRING, defaultValue: 'file.txt' } } },
          { opcode: 'appendText', blockType: Scratch.BlockType.COMMAND, text: 'เพิ่ม [TEXT] ต่อท้าย [PATH]', arguments: { TEXT: { type: Scratch.ArgumentType.STRING, defaultValue: 'more' }, PATH: { type: Scratch.ArgumentType.STRING, defaultValue: 'file.txt' } } },

          { blockType: Scratch.BlockType.LABEL, text: 'Metadata' },
          { opcode: 'fileInfo', blockType: Scratch.BlockType.REPORTER, text: 'ข้อมูลไฟล์ [PATH] (JSON)', arguments: { PATH: { type: Scratch.ArgumentType.STRING, defaultValue: 'song.mp3' } } },
          { opcode: 'audioTags', blockType: Scratch.BlockType.REPORTER, text: 'แท็ก mp3 ของ [PATH] (JSON)', arguments: { PATH: { type: Scratch.ArgumentType.STRING, defaultValue: 'song.mp3' } } },
          { opcode: 'audioTag', blockType: Scratch.BlockType.REPORTER, text: '[TAG] ของ [PATH]', arguments: { TAG: { type: Scratch.ArgumentType.STRING, menu: 'tags', defaultValue: 'title' }, PATH: { type: Scratch.ArgumentType.STRING, defaultValue: 'song.mp3' } } },
          { opcode: 'coverURI', blockType: Scratch.BlockType.REPORTER, text: 'ภาพปก (thumbnail) data URI ของ [PATH]', arguments: { PATH: { type: Scratch.ArgumentType.STRING, defaultValue: 'song.mp3' } } },
          { opcode: 'mediaInfo', blockType: Scratch.BlockType.REPORTER, text: 'ข้อมูลสื่อ [PATH] (duration/width/height JSON)', arguments: { PATH: { type: Scratch.ArgumentType.STRING, defaultValue: 'video.mp4' } } },

          { blockType: Scratch.BlockType.LABEL, text: 'เตรียมไฟล์ให้ใช้งาน' },
          { opcode: 'dataURI', blockType: Scratch.BlockType.REPORTER, text: 'data URI ของ [PATH]', arguments: { PATH: { type: Scratch.ArgumentType.STRING, defaultValue: 'video.mp4' } } },
          { opcode: 'blobURL', blockType: Scratch.BlockType.REPORTER, text: 'blob URL ของ [PATH]', arguments: { PATH: { type: Scratch.ArgumentType.STRING, defaultValue: 'video.mp4' } } },
          { opcode: 'revokeAll', blockType: Scratch.BlockType.COMMAND, text: 'ล้าง blob URL ที่ไม่ได้ใช้' },
          { opcode: 'preloadFile', blockType: Scratch.BlockType.COMMAND, text: 'โหลด [PATH] ไว้ล่วงหน้า (สูงสุด 3 ไฟล์)', arguments: { PATH: { type: Scratch.ArgumentType.STRING, defaultValue: 'song.mp3' } } },

          { blockType: Scratch.BlockType.LABEL, text: 'เครื่องเล่นเสียง/วิดีโอ' },
          { opcode: 'playerLoad', blockType: BC, text: 'โหลด [PATH] เข้าเครื่องเล่น', arguments: { PATH: { type: AS, defaultValue: 'song.mp3' } } },
          { opcode: 'playerPlay', blockType: BC, text: 'เล่น' },
          { opcode: 'playerPause', blockType: BC, text: 'หยุดชั่วคราว' },
          { opcode: 'playerStop', blockType: BC, text: 'หยุดและกลับไปต้น' },
          { opcode: 'playerSeek', blockType: BC, text: 'ไปที่ [SEC] วินาที', arguments: { SEC: { type: AN, defaultValue: 0 } } },
          { opcode: 'playerVolume', blockType: BC, text: 'ตั้งเสียงเป็น [VOL] %', arguments: { VOL: { type: AN, defaultValue: 100 } } },
          { opcode: 'playerRate', blockType: BC, text: 'ตั้งความเร็วเป็น [RATE]', arguments: { RATE: { type: AN, defaultValue: 1 } } },
          { opcode: 'playerLoopMode', blockType: BC, text: 'ตั้งโหมดวน [MODE]', arguments: { MODE: { type: AS, menu: 'loopModes', defaultValue: 'off' } } },
          { opcode: 'playerTime', blockType: BR, text: 'เวลาที่เล่น (วินาที)' },
          { opcode: 'playerDuration', blockType: BR, text: 'ความยาว (วินาที)' },
          { opcode: 'playerPlaying', blockType: BB, text: 'กำลังเล่นอยู่?' },
          { opcode: 'playerPath', blockType: BR, text: 'path ที่โหลดอยู่' },
          { opcode: 'playerHasVideo', blockType: BB, text: 'ไฟล์นี้มีภาพวิดีโอ?' },
          { opcode: 'playerVideoSize', blockType: BR, text: 'ขนาดวิดีโอ [ATTR] (พิกเซล)', arguments: { ATTR: { type: AS, menu: 'sizeAttr', defaultValue: 'width' } } },
          { opcode: 'whenEnded', blockType: Scratch.BlockType.EVENT, text: 'เมื่อเล่นจบ', isEdgeActivated: false },
          { opcode: 'whenLoaded', blockType: Scratch.BlockType.EVENT, text: 'เมื่อโหลดไฟล์ใหม่เข้าเครื่องเล่น', isEdgeActivated: false },
          { opcode: 'whenMediaNext', blockType: Scratch.BlockType.EVENT, text: 'เมื่อกดเพลงถัดไปบนแผงควบคุมระบบ (แจ้งเตือน/ล็อกสกรีน)', isEdgeActivated: false },
          { opcode: 'whenMediaPrev', blockType: Scratch.BlockType.EVENT, text: 'เมื่อกดเพลงก่อนหน้าบนแผงควบคุมระบบ (แจ้งเตือน/ล็อกสกรีน)', isEdgeActivated: false },

          { blockType: Scratch.BlockType.LABEL, text: 'คิวเพลง (เล่นต่ออัตโนมัติแม้อยู่พื้นหลัง)' },
          { opcode: 'queueAdd', blockType: BC, text: 'เพิ่ม [PATH] ต่อท้ายคิว', arguments: { PATH: { type: AS, defaultValue: 'song.mp3' } } },
          { opcode: 'queueClear', blockType: BC, text: 'ล้างคิว' },
          { opcode: 'queuePlay', blockType: BC, text: 'เล่นลำดับที่ [N] ในคิว', arguments: { N: { type: AN, defaultValue: 1 } } },
          { opcode: 'queueNext', blockType: BC, text: 'เล่นเพลงถัดไป' },
          { opcode: 'queuePrev', blockType: BC, text: 'เล่นเพลงก่อนหน้า' },
          { opcode: 'queueIndex', blockType: BR, text: 'ลำดับที่เล่นอยู่ในคิว' },
          { opcode: 'queueLength', blockType: BR, text: 'จำนวนเพลงในคิว' },
          { opcode: 'queueList', blockType: BR, text: 'รายการในคิว (JSON)' },

          { blockType: Scratch.BlockType.LABEL, text: 'แสดงภาพวิดีโอบนเวที' },
          { opcode: 'showVideo', blockType: BC, text: 'แสดงวิดีโอบน [TARGET]', arguments: { TARGET: { type: AS, menu: 'targets' } } },
          { opcode: 'stopShowing', blockType: BC, text: 'เลิกแสดงวิดีโอ/ภาพบน [TARGET]', arguments: { TARGET: { type: AS, menu: 'targets' } } },
          { opcode: 'showImage', blockType: BC, text: 'แสดงภาพ [PATH] บน [TARGET]', arguments: { PATH: { type: AS, defaultValue: 'image.png' }, TARGET: { type: AS, menu: 'targets' } } },
          { opcode: 'fitVideo', blockType: BC, text: 'ปรับ [TARGET] ให้พอดีกรอบ [W] × [H] (คงสัดส่วน)', arguments: { TARGET: { type: AS, menu: 'targets' }, W: { type: AN, defaultValue: 100 }, H: { type: AN, defaultValue: 200 } } },

          { blockType: Scratch.BlockType.LABEL, text: 'Visualizer (ข้อมูลคลื่นเสียง)' },
          { opcode: 'visBar', blockType: BR, text: 'ค่าแท่งที่ [I] จาก [N] แท่ง (0-100)', arguments: { I: { type: AN, defaultValue: 1 }, N: { type: AN, defaultValue: 32 } } },
          { opcode: 'visBarsJSON', blockType: BR, text: 'ค่าทุกแท่ง [N] แท่ง (JSON)', arguments: { N: { type: AN, defaultValue: 32 } } },
          { opcode: 'visLevel', blockType: BR, text: 'ระดับเสียงรวม (0-100)' },
          { opcode: 'visWaveJSON', blockType: BR, text: 'รูปคลื่น [N] จุด (JSON, -100 ถึง 100)', arguments: { N: { type: AN, defaultValue: 64 } } },
          { opcode: 'visSmoothing', blockType: BC, text: 'ตั้งความนุ่มของแท่ง [S] (0-0.99)', arguments: { S: { type: AN, defaultValue: 0.7 } } },

          { blockType: Scratch.BlockType.LABEL, text: 'PiP (ภาพซ้อนภาพ)' },
          { opcode: 'pipSupported', blockType: BB, text: 'รองรับ PiP?' },
          { opcode: 'pipEnter', blockType: BC, text: 'เข้าโหมด PiP' },
          { opcode: 'pipExit', blockType: BC, text: 'ออกจากโหมด PiP' },
          { opcode: 'pipActive', blockType: BB, text: 'อยู่ในโหมด PiP?' },
          { opcode: 'pipAuto', blockType: BC, text: 'เข้า PiP อัตโนมัติเมื่อสลับแอป [MODE]', arguments: { MODE: { type: AS, menu: 'onoff', defaultValue: 'on' } } },

          { blockType: Scratch.BlockType.LABEL, text: 'จัดการลิส' },
          { opcode: 'sortList', blockType: BC, text: 'จัดเรียงข้อมูลในลิส [LIST] ด้วย [MODE]', arguments: { LIST: { type: AS, menu: 'lists' }, MODE: { type: AS, menu: 'sortModes', defaultValue: 'az' } } },

          { blockType: Scratch.BlockType.LABEL, text: 'เอฟเฟกต์ตอนหยุด/เล่นต่อ' },
          { opcode: 'playerFx', blockType: BC, text: 'ตั้งเอฟเฟกต์ตอนหยุด/เล่นต่อเป็น [MODE] นาน [SEC] วินาที', arguments: { MODE: { type: AS, menu: 'fxModes', defaultValue: 'fade' }, SEC: { type: AN, defaultValue: 0.5 } } },

          { blockType: Scratch.BlockType.LABEL, text: 'ความดัง/ค่าแท่งตามช่วงเวลาของเพลง (ทำหลอดความคืบหน้า)' },
          { opcode: 'analyzeTrack', blockType: BC, text: 'วิเคราะห์ความดังของเพลงที่โหลดอยู่' },
          { opcode: 'analyzedReady', blockType: BB, text: 'วิเคราะห์เพลงนี้เสร็จแล้ว?' },
          { opcode: 'analyzeScale', blockType: BC, text: 'ตั้งสเกลความดังเป็น [MODE]', arguments: { MODE: { type: AS, menu: 'anScales', defaultValue: 'peak' } } },
          { opcode: 'loudSeg', blockType: BR, text: 'ความดังช่วงที่ [I] จาก [N] ส่วนของเพลง (0-100)', arguments: { I: { type: AN, defaultValue: 1 }, N: { type: AN, defaultValue: 50 } } },
          { opcode: 'loudJSON', blockType: BR, text: 'ความดังทุกส่วน แบ่งเพลงเป็น [N] ส่วน (JSON)', arguments: { N: { type: AN, defaultValue: 50 } } },
          { opcode: 'loudAt', blockType: BR, text: 'ความดังที่วินาทีที่ [SEC] (0-100)', arguments: { SEC: { type: AN, defaultValue: 0 } } },
          { opcode: 'barAt', blockType: BR, text: 'ค่าแท่งที่ [I] จาก [N] แท่ง ที่วินาทีที่ [SEC] (0-100)', arguments: { I: { type: AN, defaultValue: 1 }, N: { type: AN, defaultValue: 32 }, SEC: { type: AN, defaultValue: 0 } } },
          { opcode: 'barsAtJSON', blockType: BR, text: 'ค่าทุกแท่ง [N] แท่ง ที่วินาทีที่ [SEC] (JSON)', arguments: { N: { type: AN, defaultValue: 32 }, SEC: { type: AN, defaultValue: 0 } } },

          { blockType: Scratch.BlockType.LABEL, text: 'ภาพ/ภาพปกใน costume (โหลดไว้ล่วงหน้า)' },
          { opcode: 'imgSetRes', blockType: BC, text: 'ตั้งความละเอียดภาพที่โหลด [S] (0.0-1.0)', arguments: { S: { type: AN, defaultValue: 0.5 } } },
          { opcode: 'imgSetMax', blockType: BC, text: 'ตั้งขนาดภาพสูงสุด [PX] px (ด้านยาวสุด, 0 = ไม่จำกัด) และปรับภาพที่โหลดแล้วด้วย', arguments: { PX: { type: AN, defaultValue: 100 } } },
          { opcode: 'imgLoad', blockType: BC, text: 'โหลดภาพของไฟล์ [NAME] เข้า costume ของ [TARGET]', arguments: { NAME: { type: AS, defaultValue: 'song.mp3' }, TARGET: { type: AS, menu: 'targets' } } },
          { opcode: 'imgLoadList', blockType: BC, text: 'โหลดภาพของไฟล์ตามลิส [LIST] เข้า costume ของ [TARGET]', arguments: { LIST: { type: AS, menu: 'lists' }, TARGET: { type: AS, menu: 'targets' } } },
          { opcode: 'imgCount', blockType: BR, text: 'จำนวนภาพที่โหลดไว้ใน [TARGET]', arguments: { TARGET: { type: AS, menu: 'targets' } } },
          { opcode: 'imgHas', blockType: BB, text: 'ภาพ [NAME] โหลดไว้ใน [TARGET] แล้ว?', arguments: { NAME: { type: AS, defaultValue: 'cover.jpg' }, TARGET: { type: AS, menu: 'targets' } } },
          { opcode: 'imgRemove', blockType: BC, text: 'ลบภาพ [NAME] ที่โหลดไว้จาก [TARGET]', arguments: { NAME: { type: AS, defaultValue: 'cover.jpg' }, TARGET: { type: AS, menu: 'targets' } } },
          { opcode: 'imgRemoveList', blockType: BC, text: 'ลบภาพตามลิส [LIST] ที่โหลดไว้จาก [TARGET]', arguments: { LIST: { type: AS, menu: 'lists' }, TARGET: { type: AS, menu: 'targets' } } },
          { opcode: 'imgRemoveAll', blockType: BC, text: 'ลบภาพที่โหลดไว้ทั้งหมดจาก [TARGET]', arguments: { TARGET: { type: AS, menu: 'targetsAll' } } },
          { opcode: 'imgSyncOn', blockType: BC, text: 'เปิดซิงก์ภาพอัตโนมัติ: ไฟล์ในลิส [LIST] → costume ของ [TARGET]', arguments: { LIST: { type: AS, menu: 'lists' }, TARGET: { type: AS, menu: 'targets' } } },
          { opcode: 'imgSyncKeep', blockType: BC, text: 'ตั้งการเก็บภาพที่ไม่อยู่ในลิสแล้ว: รอ [SEC] วินาทีก่อนลบ เก็บค้างไว้ไม่เกิน [N] ภาพ', arguments: { SEC: { type: AN, defaultValue: 10 }, N: { type: AN, defaultValue: 50 } } },
          { opcode: 'imgSyncOff', blockType: BC, text: 'ปิดซิงก์ภาพอัตโนมัติ' },
          { opcode: 'imgSyncActive', blockType: BB, text: 'ซิงก์ภาพอัตโนมัติเปิดอยู่?' },
          { opcode: 'imgSyncBusy', blockType: BB, text: 'ซิงก์ภาพกำลังโหลด/ลบอยู่?' },
          { opcode: 'imgSyncError', blockType: BR, text: 'ข้อผิดพลาดการซิงก์ภาพ' },


          { blockType: Scratch.BlockType.LABEL, text: 'ภาพแคชในหน่วยความจำ (เร็ว ไม่ใช้ costume)' },
          { opcode: 'cacheSetTier', blockType: BC, text: 'ตั้งขนาดโหลดของชุดแคช [TIER]: กว้าง [W] สูง [H] px (0 = ไม่จำกัด) แบบ [MODE]', arguments: { TIER: { type: AS, defaultValue: 'หลัก' }, W: { type: AN, defaultValue: 100 }, H: { type: AN, defaultValue: 100 }, MODE: { type: AS, menu: 'loadModes', defaultValue: 'fit' } } },
          { opcode: 'cacheLoad', blockType: BC, text: 'โหลดภาพของไฟล์ [NAME] เข้าแคชหน่วยความจำ ชุด [TIER]', arguments: { NAME: { type: AS, defaultValue: 'song.mp3' }, TIER: { type: AS, defaultValue: 'หลัก' } } },
          { opcode: 'cacheLoadList', blockType: BC, text: 'โหลดภาพของไฟล์ตามลิส [LIST] เข้าแคชหน่วยความจำ ชุด [TIER]', arguments: { LIST: { type: AS, menu: 'lists' }, TIER: { type: AS, defaultValue: 'หลัก' } } },
          { opcode: 'cacheSyncOn', blockType: BC, text: 'เปิดโหลดภาพเข้าแคชอัตโนมัติจากลิส [LIST] ชุด [TIER]', arguments: { LIST: { type: AS, menu: 'lists' }, TIER: { type: AS, defaultValue: 'หลัก' } } },
          { opcode: 'cacheSyncOff', blockType: BC, text: 'ปิดโหลดภาพเข้าแคชอัตโนมัติ' },
          { opcode: 'cacheShow', blockType: BC, text: 'แสดงภาพแคช [NAME] ชุด [TIER] บน [TARGET] (ถ้ายังไม่มีจะเริ่มโหลดให้เอง)', arguments: { NAME: { type: AS, defaultValue: 'song.mp3' }, TIER: { type: AS, defaultValue: 'หลัก' }, TARGET: { type: AS, menu: 'targets' } } },
          { opcode: 'cacheShowSized', blockType: BC, text: 'แสดงภาพแคช [NAME] ชุด [TIER] บน [TARGET] ขนาดแสดง กว้าง [W] สูง [H] px แบบ [MODE] (เรียกซ้ำทุกเฟรมได้)', arguments: { NAME: { type: AS, defaultValue: 'song.mp3' }, TIER: { type: AS, defaultValue: 'หลัก' }, TARGET: { type: AS, menu: 'targets' }, W: { type: AN, defaultValue: 100 }, H: { type: AN, defaultValue: 100 }, MODE: { type: AS, menu: 'viewModes', defaultValue: 'fit' } } },
          { opcode: 'cacheReady', blockType: BB, text: 'ภาพแคช [NAME] ชุด [TIER] พร้อมแล้ว?', arguments: { NAME: { type: AS, defaultValue: 'song.mp3' }, TIER: { type: AS, defaultValue: 'หลัก' } } },
          { opcode: 'cacheCount', blockType: BR, text: 'จำนวนภาพในแคช' },
          { opcode: 'cachePending', blockType: BR, text: 'จำนวนภาพที่รอโหลดอยู่' },
          { opcode: 'cacheSet', blockType: BC, text: 'ตั้งแคชภาพ: เก็บไม่เกิน [N] ภาพ ลบภาพที่ไม่ได้ใช้เกิน [SEC] วินาที (0 = ไม่ลบตามเวลา)', arguments: { N: { type: AN, defaultValue: 200 }, SEC: { type: AN, defaultValue: 30 } } },
          { opcode: 'cacheRemove', blockType: BC, text: 'ลบภาพแคช [NAME] ชุด [TIER]', arguments: { NAME: { type: AS, defaultValue: 'song.mp3' }, TIER: { type: AS, defaultValue: 'หลัก' } } },
          { opcode: 'cacheClear', blockType: BC, text: 'ลบภาพแคชทั้งหมด' },
          { opcode: 'cacheError', blockType: BR, text: 'ข้อผิดพลาดล่าสุดของแคชภาพ' },
          { opcode: 'cacheBytes', blockType: BR, text: 'ขนาดแคชภาพรวม (ประมาณ) หน่วย [UNIT]', arguments: { UNIT: { type: AS, menu: 'byteUnits', defaultValue: 'mb' } } },
          { opcode: 'cacheStats', blockType: BR, text: 'สถิติแคชภาพ (JSON: จำนวน/ขนาด/แยกตามชุด)' },
          { opcode: 'cacheImageInfo', blockType: BR, text: 'ข้อมูลภาพแคช [NAME] ชุด [TIER] (JSON)', arguments: { NAME: { type: AS, defaultValue: 'song.mp3' }, TIER: { type: AS, defaultValue: 'หลัก' } } },

          { blockType: Scratch.BlockType.LABEL, text: 'YouTube (ลงชื่อเข้า + เพลย์ลิสต์)' },
          { opcode: 'ytSetClientId', blockType: BC, text: 'ตั้ง Google Client ID เป็น [ID]', arguments: { ID: { type: AS, defaultValue: 'xxxx.apps.googleusercontent.com' } } },
          { opcode: 'ytSignIn', blockType: BC, text: 'ลงชื่อเข้า Google (YouTube)' },
          { opcode: 'ytSignOut', blockType: BC, text: 'ลงชื่อออก (YouTube)' },
          { opcode: 'ytSignedIn', blockType: BB, text: 'ลงชื่อเข้า YouTube อยู่?' },
          { opcode: 'ytAccountName', blockType: BR, text: 'ชื่อบัญชี YouTube' },
          { opcode: 'ytLoadPlaylists', blockType: BC, text: 'โหลดรายการเพลย์ลิสต์ของฉัน' },
          { opcode: 'ytPlaylistsJSON', blockType: BR, text: 'รายการเพลย์ลิสต์ของฉัน (JSON)' },
          { opcode: 'ytLoadPlaylist', blockType: BC, text: 'โหลดเพลย์ลิสต์ [PL] (ลำดับ/ชื่อ/ID/ลิงก์)', arguments: { PL: { type: AS, defaultValue: '1' } } },
          { opcode: 'ytQueueJSON', blockType: BR, text: 'รายการเพลงในเพลย์ลิสต์ (JSON)' },
          { opcode: 'ytPlayItem', blockType: BC, text: 'เล่นเพลงลำดับที่ [N] (YouTube)', arguments: { N: { type: AN, defaultValue: 1 } } },
          { opcode: 'ytPlay', blockType: BC, text: 'เล่น/เล่นต่อ (YouTube)' },
          { opcode: 'ytPause', blockType: BC, text: 'หยุดชั่วคราว (YouTube)' },
          { opcode: 'ytNext', blockType: BC, text: 'เพลงถัดไป (YouTube)' },
          { opcode: 'ytPrev', blockType: BC, text: 'เพลงก่อนหน้า (YouTube)' },
          { opcode: 'ytSeek', blockType: BC, text: 'ข้ามไปวินาทีที่ [SEC] (YouTube)', arguments: { SEC: { type: AN, defaultValue: 0 } } },
          { opcode: 'ytVolume', blockType: BC, text: 'ตั้งระดับเสียง YouTube เป็น [VOL] %', arguments: { VOL: { type: AN, defaultValue: 100 } } },
          { opcode: 'ytShowPlayer', blockType: BC, text: 'แสดงตัวเล่น YouTube [MODE]', arguments: { MODE: { type: AS, menu: 'onoff', defaultValue: 'on' } } },
          { opcode: 'ytTitle', blockType: BR, text: 'ชื่อเพลง (YouTube)' },
          { opcode: 'ytChannel', blockType: BR, text: 'ช่องของเพลง (YouTube)' },
          { opcode: 'ytThumbnail', blockType: BR, text: 'ลิงก์ภาพปก (YouTube)' },
          { opcode: 'ytTime', blockType: BR, text: 'เวลาที่เล่นอยู่ (วินาที, YouTube)' },
          { opcode: 'ytDuration', blockType: BR, text: 'ความยาวเพลง (วินาที, YouTube)' },
          { opcode: 'ytPlaying', blockType: BB, text: 'YouTube กำลังเล่นอยู่?' },
          { opcode: 'ytIndex', blockType: BR, text: 'ลำดับเพลงที่เล่น (YouTube)' },
          { opcode: 'ytLength', blockType: BR, text: 'จำนวนเพลงในเพลย์ลิสต์' },
          { opcode: 'ytError', blockType: BR, text: 'ข้อผิดพลาดล่าสุด (YouTube)' }
        ],
        menus: {
          tags: { acceptReporters: true, items: ['title', 'artist', 'album', 'year', 'track', 'genre'] },
          loopModes: { acceptReporters: false, items: [{ text: 'ไม่วน', value: 'off' }, { text: 'วนเพลงเดียว', value: 'one' }, { text: 'วนทั้งคิว', value: 'all' }] },
          sizeAttr: { acceptReporters: false, items: [{ text: 'กว้าง', value: 'width' }, { text: 'สูง', value: 'height' }] },
          onoff: { acceptReporters: false, items: [{ text: 'เปิด', value: 'on' }, { text: 'ปิด', value: 'off' }] },
          fxModes: { acceptReporters: false, items: [{ text: 'ปิด', value: 'off' }, { text: 'เฟดเสียง', value: 'fade' }, { text: 'ลดความเร็ว', value: 'slow' }, { text: 'เฟดเสียง + ลดความเร็ว', value: 'both' }] },
          anScales: { acceptReporters: false, items: [{ text: 'ปรับให้ส่วนที่ดังสุดของเพลง = 100', value: 'peak' }, { text: 'ตามจริง (เหมือนระดับเสียงรวม)', value: 'abs' }] },
          loadModes: { acceptReporters: false, items: [{ text: 'คงสัดส่วน (ไม่ขยายเกินต้นฉบับ)', value: 'fit' }, { text: 'ยืดให้เท่าขนาดที่ตั้ง', value: 'stretch' }] },
          viewModes: { acceptReporters: false, items: [{ text: 'คงสัดส่วน (พอดีกรอบ)', value: 'fit' }, { text: 'ยืดให้เต็มกรอบ', value: 'stretch' }] },
          byteUnits: { acceptReporters: false, items: [{ text: 'ไบต์', value: 'b' }, { text: 'KB', value: 'kb' }, { text: 'MB', value: 'mb' }] },
          targetsAll: { acceptReporters: true, items: 'getTargetsAll' },
          targets: { acceptReporters: true, items: 'getTargets' },
          lists: { acceptReporters: false, items: 'getLists' },
          sortModes: { acceptReporters: false, items: [{ text: 'ใหม่→เก่า', value: 'newold' }, { text: 'เก่า→ใหม่', value: 'oldnew' }, { text: 'วันที่แก้ไขไฟล์', value: 'modified' }, { text: 'A-Z', value: 'az' }, { text: 'Z-A', value: 'za' }, { text: 'สุ่ม', value: 'random' }] }
        }
      };
    }

    // --- folder ---
    chooseFolder() {
      return safe(async () => {
        if (window.showDirectoryPicker) {
          try {
            const h = await window.showDirectoryPicker({ mode: 'readwrite' });
            root = h; vfs = null; cwd = []; onRootChanged();
            try { await idb('readwrite', (s) => s.put(h, KEY)); } catch (e) { /* จำไว้ไม่ได้ แต่ใช้งานต่อได้ */ }
            return;
          } catch (e) {
            if (e && e.name === 'AbortError') return;
            // ใช้ไม่ได้ในสภาพแวดล้อมนี้ → ลองโหมดสำรอง
          }
        }
        const files = await pickFiles(true);
        if (!files.length) throw new Error('ไม่ได้เลือกโฟลเดอร์ (อุปกรณ์นี้อาจเลือกโฟลเดอร์ไม่ได้ ลองบล็อก "เลือกไฟล์")');
        loadVirtual(files, true);
      });
    }
    chooseFiles() {
      return safe(async () => {
        const files = await pickFiles(false);
        if (!files.length) throw new Error('ไม่ได้เลือกไฟล์');
        loadVirtual(files, false);
      });
    }
    restoreFolder() {
      return safe(async () => {
        const h = await idb('readonly', (s) => s.get(KEY));
        if (!h) throw new Error('ยังไม่มีโฟลเดอร์ที่จำไว้');
        if (!(await ensurePerm(h, true))) throw new Error('ไม่ได้รับอนุญาตเข้าถึงโฟลเดอร์');
        try { await h.values().next(); } catch (e) { throw new Error('โฟลเดอร์ที่จำไว้เข้าถึงไม่ได้แล้ว (อาจถูกย้ายหรือลบ) กรุณาเลือกใหม่'); }
        root = h; vfs = null; cwd = []; onRootChanged();
      });
    }
    forgetFolder() {
      return safe(async () => { root = null; vfs = null; cwd = []; onRootChanged(); await idb('readwrite', (s) => s.delete(KEY)); });
    }
    hasFolder() { return !!root || !!vfs; }
    folderName() { return root ? root.name : (vfs ? vname : ''); }
    getError() { return lastError; }

    // --- path ---
    setPath(a) {
      return safe(async () => {
        const parts = parse(a.PATH);
        if (vfs) {
          if (!vIsDir(parts)) throw new Error('ไม่พบโฟลเดอร์: ' + a.PATH);
        } else {
          await dirHandle(parts, false);
        }
        cwd = parts;
      });
    }
    goUp() { cwd.pop(); }
    getPath() { return '/' + cwd.join('/'); }
    createPath(a) {
      return safe(async () => { await dirHandle(parse(a.PATH), true); listCache.clear(); arrCache.clear(); });
    }
    deletePath(a) {
      return safe(async () => {
        const parts = parse(a.PATH);
        const name = parts.pop();
        if (!name) throw new Error('ลบโฟลเดอร์หลักไม่ได้');
        const d = await dirHandle(parts, false);
        await d.removeEntry(name, { recursive: true });
        const key = [...parts, name].join('/');
        forgetPrefix(key);
        const here = cwd.join('/');
        if (here === key || here.startsWith(key + '/')) cwd = parts; // path ปัจจุบันถูกลบ → ถอยขึ้นมา
      });
    }
    pathExists(a) { return safe(async () => (await kindOf(a.PATH)) !== null, false); }
    isFolder(a) { return safe(async () => (await kindOf(a.PATH)) === 'directory', false); }
    listFolder(a) { return safe(() => listDir(parse(a.PATH)), '[]'); }
    listFolderArray(a) {
      const parts = parse(a.PATH), key = parts.join('/'), c = arrCache.get(key);
      const read = async () => {
        const e = { json: await buildRows(parts), checked: Date.now() };
        arrCache.set(key, e);
        return e;
      };
      if (c) {
        lastError = '';
        if (Date.now() - c.checked >= META_FRESH) {
          c.checked = Date.now(); // กันเรียกซ้ำรัวๆ ระหว่างรอตรวจ
          read().catch(() => { if (arrCache.get(key) === c) arrCache.delete(key); });
        }
        return c.json;
      }
      return safe(async () => (await read()).json, '[]');
    }

    // --- read/write ---
    readText(a) { return safe(async () => (await getFile(a.PATH)).text()); }
    writeText(a) {
      return safe(async () => {
        const fh = await fileHandle(a.PATH, true);
        await writeTo(fh, (w) => w.write(String(a.TEXT)));
        metaCache.delete(keyOf(a.PATH)); infoCache.delete(keyOf(a.PATH)); imgCache.delete(keyOf(a.PATH)); dropPre(keyOf(a.PATH));
        listCache.clear(); arrCache.clear();
      });
    }
    appendText(a) {
      return safe(async () => {
        const fh = await fileHandle(a.PATH, true);
        const size = (await fh.getFile()).size;
        await writeTo(fh, async (w) => { await w.seek(size); await w.write(String(a.TEXT)); }, { keepExistingData: true });
        metaCache.delete(keyOf(a.PATH)); infoCache.delete(keyOf(a.PATH)); imgCache.delete(keyOf(a.PATH)); dropPre(keyOf(a.PATH));
        listCache.clear(); arrCache.clear();
      });
    }

    // --- metadata ---
    fileInfo(a) {
      const key = keyOf(a.PATH), c = infoCache.get(key);
      const read = async () => {
        const f = await getFile(a.PATH);
        const e = { json: JSON.stringify({ name: f.name, size: f.size, type: f.type, lastModified: f.lastModified }), checked: Date.now() };
        infoCache.set(key, e);
        if (infoCache.size > MAX_META) infoCache.delete(infoCache.keys().next().value);
        return e;
      };
      if (c) {
        lastError = '';
        if (Date.now() - c.checked >= META_FRESH) {
          c.checked = Date.now(); // กันเรียกซ้ำรัวๆ ระหว่างรอตรวจ
          read().catch(() => { if (infoCache.get(key) === c) infoCache.delete(key); });
        }
        return c.json;
      }
      return safe(async () => (await read()).json);
    }
    audioTags(a) {
      const m = peekMeta(a.PATH);
      if (m) { lastError = ''; return m.tagsJSON || (m.tagsJSON = JSON.stringify({ ...m.tags, hasCover: !!m.cover })); }
      return safe(async () => {
        const e = await loadMeta(a.PATH);
        return e.tagsJSON || (e.tagsJSON = JSON.stringify({ ...e.tags, hasCover: !!e.cover }));
      });
    }
    audioTag(a) {
      const tag = Scratch.Cast.toString(a.TAG);
      const m = peekMeta(a.PATH);
      if (m) { lastError = ''; return m.tags[tag] || ''; }
      return safe(async () => (await loadMeta(a.PATH)).tags[tag] || '');
    }
    coverURI(a) {
      const m = peekMeta(a.PATH);
      if (m && (!m.cover || m.coverURI)) { lastError = ''; return m.cover ? m.coverURI : ''; }
      return safe(async () => {
        const e = await loadMeta(a.PATH);
        if (!e.cover) return '';
        if (!e.coverURI) {
          if (!e.coverP) { e.coverP = toDataURI(e.cover); e.coverP.then((u) => { e.coverURI = u; }, () => { e.coverP = null; }); }
          await e.coverP;
        }
        return e.coverURI;
      });
    }
    mediaInfo(a) {
      const m = peekMeta(a.PATH);
      if (m && m.mediaJSON) { lastError = ''; return m.mediaJSON; }
      return safe(async () => {
        const e = await loadMeta(a.PATH);
        if (e.mediaJSON) return e.mediaJSON;
        if (!e.mediaP) {
          e.mediaP = fileURL(a.PATH).then(probeMedia);
          e.mediaP.catch(() => { e.mediaP = null; });
        }
        e.mediaJSON = JSON.stringify(await e.mediaP);
        return e.mediaJSON;
      });
    }

    // --- prepare ---
    dataURI(a) {
      return safe(async () => {
        const f = await getFile(a.PATH);
        if (f.size > MAX_DATAURI) {
          throw new Error('ไฟล์ใหญ่เกินไปสำหรับ data URI (' + Math.round(f.size / 1048576) + ' MB) ใช้ blob URL หรือเครื่องเล่นแทน');
        }
        return toDataURI(f);
      });
    }
    blobURL(a) {
      return safe(() => fileURL(a.PATH));
    }
    revokeAll() {
      for (const c of urlCache.values()) dropURL(c.url);
      urlCache.clear();
    }

    // ----- เครื่องเล่น -----
    playerLoad(a) { return safe(() => loadPath(Cast.toString(a.PATH))); }
    playerPlay() {
      return trySync(() => {
        if (!media.src) throw new Error('ยังไม่ได้โหลดไฟล์เข้าเครื่องเล่น');
        resumeCtx();
        fxPlay(); // ถ้าตั้งเอฟเฟกต์ไว้จะเฟด/ไล่ความเร็วขึ้น ไม่ตั้งก็เล่นทันทีเหมือนเดิม
        wantFrames();
      });
    }
    playerPause() { fxPause(); }
    playerStop() { fxAbort(); media.pause(); if (media.src) media.currentTime = 0; }
    playerSeek(a) { const t = Cast.toNumber(a.SEC); if (media.src && isFinite(t)) media.currentTime = Math.max(0, t); }
    playerVolume(a) {
      userVol = Math.min(1, Math.max(0, Cast.toNumber(a.VOL) / 100));
      if (userGain) userGain.gain.value = userVol; else media.volume = userVol * fx.level; // มีกราฟเสียงแล้ว → ปรับหลัง analyser เพื่อไม่ให้ visualizer ผันตาม
    }
    playerRate(a) {
      const v = Math.min(16, Math.max(0.0625, Cast.toNumber(a.RATE) || 1));
      if (fx.active) fx.base = v; else media.playbackRate = v; // ระหว่างเอฟเฟกต์ให้เป็นความเร็วปลายทางที่จะกลับไปหา
    }
    playerLoopMode(a) {
      loopMode = ['off', 'one', 'all'].includes(a.MODE) ? a.MODE : 'off';
      media.loop = loopMode === 'one';
    }
    playerTime() { return media.currentTime || 0; }
    playerDuration() { return isFinite(media.duration) ? media.duration : 0; }
    playerPlaying() { return !media.paused && !media.ended && !(fx.active && fx.target === 'pause'); }
    playerPath() { return curPath; }
    playerHasVideo() { return media.videoWidth > 0; }
    playerVideoSize(a) { return a.ATTR === 'height' ? media.videoHeight : media.videoWidth; }

    // ----- คิว -----
    queueAdd(a) { queue.push(absPath(Cast.toString(a.PATH))); }
    queueClear() { queue = []; qi = -1; }
    queuePlay(a) {
      return safe(async () => {
        const n = Math.floor(Cast.toNumber(a.N));
        if (!(n >= 1 && n <= queue.length)) throw new Error('ไม่มีลำดับที่ ' + n + ' ในคิว');
        qi = n - 1;
        await playPath(queue[qi]);
      });
    }
    queueNext() { return safe(() => advance(1)); }
    queuePrev() { return safe(() => advance(-1)); }
    queueIndex() { return qi + 1; }
    queueLength() { return queue.length; }
    queueList() { return JSON.stringify(queue); }

    // ----- แสดงภาพ -----
    getTargets() {
      return [{ text: 'ตัวนี้', value: '_myself_' }]
        .concat(runtime.targets.filter((t) => t.isOriginal && !t.isStage).map((t) => t.getName()));
    }
    _target(name, util) {
      const t = name === '_myself_' ? util.target : runtime.getSpriteTargetByName(Cast.toString(name));
      if (!t) throw new Error('ไม่พบตัวละคร');
      return t;
    }
    showVideo(a, util) {
      return trySync(() => {
        const t = this._target(a.TARGET, util);
        const s = ensureSkin();
        const d = renderer._allDrawables[t.drawableID];
        if (d && d.skin === s) return; // แสดงอยู่แล้ว เรียกซ้ำทุกเฟรมได้ ไม่เสียแรง
        s.upload();
        renderer.updateDrawableSkinId(t.drawableID, s._id);
        wantFrames();
      });
    }
    stopShowing(a, util) {
      return trySync(() => {
        const t = this._target(a.TARGET, util);
        const d = renderer && renderer._allDrawables[t.drawableID];
        const c = imgByTarget.get(t.id);
        if (d && d.skin && ((skin && d.skin === skin) || (c && d.skin.id === c.id) || (d.skin && skinById.has(d.skin.id)))) t.setCostume(t.currentCostume);
      });
    }
    fitVideo(a, util) {
      return trySync(() => {
        const t = this._target(a.TARGET, util);
        if (!skin || !media.videoWidth) throw new Error('ยังไม่มีภาพวิดีโอให้ปรับขนาด');
        const W = Math.max(1, Cast.toNumber(a.W)), H = Math.max(1, Cast.toNumber(a.H));
        const apply = () => {
          skin.upload();
          const [w, h] = skin.size;
          if (w > 1 || h > 1) t.setSize(Math.min(W / w, H / h) * 100);
        };
        if (media.readyState >= 2) apply(); else media.addEventListener('loadeddata', apply, { once: true });
      });
    }

    showImage(a, util) {
      let t, path;
      try {
        if (!renderer) throw new Error('แสดงภาพไม่ได้ในสภาพแวดล้อมนี้ (ไม่มี renderer)');
        t = this._target(a.TARGET, util);
        path = Cast.toString(a.PATH);
      } catch (e) { lastError = errMsg(e); return; }
      const key = keyOf(path), cv = cachedImage(key);
      if (cv) return trySync(() => imgShow(t, key, cv)); // มีในแคช → แสดงทันที ไม่รอ
      return safe(async () => { imgShow(t, key, await getImage(path)); });
    }
    preloadFile(a) { return safe(() => doPreload(Cast.toString(a.PATH))); }

    // ----- จัดการลิส -----
    getLists() {
      const out = [], seen = new Set();
      const add = (t) => {
        if (!t) return;
        for (const id in t.variables) {
          const v = t.variables[id];
          if (v.type === 'list' && !seen.has(v.id)) { seen.add(v.id); out.push({ text: v.name, value: v.id }); }
        }
      };
      add(vm.editingTarget); add(runtime.getTargetForStage());
      return out.length ? out : [{ text: '(ยังไม่มีลิส)', value: '' }];
    }
    // ในโปรเจกต์ที่คอมไพล์ (รวมถึงไฟล์ที่ package เป็น HTML) ช่องชื่อ LIST ถูกส่งมาเป็นข้อความ "[object Object]" แทนรหัสลิส
    // → อ่านรหัสลิสที่เลือกไว้จากตัวบล็อกที่กำลังทำงานอยู่แทน (ในโหมดปกติ a.LIST เป็นรหัสลิสอยู่แล้ว ไม่ต้องใช้ทางนี้)
    _listFromBlock(util) {
      try {
        const th = util && util.thread, id = th && th.peekStack && th.peekStack();
        const blk = id && util.target.blocks.getBlock(id);
        const f = blk && blk.fields && blk.fields.LIST;
        return f ? Cast.toString(f.value) : '';
      } catch (e) { return ''; }
    }
    _findList(ref, util) {
      let name = ref && typeof ref === 'object' ? Cast.toString(ref.id || ref.value || ref.name || '') : Cast.toString(ref);
      if (name === '[object Object]' || name === '') name = this._listFromBlock(util) || name;
      let v = util.target.lookupVariableById(name);
      if (!v || v.type !== 'list') v = util.target.lookupVariableByNameAndType(name, 'list');
      if (!v || !Array.isArray(v.value)) throw new Error('ไม่พบลิส: ' + (name || '(ว่าง)'));
      return v;
    }
    sortList(a, util) {
      let v;
      try { v = this._findList(a.LIST, util); } catch (e) { lastError = errMsg(e); return; }
      const mode = Cast.toString(a.MODE);
      const apply = (items) => { v.value = items; v._monitorUpToDate = false; }; // ให้จอแสดงลิสอัปเดต
      if (mode === 'modified') {
        // รายการในลิสต้องเป็นชื่อ/path ไฟล์ → เรียงตามวันที่แก้ไข ใหม่สุดก่อน (ไฟล์ที่หาไม่เจอไปท้ายสุด)
        return safe(async () => {
          const names = [...new Set(v.value.map(String))], when = new Map();
          for (let i = 0; i < names.length; i += 16) {
            await Promise.all(names.slice(i, i + 16).map(async (n) => {
              try { when.set(n, (await getFile(n)).lastModified); } catch (e) { when.set(n, 0); }
            }));
          }
          const nat = (x, y) => String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' });
          apply(v.value.slice().sort((x, y) => ((when.get(String(y)) || 0) - (when.get(String(x)) || 0)) || nat(x, y)));
        });
      }
      return trySync(() => {
        // "ลำดับที่เพิ่มเข้าลิส" = ลำดับของรายการ (ท้ายสุด = ใหม่สุด) จดจำไว้ เพื่อกลับมาเรียง เก่า→ใหม่ ได้แม้เคยเรียงแบบอื่นไปแล้ว
        let snap = listOrder.get(v) || [];
        const left = new Map();
        for (const x of v.value) left.set(x, (left.get(x) || 0) + 1);
        const kept = [];
        for (const x of snap) if (left.get(x) > 0) { kept.push(x); left.set(x, left.get(x) - 1); }
        for (const x of v.value) if (left.get(x) > 0) { kept.push(x); left.set(x, left.get(x) - 1); } // รายการที่เพิ่งเพิ่ม = ใหม่สุด
        listOrder.set(v, kept);
        const items = kept.slice();
        if (mode === 'oldnew') {
          apply(items);
        } else if (mode === 'newold') {
          apply(items.reverse());
        } else if (mode === 'random') {
          for (let i = items.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            const x = items[i]; items[i] = items[j]; items[j] = x;
          }
          apply(items);
        } else {
          const cmp = (x, y) => String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' });
          apply(items.sort(mode === 'za' ? (x, y) => cmp(y, x) : cmp));
        }
      });
    }

    // ----- visualizer -----
    visBar(a) {
      try {
        const n = clampInt(a.N, 1, 128), i = clampInt(a.I, 1, n);
        return computeBars(n)[i - 1];
      } catch (e) { lastError = String(e.message || e); return 0; }
    }
    visBarsJSON(a) {
      try { return JSON.stringify(computeBars(clampInt(a.N, 1, 128))); }
      catch (e) { lastError = String(e.message || e); return '[]'; }
    }
    visLevel() {
      try {
        refreshWave();
        if (levelCache.t !== waveT) { // คำนวณใหม่เฉพาะเมื่อมีข้อมูลคลื่นใหม่ (เรียกซ้ำหลายครั้งในเฟรมเดียวไม่เสียแรง)
          let sum = 0;
          for (let i = 0; i < wave.length; i++) { const v = (wave[i] - 128) / 128; sum += v * v; }
          levelCache = { t: waveT, v: Math.min(100, Math.round(Math.sqrt(sum / wave.length) * 200)) };
        }
        return levelCache.v;
      } catch (e) { lastError = String(e.message || e); return 0; }
    }
    visWaveJSON(a) {
      try {
        refreshWave();
        const n = clampInt(a.N, 2, 512), step = wave.length / n, out = new Array(n);
        for (let k = 0; k < n; k++) out[k] = Math.round((wave[Math.floor(k * step)] - 128) / 128 * 100);
        return JSON.stringify(out);
      } catch (e) { lastError = String(e.message || e); return '[]'; }
    }
    visSmoothing(a) {
      smoothing = Math.min(0.99, Math.max(0, Cast.toNumber(a.S)));
      if (analyser) analyser.smoothingTimeConstant = smoothing;
    }

    // ----- PiP -----
    pipSupported() { return !!document.pictureInPictureEnabled; }
    pipEnter() {
      return safe(async () => {
        if (!document.pictureInPictureEnabled) throw new Error('อุปกรณ์/เบราว์เซอร์นี้ไม่รองรับ PiP');
        if (!media.videoWidth) throw new Error('ไฟล์นี้ไม่มีภาพวิดีโอ (PiP ใช้ได้กับวิดีโอเท่านั้น)');
        await media.requestPictureInPicture(); // ต้องมาจากการกด/แตะของผู้ใช้
      });
    }
    pipExit() { return safe(async () => { if (document.pictureInPictureElement) await document.exitPictureInPicture(); }); }
    pipActive() { return document.pictureInPictureElement === media; }
    pipAuto(a) {
      const on = a.MODE === 'on';
      media.disablePictureInPicture = false;
      media.autoPictureInPicture = on;
      try {
        navigator.mediaSession.setActionHandler('enterpictureinpicture', on ? () => {
          if (media.videoWidth && !document.pictureInPictureElement) media.requestPictureInPicture().catch(() => {});
        } : null);
      } catch (e) { /* เบราว์เซอร์ไม่รองรับ action นี้ */ }
    }

    // ----- เอฟเฟกต์ตอนหยุด/เล่นต่อ -----
    playerFx(a) {
      const m = ['off', 'fade', 'slow', 'both'].includes(a.MODE) ? a.MODE : 'off';
      const d = Math.min(10, Math.max(0, Cast.toNumber(a.SEC) || 0));
      const wasPausing = fx.active && fx.target === 'pause';
      fx.mode = m; fx.dur = d;
      if (m === 'off' || d <= 0) { fxAbort(); if (wasPausing) media.pause(); } // ปิดระหว่างกำลังเฟดออก → หยุดให้จบทันที
    }

    // ----- ความดัง/ค่าแท่งตามช่วงเวลา -----
    analyzeTrack() {
      return safe(async () => {
        if (!curPath) throw new Error('ยังไม่ได้โหลดไฟล์เข้าเครื่องเล่น');
        await anAnalyze(curPath);
      });
    }
    analyzedReady() { return !!anEntry(); }
    analyzeScale(a) { anScaleMode = a.MODE === 'abs' ? 'abs' : 'peak'; }
    loudSeg(a) {
      const e = anEntry();
      if (!e) return 0;
      const n = clampInt(a.N, 1, 1000), i = clampInt(a.I, 1, n);
      return anSegs(e, n)[i - 1];
    }
    loudJSON(a) {
      const e = anEntry();
      return e ? JSON.stringify(anSegs(e, clampInt(a.N, 1, 1000))) : '[]';
    }
    loudAt(a) {
      const e = anEntry();
      return e ? anLoudAt(e, Cast.toNumber(a.SEC)) : 0;
    }
    barAt(a) {
      const e = anEntry();
      if (!e) return 0;
      const n = clampInt(a.N, 1, 128), i = clampInt(a.I, 1, n);
      return anBars(e, Cast.toNumber(a.SEC), n)[i - 1];
    }
    barsAtJSON(a) {
      const e = anEntry();
      return e ? JSON.stringify(anBars(e, Cast.toNumber(a.SEC), clampInt(a.N, 1, 128))) : '[]';
    }

    // ----- ภาพใน costume -----
    getTargetsAll() { return [{ text: 'ทุกตัวละคร', value: '_all_' }].concat(this.getTargets()); }
    imgSetRes(a) { imgScale = Math.min(1, Math.max(0.01, Cast.toNumber(a.S) || 0)); }
    imgSetMax(a) {
      imgMax = Math.max(0, Math.floor(Cast.toNumber(a.PX) || 0));
      return safe(async () => {
        const r = await imgRefitAll();
        if (r.skipped) throw new Error('ปรับขนาดไม่ได้ ' + r.skipped + ' ภาพ (ภาพที่โหลดไว้จากรอบก่อนเปิดโปรเจกต์ใหม่ หรือไม่มีข้อมูลภาพเก็บไว้) ลบแล้วโหลดใหม่จะได้ขนาดตามค่าที่ตั้ง');
      });
    }
    imgLoad(a, util) {
      let t;
      try { t = this._target(a.TARGET, util); } catch (e) { lastError = errMsg(e); return; }
      return safe(async () => { await imgLoadOne(t, Cast.toString(a.NAME)); });
    }
    imgLoadList(a, util) {
      let t, names;
      try {
        t = this._target(a.TARGET, util);
        names = this._findList(a.LIST, util).value.map((x) => Cast.toString(x));
      } catch (e) { lastError = errMsg(e); return; }
      return safe(async () => {
        const tok = imgTok;
        let fail = 0, first = '';
        await imgLoadMany(t, names, () => tok !== imgTok, (n, e) => { // ถูกสั่งลบทั้งหมดระหว่างโหลด → เลิกโหลดต่อ
          if (e) { fail++; if (!first) first = n + ': ' + errMsg(e); }
        });
        if (fail) throw new Error('โหลดภาพไม่สำเร็จ ' + fail + ' ไฟล์ (ไฟล์แรก: ' + first + ')');
      });
    }
    imgCount(a, util) {
      return trySync(() => this._target(a.TARGET, util).getCostumes().filter((c) => c.name.startsWith(IMG_PREFIX)).length) || 0;
    }
    imgHas(a, util) {
      return !!trySync(() => findCostume(this._target(a.TARGET, util), IMG_PREFIX + Cast.toString(a.NAME)) >= 0);
    }
    _imgRemoved(r) { if (r.blocked) lastError = 'เหลือ costume สุดท้ายไว้ ลบไม่ได้ (ตัวละครต้องมีอย่างน้อย 1 costume)'; }
    imgRemove(a, util) {
      return trySync(() => {
        const name = IMG_PREFIX + Cast.toString(a.NAME);
        this._imgRemoved(imgDelete(this._target(a.TARGET, util), (c) => c.name === name));
      });
    }
    imgRemoveList(a, util) {
      return trySync(() => {
        const t = this._target(a.TARGET, util);
        const names = new Set(this._findList(a.LIST, util).value.map((x) => IMG_PREFIX + Cast.toString(x)));
        this._imgRemoved(imgDelete(t, (c) => names.has(c.name)));
      });
    }
    imgRemoveAll(a, util) {
      return trySync(() => {
        imgTok++; // เลิกการโหลดที่ค้างอยู่ด้วย
        const ts = a.TARGET === '_all_' ? runtime.targets.filter((t) => t.isOriginal && !t.isStage) : [this._target(a.TARGET, util)];
        for (const t of ts) this._imgRemoved(imgDelete(t, () => true));
      });
    }

    // ----- ซิงก์ภาพอัตโนมัติ -----
    imgSyncOn(a, util) {
      return trySync(() => { syncStart(this._findList(a.LIST, util), this._target(a.TARGET, util)); });
    }
    imgSyncKeep(a) {
      isy.graceMs = Math.min(3600, Math.max(0, Cast.toNumber(a.SEC) || 0)) * 1000;
      isy.keep = Math.max(0, Math.floor(Cast.toNumber(a.N) || 0));
      isy.dirty = true;
    }
    imgSyncOff() { syncStop(); }
    imgSyncActive() { return isy.on; }
    imgSyncBusy() { return isy.on && isy.running; }
    imgSyncError() { return isy.err; }

    // ----- ภาพแคชในหน่วยความจำ -----
    cacheLoad(a) { return safe(async () => { await skinLoadWait(Cast.toString(a.NAME), tierOf(a.TIER)); }); }
    cacheLoadList(a, util) {
      let names;
      const tier = tierOf(a.TIER);
      try { names = [...new Set(this._findList(a.LIST, util).value.map((x) => Cast.toString(x)).filter(Boolean))]; } catch (e) { lastError = errMsg(e); return; }
      return safe(async () => {
        const rs = await Promise.allSettled(names.map((n) => skinLoadWait(n, tier)));
        const bad = rs.map((r, i) => [r, i]).filter(([r]) => r.status === 'rejected');
        if (bad.length) throw new Error('โหลดภาพเข้าแคชไม่สำเร็จ ' + bad.length + ' ไฟล์ (ไฟล์แรก: ' + names[bad[0][1]] + ': ' + errMsg(bad[0][0].reason) + ')');
      });
    }
    cacheSyncOn(a, util) {
      return trySync(() => {
        if (!renderer) throw new Error('แสดงภาพไม่ได้ในสภาพแวดล้อมนี้ (ไม่มี renderer)');
        skinSyncStop();
        ssy.list = this._findList(a.LIST, util); ssy.tier = tierOf(a.TIER); ssy.snap = null; ssy.on = true;
        skinSyncTimer = setInterval(skinSyncTick, 100);
        skinSyncTick(); skinEnsureTimer();
      });
    }
    cacheSyncOff() { skinSyncStop(); }
    cacheShow(a, util) {
      return trySync(() => {
        if (!renderer) throw new Error('แสดงภาพไม่ได้ในสภาพแวดล้อมนี้ (ไม่มี renderer)');
        skinShow(this._target(a.TARGET, util), Cast.toString(a.NAME), tierOf(a.TIER));
      });
    }
    cacheShowSized(a, util) {
      return trySync(() => {
        if (!renderer) throw new Error('แสดงภาพไม่ได้ในสภาพแวดล้อมนี้ (ไม่มี renderer)');
        const t = this._target(a.TARGET, util);
        const W = Math.max(1, Cast.toNumber(a.W)), H = Math.max(1, Cast.toNumber(a.H)), mode = Cast.toString(a.MODE) === 'stretch' ? 'stretch' : 'fit';
        let v = viewOf.get(t);
        if (!v || v.W !== W || v.H !== H || v.mode !== mode) v = { W, H, mode }; // ค่าเดิมใช้ออบเจ็กต์เดิม ไม่สร้างใหม่ทุกเฟรม
        skinShow(t, Cast.toString(a.NAME), tierOf(a.TIER), v);
      });
    }
    cacheSetTier(a) {
      const tier = tierOf(a.TIER);
      tiers.set(tier, {
        w: Math.max(0, Math.floor(Cast.toNumber(a.W)) || 0),
        h: Math.max(0, Math.floor(Cast.toNumber(a.H)) || 0),
        mode: Cast.toString(a.MODE) === 'stretch' ? 'stretch' : 'fit'
      });
      skinEnsureTimer(); // ภาพที่โหลดไว้ด้วยขนาดเก่าจะถูกโหลดใหม่เบื้องหลัง (ระหว่างนี้แสดงของเดิม)
    }
    cacheReady(a) { return skinFresh(skins.get(ckey(Cast.toString(a.NAME), tierOf(a.TIER)))); }
    cacheBytes(a) {
      let n = 0;
      for (const e of skins.values()) n += e.bytes || 0;
      const u = Cast.toString(a.UNIT);
      return u === 'mb' ? Math.round(n / 1048576 * 100) / 100 : u === 'kb' ? Math.round(n / 1024 * 10) / 10 : n;
    }
    cacheStats() {
      const out = { count: skins.size, pending: skinJobs.size, bytes: 0, tiers: {} };
      for (const e of skins.values()) {
        const k = e.tier || 'หลัก';
        const o = out.tiers[k] || (out.tiers[k] = { count: 0, bytes: 0 });
        o.count++; o.bytes += e.bytes || 0; out.bytes += e.bytes || 0;
      }
      for (const [k, c] of tiers) {
        const o = out.tiers[k || 'หลัก'] || (out.tiers[k || 'หลัก'] = { count: 0, bytes: 0 });
        o.loadWidth = c.w; o.loadHeight = c.h; o.mode = c.mode;
      }
      return JSON.stringify(out);
    }
    cacheImageInfo(a) {
      const tier = tierOf(a.TIER), e = skins.get(ckey(Cast.toString(a.NAME), tier));
      if (!e) return JSON.stringify({ loaded: false, loading: skinJobs.has(ckey(Cast.toString(a.NAME), tier)) });
      return JSON.stringify({ loaded: true, upToDate: skinFresh(e), width: e.dw, height: e.dh, originalWidth: e.ow, originalHeight: e.oh, bytes: e.bytes });
    }
    cacheCount() { return skins.size; }
    cachePending() { return skinJobs.size; }
    cacheSet(a) {
      skinCap = Math.max(1, Math.floor(Cast.toNumber(a.N)) || 1);
      skinTtl = Math.min(86400, Math.max(0, Cast.toNumber(a.SEC) || 0)) * 1000;
      skinEvict();
    }
    cacheRemove(a) {
      return trySync(() => {
        const key = ckey(Cast.toString(a.NAME), tierOf(a.TIER)), e = skins.get(key), j = skinJobs.get(key);
        if (j && !j.running) { skinJobs.delete(key); for (const w of j.waiters) w.res(); }
        if (e) skinDrop(e);
        skinFail.delete(key);
      });
    }
    cacheClear() { return trySync(() => { skinClear(); }); }
    cacheError() { return skinErr; }

    // ----- YouTube -----
    ytSetClientId(a) {
      return ytTry(() => {
        ytErr = '';
        const id = Cast.toString(a.ID).trim();
        if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(id)) throw new Error('Client ID ไม่ถูกต้อง (ต้องลงท้ายด้วย .apps.googleusercontent.com)');
        if (id !== ytClientId) { ytStopPlayer(); ytClearAccount(); ytPlaylists = []; ytQueue = []; ytIdx = -1; }
        ytClientId = id;
        try { localStorage.setItem(YT_LS_KEY, id); } catch (e) { /* จำไม่ได้ ก็ต้องตั้งใหม่ครั้งหน้า */ }
      });
    }
    ytSignIn() { return ytSafe(ytSignIn); }
    ytSignOut() { return ytTry(() => { ytErr = ''; ytSignOut(); }); }
    ytSignedIn() { return ytSignedInNow(); }
    ytAccountName() { return ytSignedInNow() ? (ytAccount || 'บัญชี Google') : ''; }
    ytLoadPlaylists() { return ytSafe(ytLoadPlaylists); }
    ytPlaylistsJSON() { return JSON.stringify(ytPlaylists.map((p, i) => ({ n: i + 1, title: p.title, count: p.count, id: p.id }))); }
    ytLoadPlaylist(a) { return ytSafe(() => ytLoadPlaylist(a.PL)); }
    ytQueueJSON() { return JSON.stringify(ytQueue.map((q, i) => ({ n: i + 1, title: q.title, channel: q.channel, id: q.id }))); }
    ytPlayItem(a) {
      return ytSafe(async () => {
        if (!ytQueue.length) throw new Error('ยังไม่ได้โหลดเพลย์ลิสต์');
        const n = Math.floor(Cast.toNumber(a.N));
        if (!(n >= 1 && n <= ytQueue.length)) throw new Error('ไม่มีเพลงลำดับที่ ' + Cast.toString(a.N) + ' (มี ' + ytQueue.length + ' เพลง)');
        ytFails = 0;
        await ytPlayIdx(n - 1);
      });
    }
    ytPlay() {
      return ytSafe(async () => {
        if (ytPlayer && ytPlayerReady && ytIdx >= 0) { media.pause(); ytPlayer.playVideo(); return; }
        if (!ytQueue.length) throw new Error('ยังไม่ได้โหลดเพลย์ลิสต์');
        ytFails = 0;
        await ytPlayIdx(Math.max(0, ytIdx));
      });
    }
    ytPause() { return ytTry(() => { ytPause(); }); }
    ytNext() {
      return ytSafe(async () => {
        if (!ytQueue.length) throw new Error('ยังไม่ได้โหลดเพลย์ลิสต์');
        if (ytIdx + 1 < ytQueue.length) { ytFails = 0; await ytPlayIdx(ytIdx + 1); }
      });
    }
    ytPrev() {
      return ytSafe(async () => {
        if (!ytQueue.length) throw new Error('ยังไม่ได้โหลดเพลย์ลิสต์');
        if (ytPlayerReady && ytPlayer.getCurrentTime() > 3) { ytPlayer.seekTo(0, true); return; }
        ytFails = 0;
        if (ytIdx > 0) await ytPlayIdx(ytIdx - 1); else if (ytPlayerReady) ytPlayer.seekTo(0, true);
      });
    }
    ytSeek(a) {
      return ytTry(() => {
        const t = Cast.toNumber(a.SEC);
        if (ytPlayerReady && isFinite(t)) ytPlayer.seekTo(Math.max(0, t), true);
      });
    }
    ytVolume(a) {
      return ytTry(() => {
        ytVol = Math.min(100, Math.max(0, Math.round(Cast.toNumber(a.VOL)) || 0));
        if (ytPlayerReady) ytPlayer.setVolume(ytVol);
      });
    }
    ytShowPlayer(a) { ytShown = a.MODE !== 'off'; ytApplyShown(); }
    ytTitle() { return ytQueue[ytIdx] ? ytQueue[ytIdx].title : ''; }
    ytChannel() { return ytQueue[ytIdx] ? ytQueue[ytIdx].channel : ''; }
    ytThumbnail() { return ytQueue[ytIdx] ? ytQueue[ytIdx].thumb : ''; }
    ytTime() { try { return ytPlayerReady ? ytPlayer.getCurrentTime() || 0 : 0; } catch (e) { return 0; } }
    ytDuration() { try { return ytPlayerReady ? ytPlayer.getDuration() || 0 : 0; } catch (e) { return 0; } }
    ytPlaying() { try { return ytPlayerReady && ytPlayer.getPlayerState() === 1; } catch (e) { return false; } }
    ytIndex() { return ytIdx + 1; }
    ytLength() { return ytQueue.length; }
    ytError() { return ytErr; }
  }

  Scratch.extensions.register(new FileAccess());
})(Scratch);
