// Automated Unit Tests for A-Math Tournament Engine (including all P0 QA edge cases)
import assert from 'node:assert/strict';
import {
  createInitialState,
  evaluateMatch,
  calculateStandings,
  generateNextRound,
  generateRoundRobinSchedule,
  evaluateFinals,
  createId,
} from './public/engine.js';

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
  assert.equal(st.divisions[0].rules.finalsFormatConfirmed, false, 'Finals format starts unconfirmed until committee confirms');
  console.log('✓ Test 1 passed: Initial divisions, Max Spreads (250/200) & unconfirmed finals guard');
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

  // Add TB2: Team B wins 430-410, but format NOT yet confirmed -> official championId must stay null!
  div.finals.tiebreakGames.push({ gameNumber: 2, rawA: 410, rawB: 430, overA: 0, overB: 0 });
  const fUnconfirmed = evaluateFinals(div);
  assert.equal(fUnconfirmed.provisionalWinnerId, div.teams[1].id);
  assert.equal(fUnconfirmed.championId, null, 'Must NOT declare official champion before committee confirms finals format');

  // Confirm format -> official champion declared!
  div.rules.finalsFormatConfirmed = true;
  div.rules.finalsConfirmedBy = 'คณะกรรมการจัดการแข่งขัน';
  const fConfirmed = evaluateFinals(div);
  assert.equal(fConfirmed.championId, div.teams[1].id);
  assert.equal(fConfirmed.runnerUpId, div.teams[0].id);
  console.log('✓ Test 6 passed: Finals aggregate tie -> TB1 tie -> TB2 win + unconfirmed & same-team guards');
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

console.log('\nAll 7 A-Math Engine tests passed 100%!');
