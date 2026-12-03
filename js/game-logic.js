const RENDER_DELAY = 10;
const BLOODBATH_PHASE_WEIGHT_MULTIPLIER = 5.25;
const FINALE_THRESHOLD = 4;
const FINALE_FLOOR = 2;
const SHOWDOWN_MAX_ROUNDS = 2;
const SHOWDOWN_ROUND1_KILL_CHANCE = 0.65;

if (window.currentPhaseNumber === undefined) {
  window.currentPhaseNumber = 0;
}
if (window.eventsUsedThisPhase === undefined) {
  window.eventsUsedThisPhase = new Set();
}
if (window.recentEventUsage === undefined) {
  window.recentEventUsage = {};
}
if (window.showdownRound === undefined) {
  window.showdownRound = 0;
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

function normalizeEventMessage(msg) {
  if (!msg) return "";
  return msg.replace(/\{[^}]+\}/g, "{*}");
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

  const usagePhases = recentUsage[normalizedMsg];
  if (!usagePhases || usagePhases.length === 0) {
    return baseWeight;
  }

  const mostRecentPhase = Math.max(...usagePhases);
  const phasesSinceLastUse = currentPhaseNumber - mostRecentPhase;

  const decayFactor = Math.min(1.0, 0.05 + phasesSinceLastUse * 0.08);

  if (usagePhases.length > 0) {
    const cutoffPhase = currentPhaseNumber - 10;
    recentUsage[normalizedMsg] = usagePhases.filter(
      (phase) => phase > cutoffPhase
    );
    if (recentUsage[normalizedMsg].length === 0) {
      delete recentUsage[normalizedMsg];
    }
  }

  return baseWeight * decayFactor;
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

function revealAllUnrevealedEvents() {
  const eventLog = document.getElementById("eventLog");
  if (!eventLog) return;

  const unrevealedEvents = eventLog.querySelectorAll(".event:not(.revealed)");

  unrevealedEvents.forEach((evEl) => {
    const killed = JSON.parse(evEl.dataset.killedUsernames || "[]");
    const participants = JSON.parse(evEl.dataset.participantUsernames || "[]");

    if (window.revealedDeaths) {
      killed.forEach((username) => window.revealedDeaths.add(username));
    }

    if (window.revealedAlive) {
      const aliveParticipants = participants.filter((u) => !killed.includes(u));
      const currentPhaseNumber = window.currentPhaseNumber || 0;
      aliveParticipants.forEach((username) =>
        window.revealedAlive.set(username, currentPhaseNumber)
      );
    }

    evEl.classList.add("revealed");
  });
}

async function runPhase(type) {
  const eventLog = document.getElementById("eventLog");
  const phaseDesc = document.getElementById("phaseDesc");
  const dayDisplay = document.getElementById("dayDisplay");
  const eventsData = window.eventsData;
  const currentDay = window.currentDay || 1;

  window.currentPhaseNumber = (window.currentPhaseNumber || 0) + 1;
  window.eventsUsedThisPhase = new Set();

  revealAllUnrevealedEvents();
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
    await runEvents(ev);
  } else if (step === "showdown") {
    const round = (window.showdownRound || 0) + 1;
    window.showdownRound = round;
    const ev = getFinalePhaseData(eventsData);
    dayDisplay.textContent =
      round > 1 ? `Final Showdown - Round ${round}` : "Final Showdown";
    phaseDesc.textContent =
      round > 1
        ? "Both survived the first clash. This round decides the winner."
        : "Only two remain. No way out.";
    const eventColor = ev.color || "#ff4444";
    dayDisplay.style.color = window.ensureContrast
      ? window.ensureContrast(eventColor, "#121212", 3.0)
      : eventColor;
    await runShowdownEvents(ev);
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
  {
    phasePoolSet = null,
    isBloodbathEvent = false,
    allowReuseFallback = false,
  } = {}
) {
  const currentPhaseNumber = window.currentPhaseNumber || 0;

  const applyWeights = (allowSamePhaseReuse) => {
    let total = 0;
    pool.forEach((action) => {
      let baseWeight = action.weight !== undefined ? action.weight : 1;
      if (isBloodbathEvent && phasePoolSet?.has(action)) {
        baseWeight *= BLOODBATH_PHASE_WEIGHT_MULTIPLIER;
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
  if (totalWeight <= 0 && allowReuseFallback) {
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

  let txt = action.msg;
  for (let i = 0; i < pick.length; i++) {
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
        const safeChosen = window.escapeHtml(String(chosen));
        txt = txt.replace(
          new RegExp(window.escapeRegExp(placeholder), "g"),
          safeChosen
        );
      }
    }
  );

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
  const isBloodbathEvent = currentPhaseType === "bloodbath";
  const isFinaleEvent = currentPhaseType === "finale";
  const isExclusiveSpecial =
    currentPhaseType === "arena" ||
    currentPhaseType === "feast" ||
    isFinaleEvent;

  const base = Math.floor(Math.random() * 3) + 1.25;
  const factor =
    base +
    consecutiveNoDeaths +
    (stage === 0 ? 1 : 0) +
    (isFinaleEvent ? 1.5 : 0) +
    (window.lethalityModifier || 0);
  const msgs = [];

  const genericEvents = eventsData.generic || { nonfatal: [], fatal: [] };

  const buildPool = (fatal) => {
    const phasePool = (fatal ? evObj.fatal : evObj.nonfatal) || [];
    const genericPool = isFinaleEvent
      ? getFallbackFinalePool(eventsData, fatal)
      : (fatal ? genericEvents.fatal : genericEvents.nonfatal) || [];
    const phasePoolSet = new Set(phasePool);
    const fits = (a) => {
      const kills = Array.isArray(a.killed) ? a.killed.length : 0;
      if (a.tributes > aliveSet.size) return false;
      if (projectedAlive - kills < minSurvivors) return false;
      if (isFinaleEvent && fatal && (a.tributes < 2 || !hasKiller(a))) {
        return false;
      }
      return true;
    };
    let usingPhaseOnly = false;
    let pool;
    if (isExclusiveSpecial) {
      pool = phasePool.filter(fits);
      if (pool.length) {
        usingPhaseOnly = true;
      } else {
        pool = genericPool.filter(fits);
      }
    } else {
      pool = [...phasePool, ...genericPool].filter(fits);
    }
    return { pool, phasePoolSet, usingPhaseOnly };
  };

  while (aliveSet.size > 0) {
    const roll = Math.floor(Math.random() * 11);
    const useFatal = roll < factor && projectedAlive > minSurvivors;
    let { pool, phasePoolSet, usingPhaseOnly } = buildPool(useFatal);
    if (!pool.length && useFatal) {
      ({ pool, phasePoolSet, usingPhaseOnly } = buildPool(false));
    }
    if (!pool.length) break;

    const action = selectWeightedAction(pool, {
      phasePoolSet,
      isBloodbathEvent,
      allowReuseFallback: usingPhaseOnly,
    });
    if (!action) break;

    const pick = [];
    const avail = Array.from(aliveSet);
    for (let i = 0; i < action.tributes; i++) {
      const idx = Math.floor(Math.random() * avail.length);
      pick.push(avail.splice(idx, 1)[0]);
      aliveSet.delete(pick[pick.length - 1]);
    }

    const killsCount = Array.isArray(action.killed) ? action.killed.length : 0;
    msgs.push(buildEventMessage(action, pick));
    projectedAlive -= killsCount;
  }

  await applyAndRenderMessages(msgs);
}

async function runShowdownEvents(evObj) {
  const participants = window.participants || [];
  const eventsData = window.eventsData;
  const finalists = participants.filter((p) => p.alive);
  if (finalists.length < 2) return;

  const isFinalRound = window.showdownRound >= SHOWDOWN_MAX_ROUNDS;
  const shouldKill =
    isFinalRound || Math.random() < SHOWDOWN_ROUND1_KILL_CHANCE;
  const totalBeats = Math.random() < 0.5 ? 2 : 3;
  const nonfatalCount = shouldKill ? totalBeats - 1 : totalBeats;

  const getShowdownPool = (fatal) => {
    const fits = (a) => {
      if (a.tributes !== 2 || a.hidden === true) return false;
      if (!fatal) return true;
      return hasKiller(a) && Array.isArray(a.killed) && a.killed.length === 1;
    };
    const primary = ((fatal ? evObj.fatal : evObj.nonfatal) || []).filter(fits);
    return primary.length
      ? primary
      : getFallbackFinalePool(eventsData, fatal).filter(fits);
  };

  const pickPair = () =>
    Math.random() < 0.5
      ? [finalists[0], finalists[1]]
      : [finalists[1], finalists[0]];

  const msgs = [];
  const nonfatalPool = getShowdownPool(false);
  for (let i = 0; i < nonfatalCount && nonfatalPool.length; i++) {
    const action = selectWeightedAction(nonfatalPool, {
      allowReuseFallback: true,
    });
    if (!action) break;
    msgs.push(buildEventMessage(action, pickPair()));
  }

  if (shouldKill) {
    const fatalPool = getShowdownPool(true);
    const action = fatalPool.length
      ? selectWeightedAction(fatalPool, { allowReuseFallback: true })
      : null;
    if (action) {
      msgs.push(buildEventMessage(action, pickPair()));
    }
  }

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
          evEl.classList.add("revealed");
          const killed = JSON.parse(evEl.dataset.killedUsernames || "[]");
          const participants = JSON.parse(
            evEl.dataset.participantUsernames || "[]"
          );
          if (window.revealedDeaths) {
            killed.forEach((username) => window.revealedDeaths.add(username));
          }
          if (window.revealedAlive) {
            const aliveParticipants = participants.filter(
              (u) => !killed.includes(u)
            );
            const currentPhaseNumber = window.currentPhaseNumber || 0;
            aliveParticipants.forEach((username) =>
              window.revealedAlive.set(username, currentPhaseNumber)
            );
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
      await sleep(RENDER_DELAY);
    }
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

  if (stage !== 0 && aliveCount === FINALE_FLOOR) {
    if (killedThisDay.length > 0) {
      window.showFallen(currentDay);
      window.stage = 3;
      return;
    }
    await runPhase("showdown");
    window.stage = 3;
    return;
  }

  const inFinale = stage !== 0 && aliveCount <= FINALE_THRESHOLD;

  switch (stage) {
    case 0:
      await runPhase("bloodbath");
      window.stage = 1;
      break;
    case 1:
      await runPhase(inFinale ? "finale" : "day");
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
      await runPhase(inFinale ? "finale" : "night");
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
  const btnDebug = document.getElementById("debugButton");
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
  btnDebug.style.display = "inline-block";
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
  window.usedFeastIndices = [];
  window.usedArenaIndices = [];
  window.currentPhaseNumber = 0;
  window.eventsUsedThisPhase = new Set();
  window.recentEventUsage = {};
  window.showdownRound = 0;
  polymorphedPlayers.clear();

  if (typeof window.updateHeaderForGameState === "function") {
    window.updateHeaderForGameState();
  }
  if (typeof window.updatePlayerCount === "function") {
    window.updatePlayerCount();
  }
}

window.getStepType = getStepType;
window.runPhase = runPhase;
window.runEvents = runEvents;
window.nextPhase = nextPhase;
window.backToJoin = backToJoin;
window.sleep = sleep;
