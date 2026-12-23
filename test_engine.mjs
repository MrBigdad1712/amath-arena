// Automated Unit Tests for A-Math Tournament Engine (including all P0 QA edge cases)
import assert from 'node:assert/strict';
import {
  createInitialState,
  evaluateMatch,
  calculateStandings,
  generateNextRound,
  generateRoundRobinSchedule,
  evaluateFinals,
  analyzeGibsonize,
  getTableLabel,
  createId,
} from './public/engine.js';
import { generateQRMatrix } from './public/qr.js';

function makeTestTeams(count, prefix = 'T') {
  return Array.from({ length: count }, (_, i) => ({
    id: createId('t'),
    code: `${prefix}${String(i + 1).padStart(2, '0')}`,
    name: `Team ${i + 1}`,
    school: `School ${(i % 4) + 1}`,
    members: [],
  }));
}

console.log('Running A-Math Arena Engine P0 Test Suite...\n');

// Test 1: Initial 2 divisions & regulations
{
  const st = createInitialState();
  assert.equal(st.divisions.length, 2);
  assert.deepEqual(st.divisions[0].rules.roundMaxSpreads, [250, 250, 250, 250, 200]);
  assert.equal(st.divisions[0].rules.finalsGames, 2, 'Finals defaults to 2-game aggregate');
  console.log('✓ Test 1 passed: Initial divisions, Max Spreads (250/200) & 2-game Finals default');
}

// Test 2: Max Spread Cap + Overtime Penalty (-10/min) + Draw + Bye
{
  const st = createInitialState();
  const rules = st.divisions[0].rules;
  const evR1 = evaluateMatch({ rawA: 520, rawB: 200, overA: 0, overB: 0, isBye: false }, rules, 250);
  assert.equal(evR1.cappedSpreadA, 250);
  assert.equal(evR1.cappedSpreadB, -250);
  assert.equal(evR1.isCapped, true);

  const evR5 = evaluateMatch({ rawA: 520, rawB: 200, overA: 0, overB: 0, isBye: false }, rules, 200);
  assert.equal(evR5.cappedSpreadA, 200);

  const evDraw = evaluateMatch({ rawA: 400, rawB: 380, overA: 2, overB: 0, isBye: false }, rules, 250);
  assert.equal(evDraw.pointsA, 1);
  assert.equal(evDraw.pointsB, 1);

  const evBye = evaluateMatch({ isBye: true }, rules, 250);
  assert.equal(evBye.pointsA, 2);
  assert.equal(evBye.cappedSpreadA, 100);
  console.log('✓ Test 2 passed: Max spread cap, overtime penalty, draw & bye rules');
}

// Test 3: 6-team Round Robin (Case J1)
{
  const st = createInitialState();
  const div = st.divisions[0];
  div.teams = makeTestTeams(6, 'P');
  const sched = generateRoundRobinSchedule(div);
  assert.equal(sched.length, 5, '6 teams Round Robin = 5 rounds');

  const seenPairs = new Set();
  for (const r of sched) {
    assert.equal(r.matches.length, 3, '3 matches per round for 6 teams');
    assert.equal(r.matches.filter((m) => m.isBye).length, 0, 'No Bye for even 6 teams');
    for (const m of r.matches) {
      const key = [m.teamAId, m.teamBId].sort().join('|');
      assert.ok(!seenPairs.has(key), `Duplicate matchup: ${key}`);
      seenPairs.add(key);
    }
  }
  assert.equal(seenPairs.size, 15, 'C(6,2) = 15 unique matches');
  console.log('✓ Test 3 passed: 6-team Round Robin (5 rounds, 15 unique pairs, zero byes)');
}

// Test 4: 7-team KOTH with Bye rotation (Case J2)
{
  const st = createInitialState();
  const div = st.divisions[0];
  div.teams = makeTestTeams(7, 'P'); // 7 teams
  const r1 = generateNextRound(div);
  assert.equal(r1.matches.filter((m) => m.isBye).length, 1);
  const byeR1Team = r1.matches.find((m) => m.isBye).teamAId;
  r1.matches.forEach((m, idx) => {
    if (!m.isBye) { m.rawA = 460 + idx * 20; m.rawB = 310; }
  });
  div.rounds.push(r1);

  const stand1 = calculateStandings(div);
  const r2 = generateNextRound(div);
  const byeR2Team = r2.matches.find((m) => m.isBye).teamAId;
  assert.notEqual(byeR2Team, byeR1Team, 'Bye must rotate to a different team');
  const top2Set = new Set([stand1[0].teamId, stand1[1].teamId]);
  assert.ok(top2Set.has(r2.matches[0].teamAId) && top2Set.has(r2.matches[0].teamBId), 'KOTH Board 1 = Rank 1 vs 2');
  console.log('✓ Test 4 passed: 7-team KOTH pairing & Bye rotation');
}

// Test 5: Critical Tie in Top-4 Qualifying Cutoff (Case J3)
{
  const st = createInitialState();
  const div = st.divisions[1];
  div.teams = makeTestTeams(4, 'M');
  // Two winners with exact same points (2) and exact same capped spread (+100)
  div.rounds.push({
    roundNumber: 1,
    mode: 'random',
    maxSpread: 250,
    matches: [
      { id: 'm1', table: 1, teamAId: div.teams[0].id, teamBId: div.teams[2].id, rawA: 450, rawB: 350, overA: 0, overB: 0, isBye: false },
      { id: 'm2', table: 2, teamAId: div.teams[1].id, teamBId: div.teams[3].id, rawA: 450, rawB: 350, overA: 0, overB: 0, isBye: false },
    ],
  });
  const stand = calculateStandings(div);
  assert.equal(stand[0].rank, 1);
  assert.equal(stand[1].rank, 1, 'Exact tied teams share rank 1');
  assert.equal(stand[0].isCriticalTie, true, 'Must flag critical tie in top 4');
  assert.equal(stand[1].isCriticalTie, true);
  console.log('✓ Test 5 passed: Critical tie detection in qualifying cutoff zone');
}

// Test 6: Finals Aggregate Tie -> TB1 Tie -> TB2 Resolution + Unconfirmed Format Guard + Same Team Guard (Case J4)
{
  const st = createInitialState();
  const div = st.divisions[1];
  div.teams = makeTestTeams(4, 'M');
  div.rules.finalsGames = 2;

  // Same team guard
  div.finals.teamAId = div.teams[0].id;
  div.finals.teamBId = div.teams[0].id;
  assert.equal(evaluateFinals(div).invalidSameTeam, true, 'Must flag same team on both sides');

  // Proper pair, aggregate tie 800-800
  div.finals.teamBId = div.teams[1].id;
  div.finals.games[0] = { gameNumber: 1, rawA: 420, rawB: 400, overA: 0, overB: 0 };
  div.finals.games[1] = { gameNumber: 2, rawA: 380, rawB: 400, overA: 0, overB: 0 };

  // TB1 ALSO ties 395-395!
  div.finals.tiebreakGames = [{ gameNumber: 1, rawA: 395, rawB: 395, overA: 0, overB: 0 }];
  const fTb1Tied = evaluateFinals(div);
  assert.equal(fTb1Tied.needsTiebreak, true);
  assert.equal(fTb1Tied.tbStillTied, true, 'Must detect TB1 is still tied');
  assert.equal(fTb1Tied.championId, null);

  // Add TB2: Team B wins 430-410 -> champion declared immediately without extra confirmation click!
  div.finals.tiebreakGames.push({ gameNumber: 2, rawA: 410, rawB: 430, overA: 0, overB: 0 });
  const fResolved = evaluateFinals(div);
  assert.equal(fResolved.championId, div.teams[1].id);
  assert.equal(fResolved.runnerUpId, div.teams[0].id);
  console.log('✓ Test 6 passed: Finals aggregate tie -> TB1 tie -> TB2 win immediate champion & same-team guard');
}

// Test 7: Round 1 Physical Lot Draw (1 vs 2, 3 vs 4, ... + odd Bye + duplicate guard)
{
  const st = createInitialState();
  const div = st.divisions[0];
  div.teams = makeTestTeams(5, 'P');
  // Assign draw numbers out of order: Team 5 -> #1, Team 2 -> #2, Team 4 -> #3, Team 1 -> #4, Team 3 -> #5 (BYE)
  div.teams[4].drawNumber = 1;
  div.teams[1].drawNumber = 2;
  div.teams[3].drawNumber = 3;
  div.teams[0].drawNumber = 4;
  div.teams[2].drawNumber = 5;

  const r1 = generateNextRound(div, 'manual_draw');
  assert.equal(r1.mode, 'manual_draw');
  assert.equal(r1.matches.length, 3);
  assert.equal(r1.matches[0].table, 1);
  assert.equal(r1.matches[0].teamAId, div.teams[4].id);
  assert.equal(r1.matches[0].teamBId, div.teams[1].id);
  assert.equal(r1.matches[0].drawA, 1);
  assert.equal(r1.matches[0].drawB, 2);
  assert.equal(r1.matches[1].table, 2);
  assert.equal(r1.matches[1].teamAId, div.teams[3].id);
  assert.equal(r1.matches[1].teamBId, div.teams[0].id);
  assert.equal(r1.matches[2].isBye, true);
  assert.equal(r1.matches[2].teamAId, div.teams[2].id);
  assert.equal(r1.matches[2].drawA, 5);

  // Duplicate drawNumber must throw
  div.teams[2].drawNumber = 1;
  assert.throws(() => generateNextRound(div, 'manual_draw'), /ซ้ำ/);
  console.log('✓ Test 7 passed: Round 1 physical lot draw (1-2, 3-4, odd Bye & duplicate guard)');
}

// Helper to construct 4 completed rounds yielding controlled standings
function makeDivAfter4Rounds(teamCount, scoresPerRound) {
  const st = createInitialState();
  const div = st.divisions[0];
  div.teams = makeTestTeams(teamCount, 'G');
  for (let r = 1; r <= 4; r++) {
    const matches = scoresPerRound[r - 1].map(([aIdx, bIdx, rawA, rawB], idx) => ({
      id: `m_${r}_${idx}`,
      table: idx + 1,
      teamAId: div.teams[aIdx].id,
      teamBId: bIdx === null ? null : div.teams[bIdx].id,
      rawA,
      rawB,
      overA: 0,
      overB: 0,
      isBye: bIdx === null,
      isRematch: false,
    }));
    div.rounds.push({ roundNumber: r, mode: r === 1 ? 'random' : 'koth', maxSpread: 250, matches });
  }
  return div;
}

// Test 8: Round 5 Gibsonize (standard pair_non_contender) — Rank 1 clinches Top 2 -> pulled out so Rank 2 vs Rank 3 on Board 1!
{
  // 6 teams, after 4 rounds:
  // T0: 4W (8 pts, +700) — clinched vs T2 (6 pts, +250): 700 - 250 = 450 > 2*200 (400)!
  // T1: 3W1L (6 pts, +300) — fighting for 2nd!
  // T2: 3W1L (6 pts, +250) — fighting for 2nd!
  // T3: 2W2L (4 pts, +50)  — still can tie T2 for 3rd!
  // T4: 0W4L (0 pts, -600) — non-contender!
  // T5: 0W4L (0 pts, -700) — non-contender!
  const div = makeDivAfter4Rounds(6, [
    [[0, 4, 450, 250], [1, 5, 450, 250], [2, 3, 400, 300]],
    [[0, 5, 450, 250], [1, 4, 450, 250], [2, 3, 400, 300]],
    [[0, 1, 450, 300], [2, 4, 400, 300], [3, 5, 450, 300]],
    [[0, 2, 400, 250], [1, 5, 450, 400], [3, 4, 400, 300]],
  ]);
  const stand4 = calculateStandings(div);
  assert.equal(stand4[0].teamId, div.teams[0].id);
  assert.equal(stand4[0].matchPoints, 8);
  assert.equal(stand4[0].cappedSpread, 700);
  assert.equal(stand4[2].matchPoints, 6);
  assert.equal(stand4[2].cappedSpread, 150);

  for (const mode of ['koth', 'swiss']) {
    const advanced = structuredClone(div);
    const lastRound = generateNextRound(advanced, mode);
    const entry = lastRound.matches.find((m) => m.advancesToFinals);
    assert.equal(entry?.teamAId, div.teams[0].id);
    assert.equal(entry.teamBId, null);
    assert.equal(lastRound.matches.filter((m) => m.teamAId === entry.teamAId || m.teamBId === entry.teamAId).length, 1);
    for (const match of lastRound.matches.filter((m) => !m.isBye)) {
      Object.assign(match, { rawA: 300, rawB: 250 });
    }
    advanced.rounds.push(lastRound);
    const qualified = calculateStandings(advanced).find((team) => team.teamId === entry.teamAId);
    assert.equal(qualified.played, 4);
    assert.equal(qualified.matchPoints, stand4[0].matchPoints);
    assert.equal(qualified.cappedSpread, stand4[0].cappedSpread);
    const finals = evaluateFinals(advanced);
    assert.ok([finals.teamAId, finals.teamBId].includes(entry.teamAId));
  }
  const incomplete = structuredClone(div);
  incomplete.rounds[3].matches[0].rawA = null;
  assert.equal(analyzeGibsonize(incomplete, 5).gibsonTeams.length, 0);

  div.rules.gibsonizeStyle = 'pair_non_contender';
  const info = analyzeGibsonize(div, 5);
  assert.equal(info.gibsonTeams.length, 1, 'Exactly Rank 1 should be Gibsonized');
  assert.equal(info.gibsonTeams[0].teamId, div.teams[0].id);
  assert.ok(info.nonContenders.length >= 2, 'Bottom 0-4 teams are mathematically out of contention');

  const r5 = generateNextRound(div);
  assert.equal(r5.roundNumber, 5);
  assert.equal(r5.gibsonApplied, true);
  // Board 1 must be Rank 2 vs Rank 3 (the live battle for Finals!)
  const b1Ids = new Set([r5.matches[0].teamAId, r5.matches[0].teamBId]);
  assert.ok(b1Ids.has(stand4[1].teamId) && b1Ids.has(stand4[2].teamId), 'Board 1 must pair Rank 2 vs Rank 3');
  // Gibsonized match must contain T0 paired with a non-contender (NOT Rank 2 or Rank 3)
  const gMatch = r5.matches.find((m) => m.isGibson);
  assert.ok(gMatch && !gMatch.isBye, 'Standard Gibsonize pairs Rank 1 vs non-contender');
  const gPair = new Set([gMatch.teamAId, gMatch.teamBId]);
  assert.ok(gPair.has(div.teams[0].id));
  assert.ok(gPair.has(div.teams[4].id) || gPair.has(div.teams[5].id), 'Opponent must be a non-contender');
  console.log('✓ Test 8 passed: Round 5 Gibsonize pulls clinched Rank 1 to non-contender & pairs Rank 2 vs Rank 3 on Board 1');
}

// Test 9: Exact boundary check (spread gap == 2 * M5 = 400 must NOT Gibsonize because a tie is still possible!)
{
  const div = makeDivAfter4Rounds(6, [
    [[0, 4, 400, 250], [1, 5, 450, 250], [2, 3, 400, 300]],
    [[0, 5, 400, 250], [1, 4, 450, 250], [2, 3, 400, 300]],
    [[0, 1, 400, 300], [2, 4, 400, 300], [3, 5, 450, 300]],
    [[0, 2, 400, 250], [1, 5, 450, 400], [3, 4, 400, 300]],
  ]);
  // T0: 8 pts, +550 (150+150+100+150); T2: 6 pts, +150 (100+100+100-150) -> diff = exactly 400 == 2 * 200!
  const stand4 = calculateStandings(div);
  assert.equal(stand4[0].cappedSpread - stand4[2].cappedSpread, 400);
  const info = analyzeGibsonize(div, 5);
  assert.equal(info.gibsonTeams.length, 0, 'Exact 2*M5 gap can still tie so must NOT Gibsonize');
  console.log('✓ Test 9 passed: Exact 2*MaxSpread tie boundary does NOT falsely trigger Gibsonize');
}

// Test 10: Round 5 Gibsonize 'gibson_bye' style on odd 7-team field (1 Gibson BYE leaves 6 even teams = 0 extra Byes!)
{
  const div = makeDivAfter4Rounds(7, [
    [[0, 4, 450, 250], [1, 5, 450, 250], [2, 3, 400, 300], [6, null, null, null]],
    [[0, 5, 450, 250], [1, 4, 450, 250], [2, 6, 400, 300], [3, null, null, null]],
    [[0, 1, 450, 300], [2, 4, 400, 300], [3, 6, 450, 300], [5, null, null, null]],
    [[0, 2, 450, 250], [1, 6, 450, 350], [3, 5, 450, 300], [4, null, null, null]],
  ]);
  div.rules.gibsonizeStyle = 'gibson_bye';
  const r5 = generateNextRound(div);
  assert.equal(r5.gibsonApplied, true);
  const byes = r5.matches.filter((m) => m.isBye);
  assert.equal(byes.length, 1, '1 Gibson BYE on 7 teams leaves 6 active teams -> zero extra normal Byes');
  assert.equal(byes[0].isGibson, true);
  assert.equal(byes[0].teamAId, div.teams[0].id);
  assert.equal(r5.matches.filter((m) => !m.isBye).length, 3, 'Remaining 6 active teams form 3 clean playing boards');
  console.log('✓ Test 10 passed: Round 5 Gibson BYE mode on odd 7-team field leaves clean even active boards');
}

// Test 11: Deferred BYE scoring — BYE / Gibson BYE points must NOT be added to standings until all playing tables in that round finish
{
  const div = makeDivAfter4Rounds(7, [
    [[0, 4, 450, 250], [1, 5, 450, 250], [2, 3, 400, 300], [6, null, null, null]],
    [[0, 5, 450, 250], [1, 4, 450, 250], [2, 6, 400, 300], [3, null, null, null]],
    [[0, 1, 450, 300], [2, 4, 400, 300], [3, 6, 450, 300], [5, null, null, null]],
    [[0, 2, 450, 250], [1, 6, 450, 350], [3, 5, 450, 300], [4, null, null, null]],
  ]);
  div.rules.gibsonizeStyle = 'gibson_bye';
  const beforeR5 = calculateStandings(div);
  const t0Before = beforeR5.find((s) => s.teamId === div.teams[0].id);
  assert.equal(t0Before.played, 4);
  assert.equal(t0Before.matchPoints, 8);

  const r5 = generateNextRound(div);
  div.rounds.push(r5);

  // Mid-round (0 playing tables scored): Gibson BYE must NOT have been added yet!
  const midR5 = calculateStandings(div);
  const t0Mid = midR5.find((s) => s.teamId === div.teams[0].id);
  assert.equal(t0Mid.played, 4, 'Gibson BYE must NOT count before playing tables finish');
  assert.equal(t0Mid.matchPoints, 8);

  // Finish all playing tables in Round 5 -> Gibson BYE automatically counts!
  for (const m of r5.matches) {
    if (!m.isBye) {
      m.rawA = 410;
      m.rawB = 360;
    }
  }
  const afterR5 = calculateStandings(div);
  const t0After = afterR5.find((s) => s.teamId === div.teams[0].id);
  assert.equal(t0After.played, 5, 'Once all playing tables finish, Gibson BYE counts automatically');
  assert.equal(t0After.matchPoints, 10);
  console.log('✓ Test 11 passed: Deferred BYE scoring holds BYE points until all playing tables in the round finish');
}

// Test 12: ISO 18004 QR Code structural invariants (timing pattern (6,8)/(8,6), dark module (size-8,8), mirrored format copies)
{
  const m = generateQRMatrix('https://mrbigdad1712.github.io/amath-arena/?view=live&div=div_primary&source=supabase');
  const n = m.length;
  assert.equal(m[6][8], 1, 'Timing pattern at (6,8) must be dark (1)');
  assert.equal(m[8][6], 1, 'Timing pattern at (8,6) must be dark (1)');
  assert.equal(m[n - 8][8], 1, 'Mandatory dark module at (size-8,8) must be 1');
  // Copy 1 & Copy 2 of format info must match bit-for-bit
  for (let i = 0; i <= 5; i++) assert.equal(m[8][i], m[n - 1 - i][8], `Format bit ${14 - i} copy mismatch`);
  assert.equal(m[8][7], m[n - 7][8], 'Format bit 8 copy mismatch');
  assert.equal(m[8][8], m[8][n - 8], 'Format bit 7 copy mismatch');
  assert.equal(m[7][8], m[8][n - 7], 'Format bit 6 copy mismatch');
  for (let i = 0; i <= 5; i++) assert.equal(m[5 - i][8], m[8][n - 6 + i], `Format bit ${5 - i} copy mismatch`);
  console.log('✓ Test 12 passed: ISO 18004 QR timing pattern, dark module, and format info copies verified');
}

// Test 13: Custom Table Labels (A1, B5, fallback to numeric, match-level override)
{
  const st = createInitialState();
  const div = st.divisions[0];
  assert.equal(getTableLabel(div, 1), '1');
  div.rules.tableLabels = ['A1', 'A2', '', 'B5'];
  assert.equal(getTableLabel(div, 1), 'A1');
  assert.equal(getTableLabel(div, 2), 'A2');
  assert.equal(getTableLabel(div, 3), '3', 'Empty custom slot falls back to numeric table');
  assert.equal(getTableLabel(div, 4), 'B5');
  assert.equal(getTableLabel(div, 1, { tableLabel: 'VIP-1' }), 'VIP-1', 'Match override takes priority');
  console.log('✓ Test 13 passed: Custom table labels (A1/B5, numeric fallback & override)');
}

// Test 14: Check-in & Withdraw (withdrawn teams excluded from future pairings while preserving past history)
{
  const st = createInitialState();
  const div = st.divisions[0];
  for (let i = 1; i <= 6; i++) {
    div.teams.push({ id: `w${i}`, code: `W${i}`, name: `Team ${i}`, school: `School ${i}`, checkedIn: true, withdrawn: false });
  }
  // Round 1: all 6 active -> 3 playing matches
  const r1 = generateNextRound(div, 'random');
  assert.equal(r1.matches.length, 3);
  r1.matches.forEach((m) => { m.rawA = 400; m.rawB = 350; });
  div.rounds.push(r1);

  // Withdraw team w6 after Round 1 -> 5 active teams left -> Round 2 must have 2 playing matches + 1 BYE, and w6 must NOT be paired
  div.teams[5].withdrawn = true;
  const r2 = generateNextRound(div, 'koth');
  const r2TeamIds = r2.matches.flatMap((m) => [m.teamAId, m.teamBId]).filter(Boolean);
  assert.ok(!r2TeamIds.includes('w6'), 'Withdrawn team must not be paired in Round 2');
  assert.equal(r2TeamIds.length, 5, 'All 5 remaining active teams must be paired or given BYE');
  assert.equal(r2.matches.filter((m) => m.isBye).length, 1, 'Odd active count (5) must produce 1 BYE');

  // Standings still preserve w6's Round 1 history and mark withdrawn=true
  const standings = calculateStandings(div);
  const s6 = standings.find((s) => s.teamId === 'w6');
  assert.ok(s6, 'Withdrawn team remains in standings history');
  assert.equal(s6.withdrawn, true);
  assert.equal(s6.played, 1, 'Withdrawn team keeps Round 1 played count');

  // Round Robin schedule also excludes withdrawn team
  const rr = generateRoundRobinSchedule(div);
  const rrTeamIds = new Set(rr.flatMap((r) => r.matches.flatMap((m) => [m.teamAId, m.teamBId]).filter(Boolean)));
  assert.ok(!rrTeamIds.has('w6'), 'Round Robin must exclude withdrawn team');
  console.log('✓ Test 14 passed: Check-in & Withdraw excludes withdrawn teams from future pairings while preserving history');
}

// Test 15: Tiebreaker on cumulative raw spread (rawSpread) when matchPoints and cappedSpread are tied
{
  const st = createInitialState();
  const div = st.divisions[0];
  div.teams = [
    { id: 'a', code: 'A', name: 'Team A', school: 'S1' },
    { id: 'b', code: 'B', name: 'Team B', school: 'S2' },
    { id: 'c', code: 'C', name: 'Team C', school: 'S3' },
    { id: 'd', code: 'D', name: 'Team D', school: 'S4' },
  ];
  // Both A and C hit the +250 max spread cap, but C won by +320 raw spread vs A's +270 raw spread
  div.rounds.push({
    roundNumber: 1,
    mode: 'random',
    maxSpread: 250,
    matches: [
      { id: 'm1', table: 1, teamAId: 'a', teamBId: 'b', rawA: 520, rawB: 250, overA: 0, overB: 0, isBye: false },
      { id: 'm2', table: 2, teamAId: 'c', teamBId: 'd', rawA: 500, rawB: 180, overA: 0, overB: 0, isBye: false },
    ],
  });
  const standings = calculateStandings(div);
  assert.equal(standings[0].teamId, 'c', 'Higher cumulative raw spread (+320 vs +270) must rank #1');
  assert.equal(standings[0].rank, 1);
  assert.equal(standings[1].teamId, 'a');
  assert.equal(standings[1].rank, 2, 'Distinct rank when rawSpread breaks the tie');
  console.log('✓ Test 15 passed: Cumulative raw spread (rawSpread) breaks ties when matchPoints & cappedSpread are equal');
}

console.log('\nAll 15 A-Math Arena tests passed 100%!');
