const STATUS_LABELS = {
  live: "Aktif",
  stale: "Data terakhir",
  error: "Gangguan",
  restricted: "Akses terbatas",
  portal_only: "Portal publik",
  authentication_required: "Perlu token",
  institutional_access: "Akses institusi",
  license_required: "Perlu lisensi",
  imported: "Impor tervalidasi",
  manual_import: "Impor manual",
};

const ACCESS_LABELS = {
  public: "Publik",
  restricted: "Terbatas",
  licensed: "Berlisensi",
  institutional: "Institusional",
  internal: "Internal",
};

const CATEGORY = {
  critical: { label: "Merah · kematian terkonfirmasi", color: "#d93a2b", className: "tag-kritis" },
  high: { label: "Jingga · kejadian terkonfirmasi", color: "#e58a20", className: "tag-tinggi" },
  medium: { label: "Kuning · monitoring resmi", color: "#d6b019", className: "tag-sedang" },
  signal: { label: "Hijau · rumor/verifikasi", color: "#3f8654", className: "tag-sinyal" },
};

const REGION = {
  id: { scope: "Indonesia", center: [-2.5, 118], zoom: 5 },
  asean: { scope: "ASEAN", center: [8, 112], zoom: 4 },
  apac: { scope: "Asia-Pacific", center: [15, 100], zoom: 3 },
  global: { scope: "Global", center: [10, 20], zoom: 2 },
};

const state = {
  region: "id",
  period: "365",
  group: "all",
  disease: "all",
  source: "all",
  evidence: "all",
  selectedId: null,
  location: "all",
  timelineCutoff: null,
  mapMode: "markers",
};

let metadata = {};
let sources = [];
let records = [];
let denominatorMetadata = {};
let humanPopulation = {};
let livestockPopulation = {};
let map = null;
let markersLayer = null;
let leafletReady = false;
let currentList = [];
let lastMapRegion = null;
let timelineMonths = [];
let timelineTimer = null;
let markerLegend = "";

const $ = (id) => document.getElementById(id);

function escapeHtml(value) {
  return String(value ?? "—")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch (_error) {
    return "";
  }
}

function numeric(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function formatNumber(value) {
  const number = numeric(value);
  return number === null ? "—" : number.toLocaleString("id-ID");
}

function formatDate(value, includeTime = false) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return escapeHtml(value);
  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    year: "numeric",
    ...(includeTime ? { hour: "2-digit", minute: "2-digit", timeZoneName: "short" } : {}),
  }).format(date);
}

function groupsOf(record) {
  if (Array.isArray(record.disease_groups) && record.disease_groups.length) return record.disease_groups;
  const disease = String(record.disease || "").toLowerCase();
  const tadTerms = [
    "foot-and-mouth", "fmd/pmk", "african swine fever", "lumpy skin", "classical swine",
    "peste des petits", "pleuropneumonia", "african horse", "sheep pox", "goat pox",
    "newcastle", "rinderpest", "avian influenza", "rift valley fever", "anthrax", "rabies", "brucellosis",
  ];
  const animalPriorityTerms = [
    ...tadTerms, "avian influenza", "rabies", "anthrax", "brucellosis",
    "septicaemia epizootica", "jembrana", "surra", "trypanosomiasis",
  ];
  const pureAnimalTerms = [
    "foot-and-mouth", "fmd/pmk", "african swine fever", "lumpy skin", "classical swine",
    "peste des petits", "pleuropneumonia", "african horse", "sheep pox", "goat pox",
    "newcastle", "rinderpest", "septicaemia epizootica", "jembrana", "surra", "trypanosomiasis",
  ];
  const groups = [];
  if (animalPriorityTerms.some((term) => disease.includes(term))) groups.push("Penyakit hewan prioritas");
  if (tadTerms.some((term) => disease.includes(term))) groups.push("TADs");
  if (!pureAnimalTerms.some((term) => disease.includes(term))) {
    groups.push("Zoonosis/EID");
  }
  return groups.length ? groups : ["Zoonosis/EID"];
}

function categoryOf(record) {
  if (record.evidence === "rumor") return "signal";
  const humanDeaths = numeric(record.human?.deaths) || 0;
  const animalDeaths = numeric(record.animal?.deaths) || 0;
  if (humanDeaths > 0 || animalDeaths > 0) return "critical";
  const confirmedImpact = [
    record.human?.confirmed,
    record.animal?.outbreaks,
    record.animal?.sick,
    record.animal?.culled,
  ].some((value) => (numeric(value) || 0) > 0);
  return confirmedImpact ? "high" : "medium";
}

function recordDate(record) {
  const value = record.published || record.reported || record.updated;
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

function withinPeriod(record) {
  if (state.period === "all") return true;
  const date = recordDate(record);
  if (!date) return false;
  const ageDays = (Date.now() - date.getTime()) / 86400000;
  return ageDays >= -1 && ageDays <= Number(state.period);
}

function sourceLink(record) {
  const url = safeUrl(record.source_url);
  const label = escapeHtml(record.source || "Sumber tidak dicantumkan");
  return url ? `<a class="source-link" href="${escapeHtml(url)}" target="_blank" rel="noopener">${label}</a>` : label;
}

function evidenceLabel(record) {
  return record.evidence === "rumor" ? "Rumor/verifikasi" : "Terkonfirmasi";
}

function initMap() {
  try {
    if (typeof window.L !== "undefined") {
      map = window.L.map("map", { scrollWheelZoom: false, attributionControl: true });
      window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        maxZoom: 18,
      }).addTo(map);
      markersLayer = window.L.layerGroup().addTo(map);
      leafletReady = true;
      resetMapView();
      map.on("zoomend",drawMap);
      map.on("resize",drawMap);
    }
  } catch (_error) {
    leafletReady = false;
  }
  if (!leafletReady) {
    $("map").innerHTML = '<div class="empty-state">Peta tidak dapat dimuat. Data tabel dan indikator tetap tersedia.</div>';
  }
}

function detailBlock(title, rows) {
  const content = rows.map(([key, value]) => `<div class="kv-row"><span class="k">${escapeHtml(key)}</span><span class="v">${value}</span></div>`).join("");
  return `<div class="detail-block"><h6>${escapeHtml(title)}</h6>${content}</div>`;
}

function renderDetail(list) {
  const record = list.find((item) => item.id === state.selectedId);
  if (!record) {
    $("detail-panel").innerHTML = '<div class="detail-empty">Pilih titik pada peta atau baris grafik untuk melihat rincian, status bukti, dan sumber.<br><br><span class="mono" style="font-size:11px;">Event ID: —</span></div>';
    return;
  }
  const category = CATEGORY[categoryOf(record)];
  const groupBadges = groupsOf(record).map((group) => `<span class="mini-badge">${escapeHtml(group)}</span>`).join(" ");
  const source = sourceLink(record);
  const neighbours=eventsOnly(list).filter(r=>locationKey(r)===locationKey(record));
  const context=splitEvidence(neighbours);
  const cfr=recordCfr(record);
  $("detail-panel").innerHTML = `
    <div class="detail-head">
      <span class="mono text-muted" style="font-size:11px;">ID rekaman: ${escapeHtml(record.id)}</span>
      <div style="font-family:var(--font-heading);font-weight:800;font-size:18px;margin-top:5px;">${escapeHtml(record.title || record.disease)}</div>
      <div class="text-muted" style="font-size:13px;margin:3px 0 8px;">${escapeHtml(record.disease)} · ${escapeHtml(record.location)}</div>
      <span class="tag ${category.className}">${escapeHtml(category.label)}</span>
      <div class="pub-badges">${groupBadges}</div>
      <div class="text-muted" style="font-size:11px;margin-top:9px;">Lokasi: ${escapeHtml(precisionLabel(record))} · ${context.official} rekaman resmi, ${context.signal} sinyal di lokasi ini (filter aktif).</div>
      <div class="detail-quick">${neighbours.length?`<button class="map-small-btn" type="button" data-focus-location="${escapeHtml(locationKey(record))}">Fokus lokasi</button>`:""}</div>
    </div>
    ${detailBlock("Linimasa", [["Dilaporkan", escapeHtml(formatDate(record.reported || record.published, true))], ["Diperbarui", escapeHtml(formatDate(record.updated, true))]])}
    ${detailBlock("Dampak manusia", [["Suspek", escapeHtml(formatNumber(record.human?.suspected))], ["Terkonfirmasi", escapeHtml(formatNumber(record.human?.confirmed))], ["Meninggal", escapeHtml(formatNumber(record.human?.deaths))], ["CFR per rekaman", cfr===null?"—":escapeHtml(formatRate(cfr)+"%")]])}
    ${detailBlock("Dampak hewan", [["Spesies", escapeHtml(record.animal?.species || "—")], ["Outbreak", escapeHtml(formatNumber(record.animal?.outbreaks))], ["Sakit", escapeHtml(formatNumber(record.animal?.sick))], ["Mati", escapeHtml(formatNumber(record.animal?.deaths))], ["Dimusnahkan", escapeHtml(formatNumber(record.animal?.culled))]])}
    ${detailBlock("Laboratorium", [["Hasil", escapeHtml(record.lab?.result || "—")], ["Metode", escapeHtml(record.lab?.method || "—")], ["Laboratorium", escapeHtml(record.lab?.name || "—")]])}
    ${detailBlock("Respons", [["Status", escapeHtml(record.response || "—")], ["Tindakan", escapeHtml(record.actions || "—")], ["PIC", escapeHtml(record.pic || "—")], ["Berikutnya", escapeHtml(record.next || "—")]])}
    ${detailBlock("Sumber dan verifikasi", [["Status bukti", escapeHtml(evidenceLabel(record))], ["Sumber", source], ["Verifikasi", escapeHtml(record.verification || "—")], ["Ringkasan", escapeHtml(record.summary || "—")], ["Ekonomi", escapeHtml(record.economic || "—")]])}
  `;
}

function sumKnown(list, getter) {
  const values = list.map(getter).filter((value) => numeric(value) !== null);
  return { known: values.length > 0, total: values.reduce((sum, value) => sum + value, 0) };
}

function provinceName(location) {
  const raw = String(location || "").replace(/,\s*Indonesia$/i, "").trim();
  const aliases = {
    "Di Yogyakarta": "DI Yogyakarta",
    "Bangka Belitung": "Kepulauan Bangka Belitung",
  };
  return aliases[raw] || raw;
}

function recordYear(record) {
  const date = recordDate(record);
  return date ? date.getUTCFullYear() : null;
}

function percent(value, total) {
  return total > 0 ? (value / total) * 100 : null;
}

function formatRate(value) {
  return numeric(value) === null ? "—" : value.toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function analyticRecords(disease) {
  return records.filter((record) => record.record_type === "event"
    && record.evidence === "confirmed"
    && record.source_id === "kemkes-profile-2024-cases"
    && record.disease === disease);
}

function renderEpiAnalytics() {
  const disease = $("epi-disease").value;
  const selected = analyticRecords(disease);
  if (!selected.length) {
    $("epi-metrics").innerHTML = '<div class="empty-state">Belum ada rekaman historis resmi untuk indikator ini.</div>';
    $("epi-trend").innerHTML = "";
    $("epi-ranking").innerHTML = "";
    return;
  }

  const years = [...new Set(selected.map(recordYear).filter(Boolean))].sort((a, b) => a - b);
  const latestYear = years.at(-1);
  const latest = selected.filter((record) => recordYear(record) === latestYear);
  const latestCases = sumKnown(latest, (record) => record.human?.confirmed);
  const latestDeaths = sumKnown(latest, (record) => record.human?.deaths);
  const caseRows = latest.filter((record) => numeric(record.human?.confirmed) !== null);
  const completeDeathsForCases = caseRows.length > 0 && caseRows.every((record) => numeric(record.human?.deaths) !== null && record.human.deaths >= 0 && record.human.deaths <= record.human.confirmed);
  const cfr = latestCases.known && latestCases.total > 0 && completeDeathsForCases
    ? (caseRows.reduce((n,r)=>n+r.human.deaths,0) / latestCases.total) * 100 : null;

  const usesCases = latestCases.known;
  const metricLabel = usesCases ? "kasus" : "kematian";
  const rateLabel = usesCases ? "insidensi dilaporkan" : "mortalitas dilaporkan";
  const rateRows = latest.map((record) => {
    const province = provinceName(record.location);
    const population = humanPopulation[province]?.[latestYear];
    const numerator = usesCases ? numeric(record.human?.confirmed) : numeric(record.human?.deaths);
    const rate = numerator !== null && numeric(population) !== null && population > 0 ? (numerator / population) * 100000 : null;
    return { record, province, population, numerator, rate };
  }).filter((row) => row.numerator !== null);
  const rateKnown = rateRows.filter((row) => row.rate !== null).sort((a, b) => b.rate - a.rate);
  const highest = rateKnown[0] || null;

  const totalMetric = usesCases ? latestCases.total : latestDeaths.total;
  $("epi-metrics").innerHTML = `
    <div class="epi-metric"><div class="metric-label">${escapeHtml(metricLabel)} · ${latestYear}</div><div class="metric-value">${escapeHtml(formatNumber(totalMetric))}</div><div class="metric-note">Agregat rekaman resmi yang tersedia</div></div>
    <div class="epi-metric"><div class="metric-label">Kematian · ${latestYear}</div><div class="metric-value">${latestDeaths.known ? escapeHtml(formatNumber(latestDeaths.total)) : "—"}</div><div class="metric-note">Tidak tersedia tidak dianggap nol</div></div>
    <div class="epi-metric"><div class="metric-label">CFR · ${latestYear}</div><div class="metric-value">${cfr === null ? "—" : `${formatRate(cfr)}%`}</div><div class="metric-note">${cfr === null ? "Kasus dan kematian sepadan belum lengkap" : "Kematian ÷ kasus pada rekaman sepadan"}</div></div>
    <div class="epi-metric"><div class="metric-label">${escapeHtml(rateLabel)} tertinggi</div><div class="metric-value">${highest ? formatRate(highest.rate) : "—"}</div><div class="metric-note">${highest ? `${escapeHtml(highest.province)} · per 100.000 penduduk` : "Denominator wilayah/tahun belum cocok"}</div></div>`;

  const trend = years.map((year) => {
    const rows = selected.filter((record) => recordYear(record) === year);
    const values = sumKnown(rows, (record) => usesCases ? record.human?.confirmed : record.human?.deaths);
    const deaths = sumKnown(rows, (record) => record.human?.deaths);
    return { year, value: values.known ? values.total : null, deaths: deaths.known ? deaths.total : null };
  });
  const trendMax = Math.max(...trend.map((row) => row.value || 0), 1);
  $("epi-trend-note").textContent = `${usesCases ? "Kasus" : "Kematian"} dilaporkan menurut tahun publikasi; bukan tanggal onset.`;
  $("epi-trend").innerHTML = trend.map((row) => `
    <div class="trend-item">
      <div class="trend-year">${row.year}</div>
      <div class="trend-track" title="${escapeHtml(formatNumber(row.value))} ${escapeHtml(metricLabel)}"><div class="trend-cases" style="width:${row.value === null ? 0 : Math.max((row.value / trendMax) * 100, 1)}%;"></div></div>
      <div class="trend-value">${escapeHtml(formatNumber(row.value))}<div class="text-muted" style="font-size:9px;font-weight:400;">${row.deaths === null ? "kematian —" : `${formatNumber(row.deaths)} meninggal`}</div></div>
    </div>`).join("");

  const ranking = [...rateRows].sort((a, b) => b.numerator - a.numerator);
  const rankingMax = Math.max(...ranking.map((row) => row.numerator), 1);
  const numeratorTotal = ranking.reduce((sum, row) => sum + row.numerator, 0);
  $("epi-rank-note").textContent = `${latestYear} · proporsi dari total ${metricLabel} yang terekam; laju memakai proyeksi BPS tahun yang sama.`;
  $("epi-ranking").innerHTML = ranking.slice(0, 10).map((row) => {
    const share = percent(row.numerator, numeratorTotal);
    return `<div class="rank-row" title="${escapeHtml(row.province)}: ${formatNumber(row.numerator)} ${escapeHtml(metricLabel)}">
      <div class="rank-name">${escapeHtml(row.province)}</div>
      <div class="rank-track"><div class="rank-fill" style="width:${Math.max((row.numerator / rankingMax) * 100, 1)}%;"></div></div>
      <div class="rank-value">${formatNumber(row.numerator)}<div class="text-muted" style="font-size:9px;font-weight:400;">${share === null ? "—" : `${formatRate(share)}%`} · ${row.rate === null ? "rate —" : formatRate(row.rate)}</div></div>
    </div>`;
  }).join("");

  const checks = [
    ["Sumber primer", (record) => Boolean(safeUrl(record.source_url))],
    ["Koordinat", (record) => numeric(record.lat) !== null && numeric(record.lon) !== null],
    ["Tanggal onset", (record) => Boolean(record.onset)],
    ["Kasus manusia", (record) => numeric(record.human?.confirmed) !== null],
    ["Kematian", (record) => numeric(record.human?.deaths) !== null],
    ["Denominator cocok", (record) => numeric(humanPopulation[provinceName(record.location)]?.[recordYear(record)]) !== null],
  ];
  $("epi-quality").innerHTML = checks.map(([label, check]) => {
    const score = selected.filter(check).length;
    const pct = (score / selected.length) * 100;
    return `<div class="quality-item"><div class="quality-score">${Math.round(pct)}%</div><div class="quality-label">${escapeHtml(label)}<br>${score}/${selected.length} rekaman</div></div>`;
  }).join("");

  const humanSource = denominatorMetadata.human_population_source || {};
  const animalSource = denominatorMetadata.livestock_population_source || {};
  $("human-denominator-note").innerHTML = `<strong>Denominator manusia aktif.</strong> ${rateKnown.length}/${rateRows.length} wilayah ${latestYear} cocok dengan proyeksi BPS. <a href="${escapeHtml(safeUrl(humanSource.url))}" target="_blank" rel="noopener">Buka sumber BPS</a>.`;
  $("animal-denominator-note").innerHTML = `<strong>Denominator ternak tersedia, rate belum dipaksakan.</strong> ${escapeHtml(livestockPopulation.species || "Sapi potong")} ${livestockPopulation.year || "—"}: ${formatNumber(livestockPopulation.values?.Indonesia)} ekor. Numerator AWR PMK bersifat bulanan dan multispecies, sehingga belum memenuhi pasangan numerator–denominator. <a href="${escapeHtml(safeUrl(animalSource.url))}" target="_blank" rel="noopener">Buka sumber Kementan</a>.`;
}

function populateEpiFilters() {
  const diseases = [...new Set(records
    .filter((record) => record.source_id === "kemkes-profile-2024-cases" && record.record_type === "event")
    .map((record) => record.disease).filter(Boolean))].sort((a, b) => a.localeCompare(b, "id"));
  $("epi-disease").innerHTML = diseases.map((disease) => `<option value="${escapeHtml(disease)}"${disease === "Leptospirosis" ? " selected" : ""}>${escapeHtml(disease)}</option>`).join("");
  $("epi-disease").addEventListener("change", renderEpiAnalytics);
  $("epi-apply-map").addEventListener("click", () => {
    resetTimeline();
    state.location = "all";
    state.region = "id";
    state.period = "all";
    state.group = "all";
    state.disease = $("epi-disease").value;
    state.source = "kemkes-profile-2024-cases";
    state.evidence = "confirmed";
    $("f-region").value = state.region;
    $("f-period").value = state.period;
    $("f-group").value = state.group;
    $("f-disease").value = state.disease;
    $("f-source").value = state.source;
    syncEvidence();
    state.selectedId = null;
    render();
    $("map").scrollIntoView({ behavior: "smooth", block: "center" });
  });
}

function renderLatest(list) {
  const latest = [...list].sort((a, b) => (recordDate(b)?.getTime() || 0) - (recordDate(a)?.getTime() || 0)).slice(0, 12);
  if (!latest.length) {
    $("pub-list").innerHTML = '<div class="empty-state">Tidak ada laporan atau sinyal yang sesuai dengan filter.</div>';
    return;
  }
  $("pub-list").innerHTML = latest.map((record) => {
    const url = safeUrl(record.source_url);
    const title = escapeHtml(record.title || record.disease);
    const linkedTitle = url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener">${title}</a>` : title;
    const groupBadges = groupsOf(record).map((group) => `<span class="mini-badge">${escapeHtml(group)}</span>`).join("");
    return `<div class="pub-item">
      <span class="pub-date mono">${escapeHtml(formatDate(record.published))}</span>
      <span class="pub-title">${linkedTitle}<span class="pub-badges"><span class="mini-badge">${escapeHtml(record.record_type === "event" ? "Kejadian" : "Laporan")}</span><span class="mini-badge">${escapeHtml(evidenceLabel(record))}</span>${groupBadges}</span></span>
      <span class="pub-source">${escapeHtml(record.source || "—")}</span>
    </div>`;
  }).join("");
}

function renderRegistry() {
  const body = document.querySelector("#registry-table tbody");
  body.innerHTML = sources.map((source) => {
    const url = safeUrl(source.url);
    const name = escapeHtml(source.name);
    const linkedName = url ? `<a class="source-link" href="${escapeHtml(url)}" target="_blank" rel="noopener">${name}</a>` : name;
    const status = STATUS_LABELS[source.status] || source.status || "Belum diperiksa";
    const recordsCount = numeric(source.records) === null ? "" : ` · ${formatNumber(source.records)} rekaman`;
    return `<tr><td class="registry-name">${linkedName}</td><td>${escapeHtml(source.level || "—")}</td><td>${escapeHtml(ACCESS_LABELS[source.access_level] || source.access_level || "—")}</td><td><strong>${escapeHtml(status)}</strong>${escapeHtml(recordsCount)}<br><span class="text-muted">${escapeHtml(source.note || source.error || "—")}</span></td></tr>`;
  }).join("");
}

function renderMetadata() {
  const generated = formatDate(metadata.generated_at, true);
  $("data-status").textContent = `${formatNumber(metadata.records)} rekaman termuat`;
  $("data-status").classList.add("ready");
  $("data-updated").textContent = `Diperbarui ${generated} · setiap ${metadata.update_interval_hours || 48} jam`;
  const imported = metadata.imported_records || 0;
  const files = metadata.import_files_scanned || 0;
  const errors = metadata.import_validation_errors || 0;
  const warnings = metadata.import_validation_warnings || 0;
  $("import-status").innerHTML = `<strong>${formatNumber(imported)} rekaman aktif</strong> dari ${formatNumber(files)} file; ${formatNumber(errors)} error dan ${formatNumber(warnings)} peringatan validasi. TADs: ${formatNumber(metadata.tads_records || 0)} rekaman (${formatNumber(metadata.tads_confirmed || 0)} terkonfirmasi; ${formatNumber(metadata.tads_rumor || 0)} rumor).`;
}

function populateFilters() {
  const diseaseSelect = $("f-disease");
  const diseases = [...new Set(records.map((record) => record.disease).filter(Boolean))].sort((a, b) => a.localeCompare(b, "id"));
  diseaseSelect.innerHTML = '<option value="all">Semua penyakit</option>' + diseases.map((disease) => `<option value="${escapeHtml(disease)}">${escapeHtml(disease)}</option>`).join("");
  const sourceSelect = $("f-source");
  const activeSources = [...new Map(records.map((record) => [record.source_id, record.source || record.source_id])).entries()].filter(([id]) => id).sort((a, b) => a[1].localeCompare(b[1], "id"));
  sourceSelect.innerHTML = '<option value="all">Semua sumber aktif</option>' + activeSources.map(([id, name]) => `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`).join("");
}

async function start() {
  markerLegend=$("map-legend").innerHTML;
  $("map-legend-float").open=window.innerWidth>700;
  initMap();
  try {
    // The dataset is regenerated every 48 hours. A timestamp query avoids a
    // stale module response from the GitHub Pages/CDN cache after deployment.
    const [payload, denominators] = await Promise.all([
      import(`../data/events.js?ts=${Date.now()}`),
      import(`../data/denominators.js?ts=${Date.now()}`),
    ]);
    metadata = payload.metadata || {};
    sources = Array.isArray(payload.sources) ? payload.sources : [];
    records = Array.isArray(payload.events) ? payload.events : [];
    denominatorMetadata = denominators.denominatorMetadata || {};
    humanPopulation = denominators.humanPopulation || {};
    livestockPopulation = denominators.livestockPopulation || {};
    populateFilters();
    populateEpiFilters();
    bindFilters();
    renderMetadata();
    renderRegistry();
    render();
    renderEpiAnalytics();
    window.setTimeout(() => { if (leafletReady) map.invalidateSize(); }, 100);
  } catch (error) {
    $("data-status").textContent = "Data gagal dimuat";
    $("data-status").classList.add("error");
    $("data-updated").textContent = "Periksa data/events.js dan deployment";
    $("map-caption").textContent = "Dashboard tidak dapat membaca dataset terbaru; peta dasar bukan bukti tidak ada kejadian.";
    if(!leafletReady)$("map").innerHTML = '<div class="empty-state">Dashboard tidak dapat membaca dataset terbaru.</div>';
    $("chart-wrap").innerHTML = '<div class="empty-state">Tidak ada data yang dapat ditampilkan.</div>';
    $("pub-list").innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
  }
}

function locationKey(record) { return String(record.location || "Lokasi tidak tersedia"); }
function monthKey(record) { const date=recordDate(record); return date ? date.toISOString().slice(0,7) : null; }
function monthLabel(key) { if(!key)return "Semua bulan"; return new Intl.DateTimeFormat("id-ID",{year:"numeric",month:"short",timeZone:"UTC"}).format(new Date(key+"-01T00:00:00Z")); }
function eventsOnly(list){ return list.filter(r=>r.record_type==="event"); }
function mappedEvents(list){return eventsOnly(list).filter(r=>numeric(r.lat)!==null&&numeric(r.lon)!==null&&Math.abs(r.lat)<=90&&Math.abs(r.lon)<=180);}
function splitEvidence(list){return {official:list.filter(r=>r.evidence==="confirmed").length,signal:list.filter(r=>r.evidence==="rumor").length};}
function setsForFilters(ignoreLocation=false) {
  const scope=REGION[state.region].scope;
  return records.filter(r=>Array.isArray(r.scopes)&&r.scopes.includes(scope)&&withinPeriod(r)
    &&(state.group==="all"||groupsOf(r).includes(state.group))&&(state.disease==="all"||r.disease===state.disease)
    &&(state.source==="all"||r.source_id===state.source)&&(state.evidence==="all"||r.evidence===state.evidence)
    &&(ignoreLocation||state.location==="all"||locationKey(r)===state.location));
}
function filteredRecords() {
  const list=setsForFilters();
  return state.timelineCutoff ? list.filter(r=>{const key=monthKey(r);return key&&key<=state.timelineCutoff;}) : list;
}
function updateLocationChoices(){
  const options=[...new Set(eventsOnly(setsForFilters(true)).map(locationKey))].sort((a,b)=>a.localeCompare(b,"id"));
  if (state.location!=="all"&&!options.includes(state.location)) state.location="all";
  $("f-location").innerHTML='<option value="all">Semua lokasi</option>'+options.map(v=>`<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join("");
  $("f-location").value=state.location;
}
function updateTimeline(){
  timelineMonths=[...new Set(setsForFilters().map(monthKey).filter(Boolean))].sort();
  if(state.timelineCutoff&&!timelineMonths.includes(state.timelineCutoff))state.timelineCutoff=timelineMonths.filter(m=>m<=state.timelineCutoff).at(-1)||null;
  const slider=$("timeline-range");
  slider.max=String(timelineMonths.length); slider.value=String(state.timelineCutoff?timelineMonths.indexOf(state.timelineCutoff):timelineMonths.length);
  slider.disabled=timelineMonths.length===0;
  $("timeline-play").disabled=timelineMonths.length===0;
  $("timeline-label").textContent=state.timelineCutoff?"s.d. "+monthLabel(state.timelineCutoff):"Semua bulan";
  slider.setAttribute("aria-valuetext",$("timeline-label").textContent);
}
function stopTimeline(){
  if(timelineTimer!==null)clearInterval(timelineTimer);
  timelineTimer=null; $("timeline-play").textContent="▶ Putar"; $("timeline-play").setAttribute("aria-label","Putar linimasa");
}
function resetTimeline(){stopTimeline();state.timelineCutoff=null;}
function timelineAt(index) {
  state.timelineCutoff=(index>=0&&index<timelineMonths.length)?timelineMonths[index]:null;
  state.selectedId=null; render();
}
function playTimeline(){
  if(timelineTimer!==null){stopTimeline();return;}
  if(!timelineMonths.length)return;
  let index=state.timelineCutoff?timelineMonths.indexOf(state.timelineCutoff):0;
  if(index>=timelineMonths.length-1)index=0;
  timelineAt(index);
  $("timeline-play").textContent="Ⅱ Jeda";$("timeline-play").setAttribute("aria-label","Jeda linimasa");
  timelineTimer=setInterval(()=>{index++;if(index>=timelineMonths.length){stopTimeline();timelineAt(timelineMonths.length);return;}timelineAt(index);},850);
}
function updateScope(readList) {
  const region=$("f-region").selectedOptions[0]?.textContent||REGION[state.region].scope;
  const period=$("f-period").selectedOptions[0]?.textContent||state.period;
  const suffix=[state.disease!=="all"?state.disease:"",state.location!=="all"?state.location:"",state.evidence!=="all"?(state.evidence==="confirmed"?"Resmi":"Sinyal"):""].filter(Boolean);
  $("map-scope").textContent=[region,period,...suffix].join(" · ");
  $("analysis-scope").textContent=$("map-scope").textContent+(state.timelineCutoff?" · s.d. "+monthLabel(state.timelineCutoff):"");
  const events=eventsOnly(readList), mapped=mappedEvents(readList), evidence=splitEvidence(events);
  $("map-caption").textContent=`${mapped.length} dari ${events.length} rekaman kejadian dipetakan · ${evidence.official} resmi · ${evidence.signal} sinyal · Linimasa kumulatif pada bulan dengan rekaman (bukan tanggal onset).`;
}
function regionZoom(){const width=map?.getSize().x||1200;return Math.max(1,REGION[state.region].zoom-(width<560?(state.region==="id"?2:1):width<950&&state.region==="id"?1:0));}
function resetMapView(){if(!leafletReady)return; const region=REGION[state.region];lastMapRegion=state.region;map.setView(region.center,regionZoom());}
function cellGroups(list,project,size){
  const groups=new Map();
  for(const record of mappedEvents(list)){
    const p=project(record);
    const key=Math.floor(p.x/size)+":"+Math.floor(p.y/size);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(record);
  }
  return [...groups.values()];
}
function centroid(list){return [list.reduce((s,r)=>s+r.lat,0)/list.length,list.reduce((s,r)=>s+r.lon,0)/list.length];}
function recordTooltip(record){return `<strong>${escapeHtml(record.disease)}</strong><br>${escapeHtml(locationKey(record))}<br>${escapeHtml(evidenceLabel(record))}<br>${escapeHtml(record.source||"—")}<br>Presisi lokasi: ${escapeHtml(precisionLabel(record))}`;}
function precisionLabel(record){return {country:"centroid negara",province:"centroid provinsi",admin1:"wilayah administratif 1",admin2:"wilayah administratif 2",unknown:"tidak diketahui"}[record.location_precision]||String(record.location_precision||"tidak diketahui");}
function listTooltip(group){const s=splitEvidence(group);return `<strong>${group.length} rekaman</strong><br>${s.official} resmi · ${s.signal} sinyal<br>Klik untuk rincian lokasi dan sumber.`;}
function displayMapGroup(group,density){
  const s=splitEvidence(group),coords=centroid(group);
  let icon,tip;
  if(density){
    const size=Math.min(112,38+Math.sqrt(group.length)*15);
    const kind=s.signal&&!s.official?"unverified":"official";
    const label=s.signal&&s.official?`${s.official}+${s.signal}`:String(group.length);
    icon=window.L.divIcon({className:"map-density-icon",html:`<span class="${kind}" title="Resmi ${s.official}; sinyal ${s.signal}">${label}</span>`,iconSize:[size,size],iconAnchor:[size/2,size/2]});
    tip=listTooltip(group);
  }else if(group.length===1){
    const category=categoryOf(group[0]);
    const size=category==="critical"?20:17;
    icon=window.L.divIcon({className:`map-event-icon ${category==="signal"?"signal":""}`,html:`<span style="display:block;width:100%;height:100%;border-radius:${category==="signal"?"1px":"50%"};background:${CATEGORY[category].color}"></span>`,iconSize:[size,size],iconAnchor:[size/2,size/2]});
    tip=recordTooltip(group[0]);
  }else{
    const size=Math.min(53,29+Math.sqrt(group.length)*4);
    icon=window.L.divIcon({className:"map-cluster-icon"+(s.signal&&!s.official?" signal":""),html:`<span>${group.length}</span>`,iconSize:[size,size],iconAnchor:[size/2,size/2]});
    tip=listTooltip(group);
  }
  const title=group.length===1?`${group[0].disease} – ${locationKey(group[0])}`:`${group.length} rekaman, ${s.official} resmi dan ${s.signal} sinyal`;
  const marker=window.L.marker(coords,{icon,title,alt:title,keyboard:true,riseOnHover:true}).addTo(markersLayer);
  marker.bindTooltip(tip,{direction:"top",maxWidth:320});
  marker.on("click",()=>{ if(group.length===1&&!density){state.selectedId=group[0].id;renderDetail(currentList);}else{state.selectedId=null;renderCluster(group);} });
}
function drawMap(){
  if(!leafletReady)return;
  markersLayer.clearLayers();
  const density=state.mapMode==="density",zoom=map.getZoom();
  const groups=cellGroups(currentList,r=>map.project([r.lat,r.lon],zoom),density?75:42);
  for(const group of groups)displayMapGroup(group,density);
}
function renderMap(list){
  currentList=list;
  if(!leafletReady)return;
  if(lastMapRegion!==state.region)resetMapView();
  drawMap();
  $("map-legend").innerHTML=state.mapMode==="density"
    ?'<div class="item"><span class="legend-dot" style="background:#1f6bab"></span>Biru — kepadatan rekaman resmi</div><div class="item"><span class="legend-dot" style="background:#3f8654"></span>Hijau — hanya sinyal</div><div class="item">Angka A+B = resmi + sinyal; ukuran mengikuti jumlah rekaman.</div><div class="item">Bukan insidensi, risiko, atau peta sebaran kasus.</div>'
    :markerLegend+'<div class="item"><span class="legend-dot" style="background:#18303f"></span>Kelompok marker — jumlah rekaman, klik untuk rincian</div>';
}
function focusLocation(location){
  const choices=Array.from($("f-location").options).map(o=>o.value);
  if(!choices.includes(location))return;
  stopTimeline();state.location=location;state.selectedId=null;render();
  const mapped=mappedEvents(currentList);
  if(leafletReady&&mapped.length){const center=centroid(mapped);map.setView(center,Math.max(map.getZoom(),6));}
  $("map").scrollIntoView({behavior:"smooth",block:"center"});
}
function renderCluster(group){
  const s=splitEvidence(group),locs=[...new Set(group.map(locationKey))];
  const location=locs.length===1?locs[0]:`${locs.length} lokasi tercatat`;
  $("detail-panel").innerHTML=`<div class="detail-head"><span class="mono text-muted" style="font-size:11px;">KELOMPOK REKAMAN</span><h2 style="font-size:18px;margin-top:5px;">${escapeHtml(location)}</h2><p class="text-muted" style="font-size:12px;">${group.length} rekaman · ${s.official} resmi · ${s.signal} sinyal</p><div class="detail-quick">${locs.length===1?`<button class="map-small-btn" type="button" data-focus-location="${escapeHtml(location)}">Fokus lokasi</button>`:""}</div></div><div class="detail-block" style="padding:10px 16px;font-size:11px;color:#61707b;">Pilih satu rekaman untuk angka, status bukti, dan sumber. Posisi dapat berupa centroid, bukan titik kasus.</div>${[...group].sort(newestFirst).map(r=>`<button class="location-card" data-record-id="${escapeHtml(r.id)}" type="button"><strong>${escapeHtml(r.disease)} · ${escapeHtml(locationKey(r))}</strong><small>${escapeHtml(formatDate(r.published||r.reported))} · ${escapeHtml(evidenceLabel(r))} · ${escapeHtml(r.source)}</small></button>`).join("")}`;
}
function recordCfr(r){
 const cases=numeric(r.human?.confirmed),deaths=numeric(r.human?.deaths);
 return r.record_type==="event"&&r.evidence==="confirmed"&&r.source_id==="kemkes-profile-2024-cases"&&cases!==null&&deaths!==null&&cases>0&&deaths>=0&&deaths<=cases?100*deaths/cases:null;
}
function showRecord(id,scroll=false){
  if(!currentList.some(r=>r.id===id))return;
  state.selectedId=id;renderDetail(currentList);
  if(scroll)$("map").scrollIntoView({behavior:"smooth",block:"center"});
}
function newestFirst(a,b){return (recordDate(b)?.getTime()||0)-(recordDate(a)?.getTime()||0);}
function countedRows(list,keyFn){
  const groups=new Map();
  for(const r of list){const key=keyFn(r);if(!key)continue;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(r);}
  return [...groups.entries()].map(([key,items])=>({key,items,...splitEvidence(items),total:items.length}));
}
function renderBars(target,groups,locations=false){
  if(!groups.length){$(target).innerHTML='<div class="empty-state">Tidak ada rekaman sesuai filter.</div>';return;}
  const max=Math.max(1,...groups.map(g=>g.total));
  $(target).innerHTML=groups.map(g=>`<div class="intel-row">${locations?`<button type="button" class="intel-location-btn" data-focus-location="${escapeHtml(g.key)}">${escapeHtml(g.key)}</button>`:`<span>${escapeHtml(monthLabel(g.key))}</span>`}<div class="intel-track" role="img" aria-label="${g.official} resmi, ${g.signal} sinyal"><i class="official" style="width:${100*g.official/max}%"></i><i class="unverified" style="width:${100*g.signal/max}%"></i></div><span class="count" title="${g.official} resmi · ${g.signal} sinyal">${g.total}</span></div>`).join("");
}
function renderSectorTable(target,list,sector){
  const human=sector==="human",fields=human?["confirmed","deaths"]:["outbreaks","sick","deaths"];
  const rows=eventsOnly(list).filter(r=>r.evidence==="confirmed"&&fields.some(f=>numeric(r[sector]?.[f])!==null)).sort(newestFirst);
  if(!rows.length){$(target).innerHTML='<div class="empty-state">Angka resmi tidak tersedia untuk filter ini.</div>';return;}
  const headers=human?["Kasus","Meninggal","CFR*"]:["Spesies","Outbreak","Sakit","Mati"];
  const content=rows.slice(0,12).map(r=>{
    const cfr=recordCfr(r),values=human?[formatNumber(r.human?.confirmed),formatNumber(r.human?.deaths),cfr===null?"—":formatRate(cfr)+"%"]:[r.animal?.species||"—",formatNumber(r.animal?.outbreaks),formatNumber(r.animal?.sick),formatNumber(r.animal?.deaths)];
    return `<tr><td><button class="intel-link" type="button" data-record-id="${escapeHtml(r.id)}">${escapeHtml(r.disease)} · ${escapeHtml(locationKey(r))}</button><div class="text-muted" style="font-size:10px;">${escapeHtml(formatDate(r.published||r.reported))} · ${escapeHtml(r.source)}</div></td>${values.map((v,i)=>`<td${!human&&i===0?"":' class="num"'}>${escapeHtml(v)}</td>`).join("")}</tr>`;
  }).join("");
  $(target).innerHTML=`<table class="intel-table"><thead><tr><th>Kejadian</th>${headers.map(h=>`<th>${h}</th>`).join("")}</tr></thead><tbody>${content}</tbody></table><p>Menampilkan ${Math.min(rows.length,12)} dari ${rows.length} rekaman. ${human?"*CFR hanya pada rekaman historis Kemenkes yang struktur kasus/kematiannya telah divalidasi; bukan estimasi gabungan.":"Tidak digabungkan antarspesies atau periode."}</p>`;
}
function renderCurrentAnalytics(list){
  const events=eventsOnly(list),groups=countedRows(events,monthKey).sort((a,b)=>a.key.localeCompare(b.key));
  renderBars("current-trend",groups);
  renderBars("current-locations",countedRows(events,locationKey).sort((a,b)=>b.total-a.total||a.key.localeCompare(b.key)).slice(0,12),true);
  renderSectorTable("current-human",list,"human");
  renderSectorTable("current-animal",list,"animal");
}
function renderWarnings(list){
  const official=eventsOnly(list).filter(r=>r.evidence==="confirmed").sort(newestFirst);
  const signals=list.filter(r=>r.evidence==="rumor").sort(newestFirst);
  $("warning-summary").textContent=`${official.length} rekaman resmi · ${signals.length} sinyal · ${list.filter(r=>r.changed24h).length} perubahan ditandai pipeline`;
  const stale=sources.filter(s=>["stale","error"].includes(s.status));
  $("source-health").textContent=stale.length?"Perlu perhatian data: "+stale.map(s=>s.name+" ("+(STATUS_LABELS[s.status]||s.status)+")").join("; ")+". Data terakhir dipertahankan; ketiadaan rekaman baru bukan bukti tidak ada penyakit.":"Tidak ada sumber berstatus stale/error di snapshot ini; cakupan tetap bergantung pada sumber aktif.";
  const rows=(records,kind)=>records.length?records.slice(0,8).map(r=>`<div class="warning-item"><span class="mini-badge">${escapeHtml(formatDate(r.published||r.reported))}</span><span class="mini-badge">${escapeHtml(evidenceLabel(r))}</span>${r.changed24h?'<span class="mini-badge">Perubahan ditandai pipeline</span>':""}<button class="intel-link" type="button" data-record-id="${escapeHtml(r.id)}">${escapeHtml(r.title||r.disease)}</button><div class="text-muted">${escapeHtml(locationKey(r))} · ${escapeHtml(r.changeType||r.response||kind)} · ${sourceLink(r)}</div></div>`).join(""):'<div class="empty-state">Tidak ada rekaman sesuai filter. Bukan bukti tidak ada kejadian.</div>';
  $("warning-official").innerHTML=rows(official,"Rekaman resmi");
  $("warning-signals").innerHTML=rows(signals,"Perlu verifikasi");
}
function renderStats(list) {
  const events=eventsOnly(list),official=events.filter(r=>r.evidence==="confirmed"),signals=list.filter(r=>r.evidence==="rumor");
  const critical=official.filter(r=>categoryOf(r)==="critical").length;
  const humanRows=official.filter(r=>numeric(r.human?.confirmed)!==null),animalRows=official.filter(r=>numeric(r.animal?.outbreaks)!==null);
  $("stat-active").textContent=formatNumber(official.length);
  $("stat-active-sub").textContent=`${critical} rekaman dengan kematian tercatat`;
  $("stat-rumor").textContent=formatNumber(signals.length);
  $("stat-rumor").nextElementSibling.textContent=`${mappedEvents(signals).length} sinyal dipetakan`;
  $("stat-human").textContent=formatNumber(humanRows.length);
  $("stat-human-sub").textContent="Jumlah rekaman, bukan total kasus; lihat tabel manusia.";
  $("stat-animal").textContent=formatNumber(animalRows.length);
  $("stat-animal").nextElementSibling.textContent="Jumlah rekaman, bukan total outbreak; lihat tabel hewan.";
}
function renderChart(list) {
  const rows=eventsOnly(list).sort(newestFirst);
  if(!rows.length){$("chart-wrap").innerHTML='<div class="empty-state">Tidak ada kejadian sesuai filter.</div>';return;}
  $("chart-wrap").innerHTML=rows.slice(0,16).map(r=>`<button type="button" class="location-card" data-record-id="${escapeHtml(r.id)}"><strong>${escapeHtml(r.disease)} · ${escapeHtml(locationKey(r))}</strong><small>${escapeHtml(formatDate(r.published||r.reported))} · ${escapeHtml(evidenceLabel(r))} · ${escapeHtml(r.source)}</small></button>`).join("")+`<div class="text-muted" style="font-size:11px;padding:10px 16px;">${Math.min(rows.length,16)} dari ${rows.length} rekaman. Angka per kejadian tersedia di panel rincian.</div>`;
}
function render() {
  updateLocationChoices();
  updateTimeline();
  const list=filteredRecords();
  if(state.selectedId&&!list.some(r=>r.id===state.selectedId))state.selectedId=null;
  updateScope(list);
  renderStats(list);
  renderMap(list);
  renderDetail(list);
  renderChart(list);
  renderLatest(list);
  renderCurrentAnalytics(list);
  renderWarnings(list);
}
function syncEvidence(){
  document.querySelectorAll(".evidence-chip").forEach(chip=>{const active=chip.dataset.ev===state.evidence;chip.classList.toggle("on",active);chip.setAttribute("aria-pressed",String(active));});
}
function bindFilters() {
  const bindings=[["f-region","region"],["f-period","period"],["f-group","group"],["f-disease","disease"],["f-source","source"],["f-location","location"]];
  for(const [id,key] of bindings)$(id).addEventListener("change",ev=>{
    resetTimeline();state[key]=ev.target.value;state.selectedId=null;
    if(key==="region")state.location="all";
    render();
  });
  document.querySelectorAll(".evidence-chip").forEach(chip=>chip.addEventListener("click",()=>{
    resetTimeline();state.evidence=chip.dataset.ev;state.selectedId=null;syncEvidence();render();
  }));
  syncEvidence();
  $("timeline-range").addEventListener("input",event=>{stopTimeline();timelineAt(Number(event.target.value));});
  $("timeline-play").addEventListener("click",playTimeline);
  $("mode-markers").addEventListener("click",()=>setMapMode("markers"));
  $("mode-density").addEventListener("click",()=>setMapMode("density"));
  $("map-reset").addEventListener("click",()=>{resetMapView();state.selectedId=null;renderDetail(currentList);});
  $("detail-close").addEventListener("click",closeDetail);
  document.addEventListener("keydown",ev=>{if(ev.key==="Escape"&&$("detail-panel").querySelector(".detail-head"))closeDetail();});
  document.addEventListener("click",ev=>{
    const button=ev.target.closest("button[data-record-id],button[data-focus-location]");
    if(!button)return;
    if(button.dataset.focusLocation){focusLocation(button.dataset.focusLocation);return;}
    const scroll=!$("detail-panel").contains(button);
    showRecord(button.dataset.recordId,scroll);
  });
  $("map-filters").addEventListener("toggle",()=>{if(leafletReady)window.setTimeout(()=>map.invalidateSize(),50);});
}
function setMapMode(mode){
  state.mapMode=mode;state.selectedId=null;renderDetail(currentList);
  $("mode-markers").setAttribute("aria-pressed",String(mode==="markers"));
  $("mode-density").setAttribute("aria-pressed",String(mode==="density"));
  renderMap(currentList);
}
function closeDetail(){
  state.selectedId=null;
  $("detail-panel").replaceChildren();
  $("map").focus({preventScroll:true});
}

start();
