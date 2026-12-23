// A-Math Tournament Engine (KOTH, Swiss, Round Robin, Max Spread Caps, Bye, Overtime, Finals)
// Pure ES Module — works in both Browser and Node.js

export const DEFAULT_RULES = {
  qualifyingRounds: 5,
  roundMaxSpreads: [250, 250, 250, 250, 200],
  winPoints: 2,
  drawPoints: 1,
  lossPoints: 0,
  byePoints: 2,
  byeSpread: 100,
  overtimePenaltyPerMin: 10,
  timeLimitMinutes: 22,
  pairingMode: 'koth', // 'koth' | 'swiss' | 'round_robin'
  avoidSameSchoolR1: true,
  gibsonizeR5: true, // Auto Gibsonize in the final qualifying round (Round 5)
  gibsonizeStyle: 'advance',
  tableLabels: [], // Optional custom board names per division, e.g. ['A1', 'A2', 'B5', ...]
  finalsGames: 2, // 1 (Rule 2.5) or 2 (Rule 7.1-7.5)
  finalsFormatConfirmed: false,
  finalsConfirmedBy: '',
  finalsConfirmedAt: null,
};

export function isTeamActive(team) {
  return Boolean(team && !team.withdrawn);
}

export function createId(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function createDivision({ id, name, level, description = '', rules = {} }) {
  const mergedRules = {
    ...DEFAULT_RULES,
    ...rules,
    roundMaxSpreads: Array.isArray(rules.roundMaxSpreads)
      ? [...rules.roundMaxSpreads]
      : [...DEFAULT_RULES.roundMaxSpreads],
    tableLabels: Array.isArray(rules.tableLabels) ? [...rules.tableLabels] : [],
  };
  return {
    id: id || createId('div'),
    name,
    level,
    description,
    createdAt: new Date().toISOString(),
    rules: mergedRules,
    teams: [],
    rounds: [], // [{ roundNumber, mode, maxSpread, matches: [...] }]
    finals: {
      enabled: false,
      teamAId: null,
      teamBId: null,
      games: [
        { gameNumber: 1, rawA: null, rawB: null, overA: 0, overB: 0 },
        { gameNumber: 2, rawA: null, rawB: null, overA: 0, overB: 0 },
      ],
      tiebreakGames: [
        { gameNumber: 1, rawA: null, rawB: null, overA: 0, overB: 0 },
      ],
    },
  };
}

export function createInitialState() {
  return {
    version: 1,
    tournamentName: 'การแข่งขัน A-Math (ต่อสมการคณิตศาสตร์)',
    updatedAt: new Date().toISOString(),
    activeDivisionId: 'div_primary',
    divisions: [
      createDivision({
        id: 'div_primary',
        name: 'ระดับประถมศึกษาตอนปลาย',
        level: 'ป.4–ป.6',
        description: 'ประเภททีม ไม่เกิน 2 คน • ระบบ 5 เกมคัดเลือก (KOTH) + รอบชิงชนะเลิศ',
      }),
      createDivision({
        id: 'div_secondary',
        name: 'ระดับมัธยมศึกษาตอนต้น',
        level: 'ม.1–ม.3',
        description: 'ประเภททีม ไม่เกิน 2 คน • ระบบ 5 เกมคัดเลือก (KOTH) + รอบชิงชนะเลิศ',
      }),
    ],
  };
}

export function getRoundMaxSpread(rules, roundNumber) {
  const arr = rules.roundMaxSpreads || DEFAULT_RULES.roundMaxSpreads;
  const idx = roundNumber - 1;
  if (idx >= 0 && idx < arr.length && Number.isFinite(Number(arr[idx]))) {
    return Math.max(0, Number(arr[idx]));
  }
  return roundNumber >= 5 ? 200 : 250;
}

export function formatRoundSchedule(slot) {
  const start = slot?.start;
  if (typeof start !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(start)) return '';
  return `เริ่มแข่ง ${start.replace(':', '.')} น.`;
}

/**
 * Resolve custom table/board label (e.g. 'A1', 'B5') with fallback to numeric table number.
 */
export function getTableLabel(divisionOrRules, tableNumber, match = null) {
  const matchOverride = match && typeof match.tableLabel === 'string' ? match.tableLabel.trim() : '';
  if (matchOverride) return matchOverride;
  const rules = divisionOrRules && divisionOrRules.rules ? divisionOrRules.rules : divisionOrRules || {};
  const idx = Number(tableNumber) - 1;
  if (Array.isArray(rules.tableLabels) && idx >= 0 && idx < rules.tableLabels.length) {
    const custom = String(rules.tableLabels[idx] ?? '').trim();
    if (custom) return custom;
  }
  return String(tableNumber);
}

export function clampSpread(rawSpread, maxSpread) {
  if (!Number.isFinite(maxSpread) || maxSpread <= 0) return rawSpread;
  if (rawSpread > maxSpread) return maxSpread;
  if (rawSpread < -maxSpread) return -maxSpread;
  return rawSpread;
}

/**
 * Evaluate a single match with overtime penalties and max spread cap.
 */
export function evaluateMatch(match, rules, roundMaxSpread) {
  if (match.isBye) {
    const byePts = match.advancesToFinals ? 0 : Number(rules.byePoints ?? 2);
    const byeSpread = match.advancesToFinals ? 0 : Number(rules.byeSpread ?? 100);
    return {
      completed: true,
      isBye: true,
      netA: null,
      netB: null,
      rawSpreadA: byeSpread,
      cappedSpreadA: byeSpread,
      cappedSpreadB: 0,
      isCapped: false,
      pointsA: byePts,
      pointsB: 0,
      resultA: match.advancesToFinals ? null : 'BYE',
      resultB: null,
    };
  }

  const rawA = match.rawA === '' || match.rawA === null || match.rawA === undefined ? null : Number(match.rawA);
  const rawB = match.rawB === '' || match.rawB === null || match.rawB === undefined ? null : Number(match.rawB);

  if (rawA === null || rawB === null || !Number.isFinite(rawA) || !Number.isFinite(rawB)) {
    return {
      completed: false,
      isBye: false,
      netA: null,
      netB: null,
      rawSpreadA: 0,
      cappedSpreadA: 0,
      cappedSpreadB: 0,
      isCapped: false,
      pointsA: 0,
      pointsB: 0,
      resultA: null,
      resultB: null,
    };
  }

  const penaltyRate = Number(rules.overtimePenaltyPerMin ?? 10);
  const overA = Math.max(0, Math.ceil(Number(match.overA || 0)));
  const overB = Math.max(0, Math.ceil(Number(match.overB || 0)));

  const netA = rawA - overA * penaltyRate;
  const netB = rawB - overB * penaltyRate;
  const rawSpreadA = netA - netB;
  const maxCap = Number(roundMaxSpread);
  const cappedSpreadA = clampSpread(rawSpreadA, maxCap);
  const cappedSpreadB = -cappedSpreadA;
  const isCapped = Math.abs(rawSpreadA) > maxCap && maxCap > 0;

  let pointsA, pointsB, resultA, resultB;
  if (netA > netB) {
    pointsA = Number(rules.winPoints ?? 2);
    pointsB = Number(rules.lossPoints ?? 0);
    resultA = 'W';
    resultB = 'L';
  } else if (netB > netA) {
    pointsA = Number(rules.lossPoints ?? 0);
    pointsB = Number(rules.winPoints ?? 2);
    resultA = 'L';
    resultB = 'W';
  } else {
    pointsA = Number(rules.drawPoints ?? 1);
    pointsB = Number(rules.drawPoints ?? 1);
    resultA = 'D';
    resultB = 'D';
  }

  return {
    completed: true,
    isBye: false,
    netA,
    netB,
    penaltyA: overA * penaltyRate,
    penaltyB: overB * penaltyRate,
    rawSpreadA,
    cappedSpreadA,
    cappedSpreadB,
    isCapped,
    pointsA,
    pointsB,
    resultA,
    resultB,
  };
}

/**
 * Compute full standings table up to a given round (or all completed matches).
 */
export function calculateStandings(division, upToRound = Infinity) {
  const { teams, rounds, rules } = division;
  const map = new Map();

  for (const team of teams) {
    map.set(team.id, {
      teamId: team.id,
      code: team.code || '',
      name: team.name,
      school: team.school || '',
      members: team.members || [],
      checkedIn: Boolean(team.checkedIn),
      withdrawn: Boolean(team.withdrawn),
      played: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      byes: 0,
      matchPoints: 0,
      cappedSpread: 0,
      rawSpread: 0,
      totalNetScore: 0,
      firstCount: 0,
      opponents: [],
      history: [],
    });
  }

  const sortedRounds = [...rounds]
    .filter((r) => r.roundNumber <= upToRound)
    .sort((a, b) => a.roundNumber - b.roundNumber);
  const latestRoundNum = sortedRounds.length ? sortedRounds[sortedRounds.length - 1].roundNumber : 0;

  for (const round of sortedRounds) {
    const cap = Number.isFinite(Number(round.maxSpread))
      ? Number(round.maxSpread)
      : getRoundMaxSpread(rules, round.roundNumber);

    // Defer BYE / Gibson BYE points in the active (latest) round until all playing tables in that round finish
    // so BYE teams do not prematurely jump ahead in standings mid-round.
    const nonByeMatches = round.matches.filter((m) => !m.isBye);
    const roundAllNonByeDone = nonByeMatches.every((m) => evaluateMatch(m, rules, cap).completed);
    const countByes = roundAllNonByeDone || round.roundNumber < latestRoundNum;

    for (const m of round.matches) {
      if (m.advancesToFinals) continue;
      const ev = evaluateMatch(m, rules, cap);
      if (!ev.completed) continue;

      if (ev.isBye) {
        if (!countByes) continue;
        const sA = map.get(m.teamAId);
        if (sA) {
          sA.played += 1;
          sA.wins += 1;
          sA.byes += 1;
          sA.matchPoints += ev.pointsA;
          sA.cappedSpread += ev.cappedSpreadA;
          sA.rawSpread += ev.rawSpreadA;
          sA.history.push({
            round: round.roundNumber,
            result: 'BYE',
            points: ev.pointsA,
            spread: ev.cappedSpreadA,
            opponentId: null,
          });
        }
        continue;
      }

      const sA = map.get(m.teamAId);
      const sB = map.get(m.teamBId);
      if (sA) {
        sA.played += 1;
        sA.firstCount += 1;
        if (ev.resultA === 'W') sA.wins += 1;
        else if (ev.resultA === 'D') sA.draws += 1;
        else sA.losses += 1;
        sA.matchPoints += ev.pointsA;
        sA.cappedSpread += ev.cappedSpreadA;
        sA.rawSpread += ev.rawSpreadA;
        sA.totalNetScore += ev.netA;
        sA.opponents.push(m.teamBId);
        sA.history.push({
          round: round.roundNumber,
          result: ev.resultA,
          points: ev.pointsA,
          spread: ev.cappedSpreadA,
          score: ev.netA,
          oppScore: ev.netB,
          opponentId: m.teamBId,
        });
      }
      if (sB) {
        sB.played += 1;
        if (ev.resultB === 'W') sB.wins += 1;
        else if (ev.resultB === 'D') sB.draws += 1;
        else sB.losses += 1;
        sB.matchPoints += ev.pointsB;
        sB.cappedSpread += ev.cappedSpreadB;
        sB.rawSpread += -ev.rawSpreadA;
        sB.totalNetScore += ev.netB;
        sB.opponents.push(m.teamAId);
        sB.history.push({
          round: round.roundNumber,
          result: ev.resultB,
          points: ev.pointsB,
          spread: ev.cappedSpreadB,
          score: ev.netB,
          oppScore: ev.netA,
          opponentId: m.teamAId,
        });
      }
    }
  }

  const list = Array.from(map.values());

  // Official ranking order:
  // 1. Match points (Win=2, Draw=1, Loss=0)
  // 2. Cumulative capped spread
  // 3. Cumulative raw spread (breaks ties when matchPoints & cappedSpread are equal)
  // 4. Total net score
  // 5. Team code / name (deterministic)
  list.sort((a, b) => {
    if (b.matchPoints !== a.matchPoints) return b.matchPoints - a.matchPoints;
    if (b.cappedSpread !== a.cappedSpread) return b.cappedSpread - a.cappedSpread;
    if (b.rawSpread !== a.rawSpread) return b.rawSpread - a.rawSpread;
    if (b.totalNetScore !== a.totalNetScore) return b.totalNetScore - a.totalNetScore;
    return (a.code || a.name).localeCompare(b.code || b.name, 'th');
  });

  // Assign official ranks & flag exact ties on (matchPoints + cappedSpread + rawSpread)
  for (let i = 0; i < list.length; i++) {
    const prev = list[i - 1];
    const curr = list[i];
    const next = list[i + 1];
    const tiedWithPrev =
      prev &&
      prev.matchPoints === curr.matchPoints &&
      prev.cappedSpread === curr.cappedSpread &&
      prev.rawSpread === curr.rawSpread;
    const tiedWithNext =
      next &&
      next.matchPoints === curr.matchPoints &&
      next.cappedSpread === curr.cappedSpread &&
      next.rawSpread === curr.rawSpread;

    curr.rank = tiedWithPrev ? prev.rank : i + 1;
    curr.displayOrder = i + 1;
    curr.isTied = Boolean(tiedWithPrev || tiedWithNext);
    // Flag critical ties around top-2 cutoff or 3rd place cutoff
    curr.isCriticalTie =
      curr.isTied && curr.played > 0 && (curr.displayOrder <= 4);
  }

  return list;
}

/**
 * Shuffle helper (Fisher-Yates)
 */
function shuffle(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Pick Bye team for odd count:
 * Rule: Lowest-ranked team that has NOT received a Bye yet (or fewest byes).
 */
function pickByeIndex(orderedStandings) {
  if (orderedStandings.length % 2 === 0) return -1;
  let minByes = Infinity;
  for (const s of orderedStandings) {
    if (s.byes < minByes) minByes = s.byes;
  }
  for (let i = orderedStandings.length - 1; i >= 0; i--) {
    if (orderedStandings[i].byes === minByes) {
      return i;
    }
  }
  return orderedStandings.length - 1;
}

/**
 * Balance who goes first (teamA = starts first) based on fewer firstCount
 */
function orderFirstPlayer(stat1, stat2) {
  if (stat1.firstCount < stat2.firstCount) return [stat1, stat2];
  if (stat2.firstCount < stat1.firstCount) return [stat2, stat1];
  return [stat1, stat2];
}

/**
 * Generate Round 1 Random pairings (optionally avoiding same school)
 */
function generateRandomPairings(division) {
  const standings = calculateStandings(division, 0).filter((s) => !s.withdrawn);
  let pool = shuffle(standings);
  let byeTeam = null;

  if (pool.length % 2 === 1) {
    byeTeam = pool.pop();
  }

  const avoidSchool = Boolean(division.rules.avoidSameSchoolR1);
  if (avoidSchool && pool.length >= 4) {
    // Try up to 40 random shuffles to minimize same-school clashes
    let bestPool = pool;
    let bestClashes = Infinity;
    for (let attempt = 0; attempt < 40; attempt++) {
      const candidate = attempt === 0 ? pool : shuffle(pool);
      let clashes = 0;
      for (let i = 0; i < candidate.length; i += 2) {
        const s1 = (candidate[i].school || '').trim().toLowerCase();
        const s2 = (candidate[i + 1].school || '').trim().toLowerCase();
        if (s1 && s2 && s1 === s2) clashes++;
      }
      if (clashes < bestClashes) {
        bestClashes = clashes;
        bestPool = candidate;
        if (clashes === 0) break;
      }
    }
    pool = bestPool;
  }

  const matches = [];
  let table = 1;
  for (let i = 0; i < pool.length; i += 2) {
    matches.push({
      id: createId('m'),
      table: table++,
      teamAId: pool[i].teamId,
      teamBId: pool[i + 1].teamId,
      rawA: null,
      rawB: null,
      overA: 0,
      overB: 0,
      isBye: false,
      isRematch: false,
    });
  }

  if (byeTeam) {
    matches.push({
      id: createId('m'),
      table: table++,
      teamAId: byeTeam.teamId,
      teamBId: null,
      rawA: null,
      rawB: null,
      overA: 0,
      overB: 0,
      isBye: true,
      isRematch: false,
    });
  }

  return matches;
}

/**
 * Check if teamA strictly clinches ahead of teamB with `remainingRounds` left,
 * assuming worst-case loss (-maxSpreadPerRound, +0 pts) for teamA
 * and best-case win (+maxSpreadPerRound, +winPoints) for teamB.
 */
function strictlyUnreachable(leader, challenger, rules, remainingMaxSpreadSum, remainingRounds = 1) {
  const winPts = Number(rules.winPoints ?? 2);
  const maxChallengerPts = challenger.matchPoints + winPts * remainingRounds;
  if (leader.matchPoints > maxChallengerPts) return true;
  if (leader.matchPoints < maxChallengerPts) return false;

  // Same possible points: only guaranteed if spread is capped (maxSpread > 0)
  // and leader's worst-case spread still strictly beats challenger's best-case spread
  if (remainingMaxSpreadSum > 0) {
    const leaderWorstSpread = leader.cappedSpread - remainingMaxSpreadSum;
    const challengerBestSpread = challenger.cappedSpread + remainingMaxSpreadSum;
    return leaderWorstSpread > challengerBestSpread;
  }
  return false;
}

/**
 * Analyze Gibsonization eligibility for the final qualifying round (default Round 5).
 * A team in Top 2 is Gibsonized if even losing the final round by -maxSpread,
 * Rank 3 winning by +maxSpread still cannot catch or tie them.
 * A team ranked #4+ is a "non-contender" if even winning by +maxSpread cannot catch or tie Rank 3 losing by -maxSpread.
 */
export function analyzeGibsonize(division, targetRound = null) {
  const rules = division.rules || DEFAULT_RULES;
  const qualRounds = Number(rules.qualifyingRounds || 5);
  const roundNum = targetRound || division.rounds.length + 1;
  const enabled = rules.gibsonizeR5 !== false;
  const style = rules.gibsonizeStyle || 'advance';
  const isFinalQualifyingRound = roundNum === qualRounds && qualRounds >= 2;
  const roundMaxSpread = getRoundMaxSpread(rules, roundNum);
  const standings = calculateStandings(division, roundNum - 1).filter((s) => !s.withdrawn);

  const previousRounds = division.rounds.filter((r) => r.roundNumber < roundNum);
  const canAdvance = previousRounds.length === roundNum - 1 && previousRounds.every((r) =>
    r.matches.every((m) => evaluateMatch(m, rules, r.maxSpread).completed)
  );
  if (!isFinalQualifyingRound || standings.length < (style === 'advance' ? 3 : 4) || (style === 'advance' && !canAdvance)) {
    return {
      enabled,
      style,
      isFinalQualifyingRound,
      roundNumber: roundNum,
      roundMaxSpread,
      gibsonTeams: [],
      nonContenders: [],
      standings,
      details: [],
    };
  }

  const rank3 = standings[2];
  const gibsonTeams = [];
  const details = [];
  const advanceRules = style === 'advance'
    ? { ...rules, winPoints: Math.max(Number(rules.winPoints ?? 2), Number(rules.drawPoints ?? 1), Number(rules.byePoints ?? 2)) }
    : rules;
  const potentialSpread = style === 'advance' && roundMaxSpread > 0
    ? Math.max(roundMaxSpread, Number(rules.byeSpread ?? 100))
    : roundMaxSpread;

  for (let i = 0; i < 2; i++) {
    const cand = standings[i];
    if (strictlyUnreachable(cand, rank3, advanceRules, potentialSpread, 1)) {
      const winPts = Number(advanceRules.winPoints ?? 2);
      const ptsGap = cand.matchPoints - (rank3.matchPoints + winPts);
      const worstSpread = cand.cappedSpread - potentialSpread;
      const r3BestSpread = rank3.cappedSpread + potentialSpread;
      const reason =
        ptsGap > 0
          ? `นำอันดับ 3 (${rank3.name}) ขาด ${cand.matchPoints - rank3.matchPoints} คะแนน (ต่อให้แพ้เกม ${roundNum} ก็ยังนำ)`
          : `คะแนนนำ 1 เกม และผลต่างกรณีแย่สุด (${worstSpread >= 0 ? `+${worstSpread}` : worstSpread}) ยังเหนือกว่าอันดับ 3 กรณีดีสุด (${r3BestSpread >= 0 ? `+${r3BestSpread}` : r3BestSpread})`;
      gibsonTeams.push(cand);
      details.push({
        teamId: cand.teamId,
        code: cand.code,
        name: cand.name,
        rank: cand.rank,
        matchPoints: cand.matchPoints,
        cappedSpread: cand.cappedSpread,
        reason,
      });
    }
  }

  // Non-contenders: teams ranked #4+ that mathematically cannot catch or tie Rank 3 (out of prize contention)
  const nonContenders = [];
  for (let i = 3; i < standings.length; i++) {
    const t = standings[i];
    if (strictlyUnreachable(rank3, t, rules, roundMaxSpread, 1)) {
      nonContenders.push(t);
    }
  }

  return {
    enabled,
    style,
    isFinalQualifyingRound,
    roundNumber: roundNum,
    roundMaxSpread,
    gibsonTeams,
    nonContenders,
    standings,
    details,
  };
}

/**
 * Extract Gibsonized matches before running KOTH / Swiss on the remaining active contenders.
 */
function extractGibsonMatches(division, roundNumber, pool) {
  const analysis = analyzeGibsonize(division, roundNumber);
  if (!analysis.enabled || !analysis.isFinalQualifyingRound || analysis.gibsonTeams.length === 0) {
    return { gibsonMatches: [], remainingPool: pool, gibsonApplied: false, analysis };
  }

  const remaining = [...pool];
  const gibsonIds = new Set(analysis.gibsonTeams.map((g) => g.teamId));
  const detailMap = new Map(analysis.details.map((d) => [d.teamId, d]));
  const nonContenderIds = new Set(analysis.nonContenders.map((nc) => nc.teamId));

  // Pull Gibsonized teams out of the active pool
  const pulledGibsons = [];
  for (const g of analysis.gibsonTeams) {
    const idx = remaining.findIndex((x) => x.teamId === g.teamId);
    if (idx !== -1) pulledGibsons.push(remaining.splice(idx, 1)[0]);
  }

  const gibsonMatches = [];

  if (analysis.style === 'gibson_bye' || analysis.style === 'advance') {
    for (const g of pulledGibsons) {
      gibsonMatches.push({
        id: createId('m'),
        table: 0,
        teamAId: g.teamId,
        teamBId: null,
        rawA: null,
        rawB: null,
        overA: 0,
        overB: 0,
        isBye: true,
        isRematch: false,
        isGibson: true,
        advancesToFinals: analysis.style === 'advance',
        gibsonTeamId: g.teamId,
        gibsonReason: detailMap.get(g.teamId)?.reason || 'การันตีเข้าชิงชนะเลิศ 100% (Gibsonize)',
      });
    }
    return { gibsonMatches, remainingPool: remaining, gibsonApplied: true, analysis };
  }

  // Standard 'pair_non_contender' (tsh / A-Math official):
  // If 2 teams are Gibsonized and fewer than 2 non-contenders exist (tiny field),
  // pair the 2 Gibsonized teams against each other so the 3rd-place battle stays untouched.
  const availNonContenders = remaining.filter((t) => nonContenderIds.has(t.teamId));
  if (pulledGibsons.length === 2 && availNonContenders.length < 2) {
    const [first, second] = orderFirstPlayer(pulledGibsons[0], pulledGibsons[1]);
    gibsonMatches.push({
      id: createId('m'),
      table: 0,
      teamAId: first.teamId,
      teamBId: second.teamId,
      rawA: null,
      rawB: null,
      overA: 0,
      overB: 0,
      isBye: false,
      isRematch: first.opponents.includes(second.teamId),
      isGibson: true,
      gibsonTeamId: pulledGibsons[0].teamId,
      gibsonTeamIds: [pulledGibsons[0].teamId, pulledGibsons[1].teamId],
      gibsonReason: 'ทั้งอันดับ 1 และ 2 การันตีเข้าชิง 100% — จับคู่กันเองเพื่อไม่กระทบการแย่งอันดับ 3',
    });
    return { gibsonMatches, remainingPool: remaining, gibsonApplied: true, analysis };
  }

  // Pair each Gibsonized team with the highest-ranked non-contender (preferring no rematch among non-contenders;
  // if no mathematically eliminated non-contenders exist yet, pick the lowest-ranked team in remaining pool).
  for (const g of pulledGibsons) {
    const ncCandidates = remaining.filter((t) => nonContenderIds.has(t.teamId));
    let opp = null;
    if (ncCandidates.length > 0) {
      opp = ncCandidates.find((t) => !g.opponents.includes(t.teamId)) || ncCandidates[0];
    } else if (remaining.length > 0) {
      // Fallback: lowest-ranked team (preferring no rematch from bottom)
      for (let i = remaining.length - 1; i >= 0; i--) {
        if (!g.opponents.includes(remaining[i].teamId)) {
          opp = remaining[i];
          break;
        }
      }
      if (!opp) opp = remaining[remaining.length - 1];
    }

    if (opp) {
      const oppIdx = remaining.findIndex((x) => x.teamId === opp.teamId);
      if (oppIdx !== -1) remaining.splice(oppIdx, 1);
      const [first, second] = orderFirstPlayer(g, opp);
      gibsonMatches.push({
        id: createId('m'),
        table: 0,
        teamAId: first.teamId,
        teamBId: second.teamId,
        rawA: null,
        rawB: null,
        overA: 0,
        overB: 0,
        isBye: false,
        isRematch: first.opponents.includes(second.teamId),
        isGibson: true,
        gibsonTeamId: g.teamId,
        gibsonReason: detailMap.get(g.teamId)?.reason || 'การันตีเข้าชิงชนะเลิศ 100% (Gibsonize)',
      });
    } else {
      // Edge fallback: no opponent left
      gibsonMatches.push({
        id: createId('m'),
        table: 0,
        teamAId: g.teamId,
        teamBId: null,
        rawA: null,
        rawB: null,
        overA: 0,
        overB: 0,
        isBye: true,
        isRematch: false,
        isGibson: true,
        gibsonTeamId: g.teamId,
        gibsonReason: detailMap.get(g.teamId)?.reason || 'การันตีเข้าชิงชนะเลิศ 100% (Gibsonize)',
      });
    }
  }

  return { gibsonMatches, remainingPool: remaining, gibsonApplied: true, analysis };
}

/**
 * Generate King of the Hill (KOTH) pairings per Rule 2.2:
 * Rank 1 vs Rank 2, Rank 3 vs Rank 4, ... (with automatic Round 5 Gibsonization when enabled)
 */
function generateKothPairings(division, roundNumber) {
  const standings = calculateStandings(division, roundNumber - 1).filter((s) => !s.withdrawn);
  let pool = [...standings];
  let byeTeam = null;

  // If odd count and standard non-contender Gibsonize (or no Gibsonize), pick Bye first from non-Gibsonized lowest-ranked team
  const preAnalysis = analyzeGibsonize(division, roundNumber);
  const gibsonIdSet = new Set(
    preAnalysis.enabled && preAnalysis.isFinalQualifyingRound
      ? preAnalysis.gibsonTeams.map((g) => g.teamId)
      : []
  );

  if (preAnalysis.style === 'pair_non_contender' && pool.length % 2 === 1) {
    const eligibleForBye = pool.filter((t) => !gibsonIdSet.has(t.teamId));
    const byeIdxInElig = pickByeIndex(eligibleForBye);
    if (byeIdxInElig !== -1) {
      const picked = eligibleForBye[byeIdxInElig];
      const realIdx = pool.findIndex((t) => t.teamId === picked.teamId);
      if (realIdx !== -1) byeTeam = pool.splice(realIdx, 1)[0];
    }
  }

  const { gibsonMatches, remainingPool, gibsonApplied } = extractGibsonMatches(division, roundNumber, pool);
  pool = remainingPool;

  // In gibson_bye mode, if remaining pool is now odd, assign 1 normal Bye to lowest-ranked non-bye team
  if (!byeTeam && pool.length % 2 === 1) {
    const byeIdx = pickByeIndex(pool);
    if (byeIdx !== -1) {
      byeTeam = pool.splice(byeIdx, 1)[0];
    }
  }

  const matches = [];
  let table = 1;

  // Active contenders play on top boards (Board 1, 2, ...) so the battle for Finals & 3rd place is front and center
  for (let i = 0; i < pool.length; i += 2) {
    const [first, second] = orderFirstPlayer(pool[i], pool[i + 1]);
    const isRematch = first.opponents.includes(second.teamId);
    matches.push({
      id: createId('m'),
      table: table++,
      teamAId: first.teamId,
      teamBId: second.teamId,
      rawA: null,
      rawB: null,
      overA: 0,
      overB: 0,
      isBye: false,
      isRematch,
    });
  }

  // Place Gibsonized playing matches next, then Gibson BYE / normal BYE at the end
  const gibsonPlaying = gibsonMatches.filter((m) => !m.isBye);
  const gibsonByes = gibsonMatches.filter((m) => m.isBye);
  for (const gm of gibsonPlaying) {
    gm.table = table++;
    matches.push(gm);
  }
  for (const gb of gibsonByes) {
    gb.table = table++;
    matches.push(gb);
  }

  if (byeTeam) {
    matches.push({
      id: createId('m'),
      table: table++,
      teamAId: byeTeam.teamId,
      teamBId: null,
      rawA: null,
      rawB: null,
      overA: 0,
      overB: 0,
      isBye: true,
      isRematch: false,
    });
  }

  return { matches, gibsonApplied };
}

/**
 * Generate Swiss (No-Rematch preference) pairings with backtracking (with automatic Round 5 Gibsonization when enabled)
 */
function generateSwissPairings(division, roundNumber) {
  const standings = calculateStandings(division, roundNumber - 1).filter((s) => !s.withdrawn);
  let pool = [...standings];
  let byeTeam = null;

  const preAnalysis = analyzeGibsonize(division, roundNumber);
  const gibsonIdSet = new Set(
    preAnalysis.enabled && preAnalysis.isFinalQualifyingRound
      ? preAnalysis.gibsonTeams.map((g) => g.teamId)
      : []
  );

  if (preAnalysis.style === 'pair_non_contender' && pool.length % 2 === 1) {
    const eligibleForBye = pool.filter((t) => !gibsonIdSet.has(t.teamId));
    const byeIdxInElig = pickByeIndex(eligibleForBye);
    if (byeIdxInElig !== -1) {
      const picked = eligibleForBye[byeIdxInElig];
      const realIdx = pool.findIndex((t) => t.teamId === picked.teamId);
      if (realIdx !== -1) byeTeam = pool.splice(realIdx, 1)[0];
    }
  }

  const { gibsonMatches, remainingPool, gibsonApplied } = extractGibsonMatches(division, roundNumber, pool);
  pool = remainingPool;

  if (!byeTeam && pool.length % 2 === 1) {
    const byeIdx = pickByeIndex(pool);
    if (byeIdx !== -1) {
      byeTeam = pool.splice(byeIdx, 1)[0];
    }
  }

  const pairs = [];
  function backtrack(remaining, allowRematch) {
    if (remaining.length === 0) return true;
    const first = remaining[0];
    for (let i = 1; i < remaining.length; i++) {
      const cand = remaining[i];
      const playedBefore = first.opponents.includes(cand.teamId);
      if (!allowRematch && playedBefore) continue;

      const nextRem = remaining.filter((_, idx) => idx !== 0 && idx !== i);
      pairs.push([first, cand, playedBefore]);
      if (backtrack(nextRem, allowRematch)) return true;
      pairs.pop();
    }
    return false;
  }

  if (!backtrack(pool, false)) {
    pairs.length = 0;
    backtrack(pool, true);
  }

  const matches = [];
  let table = 1;
  for (const [p1, p2, playedBefore] of pairs) {
    const [first, second] = orderFirstPlayer(p1, p2);
    matches.push({
      id: createId('m'),
      table: table++,
      teamAId: first.teamId,
      teamBId: second.teamId,
      rawA: null,
      rawB: null,
      overA: 0,
      overB: 0,
      isBye: false,
      isRematch: playedBefore,
    });
  }

  const gibsonPlaying = gibsonMatches.filter((m) => !m.isBye);
  const gibsonByes = gibsonMatches.filter((m) => m.isBye);
  for (const gm of gibsonPlaying) {
    gm.table = table++;
    matches.push(gm);
  }
  for (const gb of gibsonByes) {
    gb.table = table++;
    matches.push(gb);
  }

  if (byeTeam) {
    matches.push({
      id: createId('m'),
      table: table++,
      teamAId: byeTeam.teamId,
      teamBId: null,
      rawA: null,
      rawB: null,
      overA: 0,
      overB: 0,
      isBye: true,
      isRematch: false,
    });
  }

  return { matches, gibsonApplied };
}

/**
 * Generate full Round Robin schedule (Berger / Circle Method) for < 7 teams (Rule 2.7)
 */
export function generateRoundRobinSchedule(division) {
  const teamIds = division.teams.filter(isTeamActive).map((t) => t.id);
  if (teamIds.length < 2) return [];

  const list = [...teamIds];
  const hasGhost = list.length % 2 === 1;
  if (hasGhost) list.push(null);

  const n = list.length;
  const totalRounds = n - 1;
  const schedule = [];

  for (let r = 0; r < totalRounds; r++) {
    const roundNumber = r + 1;
    const matches = [];
    let table = 1;

    for (let i = 0; i < n / 2; i++) {
      const a = list[i];
      const b = list[n - 1 - i];
      if (a === null || b === null) {
        const activeId = a || b;
        matches.push({
          id: createId('m'),
          table: table++,
          teamAId: activeId,
          teamBId: null,
          rawA: null,
          rawB: null,
          overA: 0,
          overB: 0,
          isBye: true,
          isRematch: false,
        });
      } else {
        // Alternate first player each round
        const [first, second] = (r + i) % 2 === 0 ? [a, b] : [b, a];
        matches.push({
          id: createId('m'),
          table: table++,
          teamAId: first,
          teamBId: second,
          rawA: null,
          rawB: null,
          overA: 0,
          overB: 0,
          isBye: false,
          isRematch: false,
        });
      }
    }

    // Move Bye to last table
    matches.sort((x, y) => Number(x.isBye) - Number(y.isBye));
    matches.forEach((m, idx) => {
      m.table = idx + 1;
    });

    schedule.push({
      roundNumber,
      mode: 'round_robin',
      maxSpread: getRoundMaxSpread(division.rules, roundNumber),
      matches,
    });

    // Rotate (keep index 0 fixed)
    const last = list.pop();
    list.splice(1, 0, last);
  }

  return schedule;
}

/**
 * Generate Round 1 Manual Physical Lot Draw pairings:
 * Each team has drawNumber 1..N (from physical draw on tournament day) ->
 * Board 1: #1 vs #2, Board 2: #3 vs #4, ... (Odd last #N gets BYE)
 */
export function generateManualDrawPairings(division, orderedTeamIds = null) {
  const activeTeams = division.teams.filter(isTeamActive);
  const n = activeTeams.length;
  if (n < 2) {
    throw new Error('ต้องมีผู้เข้าแข่งขันที่พร้อมแข่งอย่างน้อย 2 ทีมก่อนเริ่มประกบคู่');
  }

  let orderedTeams;
  if (Array.isArray(orderedTeamIds) && orderedTeamIds.length > 0) {
    if (orderedTeamIds.length !== n) {
      throw new Error(`จำนวนหมายเลขจับฉลากไม่ครบ (มี ${orderedTeamIds.length} จาก ${n} ทีม)`);
    }
    const teamMap = new Map(activeTeams.map((t) => [t.id, t]));
    const seen = new Set();
    orderedTeams = orderedTeamIds.map((id, idx) => {
      if (seen.has(id)) throw new Error(`พบทีมซ้ำในลำดับจับฉลากหมายเลข ${idx + 1}`);
      const t = teamMap.get(id);
      if (!t) throw new Error(`ไม่พบข้อมูลทีมที่พร้อมแข่งในลำดับจับฉลากหมายเลข ${idx + 1}`);
      seen.add(id);
      return { team: t, drawNumber: idx + 1 };
    });
  } else {
    const seenNums = new Set();
    const entries = [];
    for (const t of activeTeams) {
      const num = Number(t.drawNumber);
      if (!Number.isInteger(num) || num < 1 || num > n) {
        throw new Error(`ทีม "${t.name}" ยังไม่ได้กำหนดหมายเลขจับฉลากที่ถูกต้อง (ต้องเป็น 1–${n})`);
      }
      if (seenNums.has(num)) {
        throw new Error(`พบหมายเลขจับฉลากซ้ำกัน: หมายเลข ${num}`);
      }
      seenNums.add(num);
      entries.push({ team: t, drawNumber: num });
    }
    entries.sort((a, b) => a.drawNumber - b.drawNumber);
    orderedTeams = entries;
  }

  const matches = [];
  let table = 1;
  for (let i = 0; i + 1 < orderedTeams.length; i += 2) {
    matches.push({
      id: createId('m'),
      table: table++,
      teamAId: orderedTeams[i].team.id,
      teamBId: orderedTeams[i + 1].team.id,
      drawA: orderedTeams[i].drawNumber,
      drawB: orderedTeams[i + 1].drawNumber,
      rawA: null,
      rawB: null,
      overA: 0,
      overB: 0,
      isBye: false,
      isRematch: false,
    });
  }

  if (orderedTeams.length % 2 === 1) {
    const byeEntry = orderedTeams[orderedTeams.length - 1];
    matches.push({
      id: createId('m'),
      table: table++,
      teamAId: byeEntry.team.id,
      teamBId: null,
      drawA: byeEntry.drawNumber,
      drawB: null,
      rawA: null,
      rawB: null,
      overA: 0,
      overB: 0,
      isBye: true,
      isRematch: false,
    });
  }

  return matches;
}

/**
 * Generate the next round for a division
 */
export function generateNextRound(division, modeOverride = null) {
  if (division.teams.filter(isTeamActive).length < 2) {
    throw new Error('ต้องมีผู้เข้าแข่งขันที่พร้อมแข่งอย่างน้อย 2 ทีมก่อนเริ่มประกบคู่');
  }

  const nextRoundNum = division.rounds.length + 1;
  const mode = modeOverride || (nextRoundNum === 1 ? 'random' : division.rules.pairingMode || 'koth');

  let matches;
  let gibsonApplied = false;
  if (mode === 'manual_draw') {
    matches = generateManualDrawPairings(division);
  } else if (mode === 'random') {
    matches = generateRandomPairings(division);
  } else if (mode === 'swiss') {
    const res = generateSwissPairings(division, nextRoundNum);
    matches = res.matches;
    gibsonApplied = res.gibsonApplied;
  } else {
    const res = generateKothPairings(division, nextRoundNum);
    matches = res.matches;
    gibsonApplied = res.gibsonApplied;
  }

  return {
    roundNumber: nextRoundNum,
    mode,
    gibsonApplied,
    maxSpread: getRoundMaxSpread(division.rules, nextRoundNum),
    createdAt: new Date().toISOString(),
    matches,
  };
}

/**
 * Evaluate Finals (Supports Rule 2.5: 1-game Finals AND Rule 7.1-7.5: 2-game aggregate + repeatable Tiebreak boards)
 */
export function evaluateFinals(division) {
  const { finals, rules } = division;
  const standings = calculateStandings(division);
  const advancedIds = new Set(division.rounds.flatMap((round) =>
    round.matches.filter((m) => m.advancesToFinals).map((m) => m.teamAId)
  ));
  const finalists = standings.filter((s) => advancedIds.has(s.teamId));
  finalists.push(...standings.filter((s) => !advancedIds.has(s.teamId)).slice(0, Math.max(0, 2 - finalists.length)));
  const candidateIds = new Set(finalists.map((s) => s.teamId));
  const [top1, top2] = standings.filter((s) => candidateIds.has(s.teamId));

  const teamAId = finals.teamAId || (top1 ? top1.teamId : null);
  const teamBId = finals.teamBId || (top2 ? top2.teamId : null);
  const top3 = standings.find((s) => s.teamId !== teamAId && s.teamId !== teamBId);
  const invalidSameTeam = Boolean(teamAId && teamBId && teamAId === teamBId);
  const finalsGamesCount = Number(rules.finalsGames ?? 2);
  const penaltyRate = Number(rules.overtimePenaltyPerMin ?? 10);
  const formatConfirmed = Boolean(rules.finalsFormatConfirmed);

  const gamesToUse = (finals.games || []).slice(0, finalsGamesCount);
  let totalA = 0;
  let totalB = 0;
  let completedCount = 0;

  const evalBoard = (g, idx) => {
    const rawA = g?.rawA === '' || g?.rawA === null || g?.rawA === undefined ? null : Number(g.rawA);
    const rawB = g?.rawB === '' || g?.rawB === null || g?.rawB === undefined ? null : Number(g.rawB);
    const overA = Math.max(0, Math.ceil(Number(g?.overA || 0)));
    const overB = Math.max(0, Math.ceil(Number(g?.overB || 0)));
    if (rawA === null || rawB === null || !Number.isFinite(rawA) || !Number.isFinite(rawB)) {
      return { gameNumber: idx + 1, completed: false, netA: null, netB: null };
    }
    return {
      gameNumber: idx + 1,
      completed: true,
      netA: rawA - overA * penaltyRate,
      netB: rawB - overB * penaltyRate,
    };
  };

  const gameResults = gamesToUse.map((g, idx) => {
    const res = evalBoard(g, idx);
    if (res.completed) {
      totalA += res.netA;
      totalB += res.netB;
      completedCount += 1;
    }
    return res;
  });

  const allMainGamesDone = completedCount === finalsGamesCount && finalsGamesCount > 0 && !invalidSameTeam;
  const needsTiebreak = allMainGamesDone && totalA === totalB;

  // Backward-compatible normalization for tiebreakGames array
  const rawTbList = Array.isArray(finals.tiebreakGames) && finals.tiebreakGames.length > 0
    ? finals.tiebreakGames
    : finals.tiebreakGame
      ? [finals.tiebreakGame]
      : [{ gameNumber: 1, rawA: null, rawB: null, overA: 0, overB: 0 }];

  const tbResults = needsTiebreak ? rawTbList.map((g, idx) => evalBoard(g, idx)) : [];
  let winnerFromTb = null;
  let tbStillTied = false;

  if (needsTiebreak && tbResults.length > 0) {
    for (const r of tbResults) {
      if (!r.completed) {
        tbStillTied = false;
        break;
      }
      if (r.netA > r.netB) {
        winnerFromTb = 'A';
        tbStillTied = false;
        break;
      } else if (r.netB > r.netA) {
        winnerFromTb = 'B';
        tbStillTied = false;
        break;
      } else {
        tbStillTied = true;
      }
    }
  }

  let provisionalWinnerId = null;
  let provisionalRunnerUpId = null;

  if (allMainGamesDone) {
    if (totalA > totalB) {
      provisionalWinnerId = teamAId;
      provisionalRunnerUpId = teamBId;
    } else if (totalB > totalA) {
      provisionalWinnerId = teamBId;
      provisionalRunnerUpId = teamAId;
    } else if (winnerFromTb === 'A') {
      provisionalWinnerId = teamAId;
      provisionalRunnerUpId = teamBId;
    } else if (winnerFromTb === 'B') {
      provisionalWinnerId = teamBId;
      provisionalRunnerUpId = teamAId;
    }
  }

  // Declare champion immediately once main games (and any tiebreak) resolve
  const championId = provisionalWinnerId;
  const runnerUpId = provisionalRunnerUpId;

  return {
    teamAId,
    teamBId,
    invalidSameTeam,
    thirdPlaceId: top3 ? top3.teamId : null,
    finalsGamesCount,
    formatConfirmed: true,
    gameResults,
    totalA,
    totalB,
    allMainGamesDone,
    needsTiebreak,
    tbResults,
    tbResult: tbResults[tbResults.length - 1] || { completed: false, netA: null, netB: null },
    tbStillTied,
    provisionalWinnerId,
    provisionalRunnerUpId,
    championId,
    runnerUpId,
  };
}

