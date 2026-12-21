// Excel / CSV Import & Export Helpers (UTF-8 BOM safe for Thai in Microsoft Excel)
import { calculateStandings, evaluateMatch, evaluateFinals, getTableLabel, createId } from './engine.js?v=20261221a';

function escapeCsv(val) {
  const str = String(val ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function downloadBlob(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 200);
}

/**
 * Parse CSV or Tab-separated text (e.g., pasted directly from Excel / Google Sheets)
 * Columns supported: [รหัสทีม], ชื่อทีม, โรงเรียน, สมาชิก 1, สมาชิก 2
 */
export function parseTeamsText(rawText, existingCount = 0, codePrefix = 'T') {
  const lines = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (!lines.length) return [];

  const delimiter = lines[0].includes('\t') ? '\t' : ',';
  const rows = lines.map((line) => {
    if (delimiter === '\t') return line.split('\t').map((c) => c.trim());
    // Basic CSV split honoring quotes
    const out = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  });

  // Skip header row if detected
  const firstRowJoined = rows[0].join(' ').toLowerCase();
  const hasHeader =
    firstRowJoined.includes('ชื่อ') ||
    firstRowJoined.includes('โรงเรียน') ||
    firstRowJoined.includes('team') ||
    firstRowJoined.includes('school') ||
    firstRowJoined.includes('รหัส');

  const dataRows = hasHeader ? rows.slice(1) : rows;
  const teams = [];
  let seq = existingCount + 1;

  for (const cols of dataRows) {
    if (!cols.some(Boolean)) continue;

    let code = '';
    let name = '';
    let school = '';
    let m1 = '';
    let m2 = '';

    if (cols.length >= 4 && /^[A-Za-zก-ฮ0-9-]{1,8}$/.test(cols[0]) && cols[1]) {
      [code, name, school, m1, m2] = [cols[0], cols[1], cols[2] || '', cols[3] || '', cols[4] || ''];
    } else if (cols.length === 1) {
      name = cols[0];
    } else if (cols.length === 2) {
      [name, school] = cols;
    } else {
      [name, school, m1, m2] = [cols[0], cols[1] || '', cols[2] || '', cols[3] || ''];
    }

    if (!name) continue;
    if (!code) {
      code = `${codePrefix}${String(seq).padStart(2, '0')}`;
    }
    seq++;

    teams.push({
      id: createId('t'),
      code,
      name,
      school,
      members: [m1, m2].filter(Boolean),
    });
  }

  return teams;
}

/**
 * Export Division Standings & Rounds to Excel-compatible UTF-8 CSV
 */
export function exportStandingsCsv(division, tournamentName = 'A-Math') {
  const standings = calculateStandings(division);
  const maxR = division.rounds.length;
  const showSchools = Boolean(evaluateFinals(division).championId);
  const headers = [
    'อันดับ',
    'รหัสทีม',
    'ชื่อทีม',
    ...(showSchools ? ['โรงเรียน'] : []),
    'สมาชิก',
    'แข่ง',
    'ชนะ',
    'เสมอ',
    'แพ้',
    'บาย',
    'คะแนนสะสม',
    'ผลต่างสะสม (Capped)',
    'ผลต่างดิบ',
    'แต้มสุทธิรวม',
  ];
  for (let r = 1; r <= maxR; r++) headers.push(`เกม ${r}`);

  const lines = [headers.map(escapeCsv).join(',')];

  for (const s of standings) {
    const row = [
      s.rank,
      s.code,
      s.name,
      ...(showSchools ? [s.school] : []),
      (s.members || []).join(' / '),
      s.played,
      s.wins,
      s.draws,
      s.losses,
      s.byes,
      s.matchPoints,
      s.cappedSpread,
      s.rawSpread,
      s.totalNetScore,
    ];
    for (let r = 1; r <= maxR; r++) {
      const h = s.history.find((x) => x.round === r);
      if (!h) row.push('-');
      else if (h.result === 'BYE') row.push(`BYE (+${h.spread})`);
      else row.push(`${h.result} (${h.score}-${h.oppScore}, ${h.spread >= 0 ? '+' : ''}${h.spread})`);
    }
    lines.push(row.map(escapeCsv).join(','));
  }

  // Append Finals Summary & Confirmed Format metadata
  const f = evaluateFinals(division);
  const formatText =
    f.finalsGamesCount === 1
      ? '1 เกมตัดสิน (ข้อ 2.5)'
      : '2 เกมรวมแต้ม + Tiebreak (ข้อ 7.1–7.5)';
  lines.push('');
  lines.push(
    `รูปแบบรอบชิงชนะเลิศ,${escapeCsv(formatText)},${escapeCsv(
      f.formatConfirmed
        ? `ยืนยันแล้วโดย ${division.rules.finalsConfirmedBy || 'คณะกรรมการ'}`
        : 'ยังไม่ยืนยันรูปแบบกับคณะกรรมการ'
    )}`
  );
  if (f.championId) {
    const findTeam = (id) => division.teams.find((t) => t.id === id);
    const champ = findTeam(f.championId);
    const runner = findTeam(f.runnerUpId);
    const third = findTeam(f.thirdPlaceId);
    lines.push('สรุปผลการแข่งขันรอบชิงชนะเลิศ (อย่างเป็นทางการ)');
    lines.push(`ชนะเลิศ,${escapeCsv(champ?.name || '')},${escapeCsv(champ?.school || '')}`);
    lines.push(`รองชนะเลิศอันดับ 1,${escapeCsv(runner?.name || '')},${escapeCsv(runner?.school || '')}`);
    lines.push(`รองชนะเลิศอันดับ 2,${escapeCsv(third?.name || '')},${escapeCsv(third?.school || '')}`);
  }

  const bom = '\uFEFF';
  const safeName = `${tournamentName}_${division.name}_Standings`.replace(/[^\wก-๙-]+/g, '_');
  downloadBlob(bom + lines.join('\r\n'), `${safeName}.csv`, 'text/csv;charset=utf-8');
}

/**
 * Export Single Round Pairings to Excel-compatible CSV
 */
export function exportRoundPairingsCsv(division, round) {
  const teamMap = new Map(division.teams.map((t) => [t.id, t]));
  const headers = [
    'โต๊ะ',
    'ทีม A (เริ่มก่อน)',
    'โรงเรียน A',
    'คะแนน A',
    'ผลต่าง A (Capped)',
    'vs',
    'ทีม B (เริ่มหลัง)',
    'โรงเรียน B',
    'คะแนน B',
    'ผลต่าง B (Capped)',
    'หมายเหตุ',
  ];
  const lines = [headers.map(escapeCsv).join(',')];

  for (const m of round.matches) {
    const tA = teamMap.get(m.teamAId);
    const tB = teamMap.get(m.teamBId);
    const ev = evaluateMatch(m, division.rules, round.maxSpread);
    const tbl = getTableLabel(division, m.table, m);
    if (m.isBye) {
      lines.push(
        [tbl, tA?.name || '', tA?.school || '', '', m.advancesToFinals ? '' : ev.cappedSpreadA,
          m.advancesToFinals ? '' : 'BYE', '-', '-', '', '',
          m.advancesToFinals ? 'เข้าชิงทันที' : 'ชนะบาย (+' + ev.pointsA + ' คะแนน)'].map(escapeCsv).join(',')
      );
    } else {
      lines.push(
        [
          tbl,
          tA?.name || '',
          tA?.school || '',
          ev.completed ? ev.netA : '',
          ev.completed ? ev.cappedSpreadA : '',
          'VS',
          tB?.name || '',
          tB?.school || '',
          ev.completed ? ev.netB : '',
          ev.completed ? ev.cappedSpreadB : '',
          ev.isCapped ? `ตัด Max ${round.maxSpread}` : '',
        ]
          .map(escapeCsv)
          .join(',')
      );
    }
  }

  const bom = '\uFEFF';
  const safeName = `${division.name}_Round_${round.roundNumber}`.replace(/[^\wก-๙-]+/g, '_');
  downloadBlob(bom + lines.join('\r\n'), `${safeName}.csv`, 'text/csv;charset=utf-8');
}

export function exportSampleTemplateCsv() {
  const bom = '\uFEFF';
  const headerOnly = 'รหัสทีม,ชื่อทีม,โรงเรียน,สมาชิก 1,สมาชิก 2\r\n';
  downloadBlob(bom + headerOnly, 'amath_teams_template.csv', 'text/csv;charset=utf-8');
}
