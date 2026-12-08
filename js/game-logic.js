import {
  BLOODBATH_PHASE_WEIGHT_MULTIPLIER,
  DAY_NIGHT_PHASE_WEIGHT_MULTIPLIER,
  STATEFUL_EVENT_WEIGHT_MULTIPLIER,
  WITHIN_GAME_HISTORY_WINDOW,
  FINALE_THRESHOLD,
  FINALE_FLOOR,
  normalizeEventMessage,
  resolveInlineVariations,
  getWithinGameDecayFactor,
  canSatisfyState,
  pickPlayersForAction,
  applyEventStateChanges,
} from "./event-state.js";

const RENDER_DELAY = 10;
const CROSS_GAME_DECAY = [0.22, 0.45, 0.72];
const CROSS_GAME_MEMORY_WINDOW = CROSS_GAME_DECAY.length + 1;

if (window.currentPhaseNumber === undefined) {
  window.currentPhaseNumber = 0;
}
if (window.eventsUsedThisPhase === undefined) {
  window.eventsUsedThisPhase = new Set();
}
if (window.recentEventUsage === undefined) {
  window.recentEventUsage = {};
}

function getCrossGameHistoryKey() {
  const prefix =
    (window.themeConfig && window.themeConfig.storagePrefix) || "game";
  return `${prefix}CrossGameEventHistory`;
}

function loadCrossGameHistory() {
  const empty = {
    gameNumber: 0,
    eventLastGame: {},
    recentFeastIndices: [],
    recentArenaIndices: [],
  };
  try {
    const raw = sessionStorage.getItem(getCrossGameHistoryKey());
    if (!raw) return empty;
    const parsed = JSON.parse(raw);
    return {
      gameNumber: typeof parsed.gameNumber === "number" ? parsed.gameNumber : 0,
      eventLastGame:
        parsed.eventLastGame && typeof parsed.eventLastGame === "object"
          ? parsed.eventLastGame
          : {},
      recentFeastIndices: Array.isArray(parsed.recentFeastIndices)
        ? parsed.recentFeastIndices
        : [],
      recentArenaIndices: Array.isArray(parsed.recentArenaIndices)
        ? parsed.recentArenaIndices
        : [],
    };
  } catch {
    return empty;
  }
}

function saveCrossGameHistory(history) {
  const cutoff = history.gameNumber - CROSS_GAME_MEMORY_WINDOW;
  const pruned = {};
  Object.entries(history.eventLastGame).forEach(([key, gameNum]) => {
    if (gameNum > cutoff) {
      pruned[key] = gameNum;
    }
  });
  history.eventLastGame = pruned;
  try {
    sessionStorage.setItem(getCrossGameHistoryKey(), JSON.stringify(history));
  } catch {
    return;
  }
}

function initGameSessionState() {
  const history = loadCrossGameHistory();
  history.gameNumber += 1;
  saveCrossGameHistory(history);
  window.crossGameHistory = history;
  window.usedFeastIndices = [...history.recentFeastIndices];
  window.usedArenaIndices = [...history.recentArenaIndices];
  window.currentPhaseNumber = 0;
  window.eventsUsedThisPhase = new Set();
  window.recentEventUsage = {};
}

function ensureCrossGameHistory() {
  if (!window.crossGameHistory) {
    window.crossGameHistory = loadCrossGameHistory();
  }
  return window.crossGameHistory;
}

function hasKiller(event) {
  return Array.isArray(event.killer) && event.killer.length > 0;
}

function getFinalePhaseData(eventsData) {
  return (
    eventsData.finale || {
      title: "The Finale",
      description: "Only a few remain. Nowhere left to hide.",
      color: "#ff4444",
      nonfatal: [],
      fatal: [],
    }
  );
}

function getFallbackFinalePool(eventsData, fatal) {
  const key = fatal ? "fatal" : "nonfatal";
  return [eventsData.day, eventsData.night, eventsData.generic].flatMap(
    (src) => src?.[key] || []
  );
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getDecayedWeight(
  event,
  baseWeight,
  currentPhaseNumber,
  allowSamePhaseReuse = false
) {
  if (!event || !event.msg) {
    return baseWeight;
  }

  const normalizedMsg = normalizeEventMessage(event.msg);
  const currentPhaseSet = window.eventsUsedThisPhase || new Set();
  const recentUsage = window.recentEventUsage || {};

  if (!allowSamePhaseReuse && currentPhaseSet.has(normalizedMsg)) {
    return 0;
  }

  let effectiveWeight = baseWeight;
  const usagePhases = recentUsage[normalizedMsg];
  if (usagePhases && usagePhases.length > 0) {
    const mostRecentPhase = Math.max(...usagePhases);
    const phasesSinceLastUse = currentPhaseNumber - mostRecentPhase;
    const decayFactor = getWithinGameDecayFactor(phasesSinceLastUse);

    const cutoffPhase = currentPhaseNumber - WITHIN_GAME_HISTORY_WINDOW;
    recentUsage[normalizedMsg] = usagePhases.filter(
      (phase) => phase > cutoffPhase
    );
    if (recentUsage[normalizedMsg].length === 0) {
      delete recentUsage[normalizedMsg];
    }
    effectiveWeight *= decayFactor;
  } else {
    const history = ensureCrossGameHistory();
    const lastGame = history.eventLastGame[normalizedMsg];
    if (typeof lastGame === "number") {
      const gamesAgo = history.gameNumber - lastGame;
      if (gamesAgo >= 1 && gamesAgo <= CROSS_GAME_DECAY.length) {
        effectiveWeight *= CROSS_GAME_DECAY[gamesAgo - 1];
      }
    }
  }

  return effectiveWeight;
}

function getStepType(isDay) {
  const currentDay = window.currentDay || 1;
  const daysSinceEvent = window.daysSinceEvent || 0;

  // Prevent arena or feast on day 1 and night 1 to have a "normal" day after the bloodbath
  if (currentDay === 1) {
    window.daysSinceEvent = (window.daysSinceEvent || 0) + 1;
    return isDay ? "day" : "night";
  }

  if (isDay) {
    const feastChance = Math.min(8 + daysSinceEvent * 3, 30);
    if (Math.random() * 100 < feastChance) {
      window.daysSinceEvent = 0;
      return "feast";
    }
  }

  const arenaChance = Math.min(6 + daysSinceEvent * 2, 25);
  if (Math.random() * 100 < arenaChance) {
    window.daysSinceEvent = 0;
    return "arena";
  }

  window.daysSinceEvent = (window.daysSinceEvent || 0) + 1;
  return isDay ? "day" : "night";
}

function markEventRevealed(evEl) {
  evEl.classList.add("revealed");
  const killed = JSON.parse(evEl.dataset.killedUsernames || "[]");
  const eventParticipants = JSON.parse(
    evEl.dataset.participantUsernames || "[]"
  );

  if (window.revealedDeaths) {
    killed.forEach((username) => window.revealedDeaths.add(username));
  }

  if (window.revealedAlive) {
    const aliveParticipants = eventParticipants.filter(
      (u) => !killed.includes(u)
    );
    const currentPhaseNumber = window.currentPhaseNumber || 0;
    aliveParticipants.forEach((username) =>
      window.revealedAlive.set(username, currentPhaseNumber)
    );
  }

  if (evEl.dataset.killerCounts) {
    const killerCounts = JSON.parse(evEl.dataset.killerCounts);
    const allParticipants = window.participants || [];
    Object.entries(killerCounts).forEach(([username, count]) => {
      const killer = allParticipants.find((p) => p.username === username);
      if (killer) {
        killer.revealedKills = (killer.revealedKills || 0) + count;
      }
    });
  }
}

function revealAllUnrevealedEvents() {
  const eventLog = document.getElementById("eventLog");
  if (!eventLog) return;

  const unrevealedEvents = eventLog.querySelectorAll(".event:not(.revealed)");
  unrevealedEvents.forEach((evEl) => markEventRevealed(evEl));
  if (typeof window.updateProceedButton === "function") {
    window.updateProceedButton();
  }
}

async function runPhase(type) {
  const eventLog = document.getElementById("eventLog");
  const phaseDesc = document.getElementById("phaseDesc");
  const dayDisplay = document.getElementById("dayDisplay");
  const eventsData = window.eventsData;
  const currentDay = window.currentDay || 1;

  revealAllUnrevealedEvents();

  window.currentPhaseNumber = (window.currentPhaseNumber || 0) + 1;
  window.eventsUsedThisPhase = new Set();
  window.hiddenEventParticipants = new Set();

  eventLog.innerHTML = "";
  let step = type;
  if (type === "day" || type === "night") {
    window.currentPhaseType = getStepType(type === "day");
    step = window.currentPhaseType;
  } else {
    window.currentPhaseType = type;
  }
  if (step === "feast") {
    if (!window.usedFeastIndices) {
      window.usedFeastIndices = [];
    }
    const feastEvents = Array.isArray(eventsData.feast)
      ? eventsData.feast
      : [eventsData.feast];
    let availableFeastIndices = feastEvents
      .map((_, idx) => idx)
      .filter((idx) => !window.usedFeastIndices.includes(idx));

    if (availableFeastIndices.length === 0) {
      window.usedFeastIndices = [];
      availableFeastIndices = feastEvents.map((_, idx) => idx);
    }

    const randomIndex =
      availableFeastIndices[
        Math.floor(Math.random() * availableFeastIndices.length)
      ];
    window.usedFeastIndices.push(randomIndex);
    const history = ensureCrossGameHistory();
    history.recentFeastIndices = [...window.usedFeastIndices];
    saveCrossGameHistory(history);
    const ev = feastEvents[randomIndex];
    phaseDesc.textContent = ev.description;
    dayDisplay.textContent = ev.title;
    const eventColor = ev.color || "#ffffff";
    dayDisplay.style.color = window.ensureContrast
      ? window.ensureContrast(eventColor, "#121212", 3.0)
      : eventColor;
    await runEvents(ev);
  } else if (step === "arena") {
    if (!window.usedArenaIndices) {
      window.usedArenaIndices = [];
    }
    let availableArenaIndices = eventsData.arena
      .map((_, idx) => idx)
      .filter((idx) => !window.usedArenaIndices.includes(idx));

    if (availableArenaIndices.length === 0) {
      window.usedArenaIndices = [];
      availableArenaIndices = eventsData.arena.map((_, idx) => idx);
    }

    const randomIndex =
      availableArenaIndices[
        Math.floor(Math.random() * availableArenaIndices.length)
      ];
    window.usedArenaIndices.push(randomIndex);
    const history = ensureCrossGameHistory();
    history.recentArenaIndices = [...window.usedArenaIndices];
    saveCrossGameHistory(history);
    const ev = eventsData.arena[randomIndex];
    phaseDesc.textContent = ev.description;
    dayDisplay.textContent = ev.title;
    const eventColor = ev.color || "#ffffff";
    dayDisplay.style.color = window.ensureContrast
      ? window.ensureContrast(eventColor, "#121212", 3.0)
      : eventColor;
    await runEvents(ev);
  } else if (step === "finale") {
    const ev = getFinalePhaseData(eventsData);
    phaseDesc.textContent = ev.description || "";
    dayDisplay.textContent = ev.title.replace("{0}", currentDay);
    const eventColor = ev.color || "#ff4444";
    dayDisplay.style.color = window.ensureContrast
      ? window.ensureContrast(eventColor, "#121212", 3.0)
      : eventColor;
    await runFinaleEvents(ev);
  } else {
    const ev = eventsData[step];
    phaseDesc.textContent = ev.description || "";
    dayDisplay.textContent = ev.title.replace(
      "{0}",
      step === "bloodbath" ? "" : currentDay
    );
    let eventColor;
    if (step === "night") {
      eventColor = window.themeConfig?.nightPhaseColor || "#88ccff";
    } else {
      eventColor = ev.color || "#ffffff";
    }
    dayDisplay.style.color = window.ensureContrast
      ? window.ensureContrast(eventColor, "#121212", 3.0)
      : eventColor;
    await runEvents(ev);
  }
  const killedThisDay = window.killedThisDay || [];
  window.consecutiveNoDeaths =
    killedThisDay.length === 0 ? (window.consecutiveNoDeaths || 0) + 1 : 0;
}

function selectWeightedAction(
  pool,
  { phasePoolSet = null, phaseWeightMultiplier = 1 } = {}
) {
  const currentPhaseNumber = window.currentPhaseNumber || 0;

  const applyWeights = (allowSamePhaseReuse) => {
    let total = 0;
    pool.forEach((action) => {
      let baseWeight = action.weight !== undefined ? action.weight : 1;
      if (phaseWeightMultiplier !== 1 && phasePoolSet?.has(action)) {
        baseWeight *= phaseWeightMultiplier;
      }
      if (action.requires) {
        baseWeight *= STATEFUL_EVENT_WEIGHT_MULTIPLIER;
      }
      const decayedWeight = getDecayedWeight(
        action,
        baseWeight,
        currentPhaseNumber,
        allowSamePhaseReuse
      );
      action._effectiveWeight = decayedWeight <= 0 ? 0 : decayedWeight;
      total += action._effectiveWeight;
    });
    return total;
  };

  let totalWeight = applyWeights(false);
  if (totalWeight <= 0) {
    totalWeight = applyWeights(true);
  }

  if (totalWeight <= 0) {
    console.error("All events have zero or negative weight");
    return null;
  }

  const random = Math.random() * totalWeight;
  let cumulative = 0;
  let action = null;

  for (const candidate of pool) {
    cumulative += candidate._effectiveWeight;
    if (random <= cumulative) {
      action = candidate;
      break;
    }
  }

  if (!action) {
    action = pool[0];
  }

  if (action && action.msg) {
    const normalizedMsg = normalizeEventMessage(action.msg);

    if (!window.eventsUsedThisPhase) {
      window.eventsUsedThisPhase = new Set();
    }
    window.eventsUsedThisPhase.add(normalizedMsg);

    if (!window.recentEventUsage) {
      window.recentEventUsage = {};
    }
    if (!window.recentEventUsage[normalizedMsg]) {
      window.recentEventUsage[normalizedMsg] = [];
    }
    if (!window.recentEventUsage[normalizedMsg].includes(currentPhaseNumber)) {
      window.recentEventUsage[normalizedMsg].push(currentPhaseNumber);
    }

    const history = ensureCrossGameHistory();
    history.eventLastGame[normalizedMsg] = history.gameNumber;
  }

  pool.forEach((a) => {
    if (a._effectiveWeight !== undefined) {
      delete a._effectiveWeight;
    }
  });

  return action;
}

function buildEventMessage(action, pick) {
  const itemsData = window.itemsData;
  const materialsData = window.materialsData;
  const currentDay = window.currentDay || 1;
  const eventHandlersLoaded = window.eventHandlersLoaded || false;
  const polymorphedPlayers = window.polymorphedPlayers || new Map();

  let txt = resolveInlineVariations(action.msg);
  for (let i = 0; i < pick.length; i++) {
    const weaponPlaceholder = `{${i}_weapon}`;
    if (txt.includes(weaponPlaceholder)) {
      const heldWeapon = String(pick[i].weapon || "a makeshift weapon");
      txt = txt.replace(new RegExp(`\\{${i}_weapon\\}`, "g"), heldWeapon);
    }
    const displayName = window.getDisplayName(pick[i].username);
    txt = txt.replace(new RegExp(`\\{${i}\\}`, "g"), displayName);
  }

  const killsCount = Array.isArray(action.killed) ? action.killed.length : 0;

  if (
    action.customHandler &&
    eventHandlersLoaded &&
    window.eventHandlers &&
    window.eventHandlers[action.customHandler] &&
    typeof window.eventHandlers[action.customHandler].execute === "function"
  ) {
    window.eventHandlers[action.customHandler].execute(
      {
        picks: pick,
        currentRound: currentDay,
      },
      { polymorphedPlayers }
    );
  }

  const types =
    (window.themeConfig && window.themeConfig.itemCategories) ||
    Object.keys(itemsData).concat(Object.keys(materialsData));

  const prefixGroups = new Map();
  types.forEach((cat) => {
    const underscoreIndex = cat.indexOf("_");
    if (underscoreIndex > 0) {
      const prefix = cat.substring(0, underscoreIndex + 1);
      if (!prefixGroups.has(prefix)) {
        prefixGroups.set(prefix, []);
      }
      prefixGroups.get(prefix).push(cat);
    }
  });

  const dynamicAnyCategories = [];
  prefixGroups.forEach((categories, prefix) => {
    if (categories.length > 1) {
      const prefixName = prefix.slice(0, -1);
      dynamicAnyCategories.push(`${prefixName}_any`);
    }
  });

  const specialAnyCategories = ["item_any", "material_any"];
  let chosenWeapon = null;

  [...types, ...specialAnyCategories, ...dynamicAnyCategories].forEach(
    (cat) => {
      const placeholder = `{${cat}}`;
      let list;

      if (cat === "item_any") {
        list = types.flatMap((c) => itemsData[c] || []);
      } else if (cat === "material_any") {
        list = types.flatMap((c) => materialsData[c] || []);
      } else if (cat === "weapon_any") {
        list = types
          .flatMap((c) => itemsData[c] || [])
          .filter((w) => w.max_kills >= killsCount);
      } else if (cat.endsWith("_any")) {
        const prefix = cat.slice(0, -4) + "_";
        const prefixCategories = types.filter((c) => c.startsWith(prefix));

        const hasItems = prefixCategories.some(
          (c) => itemsData[c] && itemsData[c].length > 0
        );
        const hasMaterials = prefixCategories.some(
          (c) => materialsData[c] && materialsData[c].length > 0
        );

        if (hasItems) {
          list = prefixCategories
            .flatMap((c) => itemsData[c] || [])
            .filter((w) => w.max_kills >= killsCount);
        } else if (hasMaterials) {
          list = prefixCategories.flatMap((c) => materialsData[c] || []);
        } else {
          list = [];
        }
      } else if (cat.startsWith("weapon_")) {
        list = (itemsData[cat] || []).filter((w) => w.max_kills >= killsCount);
      } else if (Object.prototype.hasOwnProperty.call(materialsData, cat)) {
        list = materialsData[cat] || [];
      } else {
        list = itemsData[cat] || [];
      }

      if (txt.includes(placeholder)) {
        const candidates = list;
        const picked =
          candidates[Math.floor(Math.random() * candidates.length)];
        const chosen = candidates.length
          ? picked.name !== undefined
            ? picked.name
            : picked
          : placeholder;
        if (
          !chosenWeapon &&
          candidates.length &&
          (cat === "weapon_any" || cat.startsWith("weapon_"))
        ) {
          chosenWeapon = String(chosen);
        }
        const safeChosen = window.escapeHtml(String(chosen));
        txt = txt.replace(
          new RegExp(window.escapeRegExp(placeholder), "g"),
          safeChosen
        );
      }
    }
  );

  applyEventStateChanges(action, pick, chosenWeapon, window.participants || []);

  return {
    picks: pick,
    text: txt,
    killed: action.killed || [],
    killer: action.killer || [],
    hidden: action.hidden === true,
  };
}

async function runEvents(evObj) {
  const participants = window.participants || [];
  const eventsData = window.eventsData;
  const stage = window.stage || 0;
  const consecutiveNoDeaths = window.consecutiveNoDeaths || 0;

  const aliveSet = new Set(participants.filter((p) => p.alive));
  let projectedAlive = aliveSet.size;
  const minSurvivors = Math.min(FINALE_FLOOR, aliveSet.size);
  const currentPhaseType = window.currentPhaseType || "";
  const isExclusiveSpecial =
    currentPhaseType === "arena" || currentPhaseType === "feast";
  let phaseWeightMultiplier = 1;
  if (currentPhaseType === "bloodbath") {
    phaseWeightMultiplier = BLOODBATH_PHASE_WEIGHT_MULTIPLIER;
  } else if (currentPhaseType === "day" || currentPhaseType === "night") {
    phaseWeightMultiplier = DAY_NIGHT_PHASE_WEIGHT_MULTIPLIER;
  }

  const base = Math.floor(Math.random() * 3) + 1.25;
  const factor =
    base +
    consecutiveNoDeaths +
    (stage === 0 ? 1 : 0) +
    (window.lethalityModifier || 0);
  const msgs = [];

  const genericEvents = eventsData.generic || { nonfatal: [], fatal: [] };

  const buildPool = (fatal) => {
    const phasePool = (fatal ? evObj.fatal : evObj.nonfatal) || [];
    const genericPool =
      (fatal ? genericEvents.fatal : genericEvents.nonfatal) || [];
    const phasePoolSet = new Set(phasePool);
    const aliveList = Array.from(aliveSet);
    const aliveByName = new Map(aliveList.map((p) => [p.username, p]));
    const fits = (a) => {
      const kills = Array.isArray(a.killed) ? a.killed.length : 0;
      return (
        a.tributes <= aliveSet.size &&
        projectedAlive - kills >= minSurvivors &&
        canSatisfyState(a, aliveList, aliveByName)
      );
    };
    let pool;
    if (isExclusiveSpecial) {
      pool = phasePool.filter(fits);
      if (!pool.length) {
        pool = genericPool.filter(fits);
      }
    } else {
      pool = [...phasePool, ...genericPool].filter(fits);
    }
    return { pool, phasePoolSet };
  };

  while (aliveSet.size > 0) {
    const roll = Math.floor(Math.random() * 11);
    const useFatal = roll < factor && projectedAlive > minSurvivors;
    let { pool, phasePoolSet } = buildPool(useFatal);
    if (!pool.length && useFatal) {
      ({ pool, phasePoolSet } = buildPool(false));
    }
    if (!pool.length) break;

    const action = selectWeightedAction(pool, {
      phasePoolSet,
      phaseWeightMultiplier,
    });
    if (!action) break;

    const pick = pickPlayersForAction(action, aliveSet);
    const killsCount = Array.isArray(action.killed) ? action.killed.length : 0;
    msgs.push(buildEventMessage(action, pick));
    projectedAlive -= killsCount;
  }

  saveCrossGameHistory(ensureCrossGameHistory());
  await applyAndRenderMessages(msgs);
}

async function runFinaleEvents(evObj) {
  const participants = window.participants || [];
  const eventsData = window.eventsData;
  let remaining = participants.filter((p) => p.alive);
  if (remaining.length < 2) return;

  const getFinalePool = (fatal, minSurvivorsAfter) => {
    const aliveByName = new Map(remaining.map((p) => [p.username, p]));
    const fits = (a) => {
      if (
        a.hidden === true ||
        a.tributes < 2 ||
        a.tributes > remaining.length ||
        !canSatisfyState(a, remaining, aliveByName)
      ) {
        return false;
      }
      if (!fatal) return true;
      const kills = Array.isArray(a.killed) ? a.killed.length : 0;
      return (
        kills > 0 &&
        hasKiller(a) &&
        remaining.length - kills >= minSurvivorsAfter
      );
    };
    const primary = ((fatal ? evObj.fatal : evObj.nonfatal) || []).filter(fits);
    return primary.length
      ? primary
      : getFallbackFinalePool(eventsData, fatal).filter(fits);
  };

  const msgs = [];
  const queueBeat = (fatal, minSurvivorsAfter = FINALE_FLOOR) => {
    const pool = getFinalePool(fatal, minSurvivorsAfter);
    if (!pool.length) return false;
    const action = selectWeightedAction(pool);
    if (!action) return false;
    const pick = pickPlayersForAction(action, new Set(remaining));
    msgs.push(buildEventMessage(action, pick));
    if (fatal) {
      const killedSet = new Set(action.killed.map((idx) => pick[idx]));
      remaining = remaining.filter((p) => !killedSet.has(p));
    }
    return true;
  };

  if (remaining.length > FINALE_FLOOR) {
    queueBeat(false);
    while (remaining.length > FINALE_FLOOR) {
      if (!queueBeat(true)) break;
      if (remaining.length > FINALE_FLOOR && Math.random() < 0.5) {
        queueBeat(false);
      }
    }
  }

  if (remaining.length === FINALE_FLOOR) {
    const clashBeats = msgs.length < 3 && Math.random() < 0.5 ? 2 : 1;
    for (let i = 0; i < clashBeats; i++) {
      if (!queueBeat(false)) break;
    }
    queueBeat(true, 1);
  }

  saveCrossGameHistory(ensureCrossGameHistory());
  await applyAndRenderMessages(msgs);
}

async function applyAndRenderMessages(msgs) {
  const currentDay = window.currentDay || 1;
  const globalStats = window.globalStats || {};
  const killedThisDay = window.killedThisDay || [];
  const eliminationOrder = window.eliminationOrder || [];
  const deathEventsLog = window.deathEventsLog || [];
  const eventLog = document.getElementById("eventLog");

  for (const m of msgs) {
    if (m.killed.length) {
      m.killer.forEach((kr) => {
        const kp = m.picks[kr];
        kp.kills += m.killed.length;
        if (typeof window.initGlobal === "function") {
          window.initGlobal(kp.username);
        }
        if (!globalStats[kp.username]) {
          globalStats[kp.username] = {
            wins: 0,
            kills: 0,
            deaths: 0,
            totalDays: 0,
            maxDays: 0,
          };
        }
        globalStats[kp.username].kills += m.killed.length;
      });
      m.killed.forEach((idx) => {
        const v = m.picks[idx];
        if (v && v.alive) {
          v.alive = false;
          v.deathDay = currentDay;
          v.deathPhaseNumber = window.currentPhaseNumber || 0;
          killedThisDay.push(v.username);
          eliminationOrder.push(v.username);
          if (typeof window.initGlobal === "function") {
            window.initGlobal(v.username);
          }
          if (!globalStats[v.username]) {
            globalStats[v.username] = {
              wins: 0,
              kills: 0,
              deaths: 0,
              totalDays: 0,
              maxDays: 0,
            };
          }
          globalStats[v.username].deaths++;
        }
      });
      if (typeof window.saveGlobalStats === "function") {
        window.saveGlobalStats();
      }
      if (typeof window.renderLeaderboard === "function") {
        const leaderboardOverlay =
          document.getElementById("leaderboardOverlay");
        if (leaderboardOverlay && leaderboardOverlay.style.display === "flex") {
          window.renderLeaderboard();
        }
      }
    }
    if (m.hidden) {
      // Hidden events are automatically treated as revealed for leaderboard purposes
      if (m.killed.length) {
        m.killer.forEach((kr) => {
          const kp = m.picks[kr];
          if (kp) {
            kp.revealedKills = (kp.revealedKills || 0) + m.killed.length;
          }
        });
      }
      const killedUsernames = m.killed
        .map((idx) => m.picks[idx]?.username)
        .filter(Boolean);
      const participantUsernames = m.picks
        .map((p) => p?.username)
        .filter(Boolean);

      if (window.revealedDeaths) {
        killedUsernames.forEach((username) =>
          window.revealedDeaths.add(username)
        );
      }
      if (window.revealedAlive) {
        const aliveParticipants = participantUsernames.filter(
          (u) => !killedUsernames.includes(u)
        );
        const currentPhaseNumber = window.currentPhaseNumber || 0;
        aliveParticipants.forEach((username) => {
          window.revealedAlive.set(username, currentPhaseNumber);
          if (window.hiddenEventParticipants) {
            window.hiddenEventParticipants.add(username);
          }
        });
      }
    }
    if (m.killed.length && !m.hidden) {
      const tempContainer = document.createElement("div");
      let remainingText = m.text;
      const pickMap = new Map();
      m.picks.forEach((p) => {
        const displayName = window.getDisplayName(p.username);
        if (!pickMap.has(displayName)) {
          pickMap.set(displayName, []);
        }
        pickMap.get(displayName).push(p);
      });

      const sortedNames = Array.from(pickMap.keys()).sort(
        (a, b) => b.length - a.length
      );
      const replacements = [];

      for (const displayName of sortedNames) {
        const picks = pickMap.get(displayName);
        let searchIndex = 0;
        while (true) {
          const index = remainingText.indexOf(displayName, searchIndex);
          if (index === -1) break;
          replacements.push({
            index: index,
            length: displayName.length,
            displayName: displayName,
            pick: picks[0],
          });
          searchIndex = index + 1;
        }
      }

      replacements.sort((a, b) => {
        if (a.index !== b.index) return a.index - b.index;
        return b.length - a.length;
      });

      const nonOverlapping = [];
      let lastEnd = 0;
      replacements.forEach((repl) => {
        if (repl.index >= lastEnd) {
          nonOverlapping.push(repl);
          lastEnd = repl.index + repl.length;
        }
      });

      let currentIndex = 0;
      nonOverlapping.forEach((repl) => {
        if (repl.index > currentIndex) {
          const textNode = document.createTextNode(
            remainingText.substring(currentIndex, repl.index)
          );
          tempContainer.appendChild(textNode);
        }

        const p = repl.pick;
        let safeColor = window.validateColor(p.color);
        if (window.ensureContrast) {
          safeColor = window.ensureContrast(safeColor, "#121212", 4.5);
        }
        const nameSpan = document.createElement("span");
        nameSpan.style.color = safeColor;
        nameSpan.textContent = repl.displayName;
        tempContainer.appendChild(nameSpan);

        currentIndex = repl.index + repl.length;
      });

      if (currentIndex < remainingText.length) {
        const textNode = document.createTextNode(
          remainingText.substring(currentIndex)
        );
        tempContainer.appendChild(textNode);
      }

      deathEventsLog.push(tempContainer.innerHTML);
    }
    if (!m.hidden) {
      const evEl = document.createElement("div");
      const avs = document.createElement("div");
      evEl.className = "event";
      avs.className = "avatars";
      m.picks.forEach((p) => {
        const wrap = document.createElement("div");
        wrap.className = "avatarWrap";
        if (!p.alive) {
          wrap.classList.add("has-dead");
        }
        const img = document.createElement("img");
        img.alt = `${window.getDisplayName(p.username)} avatar`;
        if (!p.alive) {
          img.className = "dead";
        }
        const imgTooltipContainer = document.createElement("div");
        imgTooltipContainer.className = "tooltip-container";
        const imgTooltipBox = document.createElement("div");
        imgTooltipBox.className = "tooltip-box";
        imgTooltipBox.textContent = window.getUserTooltipText(
          p.username,
          p.kills,
          currentDay
        );
        imgTooltipContainer.appendChild(img);
        imgTooltipContainer.appendChild(imgTooltipBox);
        wrap.append(imgTooltipContainer);
        if (window.setupImageLoading) {
          window.setupImageLoading(img, imgTooltipContainer);
        }
        img.src = p.avatar;
        avs.appendChild(wrap);
      });
      const txtEl = document.createElement("div");
      txtEl.className = "text";
      let remainingText = m.text;
      const pickMap = new Map();
      m.picks.forEach((p) => {
        const displayName = window.getDisplayName(p.username);
        if (!pickMap.has(displayName)) {
          pickMap.set(displayName, []);
        }
        pickMap.get(displayName).push(p);
      });

      const sortedNames = Array.from(pickMap.keys()).sort(
        (a, b) => b.length - a.length
      );
      const replacements = [];

      for (const displayName of sortedNames) {
        const picks = pickMap.get(displayName);
        let searchIndex = 0;
        while (true) {
          const index = remainingText.indexOf(displayName, searchIndex);
          if (index === -1) break;
          replacements.push({
            index: index,
            length: displayName.length,
            displayName: displayName,
            pick: picks[0],
          });
          searchIndex = index + 1;
        }
      }

      replacements.sort((a, b) => {
        if (a.index !== b.index) return a.index - b.index;
        return b.length - a.length;
      });

      const nonOverlapping = [];
      let lastEnd = 0;
      replacements.forEach((repl) => {
        if (repl.index >= lastEnd) {
          nonOverlapping.push(repl);
          lastEnd = repl.index + repl.length;
        }
      });

      let currentIndex = 0;
      nonOverlapping.forEach((repl) => {
        if (repl.index > currentIndex) {
          const textNode = document.createTextNode(
            remainingText.substring(currentIndex, repl.index)
          );
          txtEl.appendChild(textNode);
        }

        const p = repl.pick;
        let safeColor = window.validateColor(p.color);
        if (window.ensureContrast) {
          safeColor = window.ensureContrast(safeColor, "#121212", 4.5);
        }
        const tooltipContainer = document.createElement("span");
        tooltipContainer.className = "tooltip-container";
        const nameSpan = document.createElement("span");
        nameSpan.style.color = safeColor;
        nameSpan.textContent = repl.displayName;
        const tooltipBox = document.createElement("div");
        tooltipBox.className = "tooltip-box";
        tooltipBox.textContent = window.getUserTooltipText(
          p.username,
          p.kills,
          currentDay
        );
        tooltipContainer.appendChild(nameSpan);
        tooltipContainer.appendChild(tooltipBox);
        txtEl.appendChild(tooltipContainer);

        currentIndex = repl.index + repl.length;
      });

      if (currentIndex < remainingText.length) {
        const textNode = document.createTextNode(
          remainingText.substring(currentIndex)
        );
        txtEl.appendChild(textNode);
      }
      evEl.append(avs, txtEl);

      const killedUsernames = m.killed
        .map((idx) => m.picks[idx]?.username)
        .filter(Boolean);
      evEl.dataset.killedUsernames = JSON.stringify(killedUsernames);

      const participantUsernames = m.picks
        .map((p) => p?.username)
        .filter(Boolean);
      evEl.dataset.participantUsernames = JSON.stringify(participantUsernames);

      if (m.killed.length && m.killer.length) {
        const killerCounts = {};
        m.killer.forEach((kr) => {
          const username = m.picks[kr]?.username;
          if (username) {
            killerCounts[username] =
              (killerCounts[username] || 0) + m.killed.length;
          }
        });
        evEl.dataset.killerCounts = JSON.stringify(killerCounts);
      }

      evEl.addEventListener("click", (e) => {
        if (!evEl.classList.contains("revealed")) {
          const next = eventLog.querySelector(".event:not(.revealed)");
          if (next !== evEl) {
            evEl.classList.remove("shake");
            void evEl.offsetWidth;
            evEl.classList.add("shake");
            next.classList.remove("hint-next");
            void next.offsetWidth;
            next.classList.add("hint-next");
            return;
          }
          markEventRevealed(evEl);
          if (typeof window.updateProceedButton === "function") {
            window.updateProceedButton();
          }
          if (typeof window.renderLeaderboard === "function") {
            const leaderboardOverlay =
              document.getElementById("leaderboardOverlay");
            if (
              leaderboardOverlay &&
              leaderboardOverlay.style.display === "flex"
            ) {
              window.renderLeaderboard();
            }
          }
          e.stopPropagation();
        }
      });

      eventLog.appendChild(evEl);
      if (typeof window.updateProceedButton === "function") {
        window.updateProceedButton();
      }
      await sleep(RENDER_DELAY);
    }
  }

  if (typeof window.updateProceedButton === "function") {
    window.updateProceedButton();
  }

  window.killedThisDay = killedThisDay;
  window.eliminationOrder = eliminationOrder;
  window.deathEventsLog = deathEventsLog;
}

async function nextPhase() {
  const participants = window.participants || [];
  const killedThisDay = window.killedThisDay || [];
  const currentDay = window.currentDay || 1;
  const stage = window.stage || 0;

  const aliveCount = participants.filter((p) => p.alive).length;
  if (aliveCount <= 1) {
    window.showWinner();
    return;
  }

  if (stage !== 0 && aliveCount <= FINALE_THRESHOLD) {
    if (killedThisDay.length > 0) {
      window.showFallen(currentDay);
      window.stage = 3;
      return;
    }
    await runPhase("finale");
    return;
  }

  switch (stage) {
    case 0:
      await runPhase("bloodbath");
      window.stage = 1;
      break;
    case 1:
      await runPhase("day");
      window.stage = 2;
      break;
    case 2:
      if (killedThisDay.length > 0) {
        window.showFallen(currentDay);
        window.stage = 3;
      } else {
        window.stage = 3;
        await nextPhase();
      }
      break;
    case 3:
      await runPhase("night");
      window.currentDay = (window.currentDay || 1) + 1;
      window.stage = 1;
      break;
  }
}

function backToJoin(samePlayers) {
  const winnerScreen = document.getElementById("winnerScreen");
  const procCont = document.getElementById("proceedContainer");
  const eventLog = document.getElementById("eventLog");
  const dayDisplay = document.getElementById("dayDisplay");
  const phaseDesc = document.getElementById("phaseDesc");
  const joinPrompt = document.getElementById("joinPrompt");
  const playersGrid = document.getElementById("playersGrid");
  const btnStart = document.getElementById("startButton");
  const debugControls = document.getElementById("debugControls");
  const players = window.players;
  const polymorphedPlayers = window.polymorphedPlayers || new Map();

  winnerScreen.style.display = "none";
  procCont.style.display = "none";
  eventLog.innerHTML = "";
  dayDisplay.textContent = "";
  phaseDesc.textContent = "";
  if (typeof window.updateJoinPrompt === "function") {
    window.updateJoinPrompt();
  }
  joinPrompt.style.display = "block";
  playersGrid.style.display = "grid";
  btnStart.style.display = "inline-block";
  debugControls.style.display = "flex";
  btnStart.disabled = !samePlayers && players.size === 0;

  if (!samePlayers) {
    players.clear();
    playersGrid.innerHTML = "";
  }
  window.gameStarted = false;
  window.participants = [];
  window.eliminationOrder = [];
  window.daysSinceEvent = 0;
  window.consecutiveNoDeaths = 0;
  window.killedThisDay = [];
  window.deathEventsLog = [];
  window.revealedDeaths = new Set();
  window.revealedAlive = new Map();
  window.hiddenEventParticipants = new Set();
  window.currentPhaseType = null;
  window.currentPhaseNumber = 0;
  window.eventsUsedThisPhase = new Set();
  window.recentEventUsage = {};
  polymorphedPlayers.clear();

  if (typeof window.updateHeaderForGameState === "function") {
    window.updateHeaderForGameState();
  }
  if (typeof window.updatePlayerCount === "function") {
    window.updatePlayerCount();
  }
  if (typeof window.updateProceedButton === "function") {
    window.updateProceedButton();
  }
}

window.initGameSessionState = initGameSessionState;
window.getStepType = getStepType;
window.runPhase = runPhase;
window.runEvents = runEvents;
window.nextPhase = nextPhase;
window.backToJoin = backToJoin;
window.revealAllUnrevealedEvents = revealAllUnrevealedEvents;
window.sleep = sleep;
