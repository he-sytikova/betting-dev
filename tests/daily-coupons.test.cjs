const test = require('node:test');
const assert = require('node:assert/strict');

const coupons = require('../scripts/lines/build_daily_coupons.cjs');
const modelGate = require('../scripts/lines/filter_model_fixtures.cjs');
const board = require('../daily-board.js');

const DAY = '2099-01-01';
const NOW = `${DAY}T12:00:00.000Z`;

function candidate(overrides = {}) {
  return {
    time: Date.parse(`${DAY}T18:00:00Z`), modelKey: 'model|E0|newcastle|everton',
    league: 'England. Premier League', home: 'Newcastle', away: 'Everton',
    // Денежно-допустимая метка по умолчанию (фокус-лист от 16.12.2026);
    // 'Голы' теперь info-only и проверяется отдельными тестами.
    modelLabel: 'Еврокубки', label: '1X', probability: 0.8,
    oMinExact: 1.2875, oMinStep: 1.29, lineStatus: 'not_checked', ...overrides,
  };
}

function line(overrides = {}) {
  return {
    bookmaker: 'Fonbet', match_id: '100',
    odds: { home: 2, draw: 4, away: 4 },
    markets: {
      DC: { '1X': 1.4, 12: 1.5, X2: 2 },
      'TOTAL_GOALS:2.5': { ТБ: 1.5, ТМ: 3 },
    },
    ...overrides,
  };
}

function eligibleLeg(overrides = {}) {
  return {
    time: `${DAY}T18:00:00.000Z`, model_key: 'model|E0|newcastle|everton',
    league: 'England. Premier League', home: 'Newcastle', away: 'Everton',
    model: 'Голы', label: '1X', p_model: 0.8, bookmaker: 'Fonbet', match_id: '100',
    market_key: 'DC', odds: 1.4, fair: 0.75, delta_pp: 5, ev: 1.12,
    o_min_exact: 1.2875, o_min_step: 1.29, ...overrides,
  };
}

test('fair 1X2 removes margin and DC fair derives from the same 1X2', () => {
  const fair = coupons.fairFrom1x2({ home: 2, draw: 3, away: 4 });
  assert.ok(Math.abs(fair.home - 0.46153846153846156) < 1e-12);
  assert.ok(Math.abs(fair.draw - 0.3076923076923077) < 1e-12);
  assert.ok(Math.abs(fair.away - 0.23076923076923078) < 1e-12);
  assert.ok(Math.abs(fair['1X'] - (fair.home + fair.draw)) < 1e-12);
  assert.ok(Math.abs(fair['12'] - (fair.home + fair.away)) < 1e-12);
  assert.ok(Math.abs(fair.X2 - (fair.draw + fair.away)) < 1e-12);
  assert.equal(coupons.fairFrom1x2({ home: 2, draw: 3 }), null);
});

test('two-sided fair, EV, delta and minimum price are attached to an eligible total', () => {
  const result = coupons.evaluatePrice(candidate({ label: 'ТБ 2.5', probability: 0.75 }), line());
  assert.ok(result.leg, result.rejection?.reason);
  assert.ok(Math.abs(result.leg.fair - 2 / 3) < 1e-12);
  assert.ok(Math.abs(result.leg.ev - 1.125) < 1e-12);
  assert.ok(Math.abs(result.leg.delta_pp - (0.75 - 2 / 3) * 100) < 1e-12);
  assert.equal(result.leg.o_min_step, 1.38);
  assert.equal(result.leg.market_key, 'TOTAL_GOALS:2.5');
});

test('DC needs its selected price and full 1X2, but not the other DC prices', () => {
  const input = line({ markets: { DC: { '1X': 1.4 } } });
  const result = coupons.evaluatePrice(candidate(), input);
  assert.ok(result.leg, result.rejection?.reason);
  assert.equal(result.leg.fair, 0.75);
  assert.ok(Math.abs(result.leg.delta_pp - 5) < 1e-12);
  const no1x2 = coupons.evaluatePrice(candidate(), line({ odds: { home: 2 } }));
  assert.equal(no1x2.rejection.reason, 'incomplete_1x2');
});

test('money-coupon admission rejects 74.999…% and accepts exactly 75%', () => {
  const below = coupons.evaluatePrice(candidate({ probability: 0.749999 }), line());
  assert.equal(below.rejection.reason, 'invalid_or_low_model_probability');
  const boundary = coupons.evaluatePrice(candidate({ probability: 0.75 }), line());
  assert.ok(boundary.leg, boundary.rejection?.reason);
  assert.equal(boundary.leg.p_model, 0.75);
  assert.equal(boundary.leg.o_min_step, 1.38);
});

test('filter order rejects low EV before interpreting a large delta', () => {
  const result = coupons.evaluatePrice(candidate({ label: 'ТБ 2.5', probability: 0.75 }), line({
    markets: { 'TOTAL_GOALS:2.5': { ТБ: 1.37, ТМ: 5 } },
  }));
  assert.equal(result.rejection.reason, 'ev_below_threshold');
  assert.ok(result.rejection.ev < 1.03);
  assert.ok(Number.isFinite(result.rejection.fair));
});

test('absolute delta of 15 percentage points is an anomaly in either direction', () => {
  const positive = coupons.evaluatePrice(candidate({ label: 'ТБ 2.5' }), line({
    markets: { 'TOTAL_GOALS:2.5': { ТБ: 1.5, ТМ: 2.5 } },
  }));
  assert.equal(positive.rejection.reason, 'delta_anomaly');
  const negative = coupons.evaluatePrice(candidate({ label: 'ТМ 2.5' }), line({
    markets: { 'TOTAL_GOALS:2.5': { ТБ: 30, ТМ: 1.5 } },
  }));
  assert.equal(negative.rejection.reason, 'delta_anomaly');
});

test('over below fair is rejected while the opposite side has no over-only rule', () => {
  const markets = { 'TOTAL_GOALS:2.5': { ТБ: 1.5, ТМ: 5 } };
  const over = coupons.evaluatePrice(candidate({ label: 'ТБ 2.5', probability: 0.75 }), line({ markets }));
  assert.equal(over.rejection.reason, 'over_below_market');
  const under = coupons.evaluatePrice(candidate({ label: 'ТМ 2.5', probability: 0.75 }), line({
    markets: { 'TOTAL_GOALS:2.5': { ТБ: 5, ТМ: 1.5 } },
  }));
  assert.ok(under.leg, under.rejection?.reason);
});

test('incomplete pairs, integer lines and unconfirmed model markets never enter coupons', () => {
  const incomplete = coupons.evaluatePrice(candidate({ label: 'ТБ 2.5' }), line({
    markets: { 'TOTAL_GOALS:2.5': { ТБ: 1.5 } },
  }));
  assert.equal(incomplete.rejection.reason, 'incomplete_market');
  const integer = coupons.evaluatePrice(candidate({ label: 'ТБ 2' }), line({
    markets: { 'TOTAL_GOALS:2': { ТБ: 1.5, ТМ: 3 } },
  }));
  assert.equal(integer.rejection.reason, 'integer_two_way_line');
  // ЖК переведены в фокус-лист (решение владельца от 16.12.2026): денежный
  // допуск с EV-порогом 1.02 по тем же правилам, что и угловые.
  const cards = coupons.evaluatePrice(candidate({ modelLabel: 'ЖК', label: 'ТБ 2.5', probability: 0.78 }), line({
    markets: { 'TOTAL_CARDS:2.5': { ТБ: 1.45, ТМ: 2.7 } },
  }));
  assert.ok(cards.leg, cards.rejection?.reason);
  assert.equal(cards.leg.market_key, 'TOTAL_CARDS:2.5');
  assert.equal(cards.leg.ev_min, 1.02);
  // Голы и Лига наций — только инфо-статус (решение владельца от 16.12.2026):
  // против закрывающей линии преимущества нет, в денежные купоны не допускаются.
  const goals = coupons.evaluatePrice(candidate({ modelLabel: 'Голы' }), line());
  assert.equal(goals.rejection.reason, 'info_only_market');
  const nations = coupons.evaluatePrice(candidate({ modelLabel: 'Лига наций' }), line());
  assert.equal(nations.rejection.reason, 'info_only_market');
  // Еврокубки допускаются в денежные купоны по двойным шансам и тоталам
  // голов; исходы 1X2 исключены решением владельца от 18.12.2026 (лайв-леджер
  // клубной модели: skill −37% против климатологии) — цены остаются в
  // претендентах, допуск закрыт для всех моделей.
  const euro = coupons.evaluatePrice(candidate({ modelLabel: 'Еврокубки' }), line());
  assert.ok(euro.leg, euro.rejection?.reason);
  const euroOutcome = coupons.evaluatePrice(candidate({ modelLabel: 'Еврокубки', label: 'П1' }), line());
  assert.equal(euroOutcome.rejection.reason, 'info_only_market');
  assert.equal(euroOutcome.rejection.market_key, '1X2');
  const goalsOutcome = coupons.evaluatePrice(candidate({ modelLabel: 'Голы', label: 'П2' }), line());
  assert.equal(goalsOutcome.rejection.reason, 'info_only_market');
  // Фолы и удары выведены из display-only в денежный фокус-лист с порогом
  // 1.02 (решение владельца от 18.12.2026, лучший live-skill леджера).
  const fouls = coupons.evaluatePrice(candidate({ modelLabel: 'Фолы', label: 'ТБ 20.5', probability: 0.78 }), line({
    markets: { 'TOTAL_FOULS:20.5': { ТБ: 1.45, ТМ: 2.7 } },
  }));
  assert.ok(fouls.leg, fouls.rejection?.reason);
  assert.equal(fouls.leg.market_key, 'TOTAL_FOULS:20.5');
  assert.equal(fouls.leg.ev_min, 1.02);
  const shots = coupons.evaluatePrice(candidate({ modelLabel: 'Удары', label: 'ТМ 24.5', probability: 0.8 }), line({
    markets: { 'TOTAL_SHOTS:24.5': { ТБ: 2.7, ТМ: 1.45 } },
  }));
  assert.ok(shots.leg, shots.rejection?.reason);
  assert.equal(shots.leg.market_key, 'TOTAL_SHOTS:24.5');
  assert.equal(shots.leg.ev_min, 1.02);
  // Удары в створ остаются display-only (live-skill отрицательный).
  const sot = coupons.evaluatePrice(candidate({ modelLabel: 'Удары в створ', label: 'ТБ 9.5', probability: 0.8 }), line({
    markets: { 'TOTAL_SHOTS_ON_TARGET:9.5': { ТБ: 1.4, ТМ: 2.9 } },
  }));
  assert.equal(sot.rejection.reason, 'market_not_confirmed');
});

test('reference candidate odds use only the exact supported market and reject invalid lines', () => {
  assert.deepEqual(coupons.candidateOdds(candidate({ label: 'П1' }), line()), {
    odds: 2, market_key: '1X2',
  });
  assert.deepEqual(coupons.candidateOdds(candidate(), line()), { odds: 1.4, market_key: 'DC' });
  assert.deepEqual(coupons.candidateOdds(candidate({ label: 'ТБ 2.5' }), line()), {
    odds: 1.5, market_key: 'TOTAL_GOALS:2.5',
  });
  assert.equal(coupons.candidateOdds(candidate({ label: 'ТБ 3.5' }), line()), null);
  // ЖК — денежный рынок фокус-листа (16.12.2026): котировка и допуск по общим
  // правилам; фолы и удары переведены в деньги 18.12.2026, display-only
  // остаются только удары в створ.
  const cardsLine = line({ markets: { 'TOTAL_CARDS:2.5': { ТБ: 1.9, ТМ: 1.9 } } });
  assert.deepEqual(coupons.candidateOdds(candidate({ modelLabel: 'ЖК', label: 'ТБ 2.5' }), cardsLine), {
    odds: 1.9, market_key: 'TOTAL_CARDS:2.5',
  });
  assert.equal(coupons.candidateOdds(candidate({ modelLabel: 'ЖК', label: 'ТБ 2.5' }), line()), null);
  assert.equal(coupons.candidateOdds(candidate({ modelLabel: 'ЖК', label: 'ИТБ1 2.5' }), cardsLine), null);
  assert.deepEqual(
    coupons.marketForCandidate(candidate({ modelLabel: 'ЖК', label: 'ТБ 2.5' })),
    { kind: 'total', key: 'TOTAL_CARDS:2.5', side: 'ТБ', opposite: 'ТМ', line: 2.5, over: true, displayOnly: false },
  );
  assert.deepEqual(
    coupons.marketForCandidate(candidate({ modelLabel: 'Фолы', label: 'ТМ 20.5' })),
    { kind: 'total', key: 'TOTAL_FOULS:20.5', side: 'ТМ', opposite: 'ТБ', line: 20.5, over: false, displayOnly: false },
  );
  assert.deepEqual(
    coupons.marketForCandidate(candidate({ modelLabel: 'Удары в створ', label: 'ТБ 9.5' })),
    { kind: 'total', key: 'TOTAL_SHOTS_ON_TARGET:9.5', side: 'ТБ', opposite: 'ТМ', line: 9.5, over: true, displayOnly: true },
  );
  assert.equal(coupons.candidateOdds(candidate({ label: 'ТБ 2' }), line({
    markets: { 'TOTAL_GOALS:2': { ТБ: 1.5, ТМ: 3 } },
  })), null);
  assert.equal(coupons.candidateOdds(candidate(), line({ markets: { DC: { '1X': 1 } } })), null);
  assert.equal(coupons.candidateOdds(candidate(), line({ markets: { DC: { '1X': Infinity } } })), null);
});

test('reference candidate odds remain available when coupon admission rejects EV', () => {
  const lowPrice = line({ markets: { DC: { '1X': 1.1 } } });
  assert.equal(coupons.evaluatePrice(candidate(), lowPrice).rejection.reason, 'ev_below_threshold');
  assert.deepEqual(coupons.candidateOdds(candidate(), lowPrice), { odds: 1.1, market_key: 'DC' });
});

test('noPriceReason distinguishes absent lines, incomplete prices and unmapped markets', () => {
  // Линии нет ни у одного БК
  assert.equal(coupons.noPriceReason(candidate({ label: 'ТБ 3.5' }), [line()]), 'line_absent');
  // Линия есть, но нужного плеча нет (односторонняя)
  assert.equal(coupons.noPriceReason(candidate({ label: 'ТМ 2.5' }), [line({
    markets: { 'TOTAL_GOALS:2.5': { ТБ: 1.5 } },
  })]), 'price_incomplete');
  // Целочисленный тотал скрыт политикой integer_two_way_line — цена недоступна
  assert.equal(coupons.noPriceReason(candidate({ label: 'ТБ 2' }), [line({
    markets: { 'TOTAL_GOALS:2': { ТБ: 1.5, ТМ: 3 } },
  })]), 'price_incomplete');
  // Рынок вне маппинга (индивидуальный тотал угловых)
  assert.equal(coupons.noPriceReason(candidate({ modelLabel: 'Угловые', label: 'ИТБ1 4.5' }), [line()]), 'unmapped_market');
  // Матч не сопоставлен ни с одной линией БК
  assert.equal(coupons.noPriceReason(candidate(), []), 'no_line_match');
});

test('deduplication keeps the best price across three bookmakers and audits losers', () => {
  const best = eligibleLeg({ bookmaker: 'Winline', odds: 1.55, ev: 1.24 });
  const marathon = eligibleLeg({ bookmaker: 'Marathonbet', odds: 1.5, ev: 1.2 });
  const lower = eligibleLeg({ odds: 1.4, ev: 1.12 });
  const otherLine = eligibleLeg({ label: 'ТБ 2.5', market_key: 'TOTAL_GOALS:2.5', odds: 1.45 });
  const result = coupons.dedupeEligible([lower, otherLine, marathon, best]);
  assert.equal(result.selected.length, 2);
  assert.equal(result.selected.find(row => row.label === '1X').bookmaker, 'Winline');
  assert.equal(result.rejected.length, 2);
  assert.ok(result.rejected.every(row => row.reason === 'deduplicated_lower_price'));
  assert.ok(result.rejected.every(row => row.selected_bookmaker === 'Winline'));
  assert.ok(result.rejected.every(row => row.selected_odds === 1.55));
});

test('doubles use one bookmaker, different matches and exact combined formulas', () => {
  const a = eligibleLeg();
  const b = eligibleLeg({
    model_key: 'model|E0|arsenal|chelsea', home: 'Arsenal', away: 'Chelsea', match_id: '101',
    p_model: 0.75, odds: 1.5, ev: 1.125, o_min_exact: 1.2875, o_min_step: 1.38,
  });
  const crossBookmaker = coupons.selectDoubles([a, { ...b, bookmaker: 'Marathonbet' }]);
  assert.equal(crossBookmaker.candidates, 0);
  const crossWinline = coupons.selectDoubles([
    { ...a, bookmaker: 'Winline' }, { ...b, bookmaker: 'Marathonbet' },
  ]);
  assert.equal(crossWinline.candidates, 0);
  const sameWinline = coupons.selectDoubles([
    { ...a, bookmaker: 'Winline' }, { ...b, bookmaker: 'Winline' },
  ]);
  assert.equal(sameWinline.coupons.length, 1);
  assert.ok(sameWinline.coupons[0].legs.every(leg => leg.bookmaker === 'Winline'));
  const sameMatch = coupons.selectDoubles([a, { ...b, model_key: a.model_key }]);
  assert.equal(sameMatch.candidates, 0);
  const result = coupons.selectDoubles([a, b]);
  assert.equal(result.coupons.length, 1);
  const coupon = result.coupons[0];
  assert.ok(Math.abs(coupon.odds - 2.1) < 1e-12);
  assert.ok(Math.abs(coupon.probability - 0.6) < 1e-12);
  assert.ok(Math.abs(coupon.ev - 1.26) < 1e-12);
  assert.ok(Math.abs(coupon.o_min_AB - 1.29 * 1.38) < 1e-12);
  assert.equal(coupon.status, 'prepared');
});

test('session selection applies five singles and two doubles independently to all five sessions', () => {
  const times = {
    session1: `${DAY}T10:00:00.000Z`,
    session2: `${DAY}T13:00:00.000Z`,
    session3: `${DAY}T16:00:00.000Z`,
    session4: `${DAY}T19:00:00.000Z`,
    session5: `${DAY}T23:00:00.000Z`,
  };
  const legs = [];
  for (const [session, time] of Object.entries(times)) {
    for (let index = 0; index < 6; index += 1) {
      legs.push(eligibleLeg({
        time,
        model_key: `model|E0|${session}|${index}`,
        home: `${session} home ${index}`,
        away: `${session} away ${index}`,
        match_id: `${session}-${index}`,
        p_model: 0.9 - index * 0.01,
      }));
    }
  }
  const result = coupons.selectSessionCoupons(legs);
  assert.equal(result.coupons.length, 35);
  for (const session of Object.keys(times)) {
    const rows = result.coupons.filter(coupon => coupon.session_id === session);
    assert.equal(rows.filter(coupon => coupon.type === 'single').length, 5, session);
    assert.equal(rows.filter(coupon => coupon.type === 'double').length, 2, session);
    assert.equal(result.sessions[session].eligible_legs, 6);
    for (const coupon of rows) {
      assert.ok(coupon.legs.every(leg => board.gameSessionForTime(leg.time)?.id === session));
    }
  }
  const crossSession = coupons.selectDoubles([legs[0], legs[6]]);
  assert.equal(crossSession.candidates, 0);
});

test('session 5 doubles cannot mix two different overnight occurrences', () => {
  const late = eligibleLeg({ time: `${DAY}T20:55:00.000Z` });
  const afterMidnight = eligibleLeg({
    time: '2099-01-02T03:00:00.000Z', model_key: 'model|E0|arsenal|chelsea',
    home: 'Arsenal', away: 'Chelsea', match_id: '101',
  });
  const nextNight = eligibleLeg({
    time: '2099-01-02T20:55:00.000Z', model_key: 'model|E0|villa|spurs',
    home: 'Villa', away: 'Spurs', match_id: '102',
  });
  const result = coupons.selectDoubles([late, afterMidnight, nextNight]);
  assert.equal(result.candidates, 1);
  assert.equal(result.coupons.length, 1);
  assert.deepEqual(result.coupons[0].legs.map(row => row.time), [late.time, afterMidnight.time]);
  assert.equal(board.gameDayKeyMsk(late.time), DAY);
  assert.equal(board.gameDayKeyMsk(afterMidnight.time), DAY);
  assert.equal(board.gameDayKeyMsk(nextNight.time), '2099-01-02');
});

test('double selection excludes teams used in earlier sessions and repeated teams', () => {
  const a = eligibleLeg();
  const b = eligibleLeg({
    model_key: 'model|E0|arsenal|chelsea', home: 'Arsenal', away: 'Chelsea', match_id: '101',
  });
  assert.equal(coupons.selectDoubles([a, b], { usedTeams: ['Newcastle'] }).candidates, 0);
  const repeated = { ...b, home: 'Newcastle' };
  assert.equal(coupons.selectDoubles([a, repeated]).candidates, 0);
  assert.equal(coupons.selectDoubles([a, b], { usedTeams: ['  newcastle  '] }).candidates, 0);
});

test('Winline enriched lines participate in the common builder index', () => {
  const index = coupons.indexLines({
    Winline: { status: 'ok', matches: [line({ bookmaker: 'Winline', match_id: '17132350' })] },
  });
  assert.equal(index.get('Winline|17132350').bookmaker, 'Winline');
});

test('processed empty day is ok; missing sources and matches have distinct statuses', () => {
  const base = {
    date: DAY, data: {}, models: {}, gated: { generatedAt: NOW, fixtures: [] },
    generatedAt: NOW,
  };
  const ok = coupons.buildArtifact({
    ...base, matching: [{ status: 'matched', bookmaker: 'Fonbet' }],
    snapshots: {
      Fonbet: { status: 'ok', matches: [] },
      Marathonbet: { status: 'source_unavailable' },
      Winline: { status: 'source_unavailable' },
    },
  });
  assert.equal(ok.artifact.data_status, 'ok');
  assert.equal(ok.artifact.sources.Winline.status, 'source_unavailable');
  assert.deepEqual(ok.artifact.prepared_coupons, []);
  assert.deepEqual(ok.diagnostics.rejected, []);
  const noMatch = coupons.buildArtifact({
    ...base, matching: [], snapshots: { Fonbet: { status: 'ok', matches: [] } },
  });
  assert.equal(noMatch.artifact.data_status, 'no_line_match');
  const unavailable = coupons.buildArtifact({
    ...base, matching: [], snapshots: { Fonbet: { status: 'captcha', matches: [] } },
  });
  assert.equal(unavailable.artifact.data_status, 'source_unavailable');
});

function goalsModel() {
  return {
    schemaVersion: 2,
    leagueAliases: { 'england premier league': 'E0' },
    leagueNames: { E0: 'England. Premier League' }, leagueStats: { E0: {} },
    teams: { E0: {
      newcastle: { name: 'Newcastle', stats: {}, matchesBefore: 100 },
      everton: { name: 'Everton', stats: {}, matchesBefore: 100 },
    } },
    features: [], imputerMedian: [], scalerMean: [], scalerScale: [],
    models: {
      homeGoals: { type: 'poisson', features: [], coefficients: [], intercept: Math.log(3) },
      awayGoals: { type: 'poisson', features: [], coefficients: [], intercept: Math.log(0.2) },
    },
    marketLines: { totalGoals: [1.5, 2.5], teamGoals: [0.5, 1.5] },
    runtimePolicy: { minimumTeamMatches: 5, maxGoals: 12 },
  };
}

function clubOnlyModel(market, intercept = Math.log(20), lines = [10.5]) {
  const model = goalsModel();
  model.models = {
    [market]: {
      type: 'poisson', features: [], coefficients: [], intercept, lines,
    },
  };
  return model;
}

function emptyNations() {
  return { competitions: [], teamAliases: {}, teams: {} };
}

function euroOnlyModel(homeLambda = 2.0, awayLambda = 1.0) {
  return {
    schemaVersion: 2,
    competitions: [
      { code: 'CL', name: 'UEFA Champions League', names: ['UEFA Champions League', 'Champions League'] },
    ],
    teamAliases: { 'real madrid': 'real-madrid', psv: 'psv' },
    teams: {
      'real-madrid': { name: 'Real Madrid', euro: { euroElo: 1900 } },
      psv: { name: 'PSV', euro: { euroElo: 1700 } },
    },
    features: [],
    imputerMedian: [],
    scalerMean: [],
    scalerScale: [],
    models: {
      home: { intercept: Math.log(homeLambda), coefficients: [] },
      away: { intercept: Math.log(awayLambda), coefficients: [] },
    },
    totalLines: [1.5, 2.5],
    maxGoals: 10,
    dcRho: 0,
  };
}

test('euro cup individual totals map to bookmaker team-goals markets', () => {
  const home = coupons.marketForCandidate(candidate({ modelLabel: 'Еврокубки', label: 'ИТБ1 1.5' }));
  assert.equal(home.kind, 'total');
  assert.equal(home.key, 'IT_HOME_GOALS:1.5');
  assert.equal(home.opposite, 'ИТМ1');
  const away = coupons.marketForCandidate(candidate({ modelLabel: 'Еврокубки', label: 'ИТМ2 0.5' }));
  assert.equal(away.key, 'IT_AWAY_GOALS:0.5');
  assert.equal(away.opposite, 'ИТБ2');
  const quote = coupons.candidateOdds(candidate({ modelLabel: 'Еврокубки', label: 'ИТБ1 1.5' }), line({
    markets: { 'IT_HOME_GOALS:1.5': { ИТБ1: 1.7, ИТМ1: 2.1 } },
  }));
  assert.deepEqual(quote, { odds: 1.7, market_key: 'IT_HOME_GOALS:1.5' });
});

test('euro cup fixture reaches prices and money coupons like a club league fixture', () => {  const fixture = {
    time: `${DAY}T18:00:00.000Z`, league: 'UEFA Champions League',
    home: 'Real Madrid', away: 'PSV', modelCoverage: 'euro',
  };
  const models = { goals: null, cornersCards: null, stats: null, nations: emptyNations(), euro: euroOnlyModel() };
  assert.equal(modelGate.coverage(fixture, models), 'euro');
  assert.deepEqual(coupons.fixtureModelKeys(fixture, models), ['CL|real-madrid|psv']);
  const index = coupons.buildMatchIndex(
    { fixtures: [fixture] },
    [{ ...fixture, fixture_key: 'raw', bookmaker: 'Fonbet', status: 'matched', match_id: '100' }],
    models,
  );
  assert.equal(index.get(`CL|real-madrid|psv|${fixture.time}`).length, 1);

  const data = { date: DAY, predictions: [fixture] };
  const euroCandidates = board.buildCandidates(data, models, Date.parse(NOW));
  assert.ok(euroCandidates.length > 0);
  assert.ok(euroCandidates.every(row => row.modelLabel === 'Еврокубки'));
  const snapshots = Object.fromEntries(['Fonbet', 'Marathonbet', 'Winline'].map((bookmaker, i) => [bookmaker, {
    status: 'ok', captured_at_utc: NOW,
    matches: [line({ bookmaker, match_id: String(100 + i) })],
  }]));
  const result = coupons.buildArtifact({
    date: DAY, data, models,
    gated: { generatedAt: NOW, fixtures: [fixture] },
    matching: ['Fonbet', 'Marathonbet', 'Winline'].map((bookmaker, i) => ({
      bookmaker, fixture_key: 'raw', home: fixture.home, away: fixture.away,
      time: fixture.time, status: 'matched', match_id: String(100 + i),
    })),
    snapshots,
    generatedAt: NOW,
  });
  assert.equal(result.artifact.data_status, 'ok');
  assert.ok(!result.diagnostics.rejected.some(row => row.model === 'Еврокубки' && row.reason === 'fixture_not_gated'));
  assert.ok(!result.diagnostics.rejected.some(row => row.model === 'Еврокубки' && row.reason === 'market_not_confirmed'));
  const prices = result.artifact.candidate_prices.filter(row => row.model === 'Еврокубки');
  assert.ok(prices.length > 0);
  assert.ok(prices.every(row => row.model_key === 'CL|real-madrid|psv'));
  assert.ok(result.artifact.summary.eligible_legs > 0);
  const euroLegs = result.artifact.prepared_coupons.flatMap(coupon => coupon.legs)
    .filter(leg => leg.model === 'Еврокубки');
  assert.ok(euroLegs.length > 0);
});

test('acquisition gate and match index include corners-only and stats-only fixtures', () => {
  const fixture = {
    time: `${DAY}T18:00:00.000Z`, league: 'England. Premier League',
    home: 'Newcastle United', away: 'Everton FC',
  };
  for (const [family, market] of [['cornersCards', 'corners'], ['stats', 'fouls']]) {
    const models = { goals: null, cornersCards: null, stats: null, nations: emptyNations(), [family]: clubOnlyModel(market) };
    assert.equal(modelGate.coverage(fixture, models), family);
    assert.deepEqual(coupons.fixtureModelKeys(fixture, models), ['model|E0|newcastle|everton']);
    const index = coupons.buildMatchIndex(
      { fixtures: [fixture] },
      [{ ...fixture, fixture_key: 'raw', bookmaker: 'Fonbet', status: 'matched', match_id: '100' }],
      models,
    );
    assert.equal(index.get(`model|E0|newcastle|everton|${fixture.time}`).length, 1);
  }
});

test('corners-only fixture reaches candidate prices without a goals model', () => {
  const fixture = {
    time: `${DAY}T18:00:00.000Z`, league: 'England. Premier League',
    home: 'Newcastle United', away: 'Everton FC', modelCoverage: 'cornersCards',
  };
  const models = { goals: null, cornersCards: clubOnlyModel('corners'), stats: null, nations: emptyNations() };
  const result = coupons.buildArtifact({
    date: DAY, data: { date: DAY, predictions: [fixture] }, models,
    gated: { generatedAt: NOW, fixtures: [fixture] },
    matching: [{ ...fixture, fixture_key: 'raw', bookmaker: 'Fonbet', status: 'matched', match_id: '100' }],
    snapshots: { Fonbet: { status: 'ok', captured_at_utc: NOW, matches: [line({
      markets: { 'TOTAL_CORNERS:10.5': { ТБ: 1.5, ТМ: 3 } },
    })] } },
    generatedAt: NOW,
  });
  assert.ok(result.artifact.summary.model_candidates > 0);
  assert.ok(!result.diagnostics.rejected.some(row => row.reason === 'fixture_not_gated'));
  const price = result.artifact.candidate_prices.find(row => row.model === 'Угловые' && row.label === 'ТБ 10.5');
  assert.ok(price);
  assert.equal(price.market_key, 'TOTAL_CORNERS:10.5');
  assert.equal(price.odds, 1.5);
});

test('stats-only fixture is indexed but never receives automatic coupon admission', () => {
  const fixture = {
    time: `${DAY}T18:00:00.000Z`, league: 'England. Premier League',
    home: 'Newcastle United', away: 'Everton FC', modelCoverage: 'stats',
  };
  const models = { goals: null, cornersCards: null, stats: clubOnlyModel('shotsOnTarget'), nations: emptyNations() };
  const result = coupons.buildArtifact({
    date: DAY, data: { date: DAY, predictions: [fixture] }, models,
    gated: { generatedAt: NOW, fixtures: [fixture] },
    matching: [{ ...fixture, fixture_key: 'raw', bookmaker: 'Fonbet', status: 'matched', match_id: '100' }],
    snapshots: { Fonbet: { status: 'ok', captured_at_utc: NOW, matches: [line()] } },
    generatedAt: NOW,
  });
  assert.ok(result.artifact.summary.model_candidates > 0);
  assert.ok(result.diagnostics.rejected.some(row => row.model === 'Удары в створ' && row.reason === 'market_not_confirmed'));
  assert.ok(!result.diagnostics.rejected.some(row => row.reason === 'fixture_not_gated'));
  assert.deepEqual(result.artifact.candidate_prices, []);
  assert.deepEqual(result.artifact.prepared_coupons, []);
});

test('artifact summary counts price-less candidates by reason', () => {
  const fixture = {
    time: `${DAY}T18:00:00.000Z`, league: 'England. Premier League',
    home: 'Newcastle United', away: 'Everton FC', modelCoverage: 'stats',
  };
  const models = { goals: null, cornersCards: null, stats: clubOnlyModel('shotsOnTarget'), nations: emptyNations() };
  const base = {
    date: DAY, data: { date: DAY, predictions: [fixture] }, models,
    gated: { generatedAt: NOW, fixtures: [fixture] },
    matching: [{ ...fixture, fixture_key: 'raw', bookmaker: 'Fonbet', status: 'matched', match_id: '100' }],
    generatedAt: NOW,
  };
  // Линии ударов в створ нет — все бесценовые претенденты с причиной «линия отсутствует у всех БК»
  const absent = coupons.buildArtifact({
    ...base,
    snapshots: { Fonbet: { status: 'ok', captured_at_utc: NOW, matches: [line()] } },
  });
  const noPrice = absent.artifact.summary.no_price;
  assert.ok(noPrice.total > 0);
  assert.equal(noPrice.line_absent, noPrice.total);
  assert.equal(noPrice.unmapped_market, 0);
  // Линия появилась — display-only котировка подставлена, счётчик бесценовых обнуляется,
  // но в денежные купоны рынок по-прежнему не допускается
  const priced = coupons.buildArtifact({
    ...base,
    snapshots: { Fonbet: { status: 'ok', captured_at_utc: NOW, matches: [line({
      markets: { 'TOTAL_SHOTS_ON_TARGET:10.5': { ТБ: 1.9, ТМ: 1.9 } },
    })] } },
  });
  assert.equal(priced.artifact.summary.no_price.total, 0);
  assert.ok(priced.artifact.candidate_prices.some(row => row.market_key === 'TOTAL_SHOTS_ON_TARGET:10.5'));
  assert.ok(priced.diagnostics.rejected.some(row => row.model === 'Удары в створ' && row.reason === 'market_not_confirmed'));
  assert.deepEqual(priced.artifact.prepared_coupons, []);
});

test('end-to-end artifact joins only exact gated audit identities and passes homepage normalization', () => {
  const fixture = {
    time: `${DAY}T18:00:00.000Z`, league: 'England. Premier League',
    home: 'Newcastle United', away: 'Everton FC', modelCoverage: 'cornersCards',
  };
  const data = { date: DAY, predictions: [fixture] };
  // lambda угловых = 11 → p(ТБ 8.5) ≈ 0.768 (фокус-лист, порог EV 1.02).
  const models = {
    goals: null, cornersCards: clubOnlyModel('corners', Math.log(11), [8.5]), stats: null,
    nations: { competitions: [], teamAliases: {}, teams: {} },
  };
  const expectedCandidates = board.buildCandidates(data, models, Date.parse(NOW));
  assert.ok(expectedCandidates.length > 0);
  assert.ok(expectedCandidates.every(row => row.modelKey === 'model|E0|newcastle|everton'));
  assert.ok(expectedCandidates.every(row => row.modelLabel === 'Угловые'));
  const matching = ['Fonbet', 'Marathonbet', 'Winline'].map((bookmaker, index) => ({
    bookmaker, fixture_key: 'newcastle united|everton fc|2026-01-01',
    home: fixture.home, away: fixture.away, time: fixture.time, status: 'matched', match_id: String(100 + index),
  }));
  const cornerLine = (bookmaker, matchId, over, under) => line({
    bookmaker, match_id: matchId,
    markets: { 'TOTAL_CORNERS:8.5': { ТБ: over, ТМ: under } },
  });
  const snapshots = {
    Fonbet: { status: 'ok', captured_at_utc: NOW, matches: [cornerLine('Fonbet', '100', 1.4, 2.9)] },
    Marathonbet: { status: 'ok', captured_at_utc: NOW, matches: [cornerLine('Marathonbet', '101', 1.45, 2.8)] },
    Winline: { status: 'ok', captured_at_utc: NOW, matches: [cornerLine('Winline', '102', 1.5, 2.7)] },
  };
  const result = coupons.buildArtifact({
    date: DAY, data, models, gated: { generatedAt: NOW, fixtures: [fixture] },
    matching, snapshots, generatedAt: NOW,
  });
  assert.equal(result.artifact.data_status, 'ok');
  assert.ok(result.artifact.prepared_coupons.length > 0);
  assert.deepEqual(result.artifact.summary.money_ev_min, { 'Угловые': 1.02, 'ЖК': 1.02, 'Фолы': 1.02, 'Удары': 1.02, 'Еврокубки': 1.03 });
  const normalized = board.normalizeCoupons(result.artifact);
  assert.equal(normalized.rejected.length, 0);
  assert.equal(normalized.coupons.length, result.artifact.prepared_coupons.length);
  const probabilities = new Set(expectedCandidates.map(row => row.probability));
  for (const coupon of result.artifact.prepared_coupons) {
    assert.equal(coupon.status, 'prepared');
    assert.equal(coupon.session_id, 'session4');
    for (const leg of coupon.legs) assert.ok(probabilities.has(leg.p_model));
  }
  assert.equal(result.artifact.summary.sessions.session4.eligible_legs > 0, true);
  const prices = result.artifact.candidate_prices.filter(row => row.label === 'ТБ 8.5');
  assert.deepEqual(prices.map(row => row.bookmaker), ['Fonbet', 'Marathonbet', 'Winline']);
  const best = prices.find(row => row.bookmaker === 'Winline');
  assert.ok(best);
  assert.equal(best.match_id, '102');
  assert.equal(best.market_key, 'TOTAL_CORNERS:8.5');
  assert.equal(best.odds, 1.5);
  assert.equal(best.model_key, 'model|E0|newcastle|everton');
  assert.equal(best.time, fixture.time);
  assert.equal(result.artifact.summary.candidate_prices, result.artifact.candidate_prices.length);
  const merged = board.mergeCandidatePrices(expectedCandidates, result.artifact);
  assert.equal(merged.find(row => row.label === 'ТБ 8.5').bestOdds, 1.5);
  assert.equal(merged.find(row => row.label === 'ТБ 8.5').bestBookmaker, 'Winline');
  assert.equal(merged.find(row => row.label === 'ТБ 8.5').bookmakerPrices.Fonbet.odds, 1.4);
  assert.equal(merged.find(row => row.label === 'ТБ 8.5').bookmakerPrices.Marathonbet.odds, 1.45);
  assert.equal(merged.find(row => row.label === 'ТБ 8.5').bookmakerPrices.Winline.odds, 1.5);
});

test('duplicate fixture identities prefer the matched bookmaker line over an earlier no-match', () => {
  const unmatchedFixture = {
    time: `${DAY}T18:00:00.000Z`, league: 'England. Premier League',
    home: 'FC Newcastle United', away: 'Everton FC', modelCoverage: 'goals',
  };
  const matchedFixture = { ...unmatchedFixture, home: 'Newcastle United' };
  const models = { goals: goalsModel(), cornersCards: null, stats: null, nations: emptyNations() };
  assert.deepEqual(coupons.fixtureModelKeys(unmatchedFixture, models), ['model|E0|newcastle|everton']);
  assert.deepEqual(coupons.fixtureModelKeys(matchedFixture, models), ['model|E0|newcastle|everton']);
  const bookmakers = ['Fonbet', 'Marathonbet', 'Winline', 'Tennisi'];
  const unmatched = bookmakers.map(bookmaker => ({
    ...unmatchedFixture, bookmaker, fixture_key: 'unmatched', status: 'no_line_match',
  }));
  const matched = bookmakers.map((bookmaker, index) => ({
    ...matchedFixture, bookmaker, fixture_key: 'matched', status: 'matched', match_id: String(200 + index),
  }));
  const snapshots = Object.fromEntries(bookmakers.map((bookmaker, index) => [bookmaker, {
    status: 'ok', captured_at_utc: NOW,
    matches: [line({ bookmaker, match_id: String(200 + index) })],
  }]));
  const result = coupons.buildArtifact({
    date: DAY, data: { date: DAY, predictions: [matchedFixture] }, models,
    gated: { generatedAt: NOW, fixtures: [unmatchedFixture, matchedFixture] },
    matching: [...unmatched, ...matched], snapshots, generatedAt: NOW,
  });
  const prices = result.artifact.candidate_prices.filter(row => row.label === '1X');
  assert.deepEqual(prices.map(row => [row.bookmaker, row.match_id, row.odds]), [
    ['Fonbet', '200', 1.4], ['Marathonbet', '201', 1.4], ['Winline', '202', 1.4], ['Tennisi', '203', 1.4],
  ]);
  assert.ok(!result.diagnostics.rejected.some(row => row.reason === 'no_line_match'));
  const merged = board.mergeCandidatePrices(board.buildCandidates(
    { date: DAY, predictions: [matchedFixture] }, models, Date.parse(NOW),
  ), result.artifact);
  assert.deepEqual(Object.keys(merged.find(row => row.label === '1X').bookmakerPrices).sort(), bookmakers.sort());
});

test('minimum rounded price remains a separate filter after exact EV passes', () => {
  const result = coupons.evaluatePrice(candidate({ label: 'ТБ 2.5', probability: 0.75 }), line({
    markets: { 'TOTAL_GOALS:2.5': { ТБ: 1.375, ТМ: 3 } },
  }));
  assert.equal(result.rejection.reason, 'odds_below_minimum');
  assert.equal(result.rejection.o_min_step, 1.38);
  assert.ok(result.rejection.ev >= 1.03);
});

test('focus markets admit EV >= 1.02 while euro cups keep the 1.03 bar', () => {
  // Один и тот же EV = 1.0275: угловые (фокус-лист, порог 1.02) проходят,
  // еврокубковый тотал голов (порог 1.03) — нет.
  const corner = coupons.evaluatePrice(candidate({
    modelLabel: 'Угловые', label: 'ТБ 10.5', probability: 0.75,
  }), line({ markets: { 'TOTAL_CORNERS:10.5': { ТБ: 1.37, ТМ: 3.2 } } }));
  assert.ok(corner.leg, corner.rejection?.reason);
  assert.ok(Math.abs(corner.leg.ev - 1.0275) < 1e-12);
  assert.equal(corner.leg.ev_min, 1.02);
  assert.equal(corner.leg.o_min_step, 1.36);
  const euro = coupons.evaluatePrice(candidate({ label: 'ТБ 2.5', probability: 0.75 }), line({
    markets: { 'TOTAL_GOALS:2.5': { ТБ: 1.37, ТМ: 3.2 } },
  }));
  assert.equal(euro.rejection.reason, 'ev_below_threshold');
  assert.equal(euro.rejection.ev_min, 1.03);
});

test('team goals and corner candidates map only to their confirmed statistic and line', () => {
  const team = coupons.evaluatePrice(candidate({ label: 'ИТМ2 1.5' }), line({
    markets: { 'IT_AWAY_GOALS:1.5': { ИТБ2: 3, ИТМ2: 1.5 } },
  }));
  assert.ok(team.leg, team.rejection?.reason);
  assert.equal(team.leg.market_key, 'IT_AWAY_GOALS:1.5');
  const corner = coupons.evaluatePrice(candidate({
    modelLabel: 'Угловые', label: 'ТБ 10.5', probability: 0.75,
  }), line({ markets: { 'TOTAL_CORNERS:10.5': { ТБ: 1.5, ТМ: 3 } } }));
  assert.ok(corner.leg, corner.rejection?.reason);
  assert.equal(corner.leg.market_key, 'TOTAL_CORNERS:10.5');
  const wrongStatistic = coupons.evaluatePrice(candidate({
    modelLabel: 'Угловые', label: 'ТБ 2.5', probability: 0.75,
  }), line());
  assert.equal(wrongStatistic.rejection.reason, 'incomplete_market');
});

function euroStatsOnlyModel() {
  return {
    schemaVersion: 1,
    competitions: [
      { code: 'CL', name: 'UEFA Champions League', names: ['UEFA Champions League', 'Champions League'] },
    ],
    compAverages: { CL: { corners: 10.0, cards: 4.0 } },
    teamAliases: { 'real madrid': 'real-madrid', psv: 'psv' },
    teams: {
      'real-madrid': { name: 'Real Madrid', euro: { euroElo: 1900 } },
      psv: { name: 'PSV', euro: { euroElo: 1700 } },
    },
    models: {
      corners: {
        type: 'poisson', features: [], imputerMedian: [], scalerMean: [], scalerScale: [],
        coefficients: [], intercept: Math.log(11), lines: [8.5, 9.5, 10.5],
      },
      yellowCards: {
        type: 'poisson', features: [], imputerMedian: [], scalerMean: [], scalerScale: [],
        coefficients: [], intercept: Math.log(4.5), lines: [2.5, 3.5, 4.5],
      },
    },
  };
}

test('euro stats fixture reaches corner and card prices and money coupons', () => {
  const fixture = {
    time: `${DAY}T18:00:00.000Z`, league: 'UEFA Champions League',
    home: 'Real Madrid', away: 'PSV', modelCoverage: 'euroStats',
  };
  const models = {
    goals: null, cornersCards: null, stats: null, nations: emptyNations(),
    euro: null, euroStats: euroStatsOnlyModel(),
  };
  assert.equal(modelGate.coverage(fixture, models), 'euroStats');
  assert.deepEqual(coupons.fixtureModelKeys(fixture, models), ['eurostats|CL|real-madrid|psv']);
  const index = coupons.buildMatchIndex(
    { fixtures: [fixture] },
    [{ ...fixture, fixture_key: 'raw', bookmaker: 'Fonbet', status: 'matched', match_id: '100' }],
    models,
  );
  assert.equal(index.get(`eurostats|CL|real-madrid|psv|${fixture.time}`).length, 1);

  const data = { date: DAY, predictions: [fixture] };
  const candidates = board.buildCandidates(data, models, Date.parse(NOW));
  const cornerCandidates = candidates.filter(row => row.modelLabel === 'Угловые');
  const cardCandidates = candidates.filter(row => row.modelLabel === 'ЖК');
  assert.ok(cornerCandidates.length > 0);
  assert.ok(cardCandidates.length > 0);
  assert.ok(cornerCandidates.every(row => row.modelKey === 'eurostats|CL|real-madrid|psv'));

  // Линия, согласованная с моделью (lambda угловых = 11, p(ТБ 8.5) ≈ 0.768;
  // lambda ЖК = 4.5, p(ТБ 2.5) ≈ 0.826).
  const cornerLine = line({
    markets: {
      'TOTAL_CORNERS:8.5': { ТБ: 1.4, ТМ: 2.9 },
      'TOTAL_CARDS:2.5': { ТБ: 1.35, ТМ: 3.1 },
    },
  });
  const snapshots = Object.fromEntries(['Fonbet', 'Marathonbet', 'Winline'].map((bookmaker, i) => [bookmaker, {
    status: 'ok', captured_at_utc: NOW,
    matches: [{ ...cornerLine, bookmaker, match_id: String(100 + i) }],
  }]));
  const result = coupons.buildArtifact({
    date: DAY, data, models,
    gated: { generatedAt: NOW, fixtures: [fixture] },
    matching: ['Fonbet', 'Marathonbet', 'Winline'].map((bookmaker, i) => ({
      bookmaker, fixture_key: 'raw', home: fixture.home, away: fixture.away,
      time: fixture.time, status: 'matched', match_id: String(100 + i),
    })),
    snapshots,
    generatedAt: NOW,
  });
  assert.equal(result.artifact.data_status, 'ok');
  const cornerPrices = result.artifact.candidate_prices.filter(row => row.model === 'Угловые');
  assert.ok(cornerPrices.length > 0);
  assert.ok(cornerPrices.every(row => row.model_key === 'eurostats|CL|real-madrid|psv'));
  const cornerLegs = result.artifact.prepared_coupons.flatMap(coupon => coupon.legs)
    .filter(leg => leg.model === 'Угловые');
  assert.ok(cornerLegs.length > 0);
  assert.ok(cornerLegs.every(leg => leg.market_key === 'TOTAL_CORNERS:8.5'));
  // ЖК — денежный рынок фокус-листа (16.12.2026): допускаются по тем же
  // правилам, что и угловые, с EV-порогом 1.02.
  const cardLegs = result.artifact.prepared_coupons.flatMap(coupon => coupon.legs)
    .filter(leg => leg.model === 'ЖК');
  assert.ok(cardLegs.length > 0);
  assert.ok(cardLegs.every(leg => leg.market_key === 'TOTAL_CARDS:2.5'));
  assert.ok(cardLegs.every(leg => leg.ev_min === 1.02));
});
