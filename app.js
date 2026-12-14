// ESP32 web flasher: esptool-js with ROM-mode fixes, a firmware catalog, custom
// images, flash backup and a serial monitor. Runs entirely in the browser (Web Serial).
import { ESPLoader, Transport } from "./esptool-js/bundle.js";
import { md5Hex } from "./md5.js";

const $ = (id) => document.getElementById(id);
const logEl = $("log");
const state = { port: null, transport: null, loader: null, chip: null, flashSize: null, catalog: [], busy: false,
  monitor: null };

// ------------------------------------------------------------------ log / UI helpers
function log(text, cls) {
  const line = document.createElement("div");
  if (cls) line.className = cls;
  line.textContent = text;
  logEl.appendChild(line);
  logEl.scrollTop = logEl.scrollHeight;
}
const terminal = { clean() {}, writeLine: (d) => log(d), write: (d) => log(d) };

function progress(v, label) {
  const p = $("progress");
  p.hidden = v === null;
  if (v !== null) p.value = v;
  $("progressLabel").textContent = label || "";
}

function setBusy(b) {
  state.busy = b;
  refreshButtons();
}

function refreshButtons() {
  const connected = !!state.loader;
  $("connect").disabled = state.busy || connected || !!state.monitor;
  $("disconnect").disabled = state.busy || !connected;
  $("flash").disabled = state.busy || !connected || !selectedImage();
  $("backup").disabled = state.busy || !connected;
  $("monitorOpen").disabled = state.busy || connected || !!state.monitor;
  $("monitorClose").disabled = !state.monitor;
  $("monitorReset").disabled = !state.monitor;
  $("eraseAll").disabled = connected && !state.loader.IS_STUB;
  if ($("eraseAll").disabled) $("eraseAll").checked = false;
  $("afterWatchdog").disabled = connected && state.chip !== "ESP32-S3";
}

const hex = (n) => "0x" + n.toString(16);
const parseOffset = (s) => {
  const v = s.trim().toLowerCase().startsWith("0x") ? parseInt(s, 16) : parseInt(s, 10);
  if (!Number.isFinite(v) || v < 0) throw new Error(`bad offset "${s}"`);
  return v;
};

// ------------------------------------------------------------------ catalog
async function loadCatalog() {
  try {
    const r = await fetch("firmware.json", { cache: "no-store" });
    state.catalog = (await r.json()).firmware || [];
  } catch (e) {
    log(`Could not load firmware.json: ${e.message}`, "err");
  }
  renderCatalog();
}

function renderCatalog() {
  const box = $("catalog");
  box.textContent = "";
  for (const fw of state.catalog) {
    const match = !state.chip || fw.chip === state.chip;
    const label = document.createElement("label");
    label.className = "fw" + (match ? "" : " mismatch");
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "fw";
    radio.value = fw.id;
    radio.disabled = !match;
    radio.addEventListener("change", () => { onFirmwareSelected(fw); refreshButtons(); });
    const body = document.createElement("div");
    body.innerHTML = `<b></b> <span class="chip"></span><div class="board"></div><div class="desc"></div>`;
    body.querySelector("b").textContent = fw.name;
    body.querySelector(".chip").textContent = fw.chip + (fw.rom ? " · ROM mode" : "");
    body.querySelector(".board").textContent = fw.board;
    body.querySelector(".desc").textContent = fw.description || "";
    if (fw.project) {
      const a = document.createElement("a");
      a.href = fw.project;
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = " source";
      body.querySelector(".desc").appendChild(a);
    }
    label.append(radio, body);
    box.appendChild(label);
  }
}

function onFirmwareSelected(fw) {
  if (fw.notes) log(`Note (${fw.name}): ${fw.notes}`, "warn");
  if (fw.rom !== undefined) $("mode").value = fw.rom ? "rom" : "stub";
  if (fw.before) $("before").value = fw.before;
  $("after").value = fw.after || "hard_reset";
}

function selectedImage() {
  if ($("tabCustom").checked) return $("customFile").files.length ? { custom: true } : null;
  const id = document.querySelector('input[name="fw"]:checked')?.value;
  return id ? state.catalog.find((f) => f.id === id) : null;
}

async function imageParts() {
  const sel = selectedImage();
  if (!sel) throw new Error("choose a firmware first");
  if (sel.custom) {
    const file = $("customFile").files[0];
    const data = new Uint8Array(await file.arrayBuffer());
    return { name: file.name, parts: [{ data, address: parseOffset($("customOffset").value) }] };
  }
  const parts = [];
  for (const p of sel.parts) {
    progress(null, `downloading ${p.url.split("/").pop()}…`);
    const r = await fetch(p.url, { cache: "no-store" });
    if (!r.ok) throw new Error(`download failed (${r.status}) ${p.url}`);
    parts.push({ data: new Uint8Array(await r.arrayBuffer()), address: p.offset });
  }
  return { name: sel.name, parts, fw: sel };
}

// ------------------------------------------------------------------ connect
async function connect() {
  setBusy(true);
  try {
    state.port = await navigator.serial.requestPort({});
    state.transport = new Transport(state.port, false);
    const baud = parseInt($("baud").value, 10);
    const loader = new ESPLoader({ transport: state.transport, baudrate: baud, romBaudrate: 115200, terminal });
    log(`Connecting (${$("before").value})…`);
    await loader.detectChip($("before").value);
    state.chip = loader.chip.CHIP_NAME;
    log(`Chip: ${await loader.chip.getChipDescription(loader)}`, "ok");
    try { log(`Features: ${await loader.chip.getChipFeatures(loader)}`); } catch (_) {}
    log(`MAC: ${await loader.chip.readMac(loader)}`);
    if (loader.chip.postConnect) await loader.chip.postConnect(loader);

    if ($("mode").value === "stub") {
      log("Loading the flasher stub…");
      await loader.runStub();
      if (baud !== 115200) await loader.changeBaud();
    } else {
      // ROM mode. esptool-js only adapts its block size when the stub loads; the ROM
      // rejects the stub's 16 KB blocks with "status 1,5".
      loader.FLASH_WRITE_SIZE = loader.chip.FLASH_WRITE_SIZE || 0x400;
      await loader.flashSpiAttach(0);
      if (baud !== 115200) await loader.changeBaud();
      log("ROM mode (no stub)");
    }
    try {
      const id = await loader.readFlashId();
      state.flashSize = await loader.detectFlashSize();
      log(`Flash ID ${hex(id)}, size ${state.flashSize || "unknown"}`);
    } catch (e) {
      log(`Flash ID read failed: ${e.message}`, "warn");
    }
    state.loader = loader;
    $("chipInfo").textContent = `${state.chip} · ${state.flashSize || "?"} flash · ${state.loader.IS_STUB ? "stub" : "ROM"} mode`;
    renderCatalog();
  } catch (e) {
    if (e && e.name === "NotFoundError") log("No port selected.");
    else {
      log(`Connect failed: ${e.message || e}`, "err");
      log("Tips: close serial monitors; boards without auto-reset need BOOT/IO0 held while tapping RST, then choose 'already in bootloader'.");
    }
    await dropTransport();
  } finally {
    setBusy(false);
  }
}

async function dropTransport() {
  if (state.transport) { try { await state.transport.disconnect(); } catch (_) {} }
  state.transport = null;
  state.loader = null;
  state.chip = null;
  state.flashSize = null;
  $("chipInfo").textContent = "not connected";
  renderCatalog();
}

// ------------------------------------------------------------------ flash
async function verify(address, data) {
  let flashMd5 = (await state.loader.flashMd5sum(address, data.length)).toLowerCase();
  // ROM answers with 32 ASCII hex characters that esptool-js hex-encodes again
  if (flashMd5.length === 64) flashMd5 = flashMd5.match(/../g).map((h) => String.fromCharCode(parseInt(h, 16))).join("").toLowerCase();
  const fileMd5 = md5Hex(data);
  if (flashMd5 !== fileMd5) throw new Error(`verify failed at ${hex(address)}: flash ${flashMd5}, image ${fileMd5}`);
  log(`Verified ${hex(address)}: MD5 ${fileMd5}`, "ok");
}

async function watchdogReset() {
  // esptool's ESP32-S3 watchdog_reset(): RTC WDT with a short timeout re-samples the
  // strapping pins (works where USB RTS resets land in download mode).
  const L = state.loader;
  await L.writeReg(0x600080b0, 0x50d83aa1);                          // WDTWPROTECT: unlock
  await L.writeReg(0x6000809c, 2000);                                // WDTCONFIG1: timeout
  await L.writeReg(0x60008098, (1 << 31) | (5 << 28) | (1 << 8) | 2); // WDTCONFIG0: enable
  await L.writeReg(0x600080b0, 0);                                   // lock
}

async function afterFlash() {
  const how = $("after").value;
  if (how === "hard_reset") {
    await state.loader.after("hard_reset");
    log("Hard reset.");
  } else if (how === "watchdog") {
    await watchdogReset();
    log("Watchdog reset.");
  } else {
    log("Left in the bootloader (no reset).");
  }
}

async function flash() {
  setBusy(true);
  try {
    const img = await imageParts();
    const total = img.parts.reduce((s, p) => s + p.data.length, 0);
    log(`Flashing ${img.name}: ${img.parts.map((p) => `${p.data.length} B @ ${hex(p.address)}`).join(", ")}`);
    if (img.fw && img.fw.chip !== state.chip) throw new Error(`this firmware is for ${img.fw.chip}, connected chip is ${state.chip}`);
    if ($("eraseAll").checked) {
      progress(null, "erasing the whole flash…");
      await state.loader.eraseFlash();
      log("Flash erased.");
    }
    progress(0, "writing…");
    await state.loader.writeFlash({
      fileArray: img.parts.map((p) => ({ data: p.data, address: p.address })),
      flashMode: "keep", flashFreq: "keep", flashSize: "keep",
      eraseAll: false, compress: true,
      reportProgress: (i, written, size) => {
        const before = img.parts.slice(0, i).reduce((s, p) => s + p.data.length, 0);
        progress(Math.round(((before + (written / size) * img.parts[i].data.length) / total) * 100), "writing…");
      },
    });
    progress(100, "verifying…");
    for (const p of img.parts) await verify(p.address, p.data);
    await afterFlash();
    log("Done.", "ok");
    progress(null);
  } catch (e) {
    log(`Flash failed: ${e.message || e}`, "err");
    progress(null);
  } finally {
    setBusy(false);
    if ($("after").value !== "none") await dropTransport();
    refreshButtons();
  }
}

// ------------------------------------------------------------------ backup
async function backup() {
  setBusy(true);
  const L = state.loader;
  try {
    const sizes = { "1MB": 1 << 20, "2MB": 2 << 20, "4MB": 4 << 20, "8MB": 8 << 20, "16MB": 16 << 20, "32MB": 32 << 20 };
    const len = $("backupSize").value === "auto" ? sizes[state.flashSize] : parseInt($("backupSize").value, 10) << 20;
    if (!len) throw new Error("unknown flash size: pick a size");
    const start = performance.now();
    let data;
    if (L.IS_STUB) {
      data = await L.readFlash(0, len, (_packet, got, all) => progress(Math.round((got / all) * 100), "reading…"));
    } else {
      // ROM: READ_FLASH_SLOW (0x0E), 64 bytes per command, like esptool --no-stub read-flash
      data = new Uint8Array(len);
      const pkt = new Uint8Array(8), view = new DataView(pkt.buffer);
      for (let off = 0; off < len; off += 64) {
        view.setUint32(0, off, true);
        view.setUint32(4, Math.min(64, len - off), true);
        const r = await L.checkCommand("read flash block", 0x0e, pkt, 0, 64);
        data.set(r.slice(0, Math.min(64, len - off)), off);
        if ((off & 0xffff) === 0) progress(Math.round((off / len) * 100), `reading (ROM, slow)… ${(off >> 20)} / ${len >> 20} MB`);
      }
    }
    const secs = (performance.now() - start) / 1000;
    const name = `${state.chip}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}-${len >> 20}MB.bin`;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([data], { type: "application/octet-stream" }));
    a.download = name;
    a.click();
    log(`Backup ${name}: ${len} bytes in ${secs.toFixed(0)} s, MD5 ${md5Hex(data)}`, "ok");
  } catch (e) {
    log(`Backup failed: ${e.message || e}`, "err");
  } finally {
    progress(null);
    setBusy(false);
  }
}

// ------------------------------------------------------------------ serial monitor
async function monitorOpen() {
  try {
    const port = await navigator.serial.requestPort({});
    await port.open({ baudRate: parseInt($("monitorBaud").value, 10) });
    // DTR high / RTS low first, then release DTR: never pass through RTS=1,DTR=0 (= chip reset
    // on USB-Serial/JTAG and auto-reset circuits)
    await port.setSignals({ dataTerminalReady: true, requestToSend: false });
    await port.setSignals({ dataTerminalReady: false });
    const reader = port.readable.getReader();
    state.monitor = { port, reader };
    refreshButtons();
    $("monitorOut").textContent = "";
    const dec = new TextDecoder();
    (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          const out = $("monitorOut");
          out.textContent += dec.decode(value, { stream: true });
          if (out.textContent.length > 200000) out.textContent = out.textContent.slice(-150000);
          out.scrollTop = out.scrollHeight;
        }
      } catch (_) {}
    })();
  } catch (e) {
    if (e.name !== "NotFoundError") log(`Monitor: ${e.message}`, "err");
  }
}

async function monitorClose() {
  const m = state.monitor;
  state.monitor = null;
  if (m) {
    try { await m.reader.cancel(); } catch (_) {}
    try { m.reader.releaseLock(); } catch (_) {}
    try { await m.port.close(); } catch (_) {}
  }
  refreshButtons();
}

async function monitorReset() {
  const p = state.monitor?.port;
  if (!p) return;
  await p.setSignals({ dataTerminalReady: false, requestToSend: true });   // EN low
  await new Promise((r) => setTimeout(r, 100));
  await p.setSignals({ requestToSend: false });                            // run (GPIO0 released)
}

// ------------------------------------------------------------------ wire up
if (!("serial" in navigator)) {
  log("This browser has no Web Serial: use desktop Chrome, Edge or Opera.", "err");
  for (const b of document.querySelectorAll("button")) b.disabled = true;
} else {
  $("connect").onclick = connect;
  $("disconnect").onclick = async () => { await dropTransport(); refreshButtons(); log("Disconnected."); };
  $("flash").onclick = flash;
  $("backup").onclick = backup;
  $("monitorOpen").onclick = monitorOpen;
  $("monitorClose").onclick = monitorClose;
  $("monitorReset").onclick = monitorReset;
  for (const id of ["tabCatalog", "tabCustom"]) $(id).onchange = () => {
    $("catalogPane").hidden = !$("tabCatalog").checked;
    $("customPane").hidden = !$("tabCustom").checked;
    refreshButtons();
  };
  $("customFile").onchange = refreshButtons;
  loadCatalog();
  refreshButtons();
}
