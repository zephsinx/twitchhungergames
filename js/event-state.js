const BLOODBATH_PHASE_WEIGHT_MULTIPLIER = 2.4;
const DAY_NIGHT_PHASE_WEIGHT_MULTIPLIER = 2.4;
const STATEFUL_EVENT_WEIGHT_MULTIPLIER = 1.75;
const WITHIN_GAME_HISTORY_WINDOW = 14;
const FINALE_THRESHOLD = 4;
const FINALE_FLOOR = 2;

function normalizeEventMessage(msg) {
  if (!msg) return "";
  return msg.replace(/<<[^<>]+>>/g, "<<*>>").replace(/\{[^}]+\}/g, "{*}");
}

function resolveInlineVariations(txt, rng = Math.random) {
  if (!txt || !txt.includes("<<")) return txt;
  return txt.replace(/<<([^<>]+)>>/g, (_, body) => {
    const options = body.split("|");
    return options[Math.floor(rng() * options.length)];
  });
}

function getWithinGameDecayFactor(phasesSinceLastUse) {
  return Math.min(1.0, 0.015 + Math.max(0, phasesSinceLastUse - 1) * 0.03);
}

function getLivingPartner(player, field, aliveByName) {
  if (!player || !player[field]) return null;
  const partner = aliveByName.get(player[field]);
  if (!partner || partner === player) return null;
  return partner;
}

function getPartnerRequirement(req) {
  if (req === "allies" || req === "alliesAndWeapon") {
    return { field: "ally", needsWeapon: req === "alliesAndWeapon" };
  }
  if (req === "rivals" || req === "rivalsAndWeapon") {
    return { field: "rival", needsWeapon: req === "rivalsAndWeapon" };
  }
  return null;
}

function canSatisfyState(action, aliveList, aliveByName) {
  const req = action.requires;
  if (!req) return true;
  if (aliveList.length < action.tributes) return false;

  if (req === "hasWeapon" || req === "targetWeapon") {
    const minPlayers =
      req === "targetWeapon" ? Math.max(2, action.tributes) : action.tributes;
    return aliveList.length >= minPlayers && aliveList.some((p) => p.weapon);
  }
  const partnerReq = getPartnerRequirement(req);
  if (partnerReq) {
    return aliveList.some(
      (p) =>
        (!partnerReq.needsWeapon || p.weapon) &&
        getLivingPartner(p, partnerReq.field, aliveByName)
    );
  }
  return true;
}

function pickPlayersForAction(action, aliveSet, rng = Math.random) {
  const aliveList = Array.from(aliveSet);
  const aliveByName = new Map(aliveList.map((p) => [p.username, p]));
  const req = action.requires;
  const needed = action.tributes;
  const pick = new Array(needed).fill(null);
  const chosenSet = new Set();

  const takeRandom = (candidates) => {
    const pool = candidates.filter((p) => !chosenSet.has(p));
    if (!pool.length) return null;
    const chosen = pool[Math.floor(rng() * pool.length)];
    chosenSet.add(chosen);
    return chosen;
  };

  const partnerReq = getPartnerRequirement(req);
  if (req === "hasWeapon") {
    pick[0] = takeRandom(aliveList.filter((p) => p.weapon));
  } else if (req === "targetWeapon") {
    pick[1] = takeRandom(aliveList.filter((p) => p.weapon));
  } else if (partnerReq) {
    const eligible = aliveList.filter(
      (p) =>
        (!partnerReq.needsWeapon || p.weapon) &&
        getLivingPartner(p, partnerReq.field, aliveByName)
    );
    const p0 = takeRandom(eligible);
    if (p0) {
      const p1 = getLivingPartner(p0, partnerReq.field, aliveByName);
      pick[0] = p0;
      pick[1] = p1;
      chosenSet.add(p1);
    }
  }

  for (let i = 0; i < needed; i++) {
    if (!pick[i]) {
      pick[i] = takeRandom(aliveList);
    }
  }

  pick.forEach((p) => aliveSet.delete(p));
  return pick;
}

function setPlayerLink(playerA, playerB, field, allPlayers) {
  if (!playerA || !playerB || playerA === playerB) return;
  const clearOldBacklink = (player) => {
    if (!player[field]) return;
    const prev = allPlayers.find((p) => p.username === player[field]);
    if (prev && prev[field] === player.username) {
      prev[field] = null;
    }
  };
  clearOldBacklink(playerA);
  clearOldBacklink(playerB);
  playerA[field] = playerB.username;
  playerB[field] = playerA.username;

  const opposite = field === "ally" ? "rival" : "ally";
  if (playerA[opposite] === playerB.username) playerA[opposite] = null;
  if (playerB[opposite] === playerA.username) playerB[opposite] = null;
}

function clearPlayerLink(playerA, playerB, field) {
  if (playerA[field] === playerB.username) playerA[field] = null;
  if (playerB[field] === playerA.username) playerB[field] = null;
}

function applyEventStateChanges(action, pick, chosenWeapon, allPlayers) {
  if (!action.sets?.length) return;
  action.sets.forEach((directive) => {
    const [op, rawA, rawB] = directive.split(":");
    const a = pick[Number(rawA)];
    const b = pick[Number(rawB)];
    if (op === "weapon" && a && chosenWeapon) {
      a.weapon = chosenWeapon;
    } else if (op === "clearWeapon" && a) {
      a.weapon = null;
    } else if (op === "stealWeapon" && a && b?.weapon) {
      a.weapon = b.weapon;
      b.weapon = null;
    } else if ((op === "ally" || op === "rival") && a && b) {
      setPlayerLink(a, b, op, allPlayers);
    } else if ((op === "clearAlly" || op === "clearRival") && a && b) {
      clearPlayerLink(a, b, op === "clearAlly" ? "ally" : "rival");
    }
  });
}

export {
  BLOODBATH_PHASE_WEIGHT_MULTIPLIER,
  DAY_NIGHT_PHASE_WEIGHT_MULTIPLIER,
  STATEFUL_EVENT_WEIGHT_MULTIPLIER,
  WITHIN_GAME_HISTORY_WINDOW,
  FINALE_THRESHOLD,
  FINALE_FLOOR,
  normalizeEventMessage,
  resolveInlineVariations,
  getWithinGameDecayFactor,
  getLivingPartner,
  canSatisfyState,
  pickPlayersForAction,
  setPlayerLink,
  clearPlayerLink,
  applyEventStateChanges,
};
