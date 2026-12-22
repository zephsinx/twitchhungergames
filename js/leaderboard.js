const ROW_HEIGHT = 40;
const OVERSCAN = 8;
const OVERLAY_BG = "#222222";
const STATUS_RANK = { Alive: 0, Unknown: 1, Dead: 2 };

const COLUMNS = {
  game: [
    { key: "rank", label: "#", sortable: false, right: true },
    { key: "username", label: "Name", sortable: true },
    { key: "status", label: "Status", sortable: true },
    { key: "kills", label: "Kills", sortable: true, right: true },
    { key: "wins", label: "Wins", sortable: true, right: true },
    { key: "daysSurvived", label: "Days", sortable: true, right: true },
  ],
  alltime: [
    { key: "rank", label: "#", sortable: false, right: true },
    { key: "username", label: "Name", sortable: true },
    { key: "wins", label: "Wins", sortable: true, right: true },
    { key: "kills", label: "Kills", sortable: true, right: true },
    { key: "deaths", label: "Deaths", sortable: true, right: true },
    { key: "maxDays", label: "Max Days", sortable: true, right: true },
    { key: "totalDays", label: "Total Days", sortable: true, right: true },
  ],
};

const nameCollator = new Intl.Collator(undefined, {
  sensitivity: "base",
  numeric: true,
});

const contrastColorCache = new Map();

let isOpen = false;
let activeMode = "alltime";
let renderedHeaderMode = null;
let searchQuery = "";
let allItems = [];
let filteredItems = [];
let lastStartIdx = -1;
let lastEndIdx = -1;
let scrollRafId = null;
let refreshRafId = null;

const sortByMode = {
  game: { key: null, asc: true },
  alltime: { key: null, asc: true },
};

const els = {};

function cacheElements() {
  els.overlay = document.getElementById("leaderboardOverlay");
  els.closeBtn = document.getElementById("closeOverlay");
  els.openBtn = document.getElementById("leaderboardButton");
  els.tabs = document.getElementById("leaderboardTabs");
  els.tabButtons = els.tabs
    ? Array.from(els.tabs.querySelectorAll(".leaderboard-tab"))
    : [];
  els.searchInput = document.getElementById("leaderboardSearch");
  els.countEl = document.getElementById("leaderboardCount");
  els.grid = document.getElementById("leaderboardGrid");
  els.head = document.getElementById("leaderboardHead");
  els.viewport = document.getElementById("leaderboardViewport");
  els.spacer = document.getElementById("leaderboardSpacer");
  els.rows = document.getElementById("leaderboardRows");
  els.emptyEl = document.getElementById("leaderboardEmpty");
  els.clearBtn = document.getElementById("clearLeaderboardButton");
}

function getContrastColor(rawColor) {
  const color = rawColor || "#ffffff";
  const cached = contrastColorCache.get(color);
  if (cached) {
    return cached;
  }
  const adjusted =
    typeof window.ensureContrast === "function"
      ? window.ensureContrast(color, OVERLAY_BG, 4.5)
      : color;
  contrastColorCache.set(color, adjusted);
  return adjusted;
}

function isDeathRevealed(p, currentPhaseNumber) {
  return (
    (p.deathPhaseNumber ?? 0) < currentPhaseNumber ||
    Boolean(window.revealedDeaths?.has(p.username))
  );
}

function buildGameItems() {
  const participants = window.participants || [];
  const globalStats = window.globalStats || {};
  const globalColors = window.globalColors || {};
  const currentPhaseNumber = window.currentPhaseNumber || 0;
  const currentDay = window.currentDay || 1;
  const isPostNightAdvance =
    currentDay > 1 &&
    window.stage === 1 &&
    window.currentPhaseType !== "finale";
  const unknownDaysSurvived = isPostNightAdvance ? currentDay - 1 : currentDay;
  const getDisplayName =
    typeof window.getDisplayName === "function"
      ? window.getDisplayName
      : (u) => u;

  return participants.map((p) => {
    const username = p.username;
    const displayName = getDisplayName(username);
    const globalStat = globalStats[username];

    let status;
    if (p.alive) {
      const lastRevealedPhase = window.revealedAlive?.get(username);
      const isHidden = window.hiddenEventParticipants?.has(username);
      status =
        lastRevealedPhase === currentPhaseNumber || isHidden
          ? "Alive"
          : "Unknown";
    } else {
      status = isDeathRevealed(p, currentPhaseNumber) ? "Dead" : "Unknown";
    }

    let daysSurvived;
    if (status === "Alive") {
      daysSurvived = currentDay;
    } else if (status === "Dead") {
      daysSurvived = p.deathDay || currentDay - 1;
    } else {
      daysSurvived = unknownDaysSurvived;
    }

    const lowerName = displayName.toLowerCase();
    const searchText =
      displayName === username
        ? lowerName
        : `${lowerName} ${username.toLowerCase()}`;

    return {
      username,
      displayName,
      searchText,
      rawColor: globalColors[username] || p.color || "#ffffff",
      status,
      kills: p.revealedKills || 0,
      wins: globalStat ? globalStat.wins || 0 : 0,
      daysSurvived,
      rank: 0,
    };
  });
}

function buildAllTimeItems() {
  const globalStats = window.globalStats || {};
  const globalColors = window.globalColors || {};
  const unrevealedByUser = new Map();

  if (window.gameStarted === true) {
    const currentPhaseNumber = window.currentPhaseNumber || 0;
    for (const p of window.participants || []) {
      const hiddenKills = Math.max(0, (p.kills || 0) - (p.revealedKills || 0));
      const hiddenDeaths =
        !p.alive && !isDeathRevealed(p, currentPhaseNumber) ? 1 : 0;
      if (hiddenKills > 0 || hiddenDeaths > 0) {
        unrevealedByUser.set(p.username, {
          kills: hiddenKills,
          deaths: hiddenDeaths,
        });
      }
    }
  }

  return Object.entries(globalStats).map(([username, stats]) => {
    const hidden = unrevealedByUser.get(username);
    return {
      username,
      displayName: username,
      searchText: username.toLowerCase(),
      rawColor: globalColors[username] || "#ffffff",
      wins: stats.wins || 0,
      kills: Math.max(0, (stats.kills || 0) - (hidden ? hidden.kills : 0)),
      deaths: Math.max(0, (stats.deaths || 0) - (hidden ? hidden.deaths : 0)),
      maxDays: stats.maxDays || 0,
      totalDays: stats.totalDays || 0,
      rank: 0,
    };
  });
}

function sortItems(items, mode) {
  const sort = sortByMode[mode];
  const key = sort.key;
  const dir = sort.asc ? 1 : -1;

  if (!key) {
    if (mode === "game") {
      items.sort(
        (a, b) =>
          STATUS_RANK[a.status] - STATUS_RANK[b.status] ||
          b.kills - a.kills ||
          nameCollator.compare(a.displayName, b.displayName)
      );
    } else {
      items.sort(
        (a, b) =>
          b.wins - a.wins ||
          b.kills - a.kills ||
          b.maxDays - a.maxDays ||
          nameCollator.compare(a.displayName, b.displayName)
      );
    }
  } else if (key === "username") {
    items.sort(
      (a, b) => dir * nameCollator.compare(a.displayName, b.displayName)
    );
  } else if (mode === "game" && key === "status") {
    items.sort(
      (a, b) =>
        dir * (STATUS_RANK[a.status] - STATUS_RANK[b.status]) ||
        b.kills - a.kills ||
        nameCollator.compare(a.displayName, b.displayName)
    );
  } else {
    items.sort(
      (a, b) =>
        dir * ((a[key] || 0) - (b[key] || 0)) ||
        nameCollator.compare(a.displayName, b.displayName)
    );
  }

  for (let i = 0; i < items.length; i++) {
    items[i].rank = i + 1;
  }
}

function updateSortIndicators() {
  const sort = sortByMode[activeMode];
  els.head.querySelectorAll(".leaderboard-head-cell").forEach((cell) => {
    const key = cell.dataset.key;
    const isSorted = Boolean(key && sort.key === key);
    cell.classList.toggle("sort-asc", isSorted && sort.asc);
    cell.classList.toggle("sort-desc", isSorted && !sort.asc);
    if (cell.dataset.sortable === "true") {
      cell.setAttribute(
        "aria-sort",
        isSorted ? (sort.asc ? "ascending" : "descending") : "none"
      );
    }
  });
}

function ensureHeaders(mode) {
  els.grid.classList.toggle("mode-game", mode === "game");
  els.grid.classList.toggle("mode-alltime", mode === "alltime");

  if (renderedHeaderMode === mode) {
    updateSortIndicators();
    return;
  }

  renderedHeaderMode = mode;
  const row = document.createElement("div");
  row.className = "leaderboard-head-row";
  row.setAttribute("role", "row");

  COLUMNS[mode].forEach((col) => {
    const cell = document.createElement("div");
    cell.className = col.right
      ? "leaderboard-head-cell align-right"
      : "leaderboard-head-cell";
    cell.setAttribute("role", "columnheader");
    cell.dataset.key = col.key;
    cell.dataset.sortable = col.sortable ? "true" : "false";

    if (col.sortable) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "leaderboard-sort-btn";
      btn.textContent = col.label;
      btn.addEventListener("click", () => handleSortClick(col.key));
      cell.appendChild(btn);
    } else {
      cell.textContent = col.label;
    }

    row.appendChild(cell);
  });

  els.head.replaceChildren(row);
  updateSortIndicators();
}

function handleSortClick(key) {
  const sort = sortByMode[activeMode];
  if (sort.key === key) {
    sort.asc = !sort.asc;
  } else {
    sort.key = key;
    sort.asc = key === "username" || key === "status";
  }

  sortItems(allItems, activeMode);
  updateSortIndicators();
  applyFilter(true);
}

function updateModeUI(isGameActive) {
  els.tabs.hidden = !isGameActive;
  els.tabButtons.forEach((btn) => {
    const selected = btn.dataset.mode === activeMode;
    btn.classList.toggle("active", selected);
    btn.setAttribute("aria-selected", selected ? "true" : "false");
  });

  els.clearBtn.style.display = isGameActive ? "none" : "inline-block";
  if (!isGameActive) {
    const hasStats =
      Object.keys(window.globalStats || {}).length > 0 ||
      Object.keys(window.globalColors || {}).length > 0;
    els.clearBtn.disabled = !hasStats;
  }
}

function syncHeaderScrollbarPadding() {
  const scrollbarWidth = els.viewport.offsetWidth - els.viewport.clientWidth;
  els.head.style.paddingRight = `${Math.max(0, scrollbarWidth)}px`;
}

function updateCountLabel() {
  const total = allItems.length;
  const shown = filteredItems.length;
  if (!searchQuery.trim()) {
    els.countEl.textContent = `${total.toLocaleString()} ${total === 1 ? "player" : "players"}`;
  } else {
    els.countEl.textContent = `${shown.toLocaleString()} / ${total.toLocaleString()} players`;
  }
}

function createCell(text, extraClass = "") {
  const cell = document.createElement("div");
  cell.className = extraClass
    ? `leaderboard-cell ${extraClass}`
    : "leaderboard-cell";
  cell.setAttribute("role", "cell");
  cell.textContent = String(text);
  return cell;
}

function createRowElement(item, mode) {
  const row = document.createElement("div");
  row.className = "leaderboard-row";
  row.setAttribute("role", "row");

  row.appendChild(createCell(item.rank, "leaderboard-rank align-right"));

  const nameCell = createCell(item.displayName, "leaderboard-name");
  nameCell.title = item.displayName;
  nameCell.style.color = getContrastColor(item.rawColor);
  row.appendChild(nameCell);

  if (mode === "game") {
    let statusClass = "";
    if (item.status === "Dead") {
      statusClass = "status-dead";
      row.classList.add("row-dead");
    } else if (item.status === "Unknown") {
      statusClass = "status-unknown";
    }
    row.appendChild(createCell(item.status, statusClass));
    row.appendChild(createCell(item.kills, "align-right"));
    row.appendChild(createCell(item.wins, "align-right"));
    row.appendChild(
      createCell(
        `${item.daysSurvived} ${item.daysSurvived === 1 ? "day" : "days"}`,
        "align-right"
      )
    );
  } else {
    for (const val of [
      item.wins,
      item.kills,
      item.deaths,
      item.maxDays,
      item.totalDays,
    ]) {
      row.appendChild(createCell(val, "align-right"));
    }
  }

  return row;
}

function renderVisibleRows(force = false) {
  if (!isOpen) return;

  const total = filteredItems.length;
  if (total === 0) {
    els.rows.textContent = "";
    els.spacer.style.height = "0px";
    const trimmed = searchQuery.trim();
    els.emptyEl.textContent = trimmed
      ? `No players matching "${trimmed}".`
      : activeMode === "game"
        ? "No active players in this game."
        : "No leaderboard data yet.";
    els.emptyEl.hidden = false;
    lastStartIdx = -1;
    lastEndIdx = -1;
    syncHeaderScrollbarPadding();
    return;
  }

  els.emptyEl.hidden = true;

  const totalHeight = total * ROW_HEIGHT;
  els.spacer.style.height = `${totalHeight}px`;

  const viewportHeight = els.viewport.clientHeight || 400;
  const maxScroll = Math.max(0, totalHeight - viewportHeight);
  const scrollTop = Math.min(els.viewport.scrollTop, maxScroll);

  const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const visibleCount = Math.ceil(viewportHeight / ROW_HEIGHT);
  const endIdx = Math.min(total, startIdx + visibleCount + OVERSCAN * 2);

  if (!force && startIdx === lastStartIdx && endIdx === lastEndIdx) {
    return;
  }

  lastStartIdx = startIdx;
  lastEndIdx = endIdx;

  els.rows.style.transform = `translateY(${startIdx * ROW_HEIGHT}px)`;

  const fragment = document.createDocumentFragment();
  for (let i = startIdx; i < endIdx; i++) {
    fragment.appendChild(createRowElement(filteredItems[i], activeMode));
  }
  els.rows.replaceChildren(fragment);
  if (force) {
    syncHeaderScrollbarPadding();
  }
}

function applyFilter(resetScroll = false) {
  const query = searchQuery.trim().toLowerCase();
  filteredItems = query
    ? allItems.filter((item) => item.searchText.includes(query))
    : allItems;

  updateCountLabel();
  if (resetScroll) {
    els.viewport.scrollTop = 0;
  }
  renderVisibleRows(true);
}

function renderLeaderboard() {
  if (!els.overlay) return;

  const isGameActive = window.gameStarted === true;
  if (!isGameActive && activeMode === "game") {
    activeMode = "alltime";
  }

  isOpen = true;
  els.overlay.style.display = "flex";

  updateModeUI(isGameActive);
  ensureHeaders(activeMode);

  allItems = activeMode === "game" ? buildGameItems() : buildAllTimeItems();
  sortItems(allItems, activeMode);
  applyFilter(false);
}

function showLeaderboard() {
  if (!els.overlay) return;

  activeMode = window.gameStarted === true ? "game" : "alltime";
  sortByMode.game = { key: null, asc: true };
  sortByMode.alltime = { key: null, asc: true };
  searchQuery = "";
  els.searchInput.value = "";
  els.viewport.scrollTop = 0;
  renderLeaderboard();
  els.searchInput.focus();
}

function closeLeaderboard() {
  const wasOpen = isOpen;
  isOpen = false;
  if (scrollRafId !== null) {
    cancelAnimationFrame(scrollRafId);
    scrollRafId = null;
  }
  if (refreshRafId !== null) {
    cancelAnimationFrame(refreshRafId);
    refreshRafId = null;
  }
  els.overlay.style.display = "none";
  els.rows.textContent = "";
  els.spacer.style.height = "0px";
  allItems = [];
  filteredItems = [];
  lastStartIdx = -1;
  lastEndIdx = -1;
  if (wasOpen) {
    els.openBtn.focus();
  }
}

function refreshLeaderboardIfOpen() {
  if (!isOpen || refreshRafId !== null) return;
  refreshRafId = requestAnimationFrame(() => {
    refreshRafId = null;
    if (isOpen) {
      renderLeaderboard();
    }
  });
}

function refreshJoinedPlayerTooltips() {
  if (typeof window.getUserTooltipText !== "function") return;
  const playersGrid = document.getElementById("playersGrid");
  if (!playersGrid) return;
  playersGrid.querySelectorAll(".player").forEach((el) => {
    const username = el.dataset.username;
    const tooltipBox = el.querySelector(".tooltip-box");
    if (username && tooltipBox) {
      tooltipBox.textContent = window.getUserTooltipText(username, 0, 0);
    }
  });
}

function clearLeaderboard() {
  if (
    !confirm(
      "Are you sure you want to clear all leaderboard data? This action cannot be undone."
    )
  ) {
    return;
  }
  window.globalStats = {};
  window.globalColors = {};
  contrastColorCache.clear();
  if (typeof window.saveGlobalStats === "function") {
    window.saveGlobalStats();
  }
  if (typeof window.saveGlobalColors === "function") {
    window.saveGlobalColors();
  }
  refreshJoinedPlayerTooltips();
  searchQuery = "";
  if (els.searchInput) {
    els.searchInput.value = "";
  }
  if (els.viewport) {
    els.viewport.scrollTop = 0;
  }
  renderLeaderboard();
}

function initLeaderboard() {
  cacheElements();
  if (!els.overlay) return;

  els.openBtn.addEventListener("click", showLeaderboard);
  els.closeBtn.addEventListener("click", closeLeaderboard);

  els.overlay.addEventListener("click", (e) => {
    if (e.target === els.overlay) {
      closeLeaderboard();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && isOpen) {
      closeLeaderboard();
    }
  });

  els.clearBtn.addEventListener("click", clearLeaderboard);

  els.tabButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextMode = btn.dataset.mode;
      if (!nextMode || nextMode === activeMode) return;
      if (nextMode === "game" && window.gameStarted !== true) return;
      activeMode = nextMode;
      els.viewport.scrollTop = 0;
      renderLeaderboard();
    });
  });

  els.searchInput.addEventListener("input", () => {
    searchQuery = els.searchInput.value;
    applyFilter(true);
  });

  els.viewport.addEventListener(
    "scroll",
    () => {
      if (!isOpen || scrollRafId !== null) return;
      scrollRafId = requestAnimationFrame(() => {
        scrollRafId = null;
        renderVisibleRows(false);
      });
    },
    { passive: true }
  );

  window.addEventListener("resize", () => {
    if (isOpen) {
      renderVisibleRows(true);
    }
  });
}

initLeaderboard();

window.refreshLeaderboardIfOpen = refreshLeaderboardIfOpen;
