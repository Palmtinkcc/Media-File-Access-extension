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
    TYER: 'year', TYE: 'year', TDRC: 'year', TRCK: 'track', TRK: 'track', TCON: 'genre', TCO: 'genre'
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
    for (const k of [...imgCache.keys()]) if (hit(k)) imgCache.delete(k);
    for (const k of [...pre.keys()]) if (hit(k)) dropPre(k);
    for (const [k, c] of [...urlCache]) if (hit(k)) { dropURL(c.url); urlCache.delete(k); }
    listCache.clear();
  };
  // เปลี่ยนโฟลเดอร์หลัก → cache เก่าใช้ไม่ได้ (path เดียวกันอาจเป็นคนละไฟล์)
  const onRootChanged = () => {
    dirCache.clear(); listCache.clear(); metaCache.clear(); imgCache.clear();
    for (const k of [...pre.keys()]) dropPre(k);
    for (const c of urlCache.values()) dropURL(c.url);
    urlCache.clear();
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
    set('previoustrack', () => {
      if (queue.length && media.currentTime <= 3) safe(() => advance(-1)); else media.currentTime = 0;
    });
    set('nexttrack', () => { if (queue.length) safe(() => advance(1)); });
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

  // ---------- Analyser (คลื่นเสียงสำหรับ visualizer) สร้างเมื่อใช้งานครั้งแรกเท่านั้น ----------
  let actx = null, analyser = null, freq = null, wave = null;
  let freqT = 0, waveT = 0, barsVer = 0, smoothing = 0.7;
  let barsCache = { ver: -1, n: 0, arr: [] };
  const ensureAnalyser = () => {
    if (analyser) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error('ไม่รองรับ Web Audio');
    actx = new AC();
    const src = actx.createMediaElementSource(media);
    analyser = actx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = smoothing;
    src.connect(analyser);
    analyser.connect(actx.destination);
    freq = new Uint8Array(analyser.frequencyBinCount);
    wave = new Uint8Array(analyser.fftSize);
  };
  const refreshFreq = () => {
    ensureAnalyser(); resumeCtx();
    const n = performance.now();
    if (n - freqT > 8) { analyser.getByteFrequencyData(freq); freqT = n; barsVer++; }
  };
  const refreshWave = () => {
    ensureAnalyser(); resumeCtx();
    const n = performance.now();
    if (n - waveT > 8) { analyser.getByteTimeDomainData(wave); waveT = n; }
  };
  const computeBars = (n) => {
    refreshFreq();
    if (barsCache.ver === barsVer && barsCache.n === n) return barsCache.arr;
    const bins = freq.length, hz = actx.sampleRate / analyser.fftSize;
    const fmin = 40, fmax = Math.min(16000, actx.sampleRate / 2);
    const out = new Array(n);
    let prev = Math.max(1, Math.round(fmin / hz));
    for (let k = 0; k < n; k++) {
      const f1 = fmin * Math.pow(fmax / fmin, (k + 1) / n);
      const end = Math.min(bins, Math.max(prev + 1, Math.round(f1 / hz)));
      let m = 0;
      for (let i = prev; i < end; i++) if (freq[i] > m) m = freq[i];
      out[k] = Math.round(m / 255 * 100);
      prev = end;
    }
    barsCache = { ver: barsVer, n, arr: out };
    return out;
  };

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
          { opcode: 'sortList', blockType: BC, text: 'จัดเรียงข้อมูลในลิส [LIST] ด้วย [MODE]', arguments: { LIST: { type: AS, menu: 'lists' }, MODE: { type: AS, menu: 'sortModes', defaultValue: 'az' } } }
        ],
        menus: {
          tags: { acceptReporters: true, items: ['title', 'artist', 'album', 'year', 'track', 'genre'] },
          loopModes: { acceptReporters: false, items: [{ text: 'ไม่วน', value: 'off' }, { text: 'วนเพลงเดียว', value: 'one' }, { text: 'วนทั้งคิว', value: 'all' }] },
          sizeAttr: { acceptReporters: false, items: [{ text: 'กว้าง', value: 'width' }, { text: 'สูง', value: 'height' }] },
          onoff: { acceptReporters: false, items: [{ text: 'เปิด', value: 'on' }, { text: 'ปิด', value: 'off' }] },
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
      return safe(async () => { await dirHandle(parse(a.PATH), true); listCache.clear(); });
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

    // --- read/write ---
    readText(a) { return safe(async () => (await getFile(a.PATH)).text()); }
    writeText(a) {
      return safe(async () => {
        const fh = await fileHandle(a.PATH, true);
        await writeTo(fh, (w) => w.write(String(a.TEXT)));
        metaCache.delete(keyOf(a.PATH)); imgCache.delete(keyOf(a.PATH)); dropPre(keyOf(a.PATH));
        listCache.clear();
      });
    }
    appendText(a) {
      return safe(async () => {
        const fh = await fileHandle(a.PATH, true);
        const size = (await fh.getFile()).size;
        await writeTo(fh, async (w) => { await w.seek(size); await w.write(String(a.TEXT)); }, { keepExistingData: true });
        metaCache.delete(keyOf(a.PATH)); imgCache.delete(keyOf(a.PATH)); dropPre(keyOf(a.PATH));
        listCache.clear();
      });
    }

    // --- metadata ---
    fileInfo(a) {
      return safe(async () => {
        const f = await getFile(a.PATH);
        return JSON.stringify({ name: f.name, size: f.size, type: f.type, lastModified: f.lastModified });
      });
    }
    audioTags(a) {
      return safe(async () => {
        const m = await getMeta(a.PATH);
        return JSON.stringify({ ...m.tags, hasCover: !!m.cover });
      });
    }
    audioTag(a) {
      return safe(async () => {
        const m = await getMeta(a.PATH);
        return m.tags[Scratch.Cast.toString(a.TAG)] || '';
      });
    }
    coverURI(a) {
      return safe(async () => {
        const m = await getMeta(a.PATH);
        if (!m.cover) return '';
        if (!m.coverURI) m.coverURI = await toDataURI(m.cover);
        return m.coverURI;
      });
    }
    mediaInfo(a) {
      return safe(async () => {
        const m = await getMeta(a.PATH);
        if (!m.mediaP) {
          m.mediaP = fileURL(a.PATH).then(probeMedia);
          m.mediaP.catch(() => { m.mediaP = null; });
        }
        return JSON.stringify(await m.mediaP);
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
        const p = media.play();
        if (p && p.catch) p.catch((e) => { if (e.name !== 'AbortError') lastError = String(e.message || e); });
        wantFrames();
      });
    }
    playerPause() { media.pause(); }
    playerStop() { media.pause(); if (media.src) media.currentTime = 0; }
    playerSeek(a) { const t = Cast.toNumber(a.SEC); if (media.src && isFinite(t)) media.currentTime = Math.max(0, t); }
    playerVolume(a) { media.volume = Math.min(1, Math.max(0, Cast.toNumber(a.VOL) / 100)); }
    playerRate(a) { media.playbackRate = Math.min(16, Math.max(0.0625, Cast.toNumber(a.RATE) || 1)); }
    playerLoopMode(a) {
      loopMode = ['off', 'one', 'all'].includes(a.MODE) ? a.MODE : 'off';
      media.loop = loopMode === 'one';
    }
    playerTime() { return media.currentTime || 0; }
    playerDuration() { return isFinite(media.duration) ? media.duration : 0; }
    playerPlaying() { return !media.paused && !media.ended; }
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
        if (d && d.skin && ((skin && d.skin === skin) || (c && d.skin.id === c.id))) t.setCostume(t.currentCostume);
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
    _findList(ref, util) {
      const name = Cast.toString(ref);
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
        let sum = 0;
        for (let i = 0; i < wave.length; i++) { const v = (wave[i] - 128) / 128; sum += v * v; }
        return Math.min(100, Math.round(Math.sqrt(sum / wave.length) * 200));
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
  }

  Scratch.extensions.register(new FileAccess());
})(Scratch);
