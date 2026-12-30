/* Flic Timer — built-in data.
 *
 * Verified data only: everything here comes from a maker's own instruction
 * sheet. Anything without a maker source is left for the user to enter from
 * their own sheets (dev times, kit times, mixing ratios, capacities).
 *
 * Dev chart row format (pipe separated), for times entered from datasheets:
 *   film | developer | dilution | EI | 35mm min | 120 min (blank = same) | °C (blank = 20, ? = not stated) | agitation | note | sheet min
 * Times are minutes ("6"), min:sec ("10:30"), decimal ("20,5") or a range ("8-9": the
 * shorter time is used and the range kept in the note).
 */
window.FLIC_DATA = (() => {
  // Blazinal: the time table printed on the 500 ml bottle (Hans O. Mahn / Maco,
  // compard.eu, Art. No. FD15). EI is the film's box speed. The label shows no
  // temperature or agitation, so those are left for the user to fill in.
  const rows = `
Rollei RPX 25 | Blazinal | 1+25 | 25 | 6 | | ? | | |
Rollei RPX 25 | Blazinal | 1+50 | 25 | 11 | | ? | | |
Rollei RPX 100 | Blazinal | 1+25 | 100 | 9 | | ? | | |
Rollei RPX 100 | Blazinal | 1+50 | 100 | 16 | | ? | | |
Rollei RPX 400 | Blazinal | 1+25 | 400 | 12 | | ? | | |
Rollei RPX 400 | Blazinal | 1+50 | 400 | 21 | | ? | | |
Rollei Retro 80S | Blazinal | 1+50 | 80 | 14 | | ? | | |
Rollei Retro 400S | Blazinal | 1+25 | 400 | 11 | | ? | | |
Rollei Retro 400S | Blazinal | 1+50 | 400 | 20,5 | | ? | | |
Rollei Superpan 200 Pro | Blazinal | 1+25 | 200 | 8 | | ? | | |
Rollei Superpan 200 Pro | Blazinal | 1+50 | 200 | 17 | | ? | | |
Rollei Infrared | Blazinal | 1+25 | 400 | 10:30 | | ? | | |
Rollei Infrared | Blazinal | 1+50 | 400 | 22 | | ? | | |
Rollei Ortho 25 | Blazinal | 1+25 | 25 | 5:30 | | ? | | |
Rollei Paul & Reinhold 640 | Blazinal | 1+25 | 640 | 13:30 | | ? | | |
Rollei Paul & Reinhold 640 | Blazinal | 1+50 | 640 | 23:30 | | ? | | |
Ilford Pan F | Blazinal | 1+25 | 50 | 6 | | ? | | |
Ilford Pan F | Blazinal | 1+50 | 50 | 12 | | ? | | |
Ilford FP4 | Blazinal | 1+25 | 125 | 8 | | ? | | |
Ilford FP4 | Blazinal | 1+50 | 125 | 18 | | ? | | |
Ilford HP5 | Blazinal | 1+25 | 400 | 8 | | ? | | |
Ilford Delta 100 | Blazinal | 1+25 | 100 | 9 | | ? | | |
Ilford Delta 100 | Blazinal | 1+50 | 100 | 16 | | ? | | |
Ilford Delta 400 | Blazinal | 1+25 | 400 | 8 | | ? | | |
Ilford Delta 400 | Blazinal | 1+50 | 400 | 18 | | ? | | |
Ilford Delta 3200 | Blazinal | 1+25 | 3200 | 11 | | ? | | |
Ilford SFX 200 | Blazinal | 1+25 | 200 | 6 | | ? | | |
Ilford SFX 200 | Blazinal | 1+50 | 200 | 10 | | ? | | |
Ilford Ortho Plus | Blazinal | 1+25 | 80 | 7 | | ? | | |
Ilford Ortho Plus | Blazinal | 1+50 | 80 | 15 | | ? | | |
Kodak Tri-X | Blazinal | 1+25 | 400 | 7 | | ? | | |
Kodak Tri-X | Blazinal | 1+50 | 400 | 14 | | ? | | |
Kodak T-Max 100 | Blazinal | 1+25 | 100 | 5:30 | | ? | | |
Kodak T-Max 100 | Blazinal | 1+50 | 100 | 15 | | ? | | |
Kodak T-Max 400 | Blazinal | 1+25 | 400 | 6 | | ? | | |
Kodak T-Max 400 | Blazinal | 1+50 | 400 | 11 | | ? | | |
Kodak T-Max 3200 | Blazinal | 1+25 | 3200 | 8 | | ? | | |
Kodak T-Max 3200 | Blazinal | 1+50 | 3200 | 16 | | ? | | |
AgfaPhoto APX 100 | Blazinal | 1+25 | 100 | 5:30 | | ? | | |
AgfaPhoto APX 100 | Blazinal | 1+50 | 100 | 10 | | ? | | |
AgfaPhoto APX 400 | Blazinal | 1+25 | 400 | 11:30 | | ? | | |
AgfaPhoto APX 400 | Blazinal | 1+50 | 400 | 21 | | ? | | |
Ferrania P30 | Blazinal | 1+25 | 80 | 8 | | ? | | |
Ferrania P30 | Blazinal | 1+50 | 80 | 14 | | ? | | |
Ferrania P33 | Blazinal | 1+50 | 160 | 14 | | ? | | |
Ferrania Orto | Blazinal | 1+50 | 50 | 14 | | ? | | |
Fomapan 100 | Blazinal | 1+25 | 100 | 4 | | ? | | |
Fomapan 100 | Blazinal | 1+50 | 100 | 8-9 | | ? | | |
Fomapan 200 | Blazinal | 1+25 | 200 | 5 | | ? | | |
Fomapan 200 | Blazinal | 1+50 | 200 | 9-10 | | ? | | |
Fomapan 400 | Blazinal | 1+25 | 400 | 5:30 | | ? | | |
Fomapan 400 | Blazinal | 1+50 | 400 | 11 | | ? | | |
Foma Ortho 400 | Blazinal | 1+50 | 400 | 10-12 | | ? | | |
Foma Retropan 320 | Blazinal | 1+25 | 320 | 7-8 | | ? | | |
Foma Retropan 320 | Blazinal | 1+50 | 320 | 14-16 | | ? | | |
Wolfen NP100 | Blazinal | 1+25 | 100 | 6:30 | | ? | | |
JCH Streetpan 400 | Blazinal | 1+25 | 400 | 10:30 | | ? | | |
JCH Streetpan 400 | Blazinal | 1+50 | 400 | 22 | | ? | | |
CFP Kikspan 320 | Blazinal | 1+25 | 320 | 8,5 | | ? | | |
CFP Kikspan 320 | Blazinal | 1+50 | 320 | 21 | | ? | | |
`;

  const BLAZINAL_SRC = "Blazinal bottle label (Maco / Compard, Art. FD15)";

  const typeOf = (dev) => (/^C-41$/i.test(dev) ? "c41" : /^E-6$/i.test(dev) ? "e6" : "bw");
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

  // "6" / "10:30" / "20,5" / "8-9" → seconds (shorter end of a range).
  const toSec = (t) => {
    const lo = String(t).split("-")[0].replace(",", ".");
    const [m, sec] = lo.split(":");
    return Math.round(Number(m) * 60 + (Number(sec) || 0));
  };
  const rangeNote = (t) => (t.includes("-") ? `The label gives ${t.replace("-", "–")} min` : "");

  const combos = rows.trim().split("\n").filter(Boolean).map((line) => {
    const [film, dev, dil, ei, t35, t120, temp, agit, note, sheet] = line.split("|").map((x) => (x ?? "").trim());
    const type = typeOf(dev);
    const blaz = /^blazinal$/i.test(dev);
    return {
      id: "b-" + slug(`${film} ${dev} ${dil} ${ei}`),
      film, dev, dil, ei: Number(ei),
      t35: toSec(t35),
      t120: t120 ? toSec(t120) : null,
      tSheet: sheet ? toSec(sheet) : null,
      tempC: temp === "?" ? null : temp ? Number(temp) : 20,
      agit: agit || "",
      note: [note, rangeNote(t35), temp === "?" ? "Temperature isn't printed with this table: check the bottle" : ""].filter(Boolean).join(". "),
      type,
      source: blaz ? BLAZINAL_SRC : type === "bw" ? "Starting point" : "Standard process time",
      builtin: true,
    };
  });

  // Reciprocity: Ilford publishes a power law (Tc = Tm^p for metered times over 1 s);
  // Kodak publishes adjustment tables, interpolated here on a log-log scale.
  const reciprocity = [];

  // Stocks sold in sheet sizes (4×5 and up). With the Sheet format selected
  // the chart shows these plus the user's own entries.
  const sheetFilms = [];

  // Chemistry kits for colour processes. Each step: [name, minutes, °C or null,
  // "dev" for the developer, agitation: "c" continuous, "n" none, or "i:first/every/for" seconds,
  // note when a value still needs checking against the maker's sheet, info note,
  // extras: { manual: n } = counted water exchanges instead of a timer].
  // status: "sheet"       = entered from the maker's own instruction sheet,
  //         "needs-sheet" = placeholder until the maker's instruction sheet is entered,
  //         "unverified"  = sequence and headline times believed right, not checked against the sheet,
  //         "standard"    = the published standard process sequence.
  // Rules (capacity, reuse extensions, temperature options, push times) are only
  // filled in where known; enter them from your kit's sheet in the kit editor.
  // directions: the maker's usage directions as [{ title, text }] sections, entered
  // from their published instructions (none are bundled until they've been read).
  // url: where the maker publishes the kit's instructions.
  const kits = [
    {
      id: "flic-c41", type: "c41", maker: "Flic Film", name: "C-41 kit · 1 L (16 rolls)", status: "sheet", form: "powder", makes: 1000,
      url: "https://flicfilm.ca/wp-content/uploads/2023/11/C-41-1-LITRE-KIT-INSTRUCTIONS-ENGLISH.pdf",
      source: "Entered from Flic Film's printed instruction sheet for the 16-roll kit.",
      capacity: 16,
      temps: [[39, 3.5, "Hand inversion"], [38, 3, "Jobo or machine"]],
      tempsNote: "39 °C for hand inversion · 38 °C for Jobo or machine processing",
      reminders: [[8, "Stop bath is good for 8 rolls (see your kit's directions for the second batch)."]],
      // Step tuples: [name, minutes, °C, kind, agitation, check note, info note]
      steps: [["Developer", 3.5, 39, "dev", "i:10/30/10"],
        ["Stop bath", 0.5, 39, "", "i:3/0/0", "", "Invert once and let stand"],
        ["Rinse", 1, null, "", "n", "", "Exchange the water three times", { manual: 3 }],
        ["Bleach", 3, 39, "", "i:10/30/10"],
        ["Rinse", 1, null, "", "n", "", "Exchange the water three times", { manual: 3 }],
        ["Fixer", 2.5, 39, "", "i:10/30/10"],
        ["Rinse", 5, null, "", "n", "", "Exchange the water for 5 minutes"],
        ["Stabilizer", 1, null, "", "n", "", "Soak at room temperature"]],
      directions: [
        { title: "Developing temperature", text: "For inversion processing, warm the developer, stop bath, bleach and fixer to 39 °C (102 °F).\nFor Jobo or machine processing, warm them to 38 °C (100 °F)." },
        { title: "Capacity & reuse", text: "Each chemical can be reused until the capacity of 16 rolls is reached.\nThe stop bath is good for 8 rolls." },
        { title: "Processing", text: "- Developer: fill the tank, invert continuously for 10 seconds, then four inversions every 30 seconds until 3 minutes and 30 seconds have elapsed. For Jobo or machine processing: 3 minutes.\n- Stop bath: add stop bath, invert once and let stand for 30 seconds.\n- Rinse: exchange the water three times.\n- Bleach: fill the tank, invert continuously for 10 seconds, then four inversions every 30 seconds until 3 minutes have elapsed.\n- Rinse: exchange the water three times.\n- Fixer: fill the tank, invert continuously for 10 seconds, then four inversions every 30 seconds until 2 minutes 30 seconds have elapsed.\n- Rinse: exchange the water for 5 minutes.\n- Stabilizer: soak in stabilizer for 1 minute at room temperature (optional)." },
        { title: "Drying & storage", text: "Hang the film to dry in a dust-free location.\nStopper all bottles and store at room temperature." },
        { title: "You'll need", text: "Timer, thermometer, developing tank or processor, five 1-litre chemical containers, graduated cylinder, microfibre cloth, water bath, gloves, mask and eye protection.\n\nWarning: this kit contains chemicals that can be harmful if misused. Keep out of reach of children." },
      ],
    },
    {
      id: "unicolor-e6", type: "e6", maker: "Unicolor", name: "Rapid E-6 kit (liquid)", status: "needs-sheet", form: "liquid",
      source: "Liquid concentrates, so you can mix just enough for one tank. Nothing is entered yet: copy the times, temperatures, agitation, mixing ratios, capacity and kit volume from the sheet in your kit (Edit kit).",
      mix: [],
      steps: [["First developer", 0, 38, "dev", "n"], ["Wash", 0, 38, "", "n"],
        ["Colour developer", 0, 38, "", "n"], ["Wash", 0, 38, "", "n"], ["Blix", 0, 38, "", "n"],
        ["Wash", 0, 38, "", "n"], ["Stabilizer", 0, null, "", "n"]],
    },
  ];

  return { combos, reciprocity, sheetFilms, kits };
})();
