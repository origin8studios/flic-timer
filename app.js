/* Flic Timer — a film development timer for iPhone.
 *
 * Processes are lists of steps (developer, bleach, fix, wash…). Each step has a
 * duration, an optional temperature and an agitation pattern. Developer steps
 * are adjusted for push/pull, chemistry reuse and (for B&W) temperature.
 * Timing is based on wall-clock timestamps so it stays accurate if the phone
 * throttles the page.
 */
(() => {
  "use strict";

  const STORE_KEY = "flic-timer-v1";

  // ---------- presets ----------
  // Starting points only: always check the sheet that came with your kit.
  const inv = (initial, every, dur) => ({ mode: "inversion", initial, every, dur });
  const cont = () => ({ mode: "continuous", initial: 0, every: 0, dur: 0 });
  const none = () => ({ mode: "none", initial: 0, every: 0, dur: 0 });
  const step = (name, sec, tempC, kind, agitate, dil) => (dil ? { name, sec, tempC, kind, agitate, dil } : { name, sec, tempC, kind, agitate });
  // Common working dilutions (Ilford Ilfostop, Rapid Fixer, Ilfotol); editable per process.
  const DIL = { stop: "1+19", fix: "1+4", wetting: "1+200" };

  // Colour process step templates; `devSec` replaces the developer time.
  // E-6 comes as a home 3-bath kit or the standard 6-bath (Kodak E-6) sequence.
  let db = null; // loaded below, once presets and kits are defined

  // ---------- chemistry kits ----------
  const KIT_STATUS = {
    sheet: { label: "From maker's sheet", short: "Maker's sheet", cls: "ok" },
    "needs-sheet": { label: "Needs maker's sheet", short: "Needs sheet", cls: "warn" },
    unverified: { label: "Unverified", short: "Unverified", cls: "warn" },
    standard: { label: "Standard process", short: "Standard", cls: "std" },
    verified: { label: "Verified", short: "Verified", cls: "ok" },
  };
  function parseAgit(a) {
    if (a === "c") return cont();
    if (a === "n" || !a) return none();
    const [i, e, d] = a.slice(2).split("/").map(Number);
    return inv(i, e, d);
  }
  const BUILTIN_KITS = ((window.FLIC_DATA && window.FLIC_DATA.kits) || []).map((k) => ({
    ...k, builtin: true,
    steps: k.steps.map(([name, min, tempC, kind, agit, check, note, extra]) => ({
      ...step(name, Math.round(min * 60), tempC, kind || "other", parseAgit(agit)), ...(check ? { check } : {}), ...(note ? { note } : {}), ...(extra || {}),
    })),
    push: k.push ? Object.fromEntries(Object.entries(k.push).map(([s, m]) => [s, Math.round(m * 60)])) : null,
    temps: (k.temps || []).map(([t, m, label]) => (label ? [t, Math.round(m * 60), label] : [t, Math.round(m * 60)])),
    capacity: k.capacity || null,
    reuse: k.reuse || { afterRolls: 0, pctPerRoll: 0, table: [] },
  }));
  // User-edited or user-made kits live in db.kits and replace built-ins by id.
  function allKits() {
    const mine = new Map((db?.kits || []).map((k) => [k.id, k]));
    return BUILTIN_KITS.filter((k) => !mine.has(k.id)).concat([...mine.values()]);
  }
  const findKit = (id) => allKits().find((k) => k.id === id);
  const kitName = (k) => (k ? `${k.maker} ${k.name}` : "Custom");
  // Rolls through the current batch of a kit: the most-used process on it.
  const kitRolls = (k) => Math.max(0, ...(db?.processes || []).filter((p) => p.kitId === k.id).map((p) => p.rolls || 0));
  function kitStatus(k) {
    if (!k) return null;
    if (db?.kitMeta?.[k.id]?.verified) return KIT_STATUS.verified;
    return KIT_STATUS[k.status] || KIT_STATUS.unverified;
  }

  // Status badge: word + icon, so it still reads under the safelight.
  function badge(st, short = false) {
    if (!st) return "";
    const icon = st.cls === "ok" ? ICON.seal : st.cls === "warn" ? ICON.warnCircle : ICON.book;
    return `<span class="badge ${st.cls}">${icon}${esc(short ? st.short || st.label : st.label)}</span>`;
  }

  // A kit dropdown for one process type (its status badge is shown alongside).
  function kitPicker(type, currentId, attr, custom = false, showBadge = true) {
    const kits = allKits().filter((k) => k.type === type);
    const cur = findKit(currentId), st = custom ? { label: "Custom", cls: "std" } : kitStatus(cur);
    return `
      <label class="kit-pick">
        ${showBadge ? `<span class="cell-label">Kit ${badge(st, true)}</span>` : ""}
        <span class="kit-pick-name">${esc(custom ? `Custom (${kitName(cur)})` : kitName(cur))} ${ICON.down}</span>
        <select data-${attr}="" aria-label="Chemistry kit">
          ${custom ? `<option value="" selected>Custom (${esc(kitName(cur))})</option>` : ""}
          ${kits.map((k) => `<option value="${esc(k.id)}" ${!custom && k.id === currentId ? "selected" : ""}>${esc(kitName(k))}</option>`).join("")}
        </select>
      </label>`;
  }

  // Copy a kit's steps and rules into a process (keeps the roll count).
  function applyKit(proc, kit) {
    const dev = kit.steps.find((s) => s.kind === "dev");
    Object.assign(proc, {
      type: kit.type, kitId: kit.id, custom: false,
      kit: `${kitName(kit)}${dev?.tempC != null ? ` · ${dev.tempC} °C` : ""}`,
      tempComp: false,
      steps: clone(kit.steps),
      reuse: clone(kit.reuse || { afterRolls: 0, pctPerRoll: 0, table: [] }),
      capacity: kit.capacity || null,
      temps: clone(kit.temps || []),
      tempsNote: kit.tempsNote || "",
      reminders: clone(kit.reminders || []),
      mix: clone(kit.mix || []),
      makes: kit.makes || null,
      form: kit.form || null,
      keepsDays: kit.keepsDays || null,
      push: kit.push ? clone(kit.push) : null,
    });
    return proc;
  }
  const kitProcess = (kitId, name) => applyKit({ name, rolls: 0, lastRun: null }, findKit(kitId));

  // Typical working-solution capacities for paper, in 8×10 prints per litre.
  // Rules of thumb only: the batch panel says to check your chemistry's sheet.
  const PAPER_CAP = {}; // none built in: enter your chemistry's figures per step
  // Paper sizes as 8×10 equivalents (by area).
  const PAPER_SIZES = {
    "4x5": { label: "4×5", eq: 0.25 }, "5x7": { label: "5×7", eq: 0.44 }, "8x10": { label: "8×10", eq: 1 },
    "11x14": { label: "11×14", eq: 1.93 }, "16x20": { label: "16×20", eq: 4 },
  };

  // Built-in processes. Only Flic's C-41 kit ships with times (from Flic's
  // sheet); the others are templates to fill in from your own sheets, and
  // can't be started until every time is entered.
  const blank = (name, kind, dil, extra = {}) => ({ ...step(name, 0, null, kind, none()), ...(dil !== undefined ? { dil } : {}), ...extra });
  function presets() {
    return [
      kitProcess("flic-c41", "C-41 colour negative"),
      {
        name: "Blazinal · one shot", type: "bw",
        kit: "One shot: mixed fresh for each tank",
        tempComp: false, reuse: { afterRolls: 0, pctPerRoll: 0 },
        steps: [blank("Developer", "dev", ""), blank("Stop bath", "other", ""), blank("Fixer", "other", ""), blank("Wash", "other")],
      },
      kitProcess("unicolor-e6", "E-6 · Unicolor Rapid kit"),
      {
        name: "RC prints", type: "print", kit: "Enter your paper and chemistry's times",
        tempComp: false, reuse: { afterRolls: 0, pctPerRoll: 0 },
        steps: [blank("Developer", "dev", ""), blank("Stop bath", "other", ""), blank("Fixer", "other", ""), blank("Wash", "other")],
      },
      {
        name: "Fibre prints", type: "print", kit: "Enter your paper and chemistry's times",
        tempComp: false, reuse: { afterRolls: 0, pctPerRoll: 0 },
        steps: [blank("Developer", "dev", ""), blank("Stop bath", "other", ""), blank("Fixer", "other", ""), blank("Washing aid", "other", ""), blank("Wash", "other")],
      },
    ].map((p) => ({ ...p, id: uid(), rolls: 0, lastRun: null }));
  }

  // Presets that shipped in the first version; later presets get added to old saves once.
  const FIRST_PRESETS = ["ECN-2 motion picture film", "C-41 colour negative", "Black & white"];

  // A process's chemistry type. Older saves have no `type`, so infer it.
  function procType(p) {
    if (p.type) return p.type;
    const s = `${p.name} ${p.kit}`;
    return /E-?6/i.test(s) ? "e6" : /C-?41/i.test(s) ? "c41" : "bw";
  }

  // ---------- film formats ----------
  const FORMAT_LABEL = { 35: "35mm", 120: "120", sheet: "Sheet", print: "Print" };
  // Sheet film: how it's developed changes agitation and, for B&W, time.
  // Continuous agitation (tray, rotary) develops faster: about 15% less time.
  const SHEET_METHODS = {
    tank: { label: "Tank", desc: "SP-445, MOD54, Stearman, taco: inversions like roll film", mult: 1 },
    hangers: { label: "Hangers", desc: "Deep tank: lift, tilt and drain each minute", mult: 1 },
    tray: { label: "Tray", desc: "Continuous agitation: about 15% less time for B&W", mult: 0.85 },
    rotary: { label: "Rotary", desc: "Rotary processor: continuous agitation" },
  };
  // Film area relative to a 135-36 or 120 roll (~80 sq in), for chemistry capacity.
  const SHEET_SIZES = { "4x5": { label: "4×5", eq: 0.25 }, "5x7": { label: "5×7", eq: 0.44 }, "8x10": { label: "8×10", eq: 1 } };
  const fmtLabel = (f) => FORMAT_LABEL[f] || "35mm";

  // ---------- volume mixer ----------
  // Solution per reel (roll formats) or per tank load (sheet). Typical figures:
  // check the markings on your own tank.
  const TANKS = {
    // Volumes printed on the tank base: each film uses 290 ml (35mm) or 500 ml (120);
    // the base doesn't give how many reels fit. Loads that fit, tested with empty reels:
    // 3 × 35mm, 2 × 120, 2 × 35mm + 1 × 120 (and anything smaller).
    patersonMR3: { label: "Paterson Multi-Reel 3", short: "Multi-Reel 3", ml: { 35: 290, 120: 500 }, max: { 35: 3, 120: 2 }, fits: [[3, 0], [2, 1], [0, 2]], src: "Paterson's figures printed on the tank base: each film uses 290 ml (35mm) or 500 ml (120)." },
    // Printed on the tank base: each film uses 290 ml (35mm) or 500 ml (120).
    patersonUni: { label: "Paterson Universal (red collar)", short: "Universal", ml: { 35: 290, 120: 500 }, max: { 35: 2, 120: 1 }, src: "Paterson's figures printed on the tank base: each film uses 290 ml (35mm) or 500 ml (120)." },
    // Printed on the tank base: each film uses 290 ml (35mm) or 500 ml (120).
    patersonS4: { label: "Paterson System 4 (white collar)", short: "System 4", ml: { 35: 290, 120: 500 }, max: { 35: 2, 120: 1 }, src: "Paterson's figures printed on the tank base: each film uses 290 ml (35mm) or 500 ml (120)." },
    // Stearman's user guide: "Uses only 16 oz (475ml) of solution" for up to four 4×5 sheets
    // (450 ml is the minimum level, 480 ml is level with the vent). One fill, whatever the load.
    sp445: { label: "Stearman SP-445", short: "SP-445", ml: { sheet: 475 }, sheets: 4, max: { sheet: 4 }, sizes: ["4x5"], src: "Stearman's user guide: the SP-445 uses 16 oz (475 ml); 450 ml is the minimum level.",
      // Stearman's guide: agitate by inverting, 1 s over and 1 s back, 4 cycles every 30 s from the start.
      method: {
        name: "Stearman's SP-445 method", pace: 2, agitate: [8, 30, 8],
        how: "4 inversions every 30 s (1 s over, 1 s back). Fill quickly through Fill/Drain, tap the tank on the bench, cap the vent, squeeze gently and cap Fill/Drain. Take the vent cap off to pour out.",
        wash: "Stearman: 7–10 minutes of slowly running water into the Fill/Drain port, both caps off. Check with a residual fixer test.",
        wetting: "Stearman: 45–60 s of gentle, continuous motion.",
      } },
    paterson: { label: "Paterson (per reel)", short: "Paterson", ml: { 35: 290, 120: 500 } },
    tray57: { label: "Tray 5×7", short: "5×7", ml: {}, tray: 500 },
    tray8: { label: "Tray 8×10", short: "8×10", ml: {}, tray: 1000 },
    tray11: { label: "Tray 11×14", short: "11×14", ml: {}, tray: 2000 },
    tray16: { label: "Tray 16×20", short: "16×20", ml: {}, tray: 3000 },
    custom: { label: "Custom volume", short: "Custom", ml: {} },
  };

  // Solution for one bath. null when the tank has no figure for this format.
  function autoVolume(tankId, format, load) {
    const t = TANKS[tankId];
    if (!t) return null;
    if (t.tray) return t.tray; // a tray holds the same volume whatever's in it
    if (t.max?.[format]) load = Math.min(load, t.max[format]);
    if (format === "sheet") return t.ml.sheet ? (t.max?.sheet ? t.ml.sheet : t.ml.sheet * Math.ceil(load / (t.sheets || 1))) : null;
    return t.ml[format] ? t.ml[format] * load : null;
  }

  // Loading note for tanks with a fixed number of reels: over capacity, or partly loaded.
  function tankNote(tankId, format, load, size) {
    const t = TANKS[tankId], max = t?.max?.[format];
    if (format === "sheet" && t?.sizes && size && !t.sizes.includes(size)) return { warn: true, text: `The ${t.label} takes ${t.sizes.map((z) => SHEET_SIZES[z]?.label || z).join(" or ")} sheets only.` };
    if (format === "sheet" && max) {
      if (load > max) return { warn: true, text: `The ${t.label} holds up to ${max} sheets: develop the other ${load - max} sheet${load - max === 1 ? "" : "s"} in a second run, with fresh one-shot developer.` };
      return { warn: false, ok: true, text: `${t.ml.sheet} ml fills the tank for 1 to ${max} sheets.` };
    }
    if (!max || load === max) return null;
    const unit = format === "35" ? "35mm" : format;
    if (load > max) return { warn: true, text: `The ${t.label} holds ${max === 1 ? "one" : `up to ${max} ×`} ${unit} reel${max === 1 ? "" : "s"}: split the rest into a second run.` };
    return { warn: false, text: `${load} of ${max} reels: put empty reels on top so the loaded reel${load === 1 ? " stays" : "s stay"} at the bottom, covered by the solution.` };
  }
  // A roll-film load can mix sizes: so many 35mm reels and so many 120 reels.
  const reelsOf = (st) => ({
    35: st.c35 ?? (st.format === "120" ? 0 : st.load || 1),
    120: st.c120 ?? (st.format === "120" ? st.load || 1 : 0),
  });
  // After changing the reel counts: total load, and the format whose times apply.
  function syncReels(st) {
    st.load = st.c35 + st.c120;
    st.format = st.c120 > 0 && st.c35 === 0 ? "120" : "35";
  }
  // How full a reel tank is (1 = full): a 120 reel takes the room of max35/max120 35mm reels.
  const tankFill = (t, r) => (r[35] / (t.max[35] || Infinity)) + (r[120] / (t.max[120] || Infinity));
  // Tanks with tested loads (`fits`: the biggest [35mm, 120] loads that fit) use those;
  // others estimate from how many of each size fit on their own.
  const fitsLoad = (t, r) => (t.fits ? t.fits.some(([a, c]) => r[35] <= a && r[120] <= c) : tankFill(t, r) <= 1 + 1e-6);
  const fitsList = (t) => t.fits.map(([a, c]) => [a && `${a} × 35mm`, c && `${c} × 120`].filter(Boolean).join(" + ")).join(", or ");
  function loadVolume(tankId, st) {
    const t = TANKS[tankId];
    if (!t) return null;
    if (t.tray || st.format === "sheet" || st.format === "print") return autoVolume(tankId, st.format, st.load);
    const r = reelsOf(st);
    if (!r[35] && !r[120]) return 0; // empty tank
    if (!r[35] || !r[120]) return autoVolume(tankId, r[120] ? "120" : "35", r[120] || r[35]); // one size: as before
    if (!t.ml[35] || !t.ml[120]) return null;
    const vol = (t.ml[35] || 0) * r[35] + (t.ml[120] || 0) * r[120];
    if (!t.max) return vol || null;
    const full = Math.max((t.ml[35] || 0) * (t.max[35] || 0), (t.ml[120] || 0) * (t.max[120] || 0));
    if (t.fits) return fitsLoad(t, r) ? vol : Math.max(...t.fits.map(([a, c]) => a * t.ml[35] + c * t.ml[120]));
    return tankFill(t, r) > 1 ? full : Math.min(vol, full);
  }
  function loadNote(tankId, st) {
    if (st.format === "sheet" || st.format === "print") return tankNote(tankId, st.format, st.load, st.size || db.settings.sheetSize);
    const t = TANKS[tankId], r = reelsOf(st);
    if (!r[35] && !r[120]) return { warn: true, text: "No reels in the tank yet: add a 35mm or 120 reel." };
    if (!r[35] || !r[120]) return tankNote(tankId, r[120] ? "120" : "35", r[120] || r[35]);
    if (!t?.max) return null;
    if (t.fits) {
      if (!fitsLoad(t, r)) return { warn: true, text: `Too many reels for the ${t.label}: it takes ${fitsList(t)}. Split the rest into a second run.` };
      return t.fits.some(([a, c]) => a === r[35] && c === r[120]) ? null : { warn: false, text: "Put empty reels on top so the loaded reels stay at the bottom, covered by the solution." };
    }
    const f = tankFill(t, r);
    if (Math.abs(f - 1) < 1e-6) return null;
    if (f > 1) return { warn: true, text: `Too many reels for the ${t.label}: it takes ${t.max[35]} × 35mm or ${t.max[120] === 1 ? "one" : `${t.max[120]} ×`} 120, and a 120 reel takes the room of ${round1(t.max[35] / t.max[120])} 35mm reels. Split the rest into a second run.` };
    return { warn: false, text: "Put empty reels on top so the loaded reels stay at the bottom, covered by the solution." };
  }
  // Film controls shared by prep, Mix a batch and the Tools mixer: roll or sheet,
  // then how many 35mm and 120 reels (any mix), or how many sheets.
  function loadControls(st, k) {
    const r = reelsOf(st);
    const box = (fmtKey, label, n) => `
      <div class="stepper-box reel-box" aria-label="${n} × ${label}">
        <span class="reel-lab">${label}</span>
        <button class="round-btn" data-${k}cnt="${fmtKey}:-1" aria-label="One fewer ${label} reel">${ICON.minusBold}</button>
        <span class="counter-val">${n}</span>
        <button class="round-btn" data-${k}cnt="${fmtKey}:1" aria-label="One more ${label} reel">${ICON.plusBold}</button>
      </div>`;
    return `
      <div class="seg two">
        <button class="seg-btn ${st.format !== "sheet" ? "on" : ""}" data-${k}fmt="roll">Roll film</button>
        <button class="seg-btn ${st.format === "sheet" ? "on" : ""}" data-${k}fmt="sheet">Sheet film</button>
      </div>
      ${st.format === "sheet" ? `
      <div class="row between mt-s">
        <span class="cell-label">${st.load} sheet${st.load === 1 ? "" : "s"}</span>
        <div class="stepper-box">
          <button class="round-btn" data-${k}load="-1" aria-label="Fewer sheets">${ICON.minusBold}</button>
          <span class="counter-val">${st.load}</span>
          <button class="round-btn" data-${k}load="1" aria-label="More sheets">${ICON.plusBold}</button>
        </div>
      </div>` : `<div class="row-2 mt-s">${box("35", "35mm", r[35])}${box("120", "120", r[120])}</div>`}`;
  }
  // Handle a click on loadControls; returns true when something changed.
  function loadClick(st, k, t) {
    const fb = t.closest(`[data-${k}fmt]`), cb = t.closest(`[data-${k}cnt]`), lb = t.closest(`[data-${k}load]`);
    if (fb) {
      if (fb.dataset[`${k}fmt`] === "sheet") { if (st.format !== "sheet") { st.format = "sheet"; st.load = 1; } }
      else if (st.format === "sheet") { st.c35 = 1; st.c120 = 0; syncReels(st); }
      return true;
    }
    if (cb) {
      const [f, d] = cb.dataset[`${k}cnt`].split(":");
      const r = reelsOf(st);
      r[f] = Math.max(0, Math.min(20, r[f] + Number(d)));
      st.c35 = r[35]; st.c120 = r[120];
      syncReels(st);
      return true;
    }
    if (lb) { st.load = Math.max(1, Math.min(99, st.load + Number(lb.dataset[`${k}load`]))); return true; }
    return false;
  }
  // A tank with its maker's own method (the SP-445) sets agitation and pace for the run.
  const tankMethod = (st) => (st?.format === "sheet" && TANKS[tankFor(st.tank, st.format)]?.method) || null;
  function withTankMethod(steps, st) {
    const m = tankMethod(st);
    if (!m) return steps;
    return steps.map((s) => {
      if (s.manual) return s;
      if (/wetting|photo-?flo|flow/i.test(s.name)) return { ...s, agitate: cont(), note: m.wetting };
      if (/wash|rinse/i.test(s.name) && s.agitate?.mode === "none") return { ...s, note: s.note || m.wash };
      if (s.agitate?.mode === "inversion") return { ...s, agitate: inv(...m.agitate) };
      return s;
    });
  }
  const tankNoteHtml = (n) => n ? `<div class="${n.warn ? "warn-box" : "check-note"} mt-s">${n.warn ? ICON.warnCircle : n.ok ? ICON.check : ICON.warn}<span>${esc(n.text)}</span></div>` : "";

  // "1+9", "1:9", "B (1+31)", "stock", "working" → [concentrate parts, water parts].
  function parseDil(str) {
    const s = String(str ?? "").trim().toLowerCase();
    const m = s.match(/(\d+(?:\.\d+)?)\s*[+:]\s*(\d+(?:\.\d+)?)/);
    if (m) return [Number(m[1]), Number(m[2])];
    return !s || /stock|working|standard|ready|undiluted|neat/.test(s) ? [1, 0] : null;
  }

  function mixAmounts(dil, vol) {
    const r = parseDil(dil);
    if (!r || !(vol > 0)) return null;
    const exact = (vol * r[0]) / (r[0] + r[1]);
    if (r[1] === 0) return { conc: round1(vol), water: 0, diluted: false };
    // Exact to 0.1 ml by default. With the setting on, concentrate rounds up to a
    // whole millilitre (easy to measure, never short) and water makes up the rest.
    const conc = db?.settings?.roundConc ? Math.min(vol, Math.ceil(exact - 1e-9)) : round1(exact);
    return { conc, water: round1(vol - conc), diluted: true };
  }

  // Usual minimum concentrate per roll (80 sq in) for developers used very dilute.
  // No minimum-concentrate rules are built in (they weren't from makers' sheets).
  const minConcFor = () => null;

  // Developers whose maker only gives certain dilutions: pick one instead of typing.
  // Blazinal: the bottle label lists times at 1+25 and 1+50 only.
  const DEV_DILS = [[/blazinal/i, ["1+25", "1+50"]]];
  const devDils = (p) => DEV_DILS.find(([re]) => re.test(p.combo?.dev || p.name || ""))?.[1] || null;
  // For a dev chart process, the same film and developer at another dilution (if the chart has it).
  const comboAtDil = (p, dil) => p.combo && allCombos().find((c) => c.film === p.combo.film && c.dev === p.combo.dev && c.ei === p.combo.ei && parseDil(c.dil)?.join() === parseDil(dil)?.join());
  // Buttons for the allowed dilutions; a chart process greys out ones the chart has no time for.
  function dilPick(p, i, cur, attr) {
    return `<div class="dil-pick" role="group" aria-label="Developer dilution">${devDils(p).map((v) => {
      const off = p.combo && !comboAtDil(p, v);
      return `<button class="${parseDil(cur)?.join() === parseDil(v).join() ? "on" : off ? "off" : ""}" data-${attr}="${i}:${v}" ${off ? `aria-label="${v}: no time on the label, add your own" title="No ${v} time for this film on the label"` : ""}>${v}</button>`;
    }).join("")}</div>`;
  }

  // Steps that are plain water don't need diluting.
  const isWater = (s) => /wash|pre-?soak|pre-?heat|pre-?warm|rem-jet rinse|^timer$/i.test(s.name);

  // ---------- storage ----------
  const DEFAULT_SETTINGS = {
    sound: true, vibrate: true, voice: false, autoAdvance: false,
    drainWarn: 10, safelight: false, keepAwake: true, roundConc: false,
    pace: 2.5, paceSound: "off", countIn: true, soundStyle: "kalimba", volume: "medium", // seconds per inversion (over and back)
    units: "C", format: "35", sheetMethod: "tank", sheetSize: "4x5", tank: "patersonMR3", tray: "tray8",
    chain: { stop: 0, fix: 0, wash: 0, wetting: 0 }, // B&W steps after the developer (0 = not entered, left out)
  };

  // Fills in anything missing so older saves and imported backups keep working.
  function normalize(raw) {
    const out = {
      processes: Array.isArray(raw?.processes) ? raw.processes : presets(),
      settings: { ...DEFAULT_SETTINGS, ...(raw?.settings || {}) },
      custom: Array.isArray(raw?.custom) ? raw.custom : [],   // user-added or edited combos
      meta: raw?.meta && typeof raw.meta === "object" ? raw.meta : {}, // per-combo fav/verified/note
      log: Array.isArray(raw?.log) ? raw.log : [],
      adhoc: raw?.adhoc || null, // process built from the chart or a tool, not in the list
      kits: Array.isArray(raw?.kits) ? raw.kits : [],       // user-edited or user-made kits
      kitMeta: raw?.kitMeta && typeof raw.kitMeta === "object" ? raw.kitMeta : {}, // per-kit verified flag
    };
    out.settings.chain = { ...DEFAULT_SETTINGS.chain, ...(raw?.settings?.chain || {}) };
    // Earlier versions: pace clicks on/off and the first set of sound styles.
    if (raw?.settings && !raw.settings.paceSound && raw.settings.paceClicks === false) out.settings.paceSound = "off";
    if (!["kalimba", "bowl", "water", "camera", "minimal"].includes(out.settings.soundStyle)) out.settings.soundStyle = "kalimba";
    delete out.settings.paceClicks;
    // The inversion pace sound was too much: off for everyone once (re-enable in Settings).
    // The count-in became five soft ticks before each agitation: on for everyone once.
    if (!raw?.quietAgitation) out.settings.paceSound = "off";
    if (!raw?.tickCountdown) out.settings.countIn = true;
    out.quietAgitation = true;
    out.tickCountdown = true;
    // Which kit the dev chart uses for each colour process (was a 3-bath/6-bath switch for E-6).
    out.settings.kits = { c41: "flic-c41", e6: "unicolor-e6", ...(raw?.settings?.kits || {}) };
    Object.keys(out.settings.kits).forEach((t) => { const id = out.settings.kits[t]; if (!BUILTIN_KITS.some((k) => k.id === id) && !out.kits.some((k) => k.id === id)) delete out.settings.kits[t]; });
    delete out.settings.e6Kit;
    out.processes.forEach((p) => { delete p.mixing; delete p.mixingNote; delete p.batchMixedAt; });
    // Verified data only: drop the earlier built-in presets and figures that
    // weren't from a maker's sheet, unless they've been used or edited.
    if (!raw?.verifiedOnly) {
      const OLD = ["ECN-2 motion picture film", "Black & white", "E-6 slide · 3-bath kit", "E-6 slide · 6-bath", "Print · RC paper", "Print · fibre paper"];
      out.processes = out.processes.filter((p) => !(OLD.includes(p.name) && !p.mixedAt && !p.rolls && !p.custom && !p.lastRun));
    }
    // No ECN-2 in the app.
    out.processes = out.processes.filter((p) => p.type !== "ecn2" && !/ECN-?2/i.test(`${p.name} ${p.kit || ""}`));
    out.kits = out.kits.filter((k) => k.type !== "ecn2");
    out.custom = out.custom.filter((c) => c.type !== "ecn2");
    if (!raw?.verifiedOnly) {
      out.processes.forEach((p) => p.steps.forEach((st) => { if (st.capPerL && !st.capSet) delete st.capPerL; }));
      const c = out.settings.chain;
      if (c.stop === 60 && c.fix === 300 && c.wash === 600 && c.wetting === 30) out.settings.chain = { ...DEFAULT_SETTINGS.chain };
    }
    out.verifiedOnly = true;
    if (!TANKS[out.settings.tank]) out.settings.tank = DEFAULT_SETTINGS.tank;
    // A process whose kit is gone keeps its own steps.
    out.processes.forEach((p) => { if (p.kitId && !BUILTIN_KITS.some((k) => k.id === p.kitId) && !out.kits.some((k) => k.id === p.kitId)) p.custom = true; });
    // A kit with rolls through it is mixed up in the darkroom (from when it was last used).
    out.processes.forEach((p) => { if (p.mixedAt === undefined) p.mixedAt = p.rolls > 0 ? (p.lastRun || new Date().toISOString()) : null; });
    out.log = out.log.filter((l) => l.kind !== "mix");
    // Earlier presets become kit-based. If their steps were edited, keep the
    // edits and mark them custom rather than overwrite anything.
    const PRESET_KITS = { "C-41 colour negative": "flic-c41" };
    out.processes.forEach((p) => {
      if (p.kitId || !PRESET_KITS[p.name]) return;
      const kit = BUILTIN_KITS.find((k) => k.id === PRESET_KITS[p.name]);
      const same = kit && JSON.stringify(p.steps.map((s) => [s.name, s.sec])) === JSON.stringify(kit.steps.map((s) => [s.name, s.sec]));
      p.kitId = kit?.id;
      if (!same) p.custom = true;
    });
    const all = presets();
    if (raw) {
      const seen = new Set(Array.isArray(raw.presetsSeen) ? raw.presetsSeen : FIRST_PRESETS);
      all.forEach((p) => { if (!seen.has(p.name)) out.processes.push(p); });
    }
    out.presetsSeen = all.map((p) => p.name);
    return out;
  }

  function load() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORE_KEY));
      if (raw && Array.isArray(raw.processes)) return normalize(raw);
    } catch (_) { /* fall through to defaults */ }
    return normalize(null);
  }

  function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(db)); } catch (_) { /* private mode */ }
  }


  // ---------- helpers ----------
  function uid() { return Math.random().toString(36).slice(2, 10); }
  const $ = (sel, root = document) => root.querySelector(sel);
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  function fmt(sec) {
    sec = Math.max(0, Math.ceil(sec));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    const ss = String(s).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
  }

  function parseTime(str) {
    str = String(str).trim();
    if (!str) return NaN;
    const parts = str.split(":").map((x) => x.trim());
    if (parts.some((x) => !/^\d+(\.\d+)?$/.test(x))) return NaN;
    return Math.round(parts.map(Number).reduce((acc, n) => acc * 60 + n, 0));
  }

  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove("show"), 2200);
  }

  const findProc = (id) => db.processes.find((p) => p.id === id) || (db.adhoc?.id === id ? db.adhoc : null);

  db = load(); // after the helpers it needs (clone, uid)

  // ---------- units ----------
  const round1 = (n) => Math.round(n * 10) / 10;
  const toU = (c) => (db.settings.units === "F" ? c * 9 / 5 + 32 : c);
  const fromU = (v) => (db.settings.units === "F" ? (v - 32) * 5 / 9 : v);
  const tFmt = (c) => (c == null ? "" : `${round1(toU(c))} °${db.settings.units}`);
  const signed = (n) => (n > 0 ? `+${n}` : String(n));

  // ---------- time adjustments ----------
  function reuseMult(proc, rollsAlready) {
    const { afterRolls = 0, pctPerRoll = 0 } = proc.reuse || {};
    if (!pctPerRoll) return 1;
    return 1 + (pctPerRoll / 100) * Math.max(0, rollsAlready - afterRolls);
  }
  // A kit's extension table: [[from roll #, seconds added]]; the row for the next roll applies.
  function reuseAdd(proc, rollsAlready) {
    const rows = (proc.reuse?.table || []).filter(([from]) => from <= rollsAlready + 1);
    return rows.length ? rows.sort((a, b) => b[0] - a[0])[0][1] : 0;
  }
  // A batch's capacity: rolls for film kits; for paper, 8×10 prints from the
  // weakest chemical's capacity per litre times the tray volume it was mixed for.
  function batchCap(proc) {
    if (proc.type === "print" || procType(proc) === "print") {
      const per = proc.steps.filter((s) => s.capPerL > 0).map((s) => s.capPerL);
      if (!per.length) return null;
      const ml = proc.mixedVol || TANKS[db?.settings?.tray]?.tray || 1000;
      return Math.max(1, Math.floor(Math.min(...per) * ml / 1000));
    }
    // A liquid kit mixed in part: its capacity scales with the volume mixed.
    if (proc.capacity && proc.makes && proc.mixedVol) return Math.max(1, Math.floor(proc.capacity * proc.mixedVol / proc.makes));
    return proc.capacity || null;
  }
  const capacityLeft = (proc) => (batchCap(proc) ? batchCap(proc) - proc.rolls : null);
  const isPaper = (proc) => procType(proc) === "print";
  // "3 rolls", or "3 × 8×10" for paper.
  const useText = (proc, n) => (isPaper(proc) ? `${round1(n)} × 8×10` : rollsText(n));
  // How long a mixed batch has left before it goes off (when a shelf life was set).
  function expiry(proc) {
    if (!proc.mixedAt || !proc.keepDays) return null;
    const ends = new Date(proc.mixedAt).getTime() + proc.keepDays * 86400000;
    const days = Math.ceil((ends - Date.now()) / 86400000);
    const date = new Date(ends).toLocaleDateString(undefined, { day: "numeric", month: "short" });
    if (days < 0) return { level: "spent", days, text: `Expired ${date} (${-days} day${days === -1 ? "" : "s"} ago): test it or mix fresh` };
    if (days === 0) return { level: "spent", days, text: "Expires today: use it or mix fresh" };
    if (days <= 7) return { level: "low", days, text: `Use within ${days} day${days === 1 ? "" : "s"} (expires ${date})` };
    return { level: "ok", days, text: `Keeps until ${date} · ${days} days left` };
  }

  // How used up a batch is, and what to do about it.
  function exhaustion(proc) {
    const cap = batchCap(proc);
    if (!cap || !proc.mixedAt) return null;
    const frac = proc.rolls / cap, left = round1(Math.max(0, cap - proc.rolls));
    const unit = isPaper(proc) ? "8×10s" : "rolls";
    const smaller = isPaper(proc) && left > 0 ? ` (about ${Math.floor(left / PAPER_SIZES["5x7"].eq)} 5×7s)` : "";
    if (frac >= 1) return { level: "spent", frac: 1, text: "Exhausted: time to mix a new batch" };
    if (frac >= 0.8) return { level: "low", frac, text: `Nearly exhausted: ${left} ${unit} left${smaller}. Mix a new batch soon` };
    return { level: "ok", frac, text: `${left} ${unit} left${smaller}` };
  }

  const pushOptions = (proc) => {
    if (procType(proc) === "print") return [0];
    // Only push/pull times the kit itself lists: no rules of thumb.
    if (proc.push && Object.keys(proc.push).length) return [...new Set([0, ...Object.keys(proc.push).map(Number)])].sort((a, b) => a - b);
    return [0];
  };

  function adjustSteps(proc, opts) {
    const reuse = reuseMult(proc, proc.rolls);
    const extra = reuseAdd(proc, proc.rolls);
    const tempOpt = proc.temps?.length > 1 ? proc.temps[opts.tempIdx || 0] : null;
    const devTemp = proc.steps.find((s) => s.kind === "dev")?.tempC;
    return proc.steps.map((s) => {
      let mult = 1, add = 0;
      const notes = [], orig = s.sec;
      // A different temperature option warms every bath that shares the developer's temperature.
      if (tempOpt && (opts.tempIdx || 0) > 0 && s.kind !== "dev" && s.tempC != null && s.tempC === devTemp) s = { ...s, tempC: tempOpt[0] };
      if (s.kind === "dev") {
        // The kit's own tables win over rules of thumb.
        if (tempOpt && (opts.tempIdx || 0) > 0) { s = { ...s, sec: tempOpt[1], tempC: tempOpt[0] }; notes.push(`at ${tFmt(tempOpt[0])}`); }
        const listed = opts.push && proc.push?.[String(opts.push)];
        if (listed) { add = listed - s.sec; notes.push(`${opts.push > 0 ? "push" : "pull"} ${signed(opts.push)} (kit)`); }
        if (reuse !== 1) { mult *= reuse; notes.push(`reuse +${Math.round((reuse - 1) * 100)}%`); }
        if (extra) { add += extra; notes.push(`reuse +${fmt(extra)}`); }
      }
      const sec = !(s.sec > 0) || (mult === 1 && !add) ? s.sec : Math.max(5, Math.round((s.sec * mult + add) / 5) * 5);
      return { ...s, baseSec: orig, sec, notes };
    });
  }

  // Agitation windows [start, end) in seconds from the start of the step.
  function agitationWindows(s) {
    const a = s.agitate || none();
    if (a.mode === "continuous") return [[0, s.sec]];
    if (a.mode !== "inversion") return [];
    const out = [];
    if (a.initial > 0) out.push([0, Math.min(a.initial, s.sec)]);
    if (a.every > 0 && a.dur > 0) {
      for (let t = a.every; t < s.sec - 5; t += a.every) out.push([t, Math.min(t + a.dur, s.sec)]);
    }
    return out;
  }

  function agitationLabel(a) {
    if (!a || a.mode === "none") return "No agitation";
    if (a.mode === "continuous") return "Continuous";
    const parts = [];
    if (a.initial) parts.push(`${a.initial}s first`);
    if (a.every && a.dur) parts.push(`${a.dur}s every ${a.every}s`);
    return parts.join(", ") || "Inversions";
  }

  // ---------- audio / haptics / voice ----------
  let actx = null;
  function unlockAudio() {
    if (!actx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) actx = new AC();
    }
    if (actx && actx.state !== "running" && actx.state !== "closed") actx.resume().catch(() => {});
  }

  // ---------- sound design ----------
  // Everything is synthesised with Web Audio (no files, works offline).
  // Principles: soft attacks, nothing shrill, a little room reverb, notes from
  // one pentatonic scale so cues never clash, and as few sounds as possible.
  const VOLUME = { quiet: 0.35, medium: 0.7, loud: 1 };
  const NOTE = { G3: 196, A3: 220, C4: 262, D4: 294, E4: 330, G4: 392, A4: 440, C5: 523, D5: 587, E5: 659, G5: 784, A5: 880, C6: 1047 };
  let bus = null, noiseBuf = null;

  // master → soft low-pass → (dry + reverb) → gentle compressor → speakers
  function out() {
    if (!bus) {
      const input = actx.createGain(), lp = actx.createBiquadFilter(), comp = actx.createDynamicsCompressor();
      const verb = actx.createConvolver(), wet = actx.createGain();
      lp.type = "lowpass"; lp.frequency.value = 4200; lp.Q.value = 0.5;
      const len = Math.floor(actx.sampleRate * 1.6), ir = actx.createBuffer(2, len, actx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const d = ir.getChannelData(ch);
        for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2);
      }
      verb.buffer = ir;
      wet.gain.value = 0.28;
      input.connect(lp);
      lp.connect(comp);
      lp.connect(verb).connect(wet).connect(comp);
      comp.connect(actx.destination);
      bus = { input };
    }
    bus.input.gain.value = VOLUME[db.settings.volume] ?? VOLUME.medium;
    return bus.input;
  }

  function noise() {
    if (!noiseBuf) {
      noiseBuf = actx.createBuffer(1, actx.sampleRate, actx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    const src = actx.createBufferSource();
    src.buffer = noiseBuf;
    return src;
  }

  // One enveloped oscillator at absolute time t, with an optional pitch glide.
  function tone(t, freq, { type = "sine", attack = 0.012, decay = 0.4, gain = 0.4, glideFrom } = {}) {
    const o = actx.createOscillator(), g = actx.createGain();
    o.type = type;
    if (glideFrom) { o.frequency.setValueAtTime(glideFrom, t); o.frequency.exponentialRampToValueAtTime(freq, t + 0.05); }
    else o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    o.connect(g).connect(out());
    o.start(t);
    o.stop(t + attack + decay + 0.05);
  }

  // Filtered noise burst: clicks, shutters, ratchets, pouring.
  function hiss(t, { freq = 2000, q = 8, attack = 0.001, decay = 0.03, gain = 0.5, sweepTo } = {}) {
    const src = noise(), bp = actx.createBiquadFilter(), g = actx.createGain();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(freq, t);
    if (sweepTo) bp.frequency.exponentialRampToValueAtTime(sweepTo, t + attack + decay);
    bp.Q.value = q;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    src.connect(bp).connect(g).connect(out());
    src.start(t, Math.random() * 0.5);
    src.stop(t + attack + decay + 0.05);
  }

  // Voices
  const pluck = (t, f, gain = 0.34) => {             // kalimba tine: warm body + tiny metallic tick
    tone(t, f, { attack: 0.006, decay: 1.3, gain });
    tone(t, f * 2, { attack: 0.004, decay: 0.35, gain: gain * 0.18 });
    tone(t, f * 5.4, { attack: 0.002, decay: 0.06, gain: gain * 0.08 });
  };
  const bowl = (t, f, dur = 3, gain = 0.26) => {     // two close partials that slowly beat
    tone(t, f, { attack: 0.04, decay: dur, gain });
    tone(t, f * 1.004, { attack: 0.05, decay: dur, gain: gain * 0.7 });
    tone(t, f * 2.71, { attack: 0.03, decay: dur * 0.4, gain: gain * 0.12 });
  };
  const drop = (t, f, gain = 0.32) => tone(t, f, { glideFrom: f * 1.9, attack: 0.004, decay: 0.16, gain });
  const shutter = (t, gain = 1.1) => { hiss(t, { freq: 3200, q: 3, gain }); hiss(t + 0.035, { freq: 1800, q: 3, gain: gain * 0.7 }); tone(t, 110, { attack: 0.002, decay: 0.05, gain: gain * 0.4 }); };
  const ratchet = (t, n = 6, span = 0.28, gain = 0.9) => { for (let i = 0; i < n; i++) hiss(t + (i * span) / n, { freq: 2600 + (i % 2) * 500, q: 10, decay: 0.012, gain }); };
  const seq = (t, gap, notes, fn) => notes.forEach((n, i) => fn(t + i * gap, n));
  const none_ = () => {};

  // Each style voices every cue. `count` gets the seconds left (3, 2, 1) so the
  // count-in rises towards the agitate chord.
  const SOUND_STYLES = {
    kalimba: {
      label: "Kalimba",
      agitate: (t) => { pluck(t, NOTE.C5); pluck(t + 0.09, NOTE.G5, 0.26); },
      rest: none_,
      drain: (t) => seq(t, 0.2, [NOTE.E5, NOTE.D5, NOTE.C5], (u, f) => pluck(u, f, 0.3)),
      stepDone: (t) => seq(t, 0.13, [NOTE.C5, NOTE.E5, NOTE.G5, NOTE.C6], (u, f) => pluck(u, f, 0.3)),
      finished: (t) => { seq(t, 0.16, [NOTE.G4, NOTE.C5, NOTE.E5, NOTE.G5, NOTE.A5], (u, f) => pluck(u, f, 0.28)); [NOTE.C5, NOTE.G5, NOTE.E5].forEach((f) => pluck(t + 1, f, 0.2)); },
      reminder: (t) => pluck(t, NOTE.G5, 0.18),
      tickHi: (t) => pluck(t, NOTE.G5, 0.1),
      tickLo: (t) => pluck(t, NOTE.D5, 0.08),
      count: (t, left = 1) => pluck(t, [NOTE.A4, NOTE.G4, NOTE.E4][left - 1] ?? NOTE.A4, 0.16),
    },
    bowl: {
      label: "Singing bowl",
      agitate: (t) => bowl(t, NOTE.G4, 2.4),
      rest: none_,
      drain: (t) => { bowl(t, NOTE.D4, 2.8); bowl(t + 0.5, NOTE.C4, 3); },
      stepDone: (t) => { bowl(t, NOTE.C4, 3.5); bowl(t + 0.35, NOTE.G4, 3.2, 0.2); },
      finished: (t) => { bowl(t, NOTE.C4, 5); bowl(t + 0.4, NOTE.E4, 4.5, 0.2); bowl(t + 0.8, NOTE.G4, 4.5, 0.18); },
      reminder: (t) => bowl(t, NOTE.G4, 1.6, 0.14),
      tickHi: (t) => tone(t, NOTE.G5, { attack: 0.01, decay: 0.3, gain: 0.12 }),
      tickLo: (t) => tone(t, NOTE.D5, { attack: 0.01, decay: 0.3, gain: 0.1 }),
      count: (t, left = 1) => tone(t, [NOTE.A4, NOTE.G4, NOTE.E4][left - 1] ?? NOTE.A4, { attack: 0.02, decay: 0.8, gain: 0.12 }),
    },
    water: {
      label: "Water drops",
      agitate: (t) => { drop(t, NOTE.G5); drop(t + 0.14, NOTE.C6, 0.26); },
      rest: none_,
      drain: (t) => hiss(t, { freq: 700, sweepTo: 2400, q: 1.2, attack: 0.25, decay: 0.9, gain: 0.9 }), // a pour
      stepDone: (t) => seq(t, 0.12, [NOTE.C5, NOTE.E5, NOTE.G5, NOTE.C6], (u, f) => drop(u, f, 0.28)),
      finished: (t) => [0, 0.1, 0.17, 0.3, 0.38, 0.52, 0.6, 0.75].forEach((d, i) => drop(t + d, [NOTE.C5, NOTE.E5, NOTE.G5, NOTE.A5][i % 4] * (i > 3 ? 2 : 1), 0.22)),
      reminder: (t) => drop(t, NOTE.E5, 0.2),
      tickHi: (t) => drop(t, NOTE.C6, 0.1),
      tickLo: (t) => drop(t, NOTE.G5, 0.08),
      count: (t, left = 1) => drop(t, [NOTE.A4, NOTE.G4, NOTE.E4][left - 1] ?? NOTE.A4, 0.18),
    },
    camera: {
      label: "Film camera",
      agitate: (t) => ratchet(t),                         // wind on
      rest: none_,
      drain: (t) => ratchet(t, 16, 0.9, 0.8),             // rewind crank
      stepDone: (t) => { shutter(t); ratchet(t + 0.35); },
      finished: (t) => { [0, 0.16, 0.32, 0.48].forEach((d) => shutter(t + d, 0.8)); ratchet(t + 0.8, 16, 0.9, 0.7); }, // motor drive
      reminder: (t) => shutter(t, 0.7),
      tickHi: (t) => hiss(t, { freq: 3000, q: 12, decay: 0.014, gain: 0.6 }),
      tickLo: (t) => hiss(t, { freq: 2200, q: 12, decay: 0.014, gain: 0.5 }),
      count: (t) => hiss(t, { freq: 1500, q: 6, decay: 0.025, gain: 0.8 }),
    },
    minimal: {
      label: "Minimal",
      agitate: (t) => tone(t, NOTE.A4, { attack: 0.02, decay: 0.5, gain: 0.18 }),
      rest: none_,
      drain: (t) => seq(t, 0.25, [NOTE.E4, NOTE.E4], (u, f) => tone(u, f, { attack: 0.02, decay: 0.4, gain: 0.16 })),
      stepDone: (t) => seq(t, 0.2, [NOTE.C5, NOTE.G5], (u, f) => tone(u, f, { attack: 0.02, decay: 0.8, gain: 0.16 })),
      finished: (t) => seq(t, 0.22, [NOTE.C5, NOTE.E5, NOTE.G5], (u, f) => tone(u, f, { attack: 0.02, decay: 1.2, gain: 0.16 })),
      reminder: none_,
      tickHi: (t) => tone(t, NOTE.G5, { attack: 0.005, decay: 0.05, gain: 0.04 }),
      tickLo: (t) => tone(t, NOTE.D5, { attack: 0.005, decay: 0.05, gain: 0.035 }),
      count: none_,
    },
  };

  function sfx(name, arg) {
    if (!db.settings.sound) return;
    if (window.__flicSfxLog) window.__flicSfxLog.push(name); // tests listen in
    if (!actx) return;
    const play = () => { try { (SOUND_STYLES[db.settings.soundStyle] || SOUND_STYLES.kalimba)[name]?.(actx.currentTime + 0.02, arg); } catch (_) { /* audio unavailable */ } };
    // iOS can suspend or interrupt the audio (screen dimmed, another app, a call): wake it first.
    if (actx.state !== "running") { actx.resume().then(play, () => {}); return; }
    play();
  }

  // ---------- pace swell ----------
  // Instead of a click per inversion, a soft low chord that rises as the tank
  // turns over and falls as it comes back upright, so you can move with it.
  let swell = null;
  function swellTo(level) {
    if (!actx) return;
    if (!db.settings.sound || db.settings.paceSound !== "swell") level = 0;
    if (!swell) {
      if (!level) return;
      const g = actx.createGain(), lp = actx.createBiquadFilter();
      lp.type = "lowpass"; lp.frequency.value = 500; lp.Q.value = 0.7;
      g.gain.value = 0;
      const oscs = [[NOTE.C4 / 2, "triangle", 1], [NOTE.G3, "sine", 0.7], [NOTE.C4, "sine", 0.35]].map(([f, type, amp]) => {
        const o = actx.createOscillator(), a = actx.createGain();
        o.type = type; o.frequency.value = f; a.gain.value = amp;
        o.connect(a).connect(lp);
        o.start();
        return o;
      });
      lp.connect(g).connect(out());
      swell = { g, lp, oscs, level: 0 };
    }
    swell.level = level;
    const now = actx.currentTime;
    swell.g.gain.setTargetAtTime(level * 0.3, now, 0.04);
    swell.lp.frequency.setTargetAtTime(380 + level * 900, now, 0.05);
  }
  const paceTick = (hi) => { if (db.settings.paceSound === "ticks") sfx(hi ? "tickHi" : "tickLo"); };

  // A short demo of the current style: count-in, agitate, a few inversions
  // (swell or ticks), drain, step done.
  function previewSound() {
    unlockAudio();
    if (!actx) return;
    const s = SOUND_STYLES[db.settings.soundStyle] || SOUND_STYLES.kalimba, t = actx.currentTime + 0.05;
    try {
      [3, 2, 1].forEach((n, i) => s.count(t + i * 0.5, n));
      s.agitate(t + 1.5);
      const p = 1.25, from = t + 1.9;
      if (db.settings.paceSound === "swell") {
        swellTo(0.0001);
        const g = swell.g.gain;
        g.cancelScheduledValues(from);
        g.setValueAtTime(0, from);
        for (let k = 0; k < 3; k++) { g.linearRampToValueAtTime(0.3, from + k * p + p / 2); g.linearRampToValueAtTime(0, from + (k + 1) * p); }
      } else if (db.settings.paceSound === "ticks") {
        for (let k = 1; k <= 6; k++) (k % 2 ? s.tickHi : s.tickLo)(from + (k * p) / 2);
      }
      s.drain(t + 6);
      s.stepDone(t + 7.4);
    } catch (_) { /* audio unavailable */ }
  }

  function buzz(pattern) {
    if (db.settings.vibrate && navigator.vibrate) navigator.vibrate(pattern);
  }

  function say(text) {
    if (!db.settings.voice || !window.speechSynthesis) return;
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 1.05;
      speechSynthesis.speak(u);
    } catch (_) { /* voice unavailable */ }
  }

  const CUES = {
    agitate: () => { sfx("agitate"); buzz([80, 60, 80]); say("Agitate"); },
    rest: () => { sfx("rest"); buzz(40); },
    drain: (s) => { sfx("drain"); buzz([200, 100, 200]); say(`Drain ${s.name}`); },
    stepDone: () => { sfx("stepDone"); buzz([300, 120, 300, 120, 300]); },
    finished: () => { sfx("finished"); buzz([500, 150, 500]); say("Process complete"); },
  };

  // ---------- wake lock ----------
  let wakeLock = null;
  async function requestWake() {
    if (!db.settings.keepAwake || !("wakeLock" in navigator) || wakeLock) return;
    try {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => { wakeLock = null; });
    } catch (_) { wakeLock = null; }
  }
  function releaseWake() {
    if (wakeLock) wakeLock.release().catch(() => {});
    wakeLock = null;
  }

  // ---------- routing ----------
  const app = $("#app");
  let view = { name: "home" };
  let prep = null;   // { id, push, temp } while on the prep screen
  let draft = null;  // process being edited
  let run = null;    // active timer state
  let chart = { q: "", filter: "all", brand: "" };
  let comboDraft = null;
  const TABS = [["home", "Develop", "timer"], ["chart", "Dev chart", "chart"], ["tools", "Tools", "tools"], ["log", "Log", "log"]];

  function tabBar() {
    return `<nav class="tabs" aria-label="Sections">${TABS.map(([v, label, icon]) =>
      `<button data-tab="${v}" class="${view.name === v ? "on" : ""}" ${view.name === v ? 'aria-current="page"' : ""}>${ph(TAB_ICON[v][view.name === v ? 1 : 0])}<span>${label}</span></button>`).join("")}</nav>`;
  }

  // Safelight toggle, shown on home, prep and run screens. Tray print runs
  // force it on and rotary-drum print runs force it off, whatever the setting.
  const safelightOn = () => (run && run.forceSafe != null ? run.forceSafe : !!db.settings.safelight);
  function applySafelight() {
    $("#safelight").classList.toggle("on", safelightOn());
    document.querySelectorAll("[data-safelight]").forEach((b) => {
      b.classList.toggle("on", safelightOn());
      b.setAttribute("aria-pressed", String(safelightOn()));
    });
  }
  const slBtn = () => run && run.forceSafe
    ? `<span class="sl-lock" title="Safelight is always on for tray prints">${ICON.lock}Safelight</span>`
    : `<button class="sl-btn ${safelightOn() ? "on" : ""}" data-safelight aria-pressed="${safelightOn()}" aria-label="Safelight mode (red)" title="Safelight mode (red)">${ICON.bulb}</button>`;

  // A ring split into one arc per step, sized by duration, with a small gap.
  function stepRing(steps, size, stroke, center = "", { cur = -1, progress = null } = {}) {
    const r = (size - stroke) / 2 - 1, c = size / 2;
    const durs = steps.map((s) => Math.max(s.manual ? 60 : s.sec, 1));
    const total = durs.reduce((a, b) => a + b, 0) || 1;
    const gap = steps.length > 1 ? 0.8 : 0;
    let at = 0;
    const arcs = durs.map((d, i) => {
      const len = Math.max(0.3, (d / total) * 100 - gap);
      const col = i < cur ? "var(--run-progress)" : i === cur ? "var(--accent)" : "var(--agit-window)";
      const out = `<circle cx="${c}" cy="${c}" r="${r}" stroke="${col}" stroke-width="${stroke}" pathLength="100" stroke-dasharray="${len.toFixed(2)} 100" stroke-dashoffset="${(-at).toFixed(2)}"></circle>`;
      at += (d / total) * 100;
      return out;
    }).join("");
    const prog = progress != null
      ? `<circle cx="${c}" cy="${c}" r="${r}" stroke="var(--accent)" stroke-width="${stroke}" pathLength="100" stroke-dasharray="${Math.min(100, progress * 100).toFixed(2)} 100"></circle>` : "";
    return `<div class="ring" style="width:${size}px;height:${size}px">
      <svg viewBox="0 0 ${size} ${size}" aria-hidden="true"><circle cx="${c}" cy="${c}" r="${r}" stroke="var(--ring-track)" stroke-width="${stroke}"></circle>${progress != null ? prog : arcs}</svg>
      ${center ? `<div class="ring-center">${center}</div>` : ""}</div>`;
  }

  document.addEventListener("click", (e) => {
    const sl = e.target.closest("[data-safelight]");
    if (sl) {
      db.settings.safelight = !db.settings.safelight;
      save();
      return applySafelight();
    }
    const tab = e.target.closest("[data-tab]");
    if (tab) return go(tab.dataset.tab);
    if (e.target.closest("[data-go=settings]")) return go("settings");
  });

  function newPrep(proc) {
    const dev = proc.steps.find((s) => s.kind === "dev");
    const c = proc.combo;
    return {
      id: proc.id, push: 0, temp: dev?.tempC ?? null, load: 1,
      format: procType(proc) === "print" ? "print" : c?.format || proc.format || "35",
      method: c?.method || db.settings.sheetMethod, size: db.settings.sheetSize,
      tank: procType(proc) === "print" ? (TANKS[db.settings.tray]?.tray ? db.settings.tray : "tray8") : db.settings.tank,
      vol: null, // null = work it out from the tank
      printMethod: "tray", paper: "8x10",
    };
  }

  // Roll-equivalents of film in this run, for chemistry capacity.
  const loadRolls = (pr) => (pr.format === "print" ? pr.load * (PAPER_SIZES[pr.paper]?.eq ?? 1)
    : pr.format === "sheet" ? pr.load * (SHEET_SIZES[pr.size]?.eq ?? 0.25) : reelsOf(pr)[35] + reelsOf(pr)[120]);
  const loadLabel = (pr) => (pr.format === "print"
    ? `${pr.load} × ${PAPER_SIZES[pr.paper]?.label || "8×10"} print${pr.load === 1 ? "" : "s"}`
    : pr.format === "sheet"
    ? `${pr.load} × ${SHEET_SIZES[pr.size]?.label || "4×5"} sheet${pr.load === 1 ? "" : "s"}`
    : (() => {
      const r = reelsOf(pr), n = r[35] + r[120];
      const parts = [r[35] ? `${r[35]} × 35mm` : "", r[120] ? `${r[120]} × 120` : ""].filter(Boolean).join(" + ");
      return `${parts} roll${n === 1 ? "" : "s"}`;
    })());
  const rollsText = (n) => `${round1(n)} roll${round1(n) === 1 ? "" : "s"}`;

  function go(name, extra = {}) {
    view = { name, ...extra };
    render();
    window.scrollTo(0, 0);
  }

  function render() {
    document.body.dataset.view = view.name;
    app.oninput = null;
    app.onchange = null;
    if (view.name !== "tool") clearInterval(tools.clipTick);
    if (view.name !== "run" && typeof swellTo === "function") swellTo(0);
    if (view.name === "home") renderHome();
    else if (view.name === "prep") renderPrep();
    else if (view.name === "edit") renderEdit();
    else if (view.name === "settings") renderSettings();
    else if (view.name === "run") renderRun();
    else if (view.name === "chart") renderChart();
    else if (view.name === "combo") renderCombo();
    else if (view.name === "comboEdit") renderComboEdit();
    else if (view.name === "tools") renderTools();
    else if (view.name === "tool") renderTool();
    else if (view.name === "kits") renderKits();
    else if (view.name === "kit") renderKitInfo();
    else if (view.name === "mix") renderMix();
    else if (view.name === "log") renderLog();
    applySafelight();
  }

  // ---------- home ----------
  // Kits and other reusable chemistry: mixed once, used for many rolls.
  const isBatch = (p) => !!(p.kitId || p.capacity || batchCap(p));
  const daysSince = (iso) => Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86400000));
  const mixedText = (iso) => {
    const d = daysSince(iso);
    const date = new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
    return d === 0 ? "Mixed today" : `Mixed ${date} · ${d} day${d === 1 ? "" : "s"} ago`;
  };
  let homeMix = false; // the "Mix a batch" picker is open
  // "Use within" choices for a mixed batch (days).
  const KEEP_OPTS = [["", "Not set"], [7, "1 week"], [14, "2 weeks"], [21, "3 weeks"], [28, "4 weeks"], [42, "6 weeks"], [56, "8 weeks"], [91, "3 months"], [182, "6 months"]];

  function renderHome() {
    const procCard = (p) => {
      const total = p.steps.reduce((a, s) => a + s.sec, 0);
      const dev = p.steps.find((s) => s.kind === "dev");
      const meta = [dev?.tempC != null ? tFmt(dev.tempC) : "", `${p.steps.length} steps`].filter(Boolean).join(" · ");
      return `
        <button class="card proc" data-open="${p.id}">
          ${stepRing(p.steps, 46, 4)}
          <div class="proc-main">
            <div class="proc-name">${esc(p.name)}</div>
            <div class="proc-kit">${esc(p.kit)}</div>
            <div class="proc-meta">${meta}</div>
          </div>
          <span class="proc-total">${p.steps.some((s) => !s.manual && !(s.sec > 0)) ? "—:—" : fmt(total)}</span>
        </button>`;
    };
    // A mixed batch: how much of it is used, how old it is, and what it needs next.
    const batchCard = (p) => {
      const left = capacityLeft(p);
      const reuse = reuseMult(p, p.rolls), extra = reuseAdd(p, p.rolls);
      const steps = adjustSteps(p, newPrep(p));
      const total = steps.reduce((a, s) => a + s.sec, 0);
      const used = round1(p.rolls), cap = batchCap(p), ex = exhaustion(p);
      const ring = stepRing([], 64, 6, cap ? `<strong class="batch-n">${used}</strong><small>of ${cap}</small>` : `<strong class="batch-n">${used}</strong><small>${isPaper(p) ? "8×10s" : "rolls"}</small>`,
        { progress: cap ? Math.min(1, p.rolls / cap) : 0 });
      const status = !ex ? `<span class="batch-left">${useText(p, p.rolls)} developed</span>`
        : ex.level === "spent" ? `<span class="badge warn">${ICON.warnCircle}Exhausted · mix a new batch</span>`
        : ex.level === "low" ? `<span class="badge warn">${ICON.warnCircle}Nearly exhausted</span> <span class="batch-left">${esc(ex.text.replace(/^Nearly exhausted: /, "").replace(/\. Mix a new batch soon$/, ""))}</span>`
        : `<span class="batch-left">${esc(ex.text)}</span>`;
      const ep = expiry(p);
      const notes = [
        ep && ep.level !== "ok" ? ep.text : "",
        reuse > 1 ? `Developer +${Math.round((reuse - 1) * 100)}% now` : extra ? `Developer +${fmt(extra)} now` : "",
        ...(p.reminders || []).filter(([at]) => p.rolls >= at && (!cap || p.rolls < cap)).map(([, msg]) => msg),
      ].filter(Boolean);
      return `
        <button class="card batch ${ex?.level === "spent" || ep?.level === "spent" ? "spent" : ""}" data-open="${p.id}">
          ${ring}
          <div class="proc-main">
            <div class="proc-name">${esc(p.name)}</div>
            <div class="proc-kit">${esc(p.kitId ? kitName(findKit(p.kitId)) : p.kit)}</div>
            <div class="proc-meta">${mixedText(p.mixedAt)}${isPaper(p) && p.mixedVol ? ` · ${round1(p.mixedVol / 1000)} L per tray` : ""}</div>
            ${ep?.level === "ok" ? `<div class="proc-meta">${esc(ep.text)}</div>` : ""}
            <div class="batch-status">${status}</div>
            ${notes.map((n) => `<div class="check-note">${ICON.warn}<span>${esc(n)}</span></div>`).join("")}
          </div>
          <span class="proc-total">${fmt(total)}</span>
        </button>`;
    };
    const mixed = db.processes.filter((p) => p.mixedAt);
    const rest = db.processes.filter((p) => !p.mixedAt);
    const mixable = rest.filter(isBatch);

    app.innerHTML = `
      <header class="bar">
        <div class="bar-title"><h1>Develop</h1></div>
        <div class="bar-side">${slBtn()}<button class="icon-btn" data-go="settings" aria-label="Settings">${ICON.gear}</button></div>
      </header>
      <div class="section-title">In the darkroom</div>
      <section class="list batches">${mixed.map(batchCard).join("") || `
        <div class="card empty-batch">Nothing mixed up yet. When you mix a kit, add it here to track the rolls through it.</div>`}</section>
      ${mixable.length ? `
      <button class="btn dashed full new-proc" data-mix-open aria-expanded="${homeMix}">${ICON.plus} Mix a batch</button>
      ${homeMix ? `<div class="group mix-pick">${mixable.map((p) => `
        <button class="cell tap" data-mix-proc="${p.id}"><span class="cell-label">${esc(p.name)}<span class="cell-desc">${esc(p.kitId ? kitName(findKit(p.kitId)) : p.kit)}${batchCap(p) ? ` · ${batchCap(p)} ${isPaper(p) ? "8×10s per tray" : "rolls"}` : ""}</span></span>${ICON.chev}</button>`).join("")}
      </div>` : ""}` : ""}

      <div class="section-title">Processes</div>
      <section class="list">${rest.map(procCard).join("") || `<p class="empty">Every process is in the darkroom.</p>`}</section>
      <button class="btn dashed full new-proc" data-new>${ICON.plus} New process</button>
      <p class="fine">Preset times are starting points. Always check the instructions that came with your chemistry.</p>
      ${tabBar()}`;

    app.onchange = null;
    app.onclick = (e) => {
      if (e.target.closest("[data-mix-open]")) { homeMix = !homeMix; return renderHome(); }
      const mp = e.target.closest("[data-mix-proc]");
      if (mp) { homeMix = false; return go("mix", { id: mp.dataset.mixProc, from: "home" }); }
      const open = e.target.closest("[data-open]");
      if (open) {
        prep = newPrep(findProc(open.dataset.open));
        return go("prep");
      }
      if (e.target.closest("[data-new]")) {
        draft = {
          id: uid(), name: "New process", kit: "", tempComp: false, rolls: 0, lastRun: null,
          reuse: { afterRolls: 0, pctPerRoll: 0 },
          steps: [step("Developer", 300, 20, "dev", inv(30, 60, 10)), step("Fixer", 300, 20, "other", inv(30, 60, 10))],
          isNew: true,
        };
        return go("edit");
      }
    };
  }

  // ---------- prep ----------
  function renderPrep() {
    const p = findProc(prep.id);
    if (!p) return go("home");
    // Saved kit-based processes follow the kit, so edits to a kit show up here.
    const kit = p.kitId ? findKit(p.kitId) : null;
    if (kit && !p.custom && p !== db.adhoc) applyKit(p, kit);
    if (!(prep.tempIdx < (p.temps?.length || 0))) prep.tempIdx = 0;
    const steps = withTankMethod(adjustSteps(p, prep), prep);
    const total = steps.reduce((a, s) => a + s.sec, 0);
    const hasDev = p.steps.some((s) => s.kind === "dev");
    const dev = p.steps.find((s) => s.kind === "dev");
    const reuse = reuseMult(p, p.rolls);
    const extra = reuseAdd(p, p.rolls);
    const left = capacityLeft(p);

    const type = procType(p), e6 = type === "e6", print = type === "print", bw = type === "bw";
    if (!pushOptions(p).includes(prep.push)) prep.push = 0;
    const seg = (key, opts, cur) => opts.map(([v, l]) =>
      `<button class="seg-btn ${String(cur) === String(v) ? "on" : ""}" data-${key}="${v}">${l}</button>`).join("");
    const pushBtns = pushOptions(p).map((n) =>
      `<button class="grid-btn ${prep.push === n ? "on" : ""}" data-push="${n}" aria-label="${n === 0 ? "Box speed" : `${n > 0 ? "Push" : "Pull"} ${signed(n)}`}">${n === 0 ? "0" : signed(n).replace("-", "−")}</button>`).join("");

    const rows = steps.map((s, i) => `
      <li class="step-row ${s.kind === "dev" ? "is-dev" : ""}">
        <span class="step-num">${i + 1}</span>
        <div class="step-main">
          <div class="step-name">${esc(s.name)}</div>
          <div class="step-meta">${s.tempC != null ? `${tFmt(s.tempC)}${s.manual ? "" : " · "}` : ""}${s.manual ? "" : esc(agitationLabel(s.agitate))}</div>
          ${s.note ? `<div class="step-note">${esc(s.note)}</div>` : ""}
          ${s.check ? `<div class="check-note">${ICON.warn}<span>Check: ${esc(s.check)}</span></div>` : ""}
        </div>
        <div class="step-time">
          ${s.manual ? `<span>${s.manual} ×</span><span class="was">exchanges</span>` : `
          <span class="${s.sec !== s.baseSec ? "adj" : ""}">${s.sec > 0 ? fmt(s.sec) : "—:—"}</span>
          ${s.sec !== s.baseSec ? `<span class="was">was ${fmt(s.baseSec)} · ${esc(s.notes.join(", "))}</span>` : ""}`}
        </div>
      </li>`).join("");
    // One-line step summary beside the ring: "Dev 3:30 · Stop 0:30 · Rinse 3×…"
    const shortName = (n) => n.replace(/^Developer$/i, "Dev").replace(/^Stabili[sz]er$/i, "Stab").replace(/^First developer$/i, "First dev").replace(/^Colour developer$/i, "Colour dev");
    const stepLine = steps.map((s) => `${esc(shortName(s.name))} ${s.manual ? `${s.manual}×` : s.sec > 0 ? fmt(s.sec) : "—"}`).join(" · ");
    // Templates: times (and the developer dilution) still to enter from your sheets.
    const missing = steps.filter((s) => !s.manual && !(s.sec > 0));
    const noDil = steps.some((s) => s.dil === "");

    const mixer = renderMixer(p);
    prep.open = prep.open || {};
    // B&W and prints mix working solutions every run, so the mixer starts open there.
    const mixFirst = bw || print;
    const mixOpen = prep.open.mix ?? (mixer.warn || mixFirst);
    const vol = prepVolume();
    const tankShort = TANKS[prep.tank]?.short || "Custom";
    const st = p.kitId ? (p.custom ? { label: "Custom", short: "Custom", cls: "std" } : kitStatus(kit)) : null;
    const comboBadge = p === db.adhoc && p.combo && type === "bw"
      ? badge(p.combo.verified ? KIT_STATUS.verified : { label: "Unverified time", short: "Unverified", cls: "warn" }, true) : "";

    const ex = exhaustion(p), ep = expiry(p);
    const notes = [
      missing.length ? `${missing.length} time${missing.length === 1 ? "" : "s"} not entered yet: copy ${missing.length === 1 ? "it" : "them"} from your sheet with Edit` : "",
      noDil ? "Developer dilution not entered yet: type it in the mixer below" : "",
      ep && ep.level !== "ok" ? ep.text : "",
      ex && ex.level !== "ok" ? ex.text : "",
      ...(p.reminders || []).filter(([at]) => p.rolls >= at && (!p.capacity || p.rolls < p.capacity)).map(([, msg]) => msg),
      tankMethod(prep) ? `${tankMethod(prep).name}: ${tankMethod(prep).how}` : "",
      steps.some((s) => s.check) ? `${steps.filter((s) => s.check).length} step${steps.filter((s) => s.check).length === 1 ? "" : "s"} to check against the kit sheet` : "",
    ].filter(Boolean);

    const kitBlock = p.kitId
      ? `${kitPicker(type, p.kitId, "pkit", !!p.custom, false)}`
      : `<span class="kit-name">${esc(p.kit)}</span>`;

    const tempOpts = p.temps?.length > 1 ? `
      <div class="ctl-block">
        <div class="ctl-label">Developer temperature</div>
        <div class="opts">${p.temps.map(([t, sec, label], i) =>
          `<button class="opt ${i === (prep.tempIdx || 0) ? "on" : ""}" data-ktemp="${i}">${tFmt(t)}<small>${esc(label || `Developer ${fmt(sec)}`)}</small></button>`).join("")}</div>
      </div>` : "";
    const tempComp = "";
    const pushBlock = hasDev && !print && pushOptions(p).length > 1 ? `
      <div class="ctl-block">
        <div class="ctl-label">Push / pull${e6 ? " · first developer only" : ""}</div>
        <div class="grid-btns" style="grid-template-columns: repeat(${pushOptions(p).length}, 1fr)">${pushBtns}</div>
      </div>` : "";
    const r = reelsOf(prep);
    const c = p.combo;
    const filmBlock = print ? "" : `
      <div class="ctl-block">
        ${loadControls(prep, "p")}
        ${prep.format !== "sheet" && r[35] && r[120] && c?.t120 && c.t120 !== c.t35 ? `<div class="warn-box mt-s">${ICON.warnCircle}<span>This film's 35mm and 120 times differ (${fmt(c.t35)} and ${fmt(c.t120)}): develop them in separate tanks.</span></div>` : ""}
        ${prep.format === "sheet" ? `
          <p class="fine left">${esc(loadLabel(prep))} · about ${rollsText(loadRolls(prep))} of chemistry</p>
          <div class="seg four mt-s">${seg("psize", Object.entries(SHEET_SIZES).map(([k, v]) => [k, v.label]), prep.size)}</div>
          ${p.combo ? `<div class="seg four mt-s">${seg("pmethod", Object.entries(SHEET_METHODS).map(([k, v]) => [k, v.label]), prep.method)}</div>
            <p class="fine left">${esc(SHEET_METHODS[prep.method].desc)}</p>` : ""}` : ""}
      </div>`;
    const printBlock = print ? `
      <div class="ctl-block">
        <div class="ctl-label">Method</div>
        <div class="opts">
          <button class="opt ${prep.printMethod !== "drum" ? "on" : ""}" data-printmethod="tray">Trays<small class="lock">${ICON.lock}Safelight on</small></button>
          <button class="opt ${prep.printMethod === "drum" ? "on" : ""}" data-printmethod="drum">Rotary drum<small>Light-tight · no safelight</small></button>
        </div>
      </div>
      <div class="ctl-block">
        <div class="ctl-label">Prints in this run</div>
        <div class="seg" style="grid-template-columns: repeat(5, 1fr)">${seg("paper", Object.entries(PAPER_SIZES).map(([k, v]) => [k, v.label]), prep.paper)}</div>
        <div class="row between mt-s">
          <span class="cell-label">${esc(loadLabel(prep))}</span>
          <div class="stepper-box" aria-label="${esc(loadLabel(prep))}">
            <button class="round-btn" data-load="-1" aria-label="Fewer prints">${ICON.minusBold}</button>
            <span class="counter-val">${prep.load}</span>
            <button class="round-btn" data-load="1" aria-label="More prints">${ICON.plusBold}</button>
          </div>
        </div>
        ${prep.paper !== "8x10" ? `<p class="fine left">${esc(loadLabel(prep))} = ${round1(loadRolls(prep))} × 8×10 of chemistry</p>` : ""}
      </div>` : "";

    const mixHtml = `
      <details class="group disclosure" data-disc="mix" ${mixOpen ? "open" : ""}>
        <summary class="cell tap">
          <span class="cell-label">${mixFirst ? (print ? "Mix per tray" : "Mix for this run") : "Pour volumes"}<span class="cell-desc">${esc(TANKS[prep.tank]?.label || "Custom")}${mixFirst ? " · from concentrate" : " · working solution per bath"}</span></span>
          <span class="row gap-s">${mixer.warn ? `<span class="badge warn">${ICON.warnCircle}${esc(mixer.badge || "Check")}</span>` : ""}<span class="cell-value">${round1(vol)} ml</span>${ICON.chev}</span>
        </summary>
        <div class="cell-body">${mixer.html}</div>
      </details>`;

    app.innerHTML = `
      <header class="bar">
        <button class="icon-btn back" data-back aria-label="Back">${ICON.back}</button>
        <div class="bar-title"><h2>${esc(p.name)}</h2></div>
        <div class="bar-side">${slBtn()}<button class="icon-btn" data-edit aria-label="Edit process">${ICON.edit}</button></div>
      </header>

      <section class="summary">
        ${stepRing(steps, 112, 9, `<strong>${missing.length ? "—:—" : fmt(total)}</strong>`)}
        <div class="summary-text">
          ${kitBlock}
          ${st || comboBadge ? `<span>${st ? badge(st, true) : comboBadge}</span>` : ""}
          ${p === db.adhoc && p.combo ? `<span>${esc(p.combo.dev)} ${esc(p.combo.dil)} · EI ${p.combo.ei}</span>` : ""}
          <span class="steps-line">${stepLine}</span>
          ${kit ? `<button class="link-inline" data-kit-dirs>Kit directions ${ICON.chev}</button>` : ""}
        </div>
      </section>

      <details class="group disclosure mt-s" data-disc="steps" ${prep.open.steps ? "open" : ""}>
        <summary class="cell tap"><span class="cell-label">${steps.length} steps<span class="cell-desc">Times, temperatures and agitation</span></span>${ICON.chev}</summary>
        <ol class="timeline">${rows}</ol>
      </details>

      <section class="prep-controls">
        ${printBlock}
        ${tempOpts}
        ${tempComp}
        ${pushBlock}
        ${filmBlock}
        ${mixFirst ? mixHtml : ""}
      </section>

      ${hasDev && isBatch(p) ? `
      <details class="group disclosure" data-disc="chem" ${prep.open.chem ? "open" : ""}>
        <summary class="cell tap">
          <span class="cell-label">${!p.mixedAt ? "Not mixed up" : batchCap(p) ? `Batch ${round1(p.rolls)} of ${batchCap(p)}${print ? " × 8×10" : ""} used` : `${useText(p, p.rolls)} through this batch`}<span class="cell-desc">${p.mixedAt ? mixedText(p.mixedAt) : "Mark it mixed to track it in the darkroom"}${reuse > 1 ? ` · developer +${Math.round((reuse - 1) * 100)}%` : extra ? ` · developer +${fmt(extra)}` : ""}</span></span>
          <span class="row gap-s">${ex?.level === "spent" ? `<span class="badge warn">${ICON.warnCircle}Exhausted</span>` : ex?.level === "low" ? `<span class="badge warn">${ICON.warnCircle}Low</span>` : ""}${ICON.chev}</span>
        </summary>
        <div class="cell-body">
          <div class="row between">
            <span>${useText(p, p.rolls)} through this batch</span>
            <div class="counter">
              <button class="round-btn filled" data-rolls="-1" aria-label="One fewer roll">${ICON.minusBold}</button>
              <button class="round-btn filled" data-rolls="1" aria-label="One more roll">${ICON.plusBold}</button>
            </div>
          </div>
          ${p.mixedAt ? `<label class="row between mt-s"><span>Mixed on</span><input class="time-in" style="width:auto" type="date" data-mixed-date value="${new Date(p.mixedAt).toISOString().slice(0, 10)}" /></label>
          <label class="row between mt-s"><span>Use within<span class="cell-desc">${esc(expiry(p)?.text || "No shelf life set")}</span></span>
            <select class="time-in" style="width:auto" data-keep-days>${KEEP_OPTS.map(([v, l]) => `<option value="${v}" ${String(p.keepDays || "") === String(v) ? "selected" : ""}>${l}</option>`).join("")}</select></label>` : ""}
          ${print ? `<p class="fine left">${p.mixedVol ? `Mixed ${round1(p.mixedVol)} ml per tray. ` : ""}Capacity per litre: ${p.steps.filter((x) => x.capPerL).map((x) => `${esc(x.name.toLowerCase())} ${x.capPerL}`).join(", ")} × 8×10 (typical figures: check your chemistry's sheet, and edit them in the process). The weakest chemical sets the batch: ${batchCap(p) ?? "—"} × 8×10. Smaller prints count by area: a 5×7 is about half an 8×10.</p>`
            : p.capacity ? `<p class="fine left">The kit is rated for ${p.capacity} rolls${left > 0 ? `: ${round1(left)} left` : ""}. Finished runs count automatically.</p>` : ""}
          <div class="row gap mt-s">
            <button class="btn small grow" data-go-mix>Mix a batch…</button>
            <button class="btn small grow" data-fresh>${p.mixedAt ? "Fresh, same volume" : "Mark as mixed today"}</button>
            ${p.mixedAt ? `<button class="btn small grow danger" data-dump>Used up · dumped</button>` : ""}
          </div>
        </div>
      </details>` : ""}
      ${mixFirst ? "" : mixHtml}

      <div class="prep-notes hero">
        ${notes.map((n) => `<div class="check-note">${ICON.warn}<span>${esc(n)}</span></div>`).join("")}
      </div>
      ${p === db.adhoc && p.combo?.note ? `<p class="fine left">${esc(p.combo.note)}</p>` : ""}
      ${p === db.adhoc ? `<button class="link-btn accent" data-keep>Save as a process</button>` : ""}

      <div class="start-wrap">
        ${prep.format !== "print" && prep.format !== "sheet" && !loadRolls(prep)
          ? `<button class="btn primary big" disabled>Add a reel to the tank</button>`
          : missing.length
          ? `<button class="btn primary big" data-edit>${ICON.edit} Enter the missing times</button>`
          : `<button class="btn primary big" data-start>${ICON.play} Start · ${fmt(total)}</button>`}
      </div>`;

    app.onclick = (e) => {
      const t = e.target;
      if (t.closest("[data-back]")) {
        if (p === db.adhoc && p.combo) return go("combo", { id: p.combo.id, format: p.combo.format });
        return go(p === db.adhoc ? (p.from || "home") : "home");
      }
      if (t.closest("[data-edit]")) { draft = clone(p); return go("edit"); }
      const disc = t.closest("summary")?.parentElement;
      if (disc?.dataset.disc) { prep.open[disc.dataset.disc] = !disc.open; return; }
      if (t.closest("[data-keep]")) {
        const kept = { ...clone(p), id: uid() };
        delete kept.combo; delete kept.from;
        db.processes.push(kept);
        db.adhoc = null;
        prep.id = kept.id;
        save();
        toast("Saved to your processes");
        return renderPrep();
      }
      const pb = t.closest("[data-push]");
      if (pb) { prep.push = Number(pb.dataset.push); return renderPrep(); }
      const pp = t.closest("[data-paper]");
      if (pp) { prep.paper = pp.dataset.paper; return renderPrep(); }
      const pm = t.closest("[data-printmethod]");
      if (pm) { prep.printMethod = pm.dataset.printmethod; return renderPrep(); }
      const tc = t.closest("[data-tankchip]");
      if (tc) {
        prep.tank = tc.dataset.tankchip;
        prep.vol = null;
        if (TANKS[prep.tank]?.tray) db.settings.tray = prep.tank; else if (prep.tank !== "custom") db.settings.tank = prep.tank;
        save();
        if (prep.tank === "custom") prep.vol = prepVolume();
        const y = window.scrollY;
        renderPrep();
        return window.scrollTo(0, y);
      }
      const lb = t.closest("[data-load]");
      if (lb) { prep.load = Math.max(1, Math.min(99, prep.load + Number(lb.dataset.load))); prep.vol = null; return renderPrep(); }
      const before = prep.format;
      const fmtChanged = loadClick(prep, "p", t);
      if (fmtChanged) prep.vol = null;
      const fb = fmtChanged && prep.format !== before ? t : null, sb = t.closest("[data-psize]"), mb = t.closest("[data-pmethod]");
      if (fmtChanged && !fb) return renderPrep();
      if (fb || sb || mb) {
        if (sb) prep.size = sb.dataset.psize;
        if (mb) prep.method = mb.dataset.pmethod;
        // A chart process is rebuilt so the time and agitation follow the format and method.
        const c = p === db.adhoc && p.combo && findCombo(p.combo.id);
        if (c && (fb || mb)) {
          const rebuilt = buildProcess(c, prep.format, p.from, prep.method);
          rebuilt.id = p.id;
          db.adhoc = rebuilt;
          save();
        }
        return renderPrep();
      }
      const dp = t.closest("[data-dilpick]");
      if (dp) {
        const [i, v] = dp.dataset.dilpick.split(":");
        const other = comboAtDil(p, v);
        if (p.combo && !other) {
          // The label has no time at this dilution: offer to add one from the user's own source.
          if (!confirm(`The Blazinal label has no ${p.combo.film} time at ${v}.\n\nAdd your own ${v} time (from Ilford's sheet or your own tests)?`)) return;
          const c = findCombo(p.combo.id) || {};
          comboDraft = { id: null, film: p.combo.film, dev: p.combo.dev, dil: v, ei: p.combo.ei, t35: 0, t120: null, tSheet: null, tempC: c.tempC ?? null, agit: c.agit || "", note: "", type: "bw" };
          return go("comboEdit");
        }
        if (p === db.adhoc && p.combo && other && other.id !== p.combo.id) {
          // A chart process switches to that dilution's own time.
          const rebuilt = buildProcess(other, prep.format, p.from, prep.method);
          rebuilt.id = p.id;
          db.adhoc = rebuilt;
        } else p.steps[Number(i)].dil = v;
        save();
        const y = window.scrollY;
        renderPrep();
        return window.scrollTo(0, y);
      }
      if (t.closest("[data-kit-dirs]")) return go("kit", { id: p.kitId, from: "prep" });
      if (t.closest("[data-go-mix]")) return go("mix", { id: p.id, from: "prep" });
      const kt = t.closest("[data-ktemp]");
      if (kt) { prep.tempIdx = Number(kt.dataset.ktemp); return renderPrep(); }
      const tb = t.closest("[data-temp]");
      if (tb) {
        // Half a degree in °C, one degree in °F.
        const d = Math.sign(Number(tb.dataset.temp)) * (db.settings.units === "F" ? 5 / 9 : 0.5);
        prep.temp = Math.round((prep.temp + d) * 1000) / 1000;
        return renderPrep();
      }
      const rb = t.closest("[data-rolls]");
      if (rb) { p.rolls = Math.max(0, p.rolls + Number(rb.dataset.rolls)); save(); return renderPrep(); }
      if (t.closest("[data-fresh]")) {
        p.rolls = 0; p.mixedAt = new Date().toISOString();
        if (print) p.mixedVol = prepVolume();
        save(); toast("Fresh batch in the darkroom"); return renderPrep();
      }
      if (t.closest("[data-dump]")) {
        if (!confirm(`Take the ${p.name} batch out of the darkroom? Its roll count resets.`)) return;
        p.rolls = 0; p.mixedAt = null; save();
        toast("Batch removed from the darkroom");
        return renderPrep();
      }
      if (t.closest("[data-start]")) { unlockAudio(); return startRun(p, steps, prep); }
    };
    app.onchange = (e) => {
      const el = e.target;
      if (el.dataset.pkit != null) {
        const nk = findKit(el.value);
        if (!nk) return;
        if (p === db.adhoc && p.combo) {
          // A chart process: rebuild it from the film with the new kit.
          db.settings.kits[nk.type] = nk.id;
          const rebuilt = buildProcess(findCombo(p.combo.id), prep.format, p.from, prep.method);
          rebuilt.id = p.id;
          db.adhoc = rebuilt;
        } else applyKit(p, nk);
        prep.push = 0; prep.tempIdx = 0;
        save();
        toast(`Using ${kitName(nk)}`);
        return renderPrep();
      }
      if (el.matches("[data-keep-days]")) { p.keepDays = Number(el.value) || null; save(); return renderPrep(); }
      if (el.matches("[data-mixed-date]")) {
        if (el.value) { p.mixedAt = new Date(`${el.value}T12:00:00`).toISOString(); save(); }
        return renderPrep();
      }
      if (el.dataset.mix === "vol") {
        const v = parseFloat(el.value);
        if (v > 0) { prep.vol = v; prep.tank = "custom"; }
      } else if (el.dataset.mixdil != null) {
        const s = p.steps[Number(el.dataset.mixdil)];
        if (!parseDil(el.value)) return toast("Use a dilution like 1+9, 1:9 or stock");
        s.dil = el.value.trim();
        save();
      } else return;
      const y = window.scrollY;
      renderPrep();
      window.scrollTo(0, y);
    };
  }

  // A tank with no figure for the chosen format switches to one that has it.
  const tankFor = (tank, format) => (tank === "custom" || TANKS[tank]?.tray || TANKS[tank]?.ml[format] ? tank
    : format === "print" ? "tray8" : format === "sheet" ? "sp445" : "patersonMR3");

  function prepVolume() {
    if (prep.vol) return prep.vol;
    prep.tank = tankFor(prep.tank, prep.format);
    return loadVolume(prep.tank, prep) ?? 500;
  }

  // Tank (or tray) chips that have a volume figure for this format.
  // Small drawings of each tank, to scale with each other, so the right one is
  // easy to pick out: Paterson tanks are black with a coloured collar under the
  // funnel lid (red on the modern Universal and Multi-Reel 3, white on the older System 4), the SP-445 is a
  // wide, squat sheet tank, and trays are shallow, sized by paper.
  function tankIcon(id) {
    const edge = "#5e4a33", black = "#141210", lid = "#2a2116";
    // Side view of a Paterson tank: a wide black cylinder, a ribbed collar the
    // full width of the tank, and a low flat cap on top of the funnel.
    const paterson = (h, collar) => {
      const top = 52 - h;
      return `<rect x="5" y="${top}" width="30" height="${h}" rx="2.5" fill="${black}" stroke="${edge}" stroke-width="1.3"/>
        <rect x="5" y="${52 - 3}" width="30" height="3" rx="1" fill="#1e1b18"/>
        <rect x="4" y="${top - 6}" width="32" height="7" rx="1.5" fill="${collar}"/>
        ${Array.from({ length: 9 }, (_, i) => `<rect x="${6 + i * 3.4}" y="${top - 5.5}" width="1.1" height="6" fill="rgba(0,0,0,.32)"/>`).join("")}
        <rect x="8" y="${top - 10}" width="24" height="4.5" rx="1.5" fill="#1e1b18" stroke="${edge}" stroke-width="1"/>`;
    };
    const tray = (w) => `<path d="M${20 - w} 38 H${20 + w} L${20 + w - 3} 50 H${20 - w + 3} Z" fill="${lid}" stroke="${edge}" stroke-width="1.4"/>
      <path d="M${20 - w + 2} 43 H${20 + w - 2}" stroke="rgba(255,178,63,.45)" stroke-width="1.2"/>`;
    const art = {
      patersonMR3: paterson(36, "#b3322a"),
      patersonUni: paterson(22, "#b3322a"),
      patersonS4: paterson(22, "#e8e2d6"),
      paterson: paterson(28, "#4a4a4a"),
      sp445: `<rect x="5" y="26" width="30" height="26" rx="3" fill="${black}" stroke="${edge}" stroke-width="1.4"/><rect x="3" y="20" width="34" height="7" rx="2" fill="${lid}" stroke="${edge}" stroke-width="1"/><circle cx="20" cy="17" r="3" fill="${lid}" stroke="${edge}" stroke-width="1"/>${[11, 17, 23, 29].map((x) => `<path d="M${x} 30 V48" stroke="rgba(241,235,227,.12)" stroke-width="1"/>`).join("")}`,
      tray57: tray(10), tray8: tray(13), tray11: tray(16), tray16: tray(19),
      custom: `<path d="M14 10 H26 M15 10 V48 a2 2 0 0 0 2 2 H23 a2 2 0 0 0 2 -2 V10" fill="none" stroke="${edge}" stroke-width="1.4"/><rect x="16" y="30" width="8" height="19" fill="rgba(255,178,63,.3)"/>${[18, 24, 30, 36, 42].map((y) => `<path d="M15 ${y} h4" stroke="${edge}" stroke-width="1"/>`).join("")}`,
    };
    return art[id] ? `<svg class="tank-icon" viewBox="0 0 40 56" aria-hidden="true">${art[id]}</svg>` : "";
  }

  function tankChips(cur, format, attr) {
    const ok = Object.entries(TANKS).filter(([k, t]) => k === "custom" || (format === "print" ? t.tray : t.ml[format]));
    return `<div class="chip-btns">${ok.map(([k, t]) =>
      `<button class="chip-btn tank-chip ${cur === k ? "on" : ""}" data-${attr}="${k}" title="${esc(t.label)}">${tankIcon(k)}<span>${esc(t.short || t.label)}</span></button>`).join("")}</div>`;
  }

  function renderMixer(p) {
    const vol = prepVolume();
    const devName = p.combo?.dev || p.kit || p.name;
    const note = !prep.vol && loadNote(prep.tank, prep);
    let warn = !!note?.warn;
    let badge = note?.warn ? "Check load" : "";
    const warnings = [];
    const rows = p.steps.map((s, i) => ({ s, i })).filter(({ s }) => !isWater(s)).map(({ s, i }) => {
      const colourKit = procType(p) !== "bw" && !s.dil;
      const dil = s.dil === "" ? "" : s.dil || (colourKit ? "working" : "stock");
      const mix = dil === "" ? null : mixAmounts(dil, vol);
      const min = s.kind === "dev" && procType(p) === "bw" ? minConcFor(devName) : null;
      const need = min ? min.ml * loadRolls(prep) : 0;
      const short = min && mix && mix.diluted && mix.conc < need;
      const mismatch = s.kind === "dev" && p.combo && parseDil(dil)?.join() !== parseDil(p.combo.dil)?.join();
      if (short || mismatch || !mix) warn = true;
      if (!mix) badge = dil === "" ? "Dilution needed" : "Check dilution";
      else if ((short || mismatch) && !badge) badge = "Check";
      if (mismatch) warnings.push(`The ${fmt(s.sec)} time is for ${esc(p.combo.dil)}. Changing the mix doesn't change the time: pick the ${esc(dil)} entry in the dev chart, or edit the step.`);
      if (short) warnings.push(`${min.name}: the usual minimum is ${min.ml} ml ${min.stock ? "stock" : "concentrate"} per roll (${round1(need)} ml here). Use more solution or a stronger dilution.`);
      const stockWord = min?.stock ? "stock" : "concentrate";
      return `
        <div class="mix-row">
          <div class="mix-name">${esc(s.name)}</div>
          ${s.kind === "dev" && devDils(p) ? dilPick(p, i, dil, "dilpick") : `<input class="mix-dil" data-mixdil="${i}" value="${esc(dil)}" placeholder="e.g. 1+50" aria-label="${esc(s.name)} dilution" autocapitalize="off" list="dil-list" />`}
          <div class="mix-out">${mix
            ? mix.diluted ? `${mix.conc} + ${mix.water}` : `${round1(vol)}`
            : `<span class="warn-text">${dil === "" ? (s.kind === "dev" && devDils(p) ? "Pick the dilution" : "Enter the dilution") : "1+9, 1:9 or stock"}</span>`}</div>
          <div class="mix-unit">${mix ? (mix.diluted ? `${stockWord} + water ml` : `ml ${colourKit || /working/i.test(dil) ? "working solution" : "undiluted"}`) : ""}</div>
          ${min && mix && mix.diluted && !short ? `<div class="mix-min">Min ${min.ml} ml ${min.stock ? "stock" : "concentrate"} per roll ✓</div>` : ""}
        </div>`;
    }).join("");
    return { warn, html: `
        <div class="ctl-label">${prep.format === "print" ? "Tray" : "Tank"}</div>
        ${tankChips(prep.tank, prep.format, "tankchip")}
        ${tankNoteHtml(note)}
        <div class="mix-head mt">
          <div class="ctl-label">${prep.format === "print" ? "Per tray" : "Per bath"}</div>
          <label class="row gap-s"><input class="time-in" data-mix="vol" value="${round1(vol)}" inputmode="decimal" aria-label="Millilitres per bath" /><span class="sub">ml</span></label>
        </div>
        ${rows ? `<div class="mix-list">${rows}</div>` : ""}
        ${warnings.map((w) => `<div class="warn-box mt-s">${ICON.warnCircle}<span>${w}</span></div>`).join("")}
        <datalist id="dil-list">${["stock", "1+1", "1+2", "1+3", "1+4", "1+7", "1+9", "1+14", "1+19", "1+25", "1+29", "1+31", "1+47", "1+50", "1+63", "1+100", "1+200"].map((v) => `<option value="${v}"></option>`).join("")}</datalist>
        <p class="fine left">${TANKS[prep.tank]?.src ? `${TANKS[prep.tank].src} ` : "This tank's volumes aren't confirmed yet: check the numbers on its base. "}1+9 = 1 part concentrate to 9 parts water.</p>`, badge };
  }

  // ---------- mixing a batch ----------
  // Pick the tank and load, and the app scales the kit's concentrates (or each
  // chemical's dilution) to just that volume, then puts the batch in the darkroom.
  let mixer = null;
  function renderMix() {
    const p = findProc(view.id);
    if (!p) return go("home");
    const kit = p.kitId ? findKit(p.kitId) : null;
    if (kit && !p.custom) applyKit(p, kit);
    const paper = isPaper(p);
    if (!mixer || mixer.id !== p.id) {
      mixer = { id: p.id, format: paper ? "print" : db.settings.format === "sheet" ? "sheet" : db.settings.format, load: 1, whole: false, vol: null,
        use: isBatch(p) ? "batch" : "oneshot", keepDays: p.keepDays || p.keepsDays || "",
        tank: paper ? (TANKS[db.settings.tray]?.tray ? db.settings.tray : "tray8") : db.settings.tank };
    }
    const m = mixer;
    m.tank = tankFor(m.tank, m.format);
    const tankVol = loadVolume(m.tank, m) ?? 500;
    const powder = p.form === "powder";
    if (powder) m.use = "batch";
    const oneShot = m.use === "oneshot";
    const vol = (powder || (m.whole && !oneShot)) && p.makes ? p.makes : m.vol || tankVol;
    const recipe = (p.mix || []).filter((b) => b.parts?.some((x) => x.perL > 0));
    const roundUp = (x) => (db.settings.roundConc ? Math.ceil(x - 1e-9) : round1(x));
    let baths = "";
    if (powder) {
      baths = `<div class="card directions"><p><strong>Powder kit: mix the whole kit.</strong> Dissolve each pouch in the water the kit's directions give, one bath at a time, to make ${round1(p.makes)} ml of each. A powder kit can't be mixed in part.</p>
        ${kit ? `<button class="btn small mt-s" data-kit-dirs>Kit directions</button>` : ""}</div>`;
    } else if (recipe.length) {
      baths = recipe.map((b) => {
        const parts = b.parts.filter((x) => x.perL > 0).map((x) => [x.name, roundUp((x.perL * vol) / 1000)]);
        const water = round1(vol - parts.reduce((a, [, ml]) => a + ml, 0));
        return `
          <div class="card mix-bath">
            <div class="mix-head"><span class="mix-name">${esc(b.name)}</span><span class="cell-value">${round1(vol)} ml</span></div>
            ${water > 0 ? `<div class="mix-line"><span>Water${b.waterNote ? ` <small>${esc(b.waterNote)}</small>` : ""}</span><strong>${water} ml</strong></div>` : ""}
            ${parts.map(([n, ml]) => `<div class="mix-line"><span>${esc(n)}</span><strong>${ml} ml</strong></div>`).join("")}
          </div>`;
      }).join("");
    } else if (p.steps.some((x) => x.dil !== undefined)) {
      // Each chemical's own dilution (type it here if it isn't entered yet).
      baths = p.steps.map((x, i) => ({ x, i })).filter(({ x }) => x.dil !== undefined && !isWater(x)).map(({ x, i }) => {
        const mx = x.dil ? mixAmounts(x.dil, vol) : null;
        return `
          <div class="card mix-bath">
            <div class="mix-head"><span class="mix-name">${esc(x.name)}</span>
              ${x.kind === "dev" && devDils(p) ? dilPick(p, i, x.dil, "mdilpick") : `<label class="row gap-s"><span class="sub">Dilution</span><input class="mix-dil" data-mdil="${i}" value="${esc(x.dil)}" placeholder="e.g. 1+50" autocapitalize="off" aria-label="${esc(x.name)} dilution" /></label>`}</div>
            ${!x.dil ? `<div class="mix-line"><span class="warn-text" style="margin:0">${x.kind === "dev" && devDils(p) ? "Pick the dilution" : "Enter the dilution from your chemistry's sheet"}</span></div>`
              : !mx ? `<div class="mix-line"><span class="warn-text" style="margin:0">Use a dilution like 1+50, 1:9 or stock</span></div>`
              : mx.diluted ? `<div class="mix-line"><span>Water</span><strong>${mx.water} ml</strong></div><div class="mix-line"><span>Concentrate</span><strong>${mx.conc} ml</strong></div>`
              : `<div class="mix-line"><span>Stock solution</span><strong>${round1(vol)} ml</strong></div>`}
          </div>`;
      }).join("");
    }
    const cap = p.capacity && p.makes ? Math.max(1, Math.floor((p.capacity * vol) / p.makes)) : null;
    const paperCap = paper ? (() => { const per = p.steps.filter((x) => x.capPerL > 0).map((x) => x.capPerL); return per.length ? Math.floor((Math.min(...per) * vol) / 1000) : null; })() : null;
    const seg = (key, opts, cur) => opts.map(([v, l]) => `<button class="seg-btn ${String(cur) === String(v) ? "on" : ""}" data-${key}="${v}">${l}</button>`).join("");

    app.innerHTML = `
      <header class="bar">
        <button class="icon-btn back" data-back aria-label="Back">${ICON.back}</button>
        <div class="bar-title"><h2>Mix a batch</h2><p class="sub">${esc(p.name)} · ${esc(kit ? kitName(kit) : p.kit)}</p></div>
      </header>

      ${powder || paper ? "" : `<div class="seg two" style="margin-bottom:14px">
        <button class="seg-btn ${!oneShot ? "on" : ""}" data-muse="batch">Batch to reuse</button>
        <button class="seg-btn ${oneShot ? "on" : ""}" data-muse="oneshot">One shot</button>
      </div>`}
      ${powder ? "" : `<div class="ctl-label">${paper ? "Tray" : "Tank"}</div>
      ${tankChips(m.tank, m.format, "mtank")}`}
      ${paper || powder ? "" : `<div class="mt">${loadControls(m, "m")}</div>`}
      ${tankNoteHtml(!paper && !powder && !m.whole && !m.vol ? loadNote(m.tank, m) : null)}

      ${powder ? "" : `<div class="mix-head mt">
        <div class="ctl-label">${paper ? "Per tray" : "Per bath"}</div>
        <label class="row gap-s"><input class="time-in" data-mvol value="${round1(vol)}" inputmode="decimal" aria-label="Millilitres per bath" /><span class="sub">ml</span></label>
      </div>`}
      ${p.makes && !powder && !oneShot ? `<div class="seg two mt-s">
        <button class="seg-btn ${!m.whole ? "on" : ""}" data-mwhole="0">Just this tank</button>
        <button class="seg-btn ${m.whole ? "on" : ""}" data-mwhole="1">Whole kit · ${round1(p.makes)} ml</button>
      </div>` : ""}

      <div class="section-title">${recipe.length ? "Mix each bath" : "Working solutions"}</div>
      ${baths || `
        <div class="card empty-dirs">
          <p><strong>${esc(kit?.maker || "This kit")}'s mixing ratios aren't in the app yet.</strong></p>
          <p class="sub" style="margin-top:6px">Enter them once from the sheet in your kit (how many ml of each part per litre of working solution) and the app will scale them to any tank.</p>
          ${kit ? `<button class="btn small mt-s" data-edit-mix>Enter mixing ratios</button>` : ""}
        </div>`}
      ${recipe.length ? `<p class="fine left">Water first, then each part in order, stirring between parts. Keep the first developer free of any other chemical. Check every figure against ${esc(kit?.maker || "the maker")}'s sheet.</p>` : ""}
      ${oneShot ? `<p class="check-note">${ICON.warn}<span>One shot: mixed for this tank, used once and poured away. Nothing is added to the darkroom.</span></p>` : `
      <label class="row between mt"><span class="cell-label">Use within<span class="cell-desc">Shelf life once mixed: check the kit's sheet</span></span>
        <select class="time-in" style="width:auto" data-mkeep>${KEEP_OPTS.map(([v, l]) => `<option value="${v}" ${String(m.keepDays || "") === String(v) ? "selected" : ""}>${l}</option>`).join("")}</select></label>`}
      ${cap && !oneShot ? `<p class="check-note">${ICON.warn}<span>This batch is good for about ${cap} roll${cap === 1 ? "" : "s"} (${p.capacity} for the whole kit, scaled to ${round1(vol)} ml).</span></p>` : ""}
      ${paperCap && !oneShot ? `<p class="check-note">${ICON.warn}<span>This tray is good for about ${paperCap} × 8×10 prints.</span></p>` : ""}

      <div class="start-wrap">
        ${!paper && !powder && m.format !== "sheet" && !(reelsOf(m)[35] + reelsOf(m)[120])
          ? `<button class="btn primary big" disabled>Add a reel to the tank</button>`
          : `<button class="btn primary big" data-mixed>${ICON.check} ${oneShot ? "Mixed · start developing" : "Mixed · add to the darkroom"}</button>`}
      </div>`;

    app.onclick = (e) => {
      const t = e.target;
      if (t.closest("[data-back]")) { mixer = null; return view.from === "prep" ? go("prep") : go("home"); }
      const tc = t.closest("[data-mtank]");
      if (tc) { m.tank = tc.dataset.mtank; m.vol = null; m.whole = false; return renderMix(); }
      if (loadClick(m, "m", t)) { m.vol = null; return renderMix(); }
      const wb = t.closest("[data-mwhole]");
      if (wb) { m.whole = wb.dataset.mwhole === "1"; m.vol = null; return renderMix(); }
      const ub = t.closest("[data-muse]");
      if (ub) { m.use = ub.dataset.muse; m.whole = false; return renderMix(); }
      const mdp = t.closest("[data-mdilpick]");
      if (mdp) { const [i, v] = mdp.dataset.mdilpick.split(":"); p.steps[Number(i)].dil = v; save(); return renderMix(); }
      if (t.closest("[data-kit-dirs]")) return go("kit", { id: p.kitId, from: "mix" });
      if (t.closest("[data-edit-mix]")) { draft = { ...clone(kit), isKit: true, returnTo: { name: "mix", id: p.id, from: view.from } }; return go("edit"); }
      if (t.closest("[data-mixed]")) {
        if (oneShot) {
          // Straight to the run screen's prep with this tank and load.
          prep = { ...newPrep(p), tank: m.tank, format: m.format, load: m.load, c35: m.c35, c120: m.c120, vol: m.vol || null, oneShot: true };
          mixer = null;
          return go("prep");
        }
        p.mixedAt = new Date().toISOString();
        p.rolls = 0;
        p.mixedVol = vol;
        p.keepDays = Number(m.keepDays) || null;
        mixer = null;
        save();
        toast(`${p.name}: ${round1(vol)} ml batch in the darkroom`);
        return go("home");
      }
    };
    app.onchange = (e) => {
      if (e.target.matches("[data-mkeep]")) { m.keepDays = e.target.value; return; }
      if (e.target.dataset.mdil != null) {
        const v = e.target.value.trim();
        if (v && !parseDil(v)) { toast("Use a dilution like 1+50, 1:9 or stock"); return renderMix(); }
        p.steps[Number(e.target.dataset.mdil)].dil = v;
        save();
        return renderMix();
      }
      if (!e.target.matches("[data-mvol]")) return;
      const v = parseFloat(e.target.value);
      if (v > 0) { m.vol = v; m.whole = false; }
      renderMix();
    };
  }

  // ---------- editor ----------
  function renderEdit() {
    const d = draft;
    if (d.openStep == null) d.openStep = 0;
    const stepper = (f, val, step, label, unit = "") => `
      <div class="mini-stepper">
        <button class="round-btn" data-adj="${f}:${-step}" aria-label="Less ${label}">${ICON.minusBold}</button>
        <input data-f="${f}" value="${esc(val)}" inputmode="${f === "tempC" ? "decimal" : "numeric"}" aria-label="${label}${unit ? ` (${unit})` : ""}" />
        <button class="round-btn" data-adj="${f}:${step}" aria-label="More ${label}">${ICON.plusBold}</button>
      </div>`;
    const stepCards = d.steps.map((s, i) => {
      const a = s.agitate || none();
      const open = d.openStep === i;
      const meta = [s.tempC != null ? tFmt(s.tempC) : "", s.manual ? "Counted exchanges" : a.mode === "inversion" ? "inversions" : a.mode === "continuous" ? "continuous" : "none"].filter(Boolean).join(" · ");
      return `
      <div data-i="${i}">
        <button class="edit-step ${open ? "open" : ""}" data-open-step aria-expanded="${open}">
          <span class="grip">${ICON.grip}</span>
          <div class="step-main"><div class="step-name">${esc(s.name)}</div><div class="step-meta">${esc(meta)}</div></div>
          <span class="step-time">${s.manual ? `${s.manual} ×` : s.sec > 0 ? fmt(s.sec) : "—:—"}</span>
        </button>
        ${open ? `
        <div class="edit-body">
          ${s.check ? `<div class="check-note">${ICON.warn}<span>Check: ${esc(s.check)}</span><button class="btn small" data-confirm-step>Confirmed</button></div>` : ""}
          <label class="field mt-s"><span>Name</span><input data-f="name" value="${esc(s.name)}" maxlength="40" /></label>
          <div class="grid2">
            <div><div class="ctl-label">Time</div>${stepper("sec", s.sec > 0 ? fmt(s.sec) : "", 15, "time", "m:ss")}</div>
            <div><div class="ctl-label">Temp</div>${stepper("tempC", s.tempC == null ? "" : round1(toU(s.tempC)), db.settings.units === "F" ? 1 : 0.5, "temperature", `°${db.settings.units}`)}</div>
          </div>
          <div class="ctl-label">Agitation</div>
          <div class="seg three">${[["continuous", "Continuous"], ["none", "None"], ["inversion", "Inversions"]].map(([v, l]) =>
            `<button class="seg-btn ${a.mode === v ? "on" : ""}" data-agit="${v}">${l}</button>`).join("")}</div>
          ${a.mode === "inversion" ? `
          <div class="grid3 mt-s">
            <div><div class="ctl-label">First (s)</div>${stepper("initial", a.initial, 5, "first agitation", "s")}</div>
            <div><div class="ctl-label">Every (s)</div>${stepper("every", a.every, 5, "interval", "s")}</div>
            <div><div class="ctl-label">For (s)</div>${stepper("dur", a.dur, 5, "agitation length", "s")}</div>
          </div>` : ""}
          ${procType(d) === "print" ? `<label class="field mt-s"><span>Capacity (8×10 prints per litre)</span><input data-f="capPerL" value="${s.capPerL || ""}" inputmode="numeric" placeholder="not tracked" /></label>` : ""}
          <label class="cell card"><span class="cell-label">Developer step<span class="cell-desc">Push, pull and temperature apply to it</span></span><input type="checkbox" data-f="kind" ${s.kind === "dev" ? "checked" : ""} /></label>
          <div class="edit-actions">
            <button class="link-btn warn" style="width:auto" data-del>${ICON.trash} Delete step</button>
            <span class="grow"></span>
            <button class="icon-btn" data-move="-1" ${i === 0 ? "disabled" : ""} aria-label="Move up">${ICON.up}</button>
            <button class="icon-btn" data-move="1" ${i === d.steps.length - 1 ? "disabled" : ""} aria-label="Move down">${ICON.down}</button>
          </div>
        </div>` : ""}
      </div>`;
    }).join("");

    d.reuse = { afterRolls: 0, pctPerRoll: 0, table: [], ...(d.reuse || {}) };
    d.reuse.table = d.reuse.table || [];
    d.temps = d.temps || [];
    d.push = d.push || {};
    const baseKit = !d.isKit && d.kitId ? findKit(d.kitId) : null;
    const kv = d.isKit && db.kitMeta[d.id]?.verified;
    const pushStops = procType(d) === "e6" ? [-1, 1, 2] : [-2, -1, 1, 2, 3];

    app.innerHTML = `
      <header class="bar">
        <button class="icon-btn back" data-cancel aria-label="Cancel">${ICON.back}</button>
        <div class="bar-title"><h2>${d.isKit ? (d.isNew ? "New kit" : "Edit kit") : d.isNew ? "New process" : `Edit · ${esc(d.name)}`}</h2></div>
        <button class="text-btn" data-save>Done</button>
      </header>

      ${d.isKit ? `
      <section class="card">
        <div class="grid2">
          <label class="field"><span>Maker</span><input data-p="maker" value="${esc(d.maker)}" maxlength="30" placeholder="e.g. Flic Film" /></label>
          <label class="field"><span>Kit name</span><input data-p="name" value="${esc(d.name)}" maxlength="40" placeholder="e.g. C-41 kit" /></label>
        </div>
        <label class="field"><span>Source / notes</span><input data-p="source" value="${esc(d.source || "")}" maxlength="160" placeholder="e.g. Flic Film instruction sheet, 2026" /></label>
        <label class="field"><span>Official instructions link</span><input data-p="url" value="${esc(d.url || "")}" inputmode="url" autocapitalize="off" placeholder="https://" /></label>
        <label class="field check row between"><span>Verified against the maker's sheet</span><input type="checkbox" data-kitver ${kv ? "checked" : ""} /></label>
      </section>` : `
      <section class="card">
        <label class="field"><span>Process name</span><input data-p="name" value="${esc(d.name)}" maxlength="40" /></label>
        <label class="field"><span>Kit / notes</span><input data-p="kit" value="${esc(d.kit)}" maxlength="60" placeholder="e.g. Flic Film C-41 kit · 38 °C" /></label>
        ${baseKit ? `<p class="fine left">Uses the ${esc(kitName(baseKit))}. Saving changes here makes this process custom. To enter the kit's own rules for every process, edit the kit instead.</p>
          <button class="btn small mt-s" data-edit-kit>Edit ${esc(kitName(baseKit))}</button>` : ""}
      </section>`}

      ${d.isKit ? `
      <div class="section-title">Directions</div>
      ${(d.directions = d.directions || []).map((s, i) => `
        <section class="card">
          <div class="row between">
            <input class="dir-title" data-dt="${i}" value="${esc(s.title)}" placeholder="Section, e.g. Processing" maxlength="40" />
            <button class="icon-btn small danger" data-dd="${i}" aria-label="Remove section">${ICON.trash}</button>
          </div>
          <textarea data-dx="${i}" rows="5" placeholder="Paste or type the maker's directions. Blank line = new paragraph, start lines with - for bullets.">${esc(s.text)}</textarea>
        </section>`).join("")}
      <div class="chips pad-b">${["Before you start", "Processing", "Capacity & reuse", "Drying & storage", "Safety"].map((t) =>
        `<button class="chip link" data-dnew="${t}">+ ${t}</button>`).join("")}</div>` : ""}

      ${d.isKit ? `
      <div class="section-title">Mixing (for liquid kits)</div>
      <section class="card">
        <div class="grid2">
          <label class="field"><span>Form</span><select data-p="form"><option value="" ${!d.form ? "selected" : ""}>Not set</option><option value="liquid" ${d.form === "liquid" ? "selected" : ""}>Liquid concentrate</option><option value="powder" ${d.form === "powder" ? "selected" : ""}>Powder</option></select></label>
          <label class="field"><span>Keeps once mixed</span><select data-p="keepsDays">${KEEP_OPTS.map(([v, l]) => `<option value="${v}" ${String(d.keepsDays || "") === String(v) ? "selected" : ""}>${l}</option>`).join("")}</select></label>
        </div>
        <label class="field"><span>The whole kit makes (ml)</span><input data-p="makes" value="${d.makes || ""}" inputmode="numeric" placeholder="e.g. 946 for a quart, 1000 for a litre" /></label>
        <p class="fine left" style="margin-top:-4px">For each bath, enter the ml of each concentrate part per litre of working solution, as on the sheet. The app scales them to whatever you mix and works out the water.</p>
        ${(d.mix = d.mix || []).map((b, i) => `
          <div class="mix-edit">
            <div class="row gap-s">
              <input class="dir-title" data-mb-name="${i}" value="${esc(b.name)}" placeholder="Bath, e.g. First developer" maxlength="40" />
              <button class="icon-btn small danger" data-mb-del="${i}" aria-label="Remove bath">${ICON.trash}</button>
            </div>
            ${(b.parts || []).map((x, j) => `
              <div class="rule-row">
                <label class="field"><span>Part</span><input data-mp-name="${i}:${j}" value="${esc(x.name)}" placeholder="e.g. Part A" maxlength="30" /></label>
                <label class="field"><span>ml per litre</span><input data-mp-ml="${i}:${j}" value="${x.perL || ""}" inputmode="decimal" /></label>
                <button class="icon-btn small danger" data-mp-del="${i}:${j}" aria-label="Remove part">${ICON.trash}</button>
              </div>`).join("")}
            <button class="btn small" data-mp-new="${i}">+ Part</button>
          </div>`).join("")}
        <div class="chips mt-s">
          ${d.steps.filter((x) => !isWater(x) && !(d.mix || []).some((b) => b.name === x.name)).map((x) => `<button class="chip link" data-mb-new="${esc(x.name)}">+ ${esc(x.name)}</button>`).join("")}
          <button class="chip link" data-mb-new="">+ Bath</button>
        </div>
      </section>` : ""}

      <div class="section-title">${d.isKit ? "Kit rules" : "Chemistry rules"}</div>
      <section class="card">
        <label class="field"><span>Capacity (rolls per batch)</span><input data-p="capacity" value="${d.capacity || ""}" inputmode="numeric" placeholder="not set" /></label>
        <div class="label mt">Developer time as the batch is used</div>
        <div class="grid2">
          <label class="field"><span>After roll #</span><input data-p="afterRolls" value="${d.reuse.afterRolls}" inputmode="numeric" /></label>
          <label class="field"><span>Add % per roll</span><input data-p="pctPerRoll" value="${d.reuse.pctPerRoll}" inputmode="decimal" /></label>
        </div>
        ${d.reuse.table.map(([from, add], i) => `
          <div class="rule-row">
            <label class="field"><span>From roll #</span><input data-rt-from="${i}" value="${from}" inputmode="numeric" /></label>
            <label class="field"><span>Add (m:ss)</span><input data-rt-add="${i}" value="${fmt(add)}" inputmode="numeric" /></label>
            <button class="icon-btn small danger" data-rt-del="${i}" aria-label="Remove row">${ICON.trash}</button>
          </div>`).join("")}
        <button class="btn small" data-rt-new>+ Time added from a roll number</button>
        <p class="fine left">Use whichever your sheet gives: a percentage per roll, or a table like "rolls 5–8: +0:15".</p>

        <div class="label mt">Developer temperature options</div>
        ${d.temps.map(([t, s], i) => `
          <div class="rule-row">
            <label class="field"><span>Temp °${db.settings.units}</span><input data-kt-t="${i}" value="${round1(toU(t))}" inputmode="decimal" /></label>
            <label class="field"><span>Developer (m:ss)</span><input data-kt-s="${i}" value="${fmt(s)}" inputmode="numeric" /></label>
            <button class="icon-btn small danger" data-kt-del="${i}" aria-label="Remove row">${ICON.trash}</button>
          </div>`).join("")}
        <button class="btn small" data-kt-new>+ Temperature option</button>
        <p class="fine left">List every time/temperature pair on the sheet, main one first.</p>

        <div class="label mt">Push / pull developer times</div>
        <div class="grid3">${pushStops.map((n) => `
          <label class="field"><span>${n > 0 ? "Push" : "Pull"} ${signed(n)}</span><input data-kp="${n}" value="${d.push[n] ? fmt(d.push[n]) : ""}" inputmode="numeric" placeholder="rule" /></label>`).join("")}</div>
        <p class="fine left">Leave blank to use the general rule of thumb.</p>
      </section>

      <div class="section-title">Steps</div>
      ${stepCards}
      <button class="btn dashed full" data-add>${ICON.plus} Add step</button>

      ${d.isNew ? "" : d.isKit ? `
      <div class="row gap mt">
        <button class="btn ghost grow" data-dup>Duplicate kit</button>
        ${d.builtin ? (db.kits.some((k) => k.id === d.id) ? `<button class="btn ghost grow" data-kit-revert>Revert to built-in</button>` : "")
          : `<button class="btn ghost grow danger" data-remove>Delete kit</button>`}
      </div>` : `
      <div class="row gap mt">
        <button class="btn ghost grow" data-dup>Duplicate</button>
        <button class="btn ghost grow danger" data-remove>Delete</button>
      </div>`}`;

    app.onchange = (e) => {
      const el = e.target;
      if (el.dataset.p) {
        const k = el.dataset.p;
        if (k === "tempComp") d.tempComp = el.checked;
        else if (k === "afterRolls" || k === "pctPerRoll") d.reuse[k] = Math.max(0, Number(el.value) || 0);
        else if (k === "capacity") d.capacity = Math.max(0, Math.round(Number(el.value) || 0)) || null;
        else if (k === "makes") d.makes = Math.max(0, Math.round(Number(el.value) || 0)) || null;
        else if (k === "keepsDays") d.keepsDays = Number(el.value) || null;
        else d[k] = el.value.trim();
        return;
      }
      if (el.matches("[data-kitver]")) { d.verifiedDraft = el.checked; return; }
      if (el.dataset.dt != null) { d.directions[+el.dataset.dt].title = el.value.trim(); return; }
      if (el.dataset.mbName != null) { d.mix[+el.dataset.mbName].name = el.value.trim(); return; }
      const ij = (v) => v.split(":").map(Number);
      if (el.dataset.mpName != null) { const [i, j] = ij(el.dataset.mpName); d.mix[i].parts[j].name = el.value.trim(); return; }
      if (el.dataset.mpMl != null) { const [i, j] = ij(el.dataset.mpMl); const v = parseFloat(el.value); d.mix[i].parts[j].perL = v > 0 ? v : null; el.value = d.mix[i].parts[j].perL || ""; return; }
      if (el.dataset.dx != null) { d.directions[+el.dataset.dx].text = el.value; return; }
      const mt = (v) => { const s = parseTime(v); return Number.isFinite(s) && s > 0 ? s : null; };
      if (el.dataset.rtFrom != null) { d.reuse.table[+el.dataset.rtFrom][0] = Math.max(1, Math.round(Number(el.value) || 1)); return; }
      if (el.dataset.rtAdd != null) { const s = parseTime(el.value); if (Number.isFinite(s)) d.reuse.table[+el.dataset.rtAdd][1] = s; el.value = fmt(d.reuse.table[+el.dataset.rtAdd][1]); return; }
      if (el.dataset.ktT != null) { const v = parseFloat(el.value); if (Number.isFinite(v)) d.temps[+el.dataset.ktT][0] = Math.round(fromU(v) * 100) / 100; return; }
      if (el.dataset.ktS != null) { const s = mt(el.value); if (s) d.temps[+el.dataset.ktS][1] = s; el.value = fmt(d.temps[+el.dataset.ktS][1]); return; }
      if (el.dataset.kp != null) { const s = mt(el.value); if (s) d.push[el.dataset.kp] = s; else delete d.push[el.dataset.kp]; el.value = s ? fmt(s) : ""; return; }
      const card = el.closest("[data-i]");
      if (!card || !el.dataset.f) return;
      const s = d.steps[Number(card.dataset.i)];
      const f = el.dataset.f;
      if (f === "name") s.name = el.value.trim() || "Step";
      else if (f === "sec") {
        const v = parseTime(el.value);
        if (Number.isFinite(v) && v > 0) { s.sec = v; delete s.check; } else toast("Use minutes:seconds, e.g. 3:15");
        el.value = fmt(s.sec);
      } else if (f === "tempC") {
        const v = parseFloat(el.value);
        s.tempC = Number.isFinite(v) ? Math.round(fromU(v) * 100) / 100 : null;
      } else if (f === "kind") s.kind = el.checked ? "dev" : "other";
      else if (f === "capPerL") { const v = Math.round(Number(el.value)); if (v > 0) { s.capPerL = v; s.capSet = true; } else delete s.capPerL; el.value = s.capPerL || ""; }
      else if (f === "mode") {
        s.agitate = el.value === "inversion" ? inv(30, 60, 10) : el.value === "continuous" ? cont() : none();
        renderEdit();
      } else if (["initial", "every", "dur"].includes(f)) {
        s.agitate[f] = Math.max(0, Math.round(Number(el.value) || 0));
        el.value = s.agitate[f];
      }
    };

    app.onclick = (e) => {
      const t = e.target;
      const card = t.closest("[data-i]");
      const i = card ? Number(card.dataset.i) : -1;
      if (t.closest("[data-open-step]")) { document.activeElement?.blur?.(); d.openStep = d.openStep === i ? -1 : i; return renderEdit(); }
      const adj = t.closest("[data-adj]");
      if (adj && i >= 0) {
        const s = d.steps[i], [f, by] = adj.dataset.adj.split(":"), n = Number(by);
        if (f === "sec") { s.sec = Math.max(5, (s.sec || 0) + n); delete s.check; }
        else if (f === "tempC") s.tempC = Math.round(((s.tempC ?? 20) + (db.settings.units === "F" ? n * 5 / 9 : n)) * 100) / 100;
        else s.agitate[f] = Math.max(0, (s.agitate[f] || 0) + n);
        return renderEdit();
      }
      const ag = t.closest("[data-agit]");
      if (ag && i >= 0) {
        const v = ag.dataset.agit, s = d.steps[i];
        s.agitate = v === "inversion" ? inv(30, 60, 10) : v === "continuous" ? cont() : none();
        return renderEdit();
      }
      if (t.closest("[data-cancel]")) { draft = null; return d.isKit ? (d.returnTo ? go(d.returnTo.name, d.returnTo) : go("kits")) : go(findProc(d.id) ? "prep" : "home"); }
      const mbn = t.closest("[data-mb-new]");
      if (mbn) { d.mix.push({ name: mbn.dataset.mbNew, parts: [{ name: "Concentrate", perL: null }] }); return renderEdit(); }
      const mbd = t.closest("[data-mb-del]");
      if (mbd) { d.mix.splice(+mbd.dataset.mbDel, 1); return renderEdit(); }
      const mpn = t.closest("[data-mp-new]");
      if (mpn) { const b = d.mix[+mpn.dataset.mpNew]; b.parts.push({ name: `Part ${String.fromCharCode(65 + b.parts.length)}`, perL: null }); return renderEdit(); }
      const mpd = t.closest("[data-mp-del]");
      if (mpd) { const [i, j] = mpd.dataset.mpDel.split(":").map(Number); d.mix[i].parts.splice(j, 1); return renderEdit(); }
      const dn = t.closest("[data-dnew]");
      if (dn) { d.directions.push({ title: dn.dataset.dnew, text: "" }); return renderEdit(); }
      const dd = t.closest("[data-dd]");
      if (dd) { d.directions.splice(+dd.dataset.dd, 1); return renderEdit(); }
      if (t.closest("[data-rt-new]")) { d.reuse.table.push([(d.reuse.table.at(-1)?.[0] || 0) + 4, 15]); return renderEdit(); }
      const rtd = t.closest("[data-rt-del]");
      if (rtd) { d.reuse.table.splice(+rtd.dataset.rtDel, 1); return renderEdit(); }
      if (t.closest("[data-kt-new]")) { const dev = d.steps.find((s) => s.kind === "dev"); d.temps.push([dev?.tempC ?? 38, dev?.sec ?? 210]); return renderEdit(); }
      const ktd = t.closest("[data-kt-del]");
      if (ktd) { d.temps.splice(+ktd.dataset.ktDel, 1); return renderEdit(); }
      if (t.closest("[data-edit-kit]")) { draft = { ...clone(findKit(d.kitId)), isKit: true }; return go("edit"); }
      if (d.isKit && t.closest("[data-save]")) {
        document.activeElement?.blur?.();
        if (!d.steps.some((s) => s.kind === "dev")) return toast("Mark one step as the developer");
        const { isKit, isNew, verifiedDraft, returnTo, openStep, ...kit } = d;
        kit.maker = kit.maker || "My";
        kit.name = kit.name || "kit";
        if (kit.builtin) kit.edited = true;
        const i2 = db.kits.findIndex((k) => k.id === kit.id);
        if (i2 >= 0) db.kits[i2] = kit; else db.kits.push(kit);
        if (verifiedDraft != null) db.kitMeta[kit.id] = { ...(db.kitMeta[kit.id] || {}), verified: verifiedDraft };
        save();
        draft = null;
        toast("Kit saved");
        return returnTo ? go(returnTo.name, returnTo) : go("kit", { id: kit.id, from: "kits" });
      }
      if (d.isKit && t.closest("[data-kit-revert]")) {
        if (!confirm("Discard your changes to this kit?")) return;
        db.kits = db.kits.filter((k) => k.id !== d.id);
        save();
        draft = null;
        return go("kits");
      }
      if (d.isKit && t.closest("[data-dup]")) {
        const { isKit, isNew, openStep, ...kit } = clone(d);
        Object.assign(kit, { id: "kit-" + uid(), name: `${kit.name} copy`, builtin: false, edited: false, status: "unverified" });
        db.kits.push(kit);
        save();
        draft = { ...clone(kit), isKit: true };
        toast("Kit duplicated");
        return renderEdit();
      }
      if (d.isKit && t.closest("[data-remove]")) {
        if (!confirm(`Delete the ${kitName(d)}?`)) return;
        db.kits = db.kits.filter((k) => k.id !== d.id);
        save();
        draft = null;
        return go("kits");
      }
      if (t.closest("[data-save]")) {
        document.activeElement?.blur?.(); // commit a field being typed in
        if (!d.steps.length) return toast("Add at least one step");
        if (d.kitId && !d.isNew) d.custom = true; // hand-edited: no longer follows the kit
        const { isNew, openStep, ...proc } = d;
        proc.name = proc.name || "Untitled";
        if (db.adhoc?.id === proc.id) db.adhoc = proc; // editing a one-off keeps it one-off
        else {
          const idx = db.processes.findIndex((p) => p.id === proc.id);
          if (idx >= 0) db.processes[idx] = proc; else db.processes.push(proc);
        }
        save();
        draft = null;
        prep = newPrep(proc);
        toast("Saved");
        return go("prep");
      }
      const mv = t.closest("[data-move]");
      if (mv) {
        const j = i + Number(mv.dataset.move);
        [d.steps[i], d.steps[j]] = [d.steps[j], d.steps[i]];
        d.openStep = j;
        return renderEdit();
      }
      if (t.closest("[data-del]")) { d.steps.splice(i, 1); d.openStep = -1; return renderEdit(); }
      if (t.closest("[data-confirm-step]")) { delete d.steps[i].check; return renderEdit(); }
      if (t.closest("[data-add]")) { d.steps.push(step("Wash", 60, null, "other", none())); d.openStep = d.steps.length - 1; return renderEdit(); }
      if (t.closest("[data-dup]")) {
        const copy = { ...clone(d), id: uid(), name: `${d.name} copy`, rolls: 0, lastRun: null };
        delete copy.isNew; delete copy.openStep;
        db.processes.push(copy);
        save();
        toast("Duplicated");
        draft = null;
        return go("home");
      }
      if (t.closest("[data-remove]")) {
        if (!confirm(`Delete “${d.name}”?`)) return;
        db.processes = db.processes.filter((p) => p.id !== d.id);
        if (db.adhoc?.id === d.id) db.adhoc = null;
        save();
        draft = null;
        return go("home");
      }
    };
  }

  // ---------- chemistry kits ----------
  function renderKits() {
    const TYPES = [["c41", "C-41 colour negative"], ["e6", "E-6 slide"]];
    app.innerHTML = `
      <header class="bar">
        <button class="icon-btn back" data-back aria-label="Back">${ICON.back}</button>
        <div class="bar-title"><h2>Chemistry kits</h2></div>
      </header>
      <p class="fine left" style="margin: 0 4px 8px">Each kit holds the maker's steps and rules: capacity, time added as the batch is used, temperature options and push times, entered from the kit's instruction sheet.</p>
      ${TYPES.map(([type, label]) => `
        <div class="section-title">${label}</div>
          ${allKits().filter((k) => k.type === type).map((k) => {
            const used = kitRolls(k);
            return `
            <button class="kit-row" data-kit="${esc(k.id)}">
              <span class="grow"><strong>${esc(kitName(k))}</strong><small>${k.capacity ? `${k.capacity} rolls · ${round1(used)} used` : k.status === "standard" ? "Reference times" : "No capacity set"}${k.edited ? " · edited by you" : ""}</small></span>
              ${badge(kitStatus(k), true)}
            </button>`;
          }).join("")}
        <div class="group">
          <label class="cell"><span class="cell-label">Dev chart uses</span>
            <select data-defkit="${type}">${allKits().filter((k) => k.type === type).map((k) =>
              `<option value="${esc(k.id)}" ${db.settings.kits[type] === k.id ? "selected" : ""}>${esc(kitName(k))}</option>`).join("")}</select>
          </label>
          <button class="cell tap" data-newkit="${type}"><span class="cell-label" style="color: var(--accent-light)">+ New kit</span></button>
        </div>`).join("")}`;

    app.onchange = (e) => {
      const t = e.target.dataset.defkit;
      if (!t) return;
      db.settings.kits[t] = e.target.value;
      save();
      toast(`Dev chart uses ${kitName(findKit(e.target.value))}`);
    };
    app.onclick = (e) => {
      const t = e.target;
      if (t.closest("[data-back]")) return go("settings");
      const kb = t.closest("[data-kit]");
      if (kb) return go("kit", { id: kb.dataset.kit, from: "kits" });
      const nk = t.closest("[data-newkit]");
      if (nk) {
        // Start from the first kit of this type so the step sequence is sensible.
        const tpl = allKits().find((k) => k.type === nk.dataset.newkit);
        draft = { ...clone(tpl), id: "kit-" + uid(), maker: "", name: "", source: "", status: "unverified", builtin: false, edited: false, capacity: null,
          reuse: { afterRolls: 0, pctPerRoll: 0, table: [] }, temps: [], push: {}, isKit: true, isNew: true };
        return go("edit");
      }
    };
  }

  // Plain text with blank-line paragraphs and "- " bullets, safely escaped.
  function richText(text) {
    return String(text || "").trim().split(/\n\s*\n/).map((block) => {
      const lines = block.split("\n");
      return lines.every((l) => /^\s*[-•]\s+/.test(l))
        ? `<ul>${lines.map((l) => `<li>${esc(l.replace(/^\s*[-•]\s+/, ""))}</li>`).join("")}</ul>`
        : `<p>${lines.map(esc).join("<br>")}</p>`;
    }).join("");
  }

  function renderKitInfo() {
    const k = findKit(view.id);
    if (!k) return go("kits");
    const st = kitStatus(k), dirs = (k.directions || []).filter((s) => s.title || s.text);
    const r = k.reuse || {};
    const rules = [
      k.capacity ? ["Capacity", `${k.capacity} rolls per batch`] : null,
      r.pctPerRoll ? ["As the batch is used", `+${r.pctPerRoll}% developer time per roll after roll ${r.afterRolls}`] : null,
      ...(r.table || []).map(([from, add]) => ["As the batch is used", `From roll ${from}: +${fmt(add)}`]),
      ...(k.temps || []).map(([t, s], i) => [i ? "Alternative" : "Developer", `${fmt(s)} at ${tFmt(t)}`]),
      ...Object.entries(k.push || {}).sort((a, b) => a[0] - b[0]).map(([n, s]) => [`${n > 0 ? "Push" : "Pull"} ${signed(Number(n))}`, `Developer ${fmt(s)}`]),
    ].filter(Boolean);
    const used = kitRolls(k);
    const checks = k.steps.filter((s) => s.check);
    app.innerHTML = `
      <header class="bar">
        <button class="icon-btn back" data-back aria-label="Back">${ICON.back}</button>
        <span class="grow"></span>
        <button class="icon-btn" data-edit-kit aria-label="Edit kit">${ICON.edit}</button>
      </header>
      <div class="entry-head">
        <h1>${esc(kitName(k))}</h1>
        <div class="mt-s">${badge(st)}</div>
      </div>
      ${k.capacity ? `
      <section class="kit-batch">
        ${stepRing([], 76, 7, `<strong>${round1(used)}/${k.capacity}</strong>`, { progress: used / k.capacity })}
        <div><div style="color:var(--muted)">Rolls developed in this batch</div><div style="font-weight:500">${round1(Math.max(0, k.capacity - used))} left</div></div>
      </section>` : ""}
      ${k.source ? `<p class="fine left">${esc(k.source)}</p>` : ""}

      <dl class="rules">
        <div><dt>Steps</dt><dd>${esc(k.steps.map((s) => `${s.name.replace(/^Developer$/i, "Dev").replace(/^Stabili[sz]er$/i, "Stab")} ${s.manual ? `${s.manual}×` : fmt(s.sec)}`).join(" · "))}</dd></div>
        ${rules.map(([a, b]) => `<div><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`).join("")}
        ${checks.map((s) => `<div><dt>${esc(s.name)}</dt><dd class="check">Check: ${esc(s.check)}</dd></div>`).join("")}
      </dl>

      <div class="section-title">Directions</div>
      ${dirs.length ? dirs.map((s) => `
        <section class="card directions">
          ${s.title ? `<h3>${esc(s.title)}</h3>` : ""}
          ${richText(s.text)}
        </section>`).join("") : `
        <section class="card directions empty-dirs">
          <p><strong>${esc(k.maker)}'s usage directions haven't been added yet.</strong></p>
          <p>Add them from the sheet that came with your kit (working temperature, processing, capacity, storage, safety) with <em>Edit</em>, and they'll show here and before every run.</p>
        </section>`}

      <div class="section-title">Steps</div>
      <ol class="group timeline">${k.steps.map((s, i) => `
        <li class="step-row ${s.kind === "dev" ? "is-dev" : ""}">
          <span class="step-num">${i + 1}</span>
          <div class="step-main"><div class="step-name">${esc(s.name)}</div><div class="step-meta">${s.manual ? `${s.manual} water exchanges` : `${s.tempC != null ? `${tFmt(s.tempC)} · ` : ""}${esc(agitationLabel(s.agitate))}`}</div>${s.note ? `<div class="step-note">${esc(s.note)}</div>` : ""}${s.check ? `<div class="check-note">${ICON.warn}<span>Check: ${esc(s.check)}</span></div>` : ""}</div>
          <div class="step-time"><span>${s.manual ? `${s.manual} ×` : fmt(s.sec)}</span></div>
        </li>`).join("")}</ol>

      ${k.url ? `<a class="btn big" href="${esc(k.url)}" target="_blank" rel="noopener">${ICON.pdf} ${esc(k.maker)}'s PDF</a>` : ""}`;
    app.onclick = (e) => {
      if (e.target.closest("[data-back]")) return view.from === "prep" && prep ? go("prep") : view.from === "mix" && mixer ? go("mix", { id: mixer.id }) : go("kits");
      if (e.target.closest("[data-edit-kit]")) { draft = { ...clone(k), isKit: true, returnTo: { name: "kit", id: k.id, from: view.from } }; return go("edit"); }
    };
  }

  // ---------- settings ----------
  function renderSettings() {
    const s = db.settings;
    const toggle = (key, title, desc) => `
      <label class="cell">
        <span class="cell-label">${title}${desc ? `<span class="cell-desc">${desc}</span>` : ""}</span>
        <input type="checkbox" data-s="${key}" ${s[key] ? "checked" : ""} />
      </label>`;
    const select = (key, title, opts, desc) => `
      <label class="cell">
        <span class="cell-label">${title}${desc ? `<span class="cell-desc">${desc}</span>` : ""}</span>
        <select data-s="${key}">${opts.map(([v, l]) => `<option value="${v}" ${String(s[key]) === String(v) ? "selected" : ""}>${l}</option>`).join("")}</select>
      </label>`;
    const chainRow = (key, title) => `
      <label class="cell">
        <span class="cell-label">${title}</span>
        <input class="time-in" data-chain="${key}" value="${fmt(s.chain[key])}" inputmode="numeric" aria-label="${title} time" />
      </label>`;
    const sseg = (key, opts) => `<div class="seg ${opts.length === 2 ? "two" : "three"}">${opts.map(([v, l]) =>
      `<button class="seg-btn ${String(s[key]) === String(v) ? "on" : ""}" data-sseg="${key}" data-v="${v}">${l}</button>`).join("")}</div>`;
    app.innerHTML = `
      <header class="bar">
        <button class="icon-btn back" data-back aria-label="Back">${ICON.back}</button>
        <div class="bar-title"><h2>Settings</h2></div>
      </header>
      <div class="row-2" style="margin-bottom:16px">
        ${sseg("units", [["C", "°C"], ["F", "°F"]])}
        ${sseg("format", [["35", "35mm"], ["120", "120"], ["sheet", "Sheet"]])}
      </div>

      <div class="section-title">Cues</div>
      <div class="group">
        ${toggle("sound", "Sound", "Agitation, drain and step-end cues")}
        ${select("soundStyle", "Sound style", Object.entries(SOUND_STYLES).map(([k, v]) => [k, v.label]), "Plays a preview when you change it")}
        ${select("volume", "Volume", [["quiet", "Quiet"], ["medium", "Medium"], ["loud", "Loud"]])}
        ${toggle("vibrate", "Vibration")}
        ${toggle("voice", "Spoken prompts", "“Agitate”, “Drain”, next chemical")}
        ${select("drainWarn", "Drain warning", [[0, "Off"], [5, "5 s before"], [10, "10 s before"], [15, "15 s before"], [20, "20 s before"], [30, "30 s before"]])}
        <button class="cell tap" data-test><span class="cell-label" style="color: var(--accent)">Preview sounds</span></button>
      </div>

      <div class="section-title">Agitation</div>
      <div class="group">
        ${select("pace", "Inversion speed", [[3, "1 per 3 s"], [2.5, "4 per 10 s"], [2, "1 per 2 s"], [1.5, "1 per 1.5 s"], [1, "1 per second"]], "How fast the tank on the timer turns")}
        ${select("paceSound", "Pace sound", [["swell", "Swell with the tank"], ["ticks", "Soft ticks"], ["off", "Off"]], "Rises as the tank turns over, falls as it rights")}
        ${toggle("countIn", "Countdown ticks", "Five ticks in the 5 seconds before each agitation")}
      </div>

      <div class="section-title">Timer</div>
      <div class="group">
        ${toggle("autoAdvance", "Auto-advance", "Start the next step without waiting for a tap")}
        ${toggle("keepAwake", "Keep screen on")}
        ${toggle("safelight", "Safelight mode (red)", "Red-only display. Tray print runs always use it")}
      </div>

      <div class="section-title">Film &amp; chemistry</div>
      <div class="group">
        ${select("sheetMethod", "Sheet method", Object.entries(SHEET_METHODS).map(([k, v]) => [k, v.label]))}
        ${select("sheetSize", "Sheet size", Object.entries(SHEET_SIZES).map(([k, v]) => [k, v.label]))}
        <button class="cell tap" data-go-kits><span class="cell-label">Chemistry kits<span class="cell-desc">Flic Film, Unicolor, Cinestill, standard processes</span></span>${ICON.chev}</button>
        ${select("tank", "Tank", Object.entries(TANKS).map(([k, t]) => [k, t.label]))}
        ${toggle("roundConc", "Round concentrate up", "Whole millilitres instead of exact amounts (e.g. 9 ml, not 8.7 ml). The water makes up the rest")}
      </div>

      <div class="section-title">B&amp;W steps after the developer</div>
      <div class="group">
        ${chainRow("stop", "Stop bath")}
        ${chainRow("fix", "Fixer")}
        ${chainRow("wash", "Wash")}
        ${chainRow("wetting", "Wetting agent")}
      </div>
      <p class="fine left" style="margin: -4px 4px 0">Set a time to 0:00 to leave that step out.</p>

      <div class="section-title">Your data</div>
      <div class="group">
        <button class="cell tap" data-export><span class="cell-label">Export backup<span class="cell-desc">Share or AirDrop to another device</span></span>${ICON.chev}</button>
        <label class="cell tap file-btn"><span class="cell-label">Restore backup</span>${ICON.chev}<input type="file" accept="application/json,.json" data-import-json hidden /></label>
        <label class="cell tap file-btn"><span class="cell-label">Import dev times (CSV)<span class="cell-desc">film, developer, dilution, EI, 35mm, 120, temp °C, notes, sheet</span></span>${ICON.chev}<input type="file" accept=".csv,text/csv,text/plain" data-import-csv hidden /></label>
        <button class="cell tap" data-reset><span class="cell-label">Restore built-in processes</span>${ICON.chev}</button>
      </div>

      <p class="fine">Keep the app open while developing. iOS pauses web apps when the screen locks: the timer catches up when you return, but it can't sound while locked.</p>`;

    app.onchange = async (e) => {
      const el = e.target;
      if (el.dataset.chain) {
        const v = parseTime(el.value);
        if (Number.isFinite(v)) s.chain[el.dataset.chain] = v; else toast("Use minutes:seconds, e.g. 5:00");
        el.value = fmt(s.chain[el.dataset.chain]);
        return save();
      }
      if (el.matches("[data-import-json]") && el.files[0]) {
        try {
          const data = JSON.parse(await el.files[0].text());
          if (!Array.isArray(data.processes)) throw new Error("not a backup");
          if (!confirm("Replace everything in the app with this backup?")) return;
          db = normalize(data);
          save();
          toast("Backup restored");
          return render();
        } catch (_) { return toast("That file isn't a Flic Timer backup"); }
      }
      if (el.matches("[data-import-csv]") && el.files[0]) {
        const added = importCsv(await el.files[0].text());
        save();
        return toast(added ? `Imported ${added} dev time${added === 1 ? "" : "s"}` : "No rows found in that file");
      }
      const k = el.dataset.s;
      if (!k) return;
      s[k] = k === "drainWarn" || k === "pace" ? Number(el.value) : el.tagName === "SELECT" ? el.value : el.checked;
      save();
      if (k === "safelight") render();
      if (k === "soundStyle" || k === "volume" || k === "paceSound") previewSound();
    };
    app.onclick = (e) => {
      if (e.target.closest("[data-back]")) return go("home");
      const sg = e.target.closest("[data-sseg]");
      if (sg) { s[sg.dataset.sseg] = sg.dataset.v; save(); return renderSettings(); }
      if (e.target.closest("[data-go-kits]")) return go("kits");
      if (e.target.closest("[data-test]")) return previewSound();
      if (e.target.closest("[data-export]")) {
        return download(`flic-timer-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(db, null, 2), "application/json");
      }
      if (e.target.closest("[data-reset]")) {
        if (!confirm("Add the built-in presets back? Your own processes are kept.")) return;
        const names = new Set(db.processes.map((p) => p.name));
        const missing = presets().filter((p) => !names.has(p.name));
        db.processes.push(...missing);
        save();
        toast(missing.length ? `Restored ${missing.length} preset${missing.length > 1 ? "s" : ""}` : "Presets already present");
      }
    };
  }

  // On iPhone/iPad this opens the share sheet (AirDrop, Files, Messages);
  // elsewhere it downloads the file.
  async function download(name, text, type) {
    try {
      const file = new File([text], name, { type });
      if (navigator.canShare?.({ files: [file] })) return await navigator.share({ files: [file], title: name });
    } catch (e) {
      if (e?.name === "AbortError") return; // share sheet dismissed
    }
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function csvCells(line) {
    const out = [];
    let cur = "", q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') q = false;
        else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === ",") { out.push(cur.trim()); cur = ""; }
      else cur += ch;
    }
    out.push(cur.trim());
    return out;
  }

  const csvEsc = (v) => (/[",\n]/.test(String(v ?? "")) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? ""));

  // Minutes may be written 7.5 or 7:30.
  const parseMinutes = (s) => (String(s).includes(":") ? parseTime(s) : Math.round(parseFloat(s) * 60));

  function importCsv(text) {
    let added = 0;
    text.split(/\r?\n/).forEach((line) => {
      if (!line.trim()) return;
      const [film, dev, dil, ei, t35, t120, temp, note, sheet] = csvCells(line);
      if (/^film$/i.test(film)) return; // header row
      const sec = parseMinutes(t35);
      if (!film || !dev || !Number.isFinite(sec) || sec <= 0) return;
      const s120 = t120 ? parseMinutes(t120) : NaN;
      const tC = parseFloat(temp);
      db.custom.push({
        id: "u-" + uid(), film, dev, dil: dil || "stock", ei: Number(ei) || 0,
        t35: sec, t120: Number.isFinite(s120) && s120 > 0 ? s120 : null,
        tSheet: sheet && parseMinutes(sheet) > 0 ? parseMinutes(sheet) : null,
        tempC: Number.isFinite(tC) ? tC : 20, agit: "", note: note || "",
        type: comboType(dev), source: "Imported", builtin: false,
      });
      added++;
    });
    return added;
  }

  // ---------- dev chart data ----------
  const BUILTIN = (window.FLIC_DATA && window.FLIC_DATA.combos) || [];
  const TYPE_LABEL = { bw: "B&W", c41: "C-41", e6: "E-6" };
  const SHEET_FILMS = new Set((window.FLIC_DATA && window.FLIC_DATA.sheetFilms) || []);
  const comboType = (dev) => (/^c-?41$/i.test(dev) ? "c41" : /^e-?6$/i.test(dev) ? "e6" : "bw");

  // Built-in rows, with the user's edits replacing them by id, plus the user's own rows.
  function allCombos() {
    const mine = new Map(db.custom.map((c) => [c.id, c]));
    return BUILTIN.filter((b) => !mine.has(b.id)).concat(db.custom);
  }
  const findCombo = (id) => db.custom.find((c) => c.id === id) || BUILTIN.find((c) => c.id === id);
  const metaOf = (id) => db.meta[id] || {};
  function setMeta(id, patch) {
    db.meta[id] = { ...metaOf(id), ...patch };
    save();
  }
  // Sheet time: a listed sheet time wins; otherwise the roll time (120 first),
  // scaled for the sheet method on B&W. Colour processes keep their process time.
  // Colour films follow the chosen kit's developer time; a listed push (e.g. EI 400
  // for a 100 film) keeps its offset from the standard process time.
  const STD_DEV = { c41: 195, e6: 360 };
  const chartKit = (type) => findKit(db.settings.kits?.[type]) || allKits().find((k) => k.type === type);
  function colourSec(c) {
    const kit = chartKit(c.type), dev = kit?.steps.find((s) => s.kind === "dev");
    if (!dev) return c.t35;
    return Math.max(5, dev.sec + (c.t35 - (STD_DEV[c.type] ?? c.t35)));
  }

  function comboSec(c, format, method = db.settings.sheetMethod) {
    if (c.type !== "bw") return colourSec(c);
    if (format === "sheet") {
      if (c.tSheet) return c.tSheet;
      return c.t120 || c.t35;
    }
    return format === "120" && c.t120 ? c.t120 : c.t35;
  }

  function sheetTimeNote(c, method) {
    if (c.tSheet) return "Listed sheet time";
    if (/^blazinal$/i.test(c.dev) && c.builtin) return "The Blazinal label gives one time per film, for every format";
    const from = c.t120 ? "120 time" : "35mm time";
    if (c.type !== "bw") return `Same as ${from}: colour processes keep their process time`;
    if (c.agit === "stand") return `Same as ${from}: stand development`;
    return `No sheet time entered: showing the ${from}. Add the datasheet's sheet time with Edit`;
  }

  // Film brand from the film's name ("Fomapan 100" and "Foma Ortho 400" are both Foma).
  const BRAND_ALIAS = { fomapan: "Foma", agfaphoto: "AgfaPhoto", agfa: "AgfaPhoto" };
  const brandOf = (film) => { const w = String(film).trim().split(/\s+/)[0] || ""; return BRAND_ALIAS[w.toLowerCase()] || w; };
  // Brands in the chart, A–Z, with how many films each has.
  function chartBrands() {
    const films = new Map();
    allCombos().forEach((c) => { const b = brandOf(c.film); if (b) (films.get(b) || films.set(b, new Set()).get(b)).add(c.film); });
    return [...films].map(([b, f]) => [b, f.size]).sort((a, b) => a[0].localeCompare(b[0]));
  }

  // Link out to the Massive Dev Chart's own search for a film (their data stays on their site).
  const BRANDS = /^(ilford|kodak|eastman|fujifilm|fujichrome|fuji|foma|kentmere|cinestill|rollei|lomography|harman|adox|bergger|orwo)\s+/i;
  function mdcUrl(c) {
    const name = c.film.replace(/\(.*?\)/g, "").replace(BRANDS, "").replace(/\b(plus|classic|creative|action|super)\b/gi, "").trim();
    const [a, b] = name.split(/\s+/);
    const key = b && /^\d/.test(b) ? `${a} ${b}` : a;
    const q = new URLSearchParams({ Film: `%${key}%`, Developer: "", mdc: "Search", TempUnits: db.settings.units === "F" ? "F" : "C", TimeUnits: "D" });
    return `https://www.digitaltruth.com/devchart.php?${q}`;
  }

  function buildProcess(c, format, from, method = db.settings.sheetMethod) {
    const sec = comboSec(c, format, method);
    const m = metaOf(c.id);
    const sheet = format === "sheet";
    const base = {
      id: "adhoc-" + uid(), rolls: 0, lastRun: null, from, type: c.type,
      name: `${c.film}`,
      kit: `${c.dev} ${c.dil} · EI ${c.ei}${sheet ? ` · ${SHEET_METHODS[method].label.toLowerCase()}` : ""}`,
      reuse: { afterRolls: 0, pctPerRoll: 0 },
      combo: { id: c.id, film: c.film, dev: c.dev, dil: c.dil, ei: c.ei, format, method, note: c.note, verified: !!m.verified },
    };
    // Tray and rotary sheet development agitate continuously in every bath.
    const continuous = sheet && (method === "tray" || method === "rotary");
    const withMethod = (steps) => steps.map((s) => (continuous && s.agitate.mode === "inversion" ? { ...s, agitate: cont() } : s));
    if (c.type !== "bw") {
      const kit = chartKit(c.type);
      const proc = applyKit({ ...base }, kit);
      proc.steps = withMethod(proc.steps.map((s) => (s.kind === "dev" ? { ...s, sec } : s)));
      proc.kit = `${kitName(kit)} · EI ${c.ei}${sheet ? ` · ${SHEET_METHODS[method].label.toLowerCase()}` : ""}`;
      return proc;
    }
    const ch = db.settings.chain;
    const devAgit = c.agit === "stand" ? inv(30, 1800, 10) : sheet && method === "hangers" ? inv(60, 60, 10) : inv(30, 60, 10);
    const steps = [step("Developer", sec, c.tempC, "dev", devAgit, c.dil || "stock")];
    const mono = /monobath/i.test(c.dev);
    if (!mono && ch.stop) steps.push(step("Stop bath", ch.stop, c.tempC, "other", cont(), DIL.stop));
    if (!mono && ch.fix) steps.push(step("Fixer", ch.fix, c.tempC, "other", inv(30, 60, 10), DIL.fix));
    if (ch.wash) steps.push(step("Wash", ch.wash, c.tempC, "other", none()));
    if (ch.wetting) steps.push(step("Wetting agent", ch.wetting, null, "other", none(), DIL.wetting));
    return { ...base, tempComp: false, steps: c.agit === "stand" ? steps : withMethod(steps) };
  }

  function openProcess(proc) {
    db.adhoc = proc;
    save();
    prep = newPrep(proc);
    go("prep");
  }

  // ---------- dev chart ----------
  function chartResults() {
    const toks = chart.q.toLowerCase().split(/\s+/).filter(Boolean);
    const list = allCombos().filter((c) => {
      const m = metaOf(c.id);
      if (chart.filter === "fav" && !m.fav) return false;
      if (chart.filter === "bw" && c.type !== "bw") return false;
      if (chart.filter === "colour" && c.type === "bw") return false;
      if (chart.filter === "mine" && c.builtin) return false;
      if (chart.brand && brandOf(c.film) !== chart.brand) return false;
      // A sheet-film list (when there is one) narrows the built-in times; without one, all show.
      if (db.settings.format === "sheet" && c.builtin && SHEET_FILMS.size && !SHEET_FILMS.has(c.film)) return false;
      const hay = `${c.film} ${c.dev} ${c.dil} ei${c.ei} ${c.ei} ${TYPE_LABEL[c.type]}`.toLowerCase();
      return toks.every((t) => hay.includes(t));
    });
    list.sort((a, b) => (!!metaOf(b.id).fav - !!metaOf(a.id).fav) || a.film.localeCompare(b.film) ||
      a.dev.localeCompare(b.dev) || a.dil.localeCompare(b.dil, undefined, { numeric: true }) || a.ei - b.ei);
    return list;
  }

  function renderChartResults() {
    const list = chartResults();
    const f = db.settings.format;
    const shown = list.slice(0, 200);
    // Colour tab: the club's colour processes first. Every C-41 film gets the same kit time.
    const kitRows = chart.filter === "colour" ? db.processes.filter((p) => procType(p) !== "bw" && procType(p) !== "print")
      .filter((p) => chart.q.toLowerCase().split(/\s+/).filter(Boolean).every((t) => `${p.name} ${p.kit} ${TYPE_LABEL[procType(p)]}`.toLowerCase().includes(t))).map((p) => {
      const dev = p.steps.find((x) => x.kind === "dev");
      const ready = p.steps.length && p.steps.every((x) => x.sec > 0 || x.manual);
      return `
        <button class="combo-row kit-row" data-open-proc="${esc(p.id)}">
          <div class="combo-main">
            <div class="combo-film">${esc(p.name)}</div>
            <div class="combo-dev">${procType(p) === "c41" ? "Any C-41 film" : "Any E-6 film"} · ${esc(p.kitId ? findKit(p.kitId)?.maker || kitName(findKit(p.kitId)) : p.kit)}</div>
          </div>
          <div class="combo-side"><span class="combo-time">${ready && dev ? fmt(dev.sec) : "—:—"}</span></div>
        </button>`;
    }).join("") : "";
    $("#results").innerHTML = kitRows + (shown.length || kitRows ? shown.map((c) => {
      const m = metaOf(c.id);
      return `
        <button class="combo-row" data-combo="${esc(c.id)}">
          <div class="combo-main">
            <div class="combo-film">${esc(c.film)}</div>
            <div class="combo-dev">${esc(c.dev)} ${esc(c.dil)} · EI ${c.ei}${c.type !== "bw" ? ` · ${TYPE_LABEL[c.type]}` : ""}${c.builtin ? "" : " · mine"}</div>
          </div>
          <div class="combo-side">
            ${m.verified ? `<span class="combo-icon seal" title="Verified" aria-label="Verified">${ICON.seal}</span>` : ""}
            ${m.fav ? `<span class="combo-icon star" aria-label="Favourite">${ICON.starFill}</span>` : ""}
            <span class="combo-time">${fmt(comboSec(c, f))}</span>
          </div>
        </button>`;
    }).join("") : `<p class="empty">${allCombos().length ? "No matches. Try fewer words." : "No dev times yet. Add each film and developer's time from its datasheet with +, or import a CSV with ⋯."}</p>`);
    const kitCount = (kitRows.match(/data-open-proc/g) || []).length;
    $("#count").textContent = chart.filter === "colour" ? `${kitCount} colour kit${kitCount === 1 ? "" : "s"}${list.length ? ` · ${list.length} of my times` : ""}` : f === "sheet"
      ? `${list.length} sheet times · ${SHEET_METHODS[db.settings.sheetMethod].label.toLowerCase()}`
      : `${list.length} of ${allCombos().length} times`;
  }

  function renderChart() {
    const filters = [["all", "All"], ["fav", ICON.starFill], ["bw", "B&amp;W"], ["colour", "Colour"], ["mine", "Mine"]];
    app.innerHTML = `
      <header class="bar">
        <div class="bar-title"><h1>Dev chart</h1><p class="sub" id="count"></p></div>
        <div class="bar-side">
          <button class="icon-btn" data-add-combo aria-label="Add your own time">${ICON.plus}</button>
          <label class="icon-btn file-btn" aria-label="Import dev times (CSV)" title="Import CSV">${ICON.more}<input type="file" accept=".csv,text/csv,text/plain" data-import-csv hidden /></label>
        </div>
      </header>
      <div class="search">
        ${ICON.search}
        <input id="q" type="search" placeholder="Search ${allCombos().length} films and developers" value="${esc(chart.q)}" autocomplete="off" autocapitalize="off" spellcheck="false" />
      </div>
      <div class="filters brands" role="group" aria-label="Film brand" ${chart.filter === "colour" ? "hidden" : ""}>
        <button class="filter ${!chart.brand ? "on" : ""}" data-brand="">All brands</button>
        ${chartBrands().map(([b, n]) => `<button class="filter ${chart.brand === b ? "on" : ""}" data-brand="${esc(b)}">${esc(b)} <small>${n}</small></button>`).join("")}
      </div>
      <div class="filters">
        ${filters.map(([k, l]) => `<button class="filter ${chart.filter === k ? "on" : ""}" data-filter="${k}" ${k === "fav" ? 'aria-label="Favourites"' : ""}>${l}</button>`).join("")}
      </div>
      <div class="seg three chart-fmt">${[["35", "35mm"], ["120", "120"], ["sheet", "Sheet"]].map(([v, l]) =>
        `<button class="seg-btn ${db.settings.format === v ? "on" : ""}" data-format="${v}">${l}</button>`).join("")}</div>
      <div id="results" class="results"></div>
      <p class="fine">Only times you enter are listed: copy them from the film or developer maker's datasheet.</p>
      ${tabBar()}`;
    renderChartResults();

    $("#q").oninput = (e) => { chart.q = e.target.value; renderChartResults(); };
    app.onchange = async (e) => {
      const el = e.target;
      if (!el.matches("[data-import-csv]") || !el.files[0]) return;
      const added = importCsv(await el.files[0].text());
      save();
      toast(added ? `Imported ${added} dev time${added === 1 ? "" : "s"}` : "No rows found in that file");
      return renderChart();
    };
    app.onclick = (e) => {
      const t = e.target;
      const row = t.closest("[data-combo]");
      if (row) return go("combo", { id: row.dataset.combo, format: db.settings.format });
      const fb = t.closest("[data-filter]");
      if (fb) { chart.filter = fb.dataset.filter; if (chart.filter === "colour") chart.brand = ""; return renderChart(); }
      const kp = t.closest("[data-open-proc]");
      if (kp) { prep = newPrep(findProc(kp.dataset.openProc)); return go("prep"); }
      const bb = t.closest("[data-brand]");
      if (bb) { chart.brand = bb.dataset.brand; return renderChart(); }
      const fb2 = t.closest("[data-format]");
      if (fb2) {
        db.settings.format = fb2.dataset.format;
        save();
        return renderChart();
      }
      if (t.closest("[data-add-combo]")) {
        comboDraft = { id: null, film: "", dev: "", dil: "stock", ei: 400, t35: 420, t120: null, tempC: 20, agit: "", note: "", type: "bw" };
        return go("comboEdit");
      }
    };
  }

  function renderCombo() {
    const c = findCombo(view.id);
    if (!c) return go("chart");
    const m = metaOf(c.id);
    const f = view.format || "35";
    const method = db.settings.sheetMethod;

    const siblings = allCombos().filter((x) => x.film === c.film && x.dev === c.dev && x.id !== c.id)
      .sort((a, b) => a.dil.localeCompare(b.dil, undefined, { numeric: true }) || a.ei - b.ei);
    const sheetM = view.format === "sheet" ? SHEET_METHODS[db.settings.sheetMethod] : null;
    const agitText = sheetM && (db.settings.sheetMethod === "tray" || db.settings.sheetMethod === "rotary") && c.agit !== "stand"
      ? "Continuous"
      : c.type !== "bw" ? "Per your kit's instructions" : c.agit === "stand" ? "Stand development"
      : sheetM && db.settings.sheetMethod === "hangers" ? "60 s initial, then lift and drain every minute"
      : "30 s initial, then 10 s every minute";

    const temp = c.tempC != null ? tFmt(c.tempC) : "";
    app.innerHTML = `
      <header class="bar">
        <button class="icon-btn back" data-back aria-label="Back">${ICON.back}</button>
        <span class="grow"></span>
        <button class="icon-btn" data-fav aria-pressed="${!!m.fav}" aria-label="${m.fav ? "Remove from favourites" : "Add to favourites"}" style="${m.fav ? "color: var(--accent)" : ""}">${m.fav ? ICON.starFill : ICON.star}</button>
        <button class="icon-btn" data-edit-combo aria-label="Edit dev time">${ICON.edit}</button>
      </header>
      <div class="entry-head">
        <h1>${esc(c.film)}</h1>
        <p class="sub">${esc(c.dev)} ${esc(c.dil)} · ${f === "sheet" ? "Sheet" : fmtLabel(f)} · ${TYPE_LABEL[c.type]}</p>
      </div>
      <section class="entry-hero">
        <div class="ring" style="width:112px;height:112px">
          <svg viewBox="0 0 112 112" aria-hidden="true"><circle cx="56" cy="56" r="50" stroke="var(--accent)" stroke-width="9"></circle></svg>
          <div class="ring-center"><strong class="combo-big">${fmt(comboSec(c, f))}</strong><small>${esc(temp)}</small></div>
        </div>
        <div>
          <div class="entry-ei">EI ${c.ei}</div>
          ${c.type === "bw" ? badge(m.verified ? KIT_STATUS.verified : { label: "Unverified", cls: "warn" }) : ""}
        </div>
      </section>

      <div class="seg three mt">
        <button class="seg-btn ${f === "35" ? "on" : ""}" data-fmt="35">35mm</button>
        <button class="seg-btn ${f === "120" ? "on" : ""}" data-fmt="120">120</button>
        <button class="seg-btn ${f === "sheet" ? "on" : ""}" data-fmt="sheet">Sheet</button>
      </div>
      ${f === "sheet" ? `
        <div class="seg four mt-s">${Object.entries(SHEET_METHODS).map(([k, v]) =>
          `<button class="seg-btn ${method === k ? "on" : ""}" data-method="${k}">${v.label}</button>`).join("")}</div>
        <p class="fine left">${esc(sheetTimeNote(c, method))}${!SHEET_FILMS.size || SHEET_FILMS.has(c.film) || !c.builtin ? "" : " · not sold in sheet sizes"}</p>` : ""}
      ${c.type !== "bw" ? `<div class="card mt-s">${kitPicker(c.type, chartKit(c.type)?.id, "ckit")}</div>` : ""}

      ${siblings.length ? `
      <div class="section-title">Other dilutions and EIs</div>
      ${siblings.map((x) => `<button class="sib-row" data-combo="${esc(x.id)}"><span><b style="color:var(--text);font-weight:500">${esc(x.dev)} ${esc(x.dil)}</b> · EI ${x.ei}</span><strong>${fmt(comboSec(x, f))}</strong></button>`).join("")}` : ""}

      <div class="group mt">
        <div class="cell"><span class="cell-label">Agitation</span><span class="cell-text">${agitText}</span></div>
        ${c.note ? `<div class="cell"><span class="cell-label">Note</span><span class="cell-text">${esc(c.note)}</span></div>` : ""}
        <div class="cell"><span class="cell-label">Source</span><span class="cell-text">${esc(c.source || (c.builtin ? "Starting point" : "My time"))}${c.edited ? " · edited" : ""}</span></div>
        <label class="cell"><span class="cell-label">Verified<span class="cell-desc">Checked against the datasheet or my own tests</span></span><input type="checkbox" data-meta="verified" ${m.verified ? "checked" : ""} /></label>
      </div>

      <div class="section-title">Notes</div>
      <textarea class="notes-box" data-meta="note" rows="2" placeholder="Results, tweaks, scanner settings…">${esc(m.note || "")}</textarea>

      <a class="out-link" href="${esc(mdcUrl(c))}" target="_blank" rel="noopener">Look up on Massive Dev Chart ${ICON.external}</a>
      <div class="group">
        <button class="cell tap" data-add-for><span class="cell-label">Add a time for this film</span>${ICON.chev}</button>
        ${c.builtin ? "" : c.edited
          ? `<button class="cell tap" data-revert><span class="cell-label">Revert to built-in time</span>${ICON.chev}</button>`
          : `<button class="cell tap" data-del-combo><span class="cell-label danger">Delete this time</span></button>`}
      </div>

      ${!m.verified && c.type === "bw" ? `<p class="fine">Unverified starting point: check the datasheet before developing important film.</p>` : ""}
      <div class="start-wrap">
        <button class="btn primary big" data-develop>${ICON.flaskFill} Develop this · ${fmt(comboSec(c, f))}</button>
      </div>`;

    app.onchange = (e) => {
      if (e.target.dataset.ckit != null) { db.settings.kits[c.type] = e.target.value; save(); return renderCombo(); }
      const k = e.target.dataset.meta;
      if (!k) return;
      setMeta(c.id, { [k]: k === "note" ? e.target.value : e.target.checked });
    };
    app.onclick = (e) => {
      const t = e.target;
      if (t.closest("[data-back]")) return go("chart");
      if (t.closest("[data-fav]")) { setMeta(c.id, { fav: !m.fav }); return renderCombo(); }
      const fb = t.closest("[data-fmt]");
      if (fb) { view.format = fb.dataset.fmt; db.settings.format = view.format; save(); return renderCombo(); }
      const mb = t.closest("[data-method]");
      if (mb) { db.settings.sheetMethod = mb.dataset.method; save(); return renderCombo(); }

      const sib = t.closest("[data-combo]");
      if (sib) return go("combo", { id: sib.dataset.combo, format: view.format });
      if (t.closest("[data-develop]")) {
        document.activeElement?.blur?.();
        return openProcess(buildProcess(c, f, "chart", method));
      }
      if (t.closest("[data-edit-combo]")) { comboDraft = clone(c); return go("comboEdit"); }
      if (t.closest("[data-add-for]")) {
        comboDraft = { id: null, film: c.film, dev: c.dev, dil: c.dil, ei: c.ei, t35: c.t35, t120: c.t120 || null, tSheet: null, tempC: c.tempC, agit: c.agit, note: "", type: c.type };
        return go("comboEdit");
      }
      if (t.closest("[data-del-combo]")) {
        if (!confirm("Delete this dev time?")) return;
        db.custom = db.custom.filter((x) => x.id !== c.id);
        delete db.meta[c.id];
        save();
        return go("chart");
      }
      if (t.closest("[data-revert]")) {
        db.custom = db.custom.filter((x) => x.id !== c.id);
        save();
        toast("Reverted to built-in time");
        return renderCombo();
      }
    };
  }

  function renderComboEdit() {
    const d = comboDraft;
    app.innerHTML = `
      <header class="bar">
        <button class="icon-btn back" data-cancel aria-label="Cancel">${ICON.back}</button>
        <div class="bar-title"><h2>${d.id ? "Edit dev time" : "Add dev time"}</h2></div>
        <button class="text-btn" data-save>Save</button>
      </header>
      <section class="card">
        <label class="field"><span>Film</span><input data-c="film" value="${esc(d.film)}" placeholder="e.g. Ilford HP5 Plus" maxlength="60" /></label>
        <label class="field"><span>Developer</span><input data-c="dev" value="${esc(d.dev)}" placeholder="e.g. Rodinal / R09, or C-41" maxlength="60" /></label>
        <div class="grid2">
          <label class="field"><span>Dilution</span><input data-c="dil" value="${esc(d.dil)}" placeholder="stock, 1+1, 1+50" maxlength="20" /></label>
          <label class="field"><span>EI / ISO</span><input data-c="ei" value="${d.ei || ""}" inputmode="numeric" /></label>
        </div>
        <div class="grid3">
          <label class="field"><span>35mm (m:ss)</span><input data-c="t35" value="${fmt(d.t35)}" inputmode="numeric" /></label>
          <label class="field"><span>120 (m:ss)</span><input data-c="t120" value="${d.t120 ? fmt(d.t120) : ""}" placeholder="same" inputmode="numeric" /></label>
          <label class="field"><span>Sheet (m:ss)</span><input data-c="tSheet" value="${d.tSheet ? fmt(d.tSheet) : ""}" placeholder="auto" inputmode="numeric" /></label>
          <label class="field"><span>Temp °${db.settings.units}</span><input data-c="tempC" value="${d.tempC == null ? "" : round1(toU(d.tempC))}" placeholder="from your sheet" inputmode="decimal" /></label>
        </div>
        <div class="grid2">
          <label class="field"><span>Process</span>
            <select data-c="type">
              ${Object.entries(TYPE_LABEL).map(([k, l]) => `<option value="${k}" ${d.type === k ? "selected" : ""}>${l}</option>`).join("")}
            </select>
          </label>
          <label class="field"><span>Agitation</span>
            <select data-c="agit">
              <option value="" ${d.agit !== "stand" ? "selected" : ""}>Inversions</option>
              <option value="stand" ${d.agit === "stand" ? "selected" : ""}>Stand</option>
            </select>
          </label>
        </div>
        <label class="field"><span>Note</span><input data-c="note" value="${esc(d.note)}" maxlength="120" /></label>
      </section>`;

    app.onchange = (e) => {
      const el = e.target, k = el.dataset.c;
      if (!k) return;
      if (k === "t35" || k === "t120" || k === "tSheet") {
        const v = parseTime(el.value);
        if (k !== "t35" && !el.value.trim()) d[k] = null;
        else if (Number.isFinite(v) && v > 0) d[k] = v;
        else toast("Use minutes:seconds, e.g. 7:30");
        el.value = d[k] ? fmt(d[k]) : "";
      } else if (k === "ei") d.ei = Math.max(0, Math.round(Number(el.value) || 0));
      else if (k === "tempC") { const v = parseFloat(el.value); if (Number.isFinite(v)) d.tempC = Math.round(fromU(v) * 100) / 100; }
      else d[k] = el.value.trim();
      if (k === "dev" && comboType(d.dev) !== "bw") { d.type = comboType(d.dev); renderComboEdit(); }
    };
    app.onclick = (e) => {
      const t = e.target;
      if (t.closest("[data-cancel]")) { comboDraft = null; return d.id ? go("combo", { id: d.id, format: db.settings.format }) : go("chart"); }
      if (t.closest("[data-save]")) {
        document.activeElement?.blur?.();
        if (!d.film || !d.dev) return toast("Film and developer are required");
        if (!(d.t35 > 0)) return toast("Enter the development time");
        const out = { ...d, dil: d.dil || "stock" };
        if (!out.id) Object.assign(out, { id: "u-" + uid(), builtin: false, source: "My time" });
        else if (d.builtin) Object.assign(out, { builtin: false, edited: true });
        const i = db.custom.findIndex((x) => x.id === out.id);
        if (i >= 0) db.custom[i] = out; else db.custom.push(out);
        save();
        comboDraft = null;
        toast("Saved");
        return go("combo", { id: out.id, format: db.settings.format });
      }
    };
  }

  // ---------- tools ----------
  const tools = {
    ratio: "1+9", vol: 290, tank: "patersonMR3",
    recFilm: -1, recP: 1, metered: 30, quick: 300, format: "35", load: 1, c35: 1, c120: 0,
    clip: { start: null, clear: null, mult: 2 }, clipTick: null,
  };

  function reciprocity(film, tm) {
    if (!(tm > 1)) return tm;
    if (film.p) return Math.pow(tm, film.p);
    const tbl = film.table;
    const L = Math.log10;
    let [a, b] = tbl[0][0] >= tm ? [tbl[0], tbl[1]] : [tbl[tbl.length - 2], tbl[tbl.length - 1]];
    for (let i = 0; i < tbl.length - 1; i++) if (tm >= tbl[i][0] && tm <= tbl[i + 1][0]) { a = tbl[i]; b = tbl[i + 1]; }
    if (tm < tbl[0][0]) return tm;
    const k = (L(tm) - L(a[0])) / (L(b[0]) - L(a[0]));
    return Math.pow(10, L(a[1]) + k * (L(b[1]) - L(a[1])));
  }

  const $maybe = (sel) => document.querySelector(sel);
  const films = () => (window.FLIC_DATA && window.FLIC_DATA.reciprocity) || [];
  const recFilm = () => (tools.recFilm === -1 ? { film: "Custom", p: tools.recP } : films()[tools.recFilm]);

  // Live results for whichever tool is open (the other outputs aren't on screen).
  function toolResults() {
    const dil = $maybe("#dilOut");
    if (dil) {
      const mix = mixAmounts(tools.ratio, Number(tools.vol));
      dil.innerHTML = mix
        ? `<div class="result-pair"><div><span class="num">${mix.conc}</span> ml<small>concentrate</small></div><div><span class="num">${mix.water}</span> ml<small>water</small></div></div>`
        : `<p class="warn-text">Enter a dilution like 1+9 and a volume.</p>`;
    }
    const rec = $maybe("#recOut");
    if (rec) {
      const film = recFilm(), tm = Number(tools.metered);
      if (film && tm > 0) {
        const tc = reciprocity(film, tm), stops = Math.log2(tc / tm);
        rec.innerHTML = `<div class="big-result num">${fmtExposure(tc)}</div>
          <p class="center step-meta">${stops > 0.05 ? `+${round1(stops)} stop${stops >= 1.05 ? "s" : ""} of extra exposure` : "No correction needed"}</p>`;
      } else rec.innerHTML = "";
    }
  }

  // Fill the volume from the tank, reel count and format when the tank has a figure.
  function toolVolume() {
    tools.tank = tankFor(tools.tank, tools.format);
    const v = loadVolume(tools.tank, tools);
    if (v) tools.vol = v;
  }

  function fmtExposure(sec) {
    if (sec < 1) return `${round1(sec)} s`;
    if (sec < 60) return `${Math.round(sec)} s`;
    return fmt(sec);
  }

  // ---------- clip test ----------
  // Time how long a scrap of film takes to clear in the fixer; fix for twice that.
  const clipFix = (sec) => Math.max(30, Math.round((sec * (tools.clip.mult || 2)) / 5) * 5);
  function clipElapsed() { return tools.clip.start ? (Date.now() - tools.clip.start) / 1000 : 0; }

  // Each tool: tile icon, name, a live one-line summary, and its screen.
  const TOOLS = {
    mixer: {
      name: "Volume mixer", icon: "beaker",
      big: () => `${round1(tools.vol)} ml`,
      summary: () => { const m = mixAmounts(tools.ratio, tools.vol); return m ? `${esc(tools.ratio)} · ${m.conc} + ${m.water}` : "Dilution & volume"; },
      body: () => `
        <div class="ctl-label">Tank</div>
        ${tankChips(tools.tank, tools.format, "tchip")}
        <div class="mt">${loadControls(tools, "t")}</div>
        ${tankNoteHtml(loadNote(tools.tank, tools))}
        <div class="mt"></div>
        <div class="grid2">
          <label class="field"><span>Dilution</span><input data-t="ratio" value="${esc(tools.ratio)}" placeholder="1+9" autocapitalize="off" /></label>
          <label class="field"><span>Total volume (ml)</span><input data-t="vol" value="${round1(tools.vol)}" inputmode="decimal" /></label>
        </div>
        <div id="dilOut" class="card result-card"></div>
        <p class="fine left">1+9 = 1 part concentrate to 9 parts water. Tank volumes are typical: check your tank's markings.</p>`,
    },
    recip: {
      name: "Reciprocity", icon: "moon",
      big: () => { const f = recFilm(); return f ? fmtExposure(reciprocity(f, Number(tools.metered))) : "—"; },
      summary: () => { const f = recFilm(); return f ? `${Number(tools.metered)} s → ${fmtExposure(reciprocity(f, Number(tools.metered)))}` : "Long exposures"; },
      body: () => `
        <div class="grid2">
          <label class="field"><span>Metered time (s)</span><input data-t="metered" value="${tools.metered}" inputmode="decimal" /></label>
          <label class="field"><span>Exponent p (film datasheet)</span><input data-t="recP" value="${tools.recP}" inputmode="decimal" /></label>
        </div>
        <div id="recOut" class="card result-card"></div>
        <p class="fine left">Corrected time Tc = Tm<sup>p</sup>, with p from your film's datasheet (Ilford lists p for its films). p = 1 means no correction. Bracket long exposures.</p>`,
    },
    quick: {
      name: "Quick timer", icon: "timer",
      big: () => fmt(tools.quick),
      summary: () => "A plain countdown",
      body: () => `
        <div class="card result-card center">
          <input class="time-in huge num" data-t="quick" value="${fmt(tools.quick)}" inputmode="numeric" aria-label="Duration (m:ss)" />
          <div class="chips center-chips">${[30, 60, 120, 300, 600].map((v) => `<button class="chip link" data-qt="${v}">${fmt(v)}</button>`).join("")}</div>
        </div>
        <button class="btn primary big" data-quick>Start</button>`,
    },
    clip: {
      name: "Clip test", icon: "drop",
      big: () => `×${tools.clip.mult || 2}`,
      summary: () => tools.clip.clear ? `Cleared ${fmt(tools.clip.clear)} → fix ${fmt(clipFix(tools.clip.clear))}` : "Fixer strength",
      body: () => {
        const c = tools.clip, fresh = db.settings.clipFresh;
        const tired = c.clear && fresh && c.clear > fresh * 2;
        const el = c.clear ?? clipElapsed();
        return `
        <p class="tool-intro">Drop a scrap of film leader in the fixer. Tap when it turns clear.</p>
        <div class="clip-dial"><div class="dial">
          <svg viewBox="0 0 336 336" aria-hidden="true">
            <circle class="outer-track" cx="168" cy="168" r="162"></circle>
            <circle class="inner-track" cx="168" cy="168" r="134"></circle>
            <circle class="inner-prog" id="clipProg" cx="168" cy="168" r="134" pathLength="100" stroke-dasharray="${((el % 60) / 60 * 100).toFixed(2)} 100"></circle>
          </svg>
          <div class="dial-center"><div class="dial-time" id="clipTime">${fmt(el)}</div><div class="dial-sub">${c.clear ? `Fix for <strong>${fmt(clipFix(c.clear))}</strong>` : c.start ? "and counting" : "Ready"}</div></div>
        </div></div>
        ${fresh ? `<p class="fine">Fresh fixer cleared in ${fmt(fresh)}</p>` : ""}
        ${tired ? `<div class="warn-box">${ICON.warnCircle}<span>Clearing now takes over twice as long as fresh: time to replace the fixer.</span></div>` : ""}
        <div class="ctl-label mt">Fix time multiplier</div>
        <div class="seg three">${[2, 2.5, 3].map((m) => `<button class="seg-btn ${c.mult === m ? "on" : ""}" data-clipmult="${m}">×${m}</button>`).join("")}</div>
        <div class="mt"></div>
        ${!c.start && !c.clear ? `<button class="btn primary huge" data-clip="start">${ICON.play} Start</button>` : ""}
        ${c.start && !c.clear ? `<button class="btn primary huge" data-clip="clear">${ICON.tap} Clear now</button>` : ""}
        ${c.clear ? `
          <div class="group">
            <button class="cell tap" data-clip="use"><span class="cell-label">Use ${fmt(clipFix(c.clear))} as the B&amp;W fixer time</span>${ICON.chev}</button>
            <button class="cell tap" data-clip="fresh"><span class="cell-label">Save as fresh-fixer reference</span>${ICON.chev}</button>
            <button class="cell tap" data-clip="again"><span class="cell-label">Test again</span>${ICON.chev}</button>
          </div>` : ""}`;
      },
    },
  };

  function renderTools() {
    app.innerHTML = `
      <header class="bar">
        <div class="bar-title"><h1>Tools</h1></div>
        <button class="icon-btn" data-go="settings" aria-label="Settings">${ICON.gear}</button>
      </header>
      <div class="tiles">
        ${Object.entries(TOOLS).map(([k, t]) => `
          <button class="tile" data-tool="${k}">
            <span class="tile-icon">${ICON[t.icon]}</span>
            <span class="tile-big">${t.big()}</span>
            <span class="tile-name">${t.name}</span>
            <span class="tile-sum">${t.summary()}</span>
          </button>`).join("")}
      </div>
      ${tabBar()}`;
    app.onclick = (e) => {
      const tile = e.target.closest("[data-tool]");
      if (tile) go("tool", { key: tile.dataset.tool });
    };
  }

  function renderTool() {
    const t = TOOLS[view.key];
    if (!t) return go("tools");
    app.innerHTML = `
      <header class="bar">
        <button class="icon-btn back" data-back aria-label="Back">${ICON.back}</button>
        <div class="bar-title"><h2>${t.name}</h2></div>
      </header>
      <div class="tool-body">${t.body()}</div>`;
    toolResults();
    clearInterval(tools.clipTick);
    if (view.key === "clip" && tools.clip.start && !tools.clip.clear) {
      tools.clipTick = setInterval(() => {
        const el = $maybe("#clipTime"), pr = $maybe("#clipProg");
        if (el) el.textContent = fmt(clipElapsed());
        if (pr) pr.setAttribute("stroke-dasharray", `${((clipElapsed() % 60) / 60 * 100).toFixed(2)} 100`);
      }, 250);
    }

    const setField = (el) => {
      const k = el.dataset.t;
      if (!k) return false;
      if (k === "ratio") tools.ratio = el.value;
      else if (k === "base" || k === "pushBase" || k === "quick") {
        const v = parseTime(el.value);
        if (Number.isFinite(v) && v > 0) tools[k] = v;
      } else if (k === "baseT") { const v = parseFloat(el.value); if (Number.isFinite(v)) { tools.actualT += fromU(v) - tools.baseT; tools.baseT = fromU(v); } }
      else if (k === "recFilm") { tools.recFilm = Number(el.value); renderTool(); return true; }
      else if (k === "tank") { tools.tank = el.value; toolVolume(); renderTool(); return true; }
      else tools[k] = parseFloat(el.value) || 0;
      toolResults();
      return true;
    };
    app.oninput = (e) => { if (e.target.dataset.t !== "recFilm") setField(e.target); };
    app.onchange = (e) => {
      setField(e.target);
      const k = e.target.dataset.t;
      if (k === "base" || k === "pushBase" || k === "quick") e.target.value = fmt(tools[k]);
    };
    app.onclick = (e) => {
      const t0 = e.target;
      if (t0.closest("[data-back]")) { clearInterval(tools.clipTick); return go("tools"); }
      const tch = t0.closest("[data-tchip]");
      if (tch) { tools.tank = tch.dataset.tchip; toolVolume(); return renderTool(); }
      const cm = t0.closest("[data-clipmult]");
      if (cm) { tools.clip.mult = Number(cm.dataset.clipmult); return renderTool(); }
      if (loadClick(tools, "t", t0)) { toolVolume(); return renderTool(); }
      const vb = t0.closest("[data-vol]");
      if (vb) { tools.vol = Number(vb.dataset.vol); $('[data-t="vol"]').value = tools.vol; return toolResults(); }
      const ab = t0.closest("[data-actual]");
      if (ab) { tools.actualT += Number(ab.dataset.actual) * (db.settings.units === "F" ? 5 / 9 : 0.5); return toolResults(); }
      const qb = t0.closest("[data-qt]");
      if (qb) { tools.quick = Number(qb.dataset.qt); $('[data-t="quick"]').value = fmt(tools.quick); return; }
      const cb = t0.closest("[data-clip]");
      if (cb) {
        const c = tools.clip, act = cb.dataset.clip;
        unlockAudio();
        if (act === "start") { c.start = Date.now(); c.clear = null; sfx("count"); }
        else if (act === "clear") { c.clear = Math.max(1, Math.round(clipElapsed())); sfx("tickHi"); }
        else if (act === "again") { c.start = null; c.clear = null; }
        else if (act === "fresh") { db.settings.clipFresh = c.clear; save(); toast("Saved as fresh-fixer reference"); }
        else if (act === "use") { db.settings.chain.fix = clipFix(c.clear); save(); toast(`B&W fixer time set to ${fmt(clipFix(c.clear))}`); }
        return renderTool();
      }
      if (t0.closest("[data-quick]")) {
        document.activeElement?.blur?.();
        unlockAudio();
        const s = { ...step("Timer", tools.quick, null, "other", none()), noPour: true };
        const proc = { id: "adhoc-" + uid(), name: "Quick timer", kit: fmt(tools.quick), rolls: 0, reuse: {}, tempComp: false, steps: [s], from: "tools" };
        db.adhoc = proc;
        save();
        return startRun(proc, adjustSteps(proc, { push: 0 }), {});
      }
    };
  }

  // ---------- log ----------
  function renderLog() {
    const today = new Date().toDateString();
    const rows = db.log.map((l) => {
      const d = new Date(l.at);
      const when = d.toDateString() === today
        ? `Today · ${d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`
        : d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
      const title = [l.film || l.name, l.load || (l.format ? fmtLabel(l.format) : "")].filter(Boolean).join(" · ");
      const meta = [l.film ? l.name.replace(/ colour negative| motion picture film/i, "") : "", l.dev || l.kit, l.ei ? `EI ${l.ei}` : "",
        l.push ? signed(l.push) : l.devSec ? "±0" : "", l.temp != null ? tFmt(l.temp) : ""].filter(Boolean).join(" · ");
      return `
        <article class="card log" data-log="${l.id}">
          <div class="log-head"><span class="log-title">${esc(title)}</span><span class="log-time">${fmt(l.totalSec || l.devSec || 0)}</span></div>
          <div class="log-meta">${esc(meta)}</div>
          <div class="row between"><span class="log-date">${esc(when)}</span><button class="icon-btn small danger" data-del-log aria-label="Delete entry">${ICON.trash}</button></div>
          <textarea class="log-note" data-log-note rows="1" placeholder="Roll, camera, results…">${esc(l.note)}</textarea>
        </article>`;
    }).join("");
    app.innerHTML = `
      <header class="bar">
        <div class="bar-title"><h1>Log</h1></div>
        ${db.log.length ? `<button class="text-btn row gap-s" data-export-log>${ICON.exportIcon} CSV</button>` : ""}
      </header>
      ${rows ? `<div class="grid-wide list">${rows}</div>` : `<p class="empty">Finished developments appear here automatically.</p>`}
      ${tabBar()}`;

    app.oninput = null;
    app.onchange = (e) => {
      if (!e.target.matches("[data-log-note]")) return;
      const entry = db.log.find((l) => l.id === e.target.closest("[data-log]").dataset.log);
      if (entry) { entry.note = e.target.value; save(); }
    };
    app.onclick = (e) => {
      const del = e.target.closest("[data-del-log]");
      if (del) {
        if (!confirm("Delete this log entry?")) return;
        const id = del.closest("[data-log]").dataset.log;
        db.log = db.log.filter((l) => l.id !== id);
        save();
        return renderLog();
      }
      if (e.target.closest("[data-export-log]")) {
        const head = ["date", "process", "film", "developer", "EI", "format", "film load", "dev time", "push", "temp C", "notes"];
        const lines = db.log.map((l) => [l.at, l.name, l.film, l.dev || l.kit, l.ei ?? "", fmtLabel(l.format), l.load || "", l.devSec ? fmt(l.devSec) : "", l.push, l.temp ?? "", l.note].map(csvEsc).join(","));
        download("flic-timer-log.csv", [head.join(","), ...lines].join("\n"), "text/csv");
      }
    };
  }

  // ---------- run ----------
  function startRun(proc, steps, opts = {}) {
    run = {
      procId: proc.id, name: proc.name, kit: proc.kit, rollsBefore: proc.rolls,
      push: opts.push || 0, temp: opts.temp ?? null, combo: proc.combo || null, type: procType(proc),
      format: opts.format || "", load: opts.load ? loadLabel(opts) : "", loadRolls: opts.load ? loadRolls(opts) : 1,
      steps: steps.map((s) => {
        // A light-tight rotary drum turns all the time; trays are rocked all the time.
        const drum = procType(proc) === "print" && opts.printMethod === "drum";
        const st = drum && !s.manual ? { ...s, agitate: cont() } : s;
        return { ...st, windows: agitationWindows(st) };
      }),
      idx: 0, state: "ready", endAt: 0, remaining: steps[0].sec * 1000, fired: new Set(),
      loop: null, lastBetweenChime: 0,
      // Paper in trays always runs under the safelight; a drum is light-tight.
      forceSafe: procType(proc) === "print" ? opts.printMethod !== "drum" : null,
      drum: procType(proc) === "print" && opts.printMethod === "drum",
      vol: opts.vol || (opts.tank ? autoVolume(tankFor(opts.tank, opts.format), opts.format, opts.load) : null),
      tankName: TANKS[opts.tank]?.short || "",
      pace: tankMethod(opts)?.pace || null, // seconds per inversion, when the tank's maker sets it
      oneShot: !!opts.oneShot, // fresh chemistry poured away after: no batch counting
    };
    requestWake();
    go("run");
    run.loop = setInterval(tick, 100);
  }

  function startStep() {
    const s = run.steps[run.idx];
    if (s.manual) { run.state = "manual"; run.count = 0; say(s.note || s.name); return tick(); }
    run.state = "running";
    run.remaining = s.sec * 1000;
    run.endAt = Date.now() + run.remaining;
    run.fired = new Set();
    say(s.name);
    tick();
  }

  function stepCues(s) {
    const cues = [];
    s.windows.forEach(([a, b], i) => {
      cues.push({ t: a, type: "agitate", key: `a${i}` });
      if (s.agitate.mode !== "continuous" && b < s.sec) cues.push({ t: b, type: "rest", key: `r${i}` });
    });
    const dw = db.settings.drainWarn;
    if (dw && s.sec > dw * 2) cues.push({ t: s.sec - dw, type: "drain", key: "drain" });
    return cues.sort((x, y) => x.t - y.t);
  }

  function tick() {
    if (!run) return;
    const now = Date.now();
    if (run.state === "running") {
      run.remaining = run.endAt - now;
      const s = run.steps[run.idx];
      const elapsed = s.sec - run.remaining / 1000;
      // Fire due cues; if several are overdue (page was asleep) only sound the latest.
      const due = stepCues(s).filter((c) => c.t <= elapsed && !run.fired.has(c.key));
      due.forEach((c) => run.fired.add(c.key));
      const last = due[due.length - 1];
      if (last && elapsed - last.t < 2) CUES[last.type](s);

      if (run.remaining <= 0) {
        if (run.idx >= run.steps.length - 1) return finishRun();
        run.idx++;
        run.remaining = run.steps[run.idx].sec * 1000;
        if (db.settings.autoAdvance) {
          CUES.stepDone();
          startStep();
        } else {
          run.state = "between";
          run.lastBetweenChime = now;
          CUES.stepDone();
          say(`Pour ${run.steps[run.idx].name}`);
        }
      }
    } else if (run.state === "between" && now - run.lastBetweenChime > 30000) {
      run.lastBetweenChime = now;
      sfx("reminder");
    }
    updateRun();
  }

  // Leave the current step (timed or counted) for the next one, or finish.
  function completeStep() {
    if (run.idx >= run.steps.length - 1) return finishRun();
    run.idx++;
    run.remaining = run.steps[run.idx].sec * 1000;
    CUES.stepDone();
    if (db.settings.autoAdvance && !run.steps[run.idx].manual) return startStep();
    run.state = "between";
    run.lastBetweenChime = Date.now();
    say(`Pour ${run.steps[run.idx].name}`);
    updateRun();
  }

  function finishRun() {
    const p = findProc(run.procId);
    if (p && !run.oneShot) {
      p.rolls = round1(p.rolls + run.loadRolls);
      p.lastRun = new Date().toISOString();
      // Developing with a kit means it's mixed up: it shows in the darkroom from now on.
      if (!p.mixedAt && isBatch(p)) {
        p.mixedAt = p.lastRun;
        if (isPaper(p)) p.mixedVol = run.vol || TANKS[db.settings.tray]?.tray || 1000;
      }
      save();
    }
    const dev = run.steps.find((s) => s.kind === "dev");
    run.logId = uid();
    db.log.unshift({
      id: run.logId, at: new Date().toISOString(), name: run.name, kit: run.kit || "",
      film: run.combo?.film || "", dev: run.combo ? `${run.combo.dev} ${run.combo.dil}` : "",
      ei: run.combo?.ei || null, format: run.format || run.combo?.format || "", load: run.load,
      push: run.push, temp: dev && run.temp != null ? run.temp : null,
      devSec: dev ? dev.sec : null, totalSec: run.steps.reduce((a, x) => a + x.sec, 0), note: "",
    });
    save();
    run.state = "done";
    run.remaining = 0;
    CUES.finished();
    releaseWake();
    clearInterval(run.loop);
    updateRun();
  }

  // ---------- agitation pace animation ----------
  // The tank turns over and back once per inversion (`pace` seconds), driven by
  // the run clock so it stays in step with the agitation windows and the pace
  // swell. The curves follow the design's keyframes: over to 180° by 36 %, hold,
  // back by 86 %, hold; the liquid counter-rotates with a little lag and
  // overshoot so its surface stays level and sloshes.
  function bezier(x1, y1, x2, y2) {
    const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
    const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    const X = (t) => ((ax * t + bx) * t + cx) * t, Y = (t) => ((ay * t + by) * t + cy) * t;
    return (x) => {
      let lo = 0, hi = 1, t = x;
      for (let i = 0; i < 24; i++) { const v = X(t); if (Math.abs(v - x) < 1e-5) break; if (v < x) lo = t; else hi = t; t = (lo + hi) / 2; }
      return Y(t);
    };
  }
  const TANK_EASE = bezier(0.62, 0, 0.38, 1);
  const TANK_KEYS = [[0, 0], [0.36, 180], [0.5, 180], [0.86, 0], [1, 0]];
  const LEVEL_KEYS = [[0, 0], [0.3, -158], [0.4, -190], [0.46, -178], [0.5, -180], [0.8, -22], [0.9, 9], [0.96, -2], [1, 0]];
  function keyframe(keys, f) {
    for (let i = 0; i < keys.length - 1; i++) {
      const [a, va] = keys[i], [b, vb] = keys[i + 1];
      if (f >= a && f <= b) return va + (vb - va) * TANK_EASE(b > a ? (f - a) / (b - a) : 0);
    }
    return 0;
  }

  // Paterson-style tank, cut away to show the chemistry (viewBox 0 0 60 116,
  // rotating about the body centre 30,58).
  function tankSvg(id = "r") {
    const ribs = Array.from({ length: 11 }, (_, i) => `<rect x="${8.5 + i * 4.2}" y="17.5" width="1.4" height="9" rx="0.7" fill="#1c1610"/>`).join("");
    return `<svg class="tank-svg" id="${id}Tank" viewBox="0 0 60 116" aria-hidden="true">
      <defs><clipPath id="${id}TankIn"><rect x="12.5" y="29" width="35" height="58" rx="3"/></clipPath></defs>
      <g id="${id}TankBody" transform="rotate(0 30 58)">
        <rect x="9" y="26" width="42" height="64" rx="5" fill="rgba(74,58,40,.35)"/>
        <g clip-path="url(#${id}TankIn)"><g id="${id}TankLevel" transform="rotate(0 30 58)"><g class="bob">
          <path d="M-40 38 Q-25 36.6 -10 38 T20 38 T50 38 T80 38 T100 38 V160 H-40 Z" fill="#6a4a1c"/>
          <path d="M-40 38 Q-25 36.6 -10 38 T20 38 T50 38 T80 38 T100 38" fill="none" stroke="#ffc56b" stroke-width="1"/>
        </g></g></g>
        <rect x="9" y="26" width="42" height="64" rx="5" fill="none" stroke="#5e4a33" stroke-width="1.6"/>
        <rect x="14" y="30" width="3" height="56" rx="1.5" fill="rgba(241,235,227,.06)"/>
        <rect x="7" y="86" width="46" height="8" rx="2.5" fill="#2a2116"/>
        <rect x="5" y="15" width="50" height="13" rx="3.5" fill="#2a2116"/>
        ${ribs}
        <path d="M17 15 L20 7 H40 L43 15 Z" fill="#2a2116"/>
        <rect x="21.5" y="2" width="17" height="7" rx="2.5" fill="#ffb23f"/>
      </g></svg>`;
  }

  // Side-on developing tray with a print in it (viewBox 0 0 120 60).
  function traySvg(id = "r", on = false) {
    return `<svg class="tray-svg ${on ? "on" : ""}" id="${id}Tray" viewBox="0 0 120 60" aria-hidden="true">
      <defs><clipPath id="${id}TrayIn"><path d="M10 18 H110 L104 46 Q103 50 99 50 H21 Q17 50 16 46 Z"/></clipPath></defs>
      <g class="rock">
        <path d="M6 16 H114 L107 48 Q106 54 100 54 H20 Q14 54 13 48 Z" fill="#2a2116" stroke="#5e4a33" stroke-width="1.6"/>
        <g clip-path="url(#${id}TrayIn)">
          <rect x="26" y="38" width="68" height="10" rx="1" fill="#4a3a28"/>
          <g class="rock-level">
            <path d="M-20 32 Q10 30.5 40 32 T100 32 T160 32 V90 H-20 Z" fill="rgba(255,178,63,.28)"/>
            <path d="M-20 32 Q10 30.5 40 32 T100 32 T160 32" fill="none" stroke="#ffc56b" stroke-width="1.2"/>
          </g>
        </g>
      </g></svg>`;
  }

  function startTankAnim() {
    cancelAnimationFrame(run.anim);
    const frame = () => {
      if (!run || view.name !== "run") return;
      animateTank();
      run.anim = requestAnimationFrame(frame);
    };
    run.anim = requestAnimationFrame(frame);
  }

  function animateTank() {
    const s = run.steps[run.idx];
    let angle = 0, level = 0, active = false, swellLevel = 0;
    if (run.state === "running") {
      const elapsed = s.sec - (run.endAt - Date.now()) / 1000;
      const w = s.windows.find(([a, b]) => elapsed >= a && elapsed < b);
      const dw = db.settings.drainWarn, draining = dw && s.sec > dw * 2 && elapsed >= s.sec - dw;
      if (w && s.agitate.mode === "continuous" && !draining) {
        active = true;
        // On its side, rolling like a rotary processor (or a rocked tray).
        angle = 90; level = -90;
        swellLevel = 0.35 + 0.15 * Math.sin((elapsed / 3) * 2 * Math.PI);
      } else if (w && !draining) {
        active = true;
        const period = run.pace || db.settings.pace;
        const local = elapsed - w[0];
        const f = (local % period) / period;
        angle = keyframe(TANK_KEYS, f);
        level = keyframe(LEVEL_KEYS, f);
        swellLevel = angle / 180;
        // Tick at each end of the turn (fully inverted, back upright).
        const half = Math.floor(local / (period / 2));
        const key = `${w[0]}:${half}`;
        if (half > 0 && run.lastTick !== key && local % (period / 2) < 0.25) { run.lastTick = key; paceTick(half % 2); }
      } else if (db.settings.countIn && s.agitate.mode === "inversion") {
        // Five ticks counting down to each agitation after the first (the last one higher).
        const next = s.windows.find(([a]) => a > elapsed && a > 0);
        if (next) {
          const left = Math.ceil(next[0] - elapsed);
          const key = `pre${next[0]}:${left}`;
          if (left <= 5 && left >= 1 && !run.fired.has(key)) { run.fired.add(key); sfx(left === 1 ? "tickHi" : "tickLo"); }
        }
      }
    }
    const body = $("#rTankBody");
    if (body) {
      body.setAttribute("transform", `rotate(${angle.toFixed(1)} 30 58)`);
      $("#rTankLevel").setAttribute("transform", `rotate(${level.toFixed(1)} 30 58)`);
      $("#rTank").classList.toggle("on", active);
    }
    const tray = $("#rTray");
    if (tray) tray.classList.toggle("on", active);
    document.querySelectorAll(".trays .tray-svg").forEach((t, i) => t.classList.toggle("on", active && i === run.idx));
    swellTo(swellLevel);
  }

  function stopRun() {
    if (run) { clearInterval(run.loop); cancelAnimationFrame(run.anim); }
    swellTo(0);
    run = null;
    releaseWake();
    if (window.speechSynthesis) speechSynthesis.cancel();
    applySafelight();
  }

  // What to do right now during a timed step: agitate, rest, stand or drain.
  function currentPhase(s, elapsed) {
    const tray = run.type === "print" && !run.drum;
    const dw = db.settings.drainWarn;
    if (dw && s.sec > dw * 2 && elapsed >= s.sec - dw) {
      return tray
        ? { cls: "drain", icon: ICON.drain, text: "Lift & drain", sub: "Lift the print by a corner and let it drain into the tray" }
        : { cls: "drain", icon: ICON.drain, text: "Drain now", sub: "Start pouring out so the tank is empty at 0:00" };
    }
    const w = s.windows.find(([a, b]) => elapsed >= a && elapsed < b);
    if (w) {
      if (s.agitate.mode === "continuous") {
        if (tray) return { cls: "agitate", icon: ICON.rock, text: "Rock tray", sub: "Gently, one corner at a time, the whole step" };
        return { cls: "agitate", icon: ICON.agitate, text: run.drum || s.agitate.rotary ? "Rotate" : "Agitate", side: "continuous" };
      }
      const period = run.pace || db.settings.pace;
      const total = Math.max(1, Math.round((w[1] - w[0]) / period));
      const n = Math.min(total, Math.floor((elapsed - w[0]) / period) + 1);
      return { cls: "agitate", icon: ICON.agitate, text: "Agitate", side: `${n}/${total}` };
    }
    const next = s.windows.find(([a]) => a > elapsed);
    if (next) return { cls: "rest", icon: ICON.rest, text: "Rest", side: `${Math.ceil(next[0] - elapsed)} s` };
    // No agitation: say what the step is (and its note, e.g. "Exchange the water for 5 minutes").
    if (s.agitate.mode === "none") {
      const word = /rinse|wash/i.test(s.name) ? "Rinse" : /stabili|wetting/i.test(s.name) ? "Soak" : "Stand";
      return { cls: "rest", icon: ICON.rest, text: word, sub: s.note || "" };
    }
    return { cls: "rest", icon: ICON.rest, text: "Rest" };
  }

  function renderRun() {
    const print = run.type === "print";
    const trayRun = print && !run.drum;
    app.innerHTML = `
      <header class="run-top">
        <button class="icon-btn" data-close aria-label="Stop">${ICON.close}</button>
        <h2 id="rStep"></h2>
        <span class="run-left" id="rTotal"></span>
        ${slBtn()}
      </header>
      <div class="run-main">
        <div class="dial-col">
          <div class="dial" id="rDial">
            <svg viewBox="0 0 336 336" aria-hidden="true">
              <circle class="outer-track" cx="168" cy="168" r="162"></circle>
              <circle class="outer-prog" id="rRun" cx="168" cy="168" r="162" pathLength="100" stroke-dasharray="0 100"></circle>
              <circle class="inner-track" cx="168" cy="168" r="134"></circle>
              <g id="rAgit"></g>
              <circle class="inner-prog" id="rProg" cx="168" cy="168" r="134" pathLength="100" stroke-dasharray="0 100"></circle>
            </svg>
            <div class="dial-center">
              <div class="tank-wrap" id="rFigure">${trayRun ? traySvg("r") : tankSvg("r")}</div>
              <div class="dial-label" id="rLabel" hidden></div>
              <div class="dial-time" id="rTime">0:00</div>
              <div class="dial-sub" id="rTemp"></div>
            </div>
          </div>
        </div>
        <div class="cue-col">
          <div class="cue-pre" id="rPre" hidden></div>
          <div class="cue" id="rCue"><span class="cue-word" id="rPhase"></span><span class="cue-side" id="rSide"></span></div>
          <div class="cue-sub" id="rNext"></div>
          <div id="rDone" hidden></div>
          ${trayRun ? `<div class="trays" id="rTrays">${run.steps.map((s, i) => `<div data-i="${i}">${traySvg("t" + i)}<span><b>${esc(s.name.replace(/ bath$/i, "").replace(/^Developer$/i, "Dev").replace(/^Fixer$/i, "Fix"))}</b><b>${fmt(s.sec)}</b></span></div>`).join("")}</div>` : ""}
          <div class="steps-list" id="rSteps">${run.steps.map((s) => `<div><span>${esc(s.name)}</span><span>${s.manual ? `${s.manual} ×` : fmt(s.sec)}</span></div>`).join("")}</div>
        </div>
      </div>
      <section class="controls">
        <button class="ctl" data-prev aria-label="Previous step">${trayRun ? ICON.restart : ICON.prev}</button>
        <button class="ctl main" data-main id="rMain" aria-label="Start"></button>
        <button class="ctl" data-next aria-label="Next step">${ICON.next}</button>
      </section>
      <button class="under-btn" id="rUnder" data-under hidden></button>`;
    startTankAnim();
    run.drawnIdx = -1;
    run.drawnState = "";

    app.onclick = (e) => {
      unlockAudio(); // any tap during a run wakes suspended audio (iOS)
      const t = e.target;
      if (t.closest("[data-close]")) {
        if (run.state === "done" || run.state === "ready" || confirm("Stop this development run?")) {
          const done = run.state === "done";
          const oneOff = db.adhoc && db.adhoc.id === run.procId;
          stopRun();
          if (!done) return go("prep");
          return go(oneOff ? (db.adhoc.from || "home") : "home");
        }
        return;
      }
      const under = t.closest("[data-under]");
      if (under) {
        if (under.dataset.under === "end") {
          if (!confirm("End this run now?")) return;
          stopRun();
          return go("prep");
        }
        if (under.dataset.under === "back" && run.idx > 0) {
          run.idx--;
          run.state = "between";
          run.remaining = run.steps[run.idx].sec * 1000;
          run.lastBetweenChime = Date.now();
          return updateRun();
        }
        return;
      }
      if (t.closest("[data-main]")) {
        unlockAudio();
        requestWake();
        if (run.state === "ready" || run.state === "between") startStep();
        else if (run.state === "manual") {
          run.count++;
          sfx("tickHi");
          buzz(40);
          if (run.count >= run.steps[run.idx].manual) return completeStep();
        }
        else if (run.state === "running") { run.state = "paused"; run.remaining = run.endAt - Date.now(); run.pausedAt = Date.now(); }
        else if (run.state === "paused") { run.state = "running"; run.endAt = Date.now() + run.remaining; }
        else if (run.state === "done") {
          const note = $("[data-run-note]");
          const entry = db.log.find((l) => l.id === run.logId);
          if (entry && note) { entry.note = note.value; save(); }
          stopRun();
          return go("log");
        }
        return updateRun();
      }
      if (t.closest("[data-next]")) {
        if (run.state === "done") return;
        if (run.idx >= run.steps.length - 1) {
          if (confirm("Finish the process now?")) finishRun();
          return;
        }
        run.idx++;
        run.state = "between";
        run.remaining = run.steps[run.idx].sec * 1000;
        run.lastBetweenChime = Date.now();
        return updateRun();
      }
      if (t.closest("[data-prev]")) {
        if (run.state === "done") return;
        const s = run.steps[run.idx];
        // First tap restarts the current step; tap again at the start to go back.
        if ((run.state === "running" || run.state === "paused") && run.remaining < s.sec * 1000 - 2000) {
          run.state = "between";
        } else if (run.idx > 0) {
          run.idx--;
          run.state = "between";
        }
        run.remaining = run.steps[run.idx].sec * 1000;
        run.lastBetweenChime = Date.now();
        return updateRun();
      }
    };
    app.onchange = (e) => {
      if (!e.target.matches("[data-run-note]")) return;
      const entry = db.log.find((l) => l.id === run?.logId);
      if (entry) { entry.note = e.target.value; save(); }
    };
    updateRun();
  }

  function setMain(label, icon, size = "") {
    const main = $("#rMain");
    const key = `${label}|${size}`;
    if (main.dataset.key === key) return;
    main.dataset.key = key;
    main.className = `ctl main ${size}`;
    main.innerHTML = `${icon}<span>${esc(label)}</span>`;
    main.setAttribute("aria-label", label);
  }

  function updateRun() {
    if (!run || view.name !== "run") return;
    const s = run.steps[run.idx];
    const remSec = Math.max(0, run.remaining / 1000);
    const elapsed = s.sec - remSec;
    const later = run.steps.slice(run.idx + 1).reduce((a, x) => a + x.sec, 0);
    const before = run.steps.slice(0, run.idx).reduce((a, x) => a + x.sec, 0);
    const runTotal = before + s.sec + later;
    const print = run.type === "print", trayRun = print && !run.drum;
    const counting = run.state === "manual";
    const done = run.state === "done";

    if (run.drawnIdx !== run.idx || run.drawnState !== (counting ? "manual" : done ? "done" : "")) {
      run.drawnIdx = run.idx;
      run.drawnState = counting ? "manual" : done ? "done" : "";
      // Inner ring: agitation windows, counted-exchange segments, or the drain zone for prints.
      let marks = "";
      if (s.manual) {
        const n = s.manual, gap = 1.2;
        marks = Array.from({ length: n }, (_, i) => `<circle class="inner-seg" data-seg="${i}" cx="168" cy="168" r="134" pathLength="100" stroke-dasharray="${(100 / n - gap).toFixed(2)} 100" stroke-dashoffset="${(-(i * 100) / n - gap / 2).toFixed(2)}"></circle>`).join("");
      } else if (s.agitate.mode !== "continuous") {
        marks = s.windows.map(([a, b]) => `<circle class="inner-agit" cx="168" cy="168" r="134" pathLength="100" stroke-dasharray="${Math.max(0.4, ((b - a) / s.sec) * 100).toFixed(2)} 100" stroke-dashoffset="${(-(a / s.sec) * 100).toFixed(2)}"></circle>`).join("");
      }
      const dw = db.settings.drainWarn;
      if (print && !s.manual && dw && s.sec > dw * 2) {
        marks += `<circle class="drain-zone" cx="168" cy="168" r="134" pathLength="100" stroke-dasharray="${((dw / s.sec) * 100).toFixed(2)} 100" stroke-dashoffset="${(-((s.sec - dw) / s.sec) * 100).toFixed(2)}"></circle>`;
      }
      $("#rAgit").innerHTML = done ? "" : marks;
      $("#rStep").textContent = done ? "Done" : s.name;
      $("#rTemp").textContent = done || s.manual ? "" : [s.tempC != null ? tFmt(s.tempC) : "", s.kind === "dev" && s.notes.length ? s.notes.join(" · ") : ""].filter(Boolean).join(" · ");
      [...$("#rSteps").children].forEach((el, i) => el.className = done || i < run.idx ? "done" : i === run.idx ? "cur" : "");
      if ($("#rTrays")) [...$("#rTrays").children].forEach((el, i) => el.className = i === run.idx && !done ? "cur" : "");
    }

    const dial = $("#rDial");
    dial.classList.toggle("paused", run.state === "paused");
    dial.classList.toggle("counted", counting || (!!s.manual && !done));
    dial.classList.toggle("done", done);
    $("#rRun").setAttribute("stroke-dasharray", `${(done ? 100 : ((before + (s.manual ? (counting ? (run.count / s.manual) * s.sec : 0) : elapsed)) / runTotal) * 100).toFixed(2)} 100`);
    $("#rProg").setAttribute("stroke-dasharray", `${(done ? 100 : s.manual ? 0 : (elapsed / s.sec) * 100).toFixed(2)} 100`);
    if (s.manual) document.querySelectorAll("#rAgit [data-seg]").forEach((el, i) => el.classList.toggle("done", counting && i < run.count));

    const label = $("#rLabel");
    label.hidden = !(s.manual && !done);
    label.textContent = "Exchange";
    $("#rTime").innerHTML = done ? `<span class="dial-done">${ICON.check}</span>`
      : s.manual ? `${counting ? run.count : 0}<span class="of">/${s.manual}</span>` : fmt(remSec);
    $("#rTotal").textContent = done ? fmt(runTotal) : run.state === "ready" ? `${fmt(runTotal)} total` : `${fmt(remSec + later)} left`;

    const phase = $("#rPhase"), cue = $("#rCue"), side = $("#rSide"), sub = $("#rNext"), pre = $("#rPre"), under = $("#rUnder");
    const n = run.steps[run.idx + 1];
    const nextLine = n ? `Next · <strong>${esc(n.name)}</strong> ${n.manual ? `${n.manual} ×` : fmt(n.sec)}` : "Last step";
    const prevStep = run.steps[run.idx - 1];
    let ph, subHtml = nextLine, preHtml = "", underBtn = null;
    const showSkips = run.state === "running";
    if (run.state === "ready" || run.state === "between") {
      const at = s.tempC != null && run.type !== "bw" && !print ? ` at ${tFmt(s.tempC)}` : "";
      const text = s.noPour ? "Ready when you are"
        : s.manual ? (s.note || `Exchange the water ${s.manual} times`)
        : trayRun ? `Slide the print into ${s.name}`
        : `Pour in ${s.name}${at}`;
      ph = { cls: "pour", icon: "", text };
      subHtml = s.noPour ? "" : s.manual ? "Counted, not timed: tap once each exchange is done"
        : `${run.vol && !print ? `${round1(run.vol)} ml${run.tankName ? ` · ${esc(run.tankName)}` : ""} · ` : ""}tap when ${trayRun ? "the print is in" : "it's poured"}`;
      if (run.state === "between" && prevStep) {
        preHtml = `${ICON.doneCircle}${esc(prevStep.name)} done`;
        underBtn = { key: "back", text: `Back to ${prevStep.name}` };
      }
      const start = s.noPour ? "Start" : s.manual ? "Start exchanges" : trayRun ? "Print in · start" : run.state === "ready" ? "Poured · start" : `Poured · start ${s.name}`;
      setMain(start, ICON.play, "tall");
    } else if (counting) {
      ph = { cls: "counted", icon: "", text: s.note || "Fill with water, agitate, drain" };
      subHtml = "Tap once each exchange is done";
      setMain(`Exchange ${run.count + 1} done`, ICON.tap, "huge");
    } else if (run.state === "paused") {
      ph = { cls: "paused", icon: ICON.pausedCircle, text: "Paused" };
      subHtml = `Paused for <span id="rPausedFor">${fmt((Date.now() - (run.pausedAt || Date.now())) / 1000)}</span> · chemistry still working`;
      underBtn = { key: "end", text: "End run", warn: true };
      setMain("Resume", ICON.play, "tall");
    } else if (done) {
      ph = { cls: "done", icon: "", text: "" };
      subHtml = "";
      setMain("Save to log", ICON.notebookFill, "");
    } else {
      ph = currentPhase(s, elapsed);
      if (ph.sub) subHtml = ph.cls === "rest" ? `${esc(ph.sub)}<br>${nextLine}` : esc(ph.sub);
      setMain("Pause", ICON.pause, "");
    }
    cue.className = `cue ${ph.cls}`;
    cue.hidden = done;
    phase.innerHTML = `${ph.icon || ""}<span>${esc(ph.text)}</span>`;
    side.textContent = ph.side && ph.side !== "continuous" ? ph.side : "";
    dial.dataset.phase = ph.cls;
    if (sub.innerHTML !== subHtml) sub.innerHTML = subHtml;
    pre.hidden = !preHtml;
    if (pre.innerHTML !== preHtml) pre.innerHTML = preHtml;
    under.hidden = !underBtn;
    if (underBtn) { under.dataset.under = underBtn.key; under.textContent = underBtn.text; under.className = `under-btn ${underBtn.warn ? "warn" : ""}`; }
    document.querySelectorAll("[data-prev], [data-next]").forEach((b) => b.hidden = !showSkips);

    const doneBox = $("#rDone");
    if (done && doneBox.hidden) {
      const p = findProc(run.procId);
      const single = run.steps.length === 1 && run.steps[0].noPour;
      const dev = run.steps.find((x) => x.kind === "dev");
      doneBox.hidden = false;
      doneBox.innerHTML = `
        <div class="cue done"><span class="cue-word">${single ? "Time's up" : "Run complete"}</span></div>
        <div class="cue-sub">${p && p !== db.adhoc ? `Saved to log · ${useText(p, p.rolls)} through this chemistry${exhaustion(p) && exhaustion(p).level !== "ok" ? ` · ${exhaustion(p).text}` : ""}` : "Saved to log"}</div>
        ${single ? "" : `<div class="summary-chips">
          <div><small>${print ? "Paper" : "Film"}</small><strong>${esc(run.combo?.film || (run.load || "").replace(/ (roll|sheet)s?$/, "") || run.name)}</strong></div>
          <div><small>Push</small><strong>${run.push ? signed(run.push) : "±0"}</strong></div>
          <div><small>Temp</small><strong>${dev?.tempC != null ? tFmt(run.temp ?? dev.tempC) : "—"}</strong></div>
        </div>
        <textarea class="run-note" data-run-note rows="2" placeholder="Add a note…"></textarea>`}`;
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && run) {
      unlockAudio();
      if (run.state !== "done") requestWake();
      tick();
    }
  });

  window.addEventListener("beforeunload", (e) => {
    if (run && (run.state === "running" || run.state === "paused")) { e.preventDefault(); e.returnValue = ""; }
  });

  // ---------- icons ----------
  // Phosphor Icons (icons.js), drawn inline so they work offline.
  const ph = (name, extra = "") => `<svg class="ph" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" ${extra}>${(window.FLIC_ICONS || {})[name] || ""}</svg>`;
  const ICON = {
    back: ph("caret-left"),
    close: ph("x"),
    edit: ph("pencil-simple"),
    gear: ph("gear-six"),
    up: ph("caret-up"),
    down: ph("caret-down"),
    trash: ph("trash"),
    play: ph("play-fill"),
    pause: ph("pause-fill"),
    prev: ph("skip-back-fill"),
    next: ph("skip-forward-fill"),
    restart: ph("arrow-counter-clockwise-fill"),
    check: ph("check-bold"),
    chev: ph("caret-right", 'class="ph chev"'),
    beaker: ph("flask"),
    thermo: ph("thermometer-simple"),
    updown: ph("arrows-down-up"),
    moon: ph("moon-stars"),
    drop: ph("test-tube"),
    external: ph("arrow-square-out"),
    plus: ph("plus"),
    plusBold: ph("plus-bold"),
    minusBold: ph("minus-bold"),
    search: ph("magnifying-glass"),
    timer: ph("timer"),
    bulb: ph("lightbulb-fill"),
    lock: ph("lock-simple-fill"),
    seal: ph("seal-check-fill"),
    book: ph("book-open-fill"),
    warn: ph("warning-fill"),
    warnCircle: ph("warning-circle-fill"),
    agitate: ph("arrows-clockwise-bold"),
    rest: ph("pause-bold"),
    drain: ph("arrow-line-down-bold"),
    rock: ph("wave-sine-bold"),
    tap: ph("hand-tap-fill"),
    pausedCircle: ph("pause-circle-bold"),
    doneCircle: ph("check-circle-fill"),
    star: ph("star"),
    starFill: ph("star-fill"),
    grip: ph("dots-six-vertical"),
    exportIcon: ph("export"),
    pdf: ph("file-pdf-fill"),
    more: ph("dots-three-circle"),
    notebookFill: ph("notebook-fill"),
    flaskFill: ph("flask-fill"),
  };
  // Tab bar: outline icon, filled when active.
  const TAB_ICON = {
    home: ["flask", "flask-fill"], chart: ["list-magnifying-glass", "list-magnifying-glass-fill"],
    tools: ["squares-four", "squares-four-fill"], log: ["notebook", "notebook-fill"],
  };

  // Expose a tiny hook for automated smoke tests.
  window.__flic = {
    get db() { return db; }, get run() { return run; }, animateTank: () => run && animateTank(), adjustSteps, agitationWindows, parseTime, fmt,
    allCombos, reciprocity, parseDil, loadVolume, loadNote, SOUND_STYLES: () => SOUND_STYLES,
    playAll: () => { unlockAudio(); const t = actx.currentTime + 0.05; Object.values(SOUND_STYLES).forEach((s) => Object.entries(s).forEach(([k, f]) => k !== "label" && f(t, 2))); return true; },
    swellLevel: () => swell?.level ?? 0,
    // Render one cue offline and measure it (used by tests to check loudness and brightness).
    renderCue: async (style, name, arg) => {
      const saved = [actx, bus, noiseBuf];
      const ctx = new OfflineAudioContext(1, 44100 * 7, 44100);
      actx = ctx; bus = null; noiseBuf = null;
      try { SOUND_STYLES[style][name](0.02, arg); } finally { [actx, bus, noiseBuf] = saved; }
      const d = (await ctx.startRendering()).getChannelData(0);
      let peak = 0, sum = 0, n = 0, zc = 0, last = 0;
      for (let i = 0; i < d.length; i++) {
        const v = Math.abs(d[i]);
        if (v > peak) peak = v;
        if (v > 0.003) { sum += d[i] * d[i]; n++; last = i; }
        if (i && (d[i - 1] < 0) !== (d[i] < 0) && v > 0.003) zc++;
      }
      return { peak: +peak.toFixed(3), rmsDb: n ? +(10 * Math.log10(sum / n)).toFixed(1) : -99, brightHz: n ? Math.round((zc / n) * 44100 / 2) : 0, secs: +(last / 44100).toFixed(2) };
    }, mixAmounts, autoVolume, importCsv, buildProcess, comboSec, normalize, findKit,
  };

  render();

  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
})();
