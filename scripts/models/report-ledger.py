#!/usr/bin/env python3
"""Еженедельный лайв-отчёт по внутреннему леджеру прогнозов.

Читает data/prediction-ledger/evaluation-internal.json (продукт
evaluate-ledger-vs-dataset.mjs) и собирает Markdown-отчёт
analysis/ledger-report-YYYY-MM-DD.md:

1. Взвешенная сводка по рынкам (logLoss, Brier, калибровка, смещение).
2. Угловые по линиям с skill против климатологии.
3. Skill против климатологии по всем рынкам.
4. Автоматические выводы (лучшая калибровка, знак skill, сверка с денежной
   политикой купонов из scripts/lines/build_daily_coupons.cjs).
5. Ограничения.

Запуск: python scripts/models/report-ledger.py
"""

import json
import math
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
EVALUATION = ROOT / "data" / "prediction-ledger" / "evaluation-internal.json"
COUPONS_JS = ROOT / "scripts" / "lines" / "build_daily_coupons.cjs"
OUT_DIR = ROOT / "analysis"

MSK = timezone(timedelta(hours=3))

MODEL_NAMES = {
    "corners-cards": "corners-cards",
    "goals": "goals",
    "stats": "stats",
}

MARKET_NAMES = {
    "corners": "угловые",
    "cards": "ЖК",
    "fouls": "фолы",
    "shots": "удары",
    "sot": "удары в створ",
    "goalTotals": "тоталы голов",
    "homeTeamGoals": "инд. тоталы хозяев",
    "awayTeamGoals": "инд. тоталы гостей",
    "1x2": "1X2",
    "dc_1X": "двойной шанс 1X",
    "dc_12": "двойной шанс 12",
    "dc_X2": "двойной шанс X2",
}

# Порядок строк сводки: от меньшей ошибки калибровки к большей (как в ручном отчёте).


def climo_logloss(rate):
    """logLoss константного прогноза «средняя частота» (бинарная энтропия)."""
    rate = min(max(rate, 1e-9), 1 - 1e-9)
    return -(rate * math.log(rate) + (1 - rate) * math.log(1 - rate))


def skill_pct(log_loss, rate):
    base = climo_logloss(rate)
    return (1 - log_loss / base) * 100


def iter_lines(market):
    """Унификация: линейные рынки и плоские (1X2, двойные шансы) → [(line, row)]."""
    if "n" in market:  # плоский рынок без сетки линий
        return [(None, market)]
    return [(line, row) for line, row in market.items()]


def line_sort_key(line):
    return float(line) if line is not None else -1.0


def weighted_summary(market):
    """Взвешенные по n метрики рынка по всем линиям."""
    total_n = 0
    log_loss = brier = mae = bias = 0.0
    for _, row in iter_lines(market):
        n = row.get("n", 0)
        if not n:
            continue
        total_n += n
        log_loss += n * row["logLoss"]
        brier += n * row["brier"]
        diff = row["meanPredicted"] - row["observedRate"]
        mae += n * abs(diff)
        bias += n * diff
    if not total_n:
        return None
    return {
        "n": total_n,
        "logLoss": log_loss / total_n,
        "brier": brier / total_n,
        "mae": mae / total_n,
        "bias": bias / total_n,
    }


def fmt_signed(value, digits=3):
    return f"{value:+.{digits}f}".replace("-", "−")


def fmt_skill(value):
    return f"{value:+.1f}%".replace("-", "−")


def load_money_policy():
    """Читает MONEY_EV_MIN и DISPLAY_ONLY_TOTALS из build_daily_coupons.cjs,
    чтобы выводы отчёта сверялись с актуальной денежной политикой."""
    source = COUPONS_JS.read_text(encoding="utf-8")
    ev_block = re.search(r"MONEY_EV_MIN\s*=\s*\{(.*?)\};", source, re.S)
    ev_min = {}
    if ev_block:
        for label, value in re.findall(r"'([^']+)':\s*([0-9.]+)", ev_block.group(1)):
            ev_min[label] = float(value)
    disp_block = re.search(r"DISPLAY_ONLY_TOTALS\s*=\s*\{(.*?)\};", source, re.S)
    display_only = re.findall(r"'([^']+)':", disp_block.group(1)) if disp_block else []
    return ev_min, display_only


def main():
    evaluation = json.loads(EVALUATION.read_text(encoding="utf-8"))
    generated_at = datetime.fromisoformat(evaluation["generatedAt"].replace("Z", "+00:00")).astimezone(MSK)
    coverage = evaluation["coverage"]
    ledger_files = evaluation.get("ledgerFiles", [])
    period = ""
    if ledger_files:
        first = ledger_files[0].replace(".jsonl", "")
        last = ledger_files[-1].replace(".jsonl", "")
        fmt = "%d.%m"
        period = (
            f"{datetime.strptime(first, '%Y-%m-%d').strftime(fmt)}–"
            f"{datetime.strptime(last, '%Y-%m-%d').strftime(fmt)}.{last[:4]}"
        )

    models = evaluation["models"]

    # --- Сводка по рынкам ---------------------------------------------------
    rows = []
    for model_key, model_value in models.items():
        for market_key, market in model_value.get("markets", {}).items():
            summary = weighted_summary(market)
            if not summary:
                continue
            rows.append({
                "model": MODEL_NAMES.get(model_key, model_key),
                "market": MARKET_NAMES.get(market_key, market_key),
                "market_key": market_key,
                **summary,
            })
    rows.sort(key=lambda row: row["mae"])

    # --- Skill по рынкам ----------------------------------------------------
    skill_by_market = {}
    for model_key, model_value in models.items():
        for market_key, market in model_value.get("markets", {}).items():
            label = MARKET_NAMES.get(market_key, market_key)
            entries = []
            for line, row in iter_lines(market):
                if not row.get("n"):
                    continue
                entries.append((line, row["n"], skill_pct(row["logLoss"], row["observedRate"])))
            if entries:
                skill_by_market[(model_key, market_key, label)] = sorted(
                    entries, key=lambda item: line_sort_key(item[0]))

    corners = models.get("corners-cards", {}).get("markets", {}).get("corners", {})

    ev_min, display_only = load_money_policy()

    date_str = generated_at.strftime("%d.%m.%Y")
    stamp = generated_at.strftime("%d.%m.%Y %H:%M МСК")

    out = []
    out.append(f"# Лайв-отчёт: точность прогнозов по рынкам (еженедельный)\n")
    out.append(
        f"**Дата:** {date_str} · **Источник:** внутренний леджер прогнозов "
        f"(`data/prediction-ledger/`), оценка `evaluation-internal.json` от {stamp} · "
        f"**Период лайв-следа:** {period} · **Выборка:** {coverage['ledgerRecords']} записей, "
        f"{coverage['uniquePreKickoffFixtures']} уникальных фикстур, {coverage['evaluated']} "
        f"оценённых (факты: football-data.co.uk для клубных лиг, BSD для еврокубков; "
        f"прогноз — последняя фиксация строго до начала матча).\n")
    out.append("Отчёт собирается автоматически (`scripts/models/report-ledger.py`, "
               "workflow `ledger-report.yml`, пятница 07:17 МСК).\n")
    out.append("\n---\n")

    out.append("\n## 1. Взвешенная сводка по рынкам\n")
    out.append("\n| Модель | Рынок | n | logLoss | Brier | Ошибка калибровки (MAE) | Смещение |")
    out.append("|---|---|---|---|---|---|---|")
    for row in rows:
        out.append(
            f"| {row['model']} | {row['market']} | {row['n']} | {row['logLoss']:.3f} | "
            f"{row['brier']:.3f} | {row['mae']:.3f} | {fmt_signed(row['bias'])} |")
    out.append(
        "\nПрямое сравнение logLoss между рынками нечестно: рынки с экстремальными "
        "базовыми вероятностями получают меньший logLoss «бесплатно». Честные метрики — "
        "калибровка и skill против климатологии (ниже).\n")

    out.append("\n## 2. Угловые по линиям\n")
    out.append("\n| Линия | n | logLoss | Прогноз (ср.) | Факт | Ошибка | Skill vs климат. |")
    out.append("|---|---|---|---|---|---|---|")
    for line, row in sorted(corners.items(), key=lambda item: line_sort_key(item[0])):
        if not row.get("n"):
            continue
        diff = row["meanPredicted"] - row["observedRate"]
        out.append(
            f"| {line} | {row['n']} | {row['logLoss']:.3f} | {row['meanPredicted']:.3f} | "
            f"{row['observedRate']:.3f} | {fmt_signed(diff)} | "
            f"{fmt_skill(skill_pct(row['logLoss'], row['observedRate']))} |")

    out.append("\n## 3. Skill против климатологии (logLoss)\n")
    out.append("\nКонстантный прогноз «средняя частота линии» — базовый ориентир; "
               "skill = насколько модель лучше.\n")
    for (_, _, label), entries in skill_by_market.items():
        lines_text = ", ".join(
            (f"{line}: " if line else "") + f"{fmt_skill(skill)} (n={n})"
            + (" — шум, n<30" if n < 30 else "")
            for line, n, skill in entries)
        out.append(f"- **{label}:** {lines_text}.")

    out.append("\n## 4. Выводы\n")
    best = rows[0]
    worst = rows[-1]
    out.append(
        f"\n1. **Лучшая взвешенная калибровка — «{best['market']}»** ({best['model']}, "
        f"MAE {best['mae']:.3f}); худшая — «{worst['market']}» ({worst['model']}, "
        f"MAE {worst['mae']:.3f}).")
    # Шумные линии с n<30 из знаковых выводов исключаем.
    significant = {key: [entry for entry in entries if entry[1] >= 30]
                   for key, entries in skill_by_market.items()}
    significant = {key: entries for key, entries in significant.items() if entries}
    positive = [label for (_, _, label), entries in significant.items()
                if min(skill for _, _, skill in entries) > 0]
    negative = [label for (_, _, label), entries in significant.items()
                if max(skill for _, _, skill in entries) < 0]
    if positive:
        out.append(f"2. **Ровно положительный skill по всем линиям:** {', '.join(sorted(positive))}.")
    if negative:
        out.append(f"3. **Отрицательный skill по всем линиям:** {', '.join(sorted(negative))} "
                   "— кандидаты на пересмотр допуска.")
    policy = ", ".join(f"{label} = {value}" for label, value in ev_min.items())
    display = ", ".join(display_only) if display_only else "нет"
    out.append(
        f"4. **Денежная политика купонов** (из `build_daily_coupons.cjs` на момент отчёта): "
         f"EV-пороги — {policy}; display-only — {display}; исходы 1X2 — info-only для всех моделей.")
    out.append(
        "5. Смена политики обоснована, только если расхождение с этими срезами держится "
        "при n≥400 на линию (см. ограничения).\n")

    out.append("\n## 5. Ограничения\n")
    small = [f"{line} (n={row['n']})" for line, row in sorted(corners.items(), key=lambda i: line_sort_key(i[0]))
             if row.get("n", 0) < 400]
    out.append(
        "\n- Размеры выборки по линиям ограничивают точность skill: ошибки ±1–2 п.п. "
        "в пределах шума; пересмотр политики имеет смысл при n≥400 на линию."
        + (f" Пока ниже порога угловые линии: {', '.join(small)}." if small else ""))
    out.append(
        "- Лайв-леджер оценивает вероятности, а не деньги: оценка EV против реальных цен БК "
        "станет возможна после накопления архива цен (`probe-out/lines_*`).")
    out.append(
        "- Еврокубковые угловые/ЖК попадают в леджер с 17.12.2026 — отдельный срез появится "
        "после накопления выборки.")
    out.append("- Сезонность (зимние перерывы, плотность календаря) пока покрыта слабо.\n")

    OUT_DIR.mkdir(exist_ok=True)
    out_path = OUT_DIR / f"ledger-report-{generated_at.strftime('%Y-%m-%d')}.md"
    out_path.write_text("\n".join(out) + "\n", encoding="utf-8")
    print(out_path)


if __name__ == "__main__":
    main()
